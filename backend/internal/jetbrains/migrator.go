package jetbrains

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"jetlite-core/internal/netproxy"
)

// ==================== DISCOVERED LOCAL IDE INSTALLATIONS ====================

type DetectedIDE struct {
	ID             string `json:"id"`
	Family         string `json:"family"` // "jetbrains", "vscode", "eclipse"
	Product        string `json:"product"`
	Version        string `json:"version,omitempty"`
	ConfigDir      string `json:"configDir"`
	PluginsDir     string `json:"pluginsDir,omitempty"`
	PluginCount    int    `json:"pluginCount"`
	HasSettings    bool   `json:"hasSettings"`
	HasKeymap      bool   `json:"hasKeymap"`
	HasThemes      bool   `json:"hasThemes"`
	HasTemplates   bool   `json:"hasTemplates"`
	HasRecent      bool   `json:"hasRecent"`
	HasDataSources bool   `json:"hasDataSources"`
	HasSDKs        bool   `json:"hasSdks"`
}

// ==================== COMPREHENSIVE MIGRATION REPORT ====================

type MigratedKeybinding struct {
	Source  string `json:"source"`
	Key     string `json:"key"`
	Command string `json:"command"`
	When    string `json:"when,omitempty"`
}

type MigratedSDK struct {
	Name    string `json:"name"`
	Kind    string `json:"kind"` // "jdk", "python", "maven", "gradle", "node"
	Path    string `json:"path"`
	Version string `json:"version,omitempty"`
	Source  string `json:"source"`
}

type MigratedDataSource struct {
	Name            string `json:"name"`
	Driver          string `json:"driver"` // "sqlite", "postgres", "mysql"
	Host            string `json:"host,omitempty"`
	Port            int    `json:"port,omitempty"`
	Database        string `json:"database"`
	Username        string `json:"username,omitempty"`
	Password        string `json:"password,omitempty"`
	SSLMode         string `json:"sslMode,omitempty"`
	ReadOnly        bool   `json:"readOnly,omitempty"`
	HasStoredSecret bool   `json:"hasStoredSecret,omitempty"`
	Scope           string `json:"scope,omitempty"`
	Source          string `json:"source"`
}

type MigratedSettings struct {
	ActiveTheme       string               `json:"activeTheme,omitempty"`
	Keymap            string               `json:"keymap,omitempty"`
	FontFamily        string               `json:"fontFamily,omitempty"`
	FontSize          int                  `json:"fontSize,omitempty"`
	LineHeight        float64              `json:"lineHeight,omitempty"`
	TabSize           int                  `json:"tabSize,omitempty"`
	InsertSpaces      *bool                `json:"insertSpaces,omitempty"`
	WordWrap          string               `json:"wordWrap,omitempty"`
	Minimap           *bool                `json:"minimap,omitempty"`
	FormatOnSave      bool                 `json:"formatOnSave,omitempty"`
	AutoSave          string               `json:"autoSave,omitempty"`
	TrimTrailingWS    bool                 `json:"trimTrailingWhitespace,omitempty"`
	Encoding          string               `json:"encoding,omitempty"`
	DefaultEOL        string               `json:"defaultEol,omitempty"`
	TerminalShell     string               `json:"terminalShell,omitempty"`
	PythonInterpreter string               `json:"pythonInterpreter,omitempty"`
	JavaHome          string               `json:"javaHome,omitempty"`
	MavenHome         string               `json:"mavenHome,omitempty"`
	MavenSettingsPath string               `json:"mavenSettingsPath,omitempty"`
	MavenLocalRepo    string               `json:"mavenLocalRepo,omitempty"`
	MavenVMOptions    string               `json:"mavenVmOptions,omitempty"`
	MavenOffline      *bool                `json:"mavenOffline,omitempty"`
	GradleHome        string               `json:"gradleHome,omitempty"`
	GradleUserHome    string               `json:"gradleUserHome,omitempty"`
	GitPath           string               `json:"gitPath,omitempty"`
	HTTPProxy         string               `json:"httpProxy,omitempty"`
	ExcludedGlobs     []string             `json:"excludedGlobs,omitempty"`
	FileAssociations  map[string]string    `json:"fileAssociations,omitempty"`
	Keybindings       []MigratedKeybinding `json:"keybindings,omitempty"`
	SDKs              []MigratedSDK        `json:"sdks,omitempty"`
}

type MigrationRequest struct {
	Family          string `json:"family"` // "jetbrains", "vscode", "eclipse"
	Product         string `json:"product,omitempty"`
	ConfigDir       string `json:"configDir"`
	PluginsDir      string `json:"pluginsDir,omitempty"`
	WorkspaceRoot   string `json:"workspaceRoot,omitempty"`
	ImportSettings  bool   `json:"importSettings"`
	ImportPlugins   bool   `json:"importPlugins"`
	ImportThemes    bool   `json:"importThemes"`
	ImportTemplates bool   `json:"importTemplates"`
	ImportRecent    bool   `json:"importRecent"`
	ImportDB        bool   `json:"importDb"`
}

type MigrationReport struct {
	SourceFamily     string               `json:"sourceFamily"`
	SourceProduct    string               `json:"sourceProduct"`
	ConfigDir        string               `json:"configDir"`
	PluginsDir       string               `json:"pluginsDir,omitempty"`
	MigratedAt       string               `json:"migratedAt"`
	Settings         MigratedSettings     `json:"settings"`
	ImportedThemes   []ImportedTheme      `json:"importedThemes"`
	ImportedPlugins  []PluginManifest     `json:"importedPlugins"`
	TemplatesAdded   int                  `json:"templatesAdded"`
	RecentProjects   []string             `json:"recentProjects"`
	DataSources      []MigratedDataSource `json:"dataSources"`
	SummaryItems     []string             `json:"summaryItems"`
	Warnings         []string             `json:"warnings,omitempty"`
}

// ==================== MARKETPLACE MODELS ====================

type MarketplaceItem struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Namespace   string `json:"namespace,omitempty"`
	Version     string `json:"version"`
	Description string `json:"description"`
	Author      string `json:"author,omitempty"`
	Source      string `json:"source"` // "open-vsx", "jb-marketplace"
	DownloadURL string `json:"downloadUrl"`
	IconURL     string `json:"iconUrl,omitempty"`
	Downloads   int    `json:"downloads,omitempty"`
}

// ==================== NATIVE CAPABILITY MAPPING ====================

type pluginCompatRule struct {
	Match  string
	Status string
	Note   string
	Caps   []string
}

var nativePluginCompatRules = []pluginCompatRule{
	{"dongboot", "native-built-in", "已由 MASTERBRAIN 原生接管 DongBoot Git 待提交区「AI总结」与「AI扫描」按钮并同步网关配置", []string{"ai", "git", "commit-msg", "ai-scan", "dongboot"}},
	{"dong-boot", "native-built-in", "已由 MASTERBRAIN 原生接管 DongBoot Git 待提交区「AI总结」与「AI扫描」按钮并同步网关配置", []string{"ai", "git", "commit-msg", "ai-scan", "dongboot"}},
	{"dong_boot", "native-built-in", "已由 MASTERBRAIN 原生接管 DongBoot Git 待提交区「AI总结」与「AI扫描」按钮并同步网关配置", []string{"ai", "git", "commit-msg", "ai-scan", "dongboot"}},
	{"devhelper", "native-built-in", "已由 MASTERBRAIN 原生接管京东 DevHelper AI 提交信息生成、提交规范模板与研发效率工具", []string{"ai", "git", "commit-msg", "devtools"}},
	{"joycode", "native-built-in", "已由 MASTERBRAIN 原生兼容京东 JoyCode 智能编程助手、AI Commit 与网关授权同步", []string{"ai", "git", "commit-msg"}},
	{"joycoder", "native-built-in", "已由 MASTERBRAIN 原生兼容京东 JoyCoder 智能编码助手与 AI Commit", []string{"ai", "git", "commit-msg"}},
	{"git-commit-message-helper", "native-built-in", "已由 MASTERBRAIN 原生接管 Git Commit 规范模板与 AI 提交信息生成", []string{"ai", "git", "commit-msg"}},
	{"commit-message-helper", "native-built-in", "已由 MASTERBRAIN 原生接管 Git Commit 规范模板与 AI 提交信息生成", []string{"ai", "git", "commit-msg"}},
	{"git-commit-template", "native-built-in", "已由 MASTERBRAIN 原生接管 Git Commit 规范模板与 AI 提交信息生成", []string{"ai", "git", "commit-msg"}},
	{"aicommit", "native-built-in", "已由 MASTERBRAIN 原生接管 Git Commit 规范模板与 AI 提交信息生成", []string{"ai", "git", "commit-msg"}},
	{"ai-commit", "native-built-in", "已由 MASTERBRAIN 原生接管 Git Commit 规范模板与 AI 提交信息生成", []string{"ai", "git", "commit-msg"}},
	{"lingma", "native-built-in", "已由 MASTERBRAIN AI Hub 与 AI Commit 引擎原生兼容接管", []string{"ai", "commit-msg"}},
	{"tongyi", "native-built-in", "已由 MASTERBRAIN AI Hub 与 AI Commit 引擎原生兼容接管", []string{"ai", "commit-msg"}},
	{"codegeex", "native-built-in", "已由 MASTERBRAIN AI Hub 与 AI Commit 引擎原生兼容接管", []string{"ai", "commit-msg"}},
	{"marscode", "native-built-in", "已由 MASTERBRAIN AI Hub 与 AI Commit 引擎原生兼容接管", []string{"ai", "commit-msg"}},
	{"fitten", "native-built-in", "已由 MASTERBRAIN AI Hub 与 AI Commit 引擎原生兼容接管", []string{"ai", "commit-msg"}},
	{"comate", "native-built-in", "已由 MASTERBRAIN AI Hub 与 AI Commit 引擎原生兼容接管", []string{"ai", "commit-msg"}},
	{"gittoolbox", "native-built-in", "已由 JetLite 内置行内 Git Blame / 分支状态 / 提交图谱原生接管", []string{"git", "blame"}},
	{"gitlens", "native-built-in", "已由 JetLite 内置 Git Blame / Side-by-Side Diff / 历史追溯原生接管", []string{"git", "blame"}},
	{"eamodio.gitlens", "native-built-in", "已由 JetLite 内置 Git Blame / 历史 / Diff 原生接管", []string{"git", "blame"}},
	{"database", "native-built-in", "已由 JetLite 内置 DataGrip 级多库客户端 (SQLite/PG/MySQL) 原生接管", []string{"database", "sql"}},
	{"sqltools", "native-built-in", "已由 JetLite 内置数据库与 SQL 补全引擎原生接管", []string{"database", "sql"}},
	{"maven", "native-built-in", "已由 JetLite 内置 Maven 树形构建与依赖解析器原生接管", []string{"maven", "java"}},
	{"gradle", "native-built-in", "已由 JetLite 内置 Gradle 任务解析器原生接管", []string{"gradle", "java"}},
	{"python", "native-built-in", "已由 JetLite 内置 PyCharm 级 venv/conda/pytest/ruff 工具链原生接管", []string{"python"}},
	{"rest-client", "native-built-in", "已由 JetLite 内置 IntelliJ .http REST 客户端原生接管", []string{"http"}},
	{"humao.rest-client", "native-built-in", "已由 JetLite 内置 .http REST 客户端原生接管", []string{"http"}},
	{"stringmanipulation", "native-built-in", "已由 JetLite 内置驼峰/下划线转换与行排序工具原生接管", []string{"editor"}},
	{"rainbow", "native-built-in", "已由 JetLite Monaco 彩虹括号着色原生接管", []string{"editor"}},
	{"todo", "native-built-in", "已由 JetLite 内置 TODO/FIXME/BUG 全局扫描器原生接管", []string{"editor"}},
	{"lombok", "native-built-in", "已由 JetLite 实体代码生成与 Java 符号索引兼容支持", []string{"java"}},
	{"copilot", "native-built-in", "已由 JetLite AI Hub (DeepSeek/豆包/MiniMax/Claude/Codex/Antigravity) 原生接管", []string{"ai"}},
	{"cline", "native-built-in", "已由 JetLite AI Hub + Diff & Apply 原生接管", []string{"ai"}},
	{"continue", "native-built-in", "已由 JetLite AI Hub + 多模型流式对话原生接管", []string{"ai"}},
	{"compare", "native-built-in", "已由 JetLite 内置 Beyond Compare 文件夹/文本/Hex 对比套件原生接管", []string{"compare"}},
	{"theme", "theme-active", "配色主题已自动解析并导入 JetLite 主题库", []string{"theme"}},
	{"color", "theme-active", "配色方案已自动解析并导入 JetLite 主题库", []string{"theme"}},
	{"keymap", "native-built-in", "快捷键映射已同步至 JetLite 多生态快捷键系统", []string{"keymap"}},
	{"snippet", "snippets-active", "代码片段已导入 Monaco Live Templates", []string{"snippets"}},
}

