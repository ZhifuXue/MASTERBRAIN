package server

import (
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"jetlite-core/internal/ai"
	"jetlite-core/internal/compare"
	"jetlite-core/internal/db"
	"jetlite-core/internal/diagnostics"
	"jetlite-core/internal/git"
	"jetlite-core/internal/jetbrains"
	"jetlite-core/internal/netproxy"
	"jetlite-core/internal/sysproc"
	"jetlite-core/internal/toolchain"
	"jetlite-core/internal/updater"
	"jetlite-core/internal/workspace"
)

type Server struct {
	Token     string
	StartTime time.Time
	StaticDir string

	WS        *workspace.Manager
	Git       *git.Engine
	DB        *db.Manager
	JB        *jetbrains.Manager
	Run       *toolchain.RunnerManager
	PyConsole *toolchain.PythonConsoleManager
	AI        *ai.Manager
	Updater   *updater.Manager

	gitMu         sync.RWMutex
	activeGitRepo string

	upgrader websocket.Upgrader
}

func New(initialWorkspace, token, staticDir string) *Server {
	// Guarantee deterministic MIME types even when Windows Registry overrides .js as text/plain
	_ = mime.AddExtensionType(".js", "application/javascript; charset=utf-8")
	_ = mime.AddExtensionType(".mjs", "application/javascript; charset=utf-8")
	_ = mime.AddExtensionType(".css", "text/css; charset=utf-8")
	_ = mime.AddExtensionType(".html", "text/html; charset=utf-8")
	_ = mime.AddExtensionType(".htm", "text/html; charset=utf-8")
	_ = mime.AddExtensionType(".md", "text/markdown; charset=utf-8")
	_ = mime.AddExtensionType(".svg", "image/svg+xml")
	_ = mime.AddExtensionType(".png", "image/png")
	_ = mime.AddExtensionType(".jpg", "image/jpeg")
	_ = mime.AddExtensionType(".jpeg", "image/jpeg")
	_ = mime.AddExtensionType(".gif", "image/gif")
	_ = mime.AddExtensionType(".webp", "image/webp")
	_ = mime.AddExtensionType(".ico", "image/x-icon")
	_ = mime.AddExtensionType(".wasm", "application/wasm")
	_ = mime.AddExtensionType(".json", "application/json; charset=utf-8")
	_ = mime.AddExtensionType(".ttf", "font/ttf")
	_ = mime.AddExtensionType(".woff2", "font/woff2")

	wsMgr := workspace.NewManager(initialWorkspace)
	cfgDir := wsMgr.ConfigDir()
	gitEng := git.NewEngine()
	if gp := strings.TrimSpace(wsMgr.State().GitPath); gp != "" {
		gitEng.GitBin = gp
	}
	updMgr := updater.NewManager(cfgDir)
	if os.Getenv("MASTERBRAIN_DISABLE_AUTO_UPDATE_POLL") != "1" && os.Getenv("MASTERBRAIN_E2E_CLEAN_BOOT") != "1" {
		updMgr.StartHourlyAutoCheck(10 * time.Minute)
	}
	srv := &Server{
		Token:     token,
		StartTime: time.Now(),
		StaticDir: staticDir,
		WS:        wsMgr,
		Git:       gitEng,
		DB:        db.NewManager(cfgDir),
		JB:        jetbrains.NewManager(cfgDir),
		Run:       toolchain.NewRunnerManager(cfgDir),
		PyConsole: toolchain.NewPythonConsoleManager(),
		AI:        ai.NewManager(cfgDir),
		Updater:   updMgr,
		upgrader: websocket.Upgrader{
			CheckOrigin: func(r *http.Request) bool { return true },
		},
	}
	if root := wsMgr.Root(); root != "" {
		srv.applyWorkspaceIdeaConfig(root)
	}
	return srv
}

func (s *Server) Close() {
	if s.Run != nil {
		s.Run.StopAll()
	}
	if s.PyConsole != nil {
		s.PyConsole.Close()
	}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	// Health & live memory metrics
	mux.HandleFunc("/api/health", s.handleHealth)
	mux.HandleFunc("/api/metrics", s.handleMetrics)

	// Workspace, files, tree, search, symbols, bookmarks, state, seamless session snapshot
	mux.HandleFunc("/api/workspace/info", s.handleWorkspaceInfo)
	mux.HandleFunc("/api/workspace/open", s.handleWorkspaceOpen)
	mux.HandleFunc("/api/workspace/close", s.handleWorkspaceClose)
	mux.HandleFunc("/api/workspace/recent", s.handleWorkspaceRecent)
	mux.HandleFunc("/api/workspace/session", s.handleWorkspaceSession)
	mux.HandleFunc("/api/workspace/create-project", s.handleWorkspaceCreateProject)
	mux.HandleFunc("/api/workspace/state", s.handleWorkspaceState)
	mux.HandleFunc("/api/workspace/state/reset", s.handleWorkspaceStateReset)
	mux.HandleFunc("/api/workspace/drives", s.handleWorkspaceDrives)
	mux.HandleFunc("/api/project/model", s.handleProjectModel)
	mux.HandleFunc("/api/project/compile", s.handleProjectCompile)
	mux.HandleFunc("/api/workspace/mark-dir", s.handleWorkspaceMarkDir)
	mux.HandleFunc("/api/fs/tree", s.handleFSTree)
	mux.HandleFunc("/api/fs/read", s.handleFSRead)
	mux.HandleFunc("/api/fs/write", s.handleFSWrite)
	mux.HandleFunc("/api/fs/create", s.handleFSCreate)
	mux.HandleFunc("/api/fs/rename", s.handleFSRename)
	mux.HandleFunc("/api/fs/copy", s.handleFSCopy)
	mux.HandleFunc("/api/fs/reveal", s.handleFSReveal)
	mux.HandleFunc("/api/fs/delete", s.handleFSDelete)
	mux.HandleFunc("/api/fs/format", s.handleFSFormat)
	mux.HandleFunc("/api/workspace/todos", s.handleWorkspaceTodos)
	mux.HandleFunc("/api/history/list", s.handleHistoryList)
	mux.HandleFunc("/api/history/read", s.handleHistoryRead)
	mux.HandleFunc("/api/history/restore", s.handleHistoryRestore)
	mux.HandleFunc("/api/history/label", s.handleHistoryLabel)
	mux.HandleFunc("/api/diagnostics/check", s.handleDiagnosticsCheck)
	mux.HandleFunc("/api/search/grep", s.handleSearchGrep)
	mux.HandleFunc("/api/search/replace", s.handleSearchReplace)
	mux.HandleFunc("/api/search/everywhere", s.handleSearchEverywhere)
	mux.HandleFunc("/api/symbols/outline", s.handleSymbolsOutline)
	mux.HandleFunc("/api/symbols/definition", s.handleSymbolsDefinition)
	mux.HandleFunc("/api/symbols/implementations", s.handleSymbolsImplementations)
	mux.HandleFunc("/api/symbols/gutter-nav", s.handleSymbolsGutterNav)
	mux.HandleFunc("/api/symbols/gutter-run", s.handleSymbolsGutterRun)
	mux.HandleFunc("/api/symbols/usages", s.handleSymbolsUsages)
	mux.HandleFunc("/api/workspace/code-action", s.handleWorkspaceCodeAction)
	mux.HandleFunc("/api/refactor/rename", s.handleRefactorRename)
	mux.HandleFunc("/api/scratches", s.handleScratches)
	mux.HandleFunc("/api/bookmarks", s.handleBookmarks)

	// Git Engine
	mux.HandleFunc("/api/git/repos", s.handleGitRepos)
	mux.HandleFunc("/api/git/select-repo", s.handleGitSelectRepo)
	mux.HandleFunc("/api/git/clone", s.handleGitClone)
	mux.HandleFunc("/api/git/config", s.handleGitConfig)
	mux.HandleFunc("/api/git/status", s.handleGitStatus)
	mux.HandleFunc("/api/git/init", s.handleGitInit)
	mux.HandleFunc("/api/git/stage", s.handleGitStage)
	mux.HandleFunc("/api/git/unstage", s.handleGitUnstage)
	mux.HandleFunc("/api/git/discard", s.handleGitDiscard)
	mux.HandleFunc("/api/git/commit", s.handleGitCommit)
	mux.HandleFunc("/api/git/diff", s.handleGitDiff)
	mux.HandleFunc("/api/git/diff-all", s.handleGitDiffAll)
	mux.HandleFunc("/api/git/draft-commit-msg", s.handleGitDraftCommitMsg)
	mux.HandleFunc("/api/git/apply-hunk", s.handleGitApplyHunk)
	mux.HandleFunc("/api/git/branches", s.handleGitBranches)
	mux.HandleFunc("/api/git/checkout", s.handleGitCheckout)
	mux.HandleFunc("/api/git/smart-checkout", s.handleGitSmartCheckout)
	mux.HandleFunc("/api/git/branch-op", s.handleGitBranchOp)
	mux.HandleFunc("/api/git/smart-op", s.handleGitSmartOp)
	mux.HandleFunc("/api/git/pull", s.handleGitPull)
	mux.HandleFunc("/api/git/compare-branches", s.handleGitCompareBranches)
	mux.HandleFunc("/api/git/branch-file-diff", s.handleGitBranchFileDiff)
	mux.HandleFunc("/api/git/log", s.handleGitLog)
	mux.HandleFunc("/api/git/commit-files", s.handleGitCommitFiles)
	mux.HandleFunc("/api/git/commit-diff", s.handleGitCommitDiff)
	mux.HandleFunc("/api/git/blame", s.handleGitBlame)
	mux.HandleFunc("/api/git/stash", s.handleGitStash)
	mux.HandleFunc("/api/git/stash-files", s.handleGitStashFiles)
	mux.HandleFunc("/api/git/stash-diff", s.handleGitStashDiff)
	mux.HandleFunc("/api/git/changelist", s.handleGitChangelist)
	mux.HandleFunc("/api/git/conflicts", s.handleGitConflicts)
	mux.HandleFunc("/api/git/resolve-conflict", s.handleGitResolveConflict)
	mux.HandleFunc("/api/git/remotes", s.handleGitRemotes)
	mux.HandleFunc("/api/git/tags", s.handleGitTags)
	mux.HandleFunc("/api/git/gitignore", s.handleGitGitIgnore)
	mux.HandleFunc("/api/git/compare-revision", s.handleGitCompareRevision)
	mux.HandleFunc("/api/git/patch", s.handleGitPatch)

	// Beyond Compare Engine
	mux.HandleFunc("/api/compare/folders", s.handleCompareFolders)
	mux.HandleFunc("/api/compare/sync", s.handleCompareSync)
	mux.HandleFunc("/api/compare/text", s.handleCompareText)
	mux.HandleFunc("/api/compare/hex", s.handleCompareHex)

	// Database Client (MySQL/MariaDB, PostgreSQL, SQLite) + Deep IDE Fusion
	mux.HandleFunc("/api/db/connections", s.handleDBConnections)
	mux.HandleFunc("/api/db/parse-url", s.handleDBParseURL)
	mux.HandleFunc("/api/db/test", s.handleDBTest)
	mux.HandleFunc("/api/db/schema", s.handleDBSchema)
	mux.HandleFunc("/api/db/columns", s.handleDBColumns)
	mux.HandleFunc("/api/db/ddl", s.handleDBDDL)
	mux.HandleFunc("/api/db/query", s.handleDBQuery)
	mux.HandleFunc("/api/db/row-edit", s.handleDBRowEdit)
	mux.HandleFunc("/api/db/export", s.handleDBExport)
	mux.HandleFunc("/api/db/import-idea", s.handleDBImportIdea)
	mux.HandleFunc("/api/db/import-jetbrains", s.handleDBImportJetBrains)
	mux.HandleFunc("/api/db/autodiscover", s.handleDBAutoDiscover)
	mux.HandleFunc("/api/db/databases", s.handleDBDatabases)
	mux.HandleFunc("/api/db/switch-database", s.handleDBSwitchDatabase)
	mux.HandleFunc("/api/db/table-meta", s.handleDBTableMeta)
	mux.HandleFunc("/api/db/build-url", s.handleDBBuildURL)
	mux.HandleFunc("/api/db/probe-databases", s.handleDBProbeDatabases)
	mux.HandleFunc("/api/db/tx", s.handleDBTx)
	mux.HandleFunc("/api/db/objects", s.handleDBObjects)
	mux.HandleFunc("/api/db/design-table", s.handleDBDesignTable)
	mux.HandleFunc("/api/db/explain", s.handleDBExplain)
	mux.HandleFunc("/api/db/er-diagram", s.handleDBERDiagram)
	mux.HandleFunc("/api/db/server-monitor", s.handleDBServerMonitor)
	mux.HandleFunc("/api/db/kill-session", s.handleDBKillSession)
	mux.HandleFunc("/api/db/dump", s.handleDBDump)
	mux.HandleFunc("/api/db/import-sql", s.handleDBImportSQL)
	mux.HandleFunc("/api/db/generate-mock", s.handleDBGenerateMock)
	mux.HandleFunc("/api/db/generate-code", s.handleDBGenerateCode)
	mux.HandleFunc("/api/db/saved-queries", s.handleDBSavedQueries)
	mux.HandleFunc("/api/db/schema-summary", s.handleDBSchemaSummary)
	mux.HandleFunc("/api/db/check-safety", s.handleDBCheckSafety)
	mux.HandleFunc("/api/db/table-ops", s.handleDBTableOps)
	mux.HandleFunc("/api/db/import-data", s.handleDBImportData)
	mux.HandleFunc("/api/db/schema-diff", s.handleDBSchemaDiff)
	mux.HandleFunc("/api/db/search-data", s.handleDBSearchData)
	mux.HandleFunc("/api/db/column-stats", s.handleDBColumnStats)
	mux.HandleFunc("/api/db/batch-edit", s.handleDBBatchEdit)

	// Maven, Gradle, Python Pro, WebStorm Node/npm, Test Runner, Run Configurations, Terminal PTY, LSP, Local Ports
	mux.HandleFunc("/api/maven/inspect", s.handleMavenInspect)
	mux.HandleFunc("/api/maven/settings", s.handleMavenSettings)
	mux.HandleFunc("/api/maven/init-settings", s.handleMavenInitSettings)
	mux.HandleFunc("/api/maven/sync-jetbrains", s.handleMavenSyncJetBrains)
	mux.HandleFunc("/api/gradle/inspect", s.handleGradleInspect)
	mux.HandleFunc("/api/node/inspect", s.handleNodeInspect)
	mux.HandleFunc("/api/python/inspect", s.handlePythonInspect)
	mux.HandleFunc("/api/python/venv/create", s.handlePythonVenvCreate)
	mux.HandleFunc("/api/python/packages", s.handlePythonPackages)
	mux.HandleFunc("/api/python/console/exec", s.handlePythonConsoleExec)
	mux.HandleFunc("/api/python/console/vars", s.handlePythonConsoleVars)
	mux.HandleFunc("/api/python/console/reset", s.handlePythonConsoleReset)
	mux.HandleFunc("/api/python/notebook/read", s.handleNotebookRead)
	mux.HandleFunc("/api/python/notebook/save", s.handleNotebookSave)
	mux.HandleFunc("/api/python/notebook/exec", s.handleNotebookExec)
	mux.HandleFunc("/api/tests/discover", s.handleTestsDiscover)
	mux.HandleFunc("/api/tests/run", s.handleTestsRun)
	mux.HandleFunc("/api/run/configs", s.handleRunConfigs)
	mux.HandleFunc("/api/run/stream", s.handleRunStream)
	mux.HandleFunc("/api/run/stop", s.handleRunStop)
	mux.HandleFunc("/api/lsp/servers", s.handleLSPServers)
	mux.HandleFunc("/api/system/ports", s.handleSystemPorts)
	mux.HandleFunc("/api/system/kill-port", s.handleSystemKillPort)
	mux.HandleFunc("/api/system/doctor", s.handleSystemDoctor)
	mux.HandleFunc("/api/system/gc", s.handleSystemGC)
	mux.HandleFunc("/api/system/open-url", s.handleSystemOpenURL)
	mux.HandleFunc("/ws/terminal", s.handleTerminalWS)
	mux.HandleFunc("/ws/lsp", s.handleLSPWS)

	// JetBrains + VS Code + Eclipse Unified Ecosystem Compatibility, JCEF Plugin Host, 1-Click Migration & Marketplace
	mux.HandleFunc("/api/ecosystem/inspect", s.handleEcosystemInspect)
	mux.HandleFunc("/api/migrate/discover", s.handleMigrateDiscover)
	mux.HandleFunc("/api/migrate/run", s.handleMigrateRun)
	mux.HandleFunc("/api/plugins/install-file", s.handlePluginInstallFile)
	mux.HandleFunc("/api/plugins/activate-joycode", s.handleActivateJoyCode)
	mux.HandleFunc("/api/plugins/jcef-rpc", s.handlePluginJCEFRPC)
	mux.HandleFunc("/api/plugins/webview/", s.handlePluginWebViewAPI)
	mux.HandleFunc("/plugin-webview/", s.handlePluginWebViewPath)
	mux.HandleFunc("/api/marketplace/search", s.handleMarketplaceSearch)
	mux.HandleFunc("/api/marketplace/install", s.handleMarketplaceInstall)
	mux.HandleFunc("/api/jetbrains/idea", s.handleJetBrainsIdea)
	mux.HandleFunc("/api/jetbrains/themes", s.handleJetBrainsThemes)
	mux.HandleFunc("/api/jetbrains/import-theme", s.handleJetBrainsImportTheme)
	mux.HandleFunc("/api/jetbrains/live-templates", s.handleJetBrainsLiveTemplates)
	mux.HandleFunc("/api/jetbrains/plugins", s.handleJetBrainsPlugins)
	mux.HandleFunc("/api/jetbrains/commit-plugins", s.handleJetBrainsCommitPlugins)
	mux.HandleFunc("/api/jetbrains/http-exec", s.handleJetBrainsHTTPExec)
	mux.HandleFunc("/api/jetbrains/http-envs", s.handleJetBrainsHTTPEnvs)
	mux.HandleFunc("/api/jetbrains/reload-idea", s.handleJetBrainsReloadIdea)

	// AI Hub (Claude / Codex / Antigravity CLIs + DeepSeek / Doubao / MiniMax / Qwen / GLM / Kimi / SiliconFlow / OpenRouter / Ollama / LM Studio)
	mux.HandleFunc("/api/ai/providers", s.handleAIProviders)
	mux.HandleFunc("/api/ai/desktop-apps", s.handleAIDesktopApps)
	mux.HandleFunc("/api/ai/desktop-sync", s.handleAIDesktopSync)
	mux.HandleFunc("/api/ai/desktop-launch", s.handleAIDesktopLaunch)
	mux.HandleFunc("/api/ai/models", s.handleAIModels)
	mux.HandleFunc("/api/ai/test", s.handleAITest)
	mux.HandleFunc("/api/ai/stream", s.handleAIStream)
	mux.HandleFunc("/api/ai/workspace-context", s.handleAIWorkspaceContext)
	mux.HandleFunc("/api/ai/workspace-context-prompt", s.handleAIWorkspaceContextPrompt)
	mux.HandleFunc("/api/ai/parse-plan", s.handleAIParsePlan)
	mux.HandleFunc("/api/ai/apply-plan", s.handleAIApplyPlan)
	mux.HandleFunc("/api/ai/checkpoints", s.handleAICheckpoints)
	mux.HandleFunc("/api/ai/rollback", s.handleAIRollback)

	// Seamless Dual-Check Auto-Updater (10-Min Poll + Version & BuildTimestamp Comparison) + Live System Proxy Sync
	mux.HandleFunc("/api/system/proxy", s.handleSystemProxy)
	mux.HandleFunc("/api/update/status", s.handleUpdateStatus)
	mux.HandleFunc("/api/update/check", s.handleUpdateCheck)
	mux.HandleFunc("/api/update/download", s.handleUpdateDownload)
	mux.HandleFunc("/api/update/apply", s.handleUpdateApply)

	// WebStorm & Markdown Built-in Workspace Live Preview Server
	mux.HandleFunc("/api/preview/raw", s.handlePreviewRaw)
	mux.HandleFunc("/preview/", s.handleWorkspacePreview)

	// Optional static frontend serving
	if s.StaticDir != "" {
		fs := http.FileServer(http.Dir(s.StaticDir))
		mux.Handle("/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			clean := path.Clean("/" + r.URL.Path)
			rel := strings.TrimPrefix(clean, "/")
			p := filepath.Join(s.StaticDir, filepath.FromSlash(rel))
			if st, err := os.Stat(p); err != nil || st.IsDir() {
				if clean != "/" && !strings.HasPrefix(clean, "/assets/") {
					http.ServeFile(w, r, filepath.Join(s.StaticDir, "index.html"))
					return
				}
			}
			fs.ServeHTTP(w, r)
		}))
	}

	return s.corsAndAuth(mux)
}

