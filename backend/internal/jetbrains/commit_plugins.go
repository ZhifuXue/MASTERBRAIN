package jetbrains

import (
	"encoding/json"
	"encoding/xml"
	"html"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

// DetectedCommitPlugin describes a discovered JetBrains/VSCode/local AI commit helper plugin
// such as DongBoot, JD DevHelper, JoyCode, JoyCoder, Git Commit Message Helper, or AI Commit.
type DetectedCommitPlugin struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Version string `json:"version,omitempty"`
	Kind    string `json:"kind"`   // "dongboot", "devhelper", "joycode", "commit-helper"
	Source  string `json:"source"` // "imported", "jetbrains-plugins", "jetbrains-options", "desktop-app", "home-config"
	Path    string `json:"path,omitempty"`
}

// CommitAssistantPrefs persists user preferences for the DongBoot / DevHelper / JoyCode-compatible AI Commit assistant.
type CommitAssistantPrefs struct {
	Style        string `json:"style"` // "dongboot-zh", "devhelper-zh", "joycode-detailed", "single-line-zh", "conventional-en"
	Lang         string `json:"lang"`  // "zh" or "en"
	AutoTicket   bool   `json:"autoTicket"`
	TicketPrefix string `json:"ticketPrefix,omitempty"`
	CustomPrompt string `json:"customPrompt,omitempty"`
}

// CommitPluginBridgeStatus reports detected DongBoot / JD DevHelper / JoyCode plugins, gateway config, and active prefs.
type CommitPluginBridgeStatus struct {
	DongBootDetected  bool                   `json:"dongBootDetected"`
	DevHelperDetected bool                   `json:"devHelperDetected"`
	JoyCodeDetected   bool                   `json:"joyCodeDetected"`
	Style             string                 `json:"style"`
	Lang              string                 `json:"lang"`
	AutoTicket        bool                   `json:"autoTicket"`
	TicketPrefix      string                 `json:"ticketPrefix,omitempty"`
	CustomPrompt      string                 `json:"customPrompt,omitempty"`
	GatewayBaseURL    string                 `json:"gatewayBaseUrl,omitempty"`
	GatewayModel      string                 `json:"gatewayModel,omitempty"`
	GatewayHasKey     bool                   `json:"gatewayHasKey"`
	GatewayAPIKey     string                 `json:"-"`
	GatewaySource     string                 `json:"gatewaySource,omitempty"`
	Plugins           []DetectedCommitPlugin `json:"plugins"`
}

func (m *Manager) commitPrefsPath() string {
	return filepath.Join(m.configDir, "commit-assistant.json")
}

// LoadCommitAssistantPrefs returns persisted DongBoot/DevHelper/JoyCode commit preferences (if any).
func (m *Manager) LoadCommitAssistantPrefs() (CommitAssistantPrefs, bool) {
	b, err := os.ReadFile(m.commitPrefsPath())
	if err != nil {
		return CommitAssistantPrefs{Style: "dongboot-zh", Lang: "zh", AutoTicket: true}, false
	}
	var p CommitAssistantPrefs
	if json.Unmarshal(b, &p) != nil {
		return CommitAssistantPrefs{Style: "dongboot-zh", Lang: "zh", AutoTicket: true}, false
	}
	if p.Style == "" {
		p.Style = "dongboot-zh"
	}
	if p.Lang == "" {
		if p.Style == "conventional-en" {
			p.Lang = "en"
		} else {
			p.Lang = "zh"
		}
	}
	return p, true
}