func classifyPluginCompat(id, name, desc string, caps []string) (string, string, []string) {
	hasTheme, hasSnip, hasLang := false, false, false
	for _, c := range caps {
		switch c {
		case "theme":
			hasTheme = true
		case "snippets":
			hasSnip = true
		case "language":
			hasLang = true
		}
	}
	if hasTheme {
		return "theme-active", "主题配色已自动提取并安装至 JetLite，可立即切换", caps
	}
	if hasSnip {
		return "snippets-active", "代码片段已自动提取并注入 Monaco 补全引擎", caps
	}
	hay := strings.ToLower(id + " " + name + " " + desc)
	for _, r := range nativePluginCompatRules {
		if strings.Contains(hay, r.Match) {
			merged := append([]string{}, caps...)
			merged = append(merged, r.Caps...)
			return r.Status, r.Note, dedupStrings(merged)
		}
	}
	if hasLang {
		return "language-active", "文件后缀与语法高亮关联已同步至 JetLite", caps
	}
	return "imported", "插件清单已完整同步并记录至 JetLite 兼容注册表", caps
}

func dedupStrings(in []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, s := range in {
		s = strings.TrimSpace(s)
		if s == "" || seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	return out
}

func dirExists(p string) bool {
	if p == "" {
		return false
	}
	st, err := os.Stat(p)
	return err == nil && st.IsDir()
}

func fileExists(p string) bool {
	if p == "" {
		return false
	}
	st, err := os.Stat(p)
	return err == nil && !st.IsDir()
}

func countEntries(dir string) int {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return 0
	}
	n := 0
	for _, e := range entries {
		if !strings.HasPrefix(e.Name(), ".") {
			n++
		}
	}
	return n
}

// ==================== 1. AUTO-DISCOVER LOCAL IDEs (macOS / Windows / Linux) ====================

func (m *Manager) DiscoverLocalIDEs() []DetectedIDE {
	home, _ := os.UserHomeDir()
	var results []DetectedIDE
	seen := map[string]bool{}
	add := func(d DetectedIDE) {
		key := d.Family + ":" + filepath.Clean(d.ConfigDir)
		if d.ConfigDir == "" || seen[key] {
			return
		}
		seen[key] = true
		results = append(results, d)
	}

	// ---- A. JetBrains Family (IntelliJ IDEA, PyCharm, WebStorm, GoLand, CLion, DataGrip, Rider, PhpStorm, Android Studio) ----
	var jbCfgBases, jbPlugBases []string
	switch runtime.GOOS {
	case "darwin":
		jbCfgBases = []string{
			filepath.Join(home, "Library", "Application Support", "JetBrains"),
			filepath.Join(home, "Library", "Application Support", "Google"),
		}
		jbPlugBases = jbCfgBases
	case "windows":
		appData := os.Getenv("APPDATA")
		if appData == "" {
			appData = filepath.Join(home, "AppData", "Roaming")
		}
		jbCfgBases = []string{
			filepath.Join(appData, "JetBrains"),
			filepath.Join(appData, "Google"),
		}
		jbPlugBases = jbCfgBases
	default:
		jbCfgBases = []string{
			filepath.Join(home, ".config", "JetBrains"),
			filepath.Join(home, ".config", "Google"),
		}
		jbPlugBases = []string{
			filepath.Join(home, ".local", "share", "JetBrains"),
			filepath.Join(home, ".local", "share", "Google"),
		}
	}

	jbProductRe := regexp.MustCompile(`^(IntelliJIdea|IdeaIC|PyCharm|PyCharmCE|WebStorm|GoLand|CLion|DataGrip|PhpStorm|Rider|RubyMine|AndroidStudio)(.*)$`)
	for idx, base := range jbCfgBases {
		entries, err := os.ReadDir(base)
		if err != nil {
			continue
		}
		for _, e := range entries {
			if !e.IsDir() {
				continue
			}
			matches := jbProductRe.FindStringSubmatch(e.Name())
			if matches == nil {
				continue
			}
			cfgDir := filepath.Join(base, e.Name())
			plugDir := filepath.Join(cfgDir, "plugins")
			if !dirExists(plugDir) && idx < len(jbPlugBases) {
				altPlug := filepath.Join(jbPlugBases[idx], e.Name())
				if dirExists(altPlug) {
					plugDir = altPlug
				}
			}
			if !dirExists(plugDir) {
				plugDir = ""
			}
			optDir := filepath.Join(cfgDir, "options")
			hasDS := fileExists(filepath.Join(optDir, "dataSources.xml"))
			if !hasDS {
				for _, rp := range collectJetBrainsRecentProjects(optDir, home) {
					if fileExists(filepath.Join(rp, ".idea", "dataSources.xml")) {
						hasDS = true
						break
					}
				}
			}
			add(DetectedIDE{
				ID:             "jb-" + slugify(e.Name()),
				Family:         "jetbrains",
				Product:        formatJBProductName(matches[1]),
				Version:        strings.TrimSpace(matches[2]),
				ConfigDir:      cfgDir,
				PluginsDir:     plugDir,
				PluginCount:    countEntries(plugDir),
				HasSettings:    dirExists(optDir),
				HasKeymap:      fileExists(filepath.Join(optDir, "keymap.xml")) || dirExists(filepath.Join(cfgDir, "keymaps")),
				HasThemes:      dirExists(filepath.Join(cfgDir, "colors")) || fileExists(filepath.Join(optDir, "laf.xml")),
				HasTemplates:   dirExists(filepath.Join(cfgDir, "templates")),
				HasRecent:      fileExists(filepath.Join(optDir, "recentProjects.xml")) || fileExists(filepath.Join(optDir, "recentSolutions.xml")),
				HasDataSources: hasDS,
				HasSDKs:        fileExists(filepath.Join(optDir, "jdk.table.xml")),
			})
		}
	}

	// ---- B. VS Code Family (VS Code, Cursor, Windsurf, VSCodium, VS Code Insiders) ----
	type vsCand struct {
		product string
		appDir  string
		extDir  string
	}
	vsCands := []vsCand{
		{"VS Code", "Code", ".vscode"},
		{"Cursor", "Cursor", ".cursor"},
		{"Windsurf", "Windsurf", ".windsurf"},
		{"VS Code Insiders", "Code - Insiders", ".vscode-insiders"},
		{"VSCodium", "VSCodium", ".vscode-oss"},
	}
	for _, c := range vsCands {
		var userDir string
		switch runtime.GOOS {
		case "darwin":
			userDir = filepath.Join(home, "Library", "Application Support", c.appDir, "User")
		case "windows":
			appData := os.Getenv("APPDATA")
			if appData == "" {
				appData = filepath.Join(home, "AppData", "Roaming")
			}
			userDir = filepath.Join(appData, c.appDir, "User")
		default:
			userDir = filepath.Join(home, ".config", c.appDir, "User")
		}
		extDir := filepath.Join(home, c.extDir, "extensions")
		if !dirExists(userDir) && !dirExists(extDir) {
			continue
		}
		pDir := ""
		if dirExists(extDir) {
			pDir = extDir
		}
		cfgDir := userDir
		if !dirExists(cfgDir) {
			cfgDir = filepath.Join(home, c.extDir)
		}
		add(DetectedIDE{
			ID:             "vs-" + slugify(c.product),
			Family:         "vscode",
			Product:        c.product,
			ConfigDir:      cfgDir,
			PluginsDir:     pDir,
			PluginCount:    countEntries(pDir),
			HasSettings:    fileExists(filepath.Join(userDir, "settings.json")),
			HasKeymap:      fileExists(filepath.Join(userDir, "keybindings.json")),
			HasThemes:      fileExists(filepath.Join(userDir, "settings.json")) || countEntries(pDir) > 0,
			HasTemplates:   dirExists(filepath.Join(userDir, "snippets")),
			HasRecent:      fileExists(filepath.Join(userDir, "globalStorage", "storage.json")),
			HasDataSources: fileExists(filepath.Join(userDir, "settings.json")),
			HasSDKs:        fileExists(filepath.Join(userDir, "settings.json")),
		})
	}

	// ---- C. Eclipse Family (eclipse-workspace, workspace, ~/.eclipse, ~/eclipse) ----
	eclipseWorkspaceCands := []string{
		filepath.Join(home, "eclipse-workspace"),
		filepath.Join(home, "workspace"),
		filepath.Join(home, "Documents", "eclipse-workspace"),
		filepath.Join(home, "Documents", "workspace"),
	}
	eclipseInstCands := []string{
		filepath.Join(home, ".eclipse"),
		filepath.Join(home, "eclipse"),
	}
	if runtime.GOOS == "darwin" {
		eclipseInstCands = append(eclipseInstCands, "/Applications/Eclipse.app/Contents/Eclipse")
	} else if runtime.GOOS == "windows" {
		eclipseInstCands = append(eclipseInstCands, `C:\eclipse`, filepath.Join(home, "eclipse"))
	}
	eclipsePluginsDir := ""
	for _, inst := range eclipseInstCands {
		if dirExists(filepath.Join(inst, "plugins")) {
			eclipsePluginsDir = filepath.Join(inst, "plugins")
			break
		}
		if dirExists(filepath.Join(inst, "dropins")) {
			eclipsePluginsDir = filepath.Join(inst, "dropins")
			break
		}
	}
	for _, ws := range eclipseWorkspaceCands {
		settingsDir := filepath.Join(ws, ".metadata", ".plugins", "org.eclipse.core.runtime", ".settings")
		if !dirExists(settingsDir) {
			continue
		}
		add(DetectedIDE{
			ID:           "ec-" + slugify(filepath.Base(ws)),
			Family:       "eclipse",
			Product:      "Eclipse IDE (" + filepath.Base(ws) + ")",
			ConfigDir:    ws,
			PluginsDir:   eclipsePluginsDir,
			PluginCount:  countEntries(eclipsePluginsDir),
			HasSettings:  true,
			HasKeymap:    fileExists(filepath.Join(settingsDir, "org.eclipse.ui.workbench.prefs")),
			HasThemes:    fileExists(filepath.Join(settingsDir, "org.eclipse.ui.editors.prefs")) || fileExists(filepath.Join(settingsDir, "org.eclipse.jdt.ui.prefs")),
			HasTemplates: fileExists(filepath.Join(settingsDir, "org.eclipse.jdt.ui.prefs")),
			HasRecent:    fileExists(filepath.Join(settingsDir, "org.eclipse.ui.ide.prefs")),
			HasSDKs:      fileExists(filepath.Join(settingsDir, "org.eclipse.jdt.launching.prefs")),
		})
	}
	if eclipsePluginsDir != "" && len(results) == 0 {
		// Still report Eclipse installation even if workspace is in custom location
		instParent := filepath.Dir(eclipsePluginsDir)
		add(DetectedIDE{
			ID:          "ec-install",
			Family:      "eclipse",
			Product:     "Eclipse Installation",
			ConfigDir:   instParent,
			PluginsDir:  eclipsePluginsDir,
			PluginCount: countEntries(eclipsePluginsDir),
		})
	}

	sort.Slice(results, func(i, j int) bool {
		if results[i].Family != results[j].Family {
			return results[i].Family < results[j].Family
		}
		return results[i].Product+results[i].Version > results[j].Product+results[j].Version
	})
	return results
}

func formatJBProductName(code string) string {
	switch code {
	case "IntelliJIdea":
		return "IntelliJ IDEA Ultimate"
	case "IdeaIC":
		return "IntelliJ IDEA Community"
	case "PyCharm":
		return "PyCharm Professional"
	case "PyCharmCE":
		return "PyCharm Community"
	case "AndroidStudio":
		return "Android Studio"
	default:
		return code
	}
}

// ==================== 2. ONE-CLICK COMPREHENSIVE MIGRATION ENGINE ====================

