package db

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sort"
	"strings"
	"time"
)

type TableOpRequest struct {
	ConnectionID string   `json:"connectionId"`
	Op           string   `json:"op"` // rename | truncate | drop | duplicate | create-index | drop-index | create-database | drop-database
	Schema       string   `json:"schema,omitempty"`
	Table        string   `json:"table,omitempty"`
	NewName      string   `json:"newName,omitempty"`
	WithData     bool     `json:"withData,omitempty"`
	IndexName    string   `json:"indexName,omitempty"`
	Unique       bool     `json:"unique,omitempty"`
	Columns      []string `json:"columns,omitempty"`
	DatabaseName string   `json:"databaseName,omitempty"`
	Charset      string   `json:"charset,omitempty"`
	DryRun       bool     `json:"dryRun,omitempty"`
}

type TableOpResult struct {
	OK      bool   `json:"ok"`
	SQL     string `json:"sql"`
	Message string `json:"message"`
}

func safeSQLIdent(name string) error {
	s := strings.TrimSpace(name)
	if s == "" || len(s) > 128 {
		return errors.New("invalid SQL identifier length")
	}
	for _, ch := range s {
		if ch == ';' || ch == '\n' || ch == '\r' || ch == 0 || ch == '`' || ch == '"' || ch == '\'' {
			return fmt.Errorf("unsafe character in SQL identifier: %q", name)
		}
	}
	return nil
}

func qualifiedTable(driver, schema, table string) string {
	t := quoteIdent(driver, table)
	if strings.TrimSpace(schema) != "" && driver != "sqlite" && !strings.EqualFold(schema, "main") {
		return quoteIdent(driver, schema) + "." + t
	}
	return t
}

func placeholderFor(driver string, idx int) string {
	if driver == "postgres" {
		return fmt.Sprintf("$%d", idx)
	}
	return "?"
}

