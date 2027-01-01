package workspace

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"jetlite-core/internal/sysproc"
)

// ==================== LOCAL HISTORY (INTELLIJ SIGNATURE FEATURE) ====================

type HistoryEntry struct {
	ID        string    `json:"id"`
	Path      string    `json:"path"`
	Timestamp time.Time `json:"timestamp"`
	Size      int       `json:"size"`
	Hash      string    `json:"hash"`
	Label     string    `json:"label,omitempty"`
}

type HistoryManager struct {
	mu  sync.Mutex
	dir string
}

func NewHistoryManager(configDir string) *HistoryManager {
	d := filepath.Join(configDir, "history")
	_ = os.MkdirAll(d, 0755)
	return &HistoryManager{dir: d}
}

func pathKey(absPath string) string {
	h := sha256.Sum256([]byte(absPath))
	return hex.EncodeToString(h[:12])
}

func (hm *HistoryManager) indexFile(absPath string) string {
	return filepath.Join(hm.dir, pathKey(absPath), "index.json")
}

func (hm *HistoryManager) loadIndex(absPath string) []HistoryEntry {
	var list []HistoryEntry
	if b, err := os.ReadFile(hm.indexFile(absPath)); err == nil {
		_ = json.Unmarshal(b, &list)
	}
	return list
}

func (hm *HistoryManager) saveIndex(absPath string, list []HistoryEntry) {
	dir := filepath.Join(hm.dir, pathKey(absPath))
	_ = os.MkdirAll(dir, 0755)
	if b, err := json.MarshalIndent(list, "", "  "); err == nil {
		_ = os.WriteFile(hm.indexFile(absPath), b, 0644)
	}
}

func (hm *HistoryManager) RecordSnapshot(absPath string, content []byte, label string) (*HistoryEntry, error) {
	if len(content) > 5*1024*1024 {
		return nil, nil // skip huge files
	}
	hm.mu.Lock()
	defer hm.mu.Unlock()

	sum := sha256.Sum256(content)
	hash := hex.EncodeToString(sum[:12])
	list := hm.loadIndex(absPath)

	// Deduplicate against most recent snapshot if no explicit label
	if label == "" && len(list) > 0 && list[0].Hash == hash {
		return &list[0], nil
	}

	id := fmt.Sprintf("%d-%s", time.Now().UnixNano(), hash[:8])
	dir := filepath.Join(hm.dir, pathKey(absPath))
	_ = os.MkdirAll(dir, 0755)

	var gzBuf bytes.Buffer
	gw := gzip.NewWriter(&gzBuf)
	_, _ = gw.Write(content)
	_ = gw.Close()
	if err := os.WriteFile(filepath.Join(dir, id+".gz"), gzBuf.Bytes(), 0644); err != nil {
		return nil, err
	}

	entry := HistoryEntry{
		ID:        id,
		Path:      absPath,
		Timestamp: time.Now(),
		Size:      len(content),
		Hash:      hash,
		Label:     label,
	}
	list = append([]HistoryEntry{entry}, list...)
	// Retain latest 50 snapshots per file to keep disk footprint tiny
	if len(list) > 50 {
		for _, old := range list[50:] {
			_ = os.Remove(filepath.Join(dir, old.ID+".gz"))
		}
		list = list[:50]
	}
	hm.saveIndex(absPath, list)
	return &entry, nil
}

func (hm *HistoryManager) List(absPath string) []HistoryEntry {
	hm.mu.Lock()
	defer hm.mu.Unlock()
	list := hm.loadIndex(absPath)
	if list == nil {
		return []HistoryEntry{}
	}
	return list
}

func (hm *HistoryManager) ReadSnapshot(absPath, id string) (string, error) {
	hm.mu.Lock()
	defer hm.mu.Unlock()
	raw, err := os.ReadFile(filepath.Join(hm.dir, pathKey(absPath), id+".gz"))
	if err != nil {
		return "", err
	}
	gr, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		return "", err
	}
	defer gr.Close()
	data, err := io.ReadAll(gr)
	if err != nil {
		return "", err
	}
	return string(data), nil
}

func (hm *HistoryManager) PutLabel(absPath, id, label string) ([]HistoryEntry, error) {
	hm.mu.Lock()
	defer hm.mu.Unlock()
	list := hm.loadIndex(absPath)
	found := false
	for i := range list {
		if list[i].ID == id {
			list[i].Label = label
			found = true
			break
		}
	}
	if !found {
		return nil, errors.New("history snapshot not found")
	}
	hm.saveIndex(absPath, list)
	return list, nil
}

// ==================== TODO / FIXME / HACK / BUG EXPLORER ====================

type TodoItem struct {
	Tag     string `json:"tag"` // TODO, FIXME, HACK, BUG, NOTE
	Text    string `json:"text"`
	Path    string `json:"path"`
	RelPath string `json:"relPath"`
	Line    int    `json:"line"`
}

