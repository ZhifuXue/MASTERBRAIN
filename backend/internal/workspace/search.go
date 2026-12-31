package workspace

import (
	"bufio"
	"bytes"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"unicode"
)

type SearchOptions struct {
	Query         string `json:"query"`
	Regex         bool   `json:"regex"`
	CaseSensitive bool   `json:"caseSensitive"`
	WholeWord     bool   `json:"wholeWord"`
	IncludeGlob   string `json:"includeGlob"`
	ExcludeGlob   string `json:"excludeGlob"`
	MaxResults    int    `json:"maxResults"`
}

type SearchMatch struct {
	Path    string `json:"path"`
	RelPath string `json:"relPath"`
	Line    int    `json:"line"`
	Column  int    `json:"column"`
	Length  int    `json:"length"`
	Preview string `json:"preview"`
}

type SearchResult struct {
	Matches      []SearchMatch `json:"matches"`
	TotalMatches int           `json:"totalMatches"`
	FilesScanned int           `json:"filesScanned"`
	Truncated    bool          `json:"truncated"`
}

type ReplaceRequest struct {
	SearchOptions
	Replacement string   `json:"replacement"`
	Files       []string `json:"files,omitempty"` // optional restrict to specific files
}

type ReplaceResult struct {
	FilesModified int `json:"filesModified"`
	Replacements  int `json:"replacements"`
}

type EverywhereItem struct {
	Kind      string `json:"kind"` // file, dir, symbol:<kind>
	Name      string `json:"name"`
	Detail    string `json:"detail"`
	Container string `json:"container,omitempty"`
	Package   string `json:"package,omitempty"`
	Path      string `json:"path"`
	RelPath   string `json:"relPath"`
	Line      int    `json:"line,omitempty"`
	IsDir     bool   `json:"isDir,omitempty"`
	Score     int    `json:"score"`
}

func buildSearchRegex(opts SearchOptions) (*regexp.Regexp, error) {
	pattern := opts.Query
	if !opts.Regex {
		pattern = regexp.QuoteMeta(pattern)
	}
	if opts.WholeWord {
		pattern = `\b` + pattern + `\b`
	}
	if !opts.CaseSensitive {
		pattern = `(?i)` + pattern
	}
	return regexp.Compile(pattern)
}

func matchGlobList(relPath, globStr string) bool {
	if strings.TrimSpace(globStr) == "" {
		return true
	}
	normRel := strings.TrimPrefix(filepath.ToSlash(relPath), "./")
	base := filepath.Base(normRel)
	parts := strings.Split(globStr, ",")
	for _, g := range parts {
		g = strings.TrimSpace(g)
		if g == "" {
			continue
		}
		normG := strings.TrimPrefix(strings.ReplaceAll(g, "\\", "/"), "./")
		if strings.HasSuffix(normG, "/**") {
			prefix := strings.TrimSuffix(normG, "/**")
			if normRel == prefix || strings.HasPrefix(normRel, prefix+"/") {
				return true
			}
		}
		if strings.HasSuffix(normG, "/") {
			if strings.HasPrefix(normRel, normG) {
				return true
			}
		}
		// Plain directory/module name without wildcards (e.g. "jdl-eca-api" or "src/main/java")
		if !strings.ContainsAny(normG, "*?[") && !strings.HasPrefix(normG, ".") {
			if normRel == normG || strings.HasPrefix(normRel, normG+"/") {
				return true
			}
		}
		if ok, _ := filepath.Match(normG, base); ok {
			return true
		}
		if ok, _ := filepath.Match(normG, normRel); ok {
			return true
		}
		if strings.HasPrefix(normG, "**/") {
			sub := strings.TrimPrefix(normG, "**/")
			if ok, _ := filepath.Match(sub, base); ok {
				return true
			}
			if strings.HasSuffix(sub, "/**") {
				mid := strings.TrimSuffix(sub, "/**")
				if normRel == mid || strings.HasPrefix(normRel, mid+"/") || strings.Contains(normRel, "/"+mid+"/") {
					return true
				}
			}
		}
	}
	return false
}

