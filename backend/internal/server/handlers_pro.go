package server

import (
	"fmt"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"jetlite-core/internal/ai"
	"jetlite-core/internal/db"
	"jetlite-core/internal/jetbrains"
	"jetlite-core/internal/toolchain"
	"jetlite-core/internal/workspace"
)

// ==================== JETBRAINS JCEF WEBVIEW HOST & JOYCODE BRIDGE ====================

func (s *Server) servePluginWebViewAsset(w http.ResponseWriter, r *http.Request, pluginID, assetRel string) {
	if strings.Contains(assetRel, "..") || strings.Contains(pluginID, "..") {
		writeError(w, http.StatusForbidden, "path traversal blocked")
		return
	}
	target, err := s.JB.ResolvePluginWebViewFile(pluginID, assetRel)
	if err != nil {
		if strings.Contains(strings.ToLower(err.Error()), "traversal") {
			writeError(w, http.StatusForbidden, err.Error())
			return
		}
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
	ext := strings.ToLower(filepath.Ext(target))
	if ext == ".html" || ext == ".htm" {
		raw, rErr := os.ReadFile(target)
		if rErr != nil {
			writeError(w, http.StatusNotFound, "webview html unreadable")
			return
		}
		theme := s.WS.State().ActiveTheme
		if theme == "" {
			theme = "obsidian-dark"
		}
		bridge := jetbrains.BuildJCEFBridgeScript(pluginID, theme, s.Token, s.WS.Root())
		html := string(raw)
		low := strings.ToLower(html)
		if idx := strings.Index(low, "</head>"); idx >= 0 {
			html = html[:idx] + "\n" + bridge + "\n" + html[idx:]
		} else if idx := strings.Index(low, "<body"); idx >= 0 {
			html = html[:idx] + bridge + "\n" + html[idx:]
		} else {
			html = bridge + "\n" + html
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte(html))
		return
	}
	if ct := mime.TypeByExtension(ext); ct != "" {
		w.Header().Set("Content-Type", ct)
	}
	http.ServeFile(w, r, target)
}

// handlePluginWebViewPath serves /plugin-webview/<token>/<pluginId>/<assetPath> so relative JS/CSS work without 401.
func (s *Server) handlePluginWebViewPath(w http.ResponseWriter, r *http.Request) {
	trimmed := strings.TrimPrefix(r.URL.Path, "/plugin-webview/")
	parts := strings.SplitN(trimmed, "/", 3)
	if len(parts) < 2 {
		writeError(w, http.StatusBadRequest, "usage: /plugin-webview/<token>/<pluginId>/<assetPath>")
		return
	}
	tok := parts[0]
	if s.Token != "" && tok != s.Token {
		writeError(w, http.StatusUnauthorized, "unauthorized plugin webview token")
		return
	}
	pluginID, _ := url.PathUnescape(parts[1])
	assetRel := "index.html"
	if len(parts) == 3 && strings.TrimSpace(parts[2]) != "" {
		if u, err := url.PathUnescape(parts[2]); err == nil {
			assetRel = u
		} else {
			assetRel = parts[2]
		}
	}
	s.servePluginWebViewAsset(w, r, pluginID, assetRel)
}

// handlePluginWebViewAPI serves /api/plugins/webview/<pluginId>/<assetPath> (auth enforced by corsAndAuth).
func (s *Server) handlePluginWebViewAPI(w http.ResponseWriter, r *http.Request) {
	trimmed := strings.TrimPrefix(r.URL.Path, "/api/plugins/webview/")
	parts := strings.SplitN(trimmed, "/", 2)
	if len(parts) < 1 || strings.TrimSpace(parts[0]) == "" {
		writeError(w, http.StatusBadRequest, "pluginId required")
		return
	}
	pluginID, _ := url.PathUnescape(parts[0])
	assetRel := "index.html"
	if len(parts) == 2 && strings.TrimSpace(parts[1]) != "" {
		if u, err := url.PathUnescape(parts[1]); err == nil {
			assetRel = u
		} else {
			assetRel = parts[1]
		}
	}
	s.servePluginWebViewAsset(w, r, pluginID, assetRel)
}

// handlePluginJCEFRPC serves bidirectional JCEF / WebView plugin RPC calls (window.cefQuery / window.jbCefBridge).
func (s *Server) handlePluginJCEFRPC(w http.ResponseWriter, r *http.Request) {
	var body struct {
		PluginID string         `json:"pluginId"`
		Method   string         `json:"method"`
		Params   map[string]any `json:"params"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	m := strings.ToLower(strings.TrimSpace(body.Method))
	strParam := func(k string) string {
		if body.Params == nil {
			return ""
		}
		if v, ok := body.Params[k]; ok && v != nil {
			return strings.TrimSpace(fmt.Sprintf("%v", v))
		}
		return ""
	}
	switch m {
	case "ping", "health":
		writeJSON(w, map[string]any{"ok": true, "host": "MASTERBRAIN", "pluginId": body.PluginID})
	case "getworkspace", "workspace":
		writeJSON(w, map[string]any{"ok": true, "root": s.WS.Root(), "theme": s.WS.State().ActiveTheme})
	case "listfiles", "files":
		tree, err := s.WS.ListDirCompact("", false, 2, false)
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true, "tree": tree})
	case "readfile":
		p := strParam("path")
		abs, err := s.WS.ResolvePath(p)
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		fc, err := s.WS.ReadFile(abs)
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true, "file": fc})
	case "writefile":
		p := strParam("path")
		content := ""
		if body.Params != nil && body.Params["content"] != nil {
			content = fmt.Sprintf("%v", body.Params["content"])
		}
		abs, err := s.WS.ResolvePath(p)
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		if err := s.WS.WriteFile(abs, content); err != nil {
			writeError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true, "path": abs})
	case "getgitstatus", "gitstatus":
		st, _ := s.Git.Status(s.repoDir(r))
		writeJSON(w, map[string]any{"ok": true, "status": st})
	case "getgitdiff", "gitdiff":
		diff, err := s.Git.FullWorkingDiffForPaths(s.repoDir(r), false, nil, true)
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true, "diff": diff})
	case "getbranches", "branches":
		branches, err := s.Git.Branches(s.repoDir(r))
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true, "branches": branches})
	case "shownotification", "notify":
		writeJSON(w, map[string]any{"ok": true, "message": strParam("message")})
	default:
		writeJSON(w, map[string]any{
			"ok":       true,
			"pluginId": body.PluginID,
			"method":   body.Method,
			"echo":     body.Params,
		})
	}
}

func (s *Server) handleActivateJoyCode(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ExtraDir string `json:"extraDir"`
	}
	_ = decodeJSON(r, &body)
	var extra []string
	if strings.TrimSpace(body.ExtraDir) != "" {
		extra = append(extra, strings.TrimSpace(body.ExtraDir))
	}
	pm, err := s.JB.ActivateJoyCodePlugin(extra...)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	// Sync DevHelper / JoyCode gateway if discovered
	status := s.JB.InspectCommitPlugins(body.ExtraDir)
	if status.GatewayBaseURL != "" && status.GatewayAPIKey != "" {
		model := status.GatewayModel
		if model == "" {
			model = "gpt-4o-mini"
		}
		_, _ = s.AI.UpdateProvider(ai.ProviderConfig{
			ID:           "jd-devhelper",
			Name:         "京东 DevHelper / JoyCode AI 网关",
			ShortName:    "DevHelper",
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
	writeJSON(w, map[string]any{
		"ok":           true,
		"plugin":       pm,
		"plugins":      s.JB.ListPlugins(),
		"commitStatus": status,
	})
}

// ==================== PYCHARM PRO & WEBSTORM HANDLERS ====================

func (s *Server) handleNodeInspect(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, toolchain.InspectNode(s.WS.Root()))
}

func (s *Server) handlePythonVenvCreate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		BasePython string `json:"basePython"`
		DirName    string `json:"dirName"`
		UseUV      bool   `json:"useUv"`
		Activate   bool   `json:"activate"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	pyBin, out, err := toolchain.CreatePythonVenv(s.WS.Root(), body.BasePython, body.DirName, body.UseUV)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	toolchain.InvalidatePythonCache()
	if body.Activate || body.DirName == "" {
		s.WS.UpdateState(func(cur *workspace.AppState) {
			cur.PythonInterpreter = pyBin
		})
	}
	writeJSON(w, map[string]any{
		"ok":          true,
		"pythonPath":  pyBin,
		"interpreter": pyBin,
		"output":      out,
		"pythonInfo":  toolchain.InspectPython(s.WS.Root(), pyBin),
	})
}

func (s *Server) handlePythonPackages(w http.ResponseWriter, r *http.Request) {
	var body struct {
		PythonBin string `json:"pythonBin"`
		Python    string `json:"python"`
		Op        string `json:"op"` // install, upgrade, uninstall, install-requirements, freeze, outdated
		Package   string `json:"package"`
		Pkg       string `json:"pkg"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	py := strings.TrimSpace(body.PythonBin)
	if py == "" {
		py = strings.TrimSpace(body.Python)
	}
	if py == "" {
		py = s.WS.State().PythonInterpreter
	}
	pkgName := strings.TrimSpace(body.Package)
	if pkgName == "" {
		pkgName = strings.TrimSpace(body.Pkg)
	}
	res, err := toolchain.ManagePythonPackages(py, s.WS.Root(), body.Op, pkgName)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	toolchain.InvalidatePythonCache()
	writeJSON(w, res)
}

func (s *Server) handlePythonConsoleExec(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Code      string `json:"code"`
		PythonBin string `json:"pythonBin"`
		Cwd       string `json:"cwd"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	py := strings.TrimSpace(body.PythonBin)
	if py == "" {
		py = s.WS.State().PythonInterpreter
	}
	cwd := strings.TrimSpace(body.Cwd)
	if cwd == "" {
		cwd = s.WS.Root()
	}
	res, err := s.PyConsole.Exec(py, cwd, body.Code)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, res)
}

func (s *Server) handlePythonConsoleVars(w http.ResponseWriter, r *http.Request) {
	py := s.WS.State().PythonInterpreter
	res, err := s.PyConsole.Vars(py, s.WS.Root())
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, res)
}

func (s *Server) handlePythonConsoleReset(w http.ResponseWriter, r *http.Request) {
	py := s.WS.State().PythonInterpreter
	res, err := s.PyConsole.Reset(py, s.WS.Root())
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, res)
}

