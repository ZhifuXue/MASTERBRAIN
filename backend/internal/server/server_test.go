package server_test

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"jetlite-core/internal/server"
)

func doReq(t *testing.T, h http.Handler, method, path string, body interface{}, token string) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatalf("encode body: %v", err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("X-JetLite-Token", token)
	}
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	return rr
}

func TestJetLiteEndToEndAllSubsystems(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	ws := t.TempDir()
	token := "test-secret-token"
	srv := server.New(ws, token, "")
	h := srv.Handler()

	// 1. Auth enforcement & Health & Live Memory Metrics
	rr := doReq(t, h, "GET", "/api/health", nil, "")
	if rr.Code != 200 {
		t.Fatalf("health expected 200, got %d", rr.Code)
	}
	rr = doReq(t, h, "GET", "/api/metrics", nil, "")
	if rr.Code != 401 {
		t.Fatalf("metrics without token expected 401, got %d", rr.Code)
	}
	rr = doReq(t, h, "GET", "/api/metrics", nil, token)
	if rr.Code != 200 {
		t.Fatalf("metrics with token expected 200, got %d", rr.Code)
	}
	var metrics map[string]interface{}
	_ = json.Unmarshal(rr.Body.Bytes(), &metrics)
	if sysMB, ok := metrics["sysMB"].(float64); !ok || sysMB > 250 {
		t.Fatalf("unexpected memory footprint: %v", metrics)
	}

	// 2. Workspace files, symbols, parallel search & batch replace, Search Everywhere
	javaSrc := `package com.example;
// TODO: optimize tax calculation
public class PaymentService {
    public int calculateTotal(int a, int b) {
        return a + b;
    }
}
`
	pySrc := `# FIXME: handle negative order ids
class OrderProcessor:
    def process_order(self, order_id: int) -> bool:
        return order_id > 0
`
	pomXML := `<project>
  <groupId>com.jetlite.demo</groupId>
  <artifactId>demo-app</artifactId>
  <version>1.2.3</version>
  <properties><junit.version>5.10.0</junit.version></properties>
  <dependencies>
    <dependency>
      <groupId>org.junit.jupiter</groupId>
      <artifactId>junit-jupiter</artifactId>
      <version>${junit.version}</version>
      <scope>test</scope>
    </dependency>
  </dependencies>
</project>`
	gradleKts := `plugins { kotlin("jvm") }
dependencies {
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.9.0")
    testImplementation("org.junit.jupiter:junit-jupiter:5.10.0")
}`

	for rel, content := range map[string]string{
		"src/main/java/com/example/PaymentService.java": javaSrc,
		"scripts/order_processor.py":                    pySrc,
		"pom.xml":                                       pomXML,
		"build.gradle.kts":                              gradleKts,
		"settings.gradle.kts":                           `include(":core-api")`,
		"requirements.txt":                              "pytest==8.0.0\nrequests>=2.31\n",
		".editorconfig":                                 "indent_size = 4\n",
		".idea/misc.xml":                                `<project><component name="ProjectRootManager" project-jdk-name="21" languageLevel="JDK_21"/></project>`,
		".idea/dataSources.xml":                         `<project><component name="DataSourceManagerImpl"><data-source name="DemoSQLite"><jdbc-url>jdbc:sqlite:$PROJECT_DIR$/demo.db</jdbc-url></data-source></component></project>`,
		".idea/runConfigurations/RunPy.xml":             `<component name="ProjectRunConfigurationManager"><configuration name="RunOrderPy" type="PythonConfigurationType"><option name="SCRIPT_NAME" value="$PROJECT_DIR$/scripts/order_processor.py"/></configuration></component>`,
	} {
		rr = doReq(t, h, "POST", "/api/fs/write", map[string]string{"path": rel, "content": content}, token)
		if rr.Code != 200 {
			t.Fatalf("write %s failed: %d %s", rel, rr.Code, rr.Body.String())
		}
	}

	// File CRUD: create, rename, delete + Bookmarks
	rr = doReq(t, h, "POST", "/api/fs/create", map[string]interface{}{"path": "tmp_note.txt", "isDir": false}, token)
	if rr.Code != 200 {
		t.Fatalf("fs create failed: %s", rr.Body.String())
	}
	rr = doReq(t, h, "POST", "/api/fs/rename", map[string]string{"oldPath": "tmp_note.txt", "newPath": "tmp_note2.txt"}, token)
	if rr.Code != 200 {
		t.Fatalf("fs rename failed: %s", rr.Body.String())
	}
	rr = doReq(t, h, "POST", "/api/fs/delete", map[string]string{"path": "tmp_note2.txt"}, token)
	if rr.Code != 200 {
		t.Fatalf("fs delete failed: %s", rr.Body.String())
	}

	// 3. Local History: multiple revisions, Put Label, Restore!
	rr = doReq(t, h, "POST", "/api/fs/write", map[string]string{"path": "notes.txt", "content": "version-1"}, token)
	if rr.Code != 200 {
		t.Fatalf("write v1 failed")
	}
	rr = doReq(t, h, "POST", "/api/fs/write", map[string]string{"path": "notes.txt", "content": "version-2-modified"}, token)
	if rr.Code != 200 {
		t.Fatalf("write v2 failed")
	}
	rr = doReq(t, h, "GET", "/api/history/list?path=notes.txt", nil, token)
	var histEntries []map[string]interface{}
	_ = json.Unmarshal(rr.Body.Bytes(), &histEntries)
	if len(histEntries) < 2 {
		t.Fatalf("expected >= 2 Local History entries, got %d: %s", len(histEntries), rr.Body.String())
	}
	v1ID := histEntries[len(histEntries)-1]["id"].(string)
	rr = doReq(t, h, "POST", "/api/history/label", map[string]string{"path": "notes.txt", "id": v1ID, "label": "Clean baseline"}, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "Clean baseline") {
		t.Fatalf("history label failed: %s", rr.Body.String())
	}
	rr = doReq(t, h, "POST", "/api/history/restore", map[string]string{"path": "notes.txt", "id": v1ID}, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "version-1") {
		t.Fatalf("history restore failed: %s", rr.Body.String())
	}

	// 4. TODO / FIXME Scanner
	rr = doReq(t, h, "GET", "/api/workspace/todos", nil, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "optimize tax calculation") || !strings.Contains(rr.Body.String(), "handle negative order ids") {
		t.Fatalf("TODO scanner failed: %s", rr.Body.String())
	}

	// 5. Real-time Diagnostics Engine (JSON, XML, Python AST, Java javac, SQL)
	badJSON := `{"a": 1, "b": }`
	rr = doReq(t, h, "POST", "/api/diagnostics/check", map[string]interface{}{"path": "broken.json", "content": badJSON}, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), `"severity":"error"`) {
		t.Fatalf("JSON diagnostics failed: %s", rr.Body.String())
	}
	badPy := "def broken(\n    pass\n"
	rr = doReq(t, h, "POST", "/api/diagnostics/check", map[string]interface{}{"path": "bad.py", "content": badPy}, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), `"severity":"error"`) {
		t.Fatalf("Python diagnostics failed: %s", rr.Body.String())
	}
	rr = doReq(t, h, "POST", "/api/diagnostics/check", map[string]interface{}{"path": "scripts/order_processor.py"}, token)
	if rr.Code != 200 || strings.Contains(rr.Body.String(), `"severity":"error"`) {
		t.Fatalf("Valid Python should have no errors: %s", rr.Body.String())
	}
	badXML := `<root><unclosed></root>`
	rr = doReq(t, h, "POST", "/api/diagnostics/check", map[string]interface{}{"path": "bad.xml", "content": badXML}, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), `"severity":"error"`) {
		t.Fatalf("XML diagnostics failed: %s", rr.Body.String())
	}
	badSQL := `SELECT * FROM users WHERE (id = 1`
	rr = doReq(t, h, "POST", "/api/diagnostics/check", map[string]interface{}{"path": "bad.sql", "content": badSQL}, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), `Unclosed parenthesis`) {
		t.Fatalf("SQL diagnostics failed: %s", rr.Body.String())
	}

	// 6. Code Formatter (JSON, XML, SQL)
	rr = doReq(t, h, "POST", "/api/fs/format", map[string]string{"language": "json", "content": `{"z":1,"a":2}`}, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), `\n  \"a\": 2`) {
		t.Fatalf("JSON format failed: %s", rr.Body.String())
	}
	rr = doReq(t, h, "POST", "/api/fs/format", map[string]string{"language": "sql", "content": `select id, name from users where id = 1 order by name limit 10`}, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), `FROM users`) || !strings.Contains(rr.Body.String(), `ORDER BY`) {
		t.Fatalf("SQL format failed: %s", rr.Body.String())
	}

	// 7. Symbols, Go-to-Definition, Search Everywhere, Grep & Batch Replace
	rr = doReq(t, h, "GET", "/api/symbols/outline?path=src/main/java/com/example/PaymentService.java", nil, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "PaymentService") || !strings.Contains(rr.Body.String(), "calculateTotal") {
		t.Fatalf("java outline failed: %s", rr.Body.String())
	}
	rr = doReq(t, h, "GET", "/api/symbols/definition?word=OrderProcessor", nil, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "order_processor.py") {
		t.Fatalf("definition lookup failed: %s", rr.Body.String())
	}
	rr = doReq(t, h, "GET", "/api/search/everywhere?q=PS", nil, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "PaymentService.java") {
		t.Fatalf("search everywhere failed: %s", rr.Body.String())
	}
	rr = doReq(t, h, "POST", "/api/search/grep", map[string]interface{}{"query": "calculateTotal"}, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "PaymentService.java") {
		t.Fatalf("grep failed: %s", rr.Body.String())
	}
	rr = doReq(t, h, "POST", "/api/search/replace", map[string]interface{}{"query": "version-1", "replacement": "version-final", "files": []string{"notes.txt"}}, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), `"replacements":1`) {
		t.Fatalf("batch replace failed: %s", rr.Body.String())
	}

	// 8. Git Engine: init, commit, branches, stash, diff, blame, log, conflict resolution!
	rr = doReq(t, h, "POST", "/api/git/init", nil, token)
	if rr.Code != 200 {
		t.Fatalf("git init failed: %s", rr.Body.String())
	}
	for _, kv := range [][2]string{{"user.name", "JetLite Tester"}, {"user.email", "tester@jetlite.dev"}} {
		c := exec.Command("git", "config", kv[0], kv[1])
		c.Dir = ws
		_ = c.Run()
	}
	rr = doReq(t, h, "POST", "/api/git/commit", map[string]interface{}{"message": "feat: initial workspace commit", "stageAll": true}, token)
	if rr.Code != 200 {
		t.Fatalf("git commit failed: %s", rr.Body.String())
	}
	// Create branch, create conflict on purpose, and resolve via 3-way conflict API!
	rr = doReq(t, h, "POST", "/api/git/checkout", map[string]interface{}{"branch": "feat-conflict", "create": true}, token)
	if rr.Code != 200 {
		t.Fatalf("git branch create failed: %s", rr.Body.String())
	}
	_ = doReq(t, h, "POST", "/api/fs/write", map[string]string{"path": "notes.txt", "content": "branch-side-change\n"}, token)
	_ = doReq(t, h, "POST", "/api/git/commit", map[string]interface{}{"message": "feat: branch edit", "stageAll": true}, token)

	// Switch back to main/master
	rrBr := doReq(t, h, "GET", "/api/git/branches", nil, token)
	var branches []map[string]interface{}
	_ = json.Unmarshal(rrBr.Body.Bytes(), &branches)
	mainBranch := "master"
	for _, b := range branches {
		n := b["name"].(string)
		if n == "main" || n == "master" {
			mainBranch = n
		}
	}
	_ = doReq(t, h, "POST", "/api/git/checkout", map[string]interface{}{"branch": mainBranch, "create": false}, token)
	_ = doReq(t, h, "POST", "/api/fs/write", map[string]string{"path": "notes.txt", "content": "main-side-change\n"}, token)
	_ = doReq(t, h, "POST", "/api/git/commit", map[string]interface{}{"message": "feat: main edit", "stageAll": true}, token)

	// Trigger merge conflict, read ours/theirs, resolve cleanly!
	_ = doReq(t, h, "POST", "/api/git/branch-op", map[string]string{"op": "merge", "target": "feat-conflict"}, token)
	rrConf := doReq(t, h, "GET", "/api/git/conflicts?path=notes.txt", nil, token)
	if rrConf.Code != 200 || !strings.Contains(rrConf.Body.String(), "main-side-change") || !strings.Contains(rrConf.Body.String(), "branch-side-change") {
		t.Fatalf("3-way conflict data failed: %s", rrConf.Body.String())
	}
	rrRes := doReq(t, h, "POST", "/api/git/resolve-conflict", map[string]string{"path": "notes.txt", "content": "resolved-both\n"}, token)
	if rrRes.Code != 200 {
		t.Fatalf("resolve conflict failed: %s", rrRes.Body.String())
	}
	rr = doReq(t, h, "POST", "/api/git/commit", map[string]interface{}{"message": "merge: resolve notes conflict"}, token)
	if rr.Code != 200 {
		t.Fatalf("commit after conflict resolution failed: %s", rr.Body.String())
	}

	// Test Stash save + list + pop
	_ = doReq(t, h, "POST", "/api/fs/write", map[string]string{"path": "scripts/order_processor.py", "content": pySrc + "\ndef helper():\n    return 42\n"}, token)
	rr = doReq(t, h, "POST", "/api/git/stash", map[string]string{"op": "save", "message": "wip helper"}, token)
	if rr.Code != 200 {
		t.Fatalf("stash save failed: %s", rr.Body.String())
	}
	rr = doReq(t, h, "GET", "/api/git/stash", nil, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "wip helper") {
		t.Fatalf("stash list failed: %s", rr.Body.String())
	}
	rr = doReq(t, h, "POST", "/api/git/stash", map[string]string{"op": "pop", "ref": "stash@{0}"}, token)
	if rr.Code != 200 {
		t.Fatalf("stash pop failed: %s", rr.Body.String())
	}
	rr = doReq(t, h, "GET", "/api/git/blame?path=scripts/order_processor.py", nil, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "JetLite Tester") {
		t.Fatalf("git blame failed: %s", rr.Body.String())
	}

	// 9. Beyond Compare: Folder Compare (sha256/crc32/quick), Sync, Text Diff Blocks, Hex Compare
	leftDir := filepath.Join(t.TempDir(), "left")
	rightDir := filepath.Join(t.TempDir(), "right")
	_ = os.MkdirAll(leftDir, 0755)
	_ = os.MkdirAll(rightDir, 0755)
	_ = os.WriteFile(filepath.Join(leftDir, "same.txt"), []byte("identical"), 0644)
	_ = os.WriteFile(filepath.Join(rightDir, "same.txt"), []byte("identical"), 0644)
	_ = os.WriteFile(filepath.Join(leftDir, "diff.txt"), []byte("hello v1"), 0644)
	_ = os.WriteFile(filepath.Join(rightDir, "diff.txt"), []byte("hello v2"), 0644)
	_ = os.WriteFile(filepath.Join(leftDir, "only-left.txt"), []byte("orphan"), 0644)

	rr = doReq(t, h, "POST", "/api/compare/folders", map[string]interface{}{"leftDir": leftDir, "rightDir": rightDir, "mode": "sha256"}, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), `"leftOnly":1`) || !strings.Contains(rr.Body.String(), `"diffCount":1`) {
		t.Fatalf("folder compare failed: %s", rr.Body.String())
	}
	rr = doReq(t, h, "POST", "/api/compare/sync", map[string]interface{}{"leftDir": leftDir, "rightDir": rightDir, "direction": "left-to-right", "relPaths": []string{"only-left.txt"}, "dryRun": false}, token)
	if rr.Code != 200 {
		t.Fatalf("folder sync failed: %s", rr.Body.String())
	}
	if _, err := os.Stat(filepath.Join(rightDir, "only-left.txt")); err != nil {
		t.Fatalf("expected synced file in rightDir: %v", err)
	}
	rr = doReq(t, h, "POST", "/api/compare/text", map[string]interface{}{"leftText": "  Hello  World", "rightText": "hello world", "ignoreWhitespace": true, "ignoreCase": true}, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), `"identical":true`) {
		t.Fatalf("text compare ignoreWS/case failed: %s", rr.Body.String())
	}
	rr = doReq(t, h, "POST", "/api/compare/hex", map[string]interface{}{"leftPath": filepath.Join(leftDir, "diff.txt"), "rightPath": filepath.Join(rightDir, "diff.txt"), "offset": 0, "length": 64}, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), `"totalDiffs":1`) {
		t.Fatalf("hex compare failed: %s", rr.Body.String())
	}

	// 10. Database Client (Pure-Go SQLite + .idea import + DDL + EXPLAIN + INSERT/UPDATE/DELETE + Exports)
	rr = doReq(t, h, "POST", "/api/db/import-idea", nil, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "DemoSQLite") {
		t.Fatalf("idea datasource import failed: %s", rr.Body.String())
	}
	var imported []map[string]interface{}
	_ = json.Unmarshal(rr.Body.Bytes(), &imported)
	dsID := imported[0]["id"].(string)

	_ = doReq(t, h, "POST", "/api/db/query", map[string]interface{}{"connectionId": dsID, "query": "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, role TEXT);"}, token)
	rr = doReq(t, h, "POST", "/api/db/row-edit", map[string]interface{}{"connectionId": dsID, "schema": "main", "table": "users", "op": "insert", "values": map[string]interface{}{"id": 1, "name": "Alice", "role": "Admin"}}, token)
	if rr.Code != 200 {
		t.Fatalf("db row insert failed: %s", rr.Body.String())
	}
	rr = doReq(t, h, "POST", "/api/db/row-edit", map[string]interface{}{"connectionId": dsID, "schema": "main", "table": "users", "op": "update", "keys": map[string]interface{}{"id": 1}, "values": map[string]interface{}{"role": "Architect"}}, token)
	if rr.Code != 200 {
		t.Fatalf("db row update failed: %s", rr.Body.String())
	}
	rr = doReq(t, h, "GET", "/api/db/ddl?id="+dsID+"&schema=main&table=users", nil, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "CREATE TABLE users") {
		t.Fatalf("db ddl failed: %s", rr.Body.String())
	}
	rr = doReq(t, h, "POST", "/api/db/query", map[string]interface{}{"connectionId": dsID, "query": "EXPLAIN QUERY PLAN SELECT * FROM users;"}, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "users") {
		t.Fatalf("db explain failed: %s", rr.Body.String())
	}
	for _, fmtName := range []string{"csv", "json", "sql"} {
		rr = doReq(t, h, "POST", "/api/db/export", map[string]interface{}{"connectionId": dsID, "query": "SELECT * FROM users;", "format": fmtName, "table": "users"}, token)
		if rr.Code != 200 || !strings.Contains(rr.Body.String(), "Architect") {
			t.Fatalf("db %s export failed: %s", fmtName, rr.Body.String())
		}
	}
	rr = doReq(t, h, "POST", "/api/db/row-edit", map[string]interface{}{"connectionId": dsID, "schema": "main", "table": "users", "op": "delete", "keys": map[string]interface{}{"id": 1}}, token)
	if rr.Code != 200 {
		t.Fatalf("db row delete failed: %s", rr.Body.String())
	}

	// 11. Maven, Gradle, Python, .idea RunConfig, Live SSE Command Stream, Real WebSocket PTY!
	rr = doReq(t, h, "GET", "/api/maven/inspect", nil, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "5.10.0") {
		t.Fatalf("maven inspect failed: %s", rr.Body.String())
	}
	rr = doReq(t, h, "GET", "/api/gradle/inspect", nil, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "kotlinx-coroutines-core") || !strings.Contains(rr.Body.String(), ":core-api") {
		t.Fatalf("gradle inspect failed: %s", rr.Body.String())
	}
	rr = doReq(t, h, "GET", "/api/python/inspect", nil, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "pytest==8.0.0") {
		t.Fatalf("python inspect failed: %s", rr.Body.String())
	}
	rr = doReq(t, h, "GET", "/api/run/configs", nil, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "RunOrderPy") {
		t.Fatalf(".idea runConfig import failed: %s", rr.Body.String())
	}
	// Live SSE command execution
	rr = doReq(t, h, "POST", "/api/run/stream", map[string]interface{}{
		"taskId": "test-sse-1", "command": "python3", "args": []string{"-c", "print('JETLITE_SSE_OK')"},
	}, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "JETLITE_SSE_OK") {
		t.Fatalf("SSE command runner failed: %s", rr.Body.String())
	}

	// Real Live WebSocket PTY Terminal Test!
	liveSrv := httptest.NewServer(h)
	defer liveSrv.Close()
	wsEndpoint := "ws" + strings.TrimPrefix(liveSrv.URL, "http") + "/ws/terminal?token=" + token
	wsConn, _, err := websocket.DefaultDialer.Dial(wsEndpoint, nil)
	if err != nil {
		t.Fatalf("WebSocket PTY dial failed: %v", err)
	}
	defer wsConn.Close()
	_ = wsConn.WriteMessage(websocket.TextMessage, []byte(`{"type":"input","data":"echo JETLITE_PTY_LIVE_OK\r"}`))
	_ = wsConn.SetReadDeadline(time.Now().Add(5 * time.Second))
	var ptyOut strings.Builder
	for i := 0; i < 40; i++ {
		_, msg, err := wsConn.ReadMessage()
		if err != nil {
			break
		}
		ptyOut.Write(msg)
		if strings.Contains(ptyOut.String(), "JETLITE_PTY_LIVE_OK") {
			break
		}
	}
	if !strings.Contains(ptyOut.String(), "JETLITE_PTY_LIVE_OK") {
		t.Fatalf("WebSocket PTY did not echo marker, got: %q", ptyOut.String())
	}

	// 12. JetBrains .idea, .jar Theme Importer, and Real .http Client execution
	rr = doReq(t, h, "GET", "/api/jetbrains/idea", nil, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "JDK_21") {
		t.Fatalf("jetbrains .idea inspect failed: %s", rr.Body.String())
	}
	var jarBuf bytes.Buffer
	zw := zip.NewWriter(&jarBuf)
	f1, _ := zw.Create("META-INF/plugin.xml")
	_, _ = f1.Write([]byte(`<idea-plugin><name>One Dark Synthetic</name></idea-plugin>`))
	f2, _ := zw.Create("themes/onedark.theme.json")
	_, _ = f2.Write([]byte(`{"name":"One Dark Synthetic","dark":true,"ui":{"*":{"background":"#282c34","foreground":"#abb2bf"}}}`))
	_ = zw.Close()

	var mpBuf bytes.Buffer
	mw := multipart.NewWriter(&mpBuf)
	fw, _ := mw.CreateFormFile("file", "onedark-theme.jar")
	_, _ = fw.Write(jarBuf.Bytes())
	_ = mw.Close()
	req := httptest.NewRequest("POST", "/api/jetbrains/import-theme", &mpBuf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("X-JetLite-Token", token)
	rrJar := httptest.NewRecorder()
	h.ServeHTTP(rrJar, req)
	if rrJar.Code != 200 || !strings.Contains(rrJar.Body.String(), "One Dark Synthetic") {
		t.Fatalf("JetBrains .jar theme import failed: %d %s", rrJar.Code, rrJar.Body.String())
	}

	// Real IntelliJ .http client test against local test server
	echoAPI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"method":"%s","header":"%s"}`, r.Method, r.Header.Get("X-Test-Client"))
	}))
	defer echoAPI.Close()
	rawHTTP := fmt.Sprintf("@host = %s\n\nPOST {{host}}/ping\nX-Test-Client: JetLite\n\n{\"ok\":true}", echoAPI.URL)
	rr = doReq(t, h, "POST", "/api/jetbrains/http-exec", map[string]string{"raw": rawHTTP}, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "JetLite") {
		t.Fatalf(".http execution failed: %s", rr.Body.String())
	}

	// 13. AI Hub: CLI Discovery + Local CLI Streaming + OpenAI-Compatible HTTP Proxy SSE Streaming
	rr = doReq(t, h, "GET", "/api/ai/providers?rescan=true", nil, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "claude") || !strings.Contains(rr.Body.String(), "codex") || !strings.Contains(rr.Body.String(), "antigravity") {
		t.Fatalf("ai providers missing expected CLIs: %s", rr.Body.String())
	}
	_ = doReq(t, h, "POST", "/api/ai/providers", map[string]interface{}{
		"id": "test-cli", "name": "Local CLI Echo", "mode": "cli",
		"command": "echo", "argsTemplate": []string{"AI_REPLY:{{prompt}}"}, "useStdin": false,
	}, token)
	rr = doReq(t, h, "POST", "/api/ai/stream", map[string]interface{}{"providerId": "test-cli", "action": "chat", "prompt": "hello-jetlite"}, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "AI_REPLY:hello-jetlite") {
		t.Fatalf("AI CLI streaming failed: %d %s", rr.Code, rr.Body.String())
	}

	mockOpenAI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"HELLO_OPENAI_STREAM\"}}]}\n\n")
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer mockOpenAI.Close()
	_ = doReq(t, h, "POST", "/api/ai/providers", map[string]interface{}{
		"id": "openai-compat", "name": "Mock OpenAI", "mode": "http", "baseUrl": mockOpenAI.URL, "model": "gpt-test",
	}, token)
	rr = doReq(t, h, "POST", "/api/ai/stream", map[string]interface{}{"providerId": "openai-compat", "action": "chat", "prompt": "hi"}, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "HELLO_OPENAI_STREAM") {
		t.Fatalf("AI OpenAI-compat HTTP streaming failed: %d %s", rr.Code, rr.Body.String())
	}
}

func mustDecode(t *testing.T, rr *httptest.ResponseRecorder, dst interface{}) {
	t.Helper()
	if rr.Code != 200 {
		t.Fatalf("expected HTTP 200, got %d: %s", rr.Code, rr.Body.String())
	}
	if err := json.Unmarshal(rr.Body.Bytes(), dst); err != nil {
		t.Fatalf("decode json failed: %v (body=%s)", err, rr.Body.String())
	}
}

func TestDBFusionAndEverydayCodingTools(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	ws := t.TempDir()

	// Seed project configs for DB auto-discovery (Spring yml, .env, docker-compose, local sqlite)
	_ = os.MkdirAll(filepath.Join(ws, "src", "main", "resources"), 0755)
	_ = os.WriteFile(filepath.Join(ws, "src", "main", "resources", "application.yml"), []byte(`
