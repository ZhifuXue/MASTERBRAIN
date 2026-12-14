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
	reMavenVersionAttr  = regexp.MustCompile(`mavenHome="([^"]+)"`)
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
	v = strings.ReplaceAll(v, "$USER_HOME$", home)
	v = strings.ReplaceAll(v, "$HOME$", home)
	if wsRoot != "" {
		v = strings.ReplaceAll(v, "$PROJECT_DIR$", wsRoot)
	}
	v = strings.ReplaceAll(v, "$MAVEN_REPOSITORY$", filepath.Join(home, ".m2", "repository"))
	if strings.HasPrefix(v, "~/") || v == "~" {
		v = filepath.Join(home, strings.TrimPrefix(v, "~"))
	}
	// Reject unresolved IntelliJ placeholders like "Bundled (Maven 3)", "USE_WRAPPED_MAVEN", "$APPLICATION_HOME_DIR$..."
	lower := strings.ToLower(v)
	if strings.HasPrefix(lower, "bundled") ||
		strings.Contains(lower, "wrapped") ||
		strings.Contains(lower, "wrapper") ||
		strings.Contains(v, "$APPLICATION_") ||
		strings.Contains(v, "$PROJECT_DIR$") {
		return ""
	}
	return filepath.Clean(filepath.FromSlash(v))
}

func parseMavenSettingsFromXML(xmlText, home, wsRoot string, out *MigratedSettings) bool {
	foundAny := false

	applyGeneral := func(block string) {
		if out.MavenHome == "" {
			for _, key := range []string{"mavenHome", "mavenHomeTypeForPersistence"} {
				if v := expandIdeaMacros(extractXMLOption(block, key), home, wsRoot); v != "" {
					out.MavenHome = v
					foundAny = true
					break
				}
			}
		}
		if out.MavenSettingsPath == "" {
			if v := expandIdeaMacros(extractXMLOption(block, "userSettingsFile"), home, wsRoot); v != "" {
				out.MavenSettingsPath = v
				foundAny = true
			}
		}
		if out.MavenLocalRepo == "" {
			if v := expandIdeaMacros(extractXMLOption(block, "localRepository"), home, wsRoot); v != "" {
				out.MavenLocalRepo = v
				foundAny = true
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
	} else if strings.Contains(xmlText, "userSettingsFile") || strings.Contains(xmlText, "localRepository") || strings.Contains(xmlText, "mavenHome") {
		applyGeneral(xmlText)
	}

	if out.MavenHome == "" {
		if m := reMavenVersionAttr.FindStringSubmatch(xmlText); m != nil {
			if v := expandIdeaMacros(m[1], home, wsRoot); v != "" {
				out.MavenHome = v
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

// extractJetBrainsMavenGradleSettings reads IntelliJ IDEA Maven & Gradle settings in priority order:
// 1) Active project's .idea/workspace.xml, .idea/misc.xml, .idea/gradle.xml
// 2) Global IntelliJ defaults: options/project.default.xml, options/mavenVersion.xml, options/other.xml, options/gradle.settings.xml
// 3) Per-project cached IntelliJ workspace XML files in <cfgDir>/workspace/*.xml (newest first)
// 4) Environment variables (M2_HOME / MAVEN_HOME) & ~/.m2/settings.xml + <localRepository> fallback
func extractJetBrainsMavenGradleSettings(cfgDir, optDir, wsRoot, home string, out *MigratedSettings) {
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
	xmlCandidates = append(xmlCandidates,
		filepath.Join(optDir, "project.default.xml"),
		filepath.Join(optDir, "mavenVersion.xml"),
		filepath.Join(optDir, "other.xml"),
		filepath.Join(optDir, "gradle.settings.xml"),
		filepath.Join(optDir, "applicationLibraries.xml"),
	)

	// Priority 3: IntelliJ per-project workspace cache (<cfgDir>/workspace/*.xml), newest modified first!
	wsCacheDir := filepath.Join(cfgDir, "workspace")
	if entries, err := os.ReadDir(wsCacheDir); err == nil {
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
			if i >= 40 {
				break
			}
			xmlCandidates = append(xmlCandidates, wf.path)
		}
	}

	for _, f := range xmlCandidates {
		if !fileExists(f) {
			continue
		}
		b, err := os.ReadFile(f)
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
		// Check <MavenHome>/conf/settings.xml and ~/.m2/settings.xml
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
	return out
}
