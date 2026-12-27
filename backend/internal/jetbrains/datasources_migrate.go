package jetbrains

import (
	"encoding/xml"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

// jbDataSourceXML mirrors IntelliJ IDEA / DataGrip / PyCharm dataSources.xml entries.
type jbDataSourceXML struct {
	UUID       string `xml:"uuid,attr"`
	Name       string `xml:"name,attr"`
	Source     string `xml:"source,attr"`
	JdbcURL    string `xml:"jdbc-url"`
	JdbcDriver string `xml:"jdbc-driver"`
	DriverRef  string `xml:"driver-ref"`
	UserName   string `xml:"user-name"`
	ReadOnly   string `xml:"read-only"`
	Properties []struct {
		Name  string `xml:"name,attr"`
		Value string `xml:"value,attr"`
	} `xml:"property"`
	AdditionalProps []struct {
		Name  string `xml:"name,attr"`
		Value string `xml:"value,attr"`
	} `xml:"jdbc-additional-properties>property"`
}

// jbLocalDataSourceXML mirrors IntelliJ dataSources.local.xml entries (keyed by uuid or name).
type jbLocalDataSourceXML struct {
	UUID          string `xml:"uuid,attr"`
	Name          string `xml:"name,attr"`
	UserName      string `xml:"user-name"`
	ReadOnly      string `xml:"read-only"`
	SecretStorage string `xml:"secret-storage"`
	AuthProvider  string `xml:"auth-provider"`
	SchemaMapping struct {
		IntrospectionScope struct {
			Nodes []struct {
				Kind  string `xml:"kind,attr"`
				QName string `xml:"qname,attr"`
			} `xml:"node"`
		} `xml:"introspection-scope"`
	} `xml:"schema-mapping"`
	Properties []struct {
		Name  string `xml:"name,attr"`
		Value string `xml:"value,attr"`
	} `xml:"property"`
}

// ExtractAllJetBrainsDataSources scans EVERY IntelliJ/DataGrip DataSource storage location:
//  1. Active workspace `<workspaceRoot>/.idea/dataSources.xml` + `dataSources.local.xml`
//  2. Selected JetBrains IDE global `<cfgDir>/options/dataSources.xml` + `dataSources.local.xml`
//  3. Every recent IntelliJ project's `<proj>/.idea/dataSources.xml` + `dataSources.local.xml`
//  4. Any sibling JetBrains DataGrip / IntelliJ / PyCharm global `options/dataSources.xml`
func ExtractAllJetBrainsDataSources(cfgDir, workspaceRoot string, recentProjects []string) []MigratedDataSource {
	home, _ := os.UserHomeDir()
	var merged []MigratedDataSource
	indexBySig := map[string]int{}

	addList := func(items []MigratedDataSource) {
		for _, ds := range items {
			if ds.Driver == "" {
				continue
			}
			sig := dsSignature(ds)
			if idx, exists := indexBySig[sig]; exists {
				// Enrich missing fields (e.g., username/password/readOnly/sslMode from local xml or project scope)
				cur := &merged[idx]
				if cur.Username == "" && ds.Username != "" {
					cur.Username = ds.Username
				}
				if cur.Password == "" && ds.Password != "" {
					cur.Password = ds.Password
				}
				if cur.SSLMode == "" && ds.SSLMode != "" {
					cur.SSLMode = ds.SSLMode
				}
				if !cur.ReadOnly && ds.ReadOnly {
					cur.ReadOnly = true
				}
				if !cur.HasStoredSecret && ds.HasStoredSecret {
					cur.HasStoredSecret = true
				}
				if cur.Database == "" && ds.Database != "" {
					cur.Database = ds.Database
				}
				continue
			}
			indexBySig[sig] = len(merged)
			merged = append(merged, ds)
		}
	}

	// 1. Current active workspace .idea/dataSources.xml + dataSources.local.xml
	if ws := strings.TrimSpace(workspaceRoot); ws != "" {
		addList(ExtractWorkspaceIdeaDataSources(ws))
	}

	// 2. Selected JetBrains configDir options/dataSources.xml + dataSources.local.xml
	if strings.TrimSpace(cfgDir) != "" {
		optDir := filepath.Join(cfgDir, "options")
		if !dirExists(optDir) && dirExists(cfgDir) {
			optDir = cfgDir
		}
		addList(parseJetBrainsDataSourcePair(
			filepath.Join(optDir, "dataSources.xml"),
			filepath.Join(optDir, "dataSources.local.xml"),
			"global",
			workspaceRoot,
			home,
		))
	}

	// 3. All recent IntelliJ projects' .idea/dataSources.xml + dataSources.local.xml
	seenProj := map[string]bool{}
	if ws := strings.TrimSpace(workspaceRoot); ws != "" {
		seenProj[filepath.Clean(ws)] = true
	}
	scannedProj := 0
	for _, proj := range recentProjects {
		if scannedProj >= 40 {
			break
		}
		cleanProj := filepath.Clean(strings.TrimSpace(proj))
		if cleanProj == "" || seenProj[cleanProj] {
			continue
		}
		seenProj[cleanProj] = true
		ideaDir := filepath.Join(cleanProj, ".idea")
		if !dirExists(ideaDir) {
			continue
		}
		scannedProj++
		scope := "project:" + filepath.Base(cleanProj)
		addList(parseJetBrainsDataSourcePair(
			filepath.Join(ideaDir, "dataSources.xml"),
			filepath.Join(ideaDir, "dataSources.local.xml"),
			scope,
			cleanProj,
			home,
		))
	}

	// 4. Sibling JetBrains global DataSources (e.g. DataGrip standalone alongside IntelliJ IDEA)
	if strings.TrimSpace(cfgDir) != "" {
		parent := filepath.Dir(filepath.Clean(cfgDir))
		if entries, err := os.ReadDir(parent); err == nil {
			for _, e := range entries {
				if !e.IsDir() {
					continue
				}
				siblingCfg := filepath.Join(parent, e.Name())
				if filepath.Clean(siblingCfg) == filepath.Clean(cfgDir) {
					continue
				}
				low := strings.ToLower(e.Name())
				if !strings.HasPrefix(low, "datagrip") && !strings.HasPrefix(low, "intellij") && !strings.HasPrefix(low, "pycharm") {
					continue
				}
				optDir := filepath.Join(siblingCfg, "options")
				if !fileExists(filepath.Join(optDir, "dataSources.xml")) {
					continue
				}
				scope := "global:" + e.Name()
				addList(parseJetBrainsDataSourcePair(
					filepath.Join(optDir, "dataSources.xml"),
					filepath.Join(optDir, "dataSources.local.xml"),
					scope,
					workspaceRoot,
					home,
				))
			}
		}
	}

	return merged
}

// ExtractWorkspaceIdeaDataSources parses `<workspaceRoot>/.idea/dataSources.xml` paired with `.idea/dataSources.local.xml`.
func ExtractWorkspaceIdeaDataSources(workspaceRoot string) []MigratedDataSource {
	ws := strings.TrimSpace(workspaceRoot)
	if ws == "" {
		return nil
	}
	home, _ := os.UserHomeDir()
	ideaDir := filepath.Join(ws, ".idea")
	if !dirExists(ideaDir) {
		return nil
	}
	return parseJetBrainsDataSourcePair(
		filepath.Join(ideaDir, "dataSources.xml"),
		filepath.Join(ideaDir, "dataSources.local.xml"),
		"project:"+filepath.Base(ws),
		ws,
		home,
	)
}

// DiscoverAllLocalJetBrainsDataSources scans the current workspace AND all locally installed
// JetBrains IDEs (IntelliJ IDEA, DataGrip, PyCharm, GoLand, WebStorm, CLion) + their recent projects.
func (m *Manager) DiscoverAllLocalJetBrainsDataSources(workspaceRoot string) ([]MigratedDataSource, []string) {
	var all []MigratedDataSource
	indexBySig := map[string]int{}
	var sources []string
	seenSrc := map[string]bool{}

	add := func(items []MigratedDataSource, srcLabel string) {
		addedAny := false
		for _, ds := range items {
			if ds.Driver == "" {
				continue
			}
			sig := dsSignature(ds)
			if idx, exists := indexBySig[sig]; exists {
				cur := &all[idx]
				if cur.Username == "" && ds.Username != "" {
					cur.Username = ds.Username
				}
				if cur.Password == "" && ds.Password != "" {
					cur.Password = ds.Password
				}
				if cur.SSLMode == "" && ds.SSLMode != "" {
					cur.SSLMode = ds.SSLMode
				}
				if !cur.ReadOnly && ds.ReadOnly {
					cur.ReadOnly = true
				}
				if !cur.HasStoredSecret && ds.HasStoredSecret {
					cur.HasStoredSecret = true
				}
				continue
			}
			indexBySig[sig] = len(all)
			all = append(all, ds)
			addedAny = true
		}
		if addedAny && srcLabel != "" && !seenSrc[srcLabel] {
			seenSrc[srcLabel] = true
			sources = append(sources, srcLabel)
		}
	}

	if ws := strings.TrimSpace(workspaceRoot); ws != "" {
		add(ExtractWorkspaceIdeaDataSources(ws), filepath.Base(ws)+"/.idea")
	}

	home, _ := os.UserHomeDir()
	for _, ide := range m.DiscoverLocalIDEs() {
		if ide.Family != "jetbrains" {
			continue
		}
		optDir := filepath.Join(ide.ConfigDir, "options")
		recent := collectJetBrainsRecentProjects(optDir, home)
		items := ExtractAllJetBrainsDataSources(ide.ConfigDir, workspaceRoot, recent)
		label := strings.TrimSpace(ide.Product + " " + ide.Version)
		add(items, label)
	}

	return all, sources
}

func collectJetBrainsRecentProjects(optDir, home string) []string {
	var projects []string
	seen := map[string]bool{}
	rePath := regexp.MustCompile(`(?:key|value)="([^"]*\$USER_HOME\$[^"]*|/[^"]+|[A-Za-z]:\\[^"]+)"`)
	for _, rf := range []string{"recentProjects.xml", "recentSolutions.xml", "recentProjectDirectories.xml"} {
		b, err := os.ReadFile(filepath.Join(optDir, rf))
		if err != nil {
			continue
		}
		for _, match := range rePath.FindAllStringSubmatch(string(StripBOM(b)), -1) {
			p := strings.ReplaceAll(match[1], "$USER_HOME$", home)
			p = filepath.Clean(p)
			if !seen[p] && dirExists(p) {
				seen[p] = true
				projects = append(projects, p)
			}
		}
	}
	return projects
}

func dsSignature(ds MigratedDataSource) string {
	return strings.ToLower(strings.TrimSpace(ds.Driver)) + "|" +
		strings.ToLower(strings.TrimSpace(ds.Host)) + "|" +
		strconv.Itoa(ds.Port) + "|" +
		strings.ToLower(strings.TrimSpace(ds.Database)) + "|" +
		strings.ToLower(strings.TrimSpace(ds.Username))
}

func parseJetBrainsDataSourcePair(xmlPath, localXMLPath, scope, projectDir, home string) []MigratedDataSource {
	rawXML, err := os.ReadFile(xmlPath)
	if err != nil {
		return nil
	}
	var rawLocal []byte
	if localXMLPath != "" {
		rawLocal, _ = os.ReadFile(localXMLPath)
	}
	return parseJetBrainsDataSourcesWithLocal(StripBOM(rawXML), StripBOM(rawLocal), scope, projectDir, home)
}

func parseJetBrainsDataSourcesWithLocal(data, localData []byte, scope, projectDir, home string) []MigratedDataSource {
	var parsed struct {
		Components []struct {
			DataSources []jbDataSourceXML `xml:"data-source"`
		} `xml:"component"`
	}
	if xml.Unmarshal(data, &parsed) != nil {
		return nil
	}

	// Build lookup map from dataSources.local.xml keyed by uuid AND lowercased name
	localByUUID := map[string]jbLocalDataSourceXML{}
	localByName := map[string]jbLocalDataSourceXML{}
	if len(localData) > 0 {
		var parsedLocal struct {
			Components []struct {
				DataSources []jbLocalDataSourceXML `xml:"data-source"`
			} `xml:"component"`
		}
		if xml.Unmarshal(localData, &parsedLocal) == nil {
			for _, c := range parsedLocal.Components {
				for _, lds := range c.DataSources {
					if lds.UUID != "" {
						localByUUID[lds.UUID] = lds
					}
					if lds.Name != "" {
						localByName[strings.ToLower(strings.TrimSpace(lds.Name))] = lds
					}
				}
			}
		}
	}

	var out []MigratedDataSource
	for _, c := range parsed.Components {
		for _, ds := range c.DataSources {
			var local jbLocalDataSourceXML
			hasLocal := false
			if ds.UUID != "" {
				if l, ok := localByUUID[ds.UUID]; ok {
					local = l
					hasLocal = true
				}
			}
			if !hasLocal && ds.Name != "" {
				if l, ok := localByName[strings.ToLower(strings.TrimSpace(ds.Name))]; ok {
					local = l
					hasLocal = true
				}
			}

			item, ok := convertJetBrainsDataSource(ds, local, hasLocal, scope, projectDir, home)
			if ok {
				out = append(out, item)
			}
		}
	}
	return out
}

func convertJetBrainsDataSource(ds jbDataSourceXML, local jbLocalDataSourceXML, hasLocal bool, scope, projectDir, home string) (MigratedDataSource, bool) {
	raw := strings.TrimSpace(ds.JdbcURL)
	if raw == "" {
		return MigratedDataSource{}, false
	}

	// Expand IntelliJ path macros
	expandMacros := func(s string) string {
		s = strings.ReplaceAll(s, "$USER_HOME$", home)
		if projectDir != "" {
			s = strings.ReplaceAll(s, "$PROJECT_DIR$", projectDir)
		}
		return s
	}

	res := MigratedDataSource{
		Name:   strings.TrimSpace(ds.Name),
		Source: "jetbrains",
		Scope:  scope,
	}

	// Collect properties from both dataSources.xml and dataSources.local.xml
	propMap := map[string]string{}
	for _, p := range ds.Properties {
		propMap[strings.ToLower(strings.TrimSpace(p.Name))] = strings.TrimSpace(p.Value)
	}
	for _, p := range ds.AdditionalProps {
		propMap[strings.ToLower(strings.TrimSpace(p.Name))] = strings.TrimSpace(p.Value)
	}
	if hasLocal {
		for _, p := range local.Properties {
			propMap[strings.ToLower(strings.TrimSpace(p.Name))] = strings.TrimSpace(p.Value)
		}
	}

	// Username priority: dataSources.local.xml <user-name> -> dataSources.xml <user-name> -> property -> URL
	if hasLocal && strings.TrimSpace(local.UserName) != "" {
		res.Username = strings.TrimSpace(local.UserName)
	} else if strings.TrimSpace(ds.UserName) != "" {
		res.Username = strings.TrimSpace(ds.UserName)
	} else if u := propMap["user"]; u != "" {
		res.Username = u
	} else if u := propMap["username"]; u != "" {
		res.Username = u
	}

	if p := propMap["password"]; p != "" {
		res.Password = p
	}
	if strings.EqualFold(strings.TrimSpace(ds.ReadOnly), "true") || (hasLocal && strings.EqualFold(strings.TrimSpace(local.ReadOnly), "true")) {
		res.ReadOnly = true
	}
	if hasLocal && (strings.TrimSpace(local.SecretStorage) != "" || strings.EqualFold(strings.TrimSpace(local.AuthProvider), "user-pass")) && res.Password == "" {
		res.HasStoredSecret = true
	}

	low := strings.ToLower(raw)
	switch {
	case strings.HasPrefix(low, "jdbc:sqlite:"):
		res.Driver = "sqlite"
		dbPath := expandMacros(raw[len("jdbc:sqlite:"):])
		dbPath = strings.TrimPrefix(dbPath, "//")
		if qIdx := strings.IndexByte(dbPath, '?'); qIdx >= 0 {
			dbPath = dbPath[:qIdx]
		}
		res.Database = dbPath
		if res.Name == "" {
			res.Name = "SQLite · " + filepath.Base(dbPath)
		}
		return res, true

	case strings.HasPrefix(low, "jdbc:postgresql://"), strings.HasPrefix(low, "jdbc:pgsql://"):
		res.Driver = "postgres"
		cleaned := normalizeJetBrainsJDBCURL(raw)
		u, err := url.Parse(cleaned)
		if err != nil {
			return MigratedDataSource{}, false
		}
		res.Host = u.Hostname()
		res.Port = 5432
		if u.Port() != "" {
			if p, err := strconv.Atoi(u.Port()); err == nil && p > 0 {
				res.Port = p
			}
		}
		res.Database = strings.TrimPrefix(u.Path, "/")
		applyJDBCURLAuthAndSSL(&res, u, propMap)

	case strings.HasPrefix(low, "jdbc:mysql:"), strings.HasPrefix(low, "jdbc:mariadb:"),
		strings.HasPrefix(low, "jdbc:oceanbase:"), strings.HasPrefix(low, "jdbc:tidb:"):
		res.Driver = "mysql"
		cleaned := normalizeJetBrainsJDBCURL(raw)
		u, err := url.Parse(cleaned)
		if err != nil {
			return MigratedDataSource{}, false
		}
		res.Host = u.Hostname()
		res.Port = 3306
		if u.Port() != "" {
			if p, err := strconv.Atoi(u.Port()); err == nil && p > 0 {
				res.Port = p
			}
		}
		res.Database = strings.TrimPrefix(u.Path, "/")
		applyJDBCURLAuthAndSSL(&res, u, propMap)

	case strings.HasPrefix(low, "jdbc:redis:"), strings.HasPrefix(low, "redis://"), strings.HasPrefix(low, "rediss://"):
		res.Driver = "redis"
		cleaned := strings.TrimPrefix(raw, "jdbc:")
		cleaned = strings.TrimPrefix(cleaned, "JDBC:")
		if !strings.Contains(cleaned, "://") {
			cleaned = "redis://" + strings.TrimPrefix(cleaned, "//")
		}
		u, err := url.Parse(cleaned)
		if err != nil {
			return MigratedDataSource{}, false
		}
		res.Host = u.Hostname()
		if res.Host == "" {
			res.Host = "127.0.0.1"
		}
		res.Port = 6379
		if u.Port() != "" {
			if p, err := strconv.Atoi(u.Port()); err == nil && p > 0 {
				res.Port = p
			}
		}
		res.Database = strings.TrimPrefix(u.Path, "/")
		if res.Database == "" {
			res.Database = "0"
		}
		if strings.HasPrefix(low, "rediss://") {
			res.SSLMode = "require"
		}
		applyJDBCURLAuthAndSSL(&res, u, propMap)
		if res.Name == "" {
			res.Name = fmt.Sprintf("Redis · %s:%d", res.Host, res.Port)
		}
		return res, true

	case strings.HasPrefix(low, "jdbc:elasticsearch:"), strings.HasPrefix(low, "jdbc:es:"),
		strings.Contains(strings.ToLower(ds.DriverRef+" "+ds.JdbcDriver), "elastic"):
		res.Driver = "elasticsearch"
		cleaned := normalizeJetBrainsJDBCURL(raw)
		if strings.HasPrefix(low, "https://") || strings.HasPrefix(low, "http://") {
			cleaned = raw
		}
		u, err := url.Parse(cleaned)
		if err != nil || u.Hostname() == "" {
			return MigratedDataSource{}, false
		}
		res.Host = u.Hostname()
		res.Port = 9200
		if u.Port() != "" {
			if p, err := strconv.Atoi(u.Port()); err == nil && p > 0 {
				res.Port = p
			}
		}
		if u.Scheme == "https" {
			res.SSLMode = "require"
		}
		applyJDBCURLAuthAndSSL(&res, u, propMap)
		if res.Name == "" {
			res.Name = fmt.Sprintf("Elasticsearch · %s:%d", res.Host, res.Port)
		}
		return res, true

	default:
		// Fallback check on driver-ref / jdbc-driver for custom MySQL/PG/Redis wrappers
		drvHint := strings.ToLower(ds.DriverRef + " " + ds.JdbcDriver)
		if strings.Contains(drvHint, "mysql") || strings.Contains(drvHint, "mariadb") {
			res.Driver = "mysql"
			cleaned := normalizeJetBrainsJDBCURL(raw)
			if u, err := url.Parse(cleaned); err == nil && u.Hostname() != "" {
				res.Host = u.Hostname()
				res.Port = 3306
				if u.Port() != "" {
					if p, err := strconv.Atoi(u.Port()); err == nil && p > 0 {
						res.Port = p
					}
				}
				res.Database = strings.TrimPrefix(u.Path, "/")
				applyJDBCURLAuthAndSSL(&res, u, propMap)
			} else {
				return MigratedDataSource{}, false
			}
		} else if strings.Contains(drvHint, "postgres") {
			res.Driver = "postgres"
			cleaned := normalizeJetBrainsJDBCURL(raw)
			if u, err := url.Parse(cleaned); err == nil && u.Hostname() != "" {
				res.Host = u.Hostname()
				res.Port = 5432
				if u.Port() != "" {
					if p, err := strconv.Atoi(u.Port()); err == nil && p > 0 {
						res.Port = p
					}
				}
				res.Database = strings.TrimPrefix(u.Path, "/")
				applyJDBCURLAuthAndSSL(&res, u, propMap)
			} else {
				return MigratedDataSource{}, false
			}
		} else if strings.Contains(drvHint, "redis") {
			res.Driver = "redis"
			cleaned := normalizeJetBrainsJDBCURL(raw)
			if u, err := url.Parse(cleaned); err == nil && u.Hostname() != "" {
				res.Host = u.Hostname()
				res.Port = 6379
				if u.Port() != "" {
					if p, err := strconv.Atoi(u.Port()); err == nil && p > 0 {
						res.Port = p
					}
				}
				res.Database = strings.TrimPrefix(u.Path, "/")
				applyJDBCURLAuthAndSSL(&res, u, propMap)
				return res, true
			}
			return MigratedDataSource{}, false
		} else {
			return MigratedDataSource{}, false
		}
	}

	// If JDBC URL omitted `/database` (very common in IntelliJ MySQL server connections!),
	// extract the first concrete schema from dataSources.local.xml <schema-mapping>
	if res.Database == "" && hasLocal {
		for _, node := range local.SchemaMapping.IntrospectionScope.Nodes {
			qn := strings.TrimSpace(node.QName)
			if qn == "" || qn == "@" || strings.HasPrefix(qn, "-") || strings.ContainsAny(qn, "*?") {
				continue
			}
			// Ignore system schemas
			lowQ := strings.ToLower(qn)
			if lowQ == "information_schema" || lowQ == "mysql" || lowQ == "performance_schema" || lowQ == "sys" || lowQ == "pg_catalog" {
				continue
			}
			// Handle "db.schema" or bare "db"
			parts := strings.Split(strings.TrimPrefix(qn, "+"), ".")
			for _, part := range parts {
				clean := strings.Trim(part, "\"` ")
				if clean != "" && clean != "@" && !strings.EqualFold(clean, "public") {
					res.Database = clean
					break
				}
			}
			if res.Database != "" {
				break
			}
		}
	}

	if res.Host == "" {
		res.Host = "127.0.0.1"
	}
	if res.Name == "" {
		lbl := "MySQL"
		if res.Driver == "postgres" {
			lbl = "Postgres"
		}
		if res.Database != "" {
			res.Name = fmt.Sprintf("%s · %s@%s", lbl, res.Database, res.Host)
		} else {
			res.Name = fmt.Sprintf("%s · %s:%d", lbl, res.Host, res.Port)
		}
	}
	return res, true
}

// normalizeJetBrainsJDBCURL converts multi-host/loadbalance/replication JDBC URLs into a standard URL
// parseable by net/url (picking the primary host:port while preserving path & query parameters).
func normalizeJetBrainsJDBCURL(raw string) string {
	s := strings.TrimSpace(raw)
	if strings.HasPrefix(strings.ToLower(s), "jdbc:") {
		s = s[5:]
	}
	// Convert jdbc:mysql:loadbalance://host1:3306,host2:3306/db -> mysql://host1:3306/db
	if idx := strings.Index(s, "://"); idx > 0 {
		schemePart := s[:idx]
		rest := s[idx+3:]
		if colon := strings.IndexByte(schemePart, ':'); colon > 0 {
			schemePart = schemePart[:colon]
		}
		// Split authority vs path/query
		authEnd := strings.IndexAny(rest, "/?")
		var auth, tail string
		if authEnd >= 0 {
			auth = rest[:authEnd]
			tail = rest[authEnd:]
		} else {
			auth = rest
		}
		// Keep optional userinfo@ before taking primary host from comma-separated list
		userInfo := ""
		hostList := auth
		if at := strings.LastIndexByte(auth, '@'); at >= 0 {
			userInfo = auth[:at+1]
			hostList = auth[at+1:]
		}
		if comma := strings.IndexByte(hostList, ','); comma > 0 {
			hostList = hostList[:comma]
		}
		return schemePart + "://" + userInfo + hostList + tail
	}
	return s
}

func applyJDBCURLAuthAndSSL(res *MigratedDataSource, u *url.URL, propMap map[string]string) {
	if u.User != nil {
		if res.Username == "" && u.User.Username() != "" {
			res.Username = u.User.Username()
		}
		if p, ok := u.User.Password(); ok && res.Password == "" && p != "" {
			res.Password = p
		}
	}
	q := u.Query()
	if res.Username == "" {
		if qu := q.Get("user"); qu != "" {
			res.Username = qu
		} else if qu := q.Get("username"); qu != "" {
			res.Username = qu
		}
	}
	if res.Password == "" {
		if qp := q.Get("password"); qp != "" {
			res.Password = qp
		} else if qp := q.Get("pwd"); qp != "" {
			res.Password = qp
		}
	}
	if res.SSLMode == "" {
		if sm := q.Get("sslmode"); sm != "" {
			res.SSLMode = sm
		} else if sm := q.Get("sslMode"); sm != "" {
			res.SSLMode = strings.ToLower(sm)
		} else if useSSL := q.Get("useSSL"); strings.EqualFold(useSSL, "false") {
			res.SSLMode = "disable"
		} else if useSSL := propMap["usessl"]; strings.EqualFold(useSSL, "false") {
			res.SSLMode = "disable"
		}
	}
	if res.Database != "" {
		if semi := strings.IndexByte(res.Database, ';'); semi >= 0 {
			res.Database = res.Database[:semi]
		}
	}
}
