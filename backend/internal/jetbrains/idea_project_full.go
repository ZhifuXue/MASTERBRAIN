package jetbrains

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"

	"jetlite-core/internal/netproxy"
)

// FullIdeaProjectConfig captures the complete native configuration of a JetBrains
// (.idea/ + *.iml + .editorconfig + http-client.env.json) project across
// IntelliJ IDEA, PyCharm, WebStorm, GoLand, and DataGrip.
type FullIdeaProjectConfig struct {
	HasIdeaDir           bool                         `json:"hasIdeaDir"`
	ProjectName          string                       `json:"projectName"`
	ModuleIMLPaths       []string                     `json:"moduleImlPaths"`
	JDKName              string                       `json:"jdkName,omitempty"`
	JDKType              string                       `json:"jdkType,omitempty"`
	LanguageLevel        string                       `json:"languageLevel,omitempty"`
	ResolvedJavaHome     string                       `json:"resolvedJavaHome,omitempty"`
	ResolvedPythonBin    string                       `json:"resolvedPythonBin,omitempty"`
	BytecodeTarget       string                       `json:"bytecodeTarget,omitempty"`
	AnnotationProcessing bool                         `json:"annotationProcessing,omitempty"`
	JavacExtraArgs       string                       `json:"javacExtraArgs,omitempty"`
	Maven                MigratedSettings             `json:"maven"`
	MavenActiveProfiles  []string                     `json:"mavenActiveProfiles,omitempty"`
	LinkedPomFiles       []string                     `json:"linkedPomFiles,omitempty"`
	GradleJVM            string                       `json:"gradleJvm,omitempty"`
	DefaultEncoding      string                       `json:"defaultEncoding,omitempty"`
	PropertiesEncoding   string                       `json:"propertiesEncoding,omitempty"`
	FileEncodings        map[string]string            `json:"fileEncodings,omitempty"`
	TabSize              int                          `json:"tabSize,omitempty"`
	InsertSpaces         *bool                        `json:"insertSpaces,omitempty"`
	RightMargin          int                          `json:"rightMargin,omitempty"`
	DefaultEOL           string                       `json:"defaultEol,omitempty"`
	TrimTrailingWS       *bool                        `json:"trimTrailingWhitespace,omitempty"`
	EditorConfigGlobal   map[string]string            `json:"editorConfigGlobal,omitempty"`
	NodeInterpreter      string                       `json:"nodeInterpreter,omitempty"`
	PackageManager       string                       `json:"packageManager,omitempty"`
	PrettierOnSave       bool                         `json:"prettierOnSave,omitempty"`
	ESLintEnabled        bool                         `json:"eslintEnabled,omitempty"`
	VCSMappings          []string                     `json:"vcsMappings,omitempty"`
	HTTPEnvironments     map[string]map[string]string `json:"httpEnvironments,omitempty"`
	HTTPEnvNames         []string                     `json:"httpEnvNames,omitempty"`
}

type HTTPExecOptions struct {
	WorkspaceRoot string            `json:"workspaceRoot,omitempty"`
	FilePath      string            `json:"filePath,omitempty"`
	Environment   string            `json:"environment,omitempty"`
	CursorLine    int               `json:"cursorLine,omitempty"` // 1-based line in .http file
	BlockIndex    int               `json:"blockIndex,omitempty"` // -1 or 0-based request block index
	ExtraVars     map[string]string `json:"extraVars,omitempty"`
}

type HTTPBlockSummary struct {
	Index     int    `json:"index"`
	Title     string `json:"title"`
	Method    string `json:"method"`
	URL       string `json:"url"`
	StartLine int    `json:"startLine"` // 1-based
	EndLine   int    `json:"endLine"`   // 1-based
}

var (
	reModuleTag       = regexp.MustCompile(`<module\b([^>]*)/?>`)
	reXMLAttr         = regexp.MustCompile(`([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"`)
	reVCSMappingTag   = regexp.MustCompile(`<mapping\b([^>]*)/?>`)
	reEncodingFileTag = regexp.MustCompile(`<file\b([^>]*)/?>`)
	reListOptionVal   = regexp.MustCompile(`<option\s+value="([^"]+)"\s*/?>`)
)

func parseXMLAttrsMap(tagAttrs string) map[string]string {
	out := map[string]string{}
	for _, m := range reXMLAttr.FindAllStringSubmatch(tagAttrs, -1) {
		out[m[1]] = m[2]
	}
	return out
}

func expandIdeaPathMacros(raw, projectDir, home string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	s = strings.TrimPrefix(s, "file://")
	s = strings.ReplaceAll(s, "$PROJECT_DIR$", projectDir)
	s = strings.ReplaceAll(s, "$MODULE_DIR$", projectDir)
	if home != "" {
		s = strings.ReplaceAll(s, "$USER_HOME$", home)
		if strings.HasPrefix(s, "~/") {
			s = filepath.Join(home, s[2:])
		}
	}
	return filepath.Clean(filepath.FromSlash(s))
}

