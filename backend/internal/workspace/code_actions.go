package workspace

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

// ==================== JETBRAINS CODE ACTIONS: OPTIMIZE IMPORTS, GENERATE, EXTRACT, QUICK FIXES ====================

var pythonStdlibSet = map[string]bool{
	"abc": true, "argparse": true, "ast": true, "asyncio": true, "base64": true,
	"collections": true, "contextlib": true, "copy": true, "csv": true, "dataclasses": true,
	"datetime": true, "decimal": true, "enum": true, "functools": true, "glob": true,
	"hashlib": true, "hmac": true, "http": true, "importlib": true, "inspect": true,
	"io": true, "itertools": true, "json": true, "logging": true, "math": true,
	"multiprocessing": true, "operator": true, "os": true, "pathlib": true, "pickle": true,
	"platform": true, "pprint": true, "queue": true, "random": true, "re": true,
	"secrets": true, "shutil": true, "signal": true, "socket": true, "sqlite3": true,
	"statistics": true, "string": true, "struct": true, "subprocess": true, "sys": true,
	"tempfile": true, "threading": true, "time": true, "traceback": true, "typing": true,
	"unittest": true, "urllib": true, "uuid": true, "warnings": true, "weakref": true,
	"xml": true, "zipfile": true,
}

var (
	rePyImport     = regexp.MustCompile(`^import\s+([A-Za-z_][A-Za-z0-9_.]*)(?:\s+as\s+([A-Za-z_][A-Za-z0-9_]*))?\s*$`)
	rePyFromImport = regexp.MustCompile(`^from\s+(\.*[A-Za-z0-9_.]*)\s+import\s+(.+)$`)
	reJavaImport   = regexp.MustCompile(`^import\s+(?:static\s+)?([A-Za-z0-9_.*]+)\s*;\s*$`)
	reTSImport     = regexp.MustCompile(`^import\s+(.+?)\s+from\s+['"]([^'"]+)['"]\s*;?\s*$`)
)

func tokenUsedInText(text, ident string) bool {
	if ident == "" || ident == "*" {
		return true
	}
	re := regexp.MustCompile(`\b` + regexp.QuoteMeta(ident) + `\b`)
	return re.MatchString(text)
}

