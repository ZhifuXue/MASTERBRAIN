package db

import (
	"encoding/json"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type DiscoveredDatasource struct {
	Source string           `json:"source"` // e.g. "application.yml", ".env", "docker-compose.yml", "SQLite File"
	Config ConnectionConfig `json:"config"`
}

type SavedQuery struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	ConnectionID string `json:"connectionId,omitempty"`
	SQL          string `json:"sql"`
	UpdatedAt    int64  `json:"updatedAt"`
}

type GeneratedCode struct {
	Target   string `json:"target"`
	Language string `json:"language"`
	Filename string `json:"filename"`
	Code     string `json:"code"`
}

type SQLSafetyReport struct {
	Dangerous bool   `json:"dangerous"`
	Reason    string `json:"reason,omitempty"`
}

var (
	reJDBCURL    = regexp.MustCompile(`jdbc:(postgresql|postgres|mysql|mariadb|sqlite):([^\s"'` + "`" + `]+)`)
	reURIURL     = regexp.MustCompile(`(?:postgres(?:ql)?(?:\+\w+)?|mysql(?:\+\w+)?|mariadb(?:\+\w+)?|sqlite|rediss?|elasticsearch|es)://[^\s"'` + "`" + `]+`)
	reSQLiteFile = regexp.MustCompile(`sqlite:///([^\s"'` + "`" + `]+)`)
	rePropUser   = regexp.MustCompile(`(?im)(?:spring\.datasource\.username|username|db_user|postgres_user|mysql_user)\s*[:=]\s*["']?([^\s"'#]+)["']?`)
	rePropPass   = regexp.MustCompile(`(?im)(?:spring\.datasource\.password|password|db_pass(?:word)?|postgres_password|mysql_password|mysql_root_password)\s*[:=]\s*["']?([^\s"'#]+)["']?`)
	reRedisHost  = regexp.MustCompile(`(?im)(?:spring\.(?:data\.)?redis\.host|redis_host)\s*[:=]\s*["']?([^\s"'#]+)["']?`)
	reRedisPort  = regexp.MustCompile(`(?im)(?:spring\.(?:data\.)?redis\.port|redis_port)\s*[:=]\s*["']?(\d+)["']?`)
	reRedisPass  = regexp.MustCompile(`(?im)(?:spring\.(?:data\.)?redis\.password|redis_password)\s*[:=]\s*["']?([^\s"'#]+)["']?`)
	reRedisDB    = regexp.MustCompile(`(?im)(?:spring\.(?:data\.)?redis\.database|redis_db)\s*[:=]\s*["']?(\d+)["']?`)
	reESURI      = regexp.MustCompile(`(?im)(?:spring\.elasticsearch\.uris|elasticsearch_url|es_url|opensearch_url)\s*[:=]\s*["']?(https?://[^\s"'#,]+)["']?`)
	reSkipDirs   = map[string]bool{
		".git": true, "node_modules": true, "target": true, "dist": true,
		"build": true, ".venv": true, "venv": true, "__pycache__": true, ".idea": true,
	}
)

func driverPriority(drv string) int {
	switch normalizeDriver(drv) {
	case "mysql":
		return 0
	case "redis":
		return 1
	case "elasticsearch":
		return 2
	case "postgres":
		return 3
	case "sqlite":
		return 4
	default:
		return 5
	}
}

