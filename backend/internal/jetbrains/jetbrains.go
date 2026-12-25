package jetbrains

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

type IdeaProjectInfo struct {
	HasIdeaDir   bool              `json:"hasIdeaDir"`
	ProjectName  string            `json:"projectName"`
	Modules      []string          `json:"modules"`
	JDKName      string            `json:"jdkName,omitempty"`
	LanguageLvl  string            `json:"languageLevel,omitempty"`
	VCSMappings  []string          `json:"vcsMappings"`
	EditorConfig map[string]string `json:"editorConfig"`
	HasDataSrc   bool              `json:"hasDataSources"`
}

type ImportedTheme struct {
	ID         string            `json:"id"`
	Name       string            `json:"name"`
	Dark       bool              `json:"dark"`
	Source     string            `json:"source"`
	UIColors   map[string]string `json:"uiColors"`
	EditorCols map[string]string `json:"editorColors"`
	TokenRules []TokenRule       `json:"tokenRules"`
}

type TokenRule struct {
	Token      string `json:"token"`
	Foreground string `json:"foreground,omitempty"`
	Background string `json:"background,omitempty"`
	FontStyle  string `json:"fontStyle,omitempty"`
}

type LiveTemplate struct {
	Abbrev      string `json:"abbrev"`
	Description string `json:"description"`
	Language    string `json:"language"`
	Template    string `json:"template"`
}

type PluginToolWindow struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Anchor      string `json:"anchor"` // "right", "left", "bottom"
	IconPath    string `json:"iconPath,omitempty"`
	IconDataURL string `json:"iconDataUrl,omitempty"`
	Secondary   bool   `json:"secondary,omitempty"`
}

type PluginAction struct {
	ID          string `json:"id"`
	Text        string `json:"text"`
	Description string `json:"description,omitempty"`
	Group       string `json:"group,omitempty"`
	Shortcut    string `json:"shortcut,omitempty"`
}

type PluginManifest struct {
	ID              string             `json:"id"`
	Name            string             `json:"name"`
	Version         string             `json:"version"`
	Description     string             `json:"description"`
	Author          string             `json:"author,omitempty"`
	Kind            string             `json:"kind"` // "jetlite-js", "jetbrains-plugin", "vscode-extension", "eclipse-plugin", "jetbrains-theme-jar"
	SourceIDE       string             `json:"sourceIde,omitempty"` // "jetbrains", "vscode", "eclipse", "open-vsx", "jb-marketplace", "jetlite"
	CompatStatus    string             `json:"compatStatus,omitempty"` // "native-built-in", "jcef-webview", "theme-active", "snippets-active", "language-active", "imported"
	CompatNote      string             `json:"compatNote,omitempty"`
	Capabilities    []string           `json:"capabilities,omitempty"`
	Enabled         bool               `json:"enabled"`
	EntryFile       string             `json:"entryFile,omitempty"`
	InstallPath     string             `json:"installPath,omitempty"`
	IconDataURL     string             `json:"iconDataUrl,omitempty"`
	ToolWindows     []PluginToolWindow `json:"toolWindows,omitempty"`
	Actions         []PluginAction     `json:"actions,omitempty"`
	HasWebView      bool               `json:"hasWebView,omitempty"`
	WebViewEntry    string             `json:"webViewEntry,omitempty"`
	WebViewDir      string             `json:"webViewDir,omitempty"`
	SourcePluginDir string             `json:"sourcePluginDir,omitempty"`
	UIAdapter       string             `json:"uiAdapter,omitempty"` // "jcef-webview", "joycode-native", "devhelper-native", "generic-toolwindow"
}

type HTTPRequestResult struct {
	Method     string            `json:"method"`
	URL        string            `json:"url"`
	StatusCode int               `json:"statusCode"`
	Status     string            `json:"status"`
	DurationMs int64             `json:"durationMs"`
	Headers    map[string]string `json:"headers"`
	Body       string            `json:"body"`
	SizeBytes  int               `json:"sizeBytes"`
}

type Manager struct {
	configDir  string
	themesDir  string
	pluginsDir string
}