// ExtractFullIdeaProject directly reads all standard JetBrains .idea/* files, *.iml files,
// .editorconfig, and http-client.env.json inside root without requiring manual migration.
func (m *Manager) ExtractFullIdeaProject(root string) *FullIdeaProjectConfig {
	home, _ := os.UserHomeDir()
	cfg := &FullIdeaProjectConfig{
		ProjectName:        filepath.Base(root),
		ModuleIMLPaths:     []string{},
		FileEncodings:      map[string]string{},
		EditorConfigGlobal: map[string]string{},
		VCSMappings:        []string{},
	}
	if root == "" {
		return cfg
	}
	ideaDir := filepath.Join(root, ".idea")
	if st, err := os.Stat(ideaDir); err == nil && st.IsDir() {
		cfg.HasIdeaDir = true
	}

	// 1. .idea/.name
	if b, err := os.ReadFile(filepath.Join(ideaDir, ".name")); err == nil {
		if n := strings.TrimSpace(string(b)); n != "" {
			cfg.ProjectName = n
		}
	}

	// 2. .idea/modules.xml + .idea/*.iml + .idea/modules/**/*.iml + root *.iml
	seenIML := map[string]bool{}
	addIML := func(absPath string) {
		if absPath == "" || !strings.HasSuffix(strings.ToLower(absPath), ".iml") {
			return
		}
		clean := filepath.Clean(absPath)
		if seenIML[clean] {
			return
		}
		if info, err := os.Stat(clean); err == nil && !info.IsDir() {
			seenIML[clean] = true
			if rel, err := filepath.Rel(root, clean); err == nil && !strings.HasPrefix(rel, "..") {
				cfg.ModuleIMLPaths = append(cfg.ModuleIMLPaths, filepath.ToSlash(rel))
			} else {
				cfg.ModuleIMLPaths = append(cfg.ModuleIMLPaths, filepath.ToSlash(clean))
			}
		}
	}
	if b, err := os.ReadFile(filepath.Join(ideaDir, "modules.xml")); err == nil {
		for _, mm := range reModuleTag.FindAllStringSubmatch(string(b), -1) {
			attrs := parseXMLAttrsMap(mm[1])
			rawP := attrs["filepath"]
			if rawP == "" {
				rawP = attrs["fileurl"]
			}
			if rawP != "" {
				addIML(expandIdeaPathMacros(rawP, root, home))
			}
		}
	}
	for _, scanDir := range []string{ideaDir, filepath.Join(ideaDir, "modules"), root} {
		_ = filepath.WalkDir(scanDir, func(p string, d os.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if d.IsDir() {
				if p != scanDir {
					name := d.Name()
					if scanDir == root && (strings.HasPrefix(name, ".") || name == "node_modules" || name == "target" || name == "build" || name == "dist" || name == "out" || name == "venv") {
						return filepath.SkipDir
					}
					rel, _ := filepath.Rel(scanDir, p)
					if strings.Count(filepath.ToSlash(rel), "/") > 2 {
						return filepath.SkipDir
					}
				}
				return nil
			}
			if strings.HasSuffix(strings.ToLower(d.Name()), ".iml") {
				addIML(p)
			}
			return nil
		})
	}

	// 3. .idea/misc.xml (ProjectRootManager JDK / Python SDK / languageLevel)
	if b, err := os.ReadFile(filepath.Join(ideaDir, "misc.xml")); err == nil {
		s := string(b)
		if m1 := regexp.MustCompile(`project-jdk-name="([^"]+)"`).FindStringSubmatch(s); m1 != nil {
			cfg.JDKName = strings.TrimSpace(m1[1])
		}
		if m2 := regexp.MustCompile(`project-jdk-type="([^"]+)"`).FindStringSubmatch(s); m2 != nil {
			cfg.JDKType = strings.TrimSpace(m2[1])
		}
		if m3 := regexp.MustCompile(`languageLevel="([^"]+)"`).FindStringSubmatch(s); m3 != nil {
			cfg.LanguageLevel = strings.TrimSpace(m3[1])
		}
	}
	// Also inspect primary .iml for module-level jdkName/jdkType if misc.xml omitted it
	if cfg.JDKName == "" && len(cfg.ModuleIMLPaths) > 0 {
		firstIML := cfg.ModuleIMLPaths[0]
		if !filepath.IsAbs(firstIML) {
			firstIML = filepath.Join(root, filepath.FromSlash(firstIML))
		}
		if b, err := os.ReadFile(firstIML); err == nil {
			s := string(b)
			if m1 := regexp.MustCompile(`jdkName="([^"]+)"`).FindStringSubmatch(s); m1 != nil {
				cfg.JDKName = strings.TrimSpace(m1[1])
			}
			if m2 := regexp.MustCompile(`jdkType="([^"]+)"`).FindStringSubmatch(s); m2 != nil {
				cfg.JDKType = strings.TrimSpace(m2[1])
			}
		}
	}
	if cfg.JDKName != "" || cfg.JDKType != "" {
		jHome, pyBin := m.resolveIdeaSDKPath(root, home, cfg.JDKName, cfg.JDKType)
		cfg.ResolvedJavaHome = jHome
		cfg.ResolvedPythonBin = pyBin
	}

	// 4. .idea/compiler.xml
	if b, err := os.ReadFile(filepath.Join(ideaDir, "compiler.xml")); err == nil {
		s := string(b)
		if tm := regexp.MustCompile(`<project\b[^>]*target="([^"]+)"`).FindStringSubmatch(s); tm != nil {
			cfg.BytecodeTarget = strings.TrimSpace(tm[1])
		} else if mm := regexp.MustCompile(`<module\b[^>]*target="([^"]+)"`).FindStringSubmatch(s); mm != nil {
			cfg.BytecodeTarget = strings.TrimSpace(mm[1])
		}
		if strings.Contains(s, " annotationProcessing") || strings.Contains(s, `<annotationProcessing>`) {
			if regexp.MustCompile(`<profile\b[^>]*enabled="true"`).MatchString(s) {
				cfg.AnnotationProcessing = true
			}
		}
		if extra := extractXMLOption(s, "ADDITIONAL_OPTIONS_STRING"); extra != "" {
			cfg.JavacExtraArgs = extra
		}
	}

	// 5. Maven & Gradle (.idea/workspace.xml, .idea/mavenProjects.xml, .idea/gradle.xml)
	cfg.Maven = ExtractProjectIdeaMavenConfig(root)
	for _, xmlFile := range []string{
		filepath.Join(ideaDir, "mavenProjects.xml"),
		filepath.Join(ideaDir, "workspace.xml"),
	} {
		if b, err := os.ReadFile(xmlFile); err == nil {
			s := string(b)
			if profBlock := regexp.MustCompile(`(?s)<explicitProfiles>(.*?)</explicitProfiles>`).FindStringSubmatch(s); profBlock != nil {
				for _, om := range reListOptionVal.FindAllStringSubmatch(profBlock[1], -1) {
					if v := strings.TrimSpace(om[1]); v != "" {
						cfg.MavenActiveProfiles = append(cfg.MavenActiveProfiles, v)
					}
				}
			}
			if origBlock := regexp.MustCompile(`(?s)<option\s+name="originalFiles">\s*<list>(.*?)</list>`).FindStringSubmatch(s); origBlock != nil {
				for _, om := range reListOptionVal.FindAllStringSubmatch(origBlock[1], -1) {
					p := expandIdeaPathMacros(om[1], root, home)
					if p != "" && fileExists(p) {
						cfg.LinkedPomFiles = append(cfg.LinkedPomFiles, p)
					}
				}
			}
		}
	}
	cfg.MavenActiveProfiles = dedupStrings(cfg.MavenActiveProfiles)
	cfg.LinkedPomFiles = dedupStrings(cfg.LinkedPomFiles)
	if b, err := os.ReadFile(filepath.Join(ideaDir, "gradle.xml")); err == nil {
		if gjvm := extractXMLOption(string(b), "gradleJvm"); gjvm != "" {
			cfg.GradleJVM = gjvm
			if cfg.ResolvedJavaHome == "" && gjvm != "#JAVA_HOME" {
				jHome, _ := m.resolveIdeaSDKPath(root, home, gjvm, "JavaSDK")
				if jHome != "" {
					cfg.ResolvedJavaHome = jHome
				}
			}
		}
	}

	// 6. .idea/vcs.xml
	if b, err := os.ReadFile(filepath.Join(ideaDir, "vcs.xml")); err == nil {
		for _, vm := range reVCSMappingTag.FindAllStringSubmatch(string(b), -1) {
			attrs := parseXMLAttrsMap(vm[1])
			dirAttr, hasDir := attrs["directory"]
			if !hasDir {
				continue
			}
			resolved := root
			if strings.TrimSpace(dirAttr) != "" {
				resolved = expandIdeaPathMacros(dirAttr, root, home)
			}
			if rel, err := filepath.Rel(root, resolved); err == nil && !strings.HasPrefix(rel, "..") {
				sRel := filepath.ToSlash(rel)
				if sRel == "." {
					cfg.VCSMappings = append(cfg.VCSMappings, ".")
				} else {
					cfg.VCSMappings = append(cfg.VCSMappings, sRel)
				}
			} else {
				cfg.VCSMappings = append(cfg.VCSMappings, filepath.ToSlash(resolved))
			}
		}
		cfg.VCSMappings = dedupStrings(cfg.VCSMappings)
	}

	// 7. .idea/encodings.xml
	if b, err := os.ReadFile(filepath.Join(ideaDir, "encodings.xml")); err == nil {
		s := string(b)
		if pm := regexp.MustCompile(`defaultCharsetForPropertiesFiles="([^"]+)"`).FindStringSubmatch(s); pm != nil {
			cfg.PropertiesEncoding = normalizeCharsetName(pm[1])
		}
		for _, fm := range reEncodingFileTag.FindAllStringSubmatch(s, -1) {
			attrs := parseXMLAttrsMap(fm[1])
			u := strings.TrimSpace(attrs["url"])
			cs := normalizeCharsetName(attrs["charset"])
			if cs == "" {
				continue
			}
			if strings.EqualFold(u, "PROJECT") {
				cfg.DefaultEncoding = cs
			} else if u != "" {
				absTarget := expandIdeaPathMacros(u, root, home)
				if rel, err := filepath.Rel(root, absTarget); err == nil && !strings.HasPrefix(rel, "..") {
					cfg.FileEncodings[filepath.ToSlash(rel)] = cs
				}
			}
		}
	}

	// 8. .idea/codeStyles/Project.xml & section-aware .editorconfig
	for _, csPath := range []string{
		filepath.Join(ideaDir, "codeStyles", "Project.xml"),
		filepath.Join(ideaDir, "codeStyleSettings.xml"),
	} {
		if b, err := os.ReadFile(csPath); err == nil {
			s := string(b)
			if v, err := strconv.Atoi(extractXMLOption(s, "INDENT_SIZE")); err == nil && v >= 1 && v <= 16 {
				cfg.TabSize = v
			} else if v, err := strconv.Atoi(extractXMLOption(s, "TAB_SIZE")); err == nil && v >= 1 && v <= 16 && cfg.TabSize == 0 {
				cfg.TabSize = v
			}
			if ut := extractXMLOption(s, "USE_TAB_CHARACTER"); ut != "" {
				ins := !strings.EqualFold(ut, "true")
				cfg.InsertSpaces = &ins
			}
			if rmVal, err := strconv.Atoi(extractXMLOption(s, "RIGHT_MARGIN")); err == nil && rmVal >= 40 && rmVal <= 300 {
				cfg.RightMargin = rmVal
			}
			if ls := extractXMLOption(s, "LINE_SEPARATOR"); ls != "" {
				if strings.Contains(ls, "13") || strings.Contains(ls, "\r") {
					cfg.DefaultEOL = "CRLF"
				} else {
					cfg.DefaultEOL = "LF"
				}
			}
			break
		}
	}
	// Section-aware .editorconfig ([*] applies to global defaults; language sections don't clobber [*])
	if b, err := os.ReadFile(filepath.Join(root, ".editorconfig")); err == nil {
		section := ""
		for _, rawLine := range strings.Split(strings.ReplaceAll(string(b), "\r\n", "\n"), "\n") {
			line := strings.TrimSpace(rawLine)
			if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, ";") {
				continue
			}
			if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
				section = strings.TrimSpace(line[1 : len(line)-1])
				continue
			}
			kv := strings.SplitN(line, "=", 2)
			if len(kv) != 2 {
				continue
			}
			k := strings.ToLower(strings.TrimSpace(kv[0]))
			v := strings.TrimSpace(kv[1])
			if section == "" || section == "*" || section == "**" {
				cfg.EditorConfigGlobal[k] = v
			}
		}
		if v, err := strconv.Atoi(cfg.EditorConfigGlobal["indent_size"]); err == nil && v >= 1 && v <= 16 && cfg.TabSize == 0 {
			cfg.TabSize = v
		}
		if st := strings.ToLower(cfg.EditorConfigGlobal["indent_style"]); (st == "space" || st == "tab") && cfg.InsertSpaces == nil {
			ins := st == "space"
			cfg.InsertSpaces = &ins
		}
		if cs := normalizeCharsetName(cfg.EditorConfigGlobal["charset"]); cs != "" && cfg.DefaultEncoding == "" {
			cfg.DefaultEncoding = cs
		}
		if eol := strings.ToUpper(cfg.EditorConfigGlobal["end_of_line"]); (eol == "LF" || eol == "CRLF") && cfg.DefaultEOL == "" {
			cfg.DefaultEOL = eol
		}
		if tw := strings.ToLower(cfg.EditorConfigGlobal["trim_trailing_whitespace"]); tw == "true" || tw == "false" {
			bVal := tw == "true"
			cfg.TrimTrailingWS = &bVal
		}
	}

	// 9. WebStorm .idea/nodejs.xml, .idea/prettier.xml, .idea/jsLinters/eslint.xml
	for _, nodeXML := range []string{
		filepath.Join(ideaDir, "nodejs.xml"),
		filepath.Join(ideaDir, "workspace.xml"),
	} {
		if b, err := os.ReadFile(nodeXML); err == nil {
			s := string(b)
			if mNode := regexp.MustCompile(`<node-interpreter\s+path="([^"]+)"`).FindStringSubmatch(s); mNode != nil && cfg.NodeInterpreter == "" {
				cand := expandIdeaPathMacros(mNode[1], root, home)
				if fileExists(cand) {
					cfg.NodeInterpreter = cand
				}
			} else if mOpt := extractXMLOption(s, "node-interpreter"); mOpt != "" && cfg.NodeInterpreter == "" {
				cand := expandIdeaPathMacros(mOpt, root, home)
				if fileExists(cand) {
					cfg.NodeInterpreter = cand
				}
			}
			if pm := regexp.MustCompile(`package-manager="([^"]+)"`).FindStringSubmatch(s); pm != nil && cfg.PackageManager == "" {
				cfg.PackageManager = detectPkgMgrName(pm[1])
			} else if pmOpt := extractXMLOption(s, "package-manager"); pmOpt != "" && cfg.PackageManager == "" {
				cfg.PackageManager = detectPkgMgrName(pmOpt)
			}
		}
	}
	if b, err := os.ReadFile(filepath.Join(ideaDir, "prettier.xml")); err == nil {
		s := string(b)
		if strings.EqualFold(extractXMLOption(s, "myRunOnSave"), "true") || strings.EqualFold(extractXMLOption(s, "runOnSave"), "true") {
			cfg.PrettierOnSave = true
		}
	}
	if fileExists(filepath.Join(ideaDir, "jsLinters", "eslint.xml")) {
		cfg.ESLintEnabled = true
	}

	// 10. JetBrains HTTP Client Environments (http-client.env.json + http-client.private.env.json)
	cfg.HTTPEnvironments, cfg.HTTPEnvNames = DiscoverHTTPEnvironments(root, "")
	return cfg
}

