package ai

import (
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"unicode"
)

// WorkspaceContextSummary describes the local project context attached to an AI session.
type WorkspaceContextSummary struct {
	WorkspaceName string   `json:"workspaceName"`
	WorkspaceRoot string   `json:"workspaceRoot"`
	TechStack     []string `json:"techStack"`
	Modules       []string `json:"modules,omitempty"`
	TotalFiles    int      `json:"totalFiles"`
	IncludedFiles []string `json:"includedFiles"`
	AllFiles      []string `json:"allFiles,omitempty"`
}

// WorkspaceContextPacket holds both machine-readable metadata (sent via SSE "context")
// and the token-budgeted project context text injected into the LLM prompt.
type WorkspaceContextPacket struct {
	Summary WorkspaceContextSummary
	Prompt  string
}

var skipContextDirs = map[string]bool{
	".git":          true,
	"node_modules":  true,
	"target":        true,
	"build":         true,
	"dist":          true,
	".idea":         true,
	".vscode":       true,
	".gradle":       true,
	"__pycache__":   true,
	".venv":         true,
	"venv":          true,
	"vendor":        true,
	"out":           true,
	"bin":           true,
	".next":         true,
	".nuxt":         true,
	"coverage":      true,
	".cache":        true,
	".mypy_cache":   true,
	".pytest_cache": true,
	"logs":          true,
	"tmp":           true,
}

var binaryExts = map[string]bool{
	".class": true, ".jar": true, ".war": true, ".ear": true,
	".zip": true, ".tar": true, ".gz": true, ".tgz": true, ".7z": true, ".rar": true,
	".png": true, ".jpg": true, ".jpeg": true, ".gif": true, ".webp": true, ".ico": true, ".icns": true, ".bmp": true,
	".pdf": true, ".doc": true, ".docx": true, ".xls": true, ".xlsx": true, ".ppt": true,
	".exe": true, ".dll": true, ".so": true, ".dylib": true, ".a": true, ".o": true, ".obj": true,
	".woff": true, ".woff2": true, ".ttf": true, ".otf": true, ".eot": true,
	".mp3": true, ".mp4": true, ".mov": true, ".avi": true, ".wav": true,
	".pyc": true, ".pyo": true, ".sqlite": true, ".db": true, ".dmg": true, ".pkg": true,
}

var reXMLModule = regexp.MustCompile(`<module>\s*([^<\s]+)\s*</module>`)
var reSecretLine = regexp.MustCompile(`(?i)^(\s*["']?(?:[a-z0-9_.-]*(?:password|passwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?token))["']?\s*[:=]\s*)(.+)$`)
var reJDBCPassword = regexp.MustCompile(`(?i)(password=)([^&\s;'"]+)`)
var reAtMention = regexp.MustCompile(`@([A-Za-z0-9_./-]+\.[A-Za-z0-9_+-]+|[A-Za-z0-9_.-]+/[A-Za-z0-9_./-]+)`)
var reFilenameInPrompt = regexp.MustCompile(`\b([A-Za-z0-9_-]+\.(?:java|kt|go|py|ts|tsx|js|jsx|xml|yml|yaml|json|md|sql|properties|gradle|rs|cpp|c|h|sh|toml))\b`)

func isBinaryExt(rel string) bool {
	ext := strings.ToLower(filepath.Ext(rel))
	return binaryExts[ext]
}

func isConfigFile(rel string) bool {
	low := strings.ToLower(filepath.Base(rel))
	return strings.HasPrefix(low, "application") ||
		strings.HasPrefix(low, "bootstrap") ||
		strings.HasPrefix(low, ".env") ||
		strings.HasSuffix(low, ".properties") ||
		strings.HasSuffix(low, ".yml") ||
		strings.HasSuffix(low, ".yaml") ||
		strings.HasSuffix(low, ".ini") ||
		strings.HasSuffix(low, ".conf")
}

func redactSensitiveConfig(rel, content string) string {
	if !isConfigFile(rel) {
		return content
	}
	lines := strings.Split(content, "\n")
	for i, ln := range lines {
		ln = reJDBCPassword.ReplaceAllString(ln, "${1}***REDACTED***")
		if m := reSecretLine.FindStringSubmatchIndex(ln); m != nil {
			val := strings.TrimSpace(ln[m[4]:m[5]])
			if val != "" && !strings.HasPrefix(val, "${") && !strings.HasPrefix(val, "$") && val != `""` && val != `''` {
				ln = ln[:m[4]] + "***REDACTED***"
			}
		}
		lines[i] = ln
	}
	return strings.Join(lines, "\n")
}