func (m *Manager) SearchInFiles(opts SearchOptions) (*SearchResult, error) {
	root := m.Root()
	if root == "" || opts.Query == "" {
		return &SearchResult{Matches: []SearchMatch{}}, nil
	}
	if opts.MaxResults <= 0 || opts.MaxResults > 2000 {
		opts.MaxResults = 500
	}
	re, err := buildSearchRegex(opts)
	if err != nil {
		return nil, err
	}

	filesCh := make(chan string, 256)
	var mu sync.Mutex
	var matches []SearchMatch
	filesScanned := 0
	truncated := false

	workers := runtime.NumCPU()
	if workers < 2 {
		workers = 2
	}
	if workers > 8 {
		workers = 8
	}

	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for p := range filesCh {
				mu.Lock()
				if len(matches) >= opts.MaxResults {
					truncated = true
					mu.Unlock()
					continue
				}
				filesScanned++
				mu.Unlock()

				info, err := os.Stat(p)
				if err != nil || info.Size() > 5*1024*1024 {
					continue
				}
				f, err := os.Open(p)
				if err != nil {
					continue
				}
				head := make([]byte, 512)
				n, _ := f.Read(head)
				if bytes.IndexByte(head[:n], 0) >= 0 {
					f.Close()
					continue
				}
				_, _ = f.Seek(0, 0)

				rel := filepath.ToSlash(m.RelPath(p))
				perFileCap := 100
				if isLowPrioritySearchExt(filepath.Base(p)) {
					perFileCap = 15
				}
				sc := bufio.NewScanner(f)
				sc.Buffer(make([]byte, 64*1024), 2*1024*1024)
				lineNo := 0
				var localMatches []SearchMatch
				for sc.Scan() {
					lineNo++
					line := sc.Text()
					locs := re.FindAllStringIndex(line, 10)
					for _, loc := range locs {
						preview := line
						if len(preview) > 240 {
							start := loc[0] - 60
							if start < 0 {
								start = 0
							}
							end := start + 240
							if end > len(preview) {
								end = len(preview)
							}
							preview = preview[start:end]
						}
						localMatches = append(localMatches, SearchMatch{
							Path:    p,
							RelPath: rel,
							Line:    lineNo,
							Column:  loc[0] + 1,
							Length:  loc[1] - loc[0],
							Preview: preview,
						})
					}
					if len(localMatches) >= perFileCap {
						break
					}
				}
				f.Close()

				if len(localMatches) > 0 {
					mu.Lock()
					for _, lm := range localMatches {
						if len(matches) >= opts.MaxResults {
							truncated = true
							break
						}
						matches = append(matches, lm)
					}
					mu.Unlock()
				}
			}
		}()
	}

	_ = filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if m.IsExcludedDir(p, d.Name()) {
				return filepath.SkipDir
			}
			return nil
		}
		rel := filepath.ToSlash(m.RelPath(p))
		if opts.IncludeGlob != "" && !matchGlobList(rel, opts.IncludeGlob) {
			return nil
		}
		if opts.ExcludeGlob != "" && matchGlobList(rel, opts.ExcludeGlob) {
			return nil
		}
		filesCh <- p
		return nil
	})
	close(filesCh)
	wg.Wait()

	sort.Slice(matches, func(i, j int) bool {
		if matches[i].RelPath != matches[j].RelPath {
			return matches[i].RelPath < matches[j].RelPath
		}
		return matches[i].Line < matches[j].Line
	})

	return &SearchResult{
		Matches:      matches,
		TotalMatches: len(matches),
		FilesScanned: filesScanned,
		Truncated:    truncated,
	}, nil
}

func (m *Manager) ReplaceInFiles(req ReplaceRequest) (*ReplaceResult, error) {
	re, err := buildSearchRegex(req.SearchOptions)
	if err != nil {
		return nil, err
	}
	targetFiles := map[string]bool{}
	if len(req.Files) > 0 {
		for _, f := range req.Files {
			if abs, err := m.ResolvePath(f); err == nil {
				targetFiles[abs] = true
			}
		}
	} else {
		sr, err := m.SearchInFiles(req.SearchOptions)
		if err != nil {
			return nil, err
		}
		for _, match := range sr.Matches {
			targetFiles[match.Path] = true
		}
	}

	res := &ReplaceResult{}
	for p := range targetFiles {
		data, err := os.ReadFile(p)
		if err != nil || IsBinaryBytes(data) {
			continue
		}
		text := string(data)
		count := len(re.FindAllStringIndex(text, -1))
		if count == 0 {
			continue
		}
		updated := re.ReplaceAllString(text, req.Replacement)
		if updated != text {
			if err := m.WriteFile(p, updated); err == nil {
				res.FilesModified++
				res.Replacements += count
			}
		}
	}
	return res, nil
}

func isWordBoundaryRune(runes []rune, i int) bool {
	if i <= 0 || i >= len(runes) {
		return true
	}
	prev := runes[i-1]
	cur := runes[i]
	if prev == '_' || prev == '-' || prev == '/' || prev == '\\' || prev == '.' || prev == '$' || prev == '#' || prev == ':' || prev == ' ' {
		return true
	}
	if unicode.IsUpper(cur) && !unicode.IsUpper(prev) {
		return true
	}
	if unicode.IsDigit(cur) != unicode.IsDigit(prev) {
		return true
	}
	return false
}