func (m *Manager) MigrateFromIDE(req MigrationRequest) (*MigrationReport, error) {
	family := strings.ToLower(strings.TrimSpace(req.Family))
	if family == "" {
		// Auto-detect family from configDir structure
		if dirExists(filepath.Join(req.ConfigDir, "options")) || fileExists(filepath.Join(req.ConfigDir, "IntelliJ IDEA Global Settings")) {
			family = "jetbrains"
		} else if fileExists(filepath.Join(req.ConfigDir, "settings.json")) || fileExists(filepath.Join(req.ConfigDir, "keybindings.json")) {
			family = "vscode"
		} else if dirExists(filepath.Join(req.ConfigDir, ".metadata")) || strings.HasSuffix(strings.ToLower(req.ConfigDir), ".epf") {
			family = "eclipse"
		} else {
			return nil, errors.New("无法识别 IDE 类型，请选择 IntelliJ / VS Code / Eclipse")
		}
	}

	// Default all toggles true if none explicitly specified
	if !req.ImportSettings && !req.ImportPlugins && !req.ImportThemes && !req.ImportTemplates && !req.ImportRecent && !req.ImportDB {
		req.ImportSettings = true
		req.ImportPlugins = true
		req.ImportThemes = true
		req.ImportTemplates = true
		req.ImportRecent = true
		req.ImportDB = true
	}

	report := &MigrationReport{
		SourceFamily:    family,
		SourceProduct:   req.Product,
		ConfigDir:       req.ConfigDir,
		PluginsDir:      req.PluginsDir,
		MigratedAt:      time.Now().Format(time.RFC3339),
		Settings:        MigratedSettings{FileAssociations: map[string]string{}},
		ImportedThemes:  []ImportedTheme{},
		ImportedPlugins: []PluginManifest{},
		RecentProjects:  []string{},
		DataSources:     []MigratedDataSource{},
		SummaryItems:    []string{},
		Warnings:        []string{},
	}

	switch family {
	case "jetbrains", "intellij", "pycharm":
		if report.SourceProduct == "" {
			report.SourceProduct = "IntelliJ / JetBrains"
		}
		if err := m.migrateJetBrains(req, report); err != nil {
			return nil, err
		}
	case "vscode", "cursor", "windsurf":
		if report.SourceProduct == "" {
			report.SourceProduct = "VS Code"
		}
		if err := m.migrateVSCode(req, report); err != nil {
			return nil, err
		}
	case "eclipse":
		if report.SourceProduct == "" {
			report.SourceProduct = "Eclipse IDE"
		}
		if err := m.migrateEclipse(req, report); err != nil {
			return nil, err
		}
	default:
		return nil, fmt.Errorf("unsupported IDE family: %s", family)
	}

	// Persist last migration report for inspection in UI
	b, _ := json.MarshalIndent(report, "", "  ")
	_ = os.WriteFile(filepath.Join(m.configDir, "last-migration.json"), b, 0644)
	return report, nil
}

func (m *Manager) LastMigrationReport() *MigrationReport {
	b, err := os.ReadFile(filepath.Join(m.configDir, "last-migration.json"))
	if err != nil {
		return nil
	}
	var rep MigrationReport
	if json.Unmarshal(b, &rep) != nil {
		return nil
	}
	return &rep
}

// ==================== 2A. INTELLIJ / JETBRAINS FULL MIGRATOR ====================

func (m *Manager) migrateJetBrains(req MigrationRequest, rep *MigrationReport) error {
	cfgDir := req.ConfigDir
	if !dirExists(cfgDir) && !dirExists(req.PluginsDir) {
		return fmt.Errorf("JetBrains 配置目录不存在: %s", cfgDir)
	}
	home, _ := os.UserHomeDir()
	optDir := filepath.Join(cfgDir, "options")
	if !dirExists(optDir) && dirExists(cfgDir) {
		optDir = cfgDir
	}

	// 1. Editor Font, Size, Line Height, Word Wrap, Encoding, Code Style, Terminal, Proxy, Git, Keymap
	if req.ImportSettings {
		if b, err := os.ReadFile(filepath.Join(optDir, "editor-font.xml")); err == nil {
			s := string(StripBOM(b))
			if v := extractXMLOption(s, "FONT_FAMILY"); v != "" {
				rep.Settings.FontFamily = v
			}
			if v := extractXMLOption(s, "FONT_SIZE"); v != "" {
				if n, err := strconv.Atoi(v); err == nil && n >= 9 && n <= 30 {
					rep.Settings.FontSize = n
				}
			}
			if v := extractXMLOption(s, "LINE_SPACING"); v != "" {
				if f, err := strconv.ParseFloat(v, 64); err == nil && f >= 0.9 && f <= 2.5 {
					rep.Settings.LineHeight = f
				}
			}
		}
		if b, err := os.ReadFile(filepath.Join(optDir, "editor.xml")); err == nil {
			s := string(StripBOM(b))
			if extractXMLOption(s, "USE_SOFT_WRAPS") != "" {
				rep.Settings.WordWrap = "on"
			}
			if strings.EqualFold(extractXMLOption(s, "STRIP_TRAILING_SPACES"), "Whole") || strings.EqualFold(extractXMLOption(s, "STRIP_TRAILING_SPACES"), "Changed") {
				rep.Settings.TrimTrailingWS = true
			}
		}
		if b, err := os.ReadFile(filepath.Join(optDir, "encoding.xml")); err == nil {
			if mEnc := regexp.MustCompile(`default_encoding="([^"]+)"`).FindStringSubmatch(string(b)); mEnc != nil {
				rep.Settings.Encoding = mEnc[1]
			}
		}
		// Code style (codestyles/*.xml or options/code.style.schemes.xml)
		for _, cand := range append(globFiles(filepath.Join(cfgDir, "codestyles"), "*.xml"), filepath.Join(optDir, "code.style.schemes.xml")) {
			if b, err := os.ReadFile(cand); err == nil {
				s := string(StripBOM(b))
				if v := extractXMLOption(s, "INDENT_SIZE"); v != "" && rep.Settings.TabSize == 0 {
					if n, err := strconv.Atoi(v); err == nil && n >= 1 && n <= 8 {
						rep.Settings.TabSize = n
					}
				}
				if v := extractXMLOption(s, "USE_TAB_CHARACTER"); v != "" && rep.Settings.InsertSpaces == nil {
					spaces := !strings.EqualFold(v, "true")
					rep.Settings.InsertSpaces = &spaces
				}
				if v := extractXMLOption(s, "LINE_SEPARATOR"); v != "" {
					if strings.Contains(v, "\r") || strings.Contains(v, "&#13;") {
						rep.Settings.DefaultEOL = "CRLF"
					} else {
						rep.Settings.DefaultEOL = "LF"
					}
				}
			}
		}
		// Keymap & custom keymaps/*.xml
		if b, err := os.ReadFile(filepath.Join(optDir, "keymap.xml")); err == nil {
			if km := regexp.MustCompile(`name="([^"]+)"`).FindStringSubmatch(string(b)); km != nil {
				rep.Settings.Keymap = mapJetBrainsKeymapName(km[1])
			}
		}
		for _, kf := range globFiles(filepath.Join(cfgDir, "keymaps"), "*.xml") {
			if b, err := os.ReadFile(kf); err == nil {
				rep.Settings.Keybindings = append(rep.Settings.Keybindings, parseJetBrainsKeymapXML(StripBOM(b))...)
			}
		}
		// Terminal shell
		if b, err := os.ReadFile(filepath.Join(optDir, "terminal.xml")); err == nil {
			if v := extractXMLOption(string(StripBOM(b)), "myShellPath"); v != "" {
				rep.Settings.TerminalShell = v
			}
		}
		// Git path
		if b, err := os.ReadFile(filepath.Join(optDir, "git.xml")); err == nil {
			if v := extractXMLOption(string(StripBOM(b)), "myPathToGit"); v != "" {
				rep.Settings.GitPath = v
			}
		}
		// HTTP Proxy
		if b, err := os.ReadFile(filepath.Join(optDir, "proxy.settings.xml")); err == nil {
			s := string(StripBOM(b))
			if strings.EqualFold(extractXMLOption(s, "USE_HTTP_PROXY"), "true") {
				host := extractXMLOption(s, "PROXY_HOST")
				port := extractXMLOption(s, "PROXY_PORT")
				if host != "" {
					if port != "" {
						rep.Settings.HTTPProxy = fmt.Sprintf("http://%s:%s", host, port)
					} else {
						rep.Settings.HTTPProxy = "http://" + host
					}
				}
			}
		}
		// SDKs (JDKs & Python Interpreters in jdk.table.xml)
		if b, err := os.ReadFile(filepath.Join(optDir, "jdk.table.xml")); err == nil {
			sdks := parseJetBrainsJDKTable(StripBOM(b), home)
			rep.Settings.SDKs = append(rep.Settings.SDKs, sdks...)
			for _, sdk := range sdks {
				if sdk.Kind == "python" && rep.Settings.PythonInterpreter == "" {
					rep.Settings.PythonInterpreter = sdk.Path
				}
				if sdk.Kind == "jdk" && rep.Settings.JavaHome == "" && dirExists(sdk.Path) {
					rep.Settings.JavaHome = sdk.Path
				}
			}
		}
		// Full IntelliJ Maven & Gradle configuration extraction:
		// 1) Current workspace .idea/workspace.xml & .idea/misc.xml & .idea/gradle.xml
		// 2) Global IntelliJ options/project.default.xml, options/mavenVersion.xml, options/other.xml, options/gradle.settings.xml
		// 3) Per-project cached IntelliJ workspace XMLs (<cfgDir>/workspace/*.xml sorted by newest mtime)
		recentForMaven := collectJetBrainsRecentProjects(optDir, home)
		extractJetBrainsMavenGradleSettings(cfgDir, optDir, req.WorkspaceRoot, home, recentForMaven, &rep.Settings)
		// UI Look & Feel (laf.xml)
		if b, err := os.ReadFile(filepath.Join(optDir, "laf.xml")); err == nil {
			s := string(StripBOM(b))
			if strings.Contains(strings.ToLower(s), "light") || strings.Contains(strings.ToLower(s), "intellij") && !strings.Contains(strings.ToLower(s), "dark") && !strings.Contains(strings.ToLower(s), "darcula") {
				rep.Settings.ActiveTheme = "intellij-light"
			} else if strings.Contains(strings.ToLower(s), "obsidian") || strings.Contains(strings.ToLower(s), "islands") {
				rep.Settings.ActiveTheme = "islands-dark"
			} else {
				rep.Settings.ActiveTheme = "darcula"
			}
		}
		var mavenParts []string
		if rep.Settings.MavenHome != "" {
			mavenParts = append(mavenParts, "MavenHome="+rep.Settings.MavenHome)
		}
		if rep.Settings.MavenSettingsPath != "" {
			mavenParts = append(mavenParts, "settings.xml="+rep.Settings.MavenSettingsPath)
		}
		if rep.Settings.MavenLocalRepo != "" {
			mavenParts = append(mavenParts, "Repo="+rep.Settings.MavenLocalRepo)
		}
		mavenNote := ""
		if len(mavenParts) > 0 {
			mavenNote = " · Maven 已同步"
		}
		rep.SummaryItems = append(rep.SummaryItems, fmt.Sprintf("已同步编辑器与系统配置（字体/缩进/编码/终端/代理/SDK %d 个/自定义快捷键 %d 条%s）", len(rep.Settings.SDKs), len(rep.Settings.Keybindings), mavenNote))
		if len(mavenParts) > 0 {
			rep.SummaryItems = append(rep.SummaryItems, "已同步 IntelliJ Maven 配置："+strings.Join(mavenParts, " | "))
		}
	}

	// 2. Color Schemes (colors/*.icls)
	if req.ImportThemes {
		for _, f := range globFiles(filepath.Join(cfgDir, "colors"), "*.icls") {
			if b, err := os.ReadFile(f); err == nil {
				if t, err := parseICLSBytes(strings.TrimSuffix(filepath.Base(f), ".icls"), StripBOM(b)); err == nil {
					_ = m.SaveTheme(t)
					rep.ImportedThemes = append(rep.ImportedThemes, *t)
					rep.Settings.ActiveTheme = t.ID
				}
			}
		}
	}

	// 3. Live Templates (templates/*.xml)
	if req.ImportTemplates {
		var tpls []LiveTemplate
		for _, f := range globFiles(filepath.Join(cfgDir, "templates"), "*.xml") {
			if b, err := os.ReadFile(f); err == nil {
				tpls = append(tpls, parseJetBrainsTemplatesXML(StripBOM(b), strings.TrimSuffix(filepath.Base(f), ".xml"))...)
			}
		}
		rep.TemplatesAdded += m.MergeImportedTemplates(tpls)
	}

	// 4. Recent Projects (options/recentProjects.xml)
	if req.ImportRecent {
		for _, fname := range []string{"recentProjects.xml", "recentSolutions.xml"} {
			if b, err := os.ReadFile(filepath.Join(optDir, fname)); err == nil {
				rep.RecentProjects = append(rep.RecentProjects, parseJetBrainsRecentProjects(StripBOM(b), home)...)
			}
		}
		rep.RecentProjects = dedupStrings(rep.RecentProjects)
	}

	// 5. Global + Project-Level + Recent Projects + Sibling DataGrip DataSources (dataSources.xml + dataSources.local.xml)
	if req.ImportDB {
		recentForDB := rep.RecentProjects
		if len(recentForDB) == 0 {
			recentForDB = collectJetBrainsRecentProjects(optDir, home)
		}
		rep.DataSources = append(rep.DataSources, ExtractAllJetBrainsDataSources(cfgDir, req.WorkspaceRoot, recentForDB)...)
	}

	// 6. ALL Installed JetBrains Plugins (plugins/<dir>/lib/*.jar and plugins/*.jar)
	if req.ImportPlugins {
		plugDir := req.PluginsDir
		if plugDir == "" {
			cand := filepath.Join(cfgDir, "plugins")
			if dirExists(cand) {
				plugDir = cand
			}
		}
		if dirExists(plugDir) {
			entries, _ := os.ReadDir(plugDir)
			count := 0
			for _, e := range entries {
				if strings.HasPrefix(e.Name(), ".") || count >= 400 {
					continue
				}
				full := filepath.Join(plugDir, e.Name())
				var jarPaths []string
				if e.IsDir() {
					jarPaths = append(jarPaths, globFiles(filepath.Join(full, "lib"), "*.jar")...)
					jarPaths = append(jarPaths, globFiles(full, "*.jar")...)
				} else if strings.HasSuffix(strings.ToLower(e.Name()), ".jar") {
					jarPaths = []string{full}
				}
				pm, themes, tpls := inspectJetBrainsPluginJars(e.Name(), jarPaths)
				if pm != nil {
					m.EnrichPluginRuntimeAssets(pm, full, jarPaths)
					for _, t := range themes {
						_ = m.SaveTheme(&t)
						rep.ImportedThemes = append(rep.ImportedThemes, t)
					}
					if len(tpls) > 0 {
						rep.TemplatesAdded += m.MergeImportedTemplates(tpls)
					}
					if saved, err := m.SavePluginManifest(*pm); err == nil {
						rep.ImportedPlugins = append(rep.ImportedPlugins, *saved)
						count++
					}
				}
			}
		}
	}

	if len(rep.ImportedPlugins) > 0 {
		rep.SummaryItems = append(rep.SummaryItems, fmt.Sprintf("已完整扫描并兼容导入 %d 个 JetBrains 插件", len(rep.ImportedPlugins)))
	}
	if len(rep.ImportedThemes) > 0 {
		rep.SummaryItems = append(rep.SummaryItems, fmt.Sprintf("已提取并安装 %d 套主题配色", len(rep.ImportedThemes)))
	}
	if rep.TemplatesAdded > 0 {
		rep.SummaryItems = append(rep.SummaryItems, fmt.Sprintf("已导入 %d 条 Live Templates 代码模板", rep.TemplatesAdded))
	}
	if len(rep.RecentProjects) > 0 {
		rep.SummaryItems = append(rep.SummaryItems, fmt.Sprintf("已导入 %d 个最近项目路径", len(rep.RecentProjects)))
	}
	if len(rep.DataSources) > 0 {
		secretCnt := 0
		for _, ds := range rep.DataSources {
			if ds.HasStoredSecret {
				secretCnt++
			}
		}
		if secretCnt > 0 {
			rep.SummaryItems = append(rep.SummaryItems, fmt.Sprintf("已导入 %d 个 IntelliJ / DataGrip 数据库连接（含全局与项目级配置，其中 %d 个使用系统钥匙串加密密码，首次连接补填密码即可）", len(rep.DataSources), secretCnt))
		} else {
			rep.SummaryItems = append(rep.SummaryItems, fmt.Sprintf("已导入 %d 个 IntelliJ / DataGrip 数据库连接（含全局与项目级配置）", len(rep.DataSources)))
		}
	}
	return nil
}

