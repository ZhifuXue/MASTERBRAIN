package ai

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

type ProviderConfig struct {
	ID              string   `json:"id"` // "claude", "codex", "antigravity", "deepseek", "doubao", "minimax", "qwen", "zhipu", "kimi", "ollama", "openai-compat"
	Name            string   `json:"name"`
	ShortName       string   `json:"shortName,omitempty"`
	Category        string   `json:"category,omitempty"` // "cli", "cloud", "local"
	Mode            string   `json:"mode"`               // "cli" or "http"
	Command         string   `json:"command,omitempty"`
	ArgsTemplate    []string `json:"argsTemplate,omitempty"` // uses "{{prompt}}" placeholder or stdin if omitted
	InteractiveCmd  string   `json:"interactiveCmd,omitempty"`
	UseStdin        bool     `json:"useStdin"`
	BaseURL         string   `json:"baseUrl,omitempty"`
	APIKey          string   `json:"apiKey,omitempty"`
	Model           string   `json:"model,omitempty"`
	PresetModels    []string `json:"presetModels,omitempty"`
	EnvVars         []string `json:"envVars,omitempty"`
	ConsoleURL      string   `json:"consoleUrl,omitempty"` // Official API Key / login console URL
	WebChatURL      string   `json:"webChatUrl,omitempty"` // Official web chat URL for direct login mode
	ModelHint       string   `json:"modelHint,omitempty"`  // Helpful placeholder (e.g. Volcengine ep-xxxx)
	RequiresKey     bool     `json:"requiresKey"`
	AuthSource      string   `json:"authSource,omitempty"` // "cli", "saved", "env", "local", "none"
	Detected        bool     `json:"detected"`
	DetectedPath    string   `json:"detectedPath,omitempty"`
	DetectedVersion string   `json:"detectedVersion,omitempty"`
}

type ContextAttachment struct {
	Kind    string `json:"kind"` // "file", "selection", "git-diff", "db-schema", "terminal"
	Title   string `json:"title"`
	Path    string `json:"path,omitempty"`
	Content string `json:"content"`
}

type ChatTurn struct {
	Role    string `json:"role"` // "user" or "assistant"
	Content string `json:"content"`
}

type PromptRequest struct {
	ProviderID  string              `json:"providerId"`
	Model       string              `json:"model,omitempty"` // Optional per-request model override
	Action      string              `json:"action"`          // "chat", "explain", "refactor", "bugs", "tests", "commit-msg", "code-review", "sql"
	Prompt      string              `json:"prompt"`
	Workspace   string              `json:"workspace"`
	Attachments []ContextAttachment `json:"attachments,omitempty"`
	History     []ChatTurn          `json:"history,omitempty"`
}

type TestResult struct {
	OK        bool     `json:"ok"`
	LatencyMs int64    `json:"latencyMs"`
	Message   string   `json:"message"`
	Models    []string `json:"models,omitempty"`
}

type Manager struct {
	mu         sync.RWMutex
	configPath string
	providers  []ProviderConfig
}

func NewManager(configDir string) *Manager {
	m := &Manager{
		configPath: filepath.Join(configDir, "ai-providers.json"),
	}
	m.loadOrInit()
	return m
}