// camelHumpsMatch matches IntelliJ CamelHumps queries like "ROH", "ResOrdHan", "doRes", "GPM".
func camelHumpsMatch(qRunes, tRunes []rune) int {
	if len(qRunes) == 0 || len(tRunes) == 0 || len(qRunes) > len(tRunes) {
		return 0
	}
	// Collect word/hump start indices in target
	starts := make([]int, 0, 12)
	for i := range tRunes {
		if isWordBoundaryRune(tRunes, i) {
			starts = append(starts, i)
		}
	}
	if len(starts) == 0 {
		return 0
	}

	// Strict initials check (e.g. "ROH" -> ResumeOrderHandler, "SG" -> StoreGateway)
	initials := make([]rune, len(starts))
	for i, pos := range starts {
		initials[i] = unicode.ToLower(tRunes[pos])
	}
	qLower := make([]rune, len(qRunes))
	for i, r := range qRunes {
		qLower[i] = unicode.ToLower(r)
	}
	if idx := strings.Index(string(initials), string(qLower)); idx >= 0 {
		score := 780 - idx*15 - (len(starts)-len(qRunes))*6
		if idx == 0 {
			score += 40
		}
		if score < 560 {
			score = 560
		}
		return score
	}

	// Multi-hump prefix matcher (e.g. "ResOrd" -> ResumeOrderHandler, "ReOrHa" -> ResumeOrderHandler)
	// Try starting at each boundary in target; consume consecutive chars inside a hump or jump to next hump.
	for _, startPos := range starts {
		if unicode.ToLower(tRunes[startPos]) != qLower[0] {
			continue
		}
		qi := 1
		ti := startPos + 1
		humpsMatched := 1
		for qi < len(qLower) {
			if ti < len(tRunes) && unicode.ToLower(tRunes[ti]) == qLower[qi] {
				if isWordBoundaryRune(tRunes, ti) {
					humpsMatched++
				}
				qi++
				ti++
				continue
			}
			// Jump to the next hump boundary whose initial matches qLower[qi]
			jumped := false
			for _, nextStart := range starts {
				if nextStart < ti {
					continue
				}
				if unicode.ToLower(tRunes[nextStart]) == qLower[qi] {
					humpsMatched++
					ti = nextStart + 1
					qi++
					jumped = true
					break
				}
			}
			if !jumped {
				break
			}
		}
		if qi == len(qLower) && humpsMatched >= 2 {
			score := 740 - startPos*2
			if startPos == 0 {
				score += 40
			}
			if score < 520 {
				score = 520
			}
			return score
		}
	}
	return 0
}

// FuzzyScore implements IntelliJ-style CamelHumps + prefix + boundary substring + rune-safe subsequence scoring.
// Genuine matches are strictly positive (never dropped to <= 0 on deep Java package paths).
func FuzzyScore(query, target string) int {
	if query == "" {
		return 1
	}
	if target == "" {
		return 0
	}
	qLower := strings.ToLower(query)
	tLower := strings.ToLower(target)
	if tLower == qLower {
		return 1200
	}

	qRunes := []rune(qLower)
	tOrigRunes := []rune(target)
	tLowerRunes := []rune(tLower)
	extra := len(tLowerRunes) - len(qRunes)
	if extra < 0 {
		return 0
	}

	if strings.HasPrefix(tLower, qLower) {
		score := 960 - extra
		if score < 720 {
			score = 720
		}
		return score
	}

	// Substring check with rune index and word-boundary awareness
	if byteIdx := strings.Index(tLower, qLower); byteIdx >= 0 {
		runeIdx := len([]rune(tLower[:byteIdx]))
		if isWordBoundaryRune(tOrigRunes, runeIdx) {
			score := 840 - runeIdx - extra/2
			if score < 540 {
				score = 540
			}
			return score
		}
		score := 660 - runeIdx - extra/2
		if score < 340 {
			score = 340
		}
		return score
	}

	// CamelHumps match ("ROH" / "ResOrdHan" -> "ResumeOrderHandler")
	if ch := camelHumpsMatch([]rune(query), tOrigRunes); ch > 0 {
		return ch
	}

	// Rune-safe subsequence match with consecutive run & word-boundary bonuses
	qi := 0
	score := 260
	lastIdx := -1
	for ti := 0; ti < len(tLowerRunes) && qi < len(qRunes); ti++ {
		if tLowerRunes[ti] == qRunes[qi] {
			if lastIdx >= 0 && ti == lastIdx+1 {
				score += 18
			}
			if isWordBoundaryRune(tOrigRunes, ti) {
				score += 22
			}
			lastIdx = ti
			qi++
		}
	}
	if qi == len(qRunes) {
		score -= extra / 2
		if score < 100 {
			score = 100
		}
		return score
	}
	return 0
}

func isClassKind(kind string) bool {
	switch kind {
	case "class", "interface", "struct", "enum", "record", "trait", "type", "table", "view", "mapper", "object":
		return true
	}
	return false
}