// AutoDiscoverProject scans a workspace for Spring Boot configs, .env files,
// docker-compose services, and local SQLite files to build zero-friction DB connections
// (MySQL, Redis, Elasticsearch, PostgreSQL, SQLite — ordered with MySQL first).
func (m *Manager) AutoDiscoverProject(workspaceRoot string, autoSave bool) ([]DiscoveredDatasource, error) {
	if strings.TrimSpace(workspaceRoot) == "" {
		return []DiscoveredDatasource{}, nil
	}
	var found []DiscoveredDatasource
	seen := map[string]bool{}
	addUnique := func(source string, cfg ConnectionConfig) {
		cfg.Driver = normalizeDriver(cfg.Driver)
		if cfg.Driver == "" {
			return
		}
		if cfg.Driver != "redis" && cfg.Driver != "elasticsearch" && cfg.Database == "" {
			return
		}
		if cfg.Port == 0 {
			cfg.Port = defaultPortForDriver(cfg.Driver)
		}
		key := fmt.Sprintf("%s|%s|%d|%s", cfg.Driver, cfg.Host, cfg.Port, cfg.Database)
		if seen[key] {
			return
		}
		seen[key] = true
		found = append(found, DiscoveredDatasource{Source: source, Config: cfg})
	}

	_ = filepath.WalkDir(workspaceRoot, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		rel, _ := filepath.Rel(workspaceRoot, path)
		depth := strings.Count(rel, string(os.PathSeparator))
		if d.IsDir() {
			if reSkipDirs[d.Name()] || depth > 5 {
				return filepath.SkipDir
			}
			return nil
		}
		if len(found) >= 30 {
			return filepath.SkipAll
		}
		name := d.Name()
		lower := strings.ToLower(name)
		ext := strings.ToLower(filepath.Ext(name))

		// 1. Local SQLite database files
		if ext == ".db" || ext == ".sqlite" || ext == ".sqlite3" {
			info, err := d.Info()
			if err == nil && info.Size() < 512*1024*1024 {
				addUnique(rel, ConnectionConfig{
					Name:     strings.TrimSuffix(name, ext) + " (SQLite)",
					Driver:   "sqlite",
					Database: path,
				})
			}
			return nil
		}

		// 2. Config files: application*.yml/yaml/properties, .env*, docker-compose*.yml, settings.py
		isSpringCfg := strings.HasPrefix(lower, "application") && (ext == ".properties" || ext == ".yml" || ext == ".yaml")
		isEnvFile := lower == ".env" || strings.HasPrefix(lower, ".env.")
		isCompose := strings.Contains(lower, "compose") && (ext == ".yml" || ext == ".yaml")
		isPySettings := lower == "settings.py" || lower == "config.py" || lower == "database.py"
		if !isSpringCfg && !isEnvFile && !isCompose && !isPySettings {
			return nil
		}

		info, err := d.Info()
		if err != nil || info.Size() > 512*1024 {
			return nil
		}
		rawBytes, err := os.ReadFile(path)
		if err != nil {
			return nil
		}
		content := string(rawBytes)
		fallbackUser := firstSubmatch(rePropUser, content)
		fallbackPass := firstSubmatch(rePropPass, content)

		// Parse JDBC URLs
		for _, match := range reJDBCURL.FindAllStringSubmatch(content, -1) {
			cfg := parseJDBC(match[1], match[2], workspaceRoot, rel)
			if cfg.Username == "" && fallbackUser != "" && !strings.HasPrefix(fallbackUser, "${") {
				cfg.Username = fallbackUser
			}
			if cfg.Password == "" && fallbackPass != "" && !strings.HasPrefix(fallbackPass, "${") {
				cfg.Password = fallbackPass
			}
			addUnique(rel, cfg)
		}

		// Parse standard DB URIs (DATABASE_URL, REDIS_URL, ELASTICSEARCH_URL, SQLALCHEMY_DATABASE_URI, etc.)
		for _, uri := range reURIURL.FindAllString(content, -1) {
			if cfg, ok := parseDBURI(uri, workspaceRoot, rel); ok {
				addUnique(rel, cfg)
			}
		}

		// Parse Spring / .env Redis host/port/password keys
		if rHost := firstSubmatch(reRedisHost, content); rHost != "" && !strings.HasPrefix(rHost, "${") {
			rPort := 6379
			if rp := firstSubmatch(reRedisPort, content); rp != "" {
				if p, err := strconv.Atoi(rp); err == nil {
					rPort = p
				}
			}
			rPass := firstSubmatch(reRedisPass, content)
			if strings.HasPrefix(rPass, "${") {
				rPass = ""
			}
			rDB := nonEmpty(firstSubmatch(reRedisDB, content), "0")
			addUnique(rel, ConnectionConfig{
				Name:     fmt.Sprintf("Redis · %s:%d (%s)", rHost, rPort, name),
				Driver:   "redis",
				Host:     rHost,
				Port:     rPort,
				Database: rDB,
				Password: rPass,
			})
		}

		// Parse Spring / .env Elasticsearch URIs
		for _, mES := range reESURI.FindAllStringSubmatch(content, -1) {
			if cfg, err := ParseConnectionURL(mES[1]); err == nil && cfg.Driver == "elasticsearch" {
				cfg.Name = fmt.Sprintf("Elasticsearch · %s:%d (%s)", cfg.Host, cfg.Port, name)
				addUnique(rel, *cfg)
			}
		}

		// Parse sqlite:///relative_or_abs
		for _, m2 := range reSQLiteFile.FindAllStringSubmatch(content, -1) {
			dbPath := m2[1]
			if !filepath.IsAbs(dbPath) {
				dbPath = filepath.Join(workspaceRoot, dbPath)
			}
			addUnique(rel, ConnectionConfig{
				Name:     filepath.Base(dbPath) + " (" + name + ")",
				Driver:   "sqlite",
				Database: dbPath,
			})
		}

		// Parse docker-compose mysql/redis/elasticsearch/postgres blocks
		if isCompose {
			for _, cfg := range parseDockerComposeDBs(content) {
				addUnique(rel, cfg)
			}
		}
		return nil
	})

	// Always sort with MySQL #1, then Redis, Elasticsearch, PostgreSQL, SQLite
	for i := 0; i < len(found); i++ {
		for j := i + 1; j < len(found); j++ {
			if driverPriority(found[j].Config.Driver) < driverPriority(found[i].Config.Driver) {
				found[i], found[j] = found[j], found[i]
			}
		}
	}

	if autoSave && len(found) > 0 {
		existing := m.ListConnections()
		existsKey := map[string]bool{}
		for _, c := range existing {
			k := fmt.Sprintf("%s|%s|%d|%s", normalizeDriver(c.Driver), c.Host, c.Port, c.Database)
			existsKey[k] = true
		}
		for i := range found {
			c := found[i].Config
			k := fmt.Sprintf("%s|%s|%d|%s", normalizeDriver(c.Driver), c.Host, c.Port, c.Database)
			if !existsKey[k] {
				if saved, err := m.SaveConnection(c); err == nil {
					found[i].Config = saved
					existsKey[k] = true
				}
			}
		}
	}

	return found, nil
}