func detectPkgMgrName(raw string) string {
	low := strings.ToLower(filepath.Base(strings.TrimSpace(raw)))
	switch {
	case strings.Contains(low, "pnpm"):
		return "pnpm"
	case strings.Contains(low, "yarn"):
		return "yarn"
	case strings.Contains(low, "bun"):
		return "bun"
	case strings.Contains(low, "npm"):
		return "npm"
	default:
		return ""
	}
}

func normalizeCharsetName(raw string) string {
	up := strings.ToUpper(strings.TrimSpace(raw))
	switch up {
	case "", "SYSTEM", "DEFAULT":
		return ""
	case "UTF8", "UTF-8":
		return "UTF-8"
	case "UTF-8-BOM":
		return "UTF-8-BOM"
	case "GBK", "CP936", "MS936", "GB2312":
		return "GBK"
	case "GB18030":
		return "GB18030"
	case "UTF-16LE", "UTF16LE":
		return "UTF-16LE"
	case "UTF-16BE", "UTF16BE", "UTF-16":
		return "UTF-16BE"
	case "ISO-8859-1", "LATIN1", "ISO8859-1", "WINDOWS-1252", "CP1252":
		return "ISO-8859-1"
	default:
		return up
	}
}

func (m *Manager) resolveIdeaSDKPath(root, home, jdkName, jdkType string) (javaHome string, pythonBin string) {
	lowType := strings.ToLower(jdkType)
	lowName := strings.ToLower(jdkName)
	isPy := strings.Contains(lowType, "python") || strings.HasPrefix(lowName, "python") || strings.Contains(lowName, "conda") || strings.Contains(lowName, "venv") || strings.Contains(lowName, "poetry")

	// 1. Check local JetBrains options/jdk.table.xml across installed JetBrains IDEs
	if m != nil && jdkName != "" {
		for _, ide := range m.DiscoverLocalIDEs() {
			if ide.Family != "jetbrains" || ide.ConfigDir == "" {
				continue
			}
			b, err := os.ReadFile(filepath.Join(ide.ConfigDir, "options", "jdk.table.xml"))
			if err != nil {
				continue
			}
			for _, sdk := range parseJetBrainsJDKTable(b, home) {
				if strings.EqualFold(strings.TrimSpace(sdk.Name), jdkName) && sdk.Path != "" {
					if sdk.Kind == "python" && fileExists(sdk.Path) {
						return "", sdk.Path
					}
					if sdk.Kind == "jdk" && dirExists(sdk.Path) {
						return sdk.Path, ""
					}
				}
			}
		}
	}

	if isPy {
		// Workspace virtualenv first
		pyExe := "bin/python"
		if runtime.GOOS == "windows" {
			pyExe = `Scripts\python.exe`
		}
		for _, vdir := range []string{".venv", "venv", "env", ".conda"} {
			cand := filepath.Join(root, vdir, pyExe)
			if fileExists(cand) {
				return "", cand
			}
		}
		// Match Conda / Pyenv environment name extracted from "Python 3.11 (my-env)"
		envName := ""
		if lp := strings.LastIndex(jdkName, "("); lp >= 0 {
			if rp := strings.LastIndex(jdkName, ")"); rp > lp {
				envName = strings.TrimSpace(jdkName[lp+1 : rp])
			}
		}
		if envName != "" && home != "" {
			for _, base := range []string{
				filepath.Join(home, "miniconda3", "envs", envName),
				filepath.Join(home, "anaconda3", "envs", envName),
				filepath.Join(home, ".conda", "envs", envName),
				filepath.Join(home, ".pyenv", "versions", envName),
				filepath.Join(home, ".virtualenvs", envName),
			} {
				cand := filepath.Join(base, pyExe)
				if fileExists(cand) {
					return "", cand
				}
			}
		}
		return "", ""
	}

	// Java SDK resolution by version / name (e.g. "17", "21", "1.8", "corretto-17", "temurin-21")
	verToken := ""
	if vm := regexp.MustCompile(`(1\.8|8|11|17|21|23|24|25)`).FindString(jdkName); vm != "" {
		verToken = vm
		if verToken == "8" {
			verToken = "1.8"
		}
	}
	var jdkRoots []string
	if home != "" {
		jdkRoots = append(jdkRoots,
			filepath.Join(home, ".jdks"),
			filepath.Join(home, ".sdkman", "candidates", "java"),
			filepath.Join(home, "Library", "Java", "JavaVirtualMachines"),
		)
	}
	switch runtime.GOOS {
	case "darwin":
		jdkRoots = append(jdkRoots, "/Library/Java/JavaVirtualMachines", "/opt/homebrew/opt")
	case "windows":
		jdkRoots = append(jdkRoots, `C:\Program Files\Java`, `C:\Program Files\Eclipse Adoptium`, `C:\Program Files\Amazon Corretto`, `C:\Program Files\BellSoft`)
	default:
		jdkRoots = append(jdkRoots, "/usr/lib/jvm")
	}
	javacName := "javac"
	if runtime.GOOS == "windows" {
		javacName = "javac.exe"
	}
	for _, r := range jdkRoots {
		entries, err := os.ReadDir(r)
		if err != nil {
			continue
		}
		for _, e := range entries {
			if !e.IsDir() {
				continue
			}
			en := strings.ToLower(e.Name())
			matchExact := jdkName != "" && strings.EqualFold(e.Name(), jdkName)
			matchVer := verToken != "" && (strings.Contains(en, verToken) || (verToken == "1.8" && strings.Contains(en, "8")))
			if !matchExact && !matchVer {
				continue
			}
			for _, cand := range []string{
				filepath.Join(r, e.Name()),
				filepath.Join(r, e.Name(), "Contents", "Home"),
				filepath.Join(r, e.Name(), "libexec", "openjdk.jdk", "Contents", "Home"),
			} {
				if fileExists(filepath.Join(cand, "bin", javacName)) {
					return cand, ""
				}
			}
		}
	}
	return "", ""
}