var (
	reFileLineSuffix   = regexp.MustCompile(`^(.+?):(\d+)(?::\d+)?$`)
	reJavaStacktrace   = regexp.MustCompile(`^(?:at\s+)?([A-Za-z_$][A-Za-z0-9_$.]*)\.([A-Za-z_$][A-Za-z0-9_$]*)\(([^():]+?):(\d+)\)$`)
	reTrailingParenSig = regexp.MustCompile(`\s*\([^)]*\)\s*$`)
)

var knownFileExtensions = map[string]bool{
	"java": true, "kt": true, "kts": true, "groovy": true, "scala": true,
	"py": true, "pyi": true, "ipynb": true,
	"ts": true, "tsx": true, "js": true, "jsx": true, "mjs": true, "cjs": true, "vue": true, "svelte": true,
	"go": true, "rs": true, "c": true, "cc": true, "cpp": true, "cxx": true, "h": true, "hpp": true,
	"cs": true, "php": true, "rb": true, "swift": true,
	"sql": true, "xml": true, "yml": true, "yaml": true, "json": true, "jsonc": true, "toml": true, "ini": true, "properties": true, "conf": true, "env": true,
	"md": true, "txt": true, "rst": true, "adoc": true, "html": true, "htm": true, "css": true, "scss": true, "less": true, "svg": true,
	"sh": true, "bash": true, "zsh": true, "bat": true, "cmd": true, "ps1": true,
	"gradle": true, "iml": true, "proto": true, "graphql": true, "http": true,
	"xlsx": true, "xls": true, "csv": true, "tsv": true, "pdf": true, "png": true, "jpg": true, "jpeg": true, "gif": true, "ico": true,
	"zip": true, "tar": true, "gz": true, "jar": true, "war": true, "exe": true, "dmg": true, "lock": true, "log": true, "gitignore": true,
}

type parsedEverywhereQuery struct {
	Raw               string
	Clean             string   // normalized query without :line or trailing (...)
	TargetLine        int
	TargetLineStr     string
	Tokens            []string // whitespace-separated multi-token query (len > 1)
	HasExplicitMember bool     // true for Class#method or Class::method
	Package           string   // e.g. "com.jd.eclp.exception.api.handler"
	Container         string   // e.g. "ResumeOrderHandler"
	Member            string   // e.g. "doResume"
	AltPackage        string   // secondary dotted split (e.g. pkg.Class.method -> pkg, Class, method)
	AltContainer      string
	AltMember         string
	PathLike          string // e.g. "com/jd/eclp/exception/api/handler/ResumeOrderHandler"
	FileHint          string // from stacktrace "(ResumeOrderHandler.java:84)"
}

func splitPkgAndContainer(lhs string) (pkg, container string) {
	lhs = strings.Trim(strings.TrimSpace(lhs), ".")
	if lhs == "" {
		return "", ""
	}
	if dot := strings.LastIndex(lhs, "."); dot >= 0 {
		return lhs[:dot], lhs[dot+1:]
	}
	return "", lhs
}

func startsUpper(s string) bool {
	for _, r := range s {
		return unicode.IsUpper(r)
	}
	return false
}