func defaultProviders() []ProviderConfig {
	return []ProviderConfig{
		// ===== Desktop App / Local CLI Bridges (Codex / Claude / Antigravity — Zero-Key OAuth Ready) =====
		{
			ID:             "claude",
			Name:           "Claude Desktop / Claude Code",
			ShortName:      "Claude",
			Category:       "cli",
			Mode:           "cli",
			Command:        "claude",
			ArgsTemplate:   []string{"-p"},
			InteractiveCmd: "claude",
			UseStdin:       true,
			BaseURL:        "https://api.anthropic.com/v1",
			Model:          "claude-sonnet-4-6",
			PresetModels: []string{
				"claude-opus-4-6",
				"claude-sonnet-4-6",
				"claude-opus-4-5",
				"claude-sonnet-4-5",
				"claude-haiku-4-5",
				"claude-opus-4-1",
				"claude-sonnet-4-0",
				"claude-3-7-sonnet-latest",
				"claude-3-5-sonnet-latest",
				"claude-3-5-haiku-latest",
			},
			EnvVars:    []string{"ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"},
			ConsoleURL: "https://console.anthropic.com/settings/keys",
			WebChatURL: "https://claude.ai/",
			ModelHint:  "直连本机 Claude Desktop / Claude Code 登录态，也支持填入 Anthropic API Key 备用直连",
		},
		{
			ID:             "codex",
			Name:           "Codex Desktop / OpenAI Codex",
			ShortName:      "Codex",
			Category:       "cli",
			Mode:           "cli",
			Command:        "codex",
			ArgsTemplate:   []string{"exec", "--skip-git-repo-check", "-"},
			InteractiveCmd: "codex",
			UseStdin:       true,
			BaseURL:        "https://api.openai.com/v1",
			Model:          "gpt-5.3-codex",
			PresetModels: []string{
				"gpt-5.4",
				"gpt-5.3-codex",
				"gpt-5.2-codex",
				"gpt-5.1-codex",
				"gpt-5.1-codex-mini",
				"gpt-5-codex",
				"gpt-5",
				"gpt-5-mini",
				"o4-mini",
				"o3",
				"o3-pro",
				"gpt-4.1",
				"gpt-4.1-mini",
				"codex-mini-latest",
			},
			EnvVars:    []string{"OPENAI_API_KEY"},
			ConsoleURL: "https://platform.openai.com/api-keys",
			WebChatURL: "https://chatgpt.com/",
			ModelHint:  "自动发现 Codex.app 内置引擎与 ~/.codex/auth.json 免 Key 登录态，并支持 OpenAI API Key 备用",
		},
		{
			ID:             "antigravity",
			Name:           "Antigravity Desktop / CLI (agy)",
			ShortName:      "Antigravity",
			Category:       "cli",
			Mode:           "cli",
			Command:        "agy",
			ArgsTemplate:   []string{"chat", "{{prompt}}"},
			InteractiveCmd: "agy",
			UseStdin:       false,
			BaseURL:        "https://generativelanguage.googleapis.com/v1beta/openai",
			Model:          "gemini-2.5-pro",
			PresetModels: []string{
				"gemini-3-pro-preview",
				"gemini-3-flash-preview",
				"gemini-2.5-pro",
				"gemini-2.5-flash",
				"gemini-2.5-flash-lite",
				"claude-opus-4-6",
				"claude-sonnet-4-6",
				"gpt-5.3-codex",
				"default",
			},
			EnvVars:    []string{"GEMINI_API_KEY", "GOOGLE_API_KEY"},
			ConsoleURL: "https://aistudio.google.com/apikey",
			WebChatURL: "https://gemini.google.com/",
			ModelHint:  "自动发现 Antigravity.app 内置 agy / Gemini CLI 与 OAuth 登录态，支持 Gemini API Key 备用",
		},
		// ===== Out-of-the-Box Chinese & Global Cloud LLMs =====
		{
			ID:        "deepseek",
			Name:      "DeepSeek (深度求索)",
			ShortName: "DeepSeek",
			Category:  "cloud",
			Mode:      "http",
			BaseURL:   "https://api.deepseek.com/v1",
			Model:     "deepseek-chat",
			PresetModels: []string{
				"deepseek-chat",
				"deepseek-reasoner",
				"deepseek-v3.2",
				"deepseek-r1",
				"deepseek-coder",
			},
			EnvVars:     []string{"DEEPSEEK_API_KEY"},
			ConsoleURL:  "https://platform.deepseek.com/api_keys",
			WebChatURL:  "https://chat.deepseek.com/",
			ModelHint:   "deepseek-chat (V3.2) / deepseek-reasoner (R1)",
			RequiresKey: true,
		},
		{
			ID:        "doubao",
			Name:      "豆包 Doubao (火山方舟 Ark)",
			ShortName: "豆包",
			Category:  "cloud",
			Mode:      "http",
			BaseURL:   "https://ark.cn-beijing.volces.com/api/v3",
			Model:     "doubao-seed-1-6-250615",
			PresetModels: []string{
				"doubao-seed-1-6-250615",
				"doubao-seed-1-6-thinking-250615",
				"doubao-seed-1-6-flash-250615",
				"doubao-1-5-pro-256k-250115",
				"doubao-1-5-pro-32k-250115",
				"doubao-1-5-thinking-pro-250415",
				"doubao-1-5-lite-32k-250115",
				"deepseek-r1-250528",
				"deepseek-v3-250324",
			},
			EnvVars:     []string{"ARK_API_KEY", "DOUBAO_API_KEY", "VOLC_API_KEY"},
			ConsoleURL:  "https://console.volcengine.com/ark",
			WebChatURL:  "https://www.doubao.com/chat/",
			ModelHint:   "支持实时拉取模型列表或填写接入点 ID (ep-...)",
			RequiresKey: true,
		},
		{
			ID:        "minimax",
			Name:      "MiniMax (海螺 AI / 稀宇)",
			ShortName: "MiniMax",
			Category:  "cloud",
			Mode:      "http",
			BaseURL:   "https://api.minimax.chat/v1",
			Model:     "MiniMax-M2.5",
			PresetModels: []string{
				"MiniMax-M2.5",
				"MiniMax-M2.1",
				"MiniMax-M2",
				"MiniMax-M1",
				"MiniMax-Text-01",
				"abab6.5s-chat",
				"abab6.5g-chat",
				"MiniMax-VL-01",
			},
			EnvVars:     []string{"MINIMAX_API_KEY"},
			ConsoleURL:  "https://platform.minimaxi.com/",
			WebChatURL:  "https://hailuoai.com/",
			ModelHint:   "MiniMax-M2.5 / MiniMax-M2.1 / MiniMax-M1",
			RequiresKey: true,
		},
		{
			ID:        "qwen",
			Name:      "通义千问 Qwen (阿里云百炼)",
			ShortName: "通义千问",
			Category:  "cloud",
			Mode:      "http",
			BaseURL:   "https://dashscope.aliyuncs.com/compatible-mode/v1",
			Model:     "qwen3-coder-plus",
			PresetModels: []string{
				"qwen3-coder-plus",
				"qwen3-coder-480b-a35b-instruct",
				"qwen3-max",
				"qwen3-235b-a22b",
				"qwen3-32b",
				"qwen-coder-plus",
				"qwen-coder-plus-latest",
				"qwen-max",
				"qwen-max-latest",
				"qwen-plus",
				"qwen-turbo",
				"qwen2.5-coder-32b-instruct",
				"qwq-plus",
				"qwq-32b",
			},
			EnvVars:     []string{"DASHSCOPE_API_KEY", "QWEN_API_KEY"},
			ConsoleURL:  "https://bailian.console.aliyun.com/",
			WebChatURL:  "https://www.tongyi.com/",
			ModelHint:   "qwen3-coder-plus / qwen3-max / qwen-max",
			RequiresKey: true,
		},
		{
			ID:        "zhipu",
			Name:      "智谱清言 GLM (BigModel)",
			ShortName: "智谱 GLM",
			Category:  "cloud",
			Mode:      "http",
			BaseURL:   "https://open.bigmodel.cn/api/paas/v4",
			Model:     "glm-4.6",
			PresetModels: []string{
				"glm-4.6",
				"glm-4.5",
				"glm-4.5-air",
				"glm-4.5-flash",
				"glm-4-plus",
				"glm-4-air-250414",
				"glm-4-flash-250414",
				"glm-z1-air",
				"glm-z1-flash",
				"codegeex-4",
				"glm-4-long",
			},
			EnvVars:     []string{"ZHIPU_API_KEY", "BIGMODEL_API_KEY"},
			ConsoleURL:  "https://open.bigmodel.cn/",
			WebChatURL:  "https://chatglm.cn/",
			ModelHint:   "glm-4.6 / glm-4.5 / codegeex-4",
			RequiresKey: true,
		},
		{
			ID:        "kimi",
			Name:      "Kimi (月之暗面 Moonshot)",
			ShortName: "Kimi",
			Category:  "cloud",
			Mode:      "http",
			BaseURL:   "https://api.moonshot.cn/v1",
			Model:     "kimi-k2-0905-preview",
			PresetModels: []string{
				"kimi-k2-0905-preview",
				"kimi-k2-thinking",
				"kimi-k2-turbo-preview",
				"kimi-k2-0711-preview",
				"kimi-latest",
				"kimi-thinking-preview",
				"moonshot-v1-128k",
				"moonshot-v1-32k",
				"moonshot-v1-8k",
			},
			EnvVars:     []string{"MOONSHOT_API_KEY", "KIMI_API_KEY"},
			ConsoleURL:  "https://platform.moonshot.cn/console/api-keys",
			WebChatURL:  "https://www.kimi.com/",
			ModelHint:   "kimi-k2-0905-preview / kimi-k2-thinking / moonshot-v1-128k",
			RequiresKey: true,
		},
		{
			ID:        "anthropic",
			Name:      "Anthropic Claude API (官方直连)",
			ShortName: "Claude API",
			Category:  "cloud",
			Mode:      "http",
			BaseURL:   "https://api.anthropic.com/v1",
			Model:     "claude-sonnet-4-6",
			PresetModels: []string{
				"claude-opus-4-6",
				"claude-sonnet-4-6",
				"claude-opus-4-5",
				"claude-sonnet-4-5",
				"claude-haiku-4-5",
				"claude-opus-4-1",
				"claude-sonnet-4-0",
				"claude-3-7-sonnet-latest",
				"claude-3-5-sonnet-latest",
				"claude-3-5-haiku-latest",
			},
			EnvVars:     []string{"ANTHROPIC_API_KEY"},
			ConsoleURL:  "https://console.anthropic.com/settings/keys",
			WebChatURL:  "https://claude.ai/",
			ModelHint:   "原生支持 Anthropic /v1/messages 与 /v1/models 实时拉取",
			RequiresKey: true,
		},
		{
			ID:        "gemini",
			Name:      "Google Gemini API (官方直连)",
			ShortName: "Gemini API",
			Category:  "cloud",
			Mode:      "http",
			BaseURL:   "https://generativelanguage.googleapis.com/v1beta/openai",
			Model:     "gemini-2.5-pro",
			PresetModels: []string{
				"gemini-3-pro-preview",
				"gemini-3-flash-preview",
				"gemini-2.5-pro",
				"gemini-2.5-flash",
				"gemini-2.5-flash-lite",
				"gemini-2.0-flash",
				"gemini-2.0-flash-thinking-exp",
			},
			EnvVars:     []string{"GEMINI_API_KEY", "GOOGLE_API_KEY"},
			ConsoleURL:  "https://aistudio.google.com/apikey",
			WebChatURL:  "https://gemini.google.com/",
			ModelHint:   "支持实时拉取 Gemini 全系列模型",
			RequiresKey: true,
		},
		{
			ID:        "siliconflow",
			Name:      "硅基流动 SiliconFlow (多模型聚合)",
			ShortName: "硅基流动",
			Category:  "cloud",
			Mode:      "http",
			BaseURL:   "https://api.siliconflow.cn/v1",
			Model:     "deepseek-ai/DeepSeek-V3.2",
			PresetModels: []string{
				"deepseek-ai/DeepSeek-V3.2",
				"deepseek-ai/DeepSeek-V3",
				"deepseek-ai/DeepSeek-R1",
				"Qwen/Qwen3-Coder-480B-A35B-Instruct",
				"Qwen/Qwen3-235B-A22B",
				"Qwen/Qwen3-32B",
				"Qwen/Qwen2.5-Coder-32B-Instruct",
				"zai-org/GLM-4.5",
				"moonshotai/Kimi-K2-Instruct",
				"Pro/deepseek-ai/DeepSeek-V3",
			},
			EnvVars:     []string{"SILICONFLOW_API_KEY"},
			ConsoleURL:  "https://cloud.siliconflow.cn/account/ak",
			WebChatURL:  "https://cloud.siliconflow.cn/",
			ModelHint:   "支持一键实时拉取 SiliconFlow 全量模型库",
			RequiresKey: true,
		},
		{
			ID:        "openrouter",
			Name:      "OpenRouter (Claude / GPT-5 / Gemini 聚合)",
			ShortName: "OpenRouter",
			Category:  "cloud",
			Mode:      "http",
			BaseURL:   "https://openrouter.ai/api/v1",
			Model:     "anthropic/claude-sonnet-4.6",
			PresetModels: []string{
				"anthropic/claude-opus-4.6",
				"anthropic/claude-sonnet-4.6",
				"anthropic/claude-sonnet-4.5",
				"openai/gpt-5.3-codex",
				"openai/gpt-5",
				"openai/o3",
				"openai/o4-mini",
				"openai/gpt-4.1",
				"google/gemini-2.5-pro",
				"google/gemini-2.5-flash",
				"deepseek/deepseek-chat-v3-0324",
				"deepseek/deepseek-r1",
				"qwen/qwen3-coder",
			},
			EnvVars:     []string{"OPENROUTER_API_KEY"},
			ConsoleURL:  "https://openrouter.ai/settings/keys",
			WebChatURL:  "https://openrouter.ai/chat",
			ModelHint:   "免 Key 即可实时拉取 250+ 全球最新模型列表",
			RequiresKey: true,
		},
		{
			ID:        "openai-compat",
			Name:      "OpenAI / 自定义兼容 API",
			ShortName: "OpenAI/自定义",
			Category:  "cloud",
			Mode:      "http",
			BaseURL:   "https://api.openai.com/v1",
			Model:     "gpt-5.3-codex",
			PresetModels: []string{
				"gpt-5.4",
				"gpt-5.3-codex",
				"gpt-5.2-codex",
				"gpt-5.1-codex",
				"gpt-5.1-codex-mini",
				"gpt-5",
				"gpt-5-mini",
				"gpt-5-nano",
				"o4-mini",
				"o3",
				"o3-pro",
				"gpt-4.1",
				"gpt-4.1-mini",
				"gpt-4o",
				"codex-mini-latest",
			},
			EnvVars:     []string{"OPENAI_API_KEY"},
			ConsoleURL:  "https://platform.openai.com/api-keys",
			WebChatURL:  "https://chatgpt.com/",
			ModelHint:   "支持 OpenAI 与任意兼容代理并实时拉取 /models",
			RequiresKey: false,
		},
		// ===== Local Desktop Model Servers (Zero-Key) =====
		{
			ID:        "ollama",
			Name:      "Ollama 本地模型 (免 Key)",
			ShortName: "Ollama",
			Category:  "local",
			Mode:      "http",
			BaseURL:   "http://127.0.0.1:11434/v1",
			Model:     "qwen3-coder",
			PresetModels: []string{
				"qwen3-coder",
				"qwen2.5-coder:32b",
				"qwen2.5-coder:14b",
				"qwen2.5-coder",
				"deepseek-r1:14b",
				"deepseek-r1:8b",
				"llama3.3",
				"gemma3:27b",
			},
			ConsoleURL:  "https://ollama.com/library",
			WebChatURL:  "https://ollama.com/",
			ModelHint:   "实时探测本机 11434 端口已安装的 Ollama 模型",
			RequiresKey: false,
		},
		{
			ID:        "lmstudio",
			Name:      "LM Studio 本地服务 (免 Key)",
			ShortName: "LM Studio",
			Category:  "local",
			Mode:      "http",
			BaseURL:   "http://127.0.0.1:1234/v1",
			Model:     "local-model",
			PresetModels: []string{
				"local-model",
			},
			ConsoleURL:  "https://lmstudio.ai/",
			WebChatURL:  "https://lmstudio.ai/",
			ModelHint:   "启动 LM Studio Local Server (1234 端口) 自动拉取本机已加载模型",
			RequiresKey: false,
		},
	}
}