// ==================== 2B. VS CODE / CURSOR / WINDSURF FULL MIGRATOR ====================

func (m *Manager) migrateVSCode(req MigrationRequest, rep *MigrationReport) error {
	userDir := req.ConfigDir
	if !dirExists(userDir) && !dirExists(req.PluginsDir) {
		return fmt.Errorf("VS Code 配置目录不存在: %s", userDir)
	}
	desiredThemeName := ""

	// 1. User settings.json (JSONC + UTF-8 BOM) & keybindings.json
	if req.ImportSettings {
		if b, err := os.ReadFile(filepath.Join(userDir, "settings.json")); err == nil {
			clean := StripJSONC(string(StripBOM(b)))
			var raw map[string]interface{}
			if json.Unmarshal([]byte(clean), &raw) == nil {
				if v, ok := raw["editor.fontFamily"].(string); ok && v != "" {
					rep.Settings.FontFamily = v
				}
				if v, ok := raw["editor.fontSize"].(float64); ok && v >= 9 && v <= 30 {
					rep.Settings.FontSize = int(v)
				}
				if v, ok := raw["editor.lineHeight"].(float64); ok && v > 0 {
					if v > 5 {
						rep.Settings.LineHeight = v / float64(maxInt(rep.Settings.FontSize, 13))
					} else {
						rep.Settings.LineHeight = v
					}
				}
				if v, ok := raw["editor.tabSize"].(float64); ok && v >= 1 && v <= 8 {
					rep.Settings.TabSize = int(v)
				}
				if v, ok := raw["editor.insertSpaces"].(bool); ok {
					rep.Settings.InsertSpaces = &v
				}
				if v, ok := raw["editor.wordWrap"].(string); ok && v != "" {
					rep.Settings.WordWrap = v
				}
				if v, ok := raw["editor.minimap.enabled"].(bool); ok {
					rep.Settings.Minimap = &v
				}
				if v, ok := raw["editor.formatOnSave"].(bool); ok {
					rep.Settings.FormatOnSave = v
				}
				if v, ok := raw["files.autoSave"].(string); ok && v != "" {
					rep.Settings.AutoSave = v
				}
				if v, ok := raw["files.trimTrailingWhitespace"].(bool); ok {
					rep.Settings.TrimTrailingWS = v
				}
				if v, ok := raw["files.encoding"].(string); ok && v != "" {
					rep.Settings.Encoding = strings.ToUpper(v)
				}
				if v, ok := raw["files.eol"].(string); ok {
					if v == "\r\n" {
						rep.Settings.DefaultEOL = "CRLF"
					} else if v == "\n" {
						rep.Settings.DefaultEOL = "LF"
					}
				}
				if v, ok := raw["workbench.colorTheme"].(string); ok && v != "" {
					desiredThemeName = v
					if strings.Contains(strings.ToLower(v), "light") {
						rep.Settings.ActiveTheme = "intellij-light"
					} else {
						rep.Settings.ActiveTheme = "darcula"
					}
				}
				if v, ok := raw["python.defaultInterpreterPath"].(string); ok && v != "" {
					rep.Settings.PythonInterpreter = v
					rep.Settings.SDKs = append(rep.Settings.SDKs, MigratedSDK{Name: "VS Code Python", Kind: "python", Path: v, Source: "vscode"})
				}
				if v, ok := raw["java.jdt.ls.java.home"].(string); ok && v != "" {
					rep.Settings.SDKs = append(rep.Settings.SDKs, MigratedSDK{Name: "Java Home", Kind: "jdk", Path: v, Source: "vscode"})
				}
				if runtimes, ok := raw["java.configuration.runtimes"].([]interface{}); ok {
					for _, item := range runtimes {
						if rm, ok := item.(map[string]interface{}); ok {
							name, _ := rm["name"].(string)
							p, _ := rm["path"].(string)
							if p != "" {
								rep.Settings.SDKs = append(rep.Settings.SDKs, MigratedSDK{Name: name, Kind: "jdk", Path: p, Source: "vscode"})
							}
						}
					}
				}
				if v, ok := raw["maven.executable.path"].(string); ok && v != "" {
					rep.Settings.SDKs = append(rep.Settings.SDKs, MigratedSDK{Name: "Maven", Kind: "maven", Path: v, Source: "vscode"})
				}
				if v, ok := raw["java.configuration.maven.userSettings"].(string); ok && v != "" {
					rep.Settings.MavenSettingsPath = v
				}
				if v, ok := raw["git.path"].(string); ok && v != "" {
					rep.Settings.GitPath = v
				}
				if v, ok := raw["http.proxy"].(string); ok && v != "" {
					rep.Settings.HTTPProxy = v
				}
				for _, profKey := range []string{"terminal.integrated.defaultProfile.osx", "terminal.integrated.defaultProfile.windows", "terminal.integrated.defaultProfile.linux"} {
					if v, ok := raw[profKey].(string); ok && v != "" && rep.Settings.TerminalShell == "" {
						rep.Settings.TerminalShell = v
					}
				}
				if excl, ok := raw["files.exclude"].(map[string]interface{}); ok {
					for pat, enabled := range excl {
						if b, ok := enabled.(bool); ok && b {
							rep.Settings.ExcludedGlobs = append(rep.Settings.ExcludedGlobs, pat)
						}
					}
				}
				if assoc, ok := raw["files.associations"].(map[string]interface{}); ok {
					for k, v := range assoc {
						if s, ok := v.(string); ok {
							rep.Settings.FileAssociations[k] = s
						}
					}
				}
				// SQLTools Database connections inside settings.json!
				if req.ImportDB {
					if conns, ok := raw["sqltools.connections"].([]interface{}); ok {
						for _, item := range conns {
							if cm, ok := item.(map[string]interface{}); ok {
								if ds := parseSQLToolsConn(cm); ds != nil {
									rep.DataSources = append(rep.DataSources, *ds)
								}
							}
						}
					}
				}
			}
		}
		rep.Settings.Keymap = "vscode"
		if b, err := os.ReadFile(filepath.Join(userDir, "keybindings.json")); err == nil {
			clean := StripJSONC(string(StripBOM(b)))
			var list []struct {
				Key     string `json:"key"`
				Command string `json:"command"`
				When    string `json:"when"`
			}
			if json.Unmarshal([]byte(clean), &list) == nil {
				for _, kb := range list {
					if kb.Key != "" && kb.Command != "" {
						rep.Settings.Keybindings = append(rep.Settings.Keybindings, MigratedKeybinding{
							Source: "vscode", Key: kb.Key, Command: kb.Command, When: kb.When,
						})
					}
				}
			}
		}
		rep.SummaryItems = append(rep.SummaryItems, fmt.Sprintf("已同步 VS Code 全量配置（字体/缩进/格式化/编码/代理/排除规则 %d 条/快捷键 %d 条）", len(rep.Settings.ExcludedGlobs), len(rep.Settings.Keybindings)))
	}

	// 2. User Snippets (User/snippets/*.json & *.code-snippets)
	if req.ImportTemplates {
		snipDir := filepath.Join(userDir, "snippets")
		var tpls []LiveTemplate
		if entries, err := os.ReadDir(snipDir); err == nil {
			for _, e := range entries {
				lower := strings.ToLower(e.Name())
				if e.IsDir() || (!strings.HasSuffix(lower, ".json") && !strings.HasSuffix(lower, ".code-snippets")) {
					continue
				}
				if b, err := os.ReadFile(filepath.Join(snipDir, e.Name())); err == nil {
					langHint := strings.TrimSuffix(strings.TrimSuffix(e.Name(), ".json"), ".code-snippets")
					tpls = append(tpls, parseVSCodeSnippetBytes(StripBOM(b), langHint)...)
				}
			}
		}
		rep.TemplatesAdded += m.MergeImportedTemplates(tpls)
	}

	// 3. Recent Workspaces (globalStorage/storage.json)
	if req.ImportRecent {
		if b, err := os.ReadFile(filepath.Join(userDir, "globalStorage", "storage.json")); err == nil {
			rep.RecentProjects = append(rep.RecentProjects, parseVSCodeRecentStorage(StripBOM(b))...)
			rep.RecentProjects = dedupStrings(rep.RecentProjects)
		}
	}

	// 4. ALL Installed VS Code Extensions (extensions/*/package.json + themes + snippets + languages)
	if req.ImportPlugins {
		extDir := req.PluginsDir
		if extDir == "" {
			home, _ := os.UserHomeDir()
			cand := filepath.Join(home, ".vscode", "extensions")
			if dirExists(cand) {
				extDir = cand
			}
		}
		if dirExists(extDir) {
			entries, _ := os.ReadDir(extDir)
			count := 0
			for _, e := range entries {
				if !e.IsDir() || strings.HasPrefix(e.Name(), ".") || count >= 400 {
					continue
				}
				extPath := filepath.Join(extDir, e.Name())
				pm, themes, tpls, langAssoc := inspectVSCodeExtensionDir(extPath)
				if pm == nil {
					continue
				}
				for ext, lang := range langAssoc {
					rep.Settings.FileAssociations[ext] = lang
				}
				if req.ImportThemes {
					for _, t := range themes {
						_ = m.SaveTheme(&t)
						rep.ImportedThemes = append(rep.ImportedThemes, t)
						if desiredThemeName != "" && strings.EqualFold(t.Name, desiredThemeName) {
							rep.Settings.ActiveTheme = t.ID
						}
					}
				}
				if req.ImportTemplates && len(tpls) > 0 {
					rep.TemplatesAdded += m.MergeImportedTemplates(tpls)
				}
				if saved, err := m.SavePluginManifest(*pm); err == nil {
					rep.ImportedPlugins = append(rep.ImportedPlugins, *saved)
					count++
				}
			}
		}
	}

	if len(rep.ImportedPlugins) > 0 {
		rep.SummaryItems = append(rep.SummaryItems, fmt.Sprintf("已完整扫描并兼容导入 %d 个 VS Code 扩展", len(rep.ImportedPlugins)))
	}
	if len(rep.ImportedThemes) > 0 {
		rep.SummaryItems = append(rep.SummaryItems, fmt.Sprintf("已自动提取并安装 %d 套 VS Code 主题", len(rep.ImportedThemes)))
	}
	if rep.TemplatesAdded > 0 {
		rep.SummaryItems = append(rep.SummaryItems, fmt.Sprintf("已导入 %d 条代码片段 (Snippets)", rep.TemplatesAdded))
	}
	if len(rep.RecentProjects) > 0 {
		rep.SummaryItems = append(rep.SummaryItems, fmt.Sprintf("已导入 %d 个最近项目", len(rep.RecentProjects)))
	}
	if len(rep.DataSources) > 0 {
		rep.SummaryItems = append(rep.SummaryItems, fmt.Sprintf("已导入 %d 个 SQLTools 数据库连接", len(rep.DataSources)))
	}
	return nil
}

