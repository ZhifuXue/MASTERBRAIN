package db

import (
	"encoding/json"
	"encoding/xml"
	"fmt"
	"html"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

type DiscoveredDatasource struct {
	Source string           `json:"source"` // e.g. "src/main/resources/application-dev.yml [master]"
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
	rePlaceholderRef = regexp.MustCompile(`\$\{([A-Za-z0-9_.\-]+)(?::-?([^}]*))?\}`)
	reMavenAtRef     = regexp.MustCompile(`@([A-Za-z0-9_.\-]+)@`)
	rePropUser       = regexp.MustCompile(`(?im)(?:spring\.datasource(?:\.[\w.-]+)?\.username|jdbc[._-]?user(?:name)?|username|db_user|postgres_user|mysql_user)\s*[:=]\s*["']?([^\s"'#]+)["']?`)
	rePropPass       = regexp.MustCompile(`(?im)(?:spring\.datasource(?:\.[\w.-]+)?\.password|jdbc[._-]?(?:pass(?:word)?|pwd)|password|db_pass(?:word)?|postgres_password|mysql_password|mysql_root_password)\s*[:=]\s*(?:"([^"]*)"|'([^']*)'|([^\s#]+))`)
	reRedisHost      = regexp.MustCompile(`(?im)(?:spring\.(?:data\.)?redis\.host|redis_host)\s*[:=]\s*["']?([^\s"'#]+)["']?`)
	reRedisPort      = regexp.MustCompile(`(?im)(?:spring\.(?:data\.)?redis\.port|redis_port)\s*[:=]\s*["']?(\d+)["']?`)
	reRedisPass      = regexp.MustCompile(`(?im)(?:spring\.(?:data\.)?redis\.password|redis_password)\s*[:=]\s*(?:"([^"]*)"|'([^']*)'|([^\s#]+))`)
	reRedisDB        = regexp.MustCompile(`(?im)(?:spring\.(?:data\.)?redis\.database|redis_db)\s*[:=]\s*["']?(\d+)["']?`)
	reESURI          = regexp.MustCompile(`(?im)(?:spring\.elasticsearch\.uris|elasticsearch_url|es_url|opensearch_url)\s*[:=]\s*["']?(https?://[^\s"'#,]+)["']?`)
	reXMLPropTag     = regexp.MustCompile(`(?is)<(?:property|parameter)\b[^>]*>`)
	reXMLAttrName    = regexp.MustCompile(`(?i)\bname=["']([^"']+)["']`)
	reXMLAttrVal     = regexp.MustCompile(`(?i)\bvalue=["']([^"']*)["']`)
	reDjangoEngine   = regexp.MustCompile(`(?i)['"]ENGINE['"]\s*:\s*['"]([^'"]+)['"]`)
	reDjangoField    = regexp.MustCompile(`(?i)['"](NAME|USER|PASSWORD|HOST|PORT)['"]\s*:\s*['"]?([^'",}\r\n]+)['"]?`)
	reSkipDirs       = map[string]bool{
		".git": true, "node_modules": true, "target": true, "dist": true,
		"build": true, "out": true, "vendor": true, ".gradle": true, ".m2": true,
		".venv": true, "venv": true, "__pycache__": true, ".idea": true, ".next": true,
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

func isCandidateConfigFile(rel, name, lower, ext string) (isCandidate bool, isCompose bool, isXML bool, isYAML bool, isProps bool, isEnv bool) {
	if ext == ".yml" || ext == ".yaml" {
		if strings.Contains(lower, "lock") || strings.Contains(rel, ".github/") || strings.Contains(rel, ".gitlab") {
			return false, false, false, false, false, false
		}
		isCompose = strings.Contains(lower, "compose")
		isYAML = true
		return true, isCompose, false, true, false, false
	}
	if ext == ".properties" {
		if strings.Contains(lower, "messages") || strings.Contains(lower, "i18n") || strings.Contains(lower, "log4j") || strings.Contains(lower, "wrapper") || strings.Contains(lower, "gradle-wrapper") {
			return false, false, false, false, false, false
		}
		return true, false, false, false, true, false
	}
	if lower == ".env" || strings.HasPrefix(lower, ".env.") {
		return true, false, false, false, true, true
	}
	if ext == ".xml" {
		if lower == "pom.xml" || strings.Contains(lower, "spring") || strings.Contains(lower, "context") ||
			strings.Contains(lower, "mybatis") || strings.Contains(lower, "datasource") ||
			strings.Contains(lower, "dao") || strings.Contains(lower, "persistence") ||
			strings.Contains(lower, "hibernate") || strings.Contains(lower, "druid") ||
			strings.Contains(lower, "db") || strings.Contains(lower, "jdbc") || strings.Contains(lower, "config") {
			return true, false, true, false, false, false
		}
		return false, false, false, false, false, false
	}
	if ext == ".toml" || ext == ".ini" || ext == ".cnf" || ext == ".conf" {
		return true, false, false, false, true, false
	}
	if lower == "settings.py" || lower == "config.py" || lower == "database.py" || lower == "schema.prisma" ||
		strings.HasPrefix(lower, "ormconfig") || strings.HasPrefix(lower, "appsettings") ||
		lower == "database.json" || lower == "config.json" || strings.HasPrefix(lower, "datasource.") ||
		strings.HasPrefix(lower, "knexfile.") {
		return true, false, false, false, false, false
	}
	return false, false, false, false, false, false
}

func resolveVarsWithMap(input string, vars map[string]string) string {
	s := input
	for pass := 0; pass < 4; pass++ {
		next := rePlaceholderRef.ReplaceAllStringFunc(s, func(tok string) string {
			m := rePlaceholderRef.FindStringSubmatch(tok)
			if len(m) < 2 {
				return tok
			}
			key := m[1]
			defVal := ""
			if len(m) >= 3 {
				defVal = m[2]
			}
			if v, ok := vars[key]; ok && strings.TrimSpace(v) != "" && !strings.Contains(v, "${"+key+"}") {
				return v
			}
			if v, ok := vars[strings.ToLower(key)]; ok && strings.TrimSpace(v) != "" && !strings.Contains(v, "${"+key+"}") {
				return v
			}
			if env := os.Getenv(key); env != "" {
				return env
			}
			if defVal != "" {
				return defVal
			}
			return tok
		})
		next = reMavenAtRef.ReplaceAllStringFunc(next, func(tok string) string {
			m := reMavenAtRef.FindStringSubmatch(tok)
			if len(m) < 2 {
				return tok
			}
			key := m[1]
			if v, ok := vars[key]; ok && v != "" {
				return v
			}
			if v, ok := vars[strings.ToLower(key)]; ok && v != "" {
				return v
			}
			return tok
		})
		if next == s {
			break
		}
		s = next
	}
	return s
}

func stripYAMLQuotes(s string) string {
	s = strings.TrimSpace(s)
	if len(s) >= 2 {
		if (s[0] == '"' && s[len(s)-1] == '"') || (s[0] == '\'' && s[len(s)-1] == '\'') {
			return s[1 : len(s)-1]
		}
	}
	return s
}

func stripInlineYAMLComment(val string) string {
	inSingle, inDouble := false, false
	for i := 0; i < len(val); i++ {
		c := val[i]
		if c == '\'' && !inDouble {
			inSingle = !inSingle
		} else if c == '"' && !inSingle && (i == 0 || val[i-1] != '\\') {
			inDouble = !inDouble
		} else if c == '#' && !inSingle && !inDouble {
			if i == 0 || val[i-1] == ' ' || val[i-1] == '\t' {
				return strings.TrimSpace(val[:i])
			}
		}
	}
	return strings.TrimSpace(val)
}

// flattenSimpleYAML parses multi-document Spring/application YAML files with indentation tracking
// and returns flat dot-keys (e.g. "spring.datasource.druid.master.url" -> "jdbc:mysql://...").
func flattenSimpleYAML(content string) []map[string]string {
	type frame struct {
		indent int
		key    string
	}
	docs := []map[string]string{}
	cur := map[string]string{}
	var stack []frame

	flushDoc := func() {
		if len(cur) > 0 {
			docs = append(docs, cur)
			cur = map[string]string{}
		}
		stack = nil
	}

	for _, rawLine := range strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n") {
		trimmed := strings.TrimSpace(rawLine)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		if trimmed == "---" {
			flushDoc()
			continue
		}
		indent := 0
		for _, ch := range rawLine {
			if ch == ' ' {
				indent++
			} else if ch == '\t' {
				indent += 2
			} else {
				break
			}
		}
		// Strip list marker "- " gracefully
		work := trimmed
		if strings.HasPrefix(work, "- ") {
			work = strings.TrimSpace(work[2:])
			indent += 2
		}
		colonIdx := strings.Index(work, ":")
		if colonIdx <= 0 {
			continue
		}
		// Ensure ':' is a YAML key separator (followed by end-of-line or whitespace)
		if colonIdx+1 < len(work) && work[colonIdx+1] != ' ' && work[colonIdx+1] != '\t' {
			continue
		}
		key := strings.TrimSpace(work[:colonIdx])
		val := stripInlineYAMLComment(work[colonIdx+1:])
		for len(stack) > 0 && stack[len(stack)-1].indent >= indent {
			stack = stack[:len(stack)-1]
		}
		stack = append(stack, frame{indent: indent, key: key})
		if val != "" && val != "|" && val != ">" && val != "|-" && val != ">-" {
			parts := make([]string, len(stack))
			for i, f := range stack {
				parts[i] = f.key
			}
			fullKey := strings.Join(parts, ".")
			cur[fullKey] = stripYAMLQuotes(val)
		}
	}
	flushDoc()
	return docs
}

// parseConfigProperties parses .properties / .env / .ini files with \: and \= unescaping.
func parseConfigProperties(content string) map[string]string {
	out := map[string]string{}
	for _, rawLine := range strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, "!") || strings.HasPrefix(line, "[") {
			continue
		}
		line = strings.TrimPrefix(line, "export ")
		sep := -1
		for i := 0; i < len(line); i++ {
			if (line[i] == '=' || line[i] == ':') && (i == 0 || line[i-1] != '\\') {
				sep = i
				break
			}
		}
		if sep <= 0 {
			continue
		}
		k := unescapeConfigText(strings.TrimSpace(line[:sep]))
		v := strings.TrimSpace(line[sep+1:])
		if !strings.HasPrefix(v, `"`) && !strings.HasPrefix(v, `'`) {
			if h := strings.Index(v, " #"); h >= 0 {
				v = strings.TrimSpace(v[:h])
			}
		}
		v = stripYAMLQuotes(unescapeConfigText(v))
		if k != "" {
			out[k] = v
		}
	}
	return out
}