spring:
  datasource:
    url: jdbc:postgresql://127.0.0.1:5432/orders_db
    username: app_user
    password: secret
`), 0644)
	_ = os.WriteFile(filepath.Join(ws, ".env"), []byte("DATABASE_URL=mysql://root:pass@127.0.0.1:3306/shop_db\n"), 0644)
	_ = os.WriteFile(filepath.Join(ws, "docker-compose.yml"), []byte(`
services:
  pg:
    image: postgres:16
    ports:
      - "5439:5432"
    environment:
      POSTGRES_DB: analytics
      POSTGRES_USER: analyst
`), 0644)

	// Seed source files for Find Usages & Safe Symbol Rename
	_ = os.WriteFile(filepath.Join(ws, "service.py"), []byte("class OrderService:\n    def calculate_total(self, x):\n        return x * 2\n"), 0644)
	_ = os.WriteFile(filepath.Join(ws, "api.py"), []byte("from service import OrderService\n\ndef run():\n    s = OrderService()\n    return s.calculate_total(21)\n"), 0644)

	token := "fusion-token"
	srv := server.New(ws, token, "")
	h := srv.Handler()

	// 1. Create a real SQLite DB in workspace and populate table
	dbPath := filepath.Join(ws, "local_app.sqlite")
	rr := doReq(t, h, "POST", "/api/db/connections", map[string]interface{}{
		"name": "LocalApp", "driver": "sqlite", "database": dbPath,
	}, token)
	var conn struct{ ID string }
	mustDecode(t, rr, &conn)
	if conn.ID == "" {
		t.Fatalf("failed to create sqlite connection")
	}
	rr = doReq(t, h, "POST", "/api/db/query", map[string]interface{}{
		"connectionId": conn.ID,
		"query":        "CREATE TABLE user_orders (id INTEGER PRIMARY KEY, user_email TEXT NOT NULL, total_amount DECIMAL(10,2), created_at DATETIME);",
	}, token)
	if rr.Code != 200 {
		t.Fatalf("create table failed: %s", rr.Body.String())
	}

	// 2. Auto-Discover Project Datasources (must detect Spring PG, .env MySQL, Docker PG, and local_app.sqlite!)
	rr = doReq(t, h, "POST", "/api/db/autodiscover?save=true", nil, token)
	var discovered []struct {
		Source string `json:"source"`
		Config struct {
			Driver   string `json:"driver"`
			Database string `json:"database"`
		} `json:"config"`
	}
	mustDecode(t, rr, &discovered)
	if len(discovered) < 4 {
		t.Fatalf("expected >=4 auto-discovered datasources (Spring, .env, docker-compose, sqlite), got %d: %+v", len(discovered), discovered)
	}

	// 3. Schema-to-Code Multi-Language Entity Generator (all 6 targets)
	expectedSubstr := map[string]string{
		"java-jpa":          "@Entity",
		"java-record":       "public record UserOrder",
		"python-sqlalchemy": "class UserOrder(Base):",
		"python-pydantic":   "class UserOrderSchema(BaseModel):",
		"go-struct":         "type UserOrder struct",
		"typescript":        "export interface UserOrder",
	}
	for target, substr := range expectedSubstr {
		rr = doReq(t, h, "POST", "/api/db/generate-code", map[string]interface{}{
			"connectionId": conn.ID, "schema": "main", "table": "user_orders", "target": target,
		}, token)
		var gen struct {
			Filename string `json:"filename"`
			Code     string `json:"code"`
		}
		mustDecode(t, rr, &gen)
		if !strings.Contains(gen.Code, substr) {
			t.Fatalf("target %s missing %q in generated code:\n%s", target, substr, gen.Code)
		}
	}

	// 4. Saved Queries CRUD + AI Schema Summary + SQL Safety Guard
	rr = doReq(t, h, "POST", "/api/db/saved-queries", map[string]interface{}{
		"name": "Top Orders", "connectionId": conn.ID, "sql": "SELECT * FROM user_orders LIMIT 10;",
	}, token)
	var sqList []struct{ ID, Name string }
	mustDecode(t, rr, &sqList)
	if len(sqList) != 1 || sqList[0].Name != "Top Orders" {
		t.Fatalf("saved queries failed: %+v", sqList)
	}
	rr = doReq(t, h, "DELETE", "/api/db/saved-queries?id="+sqList[0].ID, nil, token)
	mustDecode(t, rr, &sqList)
	if len(sqList) != 0 {
		t.Fatalf("expected 0 saved queries after delete, got %d", len(sqList))
	}

	rr = doReq(t, h, "GET", "/api/db/schema-summary?id="+conn.ID, nil, token)
	var sum struct{ Summary string }
	mustDecode(t, rr, &sum)
	if !strings.Contains(sum.Summary, "user_orders") || !strings.Contains(sum.Summary, "user_email") {
		t.Fatalf("schema summary missing table/cols: %s", sum.Summary)
	}

	rr = doReq(t, h, "POST", "/api/db/check-safety", map[string]interface{}{"query": "DELETE FROM user_orders;"}, token)
	var safety struct{ Dangerous bool }
	mustDecode(t, rr, &safety)
	if !safety.Dangerous {
		t.Fatalf("expected DELETE without WHERE to be flagged dangerous")
	}
	rr = doReq(t, h, "POST", "/api/db/check-safety", map[string]interface{}{"query": "DELETE FROM user_orders WHERE id = 1;"}, token)
	mustDecode(t, rr, &safety)
	if safety.Dangerous {
		t.Fatalf("expected DELETE with WHERE to be safe")
	}

	// 5. Find Usages (Alt+F7)
	rr = doReq(t, h, "GET", "/api/symbols/usages?word=OrderService", nil, token)
	var usages []struct {
		RelPath string `json:"relPath"`
		Kind    string `json:"kind"`
	}
	mustDecode(t, rr, &usages)
	if len(usages) < 3 || usages[0].Kind != "definition" {
		t.Fatalf("find usages failed: %+v", usages)
	}

	// 6. Safe Symbol Rename (Shift+F6) — Dry Run + Apply + Local History Snapshot Check
	rr = doReq(t, h, "POST", "/api/refactor/rename", map[string]interface{}{
		"oldName": "OrderService", "newName": "BillingService", "dryRun": true,
	}, token)
	var dryRep struct {
		TotalOccurrences int `json:"totalOccurrences"`
		FilesAffected    int `json:"filesAffected"`
	}
	mustDecode(t, rr, &dryRep)
	if dryRep.FilesAffected != 2 || dryRep.TotalOccurrences != 3 {
		t.Fatalf("rename dry-run mismatch: %+v", dryRep)
	}

	rr = doReq(t, h, "POST", "/api/refactor/rename", map[string]interface{}{
		"oldName": "OrderService", "newName": "BillingService", "dryRun": false,
	}, token)
	if rr.Code != 200 {
		t.Fatalf("rename apply failed: %s", rr.Body.String())
	}
	updatedAPI, _ := os.ReadFile(filepath.Join(ws, "api.py"))
	if !strings.Contains(string(updatedAPI), "BillingService") || strings.Contains(string(updatedAPI), "OrderService") {
		t.Fatalf("api.py not renamed cleanly: %s", string(updatedAPI))
	}
	rr = doReq(t, h, "GET", "/api/history/list?path="+filepath.Join(ws, "api.py"), nil, token)
	if !strings.Contains(rr.Body.String(), "Before Rename") {
		t.Fatalf("expected Local History pre-rename snapshot, got: %s", rr.Body.String())
	}

	// 7. Scratch Files CRUD
	rr = doReq(t, h, "POST", "/api/scratches", map[string]interface{}{"ext": "sql"}, token)
	var sf struct{ Name, Path string }
	mustDecode(t, rr, &sf)
	if !strings.HasSuffix(sf.Name, ".sql") {
		t.Fatalf("unexpected scratch file: %+v", sf)
	}
	rr = doReq(t, h, "GET", "/api/scratches", nil, token)
	if !strings.Contains(rr.Body.String(), sf.Name) {
		t.Fatalf("scratch not listed: %s", rr.Body.String())
	}
	rr = doReq(t, h, "DELETE", "/api/scratches?path="+sf.Path, nil, token)
	if rr.Code != 200 {
		t.Fatalf("scratch delete failed: %s", rr.Body.String())
	}

	// 8. Local Listening Ports endpoint & protected PID safety check
	rr = doReq(t, h, "GET", "/api/system/ports", nil, token)
	if rr.Code != 200 || !strings.HasPrefix(strings.TrimSpace(rr.Body.String()), "[") {
		t.Fatalf("system ports failed: %d %s", rr.Code, rr.Body.String())
	}
	rr = doReq(t, h, "POST", "/api/system/kill-port", map[string]interface{}{"pid": 1}, token)
	if rr.Code == 200 {
		t.Fatalf("expected kill-port to reject PID 1")
	}
}

func uploadMultipartTheme(t *testing.T, h http.Handler, token, filename string, data []byte) *httptest.ResponseRecorder {
	t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	fw, err := mw.CreateFormFile("file", filename)
	if err != nil {
		t.Fatalf("create form file: %v", err)
	}
	_, _ = fw.Write(data)
	_ = mw.Close()
	req := httptest.NewRequest("POST", "/api/jetbrains/import-theme", &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("X-JetLite-Token", token)
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	return rr
}

func TestVSCodeEclipseAndCrossPlatformZeroBug(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	ws := t.TempDir()
	subPkg := filepath.Join(ws, "packages", "web")
	_ = os.MkdirAll(subPkg, 0755)

	// 1. Seed rich VS Code project (.vscode with UTF-8 BOM, JSONC comments, trailing commas, tasks, launch, snippets, extensions, .code-workspace)
	_ = os.MkdirAll(filepath.Join(ws, ".vscode"), 0755)
	_ = os.WriteFile(filepath.Join(ws, ".vscode", "settings.json"), append([]byte{0xEF, 0xBB, 0xBF}, []byte(`{
		// VS Code JSONC comment
		/* block comment */
		"editor.tabSize": 2,
		"editor.fontSize": 14,
		"python.defaultInterpreterPath": "/usr/bin/python3",
		"files.encoding": "utf8",
	}` )...), 0644)
	_ = os.WriteFile(filepath.Join(ws, ".vscode", "tasks.json"), []byte(`{
		// Build tasks
		"version": "2.0.0",
		"tasks": [
			{ "label": "Build Frontend", "type": "shell", "command": "npm", "args": ["run", "build"], },
			{ "label": "Echo Check", "type": "shell", "command": "echo hello-vscode" }
		]
	}`), 0644)
	_ = os.WriteFile(filepath.Join(ws, ".vscode", "launch.json"), []byte(`{
		"version": "0.2.0",
		"configurations": [
			{ "name": "Python: Main App", "type": "python", "request": "launch", "program": "${workspaceFolder}/app.py", "args": ["--dev"] },
			{ "name": "Node: Server", "type": "node", "request": "launch", "program": "${workspaceFolder}/server.js" }
		]
	}`), 0644)
	_ = os.WriteFile(filepath.Join(ws, ".vscode", "custom.code-snippets"), []byte(`{
		"FastAPI Endpoint": {
			"prefix": "fapi",
			"scope": "python",
			"body": ["@app.get('/$1')", "async def $2():", "    return {'ok': True}"],
			"description": "FastAPI async route"
		}
	}`), 0644)
	_ = os.WriteFile(filepath.Join(ws, ".vscode", "extensions.json"), []byte(`{
		"recommendations": ["ms-python.python", "redhat.java", "golang.go"]
	}`), 0644)
	wsFile := filepath.Join(ws, "monorepo.code-workspace")
	_ = os.WriteFile(wsFile, []byte(`{
		// Multi-root workspace
		"folders": [
			{ "name": "Root", "path": "." },
			{ "name": "Web App", "path": "packages/web" }
		],
		"settings": { "editor.tabSize": 2 }
	}`), 0644)
	_ = os.WriteFile(filepath.Join(ws, "tsconfig.json"), []byte(`{
		// TypeScript config with trailing comma
		"compilerOptions": { "strict": true, "target": "ES2022", }
	}`), 0644)

	// 2. Seed rich Eclipse project (.project, .classpath, .settings/*.prefs, *.launch)
	_ = os.WriteFile(filepath.Join(ws, ".project"), []byte(`<?xml version="1.0" encoding="UTF-8"?>