// DiscoverHTTPEnvironments loads and merges JetBrains http-client.env.json and http-client.private.env.json.
func DiscoverHTTPEnvironments(root, httpFilePath string) (map[string]map[string]string, []string) {
	merged := map[string]map[string]string{}
	var searchDirs []string
	if root != "" {
		searchDirs = append(searchDirs, root, filepath.Join(root, ".idea", "httpRequests"))
	}
	if httpFilePath != "" {
		abs := httpFilePath
		if !filepath.IsAbs(abs) && root != "" {
			abs = filepath.Join(root, filepath.FromSlash(httpFilePath))
		}
		dir := filepath.Dir(abs)
		if dir != "" && dir != "." {
			searchDirs = append(searchDirs, dir)
		}
	}
	seenDir := map[string]bool{}
	loadEnvJSON := func(p string) {
		b, err := os.ReadFile(p)
		if err != nil {
			return
		}
		var raw map[string]map[string]interface{}
		if err := json.Unmarshal(b, &raw); err != nil {
			return
		}
		for envName, kv := range raw {
			if strings.HasPrefix(envName, "$") {
				continue
			}
			if merged[envName] == nil {
				merged[envName] = map[string]string{}
			}
			for k, v := range kv {
				switch tv := v.(type) {
				case string:
					merged[envName][k] = tv
				case float64, bool:
					merged[envName][k] = fmt.Sprintf("%v", tv)
				}
			}
		}
	}
	for _, d := range searchDirs {
		cd := filepath.Clean(d)
		if seenDir[cd] {
			continue
		}
		seenDir[cd] = true
		loadEnvJSON(filepath.Join(cd, "http-client.env.json"))
		loadEnvJSON(filepath.Join(cd, "http-client.private.env.json"))
	}
	names := make([]string, 0, len(merged))
	for k := range merged {
		names = append(names, k)
	}
	sort.Strings(names)
	return merged, names
}