// OptimizeImports removes unused imports and sorts/groups imports (Ctrl+Alt+O / PyCharm PEP8 & IntelliJ style).
func OptimizeImports(lang, content string) (string, int) {
	lines := strings.Split(content, "\n")
	lowLang := strings.ToLower(strings.TrimSpace(lang))

	switch lowLang {
	case "python", "py":
		var headerLines []string
		var importLines []string
		var bodyLines []string
		inHeader := true
		for _, line := range lines {
			trim := strings.TrimSpace(line)
			if inHeader && (trim == "" || strings.HasPrefix(trim, "#") || strings.HasPrefix(trim, `"""`) || strings.HasPrefix(trim, `'''`)) {
				headerLines = append(headerLines, line)
				continue
			}
			if (strings.HasPrefix(line, "import ") || strings.HasPrefix(line, "from ")) && !strings.Contains(line, "(") {
				inHeader = false
				importLines = append(importLines, strings.TrimSpace(line))
				continue
			}
			inHeader = false
			bodyLines = append(bodyLines, line)
		}
		if len(importLines) == 0 {
			return content, 0
		}
		bodyText := strings.Join(bodyLines, "\n")
		var stdlib, thirdParty, local []string
		seen := map[string]bool{}
		removed := 0
		for _, imp := range importLines {
			if seen[imp] {
				removed++
				continue
			}
			seen[imp] = true
			if m := rePyImport.FindStringSubmatch(imp); m != nil {
				mod := m[1]
				alias := m[2]
				checkSym := alias
				if checkSym == "" {
					checkSym = strings.Split(mod, ".")[0]
				}
				if !tokenUsedInText(bodyText, checkSym) {
					removed++
					continue
				}
				rootMod := strings.Split(mod, ".")[0]
				if pythonStdlibSet[rootMod] {
					stdlib = append(stdlib, imp)
				} else {
					thirdParty = append(thirdParty, imp)
				}
			} else if m := rePyFromImport.FindStringSubmatch(imp); m != nil {
				mod := m[1]
				namesRaw := m[2]
				if strings.TrimSpace(namesRaw) != "*" {
					var kept []string
					for _, part := range strings.Split(namesRaw, ",") {
						p := strings.TrimSpace(part)
						if p == "" {
							continue
						}
						sym := p
						if idx := strings.Index(p, " as "); idx > 0 {
							sym = strings.TrimSpace(p[idx+4:])
						}
						if tokenUsedInText(bodyText, sym) {
							kept = append(kept, p)
						} else {
							removed++
						}
					}
					if len(kept) == 0 {
						continue
					}
					imp = fmt.Sprintf("from %s import %s", mod, strings.Join(kept, ", "))
				}
				if strings.HasPrefix(mod, ".") {
					local = append(local, imp)
				} else if pythonStdlibSet[strings.Split(mod, ".")[0]] {
					stdlib = append(stdlib, imp)
				} else {
					thirdParty = append(thirdParty, imp)
				}
			} else {
				thirdParty = append(thirdParty, imp)
			}
		}
		sort.Strings(stdlib)
		sort.Strings(thirdParty)
		sort.Strings(local)

		var groups []string
		if len(stdlib) > 0 {
			groups = append(groups, strings.Join(stdlib, "\n"))
		}
		if len(thirdParty) > 0 {
			groups = append(groups, strings.Join(thirdParty, "\n"))
		}
		if len(local) > 0 {
			groups = append(groups, strings.Join(local, "\n"))
		}
		var outParts []string
		hdr := strings.TrimRight(strings.Join(headerLines, "\n"), "\n")
		if hdr != "" {
			outParts = append(outParts, hdr)
		}
		if len(groups) > 0 {
			outParts = append(outParts, strings.Join(groups, "\n\n"))
		}
		body := strings.TrimLeft(strings.Join(bodyLines, "\n"), "\n")
		if body != "" {
			outParts = append(outParts, body)
		}
		return strings.Join(outParts, "\n\n"), removed

	case "java":
		var pkgLines, impLines, bodyLines []string
		for _, line := range lines {
			trim := strings.TrimSpace(line)
			if strings.HasPrefix(trim, "package ") && len(impLines) == 0 && len(bodyLines) == 0 {
				pkgLines = append(pkgLines, line)
			} else if reJavaImport.MatchString(trim) {
				impLines = append(impLines, trim)
			} else {
				bodyLines = append(bodyLines, line)
			}
		}
		if len(impLines) == 0 {
			return content, 0
		}
		bodyText := strings.Join(bodyLines, "\n")
		var kept []string
		seen := map[string]bool{}
		removed := 0
		for _, imp := range impLines {
			if seen[imp] {
				removed++
				continue
			}
			seen[imp] = true
			if m := reJavaImport.FindStringSubmatch(imp); m != nil {
				parts := strings.Split(m[1], ".")
				sym := parts[len(parts)-1]
				if sym != "*" && !tokenUsedInText(bodyText, sym) {
					removed++
					continue
				}
			}
			kept = append(kept, imp)
		}
		sort.Strings(kept)
		var out []string
		if len(pkgLines) > 0 {
			out = append(out, strings.Join(pkgLines, "\n"))
		}
		if len(kept) > 0 {
			out = append(out, strings.Join(kept, "\n"))
		}
		out = append(out, strings.TrimLeft(strings.Join(bodyLines, "\n"), "\n"))
		return strings.Join(out, "\n\n"), removed

	case "typescript", "javascript", "typescriptreact", "javascriptreact", "ts", "tsx", "js", "jsx":
		var impLines, bodyLines []string
		for _, line := range lines {
			trim := strings.TrimSpace(line)
			if reTSImport.MatchString(trim) && !strings.Contains(trim, "\n") {
				impLines = append(impLines, line)
			} else {
				bodyLines = append(bodyLines, line)
			}
		}
		if len(impLines) == 0 {
			return content, 0
		}
		bodyText := strings.Join(bodyLines, "\n")
		var kept []string
		removed := 0
		for _, imp := range impLines {
			trim := strings.TrimSpace(imp)
			m := reTSImport.FindStringSubmatch(trim)
			if m == nil {
				kept = append(kept, imp)
				continue
			}
			clause := strings.TrimSpace(m[1])
			// Keep default/namespace imports unless provably unused
			if strings.HasPrefix(clause, "{") && strings.HasSuffix(clause, "}") {
				inner := strings.TrimSpace(clause[1 : len(clause)-1])
				var usedSpecs []string
				for _, sp := range strings.Split(inner, ",") {
					sp = strings.TrimSpace(sp)
					if sp == "" {
						continue
					}
					sym := strings.TrimPrefix(sp, "type ")
					if idx := strings.Index(sym, " as "); idx > 0 {
						sym = strings.TrimSpace(sym[idx+4:])
					}
					if tokenUsedInText(bodyText, strings.TrimSpace(sym)) {
						usedSpecs = append(usedSpecs, sp)
					} else {
						removed++
					}
				}
				if len(usedSpecs) == 0 {
					continue
				}
				kept = append(kept, fmt.Sprintf("import { %s } from '%s';", strings.Join(usedSpecs, ", "), m[2]))
			} else {
				kept = append(kept, imp)
			}
		}
		sort.Strings(kept)
		return strings.Join(kept, "\n") + "\n\n" + strings.TrimLeft(strings.Join(bodyLines, "\n"), "\n"), removed
	}
	return content, 0
}