func parseEverywhereQuery(raw string) parsedEverywhereQuery {
	q := strings.TrimSpace(raw)
	q = strings.Trim(q, `"'`+"`")
	q = strings.TrimSpace(q)

	pq := parsedEverywhereQuery{
		Raw:   raw,
		Clean: q,
	}
	if q == "" {
		return pq
	}

	// 1. Java stacktrace format: "at com.foo.Bar.baz(Bar.java:84)"
	if sm := reJavaStacktrace.FindStringSubmatch(q); sm != nil {
		fqnClass := sm[1]
		member := sm[2]
		fileHint := sm[3]
		ln, _ := strconv.Atoi(sm[4])
		pkg, cls := splitPkgAndContainer(fqnClass)
		pq.HasExplicitMember = true
		pq.Package = pkg
		pq.Container = cls
		pq.Member = member
		pq.FileHint = fileHint
		pq.TargetLine = ln
		pq.TargetLineStr = sm[4]
		pq.Clean = fqnClass + "#" + member
		pq.PathLike = strings.ReplaceAll(fqnClass, ".", "/")
		return pq
	}

	// 2. IntelliJ file:line or file:line:col suffix (e.g. "App.tsx:120")
	if lm := reFileLineSuffix.FindStringSubmatch(q); lm != nil {
		// Guard against C++ / Rust "::" not being mistaken for :line (digits after single :)
		if !strings.HasSuffix(lm[1], ":") {
			q = strings.TrimSpace(lm[1])
			pq.TargetLine, _ = strconv.Atoi(lm[2])
			pq.TargetLineStr = lm[2]
		}
	}

	// Normalize Windows backslashes to forward slashes
	q = strings.ReplaceAll(q, "\\", "/")
	// Strip trailing parameter signature like "#doResume(OrderCtx)" or "doResume()"
	q = strings.TrimSpace(reTrailingParenSig.ReplaceAllString(q, ""))
	pq.Clean = q

	// 3. Explicit member separator: "#" (IntelliJ Copy Reference / Javadoc) or "::" (Java method ref / C++ / Rust)
	if hashIdx := strings.IndexByte(q, '#'); hashIdx >= 0 {
		lhs := strings.TrimSpace(q[:hashIdx])
		rhs := strings.TrimSpace(q[hashIdx+1:])
		if rhs != "" {
			pq.HasExplicitMember = true
			pq.Member = rhs
		}
		if lhs != "" {
			// Handle path-style LHS like "com/jd/Foo.java#bar" or dotted FQN "com.jd.Foo#bar"
			lhsNoExt := lhs
			if slash := strings.LastIndex(lhsNoExt, "/"); slash >= 0 {
				if dot := strings.LastIndex(lhsNoExt[slash+1:], "."); dot > 0 {
					ext := strings.ToLower(lhsNoExt[slash+1+dot+1:])
					if knownFileExtensions[ext] {
						lhsNoExt = lhsNoExt[:slash+1+dot]
					}
				}
				lhsDot := strings.ReplaceAll(strings.Trim(lhsNoExt, "/"), "/", ".")
				pq.Package, pq.Container = splitPkgAndContainer(lhsDot)
				pq.PathLike = strings.Trim(lhsNoExt, "/")
			} else {
				pq.Package, pq.Container = splitPkgAndContainer(lhs)
				pq.PathLike = strings.ReplaceAll(lhs, ".", "/")
			}
		}
		return pq
	}

	if ccIdx := strings.Index(q, "::"); ccIdx >= 0 {
		lhs := strings.TrimSpace(q[:ccIdx])
		rhs := strings.TrimSpace(q[ccIdx+2:])
		if rhs != "" {
			pq.HasExplicitMember = true
			pq.Member = rhs
		}
		if lhs != "" {
			lhsDot := strings.ReplaceAll(lhs, "::", ".")
			pq.Package, pq.Container = splitPkgAndContainer(lhsDot)
			pq.PathLike = strings.ReplaceAll(lhsDot, ".", "/")
		}
		return pq
	}

	// 4. Whitespace-separated multi-token query (e.g. "jdl-eca-api ResumeOrder" or "ResumeOrderHandler doResume")
	fields := strings.Fields(q)
	if len(fields) > 1 {
		pq.Tokens = fields
		return pq
	}

	// 5. Dotted qualified query without "#" (e.g. "com.jd.eclp.exception.api.handler.ResumeOrderHandler"
	//    or "com.jd.eclp.exception.api.handler.ResumeOrderHandler.doResume" or "ResumeOrderHandler.doResume")
	if strings.Contains(q, ".") && !strings.Contains(q, "/") {
		segs := strings.Split(strings.Trim(q, "."), ".")
		if len(segs) >= 2 {
			last := segs[len(segs)-1]
			prev := segs[len(segs)-2]
			isKnownExt := knownFileExtensions[strings.ToLower(last)]
			if !isKnownExt {
				// Primary interpretation: package.Class (or Class.method when 2 segments)
				if len(segs) == 2 && startsUpper(prev) && !startsUpper(last) {
					// e.g. "ResumeOrderHandler.doResume"
					pq.AltContainer = prev
					pq.AltMember = last
					pq.Container = prev
					pq.PathLike = prev
				} else if len(segs) >= 3 && startsUpper(prev) && !startsUpper(last) {
					// e.g. "com.jd.eclp.exception.api.handler.ResumeOrderHandler.doResume"
					pq.AltPackage = strings.Join(segs[:len(segs)-2], ".")
					pq.AltContainer = prev
					pq.AltMember = last
					pq.Package = pq.AltPackage
					pq.Container = prev
					pq.PathLike = strings.ReplaceAll(pq.AltPackage+"."+prev, ".", "/")
				} else {
					// e.g. "com.jd.eclp.exception.api.handler.ResumeOrderHandler" or "com.jd.eclp"
					pq.Package = strings.Join(segs[:len(segs)-1], ".")
					pq.Container = last
					pq.PathLike = strings.ReplaceAll(strings.Join(segs, "."), ".", "/")
					// Also offer alt split in case last segment is a method on a lowercase container (Python/TS/Go)
					if len(segs) >= 2 {
						pq.AltPackage = strings.Join(segs[:len(segs)-2], ".")
						pq.AltContainer = prev
						pq.AltMember = last
					}
				}
			}
		}
	}

	return pq
}

func packageMatches(queryPkg, symPkg, relPath string) int {
	if queryPkg == "" {
		return 1
	}
	best := 0
	if symPkg != "" {
		if strings.EqualFold(symPkg, queryPkg) {
			best = 500
		} else if s := FuzzyScore(queryPkg, symPkg); s > best {
			best = s / 2
		}
	}
	pkgSlash := strings.ReplaceAll(queryPkg, ".", "/")
	relLow := strings.ToLower(relPath)
	if strings.Contains(relLow, "/"+strings.ToLower(pkgSlash)+"/") || strings.HasPrefix(relLow, strings.ToLower(pkgSlash)+"/") {
		if best < 450 {
			best = 450
		}
	} else if s := FuzzyScore(pkgSlash, relPath); s > best*2 {
		best = s / 2
	}
	return best
}

