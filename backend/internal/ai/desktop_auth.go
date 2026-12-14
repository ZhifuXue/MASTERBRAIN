package ai

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
)

// DesktopAppDetection represents a locally installed AI Desktop app, CLI session, or local AI gateway.
type DesktopAppDetection struct {
	ID               string   `json:"id"`
	Name             string   `json:"name"`
	ProviderID       string   `json:"providerId"`
	Kind             string   `json:"kind"` // "cli-oauth", "config-key", "local-server", "desktop-web"
	Installed        bool     `json:"installed"`
	Authenticated    bool     `json:"authenticated"`
	AuthMode         string   `json:"authMode"` // "oauth-session", "api-key", "local-api", "embedded-login", "not-found"
	SourcePath       string   `json:"sourcePath,omitempty"`
	Detail           string   `json:"detail"`
	CanDirectConnect bool     `json:"canDirectConnect"`
	WebChatURL       string   `json:"webChatUrl,omitempty"`
	Models           []string `json:"models,omitempty"`

	// Internal-only fields applied server-side during SyncDesktopAuth (never serialized to HTTP JSON)
	importedKey     string
	importedBaseURL string
	importedModel   string
	importedCmd     string
}

type DesktopSyncResult struct {
	OK          bool                  `json:"ok"`
	SyncedCount int                   `json:"syncedCount"`
	Summary     string                `json:"summary"`
	SyncedItems []string              `json:"syncedItems"`
	Apps        []DesktopAppDetection `json:"apps"`
	Providers   []ProviderConfig      `json:"providers"`
}

func pathExistsAny(paths ...string) string {
	for _, p := range paths {
		if p == "" {
			continue
		}
		if _, err := os.Stat(p); err == nil {
			return p
		}
	}
	return ""
}

func probeOpenAICompatLocal(baseURL string) ([]string, bool) {
	root := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if root == "" {
		return nil, false
	}
	client := &http.Client{Timeout: 550 * time.Millisecond}
	resp, err := client.Get(root + "/models")
	if err != nil {
		return nil, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, false
	}
	var payload struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if json.NewDecoder(resp.Body).Decode(&payload) != nil {
		return nil, true
	}
	var out []string
	for _, item := range payload.Data {
		if item.ID != "" {
			out = append(out, item.ID)
		}
	}
	return out, true
}

func probeDesktopAppBundles(macNames []string, winRelPaths []string) string {
	home, _ := os.UserHomeDir()
	switch runtime.GOOS {
	case "darwin":
		for _, n := range macNames {
			if p := pathExistsAny(
				filepath.Join("/Applications", n),
				filepath.Join(home, "Applications", n),
				filepath.Join(home, "Library", "Application Support", strings.TrimSuffix(n, ".app")),
			); p != "" {
				return p
			}
		}
	case "windows":
		localApp := os.Getenv("LOCALAPPDATA")
		appData := os.Getenv("APPDATA")
		for _, rel := range winRelPaths {
			if p := pathExistsAny(
				filepath.Join(localApp, rel),
				filepath.Join(appData, rel),
			); p != "" {
				return p
			}
		}
	default:
		for _, n := range macNames {
			slug := strings.ToLower(strings.TrimSuffix(n, ".app"))
			if p := pathExistsAny(
				filepath.Join(home, ".config", slug),
				filepath.Join(home, ".local", "share", slug),
			); p != "" {
				return p
			}
		}
	}
	return ""
}

var reShellExport = regexp.MustCompile(`(?m)^\s*(?:export\s+)?([A-Z][A-Z0-9_]{2,40})\s*=\s*['"]?([^'"#\r\n]+)['"]?`)

