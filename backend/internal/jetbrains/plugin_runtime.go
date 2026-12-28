package jetbrains

import (
	"archive/zip"
	"encoding/base64"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
)

const joyCodeDefaultSVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">
<defs><linearGradient id="jc" x1="0" y1="0" x2="24" y2="24" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#e53935"/><stop offset="55%" stop-color="#ff6b4a"/><stop offset="100%" stop-color="#4b85f7"/></linearGradient></defs>
<rect x="2" y="2" width="20" height="20" rx="5.5" fill="url(#jc)"/>
<path d="M8.2 8.2L5.5 12L8.2 15.8M15.8 8.2L18.5 12L15.8 15.8M13.2 7.2L10.8 16.8" stroke="#fff" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`

func svgToDataURL(svg []byte) string {
	return "data:image/svg+xml;base64," + base64.StdEncoding.EncodeToString(svg)
}

func pngToDataURL(png []byte) string {
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(png)
}

// parsedPluginXML holds rich JetBrains META-INF/plugin.xml metadata including toolWindows & actions.
type parsedPluginXML struct {
	ID          string
	Name        string
	Version     string
	Description string
	Vendor      string
	ToolWindows []PluginToolWindow
	Actions     []PluginAction
	Includes    []string
}

var (
	reToolWindowTag = regexp.MustCompile(`(?is)<toolWindow\b([^>]+)/?>`)
	reActionTag     = regexp.MustCompile(`(?is)<action\b([^>]+)/?>`)
	reXiInclude     = regexp.MustCompile(`(?is)<xi:include\b[^>]*href="([^"]+)"`)
	reAnyXMLAttr    = regexp.MustCompile(`([A-Za-z0-9_:-]+)="([^"]*)"`)
)

func parseTagAttrs(attrText string) map[string]string {
	res := map[string]string{}
	for _, m := range reAnyXMLAttr.FindAllStringSubmatch(attrText, -1) {
		if len(m) > 2 {
			res[strings.ToLower(strings.TrimSpace(m[1]))] = strings.TrimSpace(m[2])
		}
	}
	return res
}

func parsePluginXMLRich(raw []byte) *parsedPluginXML {
	cleaned := StripBOM(raw)
	txt := string(cleaned)
	var basic struct {
		ID          string `xml:"id"`
		Name        string `xml:"name"`
		Version     string `xml:"version"`
		Description string `xml:"description"`
		Vendor      string `xml:"vendor"`
	}
	_ = xml.Unmarshal(cleaned, &basic)

	out := &parsedPluginXML{
		ID:          strings.TrimSpace(basic.ID),
		Name:        strings.TrimSpace(basic.Name),
		Version:     strings.TrimSpace(basic.Version),
		Description: stripHTMLTags(basic.Description),
		Vendor:      strings.TrimSpace(basic.Vendor),
		ToolWindows: []PluginToolWindow{},
		Actions:     []PluginAction{},
		Includes:    []string{},
	}

	seenTW := map[string]bool{}
	for _, m := range reToolWindowTag.FindAllStringSubmatch(txt, -1) {
		if len(m) < 2 {
			continue
		}
		attrs := parseTagAttrs(m[1])
		twID := attrs["id"]
		if twID == "" {
			continue
		}
		lk := strings.ToLower(twID)
		if seenTW[lk] {
			continue
		}
		seenTW[lk] = true
		anchor := strings.ToLower(attrs["anchor"])
		if anchor != "left" && anchor != "bottom" && anchor != "right" {
			anchor = "right"
		}
		out.ToolWindows = append(out.ToolWindows, PluginToolWindow{
			ID:        twID,
			Title:     twID,
			Anchor:    anchor,
			IconPath:  attrs["icon"],
			Secondary: strings.EqualFold(attrs["secondary"], "true"),
		})
	}

	seenAct := map[string]bool{}
	for _, m := range reActionTag.FindAllStringSubmatch(txt, -1) {
		if len(m) < 2 || len(out.Actions) >= 80 {
			continue
		}
		attrs := parseTagAttrs(m[1])
		actID := attrs["id"]
		text := attrs["text"]
		if actID == "" && text == "" {
			continue
		}
		if text == "" {
			text = actID
		}
		if actID == "" {
			actID = slugify(text)
		}
		if seenAct[actID] {
			continue
		}
		seenAct[actID] = true
		out.Actions = append(out.Actions, PluginAction{
			ID:          actID,
			Text:        text,
			Description: attrs["description"],
		})
	}

	for _, m := range reXiInclude.FindAllStringSubmatch(txt, -1) {
		if len(m) > 1 && m[1] != "" {
			out.Includes = append(out.Includes, m[1])
		}
	}
	return out
}

