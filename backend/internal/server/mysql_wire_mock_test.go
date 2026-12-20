package server_test

import (
	"encoding/binary"
	"io"
	"net"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"
)

type mockMySQLWireServer struct {
	ln              net.Listener
	port            int
	mu              sync.Mutex
	queries         []string
	killedPIDs      []int64
	createdTables   []string
	lastHandshakeDB string
	closed          bool
}

func startMockMySQLWireServer(t *testing.T) *mockMySQLWireServer {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen mock mysql: %v", err)
	}
	s := &mockMySQLWireServer{
		ln:   ln,
		port: ln.Addr().(*net.TCPAddr).Port,
	}
	go s.serve()
	t.Cleanup(func() {
		s.mu.Lock()
		s.closed = true
		s.mu.Unlock()
		_ = ln.Close()
	})
	return s
}

func (s *mockMySQLWireServer) getQueries() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]string, len(s.queries))
	copy(out, s.queries)
	return out
}

func (s *mockMySQLWireServer) getKilledPIDs() []int64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]int64, len(s.killedPIDs))
	copy(out, s.killedPIDs)
	return out
}

func (s *mockMySQLWireServer) serve() {
	for {
		conn, err := s.ln.Accept()
		if err != nil {
			s.mu.Lock()
			closed := s.closed
			s.mu.Unlock()
			if closed {
				return
			}
			continue
		}
		go s.handleConn(conn)
	}
}

func writeMySQLPacket(w io.Writer, seq byte, payload []byte) error {
	header := make([]byte, 4)
	n := len(payload)
	header[0] = byte(n)
	header[1] = byte(n >> 8)
	header[2] = byte(n >> 16)
	header[3] = seq
	if _, err := w.Write(header); err != nil {
		return err
	}
	if n > 0 {
		if _, err := w.Write(payload); err != nil {
			return err
		}
	}
	return nil
}

func readMySQLPacket(r io.Reader) (byte, []byte, error) {
	header := make([]byte, 4)
	if _, err := io.ReadFull(r, header); err != nil {
		return 0, nil, err
	}
	length := int(header[0]) | int(header[1])<<8 | int(header[2])<<16
	seq := header[3]
	payload := make([]byte, length)
	if length > 0 {
		if _, err := io.ReadFull(r, payload); err != nil {
			return 0, nil, err
		}
	}
	return seq, payload, nil
}

func appendLenEncInt(dst []byte, v uint64) []byte {
	switch {
	case v < 251:
		return append(dst, byte(v))
	case v < 65536:
		return append(dst, 0xfc, byte(v), byte(v>>8))
	case v < 16777216:
		return append(dst, 0xfd, byte(v), byte(v>>8), byte(v>>16))
	default:
		b := make([]byte, 9)
		b[0] = 0xfe
		binary.LittleEndian.PutUint64(b[1:], v)
		return append(dst, b...)
	}
}

func appendLenEncStr(dst []byte, s string) []byte {
	dst = appendLenEncInt(dst, uint64(len(s)))
	return append(dst, s...)
}

func writeMySQLOK(w io.Writer, seq byte, affected, lastID uint64) error {
	p := []byte{0x00}
	p = appendLenEncInt(p, affected)
	p = appendLenEncInt(p, lastID)
	p = append(p, 0x02, 0x00, 0x00, 0x00) // SERVER_STATUS_AUTOCOMMIT, 0 warnings
	return writeMySQLPacket(w, seq, p)
}

