package db

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	_ "time/tzdata"

	mysql "github.com/go-sql-driver/mysql"
)

// TunnelFactory creates a local port-forwarding endpoint (localHost, localPort, closeFn, err)
// pointing at (remoteHost, remotePort) through the SSH configuration in cfg.
type TunnelFactory func(cfg ConnectionConfig, remoteHost string, remotePort int) (string, int, func(), error)

type managedTunnel struct {
	key     string
	host    string
	port    int
	closeFn func()
}

type DBObjectsReport struct {
	Schema   string   `json:"schema"`
	Views    []string `json:"views"`
	Routines []string `json:"routines"`
	Triggers []string `json:"triggers"`
}

type TableDesignColumn struct {
	Name          string `json:"name"`
	OriginalName  string `json:"originalName,omitempty"`
	Type          string `json:"type"`
	Nullable      bool   `json:"nullable"`
	PrimaryKey    bool   `json:"primaryKey"`
	AutoIncrement bool   `json:"autoIncrement"`
	DefaultVal    string `json:"defaultVal,omitempty"`
	Comment       string `json:"comment,omitempty"`
	Drop          bool   `json:"drop,omitempty"`
}

type TableDesignIndex struct {
	Name    string   `json:"name"`
	Unique  bool     `json:"unique"`
	Columns []string `json:"columns"`
	Drop    bool     `json:"drop,omitempty"`
}

type TableDesignRequest struct {
	ConnectionID string              `json:"connectionId"`
	Schema       string              `json:"schema,omitempty"`
	Table        string              `json:"table"`
	Mode         string              `json:"mode"` // "create" | "alter"
	Engine       string              `json:"engine,omitempty"`
	Charset      string              `json:"charset,omitempty"`
	Comment      string              `json:"comment,omitempty"`
	Columns      []TableDesignColumn `json:"columns"`
	Indexes      []TableDesignIndex  `json:"indexes,omitempty"`
	Execute      bool                `json:"execute"`
}

type ExplainStep struct {
	ID         string `json:"id"`
	SelectType string `json:"selectType,omitempty"`
	Table      string `json:"table,omitempty"`
	Type       string `json:"type,omitempty"`
	Key        string `json:"key,omitempty"`
	Rows       string `json:"rows,omitempty"`
	Filtered   string `json:"filtered,omitempty"`
	Extra      string `json:"extra,omitempty"`
	Detail     string `json:"detail,omitempty"`
	Severity   string `json:"severity"` // "ok" | "warn" | "critical"
}

type ExplainReport struct {
	Query   string        `json:"query"`
	Columns []string      `json:"columns"`
	Rows    [][]string    `json:"rows"`
	Steps   []ExplainStep `json:"steps"`
	Hints   []string      `json:"hints"`
}

type ERTable struct {
	Schema  string       `json:"schema"`
	Name    string       `json:"name"`
	Columns []ColumnInfo `json:"columns"`
}

type ERRelation struct {
	Name       string `json:"name"`
	FromTable  string `json:"fromTable"`
	FromColumn string `json:"fromColumn"`
	ToTable    string `json:"toTable"`
	ToColumn   string `json:"toColumn"`
	Inferred   bool   `json:"inferred"`
}

type ERDiagram struct {
	Tables    []ERTable    `json:"tables"`
	Relations []ERRelation `json:"relations"`
}

type ServerProcess struct {
	ID      int64  `json:"id"`
	User    string `json:"user"`
	Host    string `json:"host"`
	DB      string `json:"db"`
	Command string `json:"command"`
	Time    int64  `json:"time"`
	State   string `json:"state"`
	Info    string `json:"info"`
}

type ServerKV struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

type ServerMonitorReport struct {
	Driver    string          `json:"driver"`
	Version   string          `json:"version"`
	Processes []ServerProcess `json:"processes"`
	Variables []ServerKV      `json:"variables"`
	Status    []ServerKV      `json:"status"`
}

type DumpRequest struct {
	ConnectionID string   `json:"connectionId"`
	Tables       []string `json:"tables,omitempty"`
	IncludeData  bool     `json:"includeData"`
	DropIfExists bool     `json:"dropIfExists"`
	MaxRows      int      `json:"maxRows,omitempty"`
}

var (
	skipVerifyTLSOnce sync.Once
	customTLSMu       sync.Mutex
	customTLSMap      = map[string]bool{}
	jdbcOnlyParams    = map[string]bool{
		"usessl":                  true,
		"sslmode":                 true,
		"servertimezone":          true,
		"characterencoding":       true,
		"useunicode":              true,
		"zerodatetimebehavior":    true,
		"allowpublickeyretrieval": true,
		"autoreconnect":           true,
		"connecttimeout":          true,
		"sockettimeout":           true,
		"useinformationSchema":    true,
		"useinformationschema":    true,
		"rewritebatchedstatements": true,
		"tinyint1isbit":           true,
		"nullcatalogmeanscurrent": true,
		"useaffectedrows":         true,
		"verifyservercertificate": true,
		"user":                    true,
		"username":                true,
		"password":                true,
		"pwd":                     true,
		"tls":                     true,
		"interpolateparams":       true,
	}
)

func registerSkipVerifyTLS() {
	skipVerifyTLSOnce.Do(func() {
		_ = mysql.RegisterTLSConfig("mb-skip-verify", &tls.Config{
			InsecureSkipVerify: true, // #nosec G402 - explicit user choice in DB connection SSL dropdown
		})
	})
}

func resolveMySQLTLSProfile(cfg ConnectionConfig) (string, error) {
	mode := strings.ToLower(strings.TrimSpace(cfg.SSLMode))
	if strings.TrimSpace(cfg.SSLCAPath) != "" || strings.TrimSpace(cfg.SSLCertPath) != "" {
		hasher := sha256.New()
		_, _ = hasher.Write([]byte(cfg.SSLCAPath + "|" + cfg.SSLCertPath + "|" + cfg.SSLKeyPath + "|" + mode))
		name := "mb-ca-" + hex.EncodeToString(hasher.Sum(nil))[:12]

		customTLSMu.Lock()
		defer customTLSMu.Unlock()
		if !customTLSMap[name] {
			tlsCfg := &tls.Config{
				InsecureSkipVerify: mode == "skip-verify", // #nosec G402 - explicit user choice
			}
			if caPath := strings.TrimSpace(cfg.SSLCAPath); caPath != "" {
				pemBytes, err := os.ReadFile(caPath)
				if err != nil {
					return "", fmt.Errorf("failed to read SSL CA file: %w", err)
				}
				pool := x509.NewCertPool()
				if !pool.AppendCertsFromPEM(pemBytes) {
					return "", errors.New("invalid PEM in SSL CA file")
				}
				tlsCfg.RootCAs = pool
			}
			if certPath, keyPath := strings.TrimSpace(cfg.SSLCertPath), strings.TrimSpace(cfg.SSLKeyPath); certPath != "" && keyPath != "" {
				cert, err := tls.LoadX509KeyPair(certPath, keyPath)
				if err != nil {
					return "", fmt.Errorf("failed to load SSL client cert/key: %w", err)
				}
				tlsCfg.Certificates = []tls.Certificate{cert}
			}
			if err := mysql.RegisterTLSConfig(name, tlsCfg); err != nil {
				return "", err
			}
			customTLSMap[name] = true
		}
		return name, nil
	}

	switch mode {
	case "", "disable", "false":
		return "false", nil
	case "preferred":
		return "preferred", nil
	case "skip-verify":
		registerSkipVerifyTLS()
		return "mb-skip-verify", nil
	case "require":
		registerSkipVerifyTLS()
		return "mb-skip-verify", nil
	case "verify-full", "true":
		return "true", nil
	default:
		return "false", nil
	}
}