func NewManager(configDir string) *Manager {
	td := filepath.Join(configDir, "themes")
	pd := filepath.Join(configDir, "plugins")
	_ = os.MkdirAll(td, 0755)
	_ = os.MkdirAll(pd, 0755)
	m := &Manager{configDir: configDir, themesDir: td, pluginsDir: pd}
	m.ensureBuiltinPlugins()
	return m
}

func (m *Manager) ensureBuiltinPlugins() {
	// Seed a useful built-in example JetLite plugin so plugin system works out of the box
	pdir := filepath.Join(m.pluginsDir, "jetlite-devtools")
	manifestPath := filepath.Join(pdir, "manifest.json")
	if _, err := os.Stat(manifestPath); err == nil {
		return
	}
	_ = os.MkdirAll(pdir, 0755)
	manifest := PluginManifest{
		ID:          "jetlite-devtools",
		Name:        "JetLite DevTools (JSON / JWT / Base64 / UUID)",
		Version:     "1.0.0",
		Description: "Built-in lightweight developer utilities inspired by JetBrains String Manipulation & JSON tools",
		Author:      "JetLite Core",
		Kind:        "jetlite-js",
		Enabled:     true,
		EntryFile:   "plugin.js",
	}
	b, _ := json.MarshalIndent(manifest, "", "  ")
	_ = os.WriteFile(manifestPath, b, 0644)
	_ = os.WriteFile(filepath.Join(pdir, "plugin.js"), []byte(`// Built-in JetLite DevTools plugin
window.__JETLITE_PLUGINS__ = window.__JETLITE_PLUGINS__ || {};
window.__JETLITE_PLUGINS__["jetlite-devtools"] = {
  commands: [
    { id: "devtools.formatJson", title: "DevTools: Format JSON Selection" },
    { id: "devtools.base64Encode", title: "DevTools: Base64 Encode" },
    { id: "devtools.base64Decode", title: "DevTools: Base64 Decode" },
    { id: "devtools.uuid", title: "DevTools: Insert UUID v4" }
  ]
};
`), 0644)
}

func (m *Manager) InspectIdeaProject(root string) *IdeaProjectInfo {
	info := &IdeaProjectInfo{
		ProjectName:  filepath.Base(root),
		Modules:      []string{},
		VCSMappings:  []string{},
		EditorConfig: map[string]string{},
	}
	ideaDir := filepath.Join(root, ".idea")
	if st, err := os.Stat(ideaDir); err == nil && st.IsDir() {
		info.HasIdeaDir = true
	}
	if b, err := os.ReadFile(filepath.Join(ideaDir, ".name")); err == nil && strings.TrimSpace(string(b)) != "" {
		info.ProjectName = strings.TrimSpace(string(b))
	}
	if b, err := os.ReadFile(filepath.Join(ideaDir, "modules.xml")); err == nil {
		re := regexp.MustCompile(`fileurl="file://\$PROJECT_DIR\$/([^"]+)"`)
		for _, match := range re.FindAllStringSubmatch(string(b), -1) {
			info.Modules = append(info.Modules, match[1])
		}
	}
	if b, err := os.ReadFile(filepath.Join(ideaDir, "misc.xml")); err == nil {
		s := string(b)
		if m := regexp.MustCompile(`project-jdk-name="([^"]+)"`).FindStringSubmatch(s); m != nil {
			info.JDKName = m[1]
		}
		if m := regexp.MustCompile(`languageLevel="([^"]+)"`).FindStringSubmatch(s); m != nil {
			info.LanguageLvl = m[1]
		}
	}
	if b, err := os.ReadFile(filepath.Join(ideaDir, "vcs.xml")); err == nil {
		re := regexp.MustCompile(`vcs="([^"]+)"`)
		for _, match := range re.FindAllStringSubmatch(string(b), -1) {
			if match[1] != "" {
				info.VCSMappings = append(info.VCSMappings, match[1])
			}
		}
	}
	if _, err := os.Stat(filepath.Join(ideaDir, "dataSources.xml")); err == nil {
		info.HasDataSrc = true
	}
	if b, err := os.ReadFile(filepath.Join(root, ".editorconfig")); err == nil {
		for _, line := range strings.Split(string(b), "\n") {
			line = strings.TrimSpace(line)
			if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, "[") {
				continue
			}
			if kv := strings.SplitN(line, "=", 2); len(kv) == 2 {
				info.EditorConfig[strings.TrimSpace(kv[0])] = strings.TrimSpace(kv[1])
			}
		}
	}
	return info
}

