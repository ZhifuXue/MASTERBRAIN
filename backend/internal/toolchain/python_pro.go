package toolchain

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
)

// ==================== PYCHARM PRO: VENV & PACKAGE MANAGER ====================

func resolvePythonBinary(preferred string) string {
	if strings.TrimSpace(preferred) != "" {
		if _, err := os.Stat(preferred); err == nil {
			return preferred
		}
	}
	for _, cand := range []string{"python3", "python"} {
		if p, err := exec.LookPath(cand); err == nil && !IsWindowsStoreStub(p) {
			return p
		}
	}
	return "python3"
}

// CreatePythonVenv creates a new virtual environment (.venv / custom name) using uv or python -m venv.
func CreatePythonVenv(root, basePython, venvDirName string, useUV bool) (string, string, error) {
	if strings.TrimSpace(root) == "" {
		return "", "", errors.New("workspace root is empty")
	}
	name := strings.TrimSpace(venvDirName)
	if name == "" {
		name = ".venv"
	}
	name = filepath.Base(name)
	if name == "." || name == ".." || strings.ContainsAny(name, `/\`) {
		return "", "", errors.New("invalid venv directory name")
	}
	targetDir := filepath.Join(root, name)
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()

	var cmd *exec.Cmd
	if useUV {
		if uvPath, err := exec.LookPath("uv"); err == nil {
			args := []string{"venv", targetDir}
			if basePython != "" {
				args = append(args, "--python", basePython)
			}
			cmd = exec.CommandContext(ctx, uvPath, args...)
		}
	}
	if cmd == nil {
		py := resolvePythonBinary(basePython)
		cmd = exec.CommandContext(ctx, py, "-m", "venv", targetDir)
	}
	cmd.Dir = root
	cmd.Env = append(os.Environ(), "PYTHONUTF8=1", "PYTHONIOENCODING=utf-8")
	out, err := cmd.CombinedOutput()
	if err != nil {
		return "", string(out), fmt.Errorf("create venv failed: %v (%s)", err, strings.TrimSpace(string(out)))
	}
	pyBin := filepath.Join(targetDir, "bin", "python")
	if runtime.GOOS == "windows" {
		pyBin = filepath.Join(targetDir, "Scripts", "python.exe")
	}
	return pyBin, strings.TrimSpace(string(out)), nil
}

// ManagePythonPackages executes pip install / upgrade / uninstall / freeze / install-requirements / outdated.
func ManagePythonPackages(pyBin, root, op, pkg string) (map[string]any, error) {
	py := resolvePythonBinary(pyBin)
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()

	var args []string
	switch strings.ToLower(strings.TrimSpace(op)) {
	case "install":
		if strings.TrimSpace(pkg) == "" {
			return nil, errors.New("package name is required")
		}
		args = append([]string{"-m", "pip", "install"}, strings.Fields(pkg)...)
	case "upgrade":
		if strings.TrimSpace(pkg) == "" {
			return nil, errors.New("package name is required")
		}
		args = append([]string{"-m", "pip", "install", "--upgrade"}, strings.Fields(pkg)...)
	case "uninstall":
		if strings.TrimSpace(pkg) == "" {
			return nil, errors.New("package name is required")
		}
		args = append([]string{"-m", "pip", "uninstall", "-y"}, strings.Fields(pkg)...)
	case "install-requirements":
		reqFile := filepath.Join(root, "requirements.txt")
		if strings.TrimSpace(pkg) != "" {
			reqFile = pkg
		}
		if _, err := os.Stat(reqFile); err != nil {
			return nil, fmt.Errorf("requirements file not found: %s", reqFile)
		}
		args = []string{"-m", "pip", "install", "-r", reqFile}
	case "freeze":
		args = []string{"-m", "pip", "freeze"}
	case "outdated":
		args = []string{"-m", "pip", "list", "--outdated", "--format=json"}
	default:
		return nil, fmt.Errorf("unsupported package op: %s", op)
	}

	cmd := exec.CommandContext(ctx, py, args...)
	if root != "" {
		cmd.Dir = root
	}
	cmd.Env = append(os.Environ(), "PYTHONUTF8=1", "PYTHONIOENCODING=utf-8")
	out, err := cmd.CombinedOutput()
	outStr := strings.TrimSpace(string(out))
	if err != nil {
		return map[string]any{"ok": false, "output": outStr, "error": err.Error()}, err
	}
	if op == "freeze" && root != "" {
		reqPath := filepath.Join(root, "requirements.txt")
		_ = os.WriteFile(reqPath, []byte(outStr+"\n"), 0o644)
		return map[string]any{"ok": true, "output": outStr, "requirementsPath": reqPath}, nil
	}
	return map[string]any{"ok": true, "output": outStr}, nil
}

// ==================== PYCHARM PRO: INTERACTIVE PYTHON CONSOLE & SCIVIEW ====================

type PythonVariable struct {
	Name      string     `json:"name"`
	Type      string     `json:"type"`
	Shape     string     `json:"shape,omitempty"`
	Preview   string     `json:"preview"`
	IsTable   bool       `json:"isTable,omitempty"`
	TableCols []string   `json:"tableCols,omitempty"`
	TableRows [][]string `json:"tableRows,omitempty"`
}

type PythonConsoleResult struct {
	OK        bool             `json:"ok"`
	Stdout    string           `json:"stdout"`
	Stderr    string           `json:"stderr"`
	Result    string           `json:"result,omitempty"`
	Error     string           `json:"error,omitempty"`
	Images    []string         `json:"images,omitempty"` // data:image/png;base64,...
	Variables []PythonVariable `json:"variables"`
	ExecCount int              `json:"execCount"`
	Duration  int64            `json:"durationMs"`
}

const pyREPLWorkerScript = `
import sys, json, io, traceback, contextlib, ast, base64

_ns = {"__name__": "__main__", "__builtins__": __builtins__}
_exec_count = 0

def _inspect_vars():
    out = []
    for k, v in list(_ns.items()):
        if k.startswith("_") or callable(v) or type(v).__name__ in ("module", "function", "type", "builtin_function_or_method"):
            continue
        tname = type(v).__name__
        shape = ""
        is_table = False
        cols = []
        rows = []
        try:
            if hasattr(v, "shape") and hasattr(v, "columns") and hasattr(v, "head"):
                shape = str(getattr(v, "shape", ""))
                cols = [str(c) for c in list(v.columns)[:24]]
                sub = v.head(40)
                rows = [[str(x)[:120] for x in r] for r in sub.values.tolist()]
                is_table = True
            elif hasattr(v, "shape") and hasattr(v, "tolist"):
                shape = str(getattr(v, "shape", ""))
                arr = v.tolist()
                if isinstance(arr, list) and arr and isinstance(arr[0], list):
                    cols = [f"col_{i}" for i in range(min(len(arr[0]), 24))]
                    rows = [[str(x)[:120] for x in r[:24]] for r in arr[:40]]
                    is_table = True
            elif isinstance(v, list):
                shape = f"len={len(v)}"
                if v and isinstance(v[0], dict):
                    keys = list(v[0].keys())[:24]
                    cols = [str(c) for c in keys]
                    rows = [[str(item.get(c, ""))[:120] for c in keys] for item in v[:40] if isinstance(item, dict)]
                    is_table = True
            elif isinstance(v, (dict, set, tuple, str, bytes)):
                shape = f"len={len(v)}"
            prev = repr(v)
            if len(prev) > 200:
                prev = prev[:197] + "..."
        except Exception as ex:
            prev = f"<unrepr: {ex}>"
        item = {"name": k, "type": tname, "shape": shape, "preview": prev}
        if is_table:
            item["isTable"] = True
            item["tableCols"] = cols
            item["tableRows"] = rows
        out.append(item)
    out.sort(key=lambda x: x["name"])
    return out

def _capture_matplotlib():
    imgs = []
    if "matplotlib.pyplot" in sys.modules:
        try:
            plt = sys.modules["matplotlib.pyplot"]
            for num in list(plt.get_fignums()):
                fig = plt.figure(num)
                buf = io.BytesIO()
                fig.savefig(buf, format="png", bbox_inches="tight")
                imgs.append("data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii"))
                plt.close(fig)
        except Exception:
            pass
    return imgs

sys.stdout.write(json.dumps({"ready": True}) + "\n")
sys.stdout.flush()

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    try:
        req = json.loads(raw)
    except Exception as ex:
        sys.stdout.write(json.dumps({"ok": False, "error": str(ex), "variables": [], "execCount": _exec_count}) + "\n")
        sys.stdout.flush()
        continue
    op = req.get("op", "exec")
    if op == "vars":
        sys.stdout.write(json.dumps({"ok": True, "stdout": "", "stderr": "", "variables": _inspect_vars(), "execCount": _exec_count}) + "\n")
        sys.stdout.flush()
        continue
    if op == "reset":
        _ns.clear()
        _ns["__name__"] = "__main__"
        _ns["__builtins__"] = __builtins__
        _exec_count = 0
        sys.stdout.write(json.dumps({"ok": True, "stdout": "", "stderr": "", "variables": [], "execCount": 0}) + "\n")
        sys.stdout.flush()
        continue

    code = req.get("code", "")
    _exec_count += 1
    out_buf, err_buf = io.StringIO(), io.StringIO()
    res_repr = ""
    err_txt = ""
    ok = True
    try:
        tree = ast.parse(code, "<python-console>", "exec")
        with contextlib.redirect_stdout(out_buf), contextlib.redirect_stderr(err_buf):
            if tree.body and isinstance(tree.body[-1], ast.Expr):
                expr_node = tree.body.pop()
                if tree.body:
                    exec(compile(tree, "<python-console>", "exec"), _ns, _ns)
                val = eval(compile(ast.Expression(expr_node.value), "<python-console>", "eval"), _ns, _ns)
                if val is not None:
                    _ns["_"] = val
                    res_repr = repr(val)
            else:
                exec(compile(tree, "<python-console>", "exec"), _ns, _ns)
    except Exception:
        ok = False
        err_txt = traceback.format_exc()
    imgs = _capture_matplotlib()
    resp = {
        "ok": ok,
        "stdout": out_buf.getvalue(),
        "stderr": err_buf.getvalue(),
        "result": res_repr,
        "error": err_txt,
        "images": imgs,
        "variables": _inspect_vars(),
        "execCount": _exec_count,
    }
    sys.stdout.write(json.dumps(resp) + "\n")
    sys.stdout.flush()
`

type PythonConsoleManager struct {
	mu      sync.Mutex
	pyBin   string
	cwd     string
	cmd     *exec.Cmd
	stdin   io.WriteCloser
	stdout  *bufio.Reader
	running bool
}

func NewPythonConsoleManager() *PythonConsoleManager {
	return &PythonConsoleManager{}
}

func (pm *PythonConsoleManager) ensureStartedLocked(pyBin, cwd string) error {
	py := resolvePythonBinary(pyBin)
	cleanCwd := ""
	if cwd != "" {
		if st, err := os.Stat(cwd); err == nil && st.IsDir() {
			cleanCwd = filepath.Clean(cwd)
		}
	}
	if pm.running && pm.cmd != nil && pm.cmd.Process != nil && pm.pyBin == py && pm.cwd == cleanCwd {
		return nil
	}
	pm.closeLocked()

	cmd := exec.Command(py, "-u", "-c", pyREPLWorkerScript)
	if cleanCwd != "" {
		cmd.Dir = cleanCwd
	}
	cmd.Env = append(os.Environ(), "PYTHONUTF8=1", "PYTHONIOENCODING=utf-8", "MPLBACKEND=Agg")
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("failed to start python console (%s): %w", py, err)
	}
	rd := bufio.NewReaderSize(stdout, 256*1024)
	lineCh := make(chan string, 1)
	errCh := make(chan error, 1)
	go func() {
		l, e := rd.ReadString('\n')
		if e != nil {
			errCh <- e
			return
		}
		lineCh <- l
	}()
	select {
	case <-lineCh:
	case e := <-errCh:
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return fmt.Errorf("python console exited immediately: %w", e)
	case <-time.After(6 * time.Second):
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return errors.New("python console startup timed out")
	}

	pm.cmd = cmd
	pm.stdin = stdin
	pm.stdout = rd
	pm.pyBin = py
	pm.cwd = cleanCwd
	pm.running = true
	return nil
}

func (pm *PythonConsoleManager) closeLocked() {
	if pm.stdin != nil {
		_ = pm.stdin.Close()
		pm.stdin = nil
	}
	if pm.cmd != nil && pm.cmd.Process != nil {
		_ = pm.cmd.Process.Kill()
		_ = pm.cmd.Wait()
	}
	pm.cmd = nil
	pm.stdout = nil
	pm.running = false
}

func (pm *PythonConsoleManager) Close() {
	pm.mu.Lock()
	defer pm.mu.Unlock()
	pm.closeLocked()
}

func (pm *PythonConsoleManager) sendLocked(payload map[string]any, timeout time.Duration) (*PythonConsoleResult, error) {
	b, _ := json.Marshal(payload)
	if _, err := pm.stdin.Write(append(b, '\n')); err != nil {
		pm.closeLocked()
		return nil, err
	}
	lineCh := make(chan string, 1)
	errCh := make(chan error, 1)
	go func() {
		l, e := pm.stdout.ReadString('\n')
		if e != nil {
			errCh <- e
			return
		}
		lineCh <- l
	}()
	select {
	case line := <-lineCh:
		var res PythonConsoleResult
		if err := json.Unmarshal([]byte(strings.TrimSpace(line)), &res); err != nil {
			return nil, fmt.Errorf("invalid console response: %w", err)
		}
		if res.Variables == nil {
			res.Variables = []PythonVariable{}
		}
		return &res, nil
	case err := <-errCh:
		pm.closeLocked()
		return nil, fmt.Errorf("python console disconnected: %w", err)
	case <-time.After(timeout):
		pm.closeLocked()
		return nil, errors.New("python console execution timed out (30s) — kernel restarted")
	}
}

func (pm *PythonConsoleManager) Exec(pyBin, cwd, code string) (*PythonConsoleResult, error) {
	pm.mu.Lock()
	defer pm.mu.Unlock()
	start := time.Now()
	if err := pm.ensureStartedLocked(pyBin, cwd); err != nil {
		return nil, err
	}
	res, err := pm.sendLocked(map[string]any{"op": "exec", "code": code}, 30*time.Second)
	if err != nil {
		return nil, err
	}
	res.Duration = time.Since(start).Milliseconds()
	return res, nil
}

func (pm *PythonConsoleManager) Vars(pyBin, cwd string) (*PythonConsoleResult, error) {
	pm.mu.Lock()
	defer pm.mu.Unlock()
	if !pm.running {
		return &PythonConsoleResult{OK: true, Variables: []PythonVariable{}}, nil
	}
	return pm.sendLocked(map[string]any{"op": "vars"}, 5*time.Second)
}

func (pm *PythonConsoleManager) Reset(pyBin, cwd string) (*PythonConsoleResult, error) {
	pm.mu.Lock()
	defer pm.mu.Unlock()
	pm.closeLocked()
	if err := pm.ensureStartedLocked(pyBin, cwd); err != nil {
		return &PythonConsoleResult{OK: true, Variables: []PythonVariable{}}, nil
	}
	return pm.sendLocked(map[string]any{"op": "reset"}, 5*time.Second)
}

// ==================== PYCHARM PRO: JUPYTER NOTEBOOK (.ipynb) ====================

type NotebookCell struct {
	ID             string           `json:"id,omitempty"`
	CellType       string           `json:"cell_type"` // "code" | "markdown"
	Source         string           `json:"source"`
	ExecutionCount *int             `json:"execution_count"`
	Outputs        []map[string]any `json:"outputs"`
	Metadata       map[string]any   `json:"metadata"`
}

type NotebookData struct {
	Path          string         `json:"path"`
	NBFormat      int            `json:"nbformat"`
	NBFormatMinor int            `json:"nbformat_minor"`
	Metadata      map[string]any `json:"metadata"`
	Cells         []NotebookCell `json:"cells"`
}

func joinJupyterSource(raw any) string {
	switch v := raw.(type) {
	case string:
		return v
	case []any:
		var sb strings.Builder
		for _, item := range v {
			if s, ok := item.(string); ok {
				sb.WriteString(s)
			}
		}
		return sb.String()
	default:
		return ""
	}
}

func splitJupyterSource(src string) []string {
	if src == "" {
		return []string{}
	}
	lines := strings.Split(src, "\n")
	out := make([]string, len(lines))
	for i, l := range lines {
		if i < len(lines)-1 {
			out[i] = l + "\n"
		} else {
			out[i] = l
		}
	}
	return out
}

func ReadNotebook(absPath string) (*NotebookData, error) {
	b, err := os.ReadFile(absPath)
	if err != nil {
		return nil, err
	}
	var raw struct {
		NBFormat      int            `json:"nbformat"`
		NBFormatMinor int            `json:"nbformat_minor"`
		Metadata      map[string]any `json:"metadata"`
		Cells         []struct {
			ID             string           `json:"id"`
			CellType       string           `json:"cell_type"`
			Source         any              `json:"source"`
			ExecutionCount *int             `json:"execution_count"`
			Outputs        []map[string]any `json:"outputs"`
			Metadata       map[string]any   `json:"metadata"`
		} `json:"cells"`
	}
	if err := json.Unmarshal(b, &raw); err != nil {
		return nil, fmt.Errorf("invalid .ipynb JSON: %w", err)
	}
	nb := &NotebookData{
		Path:          absPath,
		NBFormat:      raw.NBFormat,
		NBFormatMinor: raw.NBFormatMinor,
		Metadata:      raw.Metadata,
		Cells:         make([]NotebookCell, 0, len(raw.Cells)),
	}
	if nb.NBFormat == 0 {
		nb.NBFormat = 4
		nb.NBFormatMinor = 5
	}
	if nb.Metadata == nil {
		nb.Metadata = map[string]any{
			"kernelspec": map[string]any{"display_name": "Python 3", "language": "python", "name": "python3"},
		}
	}
	for idx, c := range raw.Cells {
		ct := c.CellType
		if ct != "markdown" && ct != "raw" {
			ct = "code"
		}
		cid := c.ID
		if cid == "" {
			cid = fmt.Sprintf("cell-%d", idx+1)
		}
		outs := c.Outputs
		if outs == nil {
			outs = []map[string]any{}
		}
		meta := c.Metadata
		if meta == nil {
			meta = map[string]any{}
		}
		nb.Cells = append(nb.Cells, NotebookCell{
			ID:             cid,
			CellType:       ct,
			Source:         joinJupyterSource(c.Source),
			ExecutionCount: c.ExecutionCount,
			Outputs:        outs,
			Metadata:       meta,
		})
	}
	return nb, nil
}

func SaveNotebook(absPath string, nb NotebookData) error {
	if nb.NBFormat == 0 {
		nb.NBFormat = 4
		nb.NBFormatMinor = 5
	}
	if nb.Metadata == nil {
		nb.Metadata = map[string]any{
			"kernelspec": map[string]any{"display_name": "Python 3", "language": "python", "name": "python3"},
		}
	}
	rawCells := make([]map[string]any, 0, len(nb.Cells))
	for _, c := range nb.Cells {
		meta := c.Metadata
		if meta == nil {
			meta = map[string]any{}
		}
		cellObj := map[string]any{
			"cell_type": c.CellType,
			"metadata":  meta,
			"source":    splitJupyterSource(c.Source),
		}
		if c.ID != "" {
			cellObj["id"] = c.ID
		}
		if c.CellType == "code" {
			cellObj["execution_count"] = c.ExecutionCount
			if c.Outputs == nil {
				cellObj["outputs"] = []any{}
			} else {
				cellObj["outputs"] = c.Outputs
			}
		}
		rawCells = append(rawCells, cellObj)
	}
	doc := map[string]any{
		"cells":          rawCells,
		"metadata":       nb.Metadata,
		"nbformat":       nb.NBFormat,
		"nbformat_minor": nb.NBFormatMinor,
	}
	data, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(absPath), 0o755); err != nil {
		return err
	}
	return os.WriteFile(absPath, append(data, '\n'), 0o644)
}

func ExecNotebookCell(pm *PythonConsoleManager, pyBin, cwd, code string) (map[string]any, error) {
	res, err := pm.Exec(pyBin, cwd, code)
	if err != nil {
		return nil, err
	}
	var outputs []map[string]any
	if res.Stdout != "" {
		outputs = append(outputs, map[string]any{
			"output_type": "stream",
			"name":        "stdout",
			"text":        res.Stdout,
		})
	}
	if res.Stderr != "" {
		outputs = append(outputs, map[string]any{
			"output_type": "stream",
			"name":        "stderr",
			"text":        res.Stderr,
		})
	}
	if res.Result != "" {
		outputs = append(outputs, map[string]any{
			"output_type":     "execute_result",
			"execution_count": res.ExecCount,
			"data":            map[string]any{"text/plain": res.Result},
		})
	}
	for _, img := range res.Images {
		b64 := strings.TrimPrefix(img, "data:image/png;base64,")
		outputs = append(outputs, map[string]any{
			"output_type": "display_data",
			"data":        map[string]any{"image/png": b64},
		})
	}
	if res.Error != "" {
		outputs = append(outputs, map[string]any{
			"output_type": "error",
			"ename":       "PythonError",
			"evalue":      strings.TrimSpace(res.Error),
			"traceback":   strings.Split(res.Error, "\n"),
		})
	}
	if outputs == nil {
		outputs = []map[string]any{}
	}
	return map[string]any{
		"ok":             res.OK,
		"executionCount": res.ExecCount,
		"outputs":        outputs,
		"variables":      res.Variables,
		"durationMs":     res.Duration,
	}, nil
}

// ==================== VISUAL TEST RUNNER (PYTEST / UNITTEST / GO / VITEST / JEST) ====================

type TestItem struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	ClassName string `json:"className,omitempty"`
	File      string `json:"file"`
	RelFile   string `json:"relFile"`
	Line      int    `json:"line"`
	Framework string `json:"framework"` // pytest, go, vitest, jest, junit
}

type TestCaseResult struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	File       string `json:"file,omitempty"`
	Line       int    `json:"line,omitempty"`
	Status     string `json:"status"` // passed, failed, skipped, error
	DurationMs int64  `json:"durationMs"`
	Output     string `json:"output,omitempty"`
}

type TestRunReport struct {
	Framework  string           `json:"framework"`
	Command    string           `json:"command"`
	Passed     int              `json:"passed"`
	Failed     int              `json:"failed"`
	Skipped    int              `json:"skipped"`
	DurationMs int64            `json:"durationMs"`
	Cases      []TestCaseResult `json:"cases"`
	RawOutput  string           `json:"rawOutput"`
}

var (
	rePyTestDef    = regexp.MustCompile(`^(\s*)def\s+(test_[A-Za-z0-9_]+)\s*\(`)
	rePyTestClass  = regexp.MustCompile(`^class\s+(Test[A-Za-z0-9_]+)\b`)
	reGoTestFunc   = regexp.MustCompile(`^func\s+(Test[A-Za-z0-9_]+)\s*\(`)
	reJSTestCall   = regexp.MustCompile(`^\s*(?:it|test)\s*\(\s*["'\x60]([^"'\x60]+)["'\x60]`)
	reJavaTestAnno = regexp.MustCompile(`^\s*@Test\b`)
	reJavaMethod   = regexp.MustCompile(`\b([A-Za-z_][A-Za-z0-9_]*)\s*\(`)
)

func DiscoverTests(root, singleFile string) []TestItem {
	if root == "" && singleFile == "" {
		return []TestItem{}
	}
	var items []TestItem
	scanFile := func(abs string) {
		low := strings.ToLower(filepath.Base(abs))
		ext := strings.ToLower(filepath.Ext(low))
		var fw string
		switch {
		case ext == ".py" && (strings.HasPrefix(low, "test_") || strings.HasSuffix(low, "_test.py") || strings.Contains(filepath.ToSlash(abs), "/tests/")):
			fw = "pytest"
		case strings.HasSuffix(low, "_test.go"):
			fw = "go"
		case strings.HasSuffix(low, ".test.ts") || strings.HasSuffix(low, ".spec.ts") || strings.HasSuffix(low, ".test.tsx") || strings.HasSuffix(low, ".test.js") || strings.HasSuffix(low, ".spec.js"):
			fw = "vitest"
		case ext == ".java" && (strings.Contains(low, "test") || strings.Contains(filepath.ToSlash(abs), "/test/")):
			fw = "junit"
		default:
			return
		}
		b, err := os.ReadFile(abs)
		if err != nil || len(b) > 2*1024*1024 {
			return
		}
		rel := filepath.Base(abs)
		if root != "" {
			if r, e := filepath.Rel(root, abs); e == nil {
				rel = filepath.ToSlash(r)
			}
		}
		lines := strings.Split(string(b), "\n")
		curClass := ""
		awaitingJavaTest := false
		for idx, line := range lines {
			ln := idx + 1
			switch fw {
			case "pytest":
				if m := rePyTestClass.FindStringSubmatch(line); m != nil {
					curClass = m[1]
				} else if len(line) > 0 && line[0] != ' ' && line[0] != '\t' && !strings.HasPrefix(line, "#") {
					curClass = ""
				}
				if m := rePyTestDef.FindStringSubmatch(line); m != nil {
					indent := m[1]
					fn := m[2]
					cls := ""
					testID := rel + "::" + fn
					if len(indent) > 0 && curClass != "" {
						cls = curClass
						testID = rel + "::" + curClass + "::" + fn
					}
					items = append(items, TestItem{
						ID: testID, Name: fn, ClassName: cls, File: abs, RelFile: rel, Line: ln, Framework: fw,
					})
				}
			case "go":
				if m := reGoTestFunc.FindStringSubmatch(line); m != nil {
					items = append(items, TestItem{
						ID: rel + "::" + m[1], Name: m[1], File: abs, RelFile: rel, Line: ln, Framework: fw,
					})
				}
			case "vitest":
				if m := reJSTestCall.FindStringSubmatch(line); m != nil {
					items = append(items, TestItem{
						ID: rel + "::" + m[1], Name: m[1], File: abs, RelFile: rel, Line: ln, Framework: fw,
					})
				}
			case "junit":
				if reJavaTestAnno.MatchString(line) {
					awaitingJavaTest = true
					continue
				}
				if awaitingJavaTest && strings.TrimSpace(line) != "" && !strings.HasPrefix(strings.TrimSpace(line), "@") {
					if m := reJavaMethod.FindStringSubmatch(line); m != nil {
						items = append(items, TestItem{
							ID: rel + "::" + m[1], Name: m[1], File: abs, RelFile: rel, Line: ln, Framework: fw,
						})
					}
					awaitingJavaTest = false
				}
			}
		}
	}

	if singleFile != "" {
		scanFile(singleFile)
	} else {
		_ = filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if d.IsDir() {
				n := d.Name()
				if n == ".git" || n == "node_modules" || n == ".venv" || n == "venv" || n == "dist" || n == "target" || n == "build" || n == "__pycache__" {
					return filepath.SkipDir
				}
				return nil
			}
			if len(items) < 500 {
				scanFile(p)
			}
			return nil
		})
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].RelFile != items[j].RelFile {
			return items[i].RelFile < items[j].RelFile
		}
		return items[i].Line < items[j].Line
	})
	return items
}

const pyBuiltinRunnerScript = `
import sys, os, json, time, unittest, inspect, importlib.util, io, contextlib, traceback

root = sys.argv[1]
target_file = sys.argv[2] if len(sys.argv) > 2 else ""
test_filter = sys.argv[3] if len(sys.argv) > 3 else ""
sys.path.insert(0, root)

files = []
if target_file and os.path.isfile(target_file):
    files = [target_file]
else:
    for dp, dns, fns in os.walk(root):
        dns[:] = [d for d in dns if d not in (".git", ".venv", "venv", "node_modules", "__pycache__", "dist", "build")]
        for f in sorted(fns):
            if f.endswith(".py") and (f.startswith("test_") or f.endswith("_test.py")):
                files.append(os.path.join(dp, f))

cases = []
for idx, fp in enumerate(files):
    rel = os.path.relpath(fp, root).replace("\\", "/")
    mod_name = f"_mb_test_{idx}"
    try:
        spec = importlib.util.spec_from_file_location(mod_name, fp)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
    except Exception:
        cases.append({"id": rel, "name": os.path.basename(fp), "file": fp, "status": "failed", "durationMs": 0, "output": traceback.format_exc()})
        continue
    # Run standalone test_* functions
    for name, fn in inspect.getmembers(mod, inspect.isfunction):
        if not name.startswith("test_"):
            continue
        if test_filter and test_filter not in name:
            continue
        t0 = time.time()
        ob, eb = io.StringIO(), io.StringIO()
        status = "passed"
        out_txt = ""
        try:
            _, line_no = inspect.getsourcelines(fn)
        except Exception:
            line_no = 1
        try:
            with contextlib.redirect_stdout(ob), contextlib.redirect_stderr(eb):
                fn()
            out_txt = ob.getvalue() + eb.getvalue()
        except unittest.SkipTest as sk:
            status = "skipped"
            out_txt = str(sk)
        except Exception:
            status = "failed"
            out_txt = ob.getvalue() + eb.getvalue() + traceback.format_exc()
        cases.append({
            "id": f"{rel}::{name}",
            "name": name,
            "file": fp,
            "line": line_no,
            "status": status,
            "durationMs": int((time.time() - t0) * 1000),
            "output": out_txt,
        })
    # Run unittest.TestCase subclasses
    for cname, cls in inspect.getmembers(mod, inspect.isclass):
        if not issubclass(cls, unittest.TestCase) or cls is unittest.TestCase:
            continue
        for mname in sorted(dir(cls)):
            if not mname.startswith("test_"):
                continue
            if test_filter and test_filter not in mname and test_filter not in cname:
                continue
            t0 = time.time()
            ob, eb = io.StringIO(), io.StringIO()
            inst = cls(mname)
            res = unittest.TestResult()
            with contextlib.redirect_stdout(ob), contextlib.redirect_stderr(eb):
                inst.run(res)
            status = "passed"
            out_txt = ob.getvalue() + eb.getvalue()
            if res.failures or res.errors:
                status = "failed"
                for _, tb in res.failures + res.errors:
                    out_txt += tb
            elif res.skipped:
                status = "skipped"
                out_txt += str(res.skipped[0][1])
            cases.append({
                "id": f"{rel}::{cname}::{mname}",
                "name": f"{cname}.{mname}",
                "file": fp,
                "status": status,
                "durationMs": int((time.time() - t0) * 1000),
                "output": out_txt,
            })

print(json.dumps({"cases": cases}))
`

func RunTests(root, pyBin, framework, targetFile, testName string) (*TestRunReport, error) {
	if root == "" {
		return nil, errors.New("workspace root is empty")
	}
	fw := strings.ToLower(strings.TrimSpace(framework))
	if fw == "" {
		low := strings.ToLower(targetFile)
		switch {
		case strings.HasSuffix(low, ".go"):
			fw = "go"
		case strings.HasSuffix(low, ".ts") || strings.HasSuffix(low, ".tsx") || strings.HasSuffix(low, ".js"):
			fw = "vitest"
		default:
			fw = "pytest"
		}
	}

	start := time.Now()
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()

	report := &TestRunReport{Framework: fw, Cases: []TestCaseResult{}}

	switch fw {
	case "pytest", "python", "unittest":
		py := resolvePythonBinary(pyBin)
		// Check if pytest is available; if yes run pytest -vv, otherwise run built-in zero-dependency Python test runner!
		hasPytest := exec.CommandContext(ctx, py, "-m", "pytest", "--version").Run() == nil
		if hasPytest && fw != "unittest" {
			args := []string{"-m", "pytest", "-vv", "--tb=short"}
			if targetFile != "" {
				if testName != "" {
					args = append(args, targetFile+"::"+testName)
				} else {
					args = append(args, targetFile)
				}
			} else if testName != "" {
				args = append(args, "-k", testName)
			}
			report.Command = py + " " + strings.Join(args, " ")
			cmd := exec.CommandContext(ctx, py, args...)
			cmd.Dir = root
			cmd.Env = append(os.Environ(), "PYTHONUTF8=1", "PYTHONIOENCODING=utf-8")
			out, _ := cmd.CombinedOutput()
			report.RawOutput = string(out)
			rePyLine := regexp.MustCompile(`^(.+?::.+?)\s+(PASSED|FAILED|SKIPPED|ERROR)\b`)
			for _, line := range strings.Split(report.RawOutput, "\n") {
				if m := rePyLine.FindStringSubmatch(strings.TrimSpace(line)); m != nil {
					st := strings.ToLower(m[2])
					if st == "error" {
						st = "failed"
					}
					parts := strings.Split(m[1], "::")
					name := parts[len(parts)-1]
					fileRel := parts[0]
					report.Cases = append(report.Cases, TestCaseResult{
						ID:     m[1],
						Name:   name,
						File:   filepath.Join(root, filepath.FromSlash(fileRel)),
						Status: st,
						Output: line,
					})
				}
			}
		} else {
			report.Framework = "python-runner"
			report.Command = fmt.Sprintf("%s -m unittest/pytest-compat %s %s", py, filepath.Base(targetFile), testName)
			cmd := exec.CommandContext(ctx, py, "-c", pyBuiltinRunnerScript, root, targetFile, testName)
			cmd.Dir = root
			cmd.Env = append(os.Environ(), "PYTHONUTF8=1", "PYTHONIOENCODING=utf-8")
			out, err := cmd.CombinedOutput()
			report.RawOutput = string(out)
			var parsed struct {
				Cases []TestCaseResult `json:"cases"`
			}
			if jErr := json.Unmarshal(out, &parsed); jErr == nil {
				report.Cases = parsed.Cases
			} else if err != nil {
				return report, fmt.Errorf("python test run failed: %v (%s)", err, string(out))
			}
		}

	case "go":
		pkgDir := "./..."
		if targetFile != "" {
			if relDir, err := filepath.Rel(root, filepath.Dir(targetFile)); err == nil {
				pkgDir = "./" + filepath.ToSlash(relDir)
			}
		}
		args := []string{"test", "-json", pkgDir}
		if testName != "" {
			args = append(args, "-run", "^"+regexp.QuoteMeta(testName)+"$")
		}
		report.Command = "go " + strings.Join(args, " ")
		cmd := exec.CommandContext(ctx, "go", args...)
		cmd.Dir = root
		out, _ := cmd.CombinedOutput()
		report.RawOutput = string(out)
		outputs := map[string]*strings.Builder{}
		for _, line := range strings.Split(string(out), "\n") {
			var ev struct {
				Action  string  `json:"Action"`
				Package string  `json:"Package"`
				Test    string  `json:"Test"`
				Output  string  `json:"Output"`
				Elapsed float64 `json:"Elapsed"`
			}
			if json.Unmarshal([]byte(line), &ev) != nil || ev.Test == "" {
				continue
			}
			key := ev.Package + "::" + ev.Test
			if ev.Action == "output" {
				if outputs[key] == nil {
					outputs[key] = &strings.Builder{}
				}
				outputs[key].WriteString(ev.Output)
			} else if ev.Action == "pass" || ev.Action == "fail" || ev.Action == "skip" {
				st := map[string]string{"pass": "passed", "fail": "failed", "skip": "skipped"}[ev.Action]
				txt := ""
				if outputs[key] != nil {
					txt = outputs[key].String()
				}
				report.Cases = append(report.Cases, TestCaseResult{
					ID:         key,
					Name:       ev.Test,
					Status:     st,
					DurationMs: int64(ev.Elapsed * 1000),
					Output:     txt,
				})
			}
		}

	case "vitest", "jest":
		args := []string{"vitest", "run"}
		if fw == "jest" {
			args = []string{"jest"}
		}
		if targetFile != "" {
			args = append(args, targetFile)
		}
		if testName != "" {
			args = append(args, "-t", testName)
		}
		report.Command = "npx " + strings.Join(args, " ")
		cmd := exec.CommandContext(ctx, "npx", args...)
		cmd.Dir = root
		out, err := cmd.CombinedOutput()
		report.RawOutput = string(out)
		status := "passed"
		if err != nil {
			status = "failed"
		}
		label := "JS/TS Test Suite"
		if testName != "" {
			label = testName
		} else if targetFile != "" {
			label = filepath.Base(targetFile)
		}
		report.Cases = append(report.Cases, TestCaseResult{
			ID: label, Name: label, File: targetFile, Status: status, DurationMs: time.Since(start).Milliseconds(), Output: report.RawOutput,
		})
	default:
		return nil, fmt.Errorf("unsupported test framework: %s", fw)
	}

	for _, c := range report.Cases {
		switch c.Status {
		case "passed":
			report.Passed++
		case "failed", "error":
			report.Failed++
		case "skipped":
			report.Skipped++
		}
	}
	report.DurationMs = time.Since(start).Milliseconds()
	return report, nil
}