// buildMySQLDSN builds a native go-sql-driver/mysql DSN using mysql.Config so passwords containing
// '@', '/', '?', '#', ':', '!', '%' never corrupt parsing, JDBC-only flags are safely translated,
// and TLS/Timezone/Charset are applied cleanly.
func buildMySQLDSN(cfg ConnectionConfig, effectiveHost string, effectivePort int) (string, error) {
	mc := mysql.NewConfig()
	mc.User = cfg.Username
	mc.Passwd = cfg.Password
	mc.DBName = strings.TrimSpace(cfg.Database)
	mc.ParseTime = true
	mc.MultiStatements = true
	mc.InterpolateParams = true
	mc.AllowNativePasswords = true
	mc.AllowCleartextPasswords = true

	timeoutSec := cfg.TimeoutSec
	if timeoutSec <= 0 {
		timeoutSec = 10
	}
	mc.Timeout = time.Duration(timeoutSec) * time.Second

	host := strings.TrimSpace(effectiveHost)
	if host == "" {
		host = "127.0.0.1"
	}
	if strings.HasPrefix(host, "/") || strings.HasSuffix(strings.ToLower(host), ".sock") {
		mc.Net = "unix"
		mc.Addr = host
	} else {
		port := effectivePort
		if port <= 0 {
			port = 3306
		}
		mc.Net = "tcp"
		mc.Addr = net.JoinHostPort(host, strconv.Itoa(port))
	}

	tz := strings.TrimSpace(cfg.Timezone)
	if tz != "" && !strings.EqualFold(tz, "local") {
		if loc, err := time.LoadLocation(tz); err == nil {
			mc.Loc = loc
		}
	}

	tlsProfile, err := resolveMySQLTLSProfile(cfg)
	if err != nil {
		return "", err
	}
	mc.TLSConfig = tlsProfile

	params := map[string]string{}
	if cs := strings.TrimSpace(cfg.Charset); cs != "" {
		params["charset"] = normalizeMySQLCharset(cs)
	}
	if rawP := strings.TrimSpace(cfg.Params); rawP != "" {
		for _, pair := range strings.Split(strings.ReplaceAll(rawP, ";", "&"), "&") {
			pair = strings.TrimSpace(pair)
			if pair == "" {
				continue
			}
			kv := strings.SplitN(pair, "=", 2)
			if len(kv) != 2 {
				continue
			}
			k := strings.TrimSpace(kv[0])
			v := strings.TrimSpace(kv[1])
			kl := strings.ToLower(k)
			if kl == "" || jdbcOnlyParams[kl] {
				if kl == "servertimezone" && mc.Loc == time.UTC && tz == "" {
					if loc, err := time.LoadLocation(v); err == nil {
						mc.Loc = loc
					}
				} else if (kl == "characterencoding" || kl == "charset") && params["charset"] == "" {
					params["charset"] = normalizeMySQLCharset(v)
				} else if kl == "interpolateparams" {
					mc.InterpolateParams = !strings.EqualFold(v, "false") && v != "0"
				}
				continue
			}
			params[k] = v
		}
	}
	if len(params) > 0 {
		mc.Params = params
	}
	return mc.FormatDSN(), nil
}

func normalizeMySQLCharset(cs string) string {
	switch strings.ToLower(strings.TrimSpace(cs)) {
	case "utf-8", "utf8", "utf8mb4":
		return "utf8mb4"
	case "gb2312", "gbk":
		return "gbk"
	case "latin-1", "latin1", "iso-8859-1":
		return "latin1"
	default:
		return strings.TrimSpace(cs)
	}
}

// BuildCanonicalURL builds a canonical JDBC / URI representation of cfg for bidirectional URL sync.
func BuildCanonicalURL(cfg ConnectionConfig) string {
	drv := normalizeDriver(cfg.Driver)
	if drv == "" {
		drv = "mysql"
	}
	host := strings.TrimSpace(cfg.Host)
	if host == "" && drv != "sqlite" {
		host = "127.0.0.1"
	}
	port := cfg.Port
	if port <= 0 {
		port = defaultPortForDriver(drv)
	}
	switch drv {
	case "sqlite":
		return "jdbc:sqlite:" + strings.TrimSpace(cfg.Database)
	case "redis":
		scheme := "redis"
		if strings.EqualFold(cfg.SSLMode, "require") || strings.EqualFold(cfg.SSLMode, "verify-full") {
			scheme = "rediss"
		}
		db := strings.TrimSpace(cfg.Database)
		if db == "" {
			db = "0"
		}
		return fmt.Sprintf("%s://%s/%s", scheme, net.JoinHostPort(host, strconv.Itoa(port)), db)
	case "elasticsearch":
		scheme := "es"
		if strings.EqualFold(cfg.SSLMode, "require") || strings.EqualFold(cfg.SSLMode, "verify-full") {
			scheme = "https"
		}
		base := fmt.Sprintf("%s://%s", scheme, net.JoinHostPort(host, strconv.Itoa(port)))
		if db := strings.TrimSpace(cfg.Database); db != "" {
			base += "/" + url.PathEscape(db)
		}
		return base
	case "postgres":
		q := url.Values{}
		if ssl := strings.TrimSpace(cfg.SSLMode); ssl != "" {
			q.Set("sslmode", ssl)
		}
		u := fmt.Sprintf("jdbc:postgresql://%s/%s", net.JoinHostPort(host, strconv.Itoa(port)), strings.TrimSpace(cfg.Database))
		if enc := q.Encode(); enc != "" {
			u += "?" + enc
		}
		return u
	default: // mysql
		q := url.Values{}
		if ssl := strings.TrimSpace(cfg.SSLMode); ssl != "" {
			switch strings.ToLower(ssl) {
			case "disable", "false":
				q.Set("useSSL", "false")
			case "preferred":
				q.Set("sslMode", "PREFERRED")
			case "skip-verify":
				q.Set("useSSL", "true")
				q.Set("sslMode", "skip-verify")
			case "require":
				q.Set("useSSL", "true")
				q.Set("sslMode", "REQUIRED")
			case "verify-full", "true":
				q.Set("useSSL", "true")
				q.Set("sslMode", "VERIFY_IDENTITY")
			}
		}
		if tz := strings.TrimSpace(cfg.Timezone); tz != "" {
			q.Set("serverTimezone", tz)
		}
		if cs := strings.TrimSpace(cfg.Charset); cs != "" {
			q.Set("characterEncoding", cs)
		}
		if p := strings.TrimSpace(cfg.Params); p != "" {
			for _, pair := range strings.Split(strings.ReplaceAll(p, ";", "&"), "&") {
				kv := strings.SplitN(strings.TrimSpace(pair), "=", 2)
				if len(kv) == 2 && strings.TrimSpace(kv[0]) != "" {
					q.Set(strings.TrimSpace(kv[0]), strings.TrimSpace(kv[1]))
				}
			}
		}
		base := fmt.Sprintf("jdbc:mysql://%s/%s", net.JoinHostPort(host, strconv.Itoa(port)), strings.TrimSpace(cfg.Database))
		if enc := q.Encode(); enc != "" {
			base += "?" + enc
		}
		return base
	}
}

// SetTunnelFactory installs a custom SSH/port-forward tunnel factory (used in automated tests).
func (m *Manager) SetTunnelFactory(fn TunnelFactory) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.tunnelFactory = fn
}