func firstSubmatch(re *regexp.Regexp, s string) string {
	m := re.FindStringSubmatch(s)
	if len(m) > 1 {
		return strings.TrimSpace(m[1])
	}
	return ""
}

func parseJDBC(proto, rest, workspaceRoot, source string) ConnectionConfig {
	proto = strings.ToLower(proto)
	switch proto {
	case "sqlite":
		dbPath := strings.TrimPrefix(rest, "//")
		dbPath = strings.ReplaceAll(dbPath, "$PROJECT_DIR$", workspaceRoot)
		if !filepath.IsAbs(dbPath) {
			dbPath = filepath.Join(workspaceRoot, dbPath)
		}
		return ConnectionConfig{
			Name:     filepath.Base(dbPath) + " (" + filepath.Base(source) + ")",
			Driver:   "sqlite",
			Database: dbPath,
		}
	case "postgresql", "postgres":
		u, err := url.Parse("postgres:" + rest)
		if err != nil {
			return ConnectionConfig{}
		}
		port := 5432
		if u.Port() != "" {
			if p, err := strconv.Atoi(u.Port()); err == nil {
				port = p
			}
		}
		dbName := strings.TrimPrefix(u.Path, "/")
		if dbName == "" {
			dbName = "postgres"
		}
		return ConnectionConfig{
			Name:     dbName + " (Postgres · " + filepath.Base(source) + ")",
			Driver:   "postgres",
			Host:     nonEmpty(u.Hostname(), "127.0.0.1"),
			Port:     port,
			Database: dbName,
			SSLMode:  "disable",
		}
	case "mysql", "mariadb":
		u, err := url.Parse("mysql:" + rest)
		if err != nil {
			return ConnectionConfig{}
		}
		port := 3306
		if u.Port() != "" {
			if p, err := strconv.Atoi(u.Port()); err == nil {
				port = p
			}
		}
		dbName := strings.TrimPrefix(u.Path, "/")
		if dbName == "" {
			dbName = "mysql"
		}
		return ConnectionConfig{
			Name:     dbName + " (MySQL · " + filepath.Base(source) + ")",
			Driver:   "mysql",
			Host:     nonEmpty(u.Hostname(), "127.0.0.1"),
			Port:     port,
			Database: dbName,
		}
	}
	return ConnectionConfig{}
}