// GenerateCode implements JetBrains Alt+Insert / Cmd+N "Generate..." code generators for Python, Java, TS/JS.
func GenerateCode(lang, content string, line int, kind string) (string, int, error) {
	lines := strings.Split(content, "\n")
	if line < 1 {
		line = 1
	}
	if line > len(lines) {
		line = len(lines)
	}
	lowLang := strings.ToLower(strings.TrimSpace(lang))
	lowKind := strings.ToLower(strings.TrimSpace(kind))

	insertAt := func(idx int, snippet string) (string, int) {
		if idx < 0 {
			idx = 0
		}
		if idx > len(lines) {
			idx = len(lines)
		}
		snipLines := strings.Split(snippet, "\n")
		out := make([]string, 0, len(lines)+len(snipLines))
		out = append(out, lines[:idx]...)
		out = append(out, snipLines...)
		out = append(out, lines[idx:]...)
		return strings.Join(out, "\n"), idx + 1
	}

	switch lowLang {
	case "python", "py":
		switch lowKind {
		case "docstring":
			// Look at current or preceding def/class line
			defIdx := line - 1
			for i := line - 1; i >= 0 && i >= line-5; i-- {
				if strings.HasPrefix(strings.TrimSpace(lines[i]), "def ") || strings.HasPrefix(strings.TrimSpace(lines[i]), "async def ") || strings.HasPrefix(strings.TrimSpace(lines[i]), "class ") {
					defIdx = i
					break
				}
			}
			defLine := lines[defIdx]
			indent := defLine[:len(defLine)-len(strings.TrimLeft(defLine, " \t"))] + "    "
			var params []string
			if m := regexp.MustCompile(`\(([^)]*)\)`).FindStringSubmatch(defLine); m != nil {
				for _, p := range strings.Split(m[1], ",") {
					p = strings.TrimSpace(strings.Split(strings.Split(p, ":")[0], "=")[0])
					if p != "" && p != "self" && p != "cls" {
						params = append(params, p)
					}
				}
			}
			var doc []string
			doc = append(doc, indent+`"""Summary description.`)
			if len(params) > 0 {
				doc = append(doc, "", indent+"Args:")
				for _, p := range params {
					doc = append(doc, fmt.Sprintf("%s    %s: Description.", indent, p))
				}
			}
			doc = append(doc, "", indent+"Returns:", indent+"    Result description.", indent+`"""`)
			res, ln := insertAt(defIdx+1, strings.Join(doc, "\n"))
			return res, ln, nil

		case "init":
			// Collect annotated class attributes near cursor
			reField := regexp.MustCompile(`^\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*([A-Za-z0-9_\[\], |]+)`)
			var fields [][2]string
			for _, l := range lines {
				if m := reField.FindStringSubmatch(l); m != nil {
					fields = append(fields, [2]string{m[1], strings.TrimSpace(m[2])})
				}
			}
			var sig []string
			var body []string
			sig = append(sig, "self")
			for _, f := range fields {
				sig = append(sig, fmt.Sprintf("%s: %s", f[0], f[1]))
				body = append(body, fmt.Sprintf("        self.%s = %s", f[0], f[0]))
			}
			if len(body) == 0 {
				body = append(body, "        pass")
			}
			snip := fmt.Sprintf("    def __init__(%s) -> None:\n%s", strings.Join(sig, ", "), strings.Join(body, "\n"))
			res, ln := insertAt(line, snip)
			return res, ln, nil

		case "repr":
			snip := "    def __repr__(self) -> str:\n        return f\"{self.__class__.__name__}({self.__dict__!r})\""
			res, ln := insertAt(line, snip)
			return res, ln, nil

		case "main":
			snip := "\nif __name__ == \"__main__\":\n    main()\n"
			res, ln := insertAt(len(lines), snip)
			return res, ln, nil
		}

	case "java":
		reJavaField := regexp.MustCompile(`^\s*(?:private|protected|public)\s+(?:final\s+)?([A-Za-z0-9_<>\[\]]+)\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*;`)
		reJavaClass := regexp.MustCompile(`class\s+([A-Za-z_][A-Za-z0-9_]*)`)
		clsName := "MyClass"
		if m := reJavaClass.FindStringSubmatch(content); m != nil {
			clsName = m[1]
		}
		var fields [][2]string
		for _, l := range lines {
			if m := reJavaField.FindStringSubmatch(l); m != nil {
				fields = append(fields, [2]string{m[1], m[2]})
			}
		}
		switch lowKind {
		case "getters-setters":
			var sb strings.Builder
			for _, f := range fields {
				capName := strings.ToUpper(f[1][:1]) + f[1][1:]
				sb.WriteString(fmt.Sprintf("\n    public %s get%s() {\n        return this.%s;\n    }\n", f[0], capName, f[1]))
				sb.WriteString(fmt.Sprintf("\n    public void set%s(%s %s) {\n        this.%s = %s;\n    }\n", capName, f[0], f[1], f[1], f[1]))
			}
			if sb.Len() == 0 {
				sb.WriteString("\n    // No class fields detected\n")
			}
			res, ln := insertAt(line, sb.String())
			return res, ln, nil

		case "constructor":
			var params, assigns []string
			for _, f := range fields {
				params = append(params, f[0]+" "+f[1])
				assigns = append(assigns, fmt.Sprintf("        this.%s = %s;", f[1], f[1]))
			}
			snip := fmt.Sprintf("\n    public %s(%s) {\n%s\n    }\n", clsName, strings.Join(params, ", "), strings.Join(assigns, "\n"))
			res, ln := insertAt(line, snip)
			return res, ln, nil

		case "tostring":
			var parts []string
			for _, f := range fields {
				parts = append(parts, fmt.Sprintf("\"%s=\" + %s", f[1], f[1]))
			}
			expr := `"` + clsName + `{}"`
			if len(parts) > 0 {
				expr = fmt.Sprintf(`"%s{" + %s + "}"`, clsName, strings.Join(parts, ` + ", " + `))
			}
			snip := fmt.Sprintf("\n    @Override\n    public String toString() {\n        return %s;\n    }\n", expr)
			res, ln := insertAt(line, snip)
			return res, ln, nil

		case "equals-hashcode":
			snip := fmt.Sprintf("\n    @Override\n    public boolean equals(Object o) {\n        if (this == o) return true;\n        if (o == null || getClass() != o.getClass()) return false;\n        return java.util.Objects.equals(toString(), o.toString());\n    }\n\n    @Override\n    public int hashCode() {\n        return java.util.Objects.hash(toString());\n    }\n")
			res, ln := insertAt(line, snip)
			return res, ln, nil
		}

	default: // TypeScript / JavaScript / Go fallback
		switch lowKind {
		case "docstring", "jsdoc":
			snip := "/**\n * Description.\n * @returns Result\n */"
			res, ln := insertAt(line-1, snip)
			return res, ln, nil
		case "constructor":
			snip := "  constructor() {\n    // TODO: initialize\n  }"
			res, ln := insertAt(line, snip)
			return res, ln, nil
		case "interface":
			snip := "export interface NewModel {\n  id: string;\n  name: string;\n}"
			res, ln := insertAt(line, snip)
			return res, ln, nil
		}
	}
	return "", 0, fmt.Errorf("unsupported generator %q for language %q", kind, lang)
}