<projectDescription>
  <name>EclipseEnterpriseApp</name>
  <natures>
    <nature>org.eclipse.jdt.core.javanature</nature>
    <nature>org.eclipse.m2e.core.maven2Nature</nature>
  </natures>
  <buildSpec>
    <buildCommand><name>org.eclipse.jdt.core.javabuilder</name></buildCommand>
  </buildSpec>
</projectDescription>`), 0644)
	_ = os.WriteFile(filepath.Join(ws, ".classpath"), []byte(`<?xml version="1.0" encoding="UTF-8"?>
<classpath>
  <classpathentry kind="src" path="src/main/java"/>
  <classpathentry kind="con" path="org.eclipse.jdt.launching.JRE_CONTAINER/org.eclipse.jdt.internal.debug.ui.launcher.StandardVMType/JavaSE-21"/>
  <classpathentry kind="lib" path="libs/guava.jar"/>
  <classpathentry kind="output" path="target/classes"/>
</classpath>`), 0644)
	_ = os.MkdirAll(filepath.Join(ws, ".settings"), 0755)
	_ = os.WriteFile(filepath.Join(ws, ".settings", "org.eclipse.jdt.core.prefs"), []byte(
		"org.eclipse.jdt.core.compiler.compliance=21\norg.eclipse.jdt.core.formatter.tabulation.size=4\n",
	), 0644)
	_ = os.WriteFile(filepath.Join(ws, ".settings", "org.eclipse.core.resources.prefs"), []byte(
		"encoding/<project>=UTF-8\n",
	), 0644)
	_ = os.WriteFile(filepath.Join(ws, "DemoServer.launch"), []byte(`<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<launchConfiguration type="org.eclipse.jdt.launching.localJavaApplication">
  <stringAttribute key="org.eclipse.jdt.launching.MAIN_TYPE" value="com.demo.DemoServer"/>
  <stringAttribute key="org.eclipse.jdt.launching.PROGRAM_ARGUMENTS" value="--port 8080"/>
