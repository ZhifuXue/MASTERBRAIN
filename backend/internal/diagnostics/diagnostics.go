package diagnostics

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"jetlite-core/internal/sysproc"
	"jetlite-core/internal/workspace"
)

type Diagnostic struct {
	Path     string `json:"path"`
	RelPath  string `json:"relPath"`
	Line     int    `json:"line"`
	Column   int    `json:"column"`
	Severity string `json:"severity"` // "error", "warning", "info"
	Message  string `json:"message"`
	Source   string `json:"source"`
	Code     string `json:"code,omitempty"`
}

func CheckFile(ws *workspace.Manager, filePath string, contentOverride *string) ([]Diagnostic, error) {
	abs, err := ws.ResolvePath(filePath)
	if err != nil {
		return nil, err
	}
	rel := ws.RelPath(abs)
	var content string
	if contentOverride != nil {
		content = *contentOverride
	} else {
		b, err := os.ReadFile(abs)
		if err != nil {
			return nil, err
		}
		if workspace.IsBinaryBytes(b) {
			return []Diagnostic{}, nil
		}
		content = string(b)
	}

	lang := workspace.DetectLanguage(abs)
	switch lang {
	case "json":
		return checkJSON(abs, rel, content), nil
	case "xml":
		return checkXML(abs, rel, content), nil
	case "python":
		return checkPython(abs, rel, content), nil
	case "java":
		return checkJava(abs, rel, content), nil
	case "go":
		return checkGo(abs, rel, ws.Root()), nil
	case "javascript":
		return checkJS(abs, rel, content), nil
	case "sql":
		return checkSQL(abs, rel, content), nil
	default:
		return []Diagnostic{}, nil
	}
}

func offsetToLineCol(src string, offset int64) (int, int) {
	if offset <= 0 {
		return 1, 1
	}
	if int(offset) > len(src) {
		offset = int64(len(src))
	}
	prefix := src[:offset]
	line := strings.Count(prefix, "\n") + 1
	lastNL := strings.LastIndexByte(prefix, '\n')
	col := int(offset) - lastNL
	if col < 1 {
		col = 1
	}
	return line, col
}

func isJSONCPath(abs string) bool {
	slash := strings.ToLower(filepath.ToSlash(abs))
	base := strings.ToLower(filepath.Base(abs))
	return strings.HasSuffix(base, ".jsonc") ||
		strings.HasSuffix(base, ".code-workspace") ||
		strings.HasSuffix(base, ".code-snippets") ||
		base == "tsconfig.json" ||
		base == "jsconfig.json" ||
		strings.Contains(slash, "/.vscode/")
}

func stripJSONCForDiag(input string) string {
	input = strings.TrimPrefix(input, "\uFEFF")
	var out strings.Builder
	out.Grow(len(input))
	inStr, esc, lineCmt, blkCmt := false, false, false, false
	for i := 0; i < len(input); i++ {
		c := input[i]
		next := byte(0)
		if i+1 < len(input) {
			next = input[i+1]
		}
		if lineCmt {
			if c == '\n' {
				lineCmt = false
				out.WriteByte('\n')
			} else {
				out.WriteByte(' ')
			}
			continue
		}
		if blkCmt {
			if c == '*' && next == '/' {
				blkCmt = false
				out.WriteString("  ")
				i++
			} else if c == '\n' {
				out.WriteByte('\n')
			} else {
				out.WriteByte(' ')
			}
			continue
		}
		if inStr {
			out.WriteByte(c)
			if esc {
				esc = false
			} else if c == '\\' {
				esc = true
			} else if c == '"' {
				inStr = false
			}
			continue
		}
		if c == '"' {
			inStr = true
			out.WriteByte(c)
			continue
		}
		if c == '/' && next == '/' {
			lineCmt = true
			out.WriteString("  ")
			i++
			continue
		}
		if c == '/' && next == '*' {
			blkCmt = true
			out.WriteString("  ")
			i++
			continue
		}
		out.WriteByte(c)
	}
	s := out.String()
	reTrailing := regexp.MustCompile(`,(\s*[}\]])`)
	for reTrailing.MatchString(s) {
		s = reTrailing.ReplaceAllString(s, " $1")
	}
	return s
}