func parseDBURI(raw, workspaceRoot, source string) (ConnectionConfig, bool) {
	u, err := url.Parse(raw)
	if err != nil {
		return ConnectionConfig{}, false
	}
	scheme := strings.ToLower(u.Scheme)
	baseScheme := strings.Split(scheme, "+")[0]
	var drv string
	var defaultPort int
	sslMode := "disable"
	switch baseScheme {
	case "mysql", "mariadb":
		drv = "mysql"
		defaultPort = 3306
	case "redis", "rediss":
		drv = "redis"
		defaultPort = 6379
		if baseScheme == "rediss" {
			sslMode = "require"
		}
	case "elasticsearch", "es", "opensearch":
		drv = "elasticsearch"
		defaultPort = 9200
	case "postgres", "postgresql":
		drv = "postgres"
		defaultPort = 5432
	case "sqlite":
		p := strings.TrimPrefix(u.Path, "/")
		if strings.HasPrefix(raw, "sqlite:////") {
			p = "/" + p
		} else if p != "" && !filepath.IsAbs(p) {
			p = filepath.Join(workspaceRoot, p)
		}
		if p == "" {
			return ConnectionConfig{}, false
		}
		return ConnectionConfig{
			Name:     filepath.Base(p) + " (" + filepath.Base(source) + ")",
			Driver:   "sqlite",
			Database: p,
		}, true
	default:
		return ConnectionConfig{}, false
	}
	port := defaultPort
	if u.Port() != "" {
		if p, err := strconv.Atoi(u.Port()); err == nil {
			port = p
		}
	}
	dbName := strings.TrimPrefix(u.Path, "/")
	if drv == "redis" && dbName == "" {
		dbName = "0"
	} else if drv != "redis" && drv != "elasticsearch" && dbName == "" {
		return ConnectionConfig{}, false
	}
	user := ""
	pass := ""
	if u.User != nil {
		user = u.User.Username()
		pass, _ = u.User.Password()
	}
	host := nonEmpty(u.Hostname(), "127.0.0.1")
	label := fmt.Sprintf("%s (%s · %s)", nonEmpty(dbName, host), drv, filepath.Base(source))
	if drv == "redis" {
		label = fmt.Sprintf("Redis · %s:%d/db%d (%s)", host, port, parseRedisDBIndex(dbName), filepath.Base(source))
	} else if drv == "elasticsearch" {
		label = fmt.Sprintf("Elasticsearch · %s:%d (%s)", host, port, filepath.Base(source))
	}
	return ConnectionConfig{
		Name:     label,
		Driver:   drv,
		Host:     host,
		Port:     port,
		Database: dbName,
		Username: user,
		Password: pass,
		SSLMode:  sslMode,
	}, true
}

func parseDockerComposeDBs(content string) []ConnectionConfig {
	var out []ConnectionConfig
	lower := strings.ToLower(content)
	rePort := regexp.MustCompile(`["']?(\d{4,5}):(3306|6379|9200|5432)["']?`)
	portMap := map[string]int{"3306": 3306, "6379": 6379, "9200": 9200, "5432": 5432}
	for _, m := range rePort.FindAllStringSubmatch(content, -1) {
		if p, err := strconv.Atoi(m[1]); err == nil {
			portMap[m[2]] = p
		}
	}
	// MySQL first!
	if strings.Contains(lower, "image: mysql") || strings.Contains(lower, "image: mariadb") || strings.Contains(lower, "mysql_database") {
		dbName := firstSubmatch(regexp.MustCompile(`(?i)(?:MYSQL|MARIADB)_DATABASE\s*[:=]\s*["']?([^\s"'#]+)`), content)
		user := firstSubmatch(regexp.MustCompile(`(?i)(?:MYSQL|MARIADB)_USER\s*[:=]\s*["']?([^\s"'#]+)`), content)
		pass := firstSubmatch(regexp.MustCompile(`(?i)(?:MYSQL|MARIADB)_(?:ROOT_)?PASSWORD\s*[:=]\s*["']?([^\s"'#]+)`), content)
		if dbName == "" {
			dbName = "app"
		}
		out = append(out, ConnectionConfig{
			Name:     dbName + " (Docker MySQL)",
			Driver:   "mysql",
			Host:     "127.0.0.1",
			Port:     portMap["3306"],
			Database: dbName,
			Username: nonEmpty(user, "root"),
			Password: pass,
		})
	}
	if strings.Contains(lower, "image: redis") || strings.Contains(lower, "image: \"redis") || strings.Contains(lower, "image: bitnami/redis") {
		pass := firstSubmatch(regexp.MustCompile(`(?i)(?:REDIS_PASSWORD|--requirepass)\s*[:=\s]\s*["']?([^\s"'#]+)`), content)
		out = append(out, ConnectionConfig{
			Name:     fmt.Sprintf("Redis · 127.0.0.1:%d (Docker)", portMap["6379"]),
			Driver:   "redis",
			Host:     "127.0.0.1",
			Port:     portMap["6379"],
			Database: "0",
			Password: pass,
		})
	}
	if strings.Contains(lower, "elasticsearch") || strings.Contains(lower, "opensearch") {
		pass := firstSubmatch(regexp.MustCompile(`(?i)ELASTIC_PASSWORD\s*[:=]\s*["']?([^\s"'#]+)`), content)
		user := ""
		if pass != "" {
			user = "elastic"
		}
		out = append(out, ConnectionConfig{
			Name:     fmt.Sprintf("Elasticsearch · 127.0.0.1:%d (Docker)", portMap["9200"]),
			Driver:   "elasticsearch",
			Host:     "127.0.0.1",
			Port:     portMap["9200"],
			Username: user,
			Password: pass,
		})
	}
	if strings.Contains(lower, "image: postgres") || strings.Contains(lower, "image: \"postgres") || strings.Contains(lower, "postgres_db") {
		dbName := firstSubmatch(regexp.MustCompile(`(?i)POSTGRES_DB\s*[:=]\s*["']?([^\s"'#]+)`), content)
		user := firstSubmatch(regexp.MustCompile(`(?i)POSTGRES_USER\s*[:=]\s*["']?([^\s"'#]+)`), content)
		pass := firstSubmatch(regexp.MustCompile(`(?i)POSTGRES_PASSWORD\s*[:=]\s*["']?([^\s"'#]+)`), content)
		if dbName == "" {
			dbName = nonEmpty(user, "postgres")
		}
		out = append(out, ConnectionConfig{
			Name:     dbName + " (Docker Postgres)",
			Driver:   "postgres",
			Host:     "127.0.0.1",
			Port:     portMap["5432"],
			Database: dbName,
			Username: nonEmpty(user, "postgres"),
			Password: pass,
			SSLMode:  "disable",
		})
	}
	return out
}