func parsePomProperties(content string) map[string]string {
	out := map[string]string{}
	dec := xml.NewDecoder(strings.NewReader(content))
	inProps := false
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		switch t := tok.(type) {
		case xml.StartElement:
			if t.Name.Local == "properties" {
				inProps = true
			} else if inProps && len(t.Attr) == 0 {
				var val string
				if dec.DecodeElement(&val, &t) == nil && strings.TrimSpace(val) != "" {
					out[t.Name.Local] = strings.TrimSpace(val)
				}
			}
		case xml.EndElement:
			if t.Name.Local == "properties" {
				inProps = false
			}
		}
	}
	return out
}

func profileTagFromFilename(name string) string {
	low := strings.ToLower(name)
	base := strings.TrimSuffix(low, filepath.Ext(low))
	for _, pref := range []string{"application-", "bootstrap-", ".env."} {
		if strings.HasPrefix(base, pref) {
			return strings.TrimPrefix(base, pref)
		}
	}
	if strings.HasPrefix(low, ".env.") {
		return strings.TrimPrefix(low, ".env.")
	}
	return ""
}

func aliasTagFromPrefix(prefix string) string {
	parts := strings.Split(prefix, ".")
	if len(parts) == 0 {
		return ""
	}
	last := strings.ToLower(parts[len(parts)-1])
	switch last {
	case "", "datasource", "hikari", "druid", "dbcp", "dbcp2", "c3p0", "db", "spring", "jdbc", "mysql", "postgres", "postgresql", "redis", "elasticsearch":
		return ""
	default:
		return parts[len(parts)-1]
	}
}