func checkJSON(abs, rel, content string) []Diagnostic {
	cleaned := strings.TrimPrefix(content, "\uFEFF")
	if strings.TrimSpace(cleaned) == "" {
		return []Diagnostic{}
	}
	if isJSONCPath(abs) {
		cleaned = stripJSONCForDiag(cleaned)
	}
	var v interface{}
	if err := json.Unmarshal([]byte(cleaned), &v); err != nil {
		line, col := 1, 1
		if se, ok := err.(*json.SyntaxError); ok {
			line, col = offsetToLineCol(cleaned, se.Offset)
		}
		return []Diagnostic{{
			Path: abs, RelPath: rel, Line: line, Column: col,
			Severity: "error", Message: err.Error(), Source: "json",
		}}
	}
	return []Diagnostic{}
}

func checkXML(abs, rel, content string) []Diagnostic {
	content = strings.TrimPrefix(content, "\uFEFF")
	if strings.TrimSpace(content) == "" {
		return []Diagnostic{}
	}
	dec := xml.NewDecoder(strings.NewReader(content))
	for {
		_, err := dec.Token()
		if err == io.EOF {
			return []Diagnostic{}
		}
		if err != nil {
			line := 1
			if se, ok := err.(*xml.SyntaxError); ok && se.Line > 0 {
				line = se.Line
			}
			return []Diagnostic{{
				Path: abs, RelPath: rel, Line: line, Column: 1,
				Severity: "error", Message: err.Error(), Source: "xml",
			}}
		}
	}
}

var rePyLine = regexp.MustCompile(`line (\d+)`)

func checkPython(abs, rel, content string) []Diagnostic {
	// Prefer ruff JSON diagnostics if installed
	if bin, err := exec.LookPath("ruff"); err == nil {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, bin, "check", "--output-format", "json", "--stdin-filename", abs, "-")
		sysproc.HideWindow(cmd)
		cmd.Stdin = strings.NewReader(content)
		out, _ := cmd.Output()
		var ruffItems []struct {
			Code     string `json:"code"`
			Message  string `json:"message"`
			Location struct {
				Row    int `json:"row"`
				Column int `json:"column"`
			} `json:"location"`
		}
		if json.Unmarshal(out, &ruffItems) == nil {
			res := make([]Diagnostic, 0, len(ruffItems))
			for _, it := range ruffItems {
				sev := "warning"
				if it.Code == "" || it.Code == "invalid-syntax" || strings.HasPrefix(it.Code, "E9") || strings.HasPrefix(it.Code, "F82") || strings.Contains(strings.ToLower(it.Message), "syntaxerror") {
					sev = "error"
				}
				res = append(res, Diagnostic{
					Path: abs, RelPath: rel, Line: maxInt(1, it.Location.Row), Column: maxInt(1, it.Location.Column),
					Severity: sev, Message: it.Message, Source: "ruff", Code: it.Code,
				})
			}
			return res
		}
	}

	// Built-in fallback using python3 / python ast.parse() on stdin — skips failing Windows Store stubs!
	for _, py := range []string{"python3", "python"} {
		bin, err := exec.LookPath(py)
		if err != nil {
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		script := `import sys, ast, json
src = sys.stdin.read()
try:
    ast.parse(src)
    print("[]")
except SyntaxError as e:
    print(json.dumps([{"line": e.lineno or 1, "column": e.offset or 1, "message": f"SyntaxError: {e.msg}"}]))
`
		cmd := exec.CommandContext(ctx, bin, "-c", script)
		sysproc.HideWindow(cmd)
		cmd.Env = append(os.Environ(), "PYTHONUTF8=1", "PYTHONIOENCODING=utf-8")
		cmd.Stdin = strings.NewReader(content)
		out, err := cmd.Output()
		cancel()
		if err == nil {
			var errs []struct {
				Line    int    `json:"line"`
				Column  int    `json:"column"`
				Message string `json:"message"`
			}
			if json.Unmarshal(out, &errs) == nil {
				res := make([]Diagnostic, 0, len(errs))
				for _, e := range errs {
					res = append(res, Diagnostic{
						Path: abs, RelPath: rel, Line: maxInt(1, e.Line), Column: maxInt(1, e.Column),
						Severity: "error", Message: e.Message, Source: "python-ast",
					})
				}
				return res
			}
		}
	}
	return []Diagnostic{}
}

var reJavac = regexp.MustCompile(`^.+?:(\d+):\s*(error|warning):\s*(.+)$`)