func scoreSymbolWithQuery(pq parsedEverywhereQuery, sym indexedSymbol, relPath string) int {
	if pq.Clean == "" {
		return 1 + symbolKindRank(sym.Kind)/2
	}

	// Case A: Explicit Class#method / pkg.Class#method / Class::method / Stacktrace
	if pq.HasExplicitMember {
		pkgBonus := 0
		if pq.Package != "" {
			pkgBonus = packageMatches(pq.Package, sym.Package, relPath)
			if pkgBonus == 0 {
				return 0
			}
		}
		if pq.Container != "" && pq.Member != "" {
			// 1. Direct hit: method/field belonging to matching container class
			if sym.Container != "" {
				cs := FuzzyScore(pq.Container, sym.Container)
				ms := FuzzyScore(pq.Member, sym.Name)
				if cs > 0 && ms > 0 {
					bonus := 1600 + pkgBonus
					if strings.EqualFold(sym.Container, pq.Container) {
						bonus += 350
					}
					if strings.EqualFold(sym.Name, pq.Member) {
						bonus += 450
					}
					return bonus + cs/2 + ms/2
				}
			}
			// 2. Fallback: matching class/interface itself (so user still lands on the class if method is inherited)
			if isClassKind(sym.Kind) {
				cs := FuzzyScore(pq.Container, sym.Name)
				if cs > 0 {
					bonus := 650 + pkgBonus/2
					if strings.EqualFold(sym.Name, pq.Container) {
						bonus += 200
					}
					return bonus + cs/3
				}
			}
			return 0
		}
		// Only "#member" specified (no container)
		if pq.Member != "" {
			ms := FuzzyScore(pq.Member, sym.Name)
			if ms > 0 {
				return ms + 400 + pkgBonus + symbolKindRank(sym.Kind)/2
			}
			return 0
		}
	}

	// Case B: Multi-token space-separated query (every token must match symbol metadata or relPath)
	if len(pq.Tokens) > 1 {
		haystack := sym.Name + " " + sym.Container + " " + sym.Package + " " + relPath
		total := 0
		for _, tok := range pq.Tokens {
			s := FuzzyScore(tok, sym.Name)
			if sc := FuzzyScore(tok, sym.Container); sc > s {
				s = sc
			}
			if sp := FuzzyScore(tok, sym.Package); sp > s {
				s = sp * 3 / 4
			}
			if sr := FuzzyScore(tok, relPath); sr > s {
				s = sr * 2 / 3
			}
			if s == 0 && !strings.Contains(strings.ToLower(haystack), strings.ToLower(tok)) {
				return 0
			}
			total += s
		}
		return total/len(pq.Tokens) + symbolKindRank(sym.Kind)/2
	}

	best := 0

	// Case C: Dotted qualified query (e.g. "com.jd.eclp.exception.api.handler.ResumeOrderHandler"
	//         or "com.jd.eclp.exception.api.handler.ResumeOrderHandler.doResume" or "ResumeOrderHandler.doResume")
	if pq.AltContainer != "" && pq.AltMember != "" && sym.Container != "" {
		pkgBonus := 0
		if pq.AltPackage == "" || func() bool { pkgBonus = packageMatches(pq.AltPackage, sym.Package, relPath); return pkgBonus > 0 }() {
			cs := FuzzyScore(pq.AltContainer, sym.Container)
			ms := FuzzyScore(pq.AltMember, sym.Name)
			if cs > 0 && ms > 0 {
				sc := 1550 + pkgBonus + cs/2 + ms/2
				if strings.EqualFold(sym.Container, pq.AltContainer) {
					sc += 300
				}
				if strings.EqualFold(sym.Name, pq.AltMember) {
					sc += 400
				}
				if sc > best {
					best = sc
				}
			}
		}
	}

	if pq.Package != "" && pq.Container != "" {
		pkgBonus := packageMatches(pq.Package, sym.Package, relPath)
		if pkgBonus > 0 {
			if isClassKind(sym.Kind) {
				if cs := FuzzyScore(pq.Container, sym.Name); cs > 0 {
					sc := 1300 + pkgBonus + cs/2
					if strings.EqualFold(sym.Name, pq.Container) {
						sc += 350
					}
					if sc > best {
						best = sc
					}
				}
			} else if sym.Container != "" {
				if cs := FuzzyScore(pq.Container, sym.Container); cs > 0 {
					sc := 700 + pkgBonus/2 + cs/3
					if sc > best {
						best = sc
					}
				}
			}
		}
	}

	// Direct match on FullName (e.g. "com.jd...ResumeOrderHandler" or "ResumeOrderHandler#doResume")
	if sym.FullName != "" && strings.ContainsAny(pq.Clean, ".#:") {
		if sf := FuzzyScore(pq.Clean, sym.FullName); sf > 0 {
			sc := sf + 350
			if sc > best {
				best = sc
			}
		}
	}

	// Standard match on simple symbol name
	if ss := FuzzyScore(pq.Clean, sym.Name); ss > 0 {
		sc := ss + symbolKindRank(sym.Kind)/2
		if sc > best {
			best = sc
		}
	}

	return best
}