var allowedWebViewExts = map[string]bool{
	".html": true, ".htm": true, ".js": true, ".mjs": true, ".cjs": true,
	".css": true, ".svg": true, ".png": true, ".jpg": true, ".jpeg": true,
	".gif": true, ".webp": true, ".ico": true, ".woff": true, ".woff2": true,
	".ttf": true, ".otf": true, ".eot": true, ".json": true, ".wasm": true,
	".map": true, ".txt": true,
}

func isLikelyWebViewHTML(relPath string) int {
	low := strings.ToLower(filepath.ToSlash(strings.TrimPrefix(relPath, "/")))
	if !strings.HasSuffix(low, ".html") && !strings.HasSuffix(low, ".htm") {
		return 0
	}
	// Ignore Javadoc / license / help pages inside Java JARs
	if strings.Contains(low, "javadoc") || strings.Contains(low, "apidocs") ||
		strings.Contains(low, "meta-inf/") || strings.Contains(low, "license") ||
		strings.Contains(low, "inspectiondescriptions/") || strings.Contains(low, "intentiondescriptions/") {
		return 0
	}
	base := path.Base(low)
	score := 0
	if base == "index.html" {
		score += 100
	} else if base == "chat.html" || base == "webview.html" || base == "panel.html" || base == "main.html" || base == "app.html" {
		score += 80
	}
	for _, kw := range []string{"webview", "web/", "frontend", "dist/", "ui/", "jcef", "chat", "panel", "joycode", "static/", "public/", "assets/"} {
		if strings.Contains(low, kw) {
			score += 35
			break
		}
	}
	return score
}

func extractIconFromJarsOrDir(jarPaths []string, sourceDir string, wantedPaths []string) string {
	var cleanWanted []string
	for _, wp := range wantedPaths {
		wp = strings.TrimLeft(filepath.ToSlash(strings.TrimSpace(wp)), "/")
		if wp != "" {
			cleanWanted = append(cleanWanted, strings.ToLower(wp))
		}
	}
	cleanWanted = append(cleanWanted,
		"meta-inf/pluginicon_dark.svg",
		"meta-inf/pluginicon.svg",
		"meta-inf/pluginicon.png",
	)

	// 1. Check JARs
	bestScore := 0
	bestDataURL := ""
	for _, jp := range jarPaths {
		zr, err := zip.OpenReader(jp)
		if err != nil {
			continue
		}
		for _, f := range zr.File {
			if f.FileInfo().IsDir() || f.UncompressedSize64 > 512*1024 {
				continue
			}
			ln := strings.ToLower(filepath.ToSlash(f.Name))
			for idx, w := range cleanWanted {
				if ln == w || strings.HasSuffix(ln, "/"+w) {
					score := 100 - idx
					if score > bestScore {
						raw := readZipEntry(f, 512*1024)
						if len(raw) > 0 {
							if strings.HasSuffix(ln, ".svg") {
								bestDataURL = svgToDataURL(raw)
								bestScore = score
							} else if strings.HasSuffix(ln, ".png") {
								bestDataURL = pngToDataURL(raw)
								bestScore = score
							}
						}
					}
				}
			}
		}
		_ = zr.Close()
	}
	if bestDataURL != "" {
		return bestDataURL
	}
	// 2. Check loose files in sourceDir
	if sourceDir != "" && dirExists(sourceDir) {
		for _, w := range cleanWanted {
			cand := filepath.Join(sourceDir, filepath.FromSlash(w))
			if b, err := os.ReadFile(cand); err == nil && len(b) > 0 && len(b) <= 512*1024 {
				if strings.HasSuffix(w, ".svg") {
					return svgToDataURL(b)
				}
				if strings.HasSuffix(w, ".png") {
					return pngToDataURL(b)
				}
			}
		}
	}
	return ""
}