func nonEmpty(v, fallback string) string {
	if strings.TrimSpace(v) == "" {
		return fallback
	}
	return v
}

// ==================== SCHEMA TO CODE (ENTITY / MODEL GENERATOR) ====================

func (m *Manager) GenerateModelCode(id, schema, table, target, pkgName string) (GeneratedCode, error) {
	cols, err := m.GetColumns(id, schema, table)
	if err != nil {
		return GeneratedCode{}, err
	}
	if len(cols) == 0 {
		return GeneratedCode{}, fmt.Errorf("no columns found for table %s", table)
	}
	className := toPascalCase(singularize(table))
	if className == "" {
		className = "EntityModel"
	}
	switch strings.ToLower(target) {
	case "java-jpa", "java":
		if pkgName == "" {
			pkgName = "com.example.entity"
		}
		return GeneratedCode{
			Target:   "java-jpa",
			Language: "java",
			Filename: className + ".java",
			Code:     renderJavaJPA(pkgName, table, className, cols),
		}, nil
	case "java-record":
		if pkgName == "" {
			pkgName = "com.example.dto"
		}
		return GeneratedCode{
			Target:   "java-record",
			Language: "java",
			Filename: className + ".java",
			Code:     renderJavaRecord(pkgName, className, cols),
		}, nil
	case "python-sqlalchemy", "sqlalchemy":
		return GeneratedCode{
			Target:   "python-sqlalchemy",
			Language: "python",
			Filename: strings.ToLower(toSnakeCase(className)) + "_model.py",
			Code:     renderPythonSQLAlchemy(table, className, cols),
		}, nil
	case "python-pydantic", "pydantic":
		return GeneratedCode{
			Target:   "python-pydantic",
			Language: "python",
			Filename: strings.ToLower(toSnakeCase(className)) + "_schema.py",
			Code:     renderPythonPydantic(className, cols),
		}, nil
	case "go-struct", "go":
		if pkgName == "" {
			pkgName = "model"
		}
		return GeneratedCode{
			Target:   "go-struct",
			Language: "go",
			Filename: strings.ToLower(toSnakeCase(className)) + ".go",
			Code:     renderGoStruct(pkgName, className, cols),
		}, nil
	case "typescript", "ts":
		return GeneratedCode{
			Target:   "typescript",
			Language: "typescript",
			Filename: strings.ToLower(toSnakeCase(className)) + ".ts",
			Code:     renderTypeScript(className, cols),
		}, nil
	default:
		return GeneratedCode{}, fmt.Errorf("unsupported code target: %s", target)
	}
}

func sqlTypeCategory(sqlType string) string {
	t := strings.ToUpper(strings.TrimSpace(sqlType))
	switch {
	case strings.Contains(t, "BIGINT") || strings.Contains(t, "INT8"):
		return "int64"
	case strings.Contains(t, "INT") || strings.Contains(t, "SERIAL"):
		return "int"
	case strings.Contains(t, "DECIMAL") || strings.Contains(t, "NUMERIC") || strings.Contains(t, "MONEY"):
		return "decimal"
	case strings.Contains(t, "FLOAT") || strings.Contains(t, "DOUBLE") || strings.Contains(t, "REAL"):
		return "float"
	case strings.Contains(t, "BOOL") || t == "BIT":
		return "bool"
	case strings.Contains(t, "TIMESTAMP") || strings.Contains(t, "DATETIME"):
		return "datetime"
	case t == "DATE":
		return "date"
	case strings.Contains(t, "BLOB") || strings.Contains(t, "BYTEA") || strings.Contains(t, "BINARY"):
		return "bytes"
	case strings.Contains(t, "JSON"):
		return "json"
	default:
		return "string"
	}
}

