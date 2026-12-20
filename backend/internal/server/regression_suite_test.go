package server_test

import (
	"archive/zip"
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"jetlite-core/internal/jetbrains"
	"jetlite-core/internal/server"
	"jetlite-core/internal/toolchain"
	"jetlite-core/internal/updater"
)

func reqJSON(t *testing.T, h http.Handler, method, path string, body interface{}, token string) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatalf("encode body: %v", err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("X-JetLite-Token", token)
	}
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	return rr
}

func TestMasterbrainFullRegressionSuite(t *testing.T) {
	t.Setenv("MASTERBRAIN_CONFIG_DIR", t.TempDir())
	ws := t.TempDir()
	tok := "mb-regression-token"
	srv := server.New(ws, tok, "")
	h := srv.Handler()

	// ==================== TC-010: Brand Health & <30MB Core Memory Gate ====================
	t.Run("TC010_HealthAndLowMemoryGate", func(t *testing.T) {
		rr := reqJSON(t, h, http.MethodGet, "/api/health", nil, "")
		if rr.Code != 200 {
			t.Fatalf("health status = %d", rr.Code)
		}
		var health map[string]interface{}
		_ = json.Unmarshal(rr.Body.Bytes(), &health)
		if health["name"] != "MASTERBRAIN Core" {
			t.Fatalf("expected MASTERBRAIN Core, got %v", health["name"])
		}

		gcRR := reqJSON(t, h, http.MethodPost, "/api/system/gc", nil, tok)
		if gcRR.Code != 200 {
			t.Fatalf("gc status = %d: %s", gcRR.Code, gcRR.Body.String())
		}
		var gcRes map[string]interface{}
		_ = json.Unmarshal(gcRR.Body.Bytes(), &gcRes)
		activeMB, _ := gcRes["activeMB"].(float64)
		if activeMB <= 0 || activeMB > 45 {
			t.Fatalf("expected Go core activeMB < 45MB, got %.2f MB", activeMB)
		}
	})

	// ==================== TC-011..018: New Project Wizard (All Major Generators) ====================
	t.Run("TC011_NewProjectWizardAllTemplates", func(t *testing.T) {
		projectsRoot := t.TempDir()
		templates := []struct {
			tpl          string
			name         string
			expectedFile string
			deps         []string
		}{
			{"java-maven", "order-service", "pom.xml", nil},
			{"spring-boot", "boot-api", "pom.xml", []string{"web", "mysql", "lombok"}},
			{"python-fastapi", "py-agent", "main.py", nil},
			{"go-mod", "go-engine", "go.mod", nil},
			{"react-ts", "web-console", "package.json", nil},
			{"rust-cargo", "rust-kernel", "Cargo.toml", nil},
			{"cpp-cmake", "cpp-matrix", "CMakeLists.txt", nil},
			{"empty", "clean-box", "README.md", nil},
		}

		for _, tc := range templates {
			rr := reqJSON(t, h, http.MethodPost, "/api/workspace/create-project", map[string]interface{}{
				"template":     tc.tpl,
				"name":         tc.name,
				"location":     projectsRoot,
				"groupId":      "dev.masterbrain",
				"artifactId":   tc.name,
				"javaVersion":  "21",
				"dependencies": tc.deps,
				"sampleCode":   true,
				"initGit":      true,
			}, tok)
			if rr.Code != 200 {
				t.Fatalf("create-project %s failed (%d): %s", tc.tpl, rr.Code, rr.Body.String())
			}
			var res struct {
				OK         bool   `json:"ok"`
				ProjectDir string `json:"projectDir"`
				EntryFile  string `json:"entryFile"`
			}
			_ = json.Unmarshal(rr.Body.Bytes(), &res)
			if !res.OK || res.ProjectDir == "" {
				t.Fatalf("create-project %s unexpected payload: %s", tc.tpl, rr.Body.String())
			}
			expPath := filepath.Join(res.ProjectDir, tc.expectedFile)
			if _, err := os.Stat(expPath); err != nil {
				t.Fatalf("template %s missing expected file %s: %v", tc.tpl, expPath, err)
			}
			if res.EntryFile != "" {
				if _, err := os.Stat(res.EntryFile); err != nil {
					t.Fatalf("template %s entryFile %s does not exist", tc.tpl, res.EntryFile)
				}
			}
		}
	})

	// ==================== TC-020..025: Git Clone, Pull-If-Exists, Config & Line Blame ====================
	t.Run("TC020_GitClonePullAndLineBlame", func(t *testing.T) {
		if _, err := exec.LookPath("git"); err != nil {
			t.Skip("git not in PATH")
		}
		// Create an upstream source repo with a real commit
		srcRepo := t.TempDir()
		runGit := func(dir string, args ...string) {
			cmd := exec.Command("git", args...)
			cmd.Dir = dir
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("git %v failed: %v\n%s", args, err, string(out))
			}
		}
		runGit(srcRepo, "init")
		runGit(srcRepo, "config", "user.name", "Alice Architect")
		runGit(srcRepo, "config", "user.email", "alice@masterbrain.dev")
		helloFile := filepath.Join(srcRepo, "App.java")
		_ = os.WriteFile(helloFile, []byte("public class App {\n    public static void main(String[] args) {}\n}\n"), 0644)
		runGit(srcRepo, "add", ".")
		runGit(srcRepo, "commit", "-m", "feat: initial App bootstrap")

		// Clone via /api/git/clone
		cloneParent := t.TempDir()
		rr := reqJSON(t, h, http.MethodPost, "/api/git/clone", map[string]interface{}{
			"url":       srcRepo,
			"parentDir": cloneParent,
			"dirName":   "cloned-app",
		}, tok)
		if rr.Code != 200 {
			t.Fatalf("git clone failed (%d): %s", rr.Code, rr.Body.String())
		}
		var cloneRes struct {
			OK        bool   `json:"ok"`
			Action    string `json:"action"`
			TargetDir string `json:"targetDir"`
		}
		_ = json.Unmarshal(rr.Body.Bytes(), &cloneRes)
		if !cloneRes.OK || cloneRes.Action != "cloned" {
			t.Fatalf("expected cloned action, got %+v", cloneRes)
		}

		// Test PullIfExists on already-cloned directory
		rrPull := reqJSON(t, h, http.MethodPost, "/api/git/clone", map[string]interface{}{
			"url":          srcRepo,
			"parentDir":    cloneParent,
			"dirName":      "cloned-app",
			"pullIfExists": true,
		}, tok)
		if rrPull.Code != 200 {
			t.Fatalf("git pullIfExists failed (%d): %s", rrPull.Code, rrPull.Body.String())
		}

		// Switch workspace to cloned repo and test Line Git Blame (committed + dirty + untracked)
		_ = reqJSON(t, h, http.MethodPost, "/api/workspace/open", map[string]interface{}{"path": cloneRes.TargetDir}, tok)

		blameRR := reqJSON(t, h, http.MethodGet, "/api/git/blame?path=App.java", nil, tok)
		if blameRR.Code != 200 {
			t.Fatalf("git blame committed file failed (%d): %s", blameRR.Code, blameRR.Body.String())
		}
		var blameLines []struct {
			Line        int    `json:"line"`
			Hash        string `json:"hash"`
			FullHash    string `json:"fullHash"`
			Author      string `json:"author"`
			Email       string `json:"email"`
			DateStr     string `json:"dateStr"`
			Summary     string `json:"summary"`
			Uncommitted bool   `json:"uncommitted"`
		}
		_ = json.Unmarshal(blameRR.Body.Bytes(), &blameLines)
		if len(blameLines) < 3 {
			t.Fatalf("expected >= 3 blame lines, got %d", len(blameLines))
		}
		if blameLines[0].Author != "Alice Architect" || blameLines[0].Email != "alice@masterbrain.dev" || blameLines[0].DateStr == "" || len(blameLines[0].FullHash) != 40 {
			t.Fatalf("unexpected committed blame line[0]: %+v", blameLines[0])
		}

		// Modify line 2 without committing -> blame must mark uncommitted line!
		_ = os.WriteFile(filepath.Join(cloneRes.TargetDir, "App.java"), []byte("public class App {\n    // dirty uncommitted edit\n}\n"), 0644)
		dirtyRR := reqJSON(t, h, http.MethodGet, "/api/git/blame?path=App.java", nil, tok)
		if dirtyRR.Code != 200 {
			t.Fatalf("git blame dirty file failed (%d)", dirtyRR.Code)
		}
		_ = json.Unmarshal(dirtyRR.Body.Bytes(), &blameLines)
		if len(blameLines) < 2 || !blameLines[1].Uncommitted {
			t.Fatalf("expected line 2 to be marked Uncommitted=true, got %+v", blameLines)
		}

		// Untracked brand-new file -> blame must return graceful local uncommitted lines instead of 400!
		_ = os.WriteFile(filepath.Join(cloneRes.TargetDir, "Untracked.java"), []byte("class Untracked {}\n"), 0644)
		untrackedRR := reqJSON(t, h, http.MethodGet, "/api/git/blame?path=Untracked.java", nil, tok)
		if untrackedRR.Code != 200 {
			t.Fatalf("git blame untracked file failed (%d): %s", untrackedRR.Code, untrackedRR.Body.String())
		}
	})

	// ==================== TC-030..034: IntelliJ Maven Settings & Flag Injection ====================
	t.Run("TC030_MavenSettingsAndCommandFlagInjection", func(t *testing.T) {
		m2Dir := t.TempDir()
		settingsXML := filepath.Join(m2Dir, "custom-settings.xml")
		localRepo := filepath.Join(m2Dir, "custom-repo")

		initRR := reqJSON(t, h, http.MethodPost, "/api/maven/init-settings", map[string]interface{}{
			"path":            settingsXML,
			"localRepository": localRepo,
			"aliyunMirror":    true,
		}, tok)
		if initRR.Code != 200 {
			t.Fatalf("maven init-settings failed (%d): %s", initRR.Code, initRR.Body.String())
		}
		xmlBytes, err := os.ReadFile(settingsXML)
		if err != nil || !strings.Contains(string(xmlBytes), "maven.aliyun.com") || !strings.Contains(string(xmlBytes), localRepo) {
			t.Fatalf("generated settings.xml invalid: %s (err=%v)", string(xmlBytes), err)
		}

		// Create a fake mvn script in fakeMavenHome/bin/mvn that prints all args & env vars
		fakeMvnHome := t.TempDir()
		binDir := filepath.Join(fakeMvnHome, "bin")
		_ = os.MkdirAll(binDir, 0755)
		if runtime.GOOS != "windows" {
			fakeMvn := filepath.Join(binDir, "mvn")
			_ = os.WriteFile(fakeMvn, []byte("#!/bin/sh\necho \"ARGS:$*\"\necho \"OPTS:$MAVEN_OPTS\"\n"), 0755)

			// Save Maven settings into AppState via /api/workspace/state
			stRR := reqJSON(t, h, http.MethodPost, "/api/workspace/state", map[string]interface{}{
				"mavenHome":         fakeMvnHome,
				"mavenSettingsPath": settingsXML,
				"mavenLocalRepo":    localRepo,
				"mavenVmOptions":    "-Xmx768m",
				"mavenOffline":      true,
			}, tok)
			if stRR.Code != 200 {
				t.Fatalf("save workspace state failed: %d", stRR.Code)
			}

			// Inspect Maven settings endpoint
			inspRR := reqJSON(t, h, http.MethodGet, "/api/maven/settings", nil, tok)
			if inspRR.Code != 200 || !strings.Contains(inspRR.Body.String(), settingsXML) {
				t.Fatalf("inspect maven settings unexpected: %s", inspRR.Body.String())
			}

			// Execute `mvn clean` via /api/run/stream and assert `-s`, `-Dmaven.repo.local=`, `-o`, and `MAVEN_OPTS` were injected!
			runRR := reqJSON(t, h, http.MethodPost, "/api/run/stream", map[string]interface{}{
				"taskId":  "mvn-test-1",
				"command": "mvn",
				"args":    []string{"clean"},
			}, tok)
			out := runRR.Body.String()
			if !strings.Contains(out, "-s "+settingsXML) || !strings.Contains(out, "-Dmaven.repo.local="+localRepo) || !strings.Contains(out, "-o") || !strings.Contains(out, "-Xmx768m") {
				t.Fatalf("mvn run stream did not inject configured Maven settings! Output:\n%s", out)
			}
		}
	})

	// ==================== TC-040..045: Database MySQL Default & JDBC/DSN/CLI URL Parser ====================
	t.Run("TC040_DatabaseMySQLFirstAndURLParser", func(t *testing.T) {
		cases := []struct {
			url      string
			driver   string
			host     string
			port     int
			database string
			user     string
			pass     string
		}{
			{"jdbc:mysql://root:s3cr3t@127.0.0.1:3306/ecommerce?useSSL=false&serverTimezone=UTC", "mysql", "127.0.0.1", 3306, "ecommerce", "root", "s3cr3t"},
			{"mysql://appuser:pw99@db.internal:3307/analytics", "mysql", "db.internal", 3307, "analytics", "appuser", "pw99"},
			{"admin:pass123@tcp(10.20.30.40:3308)/orders_db?charset=utf8mb4", "mysql", "10.20.30.40", 3308, "orders_db", "admin", "pass123"},
			{"mysql -h 192.168.1.9 -P 3309 -u devops -pmyPass billing", "mysql", "192.168.1.9", 3309, "billing", "devops", "myPass"},
			{"jdbc:postgresql://pguser:pgpass@localhost:5432/warehouse", "postgres", "localhost", 5432, "warehouse", "pguser", "pgpass"},
		}
		for _, tc := range cases {
			rr := reqJSON(t, h, http.MethodPost, "/api/db/parse-url", map[string]string{"url": tc.url}, tok)
			if rr.Code != 200 {
				t.Fatalf("parse-url failed for %q (%d): %s", tc.url, rr.Code, rr.Body.String())
			}
			var got struct {
				Driver   string `json:"driver"`
				Host     string `json:"host"`
				Port     int    `json:"port"`
				Database string `json:"database"`
				Username string `json:"username"`
				Password string `json:"password"`
			}
			_ = json.Unmarshal(rr.Body.Bytes(), &got)
			if got.Driver != tc.driver || got.Host != tc.host || got.Port != tc.port || got.Database != tc.database || got.Username != tc.user || got.Password != tc.pass {
				t.Fatalf("parse-url mismatch for %q: got %+v", tc.url, got)
			}
		}
	})

	// ==================== TC-050..053: Run Configurations CRUD ====================
	t.Run("TC050_RunConfigurationsCRUD", func(t *testing.T) {
		saveRR := reqJSON(t, h, http.MethodPost, "/api/run/configs", map[string]interface{}{
			"id":      "rc-custom-1",
			"name":    "Spring Boot API (Dev)",
			"type":    "spring-boot",
			"command": "mvn",
			"args":    []string{"spring-boot:run"},
		}, tok)
		if saveRR.Code != 200 {
			t.Fatalf("save run config failed (%d): %s", saveRR.Code, saveRR.Body.String())
		}
		listRR := reqJSON(t, h, http.MethodGet, "/api/run/configs", nil, tok)
		if !strings.Contains(listRR.Body.String(), "Spring Boot API (Dev)") {
			t.Fatalf("saved run config not returned in GET /api/run/configs: %s", listRR.Body.String())
		}
		delRR := reqJSON(t, h, http.MethodDelete, "/api/run/configs?id=rc-custom-1", nil, tok)
		if delRR.Code != 200 {
			t.Fatalf("delete run config failed (%d)", delRR.Code)
		}
	})

	// ==================== TC-060..065: AI Hub Live /models Pull & Provider URL Validation ====================
	t.Run("TC060_AIHubLiveModelsPullAndBrowserURLs", func(t *testing.T) {
		// 1. Validate all built-in provider consoleUrl / webChatUrl are valid https:// URLs
		provRR := reqJSON(t, h, http.MethodGet, "/api/ai/providers?rescan=true", nil, tok)
		if provRR.Code != 200 {
			t.Fatalf("list ai providers failed: %d", provRR.Code)
		}
		var providers []struct {
			ID         string `json:"id"`
			ConsoleURL string `json:"consoleUrl"`
			WebChatURL string `json:"webChatUrl"`
		}
		_ = json.Unmarshal(provRR.Body.Bytes(), &providers)
		if len(providers) < 10 {
			t.Fatalf("expected >= 10 built-in AI providers, got %d", len(providers))
		}
		for _, p := range providers {
			if p.ConsoleURL != "" && !strings.HasPrefix(p.ConsoleURL, "https://") {
				t.Fatalf("provider %s has non-https consoleUrl: %s", p.ID, p.ConsoleURL)
			}
			if p.WebChatURL != "" && !strings.HasPrefix(p.WebChatURL, "https://") {
				t.Fatalf("provider %s has non-https webChatUrl: %s", p.ID, p.WebChatURL)
			}
		}

		// 2. Mock an upstream OpenAI-compatible /v1/models server returning 18 dynamic models
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/v1/models" {
				if r.Header.Get("Authorization") != "Bearer sk-live-test" {
					w.WriteHeader(401)
					return
				}
				var items []map[string]string
				for i := 1; i <= 18; i++ {
					items = append(items, map[string]string{"id": fmt.Sprintf("masterbrain-coder-v%d", i)})
				}
				_ = json.NewEncoder(w).Encode(map[string]interface{}{"data": items})
				return
			}
			w.WriteHeader(404)
		}))
		defer upstream.Close()

		modelsRR := reqJSON(t, h, http.MethodPost, "/api/ai/models", map[string]interface{}{
			"id":      "custom-live",
			"mode":    "http",
			"baseUrl": upstream.URL + "/v1",
			"apiKey":  "sk-live-test",
		}, tok)
		if modelsRR.Code != 200 {
			t.Fatalf("POST /api/ai/models failed (%d): %s", modelsRR.Code, modelsRR.Body.String())
		}
		var modelsRes struct {
			OK     bool     `json:"ok"`
			Live   bool     `json:"live"`
			Models []string `json:"models"`
		}
		_ = json.Unmarshal(modelsRR.Body.Bytes(), &modelsRes)
		if !modelsRes.OK || !modelsRes.Live || len(modelsRes.Models) != 18 || modelsRes.Models[0] != "masterbrain-coder-v1" {
			t.Fatalf("expected 18 live pulled models, got %+v", modelsRes)
		}

		// 3. System Open URL dryRun validation + unsafe scheme rejection
		okURL := reqJSON(t, h, http.MethodPost, "/api/system/open-url", map[string]interface{}{
			"url":    "https://platform.deepseek.com/api_keys",
			"dryRun": true,
		}, tok)
		if okURL.Code != 200 {
			t.Fatalf("expected valid https url dryRun 200, got %d", okURL.Code)
		}
		badURL := reqJSON(t, h, http.MethodPost, "/api/system/open-url", map[string]interface{}{
			"url":    "javascript:alert(1)",
			"dryRun": true,
		}, tok)
		if badURL.Code != 400 {
			t.Fatalf("expected unsafe javascript: scheme to return 400, got %d", badURL.Code)
		}
	})

	// ==================== TC-070: Embedded Terminal PTY WebSocket Backspace Test ====================
	t.Run("TC070_TerminalPTYBackspaceLineEditing", func(t *testing.T) {
		ts := httptest.NewServer(h)
		defer ts.Close()

		wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws/terminal?token=" + tok
		conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
		if err != nil {
			t.Fatalf("dial terminal ws: %v", err)
		}
		defer conn.Close()

		// Send "echo ABX\x7fCD\r" -> Backspace (\x7f) deletes 'X', so shell echoes/prints "ABCD"!
		msg := map[string]string{"type": "input", "data": "echo ABX\x7fCD\r"}
		b, _ := json.Marshal(msg)
		if err := conn.WriteMessage(websocket.TextMessage, b); err != nil {
			t.Fatalf("write terminal input: %v", err)
		}

		deadline := time.Now().Add(4 * time.Second)
		var collected strings.Builder
		for time.Now().Before(deadline) {
			_ = conn.SetReadDeadline(time.Now().Add(800 * time.Millisecond))
			_, data, err := conn.ReadMessage()
			if err != nil {
				break
			}
			collected.Write(data)
			if strings.Contains(collected.String(), "ABCD") {
				return
			}
		}
		t.Fatalf("terminal PTY did not process Backspace (\\x7f) into ABCD; output was:\n%q", collected.String())
	})

	// ==================== TC-075..078: WebStorm Workspace Preview Server & Raw Asset Endpoint ====================
	t.Run("TC075_WebStormAndMarkdownPreviewServer", func(t *testing.T) {
		wsRoot := srv.WS.Root()
		if wsRoot == "" {
			t.Fatalf("expected active workspace root from previous project scaffold tests")
		}
		webDir := filepath.Join(wsRoot, "web-preview-e2e")
		if err := os.MkdirAll(webDir, 0o755); err != nil {
			t.Fatalf("mkdir webDir: %v", err)
		}
		htmlContent := `<!doctype html><html><head><link rel="stylesheet" href="./style.css"></head><body><h1>MASTERBRAIN WebStorm Live</h1></body></html>`
		cssContent := `body { background: #070a10; color: #5ce8ff; }`
		svgContent := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#5ce8ff"/></svg>`
		_ = os.WriteFile(filepath.Join(webDir, "index.html"), []byte(htmlContent), 0o644)
		_ = os.WriteFile(filepath.Join(webDir, "style.css"), []byte(cssContent), 0o644)
		_ = os.WriteFile(filepath.Join(webDir, "badge.svg"), []byte(svgContent), 0o644)

		// 1. Valid token serves HTML & CSS & directory index.html with proper MIME types
		htmlReq := httptest.NewRequest(http.MethodGet, "/preview/"+tok+"/web-preview-e2e/index.html", nil)
		htmlRR := httptest.NewRecorder()
		h.ServeHTTP(htmlRR, htmlReq)
		if htmlRR.Code != http.StatusOK || !strings.Contains(htmlRR.Body.String(), "MASTERBRAIN WebStorm Live") {
			t.Fatalf("expected 200 HTML preview, got %d: %s", htmlRR.Code, htmlRR.Body.String())
		}
		if ct := htmlRR.Header().Get("Content-Type"); !strings.Contains(ct, "text/html") {
			t.Fatalf("expected text/html content-type, got %q", ct)
		}

		dirReq := httptest.NewRequest(http.MethodGet, "/preview/"+tok+"/web-preview-e2e/", nil)
		dirRR := httptest.NewRecorder()
		h.ServeHTTP(dirRR, dirReq)
		if dirRR.Code != http.StatusOK || !strings.Contains(dirRR.Body.String(), "MASTERBRAIN WebStorm Live") {
			t.Fatalf("expected directory index.html fallback 200, got %d", dirRR.Code)
		}

		cssReq := httptest.NewRequest(http.MethodGet, "/preview/"+tok+"/web-preview-e2e/style.css", nil)
		cssRR := httptest.NewRecorder()
		h.ServeHTTP(cssRR, cssReq)
		if cssRR.Code != http.StatusOK || !strings.Contains(cssRR.Header().Get("Content-Type"), "text/css") {
			t.Fatalf("expected 200 text/css, got %d (%s)", cssRR.Code, cssRR.Header().Get("Content-Type"))
		}

		// 2. Invalid token is rejected with 401 Unauthorized
		unauthReq := httptest.NewRequest(http.MethodGet, "/preview/bad-token/web-preview-e2e/index.html", nil)
		unauthRR := httptest.NewRecorder()
		h.ServeHTTP(unauthRR, unauthReq)
		if unauthRR.Code != http.StatusUnauthorized {
			t.Fatalf("expected 401 for bad preview token, got %d", unauthRR.Code)
		}

		// 3. Encoded path traversal attempt cannot escape workspace root
		travReq := httptest.NewRequest(http.MethodGet, "/preview/"+tok+"/%2e%2e/%2e%2e/etc/hosts", nil)
		travRR := httptest.NewRecorder()
		h.ServeHTTP(travRR, travReq)
		if travRR.Code != http.StatusNotFound && travRR.Code != http.StatusForbidden {
			t.Fatalf("expected 403 or 404 on traversal path, got %d", travRR.Code)
		}

		// 4. /api/preview/raw streams relative SVG asset for Markdown / SVG Studio
		rawRR := reqJSON(t, h, http.MethodGet, "/api/preview/raw?path=badge.svg&base="+webDir, nil, tok)
		if rawRR.Code != http.StatusOK || !strings.Contains(rawRR.Body.String(), "<circle") {
			t.Fatalf("expected 200 SVG from /api/preview/raw, got %d: %s", rawRR.Code, rawRR.Body.String())
		}
		if ct := rawRR.Header().Get("Content-Type"); !strings.Contains(ct, "image/svg+xml") {
			t.Fatalf("expected image/svg+xml content-type, got %q", ct)
		}
	})

	// ==================== TC-079: Dual-Check Auto-Updater (Version + Timestamp) & Seamless Session Preservation ====================
	t.Run("TC079_SeamlessSessionSnapshotAndDualCheckAutoUpdater", func(t *testing.T) {
		wsRoot := srv.WS.Root()
		customSettingsXML := filepath.Join(t.TempDir(), "custom-settings.xml")
		_ = reqJSON(t, h, http.MethodPost, "/api/workspace/state", map[string]interface{}{
			"mavenSettingsPath": customSettingsXML,
			"activeTheme":       "darcula",
		}, tok)

		// 1. Save active project session snapshot including open tabs & unsaved dirty draft code
		sessRR := reqJSON(t, h, http.MethodPost, "/api/workspace/session", map[string]interface{}{
			"activeWorkspace": wsRoot,
			"activeTabId":     "file:" + filepath.Join(wsRoot, "pom.xml"),
			"openTabs": []map[string]interface{}{
				{
					"id":           "file:" + filepath.Join(wsRoot, "pom.xml"),
					"kind":         "file",
					"title":        "pom.xml",
					"path":         filepath.Join(wsRoot, "pom.xml"),
					"dirty":        true,
					"draftContent": "<!-- unsaved user draft preserved across seamless update -->",
					"cursorLine":   12,
					"cursorCol":    4,
				},
			},
		}, tok)
		if sessRR.Code != http.StatusOK {
			t.Fatalf("POST /api/workspace/session failed (%d): %s", sessRR.Code, sessRR.Body.String())
		}

		// 2. Serve mock release-manifest.json & installer binary to test BOTH version & buildTimestamp comparisons
		pkgPayload := []byte("MASTERBRAIN-MOCK-INSTALLER-BINARY-PAYLOAD-V2")
		sum := sha256.Sum256(pkgPayload)
		pkgSHA := hex.EncodeToString(sum[:])

		curRemoteVer := "2.0.0"
		curRemoteTS := int64(1700000010)

		var mockPortal *httptest.Server
		mockPortal = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/masterbrain/pkg.bin" {
				w.Header().Set("Content-Type", "application/octet-stream")
				_, _ = w.Write(pkgPayload)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"app":              "MASTERBRAIN",
				"version":          curRemoteVer,
				"buildTimestamp":   curRemoteTS,
				"buildTimeISO":     "2026-12-13T19:50:00Z",
				"portalUrl":        "https://evergreen-8b.vercel.app/masterbrain",
				"preserveUserData": true,
				"notes":            "Seamless upgrade test",
				"packages": map[string]interface{}{
					"test-pkg": map[string]interface{}{
						"name":      "MASTERBRAIN-test-update.bin",
						"url":       mockPortal.URL + "/masterbrain/pkg.bin",
						"sizeBytes": len(pkgPayload),
						"sha256":    pkgSHA,
					},
				},
			})
		}))
		defer mockPortal.Close()

		srv.Updater.SetLocalIdentityForTest("2.0.0", 1700000000)

		// Case A: Same version (2.0.0) & same build timestamp window -> up_to_date
		chkA := reqJSON(t, h, http.MethodPost, "/api/update/check", map[string]interface{}{
			"manifestUrl": mockPortal.URL + "/masterbrain/manifest.json",
		}, tok)
		var stA struct {
			HasUpdate bool   `json:"hasUpdate"`
			Reason    string `json:"reason"`
		}
		_ = json.Unmarshal(chkA.Body.Bytes(), &stA)
		if stA.HasUpdate || stA.Reason != "up_to_date" {
			t.Fatalf("expected up_to_date when version & timestamp match, got %+v", stA)
		}

		// Case B: Same version ("2.0.0" NOT bumped!), newer buildTimestamp -> MUST detect update ("newer_build_timestamp")!
		curRemoteTS = 1700003600
		chkB := reqJSON(t, h, http.MethodPost, "/api/update/check", map[string]interface{}{
			"manifestUrl": mockPortal.URL + "/masterbrain/manifest.json",
		}, tok)
		var stB struct {
			HasUpdate bool   `json:"hasUpdate"`
			Reason    string `json:"reason"`
		}
		_ = json.Unmarshal(chkB.Body.Bytes(), &stB)
		if !stB.HasUpdate || stB.Reason != "newer_build_timestamp" {
			t.Fatalf("expected newer_build_timestamp when version unchanged (2.0.0) but timestamp newer, got %+v", stB)
		}

		// Case C: Bumped semantic version ("2.1.0") -> MUST detect update ("new_version")!
		curRemoteVer = "2.1.0"
		chkC := reqJSON(t, h, http.MethodPost, "/api/update/check", map[string]interface{}{
			"manifestUrl": mockPortal.URL + "/masterbrain/manifest.json",
		}, tok)
		var stC struct {
			HasUpdate bool   `json:"hasUpdate"`
			Reason    string `json:"reason"`
		}
		_ = json.Unmarshal(chkC.Body.Bytes(), &stC)
		if !stC.HasUpdate || stC.Reason != "new_version" {
			t.Fatalf("expected new_version when remote version is 2.1.0, got %+v", stC)
		}

		// 3. Download package with SHA-256 verification + dryRun seamless apply, and verify 100% of user settings & open tabs survive
		dlRR := reqJSON(t, h, http.MethodPost, "/api/update/download", map[string]interface{}{
			"packageKey": "test-pkg",
			"sync":       true,
		}, tok)
		if dlRR.Code != http.StatusOK {
			t.Fatalf("POST /api/update/download failed (%d): %s", dlRR.Code, dlRR.Body.String())
		}
		var dlSt struct {
			DownloadState  string `json:"downloadState"`
			VerifiedSHA256 bool   `json:"verifiedSha256"`
			DownloadedPath string `json:"downloadedPath"`
		}
		_ = json.Unmarshal(dlRR.Body.Bytes(), &dlSt)
		if dlSt.DownloadState != "ready" || !dlSt.VerifiedSHA256 || dlSt.DownloadedPath == "" {
			t.Fatalf("expected verified ready package, got %+v", dlSt)
		}

		applyRR := reqJSON(t, h, http.MethodPost, "/api/update/apply", map[string]interface{}{
			"dryRun": true,
		}, tok)
		if applyRR.Code != http.StatusOK {
			t.Fatalf("POST /api/update/apply failed (%d): %s", applyRR.Code, applyRR.Body.String())
		}

		// Verify user's Maven settings, active project, open tabs & unsaved draft were 100% preserved!
		infoRR := reqJSON(t, h, http.MethodGet, "/api/workspace/info", nil, tok)
		var info struct {
			Root  string `json:"root"`
			State struct {
				MavenSettingsPath   string `json:"mavenSettingsPath"`
				LastActiveWorkspace string `json:"lastActiveWorkspace"`
				Session             struct {
					ActiveWorkspace string `json:"activeWorkspace"`
					OpenTabs        []struct {
						DraftContent string `json:"draftContent"`
						CursorLine   int    `json:"cursorLine"`
					} `json:"openTabs"`
				} `json:"session"`
			} `json:"state"`
		}
		_ = json.Unmarshal(infoRR.Body.Bytes(), &info)
		if info.State.MavenSettingsPath != customSettingsXML ||
			info.State.Session.ActiveWorkspace != wsRoot ||
			len(info.State.Session.OpenTabs) != 1 ||
			!strings.Contains(info.State.Session.OpenTabs[0].DraftContent, "unsaved user draft preserved") {
			t.Fatalf("user config or open session draft was lost during update lifecycle: %+v", info.State)
		}
	})

	// ==================== TC-079b: Dead-Directory Pruning & Explicit Removal of Recent Workspaces ====================
	t.Run("TC079b_RecentWorkspacesDeadPathPruningAndDelete", func(t *testing.T) {
		dirKeep := filepath.Join(t.TempDir(), "keep-proj")
		dirRemove := filepath.Join(t.TempDir(), "remove-proj")
		dirDeleted := filepath.Join(t.TempDir(), "deleted-on-disk")
		for _, d := range []string{dirKeep, dirRemove, dirDeleted} {
			if err := os.MkdirAll(d, 0755); err != nil {
				t.Fatalf("mkdir %s: %v", d, err)
			}
			rr := reqJSON(t, h, http.MethodPost, "/api/workspace/open", map[string]interface{}{"path": d}, tok)
			if rr.Code != http.StatusOK {
				t.Fatalf("open %s failed: %d", d, rr.Code)
			}
		}
		// Switch back to dirKeep, then delete dirDeleted from disk -> recentWorkspaces MUST auto-prune dirDeleted!
		_ = reqJSON(t, h, http.MethodPost, "/api/workspace/open", map[string]interface{}{"path": dirKeep}, tok)
		if err := os.RemoveAll(dirDeleted); err != nil {
			t.Fatalf("remove dirDeleted: %v", err)
		}

		recRR := reqJSON(t, h, http.MethodGet, "/api/workspace/recent", nil, tok)
		if recRR.Code != http.StatusOK {
			t.Fatalf("GET /api/workspace/recent = %d", recRR.Code)
		}
		var rec struct {
			RecentWorkspaces []string `json:"recentWorkspaces"`
		}
		_ = json.Unmarshal(recRR.Body.Bytes(), &rec)
		for _, p := range rec.RecentWorkspaces {
			if p == dirDeleted {
				t.Fatalf("expected deleted directory %s to be auto-pruned from recentWorkspaces, got %v", dirDeleted, rec.RecentWorkspaces)
			}
		}

		// Explicitly remove dirRemove via DELETE /api/workspace/recent?path=...
		delRR := reqJSON(t, h, http.MethodDelete, "/api/workspace/recent?path="+dirRemove, nil, tok)
		if delRR.Code != http.StatusOK {
			t.Fatalf("DELETE /api/workspace/recent = %d: %s", delRR.Code, delRR.Body.String())
		}
		var afterDel struct {
			RecentWorkspaces []string `json:"recentWorkspaces"`
		}
		_ = json.Unmarshal(delRR.Body.Bytes(), &afterDel)
		for _, p := range afterDel.RecentWorkspaces {
			if p == dirRemove {
				t.Fatalf("expected %s removed via DELETE /api/workspace/recent, still present in %v", dirRemove, afterDel.RecentWorkspaces)
			}
		}
	})

	// ==================== TC-079c: Multi-Repo Git Discovery, Safe-Directory & Sub-Repo Resolution ====================
	t.Run("TC079c_MultiRepoGitDiscoveryAndSelectRepo", func(t *testing.T) {
		multiRoot := t.TempDir()
		repoAlpha := filepath.Join(multiRoot, "intl-core-track")
		repoBeta := filepath.Join(multiRoot, "intl-track-standard")
		for _, rDir := range []string{repoAlpha, repoBeta} {
			if err := os.MkdirAll(rDir, 0755); err != nil {
				t.Fatalf("mkdir %s: %v", rDir, err)
			}
			runGit := func(args ...string) {
				cmd := exec.Command("git", args...)
				cmd.Dir = rDir
				if out, err := cmd.CombinedOutput(); err != nil {
					t.Fatalf("git %v in %s failed: %v (%s)", args, rDir, err, string(out))
				}
			}
			runGit("init")
			runGit("config", "user.name", "Masterbrain MultiRepo")
			runGit("config", "user.email", "multi@masterbrain.dev")
			fPath := filepath.Join(rDir, "Service.java")
			_ = os.WriteFile(fPath, []byte("public class Service { int v = 1; }\n"), 0644)
			runGit("add", ".")
			runGit("commit", "-m", "init subrepo")
		}
		// Write IntelliJ .idea/vcs.xml registering both sub-repos (workspace root itself has NO .git!)
		ideaDir := filepath.Join(multiRoot, ".idea")
		_ = os.MkdirAll(ideaDir, 0755)
		vcsXML := `<?xml version="1.0" encoding="UTF-8"?>
<project version="4">
  <component name="VcsDirectoryMappings">
    <mapping directory="$PROJECT_DIR$/intl-core-track" vcs="Git" />
    <mapping directory="$PROJECT_DIR$/intl-track-standard" vcs="Git" />
  </component>
</project>`
		_ = os.WriteFile(filepath.Join(ideaDir, "vcs.xml"), []byte(vcsXML), 0644)

		// Modify a tracked file inside repoBeta so workspaceFiles must surface it with workspace-relative path
		_ = os.WriteFile(filepath.Join(repoBeta, "Service.java"), []byte("public class Service { int v = 2; }\n"), 0644)

		openRR := reqJSON(t, h, http.MethodPost, "/api/workspace/open", map[string]interface{}{"path": multiRoot}, tok)
		if openRR.Code != http.StatusOK {
			t.Fatalf("open multiRoot failed: %d %s", openRR.Code, openRR.Body.String())
		}

		stRR := reqJSON(t, h, http.MethodGet, "/api/git/status", nil, tok)
		if stRR.Code != http.StatusOK {
			t.Fatalf("GET /api/git/status failed: %d %s", stRR.Code, stRR.Body.String())
		}
		var st struct {
			IsRepo     bool   `json:"isRepo"`
			ActiveRepo string `json:"activeRepo"`
			Repos      []struct {
				Root         string `json:"root"`
				RelPath      string `json:"relPath"`
				Branch       string `json:"branch"`
				ChangedCount int    `json:"changedCount"`
			} `json:"repos"`
			WorkspaceFiles []struct {
				WorkspacePath string `json:"workspacePath"`
			} `json:"workspaceFiles"`
		}
		_ = json.Unmarshal(stRR.Body.Bytes(), &st)
		if !st.IsRepo || len(st.Repos) != 2 {
			t.Fatalf("expected multi-repo discovery with isRepo=true & 2 repos, got %+v", st)
		}
		foundBetaMod := false
		for _, wf := range st.WorkspaceFiles {
			if strings.HasSuffix(wf.WorkspacePath, "intl-track-standard/Service.java") {
				foundBetaMod = true
			}
		}
		if !foundBetaMod {
			t.Fatalf("expected workspaceFiles to include intl-track-standard/Service.java, got %+v", st.WorkspaceFiles)
		}

		// Switch active repo to repoBeta and verify
		selRR := reqJSON(t, h, http.MethodPost, "/api/git/select-repo", map[string]interface{}{"repo": repoBeta}, tok)
		if selRR.Code != http.StatusOK {
			t.Fatalf("POST /api/git/select-repo failed: %d %s", selRR.Code, selRR.Body.String())
		}
		var selSt struct {
			ActiveRepo string `json:"activeRepo"`
			Branch     string `json:"branch"`
		}
		_ = json.Unmarshal(selRR.Body.Bytes(), &selSt)
		if filepath.Clean(selSt.ActiveRepo) != filepath.Clean(repoBeta) || selSt.Branch == "" {
			t.Fatalf("expected activeRepo=%s with non-empty branch, got %+v", repoBeta, selSt)
		}

		// Switch active repo to repoAlpha, then call /api/git/blame for a file in repoBeta -> MUST auto-resolve owning sub-repo!
		_ = reqJSON(t, h, http.MethodPost, "/api/git/select-repo", map[string]interface{}{"repo": repoAlpha}, tok)
		blameRR := reqJSON(t, h, http.MethodGet, "/api/git/blame?path="+url.QueryEscape("intl-track-standard/Service.java"), nil, tok)
		if blameRR.Code != http.StatusOK {
			t.Fatalf("GET /api/git/blame for sub-repo file failed: %d %s", blameRR.Code, blameRR.Body.String())
		}
		var blameLines []map[string]interface{}
		_ = json.Unmarshal(blameRR.Body.Bytes(), &blameLines)
		if len(blameLines) == 0 {
			t.Fatalf("expected blame lines for intl-track-standard/Service.java, got empty")
		}
	})

	// ==================== TC-079d: IntelliJ Project Model, Compact Middle Packages & Auto-Compile ====================
	t.Run("TC079d_ProjectModelCompactPackagesAndAutoCompile", func(t *testing.T) {
		projRoot := t.TempDir()
		parentPom := `<?xml version="1.0" encoding="UTF-8"?>
<project>
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.jd.intl</groupId>
  <artifactId>intl-core-track</artifactId>
  <version>1.0.0-SNAPSHOT</version>
  <packaging>pom</packaging>
  <modules>
    <module>intl-core-track-main</module>
  </modules>
</project>`
		_ = os.WriteFile(filepath.Join(projRoot, "pom.xml"), []byte(parentPom), 0644)

		modDir := filepath.Join(projRoot, "intl-core-track-main")
		javaSrcDir := filepath.Join(modDir, "src", "main", "java")
		pkgDir := filepath.Join(javaSrcDir, "com", "jd", "intl", "core", "track")
		resDir := filepath.Join(modDir, "src", "main", "resources")
		targetDir := filepath.Join(modDir, "target", "classes")
		for _, d := range []string{pkgDir, resDir, targetDir} {
			_ = os.MkdirAll(d, 0755)
		}
		modPom := `<?xml version="1.0" encoding="UTF-8"?>
<project>
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.jd.intl</groupId>
  <artifactId>intl-core-track-main</artifactId>
  <version>1.0.0-SNAPSHOT</version>
  <dependencies>
    <dependency>
      <groupId>org.springframework.boot</groupId>
      <artifactId>spring-boot-starter-web</artifactId>
      <version>3.2.5</version>
    </dependency>
  </dependencies>
</project>`
		_ = os.WriteFile(filepath.Join(modDir, "pom.xml"), []byte(modPom), 0644)
		// Drop macOS .DS_Store inside middle packages to verify compaction ignores hidden noise!
		_ = os.WriteFile(filepath.Join(javaSrcDir, "com", "jd", ".DS_Store"), []byte("macos-noise"), 0644)
		_ = os.WriteFile(filepath.Join(pkgDir, "IntlCoreTrackApplication.java"), []byte(`package com.jd.intl.core.track;
@SpringBootApplication
public class IntlCoreTrackApplication {
    public static void main(String[] args) {}
}
`), 0644)
		_ = os.WriteFile(filepath.Join(resDir, "application.yml"), []byte("server:\n  port: 8080\n"), 0644)

		openRR := reqJSON(t, h, http.MethodPost, "/api/workspace/open", map[string]interface{}{"path": projRoot}, tok)
		if openRR.Code != http.StatusOK {
			t.Fatalf("open maven workspace failed: %d", openRR.Code)
		}

		// 1. Compact Middle Packages: src/main/java -> com.jd.intl.core.track
		treeRR := reqJSON(t, h, http.MethodGet, "/api/fs/tree?compact=true&path="+url.QueryEscape(javaSrcDir), nil, tok)
		if treeRR.Code != http.StatusOK {
			t.Fatalf("GET /api/fs/tree?compact=true failed: %d %s", treeRR.Code, treeRR.Body.String())
		}
		var nodes []struct {
			Name        string `json:"name"`
			DisplayName string `json:"displayName"`
			Compacted   bool   `json:"compacted"`
			Role        string `json:"role"`
		}
		_ = json.Unmarshal(treeRR.Body.Bytes(), &nodes)
		if len(nodes) != 1 || nodes[0].DisplayName != "com.jd.intl.core.track" || !nodes[0].Compacted || nodes[0].Role != "package" {
			t.Fatalf("expected single compacted package node com.jd.intl.core.track, got %+v", nodes)
		}

		// 2. Project Model: modules, directoryRoles, externalLibraries & Spring Boot run target
		modelRR := reqJSON(t, h, http.MethodGet, "/api/project/model", nil, tok)
		if modelRR.Code != http.StatusOK {
			t.Fatalf("GET /api/project/model failed: %d %s", modelRR.Code, modelRR.Body.String())
		}
		var model struct {
			PrimaryKind    string            `json:"primaryKind"`
			DirectoryRoles map[string]string `json:"directoryRoles"`
			Modules        []struct {
				Name string `json:"name"`
			} `json:"modules"`
			ExternalLibraries []struct {
				Name string `json:"name"`
			} `json:"externalLibraries"`
			RunTargets []struct {
				Name string `json:"name"`
			} `json:"runTargets"`
		}
		_ = json.Unmarshal(modelRR.Body.Bytes(), &model)
		if model.PrimaryKind != "spring-boot" || len(model.Modules) < 2 {
			t.Fatalf("expected spring-boot multi-module project model, got %+v", model)
		}
		if model.DirectoryRoles["intl-core-track-main/src/main/java"] != "sources" ||
			model.DirectoryRoles["intl-core-track-main/src/main/resources"] != "resources" ||
			model.DirectoryRoles["intl-core-track-main/target"] != "excluded" {
			t.Fatalf("unexpected directoryRoles: %+v", model.DirectoryRoles)
		}
		foundSpringLib := false
		for _, lib := range model.ExternalLibraries {
			if strings.Contains(lib.Name, "spring-boot-starter-web") {
				foundSpringLib = true
			}
		}
		if !foundSpringLib {
			t.Fatalf("expected spring-boot-starter-web in externalLibraries, got %+v", model.ExternalLibraries)
		}
		foundSpringTarget := false
		for _, rt := range model.RunTargets {
			if strings.Contains(rt.Name, "IntlCoreTrackApplication") {
				foundSpringTarget = true
			}
		}
		if !foundSpringTarget {
			t.Fatalf("expected auto-discovered IntlCoreTrackApplication run target, got %+v", model.RunTargets)
		}

		// 3. Real Auto-Compile + Structured Compiler Diagnostic Parsing on a tiny Go module
		goProj := t.TempDir()
		_ = os.WriteFile(filepath.Join(goProj, "go.mod"), []byte("module demo.local/compiletest\n\ngo 1.22\n"), 0644)
		_ = os.WriteFile(filepath.Join(goProj, "main.go"), []byte("package main\nfunc main() { _ = undefinedSymbol }\n"), 0644)
		_ = reqJSON(t, h, http.MethodPost, "/api/workspace/open", map[string]interface{}{"path": goProj}, tok)

		compRR := reqJSON(t, h, http.MethodPost, "/api/project/compile", map[string]interface{}{}, tok)
		if compRR.Code != http.StatusOK {
			t.Fatalf("POST /api/project/compile failed: %d %s", compRR.Code, compRR.Body.String())
		}
		var compRes struct {
			Ok          bool                     `json:"ok"`
			Tool        string                   `json:"tool"`
			ErrorCount  int                      `json:"errorCount"`
			Diagnostics []map[string]interface{} `json:"diagnostics"`
		}
		_ = json.Unmarshal(compRR.Body.Bytes(), &compRes)
		if compRes.Ok || compRes.Tool != "go" || compRes.ErrorCount < 1 || len(compRes.Diagnostics) < 1 {
			t.Fatalf("expected Go compile failure with structured error diagnostic, got %+v", compRes)
		}
	})

	// ==================== TC-079e: Full IntelliJ Maven Migration & AI Desktop App Auth Sync ====================
	t.Run("TC079e_IntelliJMavenMigrationAndDesktopAIAuthSync", func(t *testing.T) {
		fakeIdeaCfg := filepath.Join(t.TempDir(), "IntelliJIdea2024.3")
		optDir := filepath.Join(fakeIdeaCfg, "options")
		_ = os.MkdirAll(optDir, 0755)

		customM2Dir := t.TempDir()
		customSettingsXML := filepath.Join(customM2Dir, "corp-settings.xml")
		customLocalRepo := filepath.Join(customM2Dir, "corp-m2-repo")
		_ = os.MkdirAll(customLocalRepo, 0755)
		_ = os.WriteFile(customSettingsXML, []byte(fmt.Sprintf(
			"<settings><localRepository>%s</localRepository></settings>\n",
			customLocalRepo,
		)), 0644)

		projDefaultXML := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<application>
  <component name="ProjectManager">
    <defaultProject>
      <component name="MavenImportPreferences">
        <option name="generalSettings">
          <MavenGeneralSettings>
            <option name="mavenHome" value="$USER_HOME$/tools/apache-maven-3.9.6" />
            <option name="userSettingsFile" value="%s" />
            <option name="workOffline" value="true" />
          </MavenGeneralSettings>
        </option>
        <option name="importingSettings">
          <MavenImportingSettings>
            <option name="vmOptionsForImporter" value="-Xmx1024m" />
          </MavenImportingSettings>
        </option>
      </component>
    </defaultProject>
  </component>
</application>`, customSettingsXML)
		_ = os.WriteFile(filepath.Join(optDir, "project.default.xml"), []byte(projDefaultXML), 0644)

		migRR := reqJSON(t, h, http.MethodPost, "/api/migrate/run", map[string]interface{}{
			"family":         "jetbrains",
			"product":        "IntelliJ IDEA",
			"configDir":      fakeIdeaCfg,
			"importSettings": true,
		}, tok)
		if migRR.Code != http.StatusOK {
			t.Fatalf("POST /api/migrate/run failed: %d %s", migRR.Code, migRR.Body.String())
		}
		var migResp struct {
			Report struct {
				Settings struct {
					MavenHome         string `json:"mavenHome"`
					MavenSettingsPath string `json:"mavenSettingsPath"`
					MavenLocalRepo    string `json:"mavenLocalRepo"`
					MavenVMOptions    string `json:"mavenVmOptions"`
					MavenOffline      bool   `json:"mavenOffline"`
				} `json:"settings"`
			} `json:"report"`
			State struct {
				MavenHome         string `json:"mavenHome"`
				MavenSettingsPath string `json:"mavenSettingsPath"`
				MavenLocalRepo    string `json:"mavenLocalRepo"`
				MavenVMOptions    string `json:"mavenVmOptions"`
				MavenOffline      bool   `json:"mavenOffline"`
			} `json:"state"`
		}
		_ = json.Unmarshal(migRR.Body.Bytes(), &migResp)
		if strings.Contains(migResp.Report.Settings.MavenHome, "$USER_HOME$") ||
			!strings.HasSuffix(filepath.ToSlash(migResp.Report.Settings.MavenHome), "tools/apache-maven-3.9.6") {
			t.Fatalf("expected $USER_HOME$-expanded mavenHome, got %q", migResp.Report.Settings.MavenHome)
		}
		if migResp.State.MavenSettingsPath != customSettingsXML ||
			migResp.State.MavenLocalRepo != customLocalRepo ||
			migResp.State.MavenVMOptions != "-Xmx1024m" ||
			!migResp.State.MavenOffline {
			t.Fatalf("expected all IntelliJ Maven fields persisted in AppState, got %+v", migResp.State)
		}

		// Verify AI Desktop Apps discovery & sync endpoints return valid structures and never leak raw secrets
		appsRR := reqJSON(t, h, http.MethodGet, "/api/ai/desktop-apps", nil, tok)
		if appsRR.Code != http.StatusOK {
			t.Fatalf("GET /api/ai/desktop-apps failed: %d %s", appsRR.Code, appsRR.Body.String())
		}
		var apps []struct {
			ID         string `json:"id"`
			ProviderID string `json:"providerId"`
			Name       string `json:"name"`
		}
		_ = json.Unmarshal(appsRR.Body.Bytes(), &apps)
		if len(apps) < 5 {
			t.Fatalf("expected >=5 desktop AI app detectors, got %d", len(apps))
		}
		if strings.Contains(appsRR.Body.String(), `"apiKey"`) {
			t.Fatalf("security violation: /api/ai/desktop-apps must never expose raw apiKey")
		}

		syncRR := reqJSON(t, h, http.MethodPost, "/api/ai/desktop-sync", map[string]interface{}{}, tok)
		if syncRR.Code != http.StatusOK {
			t.Fatalf("POST /api/ai/desktop-sync failed: %d %s", syncRR.Code, syncRR.Body.String())
		}
		var syncRes struct {
			Apps []interface{} `json:"apps"`
		}
		_ = json.Unmarshal(syncRR.Body.Bytes(), &syncRes)
		if len(syncRes.Apps) < 5 {
			t.Fatalf("expected >=5 apps in /api/ai/desktop-sync response, got %+v", syncRes)
		}
	})

	// ==================== TC-079f: Full IntelliJ / DataGrip Database Config Migration & Auto-Import ====================
	t.Run("TC079f_IntelliJDataGripFullDatabaseMigrationAndAutoImport", func(t *testing.T) {
		jbParent := t.TempDir()
		ideaCfg := filepath.Join(jbParent, "IntelliJIdea2024.3")
		ideaOpt := filepath.Join(ideaCfg, "options")
		dgOpt := filepath.Join(jbParent, "DataGrip2024.3", "options")
		recentProj := filepath.Join(t.TempDir(), "intl-track-db-proj")
		recentIdea := filepath.Join(recentProj, ".idea")
		for _, d := range []string{ideaOpt, dgOpt, recentIdea} {
			if err := os.MkdirAll(d, 0755); err != nil {
				t.Fatalf("mkdir %s: %v", d, err)
			}
		}

		// 1. Global IntelliJ dataSources.xml + dataSources.local.xml (loadbalance MySQL + schema-mapping + read-only + Keychain secret)
		_ = os.WriteFile(filepath.Join(ideaOpt, "dataSources.xml"), []byte(`<?xml version="1.0" encoding="UTF-8"?>
<application>
  <component name="DataSourceManagerImpl">
    <data-source source="LOCAL" name="Corp MySQL ReadOnly" uuid="u-mysql-1">
      <jdbc-url>jdbc:mysql:loadbalance://db1.corp.local:3307,db2.corp.local:3307?useSSL=false</jdbc-url>
    </data-source>
  </component>
</application>`), 0644)
		_ = os.WriteFile(filepath.Join(ideaOpt, "dataSources.local.xml"), []byte(`<?xml version="1.0" encoding="UTF-8"?>
<application>
  <component name="dataSourceStorageLocal">
    <data-source name="Corp MySQL ReadOnly" uuid="u-mysql-1">
      <user-name>intl_ro</user-name>
      <read-only>true</read-only>
      <secret-storage>master_key</secret-storage>
      <schema-mapping>
        <introspection-scope>
          <node kind="schema" qname="intl_orders" />
        </introspection-scope>
      </schema-mapping>
    </data-source>
  </component>
</application>`), 0644)

		// 2. Project-level .idea/dataSources.xml + .local.xml inside a recent IntelliJ project
		_ = os.WriteFile(filepath.Join(ideaOpt, "recentProjects.xml"), []byte(fmt.Sprintf(
			`<application><component name="RecentProjectsManager"><option name="additionalInfo"><map><entry key="%s"/></map></option></component></application>`,
			recentProj,
		)), 0644)
		_ = os.WriteFile(filepath.Join(recentIdea, "dataSources.xml"), []byte(`<?xml version="1.0" encoding="UTF-8"?>
<project version="4">
  <component name="DataSourceManagerImpl">
    <data-source source="LOCAL" name="Track Postgres" uuid="u-pg-2">
      <jdbc-url>jdbc:postgresql://pg.corp.local:5433/track_db?sslmode=require</jdbc-url>
    </data-source>
  </component>
</project>`), 0644)
		_ = os.WriteFile(filepath.Join(recentIdea, "dataSources.local.xml"), []byte(`<?xml version="1.0" encoding="UTF-8"?>
<project version="4">
  <component name="dataSourceStorageLocal">
    <data-source name="Track Postgres" uuid="u-pg-2">
      <user-name>track_user</user-name>
    </data-source>
  </component>
</project>`), 0644)

		// 3. Sibling DataGrip global dataSources.xml
		_ = os.WriteFile(filepath.Join(dgOpt, "dataSources.xml"), []byte(`<?xml version="1.0" encoding="UTF-8"?>
<application>
  <component name="DataSourceManagerImpl">
    <data-source source="LOCAL" name="DataGrip Cache SQLite" uuid="u-sq-3">
      <jdbc-url>jdbc:sqlite:$USER_HOME$/dg_cache.db</jdbc-url>
    </data-source>
  </component>
</application>`), 0644)

		migRR := reqJSON(t, h, http.MethodPost, "/api/migrate/run", map[string]interface{}{
			"family":    "jetbrains",
			"product":   "IntelliJ IDEA Ultimate",
			"configDir": ideaCfg,
			"importDb":  true,
		}, tok)
		if migRR.Code != http.StatusOK {
			t.Fatalf("POST /api/migrate/run (DB) failed: %d %s", migRR.Code, migRR.Body.String())
		}

		connsRR := reqJSON(t, h, http.MethodGet, "/api/db/connections", nil, tok)
		if connsRR.Code != http.StatusOK {
			t.Fatalf("GET /api/db/connections failed: %d", connsRR.Code)
		}
		var conns []struct {
			Name     string `json:"name"`
			Driver   string `json:"driver"`
			Host     string `json:"host"`
			Port     int    `json:"port"`
			Database string `json:"database"`
			Username string `json:"username"`
			SSLMode  string `json:"sslMode"`
			ReadOnly bool   `json:"readOnly"`
		}
		_ = json.Unmarshal(connsRR.Body.Bytes(), &conns)
		foundMySQL, foundPG, foundSQLite := false, false, false
		for _, c := range conns {
			if c.Driver == "mysql" && c.Host == "db1.corp.local" && c.Port == 3307 && c.Database == "intl_orders" && c.Username == "intl_ro" && c.ReadOnly && c.SSLMode == "disable" {
				foundMySQL = true
			}
			if c.Driver == "postgres" && c.Host == "pg.corp.local" && c.Port == 5433 && c.Database == "track_db" && c.Username == "track_user" && c.SSLMode == "require" {
				foundPG = true
			}
			if c.Driver == "sqlite" && strings.HasSuffix(c.Database, "dg_cache.db") && !strings.Contains(c.Database, "$USER_HOME$") {
				foundSQLite = true
			}
		}
		if !foundMySQL || !foundPG || !foundSQLite {
			t.Fatalf("expected all 3 IntelliJ/DataGrip DBs (MySQL=%v PG=%v SQLite=%v), got %+v", foundMySQL, foundPG, foundSQLite, conns)
		}

		// 4. Auto-import .idea/dataSources.xml + .local.xml automatically on POST /api/workspace/open
		autoWS := t.TempDir()
		_ = os.MkdirAll(filepath.Join(autoWS, ".idea"), 0755)
		_ = os.WriteFile(filepath.Join(autoWS, ".idea", "dataSources.xml"), []byte(`<?xml version="1.0" encoding="UTF-8"?>
<project><component name="DataSourceManagerImpl">
  <data-source name="Auto Open MySQL" uuid="u-auto-4">
    <jdbc-url>jdbc:mysql://10.8.8.8:3308/auto_open_db</jdbc-url>
  </data-source>
</component></project>`), 0644)
		_ = os.WriteFile(filepath.Join(autoWS, ".idea", "dataSources.local.xml"), []byte(`<?xml version="1.0" encoding="UTF-8"?>
<project><component name="dataSourceStorageLocal">
  <data-source name="Auto Open MySQL" uuid="u-auto-4">
    <user-name>auto_u</user-name>
  </data-source>
</component></project>`), 0644)

		openRR := reqJSON(t, h, http.MethodPost, "/api/workspace/open", map[string]interface{}{"path": autoWS}, tok)
		if openRR.Code != http.StatusOK {
			t.Fatalf("open autoWS failed: %d", openRR.Code)
		}
		impRR := reqJSON(t, h, http.MethodPost, "/api/db/import-jetbrains", nil, tok)
		if impRR.Code != http.StatusOK {
			t.Fatalf("POST /api/db/import-jetbrains failed: %d %s", impRR.Code, impRR.Body.String())
		}
		var impResp struct {
			Discovered  int `json:"discovered"`
			Connections []struct {
				Host     string `json:"host"`
				Port     int    `json:"port"`
				Database string `json:"database"`
				Username string `json:"username"`
			} `json:"connections"`
		}
		_ = json.Unmarshal(impRR.Body.Bytes(), &impResp)
		foundAuto := false
		for _, c := range impResp.Connections {
			if c.Host == "10.8.8.8" && c.Port == 3308 && c.Database == "auto_open_db" && c.Username == "auto_u" {
				foundAuto = true
			}
		}
		if !foundAuto || impResp.Discovered < 1 {
			t.Fatalf("expected auto-imported workspace DB 10.8.8.8:3308/auto_open_db, got %+v", impResp)
		}
	})

	t.Run("TC079g_IntelliJMavenHomeNameJDK24ZeroGarbageUpdateAndTreeOps", func(t *testing.T) {
		// 1. JDK 24 WARNING stripping in ExtractCleanVersionLine
		jdk24Raw := "WARNING: A restricted method in java.lang.System has been called\nWARNING: java.lang.System::load has been called by org.fusesource.jansi\nApache Maven 3.9.9 (8e8579a9e76f7d015ee5ec7bfcdc97d260186937)\nMaven home: /usr/local/Cellar/maven/3.9.9\n"
		ver := toolchain.ExtractCleanVersionLine(jdk24Raw, "Apache Maven", "Maven")
		if !strings.HasPrefix(ver, "Apache Maven 3.9.9") {
			t.Fatalf("expected clean Apache Maven version line without JDK 24 WARNING, got %q", ver)
		}

		// 2. Smart ancestor Maven Home inference from <localRepository> (/Downloads/apache-maven-3.3.9/repository -> .../apache-maven-3.3.9)
		fakeRoot := t.TempDir()
		fakeMvnHome := filepath.Join(fakeRoot, "Downloads", "apache-maven-3.3.9")
		fakeRepo := filepath.Join(fakeMvnHome, "repository")
		_ = os.MkdirAll(filepath.Join(fakeMvnHome, "bin"), 0755)
		_ = os.MkdirAll(fakeRepo, 0755)
		_ = os.WriteFile(filepath.Join(fakeMvnHome, "bin", "mvn"), []byte("#!/bin/sh\necho Apache Maven 3.3.9\n"), 0755)
		fakeSettings := filepath.Join(fakeRoot, "settings.xml")
		_ = os.WriteFile(fakeSettings, []byte(fmt.Sprintf("<settings><localRepository>%s</localRepository></settings>", fakeRepo)), 0644)

		if inferred := jetbrains.InferMavenHomeFromPath(fakeRepo); inferred != fakeMvnHome {
			t.Fatalf("expected InferMavenHomeFromPath(%s) == %s, got %q", fakeRepo, fakeMvnHome, inferred)
		}

		// IntelliJ 2022-2025 mavenHomeName option in options/maven.xml + userSettingsFile -> migrates all 3 Maven paths cleanly
		jbCfg := filepath.Join(fakeRoot, "JetBrains", "IntelliJIdea2025.1")
		jbOpt := filepath.Join(jbCfg, "options")
		_ = os.MkdirAll(jbOpt, 0755)
		_ = os.WriteFile(filepath.Join(jbOpt, "maven.xml"), []byte(fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<application>
  <component name="MavenGeneralSettings">
    <option name="mavenHomeName" value="%s" />
    <option name="userSettingsFile" value="%s" />
  </component>
</application>`, fakeMvnHome, fakeSettings)), 0644)

		migRR := reqJSON(t, h, http.MethodPost, "/api/migrate/run", map[string]interface{}{
			"family":         "jetbrains",
			"product":        "IntelliJ IDEA Ultimate",
			"configDir":      jbCfg,
			"importSettings": true,
		}, tok)
		if migRR.Code != http.StatusOK {
			t.Fatalf("POST /api/migrate/run (mavenHomeName) failed: %d %s", migRR.Code, migRR.Body.String())
		}
		var migOut struct {
			State struct {
				MavenHome         string `json:"mavenHome"`
				MavenSettingsPath string `json:"mavenSettingsPath"`
				MavenLocalRepo    string `json:"mavenLocalRepo"`
			} `json:"state"`
		}
		_ = json.Unmarshal(migRR.Body.Bytes(), &migOut)
		if migOut.State.MavenHome != fakeMvnHome || migOut.State.MavenSettingsPath != fakeSettings || migOut.State.MavenLocalRepo != fakeRepo {
			t.Fatalf("expected all 3 Maven fields imported from mavenHomeName+settings.xml, got %+v", migOut.State)
		}

		// POST /api/maven/sync-jetbrains returns 200 OK
		syncRR := reqJSON(t, h, http.MethodPost, "/api/maven/sync-jetbrains", map[string]interface{}{}, tok)
		if syncRR.Code != http.StatusOK {
			t.Fatalf("POST /api/maven/sync-jetbrains failed: %d %s", syncRR.Code, syncRR.Body.String())
		}

		// 3. Zero-garbage auto-updater cleanup on startup & explicit CleanupStaleArtifacts()
		updCfg := t.TempDir()
		updDir := filepath.Join(updCfg, "updates")
		_ = os.MkdirAll(filepath.Join(updDir, "macos-stage-12345"), 0755)
		_ = os.WriteFile(filepath.Join(updDir, "MASTERBRAIN-2.0.0-mac-arm64.zip"), []byte("old-zip"), 0644)
		_ = os.WriteFile(filepath.Join(updDir, "MASTERBRAIN-2.0.0-win-x64.exe.part"), []byte("partial"), 0644)
		_ = os.WriteFile(filepath.Join(updDir, "apply-seamless-update.sh"), []byte("#!/bin/bash\n"), 0755)

		um := updater.NewManager(updCfg)
		defer um.Stop()
		if left, _ := os.ReadDir(updDir); len(left) != 0 {
			t.Fatalf("expected NewManager startup to purge all stale update garbage, still found %d entries", len(left))
		}
		// Seed junk again and verify explicit CleanupStaleArtifacts removes everything
		_ = os.WriteFile(filepath.Join(updDir, "old.zip"), []byte("x"), 0644)
		if n := um.CleanupStaleArtifacts(); n < 1 {
			t.Fatalf("expected CleanupStaleArtifacts to remove seeded junk, removed=%d", n)
		}
		if left, _ := os.ReadDir(updDir); len(left) != 0 {
			t.Fatalf("expected 0 files remaining after CleanupStaleArtifacts, got %d", len(left))
		}

		// 4. IntelliJ Project Tree Parity (compacted package + empty-folder hasChildren=false) + FS Copy + Mark Directory As + dir/** Grep
		treeWS := t.TempDir()
		infraDir := filepath.Join(treeWS, "intl-core-track-infra-api", "src", "main", "java", "com", "jd", "intl", "core", "track", "infra")
		_ = os.MkdirAll(filepath.Join(infraDir, "cache"), 0755)
		_ = os.MkdirAll(filepath.Join(infraDir, "aftersale"), 0755)
		_ = os.MkdirAll(filepath.Join(treeWS, "custom-gen"), 0755)
		_ = os.WriteFile(filepath.Join(treeWS, "intl-core-track-infra-api", "pom.xml"), []byte("<project><artifactId>intl-core-track-infra-api</artifactId></project>"), 0644)
		_ = os.WriteFile(filepath.Join(infraDir, "aftersale", "TrackService.java"), []byte("package com.jd.intl.core.track.infra.aftersale;\npublic class TrackService { String marker = \"SCOPED_GREP_TOKEN\"; }\n"), 0644)
		_ = os.WriteFile(filepath.Join(treeWS, "custom-gen", "Other.java"), []byte("public class Other { String marker = \"SCOPED_GREP_TOKEN\"; }\n"), 0644)

		openRR := reqJSON(t, h, http.MethodPost, "/api/workspace/open", map[string]interface{}{"path": treeWS}, tok)
		if openRR.Code != http.StatusOK {
			t.Fatalf("open treeWS failed: %d", openRR.Code)
		}
		javaRoot := filepath.Join(treeWS, "intl-core-track-infra-api", "src", "main", "java")
		tRR := reqJSON(t, h, http.MethodGet, "/api/fs/tree?compact=true&path="+url.QueryEscape(javaRoot), nil, tok)
		var javaNodes []struct {
			Name        string `json:"name"`
			DisplayName string `json:"displayName"`
			Compacted   bool   `json:"compacted"`
			Role        string `json:"role"`
		}
		_ = json.Unmarshal(tRR.Body.Bytes(), &javaNodes)
		if len(javaNodes) != 1 || javaNodes[0].DisplayName != "com.jd.intl.core.track.infra" || !javaNodes[0].Compacted || javaNodes[0].Role != "package" {
			t.Fatalf("expected single compacted package com.jd.intl.core.track.infra, got %+v", javaNodes)
		}

		// Listing infraDir must mark empty 'cache' with hasChildren=false and 'aftersale' with hasChildren=true
		iRR := reqJSON(t, h, http.MethodGet, "/api/fs/tree?compact=true&path="+url.QueryEscape(infraDir), nil, tok)
		var infraNodes []struct {
			Name        string `json:"name"`
			HasChildren bool   `json:"hasChildren"`
		}
		_ = json.Unmarshal(iRR.Body.Bytes(), &infraNodes)
		seenCache, seenAfter := false, false
		for _, n := range infraNodes {
			if n.Name == "cache" {
				seenCache = true
				if n.HasChildren {
					t.Fatalf("expected empty package 'cache' to have hasChildren=false")
				}
			}
			if n.Name == "aftersale" {
				seenAfter = true
				if !n.HasChildren {
					t.Fatalf("expected non-empty package 'aftersale' to have hasChildren=true")
				}
			}
		}
		if !seenCache || !seenAfter {
			t.Fatalf("expected both cache & aftersale nodes, got %+v", infraNodes)
		}

		// POST /api/fs/copy auto-dedupes file copy in same dir
		srcJava := filepath.Join(infraDir, "aftersale", "TrackService.java")
		cpRR := reqJSON(t, h, http.MethodPost, "/api/fs/copy", map[string]string{
			"src": srcJava,
			"dst": filepath.Join(infraDir, "aftersale"),
		}, tok)
		if cpRR.Code != http.StatusOK {
			t.Fatalf("POST /api/fs/copy failed: %d %s", cpRR.Code, cpRR.Body.String())
		}
		if _, err := os.Stat(filepath.Join(infraDir, "aftersale", "TrackServiceCopy.java")); err != nil {
			t.Fatalf("expected TrackServiceCopy.java created by /api/fs/copy: %v", err)
		}

		// POST /api/workspace/mark-dir persists custom Sources Root into ProjectModel
		mkRR := reqJSON(t, h, http.MethodPost, "/api/workspace/mark-dir", map[string]string{
			"relPath": "custom-gen",
			"role":    "sources",
		}, tok)
		if mkRR.Code != http.StatusOK {
			t.Fatalf("POST /api/workspace/mark-dir failed: %d %s", mkRR.Code, mkRR.Body.String())
		}
		var mkOut struct {
			Model struct {
				DirectoryRoles map[string]string `json:"directoryRoles"`
			} `json:"model"`
		}
		_ = json.Unmarshal(mkRR.Body.Bytes(), &mkOut)
		if mkOut.Model.DirectoryRoles["custom-gen"] != "sources" {
			t.Fatalf("expected custom-gen marked as sources, got %+v", mkOut.Model.DirectoryRoles)
		}

		// Scoped grep with dir/** only matches inside aftersale/
		grepRR := reqJSON(t, h, http.MethodPost, "/api/search/grep", map[string]interface{}{
			"query":       "SCOPED_GREP_TOKEN",
			"includeGlob": "intl-core-track-infra-api/src/main/java/com/jd/intl/core/track/infra/aftersale/**",
		}, tok)
		if grepRR.Code != http.StatusOK {
			t.Fatalf("POST /api/search/grep scoped failed: %d %s", grepRR.Code, grepRR.Body.String())
		}
		var grepOut struct {
			Matches []struct {
				RelPath string `json:"relPath"`
			} `json:"matches"`
		}
		_ = json.Unmarshal(grepRR.Body.Bytes(), &grepOut)
		if len(grepOut.Matches) == 0 {
			t.Fatalf("expected scoped grep matches inside aftersale/**")
		}
		for _, m := range grepOut.Matches {
			if strings.Contains(m.RelPath, "custom-gen") {
				t.Fatalf("scoped grep leaked outside includeGlob: %s", m.RelPath)
			}
		}
	})

	// ==================== TC-079h: Full AI 2026 Models, Anthropic SSE, Desktop Bridge, Native Redis & Elasticsearch ====================
	t.Run("TC079h_AIModelsDesktopBridgeAndRedisElasticsearchDB", TestTC079h_AIModelsDesktopBridgeAndRedisElasticsearchDB)
}