// ExtractVariable extracts selected expression into a local variable on the preceding line (Ctrl+Alt+V).
func ExtractVariable(lang, content string, startLine, startCol, endLine, endCol int, varName string) (string, error) {
	if strings.TrimSpace(varName) == "" {
		varName = "extracted"
	}
	lines := strings.Split(content, "\n")
	if startLine < 1 || startLine > len(lines) || endLine < startLine || endLine > len(lines) {
		return "", errors.New("selection out of bounds")
	}
	if startLine != endLine {
		return "", errors.New("extract variable supports single-line expressions")
	}
	l := lines[startLine-1]
	s0 := utf16ColToByteOffset(l, startCol)
	e0 := utf16ColToByteOffset(l, endCol)
	if e0 > len(l) || e0 <= s0 {
		return "", errors.New("please select an expression first")
	}
	expr := strings.TrimSpace(l[s0:e0])
	if expr == "" {
		return "", errors.New("empty selection")
	}
	indent := l[:len(l)-len(strings.TrimLeft(l, " \t"))]
	lowLang := strings.ToLower(lang)
	decl := fmt.Sprintf("%sconst %s = %s;", indent, varName, expr)
	switch lowLang {
	case "python", "py":
		decl = fmt.Sprintf("%s%s = %s", indent, varName, expr)
	case "go":
		decl = fmt.Sprintf("%s%s := %s", indent, varName, expr)
	case "java":
		decl = fmt.Sprintf("%svar %s = %s;", indent, varName, expr)
	}
	lines[startLine-1] = l[:s0] + varName + l[e0:]
	out := make([]string, 0, len(lines)+1)
	out = append(out, lines[:startLine-1]...)
	out = append(out, decl)
	out = append(out, lines[startLine-1:]...)
	return strings.Join(out, "\n"), nil
}