func readSafeSnippet(workspaceRoot, rel string, maxBytes int) (string, bool) {
	abs := filepath.Join(workspaceRoot, filepath.FromSlash(rel))
	info, err := os.Stat(abs)
	if err != nil || info.IsDir() || info.Size() == 0 {
		return "", false
	}
	readLimit := info.Size()
	truncated := false
	if readLimit > int64(maxBytes) {
		readLimit = int64(maxBytes)
		truncated = true
	}
	f, err := os.Open(abs)
	if err != nil {
		return "", false
	}
	defer f.Close()
	buf := make([]byte, readLimit)
	n, err := f.Read(buf)
	if err != nil && n == 0 {
		return "", false
	}
	buf = buf[:n]
	// Reject binary files with NUL bytes
	for _, b := range buf {
		if b == 0 {
			return "", false
		}
	}
	text := strings.TrimSpace(string(buf))
	if text == "" {
		return "", false
	}
	text = redactSensitiveConfig(rel, text)
	if truncated {
		text += "\n... [truncated]"
	}
	return text, true
}

func scanWorkspaceFiles(workspaceRoot string, maxFiles int) (files []string, totalCount int) {
	if workspaceRoot == "" {
		return nil, 0
	}
	if maxFiles <= 0 {
		maxFiles = 2500
	}
	cleanRoot := filepath.Clean(workspaceRoot)
	_ = filepath.WalkDir(cleanRoot, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if path == cleanRoot {
			return nil
		}
		name := d.Name()
		if d.IsDir() {
			if skipContextDirs[name] || (strings.HasPrefix(name, ".") && name != ".github") {
				return filepath.SkipDir
			}
			return nil
		}
		rel, rErr := filepath.Rel(cleanRoot, path)
		if rErr != nil {
			return nil
		}
		rel = filepath.ToSlash(rel)
		if isBinaryExt(rel) {
			return nil
		}
		totalCount++
		if len(files) < maxFiles {
			files = append(files, rel)
		}
		if totalCount >= maxFiles*2 {
			return filepath.SkipAll
		}
		return nil
	})
	sort.Slice(files, func(i, j int) bool {
		di := strings.Count(files[i], "/")
		dj := strings.Count(files[j], "/")
		if di != dj {
			return di < dj
		}
		return files[i] < files[j]
	})
	return files, totalCount
}