func (s *Server) corsAndAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if rec := recover(); rec != nil {
				writeError(w, http.StatusInternalServerError, fmt.Sprintf("internal error: %v", rec))
			}
		}()
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-JetLite-Token")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if s.Token != "" && (strings.HasPrefix(r.URL.Path, "/api/") || strings.HasPrefix(r.URL.Path, "/ws/")) && r.URL.Path != "/api/health" {
			tok := r.Header.Get("X-JetLite-Token")
			if tok == "" {
				tok = r.URL.Query().Get("token")
			}
			if tok != s.Token {
				writeError(w, http.StatusUnauthorized, "unauthorized")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, v interface{}) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, code int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": msg})
}

func decodeJSON(r *http.Request, dst interface{}) error {
	defer r.Body.Close()
	return json.NewDecoder(io.LimitReader(r.Body, 50*1024*1024)).Decode(dst)
}

// ==================== HEALTH & METRICS ====================

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	ver := "2.1.0"
	if s.Updater != nil {
		if lv := strings.TrimSpace(s.Updater.Status().LocalVersion); lv != "" {
			ver = lv
		}
	}
	writeJSON(w, map[string]interface{}{
		"status":    "ok",
		"name":      "MASTERBRAIN Core",
		"version":   ver,
		"os":        runtime.GOOS,
		"arch":      runtime.GOARCH,
		"workspace": s.WS.Root(),
	})
}

func (s *Server) handleMetrics(w http.ResponseWriter, r *http.Request) {
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	activeBytes := ms.HeapInuse + ms.StackInuse + ms.MSpanInuse + ms.MCacheInuse
	writeJSON(w, map[string]interface{}{
		"heapAllocMB": float64(ms.HeapAlloc) / (1024 * 1024),
		"activeMB":    float64(activeBytes) / (1024 * 1024),
		"sysMB":       float64(ms.Sys) / (1024 * 1024),
		"goroutines":  runtime.NumGoroutine(),
		"uptimeSec":   int64(time.Since(s.StartTime).Seconds()),
		"os":          runtime.GOOS,
		"arch":        runtime.GOARCH,
		"cpus":        runtime.NumCPU(),
	})
}

func (s *Server) handleSystemGC(w http.ResponseWriter, r *http.Request) {
	runtime.GC()
	debug.FreeOSMemory()
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	activeBytes := ms.HeapInuse + ms.StackInuse + ms.MSpanInuse + ms.MCacheInuse
	writeJSON(w, map[string]interface{}{
		"ok":          true,
		"heapAllocMB": float64(ms.HeapAlloc) / (1024 * 1024),
		"activeMB":    float64(activeBytes) / (1024 * 1024),
		"sysMB":       float64(ms.Sys) / (1024 * 1024),
	})
}

// ==================== WORKSPACE & FS ====================

func (s *Server) handleWorkspaceInfo(w http.ResponseWriter, r *http.Request) {
	root := s.WS.Root()
	var eco *jetbrains.EcosystemReport
	var ideaInfo *jetbrains.IdeaProjectInfo
	if root != "" {
		eco = s.JB.InspectEcosystem(root)
		ideaInfo = eco.Idea
	}
	home, _ := os.UserHomeDir()
	name := ""
	if root != "" {
		name = filepath.Base(root)
		if ideaInfo != nil && strings.TrimSpace(ideaInfo.ProjectName) != "" {
			name = strings.TrimSpace(ideaInfo.ProjectName)
		}
	}
	writeJSON(w, map[string]interface{}{
		"root":               root,
		"name":               name,
		"homeDir":            home,
		"defaultProjectsDir": workspace.DefaultProjectsDir(),
		"state":              s.WS.State(),
		"idea":               ideaInfo,
		"ecosystem":          eco,
	})
}