func (s *Server) handleNotebookRead(w http.ResponseWriter, r *http.Request) {
	rawPath := strings.TrimSpace(r.URL.Query().Get("path"))
	abs, err := s.WS.ResolvePath(rawPath)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	nb, err := toolchain.ReadNotebook(abs)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, nb)
}

func (s *Server) handleNotebookSave(w http.ResponseWriter, r *http.Request) {
	var body toolchain.NotebookData
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	abs, err := s.WS.ResolvePath(body.Path)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	if err := toolchain.SaveNotebook(abs, body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]any{"ok": true, "path": abs})
}

func (s *Server) handleNotebookExec(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Code      string `json:"code"`
		PythonBin string `json:"pythonBin"`
		Path      string `json:"path"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	py := strings.TrimSpace(body.PythonBin)
	if py == "" {
		py = s.WS.State().PythonInterpreter
	}
	cwd := s.WS.Root()
	if body.Path != "" {
		if abs, err := s.WS.ResolvePath(body.Path); err == nil {
			cwd = filepath.Dir(abs)
		}
	}
	res, err := toolchain.ExecNotebookCell(s.PyConsole, py, cwd, body.Code)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, res)
}

func (s *Server) handleTestsDiscover(w http.ResponseWriter, r *http.Request) {
	file := strings.TrimSpace(r.URL.Query().Get("file"))
	if file != "" {
		if abs, err := s.WS.ResolvePath(file); err == nil {
			file = abs
		}
	}
	writeJSON(w, toolchain.DiscoverTests(s.WS.Root(), file))
}

func (s *Server) handleTestsRun(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Framework  string `json:"framework"`
		TargetFile string `json:"targetFile"`
		TestName   string `json:"testName"`
		PythonBin  string `json:"pythonBin"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	py := strings.TrimSpace(body.PythonBin)
	if py == "" {
		py = s.WS.State().PythonInterpreter
	}
	tf := strings.TrimSpace(body.TargetFile)
	if tf != "" {
		if abs, err := s.WS.ResolvePath(tf); err == nil {
			tf = abs
		}
	}
	rep, err := toolchain.RunTests(s.WS.Root(), py, body.Framework, tf, body.TestName)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, rep)
}