func renderJavaJPA(pkg, table, className string, cols []ColumnInfo) string {
	usesBigDecimal, usesDateTime, usesDate := false, false, false
	for _, c := range cols {
		switch sqlTypeCategory(c.Type) {
		case "decimal":
			usesBigDecimal = true
		case "datetime":
			usesDateTime = true
		case "date":
			usesDate = true
		}
	}
	var sb strings.Builder
	sb.WriteString("package " + pkg + ";\n\n")
	sb.WriteString("import jakarta.persistence.*;\n")
	sb.WriteString("import lombok.Data;\n")
	if usesBigDecimal {
		sb.WriteString("import java.math.BigDecimal;\n")
	}
	if usesDateTime {
		sb.WriteString("import java.time.LocalDateTime;\n")
	}
	if usesDate {
		sb.WriteString("import java.time.LocalDate;\n")
	}
	sb.WriteString("\n@Data\n@Entity\n@Table(name = \"" + table + "\")\n")
	sb.WriteString("public class " + className + " {\n\n")
	for _, c := range cols {
		if c.PrimaryKey {
			sb.WriteString("    @Id\n    @GeneratedValue(strategy = GenerationType.IDENTITY)\n")
		}
		colAttrs := []string{fmt.Sprintf("name = \"%s\"", c.Name)}
		if !c.Nullable && !c.PrimaryKey {
			colAttrs = append(colAttrs, "nullable = false")
		}
		sb.WriteString(fmt.Sprintf("    @Column(%s)\n", strings.Join(colAttrs, ", ")))
		sb.WriteString(fmt.Sprintf("    private %s %s;\n\n", javaTypeFor(c.Type, c.PrimaryKey), toCamelCase(c.Name)))
	}
	sb.WriteString("}\n")
	return sb.String()
}

func renderJavaRecord(pkg, className string, cols []ColumnInfo) string {
	usesBigDecimal, usesDateTime, usesDate := false, false, false
	for _, c := range cols {
		switch sqlTypeCategory(c.Type) {
		case "decimal":
			usesBigDecimal = true
		case "datetime":
			usesDateTime = true
		case "date":
			usesDate = true
		}
	}
	var sb strings.Builder
	sb.WriteString("package " + pkg + ";\n\n")
	if usesBigDecimal {
		sb.WriteString("import java.math.BigDecimal;\n")
	}
	if usesDateTime {
		sb.WriteString("import java.time.LocalDateTime;\n")
	}
	if usesDate {
		sb.WriteString("import java.time.LocalDate;\n")
	}
	sb.WriteString("\npublic record " + className + "(\n")
	for i, c := range cols {
		comma := ","
		if i == len(cols)-1 {
			comma = ""
		}
		sb.WriteString(fmt.Sprintf("    %s %s%s\n", javaTypeFor(c.Type, c.PrimaryKey), toCamelCase(c.Name), comma))
	}
	sb.WriteString(") {}\n")
	return sb.String()
}

func javaTypeFor(sqlType string, isPK bool) string {
	switch sqlTypeCategory(sqlType) {
	case "int64":
		return "Long"
	case "int":
		if isPK {
			return "Long"
		}
		return "Integer"
	case "decimal":
		return "BigDecimal"
	case "float":
		return "Double"
	case "bool":
		return "Boolean"
	case "datetime":
		return "LocalDateTime"
	case "date":
		return "LocalDate"
	case "bytes":
		return "byte[]"
	default:
		return "String"
	}
}

func renderPythonSQLAlchemy(table, className string, cols []ColumnInfo) string {
	var sb strings.Builder
	sb.WriteString("from __future__ import annotations\n")
	sb.WriteString("from datetime import date, datetime\n")
	sb.WriteString("from decimal import Decimal\n")
	sb.WriteString("from typing import Optional\n")
	sb.WriteString("from sqlalchemy import Boolean, Date, DateTime, Float, Integer, Numeric, String, LargeBinary\n")
	sb.WriteString("from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column\n\n\n")
	sb.WriteString("class Base(DeclarativeBase):\n    pass\n\n\n")
	sb.WriteString(fmt.Sprintf("class %s(Base):\n    __tablename__ = \"%s\"\n\n", className, table))
	for _, c := range cols {
		pyT, saT := pyAndSAType(c.Type)
		mappedT := pyT
		if c.Nullable && !c.PrimaryKey {
			mappedT = "Optional[" + pyT + "]"
		}
		opts := []string{saT}
		if c.PrimaryKey {
			opts = append(opts, "primary_key=True")
		} else {
			opts = append(opts, fmt.Sprintf("nullable=%s", map[bool]string{true: "True", false: "False"}[c.Nullable]))
		}
		sb.WriteString(fmt.Sprintf("    %s: Mapped[%s] = mapped_column(%s)\n", c.Name, mappedT, strings.Join(opts, ", ")))
	}
	return sb.String()
}