func (s *Server) handleWorkspaceOpen(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path            string `json:"path"`
		CreateIfMissing bool   `json:"createIfMissing"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	target := strings.TrimSpace(body.Path)
	if target == "" {
		writeError(w, 400, "workspace path is required")
		return
	}
	target = filepath.Clean(filepath.FromSlash(target))
	if body.CreateIfMissing {
		if err := os.MkdirAll(target, 0755); err != nil {
			writeError(w, 400, err.Error())
			return
		}
	}
	if st, err := os.Stat(target); err == nil && !st.IsDir() {
		target = filepath.Dir(target)
	}
	if err := s.WS.SetRoot(target); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	s.setActiveGitRepo("")
	s.applyWorkspaceIdeaConfig(target)
	s.WS.WarmSearchIndexAsync()
	s.handleWorkspaceInfo(w, r)
}

// applyWorkspaceIdeaConfig directly reads and applies all native JetBrains .idea/*, *.iml,
// .editorconfig, and dataSources.xml settings whenever a workspace is opened, cloned, or restored.
func (s *Server) applyWorkspaceIdeaConfig(target string) {
	if target == "" {
		return
	}
	full := s.JB.ExtractFullIdeaProject(target)
	_, imlRoles, _ := workspace.ParseWorkspaceIMLModules(target)
	s.WS.SetIdeaProjectOverlays(full.DefaultEncoding, full.FileEncodings, imlRoles)
	s.WS.InvalidateSearchIndex()

	s.WS.UpdateState(func(cur *workspace.AppState) {
		// Project-level .idea Maven & Gradle settings override stale workspace paths when explicitly defined in .idea
		if full.Maven.MavenHome != "" {
			cur.MavenHome = full.Maven.MavenHome
		}
		if full.Maven.MavenSettingsPath != "" {
			cur.MavenSettingsPath = full.Maven.MavenSettingsPath
		}
		if full.Maven.MavenLocalRepo != "" {
			cur.MavenLocalRepo = full.Maven.MavenLocalRepo
		}
		if full.Maven.MavenVMOptions != "" {
			cur.MavenVMOptions = full.Maven.MavenVMOptions
		}
		if full.Maven.MavenOffline != nil {
			cur.MavenOffline = *full.Maven.MavenOffline
		}
		if full.HasIdeaDir && len(full.MavenActiveProfiles) > 0 {
			cur.MavenActiveProfiles = full.MavenActiveProfiles
		}
		if full.Maven.GradleHome != "" {
			cur.GradleHome = full.Maven.GradleHome
		}
		if full.Maven.GradleUserHome != "" {
			cur.GradleUserHome = full.Maven.GradleUserHome
		}
		// Auto-bind JDK / Python SDK / WebStorm Node interpreter from .idea/misc.xml & .idea/nodejs.xml
		if full.ResolvedJavaHome != "" {
			cur.JavaHome = full.ResolvedJavaHome
		}
		if full.ResolvedPythonBin != "" {
			cur.PythonInterpreter = full.ResolvedPythonBin
		}
		if full.NodeInterpreter != "" {
			cur.NodePath = full.NodeInterpreter
		}
		if full.PackageManager != "" {
			cur.PackageManager = full.PackageManager
		}
		// Project-level code style & file encoding (.idea/codeStyles/Project.xml, .idea/encodings.xml, .editorconfig)
		if full.TabSize >= 1 && full.TabSize <= 16 {
			cur.TabSize = full.TabSize
		}
		if full.InsertSpaces != nil {
			v := *full.InsertSpaces
			cur.InsertSpaces = &v
		}
		if full.DefaultEncoding != "" {
			cur.Encoding = full.DefaultEncoding
		}
		if full.DefaultEOL == "LF" || full.DefaultEOL == "CRLF" {
			cur.DefaultEOL = full.DefaultEOL
		}
		if full.TrimTrailingWS != nil {
			cur.TrimTrailingWS = *full.TrimTrailingWS
		}
		if full.PrettierOnSave {
			cur.FormatOnSave = true
		}
	})

	// Auto-import IntelliJ project-level .idea/dataSources.xml + .idea/dataSources.local.xml
	for _, ds := range jetbrains.ExtractWorkspaceIdeaDataSources(target) {
		_, _, _ = s.DB.UpsertImportedConnection(db.ConnectionConfig{
			Name:     ds.Name,
			Driver:   ds.Driver,
			Host:     ds.Host,
			Port:     ds.Port,
			Database: ds.Database,
			Username: ds.Username,
			Password: ds.Password,
			SSLMode:  ds.SSLMode,
			ReadOnly: ds.ReadOnly,
			Source:   ds.Source,
		})
	}
	// Deep-scan workspace configs (application*.yml, jdbc.properties, spring XML, .env*, docker-compose)
	if autoList, err := s.DB.AutoDiscoverProject(target, false); err == nil {
		for _, ac := range autoList {
			_, _, _ = s.DB.UpsertImportedConnection(ac.Config)
		}
	}
}

func (s *Server) handleWorkspaceCreateProject(w http.ResponseWriter, r *http.Request) {
	var req workspace.CreateProjectRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	res, err := workspace.CreateProjectFromTemplate(req)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	if err := s.WS.SetRoot(res.ProjectDir); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	if res.VenvPython != "" {
		s.WS.UpdateState(func(cur *workspace.AppState) {
			cur.PythonInterpreter = res.VenvPython
		})
	}
	writeJSON(w, res)
}

func (s *Server) handleWorkspaceRecent(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		writeJSON(w, map[string]interface{}{
			"recentWorkspaces": s.WS.State().RecentWorkspaces,
		})
		return
	}
	if r.Method == http.MethodDelete {
		if r.URL.Query().Get("all") == "true" {
			st := s.WS.ClearRecentWorkspaces()
			writeJSON(w, st)
			return
		}
		target := strings.TrimSpace(r.URL.Query().Get("path"))
		if target == "" {
			writeError(w, 400, "path or all=true is required")
			return
		}
		st := s.WS.RemoveRecentWorkspace(target)
		writeJSON(w, st)
		return
	}
	writeError(w, http.StatusMethodNotAllowed, "method not allowed")
}

func (s *Server) handleWorkspaceState(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		writeJSON(w, s.WS.State())
		return
	}
	var body struct {
		ActiveTheme           string             `json:"activeTheme"`
		Keymap                string             `json:"keymap"`
		FontSize              int                `json:"fontSize"`
		FontFamily            *string            `json:"fontFamily"`
		LineHeight            *float64           `json:"lineHeight"`
		TabSize               int                `json:"tabSize"`
		InsertSpaces          *bool              `json:"insertSpaces"`
		WordWrap              *string            `json:"wordWrap"`
		Minimap               *bool              `json:"minimap"`
		FormatOnSave          *bool              `json:"formatOnSave"`
		AutoSave              *string            `json:"autoSave"`
		TrimTrailingWS        *bool              `json:"trimTrailingWhitespace"`
		Encoding              *string            `json:"encoding"`
		DefaultEOL            *string            `json:"defaultEol"`
		TerminalShell         *string            `json:"terminalShell"`
		PythonInterpreter     *string            `json:"pythonInterpreter"`
		JavaHome              *string            `json:"javaHome"`
		MavenHome             *string            `json:"mavenHome"`
		MavenSettingsPath     *string            `json:"mavenSettingsPath"`
		MavenLocalRepo        *string            `json:"mavenLocalRepo"`
		MavenVMOptions        *string            `json:"mavenVmOptions"`
		MavenOffline          *bool              `json:"mavenOffline"`
		GradleHome            *string            `json:"gradleHome"`
		GradleUserHome        *string            `json:"gradleUserHome"`
		GitPath               *string            `json:"gitPath"`
		DefaultCloneDir       *string            `json:"defaultCloneDir"`
		HTTPProxy             *string            `json:"httpProxy"`
		ExcludedGlobs         *[]string          `json:"excludedGlobs"`
		FileAssociations      *map[string]string `json:"fileAssociations"`
		FontLigatures         *bool              `json:"fontLigatures"`
		StickyScroll          *bool              `json:"stickyScroll"`
		BracketColorization   *bool              `json:"bracketColorization"`
		ShowLineNumbers       *bool              `json:"showLineNumbers"`
		OptimizeImportsOnSave *bool              `json:"optimizeImportsOnSave"`
		ReopenLastProject     *bool              `json:"reopenLastProject"`
		AutoCheckUpdates      *bool              `json:"autoCheckUpdates"`
		DefaultCommitStyle    *string            `json:"defaultCommitStyle"`
		CommitReformat        *bool              `json:"commitReformat"`
		CommitOptimizeImports *bool              `json:"commitOptimizeImports"`
		DefaultTestRunner     *string            `json:"defaultTestRunner"`
		NodePath              *string            `json:"nodePath"`
		PackageManager        *string            `json:"packageManager"`
		SQLDefaultLimit       *int                      `json:"sqlDefaultLimit"`
		MarkdownDefaultView   *string                   `json:"markdownDefaultView"`
		CompactUI             *bool                     `json:"compactUi"`
		SemanticHighlighting  *bool                     `json:"semanticHighlighting"`
		SemanticVarColors     *bool                     `json:"semanticVarColors"`
		RoleHighlightEnabled  *bool                     `json:"roleHighlightEnabled"`
		RoleHighlightStyle    *string                   `json:"roleHighlightStyle"`
		ScopeFileColors       *bool                     `json:"scopeFileColors"`
		CustomRoleColors      *[]workspace.RoleColorRule `json:"customRoleColors"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	st := s.WS.UpdateState(func(cur *workspace.AppState) {
		if body.ActiveTheme != "" {
			cur.ActiveTheme = body.ActiveTheme
		}
		if body.Keymap != "" {
			cur.Keymap = body.Keymap
		}
		if body.FontSize > 0 {
			cur.FontSize = body.FontSize
		}
		if body.FontFamily != nil {
			cur.FontFamily = *body.FontFamily
		}
		if body.LineHeight != nil && *body.LineHeight > 0 {
			cur.LineHeight = *body.LineHeight
		}
		if body.TabSize > 0 {
			cur.TabSize = body.TabSize
		}
		if body.InsertSpaces != nil {
			v := *body.InsertSpaces
			cur.InsertSpaces = &v
		}
		if body.WordWrap != nil && *body.WordWrap != "" {
			cur.WordWrap = *body.WordWrap
		}
		if body.Minimap != nil {
			v := *body.Minimap
			cur.Minimap = &v
		}
		if body.FormatOnSave != nil {
			cur.FormatOnSave = *body.FormatOnSave
		}
		if body.AutoSave != nil {
			cur.AutoSave = *body.AutoSave
		}
		if body.TrimTrailingWS != nil {
			cur.TrimTrailingWS = *body.TrimTrailingWS
		}
		if body.Encoding != nil && *body.Encoding != "" {
			cur.Encoding = *body.Encoding
		}
		if body.DefaultEOL != nil && *body.DefaultEOL != "" {
			cur.DefaultEOL = *body.DefaultEOL
		}
		if body.TerminalShell != nil {
			cur.TerminalShell = *body.TerminalShell
		}
		if body.PythonInterpreter != nil {
			cur.PythonInterpreter = strings.TrimSpace(*body.PythonInterpreter)
		}
		if body.JavaHome != nil {
			cur.JavaHome = strings.TrimSpace(*body.JavaHome)
		}
		if body.MavenHome != nil {
			cur.MavenHome = strings.TrimSpace(*body.MavenHome)
		}
		if body.MavenSettingsPath != nil {
			cur.MavenSettingsPath = strings.TrimSpace(*body.MavenSettingsPath)
		}
		if body.MavenLocalRepo != nil {
			cur.MavenLocalRepo = strings.TrimSpace(*body.MavenLocalRepo)
		}
		if body.MavenVMOptions != nil {
			cur.MavenVMOptions = strings.TrimSpace(*body.MavenVMOptions)
		}
		if body.MavenOffline != nil {
			cur.MavenOffline = *body.MavenOffline
		}
		if body.GradleHome != nil {
			cur.GradleHome = strings.TrimSpace(*body.GradleHome)
		}
		if body.GradleUserHome != nil {
			cur.GradleUserHome = strings.TrimSpace(*body.GradleUserHome)
		}
		if body.GitPath != nil {
			cur.GitPath = strings.TrimSpace(*body.GitPath)
			s.Git.GitBin = cur.GitPath
		}
		if body.DefaultCloneDir != nil {
			cur.DefaultCloneDir = strings.TrimSpace(*body.DefaultCloneDir)
		}
		if body.HTTPProxy != nil {
			cur.HTTPProxy = strings.TrimSpace(*body.HTTPProxy)
		}
		if body.ExcludedGlobs != nil {
			cleaned := make([]string, 0, len(*body.ExcludedGlobs))
			for _, g := range *body.ExcludedGlobs {
				g = strings.TrimSpace(g)
				if g != "" {
					cleaned = append(cleaned, g)
				}
			}
			cur.ExcludedGlobs = cleaned
		}
		if body.FileAssociations != nil {
			assoc := make(map[string]string, len(*body.FileAssociations))
			for k, v := range *body.FileAssociations {
				k = strings.TrimSpace(k)
				v = strings.TrimSpace(v)
				if k != "" && v != "" {
					assoc[k] = v
				}
			}
			cur.FileAssociations = assoc
		}
		if body.FontLigatures != nil {
			v := *body.FontLigatures
			cur.FontLigatures = &v
		}
		if body.StickyScroll != nil {
			v := *body.StickyScroll
			cur.StickyScroll = &v
		}
		if body.BracketColorization != nil {
			v := *body.BracketColorization
			cur.BracketColorization = &v
		}
		if body.ShowLineNumbers != nil {
			v := *body.ShowLineNumbers
			cur.ShowLineNumbers = &v
		}
		if body.OptimizeImportsOnSave != nil {
			cur.OptimizeImportsOnSave = *body.OptimizeImportsOnSave
		}
		if body.ReopenLastProject != nil {
			v := *body.ReopenLastProject
			cur.ReopenLastProject = &v
		}
		if body.AutoCheckUpdates != nil {
			v := *body.AutoCheckUpdates
			cur.AutoCheckUpdates = &v
		}
		if body.DefaultCommitStyle != nil && strings.TrimSpace(*body.DefaultCommitStyle) != "" {
			cur.DefaultCommitStyle = strings.TrimSpace(*body.DefaultCommitStyle)
		}
		if body.CommitReformat != nil {
			cur.CommitReformat = *body.CommitReformat
		}
		if body.CommitOptimizeImports != nil {
			cur.CommitOptimizeImports = *body.CommitOptimizeImports
		}
		if body.DefaultTestRunner != nil && strings.TrimSpace(*body.DefaultTestRunner) != "" {
			cur.DefaultTestRunner = strings.TrimSpace(*body.DefaultTestRunner)
		}
		if body.NodePath != nil {
			cur.NodePath = strings.TrimSpace(*body.NodePath)
		}
		if body.PackageManager != nil && strings.TrimSpace(*body.PackageManager) != "" {
			cur.PackageManager = strings.TrimSpace(*body.PackageManager)
		}
		if body.SQLDefaultLimit != nil && *body.SQLDefaultLimit > 0 {
			cur.SQLDefaultLimit = *body.SQLDefaultLimit
		}
		if body.MarkdownDefaultView != nil && strings.TrimSpace(*body.MarkdownDefaultView) != "" {
			cur.MarkdownDefaultView = strings.TrimSpace(*body.MarkdownDefaultView)
		}
		if body.CompactUI != nil {
			cur.CompactUI = *body.CompactUI
		}
		if body.SemanticHighlighting != nil {
			v := *body.SemanticHighlighting
			cur.SemanticHighlighting = &v
		}
		if body.SemanticVarColors != nil {
			cur.SemanticVarColors = *body.SemanticVarColors
		}
		if body.RoleHighlightEnabled != nil {
			v := *body.RoleHighlightEnabled
			cur.RoleHighlightEnabled = &v
		}
		if body.RoleHighlightStyle != nil && strings.TrimSpace(*body.RoleHighlightStyle) != "" {
			cur.RoleHighlightStyle = strings.TrimSpace(*body.RoleHighlightStyle)
		}
		if body.ScopeFileColors != nil {
			v := *body.ScopeFileColors
			cur.ScopeFileColors = &v
		}
		if body.CustomRoleColors != nil {
			cur.CustomRoleColors = *body.CustomRoleColors
		}
	})
	writeJSON(w, st)
}

func (s *Server) handleWorkspaceStateReset(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, 405, "method not allowed")
		return
	}
	st := s.WS.ResetSettingsDefaults()
	s.Git.GitBin = st.GitPath
	writeJSON(w, st)
}

func (s *Server) handleWorkspaceDrives(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, workspace.ListSystemDrivesOrHome())
}

func (s *Server) handleProjectModel(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, s.WS.AnalyzeProject())
}

func (s *Server) handleProjectCompile(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Module string `json:"module"`
	}
	_ = decodeJSON(r, &body)
	res := s.WS.CompileProject(r.Context(), body.Module)
	writeJSON(w, res)
}

func (s *Server) handleFSTree(w http.ResponseWriter, r *http.Request) {
	dir := r.URL.Query().Get("path")
	showHidden := r.URL.Query().Get("hidden") == "true"
	compact := r.URL.Query().Get("compact") == "true"
	depth, _ := strconv.Atoi(r.URL.Query().Get("depth"))
	if depth <= 0 {
		depth = 2
	}
	nodes, err := s.WS.ListDirCompact(dir, showHidden, depth, compact)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, nodes)
}

func (s *Server) handleFSRead(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query().Get("path")
	enc := strings.TrimSpace(r.URL.Query().Get("encoding"))
	var (
		fc  *workspace.FileContent
		err error
	)
	if enc != "" {
		fc, err = s.WS.ReadFileWithEncoding(p, enc)
	} else {
		fc, err = s.WS.ReadFile(p)
	}
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, fc)
}

func (s *Server) handleFSWrite(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path     string `json:"path"`
		Content  string `json:"content"`
		Encoding string `json:"encoding"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	if err := s.WS.WriteFileWithEncoding(body.Path, body.Content, body.Encoding); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) handleFSCreate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path    string `json:"path"`
		IsDir   bool   `json:"isDir"`
		Content string `json:"content"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	createdPath, err := s.WS.CreateEntryWithContent(body.Path, body.IsDir, body.Content)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]interface{}{"ok": true, "path": createdPath})
}

func (s *Server) handleFSRename(w http.ResponseWriter, r *http.Request) {
	var body struct {
		OldPath string `json:"oldPath"`
		NewPath string `json:"newPath"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	if err := s.WS.RenameEntry(body.OldPath, body.NewPath); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) handleFSCopy(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Src string `json:"src"`
		Dst string `json:"dst"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	created, err := s.WS.CopyEntry(body.Src, body.Dst)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]interface{}{
		"ok":      true,
		"path":    created,
		"relPath": s.WS.RelPath(created),
	})
}

func (s *Server) handleFSReveal(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path string `json:"path"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	abs, err := s.WS.ResolvePath(body.Path)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	if _, err := os.Stat(abs); err != nil {
		writeError(w, 404, "path does not exist")
		return
	}
	if os.Getenv("MASTERBRAIN_E2E_CLEAN_BOOT") != "1" {
		_ = sysproc.RevealInFileManager(abs)
	}
	writeJSON(w, map[string]interface{}{"ok": true, "path": abs})
}

func (s *Server) handleWorkspaceMarkDir(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, 405, "method not allowed")
		return
	}
	var body struct {
		RelPath string `json:"relPath"`
		Role    string `json:"role"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	st := s.WS.SetDirectoryMark(body.RelPath, body.Role)
	model := s.WS.AnalyzeProject()
	writeJSON(w, map[string]interface{}{
		"ok":    true,
		"state": st,
		"model": model,
	})
}