func normalizeHex(val string) string {
	val = strings.TrimSpace(val)
	if val == "" {
		return ""
	}
	val = strings.TrimPrefix(val, "#")
	if len(val) == 6 || len(val) == 8 {
		return "#" + val
	}
	return ""
}

// ParseICLS parses JetBrains .icls / .xml editor color scheme files!
type iclsScheme struct {
	Name   string `xml:"name,attr"`
	Parent string `xml:"parent_scheme,attr"`
	Colors struct {
		Options []struct {
			Name  string `xml:"name,attr"`
			Value string `xml:"value,attr"`
		} `xml:"option"`
	} `xml:"colors"`
	Attributes struct {
		Options []struct {
			Name  string `xml:"name,attr"`
			Value struct {
				Options []struct {
					Name  string `xml:"name,attr"`
					Value string `xml:"value,attr"`
				} `xml:"option"`
			} `xml:"value"`
		} `xml:"option"`
	} `xml:"attributes"`
}

func parseICLSBytes(nameFallback string, data []byte) (*ImportedTheme, error) {
	var scheme iclsScheme
	if err := xml.Unmarshal(data, &scheme); err != nil {
		return nil, err
	}
	name := scheme.Name
	if name == "" {
		name = nameFallback
	}
	dark := !strings.Contains(strings.ToLower(scheme.Parent), "default") && !strings.Contains(strings.ToLower(name), "light")
	theme := &ImportedTheme{
		ID:         "jb-" + strings.ToLower(regexp.MustCompile(`[^a-zA-Z0-9]+`).ReplaceAllString(name, "-")),
		Name:       name,
		Dark:       dark,
		Source:     "jetbrains-icls",
		UIColors:   map[string]string{},
		EditorCols: map[string]string{},
		TokenRules: []TokenRule{},
	}
	for _, c := range scheme.Colors.Options {
		if hex := normalizeHex(c.Value); hex != "" {
			switch c.Name {
			case "CARET_ROW_COLOR":
				theme.EditorCols["editor.lineHighlightBackground"] = hex
			case "GUTTER_BACKGROUND":
				theme.EditorCols["editorGutter.background"] = hex
			case "LINE_NUMBERS_COLOR":
				theme.EditorCols["editorLineNumber.foreground"] = hex
			case "SELECTION_BACKGROUND":
				theme.EditorCols["editor.selectionBackground"] = hex
			}
		}
	}
	jbToMonacoToken := map[string]string{
		"DEFAULT_KEYWORD":       "keyword",
		"JAVA_KEYWORD":          "keyword",
		"PY.KEYWORD":            "keyword",
		"DEFAULT_STRING":        "string",
		"DEFAULT_NUMBER":        "number",
		"DEFAULT_LINE_COMMENT":  "comment",
		"DEFAULT_BLOCK_COMMENT": "comment",
		"DEFAULT_CLASS_NAME":    "type",
		"DEFAULT_FUNCTION_DECLARATION": "function",
		"DEFAULT_IDENTIFIER":    "identifier",
		"DEFAULT_METADATA":      "annotation",
		"DEFAULT_CONSTANT":      "constant",
	}
	for _, a := range scheme.Attributes.Options {
		var fg, bg, fontStyle string
		for _, opt := range a.Value.Options {
			switch opt.Name {
			case "FOREGROUND":
				fg = strings.TrimPrefix(normalizeHex(opt.Value), "#")
			case "BACKGROUND":
				bg = strings.TrimPrefix(normalizeHex(opt.Value), "#")
			case "FONT_TYPE":
				switch opt.Value {
				case "1":
					fontStyle = "bold"
				case "2":
					fontStyle = "italic"
				case "3":
					fontStyle = "bold italic"
				}
			}
		}
		if a.Name == "TEXT" {
			if bg != "" {
				theme.EditorCols["editor.background"] = "#" + bg
				theme.UIColors["--bg-editor"] = "#" + bg
			}
			if fg != "" {
				theme.EditorCols["editor.foreground"] = "#" + fg
				theme.UIColors["--text-primary"] = "#" + fg
			}
			continue
		}
		if tok, ok := jbToMonacoToken[a.Name]; ok && (fg != "" || fontStyle != "") {
			theme.TokenRules = append(theme.TokenRules, TokenRule{
				Token:      tok,
				Foreground: fg,
				Background: bg,
				FontStyle:  fontStyle,
			})
		}
	}
	return theme, nil
}