// ListHTTPBlocks parses an IntelliJ .http / .rest file into individual ### request blocks with 1-based line numbers.
func ListHTTPBlocks(raw string) ([]HTTPBlockSummary, map[string]string) {
	lines := strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n")
	fileVars := map[string]string{}

	type rawBlock struct {
		title     string
		startLine int
		endLine   int
		lines     []string
	}
	var blocks []rawBlock
	cur := rawBlock{title: "Request #1", startLine: 1}
	hasReqLine := false

	flush := func(endLn int) {
		if hasReqLine {
			cur.endLine = endLn
			blocks = append(blocks, cur)
		}
	}

	for idx, l := range lines {
		ln := idx + 1
		t := strings.TrimSpace(l)
		if strings.HasPrefix(t, "###") {
			flush(ln - 1)
			title := strings.TrimSpace(strings.TrimPrefix(t, "###"))
			if title == "" {
				title = fmt.Sprintf("Request #%d", len(blocks)+1)
			}
			cur = rawBlock{title: title, startLine: ln}
			hasReqLine = false
			continue
		}
		if !hasReqLine && strings.HasPrefix(t, "@") && strings.Contains(t, "=") {
			kv := strings.SplitN(strings.TrimPrefix(t, "@"), "=", 2)
			fileVars[strings.TrimSpace(kv[0])] = strings.TrimSpace(kv[1])
			continue
		}
		if !hasReqLine && (t == "" || strings.HasPrefix(t, "#") || strings.HasPrefix(t, "//")) {
			continue
		}
		if !hasReqLine {
			hasReqLine = true
			if cur.startLine == 1 && len(blocks) == 0 {
				cur.startLine = ln
			}
		}
		cur.lines = append(cur.lines, l)
	}
	flush(len(lines))

	out := make([]HTTPBlockSummary, 0, len(blocks))
	for i, b := range blocks {
		method := "GET"
		u := ""
		if len(b.lines) > 0 {
			parts := strings.Fields(strings.TrimSpace(b.lines[0]))
			if len(parts) == 1 {
				u = parts[0]
			} else if len(parts) >= 2 {
				method = strings.ToUpper(parts[0])
				u = parts[1]
			}
		}
		out = append(out, HTTPBlockSummary{
			Index:     i,
			Title:     b.title,
			Method:    method,
			URL:       u,
			StartLine: b.startLine,
			EndLine:   b.endLine,
		})
	}
	return out, fileVars
}

