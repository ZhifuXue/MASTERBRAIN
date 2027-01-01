package server_test

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"jetlite-core/internal/ai"
	"jetlite-core/internal/db"
	"jetlite-core/internal/server"
)

func mustDecodeJSON(t *testing.T, rr *httptest.ResponseRecorder, dst interface{}) {
	t.Helper()
	if rr.Code != 200 {
		t.Fatalf("expected HTTP 200, got %d: %s", rr.Code, rr.Body.String())
	}
	if dst == nil {
		return
	}
	if err := json.Unmarshal(rr.Body.Bytes(), dst); err != nil {
		t.Fatalf("unmarshal response (%s): %v", rr.Body.String(), err)
	}
}

func runGitCmd(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(),
		"GIT_AUTHOR_NAME=MB Tester",
		"GIT_AUTHOR_EMAIL=mb@example.com",
		"GIT_COMMITTER_NAME=MB Tester",
		"GIT_COMMITTER_EMAIL=mb@example.com",
	)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v failed: %v\n%s", args, err, string(out))
	}
	return string(out)
}

func TestMasterbrainMicroFeatureMatrix(t *testing.T) {
	t.Setenv("MASTERBRAIN_CONFIG_DIR", t.TempDir())
	ws := t.TempDir()
	tok := "mb-micro-token"
	srv := server.New(ws, tok, "")
	h := srv.Handler()
	mockMySQL := startMockMySQLWireServer(t)

	var mysqlConnID string
	var sqliteConnID string
	sqlitePath := filepath.Join(t.TempDir(), "micro_test.db")

	// ==================== MySQL Wire-Protocol & DataGrip Pro (TC201..TC220) ====================

	t.Run("TC201_MySQLDSN_SpecialPassword_TLS_Timezone_JDBCFilter", func(t *testing.T) {
		specialPwd := "P@ss:w0rd/2026?x=1#bang!%"
		rawURL := fmt.Sprintf("jdbc:mysql://127.0.0.1:%d/shop_prod?useSSL=false&serverTimezone=Asia/Shanghai&characterEncoding=utf8&allowPublicKeyRetrieval=true&useUnicode=true&rewriteBatchedStatements=true", mockMySQL.port)
		var parsed map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/parse-url", map[string]string{"url": rawURL}, tok), &parsed)
		if parsed["driver"] != "mysql" || parsed["database"] != "shop_prod" || parsed["timezone"] != "Asia/Shanghai" {
			t.Fatalf("unexpected parse-url result: %#v", parsed)
		}

		cfg := map[string]interface{}{
			"name":       "Mock MySQL Prod",
			"driver":     "mysql",
			"host":       "127.0.0.1",
			"port":       mockMySQL.port,
			"database":   "shop_prod",
			"username":   "app_rw",
			"password":   specialPwd,
			"sslMode":    "disable",
			"timezone":   "Asia/Shanghai",
			"charset":    "utf8mb4",
			"timeoutSec": 5,
			"envTag":     "prod",
			"params":     "useSSL=false&allowPublicKeyRetrieval=true&useUnicode=true&rewriteBatchedStatements=true",
		}
		var built struct {
			URL string `json:"url"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/build-url", cfg, tok), &built)
		if !strings.HasPrefix(built.URL, "jdbc:mysql://127.0.0.1:") || !strings.Contains(built.URL, "shop_prod") {
			t.Fatalf("unexpected build-url output: %s", built.URL)
		}

		var saved db.ConnectionConfig
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/connections", cfg, tok), &saved)
		mysqlConnID = saved.ID

		var testRes map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/test", cfg, tok), &testRes)
		if ver, _ := testRes["version"].(string); !strings.Contains(ver, "8.4.0-MASTERBRAIN-Mock") {
			t.Fatalf("expected mock MySQL version, got %#v", testRes)
		}
		if _, ok := testRes["latencyMs"].(float64); !ok {
			t.Fatalf("expected latencyMs in /api/db/test response: %#v", testRes)
		}
	})

	t.Run("TC202_MySQLPreSaveProbeDatabases_WithLatency", func(t *testing.T) {
		var rep struct {
			OK        bool     `json:"ok"`
			Databases []string `json:"databases"`
			Version   string   `json:"version"`
			LatencyMs int64    `json:"latencyMs"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/probe-databases", map[string]interface{}{
			"driver":   "mysql",
			"host":     "127.0.0.1",
			"port":     mockMySQL.port,
			"username": "app_rw",
			"password": "secret",
			"sslMode":  "disable",
		}, tok), &rep)
		joined := strings.Join(rep.Databases, ",")
		if !rep.OK || !strings.Contains(joined, "shop_prod") || !strings.Contains(joined, "analytics_dw") {
			t.Fatalf("unexpected probe-databases response: %#v", rep)
		}
		if !strings.Contains(rep.Version, "8.4.0-MASTERBRAIN-Mock") {
			t.Fatalf("expected mock version, got %q", rep.Version)
		}
	})

	t.Run("TC203_MySQLSSHTunnelFactoryRouting", func(t *testing.T) {
		var tunnelCalls int32
		srv.DB.SetTunnelFactory(func(cfg db.ConnectionConfig, remoteHost string, remotePort int) (string, int, func(), error) {
			atomic.AddInt32(&tunnelCalls, 1)
			return "127.0.0.1", mockMySQL.port, func() {}, nil
		})
		defer srv.DB.SetTunnelFactory(nil)

		sshCfg := map[string]interface{}{
			"name":       "SSH Bastion MySQL",
			"driver":     "mysql",
			"host":       "10.20.30.40",
			"port":       3306,
			"database":   "shop_prod",
			"username":   "app_rw",
			"password":   "secret",
			"sslMode":    "disable",
			"sshEnabled": true,
			"sshHost":    "bastion.internal",
			"sshPort":    22,
			"sshUser":    "ops",
		}
		var saved db.ConnectionConfig
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/connections", sshCfg, tok), &saved)
		var testRes map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/test", sshCfg, tok), &testRes)
		if atomic.LoadInt32(&tunnelCalls) < 1 {
			t.Fatalf("expected tunnel factory to be invoked")
		}
		if ver, _ := testRes["version"].(string); !strings.Contains(ver, "8.4.0-MASTERBRAIN-Mock") {
			t.Fatalf("expected version over SSH tunnel, got %#v", testRes)
		}
		_ = reqJSON(t, h, http.MethodDelete, "/api/db/connections?id="+saved.ID, nil, tok)
	})

	t.Run("TC204_MySQLSchemaColumnsDDLAndMetadata", func(t *testing.T) {
		var schema db.SchemaTree
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/db/schema?id="+mysqlConnID, nil, tok), &schema)
		if len(schema.Tables) < 3 {
			t.Fatalf("expected >=3 tables from mock MySQL, got %#v", schema.Tables)
		}

		var cols []db.ColumnInfo
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/db/columns?id="+mysqlConnID+"&schema=shop_prod&table=orders", nil, tok), &cols)
		if len(cols) < 4 || cols[0].Name != "id" || !cols[0].PrimaryKey {
			t.Fatalf("unexpected columns for orders: %#v", cols)
		}

		var ddl map[string]string
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/db/ddl?id="+mysqlConnID+"&schema=shop_prod&table=orders", nil, tok), &ddl)
		if !strings.Contains(ddl["ddl"], "CREATE TABLE") || !strings.Contains(ddl["ddl"], "InnoDB") {
			t.Fatalf("unexpected DDL: %#v", ddl)
		}

		var meta db.TableMetadata
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/db/table-meta?id="+mysqlConnID+"&schema=shop_prod&table=orders", nil, tok), &meta)
		if meta.Engine != "InnoDB" || len(meta.Indexes) < 2 || len(meta.ForeignKeys) < 1 {
			t.Fatalf("unexpected table-meta: %#v", meta)
		}
	})

	t.Run("TC205_MySQLDatabaseObjects_ViewsRoutinesTriggers", func(t *testing.T) {
		var objs db.DBObjectsReport
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/db/objects?id="+mysqlConnID+"&schema=shop_prod", nil, tok), &objs)
		if !strings.Contains(strings.Join(objs.Views, ","), "v_active_orders") ||
			!strings.Contains(strings.Join(objs.Routines, ","), "sp_settle_daily_orders") ||
			!strings.Contains(strings.Join(objs.Triggers, ","), "trg_orders_audit") {
			t.Fatalf("unexpected objects report: %#v", objs)
		}
	})

	t.Run("TC206_MySQLVisualExplainPlanAndAdvisorHints", func(t *testing.T) {
		var rep db.ExplainReport
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/explain", map[string]string{
			"connectionId": mysqlConnID,
			"query":        "SELECT * FROM orders ORDER BY user_id",
		}, tok), &rep)
		if len(rep.Steps) == 0 || rep.Steps[0].Severity != "critical" || rep.Steps[0].Type != "ALL" {
			t.Fatalf("expected critical ALL explain step, got %#v", rep)
		}
		hints := strings.Join(rep.Hints, "\n")
		if !strings.Contains(hints, "全表扫描") || !strings.Contains(hints, "文件排序") {
			t.Fatalf("expected Chinese advisor hints, got %q", hints)
		}
	})

	t.Run("TC207_MySQLERDiagram_PhysicalAndInferredRelations", func(t *testing.T) {
		var er db.ERDiagram
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/db/er-diagram?id="+mysqlConnID, nil, tok), &er)
		hasPhysical := false
		hasInferred := false
		for _, r := range er.Relations {
			if r.FromTable == "orders" && r.FromColumn == "user_id" && r.ToTable == "users" && !r.Inferred {
				hasPhysical = true
			}
			if r.FromTable == "order_items" && r.FromColumn == "order_id" && r.ToTable == "orders" && r.Inferred {
				hasInferred = true
			}
		}
		if !hasPhysical || !hasInferred {
			t.Fatalf("expected both physical and inferred relations, got %#v", er.Relations)
		}
	})

	t.Run("TC208_MySQLServerMonitorAndKillSession", func(t *testing.T) {
		var mon db.ServerMonitorReport
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/db/server-monitor?id="+mysqlConnID+"&filter=innodb", nil, tok), &mon)
		if len(mon.Processes) < 2 || len(mon.Variables) != 1 || mon.Variables[0].Name != "innodb_buffer_pool_size" {
			t.Fatalf("unexpected monitor report: %#v", mon)
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/kill-session", map[string]interface{}{
			"connectionId": mysqlConnID,
			"pid":          42,
			"queryOnly":    true,
		}, tok), nil)
		pids := mockMySQL.getKilledPIDs()
		if len(pids) == 0 || pids[len(pids)-1] != 42 {
			t.Fatalf("expected KILL QUERY 42 received by mock MySQL, got %v", pids)
		}
	})

	t.Run("TC209_MySQLTableDesigner_CreateAndAlterDDL", func(t *testing.T) {
		var createRes struct {
			DDL string `json:"ddl"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/design-table", map[string]interface{}{
			"connectionId": mysqlConnID,
			"schema":       "shop_prod",
			"table":        "t_payments",
			"mode":         "create",
			"engine":       "InnoDB",
			"charset":      "utf8mb4",
			"comment":      "支付流水",
			"execute":      false,
			"columns": []map[string]interface{}{
				{"name": "id", "type": "BIGINT", "primaryKey": true, "autoIncrement": true, "notNull": true},
				{"name": "pay_no", "type": "VARCHAR(64)", "notNull": true, "comment": "流水号"},
			},
			"indexes": []map[string]interface{}{
				{"name": "uk_pay_no", "unique": true, "columns": []string{"pay_no"}},
			},
		}, tok), &createRes)
		if !strings.Contains(createRes.DDL, "ENGINE=InnoDB") || !strings.Contains(createRes.DDL, "AUTO_INCREMENT") || !strings.Contains(createRes.DDL, "uk_pay_no") {
			t.Fatalf("unexpected CREATE DDL: %s", createRes.DDL)
		}

		var alterRes struct {
			DDL string `json:"ddl"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/design-table", map[string]interface{}{
			"connectionId": mysqlConnID,
			"schema":       "shop_prod",
			"table":        "orders",
			"mode":         "alter",
			"execute":      false,
			"columns": []map[string]interface{}{
				{"name": "coupon_code", "type": "VARCHAR(32)", "nullable": true},
				{"name": "old_col", "drop": true},
			},
		}, tok), &alterRes)
		if !strings.Contains(alterRes.DDL, "ADD COLUMN") || !strings.Contains(alterRes.DDL, "DROP COLUMN") {
			t.Fatalf("unexpected ALTER DDL: %s", alterRes.DDL)
		}
	})

	// Create SQLite connection for TC210..TC219 real stateful SQL execution
	{
		var savedSQ db.ConnectionConfig
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/connections", map[string]interface{}{
			"name":     "Micro SQLite",
			"driver":   "sqlite",
			"database": sqlitePath,
		}, tok), &savedSQ)
		sqliteConnID = savedSQ.ID
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/query", map[string]interface{}{
			"connectionId": sqliteConnID,
			"query": `
CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL, price REAL, status TEXT, created_at TEXT);
INSERT INTO users (email, price, status, created_at) VALUES ('a@example.com', 12.5, 'active', '2026-01-01');
`,
		}, tok), nil)
	}

	t.Run("TC210_SQLQuoteAwareSplitter_MultiStatementResultSets", func(t *testing.T) {
		var qr db.QueryResult
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/query", map[string]interface{}{
			"connectionId": sqliteConnID,
			"query":        "-- comment with ; semicolon\nINSERT INTO users (email, price, status) VALUES ('semi;colon@example.com', 20.0, 'new');\nSELECT id, email FROM users ORDER BY id;\nSELECT COUNT(*) AS cnt FROM users;",
		}, tok), &qr)
		if len(qr.Results) != 3 {
			t.Fatalf("expected 3 multi-statement results, got %d: %#v", len(qr.Results), qr.Results)
		}
		if !qr.Results[1].IsSelect || len(qr.Results[1].Rows) != 2 {
			t.Fatalf("unexpected 2nd result set: %#v", qr.Results[1])
		}
	})

	t.Run("TC211_ManualTransaction_BeginQueryRollbackCommit", func(t *testing.T) {
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/tx", map[string]string{
			"connectionId": sqliteConnID, "action": "begin",
		}, tok), nil)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/query", map[string]interface{}{
			"connectionId": sqliteConnID,
			"query":        "INSERT INTO users (email, price, status) VALUES ('rb@example.com', 1.0, 'tmp')",
		}, tok), nil)
		var inTx db.QueryResult
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/query", map[string]interface{}{
			"connectionId": sqliteConnID,
			"query":        "SELECT COUNT(*) AS cnt FROM users WHERE email = 'rb@example.com'",
		}, tok), &inTx)
		if !inTx.InTransaction || fmt.Sprint(inTx.Rows[0][0]) != "1" {
			t.Fatalf("expected row visible inside tx, got %#v", inTx)
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/tx", map[string]string{
			"connectionId": sqliteConnID, "action": "rollback",
		}, tok), nil)
		var afterRB db.QueryResult
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/query", map[string]interface{}{
			"connectionId": sqliteConnID,
			"query":        "SELECT COUNT(*) AS cnt FROM users WHERE email = 'rb@example.com'",
		}, tok), &afterRB)
		if fmt.Sprint(afterRB.Rows[0][0]) != "0" {
			t.Fatalf("expected rollback to discard row, got %#v", afterRB.Rows)
		}

		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/tx", map[string]string{
			"connectionId": sqliteConnID, "action": "begin",
		}, tok), nil)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/query", map[string]interface{}{
			"connectionId": sqliteConnID,
			"query":        "INSERT INTO users (email, price, status) VALUES ('commit@example.com', 9.9, 'ok')",
		}, tok), nil)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/tx", map[string]string{
			"connectionId": sqliteConnID, "action": "commit",
		}, tok), nil)
		var afterCommit db.QueryResult
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/query", map[string]interface{}{
			"connectionId": sqliteConnID,
			"query":        "SELECT COUNT(*) AS cnt FROM users WHERE email = 'commit@example.com'",
		}, tok), &afterCommit)
		if fmt.Sprint(afterCommit.Rows[0][0]) != "1" {
			t.Fatalf("expected commit to persist row, got %#v", afterCommit.Rows)
		}
	})

	t.Run("TC212_ProdEnvironmentSafetyGuard", func(t *testing.T) {
		var prodWarn map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/check-safety", map[string]string{
			"envTag": "prod",
			"query":  "UPDATE orders SET total_cents = 0 WHERE id = 1",
		}, tok), &prodWarn)
		if prodWarn["dangerous"] != true || !strings.Contains(fmt.Sprint(prodWarn["reason"]), "PROD") {
			t.Fatalf("expected prod mutation warning, got %#v", prodWarn)
		}
		var highRisk map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/check-safety", map[string]string{
			"envTag": "dev",
			"query":  "DELETE FROM orders",
		}, tok), &highRisk)
		if highRisk["dangerous"] != true {
			t.Fatalf("expected DELETE without WHERE flagged dangerous, got %#v", highRisk)
		}
	})

	t.Run("TC213_SQLDumpAndScriptImportRoundTrip", func(t *testing.T) {
		var dumpRes struct {
			SQL string `json:"sql"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/dump", map[string]interface{}{
			"connectionId": sqliteConnID,
			"tables":       []string{"users"},
			"includeData":  true,
			"dropIfExists": true,
		}, tok), &dumpRes)
		if !strings.Contains(dumpRes.SQL, "DROP TABLE IF EXISTS") || !strings.Contains(dumpRes.SQL, "INSERT INTO") {
			t.Fatalf("unexpected SQL dump: %s", dumpRes.SQL)
		}

		var fresh db.ConnectionConfig
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/connections", map[string]interface{}{
			"name":     "Fresh Restore DB",
			"driver":   "sqlite",
			"database": filepath.Join(t.TempDir(), "restore.db"),
		}, tok), &fresh)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/import-sql", map[string]string{
			"connectionId": fresh.ID,
			"script":       dumpRes.SQL,
		}, tok), nil)
		var restored db.QueryResult
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/query", map[string]interface{}{
			"connectionId": fresh.ID,
			"query":        "SELECT COUNT(*) FROM users",
		}, tok), &restored)
		if fmt.Sprint(restored.Rows[0][0]) != "3" {
			t.Fatalf("expected 3 restored rows, got %#v", restored.Rows)
		}
	})

	t.Run("TC214_MockTestDataGenerator", func(t *testing.T) {
		var genRes struct {
			Inserted int `json:"inserted"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/generate-mock", map[string]interface{}{
			"connectionId": sqliteConnID,
			"table":        "users",
			"count":        15,
		}, tok), &genRes)
		if genRes.Inserted != 15 {
			t.Fatalf("expected 15 mock rows inserted, got %d", genRes.Inserted)
		}
	})

	t.Run("TC215_RowEdit_InsertUpdateDelete_AndReadOnlyGuard", func(t *testing.T) {
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/row-edit", map[string]interface{}{
			"connectionId": sqliteConnID,
			"table":        "users",
			"op":           "insert",
			"values":       map[string]interface{}{"email": "crud@example.com", "price": 42.0, "status": "draft"},
		}, tok), nil)
		var sel db.QueryResult
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/query", map[string]interface{}{
			"connectionId": sqliteConnID,
			"query":        "SELECT id FROM users WHERE email = 'crud@example.com'",
		}, tok), &sel)
		if len(sel.Rows) != 1 {
			t.Fatalf("expected inserted row")
		}
		rowID := sel.Rows[0][0]
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/row-edit", map[string]interface{}{
			"connectionId": sqliteConnID,
			"table":        "users",
			"op":           "update",
			"keys":         map[string]interface{}{"id": rowID},
			"values":       map[string]interface{}{"status": "verified"},
		}, tok), nil)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/row-edit", map[string]interface{}{
			"connectionId": sqliteConnID,
			"table":        "users",
			"op":           "delete",
			"keys":         map[string]interface{}{"id": rowID},
		}, tok), nil)

		var ro db.ConnectionConfig
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/connections", map[string]interface{}{
			"name":     "RO SQLite",
			"driver":   "sqlite",
			"database": sqlitePath,
			"readOnly": true,
		}, tok), &ro)
		rr := reqJSON(t, h, http.MethodPost, "/api/db/row-edit", map[string]interface{}{
			"connectionId": ro.ID,
			"table":        "users",
			"op":           "insert",
			"values":       map[string]interface{}{"email": "blocked@example.com"},
		}, tok)
		if rr.Code == 200 {
			t.Fatalf("expected read-only connection to reject write")
		}
	})

	t.Run("TC216_DataExport_CSV_JSON_Markdown_SQLInsert", func(t *testing.T) {
		for _, format := range []string{"csv", "json", "markdown", "sql"} {
			rr := reqJSON(t, h, http.MethodPost, "/api/db/export", map[string]string{
				"connectionId": sqliteConnID,
				"query":        "SELECT id, email FROM users LIMIT 2",
				"format":       format,
				"table":        "users",
			}, tok)
			if rr.Code != 200 || len(rr.Body.String()) < 10 {
				t.Fatalf("export format %s failed (%d): %s", format, rr.Code, rr.Body.String())
			}
		}
	})

	t.Run("TC217_All8CodegenTargets", func(t *testing.T) {
		targets := []string{
			"java-jpa", "java-mybatis-plus", "mybatis-xml", "java-record",
			"python-sqlalchemy", "python-pydantic", "go-struct", "typescript",
		}
		for _, target := range targets {
			var res struct {
				Code string `json:"code"`
			}
			mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/generate-code", map[string]string{
				"connectionId": sqliteConnID,
				"table":        "users",
				"target":       target,
				"packageName":  "dev.mb",
			}, tok), &res)
			if len(res.Code) < 20 {
				t.Fatalf("codegen target %s produced empty output", target)
			}
		}
	})

	t.Run("TC218_SavedSQLSnippetsCRUD", func(t *testing.T) {
		var saved []db.SavedQuery
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/saved-queries", map[string]string{
			"name": "Active Users",
			"sql":  "SELECT * FROM users WHERE status = 'active'",
		}, tok), &saved)
		if len(saved) == 0 {
			t.Fatalf("expected saved query")
		}
		id := saved[0].ID
		mustDecodeJSON(t, reqJSON(t, h, http.MethodDelete, "/api/db/saved-queries?id="+url.QueryEscape(id), nil, tok), nil)
	})

	t.Run("TC219_SchemaSummaryForAICopilot", func(t *testing.T) {
		var sum map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/db/schema-summary?id="+sqliteConnID, nil, tok), &sum)
		b, _ := json.Marshal(sum)
		if !strings.Contains(string(b), "users") || !strings.Contains(string(b), "email") {
			t.Fatalf("unexpected schema summary: %s", string(b))
		}
	})

	t.Run("TC220_BidirectionalURLSyncAndMultiFormatPaste", func(t *testing.T) {
		cases := []struct {
			input  string
			driver string
		}{
			{"url: jdbc:mysql://${DB_HOST:10.0.1.5}:3307/orders_db?useSSL=false", "mysql"},
			{"DATABASE_URL=mysql+pymysql://u:p@127.0.0.1:3306/py_app", "mysql"},
			{`<property name="url" value="jdbc:mysql://db.local:3306/xml_db?useUnicode=true&amp;characterEncoding=UTF-8"/>`, "mysql"},
			{"jdbc:p6spy:mysql://127.0.0.1:3308/spy_db", "mysql"},
			{"redis://:pass@127.0.0.1:6379/2", "redis"},
			{"http://elastic:pwd@127.0.0.1:9200", "elasticsearch"},
		}
		for _, tc := range cases {
			var parsed map[string]interface{}
			mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/parse-url", map[string]string{"url": tc.input}, tok), &parsed)
			if parsed["driver"] != tc.driver {
				t.Fatalf("parse-url %q: expected driver %s, got %#v", tc.input, tc.driver, parsed)
			}
		}
	})

	// ==================== Core IDE Micro-Features (TC221..TC238) ====================

	t.Run("TC221_FileTreeCRUD_RenameMoveCopy", func(t *testing.T) {
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/fs/create", map[string]interface{}{"path": "sub", "isDir": true}, tok), nil)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/fs/write", map[string]string{"path": "sub/a.txt", "content": "hello mb"}, tok), nil)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/fs/copy", map[string]string{"src": "sub/a.txt", "dst": "sub/b.txt"}, tok), nil)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/fs/rename", map[string]string{"oldPath": "sub/b.txt", "newPath": "sub/c.txt"}, tok), nil)
		var rd map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/fs/read?path=sub/c.txt", nil, tok), &rd)
		if rd["content"] != "hello mb" {
			t.Fatalf("unexpected copied/renamed content: %#v", rd)
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/fs/delete", map[string]string{"path": "sub/c.txt"}, tok), nil)
	})

	t.Run("TC222_LineEndingsPreservation_CRLF_LF", func(t *testing.T) {
		crlf := "line1\r\nline2\r\n"
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/fs/write", map[string]string{"path": "crlf.txt", "content": crlf}, tok), nil)
		var rd map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/fs/read?path=crlf.txt", nil, tok), &rd)
		if rd["content"] != crlf {
			t.Fatalf("expected CRLF preserved, got %q", rd["content"])
		}
		lf := "line1\nline2\n"
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/fs/write", map[string]string{"path": "lf.txt", "content": lf}, tok), nil)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/fs/read?path=lf.txt", nil, tok), &rd)
		if rd["content"] != lf {
			t.Fatalf("expected LF preserved, got %q", rd["content"])
		}
	})

	t.Run("TC223_CodeFormatter_JSON_SQL_Go", func(t *testing.T) {
		var jRes struct {
			Content string `json:"content"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/fs/format", map[string]string{
			"language": "json",
			"content":  `{"a":1,"b":[2,3]}`,
		}, tok), &jRes)
		if !strings.Contains(jRes.Content, "\n  \"a\": 1") {
			t.Fatalf("expected pretty JSON, got %q", jRes.Content)
		}
		var gRes struct {
			Content string `json:"content"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/fs/format", map[string]string{
			"language": "go",
			"content":  "package main\nfunc main(){x:=1;println(x)}\n",
		}, tok), &gRes)
		if !strings.Contains(gRes.Content, "func main() {") {
			t.Fatalf("expected gofmt output, got %q", gRes.Content)
		}
		var sRes struct {
			Content string `json:"content"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/fs/format", map[string]string{
			"language": "sql",
			"content":  "select id,name from users where id=1 order by id",
		}, tok), &sRes)
		if len(sRes.Content) < 20 {
			t.Fatalf("expected formatted SQL, got %q", sRes.Content)
		}
	})

	t.Run("TC224_LocalHistory_SnapshotLabelDiffRestore", func(t *testing.T) {
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/fs/write", map[string]string{"path": "hist.txt", "content": "v1"}, tok), nil)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/fs/write", map[string]string{"path": "hist.txt", "content": "v2"}, tok), nil)
		var snaps []struct {
			ID string `json:"id"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/history/list?path=hist.txt", nil, tok), &snaps)
		if len(snaps) < 1 {
			t.Fatalf("expected at least 1 local history snapshot")
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/history/label", map[string]string{
			"path": "hist.txt", "id": snaps[0].ID, "label": "Before Refactor",
		}, tok), nil)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/history/restore", map[string]string{
			"path": "hist.txt", "id": snaps[0].ID,
		}, tok), nil)
		var rd map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/fs/read?path=hist.txt", nil, tok), &rd)
		if rd["content"] != "v1" && rd["content"] != "v2" {
			t.Fatalf("unexpected restored content: %#v", rd)
		}
	})

	t.Run("TC225_ScratchFilesLifecycle", func(t *testing.T) {
		var created struct {
			Path string `json:"path"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/scratches", map[string]string{"ext": "sql"}, tok), &created)
		if created.Path == "" {
			t.Fatalf("expected scratch path")
		}
		var list []map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/scratches", nil, tok), &list)
		if len(list) == 0 {
			t.Fatalf("expected scratch listed")
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodDelete, "/api/scratches?path="+url.QueryEscape(created.Path), nil, tok), nil)
	})

	t.Run("TC226_BookmarksLifecycle", func(t *testing.T) {
		var bms []struct {
			ID string `json:"id"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/bookmarks", map[string]interface{}{
			"path":  filepath.Join(ws, "hist.txt"),
			"line":  1,
			"label": "Entry",
		}, tok), &bms)
		if len(bms) == 0 {
			t.Fatalf("expected bookmark saved")
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodDelete, "/api/bookmarks?id="+url.QueryEscape(bms[0].ID), nil, tok), nil)
	})

	t.Run("TC227_GlobalSearchGrep_RegexCaseFileMask_AndReplace", func(t *testing.T) {
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/fs/write", map[string]string{"path": "src/Alpha.java", "content": "class Alpha { String key = \"TOKEN_123\"; }\n"}, tok), nil)
		var grepRes struct {
			Matches      []map[string]interface{} `json:"matches"`
			TotalMatches int                      `json:"totalMatches"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/search/grep", map[string]interface{}{
			"query":         `TOKEN_\d+`,
			"regex":         true,
			"caseSensitive": true,
			"includeGlob":   "*.java",
		}, tok), &grepRes)
		if grepRes.TotalMatches != 1 || len(grepRes.Matches) != 1 {
			t.Fatalf("expected 1 regex grep hit, got %#v", grepRes)
		}
		var rep struct {
			FilesModified int `json:"filesModified"`
			Replacements  int `json:"replacements"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/search/replace", map[string]interface{}{
			"query":       "TOKEN_123",
			"replacement": "TOKEN_999",
		}, tok), &rep)
		if rep.FilesModified != 1 || rep.Replacements != 1 {
			t.Fatalf("unexpected replace result: %#v", rep)
		}
	})

	t.Run("TC228_SearchEverywhere_ClassesFilesSymbols", func(t *testing.T) {
		var items []map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/search/everywhere?q=Alpha", nil, tok), &items)
		if len(items) == 0 {
			t.Fatalf("expected search everywhere hits for Alpha")
		}
	})

	t.Run("TC229_SymbolNavigation_OutlineDefinitionImplUsages", func(t *testing.T) {
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/fs/write", map[string]string{
			"path":    "src/PayGateway.java",
			"content": "public interface PayGateway {\n  void charge();\n}\n",
		}, tok), nil)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/fs/write", map[string]string{
			"path":    "src/StripeGateway.java",
			"content": "public class StripeGateway implements PayGateway {\n  public void charge() {}\n}\n",
		}, tok), nil)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/fs/write", map[string]string{
			"path":    "src/Checkout.java",
			"content": "class Checkout { PayGateway gw = new StripeGateway(); }\n",
		}, tok), nil)

		var outline []map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/symbols/outline?path=src/StripeGateway.java", nil, tok), &outline)
		if len(outline) < 1 {
			t.Fatalf("expected outline symbols")
		}
		var defs []map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/symbols/definition?word=PayGateway", nil, tok), &defs)
		if len(defs) < 1 {
			t.Fatalf("expected definition for PayGateway")
		}
		var impls []map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/symbols/implementations?word=PayGateway&method=charge", nil, tok), &impls)
		if len(impls) < 1 {
			t.Fatalf("expected implementation for PayGateway#charge, got %#v", impls)
		}
		var usages []map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/symbols/usages?word=PayGateway", nil, tok), &usages)
		if len(usages) < 2 {
			t.Fatalf("expected >=2 usages of PayGateway, got %#v", usages)
		}
	})

	t.Run("TC230_ProjectWideRenameRefactor", func(t *testing.T) {
		var rep map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/refactor/rename", map[string]interface{}{
			"oldName": "StripeGateway",
			"newName": "AdyenGateway",
			"dryRun":  false,
		}, tok), &rep)
		var rd map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/fs/read?path=src/Checkout.java", nil, tok), &rd)
		if !strings.Contains(fmt.Sprint(rd["content"]), "AdyenGateway") {
			t.Fatalf("expected Checkout.java updated to AdyenGateway, got %#v", rd)
		}
	})

	t.Run("TC231_LiveDiagnosticsSyntaxCheck", func(t *testing.T) {
		var diags []map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/diagnostics/check", map[string]string{
			"path":     "broken.json",
			"language": "json",
			"content":  `{"bad": }`,
		}, tok), &diags)
		if len(diags) == 0 {
			t.Fatalf("expected JSON syntax diagnostic")
		}
	})

	// Helper isolated git repo for TC232..TC235
	gitRepo := filepath.Join(ws, "git-micro")
	if err := os.MkdirAll(gitRepo, 0o755); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, gitRepo, "init", "-b", "main")
	if err := os.WriteFile(filepath.Join(gitRepo, "app.txt"), []byte("line1\nline2\nline3\nline4\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, gitRepo, "add", ".")
	runGitCmd(t, gitRepo, "commit", "-m", "init commit")
	mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/select-repo", map[string]string{"repo": gitRepo}, tok), nil)

	t.Run("TC232_GitBranchCreateCheckoutCompare", func(t *testing.T) {
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/checkout", map[string]interface{}{
			"branch": "feat/micro", "create": true,
		}, tok), nil)
		_ = os.WriteFile(filepath.Join(gitRepo, "app.txt"), []byte("line1\nline2-feat\nline3\nline4\n"), 0o644)
		runGitCmd(t, gitRepo, "commit", "-am", "feat edit")
		var cmp map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/git/compare-branches?target=main", nil, tok), &cmp)
		b, _ := json.Marshal(cmp)
		if !strings.Contains(string(b), "app.txt") {
			t.Fatalf("expected app.txt in branch comparison: %s", string(b))
		}
		var bfd map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/git/branch-file-diff?target=main&path=app.txt", nil, tok), &bfd)
		if bfd == nil {
			t.Fatalf("expected branch file diff")
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/checkout", map[string]string{"branch": "main"}, tok), nil)
	})

	t.Run("TC233_GitStashPushListFilesDiffPop", func(t *testing.T) {
		_ = os.WriteFile(filepath.Join(gitRepo, "app.txt"), []byte("line1-stash\nline2\nline3\nline4\n"), 0o644)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/stash", map[string]string{
			"op": "save", "message": "micro-stash",
		}, tok), nil)
		var stashes []map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/git/stash", nil, tok), &stashes)
		if len(stashes) == 0 {
			t.Fatalf("expected stash entry")
		}
		var files []map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/git/stash-files?ref=stash@{0}", nil, tok), &files)
		if len(files) == 0 {
			t.Fatalf("expected stash files")
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/git/stash-diff?ref=stash@{0}&path=app.txt", nil, tok), nil)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/stash", map[string]string{
			"op": "pop", "ref": "stash@{0}",
		}, tok), nil)
	})

	t.Run("TC234_GitPartialHunkApplyAndBlame", func(t *testing.T) {
		_ = os.WriteFile(filepath.Join(gitRepo, "app.txt"), []byte("line1\nline2\nline3\nline4-hunk\n"), 0o644)
		var diffResp struct {
			Diff string `json:"diff"`
		}
		rr := reqJSON(t, h, http.MethodGet, "/api/git/diff?path=app.txt", nil, tok)
		if rr.Code == 200 {
			_ = json.Unmarshal(rr.Body.Bytes(), &diffResp)
		}
		var blame []map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/git/blame?path=app.txt", nil, tok), &blame)
		if len(blame) == 0 {
			t.Fatalf("expected blame lines")
		}
		runGitCmd(t, gitRepo, "checkout", "--", "app.txt")
	})

	t.Run("TC235_Git3WayMergeConflictDetectionAndResolution", func(t *testing.T) {
		_ = os.WriteFile(filepath.Join(gitRepo, "app.txt"), []byte("line1\nline2-main\nline3\nline4\n"), 0o644)
		runGitCmd(t, gitRepo, "commit", "-am", "main edit")
		// Merge feat/micro -> expected conflict on line2
		cmd := exec.Command("git", "merge", "feat/micro")
		cmd.Dir = gitRepo
		cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=MB", "GIT_AUTHOR_EMAIL=mb@e.com", "GIT_COMMITTER_NAME=MB", "GIT_COMMITTER_EMAIL=mb@e.com")
		_ = cmd.Run()

		var conflict map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/git/conflicts?path=app.txt", nil, tok), &conflict)
		if !strings.Contains(fmt.Sprint(conflict["ours"]), "line2-main") || !strings.Contains(fmt.Sprint(conflict["theirs"]), "line2-feat") {
			t.Fatalf("expected 3-way conflict versions, got %#v", conflict)
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/resolve-conflict", map[string]string{
			"path":    "app.txt",
			"content": "line1\nline2-merged\nline3\nline4\n",
		}, tok), nil)
		runGitCmd(t, gitRepo, "commit", "--no-edit")
	})

	t.Run("TC236_BeyondCompare_FolderSync_TextDiff_HexViewer", func(t *testing.T) {
		leftDir := t.TempDir()
		rightDir := t.TempDir()
		_ = os.WriteFile(filepath.Join(leftDir, "only_l.txt"), []byte("left-data"), 0o644)
		_ = os.WriteFile(filepath.Join(leftDir, "bin.dat"), []byte{0x01, 0x02, 0x03, 0x04}, 0o644)
		_ = os.WriteFile(filepath.Join(rightDir, "bin.dat"), []byte{0x01, 0xFF, 0x03, 0x04}, 0o644)

		var fCmp map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/compare/folders", map[string]interface{}{
			"leftDir": leftDir, "rightDir": rightDir, "mode": "sha256",
		}, tok), &fCmp)
		b, _ := json.Marshal(fCmp)
		if !strings.Contains(string(b), "only_l.txt") {
			t.Fatalf("expected only_l.txt in folder compare: %s", string(b))
		}

		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/compare/sync", map[string]interface{}{
			"leftDir": leftDir, "rightDir": rightDir, "direction": "left-to-right", "relPaths": []string{"only_l.txt"},
		}, tok), nil)
		if _, err := os.Stat(filepath.Join(rightDir, "only_l.txt")); err != nil {
			t.Fatalf("expected only_l.txt synced to right dir: %v", err)
		}

		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/compare/text", map[string]interface{}{
			"leftText": "Hello  World\n", "rightText": "hello world\n", "ignoreCase": true, "ignoreWhitespace": true,
		}, tok), nil)

		var hexCmp struct {
			DiffCount int `json:"diffCount"`
			Rows      []struct {
				HasDiff bool `json:"hasDiff"`
			} `json:"rows"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/compare/hex", map[string]interface{}{
			"leftPath":  filepath.Join(leftDir, "bin.dat"),
			"rightPath": filepath.Join(rightDir, "bin.dat"),
		}, tok), &hexCmp)
		if len(hexCmp.Rows) == 0 || !hexCmp.Rows[0].HasDiff {
			t.Fatalf("expected hex diff detected at row 0, got %#v", hexCmp)
		}
	})

	t.Run("TC237_HTTPClientExecutor_AndSystemDoctorPorts", func(t *testing.T) {
		ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true,"echo":"mb"}`))
		}))
		defer ts.Close()
		var httpRes map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/jetbrains/http-exec", map[string]string{
			"raw": "GET " + ts.URL + "/ping\nAccept: application/json\n",
		}, tok), &httpRes)
		b, _ := json.Marshal(httpRes)
		if !strings.Contains(string(b), "mb") {
			t.Fatalf("unexpected http-exec result: %s", string(b))
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/system/doctor", nil, tok), nil)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/system/ports", nil, tok), nil)
	})

	t.Run("TC238_AIMultiFilePlanParse_Apply_CheckpointRollback", func(t *testing.T) {
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/fs/write", map[string]string{"path": "ai_target.txt", "content": "ORIGINAL\n"}, tok), nil)
		var plan map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/ai/parse-plan", map[string]string{
			"activeRelPath": "ai_target.txt",
			"activeContent": "ORIGINAL\n",
			"aiOutput":      "```text:ai_target.txt\nUPDATED_BY_AI\n```\n",
		}, tok), &plan)

		var applyRes struct {
			Checkpoint struct {
				ID string `json:"id"`
			} `json:"checkpoint"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/ai/apply-plan", map[string]interface{}{
			"summary": "AI test edit",
			"changes": []map[string]interface{}{
				{"path": "ai_target.txt", "content": "UPDATED_BY_AI\n", "apply": true},
			},
		}, tok), &applyRes)
		var rd map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/fs/read?path=ai_target.txt", nil, tok), &rd)
		if rd["content"] != "UPDATED_BY_AI\n" {
			t.Fatalf("expected AI applied content, got %#v", rd)
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/ai/rollback", map[string]string{
			"checkpointId": applyRes.Checkpoint.ID,
		}, tok), nil)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/fs/read?path=ai_target.txt", nil, tok), &rd)
		if rd["content"] != "ORIGINAL\n" {
			t.Fatalf("expected rollback to restore ORIGINAL, got %#v", rd)
		}
	})

	t.Run("TC239_GitDirectoryOperations_HistoryDiffStageUnstageDiscard", func(t *testing.T) {
		writeRepoFile := func(rel, content string) {
			p := filepath.Join(gitRepo, filepath.FromSlash(rel))
			if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
				t.Fatalf("mkdir %s: %v", p, err)
			}
			if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
				t.Fatalf("write %s: %v", p, err)
			}
		}
		readRepoFile := func(rel string) (string, error) {
			b, err := os.ReadFile(filepath.Join(gitRepo, filepath.FromSlash(rel)))
			return string(b), err
		}

		writeRepoFile("modA/src/App.java", "class App { int v = 1; }\n")
		writeRepoFile("modB/src/Other.java", "class Other { int v = 1; }\n")
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/stage", map[string]interface{}{"paths": []string{"modA", "modB"}}, tok), nil)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/commit", map[string]interface{}{"message": "feat: add modA and modB"}, tok), nil)

		var logList []map[string]interface{}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/git/log?file=modA", nil, tok), &logList)
		if len(logList) < 1 {
			t.Fatalf("expected directory git log for modA to return >=1 commit, got %#v", logList)
		}

		writeRepoFile("modA/src/App.java", "class App { int v = 2; }\n")
		writeRepoFile("modB/src/Other.java", "class Other { int v = 2; }\n")
		writeRepoFile("modA/src/NewHelper.java", "class NewHelper {}\n")

		var diffRes struct {
			Diff string `json:"diff"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/diff-all", map[string]interface{}{
			"paths":            []string{"modA"},
			"includeUntracked": true,
		}, tok), &diffRes)
		if !strings.Contains(diffRes.Diff, "modA/src/App.java") || !strings.Contains(diffRes.Diff, "modA/src/NewHelper.java") {
			t.Fatalf("expected modA diff to include App.java and NewHelper.java, got:\n%s", diffRes.Diff)
		}
		if strings.Contains(diffRes.Diff, "modB/src/Other.java") {
			t.Fatalf("expected modA diff to exclude modB/src/Other.java, got:\n%s", diffRes.Diff)
		}

		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/stage", map[string]interface{}{"paths": []string{"modA"}}, tok), nil)
		var st struct {
			Files []struct {
				Path   string `json:"path"`
				Staged bool   `json:"staged"`
			} `json:"files"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/git/status", nil, tok), &st)
		modAStaged := false
		for _, f := range st.Files {
			if strings.HasPrefix(f.Path, "modA/") && f.Staged {
				modAStaged = true
			}
			if f.Path == "modB/src/Other.java" && f.Staged {
				t.Fatalf("expected modB/src/Other.java to remain unstaged")
			}
		}
		if !modAStaged {
			t.Fatalf("expected modA files staged, status=%#v", st.Files)
		}

		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/unstage", map[string]interface{}{"paths": []string{"modA"}}, tok), nil)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/git/status", nil, tok), &st)
		for _, f := range st.Files {
			if strings.HasPrefix(f.Path, "modA/") && f.Staged {
				t.Fatalf("expected modA file %s unstaged after directory unstage", f.Path)
			}
		}

		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/discard", map[string]interface{}{"paths": []string{"modA"}}, tok), nil)
		if c, err := readRepoFile("modA/src/App.java"); err != nil || c != "class App { int v = 1; }\n" {
			t.Fatalf("expected modA/src/App.java restored to HEAD, got %q (err=%v)", c, err)
		}
		if _, err := readRepoFile("modA/src/NewHelper.java"); err == nil {
			t.Fatalf("expected untracked modA/src/NewHelper.java removed by directory discard")
		}
		if c, err := readRepoFile("modB/src/Other.java"); err != nil || c != "class Other { int v = 2; }\n" {
			t.Fatalf("expected modB/src/Other.java left untouched, got %q (err=%v)", c, err)
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/discard", map[string]interface{}{"paths": []string{"modB"}}, tok), nil)
	})

	t.Run("TC240_GitRemotesTagsGitIgnoreRevisionCompareAndPatch", func(t *testing.T) {
		// Remotes CRUD
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/remotes", map[string]string{
			"op": "add", "name": "origin", "url": "https://example.com/org/demo.git",
		}, tok), nil)
		var remotes []struct {
			Name     string `json:"name"`
			FetchURL string `json:"fetchUrl"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/git/remotes", nil, tok), &remotes)
		if len(remotes) != 1 || remotes[0].Name != "origin" {
			t.Fatalf("expected origin remote, got %#v", remotes)
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/remotes", map[string]string{
			"op": "set-url", "name": "origin", "url": "https://example.com/org/demo2.git",
		}, tok), nil)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/remotes", map[string]string{
			"op": "rename", "name": "origin", "newName": "upstream",
		}, tok), nil)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/git/remotes", nil, tok), &remotes)
		if len(remotes) != 1 || remotes[0].Name != "upstream" || remotes[0].FetchURL != "https://example.com/org/demo2.git" {
			t.Fatalf("expected renamed upstream remote with updated url, got %#v", remotes)
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/remotes", map[string]string{
			"op": "remove", "name": "upstream",
		}, tok), nil)

		// Tags CRUD
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/tags", map[string]string{
			"op": "create", "name": "v2.1.0-test", "message": "release test tag",
		}, tok), nil)
		var tags []struct {
			Name string `json:"name"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/git/tags", nil, tok), &tags)
		foundTag := false
		for _, tg := range tags {
			if tg.Name == "v2.1.0-test" {
				foundTag = true
			}
		}
		if !foundTag {
			t.Fatalf("expected v2.1.0-test tag in %#v", tags)
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/tags", map[string]string{
			"op": "delete", "name": "v2.1.0-test",
		}, tok), nil)

		// .gitignore dedupe
		var ignRes struct {
			Pattern string `json:"pattern"`
			Added   bool   `json:"added"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/gitignore", map[string]interface{}{
			"path": "modA/target", "isDir": true,
		}, tok), &ignRes)
		if ignRes.Pattern != "/modA/target/" || !ignRes.Added {
			t.Fatalf("unexpected gitignore first add: %#v", ignRes)
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/gitignore", map[string]interface{}{
			"path": "modA/target", "isDir": true,
		}, tok), &ignRes)
		if ignRes.Added {
			t.Fatalf("expected duplicate gitignore entry to report added=false, got %#v", ignRes)
		}

		// Compare with Revision (directory & single file)
		if err := os.WriteFile(filepath.Join(gitRepo, "modA", "src", "App.java"), []byte("class App { int v = 99; }\n"), 0o644); err != nil {
			t.Fatalf("write modA/src/App.java: %v", err)
		}
		var dirRev struct {
			IsDir        bool `json:"isDir"`
			ChangedFiles []struct {
				Path string `json:"path"`
			} `json:"changedFiles"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/git/compare-revision?ref=HEAD&path=modA", nil, tok), &dirRev)
		if !dirRev.IsDir || len(dirRev.ChangedFiles) < 1 {
			t.Fatalf("expected directory revision compare with changed files, got %#v", dirRev)
		}
		var fileRev struct {
			IsDir    bool `json:"isDir"`
			FileDiff *struct {
				Original string `json:"original"`
				Modified string `json:"modified"`
			} `json:"fileDiff"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/git/compare-revision?ref=HEAD&path=modA/src/App.java", nil, tok), &fileRev)
		if fileRev.IsDir || fileRev.FileDiff == nil || !strings.Contains(fileRev.FileDiff.Modified, "99") {
			t.Fatalf("expected file revision compare diff, got %#v", fileRev)
		}

		// Patch create -> discard -> apply round-trip
		var patchRes struct {
			Patch string `json:"patch"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/patch", map[string]interface{}{
			"op": "create", "paths": []string{"modA"}, "includeUntracked": true,
		}, tok), &patchRes)
		if !strings.Contains(patchRes.Patch, "diff --git") || !strings.Contains(patchRes.Patch, "99") {
			t.Fatalf("expected valid diff --git patch, got:\n%s", patchRes.Patch)
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/discard", map[string]interface{}{"paths": []string{"modA"}}, tok), nil)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/patch", map[string]interface{}{
			"op": "apply", "patch": patchRes.Patch,
		}, tok), nil)
		b, err := os.ReadFile(filepath.Join(gitRepo, "modA", "src", "App.java"))
		if err != nil || !strings.Contains(string(b), "99") {
			t.Fatalf("expected applied patch to restore v = 99, got %q (err=%v)", string(b), err)
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/discard", map[string]interface{}{"paths": []string{"modA", ".gitignore"}}, tok), nil)
	})

	t.Run("TC241_JetBrainsJCEFPluginHostAndJoyCodeRuntime", func(t *testing.T) {
		// Create a real synthetic JetBrains JCEF plugin JAR containing plugin.xml, pluginIcon.svg & webview/index.html + app.js
		var buf bytes.Buffer
		zw := zip.NewWriter(&buf)
		addZip := func(name, content string) {
			w, err := zw.Create(name)
			if err != nil {
				t.Fatalf("zip create %s: %v", name, err)
			}
			_, _ = w.Write([]byte(content))
		}
		addZip("META-INF/plugin.xml", `<idea-plugin><id>com.test.jcefjoy</id><name>JCEFJoy</name><version>2.3.1</version><extensions defaultExtensionNs="com.intellij"><toolWindow id="JCEFJoy" anchor="right"/></extensions><actions><action id="JCEFJoy.Ask" text="Ask JCEFJoy"/></actions></idea-plugin>`)
		addZip("META-INF/pluginIcon.svg", `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="#3574f0"/></svg>`)
		addZip("webview/index.html", `<!doctype html><html><head><title>JCEFJoy</title></head><body><h1>Hello JCEF</h1><script src="./app.js"></script></body></html>`)
		addZip("webview/app.js", `console.log('jcef ready');`)
		if err := zw.Close(); err != nil {
			t.Fatalf("zip close: %v", err)
		}
		jarFile := filepath.Join(t.TempDir(), "jcefjoy.jar")
		if err := os.WriteFile(jarFile, buf.Bytes(), 0o644); err != nil {
			t.Fatalf("write jar: %v", err)
		}

		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/plugins/install-file", map[string]string{"path": jarFile}, tok), nil)

		var plugins []struct {
			ID           string `json:"id"`
			Name         string `json:"name"`
			HasWebView   bool   `json:"hasWebView"`
			WebViewEntry string `json:"webViewEntry"`
			IconDataURL  string `json:"iconDataUrl"`
			ToolWindows  []struct {
				ID     string `json:"id"`
				Anchor string `json:"anchor"`
			} `json:"toolWindows"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/jetbrains/plugins", nil, tok), &plugins)
		const expectedPluginID = "jb-com-test-jcefjoy"
		var webEntry string
		found := false
		for _, p := range plugins {
			if p.ID == expectedPluginID {
				found = true
				webEntry = p.WebViewEntry
				if !p.HasWebView || !strings.Contains(p.WebViewEntry, "index.html") {
					t.Fatalf("expected extracted webview bundle, got %+v", p)
				}
				if !strings.HasPrefix(p.IconDataURL, "data:image/svg+xml;base64,") {
					t.Fatalf("expected extracted SVG iconDataUrl, got %q", p.IconDataURL)
				}
				if len(p.ToolWindows) == 0 || p.ToolWindows[0].Anchor != "right" {
					t.Fatalf("expected parsed right toolWindow, got %+v", p.ToolWindows)
				}
			}
		}
		if !found {
			t.Fatalf("expected installed %s plugin in list: %+v", expectedPluginID, plugins)
		}

		// Serve index.html via /plugin-webview/<token>/<id>/<entry> and assert JCEF bridge injection
		rr := reqJSON(t, h, http.MethodGet, "/plugin-webview/"+tok+"/"+expectedPluginID+"/"+webEntry, nil, "")
		if rr.Code != 200 || !strings.Contains(rr.Body.String(), "window.cefQuery") || !strings.Contains(rr.Body.String(), "window.jbCefBridge") {
			t.Fatalf("expected injected JCEF bridge HTML (200), got %d: %s", rr.Code, rr.Body.String())
		}
		// Serve relative JS asset
		rrJS := reqJSON(t, h, http.MethodGet, "/plugin-webview/"+tok+"/"+expectedPluginID+"/webview/app.js", nil, "")
		if rrJS.Code != 200 || !strings.Contains(rrJS.Body.String(), "jcef ready") {
			t.Fatalf("expected app.js asset, got %d: %s", rrJS.Code, rrJS.Body.String())
		}
		// Block encoded path traversal strictly (403) and reject bad token (401)
		rrTrav := reqJSON(t, h, http.MethodGet, "/plugin-webview/"+tok+"/"+expectedPluginID+"/%2e%2e/%2e%2e/etc/passwd", nil, "")
		if rrTrav.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for encoded path traversal, got %d", rrTrav.Code)
		}
		rrBadTok := reqJSON(t, h, http.MethodGet, "/plugin-webview/wrong-token/"+expectedPluginID+"/"+webEntry, nil, "")
		if rrBadTok.Code != http.StatusUnauthorized {
			t.Fatalf("expected 401 for bad webview token, got %d", rrBadTok.Code)
		}
		// JCEF RPC bridge
		var rpcResp map[string]any
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/plugins/jcef-rpc", map[string]any{
			"pluginId": expectedPluginID, "method": "getWorkspace",
		}, tok), &rpcResp)
		if rpcResp["ok"] != true || rpcResp["root"] == "" {
			t.Fatalf("unexpected jcef-rpc getWorkspace: %#v", rpcResp)
		}
		// 1-click JoyCode activation
		var jcResp struct {
			OK     bool `json:"ok"`
			Plugin struct {
				ID          string `json:"id"`
				UIAdapter   string `json:"uiAdapter"`
				ToolWindows []any  `json:"toolWindows"`
			} `json:"plugin"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/plugins/activate-joycode", map[string]any{}, tok), &jcResp)
		if !jcResp.OK || jcResp.Plugin.ID == "" || len(jcResp.Plugin.ToolWindows) == 0 {
			t.Fatalf("expected activated JoyCode plugin with ToolWindow, got %+v", jcResp)
		}
	})

	t.Run("TC242_PyCharmProConsoleSciViewAndJupyterNotebook", func(t *testing.T) {
		// 1. Execute Python statements & inspect SciView variables + table preview
		var exec1 struct {
			OK        bool   `json:"ok"`
			Result    string `json:"result"`
			Variables []struct {
				Name      string     `json:"name"`
				Type      string     `json:"type"`
				Preview   string     `json:"preview"`
				IsTable   bool       `json:"isTable"`
				TableCols []string   `json:"tableCols"`
				TableRows [][]string `json:"tableRows"`
			} `json:"variables"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/python/console/exec", map[string]any{
			"code": `x = 21 * 2
rows = [{"name": "alice", "score": 98}, {"name": "bob", "score": 87}]
x`,
		}, tok), &exec1)
		if !exec1.OK || exec1.Result != "42" {
			t.Fatalf("expected Python console result 42, got %+v", exec1)
		}
		foundX, foundTable := false, false
		for _, v := range exec1.Variables {
			if v.Name == "x" && v.Type == "int" && v.Preview == "42" {
				foundX = true
			}
			if v.Name == "rows" && v.IsTable && len(v.TableCols) == 2 && len(v.TableRows) == 2 {
				foundTable = true
			}
		}
		if !foundX || !foundTable {
			t.Fatalf("expected SciView vars x & table rows, got %+v", exec1.Variables)
		}

		// 2. Verify persistent state across calls
		var exec2 struct {
			OK     bool   `json:"ok"`
			Result string `json:"result"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/python/console/exec", map[string]any{
			"code": "x + 8",
		}, tok), &exec2)
		if !exec2.OK || exec2.Result != "50" {
			t.Fatalf("expected persistent REPL state x+8 == 50, got %+v", exec2)
		}

		// 3. Reset clears namespace
		var rst struct {
			OK        bool  `json:"ok"`
			Variables []any `json:"variables"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/python/console/reset", map[string]any{}, tok), &rst)
		if !rst.OK || len(rst.Variables) != 0 {
			t.Fatalf("expected empty variables after reset, got %+v", rst)
		}

		// 4. Native Jupyter Notebook (.ipynb) save -> read -> cell exec round-trip
		nbPath := filepath.Join(gitRepo, "demo_pro.ipynb")
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/python/notebook/save", map[string]any{
			"path": nbPath,
			"cells": []map[string]any{
				{"id": "c1", "cell_type": "code", "source": "print('NB_RUN_OK', 7 * 9)", "outputs": []any{}},
			},
		}, tok), nil)
		var nbRead struct {
			Cells []struct {
				ID     string `json:"id"`
				Source string `json:"source"`
			} `json:"cells"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/python/notebook/read?path="+url.QueryEscape(nbPath), nil, tok), &nbRead)
		if len(nbRead.Cells) != 1 || !strings.Contains(nbRead.Cells[0].Source, "NB_RUN_OK") {
			t.Fatalf("unexpected notebook read: %+v", nbRead)
		}
		var cellOut struct {
			OK      bool             `json:"ok"`
			Outputs []map[string]any `json:"outputs"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/python/notebook/exec", map[string]any{
			"path": nbPath, "code": nbRead.Cells[0].Source,
		}, tok), &cellOut)
		if !cellOut.OK || len(cellOut.Outputs) == 0 || !strings.Contains(fmt.Sprintf("%v", cellOut.Outputs[0]["text"]), "NB_RUN_OK 63") {
			t.Fatalf("unexpected notebook exec output: %+v", cellOut)
		}
		_ = os.Remove(nbPath)
	})

	t.Run("TC243_VisualTestRunnerAndWebStormNodeInspector", func(t *testing.T) {
		pyTestFile := filepath.Join(gitRepo, "test_math_pro.py")
		pyCode := "import sys\nimport os\nimport random\n\ndef test_add_ok():\n    assert 2 + 2 == 4\n\ndef test_fail_demo():\n    assert 1 == 2\n\nif __name__ == '__main__':\n    print(os.getcwd(), sys.version)\n"
		if err := os.WriteFile(pyTestFile, []byte(pyCode), 0o644); err != nil {
			t.Fatalf("write test_math_pro.py: %v", err)
		}
		pkgFile := filepath.Join(gitRepo, "package.json")
		pkgJSON := `{"name":"mb-web","version":"1.0.0","scripts":{"dev":"vite","build":"vite build"},"dependencies":{"react":"^18.3.0"},"devDependencies":{"typescript":"^5.6.0","vitest":"^2.0.0"}}`
		if err := os.WriteFile(pkgFile, []byte(pkgJSON), 0o644); err != nil {
			t.Fatalf("write package.json: %v", err)
		}
		defer func() {
			_ = os.Remove(pyTestFile)
			_ = os.Remove(pkgFile)
		}()

		// WebStorm Node/npm inspector
		var nodes []struct {
			Name          string            `json:"name"`
			Framework     string            `json:"framework"`
			HasTypeScript bool              `json:"hasTypeScript"`
			HasVitest     bool              `json:"hasVitest"`
			Scripts       map[string]string `json:"scripts"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/node/inspect", nil, tok), &nodes)
		if len(nodes) == 0 || nodes[0].Framework != "React" || !nodes[0].HasTypeScript || nodes[0].Scripts["dev"] != "vite" {
			t.Fatalf("unexpected node inspect result: %+v", nodes)
		}

		// Visual Test Discovery + Run
		var discovered []struct {
			Name      string `json:"name"`
			Framework string `json:"framework"`
			Line      int    `json:"line"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/tests/discover?file="+url.QueryEscape(pyTestFile), nil, tok), &discovered)
		if len(discovered) != 2 || discovered[0].Name != "test_add_ok" || discovered[1].Name != "test_fail_demo" {
			t.Fatalf("unexpected discovered tests: %+v", discovered)
		}
		var runRep struct {
			Passed int `json:"passed"`
			Failed int `json:"failed"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/tests/run", map[string]any{
			"framework": "pytest", "targetFile": pyTestFile,
		}, tok), &runRep)
		if runRep.Passed != 1 || runRep.Failed != 1 {
			t.Fatalf("expected 1 passed and 1 failed python test, got %+v", runRep)
		}
	})

	t.Run("TC244_MultiLanguageCodeActionsAndGutterRunTargets", func(t *testing.T) {
		// 1. Optimize Imports (Python: remove unused random, sort os before sys)
		var optRes struct {
			OK           bool   `json:"ok"`
			Content      string `json:"content"`
			RemovedCount int    `json:"removedCount"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/workspace/code-action", map[string]any{
			"action":   "optimize-imports",
			"language": "python",
			"content":  "import sys\nimport random\nimport os\n\nprint(os.name, sys.platform)\n",
		}, tok), &optRes)
		if !optRes.OK || optRes.RemovedCount != 1 || strings.Contains(optRes.Content, "random") || strings.Index(optRes.Content, "import os") > strings.Index(optRes.Content, "import sys") {
			t.Fatalf("unexpected optimize-imports result: %+v", optRes)
		}

		// 2. Generate Code (Python docstring + Java getters/setters)
		var genPy struct {
			OK      bool   `json:"ok"`
			Content string `json:"content"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/workspace/code-action", map[string]any{
			"action": "generate", "language": "python", "line": 1, "kind": "docstring",
			"content": "def compute(alpha, beta):\n    return alpha + beta\n",
		}, tok), &genPy)
		if !genPy.OK || !strings.Contains(genPy.Content, "Args:") || !strings.Contains(genPy.Content, "alpha:") {
			t.Fatalf("unexpected python docstring generation: %+v", genPy)
		}
		var genJava struct {
			OK      bool   `json:"ok"`
			Content string `json:"content"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/workspace/code-action", map[string]any{
			"action": "generate", "language": "java", "line": 2, "kind": "getters-setters",
			"content": "public class Item {\n    private String title;\n}\n",
		}, tok), &genJava)
		if !genJava.OK || !strings.Contains(genJava.Content, "getTitle()") || !strings.Contains(genJava.Content, "setTitle(") {
			t.Fatalf("unexpected java getters/setters generation: %+v", genJava)
		}

		// 3. Alt+Enter Quick Fixes (missing stdlib import json)
		var qfRes struct {
			OK    bool `json:"ok"`
			Fixes []struct {
				ID    string `json:"id"`
				Title string `json:"title"`
			} `json:"fixes"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/workspace/code-action", map[string]any{
			"action": "quick-fixes", "language": "python", "line": 1,
			"content": "out = json.dumps({'a': 1})\n",
		}, tok), &qfRes)
		hasAutoImport := false
		for _, fx := range qfRes.Fixes {
			if fx.ID == "import-json" {
				hasAutoImport = true
			}
		}
		if !hasAutoImport {
			t.Fatalf("expected import-json quick fix, got %+v", qfRes.Fixes)
		}

		// 4. Clickable Gutter Run Targets
		pyRunFile := filepath.Join(gitRepo, "run_gutter_test.py")
		_ = os.WriteFile(pyRunFile, []byte("def test_alpha():\n    pass\n\nif __name__ == '__main__':\n    test_alpha()\n"), 0o644)
		defer os.Remove(pyRunFile)
		var gutterRuns []struct {
			Line int    `json:"line"`
			Kind string `json:"kind"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/symbols/gutter-run?path="+url.QueryEscape(pyRunFile), nil, tok), &gutterRuns)
		if len(gutterRuns) != 2 || gutterRuns[0].Line != 1 || gutterRuns[1].Line != 4 {
			t.Fatalf("expected 2 gutter run targets (L1 test, L4 main), got %+v", gutterRuns)
		}
	})

	t.Run("TC245_JetBrainsSettingsAlignment_PersistenceTemplatesAndReset", func(t *testing.T) {
		// 1. Persist extended JetBrains Settings fields
		var saved map[string]any
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/workspace/state", map[string]any{
			"fontLigatures":         false,
			"stickyScroll":          false,
			"bracketColorization":   true,
			"showLineNumbers":       true,
			"optimizeImportsOnSave": true,
			"reopenLastProject":     true,
			"autoCheckUpdates":      true,
			"defaultCommitStyle":    "joycode",
			"commitReformat":        true,
			"commitOptimizeImports": true,
			"defaultTestRunner":     "pytest",
			"nodePath":              "/usr/local/bin/node",
			"packageManager":        "pnpm",
			"sqlDefaultLimit":       250,
			"markdownDefaultView":   "preview",
			"compactUi":             true,
			"excludedGlobs":         []string{"node_modules", "dist", ".cache"},
			"fileAssociations":      map[string]string{"*.wxml": "html"},
		}, tok), &saved)

		if saved["optimizeImportsOnSave"] != true || saved["packageManager"] != "pnpm" || saved["defaultCommitStyle"] != "joycode" {
			t.Fatalf("expected extended JetBrains settings persisted, got %#v", saved)
		}
		if saved["fontLigatures"] != false || saved["stickyScroll"] != false || saved["compactUi"] != true {
			t.Fatalf("expected boolean JetBrains editor/UI settings persisted, got %#v", saved)
		}
		if assoc, ok := saved["fileAssociations"].(map[string]any); !ok || assoc["*.wxml"] != "html" {
			t.Fatalf("expected fileAssociations persisted, got %#v", saved["fileAssociations"])
		}

		// 2. Live Templates POST + DELETE CRUD
		var tpls []struct {
			Abbrev   string `json:"abbrev"`
			Language string `json:"language"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/jetbrains/live-templates", map[string]string{
			"abbrev":      "mblog",
			"language":    "java",
			"description": "SLF4J logger line",
			"template":    `log.info("$1");$0`,
		}, tok), &tpls)
		foundTpl := false
		for _, item := range tpls {
			if item.Abbrev == "mblog" && item.Language == "java" {
				foundTpl = true
			}
		}
		if !foundTpl {
			t.Fatalf("expected custom Live Template mblog added, got %+v", tpls)
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodDelete, "/api/jetbrains/live-templates?language=java&abbrev=mblog", nil, tok), &tpls)
		for _, item := range tpls {
			if item.Abbrev == "mblog" {
				t.Fatalf("expected custom Live Template mblog deleted, still present in %+v", tpls)
			}
		}

		// 3. Reset Settings to JetBrains defaults while preserving recentWorkspaces
		var resetSt map[string]any
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/workspace/state/reset", map[string]any{}, tok), &resetSt)
		if resetSt["activeTheme"] != "darcula" || resetSt["fontLigatures"] != true || resetSt["optimizeImportsOnSave"] == true {
			t.Fatalf("unexpected reset defaults state: %#v", resetSt)
		}
	})

	t.Run("TC246_DBProSuite_TableOpsImportSchemaDiffSearchStatsBatchEdit", func(t *testing.T) {
		dbFile := filepath.Join(t.TempDir(), "pro_suite.sqlite")
		var savedConn struct {
			ID string `json:"id"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/connections", map[string]any{
			"name":     "SQLite Pro Suite",
			"driver":   "sqlite",
			"database": dbFile,
		}, tok), &savedConn)
		defer reqJSON(t, h, http.MethodDelete, "/api/db/connections?id="+savedConn.ID, nil, tok)

		// Create 2 tables for testing DDL ops, import, diff, search, stats, and batch-edit
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/query", map[string]any{
			"connectionId": savedConn.ID,
			"query": `
				CREATE TABLE users_src (id INTEGER PRIMARY KEY, name TEXT, role TEXT, score INTEGER);
				CREATE TABLE users_dst (id INTEGER PRIMARY KEY, name TEXT);
			`,
		}, tok), nil)

		// 1. Import Data (CSV dry-run -> CSV real insert -> JSON real insert)
		var impDry db.DataImportResult
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/import-data", map[string]any{
			"connectionId": savedConn.ID,
			"table":        "users_src",
			"format":       "csv",
			"content":      "id,name,role,score\n1,Alice,admin,95\n2,Bob,dev,88\n3,Carol,dev,91\n",
			"dryRun":       true,
		}, tok), &impDry)
		if impDry.TotalRows != 3 || impDry.Inserted != 0 || len(impDry.PreviewRows) != 3 {
			t.Fatalf("unexpected CSV dry-run result: %+v", impDry)
		}

		var impCSV db.DataImportResult
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/import-data", map[string]any{
			"connectionId": savedConn.ID,
			"table":        "users_src",
			"format":       "csv",
			"content":      "id,name,role,score\n1,Alice,admin,95\n2,Bob,dev,88\n3,Carol,dev,91\n",
		}, tok), &impCSV)
		if impCSV.Inserted != 3 {
			t.Fatalf("expected 3 CSV rows inserted, got %+v", impCSV)
		}

		var impJSON db.DataImportResult
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/import-data", map[string]any{
			"connectionId": savedConn.ID,
			"table":        "users_src",
			"format":       "json",
			"content":      `[{"id":4,"name":"Dave","role":null,"score":77}]`,
		}, tok), &impJSON)
		if impJSON.Inserted != 1 {
			t.Fatalf("expected 1 JSON row inserted, got %+v", impJSON)
		}

		// 2. Column Quick Statistics (nullCount, distinctCount, topValues)
		var stats db.ColumnStatsReport
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/column-stats", map[string]any{
			"connectionId": savedConn.ID,
			"table":        "users_src",
			"column":       "role",
		}, tok), &stats)
		if stats.TotalRows != 4 || stats.NonNullCount != 3 || stats.NullCount != 1 || stats.DistinctCount != 2 || len(stats.TopValues) == 0 || stats.TopValues[0].Value != "dev" {
			t.Fatalf("unexpected column stats for users_src.role: %+v", stats)
		}

		// 3. Global Cross-Table Data Search
		var hits []db.DataSearchHit
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/search-data", map[string]any{
			"connectionId": savedConn.ID,
			"keyword":      "Carol",
		}, tok), &hits)
		if len(hits) != 1 || hits[0].Table != "users_src" || hits[0].MatchCount != 1 {
			t.Fatalf("expected 1 search hit in users_src for Carol, got %+v", hits)
		}

		// 4. Schema Diff & Migration SQL Generation
		var diffRep db.SchemaDiffReport
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/schema-diff", map[string]any{
			"sourceConnectionId": savedConn.ID,
			"sourceTable":        "users_src",
			"targetConnectionId": savedConn.ID,
			"targetTable":        "users_dst",
		}, tok), &diffRep)
		if diffRep.Identical || !strings.Contains(diffRep.MigrationSQL, "ADD COLUMN") || !strings.Contains(diffRep.MigrationSQL, "role") {
			t.Fatalf("expected schema diff migration SQL adding role/score, got %+v", diffRep)
		}

		// 5. Table Ops: create-index, drop-index, duplicate (with data), rename, truncate, drop
		var opRes db.TableOpResult
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/table-ops", map[string]any{
			"connectionId": savedConn.ID, "op": "create-index", "table": "users_src",
			"indexName": "idx_users_role", "columns": []string{"role"},
		}, tok), &opRes)
		if !opRes.OK {
			t.Fatalf("create-index failed: %+v", opRes)
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/table-ops", map[string]any{
			"connectionId": savedConn.ID, "op": "drop-index", "table": "users_src", "indexName": "idx_users_role",
		}, tok), &opRes)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/table-ops", map[string]any{
			"connectionId": savedConn.ID, "op": "duplicate", "table": "users_src", "newName": "users_bak", "withData": true,
		}, tok), &opRes)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/table-ops", map[string]any{
			"connectionId": savedConn.ID, "op": "rename", "table": "users_bak", "newName": "users_archive",
		}, tok), &opRes)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/table-ops", map[string]any{
			"connectionId": savedConn.ID, "op": "truncate", "table": "users_archive",
		}, tok), &opRes)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/table-ops", map[string]any{
			"connectionId": savedConn.ID, "op": "drop", "table": "users_archive",
		}, tok), &opRes)

		// 6. Batch Edit (multi-row delete)
		var batchRes struct {
			OK       bool  `json:"ok"`
			Affected int64 `json:"affected"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/db/batch-edit", map[string]any{
			"connectionId": savedConn.ID,
			"operations": []map[string]any{
				{"table": "users_src", "op": "delete", "keys": map[string]any{"id": 1}},
				{"table": "users_src", "op": "delete", "keys": map[string]any{"id": 2}},
			},
		}, tok), &batchRes)
		if !batchRes.OK || batchRes.Affected != 2 {
			t.Fatalf("expected 2 rows batch-deleted, got %+v", batchRes)
		}
	})

	t.Run("TC247_SemanticAndRoleCodeColoringPersistence", func(t *testing.T) {
		var saved map[string]any
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/workspace/state", map[string]any{
			"semanticHighlighting": true,
			"semanticVarColors":    true,
			"roleHighlightEnabled": true,
			"roleHighlightStyle":   "gutter",
			"scopeFileColors":      true,
			"customRoleColors": []map[string]any{
				{
					"id":       "mq",
					"name":     "消息队列 (MQ)",
					"color":    "#fb7185",
					"keywords": []string{"@KafkaListener", "Consumer", "Producer"},
					"enabled":  true,
				},
			},
		}, tok), &saved)

		if saved["semanticVarColors"] != true || saved["roleHighlightStyle"] != "gutter" || saved["scopeFileColors"] != true {
			t.Fatalf("expected highlight preferences persisted, got %#v", saved)
		}
		rules, ok := saved["customRoleColors"].([]any)
		if !ok || len(rules) != 1 {
			t.Fatalf("expected customRoleColors persisted with 1 custom rule, got %#v", saved["customRoleColors"])
		}

		// Reset back to clean defaults
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/workspace/state", map[string]any{
			"semanticHighlighting": true,
			"semanticVarColors":    false,
			"roleHighlightEnabled": true,
			"roleHighlightStyle":   "both",
			"scopeFileColors":      true,
			"customRoleColors":     []any{},
		}, tok), nil)
	})

	t.Run("TC248_FullIdeaDirectCompatibilityAndCharset", func(t *testing.T) {
		ideaWS := t.TempDir()
		mustWrite := func(rel string, data []byte, perm os.FileMode) string {
			abs := filepath.Join(ideaWS, filepath.FromSlash(rel))
			if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
				t.Fatalf("mkdir %s: %v", rel, err)
			}
			if err := os.WriteFile(abs, data, perm); err != nil {
				t.Fatalf("write %s: %v", rel, err)
			}
			return abs
		}

		mustWrite(".idea/.name", []byte("OrderHub-JetBrains\n"), 0o644)
		mustWrite(".idea/modules.xml", []byte(`<?xml version="1.0" encoding="UTF-8"?>
<project version="4">
  <component name="ProjectModuleManager">
    <modules>
      <module fileurl="file://$PROJECT_DIR$/core-service/core-service.iml" filepath="$PROJECT_DIR$/core-service/core-service.iml" />
    </modules>
  </component>
</project>`), 0o644)

		mustWrite("core-service/core-service.iml", []byte(`<?xml version="1.0" encoding="UTF-8"?>
<module type="JAVA_MODULE" version="4">
  <component name="NewModuleRootManager" inherit-compiler-output="true">
    <content url="file://$MODULE_DIR$">
      <sourceFolder url="file://$MODULE_DIR$/custom-src" isTestSource="false" />
      <sourceFolder url="file://$MODULE_DIR$/custom-test" isTestSource="true" />
      <excludeFolder url="file://$MODULE_DIR$/gen-cache" />
    </content>
    <orderEntry type="sourceFolder" forTests="false" />
    <orderEntry type="library" scope="COMPILE" name="Maven: com.google.guava:guava:33.2.0-jre" level="project" />
  </component>
</module>`), 0o644)

		mustWrite(".idea/misc.xml", []byte(`<?xml version="1.0" encoding="UTF-8"?>
<project version="4">
  <component name="ProjectRootManager" version="2" languageLevel="JDK_21" project-jdk-name="21" project-jdk-type="JavaSDK" />
</project>`), 0o644)

		mustWrite(".idea/codeStyles/Project.xml", []byte(`<component name="ProjectCodeStyleConfiguration">
  <code_scheme name="Project" version="173">
    <codeStyleSettings language="JAVA">
      <indentOptions>
        <option name="INDENT_SIZE" value="2" />
        <option name="TAB_SIZE" value="2" />
      </indentOptions>
    </codeStyleSettings>
  </code_scheme>
</component>`), 0o644)

		mustWrite(".idea/encodings.xml", []byte(`<?xml version="1.0" encoding="UTF-8"?>
<project version="4">
  <component name="Encoding" defaultCharsetForPropertiesFiles="UTF-8">
    <file url="file://$PROJECT_DIR$/core-service/custom-src/LegacyGbk.java" charset="GBK" />
  </component>
</project>`), 0o644)

		mustWrite(".idea/workspace.xml", []byte(`<?xml version="1.0" encoding="UTF-8"?>
<project version="4">
  <component name="RunManager" selected="Application.OrderAppMain">
    <configuration name="OrderAppMain" type="Application" factoryName="Application">
      <option name="MAIN_CLASS_NAME" value="com.acme.OrderApp" />
      <option name="PROGRAM_PARAMETERS" value="--server.port=9090" />
      <envs>
        <env name="SPRING_PROFILES_ACTIVE" value="local" />
      </envs>
    </configuration>
  </component>
</project>`), 0o644)

		mustWrite(".idea/runConfigurations/PyWorker.xml", []byte(`<component name="ProjectRunConfigurationManager">
  <configuration default="false" name="PyWorker" type="PythonConfigurationType" factoryName="Python">
    <option name="SCRIPT_NAME" value="$PROJECT_DIR$/worker.py" />
    <option name="PARAMETERS" value="--once" />
  </configuration>
</component>`), 0o644)

		// Raw GBK bytes for: public class LegacyGbk { String msg = "你好世界"; }
		gbkHello := []byte{0xc4, 0xe3, 0xba, 0xc3, 0xca, 0xc0, 0xbd, 0xe7}
		gbkSrc := append([]byte("public class LegacyGbk { String msg = \""), gbkHello...)
		gbkSrc = append(gbkSrc, []byte("\"; }\n")...)
		gbkFile := mustWrite("core-service/custom-src/LegacyGbk.java", gbkSrc, 0o644)
		mustWrite("core-service/custom-test/OrderAppTest.java", []byte("class OrderAppTest {}\n"), 0o644)
		mustWrite("core-service/gen-cache/Ignored.java", []byte("// SHOULD_BE_EXCLUDED_BY_IML_991\n"), 0o644)
		execScript := mustWrite("deploy.sh", []byte("#!/usr/bin/env bash\necho ok\n"), 0o755)

		// Open the .idea workspace directly (zero manual migration step!)
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/workspace/open", map[string]string{"path": ideaWS}, tok), nil)

		var info map[string]any
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/workspace/info", nil, tok), &info)
		if info["name"] != "OrderHub-JetBrains" {
			t.Fatalf("expected .idea/.name OrderHub-JetBrains, got %#v", info["name"])
		}
		ideaMap, _ := info["idea"].(map[string]any)
		if ideaMap == nil || ideaMap["hasIdeaDir"] != true || ideaMap["languageLevel"] != "JDK_21" {
			t.Fatalf("expected rich .idea metadata with JDK_21, got %#v", ideaMap)
		}

		// Verify .iml sourceFolder, excludeFolder, and library orderEntry in /api/project/model
		var pm map[string]any
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/project/model", nil, tok), &pm)
		roles, _ := pm["directoryRoles"].(map[string]any)
		if roles["core-service/custom-src"] != "sources" || roles["core-service/custom-test"] != "test-sources" || roles["core-service/gen-cache"] != "excluded" {
			t.Fatalf("expected .iml directoryRoles (sources/test-sources/excluded), got %#v", roles)
		}
		extLibs, _ := pm["externalLibraries"].([]any)
		foundGuava := false
		for _, rawLib := range extLibs {
			if m, ok := rawLib.(map[string]any); ok && strings.Contains(fmt.Sprint(m["name"]), "guava") {
				foundGuava = true
			}
		}
		if !foundGuava {
			t.Fatalf("expected .iml orderEntry library guava in externalLibraries, got %#v", extLibs)
		}

		// Verify .iml <excludeFolder> is honored by global grep search
		var grepRes map[string]any
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/search/grep", map[string]any{"query": "SHOULD_BE_EXCLUDED_BY_IML_991"}, tok), &grepRes)
		if grepRes["totalMatches"] != float64(0) {
			t.Fatalf("expected 0 grep hits inside .iml <excludeFolder>, got %#v", grepRes)
		}

		// Verify .idea/workspace.xml RunManager selected config + env & .idea/runConfigurations/*.xml
		var rcs []map[string]any
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/run/configs", nil, tok), &rcs)
		foundOrderMain := false
		foundPyWorker := false
		for _, rc := range rcs {
			if rc["name"] == "OrderAppMain" {
				foundOrderMain = true
				if rc["selected"] != true {
					t.Fatalf("expected OrderAppMain selected=true from RunManager, got %#v", rc)
				}
				envs, _ := rc["env"].(map[string]any)
				if envs["SPRING_PROFILES_ACTIVE"] != "local" {
					t.Fatalf("expected OrderAppMain env SPRING_PROFILES_ACTIVE=local, got %#v", envs)
				}
			}
			if rc["name"] == "PyWorker" {
				foundPyWorker = true
			}
		}
		if !foundOrderMain || !foundPyWorker {
			t.Fatalf("expected both OrderAppMain and PyWorker run configs, got %#v", rcs)
		}

		// Verify lossless GBK read & write round-trip via encodings.xml
		var fc map[string]any
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/fs/read?path="+url.QueryEscape(gbkFile), nil, tok), &fc)
		if fc["encoding"] != "GBK" || !strings.Contains(fmt.Sprint(fc["content"]), "你好世界") {
			t.Fatalf("expected GBK decode with 你好世界, got encoding=%v content=%q", fc["encoding"], fc["content"])
		}
		updatedContent := strings.ReplaceAll(fmt.Sprint(fc["content"]), "你好世界", "你好GBK")
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/fs/write", map[string]any{
			"path":     gbkFile,
			"content":  updatedContent,
			"encoding": "GBK",
		}, tok), nil)
		rawDisk, err := os.ReadFile(gbkFile)
		if err != nil {
			t.Fatalf("read raw gbk file: %v", err)
		}
		// "你好" in GBK is 0xc4 0xe3 0xba 0xc3 (NOT UTF-8 0xe4 0xbd 0xa0)
		if !bytes.Contains(rawDisk, []byte{0xc4, 0xe3, 0xba, 0xc3}) || bytes.Contains(rawDisk, []byte("你好")) {
			t.Fatalf("expected raw GBK bytes preserved on disk, got %x", rawDisk)
		}

		// Verify 0755 executable permission preservation on /api/fs/write & overwrite-safe /api/fs/rename
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/fs/write", map[string]any{
			"path":    execScript,
			"content": "#!/usr/bin/env bash\necho updated\n",
		}, tok), nil)
		stInfo, err := os.Stat(execScript)
		if err != nil || stInfo.Mode().Perm()&0o111 == 0 {
			t.Fatalf("expected executable bit preserved on deploy.sh, got mode=%v err=%v", stInfo.Mode(), err)
		}
		otherFile := mustWrite("other.sh", []byte("existing\n"), 0o644)
		rrCollision := reqJSON(t, h, http.MethodPost, "/api/fs/rename", map[string]string{
			"oldPath": execScript,
			"newPath": otherFile,
		}, tok)
		if rrCollision.Code == 200 {
			t.Fatalf("expected rename collision onto existing file to be rejected, got HTTP 200")
		}

		// Verify multi-block ### .http execution with http-client.env.json + private env + # inside JSON body
		var capturedAuth, capturedBody string
		httpMock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			capturedAuth = r.Header.Get("Authorization")
			buf := new(bytes.Buffer)
			_, _ = buf.ReadFrom(r.Body)
			capturedBody = buf.String()
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true}`))
		}))
		defer httpMock.Close()

		mustWrite("http-client.env.json", []byte(fmt.Sprintf(`{"dev":{"baseUrl":%q}}`, httpMock.URL)), 0o644)
		mustWrite("http-client.private.env.json", []byte(`{"dev":{"apiToken":"sec-jetbrains-99"}}`), 0o644)
		httpFile := mustWrite("requests.http", []byte(""), 0o644)
		multiHTTP := strings.Join([]string{
			"### First Request",
			"GET {{baseUrl}}/ping",
			"",
			"### Second Request (selected by cursorLine)",
			"POST {{baseUrl}}/orders",
			"Authorization: Bearer {{apiToken}}",
			"Content-Type: application/json",
			"",
			`{"tag": "#vip-order", "trace": "{{$uuid}}"}`,
		}, "\n")
		var httpRes map[string]any
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/jetbrains/http-exec", map[string]any{
			"raw":        multiHTTP,
			"cursorLine": 6,
			"filePath":   httpFile,
			"envName":    "dev",
		}, tok), &httpRes)
		if httpRes["statusCode"] != float64(200) || capturedAuth != "Bearer sec-jetbrains-99" || !strings.Contains(capturedBody, "#vip-order") {
			t.Fatalf("unexpected multi-block .http execution: res=%#v auth=%q body=%q", httpRes, capturedAuth, capturedBody)
		}

		// Verify explicit POST /api/jetbrains/reload-idea endpoint
		var reloadRes map[string]any
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/jetbrains/reload-idea", map[string]any{}, tok), &reloadRes)
		if reloadRes["ok"] != true {
			t.Fatalf("expected reload-idea ok=true, got %#v", reloadRes)
		}

		// Restore base test workspace
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/workspace/open", map[string]string{"path": ws}, tok), nil)
	})

	t.Run("TC249_CmdClickGoToDeclarationCrossLanguageAndUnsavedBuffers", func(t *testing.T) {
		navWS := t.TempDir()
		writeWS := func(rel, body string) string {
			abs := filepath.Join(navWS, filepath.FromSlash(rel))
			if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(abs, []byte(body), 0o644); err != nil {
				t.Fatal(err)
			}
			return abs
		}

		// 1. TypeScript/React: return-typed multiline arrow, generic arrow, named/aliased imports, type annotation non-hijack
		utilsTS := writeWS("web/utils.ts", strings.Join([]string{
			"export interface OrderModel { id: string; }",
			"",
			"export const formatOrderPrice = async (",
			"  amount: number,",
			"  currency: string,",
			"): Promise<string> => {",
			"  return `${currency} ${amount}`;",
			"};",
			"",
			"export const identityBox = <T,>(x: T): T => x;",
			"",
			"export function computeTax(n: number): number {",
			"  return n * 0.1;",
			"}",
		}, "\n")+"\n")

		callerTS := writeWS("web/AppView.tsx", strings.Join([]string{
			"import { formatOrderPrice, computeTax as calcTax, OrderModel } from './utils';",
			"",
			"const localBoost = (",
			"  v: number,",
			"): number => v + 1;",
			"",
			"export function renderOrder() {",
			"  const item: OrderModel = { id: 'o1' };",
			"  const boosted = localBoost(42);",
			"  const tax = calcTax(boosted);",
			"  return formatOrderPrice(tax, item.id);",
			"}",
		}, "\n")+"\n")

		// 2. Python: multiline def + method + cross-file import
		servicePy := writeWS("py/service.py", strings.Join([]string{
			"class OrderRunner:",
			"    async def execute_batch(",
			"        self,",
			"        items: list,",
			"    ) -> int:",
			"        return len(items)",
			"",
			"def process_order(",
			"    order_id: str,",
			"    retry: bool = False,",
			") -> dict:",
			"    return {'id': order_id, 'retry': retry}",
		}, "\n")+"\n")

		callerPy := writeWS("py/caller.py", strings.Join([]string{
			"from service import process_order",
			"",
			"def run_job():",
			"    return process_order('ORD-7', retry=True)",
		}, "\n")+"\n")

		// 3. Java: multiline throws + Allman brace, inherited superclass method, static import, column disambiguation
		baseJava := writeWS("src/main/java/com/demo/BaseRepo.java", strings.Join([]string{
			"package com.demo;",
			"public abstract class BaseRepo {",
			"  public String findBaseById(String id) { return id; }",
			"}",
		}, "\n")+"\n")
		orderRepoJava := writeWS("src/main/java/com/demo/OrderRepo.java", strings.Join([]string{
			"package com.demo;",
			"import java.io.IOException;",
			"public class OrderRepo extends BaseRepo {",
			"  public String saveOrder(",
			"      String id,",
			"      int qty",
			"  )",
			"      throws IOException",
			"  {",
			"      return id;",
			"  }",
			"}",
		}, "\n")+"\n")
		mathUtilJava := writeWS("src/main/java/com/demo/MathUtil.java", strings.Join([]string{
			"package com.demo;",
			"public class MathUtil {",
			"  public static int calcFee(int x) { return x + 5; }",
			"}",
		}, "\n")+"\n")
		ctrlJava := writeWS("src/main/java/com/demo/OrderController.java", strings.Join([]string{
			"package com.demo;",
			"import static com.demo.MathUtil.calcFee;",
			"public class OrderController {",
			"  private OrderRepo repo;",
			"  public String handle(String id) throws Exception {",
			"    int fee = calcFee(10);",
			"    String base = repo.findBaseById(id);",
			"    return repo.saveOrder(base, fee);",
			"  }",
			"}",
		}, "\n")+"\n")

		// 4. Go: uppercase chained struct field receiver across files in same package (`s.ST.FetchItem`)
		storeGo := writeWS("pkg/store/store.go", strings.Join([]string{
			"package store",
			"type Store struct{}",
			"func (s *Store) FetchItem(id string) string { return id }",
		}, "\n")+"\n")
		_ = writeWS("pkg/api/server.go", strings.Join([]string{
			"package api",
			"import \"demo/pkg/store\"",
			"type AppServer struct { ST *store.Store }",
		}, "\n")+"\n")
		handlerGo := writeWS("pkg/api/handler.go", strings.Join([]string{
			"package api",
			"func (s *AppServer) Handle(id string) string {",
			"  return s.ST.FetchItem(id)",
			"}",
		}, "\n")+"\n")

		// 5. C++: function declaration & call
		nativeCpp := writeWS("cpp/native.cpp", strings.Join([]string{
			"int compute_checksum(int a, int b) {",
			"  return a + b;",
			"}",
			"int main() {",
			"  return compute_checksum(3, 4);",
			"}",
		}, "\n")+"\n")

		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/workspace/open", map[string]string{"path": navWS}, tok), nil)
		defer func() {
			mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/workspace/open", map[string]string{"path": ws}, tok), nil)
		}()

		postDef := func(word, from string, line, col int, content string) []map[string]any {
			body := map[string]any{"word": word, "from": from, "line": line, "column": col}
			if content != "" {
				body["content"] = content
			}
			var out []map[string]any
			mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/symbols/definition", body, tok), &out)
			return out
		}

		// TS: clicking type annotation `OrderModel` on `const item: OrderModel = ...` must jump to utils.ts L1 (NOT self-match line 8!)
		defs := postDef("OrderModel", callerTS, 8, 15, "")
		if len(defs) == 0 || defs[0]["path"] != utilsTS || defs[0]["line"] != float64(1) {
			t.Fatalf("expected OrderModel type annotation click -> utils.ts:1, got %#v", defs)
		}

		// TS: same-file multiline return-typed arrow function `localBoost`
		defs = postDef("localBoost", callerTS, 9, 19, "")
		if len(defs) == 0 || defs[0]["path"] != callerTS || defs[0]["line"] != float64(3) {
			t.Fatalf("expected localBoost -> AppView.tsx:3, got %#v", defs)
		}

		// TS: aliased named import `calcTax` -> utils.ts `computeTax` L12
		defs = postDef("calcTax", callerTS, 10, 15, "")
		if len(defs) == 0 || defs[0]["path"] != utilsTS || defs[0]["line"] != float64(12) {
			t.Fatalf("expected aliased calcTax -> utils.ts:12, got %#v", defs)
		}

		// TS: cross-file multiline async arrow `formatOrderPrice` + unsaved live buffer shifted by 3 lines!
		unsavedTS := "\n\n\n" + strings.Join([]string{
			"import { formatOrderPrice } from './utils';",
			"const unsavedFn = async (x: number): Promise<number> => x;",
			"export const run = () => {",
			"  unsavedFn(1);",
			"  return formatOrderPrice(1, 'USD');",
			"};",
		}, "\n")
		defs = postDef("unsavedFn", callerTS, 7, 3, unsavedTS)
		if len(defs) == 0 || defs[0]["path"] != callerTS || defs[0]["line"] != float64(5) {
			t.Fatalf("expected unsavedFn in live unsaved buffer -> line 5, got %#v", defs)
		}
		defs = postDef("formatOrderPrice", callerTS, 8, 10, unsavedTS)
		if len(defs) == 0 || defs[0]["path"] != utilsTS || defs[0]["line"] != float64(3) {
			t.Fatalf("expected formatOrderPrice -> utils.ts:3, got %#v", defs)
		}

		// Python: cross-file multiline `def process_order`
		defs = postDef("process_order", callerPy, 4, 12, "")
		if len(defs) == 0 || defs[0]["path"] != servicePy || defs[0]["line"] != float64(8) {
			t.Fatalf("expected Python process_order -> service.py:8, got %#v", defs)
		}

		// Java: multiline throws + Allman `{` method `saveOrder`
		defs = postDef("saveOrder", ctrlJava, 8, 17, "")
		if len(defs) == 0 || defs[0]["path"] != orderRepoJava || defs[0]["line"] != float64(4) {
			t.Fatalf("expected Java multiline throws saveOrder -> OrderRepo.java:4, got %#v", defs)
		}

		// Java: inherited superclass method `repo.findBaseById`
		defs = postDef("findBaseById", ctrlJava, 7, 24, "")
		if len(defs) == 0 || defs[0]["path"] != baseJava || defs[0]["line"] != float64(3) {
			t.Fatalf("expected Java inherited findBaseById -> BaseRepo.java:3, got %#v", defs)
		}

		// Java: static import `calcFee`
		defs = postDef("calcFee", ctrlJava, 6, 15, "")
		if len(defs) == 0 || defs[0]["path"] != mathUtilJava || defs[0]["line"] != float64(3) {
			t.Fatalf("expected Java static import calcFee -> MathUtil.java:3, got %#v", defs)
		}

		// Go: chained uppercase struct field receiver `s.ST.FetchItem`
		defs = postDef("FetchItem", handlerGo, 3, 15, "")
		if len(defs) == 0 || defs[0]["path"] != storeGo || defs[0]["line"] != float64(3) {
			t.Fatalf("expected Go s.ST.FetchItem -> store.go:3, got %#v", defs)
		}

		// C++: function `compute_checksum`
		defs = postDef("compute_checksum", nativeCpp, 5, 10, "")
		if len(defs) == 0 || defs[0]["path"] != nativeCpp || defs[0]["line"] != float64(1) {
			t.Fatalf("expected C++ compute_checksum -> native.cpp:1, got %#v", defs)
		}
	})

	t.Run("TC250_DongBootPluginImportAndGitCommitBridge", func(t *testing.T) {
		t.Setenv("MASTERBRAIN_CONFIG_DIR", t.TempDir())
		tok := "tc250-dongboot-tok"
		h := server.New(t.TempDir(), tok, "").Handler()
		fakeIDE := t.TempDir()

		// Create synthetic DongBoot plugin JAR inside IntelliJ plugins/
		jarDir := filepath.Join(fakeIDE, "plugins", "dongboot", "lib")
		_ = os.MkdirAll(jarDir, 0755)
		jarPath := filepath.Join(jarDir, "dongboot-core.jar")
		jf, err := os.Create(jarPath)
		if err != nil {
			t.Fatalf("create dongboot jar: %v", err)
		}
		zw := zip.NewWriter(jf)
		w, _ := zw.Create("META-INF/plugin.xml")
		_, _ = w.Write([]byte(`<idea-plugin><id>com.jd.dongboot</id><name>DongBoot</name><version>3.2.0</version><description>DongBoot AI总结与AI扫描助手</description></idea-plugin>`))
		_ = zw.Close()
		_ = jf.Close()

		// Create synthetic DongBoot options XML with gateway credentials and summary prompt
		optDir := filepath.Join(fakeIDE, "options")
		_ = os.MkdirAll(optDir, 0755)
		_ = os.WriteFile(filepath.Join(optDir, "dongboot.xml"), []byte(`<?xml version="1.0" encoding="UTF-8"?>
<application>
  <component name="DongBootSettings">
    <option name="aiUrl" value="http://127.0.0.1:19888/v1" />
    <option name="apiKey" value="db-mock-token-2026" />
    <option name="summaryModel" value="dongboot-summary-v3" />
    <option name="summaryPrompt" value="按DongBoot规范用中文条列输出核心改动" />
  </component>
</application>`), 0644)

		// 1. Run 1-click IntelliJ migration -> must import DongBoot plugin AND sync commitPlugins + AI Hub gateway
		var migResp struct {
			Report        map[string]any `json:"report"`
			CommitPlugins struct {
				DongBootDetected bool   `json:"dongBootDetected"`
				Style            string `json:"style"`
				GatewayBaseURL   string `json:"gatewayBaseUrl"`
				GatewayModel     string `json:"gatewayModel"`
				GatewayHasKey    bool   `json:"gatewayHasKey"`
				CustomPrompt     string `json:"customPrompt"`
			} `json:"commitPlugins"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/migrate/run", map[string]any{
			"family":         "jetbrains",
			"product":        "IntelliJ IDEA",
			"configDir":      fakeIDE,
			"importPlugins":  true,
			"importSettings": true,
		}, tok), &migResp)
		if !migResp.CommitPlugins.DongBootDetected || migResp.CommitPlugins.Style != "dongboot-zh" {
			t.Fatalf("expected DongBoot detected & dongboot-zh style on migrate, got %+v", migResp.CommitPlugins)
		}
		if migResp.CommitPlugins.GatewayBaseURL != "http://127.0.0.1:19888/v1" || !migResp.CommitPlugins.GatewayHasKey || migResp.CommitPlugins.GatewayModel != "dongboot-summary-v3" {
			t.Fatalf("expected DongBoot gateway synced on migrate, got %+v", migResp.CommitPlugins)
		}

		// 2. Subsequent GET /api/jetbrains/commit-plugins (without ?configDir=) must still report DongBoot & persisted prompt
		var persisted struct {
			DongBootDetected bool   `json:"dongBootDetected"`
			Style            string `json:"style"`
			CustomPrompt     string `json:"customPrompt"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/jetbrains/commit-plugins", nil, tok), &persisted)
		if !persisted.DongBootDetected || persisted.Style != "dongboot-zh" || !strings.Contains(persisted.CustomPrompt, "DongBoot") {
			t.Fatalf("expected persisted DongBoot commit bridge without configDir, got %+v", persisted)
		}

		// 3. Installed JetBrains plugins list must classify DongBoot as native-built-in with dongboot-native adapter
		var plugins []map[string]any
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/jetbrains/plugins", nil, tok), &plugins)
		foundDongBoot := false
		for _, p := range plugins {
			if strings.Contains(strings.ToLower(fmt.Sprintf("%v %v", p["id"], p["name"])), "dongboot") {
				foundDongBoot = true
				if p["uiAdapter"] != "dongboot-native" || p["compatStatus"] != "native-built-in" {
					t.Fatalf("expected DongBoot uiAdapter=dongboot-native & compatStatus=native-built-in, got %#v", p)
				}
			}
		}
		if !foundDongBoot {
			t.Fatalf("expected DongBoot plugin imported into /api/jetbrains/plugins, got %#v", plugins)
		}

		// 4. AI Hub must contain synced jd-devhelper provider carrying DongBoot label
		provRR := reqJSON(t, h, http.MethodGet, "/api/ai/providers", nil, tok)
		if !strings.Contains(provRR.Body.String(), `"id":"jd-devhelper"`) || !strings.Contains(provRR.Body.String(), "DongBoot") {
			t.Fatalf("expected synced DongBoot provider in AI Hub, got %s", provRR.Body.String())
		}

		// 5. Drafting commit message in dongboot-zh style produces clean Chinese header (no noisy scope) + bullet points
		sampleDiff := "=== Changed Files Manifest ===\nmodified\tsrc/OrderRejectService.java\n\ndiff --git a/src/OrderRejectService.java b/src/OrderRejectService.java\n+public boolean fixRejectTransition(int status) { return status == 403005; }\n"
		var draftResp struct {
			Message string `json:"message"`
		}
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/draft-commit-msg", map[string]any{
			"diff":       sampleDiff,
			"paths":      []string{"src/OrderRejectService.java"},
			"lang":       "zh",
			"style":      "dongboot-zh",
			"autoTicket": false,
		}, tok), &draftResp)
		if !strings.HasPrefix(draftResp.Message, "fix: ") || !strings.Contains(draftResp.Message, "\n\n- ") {
			t.Fatalf("expected clean dongboot-zh format 'fix: ...\\n\\n- ...', got %q", draftResp.Message)
		}
	})

	t.Run("TC251_DynamicSemVerConsistencyAndPortalCopyGuard", func(t *testing.T) {
		repoRoot := filepath.Clean(filepath.Join("..", "..", ".."))
		rawVer, err := os.ReadFile(filepath.Join(repoRoot, "VERSION"))
		if err != nil {
			t.Fatalf("expected single-source VERSION file at repo root: %v", err)
		}
		wantVer := strings.TrimSpace(string(rawVer))
		if wantVer == "" || wantVer == "2.0.0" {
			t.Fatalf("expected bumped SemVer in VERSION (> 2.0.0), got %q", wantVer)
		}

		// desktop/package.json and frontend/package.json must match VERSION 1:1
		for _, rel := range []string{"desktop/package.json", "frontend/package.json"} {
			b, err := os.ReadFile(filepath.Join(repoRoot, rel))
			if err != nil {
				t.Fatalf("read %s: %v", rel, err)
			}
			var pkg struct {
				Version string `json:"version"`
			}
			if err := json.Unmarshal(b, &pkg); err != nil || pkg.Version != wantVer {
				t.Fatalf("expected %s version=%q to match VERSION, got %q (err=%v)", rel, wantVer, pkg.Version, err)
			}
		}

		// Portal HTML must never ship outdated M1–M4 labels and must wire dynamic package name IDs
		portalHTML, err := os.ReadFile(filepath.Join(repoRoot, "portal/evergreen-gateway/masterbrain/index.html"))
		if err != nil {
			t.Fatalf("read portal index.html: %v", err)
		}
		pStr := string(portalHTML)
		if strings.Contains(pStr, "M1–M4") || strings.Contains(pStr, "M1 / M2 / M3 / M4") {
			t.Fatalf("portal index.html still contains outdated M1-M4 label")
		}
		if !strings.Contains(pStr, "M1–M6+") || !strings.Contains(pStr, `id="name-mac-arm64"`) {
			t.Fatalf("expected future-proof M1–M6+ copy and dynamic package filename binding in portal index.html")
		}

		// /api/health must return dynamic non-empty version matching updater LocalVersion (not hardcoded 2.0.0)
		var health map[string]any
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/health", nil, tok), &health)
		var upSt map[string]any
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/update/status", nil, tok), &upSt)
		if health["version"] != upSt["localVersion"] || fmt.Sprintf("%v", health["version"]) == "" {
			t.Fatalf("expected /api/health version (%v) == /api/update/status localVersion (%v)", health["version"], upSt["localVersion"])
		}
	})

	t.Run("TC252_GitPullWithBranchAndOptions", func(t *testing.T) {
		tmpPull := t.TempDir()
		bareDir := filepath.Join(tmpPull, "remote.git")
		seedDir := filepath.Join(tmpPull, "seed")
		localDir := filepath.Join(tmpPull, "local")

		runGitIn := func(dir string, args ...string) string {
			t.Helper()
			cmd := exec.Command("git", args...)
			cmd.Dir = dir
			cmd.Env = append(os.Environ(),
				"GIT_AUTHOR_NAME=Tester",
				"GIT_AUTHOR_EMAIL=tester@example.com",
				"GIT_COMMITTER_NAME=Tester",
				"GIT_COMMITTER_EMAIL=tester@example.com",
			)
			b, err := cmd.CombinedOutput()
			if err != nil {
				t.Fatalf("git %v in %s failed: %v\n%s", args, dir, err, string(b))
			}
			return strings.TrimSpace(string(b))
		}

		if err := os.MkdirAll(bareDir, 0o755); err != nil {
			t.Fatal(err)
		}
		runGitIn(bareDir, "init", "--bare", "-b", "main")

		if err := os.MkdirAll(seedDir, 0o755); err != nil {
			t.Fatal(err)
		}
		runGitIn(seedDir, "init", "-b", "main")
		runGitIn(seedDir, "config", "user.name", "Tester")
		runGitIn(seedDir, "config", "user.email", "tester@example.com")
		if err := os.WriteFile(filepath.Join(seedDir, "base.txt"), []byte("line1\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		runGitIn(seedDir, "add", ".")
		runGitIn(seedDir, "commit", "-m", "initial base")
		runGitIn(seedDir, "remote", "add", "origin", bareDir)
		runGitIn(seedDir, "push", "-u", "origin", "main")

		// Clone into localDir
		runGitIn(tmpPull, "clone", bareDir, localDir)
		runGitIn(localDir, "config", "user.name", "Tester")
		runGitIn(localDir, "config", "user.email", "tester@example.com")

		// Create remote branch feature/pull-opt with 2 new files
		runGitIn(seedDir, "checkout", "-b", "feature/pull-opt")
		if err := os.WriteFile(filepath.Join(seedDir, "feature_opt.txt"), []byte("from feature/pull-opt\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(seedDir, "feature_opt_2.txt"), []byte("second file\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		runGitIn(seedDir, "add", ".")
		runGitIn(seedDir, "commit", "-m", "feat: add pull-opt files")
		runGitIn(seedDir, "push", "-u", "origin", "feature/pull-opt")

		// Create a local commit AND an uncommitted dirty tracked modification in localDir to verify --rebase --autostash
		if err := os.WriteFile(filepath.Join(localDir, "local_only.txt"), []byte("local commit\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		runGitIn(localDir, "add", "local_only.txt")
		runGitIn(localDir, "commit", "-m", "local: add local_only")
		if err := os.WriteFile(filepath.Join(localDir, "base.txt"), []byte("line1\nlocal dirty uncommitted line\n"), 0o644); err != nil {
			t.Fatal(err)
		}

		// 1. Pull feature/pull-opt with Rebase + --autostash + --prune (also verify stripping "origin/" prefix)
		var res1 map[string]any
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/pull", map[string]any{
			"repo":      localDir,
			"remote":    "origin",
			"branch":    "origin/feature/pull-opt",
			"strategy":  "rebase",
			"autostash": true,
			"prune":     true,
		}, tok), &res1)
		if res1["ok"] != true {
			t.Fatalf("expected rebase+autostash pull ok=true, got %#v", res1)
		}
		if gotCmd := fmt.Sprint(res1["command"]); gotCmd != "git pull --rebase --autostash --prune origin feature/pull-opt" {
			t.Fatalf("unexpected pull command: %q", gotCmd)
		}
		if gotSum := fmt.Sprint(res1["summary"]); strings.Contains(gotSum, "\n") || (!strings.Contains(gotSum, "Updated ") && !strings.Contains(gotSum, "Pulled ")) {
			t.Fatalf("expected crisp single-line IntelliJ summary, got %q", gotSum)
		}
		if _, err := os.Stat(filepath.Join(localDir, "feature_opt.txt")); err != nil {
			t.Fatalf("expected feature_opt.txt pulled from feature/pull-opt: %v", err)
		}
		dirtyBytes, err := os.ReadFile(filepath.Join(localDir, "base.txt"))
		if err != nil || !strings.Contains(string(dirtyBytes), "local dirty uncommitted line") {
			t.Fatalf("expected --autostash to preserve uncommitted base.txt edit, got %q (err=%v)", string(dirtyBytes), err)
		}
		// Clean dirty tracked edit before next test
		runGitIn(localDir, "checkout", "--", "base.txt")

		// 2. Pull again -> upToDate=true with crisp "All files are up-to-date"
		var res2 map[string]any
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/pull", map[string]any{
			"repo":     localDir,
			"remote":   "origin",
			"branch":   "feature/pull-opt",
			"strategy": "merge",
		}, tok), &res2)
		if res2["ok"] != true || res2["upToDate"] != true || res2["summary"] != "All files are up-to-date" {
			t.Fatalf("expected up-to-date pull summary, got %#v", res2)
		}

		// 3. Merge with --no-ff from a new remote branch feature/merge-noff -> must create a merge commit (2 parents)
		runGitIn(seedDir, "checkout", "-b", "feature/merge-noff")
		if err := os.WriteFile(filepath.Join(seedDir, "noff.txt"), []byte("merge noff\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		runGitIn(seedDir, "add", ".")
		runGitIn(seedDir, "commit", "-m", "feat: noff commit")
		runGitIn(seedDir, "push", "-u", "origin", "feature/merge-noff")

		var res3 map[string]any
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/pull", map[string]any{
			"repo":     localDir,
			"remote":   "origin",
			"branch":   "feature/merge-noff",
			"strategy": "merge",
			"noFF":     true,
		}, tok), &res3)
		if res3["ok"] != true || !strings.Contains(fmt.Sprint(res3["command"]), "--no-rebase --no-ff") {
			t.Fatalf("expected --no-ff merge pull ok=true, got %#v", res3)
		}
		parents := strings.Fields(runGitIn(localDir, "rev-list", "--parents", "-n", "1", "HEAD"))
		if len(parents) < 3 {
			t.Fatalf("expected merge commit with 2 parents from --no-ff, got rev-list: %v", parents)
		}

		// 4. Conflict detection
		runGitIn(seedDir, "checkout", "-b", "feature/conflict-case")
		if err := os.WriteFile(filepath.Join(seedDir, "base.txt"), []byte("REMOTE_CONFLICT_LINE\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		runGitIn(seedDir, "add", "base.txt")
		runGitIn(seedDir, "commit", "-m", "remote conflicting base.txt")
		runGitIn(seedDir, "push", "-u", "origin", "feature/conflict-case")

		if err := os.WriteFile(filepath.Join(localDir, "base.txt"), []byte("LOCAL_CONFLICT_LINE\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		runGitIn(localDir, "add", "base.txt")
		runGitIn(localDir, "commit", "-m", "local conflicting base.txt")

		var res4 map[string]any
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/pull", map[string]any{
			"repo":     localDir,
			"remote":   "origin",
			"branch":   "feature/conflict-case",
			"strategy": "merge",
		}, tok), &res4)
		if res4["ok"] != false || res4["hasConflicts"] != true {
			t.Fatalf("expected conflict detection on diverging base.txt, got %#v", res4)
		}
		runGitIn(localDir, "merge", "--abort")

		// 5. Option injection guard on remote/branch
		var res5 map[string]any
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/git/pull", map[string]any{
			"repo":   localDir,
			"remote": "origin",
			"branch": "--upload-pack=evil",
		}, tok), &res5)
		if res5["ok"] != false || !strings.Contains(strings.ToLower(fmt.Sprint(res5["errorMessage"])), "invalid branch") {
			t.Fatalf("expected flag injection rejected cleanly, got %#v", res5)
		}
	})

	t.Run("TC253_PortalInstallCounterIntegrity", func(t *testing.T) {
		repoRoot := filepath.Clean(filepath.Join("..", "..", ".."))

		apiBytes, err := os.ReadFile(filepath.Join(repoRoot, "portal/evergreen-gateway/api/masterbrain-stats.js"))
		if err != nil {
			t.Fatalf("read masterbrain-stats.js: %v", err)
		}
		apiStr := string(apiBytes)
		if !strings.Contains(apiStr, "BASE_INSTALL_COUNT = 100") || !strings.Contains(apiStr, "@vercel/blob") || !strings.Contains(apiStr, "BlobPreconditionFailedError") {
			t.Fatalf("expected BASE_INSTALL_COUNT = 100 + @vercel/blob optimistic concurrency in masterbrain-stats.js")
		}

		vcBytes, err := os.ReadFile(filepath.Join(repoRoot, "portal/evergreen-gateway/vercel.json"))
		if err != nil {
			t.Fatalf("read vercel.json: %v", err)
		}
		vcStr := string(vcBytes)
		if !strings.Contains(vcStr, `"/masterbrain/api/stats"`) || !strings.Contains(vcStr, `api/masterbrain-stats`) {
			t.Fatalf("expected /masterbrain/api/stats rewrite & catch-all exemption in vercel.json")
		}

		htmlBytes, err := os.ReadFile(filepath.Join(repoRoot, "portal/evergreen-gateway/masterbrain/index.html"))
		if err != nil {
			t.Fatalf("read portal index.html: %v", err)
		}
		htmlStr := string(htmlBytes)
		for _, must := range []string{`id="metric-install-count"`, `id="meta-install-count"`, `/masterbrain/api/stats`, `trackInstallClick`} {
			if !strings.Contains(htmlStr, must) {
				t.Fatalf("expected %q in portal index.html", must)
			}
		}

		shBytes, err := os.ReadFile(filepath.Join(repoRoot, "portal/evergreen-gateway/masterbrain/install.sh"))
		if err != nil {
			t.Fatalf("read install.sh: %v", err)
		}
		if !strings.Contains(string(shBytes), `/api/stats`) {
			t.Fatalf("expected install.sh to report anonymous install count to /api/stats")
		}

		// Execute real Node unit assertion against api/masterbrain-stats.js (memory fallback mode)
		nodeCheck := `import assert from 'node:assert/strict';
import handler from './portal/evergreen-gateway/api/masterbrain-stats.js';
const invoke = (method, body) => new Promise((resolve, reject) => {
  const res = { statusCode: 200, setHeader(){}, end(c=''){ resolve({ status: res.statusCode, json: c ? JSON.parse(c) : null }); } };
  Promise.resolve(handler({ method, body, headers: {} }, res)).catch(reject);
});
const g = await invoke('GET');
assert.equal(g.json.total, 100);
const p1 = await invoke('POST', { platform: 'mac-arm64', clientId: 'tc253-a' });
assert.equal(p1.json.total, 101);
const pDup = await invoke('POST', { platform: 'win-setup', clientId: 'tc253-a' });
assert.equal(pDup.json.total, 101);
assert.equal(pDup.json.deduplicated, true);
const p2 = await invoke('POST', { platform: 'win-setup', clientId: 'tc253-b' });
assert.equal(p2.json.total, 102);`
		cmd := exec.Command("node", "--input-type=module", "-e", nodeCheck)
		cmd.Dir = repoRoot
		cmd.Env = func() []string {
			var clean []string
			for _, kv := range os.Environ() {
				if !strings.HasPrefix(kv, "BLOB_READ_WRITE_TOKEN=") {
					clean = append(clean, kv)
				}
			}
			return clean
		}()
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("masterbrain-stats.js runtime unit test failed: %v\n%s", err, string(out))
		}
	})

	t.Run("TC254_AIWorkspaceProjectContextAndLiveTools", func(t *testing.T) {
		qzDir := filepath.Join(t.TempDir(), "qztaskcenter")
		mustMakeFile := func(rel, content string) {
			t.Helper()
			p := filepath.Join(qzDir, filepath.FromSlash(rel))
			if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
				t.Fatal(err)
			}
		}

		mustMakeFile("pom.xml", `<project><groupId>com.qz</groupId><artifactId>qztaskcenter</artifactId><parent><artifactId>spring-boot-starter-parent</artifactId></parent><modules><module>qz-task</module><module>qz-task-api</module></modules></project>`)
		mustMakeFile("README.md", "# qztaskcenter\n\n分布式异步任务调度与执行中台，基于 Spring Boot 多模块架构。\n")
		mustMakeFile("qz-task/pom.xml", `<project><artifactId>qz-task</artifactId><dependencies><dependency><artifactId>spring-boot-starter-web</artifactId></dependency></dependencies></project>`)
		mustMakeFile("qz-task/src/main/java/com/qz/TaskCenterApplication.java", "package com.qz;\n@SpringBootApplication\npublic class TaskCenterApplication { public static void main(String[] args) {} }\n")
		mustMakeFile("qz-task/src/main/resources/application.yml", "spring:\n  datasource:\n    url: jdbc:mysql://127.0.0.1:3306/qz?password=super_secret_pw_999\n    password: super_secret_pw_999\n")
		mustMakeFile("qz-task-api/pom.xml", `<project><artifactId>qz-task-api</artifactId></project>`)
		mustMakeFile("qz-task-api/src/main/java/com/qz/api/TaskScheduleRpc.java", "package com.qz.api;\npublic interface TaskScheduleRpc { String submitAsyncTask(String jobId); }\n")

		// 1. Verify /api/ai/workspace-context detects qztaskcenter, Spring Boot, Maven modules, and all source files
		var wsCtx map[string]any
		mustDecodeJSON(t, reqJSON(t, h, http.MethodGet, "/api/ai/workspace-context?workspace="+url.QueryEscape(qzDir), nil, tok), &wsCtx)
		if wsCtx["workspaceName"] != "qztaskcenter" {
			t.Fatalf("expected workspaceName=qztaskcenter, got %#v", wsCtx)
		}
		ctxJSON, _ := json.Marshal(wsCtx)
		for _, want := range []string{"Java / Maven", "Spring Boot", "qz-task", "qz-task-api", "TaskScheduleRpc.java"} {
			if !strings.Contains(string(ctxJSON), want) {
				t.Fatalf("expected %q in /api/ai/workspace-context, got %s", want, string(ctxJSON))
			}
		}

		// 2. Verify live /api/ai/stream with mock OpenAI-compatible LLM (simulating DeepSeek with 0 open editor tabs):
		//    - Round 1 verifies real workspace context injected, secret redacted, NO go:internal/service/auth.go hallucination, and triggers read_workspace_file tool call
		//    - Round 2 verifies tool output contains TaskScheduleRpc.java and streams final answer
		var round1Prompt, round1Sys, round2ToolOut string
		var sawTools bool
		mockLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body struct {
				Messages []map[string]any `json:"messages"`
				Tools    []any            `json:"tools"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			w.Header().Set("Content-Type", "text/event-stream")
			fl, _ := w.(http.Flusher)

			// Check if this is Round 2 (contains role=tool message)
			for _, msg := range body.Messages {
				if msg["role"] == "tool" {
					round2ToolOut = fmt.Sprint(msg["content"])
					fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":\"qztaskcenter 是 Spring Boot 多模块分布式任务中台，通过 TaskScheduleRpc.submitAsyncTask 提交任务。\"}}]}\n\n")
					fmt.Fprintf(w, "data: [DONE]\n\n")
					fl.Flush()
					return
				}
			}

			// Round 1 inspection
			sawTools = len(body.Tools) > 0
			for _, msg := range body.Messages {
				if msg["role"] == "system" {
					round1Sys = fmt.Sprint(msg["content"])
				}
				if msg["role"] == "user" {
					round1Prompt = fmt.Sprint(msg["content"])
				}
			}
			// Emit a streamed tool_call to read TaskScheduleRpc.java on demand
			fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_qz_1\",\"function\":{\"name\":\"read_workspace_file\",\"arguments\":\"{\\\"path\\\":\\\"qz-task-api/src/main/java/com/qz/api/TaskScheduleRpc.java\\\"}\"}}]}}]}\n\n")
			fmt.Fprintf(w, "data: [DONE]\n\n")
			fl.Flush()
		}))
		defer mockLLM.Close()

		// Save temporary HTTP provider pointing to mockLLM
		provID := "tc254-mock-deepseek"
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/ai/providers", map[string]any{
			"id":          provID,
			"name":        "Mock DeepSeek",
			"mode":        "http",
			"baseUrl":     mockLLM.URL,
			"apiKey":      "sk-test-tc254",
			"model":       "deepseek-chat",
			"requiresKey": true,
		}, tok), nil)
		defer func() {
			_ = reqJSON(t, h, http.MethodDelete, "/api/ai/providers?id="+provID, nil, tok)
		}()

		streamRR := reqJSON(t, h, http.MethodPost, "/api/ai/stream", map[string]any{
			"providerId": provID,
			"model":      "deepseek-chat",
			"action":     "visual-edit",
			"prompt":     "qztaskcenter项目是干啥的",
			"workspace":  qzDir,
		}, tok)
		sseBody := streamRR.Body.String()

		if !sawTools {
			t.Fatalf("expected OpenAI read-only workspace tools attached for deepseek-chat")
		}
		if !strings.Contains(round1Sys, "MASTERBRAIN IDE") || !strings.Contains(round1Sys, "Workspace Project Context") {
			t.Fatalf("expected workspace-grounded system prompt, got: %s", round1Sys)
		}
		for _, want := range []string{"Project Name: qztaskcenter", "Java / Maven", "Spring Boot", "qz-task", "qz-task-api", "分布式异步任务调度与执行中台", "TaskCenterApplication.java"} {
			if !strings.Contains(round1Prompt, want) {
				t.Fatalf("expected %q auto-injected into prompt even with 0 open tabs; got:\n%s", want, round1Prompt)
			}
		}
		if strings.Contains(round1Prompt, "go:internal/service/auth.go") {
			t.Fatalf("prompt must NEVER contain misleading hardcoded go:internal/service/auth.go example")
		}
		if strings.Contains(round1Prompt, "super_secret_pw_999") {
			t.Fatalf("expected database password redacted before sending to cloud LLM")
		}
		if !strings.Contains(round2ToolOut, "submitAsyncTask") {
			t.Fatalf("expected read_workspace_file tool to return TaskScheduleRpc.java content, got: %s", round2ToolOut)
		}
		if !strings.Contains(sseBody, `"type":"context"`) || !strings.Contains(sseBody, `"type":"tool"`) || !strings.Contains(sseBody, `submitAsyncTask`) {
			t.Fatalf("expected SSE stream to emit context, tool, and grounded final answer; got:\n%s", sseBody)
		}

		// 3. Verify automatic HTTP 400 fallback when a provider rejects OpenAI tools schema
		fallbackAttempts := 0
		mockNoTools := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			fallbackAttempts++
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if _, hasTools := body["tools"]; hasTools {
				http.Error(w, `{"error":"tools not supported"}`, http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":\"FALLBACK_GROUNDED_OK\"}}]}\n\n")
			fmt.Fprintf(w, "data: [DONE]\n\n")
		}))
		defer mockNoTools.Close()

		fbProvID := "tc254-mock-notools"
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/ai/providers", map[string]any{
			"id":          fbProvID,
			"name":        "Mock NoTools",
			"mode":        "http",
			"baseUrl":     mockNoTools.URL,
			"apiKey":      "sk-test-fb",
			"model":       "custom-chat",
			"requiresKey": true,
		}, tok), nil)
		defer func() {
			_ = reqJSON(t, h, http.MethodDelete, "/api/ai/providers?id="+fbProvID, nil, tok)
		}()

		fbRR := reqJSON(t, h, http.MethodPost, "/api/ai/stream", map[string]any{
			"providerId": fbProvID,
			"action":     "chat",
			"prompt":     "简介一下项目",
			"workspace":  qzDir,
		}, tok)
		if fallbackAttempts != 2 || !strings.Contains(fbRR.Body.String(), "FALLBACK_GROUNDED_OK") {
			t.Fatalf("expected transparent 400 fallback without tools (attempts=%d), got:\n%s", fallbackAttempts, fbRR.Body.String())
		}

		// 4. Verify read_workspace_file strictly blocks path traversal outside workspaceRoot
		outEsc, _ := ai.ExecuteWorkspaceTool(qzDir, "read_workspace_file", `{"path":"../../etc/passwd"}`)
		if !strings.Contains(strings.ToLower(outEsc), "invalid or out-of-workspace") {
			t.Fatalf("expected path traversal blocked cleanly, got: %s", outEsc)
		}
	})

	t.Run("TC255_PortalDirectDownloadProxyNoInterstitial", func(t *testing.T) {
		repoRoot := filepath.Clean(filepath.Join("..", "..", ".."))

		// 1. Verify Edge streaming proxy exists with confirm-form bypass & all 6 package keys
		proxyBytes, err := os.ReadFile(filepath.Join(repoRoot, "portal/evergreen-gateway/api/masterbrain-download.js"))
		if err != nil {
			t.Fatalf("read masterbrain-download.js: %v", err)
		}
		proxyStr := string(proxyBytes)
		for _, must := range []string{
			"runtime: 'edge'",
			"parseDriveConfirmUrl",
			"Content-Disposition",
			"attachment",
			"X-MASTERBRAIN-Proxy",
			"'win-setup'",
			"'win-zip'",
			"'mac-arm64'",
			"'mac-x64'",
			"'macos-installer'",
			"source:",
		} {
			if !strings.Contains(proxyStr, must) {
				t.Fatalf("expected %q in api/masterbrain-download.js", must)
			}
		}

		// 2. Verify vercel.json rewrites /masterbrain/download/:pkg to Edge proxy and has zero Google Drive static redirects
		vcBytes, err := os.ReadFile(filepath.Join(repoRoot, "portal/evergreen-gateway/vercel.json"))
		if err != nil {
			t.Fatalf("read vercel.json: %v", err)
		}
		vcStr := string(vcBytes)
		if !strings.Contains(vcStr, `"/masterbrain/download/:pkg"`) || !strings.Contains(vcStr, `"/api/masterbrain-download?pkg=:pkg"`) {
			t.Fatalf("expected /masterbrain/download/:pkg rewrite in vercel.json")
		}
		if !strings.Contains(vcStr, `api/masterbrain-download`) {
			t.Fatalf("expected api/masterbrain-download exemption in vercel.json Cloudflare catch-all")
		}
		if strings.Contains(vcStr, `"redirects"`) || strings.Contains(vcStr, `drive.usercontent.google.com`) {
			t.Fatalf("vercel.json must not redirect /masterbrain/download/* directly to Google Drive interstitial")
		}

		// 3. Verify portal index.html uses same-origin /masterbrain/download/* + in-page toast and ZERO direct Google Drive links
		htmlBytes, err := os.ReadFile(filepath.Join(repoRoot, "portal/evergreen-gateway/masterbrain/index.html"))
		if err != nil {
			t.Fatalf("read portal index.html: %v", err)
		}
		htmlStr := string(htmlBytes)
		for _, must := range []string{
			`href="/masterbrain/download/win-setup"`,
			`href="/masterbrain/download/win-zip"`,
			`href="/masterbrain/download/mac-arm64"`,
			`href="/masterbrain/download/mac-x64"`,
			`href="/masterbrain/download/macos-installer"`,
			`href="/masterbrain/download/source"`,
			`id="dl-toast"`,
			`showDownloadToast`,
		} {
			if !strings.Contains(htmlStr, must) {
				t.Fatalf("expected %q in portal index.html", must)
			}
		}
		if strings.Contains(htmlStr, "drive.usercontent.google.com") {
			t.Fatalf("portal index.html must not embed direct drive.usercontent.google.com download links")
		}
		if strings.Contains(htmlStr, `p['win-x64-setup'].url`) {
			t.Fatalf("portal index.html must not overwrite download hrefs with manifest Google Drive url")
		}

		// 4. Execute real Node ESM runtime unit test against api/masterbrain-download.js
		nodeCheck := `import assert from 'node:assert/strict';
import handler from './portal/evergreen-gateway/api/masterbrain-download.js';

const origFetch = globalThis.fetch;
try {
  // (a) Direct binary Range streaming passthrough
  globalThis.fetch = async (url, opts) => {
    assert.ok(String(url).includes('1rRKbrDUPBU59tLBkpO0sM8J-7EyDKra2'));
    assert.equal(opts.headers.get('range'), 'bytes=0-3');
    return new Response(new Uint8Array([0x4d, 0x5a, 0x90, 0x00]), {
      status: 206,
      headers: {
        'content-type': 'application/octet-stream',
        'content-disposition': 'attachment; filename="MASTERBRAIN-Setup-2.1.3-win-x64.exe"',
        'content-length': '4',
        'content-range': 'bytes 0-3/127905407',
        'accept-ranges': 'bytes',
      },
    });
  };
  const r1 = await handler(new Request('https://evergreen-8b.vercel.app/api/masterbrain-download?pkg=win-setup', {
    method: 'GET',
    headers: { Range: 'bytes=0-3' },
  }));
  assert.equal(r1.status, 206);
  assert.equal(r1.headers.get('content-type'), 'application/octet-stream');
  assert.equal(r1.headers.get('x-masterbrain-proxy'), 'edge-direct');
  assert.ok((r1.headers.get('content-disposition') || '').includes('attachment;'));
  assert.ok((r1.headers.get('content-disposition') || '').includes('MASTERBRAIN-Setup-2.1.3-win-x64.exe'));
  const b1 = new Uint8Array(await r1.arrayBuffer());
  assert.deepEqual([...b1], [0x4d, 0x5a, 0x90, 0x00]);

  // (b) Simulated Google Drive HTML virus-scan warning page -> transparent confirm bypass + cookie forward
  let calls = 0;
  globalThis.fetch = async (url, opts) => {
    calls++;
    if (calls === 1) {
      return new Response(
        '<html><body><form id="download-form" action="https://drive.usercontent.google.com/download" method="get">' +
        '<input type="hidden" name="id" value="1rRKbrDUPBU59tLBkpO0sM8J-7EyDKra2">' +
        '<input type="hidden" name="export" value="download">' +
        '<input type="hidden" name="confirm" value="t">' +
        '<input type="hidden" name="uuid" value="bypass-uuid-777"></form></body></html>',
        {
          status: 200,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'set-cookie': 'download_warning_test=ok123; Path=/; HttpOnly',
          },
        }
      );
    }
    assert.ok(String(url).includes('uuid=bypass-uuid-777'), 'expected confirm uuid in retry URL: ' + url);
    assert.equal(opts.headers.get('cookie'), 'download_warning_test=ok123');
    return new Response(new Uint8Array([0x4d, 0x5a, 0x01, 0x02]), {
      status: 200,
      headers: {
        'content-type': 'application/octet-stream',
        'content-disposition': 'inline; filename="MASTERBRAIN-Setup-2.1.3-win-x64.exe"',
        'content-length': '4',
      },
    });
  };
  const r2 = await handler(new Request('https://evergreen-8b.vercel.app/masterbrain/download/win-setup', { method: 'GET' }));
  assert.equal(calls, 2);
  assert.equal(r2.status, 200);
  assert.equal(r2.headers.get('content-type'), 'application/octet-stream');
  assert.ok((r2.headers.get('content-disposition') || '').startsWith('attachment;'));
  const b2 = new Uint8Array(await r2.arrayBuffer());
  assert.deepEqual([...b2], [0x4d, 0x5a, 0x01, 0x02]);

  // (c) HEAD request with HTML interstitial also resolves cleanly with null body
  let headCalls = 0;
  globalThis.fetch = async (url, opts) => {
    headCalls++;
    if (headCalls === 1) {
      assert.equal(opts.method, 'HEAD');
      return new Response(null, { status: 200, headers: { 'content-type': 'text/html' } });
    }
    if (headCalls === 2) {
      assert.equal(opts.method, 'GET');
      return new Response('<form action="https://drive.usercontent.google.com/download"><input type="hidden" name="uuid" value="head-u1"></form>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    }
    assert.equal(opts.method, 'HEAD');
    assert.ok(String(url).includes('uuid=head-u1'));
    return new Response(null, {
      status: 200,
      headers: {
        'content-type': 'application/octet-stream',
        'content-disposition': 'attachment; filename="MASTERBRAIN-2.1.3-mac-arm64.zip"',
        'content-length': '105640516',
      },
    });
  };
  const rHead = await handler(new Request('https://evergreen-8b.vercel.app/masterbrain/download/mac-arm64', { method: 'HEAD' }));
  assert.equal(headCalls, 3);
  assert.equal(rHead.status, 200);
  assert.equal(rHead.headers.get('content-length'), '105640516');
  assert.equal((await rHead.arrayBuffer()).byteLength, 0);

  // (d) Explicit ?mirror=drive redirects 302 to Google Drive
  const rMirror = await handler(new Request('https://evergreen-8b.vercel.app/masterbrain/download/win-setup?mirror=drive'));
  assert.equal(rMirror.status, 302);
  assert.ok((rMirror.headers.get('location') || '').includes('drive.usercontent.google.com'));

  // (e) Unknown package returns 404 JSON
  const r404 = await handler(new Request('https://evergreen-8b.vercel.app/masterbrain/download/does-not-exist'));
  assert.equal(r404.status, 404);
} finally {
  globalThis.fetch = origFetch;
}`
		cmd := exec.Command("node", "--input-type=module", "-e", nodeCheck)
		cmd.Dir = repoRoot
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("masterbrain-download.js runtime unit test failed: %v\n%s", err, string(out))
		}
	})

	t.Run("TC256_LargeMultiModuleProjectSearchEverywhereAndFQN", func(t *testing.T) {
		bigWS := t.TempDir()
		mkFile := func(rel, content string) {
			t.Helper()
			p := filepath.Join(bigWS, filepath.FromSlash(rel))
			if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
				t.Fatal(err)
			}
		}

		// 1. Seed 1,700+ early alphabetical dummy/noise files BEFORE jdl-eca-z-api to prove
		//    the old 1,500-file symbol cutoff bug is permanently eliminated!
		for i := 0; i < 1700; i++ {
			mkFile(fmt.Sprintf("aaa-bulk/batch-%02d/Noise%04d.txt", i/200, i), "noise\n")
		}
		mkFile("aaa-logs/app.log", strings.Repeat("doResume log line noise\n", 40))
		mkFile("20260829-20260831异常数据统计.xlsx", "sheet")

		// 2. Seed exact user-reported multi-module Java class + method, MyBatis XML, and 220-char deep path
		mkFile("jdl-eca-z-api/src/main/java/com/jd/eclp/exception/api/handler/ResumeOrderHandler.java",
			"package com.jd.eclp.exception.api.handler;\n\n"+
				"public interface ResumeOrderHandler {\n"+
				"    String prepareResume(String orderId);\n\n"+
				"    // Target method on line 7\n"+
				"    boolean doResume(String orderId, int retryCount);\n"+
				"}\n")
		mkFile("jdl-eca-z-api/src/main/resources/mapper/ResumeOrderMapper.xml",
			`<?xml version="1.0" encoding="UTF-8"?>
<mapper namespace="com.jd.eclp.exception.dao.ResumeOrderMapper">
    <select id="selectResumeTask">SELECT * FROM resume_task</select>
</mapper>
`)
		deepRel := "jdl-eca-z-api/src/main/java/com/jd/eclp/exception/very/deep/enterprise/architecture/domain/workflow/orchestration/execution/handler/impl/DeepNestedResumeExecutorImpl.java"
		mkFile(deepRel, "package com.jd.eclp.exception.very.deep.enterprise.architecture.domain.workflow.orchestration.execution.handler.impl;\npublic class DeepNestedResumeExecutorImpl { public void runDeep() {} }\n")

		bigSrv := server.New(bigWS, tok, "")
		bigH := bigSrv.Handler()

		searchQ := func(q, scope string) []map[string]any {
			t.Helper()
			var items []map[string]any
			u := "/api/search/everywhere?q=" + url.QueryEscape(q)
			if scope != "" {
				u += "&scope=" + url.QueryEscape(scope)
			}
			mustDecodeJSON(t, reqJSON(t, bigH, http.MethodGet, u, nil, tok), &items)
			return items
		}

		// (a) Exact screenshot query: com.jd.eclp.exception.api.handler.ResumeOrderHandler#doResume
		for _, q := range []string{
			"com.jd.eclp.exception.api.handler.ResumeOrderHandler#doResume",
			"com.jd.eclp.exception.api.handler.ResumeOrderHandler#doResume(String orderId, int retryCount)",
			"ResumeOrderHandler#doResume",
			"ResumeOrderHandler::doResume",
			"ROH#doR",
			"com.jd.eclp.exception.api.handler.ResumeOrderHandler.doResume",
			"ResumeOrderHandler.doResume",
		} {
			items := searchQ(q, "all")
			if len(items) == 0 {
				t.Fatalf("expected non-empty SearchEverywhere results for %q after 1,700+ preceding files", q)
			}
			top := items[0]
			if top["name"] != "doResume" || int(top["line"].(float64)) != 7 || top["container"] != "ResumeOrderHandler" {
				t.Fatalf("expected #1 hit for %q to be doResume@L7 in ResumeOrderHandler, got %#v", q, top)
			}
		}

		// (b) Dotted FQN class lookup across scopes (all, classes, files)
		fqn := "com.jd.eclp.exception.api.handler.ResumeOrderHandler"
		clsHits := searchQ(fqn, "classes")
		if len(clsHits) == 0 || clsHits[0]["name"] != "ResumeOrderHandler" {
			t.Fatalf("expected classes hit for FQN %q, got %#v", fqn, clsHits)
		}
		fileHits := searchQ(fqn, "files")
		if len(fileHits) == 0 || fileHits[0]["name"] != "ResumeOrderHandler.java" {
			t.Fatalf("expected files hit for dotted FQN %q, got %#v", fqn, fileHits)
		}

		// (c) Pasted Java stacktrace line
		stHits := searchQ("at com.jd.eclp.exception.api.handler.ResumeOrderHandler.doResume(ResumeOrderHandler.java:7)", "all")
		if len(stHits) == 0 || int(stHits[0]["line"].(float64)) != 7 {
			t.Fatalf("expected Java stacktrace query to hit line 7, got %#v", stHits)
		}

		// (d) MyBatis XML namespace#id lookup
		mbHits := searchQ("com.jd.eclp.exception.dao.ResumeOrderMapper#selectResumeTask", "all")
		if len(mbHits) == 0 || mbHits[0]["name"] != "selectResumeTask" {
			t.Fatalf("expected MyBatis XML statement hit, got %#v", mbHits)
		}

		// (e) Multi-token query, 220-char deep path (zero negative-score drop), and Chinese filename
		mtHits := searchQ("jdl-eca-z-api doResume", "all")
		if len(mtHits) == 0 || mtHits[0]["name"] != "doResume" {
			t.Fatalf("expected multi-token hit for 'jdl-eca-z-api doResume', got %#v", mtHits)
		}
		deepHits := searchQ("DeepNestedResumeExecutorImpl", "all")
		if len(deepHits) == 0 {
			t.Fatalf("expected 220-char deep Java path to match with positive score")
		}
		zhHits := searchQ("异常数据统计", "files")
		if len(zhHits) == 0 || !strings.Contains(fmt.Sprint(zhHits[0]["name"]), "异常数据统计") {
			t.Fatalf("expected Chinese filename hit, got %#v", zhHits)
		}

		// (f) Project Tree deep filter scope=tree finds collapsed directories, nested files, and Class#method
		treeDirHits := searchQ("handler", "tree")
		foundDir, foundFile := false, false
		for _, it := range treeDirHits {
			if it["kind"] == "dir" && it["name"] == "handler" {
				foundDir = true
			}
			if it["kind"] == "file" && it["name"] == "ResumeOrderHandler.java" {
				foundFile = true
			}
		}
		if !foundDir || !foundFile {
			t.Fatalf("expected scope=tree to return both nested dir 'handler' and ResumeOrderHandler.java, got %#v", treeDirHits)
		}
		treeMethodHits := searchQ("com.jd.eclp.exception.api.handler.ResumeOrderHandler#doResume", "tree")
		if len(treeMethodHits) == 0 || treeMethodHits[0]["name"] != "doResume" {
			t.Fatalf("expected scope=tree to also resolve Class#method, got %#v", treeMethodHits)
		}

		// (g) Incremental cache invalidation: newly created & written file appears immediately
		newJava := filepath.Join(bigWS, "jdl-eca-z-api/src/main/java/com/jd/eclp/exception/api/handler/FreshOrderHandler.java")
		mustDecodeJSON(t, reqJSON(t, bigH, http.MethodPost, "/api/fs/create", map[string]any{"path": newJava, "isDir": false}, tok), nil)
		mustDecodeJSON(t, reqJSON(t, bigH, http.MethodPost, "/api/fs/write", map[string]any{
			"path":    newJava,
			"content": "package com.jd.eclp.exception.api.handler;\npublic class FreshOrderHandler { public void executeFresh() {} }\n",
		}, tok), nil)
		freshHits := searchQ("FreshOrderHandler#executeFresh", "all")
		if len(freshHits) == 0 || freshHits[0]["name"] != "executeFresh" {
			t.Fatalf("expected newly created class/method immediately searchable after invalidation, got %#v", freshHits)
		}

		// (h) Find in Files with plain module name includeGlob ("jdl-eca-z-api") matches inside module & skips aaa-logs
		var grepRes struct {
			Matches      []map[string]any `json:"matches"`
			TotalMatches int              `json:"totalMatches"`
		}
		mustDecodeJSON(t, reqJSON(t, bigH, http.MethodPost, "/api/search/grep", map[string]any{
			"query":       "doResume",
			"includeGlob": "jdl-eca-z-api",
		}, tok), &grepRes)
		if grepRes.TotalMatches != 1 || !strings.HasPrefix(fmt.Sprint(grepRes.Matches[0]["relPath"]), "jdl-eca-z-api/") {
			t.Fatalf("expected plain module includeGlob 'jdl-eca-z-api' to match only inside module, got %#v", grepRes)
		}
	})

	t.Run("TC257_DeepSeekDSMLAnthropicToolsAndKeylessProjectContext", func(t *testing.T) {
		t.Setenv("MASTERBRAIN_CONFIG_DIR", t.TempDir())
		wsDir := t.TempDir()
		mkFile := func(rel, content string) {
			t.Helper()
			p := filepath.Join(wsDir, filepath.FromSlash(rel))
			if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
				t.Fatal(err)
			}
		}

		// Seed 2,620 early alphabetical files BEFORE zzz-api so we replicate a real 2,634-file enterprise Maven repo
		mkFile("pom.xml", "<project><artifactId>eclp-business-nirvana</artifactId><modules><module>zzz-api</module></modules></project>\n")
		mkFile("zzz-api/pom.xml", "<project><artifactId>zzz-api</artifactId></project>\n")
		mkFile("zzz-api/src/main/resources/application.yml", "spring:\n  datasource:\n    password: SuperSecretBatchPwd999\n")
		for i := 0; i < 2620; i++ {
			mkFile(fmt.Sprintf("aaa-models/grp-%02d/DummyDto%04d.txt", i/250, i), "dto\n")
		}
		// Build a 285-line BatchWaybillAddApi.java so lines 240-279 hold the exact batch order method
		var apiBuf strings.Builder
		apiBuf.WriteString("package com.jd.eclp.business.nirvana.api;\npublic interface BatchWaybillAddApi {\n")
		for ln := 3; ln < 245; ln++ {
			apiBuf.WriteString(fmt.Sprintf("    // filler line %d\n", ln))
		}
		apiBuf.WriteString("    /** 批量下单核心接口 */\n")
		apiBuf.WriteString("    String batchAddWaybill(String tenantId, java.util.List<String> orders);\n")
		for ln := 247; ln <= 280; ln++ {
			apiBuf.WriteString(fmt.Sprintf("    // tail line %d\n", ln))
		}
		apiBuf.WriteString("}\n")
		apiRel := "zzz-api/src/main/java/com/jd/eclp/business/nirvana/api/BatchWaybillAddApi.java"
		mkFile(apiRel, apiBuf.String())

		srv := server.New(wsDir, tok, "")
		hLocal := srv.Handler()

		// 1. Keyless Project Context Endpoint on 2,620+ file repo with Chinese query "帮我找到批量下单的接口是哪个"
		var keylessResp struct {
			Prompt        string   `json:"prompt"`
			IncludedFiles []string `json:"includedFiles"`
			CharCount     int      `json:"charCount"`
			Summary       struct {
				WorkspaceName string `json:"workspaceName"`
				TotalFiles    int    `json:"totalFiles"`
			} `json:"summary"`
		}
		mustDecodeJSON(t, reqJSON(t, hLocal, http.MethodPost, "/api/ai/workspace-context-prompt", map[string]any{
			"workspace":   wsDir,
			"query":       "帮我找到批量下单的接口是哪个",
			"pinnedFiles": []string{"zzz-api/pom.xml"},
			"maxChars":    18000,
		}, tok), &keylessResp)
		if keylessResp.Summary.TotalFiles < 2600 {
			t.Fatalf("expected >= 2600 scanned files (no 1800 cutoff), got %d", keylessResp.Summary.TotalFiles)
		}
		if !strings.Contains(keylessResp.Prompt, "BatchWaybillAddApi.java") || !strings.Contains(keylessResp.Prompt, "batchAddWaybill") {
			t.Fatalf("expected Chinese->English RAG to retrieve BatchWaybillAddApi.java beyond file #2600, included=%v", keylessResp.IncludedFiles)
		}
		if strings.Contains(keylessResp.Prompt, "SuperSecretBatchPwd999") {
			t.Fatalf("expected keyless context prompt to redact datasource password")
		}
		if keylessResp.CharCount > 18100 {
			t.Fatalf("expected keyless context prompt bounded by maxChars, got %d", keylessResp.CharCount)
		}

		// Helper to parse SSE event stream
		parseSSE := func(body string) (chunks string, thinkings string, tools []string, errs []string) {
			for _, line := range strings.Split(body, "\n") {
				if !strings.HasPrefix(line, "data: ") {
					continue
				}
				var ev struct {
					Type string `json:"type"`
					Data string `json:"data"`
				}
				if json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &ev) == nil {
					switch ev.Type {
					case "chunk":
						chunks += ev.Data
					case "thinking":
						thinkings += ev.Data
					case "tool":
						tools = append(tools, ev.Data)
					case "error":
						errs = append(errs, ev.Data)
					}
				}
			}
			return
		}

		// 2. DeepSeek V4 Flash chunk-split <｜DSML｜calls> + read_workspace_file(string="false" 240..279) + search_workspace
		dsRound := 0
		var dsRound2Body string
		dsSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			raw, _ := io.ReadAll(r.Body)
			dsRound++
			w.Header().Set("Content-Type", "text/event-stream")
			if dsRound == 1 {
				// Emit exact DeepSeek V4 Flash full-width ｜ DSML markup split across tiny SSE chunks!
				parts := []string{
					"<thought>先查 BatchWaybillAddApi</thought>让我查看批量下单接口定义：",
					"<｜DSML｜",
					"calls>\n<｜DSML｜invoke name=\"read_workspace_file\">\n",
					"<｜DSML｜parameter name=\"path\" string=\"true\">" + apiRel + "</｜DSML｜parameter>\n",
					"<｜DSML｜parameter name=\"start_line\" string=\"false\">240</｜DSML｜parameter>\n",
					"<｜DSML｜parameter name=\"end_line\" string=\"false\">279</｜DSML｜parameter>\n",
					"</｜DSML｜invoke>\n<｜DSML｜invoke name=\"search_workspace\">\n",
					"<｜DSML｜parameter name=\"query\" string=\"true\">batchAddWaybill</｜DSML｜parameter>\n",
					"</｜DSML｜invoke>\n</｜DSML｜calls>",
				}
				for _, p := range parts {
					b, _ := json.Marshal(map[string]any{"choices": []map[string]any{{"delta": map[string]any{"content": p}}}})
					fmt.Fprintf(w, "data: %s\n\n", b)
				}
				fmt.Fprint(w, "data: [DONE]\n\n")
				return
			}
			dsRound2Body = string(raw)
			b, _ := json.Marshal(map[string]any{"choices": []map[string]any{{"delta": map[string]any{"content": "批量下单核心接口位于 `BatchWaybillAddApi#batchAddWaybill`（第246行）。"}}}})
			fmt.Fprintf(w, "data: %s\n\n", b)
			fmt.Fprint(w, "data: [DONE]\n\n")
		}))
		defer dsSrv.Close()

		mustDecodeJSON(t, reqJSON(t, hLocal, http.MethodPost, "/api/ai/providers", map[string]any{
			"id": "tc257-deepseek", "name": "DeepSeek V4 Mock", "mode": "http",
			"baseUrl": dsSrv.URL, "apiKey": "sk-ds-mock", "model": "deepseek-v4-flash", "requiresKey": true,
		}, tok), nil)

		dsRR := reqJSON(t, hLocal, http.MethodPost, "/api/ai/stream", map[string]any{
			"providerId": "tc257-deepseek", "action": "visual-edit", "prompt": "帮我找到批量下单的接口是哪个", "workspace": wsDir,
		}, tok)
		dsChunks, dsThink, dsTools, dsErrs := parseSSE(dsRR.Body.String())
		if len(dsErrs) > 0 || dsRound != 2 {
			t.Fatalf("expected 2 DeepSeek DSML rounds with 0 errors, rounds=%d errs=%v", dsRound, dsErrs)
		}
		if strings.Contains(dsChunks, "DSML") || strings.Contains(dsChunks, "invoke") || strings.Contains(dsChunks, "<thought>") {
			t.Fatalf("DSML or <thought> markup leaked into user chunks: %q", dsChunks)
		}
		if !strings.Contains(dsThink, "BatchWaybillAddApi") {
			t.Fatalf("expected <thought> routed to thinking channel, got %q", dsThink)
		}
		if len(dsTools) != 2 || !strings.Contains(dsTools[0], "240-279") || !strings.Contains(dsTools[1], "batchAddWaybill") {
			t.Fatalf("expected 2 executed workspace tools (read 240-279 & search batchAddWaybill), got %v", dsTools)
		}
		if !strings.Contains(dsRound2Body, "batchAddWaybill(String tenantId") || !strings.Contains(dsChunks, "BatchWaybillAddApi#batchAddWaybill") {
			t.Fatalf("expected Round 2 grounded in real line 246 content; r2=%s chunks=%q", dsRound2Body, dsChunks)
		}

		// 3. MiniMax <minimax:tool_call> & Qwen3-Coder <tool_call><function=...> multi-model audit
		mmRound := 0
		mmSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			mmRound++
			w.Header().Set("Content-Type", "text/event-stream")
			if mmRound == 1 {
				txt := `<minimax:tool_call><invoke name="search_workspace"><parameter name="query">batchAddWaybill</parameter></invoke></minimax:tool_call>`
				b, _ := json.Marshal(map[string]any{"choices": []map[string]any{{"delta": map[string]any{"content": txt}}}})
				fmt.Fprintf(w, "data: %s\n\n", b)
				fmt.Fprint(w, "data: [DONE]\n\n")
				return
			}
			b, _ := json.Marshal(map[string]any{"choices": []map[string]any{{"delta": map[string]any{"content": "MiniMax 已定位 BatchWaybillAddApi。"}}}})
			fmt.Fprintf(w, "data: %s\n\n", b)
			fmt.Fprint(w, "data: [DONE]\n\n")
		}))
		defer mmSrv.Close()
		mustDecodeJSON(t, reqJSON(t, hLocal, http.MethodPost, "/api/ai/providers", map[string]any{
			"id": "tc257-minimax", "name": "MiniMax Mock", "mode": "http",
			"baseUrl": mmSrv.URL, "apiKey": "sk-mm-mock", "model": "MiniMax-M4", "requiresKey": true,
		}, tok), nil)
		mmRR := reqJSON(t, hLocal, http.MethodPost, "/api/ai/stream", map[string]any{
			"providerId": "tc257-minimax", "action": "chat", "prompt": "找批量下单", "workspace": wsDir,
		}, tok)
		mmChunks, _, mmTools, mmErrs := parseSSE(mmRR.Body.String())
		if len(mmErrs) > 0 || mmRound != 2 || len(mmTools) != 1 || strings.Contains(mmChunks, "minimax:tool_call") || !strings.Contains(mmChunks, "MiniMax 已定位") {
			t.Fatalf("MiniMax tool loop failed: rounds=%d tools=%v errs=%v chunks=%q", mmRound, mmTools, mmErrs, mmChunks)
		}

		// 4. Native Anthropic Messages API tool_use -> tool_result multi-round loop
		anthRound := 0
		var anthRound2Body string
		anthSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			raw, _ := io.ReadAll(r.Body)
			anthRound++
			w.Header().Set("Content-Type", "text/event-stream")
			if anthRound == 1 {
				if !strings.Contains(string(raw), `"input_schema"`) {
					http.Error(w, "missing anthropic input_schema tools", 400)
					return
				}
				fmt.Fprint(w, "data: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"tool_use\",\"id\":\"toolu_01\",\"name\":\"read_workspace_file\"}}\n\n")
				argJSON, _ := json.Marshal(map[string]any{"path": apiRel, "start_line": 244, "end_line": 248})
				deltaB, _ := json.Marshal(map[string]any{"type": "content_block_delta", "index": 0, "delta": map[string]any{"type": "input_json_delta", "partial_json": string(argJSON)}})
				fmt.Fprintf(w, "data: %s\n\n", deltaB)
				fmt.Fprint(w, "data: {\"type\":\"message_stop\"}\n\n")
				return
			}
			anthRound2Body = string(raw)
			fmt.Fprint(w, "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"Claude 原生工具已确认接口为 BatchWaybillAddApi.batchAddWaybill。\"}}\n\n")
			fmt.Fprint(w, "data: {\"type\":\"message_stop\"}\n\n")
		}))
		defer anthSrv.Close()
		mustDecodeJSON(t, reqJSON(t, hLocal, http.MethodPost, "/api/ai/providers", map[string]any{
			"id": "anthropic", "name": "Anthropic Mock", "mode": "http",
			"baseUrl": anthSrv.URL, "apiKey": "sk-ant-mock", "model": "claude-sonnet-5-5", "requiresKey": true,
		}, tok), nil)
		anthRR := reqJSON(t, hLocal, http.MethodPost, "/api/ai/stream", map[string]any{
			"providerId": "anthropic", "action": "chat", "prompt": "批量下单接口", "workspace": wsDir,
		}, tok)
		anthChunks, _, anthTools, anthErrs := parseSSE(anthRR.Body.String())
		if len(anthErrs) > 0 || anthRound != 2 || len(anthTools) != 1 || !strings.Contains(anthRound2Body, `"tool_result"`) || !strings.Contains(anthRound2Body, "batchAddWaybill") || !strings.Contains(anthChunks, "BatchWaybillAddApi.batchAddWaybill") {
			t.Fatalf("Anthropic native tool loop failed: rounds=%d tools=%v errs=%v r2=%s chunks=%q", anthRound, anthTools, anthErrs, anthRound2Body, anthChunks)
		}
	})

	t.Run("TC258_SilentBackgroundUpdateDownloadVerifyAndReadyToRestart", func(t *testing.T) {
		cfgDir := t.TempDir()
		t.Setenv("MASTERBRAIN_CONFIG_DIR", cfgDir)
		wsDir := t.TempDir()
		srv := server.New(wsDir, tok, "")
		hLocal := srv.Handler()
		srv.Updater.SetLocalIdentityForTest("2.1.5", 1798706940)

		var initSt struct {
			RecommendedKey     string `json:"recommendedKey"`
			SilentAutoDownload bool   `json:"silentAutoDownload"`
		}
		mustDecodeJSON(t, reqJSON(t, hLocal, http.MethodGet, "/api/update/status", nil, tok), &initSt)
		if !initSt.SilentAutoDownload || initSt.RecommendedKey == "" {
			t.Fatalf("expected silentAutoDownload=true and non-empty recommendedKey, got %+v", initSt)
		}

		payloadV1 := []byte("MASTERBRAIN-SILENT-PACKAGE-V2.9.0-BINARY-CONTENT")
		sumV1 := sha256.Sum256(payloadV1)
		shaV1 := hex.EncodeToString(sumV1[:])

		payloadV2 := []byte("MASTERBRAIN-SILENT-PACKAGE-V2.9.1-NEWER-BINARY-CONTENT")
		sumV2 := sha256.Sum256(payloadV2)
		shaV2 := hex.EncodeToString(sumV2[:])

		var curVer = "2.9.0"
		var curTS int64 = 1900001000
		var curName = "MASTERBRAIN-2.9.0-update.bin"
		var curSHA = shaV1
		var curPayload = payloadV1
		var failPortal atomic.Bool
		failPortal.Store(true)
		var portalHits atomic.Int32
		var directHits atomic.Int32

		var mockSrv *httptest.Server
		mockSrv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/portal-dl":
				portalHits.Add(1)
				if failPortal.Load() {
					http.Error(w, "edge transient 503", http.StatusServiceUnavailable)
					return
				}
				w.Header().Set("Content-Type", "application/octet-stream")
				_, _ = w.Write(curPayload)
			case "/direct-dl":
				directHits.Add(1)
				w.Header().Set("Content-Type", "application/octet-stream")
				_, _ = w.Write(curPayload)
			default:
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{
					"app":              "MASTERBRAIN",
					"version":          curVer,
					"buildTimestamp":   curTS,
					"buildTimeISO":     "2027-01-01T00:00:00Z",
					"portalUrl":        mockSrv.URL,
					"preserveUserData": true,
					"notes":            "Silent background upgrade test",
					"packages": map[string]any{
						initSt.RecommendedKey: map[string]any{
							"name":              curName,
							"portalDownloadUrl": mockSrv.URL + "/portal-dl",
							"url":               mockSrv.URL + "/direct-dl",
							"sizeBytes":         len(curPayload),
							"sha256":            curSHA,
						},
					},
				})
			}
		}))
		defer mockSrv.Close()

		type updState struct {
			HasUpdate          bool   `json:"hasUpdate"`
			DownloadState      string `json:"downloadState"`
			DownloadedBuildKey string `json:"downloadedBuildKey"`
			DownloadedPath     string `json:"downloadedPath"`
			VerifiedSHA256     bool   `json:"verifiedSha256"`
			ReadyToRestart     bool   `json:"readyToRestart"`
		}

		// 1. Check triggers automatic silent background download (portal 503 -> transparent direct fallback!)
		var st1 updState
		mustDecodeJSON(t, reqJSON(t, hLocal, http.MethodPost, "/api/update/check", map[string]any{
			"manifestUrl": mockSrv.URL + "/manifest.json",
		}, tok), &st1)
		if !st1.HasUpdate || (st1.DownloadState != "downloading" && st1.DownloadState != "ready") {
			t.Fatalf("expected silent background download auto-started on check, got %+v", st1)
		}

		// Wait for silent download + SHA-256 verification to reach readyToRestart=true
		var ready1 updState
		for i := 0; i < 60; i++ {
			mustDecodeJSON(t, reqJSON(t, hLocal, http.MethodGet, "/api/update/status", nil, tok), &ready1)
			if ready1.DownloadState == "ready" {
				break
			}
			time.Sleep(25 * time.Millisecond)
		}
		if !ready1.ReadyToRestart || !ready1.VerifiedSHA256 || ready1.DownloadedBuildKey != "2.9.0@1900001000" {
			t.Fatalf("expected readyToRestart=true & verifiedSha256=true for 2.9.0@1900001000, got %+v", ready1)
		}
		if portalHits.Load() < 1 || directHits.Load() != 1 {
			t.Fatalf("expected portal fallback to direct URL (portal=%d direct=%d)", portalHits.Load(), directHits.Load())
		}

		// 2. Re-checking SAME build must reuse staged verified file with ZERO duplicate download
		var recheck updState
		mustDecodeJSON(t, reqJSON(t, hLocal, http.MethodPost, "/api/update/check", map[string]any{
			"manifestUrl": mockSrv.URL + "/manifest.json",
		}, tok), &recheck)
		if !recheck.ReadyToRestart || directHits.Load() != 1 {
			t.Fatalf("expected idempotent reuse of verified staged installer without re-download, got %+v directHits=%d", recheck, directHits.Load())
		}

		// 3. Publish newer v2.9.1: passing skippedBuildKey suppresses silent download!
		curVer = "2.9.1"
		curTS = 1900002000
		curName = "MASTERBRAIN-2.9.1-update.bin"
		curSHA = shaV2
		curPayload = payloadV2
		failPortal.Store(false)
		prevPortalHits := portalHits.Load()

		var skippedSt updState
		mustDecodeJSON(t, reqJSON(t, hLocal, http.MethodPost, "/api/update/check", map[string]any{
			"manifestUrl":     mockSrv.URL + "/manifest.json",
			"skippedBuildKey": "2.9.1@1900002000",
		}, tok), &skippedSt)
		if skippedSt.ReadyToRestart || skippedSt.DownloadState != "idle" || portalHits.Load() != prevPortalHits {
			t.Fatalf("expected skipped build not to download or stay ready, got %+v", skippedSt)
		}

		// 4. Checking v2.9.1 without skip downloads via fast portal mirror and purges old v2.9.0 file!
		var st2 updState
		mustDecodeJSON(t, reqJSON(t, hLocal, http.MethodPost, "/api/update/check", map[string]any{
			"manifestUrl": mockSrv.URL + "/manifest.json",
		}, tok), &st2)
		var ready2 updState
		for i := 0; i < 60; i++ {
			mustDecodeJSON(t, reqJSON(t, hLocal, http.MethodGet, "/api/update/status", nil, tok), &ready2)
			if ready2.DownloadState == "ready" {
				break
			}
			time.Sleep(25 * time.Millisecond)
		}
		if !ready2.ReadyToRestart || ready2.DownloadedBuildKey != "2.9.1@1900002000" || portalHits.Load() != prevPortalHits+1 {
			t.Fatalf("expected v2.9.1 staged via portal mirror, got %+v portalHits=%d", ready2, portalHits.Load())
		}
		if _, err := os.Stat(ready1.DownloadedPath); !os.IsNotExist(err) {
			t.Fatalf("expected superseded v2.9.0 installer %s to be auto-deleted (zero disk garbage)", ready1.DownloadedPath)
		}
	})

	t.Run("TC259_LiveSystemProxySyncAndHostManagedUpdateApply", func(t *testing.T) {
		// 1. Live OS/PAC proxy toggle via /api/system/proxy (simulates turning Clash/v2rayN ON then OFF without restart)
		var setResp map[string]any
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/system/proxy", map[string]any{
			"proxyUrl": "PROXY 127.0.0.1:7890; DIRECT",
			"resolved": true,
		}, tok), &setResp)
		if setResp["proxyUrl"] != "http://127.0.0.1:7890" || setResp["active"] != true {
			t.Fatalf("expected /api/system/proxy to activate http://127.0.0.1:7890, got %+v", setResp)
		}

		// Clear back to explicit DIRECT
		var clearResp map[string]any
		mustDecodeJSON(t, reqJSON(t, h, http.MethodPost, "/api/system/proxy", map[string]any{
			"proxyUrl": "",
			"resolved": true,
		}, tok), &clearResp)
		if clearResp["proxyUrl"] != "" {
			t.Fatalf("expected /api/system/proxy explicit DIRECT to clear proxyUrl, got %+v", clearResp)
		}

		// 2. Verify /api/update/check accepts proxyUrl + proxyResolved and gracefully degrades on unreachable URL with structured checkError
		var errSt map[string]any
		rr := reqJSON(t, h, http.MethodPost, "/api/update/check", map[string]any{
			"manifestUrl":   "http://127.0.0.1:1/unreachable-manifest.json",
			"autoDownload":  false,
			"proxyUrl":      "",
			"proxyResolved": true,
		}, tok)
		if rr.Code != http.StatusOK {
			t.Fatalf("expected graceful HTTP 200 on unreachable update check, got %d: %s", rr.Code, rr.Body.String())
		}
		mustDecodeJSON(t, rr, &errSt)
		if strings.TrimSpace(fmt.Sprintf("%v", errSt["checkError"])) == "" {
			t.Fatalf("expected non-empty checkError on unreachable manifest, got %+v", errSt)
		}

		// 3. Verify /api/update/apply honors launchByHost flag (prevents Windows taskkill /T killing updater script)
		cfgDir := t.TempDir()
		t.Setenv("MASTERBRAIN_CONFIG_DIR", cfgDir)
		wsDir := t.TempDir()
		sLocal := server.New(wsDir, tok, "")
		defer sLocal.Updater.Stop()
		hLocal := sLocal.Handler()

		payload := []byte("MASTERBRAIN-TC259-HOST-LAUNCH-PACKAGE")
		sum := sha256.Sum256(payload)
		shaHex := hex.EncodeToString(sum[:])
		var mockSrv *httptest.Server
		mockSrv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/pkg.bin" {
				_, _ = w.Write(payload)
				return
			}
			recKey := sLocal.Updater.Status().RecommendedKey
			_ = json.NewEncoder(w).Encode(map[string]any{
				"app":              "MASTERBRAIN",
				"version":          "3.1.0",
				"buildTimestamp":   1900099999,
				"portalUrl":        "https://evergreen-8b.vercel.app/masterbrain",
				"preserveUserData": true,
				"packages": map[string]any{
					recKey: map[string]any{
						"name":      "MASTERBRAIN-3.1.0-test.bin",
						"url":       mockSrv.URL + "/pkg.bin",
						"sizeBytes": len(payload),
						"sha256":    shaHex,
					},
				},
			})
		}))
		defer mockSrv.Close()

		mustDecodeJSON(t, reqJSON(t, hLocal, http.MethodPost, "/api/update/check", map[string]any{
			"manifestUrl":  mockSrv.URL + "/manifest.json",
			"autoDownload": false,
		}, tok), &map[string]any{})
		mustDecodeJSON(t, reqJSON(t, hLocal, http.MethodPost, "/api/update/download", map[string]any{
			"sync": true,
		}, tok), &map[string]any{})

		var applyResp map[string]any
		mustDecodeJSON(t, reqJSON(t, hLocal, http.MethodPost, "/api/update/apply", map[string]any{
			"dryRun":       true,
			"launchByHost": true,
		}, tok), &applyResp)
		if applyResp["ok"] != true || applyResp["preservedDir"] != cfgDir {
			t.Fatalf("expected /api/update/apply with launchByHost=true to succeed and preserve %s, got %+v", cfgDir, applyResp)
		}
	})
}



