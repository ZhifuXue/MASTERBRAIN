package db

import (
	"context"
	"database/sql"
	"encoding/csv"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	_ "github.com/go-sql-driver/mysql"
	_ "github.com/jackc/pgx/v5/stdlib"
	_ "modernc.org/sqlite"
)

type ConnectionConfig struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Driver   string `json:"driver"` // "sqlite", "postgres", "mysql"
	Host     string `json:"host,omitempty"`
	Port     int    `json:"port,omitempty"`
	Database string `json:"database"` // file path for sqlite, db name for pg/mysql
	Username string `json:"username,omitempty"`
	Password string `json:"password,omitempty"`
	SSLMode  string `json:"sslMode,omitempty"`
	ReadOnly bool   `json:"readOnly,omitempty"`
	Color    string `json:"color,omitempty"`
}

type TableInfo struct {
	Schema string `json:"schema"`
	Name   string `json:"name"`
	Type   string `json:"type"` // TABLE, VIEW
}

type ColumnInfo struct {
	Name       string `json:"name"`
	Type       string `json:"type"`
	Nullable   bool   `json:"nullable"`
	PrimaryKey bool   `json:"primaryKey"`
	DefaultVal string `json:"defaultVal,omitempty"`
}

type SchemaTree struct {
	ConnectionID string                  `json:"connectionId"`
	Driver       string                  `json:"driver"`
	Database     string                  `json:"database"`
	Tables       []TableInfo             `json:"tables"`
	Columns      map[string][]ColumnInfo `json:"columns,omitempty"`
}

type QueryResult struct {
	Columns      []string        `json:"columns"`
	ColumnTypes  []string        `json:"columnTypes"`
	Rows         [][]interface{} `json:"rows"`
	RowCount     int             `json:"rowCount"`
	AffectedRows int64           `json:"affectedRows"`
	DurationMs   int64           `json:"durationMs"`
	IsSelect     bool            `json:"isSelect"`
	Truncated    bool            `json:"truncated"`
	Message      string          `json:"message,omitempty"`
}

type RowEditRequest struct {
	ConnectionID string                 `json:"connectionId"`
	Schema       string                 `json:"schema"`
	Table        string                 `json:"table"`
	Op           string                 `json:"op"` // "update", "insert", "delete"
	Keys         map[string]interface{} `json:"keys"`
	Values       map[string]interface{} `json:"values"`
}

type Manager struct {
	mu         sync.RWMutex
	configPath string
	configs    []ConnectionConfig
	pools      map[string]*sql.DB
}

func NewManager(configDir string) *Manager {
	m := &Manager{
		configPath: filepath.Join(configDir, "datasources.json"),
		pools:      make(map[string]*sql.DB),
	}
	m.load()
	return m
}

func (m *Manager) load() {
	data, err := os.ReadFile(m.configPath)
	if err != nil {
		return
	}
	_ = json.Unmarshal(data, &m.configs)
}

func (m *Manager) save() {
	data, err := json.MarshalIndent(m.configs, "", "  ")
	if err == nil {
		_ = os.WriteFile(m.configPath, data, 0600)
	}
}

func (m *Manager) ListConnections() []ConnectionConfig {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]ConnectionConfig, len(m.configs))
	copy(out, m.configs)
	return out
}

func normalizeDriver(drv string) string {
	switch strings.ToLower(strings.TrimSpace(drv)) {
	case "mysql", "mariadb":
		return "mysql"
	case "redis", "rediss":
		return "redis"
	case "elasticsearch", "es", "elastic", "opensearch":
		return "elasticsearch"
	case "postgres", "postgresql", "pg", "pgx":
		return "postgres"
	case "sqlite", "sqlite3":
		return "sqlite"
	default:
		return strings.ToLower(strings.TrimSpace(drv))
	}
}

func defaultPortForDriver(drv string) int {
	switch normalizeDriver(drv) {
	case "mysql":
		return 3306
	case "redis":
		return 6379
	case "elasticsearch":
		return 9200
	case "postgres":
		return 5432
	default:
		return 0
	}
}

func (m *Manager) SaveConnection(cfg ConnectionConfig) (ConnectionConfig, error) {
	if strings.TrimSpace(cfg.Driver) == "" {
		if strings.TrimSpace(cfg.Host) != "" {
			cfg.Driver = "mysql"
		} else {
			cfg.Driver = "sqlite"
		}
	}
	cfg.Driver = normalizeDriver(cfg.Driver)
	if cfg.Port == 0 {
		cfg.Port = defaultPortForDriver(cfg.Driver)
	}
	if cfg.Driver == "redis" && strings.TrimSpace(cfg.Database) == "" {
		cfg.Database = "0"
	}
	if strings.TrimSpace(cfg.Name) == "" {
		if cfg.Driver == "redis" {
			host := cfg.Host
			if host == "" {
				host = "127.0.0.1"
			}
			cfg.Name = fmt.Sprintf("Redis · %s:%d/db%d", host, cfg.Port, parseRedisDBIndex(cfg.Database))
		} else if cfg.Driver == "elasticsearch" {
			host := cfg.Host
			if host == "" {
				host = "127.0.0.1"
			}
			cfg.Name = fmt.Sprintf("Elasticsearch · %s:%d", host, cfg.Port)
		} else if cfg.Database != "" {
			cfg.Name = fmt.Sprintf("%s (%s)", filepath.Base(cfg.Database), cfg.Driver)
		} else if cfg.Host != "" {
			cfg.Name = fmt.Sprintf("%s · %s:%d", strings.ToUpper(cfg.Driver), cfg.Host, cfg.Port)
		} else {
			return cfg, errors.New("connection name is required")
		}
	}
	if cfg.ID == "" {
		cfg.ID = fmt.Sprintf("ds-%d", time.Now().UnixNano())
	}
	m.mu.Lock()
	defer m.mu.Unlock()

	// Close existing cached pool if reconfigured
	if old, ok := m.pools[cfg.ID]; ok {
		_ = old.Close()
		delete(m.pools, cfg.ID)
	}

	found := false
	for i := range m.configs {
		if m.configs[i].ID == cfg.ID {
			m.configs[i] = cfg
			found = true
			break
		}
	}
	if !found {
		m.configs = append(m.configs, cfg)
	}
	m.save()
	return cfg, nil
}