func (s *Server) handleFSDelete(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path string `json:"path"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	if err := s.WS.DeleteEntry(body.Path); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) handleSearchGrep(w http.ResponseWriter, r *http.Request) {
	var opts workspace.SearchOptions
	if err := decodeJSON(r, &opts); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	res, err := s.WS.SearchInFiles(opts)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, res)
}

func (s *Server) handleSearchReplace(w http.ResponseWriter, r *http.Request) {
	var req workspace.ReplaceRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	res, err := s.WS.ReplaceInFiles(req)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, res)
}

func (s *Server) handleSearchEverywhere(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("q")
	scope := r.URL.Query().Get("scope")
	limit := 80
	if rawLimit := strings.TrimSpace(r.URL.Query().Get("limit")); rawLimit != "" {
		if n, err := strconv.Atoi(rawLimit); err == nil && n > 0 {
			if n > 200 {
				n = 200
			}
			limit = n
		}
	}
	var items []workspace.EverywhereItem
	var err error
	if scope != "" {
		items, err = s.WS.SearchEverywhereScoped(q, scope, limit)
	} else {
		syms := r.URL.Query().Get("symbols") != "false"
		items, err = s.WS.SearchEverywhere(q, syms, limit)
	}
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, items)
}

func (s *Server) handleSymbolsOutline(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query().Get("path")
	syms, err := s.WS.ExtractFileSymbols(p)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, syms)
}

func parseDefinitionQuery(r *http.Request) workspace.DefinitionQuery {
	q := workspace.DefinitionQuery{
		Word:     r.URL.Query().Get("word"),
		FromPath: r.URL.Query().Get("from"),
	}
	q.Line, _ = strconv.Atoi(r.URL.Query().Get("line"))
	q.Column, _ = strconv.Atoi(r.URL.Query().Get("column"))
	if r.Method == http.MethodPost && r.Body != nil {
		var body workspace.DefinitionQuery
		if err := decodeJSON(r, &body); err == nil {
			if body.Word != "" {
				q.Word = body.Word
			}
			if body.FromPath != "" {
				q.FromPath = body.FromPath
			}
			if body.Line > 0 {
				q.Line = body.Line
			}
			if body.Column > 0 {
				q.Column = body.Column
			}
			if body.Content != "" {
				q.Content = body.Content
			}
		}
	}
	return q
}

func (s *Server) handleSymbolsDefinition(w http.ResponseWriter, r *http.Request) {
	q := parseDefinitionQuery(r)
	syms, err := s.WS.FindDefinitionWithContext(q)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, syms)
}

func (s *Server) handleSymbolsImplementations(w http.ResponseWriter, r *http.Request) {
	q := parseDefinitionQuery(r)
	syms, err := s.WS.FindImplementationsWithContext(q)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, syms)
}

func (s *Server) handleSymbolsGutterNav(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query().Get("path")
	items, err := s.WS.FindFileGutterNav(p)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, items)
}

func (s *Server) handleBookmarks(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, s.WS.State().Bookmarks)
	case http.MethodPost:
		var bm workspace.Bookmark
		if err := decodeJSON(r, &bm); err != nil {
			writeError(w, 400, err.Error())
			return
		}
		if bm.ID == "" {
			bm.ID = fmt.Sprintf("bm-%d", time.Now().UnixNano())
		}
		bm.Created = time.Now().Unix()
		st := s.WS.UpdateState(func(cur *workspace.AppState) {
			cur.Bookmarks = append(cur.Bookmarks, bm)
		})
		writeJSON(w, st.Bookmarks)
	case http.MethodDelete:
		id := r.URL.Query().Get("id")
		st := s.WS.UpdateState(func(cur *workspace.AppState) {
			var kept []workspace.Bookmark
			for _, b := range cur.Bookmarks {
				if b.ID != id {
					kept = append(kept, b)
				}
			}
			cur.Bookmarks = kept
		})
		writeJSON(w, st.Bookmarks)
	}
}

// ==================== GIT ====================

func (s *Server) getActiveGitRepo() string {
	s.gitMu.RLock()
	defer s.gitMu.RUnlock()
	return s.activeGitRepo
}

func (s *Server) setActiveGitRepo(repo string) {
	s.gitMu.Lock()
	s.activeGitRepo = strings.TrimSpace(repo)
	s.gitMu.Unlock()
}

func (s *Server) repoDir(r *http.Request) string {
	if d := strings.TrimSpace(r.URL.Query().Get("repo")); d != "" {
		return d
	}
	if d := strings.TrimSpace(r.URL.Query().Get("dir")); d != "" {
		return d
	}
	wsRoot := s.WS.Root()
	if wsRoot == "" {
		return ""
	}
	if act := s.getActiveGitRepo(); act != "" {
		if st, err := os.Stat(act); err == nil && st.IsDir() {
			return act
		}
		s.setActiveGitRepo("")
	}
	if root, ok := s.Git.RepoRoot(wsRoot); ok && root != "" {
		return root
	}
	if repos := s.Git.DiscoverRepoPaths(wsRoot); len(repos) > 0 {
		s.setActiveGitRepo(repos[0])
		return repos[0]
	}
	return wsRoot
}

func (s *Server) handleGitRepos(w http.ResponseWriter, r *http.Request) {
	wsRoot := s.WS.Root()
	if wsRoot == "" {
		writeJSON(w, []git.RepoSummary{})
		return
	}
	rep, err := s.Git.StatusInWorkspace(wsRoot, s.getActiveGitRepo())
	if err != nil || rep == nil {
		writeJSON(w, []git.RepoSummary{})
		return
	}
	writeJSON(w, rep.Repos)
}

func (s *Server) handleGitSelectRepo(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Repo string `json:"repo"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	target := strings.TrimSpace(body.Repo)
	if target != "" {
		if root, ok := s.Git.RepoRoot(target); ok && root != "" {
			s.setActiveGitRepo(root)
		} else {
			writeError(w, 400, "target directory is not a valid git repository")
			return
		}
	} else {
		s.setActiveGitRepo("")
	}
	rep, err := s.Git.StatusInWorkspace(s.WS.Root(), s.getActiveGitRepo())
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, rep)
}

func (s *Server) handleGitClone(w http.ResponseWriter, r *http.Request) {
	var body struct {
		git.CloneRequest
		AutoOpen *bool `json:"autoOpen"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	if strings.TrimSpace(body.ParentDir) == "" && strings.TrimSpace(body.TargetDir) == "" {
		body.ParentDir = workspace.DefaultProjectsDir()
	}
	res, err := s.Git.CloneOrPullProject(body.CloneRequest)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	autoOpen := body.AutoOpen == nil || *body.AutoOpen
	if res != nil && res.OK && autoOpen && res.TargetDir != "" {
		_ = s.WS.SetRoot(res.TargetDir)
		s.setActiveGitRepo("")
		s.applyWorkspaceIdeaConfig(res.TargetDir)
	}
	writeJSON(w, res)
}

func (s *Server) handleGitStatus(w http.ResponseWriter, r *http.Request) {
	wsRoot := s.WS.Root()
	explicitDir := strings.TrimSpace(r.URL.Query().Get("repo"))
	if explicitDir == "" {
		explicitDir = strings.TrimSpace(r.URL.Query().Get("dir"))
	}
	if explicitDir != "" {
		s.setActiveGitRepo(explicitDir)
	}
	if wsRoot == "" && explicitDir == "" {
		writeJSON(w, &git.StatusReport{IsRepo: false, Files: []git.FileStatus{}, Changelists: []string{"Changes"}, Repos: []git.RepoSummary{}})
		return
	}
	base := wsRoot
	if base == "" {
		base = explicitDir
	}
	rep, err := s.Git.StatusInWorkspace(base, s.getActiveGitRepo())
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	if rep != nil && rep.ActiveRepo != "" {
		s.setActiveGitRepo(rep.ActiveRepo)
	}
	writeJSON(w, rep)
}

func (s *Server) handleGitInit(w http.ResponseWriter, r *http.Request) {
	if err := s.Git.InitRepo(s.repoDir(r)); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) resolveGitRepoAndPaths(r *http.Request, explicitRepo string, paths []string) (string, []string) {
	if strings.TrimSpace(explicitRepo) != "" {
		return strings.TrimSpace(explicitRepo), paths
	}
	if len(paths) == 0 {
		return s.repoDir(r), nil
	}
	repoDir, firstRel := s.resolveGitTarget(r, paths[0])
	relPaths := make([]string, 0, len(paths))
	relPaths = append(relPaths, firstRel)
	for _, p := range paths[1:] {
		pDir, pRel := s.resolveGitTarget(r, p)
		if pDir == repoDir {
			relPaths = append(relPaths, pRel)
		} else {
			relPaths = append(relPaths, p)
		}
	}
	return repoDir, relPaths
}

func (s *Server) handleGitStage(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Paths []string `json:"paths"`
		Repo  string   `json:"repo"`
	}
	_ = decodeJSON(r, &body)
	repoDir, relPaths := s.resolveGitRepoAndPaths(r, body.Repo, body.Paths)
	if err := s.Git.Stage(repoDir, relPaths); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) handleGitUnstage(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Paths []string `json:"paths"`
		Repo  string   `json:"repo"`
	}
	_ = decodeJSON(r, &body)
	repoDir, relPaths := s.resolveGitRepoAndPaths(r, body.Repo, body.Paths)
	if err := s.Git.Unstage(repoDir, relPaths); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) handleGitDiscard(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Paths []string `json:"paths"`
		Repo  string   `json:"repo"`
	}
	_ = decodeJSON(r, &body)
	repoDir, relPaths := s.resolveGitRepoAndPaths(r, body.Repo, body.Paths)
	if err := s.Git.Discard(repoDir, relPaths); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) handleGitCommit(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Message  string   `json:"message"`
		Amend    bool     `json:"amend"`
		StageAll bool     `json:"stageAll"`
		Paths    []string `json:"paths"`
		Repo     string   `json:"repo"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	repoDir, relPaths := s.resolveGitRepoAndPaths(r, body.Repo, body.Paths)
	out, err := s.Git.Commit(repoDir, body.Message, body.Amend, body.StageAll, relPaths)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]string{"output": out})
}

func (s *Server) resolveGitTarget(r *http.Request, filePath string) (string, string) {
	if explicit := strings.TrimSpace(r.URL.Query().Get("repo")); explicit != "" {
		return explicit, filePath
	}
	if strings.TrimSpace(filePath) != "" {
		// If file exists inside active repo directly, prefer active repo
		act := s.repoDir(r)
		if act != "" && !filepath.IsAbs(filePath) {
			if _, err := os.Stat(filepath.Join(act, filepath.FromSlash(filePath))); err == nil {
				return act, filePath
			}
		}
		if repoRoot, repoRel, ok := s.Git.ResolveRepoForFile(s.WS.Root(), filePath); ok && repoRoot != "" {
			return repoRoot, repoRel
		}
	}
	return s.repoDir(r), filePath
}

func (s *Server) handleGitDiff(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query().Get("path")
	staged := r.URL.Query().Get("staged") == "true"
	dir, rel := s.resolveGitTarget(r, p)
	fd, err := s.Git.FileDiff(dir, rel, staged)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, fd)
}

func (s *Server) handleGitDiffAll(w http.ResponseWriter, r *http.Request) {
	staged := r.URL.Query().Get("staged") == "true"
	includeUntracked := r.URL.Query().Get("includeUntracked") == "true"
	explicitRepo := strings.TrimSpace(r.URL.Query().Get("repo"))
	var paths []string
	if r.Method == http.MethodPost {
		var body struct {
			Paths            []string `json:"paths"`
			Staged           bool     `json:"staged"`
			IncludeUntracked bool     `json:"includeUntracked"`
			Repo             string   `json:"repo"`
		}
		if err := decodeJSON(r, &body); err == nil {
			paths = body.Paths
			staged = body.Staged
			includeUntracked = body.IncludeUntracked
			if strings.TrimSpace(body.Repo) != "" {
				explicitRepo = strings.TrimSpace(body.Repo)
			}
		}
	}
	repoDir, relPaths := s.resolveGitRepoAndPaths(r, explicitRepo, paths)
	diff, err := s.Git.FullWorkingDiffForPaths(repoDir, staged, relPaths, includeUntracked)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]string{"diff": diff})
}

func (s *Server) handleGitDraftCommitMsg(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Diff         string   `json:"diff"`
		Paths        []string `json:"paths"`
		Lang         string   `json:"lang"`
		Style        string   `json:"style"`
		Branch       string   `json:"branch"`
		TicketPrefix string   `json:"ticketPrefix"`
		AutoTicket   bool     `json:"autoTicket"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	diff := body.Diff
	repo := s.repoDir(r)
	if strings.TrimSpace(diff) == "" {
		if d, err := s.Git.FullWorkingDiffForPaths(repo, false, body.Paths, true); err == nil {
			diff = d
		}
	}
	branch := strings.TrimSpace(body.Branch)
	if branch == "" && body.AutoTicket {
		if st, err := s.Git.Status(repo); err == nil && st != nil {
			branch = st.Branch
		}
	}
	msg := git.DraftConventionalCommitMessageWithOpts(diff, body.Paths, git.CommitDraftOptions{
		Lang:         body.Lang,
		Style:        body.Style,
		Branch:       branch,
		TicketPrefix: body.TicketPrefix,
		AutoTicket:   body.AutoTicket,
	})
	writeJSON(w, map[string]string{"message": msg})
}

func (s *Server) handleGitApplyHunk(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Patch   string `json:"patch"`
		Reverse bool   `json:"reverse"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	if err := s.Git.ApplyHunkPatch(s.repoDir(r), body.Patch, body.Reverse); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) handleGitBranches(w http.ResponseWriter, r *http.Request) {
	list, err := s.Git.Branches(s.repoDir(r))
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, list)
}

func (s *Server) handleGitCheckout(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Branch string `json:"branch"`
		Create bool   `json:"create"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	out, err := s.Git.Checkout(s.repoDir(r), body.Branch, body.Create)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	s.WS.InvalidateSearchIndex()
	writeJSON(w, map[string]string{"output": out})
}

func (s *Server) handleGitBranchOp(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Op     string `json:"op"`
		Target string `json:"target"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	out, err := s.Git.BranchOp(s.repoDir(r), body.Op, body.Target)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	s.WS.InvalidateSearchIndex()
	writeJSON(w, map[string]string{"output": out})
}

func (s *Server) handleGitSmartCheckout(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Branch     string `json:"branch"`
		Create     bool   `json:"create"`
		StartPoint string `json:"startPoint"`
		SmartStash bool   `json:"smartStash"`
		Force      bool   `json:"force"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	res := s.Git.SmartCheckout(s.repoDir(r), body.Branch, body.Create, body.StartPoint, body.SmartStash, body.Force)
	s.WS.InvalidateSearchIndex()
	writeJSON(w, res)
}

func (s *Server) handleGitSmartOp(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Op      string `json:"op"`
		Target  string `json:"target"`
		NewName string `json:"newName"`
		Repo    string `json:"repo"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	dir := strings.TrimSpace(body.Repo)
	if dir == "" {
		dir = s.repoDir(r)
	}
	res := s.Git.RunSmartOp(dir, body.Op, body.Target, body.NewName)
	s.WS.InvalidateSearchIndex()
	writeJSON(w, res)
}

func (s *Server) handleGitPull(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, 405, "POST required")
		return
	}
	var body struct {
		Repo string `json:"repo"`
		git.PullOptions
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	dir := strings.TrimSpace(body.Repo)
	if dir == "" {
		dir = s.repoDir(r)
	}
	res := s.Git.PullWithOptions(dir, body.PullOptions)
	s.WS.InvalidateSearchIndex()
	writeJSON(w, res)
}

func (s *Server) handleGitCompareBranches(w http.ResponseWriter, r *http.Request) {
	target := r.URL.Query().Get("target")
	rep, err := s.Git.CompareBranches(s.repoDir(r), target)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, rep)
}

func (s *Server) handleGitBranchFileDiff(w http.ResponseWriter, r *http.Request) {
	target := r.URL.Query().Get("target")
	relPath := r.URL.Query().Get("path")
	diff, err := s.Git.BranchFileDiff(s.repoDir(r), target, relPath)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, diff)
}

func (s *Server) handleGitStashFiles(w http.ResponseWriter, r *http.Request) {
	ref := r.URL.Query().Get("ref")
	files, err := s.Git.StashFiles(s.repoDir(r), ref)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, files)
}

func (s *Server) handleGitStashDiff(w http.ResponseWriter, r *http.Request) {
	ref := r.URL.Query().Get("ref")
	relPath := r.URL.Query().Get("path")
	diff, err := s.Git.StashFileDiff(s.repoDir(r), ref, relPath)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, diff)
}

func (s *Server) handleGitLog(w http.ResponseWriter, r *http.Request) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	file := r.URL.Query().Get("file")
	search := r.URL.Query().Get("search")
	dir, rel := s.resolveGitTarget(r, file)
	commits, err := s.Git.Log(dir, limit, rel, search)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, commits)
}

func (s *Server) handleGitCommitFiles(w http.ResponseWriter, r *http.Request) {
	hash := r.URL.Query().Get("hash")
	files, err := s.Git.CommitFiles(s.repoDir(r), hash)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, files)
}

func (s *Server) handleGitCommitDiff(w http.ResponseWriter, r *http.Request) {
	hash := r.URL.Query().Get("hash")
	file := r.URL.Query().Get("path")
	dir, rel := s.resolveGitTarget(r, file)
	diff, err := s.Git.CommitFileDiff(dir, hash, rel)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, diff)
}

func (s *Server) handleGitBlame(w http.ResponseWriter, r *http.Request) {
	file := r.URL.Query().Get("path")
	dir, rel := s.resolveGitTarget(r, file)
	lines, err := s.Git.Blame(dir, rel)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, lines)
}

func (s *Server) handleGitStash(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		list, err := s.Git.StashList(s.repoDir(r))
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		writeJSON(w, list)
		return
	}
	var body struct {
		Op      string `json:"op"`
		Ref     string `json:"ref"`
		Message string `json:"message"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	out, err := s.Git.StashOp(s.repoDir(r), body.Op, body.Ref, body.Message)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]string{"output": out})
}

func (s *Server) handleGitChangelist(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Action string `json:"action"` // "create", "move"
		Name   string `json:"name"`
		Path   string `json:"path"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	root, ok := s.Git.RepoRoot(s.repoDir(r))
	if !ok {
		writeError(w, 400, "not a git repo")
		return
	}
	var err error
	if body.Action == "create" {
		err = s.Git.CreateChangelist(root, body.Name)
	} else {
		err = s.Git.SaveChangelistMove(root, body.Path, body.Name)
	}
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) handleGitConflicts(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query().Get("path")
	dir, rel := s.resolveGitTarget(r, p)
	data, err := s.Git.ConflictVersions(dir, rel)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, data)
}