// ExtractPluginWebViewAssets scans JARs and sibling plugin folders for JCEF / WebView HTML+JS bundles
// and safely copies them into <pluginsDir>/<pluginID>/webview/ so MASTERBRAIN can render the plugin's
// authentic native frontend inside an embedded JCEF-bridged Tool Window.
func (m *Manager) ExtractPluginWebViewAssets(pluginID, sourceDir string, jarPaths []string) (bool, string, string) {
	if pluginID == "" {
		return false, "", ""
	}
	destRoot := filepath.Join(m.pluginsDir, pluginID, "webview")

	type webCand struct {
		jarPath   string
		dirRoot   string
		entryPath string // slash-separated relative to jar or dirRoot
		prefixDir string // directory prefix containing index.html
		score     int
	}
	var best *webCand

	// 1. Scan loose subdirectories in sourceDir (e.g., <pluginDir>/webview/index.html, frontend/dist/index.html)
	if sourceDir != "" && dirExists(sourceDir) {
		_ = filepath.WalkDir(sourceDir, func(p string, d os.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if d.IsDir() {
				name := strings.ToLower(d.Name())
				if name == ".git" || name == "node_modules" || name == "jre" || name == "jbr" {
					return filepath.SkipDir
				}
				return nil
			}
			rel, rErr := filepath.Rel(sourceDir, p)
			if rErr != nil {
				return nil
			}
			relSlash := filepath.ToSlash(rel)
			sc := isLikelyWebViewHTML(relSlash)
			if sc > 0 && (best == nil || sc > best.score) {
				pref := path.Dir(relSlash)
				if pref == "." {
					pref = ""
				}
				best = &webCand{dirRoot: sourceDir, entryPath: relSlash, prefixDir: pref, score: sc}
			}
			return nil
		})
	}

	// 2. Scan inside plugin JARs
	for _, jp := range jarPaths {
		zr, err := zip.OpenReader(jp)
		if err != nil {
			continue
		}
		for _, f := range zr.File {
			if f.FileInfo().IsDir() {
				continue
			}
			relSlash := filepath.ToSlash(strings.TrimPrefix(f.Name, "/"))
			sc := isLikelyWebViewHTML(relSlash)
			if sc > 0 && (best == nil || sc > best.score) {
				pref := path.Dir(relSlash)
				if pref == "." {
					pref = ""
				}
				best = &webCand{jarPath: jp, entryPath: relSlash, prefixDir: pref, score: sc}
			}
		}
		_ = zr.Close()
	}

	if best == nil {
		return false, "", ""
	}

	_ = os.RemoveAll(destRoot)
	if err := os.MkdirAll(destRoot, 0o755); err != nil {
		return false, "", ""
	}

	const maxTotalBytes = 40 * 1024 * 1024
	var written int64

	writeAsset := func(relSlash string, r io.Reader) {
		if written >= maxTotalBytes {
			return
		}
		cleanRel := path.Clean("/" + relSlash)
		cleanRel = strings.TrimPrefix(cleanRel, "/")
		if cleanRel == "" || strings.HasPrefix(cleanRel, "..") {
			return
		}
		ext := strings.ToLower(path.Ext(cleanRel))
		if !allowedWebViewExts[ext] {
			return
		}
		target := filepath.Join(destRoot, filepath.FromSlash(cleanRel))
		if !strings.HasPrefix(filepath.Clean(target), filepath.Clean(destRoot)+string(filepath.Separator)) {
			return
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return
		}
		data, err := io.ReadAll(io.LimitReader(r, 8*1024*1024))
		if err != nil {
			return
		}
		if err := os.WriteFile(target, data, 0o644); err == nil {
			written += int64(len(data))
		}
	}

	prefixSlash := ""
	if best.prefixDir != "" {
		prefixSlash = best.prefixDir + "/"
	}

	if best.jarPath != "" {
		if zr, err := zip.OpenReader(best.jarPath); err == nil {
			for _, f := range zr.File {
				if f.FileInfo().IsDir() {
					continue
				}
				rel := filepath.ToSlash(strings.TrimPrefix(f.Name, "/"))
				if prefixSlash != "" && !strings.HasPrefix(rel, prefixSlash) {
					continue
				}
				if rc, oErr := f.Open(); oErr == nil {
					writeAsset(rel, rc)
					_ = rc.Close()
				}
			}
			_ = zr.Close()
		}
	} else if best.dirRoot != "" {
		scanBase := best.dirRoot
		if best.prefixDir != "" {
			scanBase = filepath.Join(best.dirRoot, filepath.FromSlash(best.prefixDir))
		}
		_ = filepath.WalkDir(scanBase, func(p string, d os.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return nil
			}
			rel, rErr := filepath.Rel(best.dirRoot, p)
			if rErr != nil {
				return nil
			}
			if f, oErr := os.Open(p); oErr == nil {
				writeAsset(filepath.ToSlash(rel), f)
				_ = f.Close()
			}
			return nil
		})
	}

	entryAbs := filepath.Join(destRoot, filepath.FromSlash(best.entryPath))
	if _, err := os.Stat(entryAbs); err != nil {
		return false, "", ""
	}
	return true, best.entryPath, destRoot
}