// UpsertImportedConnection saves an imported database connection without duplicating identical targets,
// and enriches an existing connection if newly discovered metadata fills in missing username/password/sslMode/readOnly.
// Returns (savedConfig, wasNewlyAdded, err).
func (m *Manager) UpsertImportedConnection(cfg ConnectionConfig) (ConnectionConfig, bool, error) {
	if strings.TrimSpace(cfg.Driver) == "" {
		if strings.TrimSpace(cfg.Host) != "" {
			cfg.Driver = "mysql"
		} else {
			cfg.Driver = "sqlite"
		}
	}
	cfg.Driver = normalizeDriver(cfg.Driver)
	if cfg.Port == 0 {
		cfg.Port = defaultPortForDriver(cfg.Driver)
	}
	if cfg.Driver == "redis" && strings.TrimSpace(cfg.Database) == "" {
		cfg.Database = "0"
	}
	if strings.TrimSpace(cfg.Name) == "" {
		if cfg.Database != "" {
			cfg.Name = fmt.Sprintf("%s · %s", strings.ToUpper(cfg.Driver), filepath.Base(cfg.Database))
		} else if cfg.Host != "" {
			cfg.Name = fmt.Sprintf("%s · %s:%d", strings.ToUpper(cfg.Driver), cfg.Host, cfg.Port)
		} else {
			return cfg, false, errors.New("connection name is required")
		}
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	norm := func(s string) string { return strings.ToLower(strings.TrimSpace(s)) }
	for i := range m.configs {
		cur := &m.configs[i]
		sameEndpoint := norm(cur.Driver) == norm(cfg.Driver) &&
			norm(cur.Host) == norm(cfg.Host) &&
			cur.Port == cfg.Port &&
			norm(cur.Database) == norm(cfg.Database)
		if !sameEndpoint {
			continue
		}
		sameUser := norm(cur.Username) == norm(cfg.Username)
		canEnrichEmptyUser := cur.Username == "" && cfg.Username != ""
		if !sameUser && !canEnrichEmptyUser {
			continue
		}
		changed := false
		if cur.Username == "" && cfg.Username != "" {
			cur.Username = cfg.Username
			changed = true
		}
		if cur.Password == "" && cfg.Password != "" {
			cur.Password = cfg.Password
			changed = true
		}
		if cur.SSLMode == "" && cfg.SSLMode != "" {
			cur.SSLMode = cfg.SSLMode
			changed = true
		}
		if !cur.ReadOnly && cfg.ReadOnly {
			cur.ReadOnly = true
			changed = true
		}
		if changed {
			if old, ok := m.pools[cur.ID]; ok {
				_ = old.Close()
				delete(m.pools, cur.ID)
			}
			m.save()
		}
		return *cur, false, nil
	}

	if cfg.ID == "" {
		cfg.ID = fmt.Sprintf("ds-%d", time.Now().UnixNano())
	}
	m.configs = append(m.configs, cfg)
	m.save()
	return cfg, true, nil
}

func (m *Manager) DeleteConnection(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if old, ok := m.pools[id]; ok {
		_ = old.Close()
		delete(m.pools, id)
	}
	var kept []ConnectionConfig
	for _, c := range m.configs {
		if c.ID != id {
			kept = append(kept, c)
		}
	}
	m.configs = kept
	m.save()
	return nil
}

func buildDSN(cfg ConnectionConfig) (string, string, error) {
	switch strings.ToLower(cfg.Driver) {
	case "sqlite", "sqlite3":
		if cfg.Database == "" {
			return "", "", errors.New("sqlite database file path is required")
		}
		return "sqlite", cfg.Database, nil
	case "postgres", "postgresql", "pgx":
		port := cfg.Port
		if port == 0 {
			port = 5432
		}
		host := cfg.Host
		if host == "" {
			host = "127.0.0.1"
		}
		ssl := cfg.SSLMode
		if ssl == "" {
			ssl = "disable"
		}
		u := &url.URL{
			Scheme: "postgres",
			Host:   fmt.Sprintf("%s:%d", host, port),
			Path:   cfg.Database,
		}
		if cfg.Username != "" {
			if cfg.Password != "" {
				u.User = url.UserPassword(cfg.Username, cfg.Password)
			} else {
				u.User = url.User(cfg.Username)
			}
		}
		q := u.Query()
		q.Set("sslmode", ssl)
		u.RawQuery = q.Encode()
		return "pgx", u.String(), nil
	case "mysql", "mariadb":
		port := cfg.Port
		if port == 0 {
			port = 3306
		}
		host := cfg.Host
		if host == "" {
			host = "127.0.0.1"
		}
		dsn := fmt.Sprintf("%s:%s@tcp(%s:%d)/%s?parseTime=true&multiStatements=true&timeout=10s",
			cfg.Username, cfg.Password, host, port, cfg.Database)
		return "mysql", dsn, nil
	default:
		return "", "", fmt.Errorf("unsupported driver: %s", cfg.Driver)
	}
}

func (m *Manager) getConfig(id string) (ConnectionConfig, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	for _, c := range m.configs {
		if c.ID == id {
			return c, nil
		}
	}
	return ConnectionConfig{}, fmt.Errorf("connection not found: %s", id)
}

func (m *Manager) getPool(id string) (*sql.DB, ConnectionConfig, error) {
	cfg, err := m.getConfig(id)
	if err != nil {
		return nil, cfg, err
	}
	m.mu.RLock()
	pool, ok := m.pools[id]
	m.mu.RUnlock()
	if ok {
		return pool, cfg, nil
	}

	drv, dsn, err := buildDSN(cfg)
	if err != nil {
		return nil, cfg, err
	}
	db, err := sql.Open(drv, dsn)
	if err != nil {
		return nil, cfg, err
	}
	db.SetMaxOpenConns(4)
	db.SetMaxIdleConns(2)
	db.SetConnMaxLifetime(10 * time.Minute)

	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		return nil, cfg, err
	}

	m.mu.Lock()
	m.pools[id] = db
	m.mu.Unlock()
	return db, cfg, nil
}