</launchConfiguration>`), 0644)

	// 3. Seed universal package.json & Makefile + UTF-8 BOM XML
	_ = os.WriteFile(filepath.Join(ws, "package.json"), []byte(`{"name":"demo","scripts":{"dev":"vite","build":"vite build"}}`), 0644)
	_ = os.WriteFile(filepath.Join(ws, "Makefile"), []byte("lint:\n\techo lint\n\nrelease:\n\techo release\n"), 0644)
	_ = os.WriteFile(filepath.Join(ws, "bom.xml"), append([]byte{0xEF, 0xBB, 0xBF}, []byte("<root><item>ok</item></root>")...), 0644)

	// 4. Static dir MIME test fixture
	staticDir := t.TempDir()
	_ = os.WriteFile(filepath.Join(staticDir, "index.html"), []byte("<html><body>JetLite</body></html>"), 0644)
	_ = os.MkdirAll(filepath.Join(staticDir, "assets"), 0755)
	_ = os.WriteFile(filepath.Join(staticDir, "assets", "app.js"), []byte("export const ok = true;"), 0644)

	token := "zero-bug-token"
	srv := server.New(ws, token, staticDir)
	h := srv.Handler()

	// Verify static JS MIME type is application/javascript (never text/plain!)
	jsReq := httptest.NewRequest("GET", "/assets/app.js", nil)
	jsRR := httptest.NewRecorder()
	h.ServeHTTP(jsRR, jsReq)
	if jsRR.Code != 200 || !strings.Contains(jsRR.Header().Get("Content-Type"), "javascript") {
		t.Fatalf("static JS MIME check failed: code=%d ct=%q", jsRR.Code, jsRR.Header().Get("Content-Type"))
	}

	// Verify /api/ecosystem/inspect detects VS Code + Eclipse + multi-root workspace + recommended tabSize
	rr := doReq(t, h, "GET", "/api/ecosystem/inspect", nil, token)
	var eco struct {
		RecommendedTabSize int `json:"recommendedTabSize"`
		VSCode             struct {
			HasVSCodeDir      bool     `json:"hasVSCodeDir"`
			TabSize           int      `json:"tabSize"`
			PythonInterpreter string   `json:"pythonInterpreter"`
			Recommendations   []string `json:"recommendations"`
			WorkspaceFiles    []string `json:"workspaceFiles"`
			WorkspaceFolders  []string `json:"workspaceFolders"`
			TasksCount        int      `json:"tasksCount"`
			LaunchCount       int      `json:"launchCount"`
			SnippetsCount     int      `json:"snippetsCount"`
		} `json:"vscode"`
		Eclipse struct {
			HasEclipseProject bool     `json:"hasEclipseProject"`
			HasClasspath      bool     `json:"hasClasspath"`
			ProjectName       string   `json:"projectName"`
			JavaCompliance    string   `json:"javaCompliance"`
			Encoding          string   `json:"encoding"`
			SourceDirs        []string `json:"sourceDirs"`
			OutputDir         string   `json:"outputDir"`
			Natures           []string `json:"natures"`
			LaunchFiles       []string `json:"launchFiles"`
		} `json:"eclipse"`
	}
	mustDecode(t, rr, &eco)
	if !eco.VSCode.HasVSCodeDir || eco.VSCode.TabSize != 2 || eco.RecommendedTabSize != 2 {
		t.Fatalf("VS Code inspection mismatch: %+v", eco.VSCode)
	}
	if eco.VSCode.TasksCount != 2 || eco.VSCode.LaunchCount != 2 || eco.VSCode.SnippetsCount != 1 || len(eco.VSCode.WorkspaceFolders) != 2 || len(eco.VSCode.Recommendations) != 3 {
		t.Fatalf("VS Code assets mismatch: %+v", eco.VSCode)
	}
	if !eco.Eclipse.HasEclipseProject || !eco.Eclipse.HasClasspath || eco.Eclipse.ProjectName != "EclipseEnterpriseApp" || eco.Eclipse.JavaCompliance != "21" || len(eco.Eclipse.LaunchFiles) != 1 || len(eco.Eclipse.SourceDirs) != 1 {
		t.Fatalf("Eclipse inspection mismatch: %+v", eco.Eclipse)
	}

	// Verify opening a .code-workspace FILE resolves to its parent directory cleanly!
	rr = doReq(t, h, "POST", "/api/workspace/open", map[string]string{"path": wsFile}, token)
	if rr.Code != 200 {
		t.Fatalf("opening .code-workspace file failed: %d %s", rr.Code, rr.Body.String())
	}

	// Verify /api/run/configs merges VS Code tasks + VS Code launch + Eclipse launch + npm + Makefile
	rr = doReq(t, h, "GET", "/api/run/configs", nil, token)
	var rcs []struct {
		Name   string `json:"name"`
		Source string `json:"source"`
	}
	mustDecode(t, rr, &rcs)
	sources := map[string]int{}
	for _, rc := range rcs {
		sources[rc.Source]++
	}
	if sources[".vscode/tasks.json"] != 2 || sources[".vscode/launch.json"] != 2 || sources["DemoServer.launch"] != 1 || sources["package.json"] != 2 || sources["Makefile"] != 2 {
		t.Fatalf("expected merged run configs from vscode/eclipse/npm/make, got counts=%+v configs=%+v", sources, rcs)
	}

	// Verify VS Code .code-snippets are merged into /api/jetbrains/live-templates
	rr = doReq(t, h, "GET", "/api/jetbrains/live-templates", nil, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), `"fapi"`) {
		t.Fatalf("expected VS Code snippet 'fapi' in live-templates: %s", rr.Body.String())
	}

	// Verify JSONC & BOM diagnostics produce ZERO false-positive errors!
	for _, rel := range []string{".vscode/settings.json", ".vscode/tasks.json", "tsconfig.json", "monorepo.code-workspace", "bom.xml"} {
		full := filepath.Join(ws, rel)
		rr = doReq(t, h, "POST", "/api/diagnostics/check", map[string]string{"path": full}, token)
		var diags []interface{}
		mustDecode(t, rr, &diags)
		if len(diags) != 0 {
			t.Fatalf("expected 0 false-positive diagnostics for %s, got %+v", rel, diags)
		}
	}

	// Verify Project Tree exposes .vscode, .project, .classpath, .settings by default!
	rr = doReq(t, h, "GET", "/api/fs/tree?depth=1", nil, token)
	treeBody := rr.Body.String()
	for _, visible := range []string{".vscode", ".project", ".classpath", ".settings"} {
		if !strings.Contains(treeBody, `"`+visible+`"`) {
			t.Fatalf("expected %s to be visible in project tree: %s", visible, treeBody)
		}
	}

	// 5. Universal Theme Importer: VS Code .vsix, VS Code JSONC theme, and Eclipse .epf
	var vsixBuf bytes.Buffer
	zw := zip.NewWriter(&vsixBuf)
	f1, _ := zw.Create("extension/package.json")
	_, _ = f1.Write([]byte(`{"displayName":"Oceanic Pro","contributes":{"themes":[{"label":"Oceanic Pro Dark","uiTheme":"vs-dark","path":"./themes/ocean.json"}]}}`))
	f2, _ := zw.Create("extension/themes/ocean.json")
	_, _ = f2.Write([]byte(`{
		// Comment inside VSIX theme
		"name": "Oceanic Pro Dark",
		"type": "dark",
		"colors": { "editor.background": "#16202A", "editor.foreground": "#D8DEE9", "sideBar.background": "#111921", "focusBorder": "#4FC0CF", },
		"tokenColors": [{ "scope": ["keyword", "comment"], "settings": { "foreground": "#6EA4FF" } }]
	}`))
	_ = zw.Close()

	rr = uploadMultipartTheme(t, h, token, "oceanic-pro.vsix", vsixBuf.Bytes())
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "Oceanic Pro Dark") || !strings.Contains(rr.Body.String(), "#16202A") {
		t.Fatalf("VS Code .vsix import failed: %d %s", rr.Code, rr.Body.String())
	}

	vsThemeJSON := append([]byte{0xEF, 0xBB, 0xBF}, []byte(`{
		// Standalone VS Code theme
		"name": "Tokyo Dawn",
		"type": "light",
		"colors": { "editor.background": "#FAFAFA", "editor.foreground": "#24292E", },
		"tokenColors": [{ "scope": "string", "settings": { "foreground": "#22863A" } }]
	}`)...)
	rr = uploadMultipartTheme(t, h, token, "tokyo-color-theme.json", vsThemeJSON)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "Tokyo Dawn") {
		t.Fatalf("VS Code JSON theme import failed: %d %s", rr.Code, rr.Body.String())
	}

	epfData := []byte("# Eclipse Color Theme\n/instance/org.eclipse.ui.editors/AbstractTextEditor.Color.Background=24,28,36\n/instance/org.eclipse.ui.editors/AbstractTextEditor.Color.Foreground=215,222,235\n/instance/org.eclipse.jdt.ui/java_keyword=232,155,102\n/instance/org.eclipse.jdt.ui/java_string=110,200,152\n")
	rr = uploadMultipartTheme(t, h, token, "eclipse-obsidian.epf", epfData)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "#181c24") {
		t.Fatalf("Eclipse .epf theme import failed: %d %s", rr.Code, rr.Body.String())
	}

	// 6. Chinese / Unicode Filename Git Stress Test (must NOT return octal-escaped \344\270... paths!)
	if _, err := exec.LookPath("git"); err == nil {
		runGit := func(args ...string) {
			cmd := exec.Command("git", args...)
			cmd.Dir = ws
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("git %v failed: %v (%s)", args, err, string(out))
			}
		}
		runGit("init")
		runGit("config", "user.name", "Tester")
		runGit("config", "user.email", "tester@jetlite.dev")
		cnRel := "中文模块/测试脚本.py"
		cnFull := filepath.Join(ws, "中文模块", "测试脚本.py")
		_ = os.MkdirAll(filepath.Dir(cnFull), 0755)
		_ = os.WriteFile(cnFull, []byte("# 中文注释\ndef greet():\n    return '你好 JetLite'\n"), 0644)

		rr = doReq(t, h, "GET", "/api/git/status", nil, token)
		if rr.Code != 200 || !strings.Contains(rr.Body.String(), cnRel) {
			t.Fatalf("expected literal UTF-8 Chinese path %q in git status, got: %s", cnRel, rr.Body.String())
		}
		rr = doReq(t, h, "POST", "/api/git/stage", map[string]interface{}{"paths": []string{cnRel}}, token)
		if rr.Code != 200 {
			t.Fatalf("stage unicode file failed: %s", rr.Body.String())
		}
		rr = doReq(t, h, "POST", "/api/git/commit", map[string]interface{}{"message": "feat: 添加中文测试文件"}, token)
		if rr.Code != 200 {
			t.Fatalf("commit unicode file failed: %s", rr.Body.String())
		}
		_ = os.WriteFile(cnFull, []byte("# 中文注释\ndef greet():\n    return '你好 世界'\n"), 0644)
		rr = doReq(t, h, "GET", "/api/git/diff?path="+url.QueryEscape(cnRel), nil, token)
		if rr.Code != 200 || !strings.Contains(rr.Body.String(), "你好 世界") {
			t.Fatalf("unicode git diff failed: %d %s", rr.Code, rr.Body.String())
		}
		rr = doReq(t, h, "GET", "/api/git/blame?path="+url.QueryEscape(cnRel), nil, token)
		if rr.Code != 200 || !strings.Contains(rr.Body.String(), "Tester") {
			t.Fatalf("unicode git blame failed: %d %s", rr.Code, rr.Body.String())
		}
	}

	// 7. Environment Doctor (/api/system/doctor)
	rr = doReq(t, h, "GET", "/api/system/doctor", nil, token)
	var doc struct {
		OS          string `json:"os"`
		Arch        string `json:"arch"`
		Shell       string `json:"shell"`
		PathEntries int    `json:"pathEntries"`
		Tools       []struct {
			Name string `json:"name"`
		} `json:"tools"`
	}
	mustDecode(t, rr, &doc)
	if doc.OS == "" || doc.Arch == "" || doc.PathEntries <= 0 || len(doc.Tools) < 10 {
		t.Fatalf("environment doctor incomplete: %+v", doc)
	}

	// 8. Concurrent -race Stress Test (20 goroutines hitting core endpoints simultaneously)
	type stressCall struct {
		method string
		path   string
		body   interface{}
	}
	calls := []stressCall{
		{"GET", "/api/metrics", nil},
		{"GET", "/api/workspace/info", nil},
		{"GET", "/api/fs/tree?depth=2", nil},
		{"GET", "/api/ecosystem/inspect", nil},
		{"GET", "/api/run/configs", nil},
		{"GET", "/api/search/everywhere?q=Eclipse", nil},
		{"POST", "/api/search/grep", map[string]interface{}{"query": "EclipseEnterpriseApp"}},
		{"GET", "/api/symbols/usages?word=greet", nil},
		{"GET", "/api/system/doctor", nil},
		{"GET", "/api/git/status", nil},
	}
	var wg sync.WaitGroup
	errCh := make(chan string, 100)
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			c := calls[idx%len(calls)]
			res := doReq(t, h, c.method, c.path, c.body, token)
			if res.Code != 200 {
				errCh <- fmt.Sprintf("goroutine %d %s %s -> HTTP %d: %s", idx, c.method, c.path, res.Code, res.Body.String())
			}
		}(i)
	}
	wg.Wait()
	close(errCh)
	for e := range errCh {
		t.Fatalf("concurrent stress test failure: %s", e)
	}
}

func TestChineseAndGlobalAIProvidersHub(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("DEEPSEEK_API_KEY", "sk-ds-env-test")
	t.Setenv("ARK_API_KEY", "ark-doubao-env-test")
	t.Setenv("MINIMAX_API_KEY", "mm-minimax-env-test")
	ws := t.TempDir()
	token := "ai-hub-token"

	srv := server.New(ws, token, "")
	h := srv.Handler()

	// 1. Verify all major Chinese & global providers exist and auto-detect env keys
	rr := doReq(t, h, "GET", "/api/ai/providers?rescan=true", nil, token)
	var provs []struct {
		ID           string   `json:"id"`
		Name         string   `json:"name"`
		BaseURL      string   `json:"baseUrl"`
		PresetModels []string `json:"presetModels"`
		ConsoleURL   string   `json:"consoleUrl"`
		WebChatURL   string   `json:"webChatUrl"`
		Detected     bool     `json:"detected"`
		AuthSource   string   `json:"authSource"`
	}
	mustDecode(t, rr, &provs)
	byID := map[string]int{}
	for i, p := range provs {
		byID[p.ID] = i
	}
	for _, mustHave := range []string{"deepseek", "doubao", "minimax", "qwen", "zhipu", "kimi", "ollama", "claude", "codex", "antigravity", "openai-compat"} {
		if _, ok := byID[mustHave]; !ok {
			t.Fatalf("missing built-in provider %q", mustHave)
		}
	}
	for _, envID := range []string{"deepseek", "doubao", "minimax"} {
		p := provs[byID[envID]]
		if !p.Detected || !strings.HasPrefix(p.AuthSource, "env:") {
			t.Fatalf("expected %s to auto-detect env key, got detected=%v authSource=%q", envID, p.Detected, p.AuthSource)
		}
		if p.ConsoleURL == "" || p.WebChatURL == "" || len(p.PresetModels) == 0 {
			t.Fatalf("expected %s to include consoleUrl, webChatUrl and presetModels: %+v", envID, p)
		}
	}

	// 2. Test /api/ai/test with /models discovery (DeepSeek style) AND 401 auth error
	mockDeepSeek := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer sk-valid-ds" {
			w.WriteHeader(401)
			_, _ = w.Write([]byte(`{"error":"invalid api key"}`))
			return
		}
		if r.URL.Path == "/models" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"data":[{"id":"deepseek-chat"},{"id":"deepseek-reasoner"}]}`))
			return
		}
		var reqBody struct {
			Model    string              `json:"model"`
			Messages []map[string]string `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&reqBody)
		// Verify multi-turn history was forwarded
		if len(reqBody.Messages) < 3 {
			w.WriteHeader(400)
			_, _ = w.Write([]byte("expected multi-turn history"))
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte("data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"Step 1: analyze code\"}}]}\n\n"))
		_, _ = w.Write([]byte("data: {\"choices\":[{\"delta\":{\"content\":\"DEEPSEEK_ANSWER_OK\"}}]}\n\n"))
		_, _ = w.Write([]byte("data: [DONE]\n\n"))
	}))
	defer mockDeepSeek.Close()

	// Invalid key must report ok=false
	rr = doReq(t, h, "POST", "/api/ai/test", map[string]interface{}{
		"id": "deepseek", "mode": "http", "baseUrl": mockDeepSeek.URL, "apiKey": "bad-key", "model": "deepseek-reasoner",
	}, token)
	var testRes struct {
		OK      bool     `json:"ok"`
		Message string   `json:"message"`
		Models  []string `json:"models"`
	}
	mustDecode(t, rr, &testRes)
	if testRes.OK {
		t.Fatalf("expected invalid key test to fail")
	}

	// Valid key discovers models & passes
	rr = doReq(t, h, "POST", "/api/ai/test", map[string]interface{}{
		"id": "deepseek", "mode": "http", "baseUrl": mockDeepSeek.URL, "apiKey": "sk-valid-ds", "model": "deepseek-reasoner",
	}, token)
	mustDecode(t, rr, &testRes)
	if !testRes.OK || len(testRes.Models) != 2 {
		t.Fatalf("expected valid deepseek test ok with 2 models, got %+v", testRes)
	}

	// Save DeepSeek config and stream reasoning_content + content with multi-turn history
	rr = doReq(t, h, "POST", "/api/ai/providers", map[string]interface{}{
		"id": "deepseek", "mode": "http", "baseUrl": mockDeepSeek.URL, "apiKey": "sk-valid-ds", "model": "deepseek-reasoner",
	}, token)
	if rr.Code != 200 {
		t.Fatalf("save deepseek failed: %s", rr.Body.String())
	}
	rr = doReq(t, h, "POST", "/api/ai/stream", map[string]interface{}{
		"providerId": "deepseek",
		"action":     "chat",
		"prompt":     "follow up question",
		"history": []map[string]string{
			{"role": "user", "content": "first question"},
			{"role": "assistant", "content": "first answer"},
		},
	}, token)
	body := rr.Body.String()
	if rr.Code != 200 || !strings.Contains(body, `"type":"thinking"`) || !strings.Contains(body, "Step 1: analyze code") || !strings.Contains(body, "DEEPSEEK_ANSWER_OK") {
		t.Fatalf("DeepSeek reasoning stream mismatch: %d %s", rr.Code, body)
	}

	// 3. Test Doubao / MiniMax style server (no /models endpoint -> fallback to 1-token chat probe, plus inline <think> tag splitting)
	mockMiniMax := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/models" {
			w.WriteHeader(404)
			return
		}
		var reqBody struct {
			Stream bool `json:"stream"`
		}
		_ = json.NewDecoder(r.Body).Decode(&reqBody)
		if !reqBody.Stream {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"ok"}}]}`))
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte("data: {\"choices\":[{\"delta\":{\"content\":\"<think>MiniMax reasoning</think>MINIMAX_FINAL\"}}]}\n\n"))
		_, _ = w.Write([]byte("data: [DONE]\n\n"))
	}))
	defer mockMiniMax.Close()

	rr = doReq(t, h, "POST", "/api/ai/test", map[string]interface{}{
		"id": "minimax", "mode": "http", "baseUrl": mockMiniMax.URL, "apiKey": "mm-key", "model": "MiniMax-M1",
	}, token)
	mustDecode(t, rr, &testRes)
	if !testRes.OK {
		t.Fatalf("expected MiniMax/Ark chat-probe fallback to pass, got %+v", testRes)
	}
	_ = doReq(t, h, "POST", "/api/ai/providers", map[string]interface{}{
		"id": "minimax", "mode": "http", "baseUrl": mockMiniMax.URL, "apiKey": "mm-key", "model": "MiniMax-M1",
	}, token)
	rr = doReq(t, h, "POST", "/api/ai/stream", map[string]interface{}{
		"providerId": "minimax", "action": "chat", "prompt": "hello minimax",
	}, token)
	mmBody := rr.Body.String()
	if rr.Code != 200 || !strings.Contains(mmBody, `"type":"thinking"`) || !strings.Contains(mmBody, "MiniMax reasoning") || !strings.Contains(mmBody, "MINIMAX_FINAL") {
		t.Fatalf("MiniMax <think> tag splitting failed: %d %s", rr.Code, mmBody)
	}
}

