package db

import (
	"bufio"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Pure-Go zero-dependency RESP2 Redis client (TCP & TLS) for MASTERBRAIN Database Explorer.

type redisClient struct {
	conn net.Conn
	r    *bufio.Reader
	w    *bufio.Writer
}

func parseRedisDBIndex(dbStr string) int {
	s := strings.TrimSpace(strings.ToLower(dbStr))
	s = strings.TrimPrefix(s, "db")
	s = strings.TrimPrefix(s, "/")
	if s == "" {
		return 0
	}
	n, err := strconv.Atoi(s)
	if err != nil || n < 0 {
		return 0
	}
	return n
}

func dialRedis(cfg ConnectionConfig) (*redisClient, error) {
	host := strings.TrimSpace(cfg.Host)
	if host == "" {
		host = "127.0.0.1"
	}
	port := cfg.Port
	if port <= 0 {
		port = 6379
	}
	addr := net.JoinHostPort(host, strconv.Itoa(port))

	ssl := strings.ToLower(strings.TrimSpace(cfg.SSLMode))
	useTLS := ssl == "require" || ssl == "verify-full" || ssl == "tls" || ssl == "rediss" || ssl == "insecure"

	var conn net.Conn
	var err error
	dialer := &net.Dialer{Timeout: 6 * time.Second}
	if useTLS {
		tlsCfg := &tls.Config{
			ServerName:         host,
			InsecureSkipVerify: ssl != "verify-full",
		}
		conn, err = tls.DialWithDialer(dialer, "tcp", addr, tlsCfg)
	} else {
		conn, err = dialer.Dial("tcp", addr)
	}
	if err != nil {
		return nil, fmt.Errorf("无法连接 Redis (%s): %w", addr, err)
	}
	_ = conn.SetDeadline(time.Now().Add(15 * time.Second))

	rc := &redisClient{
		conn: conn,
		r:    bufio.NewReaderSize(conn, 64*1024),
		w:    bufio.NewWriterSize(conn, 16*1024),
	}

	// Authenticate if password provided (supports Redis 6+ ACL user/pass and legacy password-only AUTH)
	if cfg.Password != "" {
		user := strings.TrimSpace(cfg.Username)
		if user != "" && !strings.EqualFold(user, "default") {
			if _, err := rc.do("AUTH", user, cfg.Password); err != nil {
				// Fallback for legacy Redis < 6.0 that only accepts single password arg
				if _, err2 := rc.do("AUTH", cfg.Password); err2 != nil {
					_ = rc.close()
					return nil, fmt.Errorf("Redis AUTH 失败: %w", err)
				}
			}
		} else {
			if _, err := rc.do("AUTH", cfg.Password); err != nil {
				_ = rc.close()
				return nil, fmt.Errorf("Redis AUTH 失败: %w", err)
			}
		}
	}

	// Select logical database index if > 0
	if dbIdx := parseRedisDBIndex(cfg.Database); dbIdx > 0 {
		if _, err := rc.do("SELECT", strconv.Itoa(dbIdx)); err != nil {
			_ = rc.close()
			return nil, fmt.Errorf("Redis SELECT %d 失败: %w", dbIdx, err)
		}
	}

	return rc, nil
}

func (c *redisClient) close() error {
	if c.conn != nil {
		return c.conn.Close()
	}
	return nil
}

func (c *redisClient) writeCmd(args ...string) error {
	if _, err := fmt.Fprintf(c.w, "*%d\r\n", len(args)); err != nil {
		return err
	}
	for _, a := range args {
		if _, err := fmt.Fprintf(c.w, "$%d\r\n%s\r\n", len(a), a); err != nil {
			return err
		}
	}
	return nil
}

func (c *redisClient) do(args ...string) (interface{}, error) {
	if err := c.writeCmd(args...); err != nil {
		return nil, err
	}
	if err := c.w.Flush(); err != nil {
		return nil, err
	}
	return c.readReply()
}

func (c *redisClient) readLine() (string, error) {
	line, err := c.r.ReadString('\n')
	if err != nil {
		return "", err
	}
	line = strings.TrimSuffix(line, "\n")
	line = strings.TrimSuffix(line, "\r")
	return line, nil
}

func (c *redisClient) readReply() (interface{}, error) {
	prefix, err := c.r.ReadByte()
	if err != nil {
		return nil, err
	}
	switch prefix {
	case '+': // Simple String
		return c.readLine()
	case '-': // Error
		msg, err := c.readLine()
		if err != nil {
			return nil, err
		}
		return nil, errors.New(msg)
	case ':': // Integer
		line, err := c.readLine()
		if err != nil {
			return nil, err
		}
		n, err := strconv.ParseInt(line, 10, 64)
		if err != nil {
			return line, nil
		}
		return n, nil
	case '$': // Bulk String
		line, err := c.readLine()
		if err != nil {
			return nil, err
		}
		n, err := strconv.Atoi(line)
		if err != nil {
			return nil, err
		}
		if n < 0 {
			return nil, nil
		}
		buf := make([]byte, n+2)
		if _, err := io.ReadFull(c.r, buf); err != nil {
			return nil, err
		}
		return string(buf[:n]), nil
	case '*': // Array
		line, err := c.readLine()
		if err != nil {
			return nil, err
		}
		n, err := strconv.Atoi(line)
		if err != nil {
			return nil, err
		}
		if n < 0 {
			return nil, nil
		}
		arr := make([]interface{}, n)
		for i := 0; i < n; i++ {
			v, err := c.readReply()
			if err != nil {
				return nil, err
			}
			arr[i] = v
		}
		return arr, nil
	default:
		// Inline fallback
		rest, err := c.readLine()
		if err != nil {
			return nil, err
		}
		return string(prefix) + rest, nil
	}
}

func redisAsString(v interface{}) string {
	if v == nil {
		return "(nil)"
	}
	switch t := v.(type) {
	case string:
		return t
	case int64:
		return strconv.FormatInt(t, 10)
	case []interface{}:
		parts := make([]string, len(t))
		for i, item := range t {
			parts[i] = redisAsString(item)
		}
		return "[" + strings.Join(parts, ", ") + "]"
	default:
		return fmt.Sprintf("%v", v)
	}
}

func testRedisConnection(cfg ConnectionConfig) (string, error) {
	rc, err := dialRedis(cfg)
	if err != nil {
		return "", err
	}
	defer rc.close()

	pong, err := rc.do("PING")
	if err != nil {
		return "", fmt.Errorf("PING 失败: %w", err)
	}
	ver := ""
	if infoRaw, err := rc.do("INFO", "server"); err == nil {
		for _, line := range strings.Split(redisAsString(infoRaw), "\n") {
			line = strings.TrimSpace(line)
			if strings.HasPrefix(line, "redis_version:") {
				ver = strings.TrimPrefix(line, "redis_version:")
				break
			}
		}
	}
	dbSize := ""
	if sz, err := rc.do("DBSIZE"); err == nil {
		dbSize = fmt.Sprintf(" · %v keys", sz)
	}
	dbIdx := parseRedisDBIndex(cfg.Database)
	if ver != "" {
		return fmt.Sprintf("Redis %s · db%d%s (%s)", ver, dbIdx, dbSize, redisAsString(pong)), nil
	}
	return fmt.Sprintf("Redis · db%d%s (%s)", dbIdx, dbSize, redisAsString(pong)), nil
}

func introspectRedisSchema(id string, cfg ConnectionConfig) (*SchemaTree, error) {
	rc, err := dialRedis(cfg)
	if err != nil {
		return nil, err
	}
	defer rc.close()

	dbLabel := fmt.Sprintf("db%d", parseRedisDBIndex(cfg.Database))
	tree := &SchemaTree{
		ConnectionID: id,
		Driver:       "redis",
		Database:     dbLabel,
		Tables:       []TableInfo{},
		Columns:      map[string][]ColumnInfo{},
	}

	seen := map[string]bool{}
	var keys []string
	cursor := "0"
	for iter := 0; iter < 5 && len(keys) < 200; iter++ {
		reply, err := rc.do("SCAN", cursor, "COUNT", "100")
		if err != nil {
			// Fallback to KEYS * on minimal servers without SCAN
			if iter == 0 {
				if kReply, kErr := rc.do("KEYS", "*"); kErr == nil {
					if arr, ok := kReply.([]interface{}); ok {
						for _, item := range arr {
							k := redisAsString(item)
							if !seen[k] && len(keys) < 200 {
								seen[k] = true
								keys = append(keys, k)
							}
						}
					}
				}
			}
			break
		}
		pair, ok := reply.([]interface{})
		if !ok || len(pair) < 2 {
			break
		}
		cursor = redisAsString(pair[0])
		if arr, ok := pair[1].([]interface{}); ok {
			for _, item := range arr {
				k := redisAsString(item)
				if !seen[k] && len(keys) < 200 {
					seen[k] = true
					keys = append(keys, k)
				}
			}
		}
		if cursor == "0" {
			break
		}
	}

	sort.Strings(keys)

	// Pipeline TYPE and TTL for all discovered keys in a single round-trip
	for _, k := range keys {
		_ = rc.writeCmd("TYPE", k)
		_ = rc.writeCmd("TTL", k)
	}
	_ = rc.w.Flush()

	for _, k := range keys {
		typVal, _ := rc.readReply()
		ttlVal, _ := rc.readReply()
		typ := strings.ToUpper(redisAsString(typVal))
		if typ == "" || typ == "(NIL)" {
			typ = "KEY"
		}
		ttlDesc := "permanent"
		if n, ok := ttlVal.(int64); ok {
			if n >= 0 {
				ttlDesc = fmt.Sprintf("%ds", n)
			} else if n == -2 {
				ttlDesc = "expired"
			}
		}
		tree.Tables = append(tree.Tables, TableInfo{
			Schema: dbLabel,
			Name:   k,
			Type:   typ,
		})
		tree.Columns[k] = []ColumnInfo{
			{Name: "type", Type: strings.ToLower(typ), PrimaryKey: true},
			{Name: "ttl", Type: ttlDesc},
		}
	}
	return tree, nil
}

func getRedisKeyColumns(cfg ConnectionConfig, key string) ([]ColumnInfo, error) {
	rc, err := dialRedis(cfg)
	if err != nil {
		return nil, err
	}
	defer rc.close()

	typRaw, err := rc.do("TYPE", key)
	if err != nil {
		return nil, err
	}
	typ := strings.ToLower(redisAsString(typRaw))
	ttlRaw, _ := rc.do("TTL", key)
	ttlDesc := "no-expire"
	if n, ok := ttlRaw.(int64); ok && n >= 0 {
		ttlDesc = fmt.Sprintf("%ds", n)
	}

	cols := []ColumnInfo{
		{Name: "key", Type: typ, PrimaryKey: true},
		{Name: "ttl", Type: ttlDesc},
	}

	switch typ {
	case "hash":
		if fields, err := rc.do("HKEYS", key); err == nil {
			if arr, ok := fields.([]interface{}); ok {
				for i, f := range arr {
					if i >= 100 {
						break
					}
					cols = append(cols, ColumnInfo{Name: redisAsString(f), Type: "hash-field", Nullable: true})
				}
			}
		}
	case "list":
		if n, err := rc.do("LLEN", key); err == nil {
			cols = append(cols, ColumnInfo{Name: "length", Type: fmt.Sprintf("%v items", n)})
		}
	case "set":
		if n, err := rc.do("SCARD", key); err == nil {
			cols = append(cols, ColumnInfo{Name: "cardinality", Type: fmt.Sprintf("%v members", n)})
		}
	case "zset":
		if n, err := rc.do("ZCARD", key); err == nil {
			cols = append(cols, ColumnInfo{Name: "cardinality", Type: fmt.Sprintf("%v members", n)})
		}
	case "string":
		if n, err := rc.do("STRLEN", key); err == nil {
			cols = append(cols, ColumnInfo{Name: "bytes", Type: fmt.Sprintf("%v", n)})
		}
	}
	return cols, nil
}

func getRedisKeyDDL(cfg ConnectionConfig, key string) (string, error) {
	rc, err := dialRedis(cfg)
	if err != nil {
		return "", err
	}
	defer rc.close()

	typRaw, err := rc.do("TYPE", key)
	if err != nil {
		return "", err
	}
	typ := strings.ToLower(redisAsString(typRaw))
	ttlRaw, _ := rc.do("TTL", key)
	dbLabel := fmt.Sprintf("db%d", parseRedisDBIndex(cfg.Database))

	var sb strings.Builder
	sb.WriteString(fmt.Sprintf("# Redis Key Inspection (%s)\n", dbLabel))
	sb.WriteString(fmt.Sprintf("# KEY:  %s\n", key))
	sb.WriteString(fmt.Sprintf("# TYPE: %s\n", typ))
	sb.WriteString(fmt.Sprintf("# TTL:  %v\n\n", ttlRaw))

	switch typ {
	case "string":
		v, _ := rc.do("GET", key)
		sb.WriteString(fmt.Sprintf("SET %q %q\n", key, redisAsString(v)))
	case "hash":
		v, _ := rc.do("HGETALL", key)
		if arr, ok := v.([]interface{}); ok {
			for i := 0; i+1 < len(arr); i += 2 {
				sb.WriteString(fmt.Sprintf("HSET %q %q %q\n", key, redisAsString(arr[i]), redisAsString(arr[i+1])))
			}
		}
	case "list":
		v, _ := rc.do("LRANGE", key, "0", "49")
		if arr, ok := v.([]interface{}); ok {
			for _, item := range arr {
				sb.WriteString(fmt.Sprintf("RPUSH %q %q\n", key, redisAsString(item)))
			}
		}
	case "set":
		v, _ := rc.do("SMEMBERS", key)
		if arr, ok := v.([]interface{}); ok {
			for _, item := range arr {
				sb.WriteString(fmt.Sprintf("SADD %q %q\n", key, redisAsString(item)))
			}
		}
	case "zset":
		v, _ := rc.do("ZRANGE", key, "0", "49", "WITHSCORES")
		if arr, ok := v.([]interface{}); ok {
			for i := 0; i+1 < len(arr); i += 2 {
				sb.WriteString(fmt.Sprintf("ZADD %q %s %q\n", key, redisAsString(arr[i+1]), redisAsString(arr[i])))
			}
		}
	default:
		sb.WriteString(fmt.Sprintf("# Key type %q preview unavailable\n", typ))
	}
	return sb.String(), nil
}

var redisReadOnlyCommands = map[string]bool{
	"PING": true, "ECHO": true, "INFO": true, "DBSIZE": true, "TIME": true, "ROLE": true,
	"SELECT": true, "KEYS": true, "SCAN": true, "HSCAN": true, "SSCAN": true, "ZSCAN": true,
	"TYPE": true, "TTL": true, "PTTL": true, "EXISTS": true, "STRLEN": true, "GET": true,
	"MGET": true, "GETRANGE": true, "BITCOUNT": true, "GETBIT": true,
	"HGET": true, "HMGET": true, "HGETALL": true, "HKEYS": true, "HVALS": true, "HLEN": true, "HEXISTS": true,
	"LRANGE": true, "LLEN": true, "LINDEX": true, "LPOS": true,
	"SMEMBERS": true, "SCARD": true, "SISMEMBER": true, "SMISMEMBER": true, "SRANDMEMBER": true,
	"ZRANGE": true, "ZREVRANGE": true, "ZRANGEBYSCORE": true, "ZREVRANGEBYSCORE": true,
	"ZSCORE": true, "ZCARD": true, "ZRANK": true, "ZREVRANK": true, "ZCOUNT": true,
	"XRANGE": true, "XREVRANGE": true, "XLEN": true, "XINFO": true,
	"OBJECT": true, "MEMORY": true, "SLOWLOG": true, "CLUSTER": true, "CLIENT": true, "COMMAND": true,
}

func tokenizeRedisCommand(line string) []string {
	var args []string
	var cur strings.Builder
	inQuote := rune(0)
	escaped := false
	hasToken := false

	for _, r := range line {
		if escaped {
			cur.WriteRune(r)
			escaped = false
			hasToken = true
			continue
		}
		if r == '\\' && inQuote != '\'' {
			escaped = true
			hasToken = true
			continue
		}
		if inQuote != 0 {
			if r == inQuote {
				inQuote = 0
			} else {
				cur.WriteRune(r)
			}
			continue
		}
		if r == '"' || r == '\'' {
			inQuote = r
			hasToken = true
			continue
		}
		if r == ' ' || r == '\t' {
			if hasToken {
				args = append(args, cur.String())
				cur.Reset()
				hasToken = false
			}
			continue
		}
		cur.WriteRune(r)
		hasToken = true
	}
	if hasToken {
		args = append(args, cur.String())
	}
	return args
}

func executeRedisCommand(cfg ConnectionConfig, rawQuery string, maxRows int) (*QueryResult, error) {
	if maxRows <= 0 || maxRows > 5000 {
		maxRows = 500
	}
	var cmds [][]string
	for _, line := range strings.Split(rawQuery, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") || strings.HasPrefix(trimmed, "--") || strings.HasPrefix(trimmed, "//") {
			continue
		}
		tokens := tokenizeRedisCommand(trimmed)
		if len(tokens) > 0 {
			cmds = append(cmds, tokens)
		}
	}
	if len(cmds) == 0 {
		return nil, errors.New("Redis 命令不能为空（例如：SCAN 0 COUNT 50、GET mykey、HGETALL user:1、INFO）")
	}

	if cfg.ReadOnly {
		for _, tokens := range cmds {
			cmd := strings.ToUpper(tokens[0])
			if cmd == "CONFIG" && len(tokens) >= 2 && strings.EqualFold(tokens[1], "GET") {
				continue
			}
			if !redisReadOnlyCommands[cmd] {
				return nil, fmt.Errorf("connection is configured as read-only (blocked Redis command: %s)", cmd)
			}
		}
	}

	start := time.Now()
	rc, err := dialRedis(cfg)
	if err != nil {
		return nil, err
	}
	defer rc.close()

	var lastCmd []string
	var lastReply interface{}
	for _, tokens := range cmds {
		reply, err := rc.do(tokens...)
		if err != nil {
			return nil, fmt.Errorf("Redis `%s` 执行失败: %w", tokens[0], err)
		}
		lastCmd = tokens
		lastReply = reply
	}

	return formatRedisResult(lastCmd, lastReply, maxRows, time.Since(start).Milliseconds()), nil
}

