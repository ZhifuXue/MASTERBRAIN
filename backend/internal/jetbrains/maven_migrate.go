package jetbrains

import (
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

var (
	reMavenGeneralBlock = regexp.MustCompile(`(?s)<MavenGeneralSettings[^>]*>([\s\S]*?)</MavenGeneralSettings>`)
	reMavenImportBlock  = regexp.MustCompile(`(?s)<MavenImportingSettings[^>]*>([\s\S]*?)</MavenImportingSettings>`)
	reMavenRunnerBlock  = regexp.MustCompile(`(?s)<component\s+name="MavenRunner"[^>]*>([\s\S]*?)</component>`)
	reMavenVersionAttr  = regexp.MustCompile(`mavenHome(?:Name|Path)?="([^"]+)"`)
	rePropJSONStr       = regexp.MustCompile(`"(?:maven\.home|Maven\.Home|mavenHome|mavenHomeName|userSettingsFile|localRepository)"\s*:\s*"([^"]+)"`)
	reLocalRepoTag      = regexp.MustCompile(`(?s)<localRepository>\s*([^<]+?)\s*</localRepository>`)
	reGradleHomeAttr    = regexp.MustCompile(`<option\s+name="gradleHome"\s+value="([^"]+)"`)
	reGradleUserAttr    = regexp.MustCompile(`<option\s+name="serviceDirectoryPath"\s+value="([^"]+)"`)
)

func expandIdeaMacros(raw, home, wsRoot string) string {
	v := strings.TrimSpace(raw)
	if v == "" {
		return ""
	}
	v = strings.ReplaceAll(v, "&quot;", `"`)
	v = strings.ReplaceAll(v, "&amp;", "&")
	v = strings.ReplaceAll(v, `\/`, "/")
	v = strings.ReplaceAll(v, "$USER_HOME$", home)
	v = strings.ReplaceAll(v, "$HOME$", home)
	if wsRoot != "" {
		v = strings.ReplaceAll(v, "$PROJECT_DIR$", wsRoot)
	}
	v = strings.ReplaceAll(v, "$MAVEN_REPOSITORY$", filepath.Join(home, ".m2", "repository"))
	if strings.HasPrefix(v, "~/") || v == "~" {
		v = filepath.Join(home, strings.TrimPrefix(v, "~"))
	}
	// Reject unresolved IntelliJ placeholders like "Bundled (Maven 3)", "USE_WRAPPED_MAVEN", "BUNDLED", "$APPLICATION_HOME_DIR$..."
	lower := strings.ToLower(v)
	if strings.HasPrefix(lower, "bundled") ||
		lower == "wrapper" ||
		strings.Contains(lower, "wrapped") ||
		strings.Contains(lower, "use_maven_wrapper") ||
		strings.Contains(v, "$APPLICATION_") ||
		strings.Contains(v, "$PROJECT_DIR$") {
		return ""
	}
	return filepath.Clean(filepath.FromSlash(v))
}

func isMavenHomeDir(dir string) bool {
	if strings.TrimSpace(dir) == "" {
		return false
	}
	for _, rel := range []string{
		filepath.Join("bin", "mvn"),
		filepath.Join("bin", "mvn.cmd"),
		filepath.Join("bin", "mvn.bat"),
	} {
		if fileExists(filepath.Join(dir, rel)) {
			return true
		}
	}
	return false
}

// InferMavenHomeFromPath walks up 1..3 ancestor directories of a localRepository or settings.xml path
// (e.g. /Users/me/Downloads/apache-maven-3.3.9/repository -> /Users/me/Downloads/apache-maven-3.3.9)
// and returns the directory if it contains bin/mvn(.cmd/.bat).
func InferMavenHomeFromPath(p string) string {
	cur := strings.TrimSpace(p)
	if cur == "" {
		return ""
	}
	cur = filepath.Clean(filepath.FromSlash(cur))
	for i := 0; i < 4; i++ {
		if isMavenHomeDir(cur) {
			return cur
		}
		parent := filepath.Dir(cur)
		if parent == cur || parent == "" || parent == "." || parent == string(filepath.Separator) {
			break
		}
		cur = parent
	}
	return ""
}

func parseMavenSettingsFromXML(xmlText, home, wsRoot string, out *MigratedSettings) bool {
	foundAny := false

	applyGeneral := func(block string) {
		if out.MavenHome == "" {
			for _, key := range []string{"mavenHome", "mavenHomeName", "mavenHomeTypeForPersistence", "mavenHomeForPersistence"} {
				if v := expandIdeaMacros(extractXMLOption(block, key), home, wsRoot); v != "" {
					// Accept absolute path or existing directory/executable; ignore bare display tokens without path sep
					if filepath.IsAbs(v) || strings.Contains(v, string(filepath.Separator)) || isMavenHomeDir(v) {
						out.MavenHome = v
						foundAny = true
						break
					}
				}
			}
		}
		if out.MavenSettingsPath == "" {
			for _, key := range []string{"userSettingsFile", "mavenSettingsFile"} {
				if v := expandIdeaMacros(extractXMLOption(block, key), home, wsRoot); v != "" {
					out.MavenSettingsPath = v
					foundAny = true
					break
				}
			}
		}
		if out.MavenLocalRepo == "" {
			for _, key := range []string{"localRepository", "mavenLocalRepository"} {
				if v := expandIdeaMacros(extractXMLOption(block, key), home, wsRoot); v != "" {
					out.MavenLocalRepo = v
					foundAny = true
					break
				}
			}
		}
		if out.MavenOffline == nil {
			if v := strings.TrimSpace(extractXMLOption(block, "workOffline")); v != "" {
				b := strings.EqualFold(v, "true")
				out.MavenOffline = &b
				foundAny = true
			}
		}
	}

	if blocks := reMavenGeneralBlock.FindAllStringSubmatch(xmlText, -1); len(blocks) > 0 {
		for _, m := range blocks {
			applyGeneral(m[1])
		}
	}
	if strings.Contains(xmlText, "userSettingsFile") || strings.Contains(xmlText, "localRepository") ||
		strings.Contains(xmlText, "mavenHome") || strings.Contains(xmlText, "mavenHomeName") {
		applyGeneral(xmlText)
	}

	if out.MavenHome == "" {
		for _, m := range reMavenVersionAttr.FindAllStringSubmatch(xmlText, -1) {
			if v := expandIdeaMacros(m[1], home, wsRoot); v != "" && (filepath.IsAbs(v) || isMavenHomeDir(v)) {
				out.MavenHome = v
				foundAny = true
				break
			}
		}
	}

	// IntelliJ 2022-2025 PropertiesComponent JSON CDATA blocks inside other.xml / workspace.xml
	if out.MavenHome == "" || out.MavenSettingsPath == "" || out.MavenLocalRepo == "" {
		for _, m := range rePropJSONStr.FindAllStringSubmatch(xmlText, -1) {
			full := strings.ToLower(m[0])
			val := expandIdeaMacros(m[1], home, wsRoot)
			if val == "" {
				continue
			}
			switch {
			case strings.Contains(full, "maven") && strings.Contains(full, "home") && out.MavenHome == "":
				if filepath.IsAbs(val) || isMavenHomeDir(val) {
					out.MavenHome = val
					foundAny = true
				}
			case strings.Contains(full, "settings") && out.MavenSettingsPath == "":
				out.MavenSettingsPath = val
				foundAny = true
			case strings.Contains(full, "localrepository") && out.MavenLocalRepo == "":
				out.MavenLocalRepo = val
				foundAny = true
			}
		}
	}

	if out.MavenVMOptions == "" {
		if m := reMavenImportBlock.FindStringSubmatch(xmlText); m != nil {
			if v := strings.TrimSpace(extractXMLOption(m[1], "vmOptionsForImporter")); v != "" {
				out.MavenVMOptions = v
				foundAny = true
			}
		}
	}
	if out.MavenVMOptions == "" {
		if m := reMavenRunnerBlock.FindStringSubmatch(xmlText); m != nil {
			if v := strings.TrimSpace(extractXMLOption(m[1], "vmOptions")); v != "" {
				out.MavenVMOptions = v
				foundAny = true
			}
		}
	}

	if out.GradleHome == "" {
		if m := reGradleHomeAttr.FindStringSubmatch(xmlText); m != nil {
			if v := expandIdeaMacros(m[1], home, wsRoot); v != "" {
				out.GradleHome = v
				foundAny = true
			}
		}
	}
	if out.GradleUserHome == "" {
		if m := reGradleUserAttr.FindStringSubmatch(xmlText); m != nil {
			if v := expandIdeaMacros(m[1], home, wsRoot); v != "" {
				out.GradleUserHome = v
				foundAny = true
			}
		}
	}

	return foundAny
}

func parseLocalRepoFromSettingsXML(settingsPath, home string) string {
	if !fileExists(settingsPath) {
		return ""
	}
	b, err := os.ReadFile(settingsPath)
	if err != nil {
		return ""
	}
	// Strip XML comments so commented-out <localRepository> examples don't falsely match!
	txt := regexp.MustCompile(`(?s)<!--.*?-->`).ReplaceAllString(string(StripBOM(b)), "")
	if m := reLocalRepoTag.FindStringSubmatch(txt); m != nil {
		return expandIdeaMacros(m[1], home, "")
	}
	return ""
}

func appendSortedWorkspaceXMLs(wsCacheDir string, limit int, dst *[]string) {
	entries, err := os.ReadDir(wsCacheDir)
	if err != nil {
		return
	}
	type wsFile struct {
		path  string
		mtime int64
	}
	var list []wsFile
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(strings.ToLower(e.Name()), ".xml") {
			if info, iErr := e.Info(); iErr == nil {
				list = append(list, wsFile{path: filepath.Join(wsCacheDir, e.Name()), mtime: info.ModTime().UnixNano()})
			}
		}
	}
	sort.Slice(list, func(i, j int) bool { return list[i].mtime > list[j].mtime })
	for i, wf := range list {
		if i >= limit {
			break
		}
		*dst = append(*dst, wf.path)
	}
}

