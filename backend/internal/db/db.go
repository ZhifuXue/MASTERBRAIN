package db

import (
	"context"
	"database/sql"
	"encoding/csv"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"html"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	_ "github.com/go-sql-driver/mysql"
	_ "github.com/jackc/pgx/v5/stdlib"
	_ "modernc.org/sqlite"
)

type ConnectionConfig struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Driver      string `json:"driver"` // "sqlite", "postgres", "mysql", "redis", "elasticsearch"
	Host        string `json:"host,omitempty"`
	Port        int    `json:"port,omitempty"`
	Database    string `json:"database"` // file path for sqlite, db name for pg/mysql, db index for redis
	Username    string `json:"username,omitempty"`
	Password    string `json:"password,omitempty"`
	SSLMode     string `json:"sslMode,omitempty"`
	SSLCAPath   string `json:"sslCaPath,omitempty"`
	SSLCertPath string `json:"sslCertPath,omitempty"`
	SSLKeyPath  string `json:"sslKeyPath,omitempty"`
	Timezone    string `json:"timezone,omitempty"`
	Charset     string `json:"charset,omitempty"`
	TimeoutSec  int    `json:"timeoutSec,omitempty"`
	Params      string `json:"params,omitempty"`
	EnvTag      string `json:"envTag,omitempty"` // "", "dev", "test", "stage", "prod"
	AutoCommit  *bool  `json:"autoCommit,omitempty"`
	SSHEnabled  bool   `json:"sshEnabled,omitempty"`
	SSHHost     string `json:"sshHost,omitempty"`
	SSHPort     int    `json:"sshPort,omitempty"`
	SSHUser     string `json:"sshUser,omitempty"`
	SSHKeyPath  string `json:"sshKeyPath,omitempty"`
	ReadOnly    bool   `json:"readOnly,omitempty"`
	Color       string `json:"color,omitempty"`
	Source      string `json:"source,omitempty"` // config file or IDE source where discovered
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
	Comment    string `json:"comment,omitempty"`
	Extra      string `json:"extra,omitempty"`
}

type IndexInfo struct {
	Name    string   `json:"name"`
	Unique  bool     `json:"unique"`
	Primary bool     `json:"primary"`
	Type    string   `json:"type,omitempty"`
	Columns []string `json:"columns"`
}

type ForeignKeyInfo struct {
	Name      string `json:"name"`
	Column    string `json:"column"`
	RefTable  string `json:"refTable"`
	RefColumn string `json:"refColumn"`
}

type TableMetadata struct {
	Schema      string           `json:"schema"`
	Name        string           `json:"name"`
	Engine      string           `json:"engine,omitempty"`
	Collation   string           `json:"collation,omitempty"`
	Comment     string           `json:"comment,omitempty"`
	ApproxRows  int64            `json:"approxRows"`
	DataBytes   int64            `json:"dataBytes"`
	IndexBytes  int64            `json:"indexBytes"`
	Columns     []ColumnInfo     `json:"columns"`
	Indexes     []IndexInfo      `json:"indexes"`
	ForeignKeys []ForeignKeyInfo `json:"foreignKeys"`
}

type SchemaTree struct {
	ConnectionID string                  `json:"connectionId"`
	Driver       string                  `json:"driver"`
	Database     string                  `json:"database"`
	Tables       []TableInfo             `json:"tables"`
	Columns      map[string][]ColumnInfo `json:"columns,omitempty"`
}

type QueryResult struct {
	StatementSQL  string          `json:"statementSql,omitempty"`
	Columns       []string        `json:"columns"`
	ColumnTypes   []string        `json:"columnTypes"`
	Rows          [][]interface{} `json:"rows"`
	RowCount      int             `json:"rowCount"`
	AffectedRows  int64           `json:"affectedRows"`
	DurationMs    int64           `json:"durationMs"`
	IsSelect      bool            `json:"isSelect"`
	Truncated     bool            `json:"truncated"`
	Message       string          `json:"message,omitempty"`
	Results       []QueryResult   `json:"results,omitempty"`
	InTransaction bool            `json:"inTransaction,omitempty"`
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
	mu            sync.RWMutex
	configPath    string
	configs       []ConnectionConfig
	pools         map[string]*sql.DB
	tunnels       map[string]*managedTunnel
	txs           map[string]*sql.Tx
	tunnelFactory TunnelFactory
}

