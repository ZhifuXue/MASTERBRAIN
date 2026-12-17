package db

import (
	"bytes"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Pure-Go zero-dependency Elasticsearch / OpenSearch REST client for MASTERBRAIN Database Explorer.

func esBaseURL(cfg ConnectionConfig) string {
	host := strings.TrimSpace(cfg.Host)
	if host == "" {
		host = "127.0.0.1"
	}
	port := cfg.Port
	if port <= 0 {
		port = 9200
	}
	if strings.HasPrefix(strings.ToLower(host), "http://") || strings.HasPrefix(strings.ToLower(host), "https://") {
		u, err := url.Parse(host)
		if err == nil {
			if u.Port() == "" && cfg.Port > 0 {
				u.Host = fmt.Sprintf("%s:%d", u.Hostname(), cfg.Port)
			}
			return strings.TrimRight(u.String(), "/")
		}
		return strings.TrimRight(host, "/")
	}
	scheme := "http"
	ssl := strings.ToLower(strings.TrimSpace(cfg.SSLMode))
	if ssl == "require" || ssl == "verify-full" || ssl == "insecure" || ssl == "https" || ssl == "tls" {
		scheme = "https"
	}
	return fmt.Sprintf("%s://%s:%d", scheme, host, port)
}

func esHTTPClient(cfg ConnectionConfig) *http.Client {
	ssl := strings.ToLower(strings.TrimSpace(cfg.SSLMode))
	tr := &http.Transport{
		TLSClientConfig: &tls.Config{
			InsecureSkipVerify: ssl != "verify-full",
		},
	}
	return &http.Client{
		Timeout:   15 * time.Second,
		Transport: tr,
	}
}

func esRequest(cfg ConnectionConfig, method, reqPath string, body []byte) (int, []byte, error) {
	base := esBaseURL(cfg)
	if !strings.HasPrefix(reqPath, "/") {
		reqPath = "/" + reqPath
	}
	fullURL := base + reqPath
	var rdr io.Reader
	if len(body) > 0 {
		rdr = bytes.NewReader(body)
	}
	req, err := http.NewRequest(method, fullURL, rdr)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Accept", "application/json")
	if len(body) > 0 {
		req.Header.Set("Content-Type", "application/json")
	}
	user := strings.TrimSpace(cfg.Username)
	pass := cfg.Password
	switch {
	case (strings.EqualFold(user, "apikey") || strings.EqualFold(user, "api_key")) && pass != "":
		req.Header.Set("Authorization", "ApiKey "+pass)
	case strings.EqualFold(user, "bearer") && pass != "":
		req.Header.Set("Authorization", "Bearer "+pass)
	case user != "" || pass != "":
		req.SetBasicAuth(user, pass)
	}

	resp, err := esHTTPClient(cfg).Do(req)
	if err != nil {
		return 0, nil, fmt.Errorf("无法连接 Elasticsearch (%s): %w", base, err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 8*1024*1024))
	if err != nil {
		return resp.StatusCode, nil, err
	}
	return resp.StatusCode, data, nil
}

func testElasticsearchConnection(cfg ConnectionConfig) (string, error) {
	status, data, err := esRequest(cfg, http.MethodGet, "/", nil)
	if err != nil {
		return "", err
	}
	if status >= 400 {
		return "", fmt.Errorf("Elasticsearch 返回 HTTP %d: %s", status, strings.TrimSpace(string(data)))
	}
	var info struct {
		Name        string `json:"name"`
		ClusterName string `json:"cluster_name"`
		Version     struct {
			Number       string `json:"number"`
			Distribution string `json:"distribution"`
		} `json:"version"`
	}
	if err := json.Unmarshal(data, &info); err == nil && (info.Version.Number != "" || info.ClusterName != "") {
		product := "Elasticsearch"
		if strings.EqualFold(info.Version.Distribution, "opensearch") {
			product = "OpenSearch"
		}
		return fmt.Sprintf("%s %s · cluster: %s", product, info.Version.Number, info.ClusterName), nil
	}
	return fmt.Sprintf("Elasticsearch Connected (%s)", esBaseURL(cfg)), nil
}

func introspectElasticsearchSchema(id string, cfg ConnectionConfig) (*SchemaTree, error) {
	status, data, err := esRequest(cfg, http.MethodGet, "/_cat/indices?format=json&s=index&h=index,health,status,docs.count,store.size", nil)
	if err != nil {
		return nil, err
	}
	if status >= 400 {
		return nil, fmt.Errorf("Elasticsearch /_cat/indices 返回 HTTP %d: %s", status, strings.TrimSpace(string(data)))
	}

	var rows []struct {
		Index     string `json:"index"`
		Health    string `json:"health"`
		Status    string `json:"status"`
		DocsCount string `json:"docs.count"`
		StoreSize string `json:"store.size"`
	}
	if err := json.Unmarshal(data, &rows); err != nil {
		return nil, fmt.Errorf("解析 Elasticsearch 索引列表失败: %w", err)
	}

	dbName := strings.TrimSpace(cfg.Database)
	if dbName == "" {
		dbName = esBaseURL(cfg)
	}
	tree := &SchemaTree{
		ConnectionID: id,
		Driver:       "elasticsearch",
		Database:     dbName,
		Tables:       []TableInfo{},
		Columns:      map[string][]ColumnInfo{},
	}

	// Put user indices first, hidden system (.) indices afterwards
	var userIdx, sysIdx []TableInfo
	for _, r := range rows {
		if r.Index == "" {
			continue
		}
		meta := strings.TrimSpace(fmt.Sprintf("%s · %s docs · %s", r.Health, nonEmpty(r.DocsCount, "0"), nonEmpty(r.StoreSize, "0b")))
		ti := TableInfo{
			Schema: meta,
			Name:   r.Index,
			Type:   "INDEX",
		}
		if strings.HasPrefix(r.Index, ".") {
			sysIdx = append(sysIdx, ti)
		} else {
			userIdx = append(userIdx, ti)
		}
	}
	tree.Tables = append(tree.Tables, userIdx...)
	tree.Tables = append(tree.Tables, sysIdx...)
	return tree, nil
}

func flattenESProperties(prefix string, props map[string]interface{}, out *[]ColumnInfo) {
	keys := make([]string, 0, len(props))
	for k := range props {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	for _, k := range keys {
		full := k
		if prefix != "" {
			full = prefix + "." + k
		}
		valMap, ok := props[k].(map[string]interface{})
		if !ok {
			continue
		}
		typ, _ := valMap["type"].(string)
		if nested, ok := valMap["properties"].(map[string]interface{}); ok {
			if typ == "" {
				typ = "object"
			}
			*out = append(*out, ColumnInfo{Name: full, Type: typ, Nullable: true})
			flattenESProperties(full, nested, out)
			continue
		}
		if typ == "" {
			typ = "text"
		}
		*out = append(*out, ColumnInfo{Name: full, Type: typ, Nullable: true})
		if subFields, ok := valMap["fields"].(map[string]interface{}); ok {
			subKeys := make([]string, 0, len(subFields))
			for sk := range subFields {
				subKeys = append(subKeys, sk)
			}
			sort.Strings(subKeys)
			for _, sk := range subKeys {
				if sm, ok := subFields[sk].(map[string]interface{}); ok {
					st, _ := sm["type"].(string)
					*out = append(*out, ColumnInfo{Name: full + "." + sk, Type: nonEmpty(st, "keyword"), Nullable: true})
				}
			}
		}
	}
}

func getElasticsearchColumns(cfg ConnectionConfig, index string) ([]ColumnInfo, error) {
	idx := url.PathEscape(strings.TrimSpace(index))
	status, data, err := esRequest(cfg, http.MethodGet, "/"+idx+"/_mapping", nil)
	if err != nil {
		return nil, err
	}
	if status >= 400 {
		return nil, fmt.Errorf("Elasticsearch /_mapping 返回 HTTP %d: %s", status, strings.TrimSpace(string(data)))
	}

	cols := []ColumnInfo{
		{Name: "_id", Type: "keyword", PrimaryKey: true, Nullable: false},
	}

	var parsed map[string]interface{}
	if err := json.Unmarshal(data, &parsed); err != nil {
		return cols, nil
	}
	for _, v := range parsed {
		idxObj, ok := v.(map[string]interface{})
		if !ok {
			continue
		}
		mappings, ok := idxObj["mappings"].(map[string]interface{})
		if !ok {
			continue
		}
		if props, ok := mappings["properties"].(map[string]interface{}); ok {
			flattenESProperties("", props, &cols)
			break
		}
		// Legacy ES 6.x mappings.<type>.properties
		for _, mv := range mappings {
			if typeMap, ok := mv.(map[string]interface{}); ok {
				if props, ok := typeMap["properties"].(map[string]interface{}); ok {
					flattenESProperties("", props, &cols)
					break
				}
			}
		}
	}
	return cols, nil
}

func getElasticsearchDDL(cfg ConnectionConfig, index string) (string, error) {
	idx := url.PathEscape(strings.TrimSpace(index))
	status, mappingRaw, err := esRequest(cfg, http.MethodGet, "/"+idx+"/_mapping", nil)
	if err != nil {
		return "", err
	}
	if status >= 400 {
		return "", fmt.Errorf("Elasticsearch /_mapping 返回 HTTP %d: %s", status, strings.TrimSpace(string(mappingRaw)))
	}
	_, settingsRaw, _ := esRequest(cfg, http.MethodGet, "/"+idx+"/_settings", nil)

	var mObj, sObj interface{}
	_ = json.Unmarshal(mappingRaw, &mObj)
	_ = json.Unmarshal(settingsRaw, &sObj)

	combined := map[string]interface{}{
		"index":    index,
		"mappings": mObj,
		"settings": sObj,
	}
	pretty, err := json.MarshalIndent(combined, "", "  ")
	if err != nil {
		return string(mappingRaw), nil
	}
	return string(pretty), nil
}

var (
	reESDevTools   = regexp.MustCompile(`^(?i)(GET|POST|PUT|DELETE|HEAD)\s+(\S+)(?:\r?\n([\s\S]*))?$`)
	reESSelectFrom = regexp.MustCompile(`(?is)^SELECT\s+.+?\s+FROM\s+["` + "`" + `]?([A-Za-z0-9_.\-*]+)["` + "`" + `]?(?:\s+WHERE\s+(.+?))?(?:\s+LIMIT\s+(\d+))?\s*;?$`)
)

func executeElasticsearchQuery(cfg ConnectionConfig, rawQuery string, maxRows int) (*QueryResult, error) {
	if maxRows <= 0 || maxRows > 5000 {
		maxRows = 500
	}
	// Strip leading comment lines (// or # or --)
	var cleanLines []string
	for _, line := range strings.Split(strings.TrimSpace(rawQuery), "\n") {
		t := strings.TrimSpace(line)
		if len(cleanLines) == 0 && (t == "" || strings.HasPrefix(t, "//") || strings.HasPrefix(t, "#") || strings.HasPrefix(t, "--")) {
			continue
		}
		cleanLines = append(cleanLines, line)
	}
	q := strings.TrimSpace(strings.Join(cleanLines, "\n"))
	if q == "" {
		return nil, errors.New("Elasticsearch 查询不能为空（支持 Kibana DSL 如 `GET /_cat/indices?format=json`、`GET /orders/_search\\n{...}` 或 `SELECT * FROM orders LIMIT 50`）")
	}

	method := http.MethodPost
	reqPath := "/_search"
	var body []byte

	switch {
	case reESDevTools.MatchString(q):
		m := reESDevTools.FindStringSubmatch(q)
		method = strings.ToUpper(m[1])
		reqPath = strings.TrimSpace(m[2])
		if !strings.HasPrefix(reqPath, "/") {
			reqPath = "/" + reqPath
		}
		bodyStr := strings.TrimSpace(m[3])
		if bodyStr != "" {
			body = []byte(bodyStr)
			// Some proxies reject GET with body on _search; ES accepts POST for search endpoints cleanly
			if method == http.MethodGet && (strings.Contains(reqPath, "_search") || strings.Contains(reqPath, "_count") || strings.Contains(reqPath, "_msearch")) {
				method = http.MethodPost
			}
		}
	case reESSelectFrom.MatchString(q):
		m := reESSelectFrom.FindStringSubmatch(q)
		idx := strings.TrimSpace(m[1])
		whereClause := strings.TrimSpace(m[2])
		limit := maxRows
		if limit > 100 {
			limit = 100
		}
		if m[3] != "" {
			if n, err := strconv.Atoi(m[3]); err == nil && n > 0 {
				limit = n
			}
		}
		if limit > maxRows {
			limit = maxRows
		}
		method = http.MethodPost
		reqPath = "/" + idx + "/_search"
		esQuery := map[string]interface{}{"match_all": map[string]interface{}{}}
		if whereClause != "" {
			// Convert simple `field = 'value'` into Lucene query_string
			lucene := strings.ReplaceAll(whereClause, "=", ":")
			esQuery = map[string]interface{}{
				"query_string": map[string]interface{}{
					"query": lucene,
				},
			}
		}
		body, _ = json.Marshal(map[string]interface{}{
			"query": esQuery,
			"size":  limit,
		})
	case strings.HasPrefix(q, "{"):
		method = http.MethodPost
		if strings.TrimSpace(cfg.Database) != "" {
			reqPath = "/" + strings.TrimPrefix(strings.TrimSpace(cfg.Database), "/") + "/_search"
		} else {
			reqPath = "/_search"
		}
		body = []byte(q)
	default:
		// Bare path like `/_cluster/health` or `_cat/indices?format=json`
		method = http.MethodGet
		reqPath = q
		if !strings.HasPrefix(reqPath, "/") {
			reqPath = "/" + reqPath
		}
	}

	// Enforce read-only connection protection
	if cfg.ReadOnly {
		lowerPath := strings.ToLower(reqPath)
		isReadPost := method == http.MethodPost && (strings.Contains(lowerPath, "/_search") ||
			strings.Contains(lowerPath, "/_count") ||
			strings.Contains(lowerPath, "/_msearch") ||
			strings.Contains(lowerPath, "/_explain") ||
			strings.Contains(lowerPath, "/_analyze") ||
			strings.Contains(lowerPath, "/_sql"))
		if method != http.MethodGet && method != http.MethodHead && !isReadPost {
			return nil, fmt.Errorf("connection is configured as read-only (blocked Elasticsearch %s %s)", method, reqPath)
		}
	}

	start := time.Now()
	status, respData, err := esRequest(cfg, method, reqPath, body)
	if err != nil {
		return nil, err
	}
	durMs := time.Since(start).Milliseconds()
	if status >= 400 {
		return nil, fmt.Errorf("Elasticsearch %s %s 返回 HTTP %d: %s", method, reqPath, status, strings.TrimSpace(string(respData)))
	}

	return formatElasticsearchResult(method, reqPath, respData, maxRows, durMs), nil
}

func compactESValue(v interface{}) interface{} {
	if v == nil {
		return nil
	}
	switch t := v.(type) {
	case string, float64, bool, int64, int:
		return t
	default:
		b, err := json.Marshal(t)
		if err != nil {
			return fmt.Sprintf("%v", v)
		}
		return string(b)
	}
}

func formatElasticsearchResult(method, reqPath string, respData []byte, maxRows int, durMs int64) *QueryResult {
	res := &QueryResult{
		DurationMs: durMs,
		IsSelect:   true,
	}

	var anyJSON interface{}
	if err := json.Unmarshal(respData, &anyJSON); err != nil {
		// Plain-text response (e.g. /_cat/indices without format=json)
		lines := strings.Split(strings.TrimSpace(string(respData)), "\n")
		res.Columns = []string{"output"}
		res.ColumnTypes = []string{"TEXT"}
		for _, ln := range lines {
			if len(res.Rows) >= maxRows {
				res.Truncated = true
				break
			}
			res.Rows = append(res.Rows, []interface{}{ln})
		}
		res.RowCount = len(res.Rows)
		res.Message = fmt.Sprintf("%s %s (%d lines, %dms)", method, reqPath, res.RowCount, durMs)
		return res
	}

	// 1. JSON Array (e.g., /_cat/indices?format=json)
	if arr, ok := anyJSON.([]interface{}); ok {
		colSet := map[string]bool{}
		var colOrder []string
		for _, item := range arr {
			if obj, ok := item.(map[string]interface{}); ok {
				for k := range obj {
					if !colSet[k] {
						colSet[k] = true
						colOrder = append(colOrder, k)
					}
				}
			}
		}
		sort.Strings(colOrder)
		if len(colOrder) == 0 {
			res.Columns = []string{"value"}
			res.ColumnTypes = []string{"TEXT"}
			for _, item := range arr {
				if len(res.Rows) >= maxRows {
					res.Truncated = true
					break
				}
				res.Rows = append(res.Rows, []interface{}{compactESValue(item)})
			}
		} else {
			res.Columns = colOrder
			res.ColumnTypes = make([]string, len(colOrder))
			for i := range colOrder {
				res.ColumnTypes[i] = "TEXT"
			}
			for _, item := range arr {
				if len(res.Rows) >= maxRows {
					res.Truncated = true
					break
				}
				obj, _ := item.(map[string]interface{})
				row := make([]interface{}, len(colOrder))
				for i, c := range colOrder {
					if obj != nil {
						row[i] = compactESValue(obj[c])
					}
				}
				res.Rows = append(res.Rows, row)
			}
		}
		res.RowCount = len(res.Rows)
		res.Message = fmt.Sprintf("%s %s (%d rows, %dms)", method, reqPath, res.RowCount, durMs)
		return res
	}

	// 2. JSON Object: check if standard ES search response with hits.hits
	if obj, ok := anyJSON.(map[string]interface{}); ok {
		if hitsWrap, ok := obj["hits"].(map[string]interface{}); ok {
			if hitsArr, ok := hitsWrap["hits"].([]interface{}); ok {
				srcKeysSet := map[string]bool{}
				for _, h := range hitsArr {
					if hm, ok := h.(map[string]interface{}); ok {
						if src, ok := hm["_source"].(map[string]interface{}); ok {
							for k := range src {
								srcKeysSet[k] = true
							}
						}
					}
				}
				srcKeys := make([]string, 0, len(srcKeysSet))
				for k := range srcKeysSet {
					srcKeys = append(srcKeys, k)
				}
				sort.Strings(srcKeys)

				cols := append([]string{"_id", "_index", "_score"}, srcKeys...)
				res.Columns = cols
				res.ColumnTypes = make([]string, len(cols))
				for i := range cols {
					res.ColumnTypes[i] = "TEXT"
				}
				for _, h := range hitsArr {
					if len(res.Rows) >= maxRows {
						res.Truncated = true
						break
					}
					hm, _ := h.(map[string]interface{})
					src, _ := hm["_source"].(map[string]interface{})
					row := make([]interface{}, len(cols))
					row[0] = hm["_id"]
					row[1] = hm["_index"]
					row[2] = hm["_score"]
					for i, sk := range srcKeys {
						if src != nil {
							row[3+i] = compactESValue(src[sk])
						}
					}
					res.Rows = append(res.Rows, row)
				}
				res.RowCount = len(res.Rows)

				totalLabel := fmt.Sprintf("%d", len(hitsArr))
				if totObj, ok := hitsWrap["total"].(map[string]interface{}); ok {
					if v, ok := totObj["value"]; ok {
						totalLabel = fmt.Sprintf("%v", v)
					}
				} else if totNum, ok := hitsWrap["total"].(float64); ok {
					totalLabel = fmt.Sprintf("%.0f", totNum)
				}
				tookLabel := ""
				if took, ok := obj["took"]; ok {
					tookLabel = fmt.Sprintf(" · ES took %vms", took)
				}
				res.Message = fmt.Sprintf("hits: %d / total %s%s (%dms)", res.RowCount, totalLabel, tookLabel, durMs)
				return res
			}
		}

		// Generic JSON object -> key / value rows
		keys := make([]string, 0, len(obj))
		for k := range obj {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		res.Columns = []string{"key", "value"}
		res.ColumnTypes = []string{"TEXT", "TEXT"}
		for _, k := range keys {
			if len(res.Rows) >= maxRows {
				res.Truncated = true
				break
			}
			res.Rows = append(res.Rows, []interface{}{k, compactESValue(obj[k])})
		}
		res.RowCount = len(res.Rows)
		res.Message = fmt.Sprintf("%s %s -> OK (%dms)", method, reqPath, durMs)
		return res
	}

	res.Columns = []string{"result"}
	res.ColumnTypes = []string{"TEXT"}
	res.Rows = [][]interface{}{{compactESValue(anyJSON)}}
	res.RowCount = 1
	res.Message = fmt.Sprintf("%s %s (%dms)", method, reqPath, durMs)
	return res
}