// utf16ColToByteOffset converts a 1-based Monaco UTF-16 column index into a safe UTF-8 byte index in s.
func utf16ColToByteOffset(s string, col1Based int) int {
	if col1Based <= 1 {
		return 0
	}
	targetUnits := col1Based - 1
	units := 0
	for byteIdx, r := range s {
		if units >= targetUnits {
			return byteIdx
		}
		if r > 0xFFFF {
			units += 2
		} else {
			units++
		}
	}
	return len(s)
}

func insertPythonTopImport(content string, importStmt string) string {
	lines := strings.Split(content, "\n")
	insertAt := 0
	i := 0
	// 1. Skip shebang & PEP-263 encoding comments
	for i < len(lines) && i < 3 {
		t := strings.TrimSpace(lines[i])
		if strings.HasPrefix(t, "#!") || (strings.HasPrefix(t, "#") && strings.Contains(t, "coding")) {
			i++
			insertAt = i
			continue
		}
		break
	}
	// 2. Skip blank lines & module docstring (`"""..."""` or `'''...'''`)
	for i < len(lines) && strings.TrimSpace(lines[i]) == "" {
		i++
	}
	if i < len(lines) {
		t := strings.TrimSpace(lines[i])
		for _, q := range []string{`"""`, `'''`} {
			if strings.HasPrefix(t, q) {
				rest := t[3:]
				if strings.Contains(rest, q) {
					i++
					insertAt = i
				} else {
					i++
					for i < len(lines) {
						if strings.Contains(lines[i], q) {
							i++
							insertAt = i
							break
						}
						i++
					}
				}
				break
			}
		}
	}
	// 3. Always place after `from __future__ import ...`
	for j := insertAt; j < len(lines); j++ {
		t := strings.TrimSpace(lines[j])
		if t == "" || strings.HasPrefix(t, "#") {
			continue
		}
		if strings.HasPrefix(t, "from __future__ import") {
			insertAt = j + 1
			continue
		}
		break
	}
	out := make([]string, 0, len(lines)+1)
	out = append(out, lines[:insertAt]...)
	out = append(out, importStmt)
	out = append(out, lines[insertAt:]...)
	return strings.Join(out, "\n")
}

// ExtractMethod extracts selected block of lines into a new helper method/function (Ctrl+Alt+M).
func ExtractMethod(lang, content string, startLine, endLine int, methodName string) (string, error) {
	if strings.TrimSpace(methodName) == "" {
		methodName = "extracted_helper"
	}
	lines := strings.Split(content, "\n")
	if startLine < 1 || endLine > len(lines) || endLine < startLine {
		return "", errors.New("invalid line range")
	}
	block := lines[startLine-1 : endLine]
	first := block[0]
	indent := first[:len(first)-len(strings.TrimLeft(first, " \t"))]
	lowLang := strings.ToLower(lang)

	var callLine, fnDef string
	var bodyLines []string
	for _, bl := range block {
		trimmed := strings.TrimPrefix(bl, indent)
		bodyLines = append(bodyLines, "    "+trimmed)
	}
	switch lowLang {
	case "python", "py":
		callLine = fmt.Sprintf("%s%s()", indent, methodName)
		fnDef = fmt.Sprintf("\n\ndef %s():\n%s\n", methodName, strings.Join(bodyLines, "\n"))
	case "go":
		callLine = fmt.Sprintf("%s%s()", indent, methodName)
		fnDef = fmt.Sprintf("\n\nfunc %s() {\n%s\n}\n", methodName, strings.Join(bodyLines, "\n"))
	case "java":
		callLine = fmt.Sprintf("%s%s();", indent, methodName)
		fnDef = fmt.Sprintf("\n    private void %s() {\n%s\n    }\n", methodName, strings.Join(bodyLines, "\n"))
	default:
		callLine = fmt.Sprintf("%s%s();", indent, methodName)
		fnDef = fmt.Sprintf("\n\nfunction %s() {\n%s\n}\n", methodName, strings.Join(bodyLines, "\n"))
	}

	out := make([]string, 0, len(lines))
	out = append(out, lines[:startLine-1]...)
	out = append(out, callLine)
	out = append(out, lines[endLine:]...)
	return strings.Join(out, "\n") + fnDef, nil
}