// scanShellProfileAPIKeys extracts explicitly exported *_API_KEY env vars from user shell rc files
// (helpful on macOS GUI launches where Finder does not load ~/.zshrc exports).
func scanShellProfileAPIKeys(home string) map[string]string {
	found := map[string]string{}
	allowed := map[string]bool{
		"DEEPSEEK_API_KEY": true, "ARK_API_KEY": true, "DOUBAO_API_KEY": true, "VOLC_API_KEY": true,
		"MINIMAX_API_KEY": true, "DASHSCOPE_API_KEY": true, "QWEN_API_KEY": true,
		"ZHIPU_API_KEY": true, "BIGMODEL_API_KEY": true, "MOONSHOT_API_KEY": true, "KIMI_API_KEY": true,
		"SILICONFLOW_API_KEY": true, "OPENROUTER_API_KEY": true, "OPENAI_API_KEY": true, "ANTHROPIC_API_KEY": true,
	}
	for _, rc := range []string{".zshrc", ".zprofile", ".bashrc", ".bash_profile", ".profile"} {
		b, err := os.ReadFile(filepath.Join(home, rc))
		if err != nil || len(b) > 256*1024 {
			continue
		}
		for _, m := range reShellExport.FindAllStringSubmatch(string(b), -1) {
			k := strings.TrimSpace(m[1])
			v := strings.TrimSpace(m[2])
			if !allowed[k] || v == "" || strings.HasPrefix(v, "$") || len(v) < 8 {
				continue
			}
			if _, exists := found[k]; !exists {
				found[k] = v
			}
		}
	}
	return found
}