func detectStackAndModules(workspaceRoot string, files []string) (stack []string, modules []string) {
	has := make(map[string]bool, len(files))
	for _, f := range files {
		has[strings.ToLower(f)] = true
	}
	addStack := func(s string) {
		for _, cur := range stack {
			if cur == s {
				return
			}
		}
		stack = append(stack, s)
	}
	addModule := func(m string) {
		m = strings.Trim(strings.TrimSpace(m), "/")
		if m == "" || m == "." {
			return
		}
		for _, cur := range modules {
			if cur == m {
				return
			}
		}
		modules = append(modules, m)
	}

	if has["pom.xml"] {
		addStack("Java / Maven")
		if pom, ok := readSafeSnippet(workspaceRoot, "pom.xml", 16000); ok {
			low := strings.ToLower(pom)
			if strings.Contains(low, "spring-boot") {
				addStack("Spring Boot")
			}
			for _, m := range reXMLModule.FindAllStringSubmatch(pom, 24) {
				if len(m) > 1 {
					addModule(m[1])
				}
			}
		}
	}
	if has["build.gradle"] || has["build.gradle.kts"] {
		addStack("Java / Gradle")
	}
	if has["go.mod"] {
		addStack("Go")
	}
	if has["package.json"] {
		if pkg, ok := readSafeSnippet(workspaceRoot, "package.json", 12000); ok {
			low := strings.ToLower(pkg)
			switch {
			case strings.Contains(low, `"next"`):
				addStack("Next.js / React")
			case strings.Contains(low, `"react"`):
				addStack("React")
			case strings.Contains(low, `"vue"`):
				addStack("Vue")
			default:
				addStack("Node.js")
			}
			if strings.Contains(low, `"typescript"`) || has["tsconfig.json"] {
				addStack("TypeScript")
			}
		} else {
			addStack("Node.js")
		}
	}
	if has["pyproject.toml"] || has["requirements.txt"] || has["setup.py"] {
		addStack("Python")
	}
	if has["cargo.toml"] {
		addStack("Rust")
	}
	if has["dockerfile"] || has["docker-compose.yml"] || has["docker-compose.yaml"] {
		addStack("Docker")
	}

	// Discover sub-modules from nested build descriptors (e.g. qz-task/pom.xml, qz-task-api/pom.xml)
	for _, f := range files {
		parts := strings.Split(f, "/")
		if len(parts) == 2 {
			base := strings.ToLower(parts[1])
			if base == "pom.xml" || base == "build.gradle" || base == "build.gradle.kts" || base == "package.json" || base == "go.mod" || base == "pyproject.toml" {
				addModule(parts[0])
				if base == "pom.xml" {
					addStack("Java / Maven")
					if subPom, ok := readSafeSnippet(workspaceRoot, f, 8000); ok && strings.Contains(strings.ToLower(subPom), "spring-boot") {
						addStack("Spring Boot")
					}
				}
			}
		}
	}

	if len(stack) == 0 {
		extCounts := map[string]int{}
		for _, f := range files {
			extCounts[strings.ToLower(filepath.Ext(f))]++
		}
		if extCounts[".java"] > 0 {
			addStack("Java")
		}
		if extCounts[".kt"] > 0 {
			addStack("Kotlin")
		}
		if extCounts[".py"] > 0 {
			addStack("Python")
		}
		if extCounts[".go"] > 0 {
			addStack("Go")
		}
		if extCounts[".ts"] > 0 || extCounts[".tsx"] > 0 {
			addStack("TypeScript")
		} else if extCounts[".js"] > 0 || extCounts[".jsx"] > 0 {
			addStack("JavaScript")
		}
		if extCounts[".rs"] > 0 {
			addStack("Rust")
		}
	}
	return stack, modules
}

var stopWords = map[string]bool{
	"the": true, "and": true, "for": true, "this": true, "that": true, "with": true,
	"from": true, "what": true, "does": true, "how": true, "why": true, "are": true,
	"can": true, "you": true, "please": true, "help": true, "explain": true, "show": true,
	"project": true, "code": true, "file": true, "files": true, "repo": true,
	"项目": true, "工程": true, "代码": true, "文件": true, "干啥": true, "干嘛": true,
	"什么": true, "怎么": true, "如何": true, "帮我": true, "帮忙": true, "一下": true,
	"这个": true, "这里": true, "介绍": true, "解释": true, "一下吧": true, "看看": true,
	"分析": true, "说明": true, "架构": true, "功能": true, "作用": true, "用来": true,
	"做啥": true, "模块": true, "逻辑": true, "问题": true, "为什么": true,
}

func isOverviewPrompt(prompt string) bool {
	low := strings.ToLower(prompt)
	cues := []string{
		"干啥", "干嘛", "做什么", "做啥", "介绍", "概览", "整体", "架构", "目录结构",
		"有哪些模块", "有哪些功能", "怎么运行", "怎么启动", "项目是", "工程是",
		"what is", "what does", "overview", "architecture", "explain this project",
		"explain project", "how does this project", "summary", "summarize",
	}
	for _, c := range cues {
		if strings.Contains(low, c) {
			return true
		}
	}
	return false
}