func (m *Manager) loadOrInit() {
	defaults := defaultProviders()
	defByID := map[string]ProviderConfig{}
	for _, d := range defaults {
		defByID[d.ID] = d
	}
	data, err := os.ReadFile(m.configPath)
	if err != nil {
		m.providers = defaults
		m.refreshDetections()
		return
	}
	var saved []ProviderConfig
	if err := json.Unmarshal(data, &saved); err != nil || len(saved) == 0 {
		m.providers = defaults
	} else {
		// Merge metadata from defaults into saved entries, and append newly introduced defaults
		have := map[string]bool{}
		for i := range saved {
			have[saved[i].ID] = true
			if d, ok := defByID[saved[i].ID]; ok {
				if saved[i].ShortName == "" {
					saved[i].ShortName = d.ShortName
				}
				if saved[i].Category == "" {
					saved[i].Category = d.Category
				}
				// Merge newly introduced preset models while keeping user's custom/pulled models
				seenModels := map[string]bool{}
				var mergedModels []string
				for _, pm := range append(d.PresetModels, saved[i].PresetModels...) {
					if pm != "" && !seenModels[pm] {
						seenModels[pm] = true
						mergedModels = append(mergedModels, pm)
					}
				}
				saved[i].PresetModels = mergedModels
				if len(saved[i].EnvVars) == 0 {
					saved[i].EnvVars = d.EnvVars
				}
				// Always keep official ConsoleURL & WebChatURL up to date for built-in providers
				if d.ConsoleURL != "" {
					saved[i].ConsoleURL = d.ConsoleURL
				}
				if d.WebChatURL != "" {
					saved[i].WebChatURL = d.WebChatURL
				}
				if saved[i].ModelHint == "" {
					saved[i].ModelHint = d.ModelHint
				}
				if saved[i].BaseURL == "" && d.BaseURL != "" {
					saved[i].BaseURL = d.BaseURL
				}
				// Upgrade legacy codex CLI args template to stdin + --skip-git-repo-check
				if saved[i].ID == "codex" && saved[i].Mode == "cli" {
					if len(saved[i].ArgsTemplate) == 2 && saved[i].ArgsTemplate[0] == "exec" && saved[i].ArgsTemplate[1] == "{{prompt}}" {
						saved[i].ArgsTemplate = d.ArgsTemplate
						saved[i].UseStdin = true
					}
				}
				if d.ID == "claude" || d.ID == "codex" || d.ID == "antigravity" {
					saved[i].Name = d.Name
					saved[i].ShortName = d.ShortName
				}
				saved[i].RequiresKey = d.RequiresKey
			}
		}
		for _, d := range defaults {
			if !have[d.ID] {
				saved = append(saved, d)
			}
		}
		m.providers = saved
	}
	m.refreshDetections()
}

func (m *Manager) save() {
	b, err := json.MarshalIndent(m.providers, "", "  ")
	if err == nil {
		_ = os.WriteFile(m.configPath, b, 0600)
	}
}

func resolveEnvAPIKey(envVars []string) (string, string) {
	for _, k := range envVars {
		if v := strings.TrimSpace(os.Getenv(k)); v != "" {
			return v, k
		}
	}
	return "", ""
}

func (p *ProviderConfig) effectiveAPIKey() string {
	if k := strings.TrimSpace(p.APIKey); k != "" {
		return k
	}
	k, _ := resolveEnvAPIKey(p.EnvVars)
	return k
}

// findNewestSubdirBinary locates versioned desktop-bundled CLIs like:
// ~/Library/Application Support/Claude/claude-code/<version>/claude
func findNewestSubdirBinary(parentDir, binName string) string {
	entries, err := os.ReadDir(parentDir)
	if err != nil || len(entries) == 0 {
		return ""
	}
	for i := len(entries) - 1; i >= 0; i-- {
		if !entries[i].IsDir() {
			continue
		}
		for _, sub := range []string{
			filepath.Join(parentDir, entries[i].Name(), binName),
			filepath.Join(parentDir, entries[i].Name(), "bin", binName),
		} {
			if st, err := os.Stat(sub); err == nil && !st.IsDir() {
				return sub
			}
		}
	}
	return ""
}