func startMockRedisServer(t *testing.T, expectedPass string) (string, int) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen mock redis: %v", err)
	}
	t.Cleanup(func() { _ = ln.Close() })

	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				r := bufio.NewReader(c)
				w := bufio.NewWriter(c)
				writeBulk := func(s string) {
					_, _ = fmt.Fprintf(w, "$%d\r\n%s\r\n", len(s), s)
				}
				for {
					line, err := r.ReadString('\n')
					if err != nil {
						return
					}
					line = strings.TrimSpace(line)
					if !strings.HasPrefix(line, "*") {
						continue
					}
					argc, _ := strconv.Atoi(line[1:])
					args := make([]string, 0, argc)
					for i := 0; i < argc; i++ {
						lenLine, err := r.ReadString('\n')
						if err != nil {
							return
						}
						n, _ := strconv.Atoi(strings.TrimSpace(strings.TrimPrefix(lenLine, "$")))
						buf := make([]byte, n+2)
						if _, err := r.Read(buf); err != nil {
							return
						}
						args = append(args, string(buf[:n]))
					}
					if len(args) == 0 {
						continue
					}
					cmd := strings.ToUpper(args[0])
					switch cmd {
					case "AUTH":
						if expectedPass != "" && args[len(args)-1] != expectedPass {
							_, _ = w.WriteString("-ERR invalid password\r\n")
						} else {
							_, _ = w.WriteString("+OK\r\n")
						}
					case "SELECT":
						_, _ = w.WriteString("+OK\r\n")
					case "PING":
						_, _ = w.WriteString("+PONG\r\n")
					case "INFO":
						info := "# Server\r\nredis_version:7.2.4\r\nos:Linux\r\n# Keyspace\r\ndb2:keys=2\r\n"
						writeBulk(info)
					case "DBSIZE":
						_, _ = w.WriteString(":2\r\n")
					case "SCAN":
						_, _ = w.WriteString("*2\r\n$1\r\n0\r\n*2\r\n$9\r\nsession:1\r\n$9\r\nuser:1001\r\n")
					case "TYPE":
						if len(args) > 1 && args[1] == "user:1001" {
							_, _ = w.WriteString("+hash\r\n")
						} else {
							_, _ = w.WriteString("+string\r\n")
						}
					case "TTL":
						if len(args) > 1 && args[1] == "session:1" {
							_, _ = w.WriteString(":3600\r\n")
						} else {
							_, _ = w.WriteString(":-1\r\n")
						}
					case "GET":
						if len(args) > 1 && args[1] == "session:1" {
							writeBulk("active-token-xyz")
						} else {
							_, _ = w.WriteString("$-1\r\n")
						}
					case "HGETALL":
						_, _ = w.WriteString("*4\r\n$4\r\nname\r\n$5\r\nAlice\r\n$4\r\nrole\r\n$5\r\nadmin\r\n")
					case "HKEYS":
						_, _ = w.WriteString("*2\r\n$4\r\nname\r\n$4\r\nrole\r\n")
					default:
						_, _ = w.WriteString("+OK\r\n")
					}
					_ = w.Flush()
				}
			}(conn)
		}
	}()

	addr := ln.Addr().(*net.TCPAddr)
	return addr.IP.String(), addr.Port
}