func extractQueryTokens(prompt string) []string {
	var tokens []string
	seen := map[string]bool{}
	addTok := func(t string) {
		t = strings.ToLower(strings.TrimSpace(t))
		if len([]rune(t)) < 2 || stopWords[t] || seen[t] {
			return
		}
		seen[t] = true
		tokens = append(tokens, t)
	}

	// Split ASCII identifiers and CJK runs cleanly
	var asciiBuf strings.Builder
	var cjkRun []rune
	flushASCII := func() {
		if asciiBuf.Len() > 0 {
			word := asciiBuf.String()
			asciiBuf.Reset()
			addTok(word)
			// Also split snake_case / kebab-case / dot-separated segments
			for _, seg := range strings.FieldsFunc(word, func(r rune) bool { return r == '_' || r == '-' || r == '.' || r == '/' }) {
				addTok(seg)
			}
		}
	}
	flushCJK := func() {
		if len(cjkRun) >= 2 {
			s := string(cjkRun)
			if len(cjkRun) <= 6 {
				addTok(s)
			}
			// Extract 2-char bigrams for CJK matching against comments/docs
			for i := 0; i+2 <= len(cjkRun) && len(tokens) < 20; i++ {
				addTok(string(cjkRun[i : i+2]))
			}
		}
		cjkRun = cjkRun[:0]
	}

	for _, r := range prompt {
		switch {
		case unicode.Is(unicode.Han, r):
			flushASCII()
			cjkRun = append(cjkRun, r)
		case unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_' || r == '-' || r == '.' || r == '/':
			flushCJK()
			asciiBuf.WriteRune(r)
		default:
			flushASCII()
			flushCJK()
		}
	}
	flushASCII()
	flushCJK()
	if len(tokens) > 16 {
		tokens = tokens[:16]
	}
	return tokens
}

func isSourceCodeExt(rel string) bool {
	ext := strings.ToLower(filepath.Ext(rel))
	switch ext {
	case ".java", ".kt", ".scala", ".go", ".py", ".ts", ".tsx", ".js", ".jsx", ".rs", ".cpp", ".cc", ".c", ".h", ".hpp", ".cs", ".rb", ".php", ".swift", ".sql", ".vue", ".svelte", ".md", ".xml", ".yml", ".yaml", ".properties", ".json", ".toml", ".gradle", ".sh":
		return true
	}
	return false
}

func keySourcePriority(rel string) int {
	low := strings.ToLower(rel)
	base := strings.ToLower(filepath.Base(rel))
	if strings.Contains(low, "/test/") || strings.Contains(low, "/tests/") || strings.HasSuffix(base, "_test.go") || strings.HasSuffix(base, "test.java") || strings.HasSuffix(base, ".spec.ts") {
		return -10
	}
	score := 0
	if strings.HasSuffix(base, "application.java") || strings.HasSuffix(base, "application.kt") || base == "main.go" || base == "main.py" || base == "app.py" || base == "app.tsx" || base == "index.ts" || base == "server.go" || base == "lib.rs" || base == "main.rs" {
		score += 40
	}
	for _, kw := range []string{"controller", "service", "handler", "facade", "api", "job", "task", "worker", "scheduler", "processor", "engine", "manager", "router", "endpoint", "rpc", "dubbo", "mq", "consumer", "producer"} {
		if strings.Contains(base, kw) {
			score += 20
			break
		}
	}
	if strings.Contains(low, "/src/main/") || strings.HasPrefix(low, "src/") || strings.HasPrefix(low, "cmd/") || strings.HasPrefix(low, "internal/") {
		score += 8
	}
	if strings.HasSuffix(base, ".md") && strings.HasPrefix(low, "docs/") {
		score += 18
	}
	// Prefer shallower files slightly
	score -= strings.Count(rel, "/")
	return score
}

// InspectWorkspaceContext returns lightweight metadata + file list for the AI Hub UI header and @ file picker.
func InspectWorkspaceContext(workspaceRoot string, query string) WorkspaceContextSummary {
	cleanRoot := filepath.Clean(strings.TrimSpace(workspaceRoot))
	if cleanRoot == "" || cleanRoot == "." {
		return WorkspaceContextSummary{}
	}
	files, total := scanWorkspaceFiles(cleanRoot, 1500)
	stack, modules := detectStackAndModules(cleanRoot, files)
	qLow := strings.ToLower(strings.TrimSpace(query))
	var filtered []string
	for _, f := range files {
		if qLow == "" || strings.Contains(strings.ToLower(f), qLow) {
			filtered = append(filtered, f)
			if len(filtered) >= 400 {
				break
			}
		}
	}
	return WorkspaceContextSummary{
		WorkspaceName: filepath.Base(cleanRoot),
		WorkspaceRoot: cleanRoot,
		TechStack:     stack,
		Modules:       modules,
		TotalFiles:    total,
		AllFiles:      filtered,
	}
}