func genUUIDv4() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%s-%s-%s-%s-%s",
		hex.EncodeToString(b[0:4]),
		hex.EncodeToString(b[4:6]),
		hex.EncodeToString(b[6:8]),
		hex.EncodeToString(b[8:10]),
		hex.EncodeToString(b[10:16]),
	)
}

func expandHTTPVariables(text string, vars map[string]string) string {
	reVar := regexp.MustCompile(`\{\{\s*([^}]+?)\s*\}\}`)
	return reVar.ReplaceAllStringFunc(text, func(full string) string {
		m := reVar.FindStringSubmatch(full)
		if len(m) < 2 {
			return full
		}
		key := strings.TrimSpace(m[1])
		switch {
		case key == "$uuid" || key == "$random.uuid":
			return genUUIDv4()
		case key == "$timestamp":
			return strconv.FormatInt(time.Now().Unix(), 10)
		case key == "$isoTimestamp":
			return time.Now().UTC().Format(time.RFC3339)
		case strings.HasPrefix(key, "$randomInt"):
			n, _ := rand.Int(rand.Reader, big.NewInt(10000))
			if n != nil {
				return n.String()
			}
			return "42"
		case strings.HasPrefix(key, "$env."):
			return os.Getenv(strings.TrimPrefix(key, "$env."))
		}
		if v, ok := vars[key]; ok {
			return v
		}
		return full
	})
}