func checkJava(abs, rel, content string) []Diagnostic {
	bin, err := exec.LookPath("javac")
	if err != nil {
		return []Diagnostic{}
	}
	tmpDir, err := os.MkdirTemp("", "jetlite-javac-*")
	if err != nil {
		return []Diagnostic{}
	}
	defer os.RemoveAll(tmpDir)
	tmpFile := filepath.Join(tmpDir, filepath.Base(abs))
	_ = os.WriteFile(tmpFile, []byte(content), 0644)

	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, "-proc:none", "-d", tmpDir, tmpFile)
	sysproc.HideWindow(cmd)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	_ = cmd.Run()

	var diags []Diagnostic
	for _, l := range strings.Split(stderr.String(), "\n") {
		if m := reJavac.FindStringSubmatch(strings.TrimSpace(l)); m != nil {
			// Skip missing classpath symbol errors when checking standalone file
			if strings.Contains(m[3], "package ") && strings.Contains(m[3], "does not exist") {
				continue
			}
			ln, _ := strconv.Atoi(m[1])
			diags = append(diags, Diagnostic{
				Path: abs, RelPath: rel, Line: maxInt(1, ln), Column: 1,
				Severity: m[2], Message: m[3], Source: "javac",
			})
		}
	}
	return diags
}

var reGoErr = regexp.MustCompile(`^.+?:(\d+):(\d+):\s*(.+)$`)

func checkGo(abs, rel, wsRoot string) []Diagnostic {
	bin, err := exec.LookPath("go")
	if err != nil {
		return []Diagnostic{}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, "vet", "./"+filepath.Base(filepath.Dir(abs)))
	cmd.Dir = filepath.Dir(filepath.Dir(abs))
	if wsRoot != "" {
		cmd = exec.CommandContext(ctx, bin, "vet", ".")
		cmd.Dir = filepath.Dir(abs)
	}
	sysproc.HideWindow(cmd)
	out, _ := cmd.CombinedOutput()
	base := filepath.Base(abs)
	var diags []Diagnostic
	for _, l := range strings.Split(string(out), "\n") {
		if !strings.Contains(l, base+":") {
			continue
		}
		if m := reGoErr.FindStringSubmatch(strings.TrimSpace(l)); m != nil {
			ln, _ := strconv.Atoi(m[1])
			col, _ := strconv.Atoi(m[2])
			diags = append(diags, Diagnostic{
				Path: abs, RelPath: rel, Line: maxInt(1, ln), Column: maxInt(1, col),
				Severity: "warning", Message: m[3], Source: "go-vet",
			})
		}
	}
	return diags
}

func checkJS(abs, rel, content string) []Diagnostic {
	bin, err := exec.LookPath("node")
	if err != nil {
		return []Diagnostic{}
	}
	tmp, err := os.CreateTemp("", "jetlite-js-*.mjs")
	if err != nil {
		return []Diagnostic{}
	}
	defer os.Remove(tmp.Name())
	_, _ = tmp.WriteString(content)
	_ = tmp.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, "--check", tmp.Name())
	sysproc.HideWindow(cmd)
	out, err := cmd.CombinedOutput()
	if err == nil {
		return []Diagnostic{}
	}
	line := 1
	msg := strings.TrimSpace(string(out))
	for _, l := range strings.Split(msg, "\n") {
		if idx := strings.Index(l, tmp.Name()+":"); idx >= 0 {
			ln, _ := strconv.Atoi(strings.TrimSpace(l[idx+len(tmp.Name())+1:]))
			if ln > 0 {
				line = ln
			}
		}
		if strings.HasPrefix(l, "SyntaxError:") {
			msg = l
			break
		}
	}
	return []Diagnostic{{
		Path: abs, RelPath: rel, Line: line, Column: 1,
		Severity: "error", Message: msg, Source: "node-check",
	}}
}

func checkSQL(abs, rel, content string) []Diagnostic {
	var diags []Diagnostic
	parens := 0
	inSingle := false
	line := 1
	for i := 0; i < len(content); i++ {
		ch := content[i]
		if ch == '\n' {
			line++
		}
		if ch == '\'' {
			inSingle = !inSingle
			continue
		}
		if inSingle {
			continue
		}
		if ch == '(' {
			parens++
		} else if ch == ')' {
			parens--
			if parens < 0 {
				diags = append(diags, Diagnostic{
					Path: abs, RelPath: rel, Line: line, Column: 1,
					Severity: "error", Message: "Unmatched closing parenthesis ')'", Source: "sql-check",
				})
				parens = 0
			}
		}
	}
	if inSingle {
		diags = append(diags, Diagnostic{
			Path: abs, RelPath: rel, Line: line, Column: 1,
			Severity: "error", Message: "Unterminated single-quoted string literal", Source: "sql-check",
		})
	}
	if parens > 0 {
		diags = append(diags, Diagnostic{
			Path: abs, RelPath: rel, Line: line, Column: 1,
			Severity: "error", Message: fmt.Sprintf("Unclosed parenthesis (%d open)", parens), Source: "sql-check",
		})
	}
	return diags
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