// BuildWorkspaceContext constructs a fast, token-budgeted project context packet from workspaceRoot
// so every AI model (HTTP or CLI) immediately understands the real project open in the left tree.
func BuildWorkspaceContext(workspaceRoot, prompt string, alreadyAttachedPaths []string) *WorkspaceContextPacket {
	cleanRoot := filepath.Clean(strings.TrimSpace(workspaceRoot))
	if cleanRoot == "" || cleanRoot == "." {
		return nil
	}
	if info, err := os.Stat(cleanRoot); err != nil || !info.IsDir() {
		return nil
	}

	files, totalFiles := scanWorkspaceFiles(cleanRoot, 2500)
	stack, modules := detectStackAndModules(cleanRoot, files)
	wsName := filepath.Base(cleanRoot)

	alreadySet := map[string]bool{}
	for _, p := range alreadyAttachedPaths {
		if p == "" {
			continue
		}
		norm := filepath.ToSlash(strings.TrimPrefix(strings.TrimPrefix(filepath.Clean(p), cleanRoot), string(filepath.Separator)))
		alreadySet[strings.ToLower(norm)] = true
		alreadySet[strings.ToLower(filepath.ToSlash(p))] = true
	}

	selectedOrder := []string{}
	selectedSet := map[string]bool{}
	addFile := func(rel string) {
		rel = filepath.ToSlash(strings.TrimPrefix(rel, "./"))
		low := strings.ToLower(rel)
		if rel == "" || selectedSet[low] || alreadySet[low] {
			return
		}
		selectedSet[low] = true
		selectedOrder = append(selectedOrder, rel)
	}

	// Build exact & basename lookup maps
	lowerToRel := map[string]string{}
	baseToRels := map[string][]string{}
	for _, f := range files {
		lf := strings.ToLower(f)
		lowerToRel[lf] = f
		b := strings.ToLower(filepath.Base(f))
		baseToRels[b] = append(baseToRels[b], f)
	}

	// 1. Explicit @file mentions or direct filenames in prompt (highest priority)
	for _, m := range reAtMention.FindAllStringSubmatch(prompt, 8) {
		if len(m) < 2 {
			continue
		}
		target := strings.ToLower(strings.TrimPrefix(m[1], "./"))
		if rel, ok := lowerToRel[target]; ok {
			addFile(rel)
			continue
		}
		if matches := baseToRels[filepath.Base(target)]; len(matches) > 0 {
			addFile(matches[0])
		}
	}
	for _, m := range reFilenameInPrompt.FindAllStringSubmatch(prompt, 8) {
		if len(m) < 2 {
			continue
		}
		if matches := baseToRels[strings.ToLower(m[1])]; len(matches) > 0 {
			addFile(matches[0])
		}
	}

	// 2. Core project documentation & build descriptors (README, pom.xml, sub-module pom.xml, package.json, go.mod, Dockerfile)
	coreCandidates := []string{
		"readme.md", "readme.zh.md", "readme_cn.md", "readme.txt",
		"pom.xml", "build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts",
		"package.json", "go.mod", "pyproject.toml", "requirements.txt", "cargo.toml",
		"dockerfile", "docker-compose.yml", "docker-compose.yaml",
	}
	for _, c := range coreCandidates {
		if rel, ok := lowerToRel[c]; ok {
			addFile(rel)
		}
	}
	// Sub-module descriptors (critical for Maven/Gradle/Monorepo like qztaskcenter -> qz-task/pom.xml, qz-task-api/pom.xml)
	subDescCount := 0
	for _, f := range files {
		if subDescCount >= 5 {
			break
		}
		parts := strings.Split(f, "/")
		if len(parts) == 2 {
			b := strings.ToLower(parts[1])
			if b == "pom.xml" || b == "build.gradle" || b == "build.gradle.kts" || b == "package.json" || b == "go.mod" || b == "readme.md" {
				addFile(f)
				subDescCount++
			}
		}
	}
	// Primary application configuration (redacted!)
	appCfgCount := 0
	for _, f := range files {
		if appCfgCount >= 2 {
			break
		}
		b := strings.ToLower(filepath.Base(f))
		if b == "application.yml" || b == "application.yaml" || b == "application.properties" || b == "bootstrap.yml" || b == "bootstrap.yaml" {
			if !strings.Contains(strings.ToLower(f), "/test/") {
				addFile(f)
				appCfgCount++
			}
		}
	}

	// 3. Query-aware smart retrieval + Overview entry-point retrieval
	tokens := extractQueryTokens(prompt)
	overview := isOverviewPrompt(prompt) || len(tokens) == 0

	type scoredFile struct {
		rel   string
		score int
	}
	var scored []scoredFile
	contentScanBudget := 220

	for _, f := range files {
		if !isSourceCodeExt(f) {
			continue
		}
		lf := strings.ToLower(f)
		if selectedSet[lf] || alreadySet[lf] {
			continue
		}
		sc := 0
		base := strings.ToLower(filepath.Base(f))
		for _, tok := range tokens {
			if strings.Contains(base, tok) {
				sc += 18
			} else if strings.Contains(lf, tok) {
				sc += 9
			}
		}
		if overview {
			sc += keySourcePriority(f)
		}
		// Light content scan on top non-test source files when user has specific tokens
		if len(tokens) > 0 && contentScanBudget > 0 && !strings.Contains(lf, "/test/") {
			abs := filepath.Join(cleanRoot, filepath.FromSlash(f))
			if info, err := os.Stat(abs); err == nil && !info.IsDir() && info.Size() > 0 && info.Size() <= 96*1024 {
				contentScanBudget--
				if raw, ok := readSafeSnippet(cleanRoot, f, 24*1024); ok {
					lowText := strings.ToLower(raw)
					hits := 0
					for _, tok := range tokens {
						if strings.Contains(lowText, tok) {
							hits++
						}
					}
					if hits > 0 {
						sc += hits * 10
					}
				}
			}
		}
		if sc > 0 {
			scored = append(scored, scoredFile{rel: f, score: sc})
		}
	}

	sort.Slice(scored, func(i, j int) bool {
		if scored[i].score != scored[j].score {
			return scored[i].score > scored[j].score
		}
		return scored[i].rel < scored[j].rel
	})
	maxDynamic := 6
	for i := 0; i < len(scored) && i < maxDynamic; i++ {
		addFile(scored[i].rel)
	}

	// Build final token-budgeted context text (~28 KB total)
	var sb strings.Builder
	sb.WriteString("=== Workspace Project Context (MASTERBRAIN Local IDE — Live Project) ===\n")
	sb.WriteString(fmt.Sprintf("Project Name: %s\n", wsName))
	sb.WriteString(fmt.Sprintf("Workspace Path: %s\n", cleanRoot))
	if len(stack) > 0 {
		sb.WriteString(fmt.Sprintf("Detected Tech Stack: %s\n", strings.Join(stack, ", ")))
	}
	if len(modules) > 0 {
		sb.WriteString(fmt.Sprintf("Modules (%d): %s\n", len(modules), strings.Join(modules, ", ")))
	}
	sb.WriteString(fmt.Sprintf("Total Source/Config Files: %d\n", totalFiles))

	// Compact project tree (up to 200 paths)
	sb.WriteString("\n--- Project File Tree ---\n")
	treeLimit := 200
	if len(files) < treeLimit {
		treeLimit = len(files)
	}
	for i := 0; i < treeLimit; i++ {
		sb.WriteString(files[i])
		sb.WriteByte('\n')
	}
	if len(files) > treeLimit {
		sb.WriteString(fmt.Sprintf("... (%d more files in workspace)\n", len(files)-treeLimit))
	}

	// Attach selected key & retrieved file contents within strict byte budget
	const maxTotalFileBytes = 28000
	usedBytes := 0
	var included []string

	sb.WriteString("\n--- Key Project Files & Relevant Code ---\n")
	for _, rel := range selectedOrder {
		if usedBytes >= maxTotalFileBytes {
			break
		}
		perFileCap := 3600
		lowBase := strings.ToLower(filepath.Base(rel))
		if lowBase == "readme.md" || lowBase == "pom.xml" {
			perFileCap = 4800
		}
		remaining := maxTotalFileBytes - usedBytes
		if perFileCap > remaining {
			perFileCap = remaining
		}
		if perFileCap < 400 {
			break
		}
		txt, ok := readSafeSnippet(cleanRoot, rel, perFileCap)
		if !ok {
			continue
		}
		sb.WriteString(fmt.Sprintf("\n[File: %s]\n%s\n", rel, txt))
		usedBytes += len(txt)
		included = append(included, rel)
	}

	return &WorkspaceContextPacket{
		Summary: WorkspaceContextSummary{
			WorkspaceName: wsName,
			WorkspaceRoot: cleanRoot,
			TechStack:     stack,
			Modules:       modules,
			TotalFiles:    totalFiles,
			IncludedFiles: included,
		},
		Prompt: sb.String(),
	}
}