// extractJetBrainsMavenGradleSettings reads IntelliJ IDEA Maven & Gradle settings in priority order:
// 1) Active project's .idea/workspace.xml, .idea/misc.xml, .idea/gradle.xml
// 2) Global IntelliJ defaults: options/project.default.xml, options/maven.xml, options/mavenVersion.xml, options/other.xml, options/gradle.settings.xml
// 3) Per-project cached IntelliJ workspace XML files in <cfgDir>/workspace/*.xml (newest first)
// 4) Recent IntelliJ projects' <proj>/.idea/workspace.xml & sibling IntelliJ IDEA config versions
// 5) Ancestor bin/mvn inference from <localRepository> / settings.xml + MAVEN_HOME / ~/.m2/settings.xml fallback
func extractJetBrainsMavenGradleSettings(cfgDir, optDir, wsRoot, home string, recentProjects []string, out *MigratedSettings) {
	var xmlCandidates []string

	// Priority 1: Currently opened project's .idea/ XML files
	if wsRoot != "" {
		ideaDir := filepath.Join(wsRoot, ".idea")
		xmlCandidates = append(xmlCandidates,
			filepath.Join(ideaDir, "workspace.xml"),
			filepath.Join(ideaDir, "misc.xml"),
			filepath.Join(ideaDir, "gradle.xml"),
		)
	}

	// Priority 2: IntelliJ global options/ XML files
	if optDir != "" {
		xmlCandidates = append(xmlCandidates,
			filepath.Join(optDir, "project.default.xml"),
			filepath.Join(optDir, "maven.xml"),
			filepath.Join(optDir, "mavenVersion.xml"),
			filepath.Join(optDir, "other.xml"),
			filepath.Join(optDir, "gradle.settings.xml"),
			filepath.Join(optDir, "applicationLibraries.xml"),
		)
	}

	// Priority 3: IntelliJ per-project workspace cache (<cfgDir>/workspace/*.xml), newest modified first!
	if cfgDir != "" {
		appendSortedWorkspaceXMLs(filepath.Join(cfgDir, "workspace"), 50, &xmlCandidates)
	}

	// Priority 4: Recent projects' .idea/workspace.xml & .idea/misc.xml
	for i, rp := range recentProjects {
		if i >= 25 {
			break
		}
		if rp == "" || rp == wsRoot {
			continue
		}
		xmlCandidates = append(xmlCandidates,
			filepath.Join(rp, ".idea", "workspace.xml"),
			filepath.Join(rp, ".idea", "misc.xml"),
			filepath.Join(rp, ".idea", "gradle.xml"),
		)
	}

	// Priority 5: Sibling IntelliJ IDEA versions in the same JetBrains parent folder (newest first)
	if cfgDir != "" {
		parent := filepath.Dir(cfgDir)
		if entries, err := os.ReadDir(parent); err == nil {
			var sibDirs []string
			for _, e := range entries {
				if !e.IsDir() {
					continue
				}
				name := e.Name()
				if strings.HasPrefix(name, "IntelliJIdea") || strings.HasPrefix(name, "IdeaIC") {
					full := filepath.Join(parent, name)
					if filepath.Clean(full) != filepath.Clean(cfgDir) {
						sibDirs = append(sibDirs, full)
					}
				}
			}
			sort.Sort(sort.Reverse(sort.StringSlice(sibDirs)))
			for _, sib := range sibDirs {
				sibOpt := filepath.Join(sib, "options")
				xmlCandidates = append(xmlCandidates,
					filepath.Join(sibOpt, "project.default.xml"),
					filepath.Join(sibOpt, "maven.xml"),
					filepath.Join(sibOpt, "mavenVersion.xml"),
					filepath.Join(sibOpt, "other.xml"),
				)
				appendSortedWorkspaceXMLs(filepath.Join(sib, "workspace"), 15, &xmlCandidates)
			}
		}
	}

	seen := map[string]bool{}
	for _, f := range xmlCandidates {
		clean := filepath.Clean(f)
		if seen[clean] || !fileExists(clean) {
			continue
		}
		seen[clean] = true
		b, err := os.ReadFile(clean)
		if err != nil {
			continue
		}
		parseMavenSettingsFromXML(string(StripBOM(b)), home, wsRoot, out)
		if out.MavenHome != "" && out.MavenSettingsPath != "" && out.MavenLocalRepo != "" && out.GradleHome != "" {
			break
		}
	}

	// Fallback: Check standard Maven env vars & ~/.m2/settings.xml
	if out.MavenHome == "" {
		for _, envName := range []string{"MAVEN_HOME", "M2_HOME"} {
			if v := strings.TrimSpace(os.Getenv(envName)); v != "" && dirExists(v) {
				out.MavenHome = v
				break
			}
		}
	}
	if out.MavenSettingsPath == "" {
		m2Settings := filepath.Join(home, ".m2", "settings.xml")
		if fileExists(m2Settings) {
			out.MavenSettingsPath = m2Settings
		} else if out.MavenHome != "" && fileExists(filepath.Join(out.MavenHome, "conf", "settings.xml")) {
			out.MavenSettingsPath = filepath.Join(out.MavenHome, "conf", "settings.xml")
		}
	}
	if out.MavenLocalRepo == "" && out.MavenSettingsPath != "" {
		if parsedRepo := parseLocalRepoFromSettingsXML(out.MavenSettingsPath, home); parsedRepo != "" {
			out.MavenLocalRepo = parsedRepo
		}
	}
	// Smart ancestor Maven Home inference: e.g., localRepository = /Users/me/Downloads/apache-maven-3.3.9/repository
	// -> automatically discovers Maven Home = /Users/me/Downloads/apache-maven-3.3.9 if bin/mvn exists there!
	if out.MavenHome == "" && out.MavenLocalRepo != "" {
		if inferred := InferMavenHomeFromPath(out.MavenLocalRepo); inferred != "" {
			out.MavenHome = inferred
		}
	}
	if out.MavenHome == "" && out.MavenSettingsPath != "" {
		if inferred := InferMavenHomeFromPath(out.MavenSettingsPath); inferred != "" {
			out.MavenHome = inferred
		}
	}
	if out.MavenLocalRepo == "" && dirExists(filepath.Join(home, ".m2", "repository")) {
		out.MavenLocalRepo = filepath.Join(home, ".m2", "repository")
	}

	// Also register discovered Maven Home as an imported SDK
	if out.MavenHome != "" {
		out.SDKs = append(out.SDKs, MigratedSDK{
			Name:   "Maven (" + filepath.Base(out.MavenHome) + ")",
			Kind:   "maven",
			Path:   out.MavenHome,
			Source: "jetbrains",
		})
	}
}