func extractMapCreds(kv map[string]string, prefix string) (user, pass string) {
	look := func(keys ...string) string {
		for _, k := range keys {
			if v := strings.TrimSpace(kv[k]); v != "" {
				return v
			}
		}
		// case-insensitive fallback
		for mk, mv := range kv {
			for _, k := range keys {
				if strings.EqualFold(mk, k) && strings.TrimSpace(mv) != "" {
					return strings.TrimSpace(mv)
				}
			}
		}
		return ""
	}
	user = look(prefix+".username", prefix+".user", prefix+".hikari.username", prefix+".druid.username")
	pass = look(prefix+".password", prefix+".pass", prefix+".pwd", prefix+".hikari.password", prefix+".druid.password")
	// Walk up parent prefix (e.g. spring.datasource.dynamic.datasource.master -> spring.datasource.dynamic.datasource -> spring.datasource)
	p := prefix
	for (user == "" || pass == "") && strings.Contains(p, ".") {
		p = p[:strings.LastIndex(p, ".")]
		if user == "" {
			user = look(p+".username", p+".user")
		}
		if pass == "" {
			pass = look(p+".password", p+".pass", p+".pwd")
		}
	}
	return
}

func formatDiscoveredName(cfg ConnectionConfig, alias, profile, fileBase string) string {
	drvLabel := "DB"
	switch normalizeDriver(cfg.Driver) {
	case "mysql":
		drvLabel = "MySQL"
	case "redis":
		drvLabel = "Redis"
	case "elasticsearch":
		drvLabel = "ES"
	case "postgres":
		drvLabel = "Postgres"
	case "sqlite":
		drvLabel = "SQLite"
	}
	tagParts := []string{}
	if alias != "" {
		tagParts = append(tagParts, alias)
	}
	if profile != "" && !strings.EqualFold(profile, alias) {
		tagParts = append(tagParts, profile)
	}
	tag := ""
	if len(tagParts) > 0 {
		tag = " [" + strings.Join(tagParts, " · ") + "]"
	}
	if cfg.Driver == "redis" {
		return fmt.Sprintf("Redis · %s:%d/db%d%s (%s)", cfg.Host, cfg.Port, parseRedisDBIndex(cfg.Database), tag, fileBase)
	}
	if cfg.Driver == "elasticsearch" {
		return fmt.Sprintf("Elasticsearch · %s:%d%s (%s)", cfg.Host, cfg.Port, tag, fileBase)
	}
	if cfg.Database != "" {
		return fmt.Sprintf("%s%s (%s · %s)", cfg.Database, tag, drvLabel, fileBase)
	}
	return fmt.Sprintf("%s:%d%s (%s · %s)", cfg.Host, cfg.Port, tag, drvLabel, fileBase)
}