func writeMySQLResultSet(w io.Writer, startSeq byte, cols []string, rows [][]string) error {
	seq := startSeq
	colCnt := appendLenEncInt(nil, uint64(len(cols)))
	if err := writeMySQLPacket(w, seq, colCnt); err != nil {
		return err
	}
	seq++
	for _, col := range cols {
		var p []byte
		p = appendLenEncStr(p, "def")
		p = appendLenEncStr(p, "shop_prod")
		p = appendLenEncStr(p, "t")
		p = appendLenEncStr(p, "t")
		p = appendLenEncStr(p, col)
		p = appendLenEncStr(p, col)
		p = append(p, 0x0c)       // fixed fields length
		p = append(p, 33, 0x00)   // charset utf8mb3_general_ci / string safe
		p = append(p, 0xff, 0x00, 0x00, 0x00) // max len 255
		p = append(p, 0xfd)       // FIELD_TYPE_VAR_STRING
		p = append(p, 0x00, 0x00) // flags
		p = append(p, 0x00)       // decimals
		p = append(p, 0x00, 0x00) // filler
		if err := writeMySQLPacket(w, seq, p); err != nil {
			return err
		}
		seq++
	}
	// EOF after column definitions
	if err := writeMySQLPacket(w, seq, []byte{0xfe, 0x00, 0x00, 0x02, 0x00}); err != nil {
		return err
	}
	seq++
	for _, row := range rows {
		var p []byte
		for _, val := range row {
			p = appendLenEncStr(p, val)
		}
		if err := writeMySQLPacket(w, seq, p); err != nil {
			return err
		}
		seq++
	}
	// EOF after rows
	return writeMySQLPacket(w, seq, []byte{0xfe, 0x00, 0x00, 0x02, 0x00})
}

func buildMockHandshakeV10() []byte {
	var p []byte
	p = append(p, 0x0a)
	p = append(p, "8.4.0-MASTERBRAIN-Mock"...)
	p = append(p, 0x00)
	// connection id
	p = append(p, 0x01, 0x00, 0x00, 0x00)
	// auth-plugin-data-part-1 (8 bytes)
	p = append(p, 1, 2, 3, 4, 5, 6, 7, 8)
	// filler
	p = append(p, 0x00)
	// capability flags lower 2 bytes: 0xa20f (NO clientSSL, NO clientDeprecateEOF)
	p = append(p, 0x0f, 0xa2)
	// charset utf8mb4
	p = append(p, 45)
	// status flags SERVER_STATUS_AUTOCOMMIT
	p = append(p, 0x02, 0x00)
	// capability flags upper 2 bytes: 0x000b (multi-stmt, multi-results, plugin-auth)
	p = append(p, 0x0b, 0x00)
	// length of auth-plugin-data
	p = append(p, 21)
	// reserved 10 zero bytes
	p = append(p, make([]byte, 10)...)
	// auth-plugin-data-part-2 (12 bytes + NUL)
	p = append(p, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 0x00)
	// auth plugin name
	p = append(p, "mysql_native_password"...)
	p = append(p, 0x00)
	return p
}

var (
	reKillPID     = regexp.MustCompile(`(?i)^KILL\s+(?:QUERY\s+|CONNECTION\s+)?(\d+)`)
	reCreateTable = regexp.MustCompile("(?i)^CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(?:`?\\w+`?\\.)?`?(\\w+)`?")
)