func (s *Server) handleGitResolveConflict(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path    string `json:"path"`
		Content string `json:"content"`
		Repo    string `json:"repo"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	repoDir, rel := s.resolveGitTarget(r, body.Path)
	if strings.TrimSpace(body.Repo) != "" {
		repoDir = strings.TrimSpace(body.Repo)
		rel = body.Path
	}
	if err := s.Git.ResolveConflict(repoDir, rel, body.Content); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) handleGitRemotes(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		dir := strings.TrimSpace(r.URL.Query().Get("repo"))
		if dir == "" {
			dir = s.repoDir(r)
		}
		list, err := s.Git.ListRemotes(dir)
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		writeJSON(w, list)
		return
	}
	var body struct {
		Op      string `json:"op"`
		Name    string `json:"name"`
		URL     string `json:"url"`
		NewName string `json:"newName"`
		Repo    string `json:"repo"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	dir := strings.TrimSpace(body.Repo)
	if dir == "" {
		dir = s.repoDir(r)
	}
	out, err := s.Git.MutateRemote(dir, body.Op, body.Name, body.URL, body.NewName)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]string{"output": out})
}

func (s *Server) handleGitTags(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		dir := strings.TrimSpace(r.URL.Query().Get("repo"))
		if dir == "" {
			dir = s.repoDir(r)
		}
		list, err := s.Git.ListTags(dir)
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		writeJSON(w, list)
		return
	}
	var body struct {
		Op      string `json:"op"`
		Name    string `json:"name"`
		Target  string `json:"target"`
		Message string `json:"message"`
		Repo    string `json:"repo"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	dir := strings.TrimSpace(body.Repo)
	if dir == "" {
		dir = s.repoDir(r)
	}
	out, err := s.Git.MutateTag(dir, body.Op, body.Name, body.Target, body.Message)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]string{"output": out})
}

func (s *Server) handleGitGitIgnore(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path  string `json:"path"`
		IsDir bool   `json:"isDir"`
		Repo  string `json:"repo"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	repoDir := strings.TrimSpace(body.Repo)
	rel := body.Path
	if repoDir == "" {
		repoDir, rel = s.resolveGitTarget(r, body.Path)
	}
	pattern, added, err := s.Git.AddToGitIgnore(repoDir, rel, body.IsDir)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]any{"pattern": pattern, "added": added})
}

func (s *Server) handleGitCompareRevision(w http.ResponseWriter, r *http.Request) {
	ref := r.URL.Query().Get("ref")
	p := r.URL.Query().Get("path")
	repoDir := strings.TrimSpace(r.URL.Query().Get("repo"))
	rel := p
	if repoDir == "" {
		repoDir, rel = s.resolveGitTarget(r, p)
	}
	rep, err := s.Git.CompareWithRevision(repoDir, ref, rel)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, rep)
}

func (s *Server) handleGitPatch(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Op               string   `json:"op"`
		Paths            []string `json:"paths"`
		IncludeUntracked bool     `json:"includeUntracked"`
		SaveToPath       string   `json:"saveToPath"`
		Patch            string   `json:"patch"`
		PatchFile        string   `json:"patchFile"`
		Repo             string   `json:"repo"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	repoDir, relPaths := s.resolveGitRepoAndPaths(r, body.Repo, body.Paths)
	switch strings.ToLower(strings.TrimSpace(body.Op)) {
	case "create":
		patch, err := s.Git.CreatePatch(repoDir, relPaths, body.IncludeUntracked)
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		savedPath := ""
		if strings.TrimSpace(body.SaveToPath) != "" {
			saveTarget := strings.TrimSpace(body.SaveToPath)
			if !filepath.IsAbs(saveTarget) {
				saveTarget = filepath.Join(repoDir, filepath.FromSlash(saveTarget))
			}
			cleanTarget := filepath.Clean(saveTarget)
			absRepo, _ := filepath.Abs(repoDir)
			absWS, _ := filepath.Abs(s.WS.Root())
			inRepo := absRepo != "" && (cleanTarget == absRepo || strings.HasPrefix(cleanTarget, absRepo+string(filepath.Separator)))
			inWS := absWS != "" && (cleanTarget == absWS || strings.HasPrefix(cleanTarget, absWS+string(filepath.Separator)))
			if !inRepo && !inWS {
				writeError(w, 400, "saveToPath must be inside the repository or workspace")
				return
			}
			if err := os.MkdirAll(filepath.Dir(cleanTarget), 0o755); err != nil {
				writeError(w, 400, err.Error())
				return
			}
			if err := os.WriteFile(cleanTarget, []byte(patch), 0o644); err != nil {
				writeError(w, 400, err.Error())
				return
			}
			savedPath = cleanTarget
		}
		writeJSON(w, map[string]string{"patch": patch, "savedPath": savedPath})
	case "apply":
		content := body.Patch
		if strings.TrimSpace(content) == "" && strings.TrimSpace(body.PatchFile) != "" {
			pf := strings.TrimSpace(body.PatchFile)
			if !filepath.IsAbs(pf) {
				pf = filepath.Join(repoDir, filepath.FromSlash(pf))
			}
			cleanPF := filepath.Clean(pf)
			absRepo, _ := filepath.Abs(repoDir)
			absWS, _ := filepath.Abs(s.WS.Root())
			inRepo := absRepo != "" && (cleanPF == absRepo || strings.HasPrefix(cleanPF, absRepo+string(filepath.Separator)))
			inWS := absWS != "" && (cleanPF == absWS || strings.HasPrefix(cleanPF, absWS+string(filepath.Separator)))
			if !inRepo && !inWS {
				writeError(w, 400, "patchFile must be inside the repository or workspace")
				return
			}
			data, err := os.ReadFile(cleanPF)
			if err != nil {
				writeError(w, 400, err.Error())
				return
			}
			content = string(data)
		}
		out, err := s.Git.ApplyPatch(repoDir, content)
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]string{"output": out})
	default:
		writeError(w, 400, "unsupported patch op: "+body.Op)
	}
}

// ==================== BEYOND COMPARE ====================

func (s *Server) handleCompareFolders(w http.ResponseWriter, r *http.Request) {
	var req compare.FolderCompareRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	res, err := compare.CompareFolders(req)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, res)
}

func (s *Server) handleCompareSync(w http.ResponseWriter, r *http.Request) {
	var req compare.SyncRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	actions, err := compare.SyncFolders(req)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, actions)
}

func (s *Server) handleCompareText(w http.ResponseWriter, r *http.Request) {
	var opts compare.TextCompareOptions
	if err := decodeJSON(r, &opts); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, compare.CompareText(opts))
}

func (s *Server) handleCompareHex(w http.ResponseWriter, r *http.Request) {
	var req compare.HexCompareRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	res, err := compare.CompareHex(req)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, res)
}

// ==================== DATABASE ====================

func (s *Server) handleDBConnections(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, s.DB.ListConnections())
	case http.MethodPost:
		var cfg db.ConnectionConfig
		if err := decodeJSON(r, &cfg); err != nil {
			writeError(w, 400, err.Error())
			return
		}
		saved, err := s.DB.SaveConnection(cfg)
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		writeJSON(w, saved)
	case http.MethodDelete:
		id := r.URL.Query().Get("id")
		if err := s.DB.DeleteConnection(id); err != nil {
			writeError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]bool{"ok": true})
	}
}

func (s *Server) handleDBTest(w http.ResponseWriter, r *http.Request) {
	var cfg db.ConnectionConfig
	if err := decodeJSON(r, &cfg); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	info, latencyMs, err := s.DB.TestConnectionWithLatency(cfg)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]interface{}{"ok": true, "version": info, "latencyMs": latencyMs})
}

func (s *Server) handleDBSchema(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	tree, err := s.DB.IntrospectSchema(id)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, tree)
}

func (s *Server) handleDBColumns(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	schema := r.URL.Query().Get("schema")
	table := r.URL.Query().Get("table")
	cols, err := s.DB.GetColumns(id, schema, table)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, cols)
}

func (s *Server) handleDBDDL(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	schema := r.URL.Query().Get("schema")
	table := r.URL.Query().Get("table")
	ddl, err := s.DB.GetDDL(id, schema, table)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]string{"ddl": ddl})
}

func (s *Server) handleDBQuery(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ConnectionID string `json:"connectionId"`
		Query        string `json:"query"`
		MaxRows      int    `json:"maxRows"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	res, err := s.DB.ExecuteQuery(body.ConnectionID, body.Query, body.MaxRows)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, res)
}

func (s *Server) handleDBRowEdit(w http.ResponseWriter, r *http.Request) {
	var req db.RowEditRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	aff, err := s.DB.EditRow(req)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]int64{"affectedRows": aff})
}

func (s *Server) handleDBExport(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ConnectionID string `json:"connectionId"`
		Query        string `json:"query"`
		Format       string `json:"format"`
		Table        string `json:"table"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	res, err := s.DB.ExecuteQuery(body.ConnectionID, body.Query, 5000)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	content, err := db.FormatExport(res, body.Format, body.Table)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]string{"content": content})
}

func (s *Server) handleDBImportIdea(w http.ResponseWriter, r *http.Request) {
	ws := s.WS.Root()
	ideaSources := jetbrains.ExtractWorkspaceIdeaDataSources(ws)
	if len(ideaSources) == 0 {
		list, err := s.DB.ImportFromIdea(ws)
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		writeJSON(w, list)
		return
	}
	var imported []db.ConnectionConfig
	for _, ds := range ideaSources {
		if saved, _, err := s.DB.UpsertImportedConnection(db.ConnectionConfig{
			Name:     ds.Name,
			Driver:   ds.Driver,
			Host:     ds.Host,
			Port:     ds.Port,
			Database: ds.Database,
			Username: ds.Username,
			Password: ds.Password,
			SSLMode:  ds.SSLMode,
			ReadOnly: ds.ReadOnly,
		}); err == nil {
			imported = append(imported, saved)
		}
	}
	writeJSON(w, imported)
}

func (s *Server) handleDBImportJetBrains(w http.ResponseWriter, r *http.Request) {
	ws := s.WS.Root()
	found, sources := s.JB.DiscoverAllLocalJetBrainsDataSources(ws)
	newlyAdded := 0
	updated := 0
	secretHintCount := 0
	for _, ds := range found {
		if ds.HasStoredSecret {
			secretHintCount++
		}
		_, added, err := s.DB.UpsertImportedConnection(db.ConnectionConfig{
			Name:     ds.Name,
			Driver:   ds.Driver,
			Host:     ds.Host,
			Port:     ds.Port,
			Database: ds.Database,
			Username: ds.Username,
			Password: ds.Password,
			SSLMode:  ds.SSLMode,
			ReadOnly: ds.ReadOnly,
		})
		if err == nil {
			if added {
				newlyAdded++
			} else {
				updated++
			}
		}
	}
	// Also scan workspace application.yml / .env / docker-compose for plaintext credentials to enrich imported connections!
	if ws != "" {
		if autoList, err := s.DB.AutoDiscoverProject(ws, false); err == nil {
			for _, ac := range autoList {
				_, added, err := s.DB.UpsertImportedConnection(ac.Config)
				if err == nil && added {
					newlyAdded++
				}
			}
		}
	}
	writeJSON(w, map[string]interface{}{
		"discovered":      len(found),
		"imported":        newlyAdded,
		"updated":         updated,
		"sources":         sources,
		"secretHintCount": secretHintCount,
		"connections":     s.DB.ListConnections(),
	})
}

func (s *Server) handleDBParseURL(w http.ResponseWriter, r *http.Request) {
	var body struct {
		URL string `json:"url"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	cfg, err := db.ParseConnectionURL(body.URL)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, cfg)
}

// ==================== MAVEN, PYTHON, RUNNER, TERMINAL, LSP ====================

func (s *Server) handleMavenInspect(w http.ResponseWriter, r *http.Request) {
	projects, err := toolchain.InspectMaven(s.WS.Root())
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	st := s.WS.State()
	if strings.TrimSpace(st.MavenHome) != "" {
		resolved := toolchain.ResolveMavenExecutable(s.WS.Root(), st.MavenHome)
		for i := range projects {
			if !projects[i].HasWrapper {
				projects[i].MavenBin = resolved
			}
		}
	}
	writeJSON(w, projects)
}

func (s *Server) handleMavenSettings(w http.ResponseWriter, r *http.Request) {
	st := s.WS.State()
	info := toolchain.InspectMavenSettings(
		s.WS.Root(),
		st.MavenHome,
		st.MavenSettingsPath,
		st.MavenLocalRepo,
		st.JavaHome,
		st.GitPath,
	)
	writeJSON(w, info)
}

func (s *Server) handleMavenInitSettings(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path            string `json:"path"`
		LocalRepository string `json:"localRepository"`
		AliyunMirror    bool   `json:"aliyunMirror"`
	}
	_ = decodeJSON(r, &body)
	st := s.WS.State()
	targetPath := strings.TrimSpace(body.Path)
	if targetPath == "" {
		targetPath = st.MavenSettingsPath
	}
	localRepo := strings.TrimSpace(body.LocalRepository)
	if localRepo == "" {
		localRepo = st.MavenLocalRepo
	}
	createdPath, err := toolchain.EnsureMavenSettingsXML(targetPath, localRepo, body.AliyunMirror)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	contentBytes, _ := os.ReadFile(createdPath)
	writeJSON(w, map[string]interface{}{
		"ok":      true,
		"path":    createdPath,
		"content": string(contentBytes),
	})
}

func (s *Server) handleMavenSyncJetBrains(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, 405, "method not allowed")
		return
	}
	ms, source := s.JB.DiscoverBestJetBrainsMavenConfig(s.WS.Root())
	var synced []string
	st := s.WS.UpdateState(func(cur *workspace.AppState) {
		if ms.MavenHome != "" {
			cur.MavenHome = ms.MavenHome
			synced = append(synced, "Maven Home")
		}
		if ms.MavenSettingsPath != "" {
			cur.MavenSettingsPath = ms.MavenSettingsPath
			synced = append(synced, "settings.xml")
		}
		if ms.MavenLocalRepo != "" {
			cur.MavenLocalRepo = ms.MavenLocalRepo
			synced = append(synced, "Local Repository")
		}
		if ms.MavenVMOptions != "" {
			cur.MavenVMOptions = ms.MavenVMOptions
			synced = append(synced, "VM Options")
		}
		if ms.MavenOffline != nil {
			cur.MavenOffline = *ms.MavenOffline
		}
		if ms.GradleHome != "" {
			cur.GradleHome = ms.GradleHome
			synced = append(synced, "Gradle Home")
		}
		if ms.GradleUserHome != "" {
			cur.GradleUserHome = ms.GradleUserHome
		}
		if ms.JavaHome != "" {
			cur.JavaHome = ms.JavaHome
			synced = append(synced, "JDK (JAVA_HOME)")
		}
	})
	info := toolchain.InspectMavenSettings(
		s.WS.Root(),
		st.MavenHome,
		st.MavenSettingsPath,
		st.MavenLocalRepo,
		st.JavaHome,
		st.GitPath,
	)
	writeJSON(w, map[string]interface{}{
		"ok":           true,
		"source":       source,
		"state":        st,
		"mavenInfo":    info,
		"syncedFields": synced,
	})
}

func (s *Server) handlePythonInspect(w http.ResponseWriter, r *http.Request) {
	pref := r.URL.Query().Get("python")
	if pref == "" {
		pref = s.WS.State().PythonInterpreter
	}
	writeJSON(w, toolchain.InspectPython(s.WS.Root(), pref))
}

