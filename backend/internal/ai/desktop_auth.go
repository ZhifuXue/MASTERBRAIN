package ai

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"

	"jetlite-core/internal/sysproc"
)

// DesktopAppDetection represents a locally installed AI Desktop app, CLI session, or local AI gateway.
type DesktopAppDetection struct {
	ID               string   `json:"id"`
	Name             string   `json:"name"`
	ProviderID       string   `json:"providerId"`
	Kind             string   `json:"kind"` // "cli-oauth", "config-key", "local-server", "desktop-web"
	Installed        bool     `json:"installed"`
	HasDesktopApp    bool     `json:"hasDesktopApp"`
	DesktopAppPath   string   `json:"desktopAppPath,omitempty"`
	CLIPath          string   `json:"cliPath,omitempty"`
	Authenticated    bool     `json:"authenticated"`
	AuthMode         string   `json:"authMode"`   // "oauth-session", "api-key", "local-api", "embedded-login", "not-found"
	BridgeMode       string   `json:"bridgeMode"` // "desktop-bundled-cli", "cli-oauth", "desktop-config-key", "desktop-app-handoff", "local-server", "embedded-web", "not-found"
	SourcePath       string   `json:"sourcePath,omitempty"`
	Detail           string   `json:"detail"`
	InstallHint      string   `json:"installHint,omitempty"`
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

var (
	reShellExport    = regexp.MustCompile(`(?m)^\s*(?:export\s+)?([A-Z][A-Z0-9_]{2,40})\s*=\s*['"]?([^'"#\r\n]+)['"]?`)
	reTomlModel      = regexp.MustCompile(`(?m)^\s*model\s*=\s*["']([^"']+)["']`)
	reTomlAPIKey     = regexp.MustCompile(`(?m)^\s*(?:api_key|openai_api_key)\s*=\s*["']([^"']+)["']`)
)

// scanShellProfileAPIKeys extracts explicitly exported *_API_KEY env vars from user shell rc files
// (helpful on macOS GUI launches where Finder does not load ~/.zshrc exports).
func scanShellProfileAPIKeys(home string) map[string]string {
	found := map[string]string{}
	allowed := map[string]bool{
		"DEEPSEEK_API_KEY": true, "ARK_API_KEY": true, "DOUBAO_API_KEY": true, "VOLC_API_KEY": true,
		"MINIMAX_API_KEY": true, "DASHSCOPE_API_KEY": true, "QWEN_API_KEY": true,
		"ZHIPU_API_KEY": true, "BIGMODEL_API_KEY": true, "MOONSHOT_API_KEY": true, "KIMI_API_KEY": true,
		"SILICONFLOW_API_KEY": true, "OPENROUTER_API_KEY": true, "OPENAI_API_KEY": true,
		"ANTHROPIC_API_KEY": true, "ANTHROPIC_AUTH_TOKEN": true, "GEMINI_API_KEY": true, "GOOGLE_API_KEY": true,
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

// DiscoverDesktopApps inspects locally installed AI desktop applications (Claude Desktop, Codex Desktop,
// Antigravity Desktop, Ollama, LM Studio, Doubao, DeepSeek, Kimi, MiniMax), bundled desktop CLIs,
// OAuth sessions, and user config files. Never cracks OS Keychain or encrypted app sandboxes.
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
			filepath.Join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json"),
		)
		hasOAuth := false
		if credPath != "" {
			if b, err := os.ReadFile(credPath); err == nil {
				txt := string(b)
				if strings.Contains(txt, "accessToken") || strings.Contains(txt, "oauthAccount") || strings.Contains(txt, "claudeAiOauth") || strings.Contains(txt, "mcpServers") {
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
		if claudeKey == "" {
			claudeKey = strings.TrimSpace(os.Getenv("ANTHROPIC_API_KEY"))
		}

		det := DesktopAppDetection{
			ID:             "claude-desktop",
			Name:           "Claude Desktop / Claude Code",
			ProviderID:     "claude",
			Kind:           "cli-oauth",
			Installed:      appPath != "" || cliPath != "" || credPath != "",
			HasDesktopApp:  appPath != "",
			DesktopAppPath: appPath,
			CLIPath:        cliPath,
			InstallHint:    "npm i -g @anthropic-ai/claude-code && claude",
			WebChatURL:     "https://claude.ai/",
		}
		switch {
		case cliPath != "" && (hasOAuth || claudeKey != ""):
			det.Authenticated = true
			det.AuthMode = "oauth-session"
			det.BridgeMode = "cli-oauth"
			if strings.Contains(cliPath, ".app/") || strings.Contains(cliPath, "Application Support/Claude") {
				det.BridgeMode = "desktop-bundled-cli"
			}
			det.CanDirectConnect = true
			det.SourcePath = cliPath
			det.importedCmd = cliPath
			det.importedKey = claudeKey
			det.importedBaseURL = claudeBase
			det.importedModel = claudeModel
			det.Detail = fmt.Sprintf("✓ 已直连本机 Claude 引擎 (%s)，免 Key 复用登录态改代码", filepath.Base(cliPath))
		case cliPath != "":
			det.Authenticated = true
			det.AuthMode = "oauth-session"
			det.BridgeMode = "cli-oauth"
			det.CanDirectConnect = true
			det.SourcePath = cliPath
			det.importedCmd = cliPath
			det.Detail = fmt.Sprintf("✓ 已发现本机 Claude CLI (%s)，可直接调用或终端登录", cliPath)
		case claudeKey != "":
			det.Authenticated = true
			det.AuthMode = "api-key"
			det.BridgeMode = "desktop-config-key"
			det.CanDirectConnect = true
			det.SourcePath = filepath.Join(home, ".claude", "settings.json")
			det.importedKey = claudeKey
			det.importedBaseURL = claudeBase
			det.importedModel = claudeModel
			det.Detail = "✓ 已同步本机 Anthropic / Claude 授权配置，支持原生 Claude API 直连"
		case appPath != "":
			det.AuthMode = "embedded-login"
			det.BridgeMode = "desktop-app-handoff"
			det.CanDirectConnect = true
			det.SourcePath = appPath
			det.Detail = "已检测到 Claude Desktop：可一键唤起客户端带入代码、使用右侧「免Key登录」，或安装 claude CLI 深度直连"
		default:
			det.AuthMode = "not-found"
			det.BridgeMode = "not-found"
			det.Detail = "未检测到本机 Claude CLI / Desktop，可点「免Key登录」登录 claude.ai 或安装 claude CLI"
		}
		apps = append(apps, det)
	}

	// 2. OpenAI Codex Desktop / Codex CLI & ChatGPT Desktop
	{
		appPath := probeDesktopAppBundles([]string{"Codex.app", "ChatGPT.app"}, []string{`Programs\Codex`, `Codex`, `ChatGPT`, `OpenAI\ChatGPT`})
		cliPath := findCLIPath("codex")
		codexAuthPath := filepath.Join(home, ".codex", "auth.json")
		codexCfgPath := filepath.Join(home, ".codex", "config.toml")
		hasCodexOAuth := false
		var codexKey, codexModel string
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
				if strings.Contains(strings.ToLower(ca.AuthMode), "chatgpt") || strings.Contains(strings.ToLower(ca.AuthMode), "oauth") {
					hasCodexOAuth = true
				}
			}
		}
		if b, err := os.ReadFile(codexCfgPath); err == nil {
			txt := string(b)
			if m := reTomlModel.FindStringSubmatch(txt); len(m) > 1 {
				codexModel = strings.TrimSpace(m[1])
			}
			if codexKey == "" {
				if m := reTomlAPIKey.FindStringSubmatch(txt); len(m) > 1 {
					codexKey = strings.TrimSpace(m[1])
				}
			}
		}
		if codexKey == "" {
			codexKey = strings.TrimSpace(os.Getenv("OPENAI_API_KEY"))
		}

		det := DesktopAppDetection{
			ID:             "codex-desktop",
			Name:           "Codex Desktop / OpenAI Codex",
			ProviderID:     "codex",
			Kind:           "cli-oauth",
			Installed:      appPath != "" || cliPath != "" || hasCodexOAuth || codexKey != "",
			HasDesktopApp:  appPath != "",
			DesktopAppPath: appPath,
			CLIPath:        cliPath,
			InstallHint:    "npm i -g @openai/codex && codex login",
			WebChatURL:     "https://chatgpt.com/",
		}
		switch {
		case cliPath != "" && (hasCodexOAuth || codexKey != ""):
			det.Authenticated = true
			det.AuthMode = "oauth-session"
			det.BridgeMode = "cli-oauth"
			if strings.Contains(cliPath, "Codex.app") {
				det.BridgeMode = "desktop-bundled-cli"
			}
			det.CanDirectConnect = true
			det.SourcePath = cliPath
			det.importedCmd = cliPath
			det.importedKey = codexKey
			det.importedModel = codexModel
			if strings.Contains(cliPath, "Codex.app") {
				det.Detail = "✓ 已自动直连 Codex.app 内置引擎 + ~/.codex/auth.json 免 Key 登录态！"
			} else {
				det.Detail = "✓ 已检测到 ~/.codex/auth.json 登录态，免 Key 复用 ChatGPT / Codex 账号直连"
			}
		case cliPath != "":
			det.Authenticated = true
			det.AuthMode = "oauth-session"
			det.BridgeMode = "cli-oauth"
			if strings.Contains(cliPath, "Codex.app") {
				det.BridgeMode = "desktop-bundled-cli"
			}
			det.CanDirectConnect = true
			det.SourcePath = cliPath
			det.importedCmd = cliPath
			det.importedModel = codexModel
			det.Detail = fmt.Sprintf("✓ 已发现 Codex 引擎 (%s)，支持直接调用与终端 `codex login`", cliPath)
		case codexKey != "":
			det.Authenticated = true
			det.AuthMode = "api-key"
			det.BridgeMode = "desktop-config-key"
			det.CanDirectConnect = true
			det.SourcePath = codexAuthPath
			det.importedKey = codexKey
			det.importedModel = codexModel
			det.Detail = "✓ 已同步本机 OpenAI / Codex Key，支持直接调用 GPT-5 / Codex 系列"
		case appPath != "":
			det.AuthMode = "embedded-login"
			det.BridgeMode = "desktop-app-handoff"
			det.CanDirectConnect = true
			det.SourcePath = appPath
			det.Detail = "已检测到 Codex / ChatGPT Desktop：可一键唤起客户端带入代码、使用右侧「免Key登录」，或运行 `codex login` 深度直连"
		default:
			det.AuthMode = "not-found"
			det.BridgeMode = "not-found"
			det.Detail = "未检测到 Codex Desktop/CLI，可安装 Codex 或点击「免Key登录」登录 ChatGPT"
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
			filepath.Join(home, ".antigravity", "auth.json"),
			filepath.Join(home, ".gemini", "oauth_creds.json"),
			filepath.Join(home, ".gemini", "settings.json"),
			filepath.Join(home, "Library", "Application Support", "Antigravity", "User", "globalStorage", "state.vscdb"),
		)
		hasOAuth := false
		if oauthPath != "" {
			if strings.HasSuffix(oauthPath, ".vscdb") {
				hasOAuth = true
			} else if b, err := os.ReadFile(oauthPath); err == nil {
				txt := string(b)
				if strings.Contains(txt, "access_token") || strings.Contains(txt, "refresh_token") || strings.Contains(txt, "oauth") {
					hasOAuth = true
				}
			}
		}
		geminiKey := strings.TrimSpace(os.Getenv("GEMINI_API_KEY"))
		if geminiKey == "" {
			geminiKey = strings.TrimSpace(os.Getenv("GOOGLE_API_KEY"))
		}

		det := DesktopAppDetection{
			ID:             "antigravity-desktop",
			Name:           "Antigravity Desktop / CLI (agy)",
			ProviderID:     "antigravity",
			Kind:           "cli-oauth",
			Installed:      appPath != "" || cliPath != "" || oauthPath != "" || geminiKey != "",
			HasDesktopApp:  appPath != "",
			DesktopAppPath: appPath,
			CLIPath:        cliPath,
			InstallHint:    "在 Antigravity 菜单执行 Install 'agy' command in PATH 或 npm i -g @google/gemini-cli",
			WebChatURL:     "https://gemini.google.com/",
		}
		switch {
		case cliPath != "":
			det.Authenticated = true
			det.AuthMode = "oauth-session"
			det.BridgeMode = "cli-oauth"
			if strings.Contains(cliPath, "Antigravity.app") {
				det.BridgeMode = "desktop-bundled-cli"
			}
			det.CanDirectConnect = true
			det.SourcePath = cliPath
			det.importedCmd = cliPath
			det.importedKey = geminiKey
			if strings.Contains(cliPath, "Antigravity.app") {
				det.Detail = fmt.Sprintf("✓ 已自动直连 Antigravity.app 内置 CLI (%s)，免 Key 复用登录态", filepath.Base(cliPath))
			} else if hasOAuth {
				det.Detail = fmt.Sprintf("✓ 已检测到 Antigravity / Gemini (%s) 本机 OAuth 登录态，免 Key 直连", filepath.Base(cliPath))
			} else {
				det.Detail = fmt.Sprintf("✓ 已发现本机 CLI (%s)，可直接调用本机授权会话", filepath.Base(cliPath))
			}
		case geminiKey != "":
			det.Authenticated = true
			det.AuthMode = "api-key"
			det.BridgeMode = "desktop-config-key"
			det.CanDirectConnect = true
			det.importedKey = geminiKey
			det.Detail = "✓ 已同步本机 Gemini API Key，支持直接调用 Gemini 2.5 / 3 系列"
		case appPath != "":
			det.AuthMode = "embedded-login"
			det.BridgeMode = "desktop-app-handoff"
			det.CanDirectConnect = true
			det.SourcePath = appPath
			det.Detail = "已检测到 Antigravity Desktop：支持一键在 Antigravity 中打开当前工程并带入代码，或安装 agy / gemini CLI 深度直连"
		default:
			det.AuthMode = "not-found"
			det.BridgeMode = "not-found"
			det.Detail = "未检测到 Antigravity Desktop / agy / gemini CLI"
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
			HasDesktopApp:    appPath != "",
			DesktopAppPath:   appPath,
			Authenticated:    running,
			CanDirectConnect: running,
			SourcePath:       appPath,
			Models:           models,
		}
		if running {
			det.AuthMode = "local-api"
			det.BridgeMode = "local-server"
			det.Detail = fmt.Sprintf("✓ LM Studio 本地服务运行中（发现 %d 个模型），免 Key 直连", len(models))
		} else if appPath != "" {
			det.AuthMode = "not-found"
			det.BridgeMode = "desktop-app-handoff"
			det.Detail = "已安装 LM Studio，启动 Local Server (1234 端口) 即可免 Key 直连"
		} else {
			det.AuthMode = "not-found"
			det.BridgeMode = "not-found"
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
			HasDesktopApp:    appPath != "",
			DesktopAppPath:   appPath,
			CLIPath:          cliPath,
			Authenticated:    running,
			CanDirectConnect: running,
			SourcePath:       pathExistsAny(appPath, cliPath),
			Models:           models,
		}
		if running {
			det.AuthMode = "local-api"
			det.BridgeMode = "local-server"
			det.Detail = fmt.Sprintf("✓ Ollama 本地服务运行中（已加载 %d 个模型），免 Key 直连", len(models))
		} else if det.Installed {
			det.AuthMode = "not-found"
			det.BridgeMode = "desktop-app-handoff"
			det.Detail = "已安装 Ollama，启动后自动免 Key 连接"
		} else {
			det.AuthMode = "not-found"
			det.BridgeMode = "not-found"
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
						BridgeMode:       "desktop-config-key",
						CanDirectConnect: true,
						SourcePath:       contPath,
						Detail:           "✓ 已从 ~/.continue/config.json 识别有效模型配置，可一键同步",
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
							BridgeMode:       "desktop-config-key",
							CanDirectConnect: true,
							SourcePath:       "~/.zshrc (" + ev + ")",
							Detail:           fmt.Sprintf("✓ 已从本机 Shell 环境变量 %s 发现配置，可一键同步", ev),
							importedKey:      val,
						})
						break
					}
				}
			}
		}
	}

	// 7. Popular Chinese & Global Consumer Desktop Apps (Doubao / DeepSeek / Kimi / MiniMax)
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
			HasDesktopApp:    appPath != "",
			DesktopAppPath:   appPath,
			Authenticated:    false,
			AuthMode:         "embedded-login",
			BridgeMode:       "embedded-web",
			SourcePath:       appPath,
			CanDirectConnect: true,
			WebChatURL:       spec.webURL,
		}
		if appPath != "" {
			det.BridgeMode = "desktop-app-handoff"
			det.Detail = "已检测到本机桌面客户端 · 支持一键唤起或右侧栏「免Key登录」持久对话"
		} else {
			det.Detail = "支持右侧栏「免Key登录」直接登录官方账号，免 API Key 持久化对话"
		}
		apps = append(apps, det)
	}

	// 8. JD JoyCode / DevHelper Desktop & IntelliJ Plugin Gateway
	{
		appPath := probeDesktopAppBundles([]string{"JoyCode.app"}, []string{`Programs\JoyCode`, `JoyCode`})
		cfgFound := pathExistsAny(
			filepath.Join(home, ".joycode"),
			filepath.Join(home, ".joycoder"),
			filepath.Join(home, ".devhelper"),
		)
		var gwKey, gwBase, gwModel string
		for _, dir := range []string{filepath.Join(home, ".devhelper"), filepath.Join(home, ".joycode"), filepath.Join(home, ".joycoder")} {
			if entries, err := os.ReadDir(dir); err == nil {
				for _, e := range entries {
					if e.IsDir() || !strings.HasSuffix(strings.ToLower(e.Name()), ".json") {
						continue
					}
					if b, err := os.ReadFile(filepath.Join(dir, e.Name())); err == nil {
						var doc map[string]interface{}
						if json.Unmarshal(b, &doc) == nil {
							for k, v := range doc {
								sv, ok := v.(string)
								if !ok || strings.TrimSpace(sv) == "" {
									continue
								}
								kl := strings.ToLower(k)
								if gwBase == "" && (strings.HasPrefix(sv, "http://") || strings.HasPrefix(sv, "https://")) && (strings.Contains(kl, "url") || strings.Contains(kl, "base") || strings.Contains(kl, "endpoint")) {
									gwBase = strings.TrimRight(strings.TrimSpace(sv), "/")
								} else if gwKey == "" && (strings.Contains(kl, "apikey") || strings.Contains(kl, "token")) && len(sv) >= 4 {
									gwKey = strings.TrimSpace(sv)
								} else if gwModel == "" && strings.Contains(kl, "model") {
									gwModel = strings.TrimSpace(sv)
								}
							}
						}
					}
				}
			}
		}
		det := DesktopAppDetection{
			ID:               "joycode-devhelper",
			Name:             "京东 JoyCode / DevHelper 插件与网关",
			ProviderID:       "openai-compat",
			Kind:             "config-key",
			Installed:        appPath != "" || cfgFound != "",
			HasDesktopApp:    appPath != "",
			DesktopAppPath:   appPath,
			SourcePath:       pathExistsAny(cfgFound, appPath),
			Authenticated:    gwKey != "" && gwBase != "",
			CanDirectConnect: gwKey != "" && gwBase != "" || appPath != "",
			WebChatURL:       "https://joycode.jd.com/",
			importedKey:      gwKey,
			importedBaseURL:  gwBase,
			importedModel:    gwModel,
		}
		switch {
		case gwKey != "" && gwBase != "":
			det.AuthMode = "api-key"
			det.BridgeMode = "desktop-config-key"
			det.Detail = "✓ 已发现京东 DevHelper / JoyCode 网关配置，可一键同步并用于 AI 生成 Commit 信息"
		case appPath != "" || cfgFound != "":
			det.AuthMode = "embedded-login"
			det.BridgeMode = "desktop-app-handoff"
			det.Detail = "已检测到 JoyCode / DevHelper 目录，Commit 面板已原生兼容 DevHelper 中文提交模板"
		default:
			det.AuthMode = "not-found"
			det.BridgeMode = "not-found"
			det.Detail = "未检测到本机 JoyCode / DevHelper 配置；MASTERBRAIN 已内置兼容模板可直接生成 Commit 信息"
		}
		apps = append(apps, det)
	}

	return apps
}