// EnrichPluginRuntimeAssets populates ToolWindows, Actions, IconDataURL, JCEF WebView bundle, and UIAdapter
// for a JetBrains plugin manifest so it mounts as a real dock Tool Window inside MASTERBRAIN.
func (m *Manager) EnrichPluginRuntimeAssets(pm *PluginManifest, sourceDir string, jarPaths []string) {
	if pm == nil {
		return
	}
	pm.SourcePluginDir = sourceDir

	// Parse rich plugin.xml (+ xi:include files) across all JARs
	seenTW := map[string]bool{}
	for _, tw := range pm.ToolWindows {
		seenTW[strings.ToLower(tw.ID)] = true
	}
	seenAct := map[string]bool{}
	for _, a := range pm.Actions {
		seenAct[a.ID] = true
	}

	var wantedIcons []string
	for _, jp := range jarPaths {
		zr, err := zip.OpenReader(jp)
		if err != nil {
			continue
		}
		entryByLow := map[string]*zip.File{}
		for _, f := range zr.File {
			entryByLow[strings.ToLower(filepath.ToSlash(f.Name))] = f
		}
		var xmlFiles []*zip.File
		if f := entryByLow["meta-inf/plugin.xml"]; f != nil {
			xmlFiles = append(xmlFiles, f)
		}
		for i := 0; i < len(xmlFiles) && i < 12; i++ {
			raw := readZipEntry(xmlFiles[i], 1024*1024)
			if len(raw) == 0 {
				continue
			}
			parsed := parsePluginXMLRich(raw)
			for _, tw := range parsed.ToolWindows {
				lk := strings.ToLower(tw.ID)
				if !seenTW[lk] {
					seenTW[lk] = true
					if tw.IconPath != "" {
						wantedIcons = append(wantedIcons, tw.IconPath)
					}
					pm.ToolWindows = append(pm.ToolWindows, tw)
				}
			}
			for _, a := range parsed.Actions {
				if !seenAct[a.ID] && len(pm.Actions) < 80 {
					seenAct[a.ID] = true
					pm.Actions = append(pm.Actions, a)
				}
			}
			for _, inc := range parsed.Includes {
				cand := strings.ToLower(path.Clean("meta-inf/" + strings.TrimPrefix(inc, "/")))
				if f := entryByLow[cand]; f != nil {
					xmlFiles = append(xmlFiles, f)
				} else if f := entryByLow[strings.ToLower(strings.TrimPrefix(inc, "/"))]; f != nil {
					xmlFiles = append(xmlFiles, f)
				}
			}
		}
		_ = zr.Close()
	}

	if pm.IconDataURL == "" {
		pm.IconDataURL = extractIconFromJarsOrDir(jarPaths, sourceDir, wantedIcons)
	}
	for i := range pm.ToolWindows {
		if pm.ToolWindows[i].IconDataURL == "" && pm.ToolWindows[i].IconPath != "" {
			pm.ToolWindows[i].IconDataURL = extractIconFromJarsOrDir(jarPaths, sourceDir, []string{pm.ToolWindows[i].IconPath})
		}
		if pm.ToolWindows[i].IconDataURL == "" {
			pm.ToolWindows[i].IconDataURL = pm.IconDataURL
		}
	}

	// Extract real JCEF WebView HTML/CSS/JS frontend bundle if shipped inside plugin JAR/folder
	hasWV, entryRel, wvDir := m.ExtractPluginWebViewAssets(pm.ID, sourceDir, jarPaths)
	if hasWV {
		pm.HasWebView = true
		pm.WebViewEntry = entryRel
		pm.WebViewDir = wvDir
		pm.UIAdapter = "jcef-webview"
		pm.CompatStatus = "jcef-webview"
		pm.CompatNote = fmt.Sprintf("已提取插件原版 JCEF 前端 (%s)，支持在侧栏直接打开原版界面", entryRel)
		pm.Capabilities = dedupStrings(append(pm.Capabilities, "jcef-webview", "toolwindow"))
	}

	hay := strings.ToLower(pm.ID + " " + pm.Name + " " + pm.Description)
	if strings.Contains(hay, "joycode") || strings.Contains(hay, "joycoder") {
		if pm.IconDataURL == "" {
			pm.IconDataURL = svgToDataURL([]byte(joyCodeDefaultSVG))
		}
		if len(pm.ToolWindows) == 0 {
			pm.ToolWindows = []PluginToolWindow{{
				ID:          "JoyCode",
				Title:       "JoyCode",
				Anchor:      "right",
				IconDataURL: pm.IconDataURL,
			}}
		}
		if pm.UIAdapter == "" {
			pm.UIAdapter = "joycode-native"
		}
		if !pm.HasWebView {
			pm.CompatStatus = "native-built-in"
			pm.CompatNote = "已挂载 JoyCode 独立侧栏工具窗口（支持 Agent / Plan / Ask、多会话并行、@上下文、/指令与本地网关同步）"
		}
		pm.Capabilities = dedupStrings(append(pm.Capabilities, "joycode", "toolwindow", "ai", "commit-msg"))
	} else if strings.Contains(hay, "dongboot") || strings.Contains(hay, "dong-boot") || strings.Contains(hay, "dong_boot") {
		if pm.UIAdapter == "" {
			pm.UIAdapter = "dongboot-native"
		}
		if !pm.HasWebView {
			pm.CompatStatus = "native-built-in"
			pm.CompatNote = "已由 MASTERBRAIN 原生挂载 DongBoot Git 待提交区「AI总结」与「AI扫描」按钮，并自动同步网关/模型配置"
		}
		pm.Capabilities = dedupStrings(append(pm.Capabilities, "dongboot", "git", "commit-msg", "ai-scan", "ai"))
	} else if strings.Contains(hay, "devhelper") || strings.Contains(hay, "dev-helper") {
		if len(pm.ToolWindows) == 0 {
			pm.ToolWindows = []PluginToolWindow{{
				ID:          "DevHelper",
				Title:       "DevHelper",
				Anchor:      "right",
				IconDataURL: pm.IconDataURL,
			}}
		}
		if pm.UIAdapter == "" {
			pm.UIAdapter = "devhelper-native"
		}
		pm.Capabilities = dedupStrings(append(pm.Capabilities, "devhelper", "toolwindow", "commit-msg"))
	} else if len(pm.ToolWindows) > 0 && pm.UIAdapter == "" {
		pm.UIAdapter = "generic-toolwindow"
		pm.Capabilities = dedupStrings(append(pm.Capabilities, "toolwindow"))
	} else if pm.HasWebView && len(pm.ToolWindows) == 0 {
		pm.ToolWindows = []PluginToolWindow{{
			ID:          pm.Name,
			Title:       pm.Name,
			Anchor:      "right",
			IconDataURL: pm.IconDataURL,
		}}
	}
}