// QuickFixItem represents an Alt+Enter JetBrains Intention Action / Quick Fix.
type QuickFixItem struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Kind        string `json:"kind"` // "edit" | "action" | "command"
	NewContent  string `json:"newContent,omitempty"`
	Action      string `json:"action,omitempty"`
	Command     string `json:"command,omitempty"`
	Description string `json:"description,omitempty"`
}

func ComputeQuickFixes(lang, content string, line int, diags []map[string]any) []QuickFixItem {
	lines := strings.Split(content, "\n")
	if line < 1 || line > len(lines) {
		line = 1
	}
	curLine := lines[line-1]
	lowLang := strings.ToLower(strings.TrimSpace(lang))
	var fixes []QuickFixItem

	// 1. Optimize Imports if imports exist
	if opt, removed := OptimizeImports(lowLang, content); opt != content {
		title := "Optimize Imports (排序并整理导入)"
		if removed > 0 {
			title = fmt.Sprintf("Optimize Imports (移除 %d 个未使用导入并排序)", removed)
		}
		fixes = append(fixes, QuickFixItem{
			ID: "optimize-imports", Title: title, Kind: "edit", NewContent: opt,
		})
	}

	// 2. Python Alt+Enter intentions
	if lowLang == "python" || lowLang == "py" {
		// Detect unresolved stdlib module reference on current line (e.g., json.dumps / Path(...) / re.match)
		reModRef := regexp.MustCompile(`\b([a-z_][a-z0-9_]*)\.[A-Za-z_]`)
		for _, m := range reModRef.FindAllStringSubmatch(curLine, -1) {
			mod := m[1]
			if pythonStdlibSet[mod] && !strings.Contains(content, "import "+mod) {
				fixes = append(fixes, QuickFixItem{
					ID:         "import-" + mod,
					Title:      fmt.Sprintf("Import '%s' (自动添加 import %s)", mod, mod),
					Kind:       "edit",
					NewContent: insertPythonTopImport(content, "import "+mod),
				})
			}
		}
		if strings.HasPrefix(strings.TrimSpace(curLine), "def ") {
			if gen, _, err := GenerateCode("python", content, line, "docstring"); err == nil {
				fixes = append(fixes, QuickFixItem{
					ID: "py-docstring", Title: "Insert documentation string stub (生成 Python Docstring)", Kind: "edit", NewContent: gen,
				})
			}
			if !strings.Contains(curLine, "->") && strings.HasSuffix(strings.TrimSpace(curLine), ":") {
				updated := append([]string{}, lines...)
				idxColon := strings.LastIndex(curLine, ":")
				updated[line-1] = curLine[:idxColon] + " -> Any:"
				fixes = append(fixes, QuickFixItem{
					ID: "py-return-hint", Title: "Add return type annotation (-> Any)", Kind: "edit", NewContent: strings.Join(updated, "\n"),
				})
			}
		}
		if strings.TrimSpace(curLine) != "" {
			indent := curLine[:len(curLine)-len(strings.TrimLeft(curLine, " \t"))]
			updated := make([]string, 0, len(lines)+3)
			updated = append(updated, lines[:line-1]...)
			updated = append(updated, indent+"try:", indent+"    "+strings.TrimSpace(curLine), indent+"except Exception as exc:", indent+"    raise exc")
			updated = append(updated, lines[line:]...)
			fixes = append(fixes, QuickFixItem{
				ID: "py-try-except", Title: "Surround with try / except", Kind: "edit", NewContent: strings.Join(updated, "\n"),
			})
			noqa := append([]string{}, lines...)
			noqa[line-1] = curLine + "  # noqa"
			fixes = append(fixes, QuickFixItem{
				ID: "py-noqa", Title: "Suppress inspection for line (# noqa)", Kind: "edit", NewContent: strings.Join(noqa, "\n"),
			})
		}
		for _, d := range diags {
			msg := fmt.Sprintf("%v", d["message"])
			if m := regexp.MustCompile(`No module named ['"]([^'"]+)['"]`).FindStringSubmatch(msg); m != nil {
				fixes = append(fixes, QuickFixItem{
					ID:      "pip-install-" + m[1],
					Title:   fmt.Sprintf("Install package '%s' via pip", m[1]),
					Kind:    "command",
					Command: "pip install " + m[1],
				})
			}
		}
	} else {
		// Java / TS / JS / Go generic intentions
		if strings.TrimSpace(curLine) != "" {
			indent := curLine[:len(curLine)-len(strings.TrimLeft(curLine, " \t"))]
			updated := make([]string, 0, len(lines)+3)
			updated = append(updated, lines[:line-1]...)
			updated = append(updated, indent+"try {", indent+"  "+strings.TrimSpace(curLine), indent+"} catch (err) {", indent+"  throw err;", indent+"}")
			updated = append(updated, lines[line:]...)
			fixes = append(fixes, QuickFixItem{
				ID: "wrap-try-catch", Title: "Surround with try / catch", Kind: "edit", NewContent: strings.Join(updated, "\n"),
			})
		}
	}

	// Always offer AI Quick Fix (JoyCode / AI Hub) as last option just like IntelliJ AI Assistant
	fixes = append(fixes, QuickFixItem{
		ID: "ai-fix-line", Title: "AI / JoyCode: 修复或优化当前代码", Kind: "action", Action: "ai-fix",
	})
	return fixes
}