var reTodo = regexp.MustCompile(`(?i)(?://|#|/\*|--|<!--)\s*\b(TODO|FIXME|HACK|BUG|NOTE)\b[:\s-]*(.*)$`)

func (m *Manager) ScanTodos(limit int) ([]TodoItem, error) {
	root := m.Root()
	if root == "" {
		return []TodoItem{}, nil
	}
	if limit <= 0 || limit > 1000 {
		limit = 400
	}
	var items []TodoItem
	_ = filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if m.IsExcludedDir(p, d.Name()) {
				return filepath.SkipDir
			}
			return nil
		}
		if len(items) >= limit {
			return filepath.SkipAll
		}
		info, err := d.Info()
		if err != nil || info.Size() > 2*1024*1024 {
			return nil
		}
		f, err := os.Open(p)
		if err != nil {
			return nil
		}
		defer f.Close()
		head := make([]byte, 256)
		n, _ := f.Read(head)
		if bytes.IndexByte(head[:n], 0) >= 0 {
			return nil
		}
		_, _ = f.Seek(0, 0)

		rel := m.RelPath(p)
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 32*1024), 1024*1024)
		lineNo := 0
		for sc.Scan() {
			lineNo++
			line := sc.Text()
			if m := reTodo.FindStringSubmatch(line); m != nil {
				text := strings.TrimSpace(strings.TrimSuffix(strings.TrimSuffix(m[2], "*/"), "-->"))
				items = append(items, TodoItem{
					Tag:     strings.ToUpper(m[1]),
					Text:    text,
					Path:    p,
					RelPath: rel,
					Line:    lineNo,
				})
				if len(items) >= limit {
					break
				}
			}
		}
		return nil
	})
	sort.Slice(items, func(i, j int) bool {
		if items[i].RelPath != items[j].RelPath {
			return items[i].RelPath < items[j].RelPath
		}
		return items[i].Line < items[j].Line
	})
	return items, nil
}

// ==================== MULTI-LANGUAGE CODE FORMATTER (CMD+ALT+L) ====================

func FormatCode(language, content string) (string, string, error) {
	lang := strings.ToLower(language)
	switch lang {
	case "json", "jsonc":
		var v interface{}
		if err := json.Unmarshal([]byte(content), &v); err != nil {
			return content, "builtin-json", fmt.Errorf("JSON parse error: %w", err)
		}
		b, err := json.MarshalIndent(v, "", "  ")
		return string(b) + "\n", "builtin-json", err

	case "xml":
		out, err := formatXML(content)
		return out, "builtin-xml", err

	case "sql":
		return formatSQL(content), "builtin-sql", nil

	case "go":
		if bin, err := exec.LookPath("gofmt"); err == nil {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			cmd := exec.CommandContext(ctx, bin)
			sysproc.HideWindow(cmd)
			cmd.Stdin = strings.NewReader(content)
			var out, stderr bytes.Buffer
			cmd.Stdout = &out
			cmd.Stderr = &stderr
			if err := cmd.Run(); err != nil {
				return content, "gofmt", errors.New(strings.TrimSpace(stderr.String()))
			}
			return out.String(), "gofmt", nil
		}

	case "python":
		for _, tool := range []struct {
			bin  string
			args []string
			name string
		}{
			{"ruff", []string{"format", "-"}, "ruff-format"},
			{"black", []string{"-q", "-"}, "black"},
		} {
			if bin, err := exec.LookPath(tool.bin); err == nil {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				cmd := exec.CommandContext(ctx, bin, tool.args...)
				sysproc.HideWindow(cmd)
				cmd.Stdin = strings.NewReader(content)
				var out, stderr bytes.Buffer
				cmd.Stdout = &out
				cmd.Stderr = &stderr
				runErr := cmd.Run()
				cancel()
				if runErr == nil {
					return out.String(), tool.name, nil
				}
			}
		}

	case "rust":
		if bin, err := exec.LookPath("rustfmt"); err == nil {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			cmd := exec.CommandContext(ctx, bin)
			sysproc.HideWindow(cmd)
			cmd.Stdin = strings.NewReader(content)
			var out bytes.Buffer
			cmd.Stdout = &out
			if cmd.Run() == nil {
				return out.String(), "rustfmt", nil
			}
		}

	case "javascript", "typescript", "javascriptreact", "typescriptreact", "jsx", "tsx", "css", "scss", "less", "html", "vue", "yaml", "markdown":
		parserMap := map[string]string{
			"javascript": "babel", "javascriptreact": "babel", "jsx": "babel",
			"typescript": "typescript", "typescriptreact": "typescript", "tsx": "typescript",
			"css": "css", "scss": "scss", "less": "less", "html": "html",
			"vue": "vue", "yaml": "yaml", "markdown": "markdown",
		}
		if parser := parserMap[lang]; parser != "" {
			if bin, err := exec.LookPath("prettier"); err == nil {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				cmd := exec.CommandContext(ctx, bin, "--parser", parser)
				sysproc.HideWindow(cmd)
				cmd.Stdin = strings.NewReader(content)
				var out bytes.Buffer
				cmd.Stdout = &out
				runErr := cmd.Run()
				cancel()
				if runErr == nil && out.Len() > 0 {
					return out.String(), "prettier", nil
				}
			}
		}
		if lang != "yaml" && lang != "markdown" && lang != "html" && lang != "vue" {
			return formatBraceCode(content, 2), "builtin-js-ts", nil
		}

	case "java", "kotlin", "c", "cpp", "csharp":
		if (lang == "c" || lang == "cpp" || lang == "java") {
			if bin, err := exec.LookPath("clang-format"); err == nil {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				cmd := exec.CommandContext(ctx, bin)
				sysproc.HideWindow(cmd)
				cmd.Stdin = strings.NewReader(content)
				var out bytes.Buffer
				cmd.Stdout = &out
				runErr := cmd.Run()
				cancel()
				if runErr == nil && out.Len() > 0 {
					return out.String(), "clang-format", nil
				}
			}
		}
		return formatBraceCode(content, 4), "builtin-java", nil
	}

	// Trim trailing whitespace per line as clean universal fallback
	lines := strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n")
	for i := range lines {
		lines[i] = strings.TrimRight(lines[i], " \t")
	}
	return strings.Join(lines, "\n"), "trim-whitespace", nil
}