// ==================== SAFE READ-ONLY WORKSPACE TOOLS FOR LIVE LLM AGENT LOOP ====================

func workspaceToolDefinitionsOpenAI() []map[string]interface{} {
	return []map[string]interface{}{
		{
			"type": "function",
			"function": map[string]interface{}{
				"name":        "read_workspace_file",
				"description": "Read a file inside the user's open IDE workspace (with optional line range). Use this whenever you need the exact contents of a file shown in the project tree.",
				"parameters": map[string]interface{}{
					"type": "object",
					"properties": map[string]interface{}{
						"path":       map[string]interface{}{"type": "string", "description": "Workspace-relative file path, e.g. 'qz-task/src/main/java/...'"},
						"start_line": map[string]interface{}{"type": "integer", "description": "Optional 1-based start line number"},
						"end_line":   map[string]interface{}{"type": "integer", "description": "Optional 1-based inclusive end line number"},
					},
					"required": []string{"path"},
				},
			},
		},
		{
			"type": "function",
			"function": map[string]interface{}{
				"name":        "search_workspace",
				"description": "Search for a keyword, class name, method name, or text across the user's open IDE workspace.",
				"parameters": map[string]interface{}{
					"type": "object",
					"properties": map[string]interface{}{
						"query":       map[string]interface{}{"type": "string", "description": "Text or symbol name to search for (case-insensitive)"},
						"path_prefix": map[string]interface{}{"type": "string", "description": "Optional directory prefix to narrow search"},
					},
					"required": []string{"query"},
				},
			},
		},
		{
			"type": "function",
			"function": map[string]interface{}{
				"name":        "list_workspace_files",
				"description": "List files inside the user's open IDE workspace, optionally filtered by directory prefix or substring.",
				"parameters": map[string]interface{}{
					"type": "object",
					"properties": map[string]interface{}{
						"dir":     map[string]interface{}{"type": "string", "description": "Optional workspace-relative subdirectory"},
						"pattern": map[string]interface{}{"type": "string", "description": "Optional filename substring filter"},
					},
				},
			},
		},
	}
}