func renderPythonPydantic(className string, cols []ColumnInfo) string {
	var sb strings.Builder
	sb.WriteString("from datetime import date, datetime\n")
	sb.WriteString("from decimal import Decimal\n")
	sb.WriteString("from typing import Optional\n")
	sb.WriteString("from pydantic import BaseModel, ConfigDict\n\n\n")
	sb.WriteString(fmt.Sprintf("class %sSchema(BaseModel):\n    model_config = ConfigDict(from_attributes=True)\n\n", className))
	for _, c := range cols {
		pyT, _ := pyAndSAType(c.Type)
		if c.Nullable && !c.PrimaryKey {
			sb.WriteString(fmt.Sprintf("    %s: Optional[%s] = None\n", c.Name, pyT))
		} else {
			sb.WriteString(fmt.Sprintf("    %s: %s\n", c.Name, pyT))
		}
	}
	return sb.String()
}

func pyAndSAType(sqlType string) (string, string) {
	switch sqlTypeCategory(sqlType) {
	case "int64", "int":
		return "int", "Integer"
	case "decimal":
		return "Decimal", "Numeric"
	case "float":
		return "float", "Float"
	case "bool":
		return "bool", "Boolean"
	case "datetime":
		return "datetime", "DateTime"
	case "date":
		return "date", "Date"
	case "bytes":
		return "bytes", "LargeBinary"
	default:
		return "str", "String"
	}
}

func renderGoStruct(pkg, className string, cols []ColumnInfo) string {
	usesTime := false
	for _, c := range cols {
		cat := sqlTypeCategory(c.Type)
		if cat == "datetime" || cat == "date" {
			usesTime = true
		}
	}
	var sb strings.Builder
	sb.WriteString("package " + pkg + "\n\n")
	if usesTime {
		sb.WriteString("import \"time\"\n\n")
	}
	sb.WriteString("type " + className + " struct {\n")
	for _, c := range cols {
		goT := goTypeFor(c.Type, c.Nullable && !c.PrimaryKey)
		field := toPascalCase(c.Name)
		sb.WriteString(fmt.Sprintf("\t%-18s %-14s `json:\"%s\" db:\"%s\"`\n", field, goT, c.Name, c.Name))
	}
	sb.WriteString("}\n")
	return sb.String()
}

func goTypeFor(sqlType string, nullable bool) string {
	base := "string"
	switch sqlTypeCategory(sqlType) {
	case "int64":
		base = "int64"
	case "int":
		base = "int"
	case "decimal", "float":
		base = "float64"
	case "bool":
		base = "bool"
	case "datetime", "date":
		base = "time.Time"
	case "bytes":
		return "[]byte"
	}
	if nullable {
		return "*" + base
	}
	return base
}

func renderTypeScript(className string, cols []ColumnInfo) string {
	var sb strings.Builder
	sb.WriteString("export interface " + className + " {\n")
	for _, c := range cols {
		tsT := "string"
		switch sqlTypeCategory(c.Type) {
		case "int64", "int", "decimal", "float":
			tsT = "number"
		case "bool":
			tsT = "boolean"
		case "json":
			tsT = "Record<string, unknown>"
		}
		if c.Nullable && !c.PrimaryKey {
			tsT += " | null"
		}
		sb.WriteString(fmt.Sprintf("  %s: %s;\n", toCamelCase(c.Name), tsT))
	}
	sb.WriteString("}\n")
	return sb.String()
}

func singularize(name string) string {
	lower := strings.ToLower(name)
	if strings.HasSuffix(lower, "ies") && len(name) > 4 {
		return name[:len(name)-3] + "y"
	}
	if strings.HasSuffix(lower, "s") && !strings.HasSuffix(lower, "ss") && !strings.HasSuffix(lower, "us") && len(name) > 3 {
		return name[:len(name)-1]
	}
	return name
}

func toPascalCase(s string) string {
	parts := regexp.MustCompile(`[_\-\s\.]+`).Split(s, -1)
	var sb strings.Builder
	for _, p := range parts {
		if p == "" {
			continue
		}
		sb.WriteString(strings.ToUpper(p[:1]) + p[1:])
	}
	return sb.String()
}

func toCamelCase(s string) string {
	p := toPascalCase(s)
	if p == "" {
		return ""
	}
	return strings.ToLower(p[:1]) + p[1:]
}

func toSnakeCase(s string) string {
	var sb strings.Builder
	for i, r := range s {
		if r >= 'A' && r <= 'Z' {
			if i > 0 {
				sb.WriteByte('_')
			}
			sb.WriteRune(r + 32)
		} else {
			sb.WriteRune(r)
		}
	}
	return sb.String()
}

// ==================== SAVED QUERIES, SAFETY GUARD & AI SCHEMA SUMMARY ====================

