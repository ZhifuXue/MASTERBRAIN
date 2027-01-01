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
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"jetlite-core/internal/netproxy"
	"jetlite-core/internal/sysproc"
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
	ProviderID     string              `json:"providerId"`
	Model          string              `json:"model,omitempty"` // Optional per-request model override
	Action         string              `json:"action"`          // "chat", "explain", "refactor", "bugs", "tests", "commit-msg", "code-review", "sql"
	Prompt         string              `json:"prompt"`
	Workspace      string              `json:"workspace"`
	IncludeProject *bool               `json:"includeProject,omitempty"` // Default true for interactive actions
	Attachments    []ContextAttachment `json:"attachments,omitempty"`
	History        []ChatTurn          `json:"history,omitempty"`
}

type TestResult struct {
	OK        bool     `json:"ok"`
	LatencyMs int64    `json:"latencyMs"`
	Message   string   `json:"message"`
	Models    []string `json:"models,omitempty"`
}

type Manager struct {
	mu                  sync.RWMutex
	configPath          string
	providers           []ProviderConfig
	regMu               sync.Mutex
	modelsDevURL        string
	openRouterModelsURL string
	liveCatalogCache    map[string][]ModelCatalogItem
	liveCatalogSource   string
	liveCatalogFetched  time.Time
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
			Model:          "claude-sonnet-5-5",
			PresetModels: []string{
				"claude-fable-5-2",
				"claude-opus-5-5",
				"claude-sonnet-5-5",
				"claude-haiku-5-5",
				"claude-opus-5",
				"claude-sonnet-5",
				"claude-opus-4-6",
				"claude-sonnet-4-6",
				"claude-opus-4-5",
				"claude-sonnet-4-5",
				"claude-haiku-4-5",
			},
			EnvVars:    []string{"ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"},
			ConsoleURL: "https://console.anthropic.com/settings/keys",
			WebChatURL: "https://claude.ai/",
			ModelHint:  "直连本机 Claude Desktop / Claude Code 登录态，自动实时同步最新 Claude 模型列表",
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
			Model:          "gpt-6.3-astra",
			PresetModels: []string{
				"gpt-6.3-astra",
				"gpt-6.2-astra",
				"gpt-6.2-sol",
				"gpt-6.1-terra",
				"gpt-6.1-sol",
				"gpt-6-luna",
				"gpt-5.6-sol",
				"gpt-5.4",
				"gpt-5.3-codex",
				"gpt-5.2-codex",
				"gpt-5.1-codex",
				"gpt-5-codex",
				"o4-mini",
				"o3",
			},
			EnvVars:    []string{"OPENAI_API_KEY"},
			ConsoleURL: "https://platform.openai.com/api-keys",
			WebChatURL: "https://chatgpt.com/",
			ModelHint:  "自动发现 Codex.app 内置引擎与 ~/.codex/auth.json 免 Key 登录态，并实时同步最新 OpenAI/Codex 模型",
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
			Model:          "gemini-4-neon",
			PresetModels: []string{
				"gemini-4-neon",
				"gemini-4-hydrogen",
				"gemini-4-carbon",
				"gemini-4-argon",
				"gemini-3.8-flash",
				"gemini-3.7-flash",
				"gemini-3-pro-preview",
				"gemini-2.5-pro",
				"claude-fable-5-2",
				"claude-opus-5-5",
				"claude-sonnet-5-5",
				"gpt-6.3-astra",
				"gpt-5.3-codex",
				"default",
			},
			EnvVars:    []string{"GEMINI_API_KEY", "GOOGLE_API_KEY"},
			ConsoleURL: "https://aistudio.google.com/apikey",
			WebChatURL: "https://gemini.google.com/",
			ModelHint:  "自动发现 Antigravity.app 内置 agy / Gemini CLI，免 Key 自动实时拉取 Gemini 4 / Claude / GPT 最新模型",
		},
		// ===== Out-of-the-Box Chinese & Global Cloud LLMs =====
		{
			ID:        "deepseek",
			Name:      "DeepSeek (深度求索)",
			ShortName: "DeepSeek",
			Category:  "cloud",
			Mode:      "http",
			BaseURL:   "https://api.deepseek.com/v1",
			Model:     "deepseek-v4-flash",
			PresetModels: []string{
				"deepseek-v4-flash",
				"deepseek-flash",
				"deepseek-v4-pro",
				"deepseek-chat",
				"deepseek-reasoner",
				"deepseek-v3.2",
				"deepseek-r1",
			},
			EnvVars:     []string{"DEEPSEEK_API_KEY"},
			ConsoleURL:  "https://platform.deepseek.com/api_keys",
			WebChatURL:  "https://chat.deepseek.com/",
			ModelHint:   "实时同步最新 DeepSeek V4 / Flash / Pro / Chat / Reasoner 模型",
			RequiresKey: true,
		},
		{
			ID:        "doubao",
			Name:      "豆包 Doubao (火山方舟 Ark)",
			ShortName: "豆包",
			Category:  "cloud",
			Mode:      "http",
			BaseURL:   "https://ark.cn-beijing.volces.com/api/v3",
			Model:     "doubao-seed-2-2-turbo-261215",
			PresetModels: []string{
				"doubao-seed-2-2-turbo-261215",
				"doubao-seed-2-1-lite-260915",
				"doubao-seed-1-6-250615",
				"doubao-seed-1-6-thinking-250615",
				"doubao-1-5-pro-256k-250115",
				"deepseek-v4-1-flash-261214",
			},
			EnvVars:     []string{"ARK_API_KEY", "DOUBAO_API_KEY", "VOLC_API_KEY"},
			ConsoleURL:  "https://console.volcengine.com/ark",
			WebChatURL:  "https://www.doubao.com/chat/",
			ModelHint:   "支持实时拉取最新火山方舟模型列表或填写接入点 ID (ep-...)",
			RequiresKey: true,
		},
		{
			ID:        "minimax",
			Name:      "MiniMax (海螺 AI / 稀宇)",
			ShortName: "MiniMax",
			Category:  "cloud",
			Mode:      "http",
			BaseURL:   "https://api.minimax.chat/v1",
			Model:     "MiniMax-M4-Highspeed",
			PresetModels: []string{
				"MiniMax-M4-Highspeed",
				"MiniMax-M4",
				"MiniMax-M3.1-Flash",
				"MiniMax-M3",
				"MiniMax-M2.7",
				"MiniMax-M2.5",
				"MiniMax-M2.1",
				"MiniMax-M1",
			},
			EnvVars:     []string{"MINIMAX_API_KEY"},
			ConsoleURL:  "https://platform.minimaxi.com/",
			WebChatURL:  "https://hailuoai.com/",
			ModelHint:   "实时同步最新 MiniMax-M4 / M3 / M2.7 全系列模型",
			RequiresKey: true,
		},
		{
			ID:        "qwen",
			Name:      "通义千问 Qwen (阿里云百炼)",
			ShortName: "通义千问",
			Category:  "cloud",
			Mode:      "http",
			BaseURL:   "https://dashscope.aliyuncs.com/compatible-mode/v1",
			Model:     "qwen4-max",
			PresetModels: []string{
				"qwen4-max",
				"qwen4-35b-a3b",
				"qwen3.8-max",
				"qwen3.8-flash",
				"qwen3.7-max",
				"qwen3-coder-plus",
				"qwen3-coder-480b-a35b-instruct",
				"qwen3-max",
				"qwen-max-latest",
				"qwq-plus",
			},
			EnvVars:     []string{"DASHSCOPE_API_KEY", "QWEN_API_KEY"},
			ConsoleURL:  "https://bailian.console.aliyun.com/",
			WebChatURL:  "https://www.tongyi.com/",
			ModelHint:   "实时同步最新 Qwen4 / Qwen3.8 / Qwen3-Coder 模型",
			RequiresKey: true,
		},
		{
			ID:        "zhipu",
			Name:      "智谱清言 GLM (BigModel)",
			ShortName: "智谱 GLM",
			Category:  "cloud",
			Mode:      "http",
			BaseURL:   "https://open.bigmodel.cn/api/paas/v4",
			Model:     "glm-5.4",
			PresetModels: []string{
				"glm-5.4",
				"glm-5.3-flashx",
				"glm-5.3-flash",
				"glm-5.3",
				"glm-5.2",
				"glm-4.6",
				"glm-4.5",
				"codegeex-4",
			},
			EnvVars:     []string{"ZHIPU_API_KEY", "BIGMODEL_API_KEY"},
			ConsoleURL:  "https://open.bigmodel.cn/",
			WebChatURL:  "https://chatglm.cn/",
			ModelHint:   "实时同步最新 GLM-5.4 / GLM-5.3 / CodeGeeX 模型",
			RequiresKey: true,
		},
		{
			ID:        "kimi",
			Name:      "Kimi (月之暗面 Moonshot)",
			ShortName: "Kimi",
			Category:  "cloud",
			Mode:      "http",
			BaseURL:   "https://api.moonshot.cn/v1",
			Model:     "kimi-k3.1-pro",
			PresetModels: []string{
				"kimi-k3.1-pro-highspeed",
				"kimi-k3.1-pro",
				"kimi-k3",
				"kimi-k2.7-code",
				"kimi-k2-0905-preview",
				"kimi-k2-thinking",
				"kimi-latest",
			},
			EnvVars:     []string{"MOONSHOT_API_KEY", "KIMI_API_KEY"},
			ConsoleURL:  "https://platform.moonshot.cn/console/api-keys",
			WebChatURL:  "https://www.kimi.com/",
			ModelHint:   "实时同步最新 Kimi K3.1 / K3 / K2.7 Code 模型",
			RequiresKey: true,
		},
		{
			ID:        "anthropic",
			Name:      "Anthropic Claude API (官方直连)",
			ShortName: "Claude API",
			Category:  "cloud",
			Mode:      "http",
			BaseURL:   "https://api.anthropic.com/v1",
			Model:     "claude-sonnet-5-5",
			PresetModels: []string{
				"claude-fable-5-2",
				"claude-opus-5-5",
				"claude-sonnet-5-5",
				"claude-haiku-5-5",
				"claude-opus-5",
				"claude-sonnet-5",
				"claude-opus-4-6",
				"claude-sonnet-4-6",
				"claude-opus-4-5",
				"claude-sonnet-4-5",
			},
			EnvVars:     []string{"ANTHROPIC_API_KEY"},
			ConsoleURL:  "https://console.anthropic.com/settings/keys",
			WebChatURL:  "https://claude.ai/",
			ModelHint:   "原生支持 Anthropic /v1/models 与实时模型库双路自动拉取",
			RequiresKey: true,
		},
		{
			ID:        "gemini",
			Name:      "Google Gemini API (官方直连)",
			ShortName: "Gemini API",
			Category:  "cloud",
			Mode:      "http",
			BaseURL:   "https://generativelanguage.googleapis.com/v1beta/openai",
			Model:     "gemini-4-neon",
			PresetModels: []string{
				"gemini-4-neon",
				"gemini-4-hydrogen",
				"gemini-4-carbon",
				"gemini-4-argon",
				"gemini-flash-latest",
				"gemini-3.8-flash",
				"gemini-3.7-flash",
				"gemini-3-pro-preview",
				"gemini-2.5-pro",
				"gemini-2.5-flash",
			},
			EnvVars:     []string{"GEMINI_API_KEY", "GOOGLE_API_KEY"},
			ConsoleURL:  "https://aistudio.google.com/apikey",
			WebChatURL:  "https://gemini.google.com/",
			ModelHint:   "原生直连 Google /v1beta/models + 实时模型库自动同步最新 Gemini 4+ 系列",
			RequiresKey: true,
		},
		{
			ID:        "siliconflow",
			Name:      "硅基流动 SiliconFlow (多模型聚合)",
			ShortName: "硅基流动",
			Category:  "cloud",
			Mode:      "http",
			BaseURL:   "https://api.siliconflow.cn/v1",
			Model:     "deepseek-ai/DeepSeek-V4.1-Flash",
			PresetModels: []string{
				"deepseek-ai/DeepSeek-V4.1-Flash",
				"zai-org/GLM-5.3",
				"Qwen/Qwen3.8-27B",
				"moonshotai/Kimi-K2.7-Code",
				"deepseek-ai/DeepSeek-V3.2",
				"Qwen/Qwen3-Coder-480B-A35B-Instruct",
			},
			EnvVars:     []string{"SILICONFLOW_API_KEY"},
			ConsoleURL:  "https://cloud.siliconflow.cn/account/ak",
			WebChatURL:  "https://cloud.siliconflow.cn/",
			ModelHint:   "支持一键实时拉取 SiliconFlow 最新全量模型库",
			RequiresKey: true,
		},
		{
			ID:        "openrouter",
			Name:      "OpenRouter (Gemini 4 / Claude 5 / GPT-6 聚合)",
			ShortName: "OpenRouter",
			Category:  "cloud",
			Mode:      "http",
			BaseURL:   "https://openrouter.ai/api/v1",
			Model:     "google/gemini-4-neon",
			PresetModels: []string{
				"google/gemini-4-neon",
				"google/gemini-4-hydrogen",
				"google/gemini-4-carbon",
				"anthropic/claude-fable-5.2",
				"anthropic/claude-sonnet-5.5",
				"openai/gpt-6.3-astra",
				"openai/gpt-5.3-codex",
				"deepseek/deepseek-v4.1-flash-1214",
				"qwen/qwen4-max",
				"minimax/minimax-m4",
				"z-ai/glm-5.4",
				"moonshotai/kimi-k3.1-pro",
			},
			EnvVars:     []string{"OPENROUTER_API_KEY"},
			ConsoleURL:  "https://openrouter.ai/settings/keys",
			WebChatURL:  "https://openrouter.ai/chat",
			ModelHint:   "免 Key 即可实时拉取 400+ 全球最新模型列表",
			RequiresKey: true,
		},
		{
			ID:        "openai-compat",
			Name:      "OpenAI / 自定义兼容 API",
			ShortName: "OpenAI/自定义",
			Category:  "cloud",
			Mode:      "http",
			BaseURL:   "https://api.openai.com/v1",
			Model:     "gpt-6.3-astra",
			PresetModels: []string{
				"gpt-6.3-astra",
				"gpt-6.2-astra",
				"gpt-6.2-sol",
				"gpt-6.1-terra",
				"gpt-5.6-sol",
				"gpt-5.4",
				"gpt-5.3-codex",
				"gpt-5",
				"o4-mini",
				"o3",
				"gpt-4.1",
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
				if (d.ID == "antigravity" || d.ID == "gemini") && (saved[i].Model == "gemini-2.5-pro" || saved[i].Model == "gemini-3-pro-preview") {
					saved[i].Model = d.Model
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
	cmd := exec.CommandContext(ctx, bin, "--version")
	sysproc.HideWindow(cmd)
	out, err := cmd.CombinedOutput()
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
		} else if !p.RequiresKey && p.BaseURL != "" && isLocalHostURL(p.BaseURL) {
			if _, ok := probeOpenAICompatLocal(p.BaseURL); ok {
				p.Detected = true
				p.AuthSource = "local"
			} else {
				p.Detected = false
				p.AuthSource = "none"
			}
		} else {
			p.Detected = false
			p.AuthSource = "none"
		}
	}
}