// ImportThemeFile supports JetBrains .icls, .xml, .theme.json, and JetBrains Theme .jar plugins!
func (m *Manager) ImportThemeFile(filename string, data []byte) (*ImportedTheme, error) {
	lower := strings.ToLower(filename)
	var theme *ImportedTheme
	var err error

	switch {
	case strings.HasSuffix(lower, ".vsix"):
		theme, err = ParseVSCodeVSIX(data, filename)
		if err != nil {
			return nil, err
		}
		pm := PluginManifest{
			ID:          theme.ID,
			Name:        theme.Name,
			Version:     "imported",
			Description: "Imported from VS Code extension " + filepath.Base(filename),
			Kind:        "vscode-vsix",
			Enabled:     true,
		}
		pdir := filepath.Join(m.pluginsDir, pm.ID)
		_ = os.MkdirAll(pdir, 0755)
		mb, _ := json.MarshalIndent(pm, "", "  ")
		_ = os.WriteFile(filepath.Join(pdir, "manifest.json"), mb, 0644)

	case strings.HasSuffix(lower, ".epf"):
		theme, err = ParseEclipseEPF(data, filename)
		if err != nil {
			return nil, err
		}
		pm := PluginManifest{
			ID:          theme.ID,
			Name:        theme.Name,
			Version:     "imported",
			Description: "Imported from Eclipse preferences " + filepath.Base(filename),
			Kind:        "eclipse-epf",
			Enabled:     true,
		}
		pdir := filepath.Join(m.pluginsDir, pm.ID)
		_ = os.MkdirAll(pdir, 0755)
		mb, _ := json.MarshalIndent(pm, "", "  ")
		_ = os.WriteFile(filepath.Join(pdir, "manifest.json"), mb, 0644)

	case strings.HasSuffix(lower, ".jar") || strings.HasSuffix(lower, ".zip"):
		zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
		if err != nil {
			return nil, fmt.Errorf("invalid jar/zip: %w", err)
		}
		var themeJSON []byte
		var iclsData []byte
		var pluginName string
		for _, f := range zr.File {
			fl := strings.ToLower(f.Name)
			rc, err := f.Open()
			if err != nil {
				continue
			}
			content, _ := io.ReadAll(rc)
			_ = rc.Close()
			if fl == "meta-inf/plugin.xml" {
				if m := regexp.MustCompile(`<name>([^<]+)</name>`).FindSubmatch(content); m != nil {
					pluginName = strings.TrimSpace(string(m[1]))
				}
			} else if strings.HasSuffix(fl, ".theme.json") && len(themeJSON) == 0 {
				themeJSON = content
			} else if (strings.HasSuffix(fl, ".icls") || strings.HasSuffix(fl, ".xml")) && strings.Contains(string(content), "<scheme") && len(iclsData) == 0 {
				iclsData = content
			}
		}
		if len(iclsData) > 0 {
			theme, err = parseICLSBytes(pluginName, StripBOM(iclsData))
			if err != nil {
				return nil, err
			}
			theme.Source = "jetbrains-theme-jar"
		} else if len(themeJSON) > 0 {
			theme = parseJBThemeJSON(pluginName, StripBOM(themeJSON))
			theme.Source = "jetbrains-theme-jar"
		} else {
			if vsTh, vsErr := ParseVSCodeVSIX(data, filename); vsErr == nil {
				theme = vsTh
			} else {
				return nil, errors.New("no JetBrains (.theme.json/.icls) or VS Code theme found inside archive")
			}
		}
		if len(themeJSON) > 0 {
			jt := parseJBThemeJSON(pluginName, StripBOM(themeJSON))
			for k, v := range jt.UIColors {
				theme.UIColors[k] = v
			}
			if jt.Name != "" && theme.Name == "" {
				theme.Name = jt.Name
			}
			theme.Dark = jt.Dark
		}
		pm := PluginManifest{
			ID:          theme.ID,
			Name:        theme.Name + " (JetBrains Theme)",
			Version:     "imported",
			Description: "Imported directly from JetBrains " + filepath.Base(filename),
			Kind:        "jetbrains-theme-jar",
			Enabled:     true,
		}
		pdir := filepath.Join(m.pluginsDir, pm.ID)
		_ = os.MkdirAll(pdir, 0755)
		mb, _ := json.MarshalIndent(pm, "", "  ")
		_ = os.WriteFile(filepath.Join(pdir, "manifest.json"), mb, 0644)

	case strings.HasSuffix(lower, ".theme.json"):
		theme = parseJBThemeJSON(strings.TrimSuffix(filepath.Base(filename), ".theme.json"), StripBOM(data))
	case strings.HasSuffix(lower, ".json"):
		rawStr := string(StripBOM(data))
		if strings.Contains(rawStr, `"tokenColors"`) || strings.Contains(rawStr, `"editor.background"`) {
			theme, err = ParseVSCodeColorThemeJSON(data, filepath.Base(filename))
			if err != nil {
				return nil, err
			}
		} else {
			theme = parseJBThemeJSON(strings.TrimSuffix(filepath.Base(filename), ".json"), StripBOM(data))
		}
	case strings.HasSuffix(lower, ".icls") || strings.HasSuffix(lower, ".xml"):
		theme, err = parseICLSBytes(strings.TrimSuffix(filepath.Base(filename), filepath.Ext(filename)), StripBOM(data))
		if err != nil {
			return nil, err
		}
	default:
		return nil, errors.New("unsupported theme format (supported: .jar, .icls, .theme.json, .vsix, .json, .epf)")
	}

	out, _ := json.MarshalIndent(theme, "", "  ")
	_ = os.WriteFile(filepath.Join(m.themesDir, theme.ID+".json"), out, 0644)
	return theme, nil
}