// ExtractProjectIdeaMavenConfig reads Maven/Gradle settings directly from a workspace's .idea/ folder
// (used automatically when opening an existing IntelliJ project so corporate settings.xml is honored immediately).
func ExtractProjectIdeaMavenConfig(wsRoot string) MigratedSettings {
	var out MigratedSettings
	if strings.TrimSpace(wsRoot) == "" {
		return out
	}
	home, _ := os.UserHomeDir()
	ideaDir := filepath.Join(wsRoot, ".idea")
	for _, f := range []string{
		filepath.Join(ideaDir, "workspace.xml"),
		filepath.Join(ideaDir, "misc.xml"),
		filepath.Join(ideaDir, "gradle.xml"),
	} {
		if fileExists(f) {
			if b, err := os.ReadFile(f); err == nil {
				parseMavenSettingsFromXML(string(StripBOM(b)), home, wsRoot, &out)
			}
		}
	}
	if out.MavenLocalRepo == "" && out.MavenSettingsPath != "" {
		out.MavenLocalRepo = parseLocalRepoFromSettingsXML(out.MavenSettingsPath, home)
	}
	if out.MavenHome == "" && out.MavenLocalRepo != "" {
		out.MavenHome = InferMavenHomeFromPath(out.MavenLocalRepo)
	}
	if out.MavenHome == "" && out.MavenSettingsPath != "" {
		out.MavenHome = InferMavenHomeFromPath(out.MavenSettingsPath)
	}
	return out
}