// AutoDiscoverProject performs a 2-phase deep workspace scan across multi-module Maven/Spring Boot
// YAML/properties/XML configs, .env*, docker-compose*, Python settings, JSON/TOML/INI, and SQLite files
// with placeholder resolution (${VAR:default}, ${pom.prop}, @prop@) and MySQL-first sorting.
func (m *Manager) AutoDiscoverProject(workspaceRoot string, autoSave bool) ([]DiscoveredDatasource, error) {
	if strings.TrimSpace(workspaceRoot) == "" {
		return []DiscoveredDatasource{}, nil
	}

	type scannedFile struct {
		path      string
		rel       string
		name      string
		lower     string
		ext       string
		content   string
		isCompose bool
		isXML     bool
		isYAML    bool
		isProps   bool
		isEnv     bool
	}
	var candidates []scannedFile
	globalVars := map[string]string{}
	var found []DiscoveredDatasource
	seen := map[string]bool{}

	addUnique := func(source string, cfg ConnectionConfig) {
		cfg.Driver = normalizeDriver(cfg.Driver)
		if cfg.Driver == "" {
			return
		}
		if cfg.Driver == "sqlite" && cfg.Database == "" {
			return
		}
		if cfg.Driver != "sqlite" && cfg.Host == "" {
			return
		}
		if cfg.Port == 0 {
			cfg.Port = defaultPortForDriver(cfg.Driver)
		}
		if cfg.Source == "" {
			cfg.Source = source
		}
		key := fmt.Sprintf("%s|%s|%d|%s", cfg.Driver, strings.ToLower(cfg.Host), cfg.Port, strings.ToLower(cfg.Database))
		if seen[key] {
			// Enrich existing entry if newly found entry carries password or non-default username
			for i := range found {
				ek := fmt.Sprintf("%s|%s|%d|%s", found[i].Config.Driver, strings.ToLower(found[i].Config.Host), found[i].Config.Port, strings.ToLower(found[i].Config.Database))
				if ek == key {
					if found[i].Config.Password == "" && cfg.Password != "" {
						found[i].Config.Password = cfg.Password
					}
					if (found[i].Config.Username == "" || found[i].Config.Username == "root") && cfg.Username != "" && cfg.Username != "root" {
						found[i].Config.Username = cfg.Username
					}
					break
				}
			}
			return
		}
		seen[key] = true
		found = append(found, DiscoveredDatasource{Source: source, Config: cfg})
	}

	// Phase 1: Walk workspace (depth <= 12) and collect candidate configs + global variable maps
	_ = filepath.WalkDir(workspaceRoot, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		rel, _ := filepath.Rel(workspaceRoot, path)
		rel = filepath.ToSlash(rel)
		depth := strings.Count(rel, "/")
		if d.IsDir() {
			if reSkipDirs[d.Name()] || depth > 12 {
				return filepath.SkipDir
			}
			return nil
		}
		if len(candidates) >= 250 {
			return filepath.SkipAll
		}
		name := d.Name()
		lower := strings.ToLower(name)
		ext := strings.ToLower(filepath.Ext(name))

		// Local SQLite files
		if ext == ".db" || ext == ".sqlite" || ext == ".sqlite3" {
			info, err := d.Info()
			if err == nil && info.Size() < 512*1024*1024 {
				addUnique(rel, ConnectionConfig{
					Name:     strings.TrimSuffix(name, ext) + " (SQLite)",
					Driver:   "sqlite",
					Database: path,
					Source:   rel,
				})
			}
			return nil
		}

		isCand, isCompose, isXML, isYAML, isProps, isEnv := isCandidateConfigFile(rel, name, lower, ext)
		if !isCand {
			return nil
		}
		info, err := d.Info()
		if err != nil || info.Size() > 1024*1024 {
			return nil
		}
		rawBytes, err := os.ReadFile(path)
		if err != nil {
			return nil
		}
		content := string(rawBytes)
		candidates = append(candidates, scannedFile{
			path: path, rel: rel, name: name, lower: lower, ext: ext,
			content: content, isCompose: isCompose, isXML: isXML, isYAML: isYAML, isProps: isProps, isEnv: isEnv,
		})

		// Seed global variables from pom.xml, .env*, and base application/bootstrap configs
		if lower == "pom.xml" {
			for k, v := range parsePomProperties(content) {
				if !strings.Contains(v, "${") {
					globalVars[k] = v
					globalVars[strings.ToLower(k)] = v
				}
			}
		} else if isEnv || (isProps && (strings.HasPrefix(lower, "application") || strings.HasPrefix(lower, "bootstrap") || strings.Contains(lower, "db") || strings.Contains(lower, "jdbc"))) {
			for k, v := range parseConfigProperties(content) {
				if !strings.Contains(v, "${") {
					globalVars[k] = v
					globalVars[strings.ToLower(k)] = v
				}
			}
		} else if isYAML && (lower == "application.yml" || lower == "application.yaml" || lower == "bootstrap.yml" || lower == "bootstrap.yaml") {
			for _, doc := range flattenSimpleYAML(content) {
				for k, v := range doc {
					if !strings.Contains(v, "${") {
						globalVars[k] = v
						globalVars[strings.ToLower(k)] = v
					}
				}
			}
		}
		return nil
	})

	// Phase 2: Deep extraction across every candidate config
	for _, sf := range candidates {
		if len(found) >= 80 {
			break
		}
		profile := profileTagFromFilename(sf.name)

		// Build merged variable context (global + local file)
		localVars := map[string]string{}
		for k, v := range globalVars {
			localVars[k] = v
		}
		var docMaps []map[string]string
		if sf.isYAML {
			docMaps = flattenSimpleYAML(sf.content)
			for _, dm := range docMaps {
				for k, v := range dm {
					if !strings.Contains(v, "${") {
						localVars[k] = v
						localVars[strings.ToLower(k)] = v
					}
				}
			}
		} else if sf.isProps {
			pm := parseConfigProperties(sf.content)
			docMaps = []map[string]string{pm}
			for k, v := range pm {
				if !strings.Contains(v, "${") {
					localVars[k] = v
					localVars[strings.ToLower(k)] = v
				}
			}
		}

		// 2a. Structured YAML / Properties multi-datasource extraction (Druid / Hikari / Dynamic / ShardingSphere)
		urlKeys := map[string]bool{"url": true, "jdbc-url": true, "jdbcurl": true, "jdbc_url": true, "uri": true, "dsn": true, "database_url": true, "sqlalchemy_database_uri": true, "jdbc.url": true}
		for _, dm := range docMaps {
			docProfile := profile
			if sp := dm["spring.config.activate.on-profile"]; sp != "" {
				docProfile = sp
			} else if sp := dm["spring.profiles"]; sp != "" {
				docProfile = sp
			}
			keys := make([]string, 0, len(dm))
			for k := range dm {
				keys = append(keys, k)
			}
			sort.Strings(keys)

			for _, k := range keys {
				kl := strings.ToLower(k)
				lastDot := strings.LastIndex(k, ".")
				leaf := kl
				prefix := ""
				if lastDot >= 0 {
					leaf = kl[lastDot+1:]
					prefix = k[:lastDot]
				}
				if !urlKeys[leaf] && !strings.HasSuffix(kl, ".jdbc-url") && !strings.HasSuffix(kl, ".jdbcurl") && !strings.HasSuffix(kl, ".jdbc_url") && !strings.HasSuffix(kl, ".database.url") {
					continue
				}
				rawVal := strings.TrimSpace(resolveVarsWithMap(dm[k], localVars))
				if rawVal == "" {
					continue
				}
				// Ensure value looks like a DB URL
				if !strings.Contains(strings.ToLower(rawVal), "jdbc:") && !strings.Contains(rawVal, "://") && !strings.Contains(rawVal, "@tcp(") {
					continue
				}
				cfg, err := ParseConnectionURL(rawVal)
				if err != nil || cfg == nil {
					continue
				}
				u, p := extractMapCreds(dm, prefix)
				u = strings.TrimSpace(resolveVarsWithMap(u, localVars))
				p = strings.TrimSpace(resolveVarsWithMap(p, localVars))
				if u != "" && !strings.HasPrefix(u, "${") {
					cfg.Username = u
				}
				if p != "" && !strings.HasPrefix(p, "${") {
					cfg.Password = p
				}
				alias := aliasTagFromPrefix(prefix)
				srcLabel := sf.rel
				if alias != "" {
					srcLabel = fmt.Sprintf("%s [%s]", sf.rel, alias)
				}
				cfg.Source = srcLabel
				cfg.Name = formatDiscoveredName(*cfg, alias, docProfile, sf.name)
				addUnique(srcLabel, *cfg)
			}

			// 2b. Decomposed host/port/database/user/password blocks (MYSQL_HOST, DB_HOST, mysql.host, etc.)
			extractDecomposed := func(drv string, hostKeys, portKeys, dbKeys, userKeys, passKeys []string, alias string) {
				look := func(cands []string) string {
					for _, ck := range cands {
						for mk, mv := range dm {
							if strings.EqualFold(mk, ck) {
								v := strings.TrimSpace(resolveVarsWithMap(mv, localVars))
								if v != "" && !strings.HasPrefix(v, "${") {
									return v
								}
							}
						}
					}
					return ""
				}
				host := look(hostKeys)
				dbName := look(dbKeys)
				if host == "" && (drv != "mysql" || dbName == "") {
					return
				}
				if host == "" {
					host = "127.0.0.1"
				}
				port := defaultPortForDriver(drv)
				if ps := look(portKeys); ps != "" {
					if pn, err := strconv.Atoi(ps); err == nil && pn > 0 {
						port = pn
					}
				}
				user := look(userKeys)
				if user == "" && drv == "mysql" {
					user = "root"
				}
				pass := look(passKeys)
				if drv == "redis" && dbName == "" {
					dbName = "0"
				}
				cfg := ConnectionConfig{
					Driver:   drv,
					Host:     host,
					Port:     port,
					Database: dbName,
					Username: user,
					Password: pass,
					Source:   sf.rel,
				}
				cfg.Name = formatDiscoveredName(cfg, alias, docProfile, sf.name)
				addUnique(sf.rel, cfg)
			}

			extractDecomposed("mysql",
				[]string{"MYSQL_HOST", "MARIADB_HOST", "DB_HOST", "DATABASE_HOST", "mysql.host", "db.host"},
				[]string{"MYSQL_PORT", "MARIADB_PORT", "DB_PORT", "DATABASE_PORT", "mysql.port", "db.port"},
				[]string{"MYSQL_DATABASE", "MYSQL_DB", "MARIADB_DATABASE", "DB_DATABASE", "DB_NAME", "DATABASE_NAME", "mysql.database", "mysql.db", "db.database", "db.name"},
				[]string{"MYSQL_USER", "MYSQL_USERNAME", "DB_USER", "DB_USERNAME", "DATABASE_USER", "mysql.username", "mysql.user", "db.username", "db.user"},
				[]string{"MYSQL_PASSWORD", "MYSQL_ROOT_PASSWORD", "DB_PASSWORD", "DB_PASS", "DATABASE_PASSWORD", "mysql.password", "db.password"},
				"",
			)
			extractDecomposed("redis",
				[]string{"spring.data.redis.host", "spring.redis.host", "REDIS_HOST", "redis.host"},
				[]string{"spring.data.redis.port", "spring.redis.port", "REDIS_PORT", "redis.port"},
				[]string{"spring.data.redis.database", "spring.redis.database", "REDIS_DB", "redis.database"},
				[]string{"spring.data.redis.username", "spring.redis.username", "REDIS_USER", "REDIS_USERNAME"},
				[]string{"spring.data.redis.password", "spring.redis.password", "REDIS_PASSWORD", "redis.password"},
				"",
			)
		}

		// 2c. XML <property name="url" value="..."/> sibling pairing
		if sf.isXML {
			resolvedXML := resolveVarsWithMap(html.UnescapeString(sf.content), localVars)
			var xmlUser, xmlPass string
			var xmlURLs []string
			for _, tag := range reXMLPropTag.FindAllString(resolvedXML, -1) {
				nm := reXMLAttrName.FindStringSubmatch(tag)
				vm := reXMLAttrVal.FindStringSubmatch(tag)
				if len(nm) < 2 || len(vm) < 2 {
					continue
				}
				k := strings.ToLower(strings.TrimSpace(nm[1]))
				v := strings.TrimSpace(vm[1])
				switch {
				case strings.Contains(k, "url") && (strings.Contains(v, "jdbc:") || strings.Contains(v, "://")):
					xmlURLs = append(xmlURLs, v)
				case xmlUser == "" && (k == "username" || k == "user" || strings.HasSuffix(k, ".username") || strings.HasSuffix(k, ".user")):
					if !strings.HasPrefix(v, "${") {
						xmlUser = v
					}
				case xmlPass == "" && (k == "password" || k == "pass" || k == "pwd" || strings.HasSuffix(k, ".password")):
					if !strings.HasPrefix(v, "${") {
						xmlPass = v
					}
				}
			}
			for _, u := range xmlURLs {
				if cfg, err := ParseConnectionURL(u); err == nil && cfg != nil {
					if xmlUser != "" {
						cfg.Username = xmlUser
					}
					if xmlPass != "" && cfg.Password == "" {
						cfg.Password = xmlPass
					}
					cfg.Source = sf.rel
					cfg.Name = formatDiscoveredName(*cfg, "", profile, sf.name)
					addUnique(sf.rel, *cfg)
				}
			}
		}

		// 2d. Django DATABASES dict detection in settings.py
		if sf.lower == "settings.py" && reDjangoEngine.MatchString(sf.content) {
			eng := strings.ToLower(firstSubmatch(reDjangoEngine, sf.content))
			drv := ""
			switch {
			case strings.Contains(eng, "mysql"):
				drv = "mysql"
			case strings.Contains(eng, "postgres"):
				drv = "postgres"
			case strings.Contains(eng, "sqlite"):
				drv = "sqlite"
			}
			if drv != "" {
				fields := map[string]string{}
				for _, m := range reDjangoField.FindAllStringSubmatch(sf.content, -1) {
					fields[strings.ToUpper(m[1])] = strings.TrimSpace(m[2])
				}
				dbName := fields["NAME"]
				if drv == "sqlite" && dbName != "" {
					if !filepath.IsAbs(dbName) {
						dbName = filepath.Join(workspaceRoot, dbName)
					}
					addUnique(sf.rel, ConnectionConfig{Name: filepath.Base(dbName) + " (Django · " + sf.name + ")", Driver: "sqlite", Database: dbName, Source: sf.rel})
				} else if drv != "sqlite" && (fields["HOST"] != "" || dbName != "") {
					port := defaultPortForDriver(drv)
					if p, err := strconv.Atoi(fields["PORT"]); err == nil && p > 0 {
						port = p
					}
					cfg := ConnectionConfig{
						Driver:   drv,
						Host:     nonEmpty(fields["HOST"], "127.0.0.1"),
						Port:     port,
						Database: dbName,
						Username: fields["USER"],
						Password: fields["PASSWORD"],
						Source:   sf.rel,
					}
					cfg.Name = formatDiscoveredName(cfg, "django", "", sf.name)
					addUnique(sf.rel, cfg)
				}
			}
		}

		// 2e. Fallback raw URL scan (catches any inline JDBC URL, URI, Go DSN, Spring ES URI, or Redis keys)
		resolvedContent := resolveVarsWithMap(unescapeConfigText(sf.content), localVars)
		fallbackUser := firstSubmatch(rePropUser, resolvedContent)
		fallbackPass := ""
		if pm := rePropPass.FindStringSubmatch(resolvedContent); len(pm) > 1 {
			fallbackPass = strings.TrimSpace(firstNonEmptyCapture(pm))
		}
		for _, match := range reEmbeddedConnURL.FindAllString(resolvedContent, -1) {
			cfg, err := ParseConnectionURL(match)
			if err != nil || cfg == nil {
				continue
			}
			if (cfg.Username == "" || (cfg.Driver == "mysql" && cfg.Username == "root")) && fallbackUser != "" && !strings.HasPrefix(fallbackUser, "${") {
				cfg.Username = fallbackUser
			}
			if cfg.Password == "" && fallbackPass != "" && !strings.HasPrefix(fallbackPass, "${") {
				cfg.Password = fallbackPass
			}
			if cfg.Driver == "sqlite" && cfg.Database != "" && !filepath.IsAbs(cfg.Database) {
				cfg.Database = filepath.Join(workspaceRoot, strings.ReplaceAll(cfg.Database, "$PROJECT_DIR$", workspaceRoot))
			}
			cfg.Source = sf.rel
			cfg.Name = formatDiscoveredName(*cfg, "", profile, sf.name)
			addUnique(sf.rel, *cfg)
		}

		// Parse Spring / .env Redis host/port/password keys
		if rHost := firstSubmatch(reRedisHost, resolvedContent); rHost != "" && !strings.HasPrefix(rHost, "${") {
			rPort := 6379
			if rp := firstSubmatch(reRedisPort, resolvedContent); rp != "" {
				if p, err := strconv.Atoi(rp); err == nil {
					rPort = p
				}
			}
			rPass := ""
			if pm := reRedisPass.FindStringSubmatch(resolvedContent); len(pm) > 1 {
				rPass = strings.TrimSpace(firstNonEmptyCapture(pm))
			}
			if strings.HasPrefix(rPass, "${") {
				rPass = ""
			}
			rDB := nonEmpty(firstSubmatch(reRedisDB, resolvedContent), "0")
			cfg := ConnectionConfig{
				Driver: "redis", Host: rHost, Port: rPort, Database: rDB, Password: rPass, Source: sf.rel,
			}
			cfg.Name = formatDiscoveredName(cfg, "", profile, sf.name)
			addUnique(sf.rel, cfg)
		}

		// Parse Spring / .env Elasticsearch URIs
		for _, mES := range reESURI.FindAllStringSubmatch(resolvedContent, -1) {
			if cfg, err := ParseConnectionURL(mES[1]); err == nil && cfg.Driver == "elasticsearch" {
				cfg.Source = sf.rel
				cfg.Name = formatDiscoveredName(*cfg, "", profile, sf.name)
				addUnique(sf.rel, *cfg)
			}
		}

		// Parse docker-compose mysql/redis/elasticsearch/postgres blocks
		if sf.isCompose {
			for _, cfg := range parseDockerComposeDBs(resolvedContent) {
				cfg.Source = sf.rel
				addUnique(sf.rel, cfg)
			}
		}
	}

	// Always sort with MySQL #1, then Redis, Elasticsearch, PostgreSQL, SQLite
	sort.SliceStable(found, func(i, j int) bool {
		return driverPriority(found[i].Config.Driver) < driverPriority(found[j].Config.Driver)
	})

	if autoSave && len(found) > 0 {
		for i := range found {
			if saved, _, err := m.UpsertImportedConnection(found[i].Config); err == nil {
				found[i].Config = saved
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
	case "java-mybatis-plus", "mybatis-plus":
		if pkgName == "" {
			pkgName = "com.example.entity"
		}
		return GeneratedCode{
			Target:   "java-mybatis-plus",
			Language: "java",
			Filename: className + ".java",
			Code:     renderJavaMyBatisPlus(pkgName, table, className, cols),
		}, nil
	case "mybatis-xml", "mybatis":
		if pkgName == "" {
			pkgName = "com.example"
		}
		return GeneratedCode{
			Target:   "mybatis-xml",
			Language: "xml",
			Filename: className + "Mapper.xml",
			Code:     renderMyBatisXMLAndMapper(pkgName, table, className, cols),
		}, nil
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

func renderJavaMyBatisPlus(pkg, table, className string, cols []ColumnInfo) string {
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
	sb.WriteString("import com.baomidou.mybatisplus.annotation.IdType;\n")
	sb.WriteString("import com.baomidou.mybatisplus.annotation.TableField;\n")
	sb.WriteString("import com.baomidou.mybatisplus.annotation.TableId;\n")
	sb.WriteString("import com.baomidou.mybatisplus.annotation.TableName;\n")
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
	sb.WriteString("\n/**\n * " + table + " 实体类\n */\n")
	sb.WriteString("@Data\n@TableName(\"" + table + "\")\n")
	sb.WriteString("public class " + className + " {\n\n")
	for _, c := range cols {
		if strings.TrimSpace(c.Comment) != "" {
			sb.WriteString("    /** " + strings.ReplaceAll(c.Comment, "*/", "") + " */\n")
		}
		if c.PrimaryKey {
			idType := "IdType.INPUT"
			if strings.Contains(strings.ToLower(c.Extra), "auto_increment") || sqlTypeCategory(c.Type) == "int64" || sqlTypeCategory(c.Type) == "int" {
				idType = "IdType.AUTO"
			}
			sb.WriteString(fmt.Sprintf("    @TableId(value = \"%s\", type = %s)\n", c.Name, idType))
		} else {
			sb.WriteString(fmt.Sprintf("    @TableField(\"%s\")\n", c.Name))
		}
		sb.WriteString(fmt.Sprintf("    private %s %s;\n\n", javaTypeFor(c.Type, c.PrimaryKey), toCamelCase(c.Name)))
	}
	sb.WriteString("}\n")
	return sb.String()
}

func jdbcTypeFor(sqlType string) string {
	switch sqlTypeCategory(sqlType) {
	case "int64":
		return "BIGINT"
	case "int":
		return "INTEGER"
	case "decimal":
		return "DECIMAL"
	case "float":
		return "DOUBLE"
	case "bool":
		return "BIT"
	case "datetime":
		return "TIMESTAMP"
	case "date":
		return "DATE"
	case "bytes":
		return "BLOB"
	default:
		return "VARCHAR"
	}
}

func renderMyBatisXMLAndMapper(basePkg, table, className string, cols []ColumnInfo) string {
	entityFQN := basePkg + ".entity." + className
	mapperFQN := basePkg + ".mapper." + className + "Mapper"
	pkCol := cols[0]
	for _, c := range cols {
		if c.PrimaryKey {
			pkCol = c
			break
		}
	}
	colNames := make([]string, len(cols))
	for i, c := range cols {
		colNames[i] = c.Name
	}

	var sb strings.Builder
	sb.WriteString("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n")
	sb.WriteString("<!DOCTYPE mapper PUBLIC \"-//mybatis.org//DTD Mapper 3.0//EN\" \"http://mybatis.org/dtd/mybatis-3-mapper.dtd\">\n")
	sb.WriteString(fmt.Sprintf("<mapper namespace=\"%s\">\n\n", mapperFQN))
	sb.WriteString(fmt.Sprintf("    <resultMap id=\"BaseResultMap\" type=\"%s\">\n", entityFQN))
	for _, c := range cols {
		tag := "result"
		if c.PrimaryKey {
			tag = "id"
		}
		sb.WriteString(fmt.Sprintf("        <%s column=\"%s\" property=\"%s\" jdbcType=\"%s\"/>\n", tag, c.Name, toCamelCase(c.Name), jdbcTypeFor(c.Type)))
	}
	sb.WriteString("    </resultMap>\n\n")
	sb.WriteString("    <sql id=\"Base_Column_List\">\n")
	sb.WriteString("        " + strings.Join(colNames, ", ") + "\n")
	sb.WriteString("    </sql>\n\n")
	sb.WriteString(fmt.Sprintf("    <select id=\"selectById\" resultMap=\"BaseResultMap\">\n        SELECT <include refid=\"Base_Column_List\"/>\n        FROM %s\n        WHERE %s = #{%s}\n    </select>\n\n", table, pkCol.Name, toCamelCase(pkCol.Name)))
	sb.WriteString(fmt.Sprintf("    <select id=\"selectList\" resultMap=\"BaseResultMap\">\n        SELECT <include refid=\"Base_Column_List\"/>\n        FROM %s\n        LIMIT 100\n    </select>\n\n", table))
	valParams := make([]string, len(cols))
	for i, c := range cols {
		valParams[i] = fmt.Sprintf("#{%s,jdbcType=%s}", toCamelCase(c.Name), jdbcTypeFor(c.Type))
	}
	sb.WriteString(fmt.Sprintf("    <insert id=\"insert\" parameterType=\"%s\">\n        INSERT INTO %s (%s)\n        VALUES (%s)\n    </insert>\n\n", entityFQN, table, strings.Join(colNames, ", "), strings.Join(valParams, ", ")))
	sb.WriteString(fmt.Sprintf("    <update id=\"updateById\" parameterType=\"%s\">\n        UPDATE %s\n        <set>\n", entityFQN, table))
	for _, c := range cols {
		if c.PrimaryKey {
			continue
		}
		prop := toCamelCase(c.Name)
		sb.WriteString(fmt.Sprintf("            <if test=\"%s != null\">%s = #{%s,jdbcType=%s},</if>\n", prop, c.Name, prop, jdbcTypeFor(c.Type)))
	}
	sb.WriteString(fmt.Sprintf("        </set>\n        WHERE %s = #{%s}\n    </update>\n\n", pkCol.Name, toCamelCase(pkCol.Name)))
	sb.WriteString(fmt.Sprintf("    <delete id=\"deleteById\">\n        DELETE FROM %s WHERE %s = #{%s}\n    </delete>\n\n", table, pkCol.Name, toCamelCase(pkCol.Name)))
	sb.WriteString("</mapper>\n\n")
	sb.WriteString(fmt.Sprintf("<!-- Companion %sMapper.java -->\n/*\npackage %s.mapper;\n\nimport %s;\nimport java.util.List;\n\npublic interface %sMapper {\n    %s selectById(%s %s);\n    List<%s> selectList();\n    int insert(%s record);\n    int updateById(%s record);\n    int deleteById(%s %s);\n}\n*/\n",
		className, basePkg, entityFQN, className, className, javaTypeFor(pkCol.Type, true), toCamelCase(pkCol.Name), className, className, className, javaTypeFor(pkCol.Type, true), toCamelCase(pkCol.Name)))
	return sb.String()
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
	return CheckSQLSafetyWithEnv(query, "")
}

func CheckSQLSafetyWithEnv(query, envTag string) SQLSafetyReport {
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
	if regexp.MustCompile(`(?im)\bDELETE\s+FROM\b`).MatchString(upper) && !strings.Contains(upper, "WHERE") {
		return SQLSafetyReport{Dangerous: true, Reason: "DELETE without WHERE clause will erase every row"}
	}
	if regexp.MustCompile(`(?im)^\s*UPDATE\b`).MatchString(upper) && !strings.Contains(upper, "WHERE") {
		return SQLSafetyReport{Dangerous: true, Reason: "UPDATE without WHERE clause will modify every row"}
	}
	if regexp.MustCompile(`\b(FLUSHALL|FLUSHDB)\b`).MatchString(upper) {
		return SQLSafetyReport{Dangerous: true, Reason: "Destructive Redis FLUSHALL / FLUSHDB command will wipe keys"}
	}
	if regexp.MustCompile(`(?m)^\s*DELETE\s+/[^\s]+`).MatchString(upper) {
		return SQLSafetyReport{Dangerous: true, Reason: "Destructive Elasticsearch DELETE request detected"}
	}
	if strings.EqualFold(strings.TrimSpace(envTag), "prod") {
		if regexp.MustCompile(`(?im)(?:^|;)\s*(INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|TRUNCATE|REPLACE)\b`).MatchString(upper) {
			return SQLSafetyReport{Dangerous: true, Reason: "生产环境 (PROD) 写操作保护：请确认本次变更 SQL"}
		}
	}
	return SQLSafetyReport{Dangerous: false}
}