// ==================== CLICKABLE GREEN PLAY GUTTER RUN TARGETS ====================

type GutterRunItem struct {
	Line      int      `json:"line"`
	Label     string   `json:"label"`
	Kind      string   `json:"kind"` // "run" | "test" | "npm" | "spring"
	Framework string   `json:"framework,omitempty"`
	Command   string   `json:"command"`
	Args      []string `json:"args"`
	TestName  string   `json:"testName,omitempty"`
}

var (
	reGutterPyMain      = regexp.MustCompile(`^\s*if\s+__name__\s*==\s*["']__main__["']\s*:`)
	reGutterPyDefTest   = regexp.MustCompile(`^\s*def\s+(test_[A-Za-z0-9_]+)\s*\(`)
	reGutterPyClsTest   = regexp.MustCompile(`^class\s+(Test[A-Za-z0-9_]+)\b`)
	reGutterJavaMain    = regexp.MustCompile(`public\s+static\s+void\s+main\s*\(`)
	reGutterJavaSpring  = regexp.MustCompile(`@SpringBootApplication\b`)
	reGutterJavaTest    = regexp.MustCompile(`^\s*@Test\b`)
	reGutterGoMain      = regexp.MustCompile(`^func\s+main\s*\(`)
	reGutterGoTest      = regexp.MustCompile(`^func\s+(Test[A-Za-z0-9_]+)\s*\(`)
	reGutterJSSpec      = regexp.MustCompile(`^\s*(?:describe|it|test)\s*\(\s*["'\x60]([^"'\x60]+)["'\x60]`)
	reGutterPkgScriptLn = regexp.MustCompile(`^\s*"([A-Za-z0-9_:.\-]+)"\s*:\s*"([^"]+)"`)
)