func scoreFileWithQuery(pq parsedEverywhereQuery, name, relPath string, isDir bool) int {
	if pq.Clean == "" {
		if isDir {
			return 10
		}
		return 1
	}

	// Multi-token space-separated query: every token must match name or relPath
	if len(pq.Tokens) > 1 {
		total := 0
		for _, tok := range pq.Tokens {
			s1 := FuzzyScore(tok, name)
			s2 := FuzzyScore(tok, relPath)
			s := s1
			if s2 > s {
				s = s2
			}
			if s == 0 {
				return 0
			}
			total += s
		}
		score := total/len(pq.Tokens) + 60
		if isLowPrioritySearchExt(name) {
			score -= 120
			if score < 20 {
				score = 20
			}
		}
		return score
	}

	best := 0
	// File hint from pasted stacktrace: "(ResumeOrderHandler.java:84)"
	if pq.FileHint != "" {
		if strings.EqualFold(name, pq.FileHint) {
			best = 1400
			if pq.PathLike != "" && strings.Contains(strings.ToLower(relPath), strings.ToLower(pq.PathLike)) {
				best = 1900
			}
		}
	}

	// Qualified / dotted path match: "com.jd.eclp.exception.api.handler.ResumeOrderHandler" -> "com/jd/eclp/exception/api/handler/ResumeOrderHandler"
	if pq.PathLike != "" {
		relNoExt := relPath
		if !isDir {
			if dot := strings.LastIndex(name, "."); dot > 0 {
				relNoExt = strings.TrimSuffix(relPath, name[dot:])
			}
		}
		relLow := strings.ToLower(relNoExt)
		plLow := strings.ToLower(pq.PathLike)
		if relLow == plLow || strings.HasSuffix(relLow, "/"+plLow) {
			sc := 1500
			if pq.HasExplicitMember {
				// Rank slightly below the exact Class#method symbol hit, but right after it as clickable fallback
				sc = 1100
			}
			if sc > best {
				best = sc
			}
		} else if sp := FuzzyScore(pq.PathLike, relNoExt); sp > 0 {
			sc := sp + 150
			if pq.HasExplicitMember {
				sc = sp
			}
			if sc > best {
				best = sc
			}
		}
		// If only Container was given before "#" (e.g. "ResumeOrderHandler#doResume"), match file stem too
		if best == 0 && pq.Package == "" && pq.Container != "" {
			stem := name
			if !isDir {
				if dot := strings.LastIndex(name, "."); dot > 0 {
					stem = name[:dot]
				}
			}
			if sc := FuzzyScore(pq.Container, stem); sc > 0 {
				if sc > best {
					best = sc
				}
			}
		}
	}

	// Direct filename & relative path fuzzy match
	if !pq.HasExplicitMember {
		if s1 := FuzzyScore(pq.Clean, name); s1 > 0 {
			sc := s1 + 80
			if sc > best {
				best = sc
			}
		}
		if s2 := FuzzyScore(pq.Clean, relPath); s2 > 0 {
			sc := s2 + 20
			if sc > best {
				best = sc
			}
		}
		// Also match filename stem cleanly so "ResumeOrderHandler" scores top for "ResumeOrderHandler.java"
		if !isDir {
			if dot := strings.LastIndex(name, "."); dot > 0 {
				if s3 := FuzzyScore(pq.Clean, name[:dot]); s3 > 0 {
					sc := s3 + 110
					if sc > best {
						best = sc
					}
				}
			}
		}
	}

	if best > 0 && !isDir && isLowPrioritySearchExt(name) {
		best -= 140
		if best < 20 {
			best = 20
		}
	}
	return best
}

func (m *Manager) SearchEverywhere(query string, includeSymbols bool, limit int) ([]EverywhereItem, error) {
	scope := "all"
	if !includeSymbols {
		scope = "files"
	}
	return m.SearchEverywhereScoped(query, scope, limit)
}