// SaveCommitAssistantPrefs persists user preferences for AI Commit generation.
func (m *Manager) SaveCommitAssistantPrefs(prefs CommitAssistantPrefs) error {
	switch prefs.Style {
	case "dongboot-zh", "devhelper-zh", "joycode-detailed", "single-line-zh", "conventional-en":
	default:
		prefs.Style = "dongboot-zh"
	}
	if prefs.Style == "conventional-en" && prefs.Lang == "" {
		prefs.Lang = "en"
	} else if prefs.Lang != "en" && prefs.Lang != "zh" {
		if prefs.Style == "conventional-en" {
			prefs.Lang = "en"
		} else {
			prefs.Lang = "zh"
		}
	}
	prefs.TicketPrefix = strings.TrimSpace(prefs.TicketPrefix)
	prefs.CustomPrompt = strings.TrimSpace(prefs.CustomPrompt)
	_ = os.MkdirAll(m.configDir, 0755)
	b, err := json.MarshalIndent(prefs, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(m.commitPrefsPath(), b, 0600)
}

var (
	reCommitXMLOption = regexp.MustCompile(`<option\b[^>]*>`)
	reXMLNameAttr     = regexp.MustCompile(`name="([^"]+)"`)
	reXMLValAttr      = regexp.MustCompile(`value="([^"]*)"`)
)

func classifyCommitPluginKind(hay string) string {
	low := strings.ToLower(hay)
	switch {
	case strings.Contains(low, "dongboot") || strings.Contains(low, "dong-boot") || strings.Contains(low, "dong_boot"):
		return "dongboot"
	case strings.Contains(low, "devhelper") || strings.Contains(low, "dev-helper") || strings.Contains(low, "dev_helper"):
		return "devhelper"
	case strings.Contains(low, "joycode") || strings.Contains(low, "joycoder"):
		return "joycode"
	case strings.Contains(low, "git-commit-message-helper"),
		strings.Contains(low, "commit-message-helper"),
		strings.Contains(low, "git-commit-template"),
		strings.Contains(low, "aicommit"),
		strings.Contains(low, "ai-commit"):
		return "commit-helper"
	default:
		return ""
	}
}

func markCommitPluginKind(status *CommitPluginBridgeStatus, kind string) {
	switch kind {
	case "dongboot":
		status.DongBootDetected = true
	case "devhelper":
		status.DevHelperDetected = true
	case "joycode":
		status.JoyCodeDetected = true
	}
}

func parseKVForCommitGateway(k, v string, status *CommitPluginBridgeStatus, source string) {
	kl := strings.ToLower(strings.TrimSpace(k))
	val := strings.TrimSpace(html.UnescapeString(v))
	if val == "" || strings.HasPrefix(val, "${") {
		return
	}
	switch {
	case status.GatewayBaseURL == "" &&
		(strings.HasPrefix(val, "http://") || strings.HasPrefix(val, "https://")) &&
		(kl == "apiurl" || kl == "baseurl" || kl == "apibase" || kl == "endpoint" ||
			kl == "serverurl" || kl == "llmurl" || kl == "openaibaseurl" || kl == "aiurl" ||
			strings.Contains(kl, "baseurl") || strings.Contains(kl, "apiurl") ||
			strings.Contains(kl, "apibase") || strings.Contains(kl, "endpoint")):
		status.GatewayBaseURL = strings.TrimRight(val, "/")
		if status.GatewaySource == "" {
			status.GatewaySource = source
		}
	case status.GatewayAPIKey == "" &&
		(kl == "apikey" || kl == "token" || kl == "accesstoken" || kl == "authtoken" ||
			kl == "secretkey" || kl == "api_key" || kl == "access_token" || kl == "auth_token" ||
			strings.Contains(kl, "apikey") || strings.Contains(kl, "accesstoken") || strings.Contains(kl, "authtoken")):
		if len(val) >= 4 {
			status.GatewayAPIKey = val
			status.GatewayHasKey = true
			if status.GatewaySource == "" {
				status.GatewaySource = source
			}
		}
	case status.GatewayModel == "" &&
		(kl == "model" || kl == "modelname" || kl == "chatmodel" || kl == "commitmodel" ||
			kl == "summarymodel" || kl == "model_name" || kl == "commit_model"):
		status.GatewayModel = val
	case status.CustomPrompt == "" &&
		(kl == "commitprompt" || kl == "customprompt" || kl == "committemplate" ||
			kl == "summaryprompt" || kl == "prompt" || kl == "template" || kl == "commit_prompt"):
		if len(val) >= 6 {
			status.CustomPrompt = val
		}
	}
}

func scanCommitPluginXMLFile(path string, status *CommitPluginBridgeStatus, addPlugin func(DetectedCommitPlugin)) {
	b, err := os.ReadFile(path)
	if err != nil || len(b) > 2*1024*1024 {
		return
	}
	txt := string(StripBOM(b))
	lowTxt := strings.ToLower(txt)
	base := filepath.Base(path)
	lowBase := strings.ToLower(base)
	kind := classifyCommitPluginKind(base + " " + txt)
	if kind == "" && lowBase != "other.xml" {
		return
	}
	// Avoid reading unrelated huge keys in other.xml unless they mention dongboot/devhelper/joycode/commit
	if lowBase == "other.xml" &&
		!strings.Contains(lowTxt, "dongboot") &&
		!strings.Contains(lowTxt, "dong-boot") &&
		!strings.Contains(lowTxt, "devhelper") &&
		!strings.Contains(lowTxt, "joycode") {
		return
	}
	if kind == "dongboot" {
		status.DongBootDetected = true
		addPlugin(DetectedCommitPlugin{ID: "opt-dongboot", Name: "DongBoot Settings", Kind: "dongboot", Source: "jetbrains-options", Path: path})
	} else if kind == "devhelper" {
		status.DevHelperDetected = true
		addPlugin(DetectedCommitPlugin{ID: "opt-devhelper", Name: "JD DevHelper Settings", Kind: "devhelper", Source: "jetbrains-options", Path: path})
	} else if kind == "joycode" {
		status.JoyCodeDetected = true
		addPlugin(DetectedCommitPlugin{ID: "opt-joycode", Name: "JD JoyCode Settings", Kind: "joycode", Source: "jetbrains-options", Path: path})
	}

	// Parse <option name="..." value="..."/>
	for _, tag := range reCommitXMLOption.FindAllString(txt, -1) {
		nm := reXMLNameAttr.FindStringSubmatch(tag)
		vm := reXMLValAttr.FindStringSubmatch(tag)
		if len(nm) > 1 && len(vm) > 1 {
			parseKVForCommitGateway(nm[1], vm[1], status, path)
		}
	}

	// Also parse generic <tag>value</tag> inside component blocks for plugins storing fields as elements
	dec := xml.NewDecoder(strings.NewReader(txt))
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		if se, ok := tok.(xml.StartElement); ok {
			if strings.EqualFold(se.Name.Local, "property") {
				var k, v string
				for _, a := range se.Attr {
					if a.Name.Local == "name" {
						k = a.Value
					} else if a.Name.Local == "value" {
						v = a.Value
					}
				}
				if k != "" && v != "" {
					parseKVForCommitGateway(k, v, status, path)
				}
			} else if len(se.Attr) == 0 {
				var text string
				if dec.DecodeElement(&text, &se) == nil && strings.TrimSpace(text) != "" {
					parseKVForCommitGateway(se.Name.Local, text, status, path)
				}
			}
		}
	}
}