func ComputeGutterRunTargets(wsRoot, absPath, relPath, content string) []GutterRunItem {
	var items []GutterRunItem
	lines := strings.Split(content, "\n")
	base := strings.ToLower(filepath.Base(absPath))
	ext := strings.ToLower(filepath.Ext(base))

	if base == "package.json" {
		// Parse scripts map and match line numbers
		var pkg struct {
			Scripts map[string]string `json:"scripts"`
		}
		if json.Unmarshal([]byte(content), &pkg) == nil && len(pkg.Scripts) > 0 {
			inScripts := false
			for idx, line := range lines {
				if strings.Contains(line, `"scripts"`) {
					inScripts = true
					continue
				}
				if inScripts {
					if strings.Contains(line, "}") {
						inScripts = false
						continue
					}
					if m := reGutterPkgScriptLn.FindStringSubmatch(line); m != nil {
						if _, ok := pkg.Scripts[m[1]]; ok {
							items = append(items, GutterRunItem{
								Line:    idx + 1,
								Label:   "Run npm script '" + m[1] + "'",
								Kind:    "npm",
								Command: "npm",
								Args:    []string{"run", m[1]},
							})
						}
					}
				}
			}
		}
		return items
	}

	switch ext {
	case ".py":
		for idx, line := range lines {
			ln := idx + 1
			if reGutterPyMain.MatchString(line) {
				items = append(items, GutterRunItem{
					Line:    ln,
					Label:   "Run '" + filepath.Base(absPath) + "'",
					Kind:    "run",
					Command: "python3",
					Args:    []string{absPath},
				})
			} else if m := reGutterPyDefTest.FindStringSubmatch(line); m != nil {
				items = append(items, GutterRunItem{
					Line:      ln,
					Label:     "Run pytest '" + m[1] + "'",
					Kind:      "test",
					Framework: "pytest",
					Command:   "python3",
					Args:      []string{"-m", "pytest", absPath + "::" + m[1]},
					TestName:  m[1],
				})
			} else if m := reGutterPyClsTest.FindStringSubmatch(line); m != nil {
				items = append(items, GutterRunItem{
					Line:      ln,
					Label:     "Run test class '" + m[1] + "'",
					Kind:      "test",
					Framework: "pytest",
					Command:   "python3",
					Args:      []string{"-m", "pytest", absPath + "::" + m[1]},
					TestName:  m[1],
				})
			}
		}

	case ".go":
		pkgArg := "."
		if wsRoot != "" {
			if r, err := filepath.Rel(wsRoot, filepath.Dir(absPath)); err == nil {
				pkgArg = "./" + filepath.ToSlash(r)
			}
		}
		for idx, line := range lines {
			ln := idx + 1
			if reGutterGoMain.MatchString(line) {
				items = append(items, GutterRunItem{
					Line:    ln,
					Label:   "Run go main()",
					Kind:    "run",
					Command: "go",
					Args:    []string{"run", absPath},
				})
			} else if m := reGutterGoTest.FindStringSubmatch(line); m != nil {
				items = append(items, GutterRunItem{
					Line:      ln,
					Label:     "Run Go test '" + m[1] + "'",
					Kind:      "test",
					Framework: "go",
					Command:   "go",
					Args:      []string{"test", "-v", pkgArg, "-run", "^" + m[1] + "$"},
					TestName:  m[1],
				})
			}
		}

	case ".java":
		nearestPom := ""
		for cur := filepath.Dir(absPath); cur != "" && cur != "/" && len(cur) > 3; cur = filepath.Dir(cur) {
			cand := filepath.Join(cur, "pom.xml")
			if st, err := os.Stat(cand); err == nil && !st.IsDir() {
				nearestPom = cand
				break
			}
			if cur == filepath.Dir(cur) {
				break
			}
		}
		mvnPrefix := []string{}
		if nearestPom != "" {
			mvnPrefix = []string{"-f", nearestPom}
		}
		reJavaMethodDecl := regexp.MustCompile(`\b(?:public|protected|private)?\s*(?:void|[A-Za-z0-9_<>\[\]]+)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(`)
		clsBase := strings.TrimSuffix(filepath.Base(absPath), ".java")
		for idx, line := range lines {
			ln := idx + 1
			if reGutterJavaSpring.MatchString(line) {
				items = append(items, GutterRunItem{
					Line:    ln,
					Label:   "Run Spring Boot Application",
					Kind:    "spring",
					Command: "mvn",
					Args:    append(append([]string{}, mvnPrefix...), "spring-boot:run"),
				})
			} else if reGutterJavaMain.MatchString(line) {
				items = append(items, GutterRunItem{
					Line:    ln,
					Label:   "Run Java main()",
					Kind:    "run",
					Command: "mvn",
					Args:    append(append([]string{}, mvnPrefix...), "compile", "exec:java"),
				})
			} else if reGutterJavaTest.MatchString(line) {
				methodName := ""
				for look := idx; look < len(lines) && look <= idx+4; look++ {
					if mm := reJavaMethodDecl.FindStringSubmatch(lines[look]); mm != nil && mm[1] != "if" && mm[1] != "for" {
						methodName = mm[1]
						break
					}
				}
				target := clsBase
				label := "Run JUnit @Test"
				if methodName != "" {
					target = clsBase + "#" + methodName
					label = "Run '" + methodName + "()'"
				}
				items = append(items, GutterRunItem{
					Line:      ln,
					Label:     label,
					Kind:      "test",
					Framework: "junit",
					Command:   "mvn",
					Args:      append(append([]string{}, mvnPrefix...), "test", "-Dtest="+target),
					TestName:  target,
				})
			}
		}

	case ".ts", ".tsx", ".js", ".jsx":
		for idx, line := range lines {
			if m := reGutterJSSpec.FindStringSubmatch(line); m != nil {
				items = append(items, GutterRunItem{
					Line:      idx + 1,
					Label:     "Run test '" + m[1] + "'",
					Kind:      "test",
					Framework: "vitest",
					Command:   "npx",
					Args:      []string{"vitest", "run", absPath, "-t", m[1]},
					TestName:  m[1],
				})
			}
		}

	case ".http", ".rest":
		reHTTPMethod := regexp.MustCompile(`^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\S+)`)
		for idx, line := range lines {
			t := strings.TrimSpace(line)
			if m := reHTTPMethod.FindStringSubmatch(t); m != nil {
				items = append(items, GutterRunItem{
					Line:    idx + 1,
					Label:   "Send HTTP " + m[1] + " " + m[2],
					Kind:    "http",
					Command: "__http_exec__",
					Args:    []string{fmt.Sprintf("%d", idx+1)},
				})
			}
		}
	}

	if items == nil {
		items = []GutterRunItem{}
	}
	return items
}