func parseJBThemeJSON(fallbackName string, data []byte) *ImportedTheme {
	var raw map[string]interface{}
	_ = json.Unmarshal(data, &raw)
	name, _ := raw["name"].(string)
	if name == "" {
		name = fallbackName
	}
	dark, ok := raw["dark"].(bool)
	if !ok {
		dark = true
	}
	theme := &ImportedTheme{
		ID:         "jb-" + strings.ToLower(regexp.MustCompile(`[^a-zA-Z0-9]+`).ReplaceAllString(name, "-")),
		Name:       name,
		Dark:       dark,
		Source:     "jetbrains-theme-json",
		UIColors:   map[string]string{},
		EditorCols: map[string]string{},
		TokenRules: []TokenRule{},
	}
	if ui, ok := raw["ui"].(map[string]interface{}); ok {
		if star, ok := ui["*"].(map[string]interface{}); ok {
			if bg, ok := star["background"].(string); ok {
				if h := normalizeHex(bg); h != "" {
					theme.UIColors["--bg-panel"] = h
				}
			}
			if fg, ok := star["foreground"].(string); ok {
				if h := normalizeHex(fg); h != "" {
					theme.UIColors["--text-primary"] = h
				}
			}
			if sel, ok := star["selectionBackground"].(string); ok {
				if h := normalizeHex(sel); h != "" {
					theme.UIColors["--accent"] = h
				}
			}
		}
	}
	return theme
}

func (m *Manager) ListImportedThemes() []ImportedTheme {
	entries, err := os.ReadDir(m.themesDir)
	if err != nil {
		return []ImportedTheme{}
	}
	var out []ImportedTheme
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".json") {
			if b, err := os.ReadFile(filepath.Join(m.themesDir, e.Name())); err == nil {
				var t ImportedTheme
				if json.Unmarshal(b, &t) == nil {
					out = append(out, t)
				}
			}
		}
	}
	return out
}

func (m *Manager) ListPlugins() []PluginManifest {
	entries, err := os.ReadDir(m.pluginsDir)
	if err != nil {
		return []PluginManifest{}
	}
	var out []PluginManifest
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		mp := filepath.Join(m.pluginsDir, e.Name(), "manifest.json")
		if b, err := os.ReadFile(mp); err == nil {
			var pm PluginManifest
			if json.Unmarshal(b, &pm) == nil {
				pm.InstallPath = filepath.Join(m.pluginsDir, e.Name())
				out = append(out, pm)
			}
		}
	}
	return out
}