// DiscoverDesktopApps inspects locally installed AI desktop applications, authenticated CLIs,
// local desktop gateways (Ollama / LM Studio), and documented user config files (Codex, Claude,
// Gemini/Antigravity, Continue, shell exports). Never cracks OS Keychain or encrypted app sandboxes.
func (m *Manager) DiscoverDesktopApps() []DesktopAppDetection {
	home, _ := os.UserHomeDir()
	var apps []DesktopAppDetection

	// 1. Claude Desktop & Claude Code CLI
	{
		appPath := probeDesktopAppBundles([]string{"Claude.app"}, []string{`AnthropicClaude\claude.exe`, `Claude`})
		cliPath := findCLIPath("claude")
		credPath := pathExistsAny(
			filepath.Join(home, ".claude", ".credentials.json"),
			filepath.Join(home, ".claude.json"),
		)
		hasOAuth := false
		if credPath != "" {
			if b, err := os.ReadFile(credPath); err == nil {
				txt := string(b)
				if strings.Contains(txt, "accessToken") || strings.Contains(txt, "oauthAccount") || strings.Contains(txt, "claudeAiOauth") {
					hasOAuth = true
				}
			}
		}
		var claudeKey, claudeBase, claudeModel string
		if b, err := os.ReadFile(filepath.Join(home, ".claude", "settings.json")); err == nil {
			var cs struct {
				Model string            `json:"model"`
				Env   map[string]string `json:"env"`
			}
			if json.Unmarshal(b, &cs) == nil {
				claudeModel = strings.TrimSpace(cs.Model)
				claudeKey = strings.TrimSpace(cs.Env["ANTHROPIC_API_KEY"])
				if claudeKey == "" {
					claudeKey = strings.TrimSpace(cs.Env["ANTHROPIC_AUTH_TOKEN"])
				}
				claudeBase = strings.TrimSpace(cs.Env["ANTHROPIC_BASE_URL"])
			}
		}

		det := DesktopAppDetection{
			ID:         "claude-desktop",
			Name:       "Claude Desktop / Claude Code",
			ProviderID: "claude",
			Kind:       "cli-oauth",
			Installed:  appPath != "" || cliPath != "" || credPath != "",
			WebChatURL: "https://claude.ai/",
		}
		switch {
		case cliPath != "" && (hasOAuth || claudeKey != ""):
			det.Authenticated = true
			det.AuthMode = "oauth-session"
			det.CanDirectConnect = true
			det.SourcePath = cliPath
			det.importedCmd = cliPath
			det.importedModel = claudeModel
			det.Detail = "已检测到 Claude 本机登录态，免 API Key 直接复用对话与改代码"
		case cliPath != "":
			det.Authenticated = true
			det.AuthMode = "oauth-session"
			det.CanDirectConnect = true
			det.SourcePath = cliPath
			det.importedCmd = cliPath
			det.Detail = "已检测到 Claude Code CLI，可直接调用本机授权会话"
		case claudeKey != "":
			det.Authenticated = true
			det.AuthMode = "api-key"
			det.CanDirectConnect = true
			det.SourcePath = filepath.Join(home, ".claude", "settings.json")
			det.importedKey = claudeKey
			det.importedBaseURL = claudeBase
			det.importedModel = claudeModel
			det.Detail = "已读取 ~/.claude/settings.json 授权配置"
		case appPath != "":
			det.AuthMode = "embedded-login"
			det.SourcePath = appPath
			det.Detail = "已安装 Claude Desktop（支持右侧「免Key登录」内嵌会话或安装 claude CLI 直连）"
		default:
			det.AuthMode = "not-found"
			det.Detail = "未检测到本机 Claude CLI / Desktop，可切换「免Key登录」登录 claude.ai"
		}
		apps = append(apps, det)
	}

	// 2. OpenAI Codex CLI & ChatGPT Desktop
	{
		appPath := probeDesktopAppBundles([]string{"Codex.app", "ChatGPT.app"}, []string{`ChatGPT`, `OpenAI\ChatGPT`})
		cliPath := findCLIPath("codex")
		codexAuthPath := filepath.Join(home, ".codex", "auth.json")
		hasCodexOAuth := false
		var codexKey string
		if b, err := os.ReadFile(codexAuthPath); err == nil {
			var ca struct {
				OpenAIKey string                 `json:"OPENAI_API_KEY"`
				AuthMode  string                 `json:"auth_mode"`
				Tokens    map[string]interface{} `json:"tokens"`
			}
			if json.Unmarshal(b, &ca) == nil {
				codexKey = strings.TrimSpace(ca.OpenAIKey)
				if ca.Tokens != nil && len(ca.Tokens) > 0 {
					hasCodexOAuth = true
				}
				if strings.Contains(strings.ToLower(ca.AuthMode), "chatgpt") {
					hasCodexOAuth = true
				}
			}
		}

		det := DesktopAppDetection{
			ID:         "codex-desktop",
			Name:       "Codex / ChatGPT Desktop",
			ProviderID: "codex",
			Kind:       "cli-oauth",
			Installed:  appPath != "" || cliPath != "" || hasCodexOAuth || codexKey != "",
			WebChatURL: "https://chatgpt.com/",
		}
		switch {
		case cliPath != "" && (hasCodexOAuth || codexKey != ""):
			det.Authenticated = true
			det.AuthMode = "oauth-session"
			det.CanDirectConnect = true
			det.SourcePath = codexAuthPath
			det.importedCmd = cliPath
			det.importedKey = codexKey
			det.Detail = "已检测到 ~/.codex/auth.json 登录态，免 Key 复用 ChatGPT / Codex 账号直连"
		case codexKey != "":
			det.ProviderID = "openai-compat"
			det.Kind = "config-key"
			det.Authenticated = true
			det.AuthMode = "api-key"
			det.CanDirectConnect = true
			det.SourcePath = codexAuthPath
			det.importedKey = codexKey
			det.Detail = "已从 ~/.codex/auth.json 检测到 OpenAI Key，一键同步即可使用"
		case cliPath != "":
			det.Authenticated = true
			det.AuthMode = "oauth-session"
			det.CanDirectConnect = true
			det.SourcePath = cliPath
			det.importedCmd = cliPath
			det.Detail = "已检测到 Codex CLI，可直接复用本机登录会话"
		case appPath != "":
			det.AuthMode = "embedded-login"
			det.SourcePath = appPath
			det.Detail = "已安装 ChatGPT / Codex Desktop，支持右侧「免Key登录」持久会话直连"
		default:
			det.AuthMode = "not-found"
			det.Detail = "未检测到 Codex CLI，可安装 codex 或切换右侧「免Key登录」使用 ChatGPT"
		}
		apps = append(apps, det)
	}

	// 3. Antigravity Desktop / CLI (agy) & Gemini CLI
	{
		appPath := probeDesktopAppBundles([]string{"Antigravity.app"}, []string{`Programs\Antigravity`, `Antigravity`})
		cliPath := findCLIPath("agy")
		if cliPath == "" {
			cliPath = findCLIPath("antigravity")
		}
		if cliPath == "" {
			cliPath = findCLIPath("gemini")
		}
		oauthPath := pathExistsAny(
			filepath.Join(home, ".gemini", "oauth_creds.json"),
			filepath.Join(home, ".antigravity", "auth.json"),
			filepath.Join(home, ".gemini", "settings.json"),
		)
		hasOAuth := false
		if oauthPath != "" {
			if b, err := os.ReadFile(oauthPath); err == nil {
				txt := string(b)
				if strings.Contains(txt, "access_token") || strings.Contains(txt, "refresh_token") || strings.Contains(txt, "oauth") {
					hasOAuth = true
				}
			}
		}

		det := DesktopAppDetection{
			ID:         "antigravity-desktop",
			Name:       "Antigravity / Gemini CLI",
			ProviderID: "antigravity",
			Kind:       "cli-oauth",
			Installed:  appPath != "" || cliPath != "" || oauthPath != "",
			WebChatURL: "https://gemini.google.com/",
		}
		switch {
		case cliPath != "":
			det.Authenticated = true
			det.AuthMode = "oauth-session"
			det.CanDirectConnect = true
			det.SourcePath = cliPath
			det.importedCmd = cliPath
			if hasOAuth {
				det.Detail = "已检测到 Antigravity / Gemini 本机 OAuth 登录态，免 Key 直连"
			} else {
				det.Detail = "已检测到本机 CLI (" + filepath.Base(cliPath) + ")，可直接调用本机授权会话"
			}
		case appPath != "":
			det.AuthMode = "embedded-login"
			det.SourcePath = appPath
			det.Detail = "已安装 Antigravity Desktop（可在终端安装 agy CLI 或使用「免Key登录」）"
		default:
			det.AuthMode = "not-found"
			det.Detail = "未检测到 agy / gemini CLI"
		}
		apps = append(apps, det)
	}

	// 4. LM Studio Desktop (Local OpenAI-Compatible Server on :1234)
	{
		appPath := probeDesktopAppBundles([]string{"LM Studio.app"}, []string{`Programs\LM Studio`, `LM Studio`})
		models, running := probeOpenAICompatLocal("http://127.0.0.1:1234/v1")
		det := DesktopAppDetection{
			ID:               "lmstudio-desktop",
			Name:             "LM Studio 桌面端 (本机免 Key)",
			ProviderID:       "lmstudio",
			Kind:             "local-server",
			Installed:        appPath != "" || running,
			Authenticated:    running,
			CanDirectConnect: running,
			SourcePath:       appPath,
			Models:           models,
		}
		if running {
			det.AuthMode = "local-api"
			det.Detail = fmt.Sprintf("LM Studio 本地服务运行中（发现 %d 个模型），免 Key 直连", len(models))
		} else if appPath != "" {
			det.AuthMode = "not-found"
			det.Detail = "已安装 LM Studio，启动 Local Server (1234 端口) 即可免 Key 直连"
		} else {
			det.AuthMode = "not-found"
			det.Detail = "未检测到 LM Studio 本地服务"
		}
		apps = append(apps, det)
	}

	// 5. Ollama Desktop (Local Server on :11434)
	{
		appPath := probeDesktopAppBundles([]string{"Ollama.app"}, []string{`Programs\Ollama`, `Ollama`})
		cliPath := findCLIPath("ollama")
		models, running := probeOllamaModels("http://127.0.0.1:11434/v1")
		det := DesktopAppDetection{
			ID:               "ollama-desktop",
			Name:             "Ollama 桌面端 (本机免 Key)",
			ProviderID:       "ollama",
			Kind:             "local-server",
			Installed:        appPath != "" || cliPath != "" || running,
			Authenticated:    running,
			CanDirectConnect: running,
			SourcePath:       pathExistsAny(appPath, cliPath),
			Models:           models,
		}
		if running {
			det.AuthMode = "local-api"
			det.Detail = fmt.Sprintf("Ollama 本地服务运行中（已加载 %d 个模型），免 Key 直连", len(models))
		} else if det.Installed {
			det.AuthMode = "not-found"
			det.Detail = "已安装 Ollama，启动后自动免 Key 连接"
		} else {
			det.AuthMode = "not-found"
			det.Detail = "未检测到本机 Ollama 服务"
		}
		apps = append(apps, det)
	}

	// 6. Continue.dev / Shell Export Keys (~/.continue/config.json, ~/.zshrc, etc.)
	{
		contPath := filepath.Join(home, ".continue", "config.json")
		if b, err := os.ReadFile(contPath); err == nil {
			var cont struct {
				Models []struct {
					Title    string `json:"title"`
					Provider string `json:"provider"`
					Model    string `json:"model"`
					APIKey   string `json:"apiKey"`
					APIBase  string `json:"apiBase"`
				} `json:"models"`
			}
			if json.Unmarshal(b, &cont) == nil {
				for _, cm := range cont.Models {
					if strings.TrimSpace(cm.APIKey) == "" {
						continue
					}
					pid := mapExternalProviderID(cm.Provider, cm.APIBase, cm.Title)
					if pid == "" {
						continue
					}
					apps = append(apps, DesktopAppDetection{
						ID:               "continue-" + pid,
						Name:             "Continue 配置 · " + cm.Title,
						ProviderID:       pid,
						Kind:             "config-key",
						Installed:        true,
						Authenticated:    true,
						AuthMode:         "api-key",
						CanDirectConnect: true,
						SourcePath:       contPath,
						Detail:           "已从 ~/.continue/config.json 识别有效模型配置，可一键同步",
						importedKey:      strings.TrimSpace(cm.APIKey),
						importedBaseURL:  strings.TrimSpace(cm.APIBase),
						importedModel:    strings.TrimSpace(cm.Model),
					})
				}
			}
		}

		// Shell profile exports (handles macOS Finder GUI launch missing ~/.zshrc API keys!)
		shellKeys := scanShellProfileAPIKeys(home)
		if len(shellKeys) > 0 {
			m.mu.RLock()
			provsCopy := append([]ProviderConfig{}, m.providers...)
			m.mu.RUnlock()
			for _, p := range provsCopy {
				for _, ev := range p.EnvVars {
					if val, ok := shellKeys[ev]; ok && val != "" {
						apps = append(apps, DesktopAppDetection{
							ID:               "shell-" + p.ID,
							Name:             "Shell 配置 · " + p.ShortName,
							ProviderID:       p.ID,
							Kind:             "config-key",
							Installed:        true,
							Authenticated:    true,
							AuthMode:         "api-key",
							CanDirectConnect: true,
							SourcePath:       "~/.zshrc (" + ev + ")",
							Detail:           fmt.Sprintf("已从本机 Shell 环境变量 %s 发现配置，可一键同步", ev),
							importedKey:      val,
						})
						break
					}
				}
			}
		}
	}

	// 7. Popular Chinese & Global Consumer Desktop Apps (Doubao / DeepSeek / Kimi / MiniMax / Cherry Studio)
	// Their Electron/native cookies are OS-encrypted; MASTERBRAIN detects installation and offers persistent 1-click "免Key登录" right inside the AI sidebar!
	webDesktopSpecs := []struct {
		id         string
		name       string
		providerID string
		macApps    []string
		winPaths   []string
		webURL     string
	}{
		{"doubao-desktop", "豆包 Doubao 桌面端", "doubao", []string{"Doubao.app", "豆包.app"}, []string{`Programs\Doubao`, `Doubao`}, "https://www.doubao.com/chat/"},
		{"deepseek-desktop", "DeepSeek 桌面 / 网页会话", "deepseek", []string{"DeepSeek.app"}, []string{`Programs\DeepSeek`, `DeepSeek`}, "https://chat.deepseek.com/"},
		{"kimi-desktop", "Kimi 桌面 / 网页会话", "kimi", []string{"Kimi.app"}, []string{`Programs\Kimi`, `Kimi`}, "https://www.kimi.com/"},
		{"minimax-desktop", "MiniMax 海螺 AI 会话", "minimax", []string{"Hailuo.app", "MiniMax.app"}, []string{`Programs\Hailuo`}, "https://hailuoai.com/"},
	}
	for _, spec := range webDesktopSpecs {
		appPath := probeDesktopAppBundles(spec.macApps, spec.winPaths)
		det := DesktopAppDetection{
			ID:               spec.id,
			Name:             spec.name,
			ProviderID:       spec.providerID,
			Kind:             "desktop-web",
			Installed:        appPath != "",
			Authenticated:    false,
			AuthMode:         "embedded-login",
			SourcePath:       appPath,
			CanDirectConnect: true,
			WebChatURL:       spec.webURL,
		}
		if appPath != "" {
			det.Detail = "已检测到本机桌面客户端 · 点击「免Key登录」在右侧栏持久化登录，支持一键发送当前代码"
		} else {
			det.Detail = "支持右侧栏「免Key登录」直接登录官方账号，免 API Key 持久化对话"
		}
		apps = append(apps, det)
	}

	return apps
}