func (s *mockMySQLWireServer) handleConn(conn net.Conn) {
	defer conn.Close()

	if err := writeMySQLPacket(conn, 0, buildMockHandshakeV10()); err != nil {
		return
	}
	_, hsResp, err := readMySQLPacket(conn)
	if err != nil {
		return
	}
	// Parse optional database name in HandshakeResponse41 (offset 32: user\0 + authLen + auth + db\0)
	if len(hsResp) > 33 {
		pos := 32
		for pos < len(hsResp) && hsResp[pos] != 0 {
			pos++
		}
		if pos < len(hsResp) {
			pos++ // skip NUL after user
			if pos < len(hsResp) {
				authLen := int(hsResp[pos])
				pos += 1 + authLen
				if pos < len(hsResp) {
					end := pos
					for end < len(hsResp) && hsResp[end] != 0 {
						end++
					}
					if end > pos {
						s.mu.Lock()
						s.lastHandshakeDB = string(hsResp[pos:end])
						s.mu.Unlock()
					}
				}
			}
		}
	}
	if err := writeMySQLOK(conn, 2, 0, 0); err != nil {
		return
	}

	for {
		pktSeq, payload, err := readMySQLPacket(conn)
		if err != nil || len(payload) == 0 {
			return
		}
		cmd := payload[0]
		respSeq := pktSeq + 1
		switch cmd {
		case 0x01: // COM_QUIT
			return
		case 0x02, 0x0e: // COM_INIT_DB, COM_PING
			if err := writeMySQLOK(conn, respSeq, 0, 0); err != nil {
				return
			}
		case 0x03: // COM_QUERY
			q := strings.TrimSpace(string(payload[1:]))
			s.mu.Lock()
			s.queries = append(s.queries, q)
			created := append([]string(nil), s.createdTables...)
			s.mu.Unlock()
			up := strings.ToUpper(q)

			switch {
			case strings.Contains(up, "SELECT VERSION()"):
				err = writeMySQLResultSet(conn, respSeq, []string{"VERSION()"}, [][]string{{"8.4.0-MASTERBRAIN-Mock"}})
			case strings.Contains(up, "SHOW DATABASES"):
				err = writeMySQLResultSet(conn, respSeq, []string{"Database"}, [][]string{
					{"shop_prod"},
					{"analytics_dw"},
					{"information_schema"},
				})
			case strings.Contains(up, "FROM INFORMATION_SCHEMA.TABLES") && strings.Contains(up, "COALESCE(ENGINE"):
				err = writeMySQLResultSet(conn, respSeq,
					[]string{"engine", "table_collation", "table_comment", "table_rows", "data_length", "index_length"},
					[][]string{{"InnoDB", "utf8mb4_0900_ai_ci", "核心订单表", "1280", "65536", "16384"}},
				)
			case strings.Contains(up, "FROM INFORMATION_SCHEMA.TABLES"):
				rows := [][]string{
					{"shop_prod", "orders", "BASE TABLE"},
					{"shop_prod", "order_items", "BASE TABLE"},
					{"shop_prod", "users", "BASE TABLE"},
					{"shop_prod", "v_active_orders", "VIEW"},
				}
				for _, ct := range created {
					rows = append(rows, []string{"shop_prod", ct, "BASE TABLE"})
				}
				err = writeMySQLResultSet(conn, respSeq, []string{"table_schema", "table_name", "table_type"}, rows)
			case strings.Contains(up, "FROM INFORMATION_SCHEMA.COLUMNS"):
				cols := []string{"column_name", "column_type", "is_nullable", "column_key", "column_default", "column_comment", "extra"}
				var rows [][]string
				switch {
				case strings.Contains(up, "ORDER_ITEMS"):
					rows = [][]string{
						{"id", "bigint", "NO", "PRI", "", "主键", "auto_increment"},
						{"order_id", "bigint", "NO", "MUL", "", "关联订单ID", ""},
						{"sku", "varchar(64)", "NO", "", "", "商品SKU", ""},
					}
				case strings.Contains(up, "USERS"):
					rows = [][]string{
						{"id", "bigint", "NO", "PRI", "", "用户ID", "auto_increment"},
						{"email", "varchar(128)", "NO", "UNI", "", "邮箱", ""},
					}
				default:
					rows = [][]string{
						{"id", "bigint", "NO", "PRI", "", "订单主键", "auto_increment"},
						{"user_id", "bigint", "NO", "MUL", "", "买家ID", ""},
						{"total_cents", "bigint", "NO", "", "0", "金额(分)", ""},
						{"payload_json", "json", "YES", "", "", "扩展JSON", ""},
					}
				}
				err = writeMySQLResultSet(conn, respSeq, cols, rows)
			case strings.Contains(up, "SHOW INDEX FROM"):
				err = writeMySQLResultSet(conn, respSeq,
					[]string{"Table", "Non_unique", "Key_name", "Seq_in_index", "Column_name", "Index_type"},
					[][]string{
						{"orders", "0", "PRIMARY", "1", "id", "BTREE"},
						{"orders", "1", "idx_orders_user", "1", "user_id", "BTREE"},
					},
				)
			case strings.Contains(up, "FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE"):
				var rows [][]string
				if strings.Contains(up, "'ORDERS'") {
					rows = [][]string{{"fk_orders_user", "user_id", "users", "id"}}
				}
				err = writeMySQLResultSet(conn, respSeq,
					[]string{"constraint_name", "column_name", "referenced_table_name", "referenced_column_name"},
					rows,
				)
			case strings.Contains(up, "FROM INFORMATION_SCHEMA.VIEWS"):
				err = writeMySQLResultSet(conn, respSeq, []string{"table_name"}, [][]string{{"v_active_orders"}})
			case strings.Contains(up, "FROM INFORMATION_SCHEMA.ROUTINES"):
				err = writeMySQLResultSet(conn, respSeq, []string{"routine_name"}, [][]string{{"sp_settle_daily_orders"}})
			case strings.Contains(up, "FROM INFORMATION_SCHEMA.TRIGGERS"):
				err = writeMySQLResultSet(conn, respSeq, []string{"trigger_name"}, [][]string{{"trg_orders_audit"}})
			case strings.Contains(up, "SHOW CREATE TABLE"):
				ddl := "CREATE TABLE `orders` (\n  `id` bigint NOT NULL AUTO_INCREMENT,\n  `user_id` bigint NOT NULL,\n  `total_cents` bigint NOT NULL DEFAULT '0',\n  `payload_json` json DEFAULT NULL,\n  PRIMARY KEY (`id`)\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4"
				err = writeMySQLResultSet(conn, respSeq, []string{"Table", "Create Table"}, [][]string{{"orders", ddl}})
			case strings.Contains(up, "SHOW FULL PROCESSLIST"):
				err = writeMySQLResultSet(conn, respSeq,
					[]string{"Id", "User", "Host", "db", "Command", "Time", "State", "Info"},
					[][]string{
						{"42", "app_rw", "10.0.1.9:51422", "shop_prod", "Query", "18", "Sending data", "SELECT * FROM orders"},
						{"77", "bi_ro", "10.0.1.12:60110", "analytics_dw", "Sleep", "2", "", ""},
					},
				)
			case strings.Contains(up, "SHOW VARIABLES"):
				err = writeMySQLResultSet(conn, respSeq,
					[]string{"Variable_name", "Value"},
					[][]string{
						{"innodb_buffer_pool_size", "1073741824"},
						{"max_connections", "500"},
						{"character_set_server", "utf8mb4"},
						{"time_zone", "Asia/Shanghai"},
					},
				)
			case strings.Contains(up, "SHOW GLOBAL STATUS"):
				err = writeMySQLResultSet(conn, respSeq,
					[]string{"Variable_name", "Value"},
					[][]string{
						{"Threads_connected", "12"},
						{"Threads_running", "2"},
						{"Slow_queries", "3"},
						{"Uptime", "86400"},
						{"Queries", "95420"},
					},
				)
			case strings.HasPrefix(up, "EXPLAIN "):
				err = writeMySQLResultSet(conn, respSeq,
					[]string{"id", "select_type", "table", "type", "possible_keys", "key", "rows", "filtered", "Extra"},
					[][]string{{"1", "SIMPLE", "orders", "ALL", "", "", "1280", "10.00", "Using where; Using filesort"}},
				)
			case strings.HasPrefix(up, "KILL "):
				if m := reKillPID.FindStringSubmatch(q); len(m) == 2 {
					if pid, perr := strconv.ParseInt(m[1], 10, 64); perr == nil {
						s.mu.Lock()
						s.killedPIDs = append(s.killedPIDs, pid)
						s.mu.Unlock()
					}
				}
				err = writeMySQLOK(conn, respSeq, 1, 0)
			case strings.HasPrefix(up, "CREATE TABLE"):
				if m := reCreateTable.FindStringSubmatch(q); len(m) == 2 {
					s.mu.Lock()
					s.createdTables = append(s.createdTables, m[1])
					s.mu.Unlock()
				}
				err = writeMySQLOK(conn, respSeq, 0, 0)
			case strings.HasPrefix(up, "SELECT "):
				err = writeMySQLResultSet(conn, respSeq,
					[]string{"id", "user_id", "total_cents", "payload_json"},
					[][]string{
						{"1001", "7", "19900", `{"channel":"app","vip":true}`},
						{"1002", "8", "8800", `{"channel":"web","vip":false}`},
					},
				)
			default:
				err = writeMySQLOK(conn, respSeq, 1, 1)
			}
			if err != nil {
				return
			}
		default:
			if err := writeMySQLOK(conn, respSeq, 0, 0); err != nil {
				return
			}
		}
	}
}