func (m *Manager) closeTunnelLocked(id string) {
	if t, ok := m.tunnels[id]; ok {
		if t.closeFn != nil {
			t.closeFn()
		}
		delete(m.tunnels, id)
	}
}

func (m *Manager) CloseAll() {
	m.mu.Lock()
	defer m.mu.Unlock()
	for id, tx := range m.txs {
		_ = tx.Rollback()
		delete(m.txs, id)
	}
	for id, pool := range m.pools {
		_ = pool.Close()
		delete(m.pools, id)
	}
	for id, t := range m.tunnels {
		if t.closeFn != nil {
			t.closeFn()
		}
		delete(m.tunnels, id)
	}
}

func defaultOpenSSHTunnel(cfg ConnectionConfig, remoteHost string, remotePort int) (string, int, func(), error) {
	sshHost := strings.TrimSpace(cfg.SSHHost)
	if sshHost == "" {
		return "", 0, nil, errors.New("SSH host is required when SSH tunnel is enabled")
	}
	sshPort := cfg.SSHPort
	if sshPort <= 0 {
		sshPort = 22
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return "", 0, nil, err
	}
	localPort := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()

	target := sshHost
	if u := strings.TrimSpace(cfg.SSHUser); u != "" {
		target = u + "@" + sshHost
	}
	args := []string{
		"-N",
		"-L", fmt.Sprintf("127.0.0.1:%d:%s:%d", localPort, remoteHost, remotePort),
		"-p", strconv.Itoa(sshPort),
		"-o", "BatchMode=yes",
		"-o", "ExitOnForwardFailure=yes",
		"-o", "ConnectTimeout=8",
		"-o", "StrictHostKeyChecking=accept-new",
	}
	if kp := strings.TrimSpace(cfg.SSHKeyPath); kp != "" {
		args = append(args, "-i", kp)
	}
	args = append(args, target)

	cmd := exec.Command("ssh", args...)
	if err := cmd.Start(); err != nil {
		return "", 0, nil, fmt.Errorf("failed to start ssh tunnel: %w", err)
	}
	closeFn := func() {
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
			_, _ = cmd.Process.Wait()
		}
	}

	deadline := time.Now().Add(8 * time.Second)
	addr := net.JoinHostPort("127.0.0.1", strconv.Itoa(localPort))
	for time.Now().Before(deadline) {
		c, dialErr := net.DialTimeout("tcp", addr, 250*time.Millisecond)
		if dialErr == nil {
			_ = c.Close()
			return "127.0.0.1", localPort, closeFn, nil
		}
		time.Sleep(120 * time.Millisecond)
	}
	closeFn()
	return "", 0, nil, errors.New("SSH tunnel did not become ready within 8s")
}

func (m *Manager) resolveEndpoint(cfg ConnectionConfig, cacheForID bool) (string, int, func(), error) {
	drv := normalizeDriver(cfg.Driver)
	host := strings.TrimSpace(cfg.Host)
	if host == "" && drv != "sqlite" {
		host = "127.0.0.1"
	}
	port := cfg.Port
	if port <= 0 {
		port = defaultPortForDriver(drv)
	}
	if !cfg.SSHEnabled || drv == "sqlite" {
		return host, port, nil, nil
	}

	key := fmt.Sprintf("%s:%d|%s:%d|%s|%s", cfg.SSHHost, cfg.SSHPort, host, port, cfg.SSHUser, cfg.SSHKeyPath)
	if cacheForID && cfg.ID != "" {
		m.mu.RLock()
		existing, ok := m.tunnels[cfg.ID]
		m.mu.RUnlock()
		if ok && existing.key == key {
			return existing.host, existing.port, nil, nil
		}
	}

	m.mu.RLock()
	factory := m.tunnelFactory
	m.mu.RUnlock()
	if factory == nil {
		factory = defaultOpenSSHTunnel
	}
	lHost, lPort, closeFn, err := factory(cfg, host, port)
	if err != nil {
		return "", 0, nil, err
	}
	if cacheForID && cfg.ID != "" {
		m.mu.Lock()
		m.closeTunnelLocked(cfg.ID)
		m.tunnels[cfg.ID] = &managedTunnel{key: key, host: lHost, port: lPort, closeFn: closeFn}
		m.mu.Unlock()
		return lHost, lPort, nil, nil
	}
	return lHost, lPort, closeFn, nil
}

// TestConnectionWithLatency tests connectivity and returns server version string and round-trip latency (ms).
func (m *Manager) TestConnectionWithLatency(cfg ConnectionConfig) (string, int64, error) {
	start := time.Now()
	ver, err := m.TestConnection(cfg)
	return ver, time.Since(start).Milliseconds(), err
}

// ProbeDatabases opens a transient server-level connection (empty DB for MySQL) and lists accessible schemas.
func (m *Manager) ProbeDatabases(cfg ConnectionConfig) ([]string, string, int64, error) {
	drv := normalizeDriver(cfg.Driver)
	if drv == "redis" {
		start := time.Now()
		ver, err := testRedisConnection(cfg)
		if err != nil {
			return nil, "", time.Since(start).Milliseconds(), err
		}
		out := make([]string, 16)
		for i := 0; i < 16; i++ {
			out[i] = strconv.Itoa(i)
		}
		return out, ver, time.Since(start).Milliseconds(), nil
	}
	if drv == "sqlite" {
		start := time.Now()
		ver, err := m.TestConnection(cfg)
		return []string{filepath.Base(cfg.Database)}, ver, time.Since(start).Milliseconds(), err
	}
	if drv == "elasticsearch" {
		start := time.Now()
		ver, err := testElasticsearchConnection(cfg)
		return []string{}, ver, time.Since(start).Milliseconds(), err
	}

	probeCfg := cfg
	probeCfg.Driver = drv
	if drv == "mysql" {
		probeCfg.Database = ""
	} else if drv == "postgres" && strings.TrimSpace(probeCfg.Database) == "" {
		probeCfg.Database = "postgres"
	}

	effHost, effPort, cleanup, err := m.resolveEndpoint(probeCfg, false)
	if err != nil {
		return nil, "", 0, err
	}
	if cleanup != nil {
		defer cleanup()
	}
	driverName, dsn, err := buildDSNWithEndpoint(probeCfg, effHost, effPort)
	if err != nil {
		return nil, "", 0, err
	}
	conn, err := sql.Open(driverName, dsn)
	if err != nil {
		return nil, "", 0, err
	}
	defer conn.Close()

	start := time.Now()
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if err := conn.PingContext(ctx); err != nil {
		return nil, "", time.Since(start).Milliseconds(), err
	}
	latency := time.Since(start).Milliseconds()

	var ver string
	var userDBs, sysDBs []string
	if drv == "mysql" {
		_ = conn.QueryRowContext(ctx, "SELECT VERSION()").Scan(&ver)
		ver = "MySQL/MariaDB " + ver
		rows, qErr := conn.QueryContext(ctx, "SHOW DATABASES")
		if qErr != nil {
			return nil, ver, latency, qErr
		}
		defer rows.Close()
		for rows.Next() {
			var name string
			if rows.Scan(&name) == nil && name != "" {
				switch strings.ToLower(name) {
				case "information_schema", "performance_schema", "mysql", "sys":
					sysDBs = append(sysDBs, name)
				default:
					userDBs = append(userDBs, name)
				}
			}
		}
		sort.Strings(userDBs)
		sort.Strings(sysDBs)
		return append(userDBs, sysDBs...), ver, latency, nil
	}
	_ = conn.QueryRowContext(ctx, "SELECT version()").Scan(&ver)
	rows, qErr := conn.QueryContext(ctx, "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname")
	if qErr != nil {
		return nil, ver, latency, qErr
	}
	defer rows.Close()
	for rows.Next() {
		var name string
		if rows.Scan(&name) == nil && name != "" {
			userDBs = append(userDBs, name)
		}
	}
	return userDBs, ver, latency, nil
}