// ==================== 2C. ECLIPSE FULL MIGRATOR ====================

func (m *Manager) migrateEclipse(req MigrationRequest, rep *MigrationReport) error {
	src := req.ConfigDir
	// Support importing directly from an exported .epf file!
	if fileExists(src) && strings.HasSuffix(strings.ToLower(src), ".epf") {
		b, err := os.ReadFile(src)
		if err != nil {
			return err
		}
		return m.applyEclipseEPFBytes(filepath.Base(src), StripBOM(b), req, rep)
	}
	if !dirExists(src) && !dirExists(req.PluginsDir) {
		return fmt.Errorf("Eclipse 目录不存在: %s", src)
	}

	settingsDir := filepath.Join(src, ".metadata", ".plugins", "org.eclipse.core.runtime", ".settings")
	if !dirExists(settingsDir) && dirExists(src) {
		settingsDir = src
	}

	// Merge all *.prefs files into a unified key->value map
	allPrefs := map[string]string{}
	for _, pf := range globFiles(settingsDir, "*.prefs") {
		if b, err := os.ReadFile(pf); err == nil {
			base := strings.TrimSuffix(filepath.Base(pf), ".prefs")
			for k, v := range parseJavaProperties(string(StripBOM(b))) {
				allPrefs[base+"/"+k] = v
				allPrefs[k] = v
			}
		}
	}

	if req.ImportSettings {
		rep.Settings.Keymap = "eclipse"
		if v := allPrefs["org.eclipse.jdt.core.formatter.tabulation.size"]; v != "" {
			if n, err := strconv.Atoi(v); err == nil && n >= 1 && n <= 8 {
				rep.Settings.TabSize = n
			}
		}
		if v := allPrefs["org.eclipse.jdt.core.formatter.tabulation.char"]; v != "" {
			spaces := strings.EqualFold(v, "space")
			rep.Settings.InsertSpaces = &spaces
		}
		if v := allPrefs["encoding"]; v != "" {
			rep.Settings.Encoding = v
		} else if v := allPrefs["encoding/<project>"]; v != "" {
			rep.Settings.Encoding = v
		}
		if v := allPrefs["line.separator"]; v != "" {
			if strings.Contains(v, `\r`) {
				rep.Settings.DefaultEOL = "CRLF"
			} else {
				rep.Settings.DefaultEOL = "LF"
			}
		}
		if v := allPrefs["org.eclipse.jface.textfont"]; v != "" {
			// Format: 1|JetBrains Mono|14.0|0|COCOA|1|;
			parts := strings.Split(v, "|")
			if len(parts) >= 3 {
				if parts[1] != "" {
					rep.Settings.FontFamily = parts[1]
				}
				if f, err := strconv.ParseFloat(parts[2], 64); err == nil && f >= 9 && f <= 30 {
					rep.Settings.FontSize = int(f)
				}
			}
		}
		if v := allPrefs["eclipse.m2.userSettingsFile"]; v != "" {
			rep.Settings.MavenSettingsPath = v
		}
		if v := allPrefs["proxyData/HTTP/host"]; v != "" {
			port := allPrefs["proxyData/HTTP/port"]
			if port != "" {
				rep.Settings.HTTPProxy = fmt.Sprintf("http://%s:%s", v, port)
			} else {
				rep.Settings.HTTPProxy = "http://" + v
			}
		}
		// Eclipse Theme preference
		if v := strings.ToLower(allPrefs["themeid"]); strings.Contains(v, "dark") {
			rep.Settings.ActiveTheme = "darcula"
		} else if v != "" {
			rep.Settings.ActiveTheme = "intellij-light"
		}
		// Eclipse JREs / JDKs (org.eclipse.jdt.launching.PREF_VM_XML)
		if vmXML := allPrefs["org.eclipse.jdt.launching.PREF_VM_XML"]; vmXML != "" {
			reVM := regexp.MustCompile(`<vm[^>]*name="([^"]+)"[^>]*path="([^"]+)"`)
			for _, mm := range reVM.FindAllStringSubmatch(vmXML, -1) {
				rep.Settings.SDKs = append(rep.Settings.SDKs, MigratedSDK{Name: mm[1], Kind: "jdk", Path: mm[2], Source: "eclipse"})
			}
		}
		// Eclipse Custom Keybindings (org.eclipse.ui.commands)
		if cmdXML := allPrefs["org.eclipse.ui.commands"]; cmdXML != "" {
			reKey := regexp.MustCompile(`<key[^>]*commandId="([^"]+)"[^>]*sequence="([^"]+)"`)
			for _, mm := range reKey.FindAllStringSubmatch(cmdXML, -1) {
				rep.Settings.Keybindings = append(rep.Settings.Keybindings, MigratedKeybinding{
					Source: "eclipse", Key: mm[2], Command: mm[1],
				})
			}
		}
		rep.SummaryItems = append(rep.SummaryItems, fmt.Sprintf("已同步 Eclipse 全量偏好（字体/缩进/编码/Maven/代理/JDK %d 个/快捷键 %d 条）", len(rep.Settings.SDKs), len(rep.Settings.Keybindings)))
	}

	// Eclipse Color Theme from org.eclipse.ui.editors.prefs + org.eclipse.jdt.ui.prefs
	if req.ImportThemes {
		var epfLines strings.Builder
		for k, v := range allPrefs {
			if strings.Contains(k, "Color") || strings.Contains(k, "java_") {
				epfLines.WriteString(k + "=" + v + "\n")
			}
		}
		if epfLines.Len() > 0 {
			if t, err := ParseEclipseEPF([]byte(epfLines.String()), "Eclipse Imported Theme"); err == nil && (len(t.UIColors) > 0 || len(t.TokenRules) > 0) {
				_ = m.SaveTheme(t)
				rep.ImportedThemes = append(rep.ImportedThemes, *t)
				rep.Settings.ActiveTheme = t.ID
			}
		}
	}

	// Eclipse Custom Code Templates
	if req.ImportTemplates {
		if tplXML := allPrefs["org.eclipse.jdt.ui.text.custom_templates"]; tplXML != "" {
			tpls := parseEclipseTemplatesXML(tplXML)
			rep.TemplatesAdded += m.MergeImportedTemplates(tpls)
		}
	}

	// Eclipse Recent Workspaces
	if req.ImportRecent {
		if recent := allPrefs["RECENT_WORKSPACES"]; recent != "" {
			for _, p := range strings.Split(strings.ReplaceAll(recent, `\n`, "\n"), "\n") {
				p = strings.TrimSpace(p)
				if p != "" {
					rep.RecentProjects = append(rep.RecentProjects, p)
				}
			}
			rep.RecentProjects = dedupStrings(rep.RecentProjects)
		}
	}

	// Eclipse Installed Plugins (dropins/, plugins/, bundles.info)
	if req.ImportPlugins {
		plugDirs := []string{}
		if req.PluginsDir != "" && dirExists(req.PluginsDir) {
			plugDirs = append(plugDirs, req.PluginsDir)
		}
		for _, sub := range []string{"dropins", "plugins"} {
			cand := filepath.Join(src, sub)
			if dirExists(cand) && cand != req.PluginsDir {
				plugDirs = append(plugDirs, cand)
			}
		}
		seenPlug := map[string]bool{}
		for _, pd := range plugDirs {
			entries, _ := os.ReadDir(pd)
			for _, e := range entries {
				if strings.HasPrefix(e.Name(), ".") || len(rep.ImportedPlugins) >= 300 {
					continue
				}
				pm := inspectEclipsePluginEntry(filepath.Join(pd, e.Name()))
				if pm != nil && !seenPlug[pm.ID] {
					seenPlug[pm.ID] = true
					if saved, err := m.SavePluginManifest(*pm); err == nil {
						rep.ImportedPlugins = append(rep.ImportedPlugins, *saved)
					}
				}
			}
		}
		// Also parse bundles.info if present
		for _, bi := range []string{
			filepath.Join(src, "configuration", "org.eclipse.equinox.simpleconfigurator", "bundles.info"),
			filepath.Join(filepath.Dir(req.PluginsDir), "configuration", "org.eclipse.equinox.simpleconfigurator", "bundles.info"),
		} {
			if b, err := os.ReadFile(bi); err == nil {
				for _, line := range strings.Split(string(b), "\n") {
					if len(rep.ImportedPlugins) >= 300 {
						break
					}
					line = strings.TrimSpace(line)
					if line == "" || strings.HasPrefix(line, "#") {
						continue
					}
					parts := strings.Split(line, ",")
					if len(parts) < 2 {
						continue
					}
					sym, ver := parts[0], parts[1]
					// Skip noisy base OSGi platform bundles, keep user/dev feature plugins
					if strings.HasPrefix(sym, "org.eclipse.osgi") || strings.HasPrefix(sym, "org.eclipse.equinox.") || strings.HasPrefix(sym, "javax.") {
						continue
					}
					id := "ec-" + slugify(sym)
					if seenPlug[id] {
						continue
					}
					seenPlug[id] = true
					status, note, caps := classifyPluginCompat(sym, sym, "Eclipse Bundle", nil)
					pm := PluginManifest{
						ID:           id,
						Name:         sym,
						Version:      ver,
						Description:  "Eclipse Plugin Bundle (" + sym + ")",
						Kind:         "eclipse-plugin",
						SourceIDE:    "eclipse",
						CompatStatus: status,
						CompatNote:   note,
						Capabilities: caps,
						Enabled:      true,
					}
					if saved, err := m.SavePluginManifest(pm); err == nil {
						rep.ImportedPlugins = append(rep.ImportedPlugins, *saved)
					}
				}
			}
		}
	}

	if len(rep.ImportedPlugins) > 0 {
		rep.SummaryItems = append(rep.SummaryItems, fmt.Sprintf("已扫描并兼容导入 %d 个 Eclipse 插件", len(rep.ImportedPlugins)))
	}
	if len(rep.ImportedThemes) > 0 {
		rep.SummaryItems = append(rep.SummaryItems, fmt.Sprintf("已导入 %d 套 Eclipse 配色方案", len(rep.ImportedThemes)))
	}
	if rep.TemplatesAdded > 0 {
		rep.SummaryItems = append(rep.SummaryItems, fmt.Sprintf("已导入 %d 条 Eclipse 代码模板", rep.TemplatesAdded))
	}
	return nil
}

func (m *Manager) applyEclipseEPFBytes(filename string, data []byte, req MigrationRequest, rep *MigrationReport) error {
	props := parseJavaProperties(string(data))
	if req.ImportSettings {
		rep.Settings.Keymap = "eclipse"
		for k, v := range props {
			if strings.HasSuffix(k, "tabulation.size") {
				if n, err := strconv.Atoi(v); err == nil && n >= 1 && n <= 8 {
					rep.Settings.TabSize = n
				}
			} else if strings.HasSuffix(k, "tabulation.char") {
				spaces := strings.EqualFold(v, "space")
				rep.Settings.InsertSpaces = &spaces
			} else if strings.HasSuffix(k, "/encoding") {
				rep.Settings.Encoding = v
			} else if strings.HasSuffix(k, "org.eclipse.jface.textfont") {
				parts := strings.Split(v, "|")
				if len(parts) >= 3 {
					if parts[1] != "" {
						rep.Settings.FontFamily = parts[1]
					}
					if f, err := strconv.ParseFloat(parts[2], 64); err == nil && f >= 9 && f <= 30 {
						rep.Settings.FontSize = int(f)
					}
				}
			}
		}
		rep.SummaryItems = append(rep.SummaryItems, "已从 "+filename+" 导入 Eclipse 偏好配置")
	}
	if req.ImportThemes {
		if t, err := ParseEclipseEPF(data, strings.TrimSuffix(filename, ".epf")); err == nil {
			_ = m.SaveTheme(t)
			rep.ImportedThemes = append(rep.ImportedThemes, *t)
			rep.Settings.ActiveTheme = t.ID
			rep.SummaryItems = append(rep.SummaryItems, "已导入 Eclipse 配色主题: "+t.Name)
		}
	}
	return nil
}