func makeZipBytes(t *testing.T, entries map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, content := range entries {
		fw, err := zw.Create(name)
		if err != nil {
			t.Fatalf("zip create %s: %v", name, err)
		}
		_, _ = fw.Write([]byte(content))
	}
	_ = zw.Close()
	return buf.Bytes()
}

func uploadPackageFile(t *testing.T, h http.Handler, token, filename string, data []byte) *httptest.ResponseRecorder {
	t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	fw, err := mw.CreateFormFile("file", filename)
	if err != nil {
		t.Fatalf("create form file: %v", err)
	}
	_, _ = fw.Write(data)
	_ = mw.Close()
	req := httptest.NewRequest("POST", "/api/plugins/install-file", &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("X-JetLite-Token", token)
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	return rr
}

func TestOneClickFullIDEMigrationAndMarketplace(t *testing.T) {
	fakeHome := t.TempDir()
	t.Setenv("HOME", fakeHome)
	ws := t.TempDir()
	token := "migrate-token"

	// ---- Seed realistic local IntelliJ IDEA 2025.1 installation ----
	jbCfg := filepath.Join(fakeHome, ".config", "JetBrains", "IntelliJIdea2025.1")
	jbOpt := filepath.Join(jbCfg, "options")
	jbPlug := filepath.Join(fakeHome, ".local", "share", "JetBrains", "IntelliJIdea2025.1")
	_ = os.MkdirAll(jbOpt, 0755)
	_ = os.MkdirAll(filepath.Join(jbCfg, "codestyles"), 0755)
	_ = os.MkdirAll(filepath.Join(jbCfg, "keymaps"), 0755)
	_ = os.MkdirAll(filepath.Join(jbCfg, "colors"), 0755)
	_ = os.MkdirAll(filepath.Join(jbCfg, "templates"), 0755)
	_ = os.MkdirAll(filepath.Join(jbPlug, "GitToolBox", "lib"), 0755)

	_ = os.WriteFile(filepath.Join(jbOpt, "editor-font.xml"), []byte(`<application><component name="DefaultFont"><option name="FONT_FAMILY" value="Fira Code"/><option name="FONT_SIZE" value="15"/><option name="LINE_SPACING" value="1.4"/></component></application>`), 0644)
	_ = os.WriteFile(filepath.Join(jbOpt, "editor.xml"), []byte(`<application><component name="EditorSettings"><option name="USE_SOFT_WRAPS" value="MAIN_EDITOR"/><option name="STRIP_TRAILING_SPACES" value="Whole"/></component></application>`), 0644)
	_ = os.WriteFile(filepath.Join(jbOpt, "encoding.xml"), []byte(`<application><component name="Encoding" default_encoding="UTF-8"/></application>`), 0644)
	_ = os.WriteFile(filepath.Join(jbCfg, "codestyles", "Default.xml"), []byte(`<code_scheme name="Default"><indentOptions><option name="INDENT_SIZE" value="2"/><option name="USE_TAB_CHARACTER" value="false"/></indentOptions></code_scheme>`), 0644)
	_ = os.WriteFile(filepath.Join(jbOpt, "keymap.xml"), []byte(`<application><component name="KeymapManager"><active_keymap name="macOS"/></component></application>`), 0644)
	_ = os.WriteFile(filepath.Join(jbCfg, "keymaps", "Custom.xml"), []byte(`<keymap version="1" name="Custom"><action id="ReformatCode"><keyboard-shortcut first-keystroke="meta alt L"/></action></keymap>`), 0644)
	_ = os.WriteFile(filepath.Join(jbOpt, "terminal.xml"), []byte(`<application><component name="TerminalOptionsProvider"><option name="myShellPath" value="/bin/zsh"/></component></application>`), 0644)
	_ = os.WriteFile(filepath.Join(jbOpt, "proxy.settings.xml"), []byte(`<application><component name="HttpConfigurable"><option name="USE_HTTP_PROXY" value="true"/><option name="PROXY_HOST" value="127.0.0.1"/><option name="PROXY_PORT" value="7890"/></component></application>`), 0644)
	_ = os.WriteFile(filepath.Join(jbOpt, "jdk.table.xml"), []byte(`<application><component name="ProjectJdkTable"><jdk><name value="temurin-21"/><type value="JavaSDK"/><version value="21.0.2"/><homePath value="$USER_HOME$/jdks/jdk-21"/></jdk><jdk><name value="Python 3.12"/><type value="Python SDK"/><version value="3.12"/><homePath value="/usr/bin/python3"/></jdk></component></application>`), 0644)
	_ = os.WriteFile(filepath.Join(jbOpt, "recentProjects.xml"), []byte(`<application><component name="RecentProjectsManager"><option name="additionalInfo"><map><entry key="$USER_HOME$/projects/demo-java"/></map></option></component></application>`), 0644)
	_ = os.WriteFile(filepath.Join(jbOpt, "dataSources.xml"), []byte(`<application><component name="DataSourceManagerImpl"><data-source name="ProdPG"><jdbc-url>jdbc:postgresql://127.0.0.1:5432/orders_db</jdbc-url></data-source></component></application>`), 0644)
	_ = os.WriteFile(filepath.Join(jbCfg, "colors", "NightOwl.icls"), []byte(`<scheme name="NightOwl" parent_scheme="Darcula"><colors><option name="GUTTER_BACKGROUND" value="011627"/></colors><attributes><option name="DEFAULT_KEYWORD"><value><option name="FOREGROUND" value="C792EA"/></value></option></attributes></scheme>`), 0644)
	_ = os.WriteFile(filepath.Join(jbCfg, "templates", "JavaCustom.xml"), []byte(`<templateSet group="Java"><template name="logi" value="logger.info(&quot;$MSG$&quot;);$END$" description="SLF4J Info"><context><option name="JAVA_STATEMENT" value="true"/></context></template></templateSet>`), 0644)
	jbJar := makeZipBytes(t, map[string]string{
		"META-INF/plugin.xml": `<idea-plugin><id>zielu.gittoolbox</id><name>GitToolBox</name><version>500.2.1</version><vendor>Lukasz Zielinski</vendor><description>Inline git blame &amp; status</description></idea-plugin>`,
	})
	_ = os.WriteFile(filepath.Join(jbPlug, "GitToolBox", "lib", "gittoolbox.jar"), jbJar, 0644)

	// ---- Seed realistic local VS Code installation ----
	vsUser := filepath.Join(fakeHome, ".config", "Code", "User")
	vsExt := filepath.Join(fakeHome, ".vscode", "extensions", "dracula.theme-dracula-2.25.0")
	_ = os.MkdirAll(filepath.Join(vsUser, "snippets"), 0755)
	_ = os.MkdirAll(filepath.Join(vsUser, "globalStorage"), 0755)
	_ = os.MkdirAll(filepath.Join(vsExt, "themes"), 0755)
	_ = os.MkdirAll(filepath.Join(vsExt, "snippets"), 0755)

	_ = os.WriteFile(filepath.Join(vsUser, "settings.json"), []byte(`{
		// VS Code user preferences
		"editor.fontFamily": "Cascadia Code",
		"editor.fontSize": 14,
		"editor.tabSize": 2,
		"editor.formatOnSave": true,
		"editor.wordWrap": "on",
		"editor.minimap.enabled": true,
		"http.proxy": "http://127.0.0.1:8888",
		"files.exclude": { "**/dist": true },
		"files.associations": { "*.mycfg": "json" },
		"sqltools.connections": [{ "name": "LocalMySQL", "driver": "MySQL", "server": "127.0.0.1", "port": 3306, "database": "shop", "username": "root" }],
	}`), 0644)
	_ = os.WriteFile(filepath.Join(vsUser, "keybindings.json"), []byte(`[
		// custom VS Code keybinding
		{ "key": "ctrl+alt+b", "command": "workbench.action.tasks.build" },
	]`), 0644)
	_ = os.WriteFile(filepath.Join(vsUser, "snippets", "python.json"), []byte(`{ "Print Debug": { "prefix": "pdbg", "body": ["print('DEBUG:', $1)"] } }`), 0644)
	_ = os.WriteFile(filepath.Join(vsUser, "globalStorage", "storage.json"), []byte(`{"openedPathsList":{"entries":[{"folderUri":"file:///tmp/vscode-demo-repo"}]}}`), 0644)
	_ = os.WriteFile(filepath.Join(vsExt, "package.json"), []byte(`{
		"name": "theme-dracula", "displayName": "Dracula Official", "publisher": "dracula-theme", "version": "2.25.0",
		"description": "Official Dracula Theme",
		"contributes": {
			"themes": [{ "label": "Dracula Official", "uiTheme": "vs-dark", "path": "./themes/dracula.json" }],
			"snippets": [{ "language": "javascript", "path": "./snippets/js.json" }]
		}
	}`), 0644)
	_ = os.WriteFile(filepath.Join(vsExt, "themes", "dracula.json"), []byte(`{"name":"Dracula Official","type":"dark","colors":{"editor.background":"#282A36","editor.foreground":"#F8F8F2"}}`), 0644)
	_ = os.WriteFile(filepath.Join(vsExt, "snippets", "js.json"), []byte(`{"ArrowFn":{"prefix":"afn","body":["const $1 = ($2) => { $0 };"]}}`), 0644)

	// ---- Seed realistic local Eclipse workspace + dropins plugin ----
	ecWS := filepath.Join(fakeHome, "eclipse-workspace")
	ecSettings := filepath.Join(ecWS, ".metadata", ".plugins", "org.eclipse.core.runtime", ".settings")
	ecDropins := filepath.Join(fakeHome, "eclipse", "dropins")
	_ = os.MkdirAll(ecSettings, 0755)
	_ = os.MkdirAll(ecDropins, 0755)
	_ = os.WriteFile(filepath.Join(ecSettings, "org.eclipse.jdt.core.prefs"), []byte("org.eclipse.jdt.core.formatter.tabulation.size=4\norg.eclipse.jdt.core.formatter.tabulation.char=space\n"), 0644)
	_ = os.WriteFile(filepath.Join(ecSettings, "org.eclipse.ui.editors.prefs"), []byte("AbstractTextEditor.Color.Background=20,24,32\nAbstractTextEditor.Color.Foreground=220,224,232\n"), 0644)
	_ = os.WriteFile(filepath.Join(ecSettings, "org.eclipse.ui.ide.prefs"), []byte("RECENT_WORKSPACES=/tmp/ec-proj-1\\n/tmp/ec-proj-2\n"), 0644)
	_ = os.WriteFile(filepath.Join(ecSettings, "org.eclipse.ui.workbench.prefs"), []byte(`org.eclipse.ui.commands=<key commandId="org.eclipse.jdt.ui.edit.text.java.format" sequence="M1+M2+F"/>`+"\n"), 0644)
	_ = os.WriteFile(filepath.Join(ecSettings, "org.eclipse.jdt.ui.prefs"), []byte(`org.eclipse.jdt.ui.text.custom_templates=<templates><template name="ecsys" description="Eclipse Sysout" context="java">System.out.println(${cursor});</template></templates>`+"\n"), 0644)
	ecJar := makeZipBytes(t, map[string]string{
		"META-INF/MANIFEST.MF": "Bundle-SymbolicName: org.eclipse.m2e.core;singleton:=true\nBundle-Name: Eclipse Maven Integration\nBundle-Version: 2.6.0\nBundle-Vendor: Eclipse.org\n",
	})
	_ = os.WriteFile(filepath.Join(ecDropins, "m2e.jar"), ecJar, 0644)

	srv := server.New(ws, token, "")
	h := srv.Handler()

	// 1. Discover ALL 3 local IDEs automatically!
	rr := doReq(t, h, "GET", "/api/migrate/discover", nil, token)
	var disc struct {
		IDEs []struct {
			Family      string `json:"family"`
			Product     string `json:"product"`
			ConfigDir   string `json:"configDir"`
			PluginsDir  string `json:"pluginsDir"`
			PluginCount int    `json:"pluginCount"`
		} `json:"ides"`
	}
	mustDecode(t, rr, &disc)
	foundFam := map[string]int{}
	for i, ide := range disc.IDEs {
		foundFam[ide.Family] = i
	}
	if _, ok := foundFam["jetbrains"]; !ok {
		t.Fatalf("expected auto-discovered JetBrains IDE, got %+v", disc.IDEs)
	}
	if _, ok := foundFam["vscode"]; !ok {
		t.Fatalf("expected auto-discovered VS Code IDE, got %+v", disc.IDEs)
	}
	if _, ok := foundFam["eclipse"]; !ok {
		t.Fatalf("expected auto-discovered Eclipse IDE, got %+v", disc.IDEs)
	}

	// 2. Run 1-Click Migration for IntelliJ IDEA
	jbIDE := disc.IDEs[foundFam["jetbrains"]]
	rr = doReq(t, h, "POST", "/api/migrate/run", map[string]interface{}{
		"family": "jetbrains", "product": jbIDE.Product, "configDir": jbIDE.ConfigDir, "pluginsDir": jbIDE.PluginsDir,
		"importSettings": true, "importPlugins": true, "importThemes": true, "importTemplates": true, "importRecent": true, "importDb": true,
	}, token)
	if rr.Code != 200 {
		t.Fatalf("IntelliJ 1-click migration failed: %d %s", rr.Code, rr.Body.String())
	}
	jbBody := rr.Body.String()
	for _, mustContain := range []string{"Fira Code", "GitToolBox", "native-built-in", "NightOwl", "127.0.0.1:7890", "temurin-21", "ReformatCode", "orders_db"} {
		if !strings.Contains(jbBody, mustContain) {
			t.Fatalf("IntelliJ migration missing %q in response: %s", mustContain, jbBody)
		}
	}

	// 3. Run 1-Click Migration for VS Code
	vsIDE := disc.IDEs[foundFam["vscode"]]
	rr = doReq(t, h, "POST", "/api/migrate/run", map[string]interface{}{
		"family": "vscode", "product": vsIDE.Product, "configDir": vsIDE.ConfigDir, "pluginsDir": vsIDE.PluginsDir,
		"importSettings": true, "importPlugins": true, "importThemes": true, "importTemplates": true, "importRecent": true, "importDb": true,
	}, token)
	if rr.Code != 200 {
		t.Fatalf("VS Code 1-click migration failed: %d %s", rr.Code, rr.Body.String())
	}
	vsBody := rr.Body.String()
	for _, mustContain := range []string{"Cascadia Code", "Dracula Official", "theme-active", "workbench.action.tasks.build", "LocalMySQL", "vscode-demo-repo"} {
		if !strings.Contains(vsBody, mustContain) {
			t.Fatalf("VS Code migration missing %q in response: %s", mustContain, vsBody)
		}
	}

	// 4. Run 1-Click Migration for Eclipse
	ecIDE := disc.IDEs[foundFam["eclipse"]]
	rr = doReq(t, h, "POST", "/api/migrate/run", map[string]interface{}{
		"family": "eclipse", "product": ecIDE.Product, "configDir": ecIDE.ConfigDir, "pluginsDir": ecIDE.PluginsDir,
		"importSettings": true, "importPlugins": true, "importThemes": true, "importTemplates": true, "importRecent": true, "importDb": true,
	}, token)
	if rr.Code != 200 {
		t.Fatalf("Eclipse 1-click migration failed: %d %s", rr.Code, rr.Body.String())
	}
	if !strings.Contains(rr.Body.String(), "Eclipse Maven Integration") || !strings.Contains(rr.Body.String(), "ec-proj-1") {
		t.Fatalf("Eclipse migration incomplete: %s", rr.Body.String())
	}

	// Verify imported Live Templates (logi from IntelliJ + pdbg/afn from VS Code + ecsys from Eclipse) are all live!
	rr = doReq(t, h, "GET", "/api/jetbrains/live-templates", nil, token)
	tplBody := rr.Body.String()
	for _, abbrev := range []string{`"logi"`, `"pdbg"`, `"afn"`, `"ecsys"`} {
		if !strings.Contains(tplBody, abbrev) {
			t.Fatalf("expected migrated template %s in live-templates: %s", abbrev, tplBody)
		}
	}

	// Verify imported DB connections (ProdPG from IntelliJ + LocalMySQL from VS Code) are live!
	rr = doReq(t, h, "GET", "/api/db/connections", nil, token)
	if !strings.Contains(rr.Body.String(), "ProdPG") || !strings.Contains(rr.Body.String(), "LocalMySQL") {
		t.Fatalf("expected migrated DB connections in /api/db/connections: %s", rr.Body.String())
	}

	// 5. Offline IntelliJ settings.zip upload + Marketplace .vsix install + Plugin uninstall
	settingsZip := makeZipBytes(t, map[string]string{
		"IntelliJ IDEA Global Settings": "",
		"options/editor-font.xml":       `<application><component name="DefaultFont"><option name="FONT_FAMILY" value="JetBrains Mono"/><option name="FONT_SIZE" value="16"/></component></application>`,
	})
	rr = uploadPackageFile(t, h, token, "settings.zip", settingsZip)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), `"fontSize":16`) {
		t.Fatalf("settings.zip import failed: %d %s", rr.Code, rr.Body.String())
	}

	vsixBytes := makeZipBytes(t, map[string]string{
		"extension/package.json":    `{"name":"nord-theme","displayName":"Nord Pro","publisher":"arctic","version":"1.2.0","contributes":{"themes":[{"label":"Nord Pro","uiTheme":"vs-dark","path":"./themes/nord.json"}]}}`,
		"extension/themes/nord.json": `{"name":"Nord Pro","type":"dark","colors":{"editor.background":"#2E3440","editor.foreground":"#ECEFF4"}}`,
	})
	mockMarket := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/octet-stream")
		_, _ = w.Write(vsixBytes)
	}))
	defer mockMarket.Close()

	rr = doReq(t, h, "POST", "/api/marketplace/install", map[string]interface{}{
		"id": "arctic.nord-theme", "name": "Nord Pro", "version": "1.2.0", "source": "open-vsx", "downloadUrl": mockMarket.URL + "/nord.vsix",
	}, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "Nord Pro") {
		t.Fatalf("marketplace install failed: %d %s", rr.Code, rr.Body.String())
	}

	// Uninstall plugin cleanly
	rr = doReq(t, h, "DELETE", "/api/jetbrains/plugins?id=vs-arctic-nord-theme", nil, token)
	if rr.Code != 200 || strings.Contains(rr.Body.String(), "vs-arctic-nord-theme") {
		t.Fatalf("plugin uninstall failed: %d %s", rr.Code, rr.Body.String())
	}
}