func (m *Manager) TestConnection(cfg ConnectionConfig) (string, error) {
	switch normalizeDriver(cfg.Driver) {
	case "redis":
		return testRedisConnection(cfg)
	case "elasticsearch":
		return testElasticsearchConnection(cfg)
	}
	drv, dsn, err := buildDSN(cfg)
	if err != nil {
		return "", err
	}
	db, err := sql.Open(drv, dsn)
	if err != nil {
		return "", err
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if err := db.PingContext(ctx); err != nil {
		return "", err
	}
	var ver string
	switch strings.ToLower(cfg.Driver) {
	case "sqlite", "sqlite3":
		_ = db.QueryRowContext(ctx, "SELECT sqlite_version()").Scan(&ver)
		return "SQLite " + ver, nil
	case "postgres", "postgresql", "pgx":
		_ = db.QueryRowContext(ctx, "SELECT version()").Scan(&ver)
		return ver, nil
	case "mysql", "mariadb":
		_ = db.QueryRowContext(ctx, "SELECT VERSION()").Scan(&ver)
		return "MySQL/MariaDB " + ver, nil
	}
	return "Connected", nil
}

func (m *Manager) IntrospectSchema(id string) (*SchemaTree, error) {
	cfgRaw, err := m.getConfig(id)
	if err != nil {
		return nil, err
	}
	switch normalizeDriver(cfgRaw.Driver) {
	case "redis":
		return introspectRedisSchema(id, cfgRaw)
	case "elasticsearch":
		return introspectElasticsearchSchema(id, cfgRaw)
	}
	pool, cfg, err := m.getPool(id)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	tree := &SchemaTree{
		ConnectionID: id,
		Driver:       cfg.Driver,
		Database:     cfg.Database,
		Tables:       []TableInfo{},
		Columns:      map[string][]ColumnInfo{},
	}

	switch strings.ToLower(cfg.Driver) {
	case "sqlite", "sqlite3":
		rows, err := pool.QueryContext(ctx, `SELECT name, UPPER(type) FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY type, name`)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		for rows.Next() {
			var t TableInfo
			t.Schema = "main"
			if err := rows.Scan(&t.Name, &t.Type); err == nil {
				tree.Tables = append(tree.Tables, t)
			}
		}
		for _, t := range tree.Tables {
			cols, err := m.GetColumns(id, t.Schema, t.Name)
			if err == nil {
				tree.Columns[t.Name] = cols
			}
		}

	case "postgres", "postgresql", "pgx":
		rows, err := pool.QueryContext(ctx, `
			SELECT table_schema, table_name, table_type
			FROM information_schema.tables
			WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
			ORDER BY table_schema, table_name`)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		for rows.Next() {
			var t TableInfo
			if err := rows.Scan(&t.Schema, &t.Name, &t.Type); err == nil {
				if strings.Contains(strings.ToUpper(t.Type), "VIEW") {
					t.Type = "VIEW"
				} else {
					t.Type = "TABLE"
				}
				tree.Tables = append(tree.Tables, t)
			}
		}

	case "mysql", "mariadb":
		rows, err := pool.QueryContext(ctx, `
			SELECT table_schema, table_name, table_type
			FROM information_schema.tables
			WHERE table_schema = DATABASE()
			ORDER BY table_name`)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		for rows.Next() {
			var t TableInfo
			if err := rows.Scan(&t.Schema, &t.Name, &t.Type); err == nil {
				if strings.Contains(strings.ToUpper(t.Type), "VIEW") {
					t.Type = "VIEW"
				} else {
					t.Type = "TABLE"
				}
				tree.Tables = append(tree.Tables, t)
			}
		}
	}
	return tree, nil
}

var identSafe = regexp.MustCompile(`^[A-Za-z0-9_.\-$ ]+$`)

func quoteIdent(driver, name string) string {
	switch strings.ToLower(driver) {
	case "mysql", "mariadb":
		return "`" + strings.ReplaceAll(name, "`", "``") + "`"
	default:
		return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
	}
}

func (m *Manager) GetColumns(id, schema, table string) ([]ColumnInfo, error) {
	cfgRaw, err := m.getConfig(id)
	if err != nil {
		return nil, err
	}
	switch normalizeDriver(cfgRaw.Driver) {
	case "redis":
		return getRedisKeyColumns(cfgRaw, table)
	case "elasticsearch":
		return getElasticsearchColumns(cfgRaw, table)
	}
	pool, cfg, err := m.getPool(id)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	var cols []ColumnInfo
	switch strings.ToLower(cfg.Driver) {
	case "sqlite", "sqlite3":
		rows, err := pool.QueryContext(ctx, fmt.Sprintf("PRAGMA table_info(%s)", quoteIdent("sqlite", table)))
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		for rows.Next() {
			var cid int
			var name, ctype string
			var notnull, pk int
			var dflt sql.NullString
			if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err == nil {
				cols = append(cols, ColumnInfo{
					Name:       name,
					Type:       ctype,
					Nullable:   notnull == 0,
					PrimaryKey: pk > 0,
					DefaultVal: dflt.String,
				})
			}
		}
	case "postgres", "postgresql", "pgx":
		if schema == "" {
			schema = "public"
		}
		rows, err := pool.QueryContext(ctx, `
			SELECT c.column_name, c.data_type, c.is_nullable, COALESCE(c.column_default, ''),
			       EXISTS (
			           SELECT 1 FROM information_schema.table_constraints tc
			           JOIN information_schema.key_column_usage kcu
			             ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
			           WHERE tc.constraint_type = 'PRIMARY KEY'
			             AND tc.table_schema = c.table_schema AND tc.table_name = c.table_name
			             AND kcu.column_name = c.column_name
			       ) AS is_pk
			FROM information_schema.columns c
			WHERE c.table_schema = $1 AND c.table_name = $2
			ORDER BY c.ordinal_position`, schema, table)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		for rows.Next() {
			var c ColumnInfo
			var nullable string
			if err := rows.Scan(&c.Name, &c.Type, &nullable, &c.DefaultVal, &c.PrimaryKey); err == nil {
				c.Nullable = strings.EqualFold(nullable, "YES")
				cols = append(cols, c)
			}
		}
	case "mysql", "mariadb":
		rows, err := pool.QueryContext(ctx, `
			SELECT column_name, column_type, is_nullable, column_key, COALESCE(column_default, '')
			FROM information_schema.columns
			WHERE table_schema = DATABASE() AND table_name = ?
			ORDER BY ordinal_position`, table)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		for rows.Next() {
			var c ColumnInfo
			var nullable, key string
			if err := rows.Scan(&c.Name, &c.Type, &nullable, &key, &c.DefaultVal); err == nil {
				c.Nullable = strings.EqualFold(nullable, "YES")
				c.PrimaryKey = key == "PRI"
				cols = append(cols, c)
			}
		}
	}
	return cols, nil
}

func (m *Manager) GetDDL(id, schema, table string) (string, error) {
	cfgRaw, err := m.getConfig(id)
	if err != nil {
		return "", err
	}
	switch normalizeDriver(cfgRaw.Driver) {
	case "redis":
		return getRedisKeyDDL(cfgRaw, table)
	case "elasticsearch":
		return getElasticsearchDDL(cfgRaw, table)
	}
	pool, cfg, err := m.getPool(id)
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	switch strings.ToLower(cfg.Driver) {
	case "sqlite", "sqlite3":
		var ddl sql.NullString
		err := pool.QueryRowContext(ctx, `SELECT sql FROM sqlite_master WHERE name = ?`, table).Scan(&ddl)
		return ddl.String, err
	case "mysql", "mariadb":
		var tbl, ddl string
		err := pool.QueryRowContext(ctx, fmt.Sprintf("SHOW CREATE TABLE %s", quoteIdent("mysql", table))).Scan(&tbl, &ddl)
		return ddl, err
	case "postgres", "postgresql", "pgx":
		cols, err := m.GetColumns(id, schema, table)
		if err != nil {
			return "", err
		}
		var sb strings.Builder
		sb.WriteString(fmt.Sprintf("CREATE TABLE %s.%s (\n", quoteIdent("postgres", schema), quoteIdent("postgres", table)))
		var pks []string
		for i, c := range cols {
			sb.WriteString(fmt.Sprintf("    %s %s", quoteIdent("postgres", c.Name), c.Type))
			if !c.Nullable {
				sb.WriteString(" NOT NULL")
			}
			if c.DefaultVal != "" {
				sb.WriteString(" DEFAULT " + c.DefaultVal)
			}
			if c.PrimaryKey {
				pks = append(pks, quoteIdent("postgres", c.Name))
			}
			if i < len(cols)-1 || len(pks) > 0 {
				sb.WriteString(",")
			}
			sb.WriteByte('\n')
		}
		if len(pks) > 0 {
			sb.WriteString(fmt.Sprintf("    PRIMARY KEY (%s)\n", strings.Join(pks, ", ")))
		}
		sb.WriteString(");")
		return sb.String(), nil
	}
	return "", errors.New("unsupported driver")
}

func (m *Manager) ExecuteQuery(id, query string, maxRows int) (*QueryResult, error) {
	cfgRaw, err := m.getConfig(id)
	if err != nil {
		return nil, err
	}
	switch normalizeDriver(cfgRaw.Driver) {
	case "redis":
		return executeRedisCommand(cfgRaw, query, maxRows)
	case "elasticsearch":
		return executeElasticsearchQuery(cfgRaw, query, maxRows)
	}
	pool, cfg, err := m.getPool(id)
	if err != nil {
		return nil, err
	}
	q := strings.TrimSpace(query)
	if q == "" {
		return nil, errors.New("SQL query cannot be empty")
	}
	if maxRows <= 0 || maxRows > 5000 {
		maxRows = 500
	}

	upper := strings.ToUpper(strings.TrimLeft(q, "(\r\n\t "))
	isSelect := strings.HasPrefix(upper, "SELECT") ||
		strings.HasPrefix(upper, "WITH") ||
		strings.HasPrefix(upper, "SHOW") ||
		strings.HasPrefix(upper, "DESCRIBE") ||
		strings.HasPrefix(upper, "DESC ") ||
		strings.HasPrefix(upper, "EXPLAIN") ||
		strings.HasPrefix(upper, "PRAGMA")

	if cfg.ReadOnly && !isSelect {
		return nil, errors.New("connection is configured as read-only")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	start := time.Now()

	if !isSelect {
		res, err := pool.ExecContext(ctx, q)
		if err != nil {
			return nil, err
		}
		aff, _ := res.RowsAffected()
		return &QueryResult{
			IsSelect:     false,
			AffectedRows: aff,
			DurationMs:   time.Since(start).Milliseconds(),
			Message:      fmt.Sprintf("Executed successfully (%d row(s) affected)", aff),
		}, nil
	}

	rows, err := pool.QueryContext(ctx, q)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	colNames, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	colTypesObj, _ := rows.ColumnTypes()
	colTypes := make([]string, len(colNames))
	for i, ct := range colTypesObj {
		colTypes[i] = ct.DatabaseTypeName()
	}

	resultRows := make([][]interface{}, 0, 64)
	truncated := false
	for rows.Next() {
		if len(resultRows) >= maxRows {
			truncated = true
			break
		}
		vals := make([]interface{}, len(colNames))
		ptrs := make([]interface{}, len(colNames))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return nil, err
		}
		row := make([]interface{}, len(colNames))
		for i, v := range vals {
			switch tv := v.(type) {
			case []byte:
				row[i] = string(tv)
			case time.Time:
				row[i] = tv.Format(time.RFC3339)
			default:
				row[i] = tv
			}
		}
		resultRows = append(resultRows, row)
	}

	return &QueryResult{
		Columns:     colNames,
		ColumnTypes: colTypes,
		Rows:        resultRows,
		RowCount:    len(resultRows),
		DurationMs:  time.Since(start).Milliseconds(),
		IsSelect:    true,
		Truncated:   truncated,
	}, nil
}

func (m *Manager) EditRow(req RowEditRequest) (int64, error) {
	pool, cfg, err := m.getPool(req.ConnectionID)
	if err != nil {
		return 0, err
	}
	if cfg.ReadOnly {
		return 0, errors.New("connection is read-only")
	}
	drv := strings.ToLower(cfg.Driver)
	tblRef := quoteIdent(drv, req.Table)
	if drv == "postgres" && req.Schema != "" {
		tblRef = quoteIdent(drv, req.Schema) + "." + tblRef
	}
	ph := func(idx int) string {
		if drv == "postgres" || drv == "postgresql" || drv == "pgx" {
			return fmt.Sprintf("$%d", idx)
		}
		return "?"
	}

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	var query string
	var args []interface{}
	idx := 1

	switch req.Op {
	case "insert":
		var cols, phs []string
		for k, v := range req.Values {
			cols = append(cols, quoteIdent(drv, k))
			phs = append(phs, ph(idx))
			args = append(args, v)
			idx++
		}
		query = fmt.Sprintf("INSERT INTO %s (%s) VALUES (%s)", tblRef, strings.Join(cols, ", "), strings.Join(phs, ", "))
	case "update":
		if len(req.Keys) == 0 || len(req.Values) == 0 {
			return 0, errors.New("keys and values are required for update")
		}
		var sets, wheres []string
		for k, v := range req.Values {
			sets = append(sets, fmt.Sprintf("%s = %s", quoteIdent(drv, k), ph(idx)))
			args = append(args, v)
			idx++
		}
		for k, v := range req.Keys {
			if v == nil {
				wheres = append(wheres, fmt.Sprintf("%s IS NULL", quoteIdent(drv, k)))
			} else {
				wheres = append(wheres, fmt.Sprintf("%s = %s", quoteIdent(drv, k), ph(idx)))
				args = append(args, v)
				idx++
			}
		}
		query = fmt.Sprintf("UPDATE %s SET %s WHERE %s", tblRef, strings.Join(sets, ", "), strings.Join(wheres, " AND "))
	case "delete":
		if len(req.Keys) == 0 {
			return 0, errors.New("keys are required for delete")
		}
		var wheres []string
		for k, v := range req.Keys {
			if v == nil {
				wheres = append(wheres, fmt.Sprintf("%s IS NULL", quoteIdent(drv, k)))
			} else {
				wheres = append(wheres, fmt.Sprintf("%s = %s", quoteIdent(drv, k), ph(idx)))
				args = append(args, v)
				idx++
			}
		}
		query = fmt.Sprintf("DELETE FROM %s WHERE %s", tblRef, strings.Join(wheres, " AND "))
	default:
		return 0, fmt.Errorf("unknown row op: %s", req.Op)
	}

	res, err := pool.ExecContext(ctx, query, args...)
	if err != nil {
		return 0, err
	}
	aff, _ := res.RowsAffected()
	return aff, nil
}

func FormatExport(res *QueryResult, format, tableName string) (string, error) {
	switch strings.ToLower(format) {
	case "json":
		objs := make([]map[string]interface{}, 0, len(res.Rows))
		for _, r := range res.Rows {
			obj := make(map[string]interface{}, len(res.Columns))
			for i, col := range res.Columns {
				if i < len(r) {
					obj[col] = r[i]
				}
			}
			objs = append(objs, obj)
		}
		b, err := json.MarshalIndent(objs, "", "  ")
		return string(b), err
	case "csv":
		var sb strings.Builder
		w := csv.NewWriter(&sb)
		_ = w.Write(res.Columns)
		for _, r := range res.Rows {
			rec := make([]string, len(res.Columns))
			for i := range res.Columns {
				if i < len(r) && r[i] != nil {
					rec[i] = fmt.Sprintf("%v", r[i])
				}
			}
			_ = w.Write(rec)
		}
		w.Flush()
		return sb.String(), w.Error()
	case "sql":
		if tableName == "" {
			tableName = "table_name"
		}
		var sb strings.Builder
		for _, r := range res.Rows {
			vals := make([]string, len(res.Columns))
			for i := range res.Columns {
				if i >= len(r) || r[i] == nil {
					vals[i] = "NULL"
				} else {
					switch v := r[i].(type) {
					case int, int64, float64, bool:
						vals[i] = fmt.Sprintf("%v", v)
					default:
						s := strings.ReplaceAll(fmt.Sprintf("%v", v), "'", "''")
						vals[i] = "'" + s + "'"
					}
				}
			}
			sb.WriteString(fmt.Sprintf("INSERT INTO %s (%s) VALUES (%s);\n",
				tableName, strings.Join(res.Columns, ", "), strings.Join(vals, ", ")))
		}
		return sb.String(), nil
	default:
		return "", fmt.Errorf("unsupported export format: %s", format)
	}
}

// ImportFromIdeaDataSources imports JetBrains .idea/dataSources.xml connections!
type ideaDataSourcesXML struct {
	Component struct {
		DataSources []struct {
			Name    string `xml:"name,attr"`
			JdbcURL string `xml:"jdbc-url"`
			Driver  string `xml:"jdbc-driver"`
		} `xml:"data-source"`
	} `xml:"component"`
}

func (m *Manager) ImportFromIdea(workspaceRoot string) ([]ConnectionConfig, error) {
	xmlPath := filepath.Join(workspaceRoot, ".idea", "dataSources.xml")
	data, err := os.ReadFile(xmlPath)
	if err != nil {
		return nil, fmt.Errorf(".idea/dataSources.xml not found in workspace")
	}
	var parsed ideaDataSourcesXML
	if err := xml.Unmarshal(data, &parsed); err != nil {
		return nil, err
	}
	var imported []ConnectionConfig
	for _, ds := range parsed.Component.DataSources {
		cfg := ConnectionConfig{Name: ds.Name}
		raw := strings.TrimSpace(ds.JdbcURL)
		switch {
		case strings.HasPrefix(raw, "jdbc:sqlite:"):
			cfg.Driver = "sqlite"
			dbPath := strings.TrimPrefix(raw, "jdbc:sqlite:")
			dbPath = strings.ReplaceAll(dbPath, "$PROJECT_DIR$", workspaceRoot)
			cfg.Database = dbPath
		case strings.HasPrefix(raw, "jdbc:postgresql://"):
			cfg.Driver = "postgres"
			if u, err := url.Parse(strings.TrimPrefix(raw, "jdbc:")); err == nil {
				cfg.Host = u.Hostname()
				if u.Port() != "" {
					fmt.Sscanf(u.Port(), "%d", &cfg.Port)
				} else {
					cfg.Port = 5432
				}
				cfg.Database = strings.TrimPrefix(u.Path, "/")
			}
		case strings.HasPrefix(raw, "jdbc:mysql://"), strings.HasPrefix(raw, "jdbc:mariadb://"):
			cfg.Driver = "mysql"
			cleaned := strings.TrimPrefix(raw, "jdbc:")
			if u, err := url.Parse(cleaned); err == nil {
				cfg.Host = u.Hostname()
				if u.Port() != "" {
					fmt.Sscanf(u.Port(), "%d", &cfg.Port)
				} else {
					cfg.Port = 3306
				}
				cfg.Database = strings.TrimPrefix(u.Path, "/")
			}
		default:
			continue
		}
		if saved, err := m.SaveConnection(cfg); err == nil {
			imported = append(imported, saved)
		}
	}
	return imported, nil
}

// ParseConnectionURL parses JDBC URLs, standard DB URIs, Go MySQL DSNs, Redis/ES URLs, and CLI strings:
//   - jdbc:mysql://root:pass@127.0.0.1:3306/mydb?useSSL=false
//   - mysql://root:pass@127.0.0.1:3306/mydb
//   - root:pass@tcp(127.0.0.1:3306)/mydb?charset=utf8mb4
//   - mysql -h 127.0.0.1 -P 3306 -u root -p123456 mydb
//   - redis://:pass@127.0.0.1:6379/0  |  rediss://user:pass@host:6380/2
//   - redis-cli -h 127.0.0.1 -p 6379 -a secret -n 2
//   - es://elastic:pass@127.0.0.1:9200/orders  |  elasticsearch://127.0.0.1:9200  |  https://elastic:pass@host:9200
//   - jdbc:postgresql://user:pass@localhost:5432/appdb  |  postgres://user:pass@localhost:5432/appdb
//   - jdbc:sqlite:/path/to/app.db  |  sqlite:///path/to/app.db
func ParseConnectionURL(rawInput string) (*ConnectionConfig, error) {
	raw := strings.TrimSpace(rawInput)
	if raw == "" {
		return nil, errors.New("请输入数据库连接 URL（支持 MySQL / Redis / Elasticsearch / PostgreSQL / SQLite）")
	}

	// 1a. CLI format: redis-cli -h 127.0.0.1 -p 6379 -a pass -n 0 [--tls] [-u redis://...]
	if strings.HasPrefix(strings.ToLower(raw), "redis-cli ") || strings.EqualFold(raw, "redis-cli") {
		cfg := &ConnectionConfig{Driver: "redis", Host: "127.0.0.1", Port: 6379, Database: "0"}
		tokens := strings.Fields(raw)[1:]
		for i := 0; i < len(tokens); i++ {
			t := tokens[i]
			switch {
			case (t == "-u" || t == "--uri") && i+1 < len(tokens):
				return ParseConnectionURL(tokens[i+1])
			case (t == "-h" || t == "--host") && i+1 < len(tokens):
				i++
				cfg.Host = tokens[i]
			case (t == "-p" || t == "--port") && i+1 < len(tokens):
				i++
				fmt.Sscanf(tokens[i], "%d", &cfg.Port)
			case (t == "-a" || t == "--pass") && i+1 < len(tokens):
				i++
				cfg.Password = tokens[i]
			case t == "--user" && i+1 < len(tokens):
				i++
				cfg.Username = tokens[i]
			case t == "-n" && i+1 < len(tokens):
				i++
				cfg.Database = tokens[i]
			case t == "--tls":
				cfg.SSLMode = "require"
			}
		}
		cfg.Name = fmt.Sprintf("Redis · %s:%d/db%d", cfg.Host, cfg.Port, parseRedisDBIndex(cfg.Database))
		return cfg, nil
	}

	// 1b. CLI format: mysql -h 127.0.0.1 -P 3306 -u root -p123456 mydb
	if strings.HasPrefix(strings.ToLower(raw), "mysql ") {
		cfg := &ConnectionConfig{Driver: "mysql", Host: "127.0.0.1", Port: 3306, Username: "root"}
		tokens := strings.Fields(raw)[1:]
		for i := 0; i < len(tokens); i++ {
			t := tokens[i]
			switch {
			case (t == "-h" || t == "--host") && i+1 < len(tokens):
				i++
				cfg.Host = tokens[i]
			case strings.HasPrefix(t, "-h") && len(t) > 2:
				cfg.Host = t[2:]
			case (t == "-P" || t == "--port") && i+1 < len(tokens):
				i++
				fmt.Sscanf(tokens[i], "%d", &cfg.Port)
			case strings.HasPrefix(t, "-P") && len(t) > 2:
				fmt.Sscanf(t[2:], "%d", &cfg.Port)
			case (t == "-u" || t == "--user") && i+1 < len(tokens):
				i++
				cfg.Username = tokens[i]
			case strings.HasPrefix(t, "-u") && len(t) > 2:
				cfg.Username = t[2:]
			case strings.HasPrefix(t, "-p") && len(t) > 2 && !strings.HasPrefix(t, "--password"):
				cfg.Password = t[2:]
			case strings.HasPrefix(t, "--password="):
				cfg.Password = strings.TrimPrefix(t, "--password=")
			case !strings.HasPrefix(t, "-"):
				cfg.Database = t
			}
		}
		if cfg.Database != "" {
			cfg.Name = fmt.Sprintf("MySQL · %s@%s", cfg.Database, cfg.Host)
		} else {
			cfg.Name = fmt.Sprintf("MySQL · %s:%d", cfg.Host, cfg.Port)
		}
		return cfg, nil
	}

	// 2. Go MySQL DSN format: user:pass@tcp(127.0.0.1:3306)/dbname?params
	if dsnRe := regexp.MustCompile(`^([^:@]*)(?::([^@]*))?@tcp\(([^):]+)(?::(\d+))?\)/([^?]*)(?:\?(.*))?$`); dsnRe.MatchString(raw) {
		m := dsnRe.FindStringSubmatch(raw)
		port := 3306
		if m[4] != "" {
			fmt.Sscanf(m[4], "%d", &port)
		}
		cfg := &ConnectionConfig{
			Driver:   "mysql",
			Username: m[1],
			Password: m[2],
			Host:     m[3],
			Port:     port,
			Database: m[5],
		}
		if cfg.Database != "" {
			cfg.Name = fmt.Sprintf("MySQL · %s@%s", cfg.Database, cfg.Host)
		} else {
			cfg.Name = fmt.Sprintf("MySQL · %s:%d", cfg.Host, cfg.Port)
		}
		return cfg, nil
	}

	// 3. Strip leading "jdbc:" prefix if present
	work := raw
	if strings.HasPrefix(strings.ToLower(work), "jdbc:") {
		work = work[5:]
	}

	// SQLite URLs: sqlite:/path/to/db or sqlite:///path/to/db
	low := strings.ToLower(work)
	if strings.HasPrefix(low, "sqlite:") || strings.HasPrefix(low, "sqlite3:") {
		idx := strings.Index(work, ":")
		dbPath := work[idx+1:]
		dbPath = strings.TrimPrefix(dbPath, "//")
		if qIdx := strings.Index(dbPath, "?"); qIdx >= 0 {
			dbPath = dbPath[:qIdx]
		}
		cfg := &ConnectionConfig{
			Driver:   "sqlite",
			Database: dbPath,
			Name:     "SQLite · " + filepath.Base(dbPath),
		}
		return cfg, nil
	}

	// If user pasted host:port/dbname without scheme, assume mysql://
	if !strings.Contains(work, "://") {
		work = "mysql://" + work
	}

	u, err := url.Parse(work)
	if err != nil {
		return nil, fmt.Errorf("无法解析数据库 URL: %w", err)
	}

	scheme := strings.ToLower(u.Scheme)
	var driver string
	defaultPort := 3306
	defaultSSL := ""
	switch scheme {
	case "mysql", "mariadb":
		driver = "mysql"
		defaultPort = 3306
	case "redis":
		driver = "redis"
		defaultPort = 6379
	case "rediss":
		driver = "redis"
		defaultPort = 6379
		defaultSSL = "require"
	case "es", "elasticsearch", "opensearch":
		driver = "elasticsearch"
		defaultPort = 9200
	case "http":
		driver = "elasticsearch"
		defaultPort = 9200
	case "https":
		driver = "elasticsearch"
		defaultPort = 9200
		defaultSSL = "require"
	case "postgres", "postgresql", "pg", "pgx":
		driver = "postgres"
		defaultPort = 5432
	default:
		return nil, fmt.Errorf("不支持的数据库协议 %q（支持 mysql / redis / elasticsearch(es/http/https) / postgresql / sqlite）", scheme)
	}

	host := u.Hostname()
	if host == "" {
		host = "127.0.0.1"
	}
	port := defaultPort
	if u.Port() != "" {
		fmt.Sscanf(u.Port(), "%d", &port)
	}
	dbName := strings.TrimPrefix(u.Path, "/")
	// Handle SQL Server / JDBC semicolon params if appended to path
	if semi := strings.Index(dbName, ";"); semi >= 0 {
		dbName = dbName[:semi]
	}

	user := ""
	pass := ""
	if u.User != nil {
		user = u.User.Username()
		pass, _ = u.User.Password()
	}
	q := u.Query()
	if user == "" {
		if qu := q.Get("user"); qu != "" {
			user = qu
		} else if qu := q.Get("username"); qu != "" {
			user = qu
		}
	}
	if pass == "" {
		if qp := q.Get("password"); qp != "" {
			pass = qp
		} else if qp := q.Get("pwd"); qp != "" {
			pass = qp
		}
	}
	if user == "" && driver == "mysql" {
		user = "root"
	}
	if driver == "redis" {
		if dbName == "" {
			if qdb := q.Get("db"); qdb != "" {
				dbName = qdb
			} else {
				dbName = "0"
			}
		}
	}

	sslMode := q.Get("sslmode")
	if sslMode == "" {
		sslMode = defaultSSL
	}
	labelDrv := "MySQL"
	switch driver {
	case "redis":
		labelDrv = "Redis"
	case "elasticsearch":
		labelDrv = "Elasticsearch"
	case "postgres":
		labelDrv = "Postgres"
	}
	connName := fmt.Sprintf("%s · %s:%d", labelDrv, host, port)
	if driver == "redis" {
		connName = fmt.Sprintf("Redis · %s:%d/db%d", host, port, parseRedisDBIndex(dbName))
	} else if dbName != "" {
		connName = fmt.Sprintf("%s · %s@%s", labelDrv, dbName, host)
	}

	return &ConnectionConfig{
		Name:     connName,
		Driver:   driver,
		Host:     host,
		Port:     port,
		Database: dbName,
		Username: user,
		Password: pass,
		SSLMode:  sslMode,
	}, nil
}