func (s *Server) handleRunConfigs(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		root := s.WS.Root()
		all := s.Run.ListConfigs(root)
		seen := map[string]bool{}
		for _, c := range all {
			seen[c.ID] = true
		}
		appendTasks := func(tasks []jetbrains.ImportedRunTask) {
			for _, t := range tasks {
				if seen[t.ID] {
					continue
				}
				seen[t.ID] = true
				all = append(all, toolchain.RunConfig{
					ID: t.ID, Name: t.Name, Type: t.Type,
					Command: t.Command, Args: t.Args, Cwd: t.Cwd, Env: t.Env, Source: t.Source,
				})
			}
		}
		appendTasks(jetbrains.ParseVSCodeTasks(root))
		appendTasks(jetbrains.ParseVSCodeLaunch(root))
		appendTasks(jetbrains.ParseEclipseLaunches(root))
		appendTasks(jetbrains.ParseUniversalProjectTasks(root))
		writeJSON(w, all)
	case http.MethodPost:
		var cfg toolchain.RunConfig
		if err := decodeJSON(r, &cfg); err != nil {
			writeError(w, 400, err.Error())
			return
		}
		list, err := s.Run.SaveConfig(cfg)
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		writeJSON(w, list)
	case http.MethodDelete:
		id := r.URL.Query().Get("id")
		_ = s.Run.DeleteConfig(id)
		writeJSON(w, map[string]bool{"ok": true})
	}
}

func (s *Server) handleRunStream(w http.ResponseWriter, r *http.Request) {
	var body struct {
		TaskID  string            `json:"taskId"`
		Command string            `json:"command"`
		Args    []string          `json:"args"`
		Cwd     string            `json:"cwd"`
		Env     map[string]string `json:"env"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	cwd := body.Cwd
	if cwd == "" {
		cwd = s.WS.Root()
	}
	st := s.WS.State()
	cmd := strings.TrimSpace(body.Command)
	args := append([]string{}, body.Args...)
	env := map[string]string{}
	var pathPrepends []string
	if st.JavaHome != "" {
		env["JAVA_HOME"] = st.JavaHome
		pathPrepends = append(pathPrepends, filepath.Join(st.JavaHome, "bin"))
	}
	if st.NodePath != "" {
		if info, err := os.Stat(st.NodePath); err == nil {
			if info.IsDir() {
				pathPrepends = append(pathPrepends, st.NodePath)
			} else {
				pathPrepends = append(pathPrepends, filepath.Dir(st.NodePath))
			}
		}
	}
	if len(pathPrepends) > 0 {
		sep := string(os.PathListSeparator)
		env["PATH"] = strings.Join(pathPrepends, sep) + sep + os.Getenv("PATH")
	}
	if st.MavenVMOptions != "" {
		env["MAVEN_OPTS"] = st.MavenVMOptions
	}
	if st.GradleUserHome != "" {
		env["GRADLE_USER_HOME"] = st.GradleUserHome
	}
	if st.HTTPProxy != "" {
		env["HTTP_PROXY"] = st.HTTPProxy
		env["HTTPS_PROXY"] = st.HTTPProxy
	}
	for k, v := range body.Env {
		env[k] = v
	}

	baseLow := strings.ToLower(filepath.Base(cmd))
	if cmd == "mvn" || baseLow == "mvn" || baseLow == "mvn.cmd" || baseLow == "mvn.bat" || baseLow == "mvnw" || baseLow == "mvnw.cmd" {
		if cmd == "mvn" && st.MavenHome != "" {
			cmd = toolchain.ResolveMavenExecutable(cwd, st.MavenHome)
		}
		hasSettingsFlag := false
		hasRepoProp := false
		hasOfflineFlag := false
		hasProfileFlag := false
		for _, a := range args {
			if a == "-s" || a == "--settings" {
				hasSettingsFlag = true
			}
			if strings.HasPrefix(a, "-Dmaven.repo.local=") {
				hasRepoProp = true
			}
			if a == "-o" || a == "--offline" {
				hasOfflineFlag = true
			}
			if a == "-P" || strings.HasPrefix(a, "-P") || a == "--activate-profiles" {
				hasProfileFlag = true
			}
		}
		var prefix []string
		if st.MavenSettingsPath != "" && !hasSettingsFlag {
			if _, err := os.Stat(st.MavenSettingsPath); err == nil {
				prefix = append(prefix, "-s", st.MavenSettingsPath)
			}
		}
		if st.MavenLocalRepo != "" && !hasRepoProp {
			prefix = append(prefix, "-Dmaven.repo.local="+st.MavenLocalRepo)
		}
		if st.MavenOffline && !hasOfflineFlag {
			prefix = append(prefix, "-o")
		}
		if len(st.MavenActiveProfiles) > 0 && !hasProfileFlag {
			prefix = append(prefix, "-P", strings.Join(st.MavenActiveProfiles, ","))
		}
		if len(prefix) > 0 {
			args = append(prefix, args...)
		}
	} else if (cmd == "gradle" || baseLow == "gradle" || baseLow == "gradle.bat") && st.GradleHome != "" {
		gBin := "gradle"
		if runtime.GOOS == "windows" {
			gBin = "gradle.bat"
		}
		for _, cand := range []string{filepath.Join(st.GradleHome, "bin", gBin), st.GradleHome} {
			if info, err := os.Stat(cand); err == nil && !info.IsDir() {
				cmd = cand
				break
			}
		}
	} else if (cmd == "node" || baseLow == "node" || baseLow == "node.exe") && st.NodePath != "" {
		if info, err := os.Stat(st.NodePath); err == nil && !info.IsDir() {
			cmd = st.NodePath
		}
	} else if (cmd == "python" || cmd == "python3") && st.PythonInterpreter != "" {
		if _, err := os.Stat(st.PythonInterpreter); err == nil {
			cmd = st.PythonInterpreter
		}
	}

	s.Run.StreamExec(w, r, body.TaskID, cwd, cmd, args, env)
}

func (s *Server) handleRunStop(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("taskId")
	writeJSON(w, map[string]bool{"stopped": s.Run.StopTask(id)})
}

func (s *Server) handleLSPServers(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, toolchain.DetectLSPServers())
}

func (s *Server) handleSystemDoctor(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, toolchain.RunEnvironmentDoctor())
}

func (s *Server) handleTerminalWS(w http.ResponseWriter, r *http.Request) {
	conn, err := s.upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()
	cwd := r.URL.Query().Get("cwd")
	if cwd == "" {
		cwd = s.WS.Root()
	}
	initCmd := r.URL.Query().Get("cmd")
	_ = toolchain.ServeTerminalWS(conn, cwd, initCmd)
}

func (s *Server) handleLSPWS(w http.ResponseWriter, r *http.Request) {
	conn, err := s.upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()
	cmd := r.URL.Query().Get("command")
	argsRaw := r.URL.Query().Get("args")
	var args []string
	if argsRaw != "" {
		args = strings.Split(argsRaw, ",")
	}
	_ = toolchain.BridgeLSP(conn, cmd, args, s.WS.Root())
}

// ==================== JETBRAINS + VS CODE + ECLIPSE COMPAT & HTTP CLIENT ====================

func (s *Server) handleEcosystemInspect(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, s.JB.InspectEcosystem(s.WS.Root()))
}

func (s *Server) handleJetBrainsIdea(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, s.JB.InspectIdeaProject(s.WS.Root()))
}

func (s *Server) handleJetBrainsThemes(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, s.JB.ListImportedThemes())
}

func (s *Server) handleJetBrainsImportTheme(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseMultipartForm(20 << 20); err == nil {
		file, header, err := r.FormFile("file")
		if err == nil {
			defer file.Close()
			data, _ := io.ReadAll(file)
			theme, err := s.JB.ImportThemeFile(header.Filename, data)
			if err != nil {
				writeError(w, 400, err.Error())
				return
			}
			writeJSON(w, theme)
			return
		}
	}
	// Fallback JSON path import
	var body struct {
		Path string `json:"path"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	data, err := os.ReadFile(body.Path)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	theme, err := s.JB.ImportThemeFile(filepath.Base(body.Path), data)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, theme)
}

func (s *Server) handleJetBrainsLiveTemplates(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		var tpl jetbrains.LiveTemplate
		if err := decodeJSON(r, &tpl); err != nil {
			writeError(w, 400, err.Error())
			return
		}
		if strings.TrimSpace(tpl.Abbrev) == "" || strings.TrimSpace(tpl.Template) == "" {
			writeError(w, 400, "abbrev and template are required")
			return
		}
		if strings.TrimSpace(tpl.Language) == "" {
			tpl.Language = "plaintext"
		}
		s.JB.MergeImportedTemplates([]jetbrains.LiveTemplate{tpl})
	} else if r.Method == http.MethodDelete {
		lang := strings.TrimSpace(r.URL.Query().Get("language"))
		abbrev := strings.TrimSpace(r.URL.Query().Get("abbrev"))
		if abbrev != "" {
			s.JB.DeleteImportedTemplate(lang, abbrev)
		}
	}
	list := s.JB.DefaultLiveTemplates()
	if snips := jetbrains.LoadVSCodeSnippets(s.WS.Root()); len(snips) > 0 {
		list = append(list, snips...)
	}
	writeJSON(w, list)
}

func (s *Server) handleJetBrainsPlugins(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		writeJSON(w, s.JB.ListPlugins())
		return
	}
	if r.Method == http.MethodDelete {
		id := r.URL.Query().Get("id")
		if err := s.JB.DeletePlugin(id); err != nil {
			writeError(w, 400, err.Error())
			return
		}
		writeJSON(w, s.JB.ListPlugins())
		return
	}
	var body struct {
		ID      string `json:"id"`
		Enabled bool   `json:"enabled"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	pm, err := s.JB.TogglePlugin(body.ID, body.Enabled)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, pm)
}

func (s *Server) applyMigrationReport(rep *jetbrains.MigrationReport) workspace.AppState {
	if rep == nil {
		return s.WS.State()
	}
	// Apply imported settings, keybindings, SDKs, file associations, and recent projects to AppState
	st := s.WS.UpdateState(func(cur *workspace.AppState) {
		ms := rep.Settings
		if ms.ActiveTheme != "" {
			cur.ActiveTheme = ms.ActiveTheme
		}
		if ms.Keymap != "" {
			cur.Keymap = ms.Keymap
		}
		if ms.FontFamily != "" {
			cur.FontFamily = ms.FontFamily
		}
		if ms.FontSize >= 9 && ms.FontSize <= 30 {
			cur.FontSize = ms.FontSize
		}
		if ms.LineHeight > 0 {
			cur.LineHeight = ms.LineHeight
		}
		if ms.TabSize >= 1 && ms.TabSize <= 8 {
			cur.TabSize = ms.TabSize
		}
		if ms.InsertSpaces != nil {
			v := *ms.InsertSpaces
			cur.InsertSpaces = &v
		}
		if ms.WordWrap != "" {
			cur.WordWrap = ms.WordWrap
		}
		if ms.Minimap != nil {
			v := *ms.Minimap
			cur.Minimap = &v
		}
		if ms.FormatOnSave {
			cur.FormatOnSave = true
		}
		if ms.AutoSave != "" {
			cur.AutoSave = ms.AutoSave
		}
		if ms.TrimTrailingWS {
			cur.TrimTrailingWS = true
		}
		if ms.Encoding != "" {
			cur.Encoding = ms.Encoding
		}
		if ms.DefaultEOL != "" {
			cur.DefaultEOL = ms.DefaultEOL
		}
		if ms.TerminalShell != "" {
			cur.TerminalShell = ms.TerminalShell
		}
		if ms.PythonInterpreter != "" {
			cur.PythonInterpreter = ms.PythonInterpreter
		}
		if ms.JavaHome != "" {
			cur.JavaHome = ms.JavaHome
		}
		if ms.MavenHome != "" {
			cur.MavenHome = ms.MavenHome
		}
		if ms.MavenSettingsPath != "" {
			cur.MavenSettingsPath = ms.MavenSettingsPath
		}
		if ms.MavenLocalRepo != "" {
			cur.MavenLocalRepo = ms.MavenLocalRepo
		}
		if ms.MavenVMOptions != "" {
			cur.MavenVMOptions = ms.MavenVMOptions
		}
		if ms.MavenOffline != nil {
			cur.MavenOffline = *ms.MavenOffline
		}
		if ms.GradleHome != "" {
			cur.GradleHome = ms.GradleHome
		}
		if ms.GradleUserHome != "" {
			cur.GradleUserHome = ms.GradleUserHome
		}
		if ms.GitPath != "" {
			cur.GitPath = ms.GitPath
		}
		if ms.HTTPProxy != "" {
			cur.HTTPProxy = ms.HTTPProxy
		}
		if len(ms.ExcludedGlobs) > 0 {
			seen := map[string]bool{}
			for _, g := range cur.ExcludedGlobs {
				seen[g] = true
			}
			for _, g := range ms.ExcludedGlobs {
				if !seen[g] {
					seen[g] = true
					cur.ExcludedGlobs = append(cur.ExcludedGlobs, g)
				}
			}
		}
		if len(ms.FileAssociations) > 0 {
			if cur.FileAssociations == nil {
				cur.FileAssociations = map[string]string{}
			}
			for k, v := range ms.FileAssociations {
				cur.FileAssociations[k] = v
			}
		}
		if len(ms.Keybindings) > 0 {
			seen := map[string]bool{}
			for _, kb := range cur.CustomKeybindings {
				seen[kb.Source+"|"+kb.Key+"|"+kb.Command] = true
			}
			for _, kb := range ms.Keybindings {
				sig := kb.Source + "|" + kb.Key + "|" + kb.Command
				if !seen[sig] {
					seen[sig] = true
					cur.CustomKeybindings = append(cur.CustomKeybindings, workspace.KeybindingRule{
						Source: kb.Source, Key: kb.Key, Command: kb.Command, When: kb.When,
					})
				}
			}
		}
		if len(ms.SDKs) > 0 {
			seen := map[string]bool{}
			for _, sdk := range cur.ImportedSDKs {
				seen[sdk.Kind+"|"+sdk.Path] = true
			}
			for _, sdk := range ms.SDKs {
				sig := sdk.Kind + "|" + sdk.Path
				if !seen[sig] {
					seen[sig] = true
					cur.ImportedSDKs = append(cur.ImportedSDKs, workspace.ImportedSDK{
						Name: sdk.Name, Kind: sdk.Kind, Path: sdk.Path, Version: sdk.Version, Source: sdk.Source,
					})
				}
			}
		}
		if len(rep.RecentProjects) > 0 {
			seen := map[string]bool{}
			for _, r := range cur.RecentWorkspaces {
				seen[r] = true
			}
			for _, r := range rep.RecentProjects {
				if !seen[r] && len(cur.RecentWorkspaces) < 30 {
					seen[r] = true
					cur.RecentWorkspaces = append(cur.RecentWorkspaces, r)
				}
			}
		}
		if rep.SourceProduct != "" {
			cur.LastMigratedFrom = rep.SourceProduct
		}
	})

	// Apply imported database connections into Database Client (smart dedupe + field enrichment across port/user/ssl/readonly)
	for _, ds := range rep.DataSources {
		_, _, _ = s.DB.UpsertImportedConnection(db.ConnectionConfig{
			Name:     ds.Name,
			Driver:   ds.Driver,
			Host:     ds.Host,
			Port:     ds.Port,
			Database: ds.Database,
			Username: ds.Username,
			Password: ds.Password,
			SSLMode:  ds.SSLMode,
			ReadOnly: ds.ReadOnly,
		})
	}
	return st
}

func (s *Server) handleMigrateDiscover(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, map[string]interface{}{
		"ides":       s.JB.DiscoverLocalIDEs(),
		"lastReport": s.JB.LastMigrationReport(),
	})
}

func (s *Server) handleMigrateRun(w http.ResponseWriter, r *http.Request) {
	var req jetbrains.MigrationRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	if strings.TrimSpace(req.WorkspaceRoot) == "" {
		req.WorkspaceRoot = s.WS.Root()
	}
	rep, err := s.JB.MigrateFromIDE(req)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	st := s.applyMigrationReport(rep)
	if strings.TrimSpace(st.GitPath) != "" {
		s.Git.GitBin = strings.TrimSpace(st.GitPath)
	}
	cpStatus := s.syncCommitPluginGateway(true, req.ConfigDir, req.PluginsDir)
	writeJSON(w, map[string]interface{}{
		"report":        rep,
		"state":         st,
		"commitPlugins": cpStatus,
	})
}

func (s *Server) handlePluginInstallFile(w http.ResponseWriter, r *http.Request) {
	var filename string
	var data []byte
	if err := r.ParseMultipartForm(80 << 20); err == nil {
		file, hdr, err := r.FormFile("file")
		if err == nil {
			defer file.Close()
			filename = hdr.Filename
			data, _ = io.ReadAll(io.LimitReader(file, 80<<20))
		}
	}
	if len(data) == 0 {
		var body struct {
			Path string `json:"path"`
		}
		if err := decodeJSON(r, &body); err != nil || body.Path == "" {
			writeError(w, 400, "please upload a .vsix, .jar, settings.zip, .epf, .icls, or .json file")
			return
		}
		b, err := os.ReadFile(body.Path)
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		filename = filepath.Base(body.Path)
		data = b
	}
	rep, err := s.JB.InstallPackageBytes(filename, data)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	st := s.applyMigrationReport(rep)
	writeJSON(w, map[string]interface{}{
		"report": rep,
		"state":  st,
	})
}

func (s *Server) handleMarketplaceSearch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("q")
	src := r.URL.Query().Get("source")
	items := s.JB.SearchMarketplace(r.Context(), q, src)
	writeJSON(w, items)
}

func (s *Server) handleMarketplaceInstall(w http.ResponseWriter, r *http.Request) {
	var item jetbrains.MarketplaceItem
	if err := decodeJSON(r, &item); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	rep, err := s.JB.InstallFromMarketplace(r.Context(), item)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	st := s.applyMigrationReport(rep)
	writeJSON(w, map[string]interface{}{
		"report": rep,
		"state":  st,
	})
}

func (s *Server) handleJetBrainsHTTPExec(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Raw         string            `json:"raw"`
		FilePath    string            `json:"filePath"`
		Environment string            `json:"environment"`
		CursorLine  int               `json:"cursorLine"`
		BlockIndex  *int              `json:"blockIndex"`
		ExtraVars   map[string]string `json:"extraVars"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	blkIdx := -1
	if body.BlockIndex != nil {
		blkIdx = *body.BlockIndex
	}
	res, err := jetbrains.ExecuteHTTPRequestWithOpts(body.Raw, jetbrains.HTTPExecOptions{
		WorkspaceRoot: s.WS.Root(),
		FilePath:      body.FilePath,
		Environment:   body.Environment,
		CursorLine:    body.CursorLine,
		BlockIndex:    blkIdx,
		ExtraVars:     body.ExtraVars,
	})
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, res)
}