func scanCommitPluginJSONFile(path string, status *CommitPluginBridgeStatus) {
	b, err := os.ReadFile(path)
	if err != nil || len(b) > 1*1024*1024 {
		return
	}
	var m map[string]interface{}
	if json.Unmarshal(StripBOM(b), &m) != nil {
		return
	}
	var walk func(obj map[string]interface{})
	walk = func(obj map[string]interface{}) {
		for k, v := range obj {
			switch tv := v.(type) {
			case string:
				parseKVForCommitGateway(k, tv, status, path)
			case map[string]interface{}:
				walk(tv)
			}
		}
	}
	walk(m)
}

func (m *Manager) scanPluginDirForCommitHelpers(plugDir string, status *CommitPluginBridgeStatus, addPlugin func(DetectedCommitPlugin)) {
	if !dirExists(plugDir) {
		return
	}
	entries, err := os.ReadDir(plugDir)
	if err != nil {
		return
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".") {
			continue
		}
		lowName := strings.ToLower(e.Name())
		nameKind := classifyCommitPluginKind(e.Name())
		full := filepath.Join(plugDir, e.Name())
		var jarPaths []string
		if e.IsDir() {
			jarPaths = append(jarPaths, globFiles(filepath.Join(full, "lib"), "*.jar")...)
			jarPaths = append(jarPaths, globFiles(full, "*.jar")...)
		} else if strings.HasSuffix(lowName, ".jar") {
			jarPaths = []string{full}
		}
		if len(jarPaths) > 0 && (nameKind != "" ||
			strings.Contains(lowName, "commit") ||
			strings.Contains(lowName, "helper") ||
			strings.Contains(lowName, "joy") ||
			strings.Contains(lowName, "dong") ||
			strings.Contains(lowName, "boot")) {
			pm, _, _ := inspectJetBrainsPluginJars(e.Name(), jarPaths)
			if pm != nil {
				k := classifyCommitPluginKind(pm.ID + " " + pm.Name + " " + pm.Description + " " + e.Name())
				if k != "" {
					markCommitPluginKind(status, k)
					addPlugin(DetectedCommitPlugin{
						ID:      pm.ID,
						Name:    pm.Name,
						Version: pm.Version,
						Kind:    k,
						Source:  "jetbrains-plugins",
						Path:    full,
					})
					continue
				}
			}
		}
		if nameKind != "" {
			markCommitPluginKind(status, nameKind)
			addPlugin(DetectedCommitPlugin{
				ID:     "dir-" + slugify(e.Name()),
				Name:   e.Name(),
				Kind:   nameKind,
				Source: "jetbrains-plugins",
				Path:   full,
			})
		}
	}
}