func NewManager(configDir string) *Manager {
	m := &Manager{
		configPath: filepath.Join(configDir, "datasources.json"),
		pools:      make(map[string]*sql.DB),
		tunnels:    make(map[string]*managedTunnel),
		txs:        make(map[string]*sql.Tx),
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

	// Close existing cached pool, transaction, and SSH tunnel if reconfigured
	if oldTx, ok := m.txs[cfg.ID]; ok {
		_ = oldTx.Rollback()
		delete(m.txs, cfg.ID)
	}
	if old, ok := m.pools[cfg.ID]; ok {
		_ = old.Close()
		delete(m.pools, cfg.ID)
	}
	m.closeTunnelLocked(cfg.ID)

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
		if cur.Timezone == "" && cfg.Timezone != "" {
			cur.Timezone = cfg.Timezone
			changed = true
		}
		if cur.Charset == "" && cfg.Charset != "" {
			cur.Charset = cfg.Charset
			changed = true
		}
		if !cur.ReadOnly && cfg.ReadOnly {
			cur.ReadOnly = true
			changed = true
		}
		if cur.Source == "" && cfg.Source != "" {
			cur.Source = cfg.Source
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
	if oldTx, ok := m.txs[id]; ok {
		_ = oldTx.Rollback()
		delete(m.txs, id)
	}
	if old, ok := m.pools[id]; ok {
		_ = old.Close()
		delete(m.pools, id)
	}
	m.closeTunnelLocked(id)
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

func buildDSNWithEndpoint(cfg ConnectionConfig, effectiveHost string, effectivePort int) (string, string, error) {
	switch strings.ToLower(cfg.Driver) {
	case "sqlite", "sqlite3":
		if cfg.Database == "" {
			return "", "", errors.New("sqlite database file path is required")
		}
		return "sqlite", cfg.Database, nil
	case "postgres", "postgresql", "pgx":
		port := effectivePort
		if port == 0 {
			port = 5432
		}
		host := effectiveHost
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
		dsn, err := buildMySQLDSN(cfg, effectiveHost, effectivePort)
		if err != nil {
			return "", "", err
		}
		return "mysql", dsn, nil
	default:
		return "", "", fmt.Errorf("unsupported driver: %s", cfg.Driver)
	}
}

func buildDSN(cfg ConnectionConfig) (string, string, error) {
	return buildDSNWithEndpoint(cfg, cfg.Host, cfg.Port)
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

	effHost, effPort, _, err := m.resolveEndpoint(cfg, true)
	if err != nil {
		return nil, cfg, err
	}
	drv, dsn, err := buildDSNWithEndpoint(cfg, effHost, effPort)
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
	effHost, effPort, cleanup, err := m.resolveEndpoint(cfg, false)
	if err != nil {
		return "", err
	}
	if cleanup != nil {
		defer cleanup()
	}
	effCfg := cfg
	effCfg.Host = effHost
	effCfg.Port = effPort
	switch normalizeDriver(cfg.Driver) {
	case "redis":
		return testRedisConnection(effCfg)
	case "elasticsearch":
		return testElasticsearchConnection(effCfg)
	}
	drv, dsn, err := buildDSNWithEndpoint(effCfg, effHost, effPort)
	if err != nil {
		return "", err
	}
	db, err := sql.Open(drv, dsn)
	if err != nil {
		return "", err
	}
	defer db.Close()
	timeoutSec := cfg.TimeoutSec
	if timeoutSec <= 0 {
		timeoutSec = 8
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(timeoutSec)*time.Second)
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
		q := `
			SELECT table_schema, table_name, table_type
			FROM information_schema.tables
			WHERE table_schema = DATABASE()
			ORDER BY table_name`
		if strings.TrimSpace(cfg.Database) == "" {
			q = `
				SELECT table_schema, table_name, table_type
				FROM information_schema.tables
				WHERE table_schema NOT IN ('information_schema', 'mysql', 'performance_schema', 'sys')
				ORDER BY table_schema, table_name
				LIMIT 500`
		}
		rows, err := pool.QueryContext(ctx, q)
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

// ListDatabases returns available databases/schemas/db-indices on the connection.
func (m *Manager) ListDatabases(id string) ([]string, error) {
	cfgRaw, err := m.getConfig(id)
	if err != nil {
		return nil, err
	}
	switch normalizeDriver(cfgRaw.Driver) {
	case "redis":
		out := make([]string, 16)
		for i := 0; i < 16; i++ {
			out[i] = fmt.Sprintf("%d", i)
		}
		return out, nil
	case "sqlite":
		return []string{filepath.Base(cfgRaw.Database)}, nil
	case "elasticsearch":
		return []string{}, nil
	}
	pool, cfg, err := m.getPool(id)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	switch normalizeDriver(cfg.Driver) {
	case "mysql":
		rows, err := pool.QueryContext(ctx, "SHOW DATABASES")
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		var userDBs, sysDBs []string
		for rows.Next() {
			var name string
			if err := rows.Scan(&name); err == nil {
				switch strings.ToLower(name) {
				case "information_schema", "performance_schema", "mysql", "sys":
					sysDBs = append(sysDBs, name)
				default:
					userDBs = append(userDBs, name)
				}
			}
		}
		return append(userDBs, sysDBs...), nil
	case "postgres":
		rows, err := pool.QueryContext(ctx, "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname")
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		var out []string
		for rows.Next() {
			var name string
			if err := rows.Scan(&name); err == nil {
				out = append(out, name)
			}
		}
		return out, nil
	}
	return []string{}, nil
}

// SwitchDatabase updates the active database/db-index of a connection and resets its cached pool.
func (m *Manager) SwitchDatabase(id, database string) (ConnectionConfig, error) {
	cfg, err := m.getConfig(id)
	if err != nil {
		return ConnectionConfig{}, err
	}
	cfg.Database = strings.TrimSpace(database)
	return m.SaveConnection(cfg)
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
			       ) AS is_pk,
			       COALESCE(pg_catalog.col_description(format('%I.%I', c.table_schema, c.table_name)::regclass::oid, c.ordinal_position), '')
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
			if err := rows.Scan(&c.Name, &c.Type, &nullable, &c.DefaultVal, &c.PrimaryKey, &c.Comment); err == nil {
				c.Nullable = strings.EqualFold(nullable, "YES")
				cols = append(cols, c)
			}
		}
	case "mysql", "mariadb":
		targetSchema := strings.TrimSpace(schema)
		var rows *sql.Rows
		var qErr error
		if targetSchema != "" {
			rows, qErr = pool.QueryContext(ctx, `
				SELECT column_name, column_type, is_nullable, column_key, COALESCE(column_default, ''), COALESCE(column_comment, ''), COALESCE(extra, '')
				FROM information_schema.columns
				WHERE table_schema = ? AND table_name = ?
				ORDER BY ordinal_position`, targetSchema, table)
		} else {
			rows, qErr = pool.QueryContext(ctx, `
				SELECT column_name, column_type, is_nullable, column_key, COALESCE(column_default, ''), COALESCE(column_comment, ''), COALESCE(extra, '')
				FROM information_schema.columns
				WHERE table_schema = DATABASE() AND table_name = ?
				ORDER BY ordinal_position`, table)
		}
		if qErr != nil {
			return nil, qErr
		}
		defer rows.Close()
		for rows.Next() {
			var c ColumnInfo
			var nullable, key string
			if err := rows.Scan(&c.Name, &c.Type, &nullable, &key, &c.DefaultVal, &c.Comment, &c.Extra); err == nil {
				c.Nullable = strings.EqualFold(nullable, "YES")
				c.PrimaryKey = key == "PRI"
				cols = append(cols, c)
			}
		}
	}
	return cols, nil
}

// GetTableMetadata returns full DataGrip-style structure: columns (with comments/extra), indexes, foreign keys, and table stats.
func (m *Manager) GetTableMetadata(id, schema, table string) (*TableMetadata, error) {
	cols, err := m.GetColumns(id, schema, table)
	if err != nil {
		return nil, err
	}
	meta := &TableMetadata{
		Schema:      schema,
		Name:        table,
		Columns:     cols,
		Indexes:     []IndexInfo{},
		ForeignKeys: []ForeignKeyInfo{},
	}
	cfgRaw, err := m.getConfig(id)
	if err != nil {
		return meta, nil
	}
	drv := normalizeDriver(cfgRaw.Driver)
	if drv == "redis" || drv == "elasticsearch" {
		return meta, nil
	}
	pool, _, err := m.getPool(id)
	if err != nil {
		return meta, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	switch drv {
	case "sqlite":
		meta.Engine = "SQLite"
		meta.Schema = "main"
		if rows, err := pool.QueryContext(ctx, fmt.Sprintf("PRAGMA index_list(%s)", quoteIdent("sqlite", table))); err == nil {
			type idxRaw struct {
				name   string
				unique bool
				origin string
			}
			var raws []idxRaw
			for rows.Next() {
				var seq, uniq, partial int
				var name, origin string
				if rows.Scan(&seq, &name, &uniq, &origin, &partial) == nil {
					raws = append(raws, idxRaw{name: name, unique: uniq == 1, origin: origin})
				}
			}
			_ = rows.Close()
			for _, ir := range raws {
				var idxCols []string
				if cRows, err := pool.QueryContext(ctx, fmt.Sprintf("PRAGMA index_info(%s)", quoteIdent("sqlite", ir.name))); err == nil {
					for cRows.Next() {
						var seqno, cid int
						var cname sql.NullString
						if cRows.Scan(&seqno, &cid, &cname) == nil && cname.Valid {
							idxCols = append(idxCols, cname.String)
						}
					}
					_ = cRows.Close()
				}
				meta.Indexes = append(meta.Indexes, IndexInfo{
					Name:    ir.name,
					Unique:  ir.unique,
					Primary: ir.origin == "pk",
					Type:    "BTREE",
					Columns: idxCols,
				})
			}
		}
		if rows, err := pool.QueryContext(ctx, fmt.Sprintf("PRAGMA foreign_key_list(%s)", quoteIdent("sqlite", table))); err == nil {
			for rows.Next() {
				var idNum, seq int
				var refTbl, fromCol, toCol, onUpd, onDel, match string
				if rows.Scan(&idNum, &seq, &refTbl, &fromCol, &toCol, &onUpd, &onDel, &match) == nil {
					meta.ForeignKeys = append(meta.ForeignKeys, ForeignKeyInfo{
						Name:      fmt.Sprintf("fk_%s_%d", table, idNum),
						Column:    fromCol,
						RefTable:  refTbl,
						RefColumn: toCol,
					})
				}
			}
			_ = rows.Close()
		}
		_ = pool.QueryRowContext(ctx, fmt.Sprintf("SELECT COUNT(*) FROM %s", quoteIdent("sqlite", table))).Scan(&meta.ApproxRows)

	case "mysql":
		targetSchema := strings.TrimSpace(schema)
		if targetSchema == "" {
			targetSchema = cfgRaw.Database
		}
		var tblRef string
		if targetSchema != "" {
			tblRef = quoteIdent("mysql", targetSchema) + "." + quoteIdent("mysql", table)
		} else {
			tblRef = quoteIdent("mysql", table)
		}
		_ = pool.QueryRowContext(ctx, `
			SELECT COALESCE(engine,''), COALESCE(table_collation,''), COALESCE(table_comment,''),
			       COALESCE(table_rows,0), COALESCE(data_length,0), COALESCE(index_length,0)
			FROM information_schema.tables
			WHERE table_schema = ? AND table_name = ?`, targetSchema, table).
			Scan(&meta.Engine, &meta.Collation, &meta.Comment, &meta.ApproxRows, &meta.DataBytes, &meta.IndexBytes)
		if rows, err := pool.QueryContext(ctx, fmt.Sprintf("SHOW INDEX FROM %s", tblRef)); err == nil {
			idxOrder := []string{}
			idxMap := map[string]*IndexInfo{}
			cNames, _ := rows.Columns()
			for rows.Next() {
				vals := make([]interface{}, len(cNames))
				ptrs := make([]interface{}, len(cNames))
				for i := range vals {
					ptrs[i] = &vals[i]
				}
				if rows.Scan(ptrs...) != nil {
					continue
				}
				rowMap := map[string]string{}
				for i, cn := range cNames {
					switch tv := vals[i].(type) {
					case []byte:
						rowMap[strings.ToLower(cn)] = string(tv)
					case nil:
					default:
						rowMap[strings.ToLower(cn)] = fmt.Sprintf("%v", tv)
					}
				}
				kName := rowMap["key_name"]
				if kName == "" {
					continue
				}
				if _, ok := idxMap[kName]; !ok {
					idxOrder = append(idxOrder, kName)
					idxMap[kName] = &IndexInfo{
						Name:    kName,
						Unique:  rowMap["non_unique"] == "0",
						Primary: strings.EqualFold(kName, "PRIMARY"),
						Type:    rowMap["index_type"],
					}
				}
				if col := rowMap["column_name"]; col != "" {
					idxMap[kName].Columns = append(idxMap[kName].Columns, col)
				}
			}
			_ = rows.Close()
			for _, kn := range idxOrder {
				meta.Indexes = append(meta.Indexes, *idxMap[kn])
			}
		}
		if rows, err := pool.QueryContext(ctx, `
			SELECT constraint_name, column_name, referenced_table_name, referenced_column_name
			FROM information_schema.key_column_usage
			WHERE table_schema = ? AND table_name = ? AND referenced_table_name IS NOT NULL
			ORDER BY ordinal_position`, targetSchema, table); err == nil {
			for rows.Next() {
				var fk ForeignKeyInfo
				if rows.Scan(&fk.Name, &fk.Column, &fk.RefTable, &fk.RefColumn) == nil {
					meta.ForeignKeys = append(meta.ForeignKeys, fk)
				}
			}
			_ = rows.Close()
		}

	case "postgres":
		if schema == "" {
			schema = "public"
		}
		meta.Engine = "PostgreSQL"
		_ = pool.QueryRowContext(ctx, `
			SELECT COALESCE(obj_description(format('%I.%I', $1, $2)::regclass::oid), ''),
			       COALESCE(reltuples::bigint, 0)
			FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
			WHERE n.nspname = $1 AND c.relname = $2`, schema, table).
			Scan(&meta.Comment, &meta.ApproxRows)
		if rows, err := pool.QueryContext(ctx, `
			SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = $2 ORDER BY indexname`, schema, table); err == nil {
			for rows.Next() {
				var name, def string
				if rows.Scan(&name, &def) == nil {
					meta.Indexes = append(meta.Indexes, IndexInfo{
						Name:    name,
						Unique:  strings.Contains(strings.ToUpper(def), "UNIQUE"),
						Primary: strings.HasSuffix(strings.ToLower(name), "_pkey"),
						Columns: []string{def},
					})
				}
			}
			_ = rows.Close()
		}
		if rows, err := pool.QueryContext(ctx, `
			SELECT tc.constraint_name, kcu.column_name, ccu.table_name, ccu.column_name
			FROM information_schema.table_constraints tc
			JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
			JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
			WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = $1 AND tc.table_name = $2`, schema, table); err == nil {
			for rows.Next() {
				var fk ForeignKeyInfo
				if rows.Scan(&fk.Name, &fk.Column, &fk.RefTable, &fk.RefColumn) == nil {
					meta.ForeignKeys = append(meta.ForeignKeys, fk)
				}
			}
			_ = rows.Close()
		}
	}
	return meta, nil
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
		tblRef := quoteIdent("mysql", table)
		if strings.TrimSpace(schema) != "" {
			tblRef = quoteIdent("mysql", schema) + "." + tblRef
		}
		var tbl, ddl string
		err := pool.QueryRowContext(ctx, fmt.Sprintf("SHOW CREATE TABLE %s", tblRef)).Scan(&tbl, &ddl)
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

type sqlRunner interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

func runSingleSQL(ctx context.Context, runner sqlRunner, stmt string, maxRows int, readOnly bool) (*QueryResult, error) {
	cleaned := strings.TrimSpace(stmt)
	// Strip leading comments when detecting SELECT vs DML
	detect := regexp.MustCompile(`(?m)^\s*--[^\n]*\n`).ReplaceAllString(cleaned, "")
	detect = regexp.MustCompile(`(?s)^\s*/\*.*?\*/\s*`).ReplaceAllString(detect, "")
	upper := strings.ToUpper(strings.TrimLeft(detect, "(\r\n\t "))
	isSelect := strings.HasPrefix(upper, "SELECT") ||
		strings.HasPrefix(upper, "WITH") ||
		strings.HasPrefix(upper, "SHOW") ||
		strings.HasPrefix(upper, "DESCRIBE") ||
		strings.HasPrefix(upper, "DESC ") ||
		strings.HasPrefix(upper, "EXPLAIN") ||
		strings.HasPrefix(upper, "PRAGMA")

	if readOnly && !isSelect {
		return nil, errors.New("connection is configured as read-only")
	}

	start := time.Now()
	if !isSelect {
		res, err := runner.ExecContext(ctx, cleaned)
		if err != nil {
			return nil, err
		}
		aff, _ := res.RowsAffected()
		return &QueryResult{
			StatementSQL: cleaned,
			IsSelect:     false,
			AffectedRows: aff,
			DurationMs:   time.Since(start).Milliseconds(),
			Message:      fmt.Sprintf("Executed successfully (%d row(s) affected)", aff),
		}, nil
	}

	rows, err := runner.QueryContext(ctx, cleaned)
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
		StatementSQL: cleaned,
		Columns:      colNames,
		ColumnTypes:  colTypes,
		Rows:         resultRows,
		RowCount:     len(resultRows),
		DurationMs:   time.Since(start).Milliseconds(),
		IsSelect:     true,
		Truncated:    truncated,
	}, nil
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

	m.mu.RLock()
	activeTx := m.txs[id]
	m.mu.RUnlock()
	var runner sqlRunner = pool
	inTx := false
	if activeTx != nil {
		runner = activeTx
		inTx = true
	}

	stmts := SplitSQLStatements(q)
	if len(stmts) == 0 {
		return nil, errors.New("SQL query cannot be empty")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	if len(stmts) == 1 {
		res, err := runSingleSQL(ctx, runner, stmts[0], maxRows, cfg.ReadOnly)
		if err != nil {
			return nil, err
		}
		res.InTransaction = inTx
		return res, nil
	}

	results := make([]QueryResult, 0, len(stmts))
	var totalMs int64
	var totalAffected int64
	primaryIdx := -1
	for _, st := range stmts {
		r, err := runSingleSQL(ctx, runner, st, maxRows, cfg.ReadOnly)
		if err != nil {
			return nil, err
		}
		r.InTransaction = inTx
		totalMs += r.DurationMs
		totalAffected += r.AffectedRows
		if r.IsSelect {
			primaryIdx = len(results)
		}
		results = append(results, *r)
	}
	if primaryIdx < 0 {
		primaryIdx = len(results) - 1
	}
	primary := results[primaryIdx]
	primary.DurationMs = totalMs
	primary.AffectedRows = totalAffected
	primary.Results = results
	primary.InTransaction = inTx
	if primary.Message == "" {
		primary.Message = fmt.Sprintf("Executed %d statement(s)", len(results))
	}
	return &primary, nil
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
	if (drv == "postgres" || drv == "mysql" || drv == "mariadb") && strings.TrimSpace(req.Schema) != "" {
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

	m.mu.RLock()
	activeTx := m.txs[req.ConnectionID]
	m.mu.RUnlock()
	var res sql.Result
	if activeTx != nil {
		res, err = activeTx.ExecContext(ctx, query, args...)
	} else {
		res, err = pool.ExecContext(ctx, query, args...)
	}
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
	case "markdown", "md":
		var sb strings.Builder
		esc := func(v string) string {
			v = strings.ReplaceAll(v, "\r\n", " ")
			v = strings.ReplaceAll(v, "\n", " ")
			return strings.ReplaceAll(v, "|", "\\|")
		}
		sb.WriteString("| " + strings.Join(res.Columns, " | ") + " |\n")
		seps := make([]string, len(res.Columns))
		for i := range seps {
			seps[i] = "---"
		}
		sb.WriteString("| " + strings.Join(seps, " | ") + " |\n")
		for _, r := range res.Rows {
			vals := make([]string, len(res.Columns))
			for i := range res.Columns {
				if i >= len(r) || r[i] == nil {
					vals[i] = "NULL"
				} else {
					vals[i] = esc(fmt.Sprintf("%v", r[i]))
				}
			}
			sb.WriteString("| " + strings.Join(vals, " | ") + " |\n")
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
var (
	reEnvDefaultPlaceholder = regexp.MustCompile(`\$\{[A-Za-z0-9_.\-]+:-?([^}]*)\}`)
	reEmbeddedConnURL       = regexp.MustCompile(`(?i)(?:jdbc:(?:(?:p6spy|log4jdbc|tracing|aws-wrapper|shardingsphere|otel):)*)?(?:mysql(?::(?:replication|loadbalance|failover|aurora))?|mariadb(?::(?:replication|loadbalance|aurora))?|postgres(?:ql)?(?:\+\w+)?|sqlite3?|rediss?|elasticsearch|opensearch|es)://[^\s"'` + "`" + `<>)]+|jdbc:sqlite:[^\s"'` + "`" + `<>)]+|jdbc:(?:(?:p6spy|log4jdbc|tracing|aws-wrapper|shardingsphere|otel):)*(?:mysql|mariadb):address=\([^)]+\)[^\s"'` + "`" + `<>]*|[^\s"'=:@]+(?::[^\s"'=@]*)?@tcp\([^)]+\)/[^\s"'` + "`" + `<>]*`)
	reSnippetUser           = regexp.MustCompile(`(?im)(?:^|[\s,;])(?:spring\.datasource(?:\.[\w.-]+)?\.username|jdbc[._-]?(?:user(?:name)?)|username|user|db_user|mysql_user)\s*[:=]\s*["']?([^\s"'#;,]+)["']?`)
	reSnippetPass           = regexp.MustCompile(`(?im)(?:^|[\s,;])(?:spring\.datasource(?:\.[\w.-]+)?\.password|jdbc[._-]?(?:pass(?:word)?|pwd)|password|pass|pwd|db_pass(?:word)?|mysql_password|mysql_root_password)\s*[:=]\s*(?:"([^"]*)"|'([^']*)'|([^\s#;,]+))`)
	reXMLPropUser           = regexp.MustCompile(`(?is)<(?:property|parameter)\b[^>]*name=["'](?:username|user|jdbc\.user(?:name)?)["'][^>]*value=["']([^"']*)["']`)
	reXMLPropPass           = regexp.MustCompile(`(?is)<(?:property|parameter)\b[^>]*name=["'](?:password|pass|pwd|jdbc\.password)["'][^>]*value=["']([^"']*)["']`)
	reMySQLAddressHost      = regexp.MustCompile(`(?i)\(host=([^)]+)\)`)
	reMySQLAddressPort      = regexp.MustCompile(`(?i)\(port=(\d+)\)`)
	reJDBCWrapperPrefix     = regexp.MustCompile(`(?i)^(?:p6spy|log4jdbc|tracing|aws-wrapper|shardingsphere|otel):`)
	reMySQLSubProto         = regexp.MustCompile(`(?i)^(mysql|mariadb):(?:replication|loadbalance|failover|aurora)://`)
	reQueryParamExtract     = regexp.MustCompile(`(?:^|&)([^=&]+)=([^&]*)`)
)

func unescapeConfigText(s string) string {
	s = html.UnescapeString(s)
	s = strings.ReplaceAll(s, `\:`, `:`)
	s = strings.ReplaceAll(s, `\=`, `=`)
	return s
}

func resolveDefaultPlaceholders(s string) string {
	for i := 0; i < 4; i++ {
		next := reEnvDefaultPlaceholder.ReplaceAllString(s, "$1")
		if next == s {
			break
		}
		s = next
	}
	return s
}

func parseAuthoritySafe(authority string) (user, pass, host string, port int) {
	hostPort := authority
	// Split on the LAST '@' so passwords containing '@', ':', '#', '!' never break parsing!
	if at := strings.LastIndex(authority, "@"); at >= 0 {
		userInfo := authority[:at]
		hostPort = authority[at+1:]
		if colon := strings.Index(userInfo, ":"); colon >= 0 {
			user = userInfo[:colon]
			pass = userInfo[colon+1:]
		} else {
			user = userInfo
		}
		if u, err := url.QueryUnescape(user); err == nil {
			user = u
		}
		if p, err := url.QueryUnescape(pass); err == nil {
			pass = p
		}
	}
	// Handle multi-host failover lists: host1:3306,host2:3306 -> host1:3306
	if comma := strings.Index(hostPort, ","); comma >= 0 {
		hostPort = hostPort[:comma]
	}
	// Handle IPv6 [::1]:3306
	if strings.HasPrefix(hostPort, "[") {
		if closeBr := strings.Index(hostPort, "]"); closeBr >= 0 {
			host = hostPort[1:closeBr]
			rest := hostPort[closeBr+1:]
			if strings.HasPrefix(rest, ":") {
				if p, err := strconv.Atoi(rest[1:]); err == nil && p > 0 {
					port = p
				}
			}
			return
		}
	}
	if colon := strings.LastIndex(hostPort, ":"); colon >= 0 {
		host = hostPort[:colon]
		if p, err := strconv.Atoi(strings.TrimSpace(hostPort[colon+1:])); err == nil && p > 0 {
			port = p
		}
	} else {
		host = hostPort
	}
	return
}

func extractRawQueryParams(rawQuery string) map[string]string {
	out := map[string]string{}
	for _, m := range reQueryParamExtract.FindAllStringSubmatch(rawQuery, -1) {
		k, _ := url.QueryUnescape(m[1])
		v, _ := url.QueryUnescape(m[2])
		if k != "" {
			out[strings.ToLower(k)] = v
		}
	}
	return out
}

func firstNonEmptyCapture(m []string) string {
	for i := 1; i < len(m); i++ {
		if m[i] != "" {
			return m[i]
		}
	}
	return ""
}

// ParseConnectionURL parses JDBC URLs (incl. p6spy/log4jdbc/replication/loadbalance/address=...),
// standard DB URIs, Go MySQL DSNs, Redis/ES URLs, CLI commands, and multi-line YAML/properties/XML snippets.
func ParseConnectionURL(rawInput string) (*ConnectionConfig, error) {
	cleanedInput := unescapeConfigText(strings.TrimSpace(rawInput))
	if cleanedInput == "" {
		return nil, errors.New("请输入数据库连接 URL（支持 MySQL / Redis / Elasticsearch / PostgreSQL / SQLite）")
	}

	// Extract companion username/password from multi-line config snippets (YAML / .properties / XML / .env)
	var snippetUser, snippetPass string
	if m := reXMLPropUser.FindStringSubmatch(cleanedInput); len(m) > 1 {
		snippetUser = strings.TrimSpace(m[1])
	} else if m := reSnippetUser.FindStringSubmatch(cleanedInput); len(m) > 1 {
		snippetUser = strings.TrimSpace(m[1])
	}
	if m := reXMLPropPass.FindStringSubmatch(cleanedInput); len(m) > 1 {
		snippetPass = strings.TrimSpace(m[1])
	} else if m := reSnippetPass.FindStringSubmatch(cleanedInput); len(m) > 1 {
		snippetPass = strings.TrimSpace(firstNonEmptyCapture(m))
	}
	if strings.HasPrefix(snippetUser, "${") {
		snippetUser = resolveDefaultPlaceholders(snippetUser)
		if strings.HasPrefix(snippetUser, "${") {
			snippetUser = ""
		}
	}
	if strings.HasPrefix(snippetPass, "${") {
		snippetPass = resolveDefaultPlaceholders(snippetPass)
		if strings.HasPrefix(snippetPass, "${") {
			snippetPass = ""
		}
	}

	raw := cleanedInput
	// If pasted text is a multi-line config block or has key prefix (url: ..., spring.datasource.url=...), extract the URL token!
	if strings.Contains(raw, "\n") || (!strings.HasPrefix(strings.ToLower(raw), "redis-cli ") && !strings.HasPrefix(strings.ToLower(raw), "mysql ") && (strings.Contains(raw, "=") || strings.Contains(raw, "url:")) && !strings.HasPrefix(strings.ToLower(raw), "jdbc:") && !strings.Contains(raw, "://")) {
		if m := reEmbeddedConnURL.FindString(raw); m != "" {
			raw = m
		}
	} else if m := reEmbeddedConnURL.FindString(raw); m != "" && !strings.HasPrefix(strings.ToLower(raw), "redis-cli ") && !strings.HasPrefix(strings.ToLower(raw), "mysql ") && (strings.HasPrefix(strings.ToLower(raw), "url:") || strings.HasPrefix(strings.ToLower(raw), "jdbc-url:") || strings.Contains(strings.SplitN(raw, "://", 2)[0], "=") || strings.HasPrefix(raw, "<")) {
		raw = m
	}
	// Trim wrapping quotes and trailing semicolons/commas
	raw = strings.Trim(strings.TrimSpace(raw), `"'`+"`"+`,;`)
	raw = resolveDefaultPlaceholders(raw)

	applySnippetCreds := func(cfg *ConnectionConfig) *ConnectionConfig {
		if cfg == nil {
			return nil
		}
		if (cfg.Username == "" || (cfg.Driver == "mysql" && cfg.Username == "root" && snippetUser != "")) && snippetUser != "" {
			cfg.Username = snippetUser
		}
		if cfg.Password == "" && snippetPass != "" {
			cfg.Password = snippetPass
		}
		return cfg
	}

	// 1a. CLI format: redis-cli -h 127.0.0.1 -p 6379 -a pass -n 0 [--tls] [-u redis://...]
	if strings.HasPrefix(strings.ToLower(raw), "redis-cli ") || strings.EqualFold(raw, "redis-cli") {
		cfg := &ConnectionConfig{Driver: "redis", Host: "127.0.0.1", Port: 6379, Database: "0"}
		tokens := strings.Fields(raw)[1:]
		for i := 0; i < len(tokens); i++ {
			t := tokens[i]
			switch {
			case (t == "-u" || t == "--uri") && i+1 < len(tokens):
				parsed, err := ParseConnectionURL(tokens[i+1])
				return applySnippetCreds(parsed), err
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
		return applySnippetCreds(cfg), nil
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
		return applySnippetCreds(cfg), nil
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
		return applySnippetCreds(cfg), nil
	}

	// 3. Strip leading "jdbc:" prefix and any JDBC proxy/wrapper prefixes (p6spy:, log4jdbc:, tracing:, etc.)
	work := raw
	if strings.HasPrefix(strings.ToLower(work), "jdbc:") {
		work = work[5:]
	}
	for reJDBCWrapperPrefix.MatchString(work) {
		work = reJDBCWrapperPrefix.ReplaceAllString(work, "")
	}

	// 3b. Handle MySQL Connector/J address=(protocol=tcp)(host=H)(port=P)/dbname?params
	low := strings.ToLower(work)
	if (strings.HasPrefix(low, "mysql:address=") || strings.HasPrefix(low, "mariadb:address=")) {
		host := "127.0.0.1"
		port := 3306
		if hm := reMySQLAddressHost.FindStringSubmatch(work); len(hm) > 1 {
			host = strings.TrimSpace(hm[1])
		}
		if pm := reMySQLAddressPort.FindStringSubmatch(work); len(pm) > 1 {
			fmt.Sscanf(pm[1], "%d", &port)
		}
		after := work
		if slash := strings.Index(after, ")/"); slash >= 0 {
			after = after[slash+2:]
		} else {
			after = ""
		}
		dbName := after
		var rawQuery string
		if qi := strings.Index(dbName, "?"); qi >= 0 {
			rawQuery = dbName[qi+1:]
			dbName = dbName[:qi]
		}
		qMap := extractRawQueryParams(rawQuery)
		user := qMap["user"]
		if user == "" {
			user = qMap["username"]
		}
		if user == "" {
			user = "root"
		}
		pass := qMap["password"]
		if pass == "" {
			pass = qMap["pwd"]
		}
		connName := fmt.Sprintf("MySQL · %s:%d", host, port)
		if dbName != "" {
			connName = fmt.Sprintf("MySQL · %s@%s", dbName, host)
		}
		return applySnippetCreds(&ConnectionConfig{
			Name:     connName,
			Driver:   "mysql",
			Host:     host,
			Port:     port,
			Database: dbName,
			Username: user,
			Password: pass,
			SSLMode:  qMap["sslmode"],
		}), nil
	}

	// 3c. Normalize MySQL/MariaDB cluster/HA sub-protocols
	work = reMySQLSubProto.ReplaceAllString(work, "$1://")
	low = strings.ToLower(work)

	// 3d. SQLite URLs: sqlite:/path/to/db or sqlite:///path/to/db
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

	schemeEnd := strings.Index(work, "://")
	rawScheme := strings.ToLower(strings.TrimSpace(work[:schemeEnd]))
	// Support SQLAlchemy dialect+driver schemes like mysql+pymysql:// or postgresql+psycopg2://
	scheme := strings.Split(rawScheme, "+")[0]
	rest := work[schemeEnd+3:]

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

	// Split rest safely into authority / path / rawQuery without breaking on special chars in passwords
	var rawQuery string
	if qi := strings.Index(rest, "?"); qi >= 0 {
		rawQuery = rest[qi+1:]
		rest = rest[:qi]
	}
	var authority, pathPart string
	if si := strings.Index(rest, "/"); si >= 0 {
		authority = rest[:si]
		pathPart = rest[si+1:]
	} else {
		authority = rest
	}

	user, pass, host, port := parseAuthoritySafe(authority)
	if host == "" {
		host = "127.0.0.1"
	}
	if port == 0 {
		port = defaultPort
	}
	dbName := strings.TrimPrefix(pathPart, "/")
	if semi := strings.Index(dbName, ";"); semi >= 0 {
		dbName = dbName[:semi]
	}
	if u, err := url.PathUnescape(dbName); err == nil {
		dbName = u
	}

	qMap := extractRawQueryParams(rawQuery)
	if user == "" {
		if qu := qMap["user"]; qu != "" {
			user = qu
		} else if qu := qMap["username"]; qu != "" {
			user = qu
		}
	}
	if pass == "" {
		if qp := qMap["password"]; qp != "" {
			pass = qp
		} else if qp := qMap["pwd"]; qp != "" {
			pass = qp
		}
	}
	if user == "" && driver == "mysql" {
		user = "root"
	}
	if driver == "redis" {
		if dbName == "" {
			if qdb := qMap["db"]; qdb != "" {
				dbName = qdb
			} else {
				dbName = "0"
			}
		}
	}

	sslMode := strings.ToLower(strings.TrimSpace(qMap["sslmode"]))
	switch sslMode {
	case "disabled", "disable", "false":
		sslMode = "disable"
	case "preferred":
		sslMode = "preferred"
	case "skip-verify":
		sslMode = "skip-verify"
	case "required", "require":
		sslMode = "require"
	case "verify_ca", "verify_identity", "verify-full":
		sslMode = "verify-full"
	}
	if sslMode == "" {
		if strings.EqualFold(qMap["tls"], "skip-verify") {
			sslMode = "skip-verify"
		} else if strings.EqualFold(qMap["usessl"], "true") {
			sslMode = "require"
		} else if strings.EqualFold(qMap["usessl"], "false") {
			sslMode = "disable"
		} else {
			sslMode = defaultSSL
		}
	}
	timezone := qMap["servertimezone"]
	if timezone == "" {
		timezone = qMap["timezone"]
	}
	charset := qMap["characterencoding"]
	if charset == "" {
		charset = qMap["charset"]
	}
	var extraParams []string
	for k, v := range qMap {
		if !jdbcOnlyParams[k] && k != "charset" && k != "timezone" && k != "db" {
			extraParams = append(extraParams, k+"="+v)
		}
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

	return applySnippetCreds(&ConnectionConfig{
		Name:     connName,
		Driver:   driver,
		Host:     host,
		Port:     port,
		Database: dbName,
		Username: user,
		Password: pass,
		SSLMode:  sslMode,
		Timezone: timezone,
		Charset:  charset,
		Params:   strings.Join(extraParams, "&"),
	}), nil
}