// ==================== 3. ARCHIVE & PLUGIN PACKAGE INSTALLER (.vsix / .jar / settings.zip / .epf) ====================

func (m *Manager) InstallPackageBytes(filename string, data []byte) (*MigrationReport, error) {
	lower := strings.ToLower(filename)
	rep := &MigrationReport{
		SourceProduct:   filename,
		MigratedAt:      time.Now().Format(time.RFC3339),
		Settings:        MigratedSettings{FileAssociations: map[string]string{}},
		ImportedThemes:  []ImportedTheme{},
		ImportedPlugins: []PluginManifest{},
		RecentProjects:  []string{},
		DataSources:     []MigratedDataSource{},
		SummaryItems:    []string{},
	}

	// A. Eclipse .epf full preferences export
	if strings.HasSuffix(lower, ".epf") {
		rep.SourceFamily = "eclipse"
		req := MigrationRequest{ImportSettings: true, ImportThemes: true}
		if err := m.applyEclipseEPFBytes(filename, StripBOM(data), req, rep); err != nil {
			return nil, err
		}
		return rep, nil
	}

	// B. Standalone theme files (.icls, .json)
	if strings.HasSuffix(lower, ".icls") || strings.HasSuffix(lower, ".json") {
		theme, err := m.ImportThemeFile(filename, data)
		if err != nil {
			return nil, err
		}
		rep.SourceFamily = "theme"
		rep.ImportedThemes = append(rep.ImportedThemes, *theme)
		rep.Settings.ActiveTheme = theme.ID
		rep.SummaryItems = append(rep.SummaryItems, "已导入并应用主题: "+theme.Name)
		return rep, nil
	}

	// C. ZIP-based archives: .vsix (VS Code), .jar (JetBrains/Eclipse), .zip (IntelliJ settings.zip or plugin zip)
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return nil, fmt.Errorf("无法解析归档包 %s: %w", filename, err)
	}

	isVSIX := strings.HasSuffix(lower, ".vsix")
	isSettingsZip := false
	hasPluginXML := false
	for _, f := range zr.File {
		ln := strings.ToLower(f.Name)
		if ln == "extension/package.json" {
			isVSIX = true
		}
		if ln == "intellij idea global settings" || strings.HasPrefix(ln, "options/") || strings.HasPrefix(ln, "colors/") || strings.HasPrefix(ln, "keymaps/") {
			isSettingsZip = true
		}
		if strings.HasSuffix(ln, "meta-inf/plugin.xml") || strings.HasSuffix(ln, ".jar") {
			hasPluginXML = true
		}
	}

	if isVSIX {
		rep.SourceFamily = "vscode"
		return m.installVSIXReader(filename, zr, rep)
	}
	if isSettingsZip {
		rep.SourceFamily = "jetbrains"
		tmpDir, err := os.MkdirTemp("", "jetlite-jb-settings-*")
		if err != nil {
			return nil, err
		}
		defer os.RemoveAll(tmpDir)
		extractZipSafe(zr, tmpDir, 50*1024*1024)
		err = m.migrateJetBrains(MigrationRequest{
			Family: "jetbrains", Product: "IntelliJ Settings Archive (" + filename + ")",
			ConfigDir: tmpDir, ImportSettings: true, ImportPlugins: true, ImportThemes: true, ImportTemplates: true, ImportRecent: true, ImportDB: true,
		}, rep)
		return rep, err
	}
	if hasPluginXML || strings.HasSuffix(lower, ".jar") || strings.HasSuffix(lower, ".zip") {
		rep.SourceFamily = "jetbrains"
		return m.installJetBrainsPluginArchive(filename, data, zr, rep)
	}
	return nil, errors.New("不支持的安装包格式（支持 .vsix / .jar / settings.zip / .epf / .icls / .json）")
}

func (m *Manager) installVSIXReader(filename string, zr *zip.Reader, rep *MigrationReport) (*MigrationReport, error) {
	files := map[string]*zip.File{}
	for _, f := range zr.File {
		files[strings.ToLower(filepath.ToSlash(f.Name))] = f
	}
	pkgFile := files["extension/package.json"]
	if pkgFile == nil {
		return nil, errors.New("VSIX 缺少 extension/package.json")
	}
	pkgBytes := readZipEntry(pkgFile, 2*1024*1024)
	var pkg vsCodeExtPackageJSON
	if err := json.Unmarshal(StripBOM(pkgBytes), &pkg); err != nil {
		return nil, err
	}
	var caps []string
	// Extract themes
	for _, th := range pkg.Contributes.Themes {
		target := strings.ToLower("extension/" + strings.TrimPrefix(filepath.ToSlash(th.Path), "./"))
		if zf := files[target]; zf != nil {
			if raw := readZipEntry(zf, 4*1024*1024); len(raw) > 0 {
				if parsed, err := ParseVSCodeColorThemeJSON(raw, th.Label); err == nil {
					_ = m.SaveTheme(parsed)
					rep.ImportedThemes = append(rep.ImportedThemes, *parsed)
					rep.Settings.ActiveTheme = parsed.ID
					caps = append(caps, "theme")
				}
			}
		}
	}
	// Extract snippets
	var tpls []LiveTemplate
	for _, sn := range pkg.Contributes.Snippets {
		target := strings.ToLower("extension/" + strings.TrimPrefix(filepath.ToSlash(sn.Path), "./"))
		if zf := files[target]; zf != nil {
			if raw := readZipEntry(zf, 2*1024*1024); len(raw) > 0 {
				tpls = append(tpls, parseVSCodeSnippetBytes(StripBOM(raw), sn.Language)...)
			}
		}
	}
	if len(tpls) > 0 {
		rep.TemplatesAdded += m.MergeImportedTemplates(tpls)
		caps = append(caps, "snippets")
	}
	// Extract language file associations
	for _, lg := range pkg.Contributes.Languages {
		for _, ext := range lg.Extensions {
			if ext != "" && lg.ID != "" {
				rep.Settings.FileAssociations["*"+ext] = lg.ID
				caps = append(caps, "language")
			}
		}
	}
	displayName := pkg.DisplayName
	if displayName == "" || strings.HasPrefix(displayName, "%") {
		displayName = pkg.Name
	}
	extID := pkg.Name
	if pkg.Publisher != "" {
		extID = pkg.Publisher + "." + pkg.Name
	}
	status, note, finalCaps := classifyPluginCompat(extID, displayName, pkg.Description, dedupStrings(caps))
	pm := PluginManifest{
		ID:           "vs-" + slugify(extID),
		Name:         displayName,
		Version:      pkg.Version,
		Description:  pkg.Description,
		Author:       pkg.Publisher,
		Kind:         "vscode-extension",
		SourceIDE:    "vscode",
		CompatStatus: status,
		CompatNote:   note,
		Capabilities: finalCaps,
		Enabled:      true,
	}
	if saved, err := m.SavePluginManifest(pm); err == nil {
		rep.ImportedPlugins = append(rep.ImportedPlugins, *saved)
	}
	rep.SummaryItems = append(rep.SummaryItems, fmt.Sprintf("已安装 VS Code 扩展 %s (%s) — 主题 %d 套 / 片段 %d 条", displayName, pm.Version, len(rep.ImportedThemes), rep.TemplatesAdded))
	return rep, nil
}