func resolveWorkspaceSafePath(workspaceRoot, relPath string) (absPath string, cleanRel string, ok bool) {
	cleanRoot := filepath.Clean(workspaceRoot)
	rel := strings.TrimSpace(relPath)
	rel = strings.TrimPrefix(rel, "./")
	if rel == "" || filepath.IsAbs(rel) {
		// Also accept an absolute path strictly inside workspaceRoot
		if filepath.IsAbs(rel) {
			abs := filepath.Clean(rel)
			if r, err := filepath.Rel(cleanRoot, abs); err == nil && r != ".." && !strings.HasPrefix(r, ".."+string(filepath.Separator)) {
				return abs, filepath.ToSlash(r), true
			}
		}
		return "", "", false
	}
	abs := filepath.Clean(filepath.Join(cleanRoot, filepath.FromSlash(rel)))
	r, err := filepath.Rel(cleanRoot, abs)
	if err != nil || r == ".." || strings.HasPrefix(r, ".."+string(filepath.Separator)) {
		return "", "", false
	}
	return abs, filepath.ToSlash(r), true
}

// ExecuteWorkspaceTool safely executes a read-only workspace inspection tool strictly sandboxed inside workspaceRoot.
func ExecuteWorkspaceTool(workspaceRoot, name, rawArgs string) (result string, displayLabel string) {
	var args map[string]interface{}
	_ = json.Unmarshal([]byte(rawArgs), &args)
	if args == nil {
		args = map[string]interface{}{}
	}
	strArg := func(k string) string {
		if v, ok := args[k]; ok && v != nil {
			return strings.TrimSpace(fmt.Sprint(v))
		}
		return ""
	}
	intArg := func(k string) int {
		if v, ok := args[k]; ok && v != nil {
			if f, ok := v.(float64); ok {
				return int(f)
			}
		}
		return 0
	}

	switch name {
	case "read_workspace_file":
		reqPath := strArg("path")
		abs, rel, ok := resolveWorkspaceSafePath(workspaceRoot, reqPath)
		if !ok {
			return "Error: invalid or out-of-workspace path: " + reqPath, "read " + reqPath
		}
		rawBytes, err := os.ReadFile(abs)
		if err != nil {
			return "Error reading file: " + err.Error(), "read " + rel
		}
		for i := 0; i < len(rawBytes) && i < 4096; i++ {
			if rawBytes[i] == 0 {
				return "Error: binary file cannot be displayed as text: " + rel, "read " + rel
			}
		}
		text := redactSensitiveConfig(rel, string(rawBytes))
		lines := strings.Split(text, "\n")
		startLine := intArg("start_line")
		endLine := intArg("end_line")
		if startLine < 1 {
			startLine = 1
		}
		if endLine <= 0 || endLine > len(lines) {
			endLine = len(lines)
		}
		if endLine-startLine+1 > 240 {
			endLine = startLine + 239
		}
		if startLine > len(lines) {
			return fmt.Sprintf("File %s has only %d lines.", rel, len(lines)), "read " + rel
		}
		var sb strings.Builder
		sb.WriteString(fmt.Sprintf("File: %s (lines %d-%d of %d)\n", rel, startLine, endLine, len(lines)))
		for i := startLine; i <= endLine; i++ {
			sb.WriteString(fmt.Sprintf("%d: %s\n", i, lines[i-1]))
			if sb.Len() > 14000 {
				sb.WriteString("... [truncated]\n")
				break
			}
		}
		return sb.String(), "读取 " + rel

	case "search_workspace":
		q := strArg("query")
		prefix := strings.TrimPrefix(filepath.ToSlash(strArg("path_prefix")), "./")
		if q == "" {
			return "Error: query is required", "search"
		}
		qLow := strings.ToLower(q)
		files, _ := scanWorkspaceFiles(workspaceRoot, 1800)
		var hits []string
		for _, rel := range files {
			if prefix != "" && !strings.HasPrefix(strings.ToLower(rel), strings.ToLower(prefix)) {
				continue
			}
			if !isSourceCodeExt(rel) {
				continue
			}
			txt, ok := readSafeSnippet(workspaceRoot, rel, 64*1024)
			if !ok {
				continue
			}
			lines := strings.Split(txt, "\n")
			for idx, ln := range lines {
				if strings.Contains(strings.ToLower(ln), qLow) {
					trimmed := strings.TrimSpace(ln)
					if len(trimmed) > 160 {
						trimmed = trimmed[:160] + "…"
					}
					hits = append(hits, fmt.Sprintf("%s:%d: %s", rel, idx+1, trimmed))
					if len(hits) >= 35 {
						break
					}
				}
			}
			if len(hits) >= 35 {
				break
			}
		}
		if len(hits) == 0 {
			return fmt.Sprintf("No matches found for %q in workspace.", q), "搜索 " + q
		}
		return strings.Join(hits, "\n"), "搜索 " + q

	case "list_workspace_files":
		dir := strings.Trim(strings.TrimPrefix(filepath.ToSlash(strArg("dir")), "./"), "/")
		pattern := strings.ToLower(strArg("pattern"))
		files, total := scanWorkspaceFiles(workspaceRoot, 2000)
		var matched []string
		for _, rel := range files {
			if dir != "" && rel != dir && !strings.HasPrefix(rel, dir+"/") {
				continue
			}
			if pattern != "" && !strings.Contains(strings.ToLower(rel), pattern) {
				continue
			}
			matched = append(matched, rel)
			if len(matched) >= 120 {
				break
			}
		}
		header := fmt.Sprintf("Matched %d file(s) (workspace total: %d):\n", len(matched), total)
		label := "浏览目录"
		if dir != "" {
			label = "浏览 " + dir
		}
		return header + strings.Join(matched, "\n"), label
	}
	return "Error: unknown tool " + name, name
}

func modelSupportsWorkspaceTools(prov *ProviderConfig) bool {
	if prov == nil {
		return false
	}
	lowModel := strings.ToLower(strings.TrimSpace(prov.Model))
	// Some reasoning-only endpoints reject OpenAI tools arrays with HTTP 400
	for _, noTool := range []string{"reasoner", "deepseek-r1", "-r1", "o1-mini", "o1-preview", "qwq"} {
		if strings.Contains(lowModel, noTool) {
			return false
		}
	}
	return true
}