func mapExternalProviderID(provider, baseURL, title string) string {
	hay := strings.ToLower(provider + " " + baseURL + " " + title)
	switch {
	case strings.Contains(hay, "anthropic") || strings.Contains(hay, "claude"):
		return "anthropic"
	case strings.Contains(hay, "gemini") || strings.Contains(hay, "generativelanguage"):
		return "gemini"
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

// LaunchDesktopApp opens an installed local AI desktop application (Claude.app / Codex.app / Antigravity.app / etc.),
// optionally targeting the current workspace directory for IDE-aware apps like Antigravity or Codex.
func (m *Manager) LaunchDesktopApp(appID, workspacePath string) (string, error) {
	apps := m.DiscoverDesktopApps()
	var target *DesktopAppDetection
	for i := range apps {
		if apps[i].ID == appID || apps[i].ProviderID == appID {
			if apps[i].DesktopAppPath != "" {
				target = &apps[i]
				break
			}
		}
	}
	if target == nil || target.DesktopAppPath == "" {
		return "", errors.New("未在本机检测到对应的桌面客户端应用，请使用右侧「免Key登录」或安装对应 Desktop/CLI")
	}
	if os.Getenv("MASTERBRAIN_E2E_CLEAN_BOOT") == "1" {
		return target.DesktopAppPath, nil
	}
	switch runtime.GOOS {
	case "darwin":
		args := []string{"-a", target.DesktopAppPath}
		if workspacePath != "" && (target.ProviderID == "antigravity" || target.ProviderID == "codex") {
			if st, err := os.Stat(workspacePath); err == nil && st.IsDir() {
				args = append(args, workspacePath)
			}
		}
		if err := exec.Command("open", args...).Start(); err != nil {
			return "", err
		}
	case "windows":
		cmd := exec.Command("cmd.exe", "/C", "start", "", target.DesktopAppPath)
		sysproc.HideWindow(cmd)
		if err := cmd.Start(); err != nil {
			return "", err
		}
	default:
		if err := exec.Command("xdg-open", target.DesktopAppPath).Start(); err != nil {
			return "", err
		}
	}
	return target.DesktopAppPath, nil
}

// SyncDesktopAuth automatically imports all discovered local CLI OAuth sessions, desktop-bundled CLIs,
// local desktop servers, and documented config keys into MASTERBRAIN's AI providers without requiring manual API key copy-paste.
func (m *Manager) SyncDesktopAuth() DesktopSyncResult {
	apps := m.DiscoverDesktopApps()
	syncedItems := []string{}
	changed := false

	m.mu.Lock()
	byID := map[string]*ProviderConfig{}
	for i := range m.providers {
		byID[m.providers[i].ID] = &m.providers[i]
	}

	syncKeyMirror := func(targetID, key, baseURL, label string) {
		if key == "" {
			return
		}
		if p2, ok := byID[targetID]; ok && strings.TrimSpace(p2.APIKey) == "" {
			p2.APIKey = key
			if baseURL != "" && (targetID == "openai-compat" || targetID == "anthropic") {
				p2.BaseURL = baseURL
			}
			p2.Detected = true
			p2.AuthSource = "desktop-config"
			syncedItems = append(syncedItems, label)
			changed = true
		}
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
				p.Command = app.importedCmd
			}
			p.AuthSource = "desktop-oauth"
			if app.BridgeMode == "desktop-bundled-cli" {
				p.AuthSource = "desktop-bundled"
			}
			if app.importedModel != "" {
				p.Model = app.importedModel
				p.PresetModels = dedupeKeepOrder([]string{app.importedModel}, p.PresetModels)
			}
			if app.importedKey != "" && strings.TrimSpace(p.APIKey) == "" {
				p.APIKey = app.importedKey
			}
			if app.ProviderID == "codex" {
				syncKeyMirror("openai-compat", app.importedKey, "", "OpenAI API (来自 ~/.codex/auth.json)")
			} else if app.ProviderID == "claude" {
				syncKeyMirror("anthropic", app.importedKey, app.importedBaseURL, "Anthropic API (来自 ~/.claude/settings.json)")
			} else if app.ProviderID == "antigravity" {
				syncKeyMirror("gemini", app.importedKey, "", "Gemini API (来自本机环境)")
			}
			syncedItems = append(syncedItems, app.Name+" (本机免 Key 直连)")
			changed = true
		case "api-key":
			if app.importedKey != "" {
				if strings.TrimSpace(p.APIKey) == "" {
					p.APIKey = app.importedKey
					if app.importedBaseURL != "" && (p.ID == "openai-compat" || p.ID == "anthropic" || p.ID == "claude") {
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
				if app.ProviderID == "claude" {
					syncKeyMirror("anthropic", app.importedKey, app.importedBaseURL, "Anthropic Claude API")
				} else if app.ProviderID == "codex" {
					syncKeyMirror("openai-compat", app.importedKey, "", "OpenAI API")
				} else if app.ProviderID == "antigravity" {
					syncKeyMirror("gemini", app.importedKey, "", "Google Gemini API")
				}
			}
		case "local-api":
			p.Detected = true
			p.AuthSource = "local"
			if len(app.Models) > 0 {
				p.PresetModels = dedupeKeepOrder(app.Models, p.PresetModels)
				if p.Model == "" || p.Model == "local-model" {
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

	summary := "已扫描本机桌面应用：支持直接唤起已安装客户端、或点击「免Key登录」在右侧栏持久化登录"
	if len(syncedItems) > 0 {
		summary = fmt.Sprintf("✓ 已自动同步 %d 项本机桌面/CLI 授权：%s", len(syncedItems), strings.Join(dedupeKeepOrder(syncedItems), " · "))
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