// SplitSQLStatements splits raw SQL text into individual statements while respecting
// single/double/backtick quotes, escape sequences, and -- / # / /* ... */ comments.
func SplitSQLStatements(raw string) []string {
	var stmts []string
	var cur strings.Builder
	n := len(raw)
	inSingle, inDouble, inBacktick := false, false, false
	inLineComment, inBlockComment := false, false

	flush := func() {
		s := strings.TrimSpace(cur.String())
		if s != "" {
			stmts = append(stmts, s)
		}
		cur.Reset()
	}

	for i := 0; i < n; i++ {
		c := raw[i]
		var next byte
		if i+1 < n {
			next = raw[i+1]
		}
		if inLineComment {
			cur.WriteByte(c)
			if c == '\n' {
				inLineComment = false
			}
			continue
		}
		if inBlockComment {
			cur.WriteByte(c)
			if c == '*' && next == '/' {
				cur.WriteByte(next)
				i++
				inBlockComment = false
			}
			continue
		}
		if inSingle {
			cur.WriteByte(c)
			if c == '\\' && i+1 < n {
				cur.WriteByte(next)
				i++
			} else if c == '\'' && next == '\'' {
				cur.WriteByte(next)
				i++
			} else if c == '\'' {
				inSingle = false
			}
			continue
		}
		if inDouble {
			cur.WriteByte(c)
			if c == '\\' && i+1 < n {
				cur.WriteByte(next)
				i++
			} else if c == '"' && next == '"' {
				cur.WriteByte(next)
				i++
			} else if c == '"' {
				inDouble = false
			}
			continue
		}
		if inBacktick {
			cur.WriteByte(c)
			if c == '`' && next == '`' {
				cur.WriteByte(next)
				i++
			} else if c == '`' {
				inBacktick = false
			}
			continue
		}

		// Outside quotes & comments
		if c == '-' && next == '-' && (i+2 >= n || raw[i+2] == ' ' || raw[i+2] == '\t' || raw[i+2] == '\r' || raw[i+2] == '\n') {
			inLineComment = true
			cur.WriteByte(c)
			continue
		}
		if c == '#' {
			inLineComment = true
			cur.WriteByte(c)
			continue
		}
		if c == '/' && next == '*' {
			inBlockComment = true
			cur.WriteByte(c)
			cur.WriteByte(next)
			i++
			continue
		}
		if c == '\'' {
			inSingle = true
			cur.WriteByte(c)
			continue
		}
		if c == '"' {
			inDouble = true
			cur.WriteByte(c)
			continue
		}
		if c == '`' {
			inBacktick = true
			cur.WriteByte(c)
			continue
		}
		if c == ';' {
			flush()
			continue
		}
		cur.WriteByte(c)
	}
	flush()
	return stmts
}

// ==================== MANUAL TRANSACTION CONTROL ====================

func (m *Manager) HasActiveTx(id string) bool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	_, ok := m.txs[id]
	return ok
}

func (m *Manager) BeginTx(id string) error {
	pool, cfg, err := m.getPool(id)
	if err != nil {
		return err
	}
	drv := normalizeDriver(cfg.Driver)
	if drv == "redis" || drv == "elasticsearch" {
		return errors.New("transactions are only supported on SQL databases")
	}
	m.mu.Lock()
	if _, exists := m.txs[id]; exists {
		m.mu.Unlock()
		return nil
	}
	m.mu.Unlock()

	tx, err := pool.BeginTx(context.Background(), nil)
	if err != nil {
		return err
	}
	m.mu.Lock()
	if _, exists := m.txs[id]; exists {
		m.mu.Unlock()
		_ = tx.Rollback()
		return nil
	}
	m.txs[id] = tx
	m.mu.Unlock()
	return nil
}

func (m *Manager) CommitTx(id string) error {
	m.mu.Lock()
	tx, ok := m.txs[id]
	if ok {
		delete(m.txs, id)
	}
	m.mu.Unlock()
	if !ok {
		return errors.New("no active transaction")
	}
	return tx.Commit()
}

func (m *Manager) RollbackTx(id string) error {
	m.mu.Lock()
	tx, ok := m.txs[id]
	if ok {
		delete(m.txs, id)
	}
	m.mu.Unlock()
	if !ok {
		return errors.New("no active transaction")
	}
	return tx.Rollback()
}

// ==================== DATABASE OBJECTS (VIEWS / ROUTINES / TRIGGERS) ====================