func (s *Server) handleJetBrainsHTTPEnvs(w http.ResponseWriter, r *http.Request) {
	fp := strings.TrimSpace(r.URL.Query().Get("filePath"))
	envs, names := jetbrains.DiscoverHTTPEnvironments(s.WS.Root(), fp)
	writeJSON(w, map[string]interface{}{
		"environments": envs,
		"names":        names,
	})
}

func (s *Server) handleJetBrainsReloadIdea(w http.ResponseWriter, r *http.Request) {
	root := s.WS.Root()
	if root == "" {
		writeError(w, 400, "no active workspace")
		return
	}
	s.applyWorkspaceIdeaConfig(root)
	writeJSON(w, map[string]interface{}{
		"ok":    true,
		"idea":  s.JB.InspectIdeaProject(root),
		"state": s.WS.State(),
		"model": s.WS.AnalyzeProject(),
	})
}

// ==================== AI HUB ====================

func (s *Server) handleAIProviders(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		rescan := r.URL.Query().Get("rescan") == "true"
		writeJSON(w, s.AI.ListProviders(rescan))
		return
	}
	if r.Method == http.MethodDelete {
		id := strings.TrimSpace(r.URL.Query().Get("id"))
		if id == "" {
			writeError(w, 400, "provider id is required")
			return
		}
		writeJSON(w, s.AI.DeleteProvider(id))
		return
	}
	var cfg ai.ProviderConfig
	if err := decodeJSON(r, &cfg); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	list, err := s.AI.UpdateProvider(cfg)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, list)
}

func (s *Server) handleAIDesktopApps(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, s.AI.DiscoverDesktopApps())
}

func (s *Server) handleAIDesktopSync(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, s.AI.SyncDesktopAuth())
}

func (s *Server) handleAIDesktopLaunch(w http.ResponseWriter, r *http.Request) {
	var body struct {
		AppID     string `json:"appId"`
		Workspace string `json:"workspace"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	ws := strings.TrimSpace(body.Workspace)
	if ws == "" {
		ws = s.WS.Root()
	}
	launched, err := s.AI.LaunchDesktopApp(body.AppID, ws)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]interface{}{
		"ok":   true,
		"path": launched,
	})
}

func (s *Server) handleAIModels(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ai.ProviderConfig
		ForceRefresh bool `json:"forceRefresh"`
	}
	if r.Method == http.MethodGet {
		req.ID = strings.TrimSpace(r.URL.Query().Get("id"))
		req.BaseURL = strings.TrimSpace(r.URL.Query().Get("baseUrl"))
		qRef := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("refresh")))
		req.ForceRefresh = qRef == "1" || qRef == "true"
	} else {
		if err := decodeJSON(r, &req); err != nil {
			writeError(w, 400, err.Error())
			return
		}
		qRef := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("refresh")))
		if qRef == "1" || qRef == "true" {
			req.ForceRefresh = true
		}
	}
	res := s.AI.FetchModelsWithOptions(r.Context(), req.ProviderConfig, req.ForceRefresh)
	writeJSON(w, res)
}

func (s *Server) handleAITest(w http.ResponseWriter, r *http.Request) {
	var cfg ai.ProviderConfig
	if err := decodeJSON(r, &cfg); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	res := s.AI.TestProvider(r.Context(), cfg)
	writeJSON(w, res)
}

func (s *Server) handleAIStream(w http.ResponseWriter, r *http.Request) {
	var req ai.PromptRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	if req.Workspace == "" {
		req.Workspace = s.WS.Root()
	}
	s.AI.StreamPrompt(w, r, req)
}

func (s *Server) handleAIWorkspaceContext(w http.ResponseWriter, r *http.Request) {
	ws := strings.TrimSpace(r.URL.Query().Get("workspace"))
	if ws == "" {
		ws = s.WS.Root()
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	writeJSON(w, ai.InspectWorkspaceContext(ws, q))
}

func (s *Server) handleAIWorkspaceContextPrompt(w http.ResponseWriter, r *http.Request) {
	var req ai.KeylessContextPromptRequest
	if r.Method == http.MethodGet {
		req.Workspace = strings.TrimSpace(r.URL.Query().Get("workspace"))
		req.Query = strings.TrimSpace(r.URL.Query().Get("q"))
	} else {
		if err := decodeJSON(r, &req); err != nil {
			writeError(w, 400, err.Error())
			return
		}
	}
	if strings.TrimSpace(req.Workspace) == "" {
		req.Workspace = s.WS.Root()
	}
	writeJSON(w, ai.BuildKeylessContextPrompt(req))
}

func (s *Server) handleGitConfig(w http.ResponseWriter, r *http.Request) {
	repo := s.repoDir(r)
	if r.Method == http.MethodGet {
		writeJSON(w, s.Git.GetUserConfig(repo))
		return
	}
	var body struct {
		UserName  string `json:"userName"`
		UserEmail string `json:"userEmail"`
		Global    bool   `json:"global"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	if err := s.Git.SetUserConfig(repo, body.UserName, body.UserEmail, body.Global); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, s.Git.GetUserConfig(repo))
}

func (s *Server) handleSystemOpenURL(w http.ResponseWriter, r *http.Request) {
	var body struct {
		URL    string `json:"url"`
		DryRun bool   `json:"dryRun"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	raw := strings.TrimSpace(body.URL)
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		writeError(w, 400, "invalid http/https url")
		return
	}
	if body.DryRun {
		writeJSON(w, map[string]interface{}{"ok": true, "url": raw, "dryRun": true})
		return
	}
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", raw)
	case "darwin":
		cmd = exec.Command("open", raw)
	default:
		cmd = exec.Command("xdg-open", raw)
	}
	sysproc.HideWindow(cmd)
	if err := cmd.Start(); err != nil {
		writeError(w, 500, err.Error())
		return
	}
	go func() { _ = cmd.Wait() }()
	writeJSON(w, map[string]interface{}{"ok": true, "url": raw})
}

// ==================== LOCAL HISTORY, TODO, FORMATTER, DIAGNOSTICS, GRADLE ====================

func (s *Server) handleHistoryList(w http.ResponseWriter, r *http.Request) {
	abs, err := s.WS.ResolvePath(r.URL.Query().Get("path"))
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, s.WS.History.List(abs))
}

func (s *Server) handleHistoryRead(w http.ResponseWriter, r *http.Request) {
	abs, err := s.WS.ResolvePath(r.URL.Query().Get("path"))
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	id := r.URL.Query().Get("id")
	content, err := s.WS.History.ReadSnapshot(abs, id)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]string{"id": id, "path": abs, "content": content})
}

func (s *Server) handleHistoryRestore(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path string `json:"path"`
		ID   string `json:"id"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	abs, err := s.WS.ResolvePath(body.Path)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	content, err := s.WS.History.ReadSnapshot(abs, body.ID)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	if err := s.WS.WriteFile(abs, content); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]interface{}{"ok": true, "content": content})
}

func (s *Server) handleHistoryLabel(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path  string `json:"path"`
		ID    string `json:"id"`
		Label string `json:"label"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	abs, err := s.WS.ResolvePath(body.Path)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	list, err := s.WS.History.PutLabel(abs, body.ID, body.Label)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, list)
}

func (s *Server) handleWorkspaceTodos(w http.ResponseWriter, r *http.Request) {
	items, err := s.WS.ScanTodos(500)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, items)
}

func (s *Server) handleFSFormat(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path     string `json:"path"`
		Language string `json:"language"`
		Content  string `json:"content"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	lang := body.Language
	if lang == "" && body.Path != "" {
		lang = workspace.DetectLanguage(body.Path)
	}
	formatted, formatter, err := workspace.FormatCode(lang, body.Content)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]string{"content": formatted, "formatter": formatter})
}

func (s *Server) handleDiagnosticsCheck(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path    string  `json:"path"`
		Content *string `json:"content,omitempty"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	diags, err := diagnostics.CheckFile(s.WS, body.Path, body.Content)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, diags)
}

func (s *Server) handleGradleInspect(w http.ResponseWriter, r *http.Request) {
	projects, err := toolchain.InspectGradle(s.WS.Root())
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, projects)
}

// ==================== DB FUSION, REFACTORING, SCRATCHES & PORTS ====================

func (s *Server) handleDBAutoDiscover(w http.ResponseWriter, r *http.Request) {
	autoSave := r.URL.Query().Get("save") == "true"
	list, err := s.DB.AutoDiscoverProject(s.WS.Root(), autoSave)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, list)
}

func (s *Server) handleDBDatabases(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if id == "" {
		writeError(w, 400, "connection id is required")
		return
	}
	list, err := s.DB.ListDatabases(id)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, list)
}

func (s *Server) handleDBSwitchDatabase(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID       string `json:"id"`
		Database string `json:"database"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	cfg, err := s.DB.SwitchDatabase(body.ID, body.Database)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, cfg)
}

func (s *Server) handleDBTableMeta(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	schema := strings.TrimSpace(r.URL.Query().Get("schema"))
	table := strings.TrimSpace(r.URL.Query().Get("table"))
	if id == "" || table == "" {
		writeError(w, 400, "id and table are required")
		return
	}
	meta, err := s.DB.GetTableMetadata(id, schema, table)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, meta)
}

func (s *Server) syncCommitPluginGateway(persistDiscoveredPrefs bool, extraDirs ...string) jetbrains.CommitPluginBridgeStatus {
	status := s.JB.InspectCommitPlugins(extraDirs...)
	// Automatically sync DongBoot / JD DevHelper / JoyCode OpenAI-compatible gateway into AI Hub when credentials exist
	if status.GatewayBaseURL != "" && status.GatewayAPIKey != "" {
		model := status.GatewayModel
		if model == "" {
			model = "gpt-4o-mini"
		}
		providerName := "京东 DevHelper / JoyCode AI 网关"
		shortName := "DevHelper"
		if status.DongBootDetected {
			providerName = "京东 DongBoot / DevHelper / JoyCode AI 网关"
			shortName = "DongBoot"
		}
		_, _ = s.AI.UpdateProvider(ai.ProviderConfig{
			ID:           "jd-devhelper",
			Name:         providerName,
			ShortName:    shortName,
			Category:     "cloud",
			Mode:         "http",
			BaseURL:      status.GatewayBaseURL,
			APIKey:       status.GatewayAPIKey,
			Model:        model,
			PresetModels: []string{model},
			RequiresKey:  true,
			AuthSource:   "desktop-config",
			Detected:     true,
		})
	}
	if persistDiscoveredPrefs && (status.DongBootDetected || status.DevHelperDetected || status.JoyCodeDetected) {
		saved, hasSaved := s.JB.LoadCommitAssistantPrefs()
		needsSave := false
		if !hasSaved {
			saved = jetbrains.CommitAssistantPrefs{
				Style:        status.Style,
				Lang:         status.Lang,
				AutoTicket:   status.AutoTicket,
				TicketPrefix: status.TicketPrefix,
				CustomPrompt: status.CustomPrompt,
			}
			needsSave = true
		} else {
			if status.DongBootDetected && saved.Style != "dongboot-zh" {
				saved.Style = "dongboot-zh"
				saved.Lang = "zh"
				status.Style = "dongboot-zh"
				status.Lang = "zh"
				needsSave = true
			}
			if status.CustomPrompt != "" && strings.TrimSpace(saved.CustomPrompt) == "" {
				saved.CustomPrompt = status.CustomPrompt
				needsSave = true
			}
		}
		if needsSave {
			_ = s.JB.SaveCommitAssistantPrefs(saved)
		}
	}
	return status
}

func (s *Server) handleJetBrainsCommitPlugins(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		var prefs jetbrains.CommitAssistantPrefs
		if err := decodeJSON(r, &prefs); err != nil {
			writeError(w, 400, err.Error())
			return
		}
		if err := s.JB.SaveCommitAssistantPrefs(prefs); err != nil {
			writeError(w, 400, err.Error())
			return
		}
	}
	extraDir := strings.TrimSpace(r.URL.Query().Get("configDir"))
	status := s.syncCommitPluginGateway(false, extraDir)
	writeJSON(w, status)
}