// ==================== MULTI-LANGUAGE CODE ACTIONS & GUTTER RUN TARGETS ====================

func (s *Server) handleWorkspaceCodeAction(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Action    string           `json:"action"` // optimize-imports, generate, extract-variable, extract-method, quick-fixes
		Path      string           `json:"path"`
		Language  string           `json:"language"`
		Content   string           `json:"content"`
		Line      int              `json:"line"`
		EndLine   int              `json:"endLine"`
		StartCol  int              `json:"startCol"`
		EndCol    int              `json:"endCol"`
		Kind      string           `json:"kind"`
		Name      string           `json:"name"`
		Diags     []map[string]any `json:"diagnostics"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	lang := strings.TrimSpace(body.Language)
	if lang == "" && body.Path != "" {
		lang = workspace.DetectLanguage(body.Path)
	}
	switch strings.ToLower(strings.TrimSpace(body.Action)) {
	case "optimize-imports":
		updated, removed := workspace.OptimizeImports(lang, body.Content)
		writeJSON(w, map[string]any{"ok": true, "content": updated, "removedCount": removed})
	case "generate":
		updated, insertLine, err := workspace.GenerateCode(lang, body.Content, body.Line, body.Kind)
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true, "content": updated, "line": insertLine})
	case "extract-variable":
		endLn := body.EndLine
		if endLn == 0 {
			endLn = body.Line
		}
		updated, err := workspace.ExtractVariable(lang, body.Content, body.Line, body.StartCol, endLn, body.EndCol, body.Name)
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true, "content": updated})
	case "extract-method":
		endLn := body.EndLine
		if endLn < body.Line {
			endLn = body.Line
		}
		updated, err := workspace.ExtractMethod(lang, body.Content, body.Line, endLn, body.Name)
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true, "content": updated})
	case "quick-fixes":
		fixes := workspace.ComputeQuickFixes(lang, body.Content, body.Line, body.Diags)
		writeJSON(w, map[string]any{"ok": true, "fixes": fixes})
	default:
		writeError(w, 400, "unknown code action: "+body.Action)
	}
}

func (s *Server) handleSymbolsGutterRun(w http.ResponseWriter, r *http.Request) {
	rawPath := strings.TrimSpace(r.URL.Query().Get("path"))
	if rawPath == "" {
		writeJSON(w, []workspace.GutterRunItem{})
		return
	}
	abs, err := s.WS.ResolvePath(rawPath)
	if err != nil {
		writeJSON(w, []workspace.GutterRunItem{})
		return
	}
	b, err := os.ReadFile(abs)
	if err != nil {
		writeJSON(w, []workspace.GutterRunItem{})
		return
	}
	rel := filepath.Base(abs)
	if root := s.WS.Root(); root != "" {
		if r, e := filepath.Rel(root, abs); e == nil {
			rel = filepath.ToSlash(r)
		}
	}
	writeJSON(w, workspace.ComputeGutterRunTargets(s.WS.Root(), abs, rel, string(b)))
}

// ==================== DATABASE PRO WORKBENCH EXTENSIONS ====================

func (s *Server) handleDBTableOps(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, 405, "method not allowed")
		return
	}
	var req db.TableOpRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	res, err := s.DB.TableOp(req)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, res)
}

func (s *Server) handleDBImportData(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, 405, "method not allowed")
		return
	}
	var req db.DataImportRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	res, err := s.DB.ImportTableData(req)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, res)
}

func (s *Server) handleDBSchemaDiff(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, 405, "method not allowed")
		return
	}
	var req db.SchemaDiffRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	rep, err := s.DB.DiffSchemas(req)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, rep)
}

func (s *Server) handleDBSearchData(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, 405, "method not allowed")
		return
	}
	var req db.DataSearchRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	hits, err := s.DB.SearchDataAcrossTables(req)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, hits)
}

func (s *Server) handleDBColumnStats(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ConnectionID string `json:"connectionId"`
		Schema       string `json:"schema"`
		Table        string `json:"table"`
		Column       string `json:"column"`
	}
	if r.Method == http.MethodGet {
		body.ConnectionID = r.URL.Query().Get("id")
		body.Schema = r.URL.Query().Get("schema")
		body.Table = r.URL.Query().Get("table")
		body.Column = r.URL.Query().Get("column")
	} else if err := decodeJSON(r, &body); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	rep, err := s.DB.GetColumnStats(body.ConnectionID, body.Schema, body.Table, body.Column)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, rep)
}

func (s *Server) handleDBBatchEdit(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, 405, "method not allowed")
		return
	}
	var req db.BatchEditRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	n, err := s.DB.BatchEditRows(req)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]any{"ok": true, "affected": n})
}