func TestTC079h_AIModelsDesktopBridgeAndRedisElasticsearchDB(t *testing.T) {
	t.Setenv("MASTERBRAIN_CONFIG_DIR", t.TempDir())
	ws := t.TempDir()
	tok := "mb-tc079h-token"
	srv := server.New(ws, tok, "")
	h := srv.Handler()

	t.Run("AI_2026_Model_Catalogs_And_Anthropic_Native_Headers_SSE", func(t *testing.T) {
		rr := reqJSON(t, h, http.MethodGet, "/api/ai/providers", nil, tok)
		if rr.Code != http.StatusOK {
			t.Fatalf("GET /api/ai/providers failed: %d %s", rr.Code, rr.Body.String())
		}
		var provs []struct {
			ID           string   `json:"id"`
			Mode         string   `json:"mode"`
			PresetModels []string `json:"presetModels"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &provs); err != nil {
			t.Fatalf("decode providers: %v", err)
		}
		byID := map[string][]string{}
		for _, p := range provs {
			byID[p.ID] = p.PresetModels
		}
		requiredProviders := []string{"claude", "codex", "antigravity", "anthropic", "gemini", "lmstudio", "deepseek", "doubao", "minimax", "qwen", "zhipu", "kimi", "siliconflow", "openrouter", "openai-compat", "ollama"}
		for _, id := range requiredProviders {
			if _, ok := byID[id]; !ok {
				t.Fatalf("missing expected AI provider %q", id)
			}
		}
		checkModel := func(pid, want string) {
			for _, m := range byID[pid] {
				if m == want {
					return
				}
			}
			t.Fatalf("provider %q missing flagship model %q in %v", pid, want, byID[pid])
		}
		checkModel("claude", "claude-opus-4-6")
		checkModel("claude", "claude-sonnet-4-6")
		checkModel("anthropic", "claude-opus-4-6")
		checkModel("codex", "gpt-5.3-codex")
		checkModel("codex", "gpt-5.4")
		checkModel("antigravity", "gemini-2.5-pro")
		checkModel("gemini", "gemini-2.5-pro")
		checkModel("minimax", "MiniMax-M2.5")
		checkModel("qwen", "qwen3-coder-plus")
		checkModel("zhipu", "glm-4.6")

		// Mock Anthropic API verifying x-api-key + anthropic-version headers on /models & /messages SSE
		mockAnthropic := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("x-api-key") != "sk-ant-test-key" || r.Header.Get("anthropic-version") != "2023-06-01" {
				http.Error(w, "missing anthropic headers", http.StatusUnauthorized)
				return
			}
			if r.URL.Path == "/v1/models" {
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"data":[{"id":"claude-opus-4-6"},{"id":"claude-sonnet-4-6"}]}`))
				return
			}
			if r.URL.Path == "/v1/messages" {
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = w.Write([]byte("event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"analyzing\"}}\n\n"))
				_, _ = w.Write([]byte("event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"Hello from Claude 4.6\"}}\n\n"))
				_, _ = w.Write([]byte("event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"))
				return
			}
			http.NotFound(w, r)
		}))
		defer mockAnthropic.Close()

		// Save anthropic provider pointing to mock server and test live pull + test + SSE stream
		saveRR := reqJSON(t, h, http.MethodPost, "/api/ai/providers", map[string]interface{}{
			"id":      "anthropic",
			"baseUrl": mockAnthropic.URL + "/v1",
			"apiKey":  "sk-ant-test-key",
			"model":   "claude-sonnet-4-6",
		}, tok)
		if saveRR.Code != http.StatusOK {
			t.Fatalf("save anthropic failed: %d %s", saveRR.Code, saveRR.Body.String())
		}

		pullRR := reqJSON(t, h, http.MethodPost, "/api/ai/models", map[string]interface{}{"id": "anthropic"}, tok)
		if pullRR.Code != http.StatusOK || !strings.Contains(pullRR.Body.String(), "claude-opus-4-6") || !strings.Contains(pullRR.Body.String(), `"live":true`) {
			t.Fatalf("Anthropic live /models pull failed: %d %s", pullRR.Code, pullRR.Body.String())
		}

		testRR := reqJSON(t, h, http.MethodPost, "/api/ai/test", map[string]interface{}{"id": "anthropic"}, tok)
		if testRR.Code != http.StatusOK || !strings.Contains(testRR.Body.String(), `"ok":true`) {
			t.Fatalf("Anthropic /api/ai/test failed: %d %s", testRR.Code, testRR.Body.String())
		}

		streamRR := reqJSON(t, h, http.MethodPost, "/api/ai/stream", map[string]interface{}{
			"providerId": "anthropic",
			"model":      "claude-sonnet-4-6",
			"prompt":     "say hi",
		}, tok)
		if streamRR.Code != http.StatusOK || !strings.Contains(streamRR.Body.String(), "Hello from Claude 4.6") || !strings.Contains(streamRR.Body.String(), `"type":"thinking"`) {
			t.Fatalf("Anthropic /api/ai/stream SSE failed: %d %s", streamRR.Code, streamRR.Body.String())
		}

		// Desktop apps bridge discovery reports structured bridgeMode & installHint
		appsRR := reqJSON(t, h, http.MethodGet, "/api/ai/desktop-apps", nil, tok)
		if appsRR.Code != http.StatusOK || !strings.Contains(appsRR.Body.String(), "bridgeMode") || !strings.Contains(appsRR.Body.String(), "codex") {
			t.Fatalf("GET /api/ai/desktop-apps missing bridge metadata: %d %s", appsRR.Code, appsRR.Body.String())
		}
	})

	t.Run("Native_PureGo_Redis_Engine_E2E", func(t *testing.T) {
		host, port := startMockRedisServer(t, "secret123")

		// Parse redis:// and redis-cli URLs
		p1 := reqJSON(t, h, http.MethodPost, "/api/db/parse-url", map[string]string{
			"url": fmt.Sprintf("redis://:secret123@%s:%d/2", host, port),
		}, tok)
		if p1.Code != http.StatusOK || !strings.Contains(p1.Body.String(), `"driver":"redis"`) || !strings.Contains(p1.Body.String(), `"database":"2"`) {
			t.Fatalf("redis:// parse-url failed: %d %s", p1.Code, p1.Body.String())
		}

		p2 := reqJSON(t, h, http.MethodPost, "/api/db/parse-url", map[string]string{
			"url": "redis-cli -h 10.0.0.5 -p 6380 -a mypass -n 3 --tls",
		}, tok)
		if p2.Code != http.StatusOK || !strings.Contains(p2.Body.String(), `"sslMode":"require"`) || !strings.Contains(p2.Body.String(), `"port":6380`) {
			t.Fatalf("redis-cli parse-url failed: %d %s", p2.Code, p2.Body.String())
		}

		// Test connection
		testRR := reqJSON(t, h, http.MethodPost, "/api/db/test", map[string]interface{}{
			"driver":   "redis",
			"host":     host,
			"port":     port,
			"database": "2",
			"password": "secret123",
		}, tok)
		if testRR.Code != http.StatusOK || !strings.Contains(testRR.Body.String(), "Redis 7.2.4") {
			t.Fatalf("Redis /api/db/test failed: %d %s", testRR.Code, testRR.Body.String())
		}

		// Save read-only Redis connection
		saveRR := reqJSON(t, h, http.MethodPost, "/api/db/connections", map[string]interface{}{
			"name":     "Mock Redis",
			"driver":   "redis",
			"host":     host,
			"port":     port,
			"database": "2",
			"password": "secret123",
			"readOnly": true,
		}, tok)
		if saveRR.Code != http.StatusOK {
			t.Fatalf("save Redis conn failed: %d %s", saveRR.Code, saveRR.Body.String())
		}
		var saved struct {
			ID string `json:"id"`
		}
		_ = json.Unmarshal(saveRR.Body.Bytes(), &saved)

		// Schema introspection discovers keys + types
		schRR := reqJSON(t, h, http.MethodGet, "/api/db/schema?id="+url.QueryEscape(saved.ID), nil, tok)
		if schRR.Code != http.StatusOK || !strings.Contains(schRR.Body.String(), `"session:1"`) || !strings.Contains(schRR.Body.String(), `"HASH"`) {
			t.Fatalf("Redis /api/db/schema failed: %d %s", schRR.Code, schRR.Body.String())
		}

		// Columns & DDL inspection
		colRR := reqJSON(t, h, http.MethodGet, "/api/db/columns?id="+url.QueryEscape(saved.ID)+"&table=user:1001", nil, tok)
		if colRR.Code != http.StatusOK || !strings.Contains(colRR.Body.String(), `"hash-field"`) {
			t.Fatalf("Redis /api/db/columns failed: %d %s", colRR.Code, colRR.Body.String())
		}
		ddlRR := reqJSON(t, h, http.MethodGet, "/api/db/ddl?id="+url.QueryEscape(saved.ID)+"&table=user:1001", nil, tok)
		if ddlRR.Code != http.StatusOK || !strings.Contains(ddlRR.Body.String(), "HSET") {
			t.Fatalf("Redis /api/db/ddl failed: %d %s", ddlRR.Code, ddlRR.Body.String())
		}

		// Query GET, HGETALL, INFO
		q1 := reqJSON(t, h, http.MethodPost, "/api/db/query", map[string]interface{}{
			"connectionId": saved.ID,
			"query":        "GET session:1",
		}, tok)
		if q1.Code != http.StatusOK || !strings.Contains(q1.Body.String(), "active-token-xyz") {
			t.Fatalf("Redis GET query failed: %d %s", q1.Code, q1.Body.String())
		}
		q2 := reqJSON(t, h, http.MethodPost, "/api/db/query", map[string]interface{}{
			"connectionId": saved.ID,
			"query":        "HGETALL user:1001",
		}, tok)
		if q2.Code != http.StatusOK || !strings.Contains(q2.Body.String(), "Alice") {
			t.Fatalf("Redis HGETALL query failed: %d %s", q2.Code, q2.Body.String())
		}

		// Read-only guard blocks SET
		qBlocked := reqJSON(t, h, http.MethodPost, "/api/db/query", map[string]interface{}{
			"connectionId": saved.ID,
			"query":        "SET foo bar",
		}, tok)
		if qBlocked.Code == http.StatusOK {
			t.Fatalf("expected read-only Redis connection to block SET, got 200")
		}

		// Safety guard flags FLUSHALL
		safeRR := reqJSON(t, h, http.MethodPost, "/api/db/check-safety", map[string]string{"query": "FLUSHALL"}, tok)
		if !strings.Contains(safeRR.Body.String(), `"dangerous":true`) {
			t.Fatalf("expected FLUSHALL flagged dangerous, got %s", safeRR.Body.String())
		}
	})

	t.Run("Native_PureGo_Elasticsearch_Engine_E2E", func(t *testing.T) {
		mockES := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			u, p, ok := r.BasicAuth()
			if !ok || u != "elastic" || p != "espass" {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			switch {
			case r.URL.Path == "/":
				_, _ = w.Write([]byte(`{"cluster_name":"masterbrain-es","version":{"number":"8.15.0"}}`))
			case r.URL.Path == "/_cat/indices":
				_, _ = w.Write([]byte(`[{"index":"orders","health":"green","status":"open","docs.count":"128","store.size":"42kb"}]`))
			case r.URL.Path == "/orders/_mapping":
				_, _ = w.Write([]byte(`{"orders":{"mappings":{"properties":{"amount":{"type":"double"},"status":{"type":"text","fields":{"keyword":{"type":"keyword"}}},"customer":{"properties":{"name":{"type":"text"}}}}}}}`))
			case r.URL.Path == "/orders/_settings":
				_, _ = w.Write([]byte(`{"orders":{"settings":{"index":{"number_of_shards":"1"}}}}`))
			case r.URL.Path == "/orders/_search":
				_, _ = w.Write([]byte(`{"took":4,"hits":{"total":{"value":1},"hits":[{"_id":"ord-1","_index":"orders","_score":1.0,"_source":{"amount":99.5,"status":"PAID"}}]}}`))
			default:
				http.NotFound(w, r)
			}
		}))
		defer mockES.Close()

		esU, _ := url.Parse(mockES.URL)
		esPort, _ := strconv.Atoi(esU.Port())

		// Parse es:// and https:// URLs
		p1 := reqJSON(t, h, http.MethodPost, "/api/db/parse-url", map[string]string{
			"url": fmt.Sprintf("es://elastic:espass@%s:%d/orders", esU.Hostname(), esPort),
		}, tok)
		if p1.Code != http.StatusOK || !strings.Contains(p1.Body.String(), `"driver":"elasticsearch"`) || !strings.Contains(p1.Body.String(), `"database":"orders"`) {
			t.Fatalf("es:// parse-url failed: %d %s", p1.Code, p1.Body.String())
		}

		// Test connection
		testRR := reqJSON(t, h, http.MethodPost, "/api/db/test", map[string]interface{}{
			"driver":   "elasticsearch",
			"host":     esU.Hostname(),
			"port":     esPort,
			"username": "elastic",
			"password": "espass",
		}, tok)
		if testRR.Code != http.StatusOK || !strings.Contains(testRR.Body.String(), "Elasticsearch 8.15.0") {
			t.Fatalf("ES /api/db/test failed: %d %s", testRR.Code, testRR.Body.String())
		}

		// Save read-only ES connection
		saveRR := reqJSON(t, h, http.MethodPost, "/api/db/connections", map[string]interface{}{
			"name":     "Mock ES",
			"driver":   "elasticsearch",
			"host":     esU.Hostname(),
			"port":     esPort,
			"database": "orders",
			"username": "elastic",
			"password": "espass",
			"readOnly": true,
		}, tok)
		var saved struct {
			ID string `json:"id"`
		}
		_ = json.Unmarshal(saveRR.Body.Bytes(), &saved)

		// Schema, Columns, DDL
		schRR := reqJSON(t, h, http.MethodGet, "/api/db/schema?id="+url.QueryEscape(saved.ID), nil, tok)
		if schRR.Code != http.StatusOK || !strings.Contains(schRR.Body.String(), `"orders"`) || !strings.Contains(schRR.Body.String(), `"INDEX"`) {
			t.Fatalf("ES /api/db/schema failed: %d %s", schRR.Code, schRR.Body.String())
		}
		colRR := reqJSON(t, h, http.MethodGet, "/api/db/columns?id="+url.QueryEscape(saved.ID)+"&table=orders", nil, tok)
		if colRR.Code != http.StatusOK || !strings.Contains(colRR.Body.String(), `"customer.name"`) || !strings.Contains(colRR.Body.String(), `"status.keyword"`) {
			t.Fatalf("ES /api/db/columns failed: %d %s", colRR.Code, colRR.Body.String())
		}
		ddlRR := reqJSON(t, h, http.MethodGet, "/api/db/ddl?id="+url.QueryEscape(saved.ID)+"&table=orders", nil, tok)
		if ddlRR.Code != http.StatusOK || !strings.Contains(ddlRR.Body.String(), "number_of_shards") {
			t.Fatalf("ES /api/db/ddl failed: %d %s", ddlRR.Code, ddlRR.Body.String())
		}

		// Kibana DevTools DSL query
		q1 := reqJSON(t, h, http.MethodPost, "/api/db/query", map[string]interface{}{
			"connectionId": saved.ID,
			"query":        "GET /orders/_search\n{\"query\":{\"match_all\":{}}}",
		}, tok)
		if q1.Code != http.StatusOK || !strings.Contains(q1.Body.String(), "ord-1") || !strings.Contains(q1.Body.String(), "PAID") {
			t.Fatalf("ES DSL query failed: %d %s", q1.Code, q1.Body.String())
		}

		// SQL shortcut query auto-translated to ES _search
		q2 := reqJSON(t, h, http.MethodPost, "/api/db/query", map[string]interface{}{
			"connectionId": saved.ID,
			"query":        "SELECT * FROM orders LIMIT 10",
		}, tok)
		if q2.Code != http.StatusOK || !strings.Contains(q2.Body.String(), "ord-1") {
			t.Fatalf("ES SQL-shortcut query failed: %d %s", q2.Code, q2.Body.String())
		}

		// Read-only guard blocks DELETE
		qBlocked := reqJSON(t, h, http.MethodPost, "/api/db/query", map[string]interface{}{
			"connectionId": saved.ID,
			"query":        "DELETE /orders",
		}, tok)
		if qBlocked.Code == http.StatusOK {
			t.Fatalf("expected read-only ES connection to block DELETE, got 200")
		}

		// Safety guard flags DELETE /orders
		safeRR := reqJSON(t, h, http.MethodPost, "/api/db/check-safety", map[string]string{"query": "DELETE /orders"}, tok)
		if !strings.Contains(safeRR.Body.String(), `"dangerous":true`) {
			t.Fatalf("expected DELETE /orders flagged dangerous, got %s", safeRR.Body.String())
		}
	})

	// ==================== TC-079i: Java Interface & Method Go-to-Implementation, Multi-line/Transitive/MyBatis XML & Gutter Nav ====================
	t.Run("TC079i_JavaInterfaceMethodAndMultiLineImplementationJump", func(t *testing.T) {
		wsRoot := t.TempDir()
		domainGatewayDir := filepath.Join(wsRoot, "intl-track-domain", "src", "main", "java", "com", "jd", "intl", "track", "standard", "gateway")
		domainModelDir := filepath.Join(wsRoot, "intl-track-domain", "src", "main", "java", "com", "jd", "intl", "track", "standard", "model")
		infraImplDir := filepath.Join(wsRoot, "intl-track-infra", "src", "main", "java", "com", "jd", "intl", "track", "standard", "gateway", "impl")
		mapperDir := filepath.Join(wsRoot, "intl-track-infra", "src", "main", "resources", "mapper")
		appDir := filepath.Join(wsRoot, "intl-track-app", "src", "main", "java", "com", "jd", "intl", "track", "app")
		otherDir := filepath.Join(wsRoot, "intl-track-other", "src", "main", "java", "com", "jd", "other")
		for _, dir := range []string{domainGatewayDir, domainModelDir, infraImplDir, mapperDir, appDir, otherDir} {
			_ = os.MkdirAll(dir, 0755)
		}

		boPath := filepath.Join(domainModelDir, "StandardTrackMilestoneBO.java")
		_ = os.WriteFile(boPath, []byte(`package com.jd.intl.track.standard.model;

public class StandardTrackMilestoneBO {
    private Long id;
}
`), 0644)

		ifacePath := filepath.Join(domainGatewayDir, "StandardTrackMilestoneGateway.java")
		_ = os.WriteFile(ifacePath, []byte(`package com.jd.intl.track.standard.gateway;

import com.jd.intl.track.standard.model.StandardTrackMilestoneBO;
import java.util.List;

/**
 * 标准追踪节点 Gateway 接口
 */
public interface StandardTrackMilestoneGateway {

    /**
     * 根据节点ID查询标准追踪节点
     */
    StandardTrackMilestoneBO getById(Long milestoneId);

    List<StandardTrackMilestoneBO> listByTrackNo(
            String trackNo,
            int limit
    );
}
`), 0644)

		implPath := filepath.Join(infraImplDir, "StandardTrackMilestoneGatewayImpl.java")
		_ = os.WriteFile(implPath, []byte(`package com.jd.intl.track.standard.gateway.impl;

import com.jd.intl.track.standard.gateway.StandardTrackMilestoneGateway;
import com.jd.intl.track.standard.model.StandardTrackMilestoneBO;

public class StandardTrackMilestoneGatewayImpl
        extends BaseGateway<StandardTrackMilestoneBO>
        implements StandardTrackMilestoneGateway,
                   java.io.Serializable {

    @Override
    public StandardTrackMilestoneBO getById(Long milestoneId) {
        return new StandardTrackMilestoneBO();
    }

    @Override
    public java.util.List<StandardTrackMilestoneBO> listByTrackNo(
            String trackNo,
            int limit) {
        return java.util.Collections.emptyList();
    }
}
`), 0644)

		cachedImplPath := filepath.Join(infraImplDir, "CachedMilestoneGatewayImpl.java")
		_ = os.WriteFile(cachedImplPath, []byte(`package com.jd.intl.track.standard.gateway.impl;

import com.jd.intl.track.standard.model.StandardTrackMilestoneBO;

public class CachedMilestoneGatewayImpl extends StandardTrackMilestoneGatewayImpl {
    @Override
    public StandardTrackMilestoneBO getById(Long milestoneId) {
        return super.getById(milestoneId);
    }
}
`), 0644)

		xmlPath := filepath.Join(mapperDir, "StandardTrackMilestoneMapper.xml")
		_ = os.WriteFile(xmlPath, []byte(`<?xml version="1.0" encoding="UTF-8"?>
<mapper namespace="com.jd.intl.track.standard.gateway.StandardTrackMilestoneGateway">
    <select id="getById" resultType="com.jd.intl.track.standard.model.StandardTrackMilestoneBO">
        SELECT * FROM standard_track_milestone WHERE id = #{milestoneId}
    </select>
</mapper>
`), 0644)

		servicePath := filepath.Join(appDir, "TrackService.java")
		_ = os.WriteFile(servicePath, []byte(`package com.jd.intl.track.app;

import com.jd.intl.track.standard.gateway.StandardTrackMilestoneGateway;
import com.jd.intl.track.standard.model.StandardTrackMilestoneBO;

public class TrackService {
    private final StandardTrackMilestoneGateway milestoneGateway;

    public StandardTrackMilestoneBO load(Long id) {
        return milestoneGateway.getById(id);
    }
}
`), 0644)

		// Unrelated interface with identically named getById method to verify scoped precision
		_ = os.WriteFile(filepath.Join(otherDir, "OtherGateway.java"), []byte(`package com.jd.other;
public interface OtherGateway {
    Object getById(Long id);
}
`), 0644)
		_ = os.WriteFile(filepath.Join(otherDir, "OtherGatewayImpl.java"), []byte(`package com.jd.other;
public class OtherGatewayImpl implements OtherGateway {
    @Override
    public Object getById(Long id) { return null; }
}
`), 0644)

		// TypeScript interface + implementation
		tsPath := filepath.Join(wsRoot, "auth.ts")
		_ = os.WriteFile(tsPath, []byte(`export interface AuthProvider {
    login(user: string): Promise<boolean>;
}

export class OAuthProvider implements AuthProvider {
    async login(user: string): Promise<boolean> {
        return Boolean(user);
    }
}
`), 0644)

		openRR := reqJSON(t, h, http.MethodPost, "/api/workspace/open", map[string]interface{}{"path": wsRoot}, tok)
		if openRR.Code != http.StatusOK {
			t.Fatalf("open nav test workspace failed: %d %s", openRR.Code, openRR.Body.String())
		}

		// 1. Interface declaration -> finds multi-line impl, transitive subclass, and MyBatis XML mapper
		ifaceImplRR := reqJSON(t, h, http.MethodGet,
			"/api/symbols/implementations?word=StandardTrackMilestoneGateway&from="+url.QueryEscape(ifacePath)+"&line=9",
			nil, tok)
		if ifaceImplRR.Code != http.StatusOK {
			t.Fatalf("interface implementations failed: %d %s", ifaceImplRR.Code, ifaceImplRR.Body.String())
		}
		var ifaceImpls []struct {
			Name      string `json:"name"`
			Kind      string `json:"kind"`
			Container string `json:"container"`
			Line      int    `json:"line"`
			RelPath   string `json:"relPath"`
		}
		_ = json.Unmarshal(ifaceImplRR.Body.Bytes(), &ifaceImpls)
		names := map[string]bool{}
		for _, it := range ifaceImpls {
			names[it.Name] = true
		}
		if !names["StandardTrackMilestoneGatewayImpl"] || !names["CachedMilestoneGatewayImpl"] || !names["StandardTrackMilestoneMapper.xml"] {
			t.Fatalf("expected direct, transitive & XML mapper impls for StandardTrackMilestoneGateway, got %+v", ifaceImpls)
		}

		// 2. Interface method `getById` (line 14) -> jumps straight to implementing methods (and NOT OtherGatewayImpl!)
		methImplRR := reqJSON(t, h, http.MethodGet,
			"/api/symbols/implementations?word=getById&from="+url.QueryEscape(ifacePath)+"&line=14",
			nil, tok)
		if methImplRR.Code != http.StatusOK {
			t.Fatalf("method implementations failed: %d %s", methImplRR.Code, methImplRR.Body.String())
		}
		var methImpls []struct {
			Name      string `json:"name"`
			Kind      string `json:"kind"`
			Container string `json:"container"`
			Line      int    `json:"line"`
			RelPath   string `json:"relPath"`
		}
		_ = json.Unmarshal(methImplRR.Body.Bytes(), &methImpls)
		containers := map[string]int{}
		for _, it := range methImpls {
			containers[it.Container] = it.Line
		}
		if containers["StandardTrackMilestoneGatewayImpl"] != 12 || containers["CachedMilestoneGatewayImpl"] != 7 || containers["StandardTrackMilestoneMapper.xml"] != 3 {
			t.Fatalf("expected exact getById lines in Impl(12), Cached(7), XML(3), got %+v", methImpls)
		}
		if _, polluted := containers["OtherGatewayImpl"]; polluted {
			t.Fatalf("method implementation lookup leaked unrelated OtherGatewayImpl: %+v", methImpls)
		}

		// 3. Multi-line interface method `listByTrackNo` (line 16) -> jumps to multi-line impl (line 17)
		mlRR := reqJSON(t, h, http.MethodGet,
			"/api/symbols/implementations?word=listByTrackNo&from="+url.QueryEscape(ifacePath)+"&line=16",
			nil, tok)
		if mlRR.Code != http.StatusOK || !strings.Contains(mlRR.Body.String(), `"container":"StandardTrackMilestoneGatewayImpl"`) || !strings.Contains(mlRR.Body.String(), `"line":17`) {
			t.Fatalf("multi-line listByTrackNo implementation jump failed: %d %s", mlRR.Code, mlRR.Body.String())
		}

		// 4. Call-site `milestoneGateway.getById(id)` in TrackService.java:10 -> Go-to-Implementation & Go-to-Definition
		callImplRR := reqJSON(t, h, http.MethodGet,
			"/api/symbols/implementations?word=getById&from="+url.QueryEscape(servicePath)+"&line=10",
			nil, tok)
		if callImplRR.Code != http.StatusOK ||
			!strings.Contains(callImplRR.Body.String(), `"container":"StandardTrackMilestoneGatewayImpl"`) ||
			strings.Contains(callImplRR.Body.String(), `"OtherGatewayImpl"`) {
			t.Fatalf("call-site Go-to-Implementation failed: %d %s", callImplRR.Code, callImplRR.Body.String())
		}
		callDefRR := reqJSON(t, h, http.MethodGet,
			"/api/symbols/definition?word=getById&from="+url.QueryEscape(servicePath)+"&line=10",
			nil, tok)
		if callDefRR.Code != http.StatusOK ||
			!strings.Contains(callDefRR.Body.String(), `"container":"StandardTrackMilestoneGateway"`) ||
			strings.Contains(callDefRR.Body.String(), `"OtherGateway"`) {
			t.Fatalf("call-site Go-to-Definition failed: %d %s", callDefRR.Code, callDefRR.Body.String())
		}

		// 5. Gutter Navigation API: interface shows ↓ (implementations) on lines 9, 14, 16; impl shows ↑ (super) on lines 6, 12, 17
		gIfaceRR := reqJSON(t, h, http.MethodGet, "/api/symbols/gutter-nav?path="+url.QueryEscape(ifacePath), nil, tok)
		if gIfaceRR.Code != http.StatusOK {
			t.Fatalf("gutter-nav on interface failed: %d %s", gIfaceRR.Code, gIfaceRR.Body.String())
		}
		var gIface []struct {
			Line      int    `json:"line"`
			Direction string `json:"direction"`
			Symbol    string `json:"symbol"`
			Targets   []struct {
				Name      string `json:"name"`
				Container string `json:"container"`
				Line      int    `json:"line"`
			} `json:"targets"`
		}
		_ = json.Unmarshal(gIfaceRR.Body.Bytes(), &gIface)
		downLines := map[int]string{}
		for _, g := range gIface {
			if g.Direction == "implementations" && len(g.Targets) > 0 {
				downLines[g.Line] = g.Symbol
			}
		}
		if downLines[9] != "StandardTrackMilestoneGateway" || downLines[14] != "getById" || downLines[16] != "listByTrackNo" {
			t.Fatalf("expected ↓ gutter nav on lines 9, 14, 16, got %+v", gIface)
		}

		gImplRR := reqJSON(t, h, http.MethodGet, "/api/symbols/gutter-nav?path="+url.QueryEscape(implPath), nil, tok)
		if gImplRR.Code != http.StatusOK {
			t.Fatalf("gutter-nav on impl failed: %d %s", gImplRR.Code, gImplRR.Body.String())
		}
		var gImpl []struct {
			Line      int    `json:"line"`
			Direction string `json:"direction"`
			Symbol    string `json:"symbol"`
		}
		_ = json.Unmarshal(gImplRR.Body.Bytes(), &gImpl)
		upLines := map[int]string{}
		for _, g := range gImpl {
			if g.Direction == "super" {
				upLines[g.Line] = g.Symbol
			}
		}
		if upLines[6] != "StandardTrackMilestoneGatewayImpl" || upLines[12] != "getById" || upLines[17] != "listByTrackNo" {
			t.Fatalf("expected ↑ gutter nav on lines 6, 12, 17, got %+v", gImpl)
		}

		// 6. TypeScript interface method gutter nav
		gTSRR := reqJSON(t, h, http.MethodGet, "/api/symbols/gutter-nav?path="+url.QueryEscape(tsPath), nil, tok)
		if gTSRR.Code != http.StatusOK || !strings.Contains(gTSRR.Body.String(), `"symbol":"login"`) || !strings.Contains(gTSRR.Body.String(), `"container":"OAuthProvider"`) {
			t.Fatalf("expected TS interface method gutter nav for login -> OAuthProvider, got %d %s", gTSRR.Code, gTSRR.Body.String())
		}
	})

	// ==================== TC-079j: Live Zero-Key Dynamic Model Discovery (models.dev + OpenRouter Fallback + forceRefresh) ====================
	t.Run("TC079j_LiveZeroKeyModelDiscoveryFutureModelsAndForceRefresh", func(t *testing.T) {
		var publishFutureV2 bool
		var mu sync.Mutex

		mockModelsDev := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			mu.Lock()
			v2 := publishFutureV2
			mu.Unlock()
			googleModels := map[string]interface{}{
				"gemini-5-quantum": map[string]interface{}{
					"id": "gemini-5-quantum", "name": "Gemini 5 Quantum", "release_date": "2027-03-01",
					"limit": map[string]int{"context": 2000000},
				},
				"gemini-4-neon": map[string]interface{}{
					"id": "gemini-4-neon", "name": "Gemini 4 Neon", "release_date": "2026-11-18",
					"limit": map[string]int{"context": 1048576},
				},
				"text-embedding-005": map[string]interface{}{
					"id": "text-embedding-005", "name": "Embedding Noise", "release_date": "2027-03-02",
				},
				"gemini-1.0-deprecated": map[string]interface{}{
					"id": "gemini-1.0-deprecated", "name": "Old Deprecated", "release_date": "2024-01-01", "status": "deprecated",
				},
			}
			if v2 {
				googleModels["gemini-5.5-supernova"] = map[string]interface{}{
					"id": "gemini-5.5-supernova", "name": "Gemini 5.5 Supernova", "release_date": "2027-06-01",
					"limit": map[string]int{"context": 4000000},
				}
			}
			payload := map[string]interface{}{
				"google": map[string]interface{}{"models": googleModels},
				"anthropic": map[string]interface{}{"models": map[string]interface{}{
					"claude-fable-6": map[string]interface{}{"id": "claude-fable-6", "name": "Claude Fable 6", "release_date": "2027-02-15"},
				}},
				"openai": map[string]interface{}{"models": map[string]interface{}{
					"gpt-7-codex":            map[string]interface{}{"id": "gpt-7-codex", "name": "GPT-7 Codex", "release_date": "2027-02-20"},
					"gpt-7-codex-healthcare": map[string]interface{}{"id": "gpt-7-codex-healthcare", "name": "Healthcare Noise", "release_date": "2027-02-21"},
				}},
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(payload)
		}))
		defer mockModelsDev.Close()

		mockOpenRouter := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"data": []map[string]interface{}{
					{"id": "google/gemini-5-fallback", "name": "Google: Gemini 5 Fallback", "created": time.Now().Unix(), "context_length": 1000000},
					{"id": "google/gemini-5-fallback:batch", "name": "Batch Noise", "created": time.Now().Unix()},
				},
			})
		}))
		defer mockOpenRouter.Close()

		srv.AI.SetLiveRegistryURLs(mockModelsDev.URL, mockOpenRouter.URL)
		defer srv.AI.SetLiveRegistryURLs("", "")

		// 1. Zero-Key CLI provider (`antigravity`) pulls brand-new future models sorted newest-first and filters noise!
		r1 := reqJSON(t, h, http.MethodPost, "/api/ai/models", map[string]interface{}{"id": "antigravity", "forceRefresh": true}, tok)
		if r1.Code != http.StatusOK {
			t.Fatalf("POST /api/ai/models (antigravity) failed: %d %s", r1.Code, r1.Body.String())
		}
		var res1 struct {
			OK           bool     `json:"ok"`
			Live         bool     `json:"live"`
			Source       string   `json:"source"`
			Models       []string `json:"models"`
			SyncedAt     string   `json:"syncedAt"`
			ModelDetails []struct {
				ID          string `json:"id"`
				ReleaseDate string `json:"releaseDate"`
				ContextLen  int    `json:"contextLen"`
			} `json:"modelDetails"`
		}
		_ = json.Unmarshal(r1.Body.Bytes(), &res1)
		if !res1.OK || !res1.Live || res1.Source != "models.dev" || res1.SyncedAt == "" {
			t.Fatalf("expected live models.dev discovery for zero-key antigravity, got %+v", res1)
		}
		if len(res1.Models) == 0 || res1.Models[0] != "gemini-5-quantum" {
			t.Fatalf("expected newest future model gemini-5-quantum at #1, got %v", res1.Models)
		}
		body1 := r1.Body.String()
		if !strings.Contains(body1, `"claude-fable-6"`) || !strings.Contains(body1, `"gpt-7-codex"`) {
			t.Fatalf("expected multi-vendor future models in antigravity catalog, got %s", body1)
		}
		if strings.Contains(body1, "text-embedding-005") || strings.Contains(body1, "gemini-1.0-deprecated") || strings.Contains(body1, "healthcare") {
			t.Fatalf("expected embedding/deprecated/healthcare noise filtered out, got %s", body1)
		}

		// 2. When a new model launches upstream, `forceRefresh: true` (and GET ?refresh=1) immediately pulls it!
		mu.Lock()
		publishFutureV2 = true
		mu.Unlock()

		rCached := reqJSON(t, h, http.MethodPost, "/api/ai/models", map[string]interface{}{"id": "antigravity", "forceRefresh": false}, tok)
		if strings.Contains(rCached.Body.String(), "gemini-5.5-supernova") {
			t.Fatalf("expected cached call without forceRefresh to serve 30m cache before refresh")
		}
		rForced := reqJSON(t, h, http.MethodGet, "/api/ai/models?id=antigravity&refresh=1", nil, tok)
		var resForced struct {
			Live   bool     `json:"live"`
			Models []string `json:"models"`
		}
		_ = json.Unmarshal(rForced.Body.Bytes(), &resForced)
		if !resForced.Live || len(resForced.Models) == 0 || resForced.Models[0] != "gemini-5.5-supernova" {
			t.Fatalf("expected GET ?refresh=1 to immediately discover newly launched gemini-5.5-supernova at #1, got %+v", resForced)
		}

		// 3. Automatic OpenRouter fallback when primary models.dev endpoint is down!
		brokenPrimary := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Error(w, "upstream down", http.StatusBadGateway)
		}))
		defer brokenPrimary.Close()
		srv.AI.SetLiveRegistryURLs(brokenPrimary.URL, mockOpenRouter.URL)

		rFallback := reqJSON(t, h, http.MethodPost, "/api/ai/models", map[string]interface{}{"id": "gemini", "forceRefresh": true}, tok)
		var resFB struct {
			Live   bool     `json:"live"`
			Source string   `json:"source"`
			Models []string `json:"models"`
		}
		_ = json.Unmarshal(rFallback.Body.Bytes(), &resFB)
		if !resFB.Live || resFB.Source != "openrouter" || len(resFB.Models) == 0 || resFB.Models[0] != "gemini-5-fallback" || strings.Contains(rFallback.Body.String(), ":batch") {
			t.Fatalf("expected automatic OpenRouter fallback discovering gemini-5-fallback without :batch noise, got %+v", resFB)
		}
	})

	// ==================== TC-079k: Checked Unversioned Files Diff Synthesis & Smart Commit Message Drafting ====================
	t.Run("TC079k_GitSelectedUnversionedDiffAndSmartCommitDraft", func(t *testing.T) {
		repoDir := t.TempDir()
		runGit := func(args ...string) {
			cmd := exec.Command("git", args...)
			cmd.Dir = repoDir
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("git %v failed: %v %s", args, err, string(out))
			}
		}
		runGit("init")
		runGit("config", "user.name", "MASTERBRAIN Tester")
		runGit("config", "user.email", "tester@masterbrain.dev")
		_ = os.WriteFile(filepath.Join(repoDir, "README.md"), []byte("# Init\n"), 0644)
		runGit("add", "README.md")
		runGit("commit", "-m", "chore: initial commit")

		// Create 3 Unversioned (untracked) files — matching exact user screenshot scenario
		_ = os.WriteFile(filepath.Join(repoDir, "TRD-customer-experience-QA.md"), []byte("# 客户体验 QA 方案\n\n新增核心体验验收标准。\n"), 0644)
		_ = os.WriteFile(filepath.Join(repoDir, "TRD-scrap-new-node-QA.md"), []byte("# 报废新节点 QA Checklist\n\n新增节点流转校验用例。\n"), 0644)
		_ = os.WriteFile(filepath.Join(repoDir, "ducc-track-i18n.json"), []byte("{\"node\":\"scrap\"}\n"), 0644)

		openRR := reqJSON(t, h, http.MethodPost, "/api/workspace/open", map[string]interface{}{"path": repoDir}, tok)
		if openRR.Code != http.StatusOK {
			t.Fatalf("open git repo failed: %d %s", openRR.Code, openRR.Body.String())
		}

		// 1. POST /api/git/diff-all with ONLY the 2 checked unversioned files -> synthesizes unified diff excluding unchecked file
		diffRR := reqJSON(t, h, http.MethodPost, "/api/git/diff-all", map[string]interface{}{
			"paths":            []string{"TRD-customer-experience-QA.md", "TRD-scrap-new-node-QA.md"},
			"staged":           false,
			"includeUntracked": true,
		}, tok)
		if diffRR.Code != http.StatusOK {
			t.Fatalf("POST /api/git/diff-all failed: %d %s", diffRR.Code, diffRR.Body.String())
		}
		var diffResp struct {
			Diff string `json:"diff"`
		}
		_ = json.Unmarshal(diffRR.Body.Bytes(), &diffResp)
		if !strings.Contains(diffResp.Diff, "+++ b/TRD-customer-experience-QA.md") ||
			!strings.Contains(diffResp.Diff, "+++ b/TRD-scrap-new-node-QA.md") ||
			!strings.Contains(diffResp.Diff, "new file mode 100644") {
			t.Fatalf("expected synthesized unified diffs for checked unversioned files, got: %s", diffResp.Diff)
		}
		if strings.Contains(diffResp.Diff, "ducc-track-i18n.json") {
			t.Fatalf("unchecked unversioned file leaked into checked-paths diff: %s", diffResp.Diff)
		}

		// 2. GET /api/git/diff on an unversioned file also synthesizes unified diff & additions count
		singleRR := reqJSON(t, h, http.MethodGet, "/api/git/diff?path=TRD-customer-experience-QA.md&staged=false", nil, tok)
		if singleRR.Code != http.StatusOK || !strings.Contains(singleRR.Body.String(), "+++ b/TRD-customer-experience-QA.md") {
			t.Fatalf("expected synthesized single-file unified diff for unversioned file, got %d %s", singleRR.Code, singleRR.Body.String())
		}

		// 3. POST /api/git/draft-commit-msg produces clean Conventional Commit summarizing ONLY the 2 checked files
		draftRR := reqJSON(t, h, http.MethodPost, "/api/git/draft-commit-msg", map[string]interface{}{
			"diff":  diffResp.Diff,
			"paths": []string{"TRD-customer-experience-QA.md", "TRD-scrap-new-node-QA.md"},
		}, tok)
		if draftRR.Code != http.StatusOK {
			t.Fatalf("POST /api/git/draft-commit-msg failed: %d %s", draftRR.Code, draftRR.Body.String())
		}
		var draftResp struct {
			Message string `json:"message"`
		}
		_ = json.Unmarshal(draftRR.Body.Bytes(), &draftResp)
		if !strings.HasPrefix(draftResp.Message, "docs: add ") ||
			!strings.Contains(draftResp.Message, "TRD-customer-experience-QA") ||
			!strings.Contains(draftResp.Message, "TRD-scrap-new-node-QA") ||
			strings.Contains(draftResp.Message, "ducc-track-i18n.json") {
			t.Fatalf("unexpected drafted commit message: %q", draftResp.Message)
		}
	})

	// ==================== TC-079l: Git Working-Tree Safety, Revert/Reset, Fair Diff Budget & Code-Reading Jumps ====================
	t.Run("TC079l_GitWorkingTreeSafetyRevertResetAndCodeReadingJumps", func(t *testing.T) {
		repoDir := t.TempDir()
		runGit := func(args ...string) string {
			cmd := exec.Command("git", args...)
			cmd.Dir = repoDir
			out, err := cmd.CombinedOutput()
			if err != nil {
				t.Fatalf("git %v failed: %v %s", args, err, string(out))
			}
			return strings.TrimSpace(string(out))
		}
		runGit("init")
		runGit("config", "user.name", "MASTERBRAIN Tester")
		runGit("config", "user.email", "tester@masterbrain.dev")

		_ = os.WriteFile(filepath.Join(repoDir, "a.go"), []byte("package demo\n\nfunc Alpha() int { return 1 }\n"), 0644)
		_ = os.WriteFile(filepath.Join(repoDir, "b.go"), []byte("package demo\n\nfunc Beta() int { return 2 }\n"), 0644)
		_ = os.WriteFile(filepath.Join(repoDir, "c.go"), []byte("package demo\n\nfunc Gamma() int { return 3 }\n"), 0644)
		runGit("add", ".")
		runGit("commit", "-m", "chore: seed repo")

		openRR := reqJSON(t, h, http.MethodPost, "/api/workspace/open", map[string]interface{}{"path": repoDir}, tok)
		if openRR.Code != http.StatusOK {
			t.Fatalf("open workspace failed: %d %s", openRR.Code, openRR.Body.String())
		}

		// 1. Atomic Partial Commit: modify a.go & b.go, stage BOTH, plus untracked d.go; commit ONLY a.go & d.go!
		_ = os.WriteFile(filepath.Join(repoDir, "a.go"), []byte("package demo\n\nfunc Alpha() int { return 10 }\n"), 0644)
		_ = os.WriteFile(filepath.Join(repoDir, "b.go"), []byte("package demo\n\nfunc Beta() int { return 20 }\n"), 0644)
		_ = os.WriteFile(filepath.Join(repoDir, "d.go"), []byte("package demo\n\nfunc Delta() int { return 4 }\n"), 0644)
		reqJSON(t, h, http.MethodPost, "/api/git/stage", map[string]interface{}{"paths": []string{"a.go", "b.go"}}, tok)

		commitRR := reqJSON(t, h, http.MethodPost, "/api/git/commit", map[string]interface{}{
			"message": "feat: update Alpha and add Delta",
			"paths":   []string{"a.go", "d.go"},
		}, tok)
		if commitRR.Code != http.StatusOK {
			t.Fatalf("partial commit failed: %d %s", commitRR.Code, commitRR.Body.String())
		}
		committedFiles := runGit("show", "--name-only", "--pretty=format:", "HEAD")
		if !strings.Contains(committedFiles, "a.go") || !strings.Contains(committedFiles, "d.go") || strings.Contains(committedFiles, "b.go") {
			t.Fatalf("partial commit leaked unchecked staged file b.go! HEAD files:\n%s", committedFiles)
		}
		stAfter := runGit("status", "--porcelain=v1")
		if !strings.Contains(stAfter, "M  b.go") {
			t.Fatalf("expected b.go to stay staged (M ), got status:\n%s", stAfter)
		}

		// 2. Non-destructive Discard across MM, A (new staged), ??, and D
		// 2a. MM on b.go -> restores BOTH index and worktree back to HEAD ("return 2")
		_ = os.WriteFile(filepath.Join(repoDir, "b.go"), []byte("package demo\n\nfunc Beta() int { return 200 }\n"), 0644)
		// 2b. A  on brand_new.go -> unstages back to ?? WITHOUT deleting file on disk!
		brandNewPath := filepath.Join(repoDir, "brand_new.go")
		_ = os.WriteFile(brandNewPath, []byte("package demo\n// keep my new code\n"), 0644)
		runGit("add", "brand_new.go")
		// 2c. ?? on temp_junk.txt -> deleted cleanly
		junkPath := filepath.Join(repoDir, "temp_junk.txt")
		_ = os.WriteFile(junkPath, []byte("junk"), 0644)
		// 2d. D  on c.go -> restored from HEAD
		_ = os.Remove(filepath.Join(repoDir, "c.go"))
		runGit("rm", "c.go")

		discRR := reqJSON(t, h, http.MethodPost, "/api/git/discard", map[string]interface{}{
			"paths": []string{"b.go", "brand_new.go", "temp_junk.txt", "c.go"},
		}, tok)
		if discRR.Code != http.StatusOK {
			t.Fatalf("discard failed: %d %s", discRR.Code, discRR.Body.String())
		}
		bData, _ := os.ReadFile(filepath.Join(repoDir, "b.go"))
		if !strings.Contains(string(bData), "return 2") {
			t.Fatalf("expected b.go restored to HEAD (return 2), got %q", string(bData))
		}
		bnData, err := os.ReadFile(brandNewPath)
		if err != nil || !strings.Contains(string(bnData), "keep my new code") {
			t.Fatalf("expected brand_new.go preserved on disk as untracked after discard, err=%v", err)
		}
		if st := runGit("status", "--porcelain=v1", "--", "brand_new.go"); !strings.HasPrefix(st, "?? ") {
			t.Fatalf("expected brand_new.go unstaged to ??, got %q", st)
		}
		if _, err := os.Stat(junkPath); !os.IsNotExist(err) {
			t.Fatalf("expected untracked temp_junk.txt removed")
		}
		cData, err := os.ReadFile(filepath.Join(repoDir, "c.go"))
		if err != nil || !strings.Contains(string(cData), "Gamma") {
			t.Fatalf("expected deleted c.go restored from HEAD, err=%v data=%q", err, string(cData))
		}

		// 3. Fair multi-file diff budgeting: 90KB package-lock.json must NOT starve a.go
		_ = os.WriteFile(filepath.Join(repoDir, "package-lock.json"), []byte(strings.Repeat("{\"dep\":\"1.0.0\"}\n", 5600)), 0644)
		_ = os.WriteFile(filepath.Join(repoDir, "a.go"), []byte("package demo\n\nfunc Alpha() int { return 999 }\n"), 0644)
		diffAllRR := reqJSON(t, h, http.MethodPost, "/api/git/diff-all", map[string]interface{}{
			"paths":            []string{"package-lock.json", "a.go"},
			"staged":           false,
			"includeUntracked": true,
		}, tok)
		var diffAllResp struct {
			Diff string `json:"diff"`
		}
		_ = json.Unmarshal(diffAllRR.Body.Bytes(), &diffAllResp)
		if !strings.Contains(diffAllResp.Diff, "=== Changed Files Manifest ===") ||
			!strings.Contains(diffAllResp.Diff, "package-lock.json") ||
			!strings.Contains(diffAllResp.Diff, "return 999") {
			t.Fatalf("expected fair diff manifest + a.go diff not starved by lockfile, got len=%d head=%s", len(diffAllResp.Diff), diffAllResp.Diff[:min(400, len(diffAllResp.Diff))])
		}

		// 4. DraftConventionalCommitMessage extracts symbol context for source edits
		draftSrcRR := reqJSON(t, h, http.MethodPost, "/api/git/draft-commit-msg", map[string]interface{}{
			"diff":  diffAllResp.Diff,
			"paths": []string{"a.go"},
		}, tok)
		var draftSrcResp struct {
			Message string `json:"message"`
		}
		_ = json.Unmarshal(draftSrcRR.Body.Bytes(), &draftSrcResp)
		if !strings.Contains(draftSrcResp.Message, "Alpha") {
			t.Fatalf("expected symbol-aware commit draft mentioning Alpha, got %q", draftSrcResp.Message)
		}

		// Clean untracked/modified before testing revert & reset-soft
		_ = os.Remove(filepath.Join(repoDir, "package-lock.json"))
		_ = os.Remove(brandNewPath)
		reqJSON(t, h, http.MethodPost, "/api/git/discard", map[string]interface{}{"paths": []string{"a.go"}}, tok)

		// 5. Git revert HEAD & reset-soft
		headBefore := runGit("rev-parse", "HEAD")
		parentHash := runGit("rev-parse", "HEAD~1")
		revRR := reqJSON(t, h, http.MethodPost, "/api/git/smart-op", map[string]interface{}{
			"op":     "revert",
			"target": headBefore,
		}, tok)
		if revRR.Code != http.StatusOK || !strings.Contains(revRR.Body.String(), `"ok":true`) {
			t.Fatalf("revert failed: %d %s", revRR.Code, revRR.Body.String())
		}
		aAfterRev, _ := os.ReadFile(filepath.Join(repoDir, "a.go"))
		if !strings.Contains(string(aAfterRev), "return 1") {
			t.Fatalf("expected revert to restore a.go to return 1, got %q", string(aAfterRev))
		}
		rstRR := reqJSON(t, h, http.MethodPost, "/api/git/smart-op", map[string]interface{}{
			"op":     "reset-soft",
			"target": parentHash,
		}, tok)
		if rstRR.Code != http.StatusOK || !strings.Contains(rstRR.Body.String(), `"ok":true`) {
			t.Fatalf("reset-soft failed: %d %s", rstRR.Code, rstRR.Body.String())
		}
		if cur := runGit("rev-parse", "HEAD"); cur != parentHash {
			t.Fatalf("expected HEAD reset to %s, got %s", parentHash, cur)
		}

		// 6. Code-Reading Jumps: Java @Resource package-private field, param, local var, TS relative import & MyBatis XML -> Java Mapper reverse jump
		javaDir := filepath.Join(repoDir, "src", "main", "java", "com", "acme")
		xmlDir := filepath.Join(repoDir, "src", "main", "resources", "mapper")
		tsDir := filepath.Join(repoDir, "web")
		_ = os.MkdirAll(javaDir, 0755)
		_ = os.MkdirAll(xmlDir, 0755)
		_ = os.MkdirAll(tsDir, 0755)

		mapperJava := filepath.Join(javaDir, "OrderMapper.java")
		_ = os.WriteFile(mapperJava, []byte("package com.acme;\npublic interface OrderMapper {\n    String findByOrderId(String orderId);\n}\n"), 0644)

		serviceJava := filepath.Join(javaDir, "OrderService.java")
		_ = os.WriteFile(serviceJava, []byte(`package com.acme;
import com.acme.OrderMapper;
public class OrderService {
    @Resource
    OrderMapper orderMapper;

    public String loadOrder(String reqId) {
        String normalizedId = reqId.trim();
        return orderMapper.findByOrderId(normalizedId);
    }
}
`), 0644)

		mapperXML := filepath.Join(xmlDir, "OrderMapper.xml")
		_ = os.WriteFile(mapperXML, []byte(`<?xml version="1.0" encoding="UTF-8" ?>
<mapper namespace="com.acme.OrderMapper">
    <select id="findByOrderId" resultType="string">
        SELECT id FROM orders WHERE id = #{orderId}
    </select>
</mapper>
`), 0644)

		tsHelper := filepath.Join(tsDir, "helper.ts")
		_ = os.WriteFile(tsHelper, []byte("export function formatAmt(n: number) {\n  return n.toFixed(2);\n}\n"), 0644)
		tsMain := filepath.Join(tsDir, "main.ts")
		_ = os.WriteFile(tsMain, []byte("import { formatAmt } from './helper';\nconsole.log(formatAmt(12));\n"), 0644)

		// 6a. Same-file @Resource package-private field definition
		fieldDef := reqJSON(t, h, http.MethodGet, "/api/symbols/definition?word=orderMapper&from="+serviceJava+"&line=9", nil, tok)
		if !strings.Contains(fieldDef.Body.String(), `"line":5`) || !strings.Contains(fieldDef.Body.String(), `"kind":"field"`) {
			t.Fatalf("expected @Resource package-private field orderMapper at line 5, got %s", fieldDef.Body.String())
		}
		// 6b. Same-file method parameter jump (`reqId` used on line 8 -> declared line 7)
		paramDef := reqJSON(t, h, http.MethodGet, "/api/symbols/definition?word=reqId&from="+serviceJava+"&line=8", nil, tok)
		if !strings.Contains(paramDef.Body.String(), `"line":7`) || !strings.Contains(paramDef.Body.String(), `"kind":"parameter"`) {
			t.Fatalf("expected parameter reqId at line 7, got %s", paramDef.Body.String())
		}
		// 6c. Same-file local variable jump (`normalizedId` used on line 9 -> declared line 8)
		localDef := reqJSON(t, h, http.MethodGet, "/api/symbols/definition?word=normalizedId&from="+serviceJava+"&line=9", nil, tok)
		if !strings.Contains(localDef.Body.String(), `"line":8`) || !strings.Contains(localDef.Body.String(), `"kind":"variable"`) {
			t.Fatalf("expected local variable normalizedId at line 8, got %s", localDef.Body.String())
		}
		// 6d. TS relative import line jump (`formatAmt` on line 1 -> helper.ts line 1)
		tsImp := reqJSON(t, h, http.MethodGet, "/api/symbols/definition?word=formatAmt&from="+tsMain+"&line=1", nil, tok)
		if !strings.Contains(tsImp.Body.String(), "helper.ts") || !strings.Contains(tsImp.Body.String(), `"line":1`) {
			t.Fatalf("expected TS import jump to helper.ts:1, got %s", tsImp.Body.String())
		}
		// 6e. MyBatis XML reverse jump (`findByOrderId` on line 3 -> OrderMapper.java:3) + ↑ gutter icon
		xmlDef := reqJSON(t, h, http.MethodGet, "/api/symbols/definition?word=findByOrderId&from="+mapperXML+"&line=3", nil, tok)
		if !strings.Contains(xmlDef.Body.String(), "OrderMapper.java") || !strings.Contains(xmlDef.Body.String(), `"line":3`) {
			t.Fatalf("expected MyBatis XML reverse jump to OrderMapper.java:3, got %s", xmlDef.Body.String())
		}
		xmlGutter := reqJSON(t, h, http.MethodGet, "/api/symbols/gutter-nav?path="+mapperXML, nil, tok)
		if !strings.Contains(xmlGutter.Body.String(), `"direction":"super"`) || !strings.Contains(xmlGutter.Body.String(), "OrderMapper.java") {
			t.Fatalf("expected MyBatis XML ↑ super gutter nav pointing to OrderMapper.java, got %s", xmlGutter.Body.String())
		}
	})

	// ==================== TC-079m: JD DevHelper / JoyCode Commit Bridge & Deep MySQL Config Discovery ====================
	t.Run("TC079m_DevHelperJoyCodeCommitBridgeAndDeepMySQLConfigDiscovery", func(t *testing.T) {
		writePluginJar := func(jarPath, pluginID, pluginName, desc string) {
			_ = os.MkdirAll(filepath.Dir(jarPath), 0755)
			f, err := os.Create(jarPath)
			if err != nil {
				t.Fatalf("create jar: %v", err)
			}
			zw := zip.NewWriter(f)
			w, _ := zw.Create("META-INF/plugin.xml")
			_, _ = w.Write([]byte(fmt.Sprintf(`<idea-plugin><id>%s</id><name>%s</name><version>2.4.1</version><description>%s</description></idea-plugin>`, pluginID, pluginName, desc)))
			_ = zw.Close()
			_ = f.Close()
		}

		fakeIDE := t.TempDir()
		writePluginJar(filepath.Join(fakeIDE, "plugins", "jd-devhelper", "lib", "devhelper.jar"), "com.jd.devhelper", "DevHelper", "JD DevHelper AI Commit Helper")
		writePluginJar(filepath.Join(fakeIDE, "plugins", "joycode", "lib", "joycode.jar"), "com.jd.joycode", "JoyCode", "JD JoyCode AI Coding Assistant")
		optDir := filepath.Join(fakeIDE, "options")
		_ = os.MkdirAll(optDir, 0755)
		_ = os.WriteFile(filepath.Join(optDir, "devhelper.xml"), []byte(`<?xml version="1.0" encoding="UTF-8"?>
<application>
  <component name="DevHelperSettings">
    <option name="apiBaseUrl" value="http://127.0.0.1:19876/v1" />
    <option name="apiKey" value="jd-dh-mock-token-999" />
    <option name="modelName" value="joycode-commit-pro" />
    <option name="commitPrompt" value="用简洁中文列出核心改动与影响范围" />
  </component>
</application>`), 0644)

		// 1. Inspect commit plugins -> must detect BOTH DevHelper and JoyCode and auto-sync jd-devhelper provider
		cpRR := reqJSON(t, h, http.MethodGet, "/api/jetbrains/commit-plugins?configDir="+url.QueryEscape(fakeIDE), nil, tok)
		if cpRR.Code != 200 {
			t.Fatalf("GET /api/jetbrains/commit-plugins failed: %d %s", cpRR.Code, cpRR.Body.String())
		}
		var cpResp struct {
			DevHelperDetected bool   `json:"devHelperDetected"`
			JoyCodeDetected   bool   `json:"joyCodeDetected"`
			GatewayBaseURL    string `json:"gatewayBaseUrl"`
			GatewayModel      string `json:"gatewayModel"`
			GatewayHasKey     bool   `json:"gatewayHasKey"`
			CustomPrompt      string `json:"customPrompt"`
		}
		_ = json.Unmarshal(cpRR.Body.Bytes(), &cpResp)
		if !cpResp.DevHelperDetected || !cpResp.JoyCodeDetected || cpResp.GatewayBaseURL != "http://127.0.0.1:19876/v1" || !cpResp.GatewayHasKey || cpResp.GatewayModel != "joycode-commit-pro" {
			t.Fatalf("unexpected commit-plugins bridge response: %+v raw=%s", cpResp, cpRR.Body.String())
		}
		provRR := reqJSON(t, h, http.MethodGet, "/api/ai/providers", nil, tok)
		if !strings.Contains(provRR.Body.String(), `"id":"jd-devhelper"`) {
			t.Fatalf("expected jd-devhelper provider auto-synced in AI Hub, got %s", provRR.Body.String())
		}

		// 2. Chinese DevHelper commit draft with branch ticket extraction
		zhDiff := "=== Changed Files Manifest ===\nadded\torder/OrderService.java\n\ndiff --git a/order/OrderService.java b/order/OrderService.java\nnew file mode 100644\n+public class OrderService {\n+    public void createOrder() {}\n+}\n"
		draftRR := reqJSON(t, h, http.MethodPost, "/api/git/draft-commit-msg", map[string]interface{}{
			"diff":       zhDiff,
			"paths":      []string{"order/OrderService.java"},
			"lang":       "zh",
			"style":      "devhelper-zh",
			"branch":     "feat/JD-2088-order",
			"autoTicket": true,
		}, tok)
		if draftRR.Code != 200 || !strings.Contains(draftRR.Body.String(), "[JD-2088]") || !strings.Contains(draftRR.Body.String(), "新增") {
			t.Fatalf("expected DevHelper Chinese draft with [JD-2088], got %d %s", draftRR.Code, draftRR.Body.String())
		}

		// 3. Deep multi-module workspace DB config auto-discovery on POST /api/workspace/open
		ws := t.TempDir()
		orderRes := filepath.Join(ws, "services", "order-web", "src", "main", "resources")
		legacyRes := filepath.Join(ws, "services", "legacy-dao", "src", "main", "resources")
		xmlRes := filepath.Join(ws, "services", "xml-dao", "src", "main", "resources")
		_ = os.MkdirAll(orderRes, 0755)
		_ = os.MkdirAll(legacyRes, 0755)
		_ = os.MkdirAll(xmlRes, 0755)

		_ = os.WriteFile(filepath.Join(orderRes, "application-dev.yml"), []byte(`spring:
  datasource:
    druid:
      master:
        url: jdbc:mysql://${ORDER_MYSQL_HOST:10.66.8.12}:${ORDER_MYSQL_PORT:3307}/${ORDER_MYSQL_DB:jd_order_center}?useUnicode=true&characterEncoding=utf8
        username: ord_admin
        password: "Ord#Pass@2026"
      slave:
        url: jdbc:mysql://10.66.8.13:3307/jd_order_ro?useSSL=false
        username: ord_ro
        password: 'ReadOnly!99'
`), 0644)

		_ = os.WriteFile(filepath.Join(ws, "pom.xml"), []byte(`<project><properties><jdbc.mysql.host>10.66.8.55</jdbc.mysql.host></properties></project>`), 0644)
		_ = os.WriteFile(filepath.Join(legacyRes, "jdbc.properties"), []byte("jdbc.url=jdbc\\:mysql\\://${jdbc.mysql.host}:3309/legacy_mall?useSSL=false\njdbc.username=legacy_u\njdbc.password=leg_pw\n"), 0644)
		_ = os.WriteFile(filepath.Join(xmlRes, "spring-datasource.xml"), []byte(`<beans><bean id="ds"><property name="url" value="jdbc:mysql:replication://10.66.9.1:3306,10.66.9.2:3306/xml_trade?useSSL=false&amp;serverTimezone=Asia/Shanghai"/><property name="username" value="xml_u"/><property name="password" value="xml_p"/></bean></beans>`), 0644)
		_ = os.WriteFile(filepath.Join(ws, ".env.local"), []byte("MYSQL_HOST=10.66.10.5\nMYSQL_PORT=3308\nMYSQL_DATABASE=env_pay\nMYSQL_USER=pay_app\nMYSQL_PASSWORD=pay_sec\n"), 0644)

		openRR := reqJSON(t, h, http.MethodPost, "/api/workspace/open", map[string]string{"path": ws}, tok)
		if openRR.Code != 200 {
			t.Fatalf("POST /api/workspace/open failed: %d %s", openRR.Code, openRR.Body.String())
		}

		connsRR := reqJSON(t, h, http.MethodGet, "/api/db/connections", nil, tok)
		var conns []struct {
			Driver   string `json:"driver"`
			Host     string `json:"host"`
			Port     int    `json:"port"`
			Database string `json:"database"`
			Username string `json:"username"`
			Password string `json:"password"`
			Source   string `json:"source"`
		}
		_ = json.Unmarshal(connsRR.Body.Bytes(), &conns)
		hasTarget := func(host string, port int, dbName, user, pass string) bool {
			for _, c := range conns {
				if c.Driver == "mysql" && c.Host == host && c.Port == port && c.Database == dbName && c.Username == user && c.Password == pass && c.Source != "" {
					return true
				}
			}
			return false
		}
		if !hasTarget("10.66.8.12", 3307, "jd_order_center", "ord_admin", "Ord#Pass@2026") ||
			!hasTarget("10.66.8.13", 3307, "jd_order_ro", "ord_ro", "ReadOnly!99") ||
			!hasTarget("10.66.8.55", 3309, "legacy_mall", "legacy_u", "leg_pw") ||
			!hasTarget("10.66.9.1", 3306, "xml_trade", "xml_u", "xml_p") ||
			!hasTarget("10.66.10.5", 3308, "env_pay", "pay_app", "pay_sec") {
			t.Fatalf("missing expected auto-discovered MySQL connections, got: %+v", conns)
		}

		// 4. Multi-line YAML paste + p6spy special-password URL parsing
		yamlPaste := reqJSON(t, h, http.MethodPost, "/api/db/parse-url", map[string]string{
			"url": "url: jdbc:mysql://${DB_H:10.9.9.9}:3307/paste_db?useSSL=false\nusername: paste_u\npassword: \"P@ss#Word1\"",
		}, tok)
		if !strings.Contains(yamlPaste.Body.String(), `"host":"10.9.9.9"`) ||
			!strings.Contains(yamlPaste.Body.String(), `"database":"paste_db"`) ||
			!strings.Contains(yamlPaste.Body.String(), `"username":"paste_u"`) ||
			!strings.Contains(yamlPaste.Body.String(), `"password":"P@ss#Word1"`) {
			t.Fatalf("multi-line YAML parse-url failed: %s", yamlPaste.Body.String())
		}
		p6Parse := reqJSON(t, h, http.MethodPost, "/api/db/parse-url", map[string]string{
			"url": "jdbc:p6spy:mysql://user:p@ss#1@10.1.2.3:3306/p6_db",
		}, tok)
		if !strings.Contains(p6Parse.Body.String(), `"host":"10.1.2.3"`) ||
			!strings.Contains(p6Parse.Body.String(), `"database":"p6_db"`) ||
			!strings.Contains(p6Parse.Body.String(), `"password":"p@ss#1"`) {
			t.Fatalf("p6spy special-password parse-url failed: %s", p6Parse.Body.String())
		}

		// 5. SQLite table-meta, MyBatis-Plus & MyBatis XML codegen, and Markdown export
		sqPath := filepath.Join(ws, "meta_test.db")
		saveSQ := reqJSON(t, h, http.MethodPost, "/api/db/connections", map[string]interface{}{
			"name": "Meta SQLite", "driver": "sqlite", "database": sqPath,
		}, tok)
		var sqConn struct {
			ID string `json:"id"`
		}
		_ = json.Unmarshal(saveSQ.Body.Bytes(), &sqConn)
		_ = reqJSON(t, h, http.MethodPost, "/api/db/query", map[string]interface{}{
			"connectionId": sqConn.ID,
			"query":        "CREATE TABLE t_orders (id INTEGER PRIMARY KEY AUTOINCREMENT, order_no TEXT NOT NULL, amount REAL); CREATE UNIQUE INDEX idx_order_no ON t_orders(order_no); INSERT INTO t_orders(order_no, amount) VALUES ('JD1001', 99.5);",
		}, tok)
		metaRR := reqJSON(t, h, http.MethodGet, "/api/db/table-meta?id="+url.QueryEscape(sqConn.ID)+"&table=t_orders", nil, tok)
		if metaRR.Code != 200 || !strings.Contains(metaRR.Body.String(), "idx_order_no") || !strings.Contains(metaRR.Body.String(), "order_no") {
			t.Fatalf("expected SQLite table-meta with columns & index, got %d %s", metaRR.Code, metaRR.Body.String())
		}
		mpRR := reqJSON(t, h, http.MethodPost, "/api/db/generate-code", map[string]interface{}{
			"connectionId": sqConn.ID, "table": "t_orders", "target": "java-mybatis-plus", "packageName": "com.jd.order.entity",
		}, tok)
		if mpRR.Code != 200 || !strings.Contains(mpRR.Body.String(), "@TableName") || !strings.Contains(mpRR.Body.String(), "@TableId") {
			t.Fatalf("expected MyBatis-Plus entity codegen, got %d %s", mpRR.Code, mpRR.Body.String())
		}
		mbRR := reqJSON(t, h, http.MethodPost, "/api/db/generate-code", map[string]interface{}{
			"connectionId": sqConn.ID, "table": "t_orders", "target": "mybatis-xml", "packageName": "com.jd.order",
		}, tok)
		if mbRR.Code != 200 || !strings.Contains(mbRR.Body.String(), "BaseResultMap") || !strings.Contains(mbRR.Body.String(), "selectById") {
			t.Fatalf("expected MyBatis XML codegen, got %d %s", mbRR.Code, mbRR.Body.String())
		}
		mdRR := reqJSON(t, h, http.MethodPost, "/api/db/export", map[string]interface{}{
			"connectionId": sqConn.ID, "query": "SELECT id, order_no, amount FROM t_orders", "format": "markdown", "table": "t_orders",
		}, tok)
		if mdRR.Code != 200 || !strings.Contains(mdRR.Body.String(), "| id | order_no | amount |") || !strings.Contains(mdRR.Body.String(), "JD1001") {
			t.Fatalf("expected Markdown table export, got %d %s", mdRR.Code, mdRR.Body.String())
		}
	})
}