func (m *Manager) SearchEverywhereScoped(query string, scope string, limit int) ([]EverywhereItem, error) {
	root := m.Root()
	if root == "" {
		return []EverywhereItem{}, nil
	}
	if limit <= 0 {
		limit = 60
	}
	if limit > 300 {
		limit = 300
	}
	scope = strings.ToLower(strings.TrimSpace(scope))
	if scope == "" {
		scope = "all"
	}

	pq := parseEverywhereQuery(query)

	wantFiles := scope == "all" || scope == "files" || scope == "tree"
	wantDirs := scope == "tree"
	wantSymbols := scope == "all" || scope == "symbols" || scope == "classes" || (scope == "tree" && (pq.HasExplicitMember || pq.Package != "" || pq.AltMember != ""))
	onlyClasses := scope == "classes"

	files, dirs, fromCache := m.getSearchSnapshot(wantSymbols)
	items := matchEverywhereSnapshot(pq, scope, limit, wantFiles, wantDirs, wantSymbols, onlyClasses, files, dirs)
	if len(items) == 0 && fromCache && pq.Clean != "" {
		// Auto-heal external disk creations (e.g. Maven codegen, terminal git checkout) with 1 fast incremental refresh
		m.InvalidateSearchIndex()
		files, dirs, _ = m.getSearchSnapshot(wantSymbols)
		items = matchEverywhereSnapshot(pq, scope, limit, wantFiles, wantDirs, wantSymbols, onlyClasses, files, dirs)
	}
	return items, nil
}

func matchEverywhereSnapshot(
	pq parsedEverywhereQuery,
	scope string,
	limit int,
	wantFiles, wantDirs, wantSymbols, onlyClasses bool,
	files, dirs []*indexedFile,
) []EverywhereItem {
	items := make([]EverywhereItem, 0, limit*2)
	seen := make(map[string]struct{}, limit*2)

	if wantDirs {
		for _, d := range dirs {
			sc := scoreFileWithQuery(pq, d.Name, d.RelPath, true)
			if sc <= 0 {
				continue
			}
			key := "dir|" + d.Path
			if _, dup := seen[key]; dup {
				continue
			}
			seen[key] = struct{}{}
			items = append(items, EverywhereItem{
				Kind:    "dir",
				Name:    d.Name,
				Detail:  d.RelPath,
				Path:    d.Path,
				RelPath: d.RelPath,
				IsDir:   true,
				Score:   sc + 30,
			})
		}
	}

	minSymLen := 2
	if scope == "classes" || scope == "symbols" || pq.HasExplicitMember {
		minSymLen = 0
	}

	for _, f := range files {
		if wantFiles {
			sc := scoreFileWithQuery(pq, f.Name, f.RelPath, false)
			if sc > 0 {
				detail := f.RelPath
				if pq.TargetLine > 0 && pq.TargetLineStr != "" {
					detail = f.RelPath + ":" + pq.TargetLineStr
				}
				key := "file|" + f.Path
				if _, dup := seen[key]; !dup {
					seen[key] = struct{}{}
					items = append(items, EverywhereItem{
						Kind:    "file",
						Name:    f.Name,
						Detail:  detail,
						Path:    f.Path,
						RelPath: f.RelPath,
						Line:    pq.TargetLine,
						Score:   sc + 40,
					})
				}
			}
		}

		if wantSymbols && len(f.Symbols) > 0 && len([]rune(pq.Clean)) >= minSymLen {
			for _, sym := range f.Symbols {
				if onlyClasses && !isClassKind(sym.Kind) {
					continue
				}
				ss := scoreSymbolWithQuery(pq, sym, f.RelPath)
				if ss <= 0 {
					continue
				}
				key := "sym|" + sym.Kind + "|" + f.Path + "|" + sym.Name + "|" + strconv.Itoa(sym.Line)
				if _, dup := seen[key]; dup {
					continue
				}
				seen[key] = struct{}{}

				detail := f.RelPath
				if sym.Container != "" && sym.Package != "" {
					detail = sym.Package + "." + sym.Container + " · " + f.RelPath
				} else if sym.Container != "" {
					detail = sym.Container + " · " + f.RelPath
				} else if sym.Package != "" {
					detail = sym.Package + " · " + f.RelPath
				} else if sym.Detail != "" {
					detail = f.RelPath + " " + sym.Detail
				}

				line := sym.Line
				if pq.TargetLine > 0 && pq.FileHint != "" {
					line = pq.TargetLine
				}
				items = append(items, EverywhereItem{
					Kind:      "symbol:" + sym.Kind,
					Name:      sym.Name,
					Detail:    detail,
					Container: sym.Container,
					Package:   sym.Package,
					Path:      f.Path,
					RelPath:   f.RelPath,
					Line:      line,
					Score:     ss,
				})
			}
		}
	}

	sort.Slice(items, func(i, j int) bool {
		if items[i].Score != items[j].Score {
			return items[i].Score > items[j].Score
		}
		if len(items[i].RelPath) != len(items[j].RelPath) {
			return len(items[i].RelPath) < len(items[j].RelPath)
		}
		return items[i].Name < items[j].Name
	})
	if len(items) > limit {
		items = items[:limit]
	}
	return items
}