func mapExternalProviderID(provider, baseURL, title string) string {
	hay := strings.ToLower(provider + " " + baseURL + " " + title)
	switch {
	case strings.Contains(hay, "deepseek"):
		return "deepseek"
	case strings.Contains(hay, "volces") || strings.Contains(hay, "doubao") || strings.Contains(hay, "ark"):
		return "doubao"
	case strings.Contains(hay, "minimax"):
		return "minimax"
	case strings.Contains(hay, "dashscope") || strings.Contains(hay, "qwen"):
		return "qwen"
	case strings.Contains(hay, "bigmodel") || strings.Contains(hay, "zhipu") || strings.Contains(hay, "glm"):
		return "zhipu"
	case strings.Contains(hay, "moonshot") || strings.Contains(hay, "kimi"):
		return "kimi"
	case strings.Contains(hay, "siliconflow"):
		return "siliconflow"
	case strings.Contains(hay, "openrouter"):
		return "openrouter"
	case strings.Contains(hay, "1234") || strings.Contains(hay, "lmstudio"):
		return "lmstudio"
	case strings.Contains(hay, "11434") || strings.Contains(hay, "ollama"):
		return "ollama"
	case strings.Contains(hay, "openai"):
		return "openai-compat"
	}
	return ""
}

// SyncDesktopAuth automatically imports all discovered local CLI OAuth sessions, local desktop servers,
// and documented config keys into MASTERBRAIN's AI providers without requiring manual API key copy-paste.
func (m *Manager) SyncDesktopAuth() DesktopSyncResult {
	apps := m.DiscoverDesktopApps()
	syncedItems := []string{}
	changed := false

	m.mu.Lock()
	byID := map[string]*ProviderConfig{}
	for i := range m.providers {
		byID[m.providers[i].ID] = &m.providers[i]
	}

	for _, app := range apps {
		if !app.Authenticated {
			continue
		}
		p, ok := byID[app.ProviderID]
		if !ok {
			continue
		}
		switch app.AuthMode {
		case "oauth-session":
			p.Detected = true
			if app.importedCmd != "" {
				p.DetectedPath = app.importedCmd
				if p.Command == "" {
					p.Command = app.importedCmd
				}
			}
			p.AuthSource = "desktop-oauth"
			if app.importedModel != "" && p.Model == "" {
				p.Model = app.importedModel
			}
			// Also sync OpenAI API Key from ~/.codex/auth.json into openai-compat if present
			if app.importedKey != "" {
				if oai, ok2 := byID["openai-compat"]; ok2 && strings.TrimSpace(oai.APIKey) == "" {
					oai.APIKey = app.importedKey
					oai.Detected = true
					oai.AuthSource = "desktop-config"
					syncedItems = append(syncedItems, "OpenAI (来自 ~/.codex/auth.json)")
				}
			}
			syncedItems = append(syncedItems, app.Name+" (本机免 Key 登录态)")
			changed = true
		case "api-key":
			if app.importedKey != "" {
				if strings.TrimSpace(p.APIKey) == "" {
					p.APIKey = app.importedKey
					if app.importedBaseURL != "" && p.ID == "openai-compat" {
						p.BaseURL = app.importedBaseURL
					}
					if app.importedModel != "" && p.Model == "" {
						p.Model = app.importedModel
					}
					p.Detected = true
					p.AuthSource = "desktop-config"
					syncedItems = append(syncedItems, app.Name)
					changed = true
				}
			}
		case "local-api":
			p.Detected = true
			p.AuthSource = "local"
			if len(app.Models) > 0 {
				p.PresetModels = app.Models
				if p.Model == "" {
					p.Model = app.Models[0]
				}
			}
			syncedItems = append(syncedItems, app.Name)
			changed = true
		}
	}

	if changed {
		m.save()
	}
	providersOut := make([]ProviderConfig, len(m.providers))
	copy(providersOut, m.providers)
	m.mu.Unlock()

	summary := "已扫描本机桌面应用：可直接点击下方「免Key登录」在右侧栏持久化登录任意 AI 账号"
	if len(syncedItems) > 0 {
		summary = fmt.Sprintf("已自动同步 %d 项本机桌面/CLI 授权：%s", len(syncedItems), strings.Join(syncedItems, " · "))
	}
	return DesktopSyncResult{
		OK:          true,
		SyncedCount: len(syncedItems),
		Summary:     summary,
		SyncedItems: syncedItems,
		Apps:        apps,
		Providers:   providersOut,
	}
}