func TestHumanizedGitWorkflowAndIntelliJNavigation(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	ws := t.TempDir()
	token := "git-nav-token"

	srv := server.New(ws, token, "")
	h := srv.Handler()

	// 1. Real Git Merge Conflict -> Hunk Parsing -> Abort -> Merge -> Resolve -> Complete
	if _, err := exec.LookPath("git"); err == nil {
		runGitDir := func(dir string, args ...string) string {
			t.Helper()
			cmd := exec.Command("git", args...)
			cmd.Dir = dir
			out, err := cmd.CombinedOutput()
			if err != nil {
				t.Fatalf("git %v in %s failed: %v (%s)", args, dir, err, string(out))
			}
			return string(out)
		}
		runGitDir(ws, "init", "-b", "main")
		runGitDir(ws, "config", "user.name", "JetLite Tester")
		runGitDir(ws, "config", "user.email", "tester@jetlite.dev")

		svcFile := filepath.Join(ws, "service.go")
		notesFile := filepath.Join(ws, "notes.txt")
		_ = os.WriteFile(svcFile, []byte("package main\n\nfunc Version() string {\n\treturn \"v1\"\n}\n"), 0644)
		_ = os.WriteFile(notesFile, []byte("line 1\nline 2\nline 3\n"), 0644)
		runGitDir(ws, "add", "-A")
		runGitDir(ws, "commit", "-m", "initial commit")

		// Feature branch diverging on service.go + adding feature file
		runGitDir(ws, "checkout", "-b", "feature/pay")
		_ = os.WriteFile(svcFile, []byte("package main\n\nfunc Version() string {\n\treturn \"v2-pay\"\n}\n"), 0644)
		_ = os.WriteFile(filepath.Join(ws, "pay.go"), []byte("package main\n\nfunc Pay() {}\n"), 0644)
		runGitDir(ws, "add", "-A")
		runGitDir(ws, "commit", "-m", "feat: add payment version")

		// Back to main with conflicting edit on service.go
		runGitDir(ws, "checkout", "main")
		_ = os.WriteFile(svcFile, []byte("package main\n\nfunc Version() string {\n\treturn \"v2-main\"\n}\n"), 0644)
		runGitDir(ws, "add", "-A")
		runGitDir(ws, "commit", "-m", "chore: bump main version")

		// 1a. Compare Branches & Branch File Diff
		rr := doReq(t, h, "GET", "/api/git/compare-branches?target=feature/pay", nil, token)
		var cmp struct {
			CurrentBranch        string        `json:"currentBranch"`
			TargetBranch         string        `json:"targetBranch"`
			CommitsOnlyInTarget  []interface{} `json:"commitsOnlyInTarget"`
			CommitsOnlyInCurrent []interface{} `json:"commitsOnlyInCurrent"`
			ChangedFiles         []struct {
				Path string `json:"path"`
			} `json:"changedFiles"`
		}
		mustDecode(t, rr, &cmp)
		if cmp.CurrentBranch != "main" || len(cmp.CommitsOnlyInTarget) != 1 || len(cmp.CommitsOnlyInCurrent) != 1 || len(cmp.ChangedFiles) < 2 {
			t.Fatalf("compare-branches unexpected result: %+v", cmp)
		}
		rr = doReq(t, h, "GET", "/api/git/branch-file-diff?target=feature/pay&path=service.go", nil, token)
		if rr.Code != 200 || !strings.Contains(rr.Body.String(), "v2-pay") || !strings.Contains(rr.Body.String(), "v2-main") {
			t.Fatalf("branch-file-diff failed: %d %s", rr.Code, rr.Body.String())
		}

		// 1b. Trigger Merge Conflict via /api/git/smart-op
		rr = doReq(t, h, "POST", "/api/git/smart-op", map[string]string{"op": "merge", "target": "feature/pay"}, token)
		var opRes struct {
			OK           bool     `json:"ok"`
			HasConflicts bool     `json:"hasConflicts"`
			PushRejected bool     `json:"pushRejected"`
			ConflictList []string `json:"conflictList"`
		}
		mustDecode(t, rr, &opRes)
		if opRes.OK || !opRes.HasConflicts || len(opRes.ConflictList) != 1 || opRes.ConflictList[0] != "service.go" {
			t.Fatalf("expected structured merge conflict on service.go, got: %+v", opRes)
		}

		// Verify /api/git/status detects MERGE state & conflictCount == 1
		rr = doReq(t, h, "GET", "/api/git/status", nil, token)
		var st struct {
			InProgressState string `json:"inProgressState"`
			ConflictCount   int    `json:"conflictCount"`
			MergeMessage    string `json:"mergeMessage"`
		}
		mustDecode(t, rr, &st)
		if st.InProgressState != "MERGE" || st.ConflictCount != 1 {
			t.Fatalf("expected MERGE in-progress state with 1 conflict, got: %+v", st)
		}

		// Verify /api/git/conflicts parses structured Hunks!
		rr = doReq(t, h, "GET", "/api/git/conflicts?path=service.go", nil, token)
		var conf struct {
			Hunks []struct {
				ID          int      `json:"id"`
				OursLines   []string `json:"oursLines"`
				TheirsLines []string `json:"theirsLines"`
			} `json:"hunks"`
		}
		mustDecode(t, rr, &conf)
		if len(conf.Hunks) != 1 || !strings.Contains(strings.Join(conf.Hunks[0].OursLines, "\n"), "v2-main") || !strings.Contains(strings.Join(conf.Hunks[0].TheirsLines, "\n"), "v2-pay") {
			t.Fatalf("expected 1 structured conflict hunk with ours & theirs lines, got: %+v", conf)
		}

		// 1c. Abort Merge cleanly
		rr = doReq(t, h, "POST", "/api/git/smart-op", map[string]string{"op": "abort-merge"}, token)
		opRes = struct {
			OK           bool     `json:"ok"`
			HasConflicts bool     `json:"hasConflicts"`
			PushRejected bool     `json:"pushRejected"`
			ConflictList []string `json:"conflictList"`
		}{}
		mustDecode(t, rr, &opRes)
		if !opRes.OK {
			t.Fatalf("abort-merge failed: %+v", opRes)
		}
		rr = doReq(t, h, "GET", "/api/git/status", nil, token)
		st = struct {
			InProgressState string `json:"inProgressState"`
			ConflictCount   int    `json:"conflictCount"`
			MergeMessage    string `json:"mergeMessage"`
		}{}
		mustDecode(t, rr, &st)
		if st.InProgressState != "" || st.ConflictCount != 0 {
			t.Fatalf("expected clean state after abort-merge, got: %+v", st)
		}

		// 1d. Merge again, Resolve Conflict, and Complete Merge Commit!
		_ = doReq(t, h, "POST", "/api/git/smart-op", map[string]string{"op": "merge", "target": "feature/pay"}, token)
		rr = doReq(t, h, "POST", "/api/git/resolve-conflict", map[string]string{
			"path":    "service.go",
			"content": "package main\n\nfunc Version() string {\n\treturn \"v2-merged\"\n}\n",
		}, token)
		if rr.Code != 200 {
			t.Fatalf("resolve-conflict failed: %s", rr.Body.String())
		}
		rr = doReq(t, h, "POST", "/api/git/smart-op", map[string]string{"op": "continue-merge"}, token)
		opRes = struct {
			OK           bool     `json:"ok"`
			HasConflicts bool     `json:"hasConflicts"`
			PushRejected bool     `json:"pushRejected"`
			ConflictList []string `json:"conflictList"`
		}{}
		mustDecode(t, rr, &opRes)
		if !opRes.OK {
			t.Fatalf("continue-merge failed: %+v", opRes)
		}
		rr = doReq(t, h, "GET", "/api/git/status", nil, token)
		st = struct {
			InProgressState string `json:"inProgressState"`
			ConflictCount   int    `json:"conflictCount"`
			MergeMessage    string `json:"mergeMessage"`
		}{}
		mustDecode(t, rr, &st)
		if st.InProgressState != "" || st.ConflictCount != 0 {
			t.Fatalf("expected MERGE finished after continue-merge, got: %+v", st)
		}

		// 2. Smart Checkout on Dirty Working Tree (auto-stash -> switch -> clean auto-pop!)
		_ = os.WriteFile(notesFile, []byte("L1\nL2\nL3\nL4\nL5\nL6\nL7\nL8\n"), 0644)
		runGitDir(ws, "add", "notes.txt")
		runGitDir(ws, "commit", "-m", "expand notes for smart checkout")
		runGitDir(ws, "checkout", "-b", "branch-clean")
		_ = os.WriteFile(notesFile, []byte("L1-from-clean-branch\nL2\nL3\nL4\nL5\nL6\nL7\nL8\n"), 0644)
		runGitDir(ws, "add", "notes.txt")
		runGitDir(ws, "commit", "-m", "edit L1 on branch-clean")
		runGitDir(ws, "checkout", "main")
		// Modify L8 locally on main (will block naive checkout, but auto-merges cleanly on Smart Checkout pop!)
		_ = os.WriteFile(notesFile, []byte("L1\nL2\nL3\nL4\nL5\nL6\nL7\nL8-local-edit\n"), 0644)

		rr = doReq(t, h, "POST", "/api/git/smart-checkout", map[string]interface{}{
			"branch": "branch-clean", "smartStash": false,
		}, token)
		var coRes struct {
			OK          bool `json:"ok"`
			DirtyTree   bool `json:"dirtyTree"`
			Stashed     bool `json:"stashed"`
			PopConflict bool `json:"popConflict"`
		}
		mustDecode(t, rr, &coRes)
		if coRes.OK || !coRes.DirtyTree {
			t.Fatalf("expected dirtyTree=true when switching branch with conflicting local edits, got: %+v", coRes)
		}

		rr = doReq(t, h, "POST", "/api/git/smart-checkout", map[string]interface{}{
			"branch": "branch-clean", "smartStash": true,
		}, token)
		coRes = struct {
			OK          bool `json:"ok"`
			DirtyTree   bool `json:"dirtyTree"`
			Stashed     bool `json:"stashed"`
			PopConflict bool `json:"popConflict"`
		}{}
		mustDecode(t, rr, &coRes)
		if !coRes.OK || !coRes.Stashed || coRes.PopConflict {
			t.Fatalf("expected Smart Checkout with smartStash=true to cleanly auto-pop, got: %+v", coRes)
		}
		runGitDir(ws, "reset", "--hard", "HEAD")
		runGitDir(ws, "checkout", "main")

		// 3. Stash File Preview (Tracked + Untracked) & Stash Branch
		_ = os.WriteFile(notesFile, []byte("stashed tracked edit\n"), 0644)
		_ = os.WriteFile(filepath.Join(ws, "untracked_wip.txt"), []byte("brand new untracked content\n"), 0644)
		rr = doReq(t, h, "POST", "/api/git/stash", map[string]string{"op": "save", "message": "WIP preview"}, token)
		if rr.Code != 200 {
			t.Fatalf("stash save failed: %s", rr.Body.String())
		}
		rr = doReq(t, h, "GET", "/api/git/stash-files?ref=stash@%7B0%7D", nil, token)
		if rr.Code != 200 || !strings.Contains(rr.Body.String(), "notes.txt") || !strings.Contains(rr.Body.String(), "untracked_wip.txt") {
			t.Fatalf("stash-files missing tracked/untracked files: %d %s", rr.Code, rr.Body.String())
		}
		rr = doReq(t, h, "GET", "/api/git/stash-diff?ref=stash@%7B0%7D&path=untracked_wip.txt", nil, token)
		if rr.Code != 200 || !strings.Contains(rr.Body.String(), "brand new untracked content") {
			t.Fatalf("stash-diff failed for untracked file: %d %s", rr.Code, rr.Body.String())
		}
		rr = doReq(t, h, "POST", "/api/git/stash", map[string]string{"op": "branch", "ref": "stash@{0}", "message": "from-stash-feat"}, token)
		if rr.Code != 200 {
			t.Fatalf("stash branch failed: %s", rr.Body.String())
		}
		runGitDir(ws, "add", "-A")
		runGitDir(ws, "commit", "-m", "commit stashed branch")
		runGitDir(ws, "checkout", "main")

		// 4. Push Rejected Detection against a Bare Remote Repo
		bareRemote := t.TempDir()
		runGitDir(bareRemote, "init", "--bare", "-b", "main")
		runGitDir(ws, "remote", "add", "origin", bareRemote)
		runGitDir(ws, "push", "-u", "origin", "main")

		// Peer clone pushes a new commit ahead of ws
		peer := t.TempDir()
		runGitDir(peer, "clone", "-b", "main", bareRemote, ".")
		runGitDir(peer, "config", "user.name", "Peer")
		runGitDir(peer, "config", "user.email", "peer@jetlite.dev")
		_ = os.WriteFile(filepath.Join(peer, "remote_only.txt"), []byte("from remote\n"), 0644)
		runGitDir(peer, "add", "-A")
		runGitDir(peer, "commit", "-m", "remote ahead commit")
		runGitDir(peer, "push", "origin", "main")

		// Local ws makes diverging commit and tries smart-op push -> must report pushRejected: true!
		_ = os.WriteFile(filepath.Join(ws, "local_only.txt"), []byte("from local\n"), 0644)
		runGitDir(ws, "add", "-A")
		runGitDir(ws, "commit", "-m", "local diverging commit")
		rr = doReq(t, h, "POST", "/api/git/smart-op", map[string]string{"op": "push"}, token)
		mustDecode(t, rr, &opRes)
		if opRes.OK || !opRes.PushRejected {
			t.Fatalf("expected pushRejected=true when remote is ahead, got: %+v", opRes)
		}
	}

	// 5. Code Navigation Backend: Go Receiver Outline, Cross-Language Implementations, Proximity Definition, Classes Scope & file:line
	javaFile := filepath.Join(ws, "Payment.java")
	_ = os.WriteFile(javaFile, []byte("public interface PaymentGateway {\n    void charge(int cents);\n}\npublic class StripeGateway implements PaymentGateway {\n    private String apiKey;\n    public void charge(int cents) {}\n}\n"), 0644)
	pyFile := filepath.Join(ws, "worker.py")
	_ = os.WriteFile(pyFile, []byte("class BaseWorker:\n    def run(self): pass\n\nclass AsyncWorker(BaseWorker):\n    def run(self): pass\n"), 0644)
	goFile := filepath.Join(ws, "store.go")
	_ = os.WriteFile(goFile, []byte("package main\n\ntype DataStore interface {\n\tSave(id string) error\n}\n\ntype SqlStore struct{}\n\nfunc (s *SqlStore) Save(id string) error {\n\treturn nil\n}\n"), 0644)

	// 5a. Go Receiver Container & Preview in Outline
	rr := doReq(t, h, "GET", "/api/symbols/outline?path="+url.QueryEscape(goFile), nil, token)
	var syms []struct {
		Name      string `json:"name"`
		Kind      string `json:"kind"`
		Container string `json:"container"`
		Preview   string `json:"preview"`
	}
	mustDecode(t, rr, &syms)
	foundSaveMethod := false
	for _, s := range syms {
		if s.Name == "Save" && s.Kind == "method" && s.Container == "SqlStore" && strings.Contains(s.Preview, "func (s *SqlStore) Save") {
			foundSaveMethod = true
		}
	}
	if !foundSaveMethod {
		t.Fatalf("expected Go receiver method Save with container=SqlStore and preview, got: %+v", syms)
	}

	// 5b. Cross-Language Implementations (Java implements, Python subclass, Go structural interface)
	for word, expected := range map[string]string{
		"PaymentGateway": "StripeGateway",
		"BaseWorker":     "AsyncWorker",
		"DataStore":      "SqlStore",
	} {
		rr = doReq(t, h, "GET", "/api/symbols/implementations?word="+url.QueryEscape(word), nil, token)
		if rr.Code != 200 || !strings.Contains(rr.Body.String(), expected) {
			t.Fatalf("expected implementation %q for %q, got %d %s", expected, word, rr.Code, rr.Body.String())
		}
	}

	// 5c. Scoped SearchEverywhere (scope=classes CamelCase + scope=files with file:line)
	rr = doReq(t, h, "GET", "/api/search/everywhere?q=SG&scope=classes", nil, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), "StripeGateway") || strings.Contains(rr.Body.String(), `"kind":"file"`) {
		t.Fatalf("classes scope search failed: %d %s", rr.Code, rr.Body.String())
	}
	rr = doReq(t, h, "GET", "/api/search/everywhere?q="+url.QueryEscape("store.go:9")+"&scope=files", nil, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), `"store.go"`) || !strings.Contains(rr.Body.String(), `"line":9`) {
		t.Fatalf("file:line search failed: %d %s", rr.Code, rr.Body.String())
	}
}