func (m *Manager) savedQueriesPath() string {
	return filepath.Join(filepath.Dir(m.configPath), "saved-queries.json")
}

func (m *Manager) ListSavedQueries() []SavedQuery {
	m.mu.RLock()
	defer m.mu.RUnlock()
	data, err := os.ReadFile(m.savedQueriesPath())
	if err != nil {
		return []SavedQuery{}
	}
	var list []SavedQuery
	_ = json.Unmarshal(data, &list)
	if list == nil {
		return []SavedQuery{}
	}
	return list
}

func (m *Manager) SaveQuery(q SavedQuery) ([]SavedQuery, error) {
	if strings.TrimSpace(q.Name) == "" || strings.TrimSpace(q.SQL) == "" {
		return nil, fmt.Errorf("name and sql are required")
	}
	if q.ID == "" {
		q.ID = fmt.Sprintf("sq-%d", time.Now().UnixNano())
	}
	q.UpdatedAt = time.Now().Unix()
	list := m.ListSavedQueries()
	updated := false
	for i := range list {
		if list[i].ID == q.ID {
			list[i] = q
			updated = true
			break
		}
	}
	if !updated {
		list = append([]SavedQuery{q}, list...)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	b, _ := json.MarshalIndent(list, "", "  ")
	_ = os.WriteFile(m.savedQueriesPath(), b, 0600)
	return list, nil
}

func (m *Manager) DeleteSavedQuery(id string) []SavedQuery {
	list := m.ListSavedQueries()
	kept := make([]SavedQuery, 0, len(list))
	for _, q := range list {
		if q.ID != id {
			kept = append(kept, q)
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	b, _ := json.MarshalIndent(kept, "", "  ")
	_ = os.WriteFile(m.savedQueriesPath(), b, 0600)
	return kept
}

func (m *Manager) SchemaSummaryForAI(id string) (string, error) {
	tree, err := m.IntrospectSchema(id)
	if err != nil {
		return "", err
	}
	var sb strings.Builder
	sb.WriteString(fmt.Sprintf("Database: %s (%s)\n", tree.Database, tree.Driver))
	for _, t := range tree.Tables {
		cols := tree.Columns[t.Name]
		if len(cols) == 0 {
			cols, _ = m.GetColumns(id, t.Schema, t.Name)
		}
		var colParts []string
		for _, c := range cols {
			part := c.Name + " " + c.Type
			if c.PrimaryKey {
				part += " PK"
			}
			if !c.Nullable {
				part += " NOT NULL"
			}
			colParts = append(colParts, part)
		}
		sb.WriteString(fmt.Sprintf("- %s %s(%s)\n", t.Type, t.Name, strings.Join(colParts, ", ")))
	}
	return sb.String(), nil
}

func CheckSQLSafety(query string) SQLSafetyReport {
	// Strip comments for inspection
	cleaned := regexp.MustCompile(`(?m)--.*$`).ReplaceAllString(query, "")
	cleaned = regexp.MustCompile(`(?s)/\*.*?\*/`).ReplaceAllString(cleaned, "")
	upper := strings.ToUpper(strings.TrimSpace(cleaned))
	if regexp.MustCompile(`\bDROP\s+(TABLE|DATABASE|SCHEMA)\b`).MatchString(upper) {
		return SQLSafetyReport{Dangerous: true, Reason: "Destructive DROP statement detected"}
	}
	if regexp.MustCompile(`\bTRUNCATE\s+TABLE\b`).MatchString(upper) {
		return SQLSafetyReport{Dangerous: true, Reason: "Destructive TRUNCATE TABLE statement detected"}
	}
	if regexp.MustCompile(`^\s*DELETE\s+FROM\b`).MatchString(upper) && !strings.Contains(upper, "WHERE") {
		return SQLSafetyReport{Dangerous: true, Reason: "DELETE without WHERE clause will erase every row"}
	}
	if regexp.MustCompile(`^\s*UPDATE\b`).MatchString(upper) && !strings.Contains(upper, "WHERE") {
		return SQLSafetyReport{Dangerous: true, Reason: "UPDATE without WHERE clause will modify every row"}
	}
	if regexp.MustCompile(`\b(FLUSHALL|FLUSHDB)\b`).MatchString(upper) {
		return SQLSafetyReport{Dangerous: true, Reason: "Destructive Redis FLUSHALL / FLUSHDB command will wipe keys"}
	}
	if regexp.MustCompile(`(?m)^\s*DELETE\s+/[^\s]+`).MatchString(upper) {
		return SQLSafetyReport{Dangerous: true, Reason: "Destructive Elasticsearch DELETE request detected"}
	}
	return SQLSafetyReport{Dangerous: false}
}