func findCLIPath(cmdName string) string {
	cmdName = strings.TrimSpace(cmdName)
	if cmdName == "" {
		return ""
	}
	if filepath.IsAbs(cmdName) {
		if st, err := os.Stat(cmdName); err == nil && !st.IsDir() {
			return cmdName
		}
	}
	if p, err := exec.LookPath(cmdName); err == nil {
		return p
	}
	home, _ := os.UserHomeDir()
	var directCandidates []string
	var dirs []string

	if runtime.GOOS == "windows" {
		appData := os.Getenv("APPDATA")
		localApp := os.Getenv("LOCALAPPDATA")
		switch cmdName {
		case "codex":
			directCandidates = append(directCandidates,
				filepath.Join(localApp, "Programs", "Codex", "resources", "codex.exe"),
				filepath.Join(localApp, "Codex", "resources", "codex.exe"),
			)
		case "claude":
			directCandidates = append(directCandidates,
				filepath.Join(home, ".claude", "local", "claude.exe"),
				filepath.Join(localApp, "AnthropicClaude", "claude.exe"),
			)
		case "agy", "antigravity":
			directCandidates = append(directCandidates,
				filepath.Join(localApp, "Programs", "Antigravity", "resources", "app", "bin", cmdName+".cmd"),
				filepath.Join(localApp, "Programs", "Antigravity", "resources", "app", "bin", cmdName+".exe"),
				filepath.Join(home, ".antigravity", "bin", cmdName+".exe"),
			)
		}
		dirs = []string{
			filepath.Join(appData, "npm"),
			filepath.Join(localApp, "pnpm"),
			filepath.Join(localApp, "Programs"),
			filepath.Join(home, ".local", "bin"),
			filepath.Join(home, ".volta", "bin"),
			filepath.Join(home, ".bun", "bin"),
			filepath.Join(home, ".cargo", "bin"),
		}
	} else {
		// Desktop-bundled CLI binaries on macOS/Linux (e.g. Codex.app, Claude.app, Antigravity.app!)
		switch cmdName {
		case "codex":
			directCandidates = append(directCandidates,
				"/Applications/Codex.app/Contents/Resources/codex",
				filepath.Join(home, "Applications", "Codex.app", "Contents", "Resources", "codex"),
				filepath.Join(home, "Library", "Application Support", "Codex", "bin", "codex"),
			)
		case "claude":
			directCandidates = append(directCandidates,
				filepath.Join(home, ".claude", "local", "claude"),
				filepath.Join(home, ".claude", "local", "node_modules", ".bin", "claude"),
				"/Applications/Claude.app/Contents/Resources/claude",
				filepath.Join(home, "Applications", "Claude.app", "Contents", "Resources", "claude"),
			)
			if nested := findNewestSubdirBinary(filepath.Join(home, "Library", "Application Support", "Claude", "claude-code"), "claude"); nested != "" {
				directCandidates = append(directCandidates, nested)
			}
			if nested := findNewestSubdirBinary(filepath.Join(home, ".local", "share", "claude", "versions"), "claude"); nested != "" {
				directCandidates = append(directCandidates, nested)
			}
		case "agy", "antigravity":
			directCandidates = append(directCandidates,
				filepath.Join("/Applications/Antigravity.app/Contents/Resources/app/bin", cmdName),
				filepath.Join(home, "Applications", "Antigravity.app", "Contents", "Resources", "app", "bin", cmdName),
				filepath.Join(home, ".antigravity", "bin", cmdName),
				filepath.Join("/opt/antigravity/bin", cmdName),
			)
		}

		for _, c := range directCandidates {
			if st, err := os.Stat(c); err == nil && !st.IsDir() {
				return c
			}
		}

		dirs = []string{
			"/opt/homebrew/bin",
			"/opt/homebrew/sbin",
			"/usr/local/bin",
			filepath.Join(home, ".local", "bin"),
			filepath.Join(home, ".claude", "local"),
			filepath.Join(home, ".npm-global", "bin"),
			filepath.Join(home, "Library", "pnpm"),
			filepath.Join(home, ".local", "share", "pnpm"),
			filepath.Join(home, ".yarn", "bin"),
			filepath.Join(home, ".nvm", "current", "bin"),
			filepath.Join(home, ".volta", "bin"),
			filepath.Join(home, ".asdf", "shims"),
			filepath.Join(home, ".local", "share", "mise", "shims"),
			filepath.Join(home, ".bun", "bin"),
			filepath.Join(home, ".cargo", "bin"),
			filepath.Join(home, ".antigravity", "bin"),
			"/opt/antigravity/bin",
			"/Applications/Antigravity.app/Contents/Resources/app/bin",
			filepath.Join(home, "Applications", "Antigravity.app", "Contents", "Resources", "app", "bin"),
			"/Applications/Codex.app/Contents/Resources",
			filepath.Join(home, "Applications", "Codex.app", "Contents", "Resources"),
			"/Applications/Cursor.app/Contents/Resources/app/bin",
		}
		// Scan ALL nvm & fnm node versions newest-first (user may have installed claude/codex/gemini under any node version!)
		if nvmVers, err := os.ReadDir(filepath.Join(home, ".nvm", "versions", "node")); err == nil {
			for i := len(nvmVers) - 1; i >= 0; i-- {
				if nvmVers[i].IsDir() {
					dirs = append(dirs, filepath.Join(home, ".nvm", "versions", "node", nvmVers[i].Name(), "bin"))
				}
			}
		}
		for _, fnmBase := range []string{
			filepath.Join(home, "Library", "Application Support", "fnm", "node-versions"),
			filepath.Join(home, ".local", "share", "fnm", "node-versions"),
			filepath.Join(home, ".fnm", "node-versions"),
		} {
			if fnmVers, err := os.ReadDir(fnmBase); err == nil {
				for i := len(fnmVers) - 1; i >= 0; i-- {
					if fnmVers[i].IsDir() {
						dirs = append(dirs, filepath.Join(fnmBase, fnmVers[i].Name(), "installation", "bin"))
					}
				}
			}
		}
	}

	for _, c := range directCandidates {
		if st, err := os.Stat(c); err == nil && !st.IsDir() {
			return c
		}
	}

	exts := []string{""}
	if runtime.GOOS == "windows" {
		exts = []string{".exe", ".cmd", ".bat", ".ps1", ""}
	}
	for _, d := range dirs {
		for _, ext := range exts {
			cand := filepath.Join(d, cmdName+ext)
			if st, err := os.Stat(cand); err == nil && !st.IsDir() {
				return cand
			}
		}
	}
	return ""
}

func probeVersion(bin string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, bin, "--version").CombinedOutput()
	if err != nil {
		return ""
	}
	line := strings.Split(strings.TrimSpace(string(out)), "\n")[0]
	if len(line) > 80 {
		line = line[:80]
	}
	return line
}

func probeOllamaModels(baseURL string) ([]string, bool) {
	root := strings.TrimRight(baseURL, "/")
	root = strings.TrimSuffix(root, "/v1")
	if root == "" {
		return nil, false
	}
	client := &http.Client{Timeout: 600 * time.Millisecond}
	resp, err := client.Get(root + "/api/tags")
	if err != nil {
		return nil, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, false
	}
	var tags struct {
		Models []struct {
			Name string `json:"name"`
		} `json:"models"`
	}
	if json.NewDecoder(resp.Body).Decode(&tags) != nil {
		return nil, true
	}
	var names []string
	for _, m := range tags.Models {
		if m.Name != "" {
			names = append(names, m.Name)
		}
	}
	return names, true
}

func (m *Manager) refreshDetections() {
	home, _ := os.UserHomeDir()
	for i := range m.providers {
		p := &m.providers[i]
		if p.Mode == "cli" {
			found := findCLIPath(p.Command)
			if found == "" && p.ID == "antigravity" {
				found = findCLIPath("antigravity")
				if found == "" {
					found = findCLIPath("agy")
				}
				if found == "" {
					found = findCLIPath("gemini")
				}
			}
			p.DetectedPath = found
			if found != "" {
				p.Detected = true
				p.AuthSource = "cli"
				if strings.Contains(found, ".app/") {
					p.AuthSource = "desktop-bundled"
				}
				if p.ID == "codex" && pathExistsAny(filepath.Join(home, ".codex", "auth.json")) != "" {
					p.AuthSource = "desktop-oauth"
				} else if p.ID == "claude" && pathExistsAny(filepath.Join(home, ".claude", ".credentials.json"), filepath.Join(home, ".claude.json")) != "" {
					p.AuthSource = "desktop-oauth"
				} else if p.ID == "antigravity" && pathExistsAny(filepath.Join(home, ".gemini", "oauth_creds.json"), filepath.Join(home, ".antigravity", "auth.json")) != "" {
					p.AuthSource = "desktop-oauth"
				}
				p.DetectedVersion = probeVersion(found)
			} else if p.effectiveAPIKey() != "" && p.BaseURL != "" {
				// Seamless HTTP API fallback if user configured/synced an API Key for Claude / Codex / Antigravity!
				p.Detected = true
				p.AuthSource = "api-fallback"
			} else {
				p.Detected = false
				p.AuthSource = "none"
			}
			continue
		}

		// HTTP providers: detect saved API key, system env var, or live local Ollama / LM Studio server
		if p.ID == "ollama" {
			if models, ok := probeOllamaModels(p.BaseURL); ok {
				p.Detected = true
				p.AuthSource = "local"
				if len(models) > 0 {
					p.PresetModels = models
					if p.Model == "" {
						p.Model = models[0]
					}
				}
			} else {
				p.Detected = false
				p.AuthSource = "none"
			}
			continue
		}
		if p.ID == "lmstudio" {
			if models, ok := probeOpenAICompatLocal(p.BaseURL); ok {
				p.Detected = true
				p.AuthSource = "local"
				if len(models) > 0 {
					p.PresetModels = models
					if p.Model == "" || p.Model == "local-model" {
						p.Model = models[0]
					}
				}
			} else {
				p.Detected = false
				p.AuthSource = "none"
			}
			continue
		}

		if strings.TrimSpace(p.APIKey) != "" {
			p.Detected = p.BaseURL != ""
			if p.AuthSource != "desktop-config" {
				p.AuthSource = "saved"
			}
		} else if _, envName := resolveEnvAPIKey(p.EnvVars); envName != "" {
			p.Detected = p.BaseURL != ""
			p.AuthSource = "env:" + envName
		} else if !p.RequiresKey && p.BaseURL != "" {
			p.Detected = true
			p.AuthSource = "local"
		} else {
			p.Detected = false
			p.AuthSource = "none"
		}
	}
}

func (m *Manager) ListProviders(rescan bool) []ProviderConfig {
	m.mu.Lock()
	defer m.mu.Unlock()
	if rescan {
		m.refreshDetections()
	}
	out := make([]ProviderConfig, len(m.providers))
	copy(out, m.providers)
	return out
}