func formatBraceCode(src string, indentWidth int) string {
	norm := strings.ReplaceAll(src, "\r\n", "\n")
	rawLines := strings.Split(norm, "\n")
	unit := strings.Repeat(" ", indentWidth)
	depth := 0
	inBlockComment := false
	out := make([]string, 0, len(rawLines))

	for _, raw := range rawLines {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			out = append(out, "")
			continue
		}
		if inBlockComment {
			out = append(out, strings.Repeat(unit, depth)+" "+trimmed)
			if strings.Contains(trimmed, "*/") {
				inBlockComment = false
			}
			continue
		}
		if strings.HasPrefix(trimmed, "/*") && !strings.Contains(trimmed, "*/") {
			out = append(out, strings.Repeat(unit, depth)+trimmed)
			inBlockComment = true
			continue
		}

		// Dedent line if it starts with closing delimiter
		leadCloses := 0
		for _, ch := range trimmed {
			if ch == '}' || ch == ']' || ch == ')' {
				leadCloses++
			} else {
				break
			}
		}
		lineDepth := depth - leadCloses
		if lineDepth < 0 {
			lineDepth = 0
		}
		out = append(out, strings.Repeat(unit, lineDepth)+trimmed)

		// Count net brace delta ignoring string literals and // line comments
		delta := 0
		inStr := rune(0)
		escaped := false
		runes := []rune(trimmed)
		for i := 0; i < len(runes); i++ {
			ch := runes[i]
			if inStr != 0 {
				if escaped {
					escaped = false
					continue
				}
				if ch == '\\' {
					escaped = true
					continue
				}
				if ch == inStr {
					inStr = 0
				}
				continue
			}
			if ch == '/' && i+1 < len(runes) && runes[i+1] == '/' {
				break
			}
			if ch == '"' || ch == '\'' || ch == '`' {
				inStr = ch
				continue
			}
			if ch == '{' || ch == '[' {
				delta++
			} else if ch == '}' || ch == ']' {
				delta--
			}
		}
		depth += delta
		if depth < 0 {
			depth = 0
		}
	}
	return strings.Join(out, "\n")
}

func formatXML(src string) (string, error) {
	dec := xml.NewDecoder(strings.NewReader(src))
	var buf bytes.Buffer
	enc := xml.NewEncoder(&buf)
	enc.Indent("", "  ")
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return src, err
		}
		if cd, ok := tok.(xml.CharData); ok && strings.TrimSpace(string(cd)) == "" {
			continue
		}
		if err := enc.EncodeToken(tok); err != nil {
			return src, err
		}
	}
	if err := enc.Flush(); err != nil {
		return src, err
	}
	return buf.String() + "\n", nil
}

var sqlClauseRe = regexp.MustCompile(`(?i)\s+\b(FROM|WHERE|INNER\s+JOIN|LEFT\s+JOIN|RIGHT\s+JOIN|FULL\s+JOIN|JOIN|GROUP\s+BY|ORDER\s+BY|HAVING|LIMIT|OFFSET|UNION\s+ALL|UNION|SET|VALUES)\b`)

func formatSQL(src string) string {
	s := strings.Join(strings.Fields(src), " ")
	s = sqlClauseRe.ReplaceAllStringFunc(s, func(m string) string {
		return "\n" + strings.ToUpper(strings.TrimSpace(m))
	})
	for _, kw := range []string{"select", "insert into", "update", "delete", "create table", "and", "or", "as", "on", "in", "is null", "is not null", "not null", "primary key"} {
		re := regexp.MustCompile(`(?i)\b` + regexp.QuoteMeta(kw) + `\b`)
		s = re.ReplaceAllString(s, strings.ToUpper(kw))
	}
	return strings.TrimSpace(s) + "\n"
}