// InspectCommitPlugins discovers installed/imported DongBoot, JD DevHelper, JoyCode, JoyCoder, and Git Commit Helper plugins,
// extracts any non-encrypted OpenAI-compatible gateway config from their XML/JSON settings, and merges user prefs.
func (m *Manager) InspectCommitPlugins(extraDirs ...string) CommitPluginBridgeStatus {
	savedPrefs, hasSaved := m.LoadCommitAssistantPrefs()
	status := CommitPluginBridgeStatus{
		Style:        savedPrefs.Style,
		Lang:         savedPrefs.Lang,
		AutoTicket:   savedPrefs.AutoTicket,
		TicketPrefix: savedPrefs.TicketPrefix,
		CustomPrompt: savedPrefs.CustomPrompt,
		Plugins:      []DetectedCommitPlugin{},
	}
	seen := map[string]bool{}
	addPlugin := func(p DetectedCommitPlugin) {
		key := p.Kind + "|" + strings.ToLower(p.ID) + "|" + p.Source
		if seen[key] {
			return
		}
		seen[key] = true
		status.Plugins = append(status.Plugins, p)
	}

	// 1. Check already-imported plugins inside MASTERBRAIN
	for _, p := range m.ListPlugins() {
		k := classifyCommitPluginKind(p.ID + " " + p.Name + " " + p.Description)
		if k == "" {
			continue
		}
		markCommitPluginKind(&status, k)
		addPlugin(DetectedCommitPlugin{
			ID:      p.ID,
			Name:    p.Name,
			Version: p.Version,
			Kind:    k,
			Source:  "imported",
			Path:    p.InstallPath,
		})
	}

	// 2. Collect JetBrains config/plugins directories (auto-detected + caller extraDirs)
	cfgDirs := []string{}
	plugDirs := []string{}
	for _, ide := range m.DiscoverLocalIDEs() {
		if ide.Family == "jetbrains" {
			if ide.ConfigDir != "" {
				cfgDirs = append(cfgDirs, ide.ConfigDir)
			}
			if ide.PluginsDir != "" {
				plugDirs = append(plugDirs, ide.PluginsDir)
			}
		}
	}
	for _, raw := range extraDirs {
		d := strings.TrimSpace(raw)
		if d == "" || !dirExists(d) {
			continue
		}
		cfgDirs = append(cfgDirs, d)
		if dirExists(filepath.Join(d, "plugins")) {
			plugDirs = append(plugDirs, filepath.Join(d, "plugins"))
		} else if strings.EqualFold(filepath.Base(d), "plugins") || !dirExists(filepath.Join(d, "options")) {
			plugDirs = append(plugDirs, d)
		}
	}

	for _, pd := range dedupStrings(plugDirs) {
		m.scanPluginDirForCommitHelpers(pd, &status, addPlugin)
	}
	for _, cd := range dedupStrings(cfgDirs) {
		optDir := filepath.Join(cd, "options")
		if !dirExists(optDir) {
			optDir = cd
		}
		entries, err := os.ReadDir(optDir)
		if err != nil {
			continue
		}
		for _, e := range entries {
			if e.IsDir() || !strings.HasSuffix(strings.ToLower(e.Name()), ".xml") {
				continue
			}
			low := strings.ToLower(e.Name())
			if strings.Contains(low, "dongboot") || strings.Contains(low, "dong-boot") || strings.Contains(low, "dong_boot") ||
				strings.Contains(low, "devhelper") || strings.Contains(low, "joycode") || strings.Contains(low, "joycoder") ||
				strings.Contains(low, "commit") || low == "other.xml" {
				scanCommitPluginXMLFile(filepath.Join(optDir, e.Name()), &status, addPlugin)
			}
		}
	}

	// 3. Home directories (~/.dongboot, ~/.devhelper, ~/.joycode, ~/.joycoder) & desktop app bundles
	home, _ := os.UserHomeDir()
	for _, spec := range []struct {
		dir  string
		kind string
		name string
	}{
		{filepath.Join(home, ".dongboot"), "dongboot", "DongBoot (~/.dongboot)"},
		{filepath.Join(home, ".jd", "dongboot"), "dongboot", "DongBoot (~/.jd/dongboot)"},
		{filepath.Join(home, ".devhelper"), "devhelper", "JD DevHelper (~/.devhelper)"},
		{filepath.Join(home, ".joycode"), "joycode", "JD JoyCode (~/.joycode)"},
		{filepath.Join(home, ".joycoder"), "joycode", "JD JoyCoder (~/.joycoder)"},
	} {
		if !dirExists(spec.dir) {
			continue
		}
		markCommitPluginKind(&status, spec.kind)
		addPlugin(DetectedCommitPlugin{
			ID:     "home-" + spec.kind,
			Name:   spec.name,
			Kind:   spec.kind,
			Source: "home-config",
			Path:   spec.dir,
		})
		for _, jf := range globFiles(spec.dir, "*.json") {
			scanCommitPluginJSONFile(jf, &status)
		}
		for _, xf := range globFiles(spec.dir, "*.xml") {
			scanCommitPluginXMLFile(xf, &status, addPlugin)
		}
	}

	var joyAppPath string
	switch runtime.GOOS {
	case "darwin":
		for _, p := range []string{"/Applications/JoyCode.app", filepath.Join(home, "Applications", "JoyCode.app")} {
			if dirExists(p) {
				joyAppPath = p
				break
			}
		}
	case "windows":
		localApp := os.Getenv("LOCALAPPDATA")
		if p := filepath.Join(localApp, "Programs", "JoyCode"); dirExists(p) {
			joyAppPath = p
		}
	}
	if joyAppPath != "" {
		status.JoyCodeDetected = true
		addPlugin(DetectedCommitPlugin{
			ID:     "app-joycode",
			Name:   "JoyCode IDE / Desktop",
			Kind:   "joycode",
			Source: "desktop-app",
			Path:   joyAppPath,
		})
	}

	// Preserve saved custom prompt if user explicitly customized it
	if hasSaved && savedPrefs.CustomPrompt != "" {
		status.CustomPrompt = savedPrefs.CustomPrompt
	}
	if !hasSaved {
		if status.DongBootDetected {
			status.Style = "dongboot-zh"
		} else {
			status.Style = "devhelper-zh"
		}
		status.Lang = "zh"
		status.AutoTicket = true
	}
	return status
}