func (m *Manager) SaveTheme(theme *ImportedTheme) error {
	if theme == nil || theme.ID == "" {
		return errors.New("invalid theme")
	}
	out, err := json.MarshalIndent(theme, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(m.themesDir, theme.ID+".json"), out, 0644)
}

func (m *Manager) SavePluginManifest(pm PluginManifest) (*PluginManifest, error) {
	if pm.ID == "" {
		return nil, errors.New("plugin id is required")
	}
	safeID := slugify(pm.ID)
	if safeID == "" {
		safeID = "plugin"
	}
	pm.ID = safeID
	pdir := filepath.Join(m.pluginsDir, safeID)
	if err := os.MkdirAll(pdir, 0755); err != nil {
		return nil, err
	}
	pm.InstallPath = pdir
	out, _ := json.MarshalIndent(pm, "", "  ")
	if err := os.WriteFile(filepath.Join(pdir, "manifest.json"), out, 0644); err != nil {
		return nil, err
	}
	return &pm, nil
}

func (m *Manager) DeletePlugin(id string) error {
	safeID := slugify(id)
	if safeID == "" || safeID == "jetlite-devtools" {
		return errors.New("cannot uninstall built-in core plugin")
	}
	return os.RemoveAll(filepath.Join(m.pluginsDir, safeID))
}

func (m *Manager) LoadImportedTemplates() []LiveTemplate {
	b, err := os.ReadFile(filepath.Join(m.configDir, "imported-templates.json"))
	if err != nil {
		return nil
	}
	var list []LiveTemplate
	_ = json.Unmarshal(b, &list)
	return list
}

func (m *Manager) MergeImportedTemplates(incoming []LiveTemplate) int {
	if len(incoming) == 0 {
		return 0
	}
	existing := m.LoadImportedTemplates()
	seen := map[string]bool{}
	for _, t := range existing {
		seen[t.Language+":"+t.Abbrev] = true
	}
	added := 0
	for _, t := range incoming {
		if strings.TrimSpace(t.Abbrev) == "" || strings.TrimSpace(t.Template) == "" {
			continue
		}
		if t.Language == "" {
			t.Language = "plaintext"
		}
		key := t.Language + ":" + t.Abbrev
		if !seen[key] {
			seen[key] = true
			existing = append(existing, t)
			added++
		}
	}
	if added > 0 {
		b, _ := json.MarshalIndent(existing, "", "  ")
		_ = os.WriteFile(filepath.Join(m.configDir, "imported-templates.json"), b, 0644)
	}
	return added
}

func (m *Manager) DeleteImportedTemplate(language, abbrev string) bool {
	existing := m.LoadImportedTemplates()
	if len(existing) == 0 {
		return false
	}
	out := make([]LiveTemplate, 0, len(existing))
	removed := false
	for _, t := range existing {
		if strings.EqualFold(t.Language, language) && strings.EqualFold(t.Abbrev, abbrev) {
			removed = true
			continue
		}
		out = append(out, t)
	}
	if removed {
		b, _ := json.MarshalIndent(out, "", "  ")
		_ = os.WriteFile(filepath.Join(m.configDir, "imported-templates.json"), b, 0644)
	}
	return removed
}

func (m *Manager) TogglePlugin(id string, enabled bool) (*PluginManifest, error) {
	mp := filepath.Join(m.pluginsDir, id, "manifest.json")
	b, err := os.ReadFile(mp)
	if err != nil {
		return nil, err
	}
	var pm PluginManifest
	if err := json.Unmarshal(b, &pm); err != nil {
		return nil, err
	}
	pm.Enabled = enabled
	out, _ := json.MarshalIndent(pm, "", "  ")
	if err := os.WriteFile(mp, out, 0644); err != nil {
		return nil, err
	}
	return &pm, nil
}