func formatRedisResult(tokens []string, reply interface{}, maxRows int, durMs int64) *QueryResult {
	cmd := strings.ToUpper(tokens[0])
	res := &QueryResult{
		DurationMs: durMs,
		IsSelect:   true,
	}

	// Special formatter for INFO output -> structured section/metric/value grid
	if cmd == "INFO" {
		if str, ok := reply.(string); ok {
			res.Columns = []string{"section", "metric", "value"}
			res.ColumnTypes = []string{"TEXT", "TEXT", "TEXT"}
			section := "general"
			for _, line := range strings.Split(str, "\n") {
				line = strings.TrimSpace(line)
				if line == "" {
					continue
				}
				if strings.HasPrefix(line, "#") {
					section = strings.TrimSpace(strings.TrimPrefix(line, "#"))
					continue
				}
				if idx := strings.Index(line, ":"); idx > 0 {
					if len(res.Rows) >= maxRows {
						res.Truncated = true
						break
					}
					res.Rows = append(res.Rows, []interface{}{section, line[:idx], line[idx+1:]})
				}
			}
			res.RowCount = len(res.Rows)
			res.Message = fmt.Sprintf("Redis INFO (%d metrics, %dms)", res.RowCount, durMs)
			return res
		}
	}

	// Special formatter for SCAN / HSCAN / SSCAN / ZSCAN -> cursor + items
	if cmd == "SCAN" || cmd == "HSCAN" || cmd == "SSCAN" || cmd == "ZSCAN" {
		if pair, ok := reply.([]interface{}); ok && len(pair) >= 2 {
			nextCursor := redisAsString(pair[0])
			items, _ := pair[1].([]interface{})
			if cmd == "HSCAN" || cmd == "ZSCAN" {
				res.Columns = []string{"field", "value"}
				res.ColumnTypes = []string{"TEXT", "TEXT"}
				for i := 0; i+1 < len(items); i += 2 {
					if len(res.Rows) >= maxRows {
						res.Truncated = true
						break
					}
					res.Rows = append(res.Rows, []interface{}{redisAsString(items[i]), redisAsString(items[i+1])})
				}
			} else {
				res.Columns = []string{"index", "key"}
				res.ColumnTypes = []string{"INT", "TEXT"}
				for i, item := range items {
					if len(res.Rows) >= maxRows {
						res.Truncated = true
						break
					}
					res.Rows = append(res.Rows, []interface{}{i, redisAsString(item)})
				}
			}
			res.RowCount = len(res.Rows)
			res.Message = fmt.Sprintf("%s next_cursor=%s · %d items (%dms)", cmd, nextCursor, res.RowCount, durMs)
			return res
		}
	}

	// Paired key/value formatter for HGETALL or ZRANGE ... WITHSCORES
	hasWithScores := false
	for _, t := range tokens[1:] {
		if strings.EqualFold(t, "WITHSCORES") {
			hasWithScores = true
			break
		}
	}
	if cmd == "HGETALL" || (hasWithScores && strings.HasPrefix(cmd, "Z")) {
		if arr, ok := reply.([]interface{}); ok {
			if cmd == "HGETALL" {
				res.Columns = []string{"field", "value"}
			} else {
				res.Columns = []string{"member", "score"}
			}
			res.ColumnTypes = []string{"TEXT", "TEXT"}
			for i := 0; i+1 < len(arr); i += 2 {
				if len(res.Rows) >= maxRows {
					res.Truncated = true
					break
				}
				res.Rows = append(res.Rows, []interface{}{redisAsString(arr[i]), redisAsString(arr[i+1])})
			}
			res.RowCount = len(res.Rows)
			res.Message = fmt.Sprintf("%s returned %d entries (%dms)", cmd, res.RowCount, durMs)
			return res
		}
	}

	// MGET -> pair requested keys with returned values
	if cmd == "MGET" {
		if arr, ok := reply.([]interface{}); ok {
			res.Columns = []string{"key", "value"}
			res.ColumnTypes = []string{"TEXT", "TEXT"}
			for i, item := range arr {
				if len(res.Rows) >= maxRows {
					res.Truncated = true
					break
				}
				k := fmt.Sprintf("#%d", i)
				if i+1 < len(tokens) {
					k = tokens[i+1]
				}
				var val interface{} = item
				if item != nil {
					val = redisAsString(item)
				}
				res.Rows = append(res.Rows, []interface{}{k, val})
			}
			res.RowCount = len(res.Rows)
			res.Message = fmt.Sprintf("MGET returned %d keys (%dms)", res.RowCount, durMs)
			return res
		}
	}

	// Generic array reply (KEYS, LRANGE, SMEMBERS, HKEYS, HVALS, etc.)
	if arr, ok := reply.([]interface{}); ok {
		colName := "value"
		if cmd == "KEYS" {
			colName = "key"
		}
		res.Columns = []string{"index", colName}
		res.ColumnTypes = []string{"INT", "TEXT"}
		for i, item := range arr {
			if len(res.Rows) >= maxRows {
				res.Truncated = true
				break
			}
			res.Rows = append(res.Rows, []interface{}{i, redisAsString(item)})
		}
		res.RowCount = len(res.Rows)
		res.Message = fmt.Sprintf("%s returned %d items (%dms)", cmd, res.RowCount, durMs)
		return res
	}

	// Scalar reply (GET, SET, DEL, INCR, PING, TTL, DBSIZE, etc.)
	res.Columns = []string{"command", "result"}
	res.ColumnTypes = []string{"TEXT", "TEXT"}
	var cell interface{} = reply
	if reply != nil {
		cell = redisAsString(reply)
	}
	res.Rows = [][]interface{}{{strings.Join(tokens, " "), cell}}
	res.RowCount = 1
	res.Message = fmt.Sprintf("%s -> %s (%dms)", cmd, redisAsString(reply), durMs)
	return res
}