func (m *Manager) UpdateProvider(cfg ProviderConfig) ([]ProviderConfig, error) {
	if cfg.ID == "" {
		return nil, errors.New("provider id is required")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	found := false
	for i := range m.providers {
		if m.providers[i].ID == cfg.ID {
			prev := m.providers[i]
			// Preserve default metadata if caller only sent partial fields (e.g. apiKey/model/baseUrl)
			if cfg.Name == "" {
				cfg.Name = prev.Name
			}
			if cfg.ShortName == "" {
				cfg.ShortName = prev.ShortName
			}
			if cfg.Category == "" {
				cfg.Category = prev.Category
			}
			if cfg.Mode == "" {
				cfg.Mode = prev.Mode
			}
			if len(cfg.PresetModels) == 0 {
				cfg.PresetModels = prev.PresetModels
			}
			if len(cfg.EnvVars) == 0 {
				cfg.EnvVars = prev.EnvVars
			}
			if cfg.ConsoleURL == "" {
				cfg.ConsoleURL = prev.ConsoleURL
			}
			if cfg.WebChatURL == "" {
				cfg.WebChatURL = prev.WebChatURL
			}
			if cfg.ModelHint == "" {
				cfg.ModelHint = prev.ModelHint
			}
			cfg.RequiresKey = prev.RequiresKey
			m.providers[i] = cfg
			found = true
			break
		}
	}
	if !found {
		m.providers = append(m.providers, cfg)
	}
	m.refreshDetections()
	m.save()
	out := make([]ProviderConfig, len(m.providers))
	copy(out, m.providers)
	return out, nil
}

// TestProvider verifies live API connectivity (and fetches available models when supported).
func (m *Manager) TestProvider(ctx context.Context, cfg ProviderConfig) TestResult {
	start := time.Now()

	// Merge saved key/baseUrl/model/envVars if caller passed partial config
	if cfg.ID != "" {
		m.mu.RLock()
		for _, p := range m.providers {
			if p.ID == cfg.ID {
				if cfg.Mode == "" {
					cfg.Mode = p.Mode
				}
				if cfg.Command == "" {
					cfg.Command = p.Command
				}
				if cfg.BaseURL == "" {
					cfg.BaseURL = p.BaseURL
				}
				if cfg.Model == "" {
					cfg.Model = p.Model
				}
				if len(cfg.EnvVars) == 0 {
					cfg.EnvVars = p.EnvVars
				}
				if strings.TrimSpace(cfg.APIKey) == "" {
					cfg.APIKey = p.effectiveAPIKey()
				}
				break
			}
		}
		m.mu.RUnlock()
	}

	if cfg.Mode == "cli" {
		bin := findCLIPath(cfg.Command)
		if bin == "" && cfg.ID == "antigravity" {
			if b := findCLIPath("antigravity"); b != "" {
				bin = b
			} else if b := findCLIPath("gemini"); b != "" {
				bin = b
			}
		}
		if bin != "" {
			return TestResult{OK: true, LatencyMs: time.Since(start).Milliseconds(), Message: "已连接本机 CLI: " + bin}
		}
		// Seamless API-key HTTP fallback when desktop/CLI binary isn't installed yet
		if cfg.effectiveAPIKey() == "" || strings.TrimSpace(cfg.BaseURL) == "" {
			return TestResult{
				OK:        false,
				LatencyMs: time.Since(start).Milliseconds(),
				Message:   fmt.Sprintf("未检测到本机 `%s` CLI：请安装对应 Desktop/CLI，或使用上方「同步桌面登录 / 备用 API Key / 免Key登录」", cfg.Command),
			}
		}
	}

	if strings.TrimSpace(cfg.BaseURL) == "" {
		return TestResult{OK: false, LatencyMs: time.Since(start).Milliseconds(), Message: "Base URL 不能为空"}
	}
	apiKey := cfg.effectiveAPIKey()
	if cfg.RequiresKey && apiKey == "" {
		return TestResult{OK: false, LatencyMs: time.Since(start).Milliseconds(), Message: "请先填写 API Key（或配置对应环境变量）"}
	}

	isAnthropic := isAnthropicProvider(&cfg)
	tCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	client := &http.Client{Timeout: 12 * time.Second}
	base := strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")

	setAuthHeaders := func(r *http.Request) {
		if apiKey == "" {
			return
		}
		if isAnthropic {
			r.Header.Set("x-api-key", apiKey)
			r.Header.Set("anthropic-version", "2023-06-01")
		} else {
			r.Header.Set("Authorization", "Bearer "+apiKey)
		}
	}

	// 1. Try GET /models first (fast, zero-cost on Anthropic, OpenAI, Gemini, DeepSeek, Qwen, Kimi, Zhipu, Ollama, LM Studio)
	req, err := http.NewRequestWithContext(tCtx, http.MethodGet, base+"/models", nil)
	if err == nil {
		setAuthHeaders(req)
		if resp, err := client.Do(req); err == nil {
			defer resp.Body.Close()
			if resp.StatusCode == 200 {
				var list struct {
					Data []struct {
						ID string `json:"id"`
					} `json:"data"`
				}
				_ = json.NewDecoder(io.LimitReader(resp.Body, 512*1024)).Decode(&list)
				var models []string
				for _, d := range list.Data {
					if d.ID != "" {
						models = append(models, d.ID)
					}
					if len(models) >= 40 {
						break
					}
				}
				prefix := "连接成功"
				if cfg.Mode == "cli" {
					prefix = "API 直连降级模式就绪"
				}
				msg := fmt.Sprintf("%s (%dms)", prefix, time.Since(start).Milliseconds())
				if len(models) > 0 {
					msg = fmt.Sprintf("%s · 发现 %d 个可用模型 (%dms)", prefix, len(models), time.Since(start).Milliseconds())
				}
				return TestResult{OK: true, LatencyMs: time.Since(start).Milliseconds(), Message: msg, Models: models}
			}
			if resp.StatusCode == 401 || resp.StatusCode == 403 {
				b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
				return TestResult{OK: false, LatencyMs: time.Since(start).Milliseconds(), Message: fmt.Sprintf("鉴权失败 (HTTP %d): %s", resp.StatusCode, strings.TrimSpace(string(b)))}
			}
		}
	}

	// 2. Fallback: minimal 1-token probe (Anthropic /messages or OpenAI /chat/completions)
	endpoint := base + "/chat/completions"
	payload := map[string]interface{}{
		"model":      cfg.Model,
		"max_tokens": 1,
		"stream":     false,
		"messages": []map[string]string{
			{"role": "user", "content": "hi"},
		},
	}
	if isAnthropic {
		endpoint = base + "/messages"
		delete(payload, "stream")
	}
	bodyBytes, _ := json.Marshal(payload)
	req2, err := http.NewRequestWithContext(tCtx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return TestResult{OK: false, LatencyMs: time.Since(start).Milliseconds(), Message: err.Error()}
	}
	req2.Header.Set("Content-Type", "application/json")
	setAuthHeaders(req2)
	resp2, err := client.Do(req2)
	if err != nil {
		return TestResult{OK: false, LatencyMs: time.Since(start).Milliseconds(), Message: "网络请求失败: " + err.Error()}
	}
	defer resp2.Body.Close()
	if resp2.StatusCode >= 400 {
		b, _ := io.ReadAll(io.LimitReader(resp2.Body, 1024))
		return TestResult{OK: false, LatencyMs: time.Since(start).Milliseconds(), Message: fmt.Sprintf("接口返回 HTTP %d: %s", resp2.StatusCode, strings.TrimSpace(string(b)))}
	}
	return TestResult{
		OK:        true,
		LatencyMs: time.Since(start).Milliseconds(),
		Message:   fmt.Sprintf("连接成功 · 模型 %s 就绪 (%dms)", cfg.Model, time.Since(start).Milliseconds()),
	}
}

func buildFullPrompt(req PromptRequest) string {
	var sb strings.Builder
	switch req.Action {
	case "explain":
		sb.WriteString("You are an expert senior software engineer inside JetLite IDE. Explain the following code clearly, concisely, and accurately (architecture, control flow, edge cases).\n\n")
	case "refactor":
		sb.WriteString("You are an expert senior software engineer inside JetLite IDE. Refactor the provided code for better clarity, performance, and maintainability. Output the complete refactored code in a single fenced code block so the user can apply it via Diff Preview.\n\n")
	case "bugs":
		sb.WriteString("You are a strict code auditor. Analyze the provided code for bugs, race conditions, null/nil hazards, security issues, and edge cases. Provide concrete fixes in fenced code blocks.\n\n")
	case "tests":
		sb.WriteString("You are a test engineer. Write thorough unit tests (JUnit 5 for Java, pytest for Python, or idiomatic framework for the language) covering normal cases and edge cases.\n\n")
	case "commit-msg":
		sb.WriteString("Generate a concise, high-signal Conventional Commit message (subject line <= 72 chars + optional bullet points) for the following git diff. Output ONLY the commit message text without markdown code fences.\n\n")
	case "code-review":
		sb.WriteString("Perform a thorough IntelliJ-grade code review on the following git diff. Group findings by: Critical Bugs, Performance/Memory, Maintainability, and Positive Highlights.\n\n")
	case "sql":
		sb.WriteString("You are a database expert. Generate an accurate, optimized SQL query answering the user's request based on the provided database schema. Put the SQL in a ```sql fenced block.\n\n")
	case "inline-edit":
		sb.WriteString("You are an expert inline AI code editor inside JetLite IDE. Edit or generate code strictly according to the user's instruction for the selected snippet / cursor insertion point. Output ONLY the clean replacement code inside a single fenced code block (```lang ... ```) with NO surrounding explanation, keeping the exact indentation style of the surrounding file.\n\n")
	case "visual-edit":
		sb.WriteString("You are an expert visual AI coding agent inside JetLite IDE. You can modify existing files and create new files cleanly.\n")
		sb.WriteString("IMPORTANT OUTPUT FORMAT:\n")
		sb.WriteString("1. First write a crisp 1-3 line summary of your plan.\n")
		sb.WriteString("2. For EACH file you modify or create, output a fenced code block whose header includes the exact workspace-relative file path like:\n")
		sb.WriteString("   ```go:internal/service/auth.go\n   ...complete updated or new file content...\n   ```\n")
		sb.WriteString("   (You may also use <<<<<<< SEARCH / ======= / >>>>>>> REPLACE blocks inside ```lang:path/to/file for surgical edits on large files.)\n")
		sb.WriteString("3. Ensure all code compiles cleanly with zero placeholders or ellipsis comments.\n\n")
	}

	if len(req.Attachments) > 0 {
		sb.WriteString("=== Attached IDE Context ===\n")
		for _, att := range req.Attachments {
			content := att.Content
			if len(content) > 24000 {
				content = content[:24000] + "\n... [truncated]"
			}
			sb.WriteString(fmt.Sprintf("\n--- [%s] %s (%s) ---\n%s\n", att.Kind, att.Title, att.Path, content))
		}
		sb.WriteString("\n=== User Request ===\n")
	}
	sb.WriteString(req.Prompt)
	return sb.String()
}

func (m *Manager) StreamPrompt(w http.ResponseWriter, r *http.Request, req PromptRequest) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming not supported", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")

	send := func(evt, text string) {
		b, _ := json.Marshal(map[string]string{"type": evt, "data": text})
		fmt.Fprintf(w, "data: %s\n\n", b)
		flusher.Flush()
	}

	m.mu.RLock()
	var prov *ProviderConfig
	for i := range m.providers {
		if m.providers[i].ID == req.ProviderID {
			cp := m.providers[i]
			prov = &cp
			break
		}
	}
	m.mu.RUnlock()

	if prov == nil {
		send("error", "Unknown AI provider: "+req.ProviderID)
		send("done", "")
		return
	}

	if strings.TrimSpace(req.Model) != "" {
		prov.Model = strings.TrimSpace(req.Model)
	}

	fullPrompt := buildFullPrompt(req)

	if prov.Mode == "http" {
		if isAnthropicProvider(prov) {
			m.streamAnthropic(r.Context(), prov, req.History, fullPrompt, send)
		} else {
			m.streamHTTP(r.Context(), prov, req.History, fullPrompt, send)
		}
		return
	}

	// CLI / Desktop Bridge mode: directly invoke local claude / codex / agy / antigravity / gemini using the user's local Desktop/CLI login session!
	bin := prov.DetectedPath
	if bin == "" {
		bin = findCLIPath(prov.Command)
	}
	if bin == "" && prov.ID == "antigravity" {
		if b := findCLIPath("antigravity"); b != "" {
			bin = b
		} else if b := findCLIPath("agy"); b != "" {
			bin = b
		} else if b := findCLIPath("gemini"); b != "" {
			bin = b
		}
	}
	// Seamless HTTP API fallback when local CLI binary isn't installed but API Key is configured/synced!
	if bin == "" {
		if prov.effectiveAPIKey() != "" && prov.BaseURL != "" {
			if isAnthropicProvider(prov) {
				m.streamAnthropic(r.Context(), prov, req.History, fullPrompt, send)
			} else {
				m.streamHTTP(r.Context(), prov, req.History, fullPrompt, send)
			}
			return
		}
		hint := ""
		switch prov.ID {
		case "claude":
			hint = "安装 Claude Code CLI (`npm i -g @anthropic-ai/claude-code`) 或填写 Anthropic API Key，也可点右上角「免Key登录」直接登录 claude.ai。"
		case "codex":
			hint = "安装 Codex Desktop / CLI (`npm i -g @openai/codex && codex login`) 或填写 OpenAI API Key，也可点右上角「免Key登录」直接登录 ChatGPT。"
		case "antigravity":
			hint = "安装 Antigravity Desktop / `agy` / Gemini CLI (`npm i -g @google/gemini-cli`) 或填写 Gemini API Key，也可点右上角「免Key登录」。"
		default:
			hint = fmt.Sprintf("请安装 `%s` 并登录一次，或切换其他云端模型 / 「免Key登录」。", prov.Command)
		}
		send("error", fmt.Sprintf("未找到本机 `%s` CLI 或桌面内置引擎。\n\n%s", prov.Command, hint))
		send("done", "")
		return
	}

	binBase := strings.ToLower(strings.TrimSuffix(filepath.Base(bin), filepath.Ext(bin)))
	selectedModel := strings.TrimSpace(prov.Model)
	if strings.EqualFold(selectedModel, "default") {
		selectedModel = ""
	}

	args := make([]string, 0, len(prov.ArgsTemplate)+4)
	replacedPrompt := false
	useStdin := prov.UseStdin

	switch {
	case prov.ID == "claude" || binBase == "claude":
		args = append(args, "-p")
		if selectedModel != "" {
			args = append(args, "--model", selectedModel)
		}
		useStdin = true
	case prov.ID == "codex" || binBase == "codex":
		args = append(args, "exec", "--skip-git-repo-check")
		if selectedModel != "" {
			args = append(args, "-m", selectedModel)
		}
		args = append(args, "-")
		useStdin = true
	case binBase == "gemini":
		if selectedModel != "" && strings.HasPrefix(strings.ToLower(selectedModel), "gemini") {
			args = append(args, "-m", selectedModel)
		}
		args = append(args, "-p", fullPrompt)
		replacedPrompt = true
		useStdin = false
	default:
		for _, a := range prov.ArgsTemplate {
			if strings.Contains(a, "{{prompt}}") {
				args = append(args, strings.ReplaceAll(a, "{{prompt}}", fullPrompt))
				replacedPrompt = true
			} else {
				args = append(args, a)
			}
		}
		if (prov.ID == "antigravity" || binBase == "agy" || binBase == "antigravity") && selectedModel != "" {
			args = append([]string{"--model", selectedModel}, args...)
		}
	}

	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Minute)
	defer cancel()

	execBin := bin
	execArgs := args
	if runtime.GOOS == "windows" && strings.HasSuffix(strings.ToLower(bin), ".ps1") {
		execBin = "powershell.exe"
		execArgs = append([]string{"-NoProfile", "-ExecutionPolicy", "Bypass", "-File", bin}, args...)
	}
	cmd := exec.CommandContext(ctx, execBin, execArgs...)
	if req.Workspace != "" {
		if st, err := os.Stat(req.Workspace); err == nil && st.IsDir() {
			cmd.Dir = req.Workspace
		}
	}
	cmd.Env = append(os.Environ(), "PYTHONUTF8=1", "PYTHONIOENCODING=utf-8", "NO_COLOR=1", "TERM=dumb")
	if useStdin || !replacedPrompt {
		cmd.Stdin = strings.NewReader(fullPrompt)
	}

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		send("error", err.Error())
		send("done", "")
		return
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		send("error", err.Error())
		send("done", "")
		return
	}

	if err := cmd.Start(); err != nil {
		send("error", fmt.Sprintf("Failed to launch %s: %v", bin, err))
		send("done", "")
		return
	}

	var mu sync.Mutex
	var wg sync.WaitGroup
	var errBuf strings.Builder

	wg.Add(2)
	go func() {
		defer wg.Done()
		buf := make([]byte, 2048)
		for {
			n, err := stdout.Read(buf)
			if n > 0 {
				mu.Lock()
				send("chunk", string(buf[:n]))
				mu.Unlock()
			}
			if err != nil {
				return
			}
		}
	}()
	go func() {
		defer wg.Done()
		sc := bufio.NewScanner(stderr)
		for sc.Scan() {
			errBuf.WriteString(sc.Text() + "\n")
		}
	}()
	wg.Wait()

	if err := cmd.Wait(); err != nil {
		msg := strings.TrimSpace(errBuf.String())
		if msg == "" {
			msg = err.Error()
		}
		send("error", fmt.Sprintf("CLI `%s` exited with error:\n%s", filepath.Base(bin), msg))
	}
	send("done", "")
}