// DiscoverBestJetBrainsMavenConfig scans all detected local JetBrains IntelliJ installations + active workspace .idea/
// and extracts Maven Home, User settings.xml, Local Repository, VM Options, Gradle Home, and JDK (JavaHome).
func (m *Manager) DiscoverBestJetBrainsMavenConfig(wsRoot string) (MigratedSettings, string) {
	home, _ := os.UserHomeDir()
	var out MigratedSettings
	ides := m.DiscoverLocalIDEs()

	// Prefer IntelliJ IDEA installations newest-first, then other JetBrains products
	var jbIDEs []DetectedIDE
	for _, ide := range ides {
		if ide.Family == "jetbrains" {
			jbIDEs = append(jbIDEs, ide)
		}
	}
	sort.SliceStable(jbIDEs, func(i, j int) bool {
		iIdea := strings.Contains(strings.ToLower(jbIDEs[i].Product), "intellij")
		jIdea := strings.Contains(strings.ToLower(jbIDEs[j].Product), "intellij")
		if iIdea != jIdea {
			return iIdea
		}
		return jbIDEs[i].Version > jbIDEs[j].Version
	})

	sourceLabel := "Local Environment / .m2"
	if len(jbIDEs) > 0 {
		best := jbIDEs[0]
		sourceLabel = strings.TrimSpace(best.Product + " " + best.Version)
		optDir := filepath.Join(best.ConfigDir, "options")
		recent := collectJetBrainsRecentProjects(optDir, home)
		if b, err := os.ReadFile(filepath.Join(optDir, "jdk.table.xml")); err == nil {
			for _, sdk := range parseJetBrainsJDKTable(StripBOM(b), home) {
				if sdk.Kind == "jdk" && out.JavaHome == "" && dirExists(sdk.Path) {
					out.JavaHome = sdk.Path
					out.SDKs = append(out.SDKs, sdk)
				}
			}
		}
		extractJetBrainsMavenGradleSettings(best.ConfigDir, optDir, wsRoot, home, recent, &out)
	} else {
		extractJetBrainsMavenGradleSettings("", "", wsRoot, home, nil, &out)
	}
	return out, sourceLabel
}