func (m *Manager) ListDBObjects(id, schema string) (*DBObjectsReport, error) {
	pool, cfg, err := m.getPool(id)
	if err != nil {
		return nil, err
	}
	drv := normalizeDriver(cfg.Driver)
	targetSchema := strings.TrimSpace(schema)
	if targetSchema == "" {
		targetSchema = strings.TrimSpace(cfg.Database)
	}
	rep := &DBObjectsReport{
		Schema:   targetSchema,
		Views:    []string{},
		Routines: []string{},
		Triggers: []string{},
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	switch drv {
	case "sqlite":
		rep.Schema = "main"
		if rows, err := pool.QueryContext(ctx, `SELECT name FROM sqlite_master WHERE type = 'view' AND name NOT LIKE 'sqlite_%' ORDER BY name`); err == nil {
			for rows.Next() {
				var name string
				if rows.Scan(&name) == nil && name != "" {
					rep.Views = append(rep.Views, name)
				}
			}
			_ = rows.Close()
		}
		if rows, err := pool.QueryContext(ctx, `SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name`); err == nil {
			for rows.Next() {
				var name string
				if rows.Scan(&name) == nil && name != "" {
					rep.Triggers = append(rep.Triggers, name)
				}
			}
			_ = rows.Close()
		}
	case "mysql":
		if targetSchema != "" {
			if rows, err := pool.QueryContext(ctx, `SELECT table_name FROM information_schema.views WHERE table_schema = ? ORDER BY table_name`, targetSchema); err == nil {
				for rows.Next() {
					var name string
					if rows.Scan(&name) == nil && name != "" {
						rep.Views = append(rep.Views, name)
					}
				}
				_ = rows.Close()
			}
			if rows, err := pool.QueryContext(ctx, `SELECT routine_name FROM information_schema.routines WHERE routine_schema = ? ORDER BY routine_name`, targetSchema); err == nil {
				for rows.Next() {
					var name string
					if rows.Scan(&name) == nil && name != "" {
						rep.Routines = append(rep.Routines, name)
					}
				}
				_ = rows.Close()
			}
			if rows, err := pool.QueryContext(ctx, `SELECT trigger_name FROM information_schema.triggers WHERE trigger_schema = ? ORDER BY trigger_name`, targetSchema); err == nil {
				for rows.Next() {
					var name string
					if rows.Scan(&name) == nil && name != "" {
						rep.Triggers = append(rep.Triggers, name)
					}
				}
				_ = rows.Close()
			}
		} else {
			if rows, err := pool.QueryContext(ctx, `SELECT table_name FROM information_schema.views WHERE table_schema = DATABASE() ORDER BY table_name`); err == nil {
				for rows.Next() {
					var name string
					if rows.Scan(&name) == nil && name != "" {
						rep.Views = append(rep.Views, name)
					}
				}
				_ = rows.Close()
			}
			if rows, err := pool.QueryContext(ctx, `SELECT routine_name FROM information_schema.routines WHERE routine_schema = DATABASE() ORDER BY routine_name`); err == nil {
				for rows.Next() {
					var name string
					if rows.Scan(&name) == nil && name != "" {
						rep.Routines = append(rep.Routines, name)
					}
				}
				_ = rows.Close()
			}
			if rows, err := pool.QueryContext(ctx, `SELECT trigger_name FROM information_schema.triggers WHERE trigger_schema = DATABASE() ORDER BY trigger_name`); err == nil {
				for rows.Next() {
					var name string
					if rows.Scan(&name) == nil && name != "" {
						rep.Triggers = append(rep.Triggers, name)
					}
				}
				_ = rows.Close()
			}
		}
	case "postgres":
		if targetSchema == "" {
			targetSchema = "public"
		}
		if rows, err := pool.QueryContext(ctx, `SELECT table_name FROM information_schema.views WHERE table_schema = $1 ORDER BY table_name`, targetSchema); err == nil {
			for rows.Next() {
				var name string
				if rows.Scan(&name) == nil && name != "" {
					rep.Views = append(rep.Views, name)
				}
			}
			_ = rows.Close()
		}
		if rows, err := pool.QueryContext(ctx, `SELECT routine_name FROM information_schema.routines WHERE routine_schema = $1 ORDER BY routine_name`, targetSchema); err == nil {
			for rows.Next() {
				var name string
				if rows.Scan(&name) == nil && name != "" {
					rep.Routines = append(rep.Routines, name)
				}
			}
			_ = rows.Close()
		}
		if rows, err := pool.QueryContext(ctx, `SELECT trigger_name FROM information_schema.triggers WHERE trigger_schema = $1 ORDER BY trigger_name`, targetSchema); err == nil {
			for rows.Next() {
				var name string
				if rows.Scan(&name) == nil && name != "" {
					rep.Triggers = append(rep.Triggers, name)
				}
			}
			_ = rows.Close()
		}
	}
	return rep, nil
}

// ==================== VISUAL TABLE DESIGNER (CREATE / ALTER TABLE) ====================

func escapeSQLSingleQuote(s string) string {
	return strings.ReplaceAll(s, "'", "''")
}

func (m *Manager) DesignTable(req TableDesignRequest) (string, error) {
	cfg, err := m.getConfig(req.ConnectionID)
	if err != nil {
		return "", err
	}
	if req.Execute && cfg.ReadOnly {
		return "", errors.New("connection is read-only")
	}
	tbl := strings.TrimSpace(req.Table)
	if tbl == "" {
		return "", errors.New("table name is required")
	}
	drv := normalizeDriver(cfg.Driver)
	tblRef := quoteIdent(drv, tbl)
	if drv == "mysql" && strings.TrimSpace(req.Schema) != "" {
		tblRef = quoteIdent("mysql", req.Schema) + "." + tblRef
	} else if drv == "postgres" && strings.TrimSpace(req.Schema) != "" {
		tblRef = quoteIdent("postgres", req.Schema) + "." + tblRef
	}

	mode := strings.ToLower(strings.TrimSpace(req.Mode))
	if mode == "" {
		mode = "create"
	}

	var stmts []string
	buildColDef := func(c TableDesignColumn) string {
		colType := strings.TrimSpace(c.Type)
		if colType == "" {
			if drv == "sqlite" {
				colType = "TEXT"
			} else {
				colType = "VARCHAR(255)"
			}
		}
		if drv == "sqlite" && c.AutoIncrement && c.PrimaryKey {
			return fmt.Sprintf("%s INTEGER PRIMARY KEY AUTOINCREMENT", quoteIdent("sqlite", c.Name))
		}
		parts := []string{quoteIdent(drv, c.Name), colType}
		if !c.Nullable || c.PrimaryKey {
			parts = append(parts, "NOT NULL")
		}
		if drv == "mysql" && c.AutoIncrement {
			parts = append(parts, "AUTO_INCREMENT")
		}
		if d := strings.TrimSpace(c.DefaultVal); d != "" {
			up := strings.ToUpper(d)
			if up == "NULL" || up == "CURRENT_TIMESTAMP" || up == "NOW()" || regexp.MustCompile(`^-?\d+(\.\d+)?$`).MatchString(d) {
				parts = append(parts, "DEFAULT "+d)
			} else {
				parts = append(parts, fmt.Sprintf("DEFAULT '%s'", escapeSQLSingleQuote(d)))
			}
		}
		if drv == "mysql" && strings.TrimSpace(c.Comment) != "" {
			parts = append(parts, fmt.Sprintf("COMMENT '%s'", escapeSQLSingleQuote(c.Comment)))
		}
		return strings.Join(parts, " ")
	}

	if mode == "create" {
		if len(req.Columns) == 0 {
			return "", errors.New("at least one column is required")
		}
		var defs []string
		var pks []string
		hasSQLiteAutoPK := false
		for _, c := range req.Columns {
			if c.Drop || strings.TrimSpace(c.Name) == "" {
				continue
			}
			defs = append(defs, "  "+buildColDef(c))
			if c.PrimaryKey {
				if drv == "sqlite" && c.AutoIncrement {
					hasSQLiteAutoPK = true
				} else {
					pks = append(pks, quoteIdent(drv, c.Name))
				}
			}
		}
		if len(pks) > 0 && !hasSQLiteAutoPK {
			defs = append(defs, fmt.Sprintf("  PRIMARY KEY (%s)", strings.Join(pks, ", ")))
		}
		if drv == "mysql" {
			for _, ix := range req.Indexes {
				if ix.Drop || strings.TrimSpace(ix.Name) == "" || len(ix.Columns) == 0 {
					continue
				}
				quotedCols := make([]string, len(ix.Columns))
				for i, col := range ix.Columns {
					quotedCols[i] = quoteIdent("mysql", col)
				}
				kind := "KEY"
				if ix.Unique {
					kind = "UNIQUE KEY"
				}
				defs = append(defs, fmt.Sprintf("  %s %s (%s)", kind, quoteIdent("mysql", ix.Name), strings.Join(quotedCols, ", ")))
			}
		}
		createSQL := fmt.Sprintf("CREATE TABLE %s (\n%s\n)", tblRef, strings.Join(defs, ",\n"))
		if drv == "mysql" {
			engine := strings.TrimSpace(req.Engine)
			if engine == "" {
				engine = "InnoDB"
			}
			charset := strings.TrimSpace(req.Charset)
			if charset == "" {
				charset = "utf8mb4"
			}
			createSQL += fmt.Sprintf(" ENGINE=%s DEFAULT CHARSET=%s", engine, normalizeMySQLCharset(charset))
			if cmt := strings.TrimSpace(req.Comment); cmt != "" {
				createSQL += fmt.Sprintf(" COMMENT='%s'", escapeSQLSingleQuote(cmt))
			}
		}
		stmts = append(stmts, createSQL+";")
		if drv != "mysql" {
			for _, ix := range req.Indexes {
				if ix.Drop || strings.TrimSpace(ix.Name) == "" || len(ix.Columns) == 0 {
					continue
				}
				quotedCols := make([]string, len(ix.Columns))
				for i, col := range ix.Columns {
					quotedCols[i] = quoteIdent(drv, col)
				}
				uniq := ""
				if ix.Unique {
					uniq = "UNIQUE "
				}
				stmts = append(stmts, fmt.Sprintf("CREATE %sINDEX %s ON %s (%s);", uniq, quoteIdent(drv, ix.Name), tblRef, strings.Join(quotedCols, ", ")))
			}
		}
	} else { // alter
		for _, c := range req.Columns {
			name := strings.TrimSpace(c.Name)
			if name == "" && !c.Drop {
				continue
			}
			if c.Drop {
				target := name
				if target == "" {
					target = c.OriginalName
				}
				if target != "" {
					stmts = append(stmts, fmt.Sprintf("ALTER TABLE %s DROP COLUMN %s;", tblRef, quoteIdent(drv, target)))
				}
				continue
			}
			if strings.TrimSpace(c.OriginalName) == "" {
				stmts = append(stmts, fmt.Sprintf("ALTER TABLE %s ADD COLUMN %s;", tblRef, buildColDef(c)))
			} else if drv == "mysql" {
				if c.OriginalName != name {
					stmts = append(stmts, fmt.Sprintf("ALTER TABLE %s CHANGE COLUMN %s %s;", tblRef, quoteIdent("mysql", c.OriginalName), buildColDef(c)))
				} else {
					stmts = append(stmts, fmt.Sprintf("ALTER TABLE %s MODIFY COLUMN %s;", tblRef, buildColDef(c)))
				}
			} else if drv == "postgres" {
				if c.OriginalName != name {
					stmts = append(stmts, fmt.Sprintf("ALTER TABLE %s RENAME COLUMN %s TO %s;", tblRef, quoteIdent("postgres", c.OriginalName), quoteIdent("postgres", name)))
				}
				stmts = append(stmts, fmt.Sprintf("ALTER TABLE %s ALTER COLUMN %s TYPE %s;", tblRef, quoteIdent("postgres", name), c.Type))
			}
		}
		for _, ix := range req.Indexes {
			ixName := strings.TrimSpace(ix.Name)
			if ixName == "" {
				continue
			}
			if ix.Drop {
				if drv == "mysql" {
					stmts = append(stmts, fmt.Sprintf("ALTER TABLE %s DROP INDEX %s;", tblRef, quoteIdent("mysql", ixName)))
				} else {
					stmts = append(stmts, fmt.Sprintf("DROP INDEX IF EXISTS %s;", quoteIdent(drv, ixName)))
				}
				continue
			}
			if len(ix.Columns) == 0 {
				continue
			}
			quotedCols := make([]string, len(ix.Columns))
			for i, col := range ix.Columns {
				quotedCols[i] = quoteIdent(drv, col)
			}
			if drv == "mysql" {
				kind := "INDEX"
				if ix.Unique {
					kind = "UNIQUE INDEX"
				}
				stmts = append(stmts, fmt.Sprintf("ALTER TABLE %s ADD %s %s (%s);", tblRef, kind, quoteIdent("mysql", ixName), strings.Join(quotedCols, ", ")))
			} else {
				uniq := ""
				if ix.Unique {
					uniq = "UNIQUE "
				}
				stmts = append(stmts, fmt.Sprintf("CREATE %sINDEX %s ON %s (%s);", uniq, quoteIdent(drv, ixName), tblRef, strings.Join(quotedCols, ", ")))
			}
		}
		if drv == "mysql" && strings.TrimSpace(req.Comment) != "" {
			stmts = append(stmts, fmt.Sprintf("ALTER TABLE %s COMMENT='%s';", tblRef, escapeSQLSingleQuote(req.Comment)))
		}
	}

	ddl := strings.Join(stmts, "\n")
	if req.Execute && len(stmts) > 0 {
		pool, _, err := m.getPool(req.ConnectionID)
		if err != nil {
			return ddl, err
		}
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		for _, s := range stmts {
			if _, err := pool.ExecContext(ctx, s); err != nil {
				return ddl, err
			}
		}
	}
	return ddl, nil
}

// ==================== VISUAL EXPLAIN ANALYZER ====================

func (m *Manager) AnalyzeExplain(id, query string) (*ExplainReport, error) {
	cfg, err := m.getConfig(id)
	if err != nil {
		return nil, err
	}
	q := strings.TrimSpace(query)
	if q == "" {
		return nil, errors.New("SQL query is required for EXPLAIN")
	}
	drv := normalizeDriver(cfg.Driver)
	cleaned := regexp.MustCompile(`(?i)^EXPLAIN(\s+QUERY\s+PLAN)?\s+`).ReplaceAllString(q, "")
	explainSQL := "EXPLAIN " + cleaned
	if drv == "sqlite" {
		explainSQL = "EXPLAIN QUERY PLAN " + cleaned
	}
	res, err := m.ExecuteQuery(id, explainSQL, 200)
	if err != nil {
		return nil, err
	}
	rep := &ExplainReport{
		Query:   explainSQL,
		Columns: res.Columns,
		Rows:    make([][]string, 0, len(res.Rows)),
		Steps:   make([]ExplainStep, 0, len(res.Rows)),
		Hints:   []string{},
	}
	colIdx := map[string]int{}
	for i, c := range res.Columns {
		colIdx[strings.ToLower(c)] = i
	}
	cellStr := func(row []interface{}, names ...string) string {
		for _, n := range names {
			if i, ok := colIdx[n]; ok && i < len(row) && row[i] != nil {
				return fmt.Sprintf("%v", row[i])
			}
		}
		return ""
	}
	seenHint := map[string]bool{}
	addHint := func(h string) {
		if !seenHint[h] {
			seenHint[h] = true
			rep.Hints = append(rep.Hints, h)
		}
	}

	for _, r := range res.Rows {
		strRow := make([]string, len(r))
		for i, v := range r {
			if v == nil {
				strRow[i] = "NULL"
			} else {
				strRow[i] = fmt.Sprintf("%v", v)
			}
		}
		rep.Rows = append(rep.Rows, strRow)

		step := ExplainStep{
			ID:         cellStr(r, "id"),
			SelectType: cellStr(r, "select_type"),
			Table:      cellStr(r, "table"),
			Type:       cellStr(r, "type"),
			Key:        cellStr(r, "key"),
			Rows:       cellStr(r, "rows"),
			Filtered:   cellStr(r, "filtered"),
			Extra:      cellStr(r, "extra"),
			Detail:     cellStr(r, "detail", "query plan"),
			Severity:   "ok",
		}
		upType := strings.ToUpper(step.Type)
		upExtra := strings.ToUpper(step.Extra)
		upDetail := strings.ToUpper(step.Detail)
		if upType == "ALL" || (strings.Contains(upDetail, "SCAN ") && !strings.Contains(upDetail, "USING INDEX") && !strings.Contains(upDetail, "COVERING INDEX")) {
			step.Severity = "critical"
			tbl := step.Table
			if tbl == "" {
				tbl = "目标表"
			}
			addHint(fmt.Sprintf("检测到全表扫描（%s）：建议在 WHERE / JOIN 条件列上添加索引。", tbl))
		} else if upType == "INDEX" {
			step.Severity = "warn"
			addHint("检测到全索引扫描（type=INDEX）：建议检查查询列与索引顺序以启用覆盖索引或范围查找。")
		}
		if strings.Contains(upExtra, "USING FILESORT") || strings.Contains(upDetail, "USE TEMP B-TREE FOR ORDER BY") {
			if step.Severity == "ok" {
				step.Severity = "warn"
			}
			addHint("检测到文件排序（Using filesort）：建议为 ORDER BY 列建立联合索引。")
		}
		if strings.Contains(upExtra, "USING TEMPORARY") {
			if step.Severity == "ok" {
				step.Severity = "warn"
			}
			addHint("检测到临时表（Using temporary）：建议优化 GROUP BY / DISTINCT 或增加索引。")
		}
		rep.Steps = append(rep.Steps, step)
	}
	if len(rep.Hints) == 0 {
		rep.Hints = append(rep.Hints, "执行计划健康：未检测到全表扫描、文件排序或临时表风险。")
	}
	return rep, nil
}

// ==================== ER DIAGRAM GRAPH (PHYSICAL + INFERRED *_id) ====================

func (m *Manager) BuildERDiagram(id string) (*ERDiagram, error) {
	tree, err := m.IntrospectSchema(id)
	if err != nil {
		return nil, err
	}
	diag := &ERDiagram{
		Tables:    []ERTable{},
		Relations: []ERRelation{},
	}
	tableByLower := map[string]ERTable{}
	seenRel := map[string]bool{}
	limit := len(tree.Tables)
	if limit > 48 {
		limit = 48
	}

	for i := 0; i < limit; i++ {
		t := tree.Tables[i]
		if strings.EqualFold(t.Type, "VIEW") {
			continue
		}
		meta, _ := m.GetTableMetadata(id, t.Schema, t.Name)
		cols := tree.Columns[t.Name]
		if meta != nil && len(meta.Columns) > 0 {
			cols = meta.Columns
		}
		erT := ERTable{
			Schema:  t.Schema,
			Name:    t.Name,
			Columns: cols,
		}
		diag.Tables = append(diag.Tables, erT)
		tableByLower[strings.ToLower(t.Name)] = erT

		if meta != nil {
			for _, fk := range meta.ForeignKeys {
				key := strings.ToLower(t.Name + "." + fk.Column + "->" + fk.RefTable + "." + fk.RefColumn)
				if !seenRel[key] {
					seenRel[key] = true
					diag.Relations = append(diag.Relations, ERRelation{
						Name:       fk.Name,
						FromTable:  t.Name,
						FromColumn: fk.Column,
						ToTable:    fk.RefTable,
						ToColumn:   fk.RefColumn,
						Inferred:   false,
					})
				}
			}
		}
	}

	// Infer logical MySQL relationships when physical FKs are omitted (e.g. order_items.order_id -> orders.id / t_orders.id)
	for _, t := range diag.Tables {
		for _, c := range t.Columns {
			cl := strings.ToLower(c.Name)
			if !strings.HasSuffix(cl, "_id") || len(cl) <= 3 {
				continue
			}
			stem := strings.TrimSuffix(cl, "_id")
			candidates := []string{stem, stem + "s", "t_" + stem, "t_" + stem + "s"}
			for _, cand := range candidates {
				target, ok := tableByLower[cand]
				if !ok || strings.EqualFold(target.Name, t.Name) {
					continue
				}
				toCol := "id"
				for _, tc := range target.Columns {
					if tc.PrimaryKey {
						toCol = tc.Name
						break
					}
				}
				key := strings.ToLower(t.Name + "." + c.Name + "->" + target.Name + "." + toCol)
				if !seenRel[key] {
					seenRel[key] = true
					diag.Relations = append(diag.Relations, ERRelation{
						Name:       fmt.Sprintf("inferred_%s_%s", t.Name, c.Name),
						FromTable:  t.Name,
						FromColumn: c.Name,
						ToTable:    target.Name,
						ToColumn:   toCol,
						Inferred:   true,
					})
				}
				break
			}
		}
	}
	return diag, nil
}

// ==================== SERVER MONITOR & SESSION KILL ====================

func (m *Manager) GetServerMonitor(id, filter string) (*ServerMonitorReport, error) {
	pool, cfg, err := m.getPool(id)
	if err != nil {
		return nil, err
	}
	drv := normalizeDriver(cfg.Driver)
	rep := &ServerMonitorReport{
		Driver:    drv,
		Processes: []ServerProcess{},
		Variables: []ServerKV{},
		Status:    []ServerKV{},
	}
	fLow := strings.ToLower(strings.TrimSpace(filter))
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	switch drv {
	case "mysql":
		_ = pool.QueryRowContext(ctx, "SELECT VERSION()").Scan(&rep.Version)
		if rows, err := pool.QueryContext(ctx, "SHOW FULL PROCESSLIST"); err == nil {
			cols, _ := rows.Columns()
			for rows.Next() {
				vals := make([]interface{}, len(cols))
				ptrs := make([]interface{}, len(cols))
				for i := range vals {
					ptrs[i] = &vals[i]
				}
				if rows.Scan(ptrs...) != nil {
					continue
				}
				rm := map[string]string{}
				for i, cn := range cols {
					switch tv := vals[i].(type) {
					case []byte:
						rm[strings.ToLower(cn)] = string(tv)
					case nil:
					default:
						rm[strings.ToLower(cn)] = fmt.Sprintf("%v", tv)
					}
				}
				pid, _ := strconv.ParseInt(rm["id"], 10, 64)
				sec, _ := strconv.ParseInt(rm["time"], 10, 64)
				rep.Processes = append(rep.Processes, ServerProcess{
					ID:      pid,
					User:    rm["user"],
					Host:    rm["host"],
					DB:      rm["db"],
					Command: rm["command"],
					Time:    sec,
					State:   rm["state"],
					Info:    rm["info"],
				})
			}
			_ = rows.Close()
		}
		if rows, err := pool.QueryContext(ctx, "SHOW VARIABLES"); err == nil {
			for rows.Next() {
				var k, v string
				if rows.Scan(&k, &v) == nil {
					if fLow == "" || strings.Contains(strings.ToLower(k), fLow) || strings.Contains(strings.ToLower(v), fLow) {
						rep.Variables = append(rep.Variables, ServerKV{Name: k, Value: v})
					}
				}
			}
			_ = rows.Close()
		}
		if rows, err := pool.QueryContext(ctx, "SHOW GLOBAL STATUS"); err == nil {
			keySet := map[string]bool{
				"threads_connected": true, "threads_running": true, "uptime": true,
				"questions": true, "queries": true, "slow_queries": true,
				"connections": true, "aborted_connects": true,
			}
			for rows.Next() {
				var k, v string
				if rows.Scan(&k, &v) == nil && keySet[strings.ToLower(k)] {
					rep.Status = append(rep.Status, ServerKV{Name: k, Value: v})
				}
			}
			_ = rows.Close()
		}
	case "postgres":
		_ = pool.QueryRowContext(ctx, "SELECT version()").Scan(&rep.Version)
		if rows, err := pool.QueryContext(ctx, `SELECT pid, COALESCE(usename,''), COALESCE(client_addr::text,''), COALESCE(datname,''), COALESCE(state,''), COALESCE(query,'') FROM pg_stat_activity LIMIT 100`); err == nil {
			for rows.Next() {
				var p ServerProcess
				if rows.Scan(&p.ID, &p.User, &p.Host, &p.DB, &p.State, &p.Info) == nil {
					p.Command = p.State
					rep.Processes = append(rep.Processes, p)
				}
			}
			_ = rows.Close()
		}
		if rows, err := pool.QueryContext(ctx, `SELECT name, setting FROM pg_settings ORDER BY name LIMIT 300`); err == nil {
			for rows.Next() {
				var k, v string
				if rows.Scan(&k, &v) == nil {
					if fLow == "" || strings.Contains(strings.ToLower(k), fLow) || strings.Contains(strings.ToLower(v), fLow) {
						rep.Variables = append(rep.Variables, ServerKV{Name: k, Value: v})
					}
				}
			}
			_ = rows.Close()
		}
	case "sqlite":
		_ = pool.QueryRowContext(ctx, "SELECT sqlite_version()").Scan(&rep.Version)
		rep.Version = "SQLite " + rep.Version
		pragmas := []string{"journal_mode", "cache_size", "foreign_keys", "synchronous", "page_size", "encoding"}
		for _, pr := range pragmas {
			var v string
			if err := pool.QueryRowContext(ctx, "PRAGMA "+pr).Scan(&v); err == nil {
				if fLow == "" || strings.Contains(pr, fLow) || strings.Contains(strings.ToLower(v), fLow) {
					rep.Variables = append(rep.Variables, ServerKV{Name: pr, Value: v})
				}
			}
		}
		rep.Status = append(rep.Status, ServerKV{Name: "database_file", Value: cfg.Database})
	}
	return rep, nil
}

func (m *Manager) KillSession(id string, pid int64, queryOnly bool) error {
	pool, cfg, err := m.getPool(id)
	if err != nil {
		return err
	}
	if cfg.ReadOnly {
		return errors.New("connection is read-only")
	}
	if pid <= 0 {
		return errors.New("valid session pid is required")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	switch normalizeDriver(cfg.Driver) {
	case "mysql":
		stmt := fmt.Sprintf("KILL %d", pid)
		if queryOnly {
			stmt = fmt.Sprintf("KILL QUERY %d", pid)
		}
		_, err = pool.ExecContext(ctx, stmt)
		return err
	case "postgres":
		fn := "pg_terminate_backend"
		if queryOnly {
			fn = "pg_cancel_backend"
		}
		_, err = pool.ExecContext(ctx, fmt.Sprintf("SELECT %s($1)", fn), pid)
		return err
	default:
		return errors.New("KILL session is not supported for this driver")
	}
}

// ==================== SQL DUMP, SCRIPT IMPORT & MOCK DATA GENERATOR ====================

func (m *Manager) DumpSQL(req DumpRequest) (string, error) {
	tree, err := m.IntrospectSchema(req.ConnectionID)
	if err != nil {
		return "", err
	}
	drv := normalizeDriver(tree.Driver)
	selectedSet := map[string]bool{}
	for _, t := range req.Tables {
		selectedSet[strings.ToLower(strings.TrimSpace(t))] = true
	}
	maxRows := req.MaxRows
	if maxRows <= 0 || maxRows > 5000 {
		maxRows = 1000
	}

	var sb strings.Builder
	sb.WriteString(fmt.Sprintf("-- MASTERBRAIN SQL Dump\n-- Database: %s (%s)\n-- Generated: %s\n\n", tree.Database, drv, time.Now().Format(time.RFC3339)))
	for _, t := range tree.Tables {
		if strings.EqualFold(t.Type, "VIEW") {
			continue
		}
		if len(selectedSet) > 0 && !selectedSet[strings.ToLower(t.Name)] {
			continue
		}
		tblRef := quoteIdent(drv, t.Name)
		if req.DropIfExists {
			sb.WriteString(fmt.Sprintf("DROP TABLE IF EXISTS %s;\n", tblRef))
		}
		if ddl, err := m.GetDDL(req.ConnectionID, t.Schema, t.Name); err == nil && strings.TrimSpace(ddl) != "" {
			sb.WriteString(strings.TrimSuffix(strings.TrimSpace(ddl), ";") + ";\n\n")
		}
		if req.IncludeData {
			res, err := m.ExecuteQuery(req.ConnectionID, fmt.Sprintf("SELECT * FROM %s LIMIT %d", tblRef, maxRows), maxRows)
			if err == nil && res != nil && len(res.Rows) > 0 {
				ins, err := FormatExport(res, "sql", tblRef)
				if err == nil {
					sb.WriteString(ins + "\n")
				}
			}
		}
	}
	return sb.String(), nil
}

func (m *Manager) ImportSQL(id, script string) (int, int64, error) {
	cfg, err := m.getConfig(id)
	if err != nil {
		return 0, 0, err
	}
	if cfg.ReadOnly {
		return 0, 0, errors.New("connection is read-only")
	}
	stmts := SplitSQLStatements(script)
	if len(stmts) == 0 {
		return 0, 0, errors.New("SQL script is empty")
	}
	var totalAffected int64
	executed := 0
	for _, st := range stmts {
		res, err := m.ExecuteQuery(id, st, 200)
		if err != nil {
			return executed, totalAffected, fmt.Errorf("statement %d failed: %w", executed+1, err)
		}
		executed++
		totalAffected += res.AffectedRows
	}
	return executed, totalAffected, nil
}

func mockValueForColumn(col ColumnInfo, idx int) interface{} {
	name := strings.ToLower(col.Name)
	ctype := strings.ToLower(col.Type)
	switch {
	case strings.Contains(name, "email"):
		return fmt.Sprintf("user%d@example.com", idx)
	case strings.Contains(name, "phone") || strings.Contains(name, "mobile"):
		return fmt.Sprintf("1380000%04d", idx)
	case strings.Contains(name, "sku") || strings.Contains(name, "code"):
		return fmt.Sprintf("CODE-%04d", idx)
	case strings.Contains(name, "status") || strings.Contains(name, "state"):
		vals := []string{"active", "pending", "done"}
		return vals[idx%len(vals)]
	case strings.Contains(name, "name") || strings.Contains(name, "title"):
		return fmt.Sprintf("%s_%d", col.Name, idx)
	case strings.Contains(name, "url"):
		return fmt.Sprintf("https://example.com/item/%d", idx)
	case strings.Contains(ctype, "bool"):
		return idx%2 == 0
	case strings.Contains(ctype, "int"):
		return idx * 10
	case strings.Contains(ctype, "dec") || strings.Contains(ctype, "num") || strings.Contains(ctype, "float") || strings.Contains(ctype, "double") || strings.Contains(ctype, "real"):
		return float64(idx)*9.5 + 0.25
	case strings.Contains(ctype, "json"):
		return fmt.Sprintf(`{"seed":%d,"ok":true}`, idx)
	case strings.Contains(ctype, "date") && !strings.Contains(ctype, "time"):
		return time.Now().AddDate(0, 0, -idx).Format("2006-01-02")
	case strings.Contains(ctype, "time") || strings.Contains(ctype, "stamp"):
		return time.Now().Add(-time.Duration(idx) * time.Hour).Format("2006-01-02 15:04:05")
	default:
		return fmt.Sprintf("sample_%s_%d", col.Name, idx)
	}
}

func (m *Manager) GenerateMockData(id, schema, table string, count int) (int, error) {
	cfg, err := m.getConfig(id)
	if err != nil {
		return 0, err
	}
	if cfg.ReadOnly {
		return 0, errors.New("connection is read-only")
	}
	if count <= 0 {
		count = 10
	}
	if count > 500 {
		count = 500
	}
	cols, err := m.GetColumns(id, schema, table)
	if err != nil {
		return 0, err
	}
	if len(cols) == 0 {
		return 0, errors.New("table has no columns")
	}
	drv := normalizeDriver(cfg.Driver)
	inserted := 0
	for i := 1; i <= count; i++ {
		vals := map[string]interface{}{}
		for _, c := range cols {
			if strings.Contains(strings.ToLower(c.Extra), "auto_increment") {
				continue
			}
			if drv == "sqlite" && c.PrimaryKey && strings.Contains(strings.ToUpper(c.Type), "INT") {
				continue
			}
			vals[c.Name] = mockValueForColumn(c, i)
		}
		if len(vals) == 0 {
			break
		}
		if _, err := m.EditRow(RowEditRequest{
			ConnectionID: id,
			Schema:       schema,
			Table:        table,
			Op:           "insert",
			Values:       vals,
		}); err != nil {
			return inserted, err
		}
		inserted++
	}
	return inserted, nil
}