func TestVisualAICodeEditingAndRollback(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	ws := t.TempDir()
	token := "visual-ai-token"

	origMain := "package main\n\nimport \"fmt\"\n\nfunc main() {\n\tfmt.Println(\"hello\")\n}\n"
	mainPath := filepath.Join(ws, "main.go")
	if err := os.WriteFile(mainPath, []byte(origMain), 0644); err != nil {
		t.Fatal(err)
	}

	srv := server.New(ws, token, "")
	h := srv.Handler()

	// 1. Parse multi-file AI output: surgical SEARCH/REPLACE on existing main.go + brand-new pkg/greet.go + ignored bash snippet
	aiOutput := strings.Join([]string{
		"我已完成重构并提取了问候模块：",
		"```go:main.go",
		"<<<<<<< SEARCH",
		"\tfmt.Println(\"hello\")",
		"=======",
		"\tfmt.Println(greetMessage(\"JetLite\"))",
		">>>>>>> REPLACE",
		"```",
		"```go:pkg/greet.go",
		"package main",
		"",
		"func greetMessage(name string) string {",
		"\treturn \"Hello, \" + name",
		"}",
		"```",
		"```bash",
		"go test ./...",
		"```",
	}, "\n")

	rr := doReq(t, h, "POST", "/api/ai/parse-plan", map[string]string{
		"activeRelPath": "main.go",
		"activeContent": origMain,
		"aiOutput":      aiOutput,
	}, token)
	var plan struct {
		TotalAdditions int `json:"totalAdditions"`
		TotalDeletions int `json:"totalDeletions"`
		NewFiles       int `json:"newFiles"`
		ModifiedFiles  int `json:"modifiedFiles"`
		Changes        []struct {
			Path      string `json:"path"`
			Action    string `json:"action"`
			Proposed  string `json:"proposed"`
			Additions int    `json:"additions"`
			Deletions int    `json:"deletions"`
			Hunks     []struct {
				ID           int      `json:"id"`
				RemovedLines []string `json:"removedLines"`
				AddedLines   []string `json:"addedLines"`
			} `json:"hunks"`
		} `json:"changes"`
	}
	mustDecode(t, rr, &plan)
	if len(plan.Changes) != 2 || plan.ModifiedFiles != 1 || plan.NewFiles != 1 || plan.TotalAdditions < 5 || plan.TotalDeletions != 1 {
		t.Fatalf("unexpected parsed visual edit plan: %+v", plan)
	}
	if plan.Changes[0].Path != "main.go" || plan.Changes[0].Action != "modify" || !strings.Contains(plan.Changes[0].Proposed, `greetMessage("JetLite")`) || len(plan.Changes[0].Hunks) != 1 {
		t.Fatalf("unexpected main.go surgical patch change: %+v", plan.Changes[0])
	}
	if plan.Changes[1].Path != "pkg/greet.go" || plan.Changes[1].Action != "create" || len(plan.Changes[1].Hunks) != 1 {
		t.Fatalf("unexpected pkg/greet.go create change: %+v", plan.Changes[1])
	}

	// 2. Apply Visual Plan Atomically -> writes modified file + creates new directory & file + saves Checkpoint
	rr = doReq(t, h, "POST", "/api/ai/apply-plan", map[string]interface{}{
		"summary": "Extract greetMessage helper",
		"changes": []map[string]string{
			{"path": plan.Changes[0].Path, "content": plan.Changes[0].Proposed},
			{"path": plan.Changes[1].Path, "content": plan.Changes[1].Proposed},
		},
	}, token)
	var applyRes struct {
		OK            bool     `json:"ok"`
		CheckpointID  string   `json:"checkpointId"`
		AppliedPaths  []string `json:"appliedPaths"`
		CreatedPaths  []string `json:"createdPaths"`
		ModifiedPaths []string `json:"modifiedPaths"`
	}
	mustDecode(t, rr, &applyRes)
	if !applyRes.OK || applyRes.CheckpointID == "" || len(applyRes.CreatedPaths) != 1 || len(applyRes.ModifiedPaths) != 1 {
		t.Fatalf("apply-plan unexpected result: %+v", applyRes)
	}
	gotMain, _ := os.ReadFile(mainPath)
	gotHelper, err := os.ReadFile(filepath.Join(ws, "pkg", "greet.go"))
	if err != nil || !strings.Contains(string(gotMain), `greetMessage("JetLite")`) || !strings.Contains(string(gotHelper), "func greetMessage") {
		t.Fatalf("files not written as expected: main=%q helper=%q err=%v", string(gotMain), string(gotHelper), err)
	}

	// 3. List Checkpoints -> must contain the new checkpoint
	rr = doReq(t, h, "GET", "/api/ai/checkpoints", nil, token)
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), applyRes.CheckpointID) {
		t.Fatalf("expected checkpoint %s in /api/ai/checkpoints, got: %s", applyRes.CheckpointID, rr.Body.String())
	}

	// 4. 1-Click Rollback -> restores original main.go AND deletes newly created pkg/greet.go!
	rr = doReq(t, h, "POST", "/api/ai/rollback", map[string]string{"checkpointId": applyRes.CheckpointID}, token)
	var rbRes struct {
		OK            bool     `json:"ok"`
		RestoredPaths []string `json:"restoredPaths"`
		RemovedPaths  []string `json:"removedPaths"`
	}
	mustDecode(t, rr, &rbRes)
	if !rbRes.OK || len(rbRes.RestoredPaths) != 1 || len(rbRes.RemovedPaths) != 1 {
		t.Fatalf("rollback unexpected result: %+v", rbRes)
	}
	restoredMain, _ := os.ReadFile(mainPath)
	if string(restoredMain) != origMain {
		t.Fatalf("main.go not restored to exact original: got %q", string(restoredMain))
	}
	if _, err := os.Stat(filepath.Join(ws, "pkg", "greet.go")); !os.IsNotExist(err) {
		t.Fatalf("expected newly created pkg/greet.go to be removed on rollback, err=%v", err)
	}

	// 5. Verify inline-edit and visual-edit prompt actions stream cleanly through HTTP provider
	var capturedPrompt string
	mockLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []map[string]string `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		if len(body.Messages) > 0 {
			capturedPrompt = body.Messages[len(body.Messages)-1]["content"]
		}
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte("data: {\"choices\":[{\"delta\":{\"content\":\"```go:main.go\\npackage main\\n```\"}}]}\n\n"))
		_, _ = w.Write([]byte("data: [DONE]\n\n"))
	}))
	defer mockLLM.Close()

	_ = doReq(t, h, "POST", "/api/ai/providers", map[string]interface{}{
		"id": "deepseek", "mode": "http", "baseUrl": mockLLM.URL, "apiKey": "sk-visual", "model": "deepseek-chat",
	}, token)
	rr = doReq(t, h, "POST", "/api/ai/stream", map[string]interface{}{
		"providerId": "deepseek", "action": "visual-edit", "prompt": "refactor main",
	}, token)
	if rr.Code != 200 || !strings.Contains(capturedPrompt, "IMPORTANT OUTPUT FORMAT") || !strings.Contains(rr.Body.String(), "go:main.go") {
		t.Fatalf("visual-edit stream failed: code=%d prompt=%q body=%s", rr.Code, capturedPrompt, rr.Body.String())
	}
}