// ActivateJoyCodePlugin ensures JoyCode is mounted as a first-class right-dock Tool Window.
// If a local JetBrains JoyCode plugin installation exists, it imports its real JCEF frontend assets & icons too.
func (m *Manager) ActivateJoyCodePlugin(extraDirs ...string) (*PluginManifest, error) {
	// 1. If already imported and enabled, return it (upgrading runtime metadata if missing)
	for _, p := range m.ListPlugins() {
		hay := strings.ToLower(p.ID + " " + p.Name)
		if strings.Contains(hay, "joycode") || strings.Contains(hay, "joycoder") {
			p.Enabled = true
			if p.IconDataURL == "" {
				p.IconDataURL = svgToDataURL([]byte(joyCodeDefaultSVG))
			}
			if len(p.ToolWindows) == 0 {
				p.ToolWindows = []PluginToolWindow{{
					ID:          "JoyCode",
					Title:       "JoyCode",
					Anchor:      "right",
					IconDataURL: p.IconDataURL,
				}}
			}
			if p.UIAdapter == "" {
				if p.HasWebView {
					p.UIAdapter = "jcef-webview"
				} else {
					p.UIAdapter = "joycode-native"
				}
			}
			return m.SavePluginManifest(p)
		}
	}

	// 2. Scan local JetBrains plugins dirs for an installed JoyCode plugin (preserving its real JCEF webview!)
	var plugDirs []string
	for _, ide := range m.DiscoverLocalIDEs() {
		if ide.Family == "jetbrains" && ide.PluginsDir != "" {
			plugDirs = append(plugDirs, ide.PluginsDir)
		}
	}
	for _, d := range extraDirs {
		if dirExists(d) {
			plugDirs = append(plugDirs, d)
			if dirExists(filepath.Join(d, "plugins")) {
				plugDirs = append(plugDirs, filepath.Join(d, "plugins"))
			}
		}
	}
	for _, pd := range dedupStrings(plugDirs) {
		entries, err := os.ReadDir(pd)
		if err != nil {
			continue
		}
		for _, e := range entries {
			low := strings.ToLower(e.Name())
			if !strings.Contains(low, "joycode") && !strings.Contains(low, "joycoder") {
				continue
			}
			full := filepath.Join(pd, e.Name())
			var jars []string
			if e.IsDir() {
				jars = append(jars, globFiles(filepath.Join(full, "lib"), "*.jar")...)
				jars = append(jars, globFiles(full, "*.jar")...)
			} else if strings.HasSuffix(low, ".jar") {
				jars = []string{full}
			}
			pm, _, _ := inspectJetBrainsPluginJars(e.Name(), jars)
			if pm != nil {
				m.EnrichPluginRuntimeAssets(pm, full, jars)
				return m.SavePluginManifest(*pm)
			}
		}
	}

	// 3. Otherwise register built-in native JoyCode Tool Window adapter
	iconURL := svgToDataURL([]byte(joyCodeDefaultSVG))
	pm := PluginManifest{
		ID:           "jb-joycode",
		Name:         "JoyCode",
		Version:      "4.0",
		Description:  "京东 JoyCode 智能编程插件工作台（Agent / Plan / Ask 三态模式、多会话并行、@上下文、/斜杠命令与 JCEF 兼容引擎）",
		Author:       "JD JoyCode · MASTERBRAIN Native Bridge",
		Kind:         "jetbrains-plugin",
		SourceIDE:    "jetbrains",
		CompatStatus: "native-built-in",
		CompatNote:   "已挂载 JoyCode 独立侧栏工具窗口，与 IntelliJ IDEA JoyCode 插件体验完全对齐",
		Capabilities: []string{"joycode", "toolwindow", "ai", "commit-msg"},
		Enabled:      true,
		IconDataURL:  iconURL,
		UIAdapter:    "joycode-native",
		ToolWindows: []PluginToolWindow{{
			ID:          "JoyCode",
			Title:       "JoyCode",
			Anchor:      "right",
			IconDataURL: iconURL,
		}},
		Actions: []PluginAction{
			{ID: "JoyCode.NewTask", Text: "JoyCode: 新建 Agent 任务"},
			{ID: "JoyCode.PlanMode", Text: "JoyCode: Plan 规划模式"},
			{ID: "JoyCode.Explain", Text: "JoyCode: 解释选中代码"},
			{ID: "JoyCode.GenerateTests", Text: "JoyCode: 生成单元测试"},
			{ID: "JoyCode.CodeReview", Text: "JoyCode: AI 代码审查"},
			{ID: "JoyCode.CommitMsg", Text: "JoyCode: 生成规范 Commit Message"},
		},
	}
	return m.SavePluginManifest(pm)
}