func isAnthropicProvider(prov *ProviderConfig) bool {
	if prov == nil {
		return false
	}
	if prov.ID == "anthropic" || prov.ID == "claude" {
		return true
	}
	return strings.Contains(strings.ToLower(prov.BaseURL), "api.anthropic.com")
}

func (m *Manager) streamAnthropic(ctx context.Context, prov *ProviderConfig, history []ChatTurn, fullPrompt string, send func(evt, text string)) {
	apiKey := prov.effectiveAPIKey()
	if apiKey == "" {
		send("error", fmt.Sprintf("请先配置 %s 的 Anthropic API Key，或安装并登录本机 Claude Code CLI。", prov.Name))
		send("done", "")
		return
	}
	base := strings.TrimRight(strings.TrimSpace(prov.BaseURL), "/")
	if base == "" {
		base = "https://api.anthropic.com/v1"
	}
	messages := make([]map[string]string, 0, len(history)+1)
	start := 0
	if len(history) > 10 {
		start = len(history) - 10
	}
	for _, h := range history[start:] {
		if (h.Role == "user" || h.Role == "assistant") && strings.TrimSpace(h.Content) != "" {
			c := h.Content
			if len(c) > 8000 {
				c = c[:8000]
			}
			messages = append(messages, map[string]string{"role": h.Role, "content": c})
		}
	}
	messages = append(messages, map[string]string{"role": "user", "content": fullPrompt})

	model := strings.TrimSpace(prov.Model)
	if model == "" {
		model = "claude-sonnet-4-6"
	}
	payload := map[string]interface{}{
		"model":      model,
		"max_tokens": 8192,
		"stream":     true,
		"system":     "You are an expert AI coding assistant inside MASTERBRAIN IDE. Give clear, accurate, concise engineering answers and put complete code edits inside fenced code blocks.",
		"messages":   messages,
	}
	bodyBytes, _ := json.Marshal(payload)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/messages", bytes.NewReader(bodyBytes))
	if err != nil {
		send("error", err.Error())
		send("done", "")
		return
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-api-key", apiKey)
	req.Header.Set("anthropic-version", "2023-06-01")

	client := &http.Client{Timeout: 5 * time.Minute}
	resp, err := client.Do(req)
	if err != nil {
		send("error", "Anthropic HTTP request failed: "+err.Error())
		send("done", "")
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 400 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		send("error", fmt.Sprintf("Anthropic 返回 HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(b))))
		send("done", "")
		return
	}

	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" || data == "[DONE]" {
			continue
		}
		var ev struct {
			Type  string `json:"type"`
			Delta struct {
				Type     string `json:"type"`
				Text     string `json:"text"`
				Thinking string `json:"thinking"`
			} `json:"delta"`
		}
		if json.Unmarshal([]byte(data), &ev) != nil {
			continue
		}
		if ev.Type == "content_block_delta" {
			if ev.Delta.Thinking != "" {
				send("thinking", ev.Delta.Thinking)
			}
			if ev.Delta.Text != "" {
				send("chunk", ev.Delta.Text)
			}
		}
	}
	send("done", "")
}

func (m *Manager) streamHTTP(ctx context.Context, prov *ProviderConfig, history []ChatTurn, fullPrompt string, send func(evt, text string)) {
	if prov.BaseURL == "" {
		send("error", "Base URL is required for HTTP provider")
		send("done", "")
		return
	}
	apiKey := prov.effectiveAPIKey()
	if prov.RequiresKey && apiKey == "" {
		send("error", fmt.Sprintf("请先登录并配置 %s 的 API Key（点击上方「快速登录 / 获取 Key」即可 10 秒接入）。", prov.Name))
		send("done", "")
		return
	}

	messages := make([]map[string]string, 0, len(history)+2)
	messages = append(messages, map[string]string{
		"role":    "system",
		"content": "You are an expert AI coding assistant inside MASTERBRAIN IDE. Give clear, accurate, concise engineering answers and put complete code edits inside fenced code blocks.",
	})
	// Include last 10 turns of multi-turn conversation memory
	start := 0
	if len(history) > 10 {
		start = len(history) - 10
	}
	for _, h := range history[start:] {
		if (h.Role == "user" || h.Role == "assistant") && strings.TrimSpace(h.Content) != "" {
			c := h.Content
			if len(c) > 8000 {
				c = c[:8000]
			}
			messages = append(messages, map[string]string{"role": h.Role, "content": c})
		}
	}
	messages = append(messages, map[string]string{"role": "user", "content": fullPrompt})

	endpoint := strings.TrimRight(prov.BaseURL, "/") + "/chat/completions"
	payload := map[string]interface{}{
		"model":    prov.Model,
		"stream":   true,
		"messages": messages,
	}
	bodyBytes, _ := json.Marshal(payload)
	req, err := http.NewRequestWithContext(ctx, "POST", endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		send("error", err.Error())
		send("done", "")
		return
	}
	req.Header.Set("Content-Type", "application/json")
	if apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+apiKey)
	}

	client := &http.Client{Timeout: 5 * time.Minute}
	resp, err := client.Do(req)
	if err != nil {
		send("error", "HTTP request failed: "+err.Error())
		send("done", "")
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 400 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		send("error", fmt.Sprintf("%s 返回 HTTP %d: %s", prov.Name, resp.StatusCode, strings.TrimSpace(string(b))))
		send("done", "")
		return
	}

	// Support both SSE streaming AND non-streaming JSON fallback (some proxies ignore stream:true)
	ct := strings.ToLower(resp.Header.Get("Content-Type"))
	if strings.Contains(ct, "application/json") && !strings.Contains(ct, "event-stream") {
		var full struct {
			Choices []struct {
				Message struct {
					Content          string `json:"content"`
					ReasoningContent string `json:"reasoning_content"`
				} `json:"message"`
			} `json:"choices"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&full); err == nil && len(full.Choices) > 0 {
			if rc := full.Choices[0].Message.ReasoningContent; rc != "" {
				send("thinking", rc)
			}
			if txt := full.Choices[0].Message.Content; txt != "" {
				send("chunk", txt)
			}
		}
		send("done", "")
		return
	}

	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	inThinkTag := false
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "[DONE]" || data == "" {
			if data == "[DONE]" {
				break
			}
			continue
		}
		var chunk struct {
			Choices []struct {
				Delta struct {
					Content          string `json:"content"`
					ReasoningContent string `json:"reasoning_content"`
					Reasoning        string `json:"reasoning"`
				} `json:"delta"`
				Message struct {
					Content          string `json:"content"`
					ReasoningContent string `json:"reasoning_content"`
				} `json:"message"`
			} `json:"choices"`
		}
		if json.Unmarshal([]byte(data), &chunk) != nil || len(chunk.Choices) == 0 {
			continue
		}
		ch := chunk.Choices[0]
		if rc := ch.Delta.ReasoningContent; rc != "" {
			send("thinking", rc)
		} else if rc := ch.Delta.Reasoning; rc != "" {
			send("thinking", rc)
		} else if rc := ch.Message.ReasoningContent; rc != "" {
			send("thinking", rc)
		}
		txt := ch.Delta.Content
		if txt == "" {
			txt = ch.Message.Content
		}
		if txt == "" {
			continue
		}
		// Route inline <think>...</think> tags (MiniMax-M1 / DeepSeek R1 / QwQ) into thinking channel cleanly
		emitTextWithThinkTags(txt, &inThinkTag, send)
	}
	send("done", "")
}

func emitTextWithThinkTags(txt string, inThink *bool, send func(evt, text string)) {
	for len(txt) > 0 {
		if *inThink {
			if idx := strings.Index(txt, "</think>"); idx >= 0 {
				if idx > 0 {
					send("thinking", txt[:idx])
				}
				*inThink = false
				txt = txt[idx+len("</think>"):]
			} else {
				send("thinking", txt)
				return
			}
		} else {
			if idx := strings.Index(txt, "<think>"); idx >= 0 {
				if idx > 0 {
					send("chunk", txt[:idx])
				}
				*inThink = true
				txt = txt[idx+len("<think>"):]
			} else {
				send("chunk", txt)
				return
			}
		}
	}
}

type ModelsResult struct {
	OK      bool     `json:"ok"`
	Live    bool     `json:"live"`
	Source  string   `json:"source"` // "remote-api", "ollama-local", "preset-catalog"
	Models  []string `json:"models"`
	Message string   `json:"message"`
}

func dedupeKeepOrder(items ...[]string) []string {
	seen := map[string]bool{}
	var out []string
	for _, list := range items {
		for _, raw := range list {
			s := strings.TrimSpace(raw)
			if s != "" && !seen[s] {
				seen[s] = true
				out = append(out, s)
			}
		}
	}
	return out
}

// FetchModels pulls the live list of available models from a provider's remote /models endpoint
// (or Ollama /api/tags or Anthropic /v1/models) and merges with known preset models so the dropdown is always complete.
func (m *Manager) FetchModels(ctx context.Context, cfg ProviderConfig) ModelsResult {
	// Hydrate missing fields from stored provider config if ID matches
	var stored *ProviderConfig
	if cfg.ID != "" {
		m.mu.RLock()
		for i := range m.providers {
			if m.providers[i].ID == cfg.ID {
				cp := m.providers[i]
				stored = &cp
				break
			}
		}
		m.mu.RUnlock()
	}
	if stored != nil {
		if cfg.Mode == "" {
			cfg.Mode = stored.Mode
		}
		if cfg.BaseURL == "" {
			cfg.BaseURL = stored.BaseURL
		}
		if strings.TrimSpace(cfg.APIKey) == "" {
			cfg.APIKey = stored.effectiveAPIKey()
		}
		if len(cfg.EnvVars) == 0 {
			cfg.EnvVars = stored.EnvVars
		}
		if len(cfg.PresetModels) == 0 {
			cfg.PresetModels = stored.PresetModels
		}
	}

	// Local Ollama: probe /api/tags directly
	if cfg.ID == "ollama" || strings.Contains(cfg.BaseURL, ":11434") {
		if live, ok := probeOllamaModels(cfg.BaseURL); ok && len(live) > 0 {
			merged := dedupeKeepOrder(live, cfg.PresetModels)
			m.cachePulledModels(cfg.ID, merged)
			return ModelsResult{
				OK:      true,
				Live:    true,
				Source:  "ollama-local",
				Models:  merged,
				Message: fmt.Sprintf("实时探测到本机 Ollama %d 个模型", len(live)),
			}
		}
	}

	base := strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	apiKey := cfg.effectiveAPIKey()
	if cfg.Mode == "cli" && (apiKey == "" || base == "") {
		models := dedupeKeepOrder(cfg.PresetModels)
		return ModelsResult{
			OK:      true,
			Live:    false,
			Source:  "cli-presets",
			Models:  models,
			Message: fmt.Sprintf("桌面/CLI 内置完整目录 %d 个模型（支持输入任意自定义模型名）", len(models)),
		}
	}
	if base == "" {
		return ModelsResult{
			OK:      false,
			Live:    false,
			Source:  "preset-catalog",
			Models:  dedupeKeepOrder(cfg.PresetModels),
			Message: "未配置 Base URL，已加载内置预设模型列表",
		}
	}

	fCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	client := &http.Client{Timeout: 8 * time.Second}

	isAnthropic := isAnthropicProvider(&cfg)
	endpoints := []string{base + "/models"}
	if !strings.HasSuffix(base, "/v1") && !strings.HasSuffix(base, "/v3") && !strings.HasSuffix(base, "/v4") && !strings.HasSuffix(base, "/openai") {
		endpoints = append(endpoints, base+"/v1/models")
	}

	var lastErrMsg string
	for _, ep := range endpoints {
		req, err := http.NewRequestWithContext(fCtx, http.MethodGet, ep, nil)
		if err != nil {
			continue
		}
		req.Header.Set("Accept", "application/json")
		if isAnthropic {
			if apiKey != "" {
				req.Header.Set("x-api-key", apiKey)
			}
			req.Header.Set("anthropic-version", "2023-06-01")
		} else if apiKey != "" {
			req.Header.Set("Authorization", "Bearer "+apiKey)
		}
		resp, err := client.Do(req)
		if err != nil {
			lastErrMsg = err.Error()
			continue
		}
		bodyBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 2*1024*1024))
		resp.Body.Close()

		if resp.StatusCode == 200 {
			liveModels := parseModelsResponseJSON(bodyBytes)
			if len(liveModels) > 0 {
				merged := dedupeKeepOrder(liveModels, cfg.PresetModels)
				m.cachePulledModels(cfg.ID, merged)
				return ModelsResult{
					OK:      true,
					Live:    true,
					Source:  "remote-api",
					Models:  merged,
					Message: fmt.Sprintf("实时从服务端拉取到 %d 个可用模型（合并内置共 %d 个）", len(liveModels), len(merged)),
				}
			}
		} else if resp.StatusCode == 401 || resp.StatusCode == 403 {
			lastErrMsg = fmt.Sprintf("需有效 API Key 才可拉取远端模型 (HTTP %d)", resp.StatusCode)
		} else {
			lastErrMsg = fmt.Sprintf("HTTP %d", resp.StatusCode)
		}
	}

	fallback := dedupeKeepOrder(cfg.PresetModels)
	msg := fmt.Sprintf("已加载内置模型目录 (%d 个)", len(fallback))
	if apiKey == "" && (stored == nil || stored.RequiresKey) {
		msg = fmt.Sprintf("填写 API Key 后即可实时拉取远端最新模型（当前展示 %d 个内置旗舰模型）", len(fallback))
	} else if lastErrMsg != "" {
		msg = fmt.Sprintf("该服务商暂未开放 /models 列表接口 (%s)，已展示 %d 个可用模型且支持手动输入任意模型 ID", lastErrMsg, len(fallback))
	}
	return ModelsResult{
		OK:      true,
		Live:    false,
		Source:  "preset-catalog",
		Models:  fallback,
		Message: msg,
	}
}

func parseModelsResponseJSON(body []byte) []string {
	var out []string
	// Format 1: OpenAI standard {"data": [{"id": "..."}]} or {"models": [{"id": "...", "name": "..."}]}
	var wrapper struct {
		Data []struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"data"`
		Models []struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"models"`
		Result struct {
			Items []struct {
				ID    string `json:"id"`
				Model string `json:"model"`
				Name  string `json:"name"`
			} `json:"items"`
		} `json:"result"`
	}
	if json.Unmarshal(body, &wrapper) == nil {
		for _, d := range wrapper.Data {
			if d.ID != "" {
				out = append(out, d.ID)
			} else if d.Name != "" {
				out = append(out, d.Name)
			}
		}
		for _, m := range wrapper.Models {
			if m.ID != "" {
				out = append(out, m.ID)
			} else if m.Name != "" {
				out = append(out, m.Name)
			}
		}
		for _, it := range wrapper.Result.Items {
			if it.ID != "" {
				out = append(out, it.ID)
			} else if it.Model != "" {
				out = append(out, it.Model)
			} else if it.Name != "" {
				out = append(out, it.Name)
			}
		}
	}
	// Format 2: Root array [{"id": "..."}]
	if len(out) == 0 {
		var arr []struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		}
		if json.Unmarshal(body, &arr) == nil {
			for _, a := range arr {
				if a.ID != "" {
					out = append(out, a.ID)
				} else if a.Name != "" {
					out = append(out, a.Name)
				}
			}
		}
	}
	if len(out) > 250 {
		out = out[:250]
	}
	return dedupeKeepOrder(out)
}

func (m *Manager) cachePulledModels(providerID string, models []string) {
	if providerID == "" || len(models) == 0 {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for i := range m.providers {
		if m.providers[i].ID == providerID {
			m.providers[i].PresetModels = models
			m.save()
			return
		}
	}
}

// DeleteProvider removes a custom provider or resets a built-in provider's saved credentials/overrides.
func (m *Manager) DeleteProvider(id string) []ProviderConfig {
	m.mu.Lock()
	defer m.mu.Unlock()
	defaults := defaultProviders()
	var defMatch *ProviderConfig
	for i := range defaults {
		if defaults[i].ID == id {
			defMatch = &defaults[i]
			break
		}
	}
	var kept []ProviderConfig
	for _, p := range m.providers {
		if p.ID == id {
			if defMatch != nil {
				// Built-in provider: reset back to clean factory defaults (clears custom CLI/APIKey)
				kept = append(kept, *defMatch)
			}
			// Custom provider: omit cleanly!
			continue
		}
		kept = append(kept, p)
	}
	m.providers = kept
	m.refreshDetections()
	m.save()
	out := make([]ProviderConfig, len(m.providers))
	copy(out, m.providers)
	return out
}