func (m *Manager) DefaultLiveTemplates() []LiveTemplate {
	base := []LiveTemplate{
		{Abbrev: "psvm", Description: "Java main() method", Language: "java", Template: "public static void main(String[] args) {\n    $0\n}"},
		{Abbrev: "sout", Description: "System.out.println()", Language: "java", Template: "System.out.println($1);$0"},
		{Abbrev: "fori", Description: "Indexed for loop", Language: "java", Template: "for (int ${1:i} = 0; ${1:i} < ${2:n}; ${1:i}++) {\n    $0\n}"},
		{Abbrev: "iter", Description: "Enhanced for-each loop", Language: "java", Template: "for (${1:var} ${2:item} : ${3:collection}) {\n    $0\n}"},
		{Abbrev: "tryc", Description: "Try-catch block", Language: "java", Template: "try {\n    $1\n} catch (Exception e) {\n    e.printStackTrace();\n}$0"},
		{Abbrev: "ifmain", Description: "Python if __name__ == '__main__'", Language: "python", Template: "if __name__ == \"__main__\":\n    ${1:main()}$0"},
		{Abbrev: "def", Description: "Python function definition", Language: "python", Template: "def ${1:func_name}(${2:args}) -> ${3:None}:\n    \"\"\"${4:Docstring}.\"\"\"\n    $0"},
		{Abbrev: "dcls", Description: "Python dataclass", Language: "python", Template: "from dataclasses import dataclass\n\n@dataclass\nclass ${1:Model}:\n    ${2:id}: ${3:int}\n    $0"},
		{Abbrev: "pytest", Description: "Pytest unit test function", Language: "python", Template: "def test_${1:behavior}():\n    # Arrange\n    $2\n    # Act & Assert\n    assert ${3:True}$0"},
		{Abbrev: "sel", Description: "SQL SELECT query", Language: "sql", Template: "SELECT ${1:*}\nFROM ${2:table_name}\nWHERE ${3:1 = 1}\nLIMIT ${4:100};$0"},
	}
	imported := m.LoadImportedTemplates()
	if len(imported) > 0 {
		base = append(base, imported...)
	}
	return base
}

// ExecuteHTTPRequest executes IntelliJ-style .http requests directly locally.
func ExecuteHTTPRequest(raw string) (*HTTPRequestResult, error) {
	lines := strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n")
	vars := map[string]string{}
	var reqLines []string
	for _, l := range lines {
		t := strings.TrimSpace(l)
		if strings.HasPrefix(t, "@") && strings.Contains(t, "=") {
			kv := strings.SplitN(strings.TrimPrefix(t, "@"), "=", 2)
			vars[strings.TrimSpace(kv[0])] = strings.TrimSpace(kv[1])
			continue
		}
		if strings.HasPrefix(t, "###") || strings.HasPrefix(t, "#") || strings.HasPrefix(t, "//") {
			continue
		}
		reqLines = append(reqLines, l)
	}
	// Substitute {{var}}
	text := strings.Join(reqLines, "\n")
	for k, v := range vars {
		text = strings.ReplaceAll(text, "{{"+k+"}}", v)
	}
	reqLines = strings.Split(strings.TrimSpace(text), "\n")
	if len(reqLines) == 0 || strings.TrimSpace(reqLines[0]) == "" {
		return nil, errors.New("empty HTTP request")
	}

	firstParts := strings.Fields(strings.TrimSpace(reqLines[0]))
	method := "GET"
	targetURL := firstParts[0]
	if len(firstParts) >= 2 {
		method = strings.ToUpper(firstParts[0])
		targetURL = firstParts[1]
	}

	headers := map[string]string{}
	bodyStart := len(reqLines)
	for i := 1; i < len(reqLines); i++ {
		if strings.TrimSpace(reqLines[i]) == "" {
			bodyStart = i + 1
			break
		}
		if kv := strings.SplitN(reqLines[i], ":", 2); len(kv) == 2 {
			headers[strings.TrimSpace(kv[0])] = strings.TrimSpace(kv[1])
		}
	}
	bodyStr := ""
	if bodyStart < len(reqLines) {
		bodyStr = strings.Join(reqLines[bodyStart:], "\n")
	}

	req, err := http.NewRequest(method, targetURL, strings.NewReader(bodyStr))
	if err != nil {
		return nil, err
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}

	client := &http.Client{Timeout: 30 * time.Second}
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