// ResolvePluginWebViewFile safely resolves a plugin webview asset path inside ~/.jetlite/plugins/<id>/webview/.
func (m *Manager) ResolvePluginWebViewFile(pluginID, assetRel string) (string, error) {
	cleanID := filepath.Base(strings.TrimSpace(pluginID))
	if cleanID == "" || cleanID == "." || cleanID == ".." || strings.ContainsAny(cleanID, `/\`) {
		return "", errors.New("invalid plugin id")
	}
	baseDir := filepath.Clean(filepath.Join(m.pluginsDir, cleanID, "webview"))
	if !dirExists(baseDir) {
		return "", errors.New("plugin has no extracted webview assets")
	}
	if strings.Contains(assetRel, "..") {
		return "", errors.New("path traversal blocked")
	}
	cleanRel := strings.TrimPrefix(path.Clean("/"+strings.TrimSpace(assetRel)), "/")
	if cleanRel == "" {
		cleanRel = "index.html"
	}
	target := filepath.Clean(filepath.Join(baseDir, filepath.FromSlash(cleanRel)))
	if target != baseDir && !strings.HasPrefix(target, baseDir+string(filepath.Separator)) {
		return "", errors.New("path traversal blocked")
	}
	if st, err := os.Stat(target); err == nil && st.IsDir() {
		target = filepath.Join(target, "index.html")
	}
	if _, err := os.Stat(target); err != nil {
		return "", err
	}
	return target, nil
}

// BuildJCEFBridgeScript generates the lightweight JetBrains JBCefJSQuery + VS Code WebView bridge injected into plugin HTML.
func BuildJCEFBridgeScript(pluginID, theme, token, wsRoot string) string {
	meta, _ := json.Marshal(map[string]string{
		"pluginId":      pluginID,
		"theme":         theme,
		"token":         token,
		"workspaceRoot": wsRoot,
	})
	return fmt.Sprintf(`<script data-mb-jcef-bridge="1">
(function(){
  if (window.__MASTERBRAIN_JCEF_BRIDGE__) return;
  var meta = %s;
  window.__MASTERBRAIN_PLUGIN__ = meta;
  window.__MASTERBRAIN_JCEF_BRIDGE__ = true;
  function rpc(method, params) {
    return fetch('/api/plugins/jcef-rpc', {
      method: 'POST',
      headers: Object.assign({'Content-Type': 'application/json'}, meta.token ? {'X-JetLite-Token': meta.token} : {}),
      body: JSON.stringify({ pluginId: meta.pluginId, method: method, params: params || {} })
    }).then(function(r){ return r.json(); });
  }
  window.cefQuery = function(opts) {
    var reqStr = (opts && opts.request) ? String(opts.request) : '';
    var parsed = null;
    try { parsed = JSON.parse(reqStr); } catch(e) {}
    var method = (parsed && (parsed.method || parsed.action || parsed.type || parsed.command)) || 'raw';
    var params = (parsed && (parsed.params || parsed.payload || parsed.data)) || { raw: reqStr };
    try {
      window.parent && window.parent.postMessage({ __mbPluginRpc: true, pluginId: meta.pluginId, method: method, params: params }, '*');
    } catch(e) {}
    rpc(method, params).then(function(res){
      if (opts && typeof opts.onSuccess === 'function') opts.onSuccess(typeof res === 'string' ? res : JSON.stringify(res));
    }).catch(function(err){
      if (opts && typeof opts.onFailure === 'function') opts.onFailure(500, String(err && err.message || err));
    });
    return 1;
  };
  window.cefQueryCancel = function(){};
  window.jbCefBridge = {
    call: function(method, params){ return rpc(method, params); },
    invoke: function(method, params){ return rpc(method, params); },
    postMessage: function(msg){
      try { window.parent && window.parent.postMessage({ __mbPluginRpc: true, pluginId: meta.pluginId, method: 'postMessage', params: msg }, '*'); } catch(e) {}
    }
  };
  if (typeof window.acquireVsCodeApi !== 'function') {
    var _vsState = null;
    window.acquireVsCodeApi = function() {
      return {
        postMessage: function(msg){ window.jbCefBridge.postMessage(msg); },
        getState: function(){ return _vsState; },
        setState: function(s){ _vsState = s; return s; }
      };
    };
  }
  window.addEventListener('message', function(ev) {
    if (ev && ev.data && ev.data.__mbTheme) {
      document.documentElement.setAttribute('data-theme', ev.data.__mbTheme);
    }
  });
})();
</script>`, string(meta))
}