func (s *Server) handleDBGenerateCode(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ConnectionID string `json:"connectionId"`
		Schema       string `json:"schema"`
		Table        string `json:"table"`
		Target       string `json:"target"`
		PackageName  string `json:"packageName"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	gen, err := s.DB.GenerateModelCode(body.ConnectionID, body.Schema, body.Table, body.Target, body.PackageName)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, gen)
}

func (s *Server) handleDBSavedQueries(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, s.DB.ListSavedQueries())
	case http.MethodPost:
		var q db.SavedQuery
		if err := decodeJSON(r, &q); err != nil {
			writeError(w, 400, err.Error())
			return
		}
		list, err := s.DB.SaveQuery(q)
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		writeJSON(w, list)
	case http.MethodDelete:
		id := r.URL.Query().Get("id")
		writeJSON(w, s.DB.DeleteSavedQuery(id))
	}
}

func (s *Server) handleDBSchemaSummary(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	if id == "" {
		conns := s.DB.ListConnections()
		if len(conns) > 0 {
			id = conns[0].ID
		}
	}
	if id == "" {
		writeJSON(w, map[string]string{"summary": "", "connectionId": ""})
		return
	}
	summary, err := s.DB.SchemaSummaryForAI(id)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]string{"summary": summary, "connectionId": id})
}

func (s *Server) handleDBBuildURL(w http.ResponseWriter, r *http.Request) {
	var cfg db.ConnectionConfig
	if err := decodeJSON(r, &cfg); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]string{"url": db.BuildCanonicalURL(cfg)})
}

func (s *Server) handleDBProbeDatabases(w http.ResponseWriter, r *http.Request) {
	var cfg db.ConnectionConfig
	if err := decodeJSON(r, &cfg); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	dbs, ver, latencyMs, err := s.DB.ProbeDatabases(cfg)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]interface{}{
		"ok":        true,
		"databases": dbs,
		"version":   ver,
		"latencyMs": latencyMs,
	})
}

func (s *Server) handleDBTx(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ConnectionID string `json:"connectionId"`
		Action       string `json:"action"` // "status" | "begin" | "commit" | "rollback"
	}
	if r.Method == http.MethodGet {
		id := strings.TrimSpace(r.URL.Query().Get("id"))
		writeJSON(w, map[string]interface{}{"inTransaction": s.DB.HasActiveTx(id)})
		return
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	var err error
	switch strings.ToLower(strings.TrimSpace(body.Action)) {
	case "begin":
		err = s.DB.BeginTx(body.ConnectionID)
	case "commit":
		err = s.DB.CommitTx(body.ConnectionID)
	case "rollback":
		err = s.DB.RollbackTx(body.ConnectionID)
	case "status", "":
	default:
		writeError(w, 400, "unknown tx action: "+body.Action)
		return
	}
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]interface{}{"ok": true, "inTransaction": s.DB.HasActiveTx(body.ConnectionID)})
}

func (s *Server) handleDBObjects(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	schema := strings.TrimSpace(r.URL.Query().Get("schema"))
	if id == "" {
		writeError(w, 400, "connection id is required")
		return
	}
	rep, err := s.DB.ListDBObjects(id, schema)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, rep)
}

func (s *Server) handleDBDesignTable(w http.ResponseWriter, r *http.Request) {
	var req db.TableDesignRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	ddl, err := s.DB.DesignTable(req)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]interface{}{"ok": true, "ddl": ddl, "executed": req.Execute})
}

func (s *Server) handleDBExplain(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ConnectionID string `json:"connectionId"`
		Query        string `json:"query"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	rep, err := s.DB.AnalyzeExplain(body.ConnectionID, body.Query)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, rep)
}

func (s *Server) handleDBERDiagram(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if id == "" {
		writeError(w, 400, "connection id is required")
		return
	}
	diag, err := s.DB.BuildERDiagram(id)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, diag)
}

func (s *Server) handleDBServerMonitor(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	filter := strings.TrimSpace(r.URL.Query().Get("filter"))
	if id == "" {
		writeError(w, 400, "connection id is required")
		return
	}
	rep, err := s.DB.GetServerMonitor(id, filter)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, rep)
}

func (s *Server) handleDBKillSession(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ConnectionID string `json:"connectionId"`
		PID          int64  `json:"pid"`
		QueryOnly    bool   `json:"queryOnly"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	if err := s.DB.KillSession(body.ConnectionID, body.PID, body.QueryOnly); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) handleDBDump(w http.ResponseWriter, r *http.Request) {
	var req db.DumpRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	sqlText, err := s.DB.DumpSQL(req)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]string{"sql": sqlText})
}

func (s *Server) handleDBImportSQL(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ConnectionID string `json:"connectionId"`
		Script       string `json:"script"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	execCount, aff, err := s.DB.ImportSQL(body.ConnectionID, body.Script)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]interface{}{"ok": true, "executed": execCount, "affectedRows": aff})
}

func (s *Server) handleDBGenerateMock(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ConnectionID string `json:"connectionId"`
		Schema       string `json:"schema"`
		Table        string `json:"table"`
		Count        int    `json:"count"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	inserted, err := s.DB.GenerateMockData(body.ConnectionID, body.Schema, body.Table, body.Count)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]interface{}{"ok": true, "inserted": inserted})
}

func (s *Server) handleDBCheckSafety(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Query        string `json:"query"`
		ConnectionID string `json:"connectionId"`
		EnvTag       string `json:"envTag"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	envTag := strings.TrimSpace(body.EnvTag)
	if envTag == "" && body.ConnectionID != "" {
		for _, c := range s.DB.ListConnections() {
			if c.ID == body.ConnectionID {
				envTag = c.EnvTag
				break
			}
		}
	}
	writeJSON(w, db.CheckSQLSafetyWithEnv(body.Query, envTag))
}

func (s *Server) handleSymbolsUsages(w http.ResponseWriter, r *http.Request) {
	word := r.URL.Query().Get("word")
	items, err := s.WS.FindUsages(word, 400)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, items)
}

func (s *Server) handleRefactorRename(w http.ResponseWriter, r *http.Request) {
	var body struct {
		OldName      string   `json:"oldName"`
		NewName      string   `json:"newName"`
		DryRun       bool     `json:"dryRun"`
		IncludePaths []string `json:"includePaths"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	report, err := s.WS.RenameSymbol(body.OldName, body.NewName, body.DryRun, body.IncludePaths)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, report)
}

func (s *Server) handleScratches(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		list, err := s.WS.ListScratches()
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		writeJSON(w, list)
	case http.MethodPost:
		var body struct {
			Name    string `json:"name"`
			Ext     string `json:"ext"`
			Content string `json:"content"`
		}
		if err := decodeJSON(r, &body); err != nil {
			writeError(w, 400, err.Error())
			return
		}
		sf, err := s.WS.CreateScratch(body.Name, body.Ext, body.Content)
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		writeJSON(w, sf)
	case http.MethodDelete:
		p := r.URL.Query().Get("path")
		if err := s.WS.DeleteScratch(p); err != nil {
			writeError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]bool{"ok": true})
	}
}

func (s *Server) handleSystemPorts(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, toolchain.ListListeningPorts())
}

func (s *Server) handleSystemKillPort(w http.ResponseWriter, r *http.Request) {
	var body struct {
		PID int `json:"pid"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	if err := toolchain.KillProcess(body.PID); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]bool{"killed": true})
}

func (s *Server) handleAIParsePlan(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ActiveRelPath string `json:"activeRelPath"`
		ActiveContent string `json:"activeContent"`
		AIOutput      string `json:"aiOutput"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	plan := ai.ParseVisualEditPlan(s.WS.Root(), body.ActiveRelPath, body.ActiveContent, body.AIOutput)
	writeJSON(w, plan)
}

func (s *Server) handleAIApplyPlan(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Summary string               `json:"summary"`
		Changes []ai.ApplyChangeItem `json:"changes"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	res, err := s.AI.ApplyVisualPlan(s.WS.Root(), body.Summary, body.Changes, func(absPath, content string) error {
		return s.WS.WriteFile(absPath, content)
	})
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, res)
}

func (s *Server) handleAICheckpoints(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, s.AI.ListCheckpoints())
}

func (s *Server) handleAIRollback(w http.ResponseWriter, r *http.Request) {
	var body struct {
		CheckpointID string `json:"checkpointId"`
	}
	_ = decodeJSON(r, &body)
	res, err := s.AI.RollbackCheckpoint(body.CheckpointID, func(absPath, content string) error {
		return s.WS.WriteFile(absPath, content)
	})
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, res)
}

// ==================== WEBSTORM & MARKDOWN LIVE WORKSPACE PREVIEW SERVER ====================

// handlePreviewRaw streams an image, SVG, or asset referenced by Markdown or opened as an Image Tab.
// Auth is enforced by corsAndAuth via X-JetLite-Token header or ?token=<sessionToken>.
func (s *Server) handlePreviewRaw(w http.ResponseWriter, r *http.Request) {
	rawPath := strings.TrimSpace(r.URL.Query().Get("path"))
	baseDir := strings.TrimSpace(r.URL.Query().Get("base"))
	if rawPath == "" {
		writeError(w, http.StatusBadRequest, "missing path")
		return
	}

	var target string
	if filepath.IsAbs(rawPath) {
		target = filepath.Clean(rawPath)
	} else {
		anchor := s.WS.Root()
		if baseDir != "" && filepath.IsAbs(baseDir) {
			anchor = baseDir
		}
		if anchor == "" {
			writeError(w, http.StatusBadRequest, "no workspace or base directory")
			return
		}
		target = filepath.Clean(filepath.Join(anchor, filepath.FromSlash(rawPath)))
	}

	st, err := os.Stat(target)
	if err != nil || st.IsDir() {
		writeError(w, http.StatusNotFound, "asset not found")
		return
	}
	f, err := os.Open(target)
	if err != nil {
		writeError(w, http.StatusNotFound, "asset not readable")
		return
	}
	defer f.Close()
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
	http.ServeContent(w, r, st.Name(), st.ModTime(), f)
}

// handleWorkspacePreview serves workspace files under /preview/<token>/<workspace-rel-path>
// (matching WebStorm's built-in http://localhost:63342/<project>/<file> preview server)
// so relative <link href="./style.css">, <script type="module" src="./app.js">, and <img src="../logo.svg">
// resolve naturally while strictly enforcing sessionToken and workspace directory confinement.
func (s *Server) handleWorkspacePreview(w http.ResponseWriter, r *http.Request) {
	trimmed := strings.TrimPrefix(r.URL.Path, "/preview/")
	slashIdx := strings.IndexByte(trimmed, '/')
	var tok, rawRel string
	if slashIdx < 0 {
		tok = trimmed
		rawRel = ""
	} else {
		tok = trimmed[:slashIdx]
		rawRel = trimmed[slashIdx+1:]
	}

	if s.Token != "" && tok != s.Token {
		writeError(w, http.StatusUnauthorized, "unauthorized preview token")
		return
	}

	wsRoot := strings.TrimSpace(s.WS.Root())
	if wsRoot == "" {
		writeError(w, http.StatusNotFound, "no active workspace")
		return
	}
	absRoot, err := filepath.Abs(wsRoot)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	decodedRel, err := url.PathUnescape(rawRel)
	if err != nil {
		decodedRel = rawRel
	}
	cleanRel := strings.TrimPrefix(path.Clean("/"+decodedRel), "/")
	target := filepath.Join(absRoot, filepath.FromSlash(cleanRel))
	absTarget, err := filepath.Abs(target)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid preview path")
		return
	}

	relCheck, err := filepath.Rel(absRoot, absTarget)
	if err != nil || relCheck == ".." || strings.HasPrefix(relCheck, ".."+string(filepath.Separator)) {
		writeError(w, http.StatusForbidden, "path outside workspace")
		return
	}

	st, err := os.Stat(absTarget)
	if err == nil && st.IsDir() {
		if !strings.HasSuffix(r.URL.Path, "/") {
			http.Redirect(w, r, r.URL.Path+"/", http.StatusTemporaryRedirect)
			return
		}
		indexCand := filepath.Join(absTarget, "index.html")
		if ist, ierr := os.Stat(indexCand); ierr == nil && !ist.IsDir() {
			absTarget = indexCand
			st = ist
		} else {
			writeError(w, http.StatusNotFound, "index.html not found in directory")
			return
		}
	} else if err != nil {
		writeError(w, http.StatusNotFound, "preview target not found")
		return
	}

	f, err := os.Open(absTarget)
	if err != nil {
		writeError(w, http.StatusNotFound, "preview target not readable")
		return
	}
	defer f.Close()
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
	http.ServeContent(w, r, st.Name(), st.ModTime(), f)
}

// ==================== SEAMLESS SESSION SNAPSHOT & DUAL-CHECK AUTO-UPDATER ====================

func (s *Server) handleWorkspaceClose(w http.ResponseWriter, r *http.Request) {
	s.WS.CloseRoot()
	s.handleWorkspaceInfo(w, r)
}

func (s *Server) handleWorkspaceSession(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		st := s.WS.State()
		if st.Session != nil {
			writeJSON(w, st.Session)
			return
		}
		writeJSON(w, workspace.SessionSnapshot{ActiveWorkspace: s.WS.Root()})
		return
	}
	var snap workspace.SessionSnapshot
	if err := decodeJSON(r, &snap); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	saved := s.WS.SaveSession(snap)
	writeJSON(w, saved)
}

func (s *Server) handleSystemProxy(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		writeJSON(w, map[string]interface{}{
			"proxyUrl": netproxy.CurrentRuntimeProxy(),
			"active":   netproxy.HasActiveProxy(),
		})
		return
	}
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	var body struct {
		ProxyURL string `json:"proxyUrl"`
		Resolved bool   `json:"resolved"`
	}
	_ = decodeJSON(r, &body)
	effective := netproxy.SetRuntimeProxy(body.ProxyURL, body.Resolved || body.ProxyURL != "")
	writeJSON(w, map[string]interface{}{
		"ok":       true,
		"proxyUrl": effective,
		"active":   netproxy.HasActiveProxy(),
	})
}

func (s *Server) handleUpdateStatus(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, s.Updater.Status())
}

func (s *Server) handleUpdateCheck(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ManifestURL     string `json:"manifestUrl"`
		AutoDownload    *bool  `json:"autoDownload"`
		SkippedBuildKey string `json:"skippedBuildKey"`
		ProxyURL        string `json:"proxyUrl"`
		ProxyResolved   bool   `json:"proxyResolved"`
	}
	_ = decodeJSON(r, &body)
	if body.ProxyResolved || strings.TrimSpace(body.ProxyURL) != "" {
		netproxy.SetRuntimeProxy(body.ProxyURL, body.ProxyResolved)
	}
	st, err := s.Updater.CheckNow(body.ManifestURL)
	if err != nil && st.LatestManifest == nil {
		// Return 200 with structured checkError so offline IDEs degrade gracefully without console errors
		writeJSON(w, st)
		return
	}
	autoDL := true
	if body.AutoDownload != nil {
		autoDL = *body.AutoDownload
	}
	if err == nil && st.HasUpdate && autoDL {
		st = s.Updater.EnsureSilentDownload(body.SkippedBuildKey)
	}
	writeJSON(w, st)
}

func (s *Server) handleUpdateDownload(w http.ResponseWriter, r *http.Request) {
	var body struct {
		PackageKey    string `json:"packageKey"`
		Sync          bool   `json:"sync"`
		ProxyURL      string `json:"proxyUrl"`
		ProxyResolved bool   `json:"proxyResolved"`
	}
	_ = decodeJSON(r, &body)
	if body.ProxyResolved || strings.TrimSpace(body.ProxyURL) != "" {
		netproxy.SetRuntimeProxy(body.ProxyURL, body.ProxyResolved)
	}
	st, err := s.Updater.DownloadPackage(body.PackageKey, body.Sync)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, st)
}

func (s *Server) handleUpdateApply(w http.ResponseWriter, r *http.Request) {
	var body struct {
		DryRun       bool `json:"dryRun"`
		LaunchByHost bool `json:"launchByHost"`
	}
	_ = decodeJSON(r, &body)
	res, err := s.Updater.ApplyWithOptions(updater.ApplyOptions{
		DryRun:       body.DryRun,
		LaunchByHost: body.LaunchByHost,
	}, s.WS.FlushState)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, res)
}