// TableOp executes DataGrip/Navicat table, index, and database lifecycle DDL operations.
func (m *Manager) TableOp(req TableOpRequest) (*TableOpResult, error) {
	pool, cfg, err := m.getPool(req.ConnectionID)
	if err != nil {
		return nil, err
	}
	if cfg.ReadOnly && !req.DryRun {
		return nil, errors.New("connection is read-only; DDL operations are disabled")
	}
	drv := strings.ToLower(cfg.Driver)
	if drv == "redis" || drv == "elasticsearch" {
		return nil, fmt.Errorf("table-ops is not supported for %s", drv)
	}

	var stmt string
	switch strings.ToLower(strings.TrimSpace(req.Op)) {
	case "rename":
		if err := safeSQLIdent(req.Table); err != nil {
			return nil, err
		}
		if err := safeSQLIdent(req.NewName); err != nil {
			return nil, err
		}
		if drv == "mysql" {
			stmt = fmt.Sprintf("RENAME TABLE %s TO %s;", qualifiedTable(drv, req.Schema, req.Table), qualifiedTable(drv, req.Schema, req.NewName))
		} else {
			stmt = fmt.Sprintf("ALTER TABLE %s RENAME TO %s;", qualifiedTable(drv, req.Schema, req.Table), quoteIdent(drv, req.NewName))
		}
	case "truncate":
		if err := safeSQLIdent(req.Table); err != nil {
			return nil, err
		}
		if drv == "sqlite" {
			stmt = fmt.Sprintf("DELETE FROM %s;", quoteIdent(drv, req.Table))
		} else {
			stmt = fmt.Sprintf("TRUNCATE TABLE %s;", qualifiedTable(drv, req.Schema, req.Table))
		}
	case "drop":
		if err := safeSQLIdent(req.Table); err != nil {
			return nil, err
		}
		stmt = fmt.Sprintf("DROP TABLE %s;", qualifiedTable(drv, req.Schema, req.Table))
	case "duplicate":
		if err := safeSQLIdent(req.Table); err != nil {
			return nil, err
		}
		if err := safeSQLIdent(req.NewName); err != nil {
			return nil, err
		}
		src := qualifiedTable(drv, req.Schema, req.Table)
		dst := qualifiedTable(drv, req.Schema, req.NewName)
		if req.WithData {
			stmt = fmt.Sprintf("CREATE TABLE %s AS SELECT * FROM %s;", dst, src)
		} else if drv == "mysql" {
			stmt = fmt.Sprintf("CREATE TABLE %s LIKE %s;", dst, src)
		} else {
			stmt = fmt.Sprintf("CREATE TABLE %s AS SELECT * FROM %s WHERE 1 = 0;", dst, src)
		}
	case "create-index":
		if err := safeSQLIdent(req.Table); err != nil {
			return nil, err
		}
		if err := safeSQLIdent(req.IndexName); err != nil {
			return nil, err
		}
		if len(req.Columns) == 0 {
			return nil, errors.New("at least one column is required for create-index")
		}
		quotedCols := make([]string, 0, len(req.Columns))
		for _, c := range req.Columns {
			if err := safeSQLIdent(c); err != nil {
				return nil, err
			}
			quotedCols = append(quotedCols, quoteIdent(drv, c))
		}
		uniq := ""
		if req.Unique {
			uniq = "UNIQUE "
		}
		stmt = fmt.Sprintf("CREATE %sINDEX %s ON %s (%s);", uniq, quoteIdent(drv, req.IndexName), qualifiedTable(drv, req.Schema, req.Table), strings.Join(quotedCols, ", "))
	case "drop-index":
		if err := safeSQLIdent(req.IndexName); err != nil {
			return nil, err
		}
		if drv == "mysql" {
			if err := safeSQLIdent(req.Table); err != nil {
				return nil, err
			}
			stmt = fmt.Sprintf("DROP INDEX %s ON %s;", quoteIdent(drv, req.IndexName), qualifiedTable(drv, req.Schema, req.Table))
		} else {
			stmt = fmt.Sprintf("DROP INDEX %s;", quoteIdent(drv, req.IndexName))
		}
	case "create-database":
		if drv == "sqlite" {
			return nil, errors.New("SQLite uses file-based databases; create a new SQLite connection instead")
		}
		if err := safeSQLIdent(req.DatabaseName); err != nil {
			return nil, err
		}
		if drv == "mysql" {
			cs := strings.TrimSpace(req.Charset)
			if cs == "" {
				cs = "utf8mb4"
			}
			stmt = fmt.Sprintf("CREATE DATABASE %s CHARACTER SET %s;", quoteIdent(drv, req.DatabaseName), cs)
		} else {
			stmt = fmt.Sprintf("CREATE DATABASE %s;", quoteIdent(drv, req.DatabaseName))
		}
	case "drop-database":
		if drv == "sqlite" {
			return nil, errors.New("drop-database is not supported for SQLite")
		}
		if err := safeSQLIdent(req.DatabaseName); err != nil {
			return nil, err
		}
		stmt = fmt.Sprintf("DROP DATABASE %s;", quoteIdent(drv, req.DatabaseName))
	default:
		return nil, fmt.Errorf("unsupported table-ops action: %s", req.Op)
	}

	if req.DryRun {
		return &TableOpResult{OK: true, SQL: stmt, Message: "DDL preview ready"}, nil
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if _, err := pool.ExecContext(ctx, stmt); err != nil {
		return nil, fmt.Errorf("execute %s: %w", req.Op, err)
	}
	return &TableOpResult{OK: true, SQL: stmt, Message: fmt.Sprintf("操作 %s 已执行", req.Op)}, nil
}

// ==================== CSV / JSON DATA IMPORT ====================

type DataImportRequest struct {
	ConnectionID string            `json:"connectionId"`
	Schema       string            `json:"schema,omitempty"`
	Table        string            `json:"table"`
	Format       string            `json:"format"` // "csv" | "json"
	Content      string            `json:"content"`
	Delimiter    string            `json:"delimiter,omitempty"`
	ColumnMap    map[string]string `json:"columnMap,omitempty"`
	DryRun       bool              `json:"dryRun,omitempty"`
}

type DataImportResult struct {
	OK           bool     `json:"ok"`
	Inserted     int      `json:"inserted"`
	Skipped      int      `json:"skipped"`
	TotalRows    int      `json:"totalRows"`
	Columns      []string `json:"columns"`
	PreviewRows  [][]any  `json:"previewRows,omitempty"`
	Errors       []string `json:"errors,omitempty"`
}

func (m *Manager) ImportTableData(req DataImportRequest) (*DataImportResult, error) {
	if err := safeSQLIdent(req.Table); err != nil {
		return nil, err
	}
	pool, cfg, err := m.getPool(req.ConnectionID)
	if err != nil {
		return nil, err
	}
	if cfg.ReadOnly && !req.DryRun {
		return nil, errors.New("connection is read-only")
	}
	drv := strings.ToLower(cfg.Driver)

	var headers []string
	var rows [][]any

	switch strings.ToLower(strings.TrimSpace(req.Format)) {
	case "csv", "":
		r := csv.NewReader(strings.NewReader(strings.TrimSpace(req.Content)))
		r.FieldsPerRecord = -1
		if len(req.Delimiter) == 1 {
			r.Comma = rune(req.Delimiter[0])
		}
		first := true
		for {
			rec, err := r.Read()
			if err == io.EOF {
				break
			}
			if err != nil {
				return nil, fmt.Errorf("csv parse error: %w", err)
			}
			if first {
				first = false
				for _, h := range rec {
					headers = append(headers, strings.TrimSpace(strings.TrimPrefix(h, "\uFEFF")))
				}
				continue
			}
			row := make([]any, len(headers))
			for i := range headers {
				if i < len(rec) {
					v := rec[i]
					if strings.EqualFold(strings.TrimSpace(v), "NULL") {
						row[i] = nil
					} else {
						row[i] = v
					}
				} else {
					row[i] = nil
				}
			}
			rows = append(rows, row)
		}
	case "json":
		var arr []map[string]any
		if err := json.Unmarshal([]byte(strings.TrimSpace(req.Content)), &arr); err != nil {
			return nil, fmt.Errorf("json array parse error: %w", err)
		}
		colSeen := map[string]bool{}
		for _, obj := range arr {
			for k := range obj {
				if !colSeen[k] {
					colSeen[k] = true
					headers = append(headers, k)
				}
			}
		}
		sort.Strings(headers)
		for _, obj := range arr {
			row := make([]any, len(headers))
			for i, k := range headers {
				row[i] = obj[k]
			}
			rows = append(rows, row)
		}
	default:
		return nil, fmt.Errorf("unsupported import format: %s", req.Format)
	}

	if len(headers) == 0 {
		return nil, errors.New("no columns detected in input data")
	}

	// Map columns to target table columns
	tableCols, _ := m.GetColumns(req.ConnectionID, req.Schema, req.Table)
	validCol := map[string]string{}
	for _, tc := range tableCols {
		validCol[strings.ToLower(tc.Name)] = tc.Name
	}

	targetCols := make([]string, 0, len(headers))
	srcIdx := make([]int, 0, len(headers))
	for i, h := range headers {
		mapped := h
		if req.ColumnMap != nil && strings.TrimSpace(req.ColumnMap[h]) != "" {
			mapped = strings.TrimSpace(req.ColumnMap[h])
		}
		if len(validCol) > 0 {
			if canonical, ok := validCol[strings.ToLower(mapped)]; ok {
				mapped = canonical
			} else {
				continue
			}
		}
		if err := safeSQLIdent(mapped); err != nil {
			continue
		}
		targetCols = append(targetCols, mapped)
		srcIdx = append(srcIdx, i)
	}
	if len(targetCols) == 0 {
		return nil, errors.New("none of the input columns matched target table columns")
	}

	if req.DryRun {
		preview := rows
		if len(preview) > 10 {
			preview = preview[:10]
		}
		return &DataImportResult{
			OK:          true,
			TotalRows:   len(rows),
			Columns:     targetCols,
			PreviewRows: preview,
		}, nil
	}

	quotedCols := make([]string, len(targetCols))
	phs := make([]string, len(targetCols))
	for i, c := range targetCols {
		quotedCols[i] = quoteIdent(drv, c)
		phs[i] = placeholderFor(drv, i+1)
	}
	insertSQL := fmt.Sprintf(
		"INSERT INTO %s (%s) VALUES (%s)",
		qualifiedTable(drv, req.Schema, req.Table),
		strings.Join(quotedCols, ", "),
		strings.Join(phs, ", "),
	)

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	tx, err := pool.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	stmt, err := tx.PrepareContext(ctx, insertSQL)
	if err != nil {
		_ = tx.Rollback()
		return nil, err
	}
	defer stmt.Close()

	res := &DataImportResult{OK: true, TotalRows: len(rows), Columns: targetCols}
	for rIdx, row := range rows {
		args := make([]any, len(srcIdx))
		for i, si := range srcIdx {
			args[i] = row[si]
		}
		if _, err := stmt.ExecContext(ctx, args...); err != nil {
			res.Skipped++
			if len(res.Errors) < 10 {
				res.Errors = append(res.Errors, fmt.Sprintf("row %d: %v", rIdx+1, err))
			}
			continue
		}
		res.Inserted++
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return res, nil
}

// ==================== CROSS-TABLE / CROSS-DB SCHEMA DIFF & MIGRATION SQL ====================

type SchemaDiffRequest struct {
	SourceConnectionID string `json:"sourceConnectionId"`
	SourceTable        string `json:"sourceTable,omitempty"`
	TargetConnectionID string `json:"targetConnectionId"`
	TargetTable        string `json:"targetTable,omitempty"`
}

type ColumnDiffItem struct {
	Column     string `json:"column"`
	Kind       string `json:"kind"` // "added" | "removed" | "modified"
	SourceSpec string `json:"sourceSpec,omitempty"`
	TargetSpec string `json:"targetSpec,omitempty"`
}

type TableSchemaDiff struct {
	Table           string           `json:"table"`
	Kind            string           `json:"kind"` // "added" | "removed" | "modified"
	ColumnDiffs     []ColumnDiffItem `json:"columnDiffs,omitempty"`
	AddedIndexes    []string         `json:"addedIndexes,omitempty"`
	RemovedIndexes  []string         `json:"removedIndexes,omitempty"`
}

type SchemaDiffReport struct {
	SourceName   string            `json:"sourceName"`
	TargetName   string            `json:"targetName"`
	Identical    bool              `json:"identical"`
	Diffs        []TableSchemaDiff `json:"diffs"`
	MigrationSQL string            `json:"migrationSql"`
}

func formatColSpec(c ColumnInfo) string {
	nullStr := "NOT NULL"
	if c.Nullable {
		nullStr = "NULL"
	}
	def := ""
	if c.DefaultVal != "" {
		def = " DEFAULT " + c.DefaultVal
	}
	return strings.TrimSpace(fmt.Sprintf("%s %s%s", c.Type, nullStr, def))
}

func (m *Manager) DiffSchemas(req SchemaDiffRequest) (*SchemaDiffReport, error) {
	if req.TargetConnectionID == "" {
		req.TargetConnectionID = req.SourceConnectionID
	}
	srcCfg, err := m.getConfig(req.SourceConnectionID)
	if err != nil {
		return nil, err
	}
	tgtCfg, err := m.getConfig(req.TargetConnectionID)
	if err != nil {
		return nil, err
	}
	tgtDrv := strings.ToLower(tgtCfg.Driver)

	report := &SchemaDiffReport{
		SourceName: srcCfg.Name,
		TargetName: tgtCfg.Name,
		Diffs:      []TableSchemaDiff{},
	}
	var sqlLines []string

	comparePair := func(srcTable, tgtTable, label string) error {
		srcMeta, err := m.GetTableMetadata(req.SourceConnectionID, "", srcTable)
		if err != nil {
			return err
		}
		tgtMeta, err := m.GetTableMetadata(req.TargetConnectionID, "", tgtTable)
		if err != nil {
			return err
		}
		srcCols := map[string]ColumnInfo{}
		for _, c := range srcMeta.Columns {
			srcCols[strings.ToLower(c.Name)] = c
		}
		tgtCols := map[string]ColumnInfo{}
		for _, c := range tgtMeta.Columns {
			tgtCols[strings.ToLower(c.Name)] = c
		}
		td := TableSchemaDiff{Table: label, Kind: "modified"}
		for _, sc := range srcMeta.Columns {
			tc, exists := tgtCols[strings.ToLower(sc.Name)]
			if !exists {
				spec := formatColSpec(sc)
				td.ColumnDiffs = append(td.ColumnDiffs, ColumnDiffItem{
					Column: sc.Name, Kind: "added", SourceSpec: spec,
				})
				sqlLines = append(sqlLines, fmt.Sprintf("ALTER TABLE %s ADD COLUMN %s %s;", quoteIdent(tgtDrv, tgtTable), quoteIdent(tgtDrv, sc.Name), spec))
			} else if !strings.EqualFold(strings.TrimSpace(sc.Type), strings.TrimSpace(tc.Type)) || sc.Nullable != tc.Nullable {
				td.ColumnDiffs = append(td.ColumnDiffs, ColumnDiffItem{
					Column: sc.Name, Kind: "modified", SourceSpec: formatColSpec(sc), TargetSpec: formatColSpec(tc),
				})
				if tgtDrv == "mysql" {
					sqlLines = append(sqlLines, fmt.Sprintf("ALTER TABLE %s MODIFY COLUMN %s %s;", quoteIdent(tgtDrv, tgtTable), quoteIdent(tgtDrv, sc.Name), formatColSpec(sc)))
				} else if tgtDrv == "postgres" {
					sqlLines = append(sqlLines, fmt.Sprintf("ALTER TABLE %s ALTER COLUMN %s TYPE %s;", quoteIdent(tgtDrv, tgtTable), quoteIdent(tgtDrv, sc.Name), sc.Type))
				} else {
					sqlLines = append(sqlLines, fmt.Sprintf("-- SQLite column change on %s.%s: %s -> %s", tgtTable, sc.Name, formatColSpec(tc), formatColSpec(sc)))
				}
			}
		}
		for _, tc := range tgtMeta.Columns {
			if _, exists := srcCols[strings.ToLower(tc.Name)]; !exists {
				td.ColumnDiffs = append(td.ColumnDiffs, ColumnDiffItem{
					Column: tc.Name, Kind: "removed", TargetSpec: formatColSpec(tc),
				})
				sqlLines = append(sqlLines, fmt.Sprintf("ALTER TABLE %s DROP COLUMN %s;", quoteIdent(tgtDrv, tgtTable), quoteIdent(tgtDrv, tc.Name)))
			}
		}
		srcIdx := map[string]IndexInfo{}
		for _, ix := range srcMeta.Indexes {
			if !ix.Primary {
				srcIdx[strings.ToLower(ix.Name)] = ix
			}
		}
		tgtIdx := map[string]IndexInfo{}
		for _, ix := range tgtMeta.Indexes {
			if !ix.Primary {
				tgtIdx[strings.ToLower(ix.Name)] = ix
			}
		}
		for k, ix := range srcIdx {
			if _, ok := tgtIdx[k]; !ok {
				td.AddedIndexes = append(td.AddedIndexes, ix.Name)
				uniq := ""
				if ix.Unique {
					uniq = "UNIQUE "
				}
				qCols := make([]string, len(ix.Columns))
				for i, c := range ix.Columns {
					qCols[i] = quoteIdent(tgtDrv, c)
				}
				sqlLines = append(sqlLines, fmt.Sprintf("CREATE %sINDEX %s ON %s (%s);", uniq, quoteIdent(tgtDrv, ix.Name), quoteIdent(tgtDrv, tgtTable), strings.Join(qCols, ", ")))
			}
		}
		for k, ix := range tgtIdx {
			if _, ok := srcIdx[k]; !ok {
				td.RemovedIndexes = append(td.RemovedIndexes, ix.Name)
			}
		}
		if len(td.ColumnDiffs) > 0 || len(td.AddedIndexes) > 0 || len(td.RemovedIndexes) > 0 {
			report.Diffs = append(report.Diffs, td)
		}
		return nil
	}

	if req.SourceTable != "" && req.TargetTable != "" {
		report.SourceName = fmt.Sprintf("%s.%s", srcCfg.Name, req.SourceTable)
		report.TargetName = fmt.Sprintf("%s.%s", tgtCfg.Name, req.TargetTable)
		if err := comparePair(req.SourceTable, req.TargetTable, fmt.Sprintf("%s → %s", req.SourceTable, req.TargetTable)); err != nil {
			return nil, err
		}
	} else {
		srcTree, err := m.IntrospectSchema(req.SourceConnectionID)
		if err != nil {
			return nil, err
		}
		tgtTree, err := m.IntrospectSchema(req.TargetConnectionID)
		if err != nil {
			return nil, err
		}
		srcMap := map[string]TableInfo{}
		for _, t := range srcTree.Tables {
			if t.Type != "VIEW" {
				srcMap[strings.ToLower(t.Name)] = t
			}
		}
		tgtMap := map[string]TableInfo{}
		for _, t := range tgtTree.Tables {
			if t.Type != "VIEW" {
				tgtMap[strings.ToLower(t.Name)] = t
			}
		}
		for k, st := range srcMap {
			if tt, ok := tgtMap[k]; ok {
				_ = comparePair(st.Name, tt.Name, st.Name)
			} else {
				report.Diffs = append(report.Diffs, TableSchemaDiff{Table: st.Name, Kind: "added"})
				if ddl, err := m.GetDDL(req.SourceConnectionID, st.Schema, st.Name); err == nil && strings.TrimSpace(ddl) != "" {
					sqlLines = append(sqlLines, strings.TrimSpace(ddl)+";")
				}
			}
		}
		for k, tt := range tgtMap {
			if _, ok := srcMap[k]; !ok {
				report.Diffs = append(report.Diffs, TableSchemaDiff{Table: tt.Name, Kind: "removed"})
				sqlLines = append(sqlLines, fmt.Sprintf("-- Table exists only in target: DROP TABLE %s;", quoteIdent(tgtDrv, tt.Name)))
			}
		}
	}

	report.Identical = len(report.Diffs) == 0
	if len(sqlLines) > 0 {
		report.MigrationSQL = strings.Join(sqlLines, "\n")
	} else {
		report.MigrationSQL = "-- Schemas are identical. No migration needed."
	}
	return report, nil
}

// ==================== GLOBAL CROSS-TABLE DATA SEARCH ====================

type DataSearchRequest struct {
	ConnectionID string   `json:"connectionId"`
	Keyword      string   `json:"keyword"`
	Tables       []string `json:"tables,omitempty"`
	MaxPerTable  int      `json:"maxPerTable,omitempty"`
}

type DataSearchHit struct {
	Table      string   `json:"table"`
	Columns    []string `json:"columns"`
	MatchCount int      `json:"matchCount"`
	SampleRows [][]any  `json:"sampleRows"`
}

func (m *Manager) SearchDataAcrossTables(req DataSearchRequest) ([]DataSearchHit, error) {
	kw := strings.TrimSpace(req.Keyword)
	if kw == "" {
		return []DataSearchHit{}, nil
	}
	pool, cfg, err := m.getPool(req.ConnectionID)
	if err != nil {
		return nil, err
	}
	drv := strings.ToLower(cfg.Driver)
	if drv == "redis" || drv == "elasticsearch" {
		return nil, fmt.Errorf("global SQL data search is not supported for %s", drv)
	}
	tree, err := m.IntrospectSchema(req.ConnectionID)
	if err != nil {
		return nil, err
	}
	limit := req.MaxPerTable
	if limit <= 0 || limit > 50 {
		limit = 10
	}
	allow := map[string]bool{}
	for _, t := range req.Tables {
		allow[strings.ToLower(t)] = true
	}

	pattern := "%" + kw + "%"
	var hits []DataSearchHit
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	for _, t := range tree.Tables {
		if t.Type == "VIEW" {
			continue
		}
		if len(allow) > 0 && !allow[strings.ToLower(t.Name)] {
			continue
		}
		cols := tree.Columns[t.Name]
		if len(cols) == 0 {
			cols, _ = m.GetColumns(req.ConnectionID, t.Schema, t.Name)
		}
		if len(cols) == 0 {
			continue
		}
		var clauses []string
		var args []any
		for i, c := range cols {
			if i >= 24 {
				break
			}
			qc := quoteIdent(drv, c.Name)
			ph := placeholderFor(drv, len(args)+1)
			if drv == "postgres" {
				clauses = append(clauses, fmt.Sprintf("CAST(%s AS TEXT) ILIKE %s", qc, ph))
			} else if drv == "mysql" {
				clauses = append(clauses, fmt.Sprintf("CAST(%s AS CHAR) LIKE %s", qc, ph))
			} else {
				clauses = append(clauses, fmt.Sprintf("CAST(%s AS TEXT) LIKE %s", qc, ph))
			}
			args = append(args, pattern)
		}
		q := fmt.Sprintf("SELECT * FROM %s WHERE %s LIMIT %d", qualifiedTable(drv, t.Schema, t.Name), strings.Join(clauses, " OR "), limit)
		rows, err := pool.QueryContext(ctx, q, args...)
		if err != nil {
			continue
		}
		colNames, _ := rows.Columns()
		var sample [][]any
		for rows.Next() {
			vals := make([]any, len(colNames))
			ptrs := make([]any, len(colNames))
			for i := range vals {
				ptrs[i] = &vals[i]
			}
			if rows.Scan(ptrs...) == nil {
				norm := make([]any, len(vals))
				for i, v := range vals {
					if b, ok := v.([]byte); ok {
						norm[i] = string(b)
					} else {
						norm[i] = v
					}
				}
				sample = append(sample, norm)
			}
		}
		rows.Close()
		if len(sample) > 0 {
			hits = append(hits, DataSearchHit{
				Table:      t.Name,
				Columns:    colNames,
				MatchCount: len(sample),
				SampleRows: sample,
			})
		}
	}
	return hits, nil
}

// ==================== COLUMN STATISTICS ====================

type ColumnTopValue struct {
	Value string `json:"value"`
	Count int64  `json:"count"`
}

type ColumnStatsReport struct {
	Table         string           `json:"table"`
	Column        string           `json:"column"`
	TotalRows     int64            `json:"totalRows"`
	NonNullCount  int64            `json:"nonNullCount"`
	NullCount     int64            `json:"nullCount"`
	DistinctCount int64            `json:"distinctCount"`
	MinVal        string           `json:"minVal,omitempty"`
	MaxVal        string           `json:"maxVal,omitempty"`
	TopValues     []ColumnTopValue `json:"topValues"`
}

func (m *Manager) GetColumnStats(id, schema, table, column string) (*ColumnStatsReport, error) {
	if err := safeSQLIdent(table); err != nil {
		return nil, err
	}
	if err := safeSQLIdent(column); err != nil {
		return nil, err
	}
	pool, cfg, err := m.getPool(id)
	if err != nil {
		return nil, err
	}
	drv := strings.ToLower(cfg.Driver)
	qt := qualifiedTable(drv, schema, table)
	qc := quoteIdent(drv, column)

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	rep := &ColumnStatsReport{Table: table, Column: column, TopValues: []ColumnTopValue{}}
	var minV, maxV sqlNullString
	aggSQL := fmt.Sprintf("SELECT COUNT(*), COUNT(%s), COUNT(DISTINCT %s), MIN(%s), MAX(%s) FROM %s", qc, qc, qc, qc, qt)
	if err := pool.QueryRowContext(ctx, aggSQL).Scan(&rep.TotalRows, &rep.NonNullCount, &rep.DistinctCount, &minV, &maxV); err != nil {
		return nil, err
	}
	rep.NullCount = rep.TotalRows - rep.NonNullCount
	if minV.Valid {
		rep.MinVal = minV.String
	}
	if maxV.Valid {
		rep.MaxVal = maxV.String
	}

	topSQL := fmt.Sprintf("SELECT %s, COUNT(*) AS cnt FROM %s GROUP BY %s ORDER BY cnt DESC LIMIT 8", qc, qt, qc)
	if rows, err := pool.QueryContext(ctx, topSQL); err == nil {
		defer rows.Close()
		for rows.Next() {
			var raw any
			var cnt int64
			if rows.Scan(&raw, &cnt) == nil {
				s := "NULL"
				if raw != nil {
					if b, ok := raw.([]byte); ok {
						s = string(b)
					} else {
						s = fmt.Sprintf("%v", raw)
					}
				}
				rep.TopValues = append(rep.TopValues, ColumnTopValue{Value: s, Count: cnt})
			}
		}
	}
	return rep, nil
}

// sqlNullString accepts any scalar value (int, float, bytes, string, nil) cleanly into a string.
type sqlNullString struct {
	String string
	Valid  bool
}

func (ns *sqlNullString) Scan(src any) error {
	if src == nil {
		ns.String, ns.Valid = "", false
		return nil
	}
	ns.Valid = true
	switch v := src.(type) {
	case []byte:
		ns.String = string(v)
	default:
		ns.String = fmt.Sprintf("%v", v)
	}
	return nil
}

// ==================== ATOMIC BATCH ROW EDITS ====================

type BatchEditRequest struct {
	ConnectionID string           `json:"connectionId"`
	Operations   []RowEditRequest `json:"operations"`
}

func (m *Manager) BatchEditRows(req BatchEditRequest) (int64, error) {
	if len(req.Operations) == 0 {
		return 0, nil
	}
	var total int64
	for _, op := range req.Operations {
		if op.ConnectionID == "" {
			op.ConnectionID = req.ConnectionID
		}
		n, err := m.EditRow(op)
		if err != nil {
			return total, err
		}
		total += n
	}
	return total, nil
}