func (m *Manager) installJetBrainsPluginArchive(filename string, rawData []byte, zr *zip.Reader, rep *MigrationReport) (*MigrationReport, error) {
	tmpDir, err := os.MkdirTemp("", "jetlite-jb-plug-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(tmpDir)

	var jars []string
	if strings.HasSuffix(strings.ToLower(filename), ".jar") {
		jp := filepath.Join(tmpDir, filepath.Base(filename))
		_ = os.WriteFile(jp, rawData, 0644)
		jars = []string{jp}
	} else {
		extractZipSafe(zr, tmpDir, 60*1024*1024)
		_ = filepath.WalkDir(tmpDir, func(p string, d os.DirEntry, err error) error {
			if err == nil && !d.IsDir() && strings.HasSuffix(strings.ToLower(d.Name()), ".jar") {
				jars = append(jars, p)
			}
			return nil
		})
	}

	pm, themes, tpls := inspectJetBrainsPluginJars(strings.TrimSuffix(filepath.Base(filename), filepath.Ext(filename)), jars)
	if pm == nil {
		// Fallback: maybe Eclipse OSGi plugin JAR with META-INF/MANIFEST.MF
		if len(jars) > 0 {
			if epm := inspectEclipsePluginEntry(jars[0]); epm != nil {
				saved, _ := m.SavePluginManifest(*epm)
				if saved != nil {
					rep.ImportedPlugins = append(rep.ImportedPlugins, *saved)
					rep.SummaryItems = append(rep.SummaryItems, "已安装 Eclipse 插件: "+saved.Name)
					return rep, nil
				}
			}
		}
		return nil, errors.New("归档内未找到 META-INF/plugin.xml 或有效的插件清单")
	}
	m.EnrichPluginRuntimeAssets(pm, tmpDir, jars)
	for _, t := range themes {
		_ = m.SaveTheme(&t)
		rep.ImportedThemes = append(rep.ImportedThemes, t)
		rep.Settings.ActiveTheme = t.ID
	}
	if len(tpls) > 0 {
		rep.TemplatesAdded += m.MergeImportedTemplates(tpls)
	}
	if saved, err := m.SavePluginManifest(*pm); err == nil {
		rep.ImportedPlugins = append(rep.ImportedPlugins, *saved)
	}
	wvNote := ""
	if pm.HasWebView {
		wvNote = " · 已提取原版 JCEF 前端界面"
	}
	rep.SummaryItems = append(rep.SummaryItems, fmt.Sprintf("已安装 JetBrains 插件 %s (%s) — 工具窗口 %d 个 / 主题 %d 套 / 模板 %d 条%s", pm.Name, pm.Version, len(pm.ToolWindows), len(rep.ImportedThemes), rep.TemplatesAdded, wvNote))
	return rep, nil
}

// ==================== 4. ONLINE PLUGIN MARKETPLACE (Open VSX + JetBrains Marketplace) ====================

func (m *Manager) SearchMarketplace(ctx context.Context, query, source string) []MarketplaceItem {
	query = strings.TrimSpace(query)
	if query == "" {
		query = "theme"
	}
	source = strings.ToLower(strings.TrimSpace(source))
	client := netproxy.NewClient(10 * time.Second)
	var mu sync.Mutex
	var out []MarketplaceItem
	var wg sync.WaitGroup

	if source == "" || source == "all" || source == "open-vsx" || source == "vscode" {
		wg.Add(1)
		go func() {
			defer wg.Done()
			u := "https://open-vsx.org/api/-/search?size=12&query=" + url.QueryEscape(query)
			req, _ := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
			resp, err := client.Do(req)
			if err != nil {
				return
			}
			defer resp.Body.Close()
			if resp.StatusCode != 200 {
				return
			}
			var parsed struct {
				Extensions []struct {
					Name        string `json:"name"`
					Namespace   string `json:"namespace"`
					DisplayName string `json:"displayName"`
					Version     string `json:"version"`
					Description string `json:"description"`
					DownloadCnt int    `json:"downloadCount"`
					Files       struct {
						Download string `json:"download"`
						Icon     string `json:"icon"`
					} `json:"files"`
				} `json:"extensions"`
			}
			if json.NewDecoder(io.LimitReader(resp.Body, 2*1024*1024)).Decode(&parsed) != nil {
				return
			}
			mu.Lock()
			for _, e := range parsed.Extensions {
				name := e.DisplayName
				if name == "" {
					name = e.Name
				}
				dl := e.Files.Download
				if dl == "" && e.Namespace != "" && e.Name != "" && e.Version != "" {
					dl = fmt.Sprintf("https://open-vsx.org/api/%s/%s/%s/file/%s.%s-%s.vsix", e.Namespace, e.Name, e.Version, e.Namespace, e.Name, e.Version)
				}
				out = append(out, MarketplaceItem{
					ID:          e.Namespace + "." + e.Name,
					Name:        name,
					Namespace:   e.Namespace,
					Version:     e.Version,
					Description: e.Description,
					Author:      e.Namespace,
					Source:      "open-vsx",
					DownloadURL: dl,
					IconURL:     e.Files.Icon,
					Downloads:   e.DownloadCnt,
				})
			}
			mu.Unlock()
		}()
	}

	if source == "" || source == "all" || source == "jetbrains" || source == "jb-marketplace" {
		wg.Add(1)
		go func() {
			defer wg.Done()
			u := "https://plugins.jetbrains.com/api/searchPlugins?max=12&search=" + url.QueryEscape(query)
			req, _ := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
			resp, err := client.Do(req)
			if err != nil {
				return
			}
			defer resp.Body.Close()
			if resp.StatusCode != 200 {
				return
			}
			var parsed struct {
				Plugins []struct {
					ID        int    `json:"id"`
					XMLId     string `json:"xmlId"`
					Name      string `json:"name"`
					Preview   string `json:"preview"`
					Downloads int    `json:"downloads"`
					Vendor    struct {
						Name string `json:"name"`
					} `json:"vendor"`
				} `json:"plugins"`
			}
			if json.NewDecoder(io.LimitReader(resp.Body, 2*1024*1024)).Decode(&parsed) != nil {
				return
			}
			mu.Lock()
			for _, p := range parsed.Plugins {
				id := p.XMLId
				if id == "" {
					id = fmt.Sprintf("jb-%d", p.ID)
				}
				out = append(out, MarketplaceItem{
					ID:          id,
					Name:        p.Name,
					Version:     "latest",
					Description: p.Preview,
					Author:      p.Vendor.Name,
					Source:      "jb-marketplace",
					DownloadURL: fmt.Sprintf("https://plugins.jetbrains.com/plugin/download?rel=true&pluginId=%s", url.QueryEscape(id)),
					Downloads:   p.Downloads,
				})
			}
			mu.Unlock()
		}()
	}

	wg.Wait()
	if out == nil {
		out = []MarketplaceItem{}
	}
	return out
}

func (m *Manager) InstallFromMarketplace(ctx context.Context, item MarketplaceItem) (*MigrationReport, error) {
	if item.DownloadURL == "" || (!strings.HasPrefix(item.DownloadURL, "https://") && !strings.HasPrefix(item.DownloadURL, "http://")) {
		return nil, errors.New("invalid marketplace download URL")
	}
	client := netproxy.NewClient(45 * time.Second)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, item.DownloadURL, nil)
	if err != nil {
		return nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("下载扩展失败: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("市场下载返回 HTTP %d", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 40*1024*1024))
	if err != nil {
		return nil, err
	}
	ext := ".zip"
	if item.Source == "open-vsx" || strings.HasSuffix(strings.ToLower(item.DownloadURL), ".vsix") {
		ext = ".vsix"
	} else if strings.HasSuffix(strings.ToLower(item.DownloadURL), ".jar") {
		ext = ".jar"
	}
	fname := slugify(item.ID) + ext
	rep, err := m.InstallPackageBytes(fname, data)
	if err != nil {
		// Even if plugin archive has non-standard layout, record manifest cleanly
		status, note, caps := classifyPluginCompat(item.ID, item.Name, item.Description, nil)
		pm := PluginManifest{
			ID:           slugify(item.ID),
			Name:         item.Name,
			Version:      item.Version,
			Description:  item.Description,
			Author:       item.Author,
			Kind:         "marketplace-plugin",
			SourceIDE:    item.Source,
			CompatStatus: status,
			CompatNote:   note,
			Capabilities: caps,
			Enabled:      true,
		}
		saved, saveErr := m.SavePluginManifest(pm)
		if saveErr != nil {
			return nil, err
		}
		return &MigrationReport{
			SourceFamily:    item.Source,
			SourceProduct:   item.Name,
			MigratedAt:      time.Now().Format(time.RFC3339),
			ImportedPlugins: []PluginManifest{*saved},
			SummaryItems:    []string{"已从市场同步插件清单: " + saved.Name},
		}, nil
	}
	return rep, nil
}

// ==================== INTERNAL PARSERS ====================

func globFiles(dir, pattern string) []string {
	if !dirExists(dir) {
		return nil
	}
	matches, _ := filepath.Glob(filepath.Join(dir, pattern))
	return matches
}

func extractXMLOption(xmlText, name string) string {
	re1 := regexp.MustCompile(`<option[^>]*name="` + regexp.QuoteMeta(name) + `"[^>]*value="([^"]*)"`)
	if m := re1.FindStringSubmatch(xmlText); m != nil {
		return m[1]
	}
	re2 := regexp.MustCompile(`<option[^>]*value="([^"]*)"[^>]*name="` + regexp.QuoteMeta(name) + `"`)
	if m := re2.FindStringSubmatch(xmlText); m != nil {
		return m[1]
	}
	return ""
}

func mapJetBrainsKeymapName(name string) string {
	low := strings.ToLower(name)
	switch {
	case strings.Contains(low, "vscode") || strings.Contains(low, "visual studio code"):
		return "vscode"
	case strings.Contains(low, "eclipse"):
		return "eclipse"
	case strings.Contains(low, "mac"):
		return "intellij-mac"
	default:
		if runtime.GOOS == "darwin" {
			return "intellij-mac"
		}
		return "intellij-win"
	}
}

func parseJetBrainsKeymapXML(data []byte) []MigratedKeybinding {
	var parsed struct {
		Actions []struct {
			ID        string `xml:"id,attr"`
			Shortcuts []struct {
				First  string `xml:"first-keystroke,attr"`
				Second string `xml:"second-keystroke,attr"`
			} `xml:"keyboard-shortcut"`
		} `xml:"action"`
	}
	if xml.Unmarshal(data, &parsed) != nil {
		return nil
	}
	var out []MigratedKeybinding
	for _, a := range parsed.Actions {
		for _, sc := range a.Shortcuts {
			if sc.First == "" {
				continue
			}
			key := sc.First
			if sc.Second != "" {
				key += " " + sc.Second
			}
			out = append(out, MigratedKeybinding{Source: "jetbrains", Key: key, Command: a.ID})
		}
	}
	return out
}

func parseJetBrainsJDKTable(data []byte, home string) []MigratedSDK {
	var parsed struct {
		Components []struct {
			JDKs []struct {
				Name struct {
					Val string `xml:"value,attr"`
				} `xml:"name"`
				Type struct {
					Val string `xml:"value,attr"`
				} `xml:"type"`
				Version struct {
					Val string `xml:"value,attr"`
				} `xml:"version"`
				HomePath struct {
					Val string `xml:"value,attr"`
				} `xml:"homePath"`
			} `xml:"jdk"`
		} `xml:"component"`
	}
	if xml.Unmarshal(data, &parsed) != nil {
		return nil
	}
	var out []MigratedSDK
	for _, c := range parsed.Components {
		for _, j := range c.JDKs {
			p := strings.ReplaceAll(j.HomePath.Val, "$USER_HOME$", home)
			if p == "" {
				continue
			}
			kind := "jdk"
			if strings.Contains(strings.ToLower(j.Type.Val), "python") {
				kind = "python"
			}
			out = append(out, MigratedSDK{
				Name:    j.Name.Val,
				Kind:    kind,
				Path:    p,
				Version: j.Version.Val,
				Source:  "jetbrains",
			})
		}
	}
	return out
}

func parseJetBrainsTemplatesXML(data []byte, groupFallback string) []LiveTemplate {
	var parsed struct {
		Group     string `xml:"group,attr"`
		Templates []struct {
			Name        string `xml:"name,attr"`
			Value       string `xml:"value,attr"`
			Description string `xml:"description,attr"`
			Context     struct {
				Options []struct {
					Name  string `xml:"name,attr"`
					Value string `xml:"value,attr"`
				} `xml:"option"`
			} `xml:"context"`
		} `xml:"template"`
	}
	if xml.Unmarshal(data, &parsed) != nil {
		return nil
	}
	var out []LiveTemplate
	reVar := regexp.MustCompile(`\$([A-Za-z0-9_]+)\$`)
	for _, t := range parsed.Templates {
		if t.Name == "" || t.Value == "" {
			continue
		}
		lang := strings.ToLower(groupFallback)
		for _, opt := range t.Context.Options {
			if strings.EqualFold(opt.Value, "true") {
				ln := strings.ToLower(opt.Name)
				switch {
				case strings.Contains(ln, "java"):
					lang = "java"
				case strings.Contains(ln, "python"):
					lang = "python"
				case strings.Contains(ln, "sql"):
					lang = "sql"
				case strings.Contains(ln, "typescript"):
					lang = "typescript"
				case strings.Contains(ln, "javascript"):
					lang = "javascript"
				case strings.Contains(ln, "go"):
					lang = "go"
				}
			}
		}
		// Convert JetBrains $VAR$ and $END$ into Monaco snippet placeholders
		val := strings.ReplaceAll(t.Value, "&#10;", "\n")
		val = strings.ReplaceAll(val, "$END$", "$0")
		idx := 1
		varMap := map[string]int{}
		val = reVar.ReplaceAllStringFunc(val, func(tok string) string {
			vn := strings.Trim(tok, "$")
			if vn == "SELECTION" {
				return "${1}"
			}
			n, ok := varMap[vn]
			if !ok {
				n = idx
				varMap[vn] = n
				idx++
			}
			return fmt.Sprintf("${%d:%s}", n, vn)
		})
		out = append(out, LiveTemplate{
			Abbrev:      t.Name,
			Description: t.Description,
			Language:    lang,
			Template:    val,
		})
	}
	return out
}

func parseJetBrainsRecentProjects(data []byte, home string) []string {
	s := string(data)
	re := regexp.MustCompile(`key="([^"]+)"`)
	var out []string
	for _, mm := range re.FindAllStringSubmatch(s, -1) {
		p := strings.ReplaceAll(mm[1], "$USER_HOME$", home)
		if strings.HasPrefix(p, "/") || (len(p) >= 3 && p[1] == ':') {
			out = append(out, filepath.Clean(p))
		}
	}
	return out
}

func parseJetBrainsDataSources(data []byte, home string) []MigratedDataSource {
	return parseJetBrainsDataSourcesWithLocal(data, nil, "global", "", home)
}

func inspectJetBrainsPluginJars(fallbackName string, jarPaths []string) (*PluginManifest, []ImportedTheme, []LiveTemplate) {
	var manifest *PluginManifest
	var themes []ImportedTheme
	var tpls []LiveTemplate
	var caps []string

	for _, jp := range jarPaths {
		zr, err := zip.OpenReader(jp)
		if err != nil {
			continue
		}
		for _, f := range zr.File {
			ln := strings.ToLower(filepath.ToSlash(f.Name))
			switch {
			case ln == "meta-inf/plugin.xml" && manifest == nil:
				raw := readZipEntry(f, 512*1024)
				var pxml struct {
					ID          string `xml:"id"`
					Name        string `xml:"name"`
					Version     string `xml:"version"`
					Description string `xml:"description"`
					Vendor      string `xml:"vendor"`
				}
				if xml.Unmarshal(StripBOM(raw), &pxml) == nil && (pxml.Name != "" || pxml.ID != "") {
					id := pxml.ID
					if id == "" {
						id = pxml.Name
					}
					name := pxml.Name
					if name == "" {
						name = fallbackName
					}
					desc := stripHTMLTags(pxml.Description)
					if len(desc) > 180 {
						desc = desc[:180] + "..."
					}
					manifest = &PluginManifest{
						ID:          "jb-" + slugify(id),
						Name:        strings.TrimSpace(name),
						Version:     strings.TrimSpace(pxml.Version),
						Description: desc,
						Author:      strings.TrimSpace(pxml.Vendor),
						Kind:        "jetbrains-plugin",
						SourceIDE:   "jetbrains",
						Enabled:     true,
					}
				}
			case strings.HasSuffix(ln, ".theme.json"):
				if raw := readZipEntry(f, 2*1024*1024); len(raw) > 0 {
					t := parseJBThemeJSON(strings.TrimSuffix(filepath.Base(f.Name), ".theme.json"), StripBOM(raw))
					themes = append(themes, *t)
					caps = append(caps, "theme")
				}
			case strings.HasSuffix(ln, ".icls") || (strings.Contains(ln, "color") && strings.HasSuffix(ln, ".xml")):
				if raw := readZipEntry(f, 2*1024*1024); len(raw) > 0 && bytes.Contains(raw, []byte("<scheme")) {
					if t, err := parseICLSBytes(strings.TrimSuffix(filepath.Base(f.Name), filepath.Ext(f.Name)), StripBOM(raw)); err == nil {
						themes = append(themes, *t)
						caps = append(caps, "theme")
					}
				}
			case strings.Contains(ln, "livetemplate") && strings.HasSuffix(ln, ".xml"):
				if raw := readZipEntry(f, 1*1024*1024); len(raw) > 0 && bytes.Contains(raw, []byte("<templateSet")) {
					parsed := parseJetBrainsTemplatesXML(StripBOM(raw), strings.TrimSuffix(filepath.Base(f.Name), ".xml"))
					if len(parsed) > 0 {
						tpls = append(tpls, parsed...)
						caps = append(caps, "snippets")
					}
				}
			}
		}
		_ = zr.Close()
	}

	if manifest != nil {
		status, note, finalCaps := classifyPluginCompat(manifest.ID, manifest.Name, manifest.Description, dedupStrings(caps))
		manifest.CompatStatus = status
		manifest.CompatNote = note
		manifest.Capabilities = finalCaps
	}
	return manifest, themes, tpls
}

type vsCodeExtPackageJSON struct {
	Name        string `json:"name"`
	DisplayName string `json:"displayName"`
	Publisher   string `json:"publisher"`
	Version     string `json:"version"`
	Description string `json:"description"`
	Contributes struct {
		Themes []struct {
			Label   string `json:"label"`
			UITheme string `json:"uiTheme"`
			Path    string `json:"path"`
		} `json:"themes"`
		Snippets []struct {
			Language string `json:"language"`
			Path     string `json:"path"`
		} `json:"snippets"`
		Languages []struct {
			ID         string   `json:"id"`
			Extensions []string `json:"extensions"`
		} `json:"languages"`
	} `json:"contributes"`
}

func inspectVSCodeExtensionDir(extDir string) (*PluginManifest, []ImportedTheme, []LiveTemplate, map[string]string) {
	b, err := os.ReadFile(filepath.Join(extDir, "package.json"))
	if err != nil {
		return nil, nil, nil, nil
	}
	var pkg vsCodeExtPackageJSON
	if json.Unmarshal(StripBOM(b), &pkg) != nil || pkg.Name == "" {
		return nil, nil, nil, nil
	}
	// Resolve %nls% display name from package.nls.json if present
	nls := map[string]string{}
	if nb, err := os.ReadFile(filepath.Join(extDir, "package.nls.json")); err == nil {
		_ = json.Unmarshal(StripBOM(nb), &nls)
	}
	resolveNLS := func(s string) string {
		if strings.HasPrefix(s, "%") && strings.HasSuffix(s, "%") {
			if v := nls[strings.Trim(s, "%")]; v != "" {
				return v
			}
		}
		return s
	}

	var themes []ImportedTheme
	var tpls []LiveTemplate
	var caps []string
	langAssoc := map[string]string{}

	for _, th := range pkg.Contributes.Themes {
		tp := filepath.Join(extDir, filepath.FromSlash(th.Path))
		if raw, err := os.ReadFile(tp); err == nil {
			if parsed, err := ParseVSCodeColorThemeJSON(raw, resolveNLS(th.Label)); err == nil {
				themes = append(themes, *parsed)
				caps = append(caps, "theme")
			}
		}
	}
	for _, sn := range pkg.Contributes.Snippets {
		sp := filepath.Join(extDir, filepath.FromSlash(sn.Path))
		if raw, err := os.ReadFile(sp); err == nil {
			parsed := parseVSCodeSnippetBytes(StripBOM(raw), sn.Language)
			if len(parsed) > 0 {
				tpls = append(tpls, parsed...)
				caps = append(caps, "snippets")
			}
		}
	}
	for _, lg := range pkg.Contributes.Languages {
		for _, ext := range lg.Extensions {
			if ext != "" && lg.ID != "" {
				langAssoc["*"+ext] = lg.ID
				caps = append(caps, "language")
			}
		}
	}

	displayName := resolveNLS(pkg.DisplayName)
	if displayName == "" {
		displayName = pkg.Name
	}
	desc := resolveNLS(pkg.Description)
	if len(desc) > 180 {
		desc = desc[:180] + "..."
	}
	extID := pkg.Name
	if pkg.Publisher != "" {
		extID = pkg.Publisher + "." + pkg.Name
	}
	status, note, finalCaps := classifyPluginCompat(extID, displayName, desc, dedupStrings(caps))
	pm := &PluginManifest{
		ID:           "vs-" + slugify(extID),
		Name:         displayName,
		Version:      pkg.Version,
		Description:  desc,
		Author:       pkg.Publisher,
		Kind:         "vscode-extension",
		SourceIDE:    "vscode",
		CompatStatus: status,
		CompatNote:   note,
		Capabilities: finalCaps,
		Enabled:      true,
	}
	return pm, themes, tpls, langAssoc
}

func parseVSCodeSnippetBytes(data []byte, langFallback string) []LiveTemplate {
	clean := StripJSONC(string(data))
	var raw map[string]struct {
		Prefix      interface{} `json:"prefix"`
		Body        interface{} `json:"body"`
		Description string      `json:"description"`
		Scope       string      `json:"scope"`
	}
	if json.Unmarshal([]byte(clean), &raw) != nil {
		return nil
	}
	var out []LiveTemplate
	for name, item := range raw {
		var abbrev string
		switch pv := item.Prefix.(type) {
		case string:
			abbrev = pv
		case []interface{}:
			if len(pv) > 0 {
				abbrev, _ = pv[0].(string)
			}
		}
		var body string
		switch bv := item.Body.(type) {
		case string:
			body = bv
		case []interface{}:
			var lines []string
			for _, l := range bv {
				if s, ok := l.(string); ok {
					lines = append(lines, s)
				}
			}
			body = strings.Join(lines, "\n")
		}
		if abbrev == "" || body == "" {
			continue
		}
		lang := langFallback
		if item.Scope != "" {
			lang = strings.Split(item.Scope, ",")[0]
		}
		if lang == "" {
			lang = "plaintext"
		}
		desc := item.Description
		if desc == "" {
			desc = name
		}
		out = append(out, LiveTemplate{
			Abbrev:      abbrev,
			Description: desc,
			Language:    strings.TrimSpace(lang),
			Template:    body,
		})
	}
	return out
}

func parseVSCodeRecentStorage(data []byte) []string {
	var raw map[string]interface{}
	if json.Unmarshal(data, &raw) != nil {
		return nil
	}
	var uris []string
	var walk func(v interface{})
	walk = func(v interface{}) {
		switch x := v.(type) {
		case string:
			if strings.HasPrefix(x, "file://") {
				uris = append(uris, x)
			}
		case []interface{}:
			for _, e := range x {
				walk(e)
			}
		case map[string]interface{}:
			for k, val := range x {
				if k == "folderUri" || k == "configPath" || k == "openedPathsList" || k == "entries" || k == "workspaces3" || k == "backupWorkspaces" || k == "folders" {
					walk(val)
				}
			}
		}
	}
	walk(raw)
	var out []string
	for _, u := range uris {
		if parsed, err := url.Parse(u); err == nil && parsed.Scheme == "file" {
			p, _ := url.PathUnescape(parsed.Path)
			if runtime.GOOS == "windows" && strings.HasPrefix(p, "/") && len(p) >= 3 && p[2] == ':' {
				p = p[1:]
			}
			p = filepath.Clean(filepath.FromSlash(p))
			if p != "" && p != "." {
				out = append(out, p)
			}
		}
	}
	return out
}

func parseSQLToolsConn(cm map[string]interface{}) *MigratedDataSource {
	driverRaw, _ := cm["driver"].(string)
	low := strings.ToLower(driverRaw)
	driver := ""
	switch {
	case strings.Contains(low, "postgres"):
		driver = "postgres"
	case strings.Contains(low, "mysql") || strings.Contains(low, "maria"):
		driver = "mysql"
	case strings.Contains(low, "sqlite"):
		driver = "sqlite"
	default:
		return nil
	}
	name, _ := cm["name"].(string)
	dbName, _ := cm["database"].(string)
	host, _ := cm["server"].(string)
	user, _ := cm["username"].(string)
	port := 0
	if p, ok := cm["port"].(float64); ok {
		port = int(p)
	}
	if name == "" {
		name = dbName
	}
	return &MigratedDataSource{
		Name: name, Driver: driver, Host: host, Port: port, Database: dbName, Username: user, Source: "vscode-sqltools",
	}
}

func parseJavaProperties(text string) map[string]string {
	out := map[string]string{}
	for _, line := range strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n") {
		t := strings.TrimSpace(line)
		if t == "" || strings.HasPrefix(t, "#") || strings.HasPrefix(t, "!") {
			continue
		}
		if kv := strings.SplitN(t, "=", 2); len(kv) == 2 {
			k := strings.TrimSpace(kv[0])
			v := strings.TrimSpace(kv[1])
			v = strings.ReplaceAll(v, `\:`, ":")
			v = strings.ReplaceAll(v, `\=`, "=")
			out[k] = v
		}
	}
	return out
}

func parseEclipseTemplatesXML(xmlText string) []LiveTemplate {
	var parsed struct {
		Templates []struct {
			Name        string `xml:"name,attr"`
			Description string `xml:"description,attr"`
			Context     string `xml:"context,attr"`
			Pattern     string `xml:",chardata"`
		} `xml:"template"`
	}
	if xml.Unmarshal([]byte(xmlText), &parsed) != nil {
		return nil
	}
	var out []LiveTemplate
	for _, t := range parsed.Templates {
		if t.Name == "" || strings.TrimSpace(t.Pattern) == "" {
			continue
		}
		lang := "java"
		if strings.Contains(strings.ToLower(t.Context), "xml") {
			lang = "xml"
		}
		pat := strings.ReplaceAll(strings.TrimSpace(t.Pattern), "${cursor}", "$0")
		out = append(out, LiveTemplate{
			Abbrev:      t.Name,
			Description: t.Description,
			Language:    lang,
			Template:    pat,
		})
	}
	return out
}

func inspectEclipsePluginEntry(entryPath string) *PluginManifest {
	var mfBytes []byte
	if dirExists(entryPath) {
		mfBytes, _ = os.ReadFile(filepath.Join(entryPath, "META-INF", "MANIFEST.MF"))
	} else if strings.HasSuffix(strings.ToLower(entryPath), ".jar") {
		if zr, err := zip.OpenReader(entryPath); err == nil {
			for _, f := range zr.File {
				if strings.EqualFold(filepath.ToSlash(f.Name), "META-INF/MANIFEST.MF") {
					mfBytes = readZipEntry(f, 256*1024)
					break
				}
			}
			_ = zr.Close()
		}
	}
	if len(mfBytes) == 0 {
		return nil
	}
	headers := map[string]string{}
	for _, line := range strings.Split(strings.ReplaceAll(string(mfBytes), "\r\n", "\n"), "\n") {
		if kv := strings.SplitN(line, ":", 2); len(kv) == 2 {
			headers[strings.TrimSpace(kv[0])] = strings.TrimSpace(kv[1])
		}
	}
	sym := strings.Split(headers["Bundle-SymbolicName"], ";")[0]
	if sym == "" {
		return nil
	}
	name := headers["Bundle-Name"]
	if name == "" || strings.HasPrefix(name, "%") {
		name = sym
	}
	ver := headers["Bundle-Version"]
	vendor := headers["Bundle-Vendor"]
	if strings.HasPrefix(vendor, "%") {
		vendor = ""
	}
	status, note, caps := classifyPluginCompat(sym, name, "Eclipse OSGi Plugin", nil)
	return &PluginManifest{
		ID:           "ec-" + slugify(sym),
		Name:         name,
		Version:      ver,
		Description:  "Eclipse Plugin (" + sym + ")",
		Author:       vendor,
		Kind:         "eclipse-plugin",
		SourceIDE:    "eclipse",
		CompatStatus: status,
		CompatNote:   note,
		Capabilities: caps,
		Enabled:      true,
	}
}

func readZipEntry(f *zip.File, maxBytes int64) []byte {
	rc, err := f.Open()
	if err != nil {
		return nil
	}
	defer rc.Close()
	b, _ := io.ReadAll(io.LimitReader(rc, maxBytes))
	return b
}

func extractZipSafe(zr *zip.Reader, dest string, maxTotal int64) {
	var written int64
	for _, f := range zr.File {
		if f.FileInfo().IsDir() {
			continue
		}
		clean := filepath.Clean(filepath.FromSlash(f.Name))
		if strings.HasPrefix(clean, "..") || filepath.IsAbs(clean) {
			continue
		}
		target := filepath.Join(dest, clean)
		_ = os.MkdirAll(filepath.Dir(target), 0755)
		rc, err := f.Open()
		if err != nil {
			continue
		}
		out, err := os.Create(target)
		if err == nil {
			n, _ := io.Copy(out, io.LimitReader(rc, maxTotal-written))
			written += n
			_ = out.Close()
		}
		_ = rc.Close()
		if written >= maxTotal {
			break
		}
	}
}

func stripHTMLTags(s string) string {
	re := regexp.MustCompile(`<[^>]*>`)
	s = re.ReplaceAllString(s, " ")
	s = strings.Join(strings.Fields(s), " ")
	return strings.TrimSpace(s)
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