func isLocalHostURL(raw string) bool {
	low := strings.ToLower(strings.TrimSpace(raw))
	return strings.HasPrefix(low, "http://127.0.0.1") ||
		strings.HasPrefix(low, "http://localhost") ||
		strings.HasPrefix(low, "http://[::1]") ||
		strings.HasPrefix(low, "https://127.0.0.1") ||
		strings.HasPrefix(low, "https://localhost")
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
	client := netproxy.NewClient(12 * time.Second)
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

func wantsChineseCommit(prompt string) bool {
	low := strings.ToLower(prompt)
	return strings.Contains(prompt, "中文") ||
		strings.Contains(low, "chinese") ||
		strings.Contains(low, "devhelper-zh") ||
		strings.Contains(low, "joycode-detailed") ||
		strings.Contains(low, "single-line-zh")
}

func shouldAttachWorkspaceContext(req PromptRequest) bool {
	if strings.TrimSpace(req.Workspace) == "" {
		return false
	}
	if req.IncludeProject != nil && !*req.IncludeProject {
		return false
	}
	switch req.Action {
	case "commit-msg", "code-review", "inline-edit":
		return false
	default:
		return true
	}
}

func systemPromptForAction(action string, hasWorkspace bool, prompt ...string) string {
	if action == "commit-msg" {
		if len(prompt) > 0 && wantsChineseCommit(prompt[0]) {
			return "你是一名资深研发工程师，正在使用类似京东 DevHelper / JoyCode 的规范生成 Git Commit Message。请严格使用 Conventional Commits 格式（如 feat(scope): 简明中文描述），主题与正文使用地道简洁的简体中文，保留类名、方法名与文件名原样。仅输出最终提交信息纯文本，严禁包裹 Markdown 代码块（```）、严禁输出 <think> 思考标签、严禁添加任何寒暄或解释。"
		}
		return "You are a senior software engineer writing a Git commit message in Conventional Commits format (type(scope): subject). Output ONLY the raw commit message (concise subject line <= 72 chars, optional blank line and bullet points). Do NOT wrap in markdown code fences, do NOT output <think> reasoning tags, and do NOT add conversational preamble or explanations."
	}
	if hasWorkspace {
		return "You are an expert AI coding assistant directly integrated with the user's open local workspace inside MASTERBRAIN IDE. The user message includes `=== Workspace Project Context ===` containing the REAL project tree, build manifests, README, and relevant source files read directly from disk (and read-only workspace tools may also be available to inspect additional files). ALWAYS ground your answers strictly in these actual project files — NEVER claim you lack access to the local workspace and NEVER guess an unrelated language or stack."
	}
	return "You are an expert AI coding assistant inside MASTERBRAIN IDE. Give clear, accurate, concise engineering answers and put complete code edits inside fenced code blocks."
}

var reANSI = regexp.MustCompile(`\x1b\[[0-9;?]*[ -/]*[@-~]`)

func buildFullPrompt(req PromptRequest, wsPacket *WorkspaceContextPacket) string {
	var sb strings.Builder
	switch req.Action {
	case "explain":
		sb.WriteString("You are an expert senior software engineer inside MASTERBRAIN IDE. Explain the following project/code clearly, concisely, and accurately (architecture, modules, control flow, edge cases).\n\n")
	case "refactor":
		sb.WriteString("You are an expert senior software engineer inside MASTERBRAIN IDE. Refactor the provided code for better clarity, performance, and maintainability. Output the complete refactored code in a single fenced code block so the user can apply it via Diff Preview.\n\n")
	case "bugs":
		sb.WriteString("You are a strict code auditor. Analyze the provided code for bugs, race conditions, null/nil hazards, security issues, and edge cases. Provide concrete fixes in fenced code blocks.\n\n")
	case "tests":
		sb.WriteString("You are a test engineer. Write thorough unit tests (JUnit 5 for Java, pytest for Python, or idiomatic framework for the language) covering normal cases and edge cases.\n\n")
	case "commit-msg":
		if wantsChineseCommit(req.Prompt) {
			sb.WriteString("请根据以下 Git diff 生成高质量、符合京东 DevHelper / JoyCode 习惯的简体中文 Conventional Commit 提交信息（主题 <= 72 字符，可按所选风格附简洁条目）。仅输出提交信息纯文本，不要代码围栏、不要 <think> 标签、不要解释。\n\n")
		} else {
			sb.WriteString("Generate a concise, high-signal Conventional Commit message (subject line <= 72 chars + optional bullet points) for the following git diff. Output ONLY the raw commit message text without markdown code fences, <think> tags, or explanations.\n\n")
		}
	case "code-review":
		sb.WriteString("Perform a thorough IntelliJ-grade code review on the following git diff. Group findings by: Critical Bugs, Performance/Memory, Maintainability, and Positive Highlights.\n\n")
	case "sql":
		sb.WriteString("You are a database expert. Generate an accurate, optimized SQL query answering the user's request based on the provided database schema. Put the SQL in a ```sql fenced block.\n\n")
	case "inline-edit":
		sb.WriteString("You are an expert inline AI code editor inside MASTERBRAIN IDE. Edit or generate code strictly according to the user's instruction for the selected snippet / cursor insertion point. Output ONLY the clean replacement code inside a single fenced code block (```lang ... ```) with NO surrounding explanation, keeping the exact indentation style of the surrounding file.\n\n")
	case "visual-edit":
		sb.WriteString("You are an expert AI coding agent inside MASTERBRAIN IDE connected directly to the user's local project.\n")
		sb.WriteString("GUIDELINES:\n")
		sb.WriteString("1. If the user is asking a question (e.g., explaining what the project does, architecture, modules, tracing code), answer clearly and accurately grounded in the real workspace files below — do NOT fabricate unnecessary file edit blocks.\n")
		sb.WriteString("2. When the user asks to modify or create files:\n")
		sb.WriteString("   - First write a crisp 1-3 line summary of your plan.\n")
		sb.WriteString("   - For EACH file you modify or create, output a fenced code block whose header uses the exact language and workspace-relative path of the target project, e.g. ```<lang>:<relative/path/to/file> (you may also use <<<<<<< SEARCH / ======= / >>>>>>> REPLACE blocks inside it for surgical edits).\n")
		sb.WriteString("   - Ensure all code matches the project's actual language/tech stack and compiles cleanly with zero placeholders.\n\n")
	}

	if wsPacket != nil && strings.TrimSpace(wsPacket.Prompt) != "" {
		sb.WriteString(wsPacket.Prompt)
		sb.WriteString("\n")
	}

	if len(req.Attachments) > 0 {
		sb.WriteString("=== Attached IDE Context ===\n")
		for _, att := range req.Attachments {
			content := att.Content
			maxLen := 24000
			if att.Kind == "git-diff" || req.Action == "commit-msg" {
				maxLen = 48000
			}
			if len(content) > maxLen {
				content = content[:maxLen] + "\n... [truncated]"
			}
			sb.WriteString(fmt.Sprintf("\n--- [%s] %s (%s) ---\n%s\n", att.Kind, att.Title, att.Path, content))
		}
		sb.WriteString("\n")
	}

	if (wsPacket != nil && strings.TrimSpace(wsPacket.Prompt) != "") || len(req.Attachments) > 0 {
		sb.WriteString("=== User Request ===\n")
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

	var wsPacket *WorkspaceContextPacket
	workspaceForTools := ""
	if shouldAttachWorkspaceContext(req) {
		var attachedPaths []string
		for _, att := range req.Attachments {
			if att.Path != "" {
				attachedPaths = append(attachedPaths, att.Path)
			}
		}
		wsPacket = BuildWorkspaceContext(req.Workspace, req.Prompt, attachedPaths)
		if wsPacket != nil {
			workspaceForTools = wsPacket.Summary.WorkspaceRoot
			if metaBytes, err := json.Marshal(wsPacket.Summary); err == nil {
				send("context", string(metaBytes))
			}
		}
	}

	fullPrompt := buildFullPrompt(req, wsPacket)
	sysPrompt := systemPromptForAction(req.Action, wsPacket != nil, req.Prompt)

	if prov.Mode == "http" {
		if isAnthropicProvider(prov) {
			m.streamAnthropic(r.Context(), prov, req.History, sysPrompt, fullPrompt, workspaceForTools, send)
		} else {
			m.streamHTTP(r.Context(), prov, req.History, sysPrompt, fullPrompt, workspaceForTools, send)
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
				m.streamAnthropic(r.Context(), prov, req.History, sysPrompt, fullPrompt, workspaceForTools, send)
			} else {
				m.streamHTTP(r.Context(), prov, req.History, sysPrompt, fullPrompt, workspaceForTools, send)
			}
			return
		}
		hint := ""
		switch prov.ID {
		case "claude":
			hint = "安装 Claude Code CLI (`npm i -g @anthropic-ai/claude-code`) 或填写 Anthropic API Key，也可点右上角「免Key」直接登录 claude.ai。"
		case "codex":
			hint = "安装 Codex Desktop / CLI (`npm i -g @openai/codex && codex login`) 或填写 OpenAI API Key，也可点右上角「免Key」直接登录 ChatGPT。"
		case "antigravity":
			hint = "安装 Antigravity Desktop / `agy` / Gemini CLI (`npm i -g @google/gemini-cli`) 或填写 Gemini API Key，也可点右上角「免Key」。"
		default:
			hint = fmt.Sprintf("请安装 `%s` 并登录一次，或切换其他云端模型 / 「免Key」。", prov.Command)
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
	avoidHugeArgv := runtime.GOOS == "windows" && len(fullPrompt) > 12000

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
		if avoidHugeArgv {
			// Prevent Windows 32KB CreateProcess command-line overflow by passing full prompt on stdin
			args = append(args, "-p", req.Prompt)
			replacedPrompt = true
			useStdin = true
		} else {
			args = append(args, "-p", fullPrompt)
			replacedPrompt = true
			useStdin = false
		}
	default:
		for _, a := range prov.ArgsTemplate {
			if strings.Contains(a, "{{prompt}}") {
				if avoidHugeArgv {
					args = append(args, strings.ReplaceAll(a, "{{prompt}}", req.Prompt))
					useStdin = true
				} else {
					args = append(args, strings.ReplaceAll(a, "{{prompt}}", fullPrompt))
				}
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
	sysproc.HideWindow(cmd)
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
		var pending []byte
		filter := newInlineMarkupFilter(send)
		for {
			n, err := stdout.Read(buf)
			if n > 0 {
				pending = append(pending, buf[:n]...)
				// Preserve trailing incomplete multi-byte UTF-8 sequence across chunk boundaries
				validEnd := len(pending)
				for validEnd > 0 && validEnd > len(pending)-utf8.UTFMax {
					if utf8.Valid(pending[:validEnd]) {
						break
					}
					validEnd--
				}
				if validEnd > 0 {
					cleaned := reANSI.ReplaceAllString(string(pending[:validEnd]), "")
					pending = append([]byte(nil), pending[validEnd:]...)
					if cleaned != "" {
						mu.Lock()
						filter.Write(cleaned)
						mu.Unlock()
					}
				}
			}
			if err != nil {
				mu.Lock()
				if len(pending) > 0 {
					filter.Write(reANSI.ReplaceAllString(string(pending), ""))
				}
				filter.Flush()
				mu.Unlock()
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

func (m *Manager) streamAnthropic(ctx context.Context, prov *ProviderConfig, history []ChatTurn, sysPrompt string, fullPrompt string, workspaceRoot string, send func(evt, text string)) {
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
	messages := make([]map[string]interface{}, 0, len(history)+6)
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
			messages = append(messages, map[string]interface{}{"role": h.Role, "content": c})
		}
	}
	messages = append(messages, map[string]interface{}{"role": "user", "content": fullPrompt})

	model := strings.TrimSpace(prov.Model)
	if model == "" {
		model = "claude-sonnet-4-6"
	}
	if strings.TrimSpace(sysPrompt) == "" {
		sysPrompt = systemPromptForAction("", workspaceRoot != "")
	}

	client := netproxy.NewClient(5 * time.Minute)
	useTools := workspaceRoot != ""
	toolsDef := workspaceToolDefinitionsAnthropic()

	const maxToolRounds = 6
	for round := 0; round < maxToolRounds; round++ {
		payload := map[string]interface{}{
			"model":      model,
			"max_tokens": 8192,
			"stream":     true,
			"system":     sysPrompt,
			"messages":   messages,
		}
		if useTools && round < maxToolRounds-1 {
			payload["tools"] = toolsDef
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

		resp, err := client.Do(req)
		if err != nil {
			send("error", "Anthropic HTTP request failed: "+err.Error())
			send("done", "")
			return
		}

		if resp.StatusCode >= 400 {
			b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
			resp.Body.Close()
			if useTools && round == 0 && (resp.StatusCode == 400 || resp.StatusCode == 422) {
				useTools = false
				round--
				continue
			}
			send("error", fmt.Sprintf("Anthropic 返回 HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(b))))
			send("done", "")
			return
		}

		var roundText strings.Builder
		filter := newInlineMarkupFilter(send)
		type anthropicToolBlock struct {
			ID   string
			Name string
			Args strings.Builder
		}
		activeBlocks := map[int]*anthropicToolBlock{}
		var orderedBlocks []*anthropicToolBlock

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
				Type         string `json:"type"`
				Index        int    `json:"index"`
				ContentBlock struct {
					Type string `json:"type"`
					ID   string `json:"id"`
					Name string `json:"name"`
				} `json:"content_block"`
				Delta struct {
					Type        string `json:"type"`
					Text        string `json:"text"`
					Thinking    string `json:"thinking"`
					PartialJSON string `json:"partial_json"`
				} `json:"delta"`
			}
			if json.Unmarshal([]byte(data), &ev) != nil {
				continue
			}
			switch ev.Type {
			case "content_block_start":
				if ev.ContentBlock.Type == "tool_use" && ev.ContentBlock.Name != "" {
					blk := &anthropicToolBlock{
						ID:   ev.ContentBlock.ID,
						Name: ev.ContentBlock.Name,
					}
					if blk.ID == "" {
						blk.ID = fmt.Sprintf("toolu_%d_%d", round, ev.Index)
					}
					activeBlocks[ev.Index] = blk
					orderedBlocks = append(orderedBlocks, blk)
				}
			case "content_block_delta":
				if ev.Delta.Thinking != "" {
					send("thinking", ev.Delta.Thinking)
				}
				if ev.Delta.Text != "" {
					roundText.WriteString(ev.Delta.Text)
					filter.Write(ev.Delta.Text)
				}
				if ev.Delta.PartialJSON != "" {
					if blk, ok := activeBlocks[ev.Index]; ok {
						blk.Args.WriteString(ev.Delta.PartialJSON)
					}
				}
			}
		}
		filter.Flush()
		resp.Body.Close()

		if workspaceRoot == "" {
			break
		}

		// Native Anthropic tool_use blocks
		if len(orderedBlocks) > 0 {
			assistantBlocks := make([]map[string]interface{}, 0, len(orderedBlocks)+1)
			if prose := filter.CleanProse(); prose != "" {
				assistantBlocks = append(assistantBlocks, map[string]interface{}{"type": "text", "text": prose})
			}
			userToolResults := make([]map[string]interface{}, 0, len(orderedBlocks))
			for _, blk := range orderedBlocks {
				var inputObj map[string]interface{}
				rawArgs := strings.TrimSpace(blk.Args.String())
				if rawArgs == "" {
					rawArgs = "{}"
				}
				if json.Unmarshal([]byte(rawArgs), &inputObj) != nil || inputObj == nil {
					inputObj = map[string]interface{}{}
				}
				assistantBlocks = append(assistantBlocks, map[string]interface{}{
					"type":  "tool_use",
					"id":    blk.ID,
					"name":  blk.Name,
					"input": inputObj,
				})
				toolOut, label := ExecuteWorkspaceTool(workspaceRoot, blk.Name, rawArgs)
				send("tool", label)
				userToolResults = append(userToolResults, map[string]interface{}{
					"type":        "tool_result",
					"tool_use_id": blk.ID,
					"content":     toolOut,
				})
			}
			messages = append(messages,
				map[string]interface{}{"role": "assistant", "content": assistantBlocks},
				map[string]interface{}{"role": "user", "content": userToolResults},
			)
			continue
		}

		// Fallback: parse text-embedded XML/DSML tool calls if an Anthropic-compat proxy emitted them in text
		textCalls := parseTextToolCalls(roundText.String())
		if len(textCalls) == 0 {
			break
		}
		var obs strings.Builder
		obs.WriteString("=== Workspace Tool Execution Results ===\n")
		for _, tc := range textCalls {
			toolOut, label := ExecuteWorkspaceTool(workspaceRoot, tc.Name, tc.ArgsJSON)
			send("tool", label)
			obs.WriteString(fmt.Sprintf("\n[Tool: %s(%s)]\n%s\n", tc.Name, tc.ArgsJSON, toolOut))
		}
		obs.WriteString("\nBased on these real workspace tool results, answer the user's original question directly and concisely (cite exact file paths, classes, methods, and line numbers).")
		asstContent := filter.CleanProse()
		if asstContent == "" {
			asstContent = "I have invoked the workspace inspection tools."
		}
		messages = append(messages,
			map[string]interface{}{"role": "assistant", "content": asstContent},
			map[string]interface{}{"role": "user", "content": obs.String()},
		)
	}
	send("done", "")
}

type streamedToolCall struct {
	ID   string
	Name string
	Args strings.Builder
}

func (m *Manager) streamHTTP(ctx context.Context, prov *ProviderConfig, history []ChatTurn, sysPrompt string, fullPrompt string, workspaceRoot string, send func(evt, text string)) {
	if prov.BaseURL == "" {
		send("error", "Base URL is required for HTTP provider")
		send("done", "")
		return
	}
	apiKey := prov.effectiveAPIKey()
	if prov.RequiresKey && apiKey == "" {
		send("error", fmt.Sprintf("请先登录并配置 %s 的 API Key（点击上方「免Key」或「快速登录 / 获取 Key」即可 10 秒接入）。", prov.Name))
		send("done", "")
		return
	}

	if strings.TrimSpace(sysPrompt) == "" {
		sysPrompt = systemPromptForAction("", workspaceRoot != "")
	}
	messages := make([]map[string]interface{}, 0, len(history)+8)
	messages = append(messages, map[string]interface{}{
		"role":    "system",
		"content": sysPrompt,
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
			messages = append(messages, map[string]interface{}{"role": h.Role, "content": c})
		}
	}
	messages = append(messages, map[string]interface{}{"role": "user", "content": fullPrompt})

	endpoint := strings.TrimRight(prov.BaseURL, "/") + "/chat/completions"
	client := netproxy.NewClient(5 * time.Minute)
	useTools := workspaceRoot != "" && modelSupportsWorkspaceTools(prov)
	toolsDef := workspaceToolDefinitionsOpenAI()

	const maxToolRounds = 6
	for round := 0; round < maxToolRounds; round++ {
		payload := map[string]interface{}{
			"model":    prov.Model,
			"stream":   true,
			"messages": messages,
		}
		if useTools && round < maxToolRounds-1 {
			payload["tools"] = toolsDef
			payload["tool_choice"] = "auto"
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

		resp, err := client.Do(req)
		if err != nil {
			send("error", "HTTP request failed: "+err.Error())
			send("done", "")
			return
		}

		if resp.StatusCode >= 400 {
			b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
			resp.Body.Close()
			// Automatic zero-breakage fallback if a provider/proxy rejects OpenAI tools schema or role:"tool"
			if useTools && (resp.StatusCode == 400 || resp.StatusCode == 422) {
				useTools = false
				messages = flattenToolMessagesToObservation(messages)
				round--
				continue
			}
			send("error", fmt.Sprintf("%s 返回 HTTP %d: %s", prov.Name, resp.StatusCode, strings.TrimSpace(string(b))))
			send("done", "")
			return
		}

		var roundText strings.Builder
		var roundThinking strings.Builder
		filter := newInlineMarkupFilter(send)
		var toolCalls []*streamedToolCall
		ensureTool := func(idx int) *streamedToolCall {
			if idx < 0 {
				idx = 0
			}
			for len(toolCalls) <= idx {
				toolCalls = append(toolCalls, &streamedToolCall{})
			}
			return toolCalls[idx]
		}

		// Support both SSE streaming AND non-streaming JSON fallback (some proxies ignore stream:true)
		ct := strings.ToLower(resp.Header.Get("Content-Type"))
		if strings.Contains(ct, "application/json") && !strings.Contains(ct, "event-stream") {
			var full struct {
				Choices []struct {
					Message struct {
						Content          string `json:"content"`
						ReasoningContent string `json:"reasoning_content"`
						ToolCalls        []struct {
							ID       string `json:"id"`
							Function struct {
								Name      string `json:"name"`
								Arguments string `json:"arguments"`
							} `json:"function"`
						} `json:"tool_calls"`
					} `json:"message"`
				} `json:"choices"`
			}
			if err := json.NewDecoder(resp.Body).Decode(&full); err == nil && len(full.Choices) > 0 {
				msg := full.Choices[0].Message
				if msg.ReasoningContent != "" {
					roundThinking.WriteString(msg.ReasoningContent)
					send("thinking", msg.ReasoningContent)
				}
				if msg.Content != "" {
					roundText.WriteString(msg.Content)
					filter.Write(msg.Content)
				}
				for i, tc := range msg.ToolCalls {
					entry := ensureTool(i)
					entry.ID = tc.ID
					entry.Name = tc.Function.Name
					entry.Args.WriteString(tc.Function.Arguments)
				}
			}
			filter.Flush()
			resp.Body.Close()
		} else {
			sc := bufio.NewScanner(resp.Body)
			sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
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
							ToolCalls        []struct {
								Index    int    `json:"index"`
								ID       string `json:"id"`
								Function struct {
									Name      string `json:"name"`
									Arguments string `json:"arguments"`
								} `json:"function"`
							} `json:"tool_calls"`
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
					roundThinking.WriteString(rc)
					send("thinking", rc)
				} else if rc := ch.Delta.Reasoning; rc != "" {
					roundThinking.WriteString(rc)
					send("thinking", rc)
				} else if rc := ch.Message.ReasoningContent; rc != "" {
					roundThinking.WriteString(rc)
					send("thinking", rc)
				}
				for _, tc := range ch.Delta.ToolCalls {
					entry := ensureTool(tc.Index)
					if tc.ID != "" {
						entry.ID = tc.ID
					}
					if tc.Function.Name != "" {
						entry.Name += tc.Function.Name
					}
					if tc.Function.Arguments != "" {
						entry.Args.WriteString(tc.Function.Arguments)
					}
				}
				txt := ch.Delta.Content
				if txt == "" {
					txt = ch.Message.Content
				}
				if txt == "" {
					continue
				}
				roundText.WriteString(txt)
				// Route <think>...</think> into thinking channel & suppress raw DSML/XML tool tags cleanly
				filter.Write(txt)
			}
			filter.Flush()
			resp.Body.Close()
		}

		if workspaceRoot == "" {
			break
		}

		// 1. Standard OpenAI structured delta.tool_calls
		var validCalls []*streamedToolCall
		for idx, tc := range toolCalls {
			if strings.TrimSpace(tc.Name) != "" {
				if tc.ID == "" {
					tc.ID = fmt.Sprintf("call_%d_%d", round, idx)
				}
				validCalls = append(validCalls, tc)
			}
		}
		if len(validCalls) > 0 {
			asstToolCalls := make([]map[string]interface{}, 0, len(validCalls))
			for _, tc := range validCalls {
				asstToolCalls = append(asstToolCalls, map[string]interface{}{
					"id":   tc.ID,
					"type": "function",
					"function": map[string]interface{}{
						"name":      tc.Name,
						"arguments": tc.Args.String(),
					},
				})
			}
			asstMsg := map[string]interface{}{
				"role":       "assistant",
				"content":    filter.CleanProse(),
				"tool_calls": asstToolCalls,
			}
			// Preserve reasoning_content for DeepSeek V3.2 / V4 / thinking-mode tool loops
			if rt := roundThinking.String(); rt != "" {
				asstMsg["reasoning_content"] = rt
			}
			messages = append(messages, asstMsg)
			for _, tc := range validCalls {
				toolOut, label := ExecuteWorkspaceTool(workspaceRoot, tc.Name, tc.Args.String())
				send("tool", label)
				messages = append(messages, map[string]interface{}{
					"role":         "tool",
					"tool_call_id": tc.ID,
					"name":         tc.Name,
					"content":      toolOut,
				})
			}
			continue
		}

		// 2. Text-embedded tool calls (DeepSeek V4 Flash <｜DSML｜calls>, Qwen/MiniMax <tool_call>, XML <function_calls>)
		textCalls := parseTextToolCalls(roundText.String())
		if len(textCalls) == 0 {
			break
		}
		var obs strings.Builder
		obs.WriteString("=== Workspace Tool Execution Results ===\n")
		for _, tc := range textCalls {
			toolOut, label := ExecuteWorkspaceTool(workspaceRoot, tc.Name, tc.ArgsJSON)
			send("tool", label)
			obs.WriteString(fmt.Sprintf("\n[Tool: %s(%s)]\n%s\n", tc.Name, tc.ArgsJSON, toolOut))
		}
		obs.WriteString("\nNow continue and directly answer the user's original question in clear Chinese/Markdown grounded in the actual file contents above (cite exact file paths, interface/class/method names, and line numbers). Only invoke another tool if critical details are still missing.")

		hadProse := filter.CleanProse() != ""
		asstProse := filter.CleanProse()
		if asstProse == "" {
			asstProse = "正在查询项目源码以定位相关实现。"
		}
		messages = append(messages,
			map[string]interface{}{"role": "assistant", "content": asstProse},
			map[string]interface{}{"role": "user", "content": obs.String()},
		)
		// Add a clean newline separator in UI if round 1 streamed visible prose before calling tools
		if hadProse {
			send("chunk", "\n\n")
		}
	}
	send("done", "")
}

// flattenToolMessagesToObservation rewrites OpenAI assistant(tool_calls) + role:"tool" messages
// into universally compatible assistant + user observation messages when an upstream proxy returns HTTP 400/422.
func flattenToolMessagesToObservation(msgs []map[string]interface{}) []map[string]interface{} {
	out := make([]map[string]interface{}, 0, len(msgs))
	for _, m := range msgs {
		role, _ := m["role"].(string)
		if role == "tool" {
			name, _ := m["name"].(string)
			content, _ := m["content"].(string)
			out = append(out, map[string]interface{}{
				"role":    "user",
				"content": fmt.Sprintf("[Workspace Tool Result: %s]\n%s\n\nPlease answer the user's question directly based on this result.", name, content),
			})
			continue
		}
		if role == "assistant" && m["tool_calls"] != nil {
			prose, _ := m["content"].(string)
			if strings.TrimSpace(prose) == "" {
				prose = "正在查询项目源码以定位相关实现。"
			}
			out = append(out, map[string]interface{}{
				"role":    "assistant",
				"content": prose,
			})
			continue
		}
		out = append(out, m)
	}
	return out
}

func emitTextWithThinkTags(txt string, inThink *bool, send func(evt, text string)) {
	f := &inlineMarkupFilter{send: send, inThink: *inThink}
	f.Write(txt)
	f.Flush()
	*inThink = f.inThink
}

type ModelsResult struct {
	OK           bool               `json:"ok"`
	Live         bool               `json:"live"`
	Source       string             `json:"source"` // "remote-api", "models.dev", "openrouter", "ollama-local", "preset-catalog"
	Models       []string           `json:"models"`
	ModelDetails []ModelCatalogItem `json:"modelDetails,omitempty"`
	SyncedAt     string             `json:"syncedAt,omitempty"`
	Message      string             `json:"message"`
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

// FetchModels pulls the live list of available models using the 4-tier discovery pipeline
// (direct upstream /models -> local CLI -> zero-key live global registry -> fresh presets).
func (m *Manager) FetchModels(ctx context.Context, cfg ProviderConfig) ModelsResult {
	return m.FetchModelsWithOptions(ctx, cfg, false)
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