// ExecuteHTTPRequestWithOpts executes an IntelliJ .http / .rest request supporting:
// - Multiple ### request blocks (selecting by CursorLine or BlockIndex without concatenating blocks!)
// - Preserving # and // inside JSON/GraphQL/Markdown request bodies
// - http-client.env.json + http-client.private.env.json environments
// - Dynamic variables ({{$uuid}}, {{$timestamp}}, {{$isoTimestamp}}, {{$randomInt}}, {{$env.VAR}})
// - External file body includes (< ./payload.json) and ignoring > {% ... %} response handler blocks
func ExecuteHTTPRequestWithOpts(raw string, opts HTTPExecOptions) (*HTTPRequestResult, error) {
	norm := strings.ReplaceAll(raw, "\r\n", "\n")
	allLines := strings.Split(norm, "\n")

	vars := map[string]string{}
	if opts.WorkspaceRoot != "" || opts.FilePath != "" {
		envs, names := DiscoverHTTPEnvironments(opts.WorkspaceRoot, opts.FilePath)
		chosen := strings.TrimSpace(opts.Environment)
		if chosen == "" && len(names) > 0 {
			for _, preferred := range []string{"dev", "development", "local"} {
				if _, ok := envs[preferred]; ok {
					chosen = preferred
					break
				}
			}
			if chosen == "" {
				chosen = names[0]
			}
		}
		if chosen != "" {
			for k, v := range envs[chosen] {
				vars[k] = v
			}
		}
	}
	for k, v := range opts.ExtraVars {
		vars[k] = v
	}

	type parsedReq struct {
		startLine int
		endLine   int
		reqLines  []string
	}
	var blocks []parsedReq
	var curLines []string
	curStart := 1
	inReq := false

	flushBlock := func(endLn int) {
		if inReq && len(curLines) > 0 {
			blocks = append(blocks, parsedReq{
				startLine: curStart,
				endLine:   endLn,
				reqLines:  append([]string{}, curLines...),
			})
		}
		curLines = nil
		inReq = false
	}

	for i, l := range allLines {
		ln := i + 1
		t := strings.TrimSpace(l)
		if strings.HasPrefix(t, "###") {
			flushBlock(ln - 1)
			curStart = ln
			continue
		}
		if !inReq {
			if strings.HasPrefix(t, "@") && strings.Contains(t, "=") {
				kv := strings.SplitN(strings.TrimPrefix(t, "@"), "=", 2)
				vars[strings.TrimSpace(kv[0])] = strings.TrimSpace(kv[1])
				continue
			}
			if t == "" || strings.HasPrefix(t, "#") || strings.HasPrefix(t, "//") {
				continue
			}
			inReq = true
			if curStart == 1 && len(blocks) == 0 {
				curStart = ln
			}
		}
		curLines = append(curLines, l)
	}
	flushBlock(len(allLines))

	if len(blocks) == 0 {
		return nil, errors.New("empty HTTP request")
	}

	selected := blocks[0]
	if opts.CursorLine > 0 {
		for _, b := range blocks {
			if opts.CursorLine >= b.startLine && opts.CursorLine <= b.endLine {
				selected = b
				break
			}
		}
	} else if opts.BlockIndex >= 0 && opts.BlockIndex < len(blocks) {
		selected = blocks[opts.BlockIndex]
	}

	// Parse request line + headers (comments allowed before blank line) + raw body (preserve # and //!)
	firstLine := expandHTTPVariables(strings.TrimSpace(selected.reqLines[0]), vars)
	firstParts := strings.Fields(firstLine)
	if len(firstParts) == 0 {
		return nil, errors.New("invalid HTTP request line")
	}
	method := "GET"
	targetURL := firstParts[0]
	if len(firstParts) >= 2 {
		up := strings.ToUpper(firstParts[0])
		switch up {
		case "GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS":
			method = up
			targetURL = firstParts[1]
		}
	}
	if !strings.HasPrefix(strings.ToLower(targetURL), "http://") && !strings.HasPrefix(strings.ToLower(targetURL), "https://") {
		targetURL = "http://" + targetURL
	}

	headers := map[string]string{}
	bodyStart := len(selected.reqLines)
	for i := 1; i < len(selected.reqLines); i++ {
		rawHdr := selected.reqLines[i]
		trimmed := strings.TrimSpace(rawHdr)
		if trimmed == "" {
			bodyStart = i + 1
			break
		}
		if strings.HasPrefix(trimmed, "#") || strings.HasPrefix(trimmed, "//") {
			continue
		}
		if kv := strings.SplitN(rawHdr, ":", 2); len(kv) == 2 {
			hk := strings.TrimSpace(kv[0])
			hv := expandHTTPVariables(strings.TrimSpace(kv[1]), vars)
			headers[hk] = hv
		}
	}

	var bodyLines []string
	inResponseHandler := false
	for i := bodyStart; i < len(selected.reqLines); i++ {
		l := selected.reqLines[i]
		t := strings.TrimSpace(l)
		// Skip JetBrains response handler scripts `> {% ... %}` and response redirect `>> file.json`
		if strings.HasPrefix(t, "> {%") {
			if !strings.Contains(t, "%}") {
				inResponseHandler = true
			}
			continue
		}
		if inResponseHandler {
			if strings.Contains(t, "%}") {
				inResponseHandler = false
			}
			continue
		}
		if strings.HasPrefix(t, ">>") || (strings.HasPrefix(t, "> ") && !strings.HasPrefix(t, ">=")) {
			continue
		}
		bodyLines = append(bodyLines, l)
	}

	bodyStr := strings.TrimSpace(strings.Join(bodyLines, "\n"))
	// Support `< ./payload.json` external file body include
	if strings.HasPrefix(bodyStr, "< ") {
		incRel := strings.TrimSpace(strings.TrimPrefix(bodyStr, "< "))
		baseDir := opts.WorkspaceRoot
		if opts.FilePath != "" {
			fp := opts.FilePath
			if !filepath.IsAbs(fp) && opts.WorkspaceRoot != "" {
				fp = filepath.Join(opts.WorkspaceRoot, filepath.FromSlash(fp))
			}
			baseDir = filepath.Dir(fp)
		}
		if baseDir != "" {
			incPath := incRel
			if !filepath.IsAbs(incPath) {
				incPath = filepath.Join(baseDir, filepath.FromSlash(incRel))
			}
			if b, err := os.ReadFile(incPath); err == nil {
				bodyStr = string(b)
			}
		}
	}
	bodyStr = expandHTTPVariables(bodyStr, vars)

	req, err := http.NewRequest(method, targetURL, strings.NewReader(bodyStr))
	if err != nil {
		return nil, err
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}

	client := netproxy.NewClient(30 * time.Second)
	start := time.Now()
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	respBody, _ := io.ReadAll(io.LimitReader(resp.Body, 5*1024*1024))
	respHeaders := map[string]string{}
	for k, vals := range resp.Header {
		respHeaders[k] = strings.Join(vals, ", ")
	}
	return &HTTPRequestResult{
		Method:     method,
		URL:        targetURL,
		StatusCode: resp.StatusCode,
		Status:     resp.Status,
		DurationMs: time.Since(start).Milliseconds(),
		Headers:    respHeaders,
		Body:       string(respBody),
		SizeBytes:  len(respBody),
	}, nil
}
