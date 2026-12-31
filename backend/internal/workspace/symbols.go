package workspace

import (
	"bufio"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
)

type Symbol struct {
	Name      string `json:"name"`
	Kind      string `json:"kind"` // class, interface, method, function, field, struct, enum, heading, tag, table, mapper
	Detail    string `json:"detail,omitempty"`
	Preview   string `json:"preview,omitempty"`
	Path      string `json:"path"`
	RelPath   string `json:"relPath"`
	Line      int    `json:"line"`
	Column    int    `json:"column"`
	Container string `json:"container,omitempty"`
	Package   string `json:"package,omitempty"`
	FullName  string `json:"fullName,omitempty"`
}

// DefinitionQuery carries full editor cursor context (including optional unsaved buffer content)
// for accurate Go-to-Declaration / Go-to-Implementation across macOS, Windows, and Linux.
type DefinitionQuery struct {
	Word     string `json:"word"`
	FromPath string `json:"from"`
	Line     int    `json:"line"`
	Column   int    `json:"column"`
	Content  string `json:"content,omitempty"`
}

// sameAbsPath compares two file paths reliably across macOS (/var vs /private/var symlinks),
// Windows (case-insensitive & slash differences), and Linux.
func sameAbsPath(a, b string) bool {
	if a == "" || b == "" {
		return false
	}
	na := filepath.ToSlash(filepath.Clean(a))
	nb := filepath.ToSlash(filepath.Clean(b))
	if runtime.GOOS == "windows" {
		if strings.EqualFold(na, nb) {
			return true
		}
	} else if na == nb {
		return true
	}
	if ea, err := filepath.EvalSymlinks(a); err == nil {
		if eb, err2 := filepath.EvalSymlinks(b); err2 == nil {
			nea := filepath.ToSlash(filepath.Clean(ea))
			neb := filepath.ToSlash(filepath.Clean(eb))
			if runtime.GOOS == "windows" {
				return strings.EqualFold(nea, neb)
			}
			return nea == neb
		}
	}
	return false
}

// GutterNavItem describes an IntelliJ-style clickable gutter navigation icon (↓ implementations / ↑ super).
type GutterNavItem struct {
	Line      int      `json:"line"`
	Direction string   `json:"direction"` // "implementations" (↓) or "super" (↑)
	Symbol    string   `json:"symbol"`
	Tooltip   string   `json:"tooltip"`
	Targets   []Symbol `json:"targets"`
}

var (
	reJavaClass       = regexp.MustCompile(`^\s*(?:(?:public|protected|private|abstract|final|static|sealed|non-sealed|strictfp|open|data|internal|value)\s+)*(class|interface|enum|record|@interface)\s+([A-Za-z_$][A-Za-z0-9_$]*)`)
	reKotlinType      = regexp.MustCompile(`^\s*(?:(?:public|private|protected|internal|open|abstract|sealed|data|inner|enum|annotation|value|final)\s+)*(class|interface|object)\s+([A-Za-z_][A-Za-z0-9_]*)`)
	reKotlinFun       = regexp.MustCompile(`^\s*(?:(?:public|private|protected|internal|open|override|abstract|suspend|inline|operator|infix|tailrec|external|actual|expect|final)\s+)*fun\s+(?:<[^>]*>\s+)?(?:[A-Za-z0-9_$.<>?]+\.)?([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)`)
	reJavaField       = regexp.MustCompile(`^\s*(?:(?:public|protected|private|static|final|volatile|transient)\s+)*([A-Za-z_$][A-Za-z0-9_$<>\[\],\?\s\.]*?)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*(?:=|;)`)
	reJavaPkgLine     = regexp.MustCompile(`^\s*package\s+([A-Za-z0-9_.]+)\s*;?`)
	reJavaImpLine     = regexp.MustCompile(`^\s*import\s+(static\s+)?([A-Za-z0-9_.*]+)\s*;?`)
	rePyClass         = regexp.MustCompile(`^(\s*)class\s+([A-Za-z_][A-Za-z0-9_]*)`)
	rePyDef           = regexp.MustCompile(`^(\s*)(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(`)
	reTSClass         = regexp.MustCompile(`^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(abstract\s+)?(class|interface|type|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)`)
	reTSFunc          = regexp.MustCompile(`^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]*>)?\s*\(([^)]*)`)
	reTSConstFnStart  = regexp.MustCompile(`^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=\s*(.*)$`)
	reTSConstFn       = regexp.MustCompile(`^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:<[^>]*>\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>`)
	reTSMethod        = regexp.MustCompile(`^\s*(?:(?:public|private|protected|static|async|readonly|abstract|override|get|set)\s+)*([a-zA-Z_$][a-zA-Z0-9_$]*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)\s*(?::\s*[^;]+)?\s*[\{;]`)
	reTSArrowProp     = regexp.MustCompile(`^\s*(?:(?:public|private|protected|static|readonly|override)\s+)*([a-zA-Z_$][a-zA-Z0-9_$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:<[^>]*>\s*)?\(([^)]*)\)\s*(?::[^=]+)?=>`)
	reGoType          = regexp.MustCompile(`^\s*type\s+([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?\s+(struct|interface|\S+)`)
	reGoFunc          = regexp.MustCompile(`^\s*func\s+(?:\(\s*[A-Za-z0-9_]*\s+\*?([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?\s*\)\s+)?([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?\s*\(([^)]*)`)
	reGoIfaceMeth     = regexp.MustCompile(`^\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)`)
	reRustItem        = regexp.MustCompile(`^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(struct|enum|trait|fn|mod|type)\s+([A-Za-z_][A-Za-z0-9_]*)`)
	reRustImpl        = regexp.MustCompile(`^\s*impl(?:\s*<[^>]*>)?\s+(?:([A-Za-z0-9_:]+)(?:<[^>]*>)?\s+for\s+)?([A-Za-z_][A-Za-z0-9_]*)`)
	reCFunc           = regexp.MustCompile(`^\s*(?:(?:static|inline|extern|virtual|constexpr|consteval|explicit|friend|unsigned|signed|struct|enum|typename|template\s*<[^>]*>)\s+)*[A-Za-z_][A-Za-z0-9_:<>*&\s]*\b(?:([A-Za-z_][A-Za-z0-9_]*)::)?([A-Za-z_~][A-Za-z0-9_]*)\s*\(([^;{}]*)\)\s*(?:const\s*)?(?:noexcept\s*)?(?:override\s*)?(?:final\s*)?\{`)
	reCType           = regexp.MustCompile(`^\s*(?:typedef\s+)?(class|struct|enum|union|namespace)\s+(?:class\s+)?([A-Za-z_][A-Za-z0-9_]*)`)
	reCSharpType      = regexp.MustCompile(`^\s*(?:(?:public|private|protected|internal|static|abstract|sealed|partial|readonly|ref)\s+)*(class|interface|struct|record|enum)\s+([A-Za-z_][A-Za-z0-9_]*)`)
	reCSharpMethod    = regexp.MustCompile(`^\s*(?:(?:public|private|protected|internal|static|virtual|override|abstract|async|sealed|extern|unsafe|new|partial)\s+)+[A-Za-z_][A-Za-z0-9_<>\[\],\?\.\s]*\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)\s*(?:where\b[^{;]*)?(?:\{|=>|;)`)
	rePHPType         = regexp.MustCompile(`^\s*(?:(?:abstract|final|readonly)\s+)*(class|interface|trait|enum)\s+([A-Za-z_][A-Za-z0-9_]*)`)
	rePHPFunc         = regexp.MustCompile(`^\s*(?:(?:public|protected|private|static|final|abstract)\s+)*function\s+&?\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)`)
	reRubyType        = regexp.MustCompile(`^\s*(class|module)\s+([A-Za-z_][A-Za-z0-9_:]*)`)
	reRubyDef         = regexp.MustCompile(`^\s*def\s+(?:self\.)?([A-Za-z_][A-Za-z0-9_?!]*)`)
	reSwiftType       = regexp.MustCompile(`^\s*(?:(?:public|private|fileprivate|internal|open|final|indirect)\s+)*(class|struct|protocol|enum|actor)\s+([A-Za-z_][A-Za-z0-9_]*)`)
	reSwiftFunc       = regexp.MustCompile(`^\s*(?:(?:public|private|fileprivate|internal|open|static|class|override|mutating|nonmutating|final|@objc)\s+)*func\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]*>)?\s*\(([^)]*)`)
	reScalaType       = regexp.MustCompile(`^\s*(?:(?:sealed|abstract|final|case|private|protected|implicit|lazy)\s+)*(class|trait|object)\s+([A-Za-z_][A-Za-z0-9_]*)`)
	reScalaDef        = regexp.MustCompile(`^\s*(?:(?:override|private|protected|final|implicit|inline|lazy)\s+)*def\s+([A-Za-z_][A-Za-z0-9_]*)`)
	reShellFunc       = regexp.MustCompile(`^\s*(?:function\s+([A-Za-z_][A-Za-z0-9_-]*)(?:\s*\(\s*\))?|([A-Za-z_][A-Za-z0-9_-]*)\s*\(\s*\))\s*\{?`)
	reSQLCreate       = regexp.MustCompile(`(?i)^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMP(?:ORARY)?\s+)?(TABLE|VIEW|INDEX|FUNCTION|PROCEDURE|TRIGGER)\s+(?:IF\s+NOT\s+EXISTS\s+)?([` + "`" + `"\[\]\w\.]+)`)
	reMDHeading       = regexp.MustCompile(`^(#{1,6})\s+(.+)$`)
	reXMLArtifact     = regexp.MustCompile(`<artifactId>([^<]+)</artifactId>`)
	reXMLNamespace    = regexp.MustCompile(`\bnamespace\s*=\s*["']([^"']+)["']`)
	reXMLStmtStart    = regexp.MustCompile(`<(?i)(select|insert|update|delete)\b`)
	reXMLAttrID       = regexp.MustCompile(`\bid\s*=\s*["']([^"']+)["']`)
	reIdentToken      = regexp.MustCompile(`^[A-Za-z_$][A-Za-z0-9_$]*$`)
)

var javaStatementKeywords = map[string]bool{
	"if": true, "for": true, "while": true, "switch": true, "catch": true,
	"return": true, "new": true, "throw": true, "else": true, "case": true,
	"do": true, "try": true, "assert": true, "package": true, "import": true,
	"class": true, "interface": true, "enum": true, "record": true, "yield": true,
	"super": true, "this": true, "synchronized": true,
}

var javaModifiers = map[string]bool{
	"public": true, "protected": true, "private": true, "static": true,
	"final": true, "synchronized": true, "abstract": true, "default": true,
	"native": true, "strictfp": true, "transient": true, "volatile": true,
	"sealed": true, "non-sealed": true,
}

func trimPreview(line string) string {
	s := strings.TrimSpace(line)
	if len(s) > 140 {
		s = s[:140] + "…"
	}
	return s
}

// stripCommentsFromLine removes // and /* ... */ comments while respecting string/char literals.
func stripCommentsFromLine(line string, inBlock *bool) string {
	var b strings.Builder
	b.Grow(len(line))
	n := len(line)
	inQuote := byte(0)
	for i := 0; i < n; i++ {
		c := line[i]
		if *inBlock {
			if c == '*' && i+1 < n && line[i+1] == '/' {
				*inBlock = false
				i++
			}
			continue
		}
		if inQuote != 0 {
			b.WriteByte(c)
			if c == '\\' && i+1 < n {
				i++
				b.WriteByte(line[i])
				continue
			}
			if c == inQuote {
				inQuote = 0
			}
			continue
		}
		if c == '"' || c == '\'' || c == '`' {
			inQuote = c
			b.WriteByte(c)
			continue
		}
		if c == '/' && i+1 < n {
			if line[i+1] == '/' {
				break
			}
			if line[i+1] == '*' {
				*inBlock = true
				i++
				continue
			}
		}
		b.WriteByte(c)
	}
	return b.String()
}

// countOpenCloseBraces counts `{` and `}` ignoring string literals (comments already stripped).
func countOpenCloseBraces(codeLine string) (opens, closes int) {
	inQuote := byte(0)
	for i := 0; i < len(codeLine); i++ {
		c := codeLine[i]
		if inQuote != 0 {
			if c == '\\' && i+1 < len(codeLine) {
				i++
				continue
			}
			if c == inQuote {
				inQuote = 0
			}
			continue
		}
		switch c {
		case '"', '\'', '`':
			inQuote = c
		case '{':
			opens++
		case '}':
			closes++
		}
	}
	return opens, closes
}

// stripAngleBrackets removes balanced `<...>` generic type clauses.
func stripAngleBrackets(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	depth := 0
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c == '<' {
			depth++
			continue
		}
		if c == '>' && depth > 0 {
			depth--
			continue
		}
		if depth == 0 {
			b.WriteByte(c)
		}
	}
	return b.String()
}

// stripParensContent removes balanced `(...)` clauses (useful for records/Kotlin constructors).
func stripParensContent(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	depth := 0
	inQuote := byte(0)
	for i := 0; i < len(s); i++ {
		c := s[i]
		if inQuote != 0 {
			if c == '\\' && i+1 < len(s) {
				i++
				continue
			}
			if c == inQuote {
				inQuote = 0
			}
			continue
		}
		if c == '"' || c == '\'' {
			inQuote = c
			if depth == 0 {
				b.WriteByte(c)
			}
			continue
		}
		if c == '(' {
			depth++
			continue
		}
		if c == ')' && depth > 0 {
			depth--
			continue
		}
		if depth == 0 {
			b.WriteByte(c)
		}
	}
	return b.String()
}

// stripLeadingAnnotations strips leading Java/Kotlin annotations (`@Override`, `@Param("x")`, etc.)
// and reports whether `@Override` was present.
func stripLeadingAnnotations(s string) (string, bool) {
	sawOverride := false
	cur := strings.TrimSpace(s)
	for strings.HasPrefix(cur, "@") && !strings.HasPrefix(cur, "@interface") {
		i := 1
		for i < len(cur) && (cur[i] == '.' || cur[i] == '_' || cur[i] == '$' ||
			(cur[i] >= 'a' && cur[i] <= 'z') || (cur[i] >= 'A' && cur[i] <= 'Z') ||
			(cur[i] >= '0' && cur[i] <= '9')) {
			i++
		}
		annName := cur[1:i]
		if annName == "Override" || strings.HasSuffix(annName, ".Override") {
			sawOverride = true
		}
		rest := strings.TrimSpace(cur[i:])
		if strings.HasPrefix(rest, "(") {
			depth := 0
			inQuote := byte(0)
			end := -1
			for j := 0; j < len(rest); j++ {
				ch := rest[j]
				if inQuote != 0 {
					if ch == '\\' && j+1 < len(rest) {
						j++
						continue
					}
					if ch == inQuote {
						inQuote = 0
					}
					continue
				}
				if ch == '"' || ch == '\'' {
					inQuote = ch
					continue
				}
				if ch == '(' {
					depth++
				} else if ch == ')' {
					depth--
					if depth == 0 {
						end = j
						break
					}
				}
			}
			if end < 0 {
				// Multi-line annotation starts here; treat whole line as annotation.
				return "", sawOverride
			}
			cur = strings.TrimSpace(rest[end+1:])
		} else {
			cur = rest
		}
	}
	return cur, sawOverride
}

func findMatchingParen(s string, openIdx int) int {
	depth := 0
	inQuote := byte(0)
	for i := openIdx; i < len(s); i++ {
		c := s[i]
		if inQuote != 0 {
			if c == '\\' && i+1 < len(s) {
				i++
				continue
			}
			if c == inQuote {
				inQuote = 0
			}
			continue
		}
		if c == '"' || c == '\'' || c == '`' {
			inQuote = c
			continue
		}
		if c == '(' {
			depth++
		} else if c == ')' {
			depth--
			if depth == 0 {
				return i
			}
		}
	}
	return -1
}

// extractJavaMethodSig parses a single- or multi-line Java/Groovy method declaration header.
func extractJavaMethodSig(joined, typeName string) (name, params string, isAbstract, ok bool) {
	cleaned, _ := stripLeadingAnnotations(joined)
	if cleaned == "" {
		return "", "", false, false
	}
	openIdx := strings.IndexByte(cleaned, '(')
	if openIdx <= 0 {
		return "", "", false, false
	}
	closeIdx := findMatchingParen(cleaned, openIdx)
	if closeIdx < 0 {
		return "", "", false, false
	}

	beforeRaw := cleaned[:openIdx]
	before := stripAngleBrackets(beforeRaw)
	if strings.ContainsAny(before, "=;{}?:") || strings.Contains(before, "->") {
		return "", "", false, false
	}

	after := strings.TrimSpace(cleaned[closeIdx+1:])
	// Optional throws clause: `throws FooException, java.io.IOException {` or `;`
	if strings.HasPrefix(after, "throws ") || strings.HasPrefix(after, "throws\t") {
		idxBrace := strings.IndexByte(after, '{')
		idxSemi := strings.IndexByte(after, ';')
		cut := -1
		if idxBrace >= 0 && (idxSemi < 0 || idxBrace < idxSemi) {
			cut = idxBrace
		} else if idxSemi >= 0 {
			cut = idxSemi
		}
		if cut < 0 {
			return "", "", false, false
		}
		after = strings.TrimSpace(after[cut:])
	}
	if !strings.HasPrefix(after, "{") && !strings.HasPrefix(after, ";") && !strings.HasPrefix(after, "default ") {
		return "", "", false, false
	}

	toks := strings.Fields(before)
	start := 0
	for start < len(toks) && javaModifiers[toks[start]] {
		if toks[start] == "abstract" {
			isAbstract = true
		}
		start++
	}
	rem := toks[start:]
	// Require return type + method name (constructors have only 1 token matching typeName).
	if len(rem) < 2 {
		return "", "", false, false
	}
	if javaStatementKeywords[rem[0]] {
		return "", "", false, false
	}
	candName := rem[len(rem)-1]
	if candName == typeName || javaStatementKeywords[candName] || !reIdentToken.MatchString(candName) {
		return "", "", false, false
	}
	// First return-type token must start with a letter/$/_
	firstRet := rem[0]
	if firstRet == "" || !((firstRet[0] >= 'A' && firstRet[0] <= 'Z') || (firstRet[0] >= 'a' && firstRet[0] <= 'z') || firstRet[0] == '_' || firstRet[0] == '$') {
		return "", "", false, false
	}
	if strings.HasPrefix(after, ";") {
		isAbstract = true
	}
	rawParams := strings.Join(strings.Fields(cleaned[openIdx+1:closeIdx]), " ")
	return candName, rawParams, isAbstract, true
}

func simpleTypeName(q string) string {
	q = strings.TrimSpace(q)
	if idx := strings.LastIndexByte(q, '.'); idx >= 0 {
		q = q[idx+1:]
	}
	if idx := strings.LastIndex(q, "::"); idx >= 0 {
		q = q[idx+2:]
	}
	return strings.TrimSpace(q)
}

func extractTypeListTokens(seg string) []string {
	var out []string
	for _, part := range strings.Split(seg, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		tok := strings.Fields(part)[0]
		tok = strings.TrimRight(tok, "{;:")
		if tok == "" {
			continue
		}
		simple := simpleTypeName(tok)
		if reIdentToken.MatchString(simple) {
			out = append(out, tok)
		}
	}
	return out
}

func extractJavaTSParents(afterTypeName string) []string {
	clean := stripParensContent(stripAngleBrackets(afterTypeName))
	if idx := strings.IndexAny(clean, "{;"); idx >= 0 {
		clean = clean[:idx]
	}
	// Normalize whitespace
	clean = " " + strings.Join(strings.Fields(clean), " ") + " "
	var parents []string
	for _, kw := range []string{" extends ", " implements "} {
		pos := strings.Index(clean, kw)
		if pos < 0 {
			continue
		}
		rest := clean[pos+len(kw):]
		// Stop at next clause keyword
		end := len(rest)
		for _, stopKw := range []string{" extends ", " implements ", " permits ", " where "} {
			if sp := strings.Index(rest, stopKw); sp >= 0 && sp < end {
				end = sp
			}
		}
		parents = append(parents, extractTypeListTokens(rest[:end])...)
	}
	return parents
}

func extractKotlinParents(afterTypeName string) []string {
	clean := stripAngleBrackets(afterTypeName)
	if idx := strings.IndexByte(clean, '{'); idx >= 0 {
		clean = clean[:idx]
	}
	// Remove primary constructor `(val a: Int, b: String)` before `:`
	trimmed := strings.TrimSpace(clean)
	if strings.HasPrefix(trimmed, "constructor") {
		trimmed = strings.TrimSpace(strings.TrimPrefix(trimmed, "constructor"))
	}
	if strings.HasPrefix(trimmed, "(") {
		if closeIdx := findMatchingParen(trimmed, 0); closeIdx >= 0 {
			trimmed = strings.TrimSpace(trimmed[closeIdx+1:])
		}
	}
	colonIdx := strings.IndexByte(trimmed, ':')
	if colonIdx < 0 {
		return nil
	}
	rest := trimmed[colonIdx+1:]
	if wp := strings.Index(rest, " where "); wp >= 0 {
		rest = rest[:wp]
	}
	rest = stripParensContent(rest)
	return extractTypeListTokens(rest)
}

func extractPythonParents(header string) []string {
	openIdx := strings.IndexByte(header, '(')
	if openIdx < 0 {
		return nil
	}
	closeIdx := findMatchingParen(header, openIdx)
	if closeIdx < 0 {
		return nil
	}
	inner := header[openIdx+1 : closeIdx]
	var parents []string
	for _, part := range strings.Split(inner, ",") {
		part = strings.TrimSpace(part)
		if part == "" || strings.Contains(part, "=") {
			continue
		}
		// Strip Python generics e.g. Generic[T]
		if bi := strings.IndexByte(part, '['); bi >= 0 {
			part = strings.TrimSpace(part[:bi])
		}
		simple := simpleTypeName(part)
		if reIdentToken.MatchString(simple) && simple != "object" && simple != "ABC" && simple != "Protocol" && simple != "Generic" {
			parents = append(parents, part)
		}
	}
	return parents
}

type methodDecl struct {
	Name     string
	Line     int
	Detail   string
	Preview  string
	Abstract bool
	Override bool
}

type typeDecl struct {
	Name        string
	FullName    string
	Package     string
	Kind        string // "interface", "abstract_class", "class", "enum", "record", "trait", "struct", "mapper_xml"
	Lang        string
	Path        string
	RelPath     string
	Line        int
	EndLine     int
	Preview     string
	Parents     []string          // simple names
	FullParents []string          // resolved FQN if known, else ""
	Imports     map[string]string // simple -> FQN
	WildImports []string          // package prefixes (e.g. "com.jd.intl.track.standard.gateway")
	Methods     []methodDecl
}

type activeTypeScope struct {
	decl      *typeDecl
	bodyDepth int
	entered   bool
}

func resolveParentFQN(rawParent, pkg string, imports map[string]string) (simple, fqn string) {
	rawParent = strings.TrimSpace(rawParent)
	if strings.Contains(rawParent, ".") {
		return simpleTypeName(rawParent), rawParent
	}
	simple = simpleTypeName(rawParent)
	if imp, ok := imports[simple]; ok {
		return simple, imp
	}
	return simple, ""
}

func parseFileTypes(absPath, relPath, lang, content string) []*typeDecl {
	lines := strings.Split(content, "\n")
	if lang == "xml" {
		return parseMyBatisXMLTypes(absPath, relPath, lines)
	}

	var types []*typeDecl
	pkg := ""
	imports := map[string]string{}
	var wildImports []string

	switch lang {
	case "java", "groovy", "kotlin":
		// Pre-clean all lines once so multi-line lookahead is fast and comment-safe.
		cleanLines := make([]string, len(lines))
		inBlock := false
		for i, l := range lines {
			cleanLines[i] = stripCommentsFromLine(l, &inBlock)
		}

		var stack []*activeTypeScope
		braceDepth := 0
		pendingOverride := false
		skipUntilLine := -1

		for i, rawLine := range lines {
			codeLine := cleanLines[i]
			trimmed := strings.TrimSpace(codeLine)
			lineNum := i + 1

			if m := reJavaPkgLine.FindStringSubmatch(codeLine); m != nil {
				pkg = m[1]
			} else if m := reJavaImpLine.FindStringSubmatch(codeLine); m != nil {
				imp := m[2]
				if strings.HasSuffix(imp, ".*") {
					wildImports = append(wildImports, strings.TrimSuffix(imp, ".*"))
				} else {
					imports[simpleTypeName(imp)] = imp
				}
			}

			// Detect type declaration header (can span multiple lines before `{`)
			if trimmed != "" && i > skipUntilLine {
				noAnn, sawOv := stripLeadingAnnotations(trimmed)
				if sawOv {
					pendingOverride = true
				}
				if noAnn == "" {
					// Pure annotation line; keep pendingOverride for next line.
				} else {
					var matchedKind, matchedName string
					var isAbstractClass bool
					if lang == "kotlin" {
						if km := reKotlinType.FindStringSubmatch(noAnn); km != nil {
							matchedKind = km[1]
							matchedName = km[2]
							if matchedKind == "class" && strings.Contains(" "+noAnn[:strings.Index(noAnn, "class")]+" ", " abstract ") {
								isAbstractClass = true
							}
						}
					} else {
						if jm := reJavaClass.FindStringSubmatch(noAnn); jm != nil {
							matchedKind = jm[1]
							matchedName = jm[2]
							if matchedKind == "class" {
								idx := strings.Index(noAnn, "class")
								if idx >= 0 && strings.Contains(" "+noAnn[:idx]+" ", " abstract ") {
									isAbstractClass = true
								}
							}
						}
					}

					if matchedName != "" {
						pendingOverride = false
						// Join header up to `{` or `;`
						header := noAnn
						endIdx := i
						for j := i + 1; j < len(cleanLines) && j <= i+12 && !strings.ContainsAny(header, "{;"); j++ {
							part := strings.TrimSpace(cleanLines[j])
							if part != "" {
								header += " " + part
							}
							endIdx = j
						}
						nameIdx := strings.Index(header, matchedName)
						afterName := ""
						if nameIdx >= 0 {
							afterName = header[nameIdx+len(matchedName):]
						}
						var rawParents []string
						if lang == "kotlin" {
							rawParents = extractKotlinParents(afterName)
						} else {
							rawParents = extractJavaTSParents(afterName)
						}
						tKind := matchedKind
						if isAbstractClass {
							tKind = "abstract_class"
						}
						fqn := matchedName
						if pkg != "" {
							fqn = pkg + "." + matchedName
						}
						td := &typeDecl{
							Name:        matchedName,
							FullName:    fqn,
							Package:     pkg,
							Kind:        tKind,
							Lang:        lang,
							Path:        absPath,
							RelPath:     relPath,
							Line:        lineNum,
							Preview:     trimPreview(rawLine),
							Imports:     imports,
							WildImports: wildImports,
						}
						for _, rp := range rawParents {
							sn, full := resolveParentFQN(rp, pkg, imports)
							if sn != "" && sn != matchedName {
								td.Parents = append(td.Parents, sn)
								td.FullParents = append(td.FullParents, full)
							}
						}
						types = append(types, td)
						hasOpenBrace := strings.Contains(header, "{")
						if hasOpenBrace {
							// Support compact single-line types: `public class Foo { public void bar() {} }`
							if ob := strings.IndexByte(header, '{'); ob >= 0 && ob+1 < len(header) {
								inlineBody := strings.TrimSpace(header[ob+1:])
								inlineBody = strings.TrimSpace(strings.TrimSuffix(inlineBody, "}"))
								if inlineBody != "" && strings.Contains(inlineBody, "(") {
									if lang == "kotlin" {
										if km := reKotlinFun.FindStringSubmatch(inlineBody); km != nil {
											td.Methods = append(td.Methods, methodDecl{
												Name:     km[1],
												Line:     lineNum,
												Detail:   "(" + strings.TrimSpace(km[2]) + ")",
												Preview:  trimPreview(rawLine),
												Abstract: td.Kind == "interface" || strings.Contains(inlineBody, "abstract "),
											})
										}
									} else if mName, mParams, mAbs, ok := extractJavaMethodSig(inlineBody, td.Name); ok {
										td.Methods = append(td.Methods, methodDecl{
											Name:     mName,
											Line:     lineNum,
											Detail:   "(" + mParams + ")",
											Preview:  trimPreview(rawLine),
											Abstract: td.Kind == "interface" || mAbs,
										})
									}
								}
							}
							stack = append(stack, &activeTypeScope{
								decl:      td,
								bodyDepth: braceDepth + 1,
								entered:   false,
							})
						} else {
							td.EndLine = endIdx + 1
						}
						if endIdx > i {
							skipUntilLine = endIdx
						}
					} else if len(stack) > 0 {
						top := stack[len(stack)-1]
						if braceDepth == top.bodyDepth {
							// Directly inside class/interface body -> check for method declaration!
							joined := noAnn
							endIdx := i
							if strings.Contains(joined, "(") {
								if findMatchingParen(joined, strings.IndexByte(joined, '(')) < 0 {
									for j := i + 1; j < len(cleanLines) && j <= i+12; j++ {
										part := strings.TrimSpace(cleanLines[j])
										if part != "" {
											joined += " " + part
										}
										endIdx = j
										if findMatchingParen(joined, strings.IndexByte(joined, '(')) >= 0 {
											break
										}
									}
								}
								if closeIdx := findMatchingParen(joined, strings.IndexByte(joined, '(')); closeIdx >= 0 {
									// Peek up to 4 lines for multi-line throws clauses or Allman `{` / `;`
									for k := endIdx + 1; k < len(cleanLines) && k <= endIdx+4 && !strings.ContainsAny(joined[closeIdx:], "{;="); k++ {
										nextPart := strings.TrimSpace(cleanLines[k])
										if nextPart == "" {
											continue
										}
										if strings.HasPrefix(nextPart, "{") || strings.HasPrefix(nextPart, ";") || strings.HasPrefix(nextPart, "throws") || strings.Contains(joined[closeIdx:], "throws") {
											joined += " " + nextPart
											endIdx = k
										} else {
											break
										}
									}
								}
							}

							if lang == "kotlin" {
								if km := reKotlinFun.FindStringSubmatch(joined); km != nil {
									top.decl.Methods = append(top.decl.Methods, methodDecl{
										Name:     km[1],
										Line:     lineNum,
										Detail:   "(" + strings.TrimSpace(km[2]) + ")",
										Preview:  trimPreview(rawLine),
										Abstract: top.decl.Kind == "interface" || strings.Contains(joined, "abstract "),
										Override: pendingOverride || strings.Contains(joined, "override "),
									})
									if endIdx > i {
										skipUntilLine = endIdx
									}
								}
							} else {
								mName, mParams, mAbs, ok := extractJavaMethodSig(joined, top.decl.Name)
								if !ok && i > 0 && strings.Contains(joined, "(") {
									// Handle return type / modifiers on previous line (e.g. `public static List<T>\n  findAll(...) {`)
									prevClean, _ := stripLeadingAnnotations(strings.TrimSpace(cleanLines[i-1]))
									if prevClean != "" && !strings.ContainsAny(prevClean, "{};=(") {
										mName, mParams, mAbs, ok = extractJavaMethodSig(prevClean+" "+joined, top.decl.Name)
									}
								}
								if ok {
									top.decl.Methods = append(top.decl.Methods, methodDecl{
										Name:     mName,
										Line:     lineNum,
										Detail:   "(" + mParams + ")",
										Preview:  trimPreview(rawLine),
										Abstract: mAbs || top.decl.Kind == "interface",
										Override: pendingOverride,
									})
									if endIdx > i {
										skipUntilLine = endIdx
									}
								}
							}
							pendingOverride = false
						}
					}
				}
			}

			// Update brace depth and close finished type scopes
			opens, closes := countOpenCloseBraces(codeLine)
			peakDepth := braceDepth + opens
			braceDepth = peakDepth - closes
			if braceDepth < 0 {
				braceDepth = 0
			}
			for len(stack) > 0 {
				top := stack[len(stack)-1]
				if peakDepth >= top.bodyDepth {
					top.entered = true
				}
				if top.entered && braceDepth < top.bodyDepth {
					top.decl.EndLine = lineNum
					stack = stack[:len(stack)-1]
				} else {
					break
				}
			}
		}
		for _, sc := range stack {
			if sc.decl.EndLine == 0 {
				sc.decl.EndLine = len(lines)
			}
		}

	case "typescript", "javascript":
		cleanLines := make([]string, len(lines))
		inBlock := false
		for i, l := range lines {
			cleanLines[i] = stripCommentsFromLine(l, &inBlock)
		}
		tsKeywords := map[string]bool{
			"if": true, "for": true, "while": true, "switch": true, "catch": true,
			"return": true, "new": true, "constructor": true, "super": true,
		}
		var stack []*activeTypeScope
		braceDepth := 0
		skipUntilLine := -1
		for i, rawLine := range lines {
			codeLine := cleanLines[i]
			trimmed := strings.TrimSpace(codeLine)
			lineNum := i + 1
			if trimmed != "" && i > skipUntilLine {
				if m := reTSClass.FindStringSubmatch(codeLine); m != nil && (m[2] == "class" || m[2] == "interface") {
					tKind := m[2]
					if tKind == "class" && strings.TrimSpace(m[1]) != "" {
						tKind = "abstract_class"
					}
					tName := m[3]
					header := trimmed
					endIdx := i
					for j := i + 1; j < len(cleanLines) && j <= i+8 && !strings.Contains(header, "{"); j++ {
						header += " " + strings.TrimSpace(cleanLines[j])
						endIdx = j
					}
					nameIdx := strings.Index(header, tName)
					afterName := ""
					if nameIdx >= 0 {
						afterName = header[nameIdx+len(tName):]
					}
					td := &typeDecl{
						Name:    tName,
						Kind:    tKind,
						Lang:    lang,
						Path:    absPath,
						RelPath: relPath,
						Line:    lineNum,
						Preview: trimPreview(rawLine),
					}
					for _, rp := range extractJavaTSParents(afterName) {
						sn := simpleTypeName(rp)
						if sn != "" && sn != tName {
							td.Parents = append(td.Parents, sn)
							td.FullParents = append(td.FullParents, "")
						}
					}
					types = append(types, td)
					if strings.Contains(header, "{") {
						stack = append(stack, &activeTypeScope{decl: td, bodyDepth: braceDepth + 1})
					} else {
						td.EndLine = endIdx + 1
					}
					if endIdx > i {
						skipUntilLine = endIdx
					}
				} else if len(stack) > 0 {
					top := stack[len(stack)-1]
					if braceDepth == top.bodyDepth {
						joined := trimmed
						endIdx := i
						if strings.Contains(joined, "(") && findMatchingParen(joined, strings.IndexByte(joined, '(')) < 0 {
							for j := i + 1; j < len(cleanLines) && j <= i+12; j++ {
								part := strings.TrimSpace(cleanLines[j])
								if part != "" {
									joined += " " + part
								}
								endIdx = j
								if findMatchingParen(joined, strings.IndexByte(joined, '(')) >= 0 {
									break
								}
							}
						}
						if openP := strings.IndexByte(joined, '('); openP >= 0 {
							if closeP := findMatchingParen(joined, openP); closeP >= 0 {
								if !strings.ContainsAny(joined[closeP:], "{;") && !strings.Contains(joined[closeP:], "=>") && endIdx+1 < len(cleanLines) {
									nextPart := strings.TrimSpace(cleanLines[endIdx+1])
									if strings.HasPrefix(nextPart, "{") || strings.HasPrefix(nextPart, ";") || strings.Contains(nextPart, "=>") {
										joined += " " + nextPart
										endIdx++
									}
								}
							}
						}
						if m := reTSMethod.FindStringSubmatch(joined); m != nil && !tsKeywords[m[1]] {
							top.decl.Methods = append(top.decl.Methods, methodDecl{
								Name:     m[1],
								Line:     lineNum,
								Detail:   "(" + strings.TrimSpace(m[2]) + ")",
								Preview:  trimPreview(rawLine),
								Abstract: top.decl.Kind == "interface" || strings.Contains(joined, "abstract "),
							})
							if endIdx > i {
								skipUntilLine = endIdx
							}
						} else if m := reTSArrowProp.FindStringSubmatch(joined); m != nil && !tsKeywords[m[1]] {
							top.decl.Methods = append(top.decl.Methods, methodDecl{
								Name:    m[1],
								Line:    lineNum,
								Detail:  "(" + strings.TrimSpace(m[2]) + ")",
								Preview: trimPreview(rawLine),
							})
							if endIdx > i {
								skipUntilLine = endIdx
							}
						}
					}
				}
			}
			opens, closes := countOpenCloseBraces(codeLine)
			peakDepth := braceDepth + opens
			braceDepth = peakDepth - closes
			if braceDepth < 0 {
				braceDepth = 0
			}
			for len(stack) > 0 {
				top := stack[len(stack)-1]
				if peakDepth >= top.bodyDepth {
					top.entered = true
				}
				if top.entered && braceDepth < top.bodyDepth {
					top.decl.EndLine = lineNum
					stack = stack[:len(stack)-1]
				} else {
					break
				}
			}
		}
		for _, sc := range stack {
			if sc.decl.EndLine == 0 {
				sc.decl.EndLine = len(lines)
			}
		}

	case "python":
		var cur *typeDecl
		curIndent := -1
		for i, rawLine := range lines {
			lineNum := i + 1
			trimmed := strings.TrimSpace(rawLine)
			if trimmed == "" || strings.HasPrefix(trimmed, "#") {
				continue
			}
			indent := len(rawLine) - len(strings.TrimLeft(rawLine, " \t"))
			if cur != nil && indent <= curIndent {
				cur.EndLine = lineNum - 1
				cur = nil
				curIndent = -1
			}
			if m := rePyClass.FindStringSubmatch(rawLine); m != nil {
				header := trimmed
				for j := i + 1; j < len(lines) && j <= i+6 && !strings.Contains(header, ":"); j++ {
					header += " " + strings.TrimSpace(lines[j])
				}
				isAbs := strings.Contains(header, "(ABC") || strings.Contains(header, ", ABC") || strings.Contains(header, "Protocol")
				kind := "class"
				if isAbs {
					kind = "abstract_class"
				}
				td := &typeDecl{
					Name:    m[2],
					Kind:    kind,
					Lang:    lang,
					Path:    absPath,
					RelPath: relPath,
					Line:    lineNum,
					Preview: trimPreview(rawLine),
				}
				for _, rp := range extractPythonParents(header) {
					sn := simpleTypeName(rp)
					if sn != "" && sn != m[2] {
						td.Parents = append(td.Parents, sn)
						td.FullParents = append(td.FullParents, "")
					}
				}
				types = append(types, td)
				cur = td
				curIndent = len(m[1])
			} else if cur != nil {
				if pyInd, pyName, pyParams, ok := extractPyDefSignature(lines, i); ok && len(pyInd) > curIndent {
					cur.Methods = append(cur.Methods, methodDecl{
						Name:     pyName,
						Line:     lineNum,
						Detail:   "(" + pyParams + ")",
						Preview:  trimPreview(rawLine),
						Abstract: cur.Kind == "abstract_class",
					})
				}
			}
		}
		if cur != nil {
			cur.EndLine = len(lines)
		}

	case "go":
		cleanLines := make([]string, len(lines))
		inBlock := false
		for i, l := range lines {
			cleanLines[i] = stripCommentsFromLine(l, &inBlock)
		}
		structMap := map[string]*typeDecl{}
		var active *typeDecl
		activeDepth := 0
		braceDepth := 0
		for i, rawLine := range lines {
			codeLine := cleanLines[i]
			trimmed := strings.TrimSpace(codeLine)
			lineNum := i + 1
			if m := reGoType.FindStringSubmatch(codeLine); m != nil && (m[2] == "interface" || m[2] == "struct") {
				td := &typeDecl{
					Name:    m[1],
					Kind:    m[2],
					Lang:    "go",
					Path:    absPath,
					RelPath: relPath,
					Line:    lineNum,
					Preview: trimPreview(rawLine),
				}
				types = append(types, td)
				if m[2] == "struct" {
					structMap[m[1]] = td
				}
				if strings.Contains(codeLine, "{") {
					active = td
					activeDepth = braceDepth + 1
				}
			} else if active != nil && braceDepth == activeDepth && trimmed != "" && trimmed != "}" {
				if active.Kind == "interface" {
					if mm := reGoIfaceMeth.FindStringSubmatch(codeLine); mm != nil {
						active.Methods = append(active.Methods, methodDecl{
							Name:     mm[1],
							Line:     lineNum,
							Detail:   "(" + strings.TrimSpace(mm[2]) + ")",
							Preview:  trimPreview(rawLine),
							Abstract: true,
						})
					} else if reIdentToken.MatchString(simpleTypeName(trimmed)) && !strings.ContainsAny(trimmed, " \t") {
						// Embedded super-interface
						active.Parents = append(active.Parents, simpleTypeName(trimmed))
						active.FullParents = append(active.FullParents, "")
					}
				} else if active.Kind == "struct" {
					emb := strings.TrimPrefix(trimmed, "*")
					if idx := strings.IndexByte(emb, '`'); idx >= 0 {
						emb = strings.TrimSpace(emb[:idx])
					}
					if reIdentToken.MatchString(simpleTypeName(emb)) && !strings.ContainsAny(emb, " \t") {
						active.Parents = append(active.Parents, simpleTypeName(emb))
						active.FullParents = append(active.FullParents, "")
					}
				}
			} else if fm := reGoFunc.FindStringSubmatch(codeLine); fm != nil && fm[1] != "" {
				recv := fm[1]
				st, ok := structMap[recv]
				if !ok {
					// Struct might be declared in another Go file in the same package; record partial decl!
					st = &typeDecl{
						Name:    recv,
						Kind:    "struct",
						Lang:    "go",
						Path:    absPath,
						RelPath: relPath,
						Line:    lineNum,
						Preview: trimPreview(rawLine),
					}
					structMap[recv] = st
					types = append(types, st)
				}
				st.Methods = append(st.Methods, methodDecl{
					Name:    fm[2],
					Line:    lineNum,
					Detail:  "(" + strings.TrimSpace(fm[3]) + ")",
					Preview: trimPreview(rawLine),
				})
			}

			opens, closes := countOpenCloseBraces(codeLine)
			braceDepth += opens - closes
			if braceDepth < 0 {
				braceDepth = 0
			}
			if active != nil && braceDepth < activeDepth {
				active.EndLine = lineNum
				active = nil
			}
		}

	case "rust":
		cleanLines := make([]string, len(lines))
		inBlock := false
		for i, l := range lines {
			cleanLines[i] = stripCommentsFromLine(l, &inBlock)
		}
		var active *typeDecl
		activeDepth := 0
		braceDepth := 0
		for i, rawLine := range lines {
			codeLine := cleanLines[i]
			lineNum := i + 1
			if im := reRustImpl.FindStringSubmatch(codeLine); im != nil && im[1] != "" && im[2] != "" {
				traitName := simpleTypeName(im[1])
				structName := im[2]
				td := &typeDecl{
					Name:        structName,
					Kind:        "struct",
					Lang:        "rust",
					Path:        absPath,
					RelPath:     relPath,
					Line:        lineNum,
					Preview:     trimPreview(rawLine),
					Parents:     []string{traitName},
					FullParents: []string{""},
				}
				types = append(types, td)
				if strings.Contains(codeLine, "{") {
					active = td
					activeDepth = braceDepth + 1
				}
			} else if rm := reRustItem.FindStringSubmatch(codeLine); rm != nil {
				if rm[1] == "trait" || rm[1] == "struct" {
					td := &typeDecl{
						Name:    rm[2],
						Kind:    rm[1],
						Lang:    "rust",
						Path:    absPath,
						RelPath: relPath,
						Line:    lineNum,
						Preview: trimPreview(rawLine),
					}
					types = append(types, td)
					if rm[1] == "trait" && strings.Contains(codeLine, "{") {
						active = td
						activeDepth = braceDepth + 1
					}
				} else if rm[1] == "fn" && active != nil && braceDepth == activeDepth {
					active.Methods = append(active.Methods, methodDecl{
						Name:     rm[2],
						Line:     lineNum,
						Preview:  trimPreview(rawLine),
						Abstract: active.Kind == "trait",
					})
				}
			}
			opens, closes := countOpenCloseBraces(codeLine)
			braceDepth += opens - closes
			if braceDepth < 0 {
				braceDepth = 0
			}
			if active != nil && braceDepth < activeDepth {
				active.EndLine = lineNum
				active = nil
			}
		}
	}

	return types
}

func parseMyBatisXMLTypes(absPath, relPath string, lines []string) []*typeDecl {
	var mapper *typeDecl
	for i, line := range lines {
		if mapper == nil && strings.Contains(line, "<mapper") {
			joined := line
			for j := i + 1; j < len(lines) && j <= i+5 && !strings.Contains(joined, ">"); j++ {
				joined += " " + lines[j]
			}
			if nm := reXMLNamespace.FindStringSubmatch(joined); nm != nil {
				ns := strings.TrimSpace(nm[1])
				simple := simpleTypeName(ns)
				if simple != "" {
					mapper = &typeDecl{
						Name:        filepath.Base(absPath),
						FullName:    ns + "#xml",
						Kind:        "mapper_xml",
						Lang:        "xml",
						Path:        absPath,
						RelPath:     relPath,
						Line:        i + 1,
						EndLine:     len(lines),
						Preview:     trimPreview(line),
						Parents:     []string{simple},
						FullParents: []string{ns},
					}
				}
			}
			continue
		}
		if mapper != nil {
			if sm := reXMLStmtStart.FindStringSubmatch(line); sm != nil {
				joined := line
				for j := i + 1; j < len(lines) && j <= i+5 && !strings.Contains(joined, ">"); j++ {
					joined += " " + lines[j]
				}
				if idm := reXMLAttrID.FindStringSubmatch(joined); idm != nil {
					mapper.Methods = append(mapper.Methods, methodDecl{
						Name:    strings.TrimSpace(idm[1]),
						Line:    i + 1,
						Detail:  "<" + strings.ToLower(sm[1]) + "> MyBatis XML",
						Preview: trimPreview(line),
					})
				}
			}
		}
	}
	if mapper == nil {
		return nil
	}
	return []*typeDecl{mapper}
}

// extractPyDefSignature parses single- or multi-line Python `def` / `async def` headers.
func extractPyDefSignature(lines []string, idx int) (indent, name, params string, ok bool) {
	if idx < 0 || idx >= len(lines) {
		return "", "", "", false
	}
	m := rePyDef.FindStringSubmatch(lines[idx])
	if m == nil {
		return "", "", "", false
	}
	indent = m[1]
	name = m[2]
	joined := lines[idx]
	openIdx := strings.IndexByte(joined, '(')
	if openIdx >= 0 {
		closeIdx := findMatchingParen(joined, openIdx)
		for j := idx + 1; closeIdx < 0 && j < len(lines) && j <= idx+14; j++ {
			part := strings.TrimSpace(lines[j])
			if part != "" && !strings.HasPrefix(part, "#") {
				joined += " " + part
			}
			closeIdx = findMatchingParen(joined, openIdx)
		}
		if closeIdx > openIdx {
			params = strings.Join(strings.Fields(joined[openIdx+1:closeIdx]), " ")
		}
	}
	return indent, name, params, true
}

var reTSWrapperFn = regexp.MustCompile(`^(?:React\.)?(?:memo|forwardRef|useCallback|lazy)\s*\(`)
var reTSFuncExpr = regexp.MustCompile(`^(?:async\s+)?function\b`)
var reTSObjMethod = regexp.MustCompile(`^\s*(?:async\s+)?([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\(([^)]*)\)\s*(?::\s*[^{;]+)?\{\s*$`)

// extractTSConstFunc extracts single- or multi-line JS/TS arrow functions, typed const functions,
// generic arrow functions, function expressions, and React.memo/useCallback/forwardRef wrappers.
func extractTSConstFunc(rawLines, cleanLines []string, idx int) (name, params string, ok bool) {
	if idx < 0 || idx >= len(cleanLines) {
		return "", "", false
	}
	line := cleanLines[idx]
	m := reTSConstFnStart.FindStringSubmatch(line)
	if m == nil {
		return "", "", false
	}
	name = m[1]
	rhs := strings.TrimSpace(m[2])
	if rhs == "" {
		if idx+1 < len(cleanLines) {
			rhs = strings.TrimSpace(cleanLines[idx+1])
		}
	}
	if rhs == "" {
		return "", "", false
	}

	// Join continuation lines up to 14 lines when the RHS starts an arrow/function/React wrapper
	joined := rhs
	// Strip leading `async ` and optional generic `<T, U>` before checking `(` or identifier
	check := strings.TrimSpace(strings.TrimPrefix(joined, "async "))
	if strings.HasPrefix(check, "<") {
		depth := 0
		endAngle := -1
		for k := 0; k < len(check); k++ {
			if check[k] == '<' {
				depth++
			} else if check[k] == '>' {
				depth--
				if depth == 0 {
					endAngle = k
					break
				}
			}
		}
		if endAngle >= 0 {
			check = strings.TrimSpace(check[endAngle+1:])
		}
	}

	// Case 1: Function expression (`const foo = async function(...)`)
	if reTSFuncExpr.MatchString(rhs) {
		full := rhs
		if openP := strings.IndexByte(full, '('); openP >= 0 {
			closeP := findMatchingParen(full, openP)
			for j := idx + 1; closeP < 0 && j < len(cleanLines) && j <= idx+12; j++ {
				full += " " + strings.TrimSpace(cleanLines[j])
				closeP = findMatchingParen(full, openP)
			}
			if closeP > openP {
				params = strings.Join(strings.Fields(full[openP+1:closeP]), " ")
			}
		}
		return name, params, true
	}

	// Case 2: React.memo / forwardRef / useCallback / lazy wrapper
	if reTSWrapperFn.MatchString(rhs) {
		return name, "", true
	}

	// Case 3: Arrow function (`(args): Ret =>`, `async (\n  a,\n) =>`, `x =>`)
	if strings.HasPrefix(check, "(") {
		full := check
		closeP := findMatchingParen(full, 0)
		endIdx := idx
		for j := idx + 1; closeP < 0 && j < len(cleanLines) && j <= idx+14; j++ {
			part := strings.TrimSpace(cleanLines[j])
			if part != "" {
				full += " " + part
			}
			endIdx = j
			closeP = findMatchingParen(full, 0)
		}
		if closeP > 0 {
			after := strings.TrimSpace(full[closeP+1:])
			for k := endIdx + 1; !strings.Contains(after, "=>") && !strings.ContainsAny(after, ";") && k < len(cleanLines) && k <= endIdx+3; k++ {
				part := strings.TrimSpace(cleanLines[k])
				if part != "" {
					after += " " + part
				}
			}
			// Verify `=>` appears before any top-level `;` (allowing return types like `: Promise<{ ok: boolean }> =>`)
			if arrowIdx := strings.Index(after, "=>"); arrowIdx >= 0 {
				semiIdx := strings.IndexByte(after, ';')
				if semiIdx < 0 || arrowIdx < semiIdx {
					params = strings.Join(strings.Fields(full[1:closeP]), " ")
					return name, params, true
				}
			}
		}
	} else {
		// Single unparenthesized parameter arrow function: `const fn = async x => ...`
		parts := strings.Fields(check)
		if len(parts) >= 2 && reIdentToken.MatchString(parts[0]) && parts[1] == "=>" {
			return name, parts[0], true
		}
	}

	return "", "", false
}

func extractTSFunctionSymbols(absPath, relPath, lang, content string, lineOffset int) []Symbol {
	var syms []Symbol
	types := parseFileTypes(absPath, relPath, lang, content)
	seenLine := map[int]bool{}
	lines := strings.Split(content, "\n")
	cleanLines := make([]string, len(lines))
	inBlock := false
	for i, l := range lines {
		cleanLines[i] = stripCommentsFromLine(l, &inBlock)
	}

	for _, td := range types {
		kind := td.Kind
		detail := ""
		if kind == "abstract_class" {
			kind = "class"
			detail = "abstract"
		}
		rawLn := ""
		if td.Line >= 1 && td.Line <= len(lines) {
			rawLn = lines[td.Line-1]
		}
		syms = append(syms, Symbol{
			Name: td.Name, Kind: kind, Detail: detail, Preview: td.Preview, Path: absPath, RelPath: relPath,
			Line: td.Line + lineOffset, Column: findTokenColumn(rawLn, td.Name),
		})
		seenLine[td.Line] = true
		for _, md := range td.Methods {
			mRaw := ""
			if md.Line >= 1 && md.Line <= len(lines) {
				mRaw = lines[md.Line-1]
			}
			syms = append(syms, Symbol{
				Name: md.Name, Kind: "method", Detail: md.Detail, Preview: md.Preview, Container: td.Name,
				Path: absPath, RelPath: relPath, Line: md.Line + lineOffset, Column: findTokenColumn(mRaw, md.Name),
			})
			seenLine[md.Line] = true
		}
	}

	tsSkipKeywords := map[string]bool{
		"if": true, "for": true, "while": true, "switch": true, "catch": true,
		"return": true, "new": true, "constructor": true, "super": true, "function": true,
	}
	for i, line := range lines {
		lineNum := i + 1
		if seenLine[lineNum] {
			continue
		}
		codeLine := cleanLines[i]
		trimmed := strings.TrimSpace(codeLine)
		if trimmed == "" {
			continue
		}
		prev := trimPreview(line)
		if m := reTSClass.FindStringSubmatch(codeLine); m != nil && (m[2] == "type" || m[2] == "enum") {
			syms = append(syms, Symbol{
				Name: m[3], Kind: m[2], Preview: prev, Path: absPath, RelPath: relPath,
				Line: lineNum + lineOffset, Column: findTokenColumn(line, m[3]),
			})
		} else if m := reTSFunc.FindStringSubmatch(codeLine); m != nil {
			params := strings.TrimSpace(m[2])
			if openP := strings.IndexByte(codeLine, '('); openP >= 0 && findMatchingParen(codeLine, openP) < 0 {
				joined := codeLine
				for j := i + 1; j < len(cleanLines) && j <= i+10; j++ {
					joined += " " + strings.TrimSpace(cleanLines[j])
					if cp := findMatchingParen(joined, openP); cp > openP {
						params = strings.Join(strings.Fields(joined[openP+1:cp]), " ")
						break
					}
				}
			}
			syms = append(syms, Symbol{
				Name: m[1], Kind: "function", Detail: "(" + params + ")", Preview: prev, Path: absPath, RelPath: relPath,
				Line: lineNum + lineOffset, Column: findTokenColumn(line, m[1]),
			})
		} else if fnName, fnParams, ok := extractTSConstFunc(lines, cleanLines, i); ok {
			detail := ""
			if fnParams != "" {
				detail = "(" + fnParams + ")"
			}
			syms = append(syms, Symbol{
				Name: fnName, Kind: "function", Detail: detail, Preview: prev, Path: absPath, RelPath: relPath,
				Line: lineNum + lineOffset, Column: findTokenColumn(line, fnName),
			})
		} else if m := reTSObjMethod.FindStringSubmatch(codeLine); m != nil && !tsSkipKeywords[m[1]] {
			// Object literal method shorthand e.g. `fetchUser(id: string) {`
			if !strings.Contains(trimmed, "=") && !strings.HasPrefix(trimmed, ".") {
				syms = append(syms, Symbol{
					Name: m[1], Kind: "method", Detail: "(" + strings.TrimSpace(m[2]) + ")", Preview: prev,
					Path: absPath, RelPath: relPath, Line: lineNum + lineOffset, Column: findTokenColumn(line, m[1]),
				})
			}
		}
	}
	sort.Slice(syms, func(i, j int) bool {
		return syms[i].Line < syms[j].Line
	})
	return syms
}

func ExtractSymbolsFromContent(absPath, relPath, content string) []Symbol {
	lang := DetectLanguage(absPath)
	lowerBase := strings.ToLower(absPath)
	if lang == "html" && (strings.HasSuffix(lowerBase, ".vue") || strings.HasSuffix(lowerBase, ".svelte")) {
		// Extract symbols from <script> / <script setup> blocks while preserving exact SFC line numbers
		var sfcSyms []Symbol
		lines := strings.Split(content, "\n")
		inScript := false
		scriptStart := 0
		var buf strings.Builder
		for i, l := range lines {
			low := strings.ToLower(strings.TrimSpace(l))
			if !inScript && strings.HasPrefix(low, "<script") && strings.Contains(low, ">") {
				inScript = true
				scriptStart = i + 1
				buf.Reset()
				continue
			}
			if inScript {
				if strings.Contains(low, "</script>") {
					inScript = false
					sfcSyms = append(sfcSyms, extractTSFunctionSymbols(absPath, relPath, "typescript", buf.String(), scriptStart)...)
				} else {
					buf.WriteString(l)
					buf.WriteByte('\n')
				}
			}
		}
		if sfcSyms == nil {
			sfcSyms = []Symbol{}
		}
		return sfcSyms
	}

	var syms []Symbol

	switch lang {
	case "java", "kotlin", "groovy":
		types := parseFileTypes(absPath, relPath, lang, content)
		lines := strings.Split(content, "\n")
		for _, td := range types {
			kind := td.Kind
			detail := ""
			if kind == "abstract_class" {
				kind = "class"
				detail = "abstract"
			}
			rawLn := ""
			if td.Line >= 1 && td.Line <= len(lines) {
				rawLn = lines[td.Line-1]
			}
			syms = append(syms, Symbol{
				Name:     td.Name,
				Kind:     kind,
				Detail:   detail,
				Preview:  td.Preview,
				Path:     absPath,
				RelPath:  relPath,
				Line:     td.Line,
				Column:   findTokenColumn(rawLn, td.Name),
				Package:  td.Package,
				FullName: td.FullName,
			})
			for _, md := range td.Methods {
				mRaw := ""
				if md.Line >= 1 && md.Line <= len(lines) {
					mRaw = lines[md.Line-1]
				}
				mFull := td.FullName
				if mFull == "" {
					mFull = td.Name
				}
				if mFull != "" {
					mFull = mFull + "#" + md.Name
				}
				syms = append(syms, Symbol{
					Name:      md.Name,
					Kind:      "method",
					Detail:    md.Detail,
					Preview:   md.Preview,
					Container: td.Name,
					Package:   td.Package,
					FullName:  mFull,
					Path:      absPath,
					RelPath:   relPath,
					Line:      md.Line,
					Column:    findTokenColumn(mRaw, md.Name),
				})
			}
		}
		// Also extract fields (public, protected, private, package-private, and @Resource/@Autowired) at class-member depth
		inBlock := false
		braceDepth := 0
		for i, rawLine := range lines {
			lineNum := i + 1
			codeLine := stripCommentsFromLine(rawLine, &inBlock)
			opens, closes := countOpenCloseBraces(codeLine)
			trimmed, _ := stripLeadingAnnotations(codeLine)
			trimmed = strings.TrimSpace(trimmed)
			if trimmed != "" && !strings.Contains(trimmed, "(") && (strings.HasSuffix(trimmed, ";") || strings.Contains(trimmed, "=")) {
				// Match direct class member (not inside a method body)
				var owner *typeDecl
				for _, td := range types {
					if lineNum > td.Line && (td.EndLine == 0 || lineNum < td.EndLine) && td.Kind != "enum" {
						owner = td
					}
				}
				if owner != nil && braceDepth == 1 {
					if m := reJavaField.FindStringSubmatch(trimmed); m != nil {
						typePart := strings.TrimSpace(m[1])
						namePart := strings.TrimSpace(m[2])
						firstTok := strings.Fields(typePart)[0]
						if !javaStatementKeywords[firstTok] && !javaStatementKeywords[namePart] && reIdentToken.MatchString(namePart) {
							fFull := owner.FullName
							if fFull == "" {
								fFull = owner.Name
							}
							if fFull != "" {
								fFull = fFull + "#" + namePart
							}
							syms = append(syms, Symbol{
								Name:      namePart,
								Kind:      "field",
								Detail:    typePart,
								Preview:   trimPreview(rawLine),
								Container: owner.Name,
								Package:   owner.Package,
								FullName:  fFull,
								Path:      absPath,
								RelPath:   relPath,
								Line:      lineNum,
								Column:    findTokenColumn(rawLine, namePart),
							})
						}
					}
				}
			}
			braceDepth += opens - closes
			if braceDepth < 0 {
				braceDepth = 0
			}
		}
		sort.Slice(syms, func(i, j int) bool {
			return syms[i].Line < syms[j].Line
		})
	case "python":
		lines := strings.Split(content, "\n")
		currentClass := ""
		classIndent := -1
		for i, line := range lines {
			lineNum := i + 1
			trimmed := strings.TrimSpace(line)
			if trimmed == "" || strings.HasPrefix(trimmed, "#") {
				continue
			}
			indent := len(line) - len(strings.TrimLeft(line, " \t"))
			if currentClass != "" && indent <= classIndent {
				currentClass = ""
				classIndent = -1
			}
			prev := trimPreview(line)
			if m := rePyClass.FindStringSubmatch(line); m != nil {
				currentClass = m[2]
				classIndent = len(m[1])
				syms = append(syms, Symbol{
					Name: m[2], Kind: "class", Preview: prev, Path: absPath, RelPath: relPath,
					Line: lineNum, Column: findTokenColumn(line, m[2]),
				})
			} else if pyInd, pyName, pyParams, ok := extractPyDefSignature(lines, i); ok {
				kind := "function"
				container := ""
				if currentClass != "" && len(pyInd) > classIndent {
					kind = "method"
					container = currentClass
				}
				syms = append(syms, Symbol{
					Name: pyName, Kind: kind, Detail: "(" + pyParams + ")", Preview: prev, Container: container,
					Path: absPath, RelPath: relPath, Line: lineNum, Column: findTokenColumn(line, pyName),
				})
			}
		}
	case "typescript", "javascript":
		syms = extractTSFunctionSymbols(absPath, relPath, lang, content, 0)
	case "go":
		lines := strings.Split(content, "\n")
		inIface := ""
		for i, line := range lines {
			lineNum := i + 1
			prev := trimPreview(line)
			if m := reGoType.FindStringSubmatch(line); m != nil {
				kind := "type"
				if m[2] == "struct" || m[2] == "interface" {
					kind = m[2]
				}
				if kind == "interface" && strings.Contains(line, "{") {
					inIface = m[1]
				}
				syms = append(syms, Symbol{
					Name: m[1], Kind: kind, Preview: prev, Path: absPath, RelPath: relPath,
					Line: lineNum, Column: findTokenColumn(line, m[1]),
				})
			} else if inIface != "" {
				if strings.TrimSpace(line) == "}" {
					inIface = ""
				} else if mm := reGoIfaceMeth.FindStringSubmatch(line); mm != nil {
					syms = append(syms, Symbol{
						Name: mm[1], Kind: "method", Detail: "(" + strings.TrimSpace(mm[2]) + ")", Preview: prev,
						Container: inIface, Path: absPath, RelPath: relPath, Line: lineNum, Column: findTokenColumn(line, mm[1]),
					})
				}
			} else if m := reGoFunc.FindStringSubmatch(line); m != nil {
				kind := "function"
				container := m[1]
				if container != "" {
					kind = "method"
				}
				syms = append(syms, Symbol{
					Name: m[2], Kind: kind, Detail: "(" + strings.TrimSpace(m[3]) + ")", Preview: prev,
					Container: container, Path: absPath, RelPath: relPath, Line: lineNum, Column: findTokenColumn(line, m[2]),
				})
			}
		}
	case "rust":
		lines := strings.Split(content, "\n")
		for i, line := range lines {
			lineNum := i + 1
			prev := trimPreview(line)
			if m := reRustItem.FindStringSubmatch(line); m != nil {
				kind := m[1]
				if kind == "fn" {
					kind = "function"
				}
				syms = append(syms, Symbol{
					Name: m[2], Kind: kind, Preview: prev, Path: absPath, RelPath: relPath,
					Line: lineNum, Column: findTokenColumn(line, m[2]),
				})
			}
		}
	case "c", "cpp":
		lines := strings.Split(content, "\n")
		inBlock := false
		for i, line := range lines {
			lineNum := i + 1
			codeLine := stripCommentsFromLine(line, &inBlock)
			trimmed := strings.TrimSpace(codeLine)
			if trimmed == "" || strings.HasPrefix(trimmed, "#") {
				continue
			}
			prev := trimPreview(line)
			if m := reCType.FindStringSubmatch(codeLine); m != nil && !strings.HasSuffix(trimmed, ";") {
				syms = append(syms, Symbol{
					Name: m[2], Kind: m[1], Preview: prev, Path: absPath, RelPath: relPath,
					Line: lineNum, Column: findTokenColumn(line, m[2]),
				})
			} else {
				joined := codeLine
				if strings.Contains(joined, "(") && !strings.ContainsAny(joined, "{;") && i+1 < len(lines) {
					nextTr := strings.TrimSpace(lines[i+1])
					if strings.HasPrefix(nextTr, "{") {
						joined += " {"
					}
				}
				if m := reCFunc.FindStringSubmatch(joined); m != nil && !javaStatementKeywords[m[2]] {
					kind := "function"
					if m[1] != "" {
						kind = "method"
					}
					syms = append(syms, Symbol{
						Name: m[2], Kind: kind, Detail: "(" + strings.TrimSpace(m[3]) + ")", Preview: prev,
						Container: m[1], Path: absPath, RelPath: relPath, Line: lineNum, Column: findTokenColumn(line, m[2]),
					})
				}
			}
		}
	case "csharp":
		lines := strings.Split(content, "\n")
		inBlock := false
		curType := ""
		for i, line := range lines {
			lineNum := i + 1
			codeLine := stripCommentsFromLine(line, &inBlock)
			prev := trimPreview(line)
			if m := reCSharpType.FindStringSubmatch(codeLine); m != nil {
				curType = m[2]
				syms = append(syms, Symbol{
					Name: m[2], Kind: m[1], Preview: prev, Path: absPath, RelPath: relPath,
					Line: lineNum, Column: findTokenColumn(line, m[2]),
				})
			} else if m := reCSharpMethod.FindStringSubmatch(codeLine); m != nil && !javaStatementKeywords[m[1]] {
				syms = append(syms, Symbol{
					Name: m[1], Kind: "method", Detail: "(" + strings.TrimSpace(m[2]) + ")", Preview: prev,
					Container: curType, Path: absPath, RelPath: relPath, Line: lineNum, Column: findTokenColumn(line, m[1]),
				})
			}
		}
	case "php":
		lines := strings.Split(content, "\n")
		curType := ""
		for i, line := range lines {
			lineNum := i + 1
			prev := trimPreview(line)
			if m := rePHPType.FindStringSubmatch(line); m != nil {
				curType = m[2]
				syms = append(syms, Symbol{
					Name: m[2], Kind: m[1], Preview: prev, Path: absPath, RelPath: relPath,
					Line: lineNum, Column: findTokenColumn(line, m[2]),
				})
			} else if m := rePHPFunc.FindStringSubmatch(line); m != nil {
				kind := "function"
				if curType != "" {
					kind = "method"
				}
				syms = append(syms, Symbol{
					Name: m[1], Kind: kind, Detail: "(" + strings.TrimSpace(m[2]) + ")", Preview: prev,
					Container: curType, Path: absPath, RelPath: relPath, Line: lineNum, Column: findTokenColumn(line, m[1]),
				})
			}
		}
	case "ruby":
		lines := strings.Split(content, "\n")
		curType := ""
		for i, line := range lines {
			lineNum := i + 1
			prev := trimPreview(line)
			if m := reRubyType.FindStringSubmatch(line); m != nil {
				curType = simpleTypeName(m[2])
				syms = append(syms, Symbol{
					Name: curType, Kind: m[1], Preview: prev, Path: absPath, RelPath: relPath,
					Line: lineNum, Column: findTokenColumn(line, curType),
				})
			} else if m := reRubyDef.FindStringSubmatch(line); m != nil {
				kind := "function"
				if curType != "" {
					kind = "method"
				}
				syms = append(syms, Symbol{
					Name: m[1], Kind: kind, Preview: prev, Container: curType,
					Path: absPath, RelPath: relPath, Line: lineNum, Column: findTokenColumn(line, m[1]),
				})
			}
		}
	case "swift":
		lines := strings.Split(content, "\n")
		curType := ""
		for i, line := range lines {
			lineNum := i + 1
			prev := trimPreview(line)
			if m := reSwiftType.FindStringSubmatch(line); m != nil {
				curType = m[2]
				syms = append(syms, Symbol{
					Name: m[2], Kind: m[1], Preview: prev, Path: absPath, RelPath: relPath,
					Line: lineNum, Column: findTokenColumn(line, m[2]),
				})
			} else if m := reSwiftFunc.FindStringSubmatch(line); m != nil {
				kind := "function"
				if curType != "" {
					kind = "method"
				}
				syms = append(syms, Symbol{
					Name: m[1], Kind: kind, Detail: "(" + strings.TrimSpace(m[2]) + ")", Preview: prev,
					Container: curType, Path: absPath, RelPath: relPath, Line: lineNum, Column: findTokenColumn(line, m[1]),
				})
			}
		}
	case "scala":
		lines := strings.Split(content, "\n")
		curType := ""
		for i, line := range lines {
			lineNum := i + 1
			prev := trimPreview(line)
			if m := reScalaType.FindStringSubmatch(line); m != nil {
				curType = m[2]
				syms = append(syms, Symbol{
					Name: m[2], Kind: m[1], Preview: prev, Path: absPath, RelPath: relPath,
					Line: lineNum, Column: findTokenColumn(line, m[2]),
				})
			} else if m := reScalaDef.FindStringSubmatch(line); m != nil {
				kind := "function"
				if curType != "" {
					kind = "method"
				}
				syms = append(syms, Symbol{
					Name: m[1], Kind: kind, Preview: prev, Container: curType,
					Path: absPath, RelPath: relPath, Line: lineNum, Column: findTokenColumn(line, m[1]),
				})
			}
		}
	case "shell":
		lines := strings.Split(content, "\n")
		for i, line := range lines {
			lineNum := i + 1
			prev := trimPreview(line)
			if m := reShellFunc.FindStringSubmatch(line); m != nil {
				fn := m[1]
				if fn == "" {
					fn = m[2]
				}
				if fn != "" {
					syms = append(syms, Symbol{
						Name: fn, Kind: "function", Preview: prev, Path: absPath, RelPath: relPath,
						Line: lineNum, Column: findTokenColumn(line, fn),
					})
				}
			}
		}
	case "sql":
		lines := strings.Split(content, "\n")
		for i, line := range lines {
			lineNum := i + 1
			prev := trimPreview(line)
			if m := reSQLCreate.FindStringSubmatch(line); m != nil {
				syms = append(syms, Symbol{
					Name: m[2], Kind: strings.ToLower(m[1]), Preview: prev, Path: absPath, RelPath: relPath,
					Line: lineNum, Column: findTokenColumn(line, m[2]),
				})
			}
		}
	case "markdown":
		lines := strings.Split(content, "\n")
		for i, line := range lines {
			lineNum := i + 1
			prev := trimPreview(line)
			if m := reMDHeading.FindStringSubmatch(line); m != nil {
				syms = append(syms, Symbol{
					Name: strings.TrimSpace(m[2]), Kind: "heading", Detail: "H" + string(rune('0'+len(m[1]))), Preview: prev,
					Path: absPath, RelPath: relPath, Line: lineNum, Column: 1,
				})
			}
		}
	case "xml":
		lines := strings.Split(content, "\n")
		for _, td := range parseMyBatisXMLTypes(absPath, relPath, lines) {
			ns := ""
			if len(td.FullParents) > 0 {
				ns = td.FullParents[0]
			}
			simple := ""
			if len(td.Parents) > 0 {
				simple = td.Parents[0]
			}
			pkg := ""
			if dot := strings.LastIndex(ns, "."); dot > 0 {
				pkg = ns[:dot]
			}
			if simple != "" {
				syms = append(syms, Symbol{
					Name:     simple,
					Kind:     "mapper",
					Detail:   "MyBatis XML",
					Preview:  td.Preview,
					Package:  pkg,
					FullName: ns,
					Path:     absPath,
					RelPath:  relPath,
					Line:     td.Line,
					Column:   1,
				})
			}
			for _, md := range td.Methods {
				full := md.Name
				if ns != "" {
					full = ns + "#" + md.Name
				} else if simple != "" {
					full = simple + "#" + md.Name
				}
				syms = append(syms, Symbol{
					Name:      md.Name,
					Kind:      "method",
					Detail:    md.Detail,
					Preview:   md.Preview,
					Container: simple,
					Package:   pkg,
					FullName:  full,
					Path:      absPath,
					RelPath:   relPath,
					Line:      md.Line,
					Column:    1,
				})
			}
		}
		for i, line := range lines {
			lineNum := i + 1
			prev := trimPreview(line)
			if m := reXMLArtifact.FindStringSubmatch(line); m != nil {
				syms = append(syms, Symbol{
					Name: m[1], Kind: "tag", Detail: "artifactId", Preview: prev,
					Path: absPath, RelPath: relPath, Line: lineNum, Column: findTokenColumn(line, m[1]),
				})
			}
		}
	}

	// Normalize Package/FullName for all languages (Python/TS/Go/Rust/C++/C#/etc.)
	for i := range syms {
		if syms[i].FullName == "" {
			if syms[i].Container != "" {
				if syms[i].Package != "" {
					syms[i].FullName = syms[i].Package + "." + syms[i].Container + "#" + syms[i].Name
				} else {
					syms[i].FullName = syms[i].Container + "#" + syms[i].Name
				}
			} else if syms[i].Package != "" {
				syms[i].FullName = syms[i].Package + "." + syms[i].Name
			} else {
				syms[i].FullName = syms[i].Name
			}
		}
	}
	if syms == nil {
		syms = []Symbol{}
	}
	return syms
}

func (m *Manager) ExtractFileSymbols(path string) ([]Symbol, error) {
	abs, err := m.ResolvePath(path)
	if err != nil {
		return nil, err
	}
	data, err := os.ReadFile(abs)
	if err != nil {
		return nil, err
	}
	if IsBinaryBytes(data) {
		return []Symbol{}, nil
	}
	return ExtractSymbolsFromContent(abs, m.RelPath(abs), string(data)), nil
}

func readSmallTextFile(p string, maxBytes int64) (string, bool) {
	info, err := os.Stat(p)
	if err != nil || info.IsDir() || info.Size() > maxBytes {
		return "", false
	}
	f, err := os.Open(p)
	if err != nil {
		return "", false
	}
	defer f.Close()
	var buf strings.Builder
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64*1024), 1024*1024)
	for sc.Scan() {
		buf.WriteString(sc.Text())
		buf.WriteByte('\n')
	}
	return buf.String(), true
}

func readFastSmallFile(p string, maxBytes int64) (string, bool) {
	info, err := os.Stat(p)
	if err != nil || info.IsDir() || info.Size() == 0 || info.Size() > maxBytes {
		return "", false
	}
	data, err := os.ReadFile(p)
	if err != nil || IsBinaryBytes(data) {
		return "", false
	}
	return string(data), true
}

func symbolKindRank(kind string) int {
	switch kind {
	case "class", "interface", "struct", "enum", "record", "trait", "type":
		return 100
	case "method", "function":
		return 60
	case "field":
		return 30
	default:
		return 10
	}
}

// locateWordAtColumn finds the byte index [start, end) of `word` on `lineText` nearest to 1-based `col` (or first match if col <= 0).
func locateWordAtColumn(lineText, word string, col int) (int, int, bool) {
	if word == "" || lineText == "" {
		return 0, 0, false
	}
	re := regexp.MustCompile(`\b` + regexp.QuoteMeta(word) + `\b`)
	locs := re.FindAllStringIndex(lineText, -1)
	if len(locs) == 0 {
		return 0, 0, false
	}
	if col <= 0 {
		return locs[0][0], locs[0][1], true
	}
	col0 := col - 1
	bestIdx := 0
	bestDist := 1 << 30
	for i, loc := range locs {
		if col0 >= loc[0] && col0 <= loc[1] {
			return loc[0], loc[1], true
		}
		dist := 0
		if col0 < loc[0] {
			dist = loc[0] - col0
		} else {
			dist = col0 - loc[1]
		}
		if dist < bestDist {
			bestDist = dist
			bestIdx = i
		}
	}
	return locs[bestIdx][0], locs[bestIdx][1], true
}

// isCallSiteAt reports whether the occurrence of `word` at (line, col) is directly invoked (`word(` or `word<T>(`).
func isCallSiteAt(lineText, word string, col int) bool {
	_, end, ok := locateWordAtColumn(lineText, word, col)
	if !ok {
		return false
	}
	rest := strings.TrimSpace(lineText[end:])
	if strings.HasPrefix(rest, "(") {
		return true
	}
	// Generic call: `foo<Bar>(...)`
	if strings.HasPrefix(rest, "<") {
		depth := 0
		for i := 0; i < len(rest); i++ {
			if rest[i] == '<' {
				depth++
			} else if rest[i] == '>' {
				depth--
				if depth == 0 {
					after := strings.TrimSpace(rest[i+1:])
					return strings.HasPrefix(after, "(")
				}
			}
		}
	}
	return false
}

// extractReceiverAtColumn checks if `word` at (lineText, col) is preceded by `recv.` / `recv::` / `recv->` / `recv?.`.
// Returns receiver identifier and whether `recv` itself is preceded by a member operator (e.g. `s.WS.Method` -> chained=true).
func extractReceiverAtColumn(lineText, word string, col int) (recv string, chained bool) {
	start, _, ok := locateWordAtColumn(lineText, word, col)
	if !ok || start <= 0 {
		return "", false
	}
	before := strings.TrimRight(lineText[:start], " \t")
	opLen := 0
	if strings.HasSuffix(before, "?.") || strings.HasSuffix(before, "::") || strings.HasSuffix(before, "->") {
		opLen = 2
	} else if strings.HasSuffix(before, ".") {
		opLen = 1
	}
	if opLen == 0 {
		return "", false
	}
	beforeOp := strings.TrimRight(before[:len(before)-opLen], " \t")
	// Handle optional `)`? Only identifier receivers for now (e.g., `this.svc.foo` -> recv=`svc`, chained=true)
	endIdent := len(beforeOp)
	i := endIdent - 1
	for i >= 0 {
		c := beforeOp[i]
		if (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '$' {
			i--
		} else {
			break
		}
	}
	startIdent := i + 1
	if startIdent >= endIdent {
		return "", false
	}
	recv = beforeOp[startIdent:endIdent]
	if !reIdentToken.MatchString(recv) {
		return "", false
	}
	preRecv := strings.TrimRight(beforeOp[:startIdent], " \t")
	if strings.HasSuffix(preRecv, ".") || strings.HasSuffix(preRecv, "?.") || strings.HasSuffix(preRecv, "->") || strings.HasSuffix(preRecv, "::") {
		chained = true
	}
	return recv, chained
}

// inferReceiverTypeInFile inspects `line` (and optional 1-based `col`) for `receiver.word` or `Type::word`
// and resolves `receiver`'s declared type, handling `this.field.method()`, `self.field.method()`, `s.WS.Method()`, and constructors.
func inferReceiverTypeInFile(content, lang, word string, line, col int, fileTypes []*typeDecl) string {
	lines := strings.Split(content, "\n")
	if line < 1 || line > len(lines) {
		return ""
	}
	targetLine := lines[line-1]
	recv, chained := extractReceiverAtColumn(targetLine, word, col)
	if recv == "" {
		return ""
	}
	if recv == "this" || recv == "self" {
		for _, td := range fileTypes {
			if line >= td.Line && (td.EndLine == 0 || line <= td.EndLine) {
				return td.Name
			}
		}
		return ""
	}
	if recv == "super" {
		for _, td := range fileTypes {
			if line >= td.Line && (td.EndLine == 0 || line <= td.EndLine) && len(td.Parents) > 0 {
				return td.Parents[0]
			}
		}
		return ""
	}

	qr := regexp.QuoteMeta(recv)
	// Search declarations in file (preferring declarations before `line`, then anywhere in file for fields).
	reJavaDecl := regexp.MustCompile(`\b([A-Z][A-Za-z0-9_$.]*)(?:<[^;{}()]*>)?(?:\[\])?\s+` + qr + `\b`)
	reColonDecl := regexp.MustCompile(`\b` + qr + `\s*\??\s*:\s*(?:readonly\s+)?([A-Z][A-Za-z0-9_$.]*)`)
	reNewAssign := regexp.MustCompile(`\b` + qr + `\s*=\s*new\s+([A-Z][A-Za-z0-9_$.]*)\s*(?:<[^>]*>)?\s*\(`)
	reGoDecl := regexp.MustCompile(`\b` + qr + `\s+\*?([A-Za-z_][A-Za-z0-9_.]*)`)
	reGoCtor := regexp.MustCompile(`\b` + qr + `\s*:?=\s*(?:&([A-Z][A-Za-z0-9_.]*)\s*\{|(?:[a-z0-9_]+\.)?New([A-Z][A-Za-z0-9_]*)\s*\()`)
	rePyAssign := regexp.MustCompile(`\b(?:self\.)?` + qr + `\s*=\s*([A-Z][A-Za-z0-9_]*)\s*\(`)

	checkLine := func(l string) string {
		switch lang {
		case "java", "groovy":
			if dm := reJavaDecl.FindStringSubmatch(l); dm != nil {
				return simpleTypeName(dm[1])
			}
			if dm := reNewAssign.FindStringSubmatch(l); dm != nil {
				return simpleTypeName(dm[1])
			}
		case "kotlin", "typescript", "javascript":
			if dm := reColonDecl.FindStringSubmatch(l); dm != nil {
				return simpleTypeName(dm[1])
			}
			if dm := reNewAssign.FindStringSubmatch(l); dm != nil {
				return simpleTypeName(dm[1])
			}
		case "python":
			if dm := reColonDecl.FindStringSubmatch(l); dm != nil {
				return simpleTypeName(dm[1])
			}
			if dm := rePyAssign.FindStringSubmatch(l); dm != nil {
				return simpleTypeName(dm[1])
			}
		case "go":
			if dm := reGoCtor.FindStringSubmatch(l); dm != nil {
				if dm[1] != "" {
					return simpleTypeName(dm[1])
				}
				if dm[2] != "" {
					return simpleTypeName(dm[2])
				}
			}
			if dm := reGoDecl.FindStringSubmatch(l); dm != nil {
				t := simpleTypeName(dm[1])
				if t != "" && t[0] >= 'A' && t[0] <= 'Z' {
					return t
				}
			}
		}
		return ""
	}

	// Scan backwards from line-1 to top first (nearest local var / parameter / field above)
	for i := line - 1; i >= 0; i-- {
		if t := checkLine(lines[i]); t != "" {
			return t
		}
	}
	// Then scan below (e.g., Java field declared at bottom of class)
	for i := line; i < len(lines); i++ {
		if t := checkLine(lines[i]); t != "" {
			return t
		}
	}
	// Static / method-reference receiver starting with Uppercase ONLY if NOT a chained field access like `s.WS.Method()`
	if !chained && len(recv) > 0 && recv[0] >= 'A' && recv[0] <= 'Z' {
		return recv
	}
	return ""
}

func extractFileImports(content string) (pkg string, imports map[string]string, wild []string) {
	imports = map[string]string{}
	for _, l := range strings.Split(content, "\n") {
		if m := reJavaPkgLine.FindStringSubmatch(l); m != nil {
			pkg = m[1]
		} else if m := reJavaImpLine.FindStringSubmatch(l); m != nil {
			imp := m[2]
			if strings.HasSuffix(imp, ".*") {
				wild = append(wild, strings.TrimSuffix(imp, ".*"))
			} else {
				imports[simpleTypeName(imp)] = imp
			}
		}
	}
	return pkg, imports, wild
}

type crossLangImportInfo struct {
	// namedFile maps local identifier (or alias) -> resolved absolute file path (TS/JS/Python)
	namedFile map[string]string
	// namedOrig maps local alias -> original exported symbol name
	namedOrig map[string]string
	// nsTarget maps namespace/package alias (e.g. `utils`, `ws`) -> file or directory path
	nsTarget map[string]string
	// javaStaticMember maps static imported member name -> owner class FQN (e.g. `helper` -> `com.foo.Util`)
	javaStaticMember map[string]string
	// javaStaticWild lists owner class FQNs from `import static com.foo.Util.*;`
	javaStaticWild []string
}

var (
	reTSNamedImport   = regexp.MustCompile(`^\s*import\s+(?:type\s+)?\{([^}]+)\}\s+from\s+["']([^"']+)["']`)
	reTSDefaultImport = regexp.MustCompile(`^\s*import\s+(?:type\s+)?([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*,\s*\{([^}]+)\})?\s+from\s+["']([^"']+)["']`)
	reTSStarImport    = regexp.MustCompile(`^\s*import\s+\*\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)\s+from\s+["']([^"']+)["']`)
	reTSRequireDestr  = regexp.MustCompile(`^\s*(?:const|let|var)\s+\{([^}]+)\}\s*=\s*require\s*\(\s*["']([^"']+)["']\s*\)`)
	reTSRequireNs     = regexp.MustCompile(`^\s*(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*require\s*\(\s*["']([^"']+)["']\s*\)`)
	reGoImportAlias   = regexp.MustCompile(`^\s*(?:import\s+)?(?:([A-Za-z_][A-Za-z0-9_]*)\s+)?"([^"]+)"`)
)

func resolveTSRelativeFile(fromDir, spec string) string {
	if !strings.HasPrefix(spec, ".") {
		return ""
	}
	base := filepath.Clean(filepath.Join(fromDir, filepath.FromSlash(spec)))
	cands := []string{
		base,
		base + ".ts", base + ".tsx", base + ".mts", base + ".js", base + ".jsx", base + ".mjs", base + ".vue",
		filepath.Join(base, "index.ts"), filepath.Join(base, "index.tsx"), filepath.Join(base, "index.js"), filepath.Join(base, "index.jsx"),
	}
	for _, c := range cands {
		if st, err := os.Stat(c); err == nil && !st.IsDir() {
			return c
		}
	}
	return ""
}

func resolvePyModuleFile(root, fromDir, modSpec string) string {
	leadingDots := 0
	for leadingDots < len(modSpec) && modSpec[leadingDots] == '.' {
		leadingDots++
	}
	baseDir := fromDir
	if leadingDots > 1 {
		for k := 1; k < leadingDots; k++ {
			baseDir = filepath.Dir(baseDir)
		}
	}
	modPath := strings.ReplaceAll(modSpec[leadingDots:], ".", "/")
	var cands []string
	if modPath != "" {
		if leadingDots > 0 {
			cands = append(cands,
				filepath.Join(baseDir, filepath.FromSlash(modPath)+".py"),
				filepath.Join(baseDir, filepath.FromSlash(modPath), "__init__.py"),
			)
		}
		cands = append(cands,
			filepath.Join(fromDir, filepath.FromSlash(modPath)+".py"),
			filepath.Join(fromDir, filepath.FromSlash(modPath), "__init__.py"),
			filepath.Join(root, filepath.FromSlash(modPath)+".py"),
			filepath.Join(root, filepath.FromSlash(modPath), "__init__.py"),
			filepath.Join(root, "src", filepath.FromSlash(modPath)+".py"),
			filepath.Join(root, "src", filepath.FromSlash(modPath), "__init__.py"),
		)
	} else if leadingDots > 0 {
		cands = append(cands, filepath.Join(baseDir, "__init__.py"))
	}
	for _, c := range cands {
		if st, err := os.Stat(c); err == nil && !st.IsDir() {
			return c
		}
	}
	return ""
}

func extractCrossLangImports(root, fromAbs, lang, content string) *crossLangImportInfo {
	info := &crossLangImportInfo{
		namedFile:        map[string]string{},
		namedOrig:        map[string]string{},
		nsTarget:         map[string]string{},
		javaStaticMember: map[string]string{},
	}
	fromDir := filepath.Dir(fromAbs)
	lines := strings.Split(content, "\n")

	switch lang {
	case "java", "kotlin", "groovy":
		for _, l := range lines {
			if m := reJavaImpLine.FindStringSubmatch(l); m != nil && strings.TrimSpace(m[1]) == "static" {
				imp := m[2]
				if strings.HasSuffix(imp, ".*") {
					info.javaStaticWild = append(info.javaStaticWild, strings.TrimSuffix(imp, ".*"))
				} else if dot := strings.LastIndexByte(imp, '.'); dot > 0 {
					ownerFQN := imp[:dot]
					member := imp[dot+1:]
					info.javaStaticMember[member] = ownerFQN
				}
			}
		}
	case "typescript", "javascript":
		// Handle both single-line and multi-line `import { ... } from '...'`
		for i := 0; i < len(lines); i++ {
			l := lines[i]
			tr := strings.TrimSpace(l)
			if !strings.HasPrefix(tr, "import ") && !strings.Contains(tr, "require(") {
				continue
			}
			joined := l
			if strings.HasPrefix(tr, "import ") && !strings.Contains(joined, " from ") && !strings.Contains(joined, ";") {
				for j := i + 1; j < len(lines) && j <= i+12; j++ {
					joined += " " + strings.TrimSpace(lines[j])
					if strings.Contains(joined, " from ") {
						i = j
						break
					}
				}
			}
			registerNamed := func(listStr, target string) {
				for _, part := range strings.Split(listStr, ",") {
					p := strings.TrimSpace(part)
					p = strings.TrimPrefix(p, "type ")
					p = strings.TrimSpace(p)
					if p == "" {
						continue
					}
					orig, local := p, p
					if idx := strings.Index(p, " as "); idx > 0 {
						orig = strings.TrimSpace(p[:idx])
						local = strings.TrimSpace(p[idx+4:])
					}
					if reIdentToken.MatchString(local) {
						info.namedFile[local] = target
						info.namedOrig[local] = orig
					}
				}
			}
			if m := reTSNamedImport.FindStringSubmatch(joined); m != nil {
				if target := resolveTSRelativeFile(fromDir, m[2]); target != "" {
					registerNamed(m[1], target)
				}
			} else if m := reTSStarImport.FindStringSubmatch(joined); m != nil {
				if target := resolveTSRelativeFile(fromDir, m[2]); target != "" {
					info.nsTarget[m[1]] = target
				}
			} else if m := reTSDefaultImport.FindStringSubmatch(joined); m != nil {
				if target := resolveTSRelativeFile(fromDir, m[3]); target != "" {
					info.namedFile[m[1]] = target
					info.namedOrig[m[1]] = m[1]
					if m[2] != "" {
						registerNamed(m[2], target)
					}
				}
			} else if m := reTSRequireDestr.FindStringSubmatch(joined); m != nil {
				if target := resolveTSRelativeFile(fromDir, m[2]); target != "" {
					registerNamed(m[1], target)
				}
			} else if m := reTSRequireNs.FindStringSubmatch(joined); m != nil {
				if target := resolveTSRelativeFile(fromDir, m[2]); target != "" {
					info.nsTarget[m[1]] = target
				}
			}
		}
	case "python":
		for i := 0; i < len(lines); i++ {
			l := lines[i]
			if mFrom := rePyImportFrom.FindStringSubmatch(l); mFrom != nil {
				itemsStr := mFrom[2]
				if strings.Contains(itemsStr, "(") && !strings.Contains(itemsStr, ")") {
					for j := i + 1; j < len(lines) && j <= i+12; j++ {
						itemsStr += " " + strings.TrimSpace(lines[j])
						if strings.Contains(lines[j], ")") {
							i = j
							break
						}
					}
				}
				itemsStr = strings.Trim(strings.TrimSpace(itemsStr), "()")
				target := resolvePyModuleFile(root, fromDir, mFrom[1])
				for _, part := range strings.Split(itemsStr, ",") {
					p := strings.TrimSpace(part)
					if p == "" || p == "*" {
						continue
					}
					orig, local := p, p
					if idx := strings.Index(p, " as "); idx > 0 {
						orig = strings.TrimSpace(p[:idx])
						local = strings.TrimSpace(p[idx+4:])
					}
					if reIdentToken.MatchString(local) {
						if target != "" {
							info.namedFile[local] = target
							info.namedOrig[local] = orig
						} else if subTarget := resolvePyModuleFile(root, fromDir, mFrom[1]+"."+orig); subTarget != "" {
							info.nsTarget[local] = subTarget
						}
					}
				}
			} else if mMod := rePyImportMod.FindStringSubmatch(l); mMod != nil {
				rest := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(l), "import "))
				for _, part := range strings.Split(rest, ",") {
					p := strings.TrimSpace(part)
					orig, local := p, simpleTypeName(p)
					if idx := strings.Index(p, " as "); idx > 0 {
						orig = strings.TrimSpace(p[:idx])
						local = strings.TrimSpace(p[idx+4:])
					}
					if target := resolvePyModuleFile(root, fromDir, orig); target != "" && reIdentToken.MatchString(local) {
						info.nsTarget[local] = target
					}
				}
			}
		}
	case "go":
		inImportBlock := false
		for _, l := range lines {
			tr := strings.TrimSpace(l)
			if strings.HasPrefix(tr, "import (") {
				inImportBlock = true
				continue
			}
			if inImportBlock && tr == ")" {
				inImportBlock = false
				continue
			}
			if inImportBlock || strings.HasPrefix(tr, "import ") {
				if m := reGoImportAlias.FindStringSubmatch(l); m != nil {
					pkgPath := m[2]
					alias := m[1]
					if alias == "" {
						segs := strings.Split(pkgPath, "/")
						alias = segs[len(segs)-1]
					}
					if alias != "" && alias != "_" && alias != "." {
						segs := strings.Split(pkgPath, "/")
						for start := 0; start < len(segs); start++ {
							sub := filepath.Join(root, filepath.Join(segs[start:]...))
							if st, err := os.Stat(sub); err == nil && st.IsDir() {
								info.nsTarget[alias] = sub
								break
							}
						}
					}
				}
			}
		}
	}
	return info
}

func findTokenColumn(line, token string) int {
	if token == "" {
		return 1
	}
	re := regexp.MustCompile(`\b` + regexp.QuoteMeta(token) + `\b`)
	if loc := re.FindStringIndex(line); loc != nil {
		return loc[0] + 1
	}
	if idx := strings.Index(line, token); idx >= 0 {
		return idx + 1
	}
	return 1
}

var (
	reTSImportFrom = regexp.MustCompile(`(?:from\s+|require\s*\(\s*)["']([^"']+)["']`)
	rePyImportFrom = regexp.MustCompile(`^\s*from\s+([A-Za-z0-9_.]+)\s+import\s+(.+)`)
	rePyImportMod  = regexp.MustCompile(`^\s*import\s+([A-Za-z0-9_.]+)`)
	reGoImportLine = regexp.MustCompile(`"([^"]+)"`)
	reLocalGoShort = regexp.MustCompile(`^\s*(?:[A-Za-z_][A-Za-z0-9_]*\s*,\s*)*([A-Za-z_][A-Za-z0-9_]*)\s*(?:,\s*[A-Za-z_][A-Za-z0-9_]*\s*)*:=`)
	reLocalGoVar   = regexp.MustCompile(`^\s*var\s+([A-Za-z_][A-Za-z0-9_]*)\b`)
	reLocalGoRange = regexp.MustCompile(`^\s*for\s+(?:[A-Za-z_][A-Za-z0-9_]*\s*,\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*:=\s*range\b`)
	reLocalTSDecl  = regexp.MustCompile(`^\s*(?:export\s+)?(?:const|let|var)\s+`)
	reLocalJavaVar = regexp.MustCompile(`^\s*(?:final\s+)?(?:var|val|[A-Za-z_$][A-Za-z0-9_$<>\[\],\?\s\.]*?)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:=|;|:\s)`)
	reLocalPyAsgn  = regexp.MustCompile(`^\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?::[^=]+)?=`)
	reLocalPyFor   = regexp.MustCompile(`^\s*(?:async\s+)?for\s+(?:[A-Za-z_][A-Za-z0-9_]*\s*,\s*)*([A-Za-z_][A-Za-z0-9_]*)\s+in\b`)
	reLocalPyAs    = regexp.MustCompile(`\bas\s+([A-Za-z_][A-Za-z0-9_]*)\b`)
	reCatchParam   = regexp.MustCompile(`\bcatch\s*\((?:[^)]*\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\s*\)`)
)

func (m *Manager) resolveImportTargetAtLine(root, fromAbs, content, lang, word string, line int) []Symbol {
	if fromAbs == "" || line <= 0 {
		return nil
	}
	lines := strings.Split(content, "\n")
	if line > len(lines) {
		return nil
	}
	rawLine := lines[line-1]
	trimmed := strings.TrimSpace(rawLine)
	fromDir := filepath.Dir(fromAbs)

	jumpToFileOrSymbol := func(targetAbs, symName string) []Symbol {
		if targetAbs == "" {
			return nil
		}
		st, err := os.Stat(targetAbs)
		if err != nil || st.IsDir() {
			return nil
		}
		rel := m.RelPath(targetAbs)
		if symName != "" {
			if c, ok := readFastSmallFile(targetAbs, 1024*1024); ok {
				syms := ExtractSymbolsFromContent(targetAbs, rel, c)
				for _, s := range syms {
					if s.Name == symName {
						if s.Column <= 0 {
							s.Column = 1
						}
						return []Symbol{s}
					}
				}
			}
		}
		return []Symbol{{
			Name:    filepath.Base(targetAbs),
			Kind:    "file",
			Detail:  "import target",
			Preview: trimPreview(trimmed),
			Path:    targetAbs,
			RelPath: rel,
			Line:    1,
			Column:  1,
		}}
	}

	switch lang {
	case "typescript", "javascript":
		if mImp := reTSImportFrom.FindStringSubmatch(rawLine); mImp != nil {
			spec := mImp[1]
			if target := resolveTSRelativeFile(fromDir, spec); target != "" {
				sym := word
				if strings.Contains(spec, word) || word == "import" || word == "from" || word == "require" || word == "type" {
					sym = ""
				}
				return jumpToFileOrSymbol(target, sym)
			}
		}
	case "java", "kotlin", "groovy":
		if mImp := reJavaImpLine.FindStringSubmatch(rawLine); mImp != nil {
			isStatic := strings.TrimSpace(mImp[1]) == "static"
			fqn := strings.TrimSuffix(mImp[2], ".*")
			targetTypeFQN := fqn
			staticMember := ""
			if isStatic && !strings.HasSuffix(mImp[2], ".*") {
				if dot := strings.LastIndexByte(fqn, '.'); dot > 0 {
					targetTypeFQN = fqn[:dot]
					staticMember = fqn[dot+1:]
				}
			}
			suffixes := []string{
				strings.ReplaceAll(targetTypeFQN, ".", "/") + ".java",
				strings.ReplaceAll(targetTypeFQN, ".", "/") + ".kt",
				strings.ReplaceAll(targetTypeFQN, ".", "/") + ".groovy",
			}
			var found string
			_ = filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
				if err != nil {
					return nil
				}
				if d.IsDir() {
					if DefaultIgnoredDirs[d.Name()] {
						return filepath.SkipDir
					}
					return nil
				}
				norm := filepath.ToSlash(p)
				for _, suf := range suffixes {
					if strings.HasSuffix(norm, "/"+suf) {
						found = p
						return filepath.SkipAll
					}
				}
				return nil
			})
			if found != "" {
				sym := simpleTypeName(targetTypeFQN)
				if staticMember != "" && (word == staticMember || word == "" || word == "import" || word == "static") {
					sym = staticMember
				} else if word != "" && word != "import" && word != "static" && word != sym {
					if strings.HasSuffix(fqn, "."+word) {
						sym = word
					}
				}
				return jumpToFileOrSymbol(found, sym)
			}
		}
	case "python":
		if mFrom := rePyImportFrom.FindStringSubmatch(rawLine); mFrom != nil {
			if target := resolvePyModuleFile(root, fromDir, mFrom[1]); target != "" {
				sym := word
				if word == "from" || word == "import" || strings.Contains(mFrom[1], word) {
					sym = ""
				}
				return jumpToFileOrSymbol(target, sym)
			}
		} else if mMod := rePyImportMod.FindStringSubmatch(rawLine); mMod != nil {
			if target := resolvePyModuleFile(root, fromDir, mMod[1]); target != "" {
				return jumpToFileOrSymbol(target, "")
			}
		}
	case "go":
		if strings.Contains(rawLine, `"`) && !strings.Contains(rawLine, ":=") && !strings.Contains(rawLine, "func ") {
			if mGo := reGoImportLine.FindStringSubmatch(rawLine); mGo != nil {
				pkg := strings.TrimSpace(mGo[1])
				segs := strings.Split(pkg, "/")
				for start := 0; start < len(segs); start++ {
					sub := filepath.Join(root, filepath.Join(segs[start:]...))
					if entries, err := os.ReadDir(sub); err == nil {
						for _, en := range entries {
							if !en.IsDir() && strings.HasSuffix(en.Name(), ".go") && !strings.HasSuffix(en.Name(), "_test.go") {
								return jumpToFileOrSymbol(filepath.Join(sub, en.Name()), "")
							}
						}
					}
				}
			}
		}
	}
	return nil
}

func (m *Manager) findMyBatisXMLReverseDef(word, fromAbs, content string, line int) []Symbol {
	if !strings.Contains(content, "<mapper") {
		return nil
	}
	lines := strings.Split(content, "\n")
	ns := ""
	for i := 0; i < len(lines) && i < 60; i++ {
		if strings.Contains(lines[i], "<mapper") {
			joined := lines[i]
			for j := i + 1; j < len(lines) && j <= i+5 && !strings.Contains(joined, ">"); j++ {
				joined += " " + lines[j]
			}
			if nm := reXMLNamespace.FindStringSubmatch(joined); nm != nil {
				ns = strings.TrimSpace(nm[1])
				break
			}
		}
	}
	if ns == "" {
		return nil
	}
	simple := simpleTypeName(ns)
	idx := m.buildWorkspaceTypeIndex()
	var targets []*typeDecl
	for _, c := range idx.bySimple[simple] {
		if c.FullName == ns || c.Kind == "interface" {
			targets = append(targets, c)
		}
	}
	if len(targets) == 0 {
		return nil
	}
	// 1. Clicking on `<select id="xxx">` line or on statement id word -> jump to Mapper interface method
	if line > 0 && line <= len(lines) {
		cur := lines[line-1]
		if sm := reXMLStmtStart.FindStringSubmatch(cur); sm != nil {
			joined := cur
			for j := line; j < len(lines) && j <= line+4 && !strings.Contains(joined, ">"); j++ {
				joined += " " + lines[j]
			}
			if idm := reXMLAttrID.FindStringSubmatch(joined); idm != nil {
				stmtID := strings.TrimSpace(idm[1])
				if word == stmtID || word == "id" || word == strings.ToLower(sm[1]) {
					for _, td := range targets {
						for _, md := range td.Methods {
							if md.Name == stmtID {
								return []Symbol{{
									Name:      md.Name,
									Kind:      "method",
									Detail:    fmt.Sprintf("%s.%s%s", td.Name, md.Name, md.Detail),
									Preview:   md.Preview,
									Container: td.Name,
									Path:      td.Path,
									RelPath:   td.RelPath,
									Line:      md.Line,
									Column:    findTokenColumn(md.Preview, md.Name),
								}}
							}
						}
					}
				}
			}
		}
		// Clicking on `<mapper namespace="...">` line -> jump to Mapper interface declaration
		if strings.Contains(cur, "namespace") || word == simple {
			return []Symbol{typeDeclToSymbol(targets[0], "MyBatis Mapper interface")}
		}
	}
	// 2. Fallback match by method id across the namespace interface
	for _, td := range targets {
		for _, md := range td.Methods {
			if md.Name == word {
				return []Symbol{{
					Name:      md.Name,
					Kind:      "method",
					Detail:    fmt.Sprintf("%s.%s%s", td.Name, md.Name, md.Detail),
					Preview:   md.Preview,
					Container: td.Name,
					Path:      td.Path,
					RelPath:   td.RelPath,
					Line:      md.Line,
					Column:    1,
				}}
			}
		}
	}
	return nil
}

// extractTSDeclaredIdents parses only the bound variable identifier(s) from a TS/JS `const|let|var` declaration,
// ignoring type annotations (`const user: UserService = ...`) and RHS expressions.
func extractTSDeclaredIdents(raw string) ([]string, int) {
	eqIdx := strings.IndexByte(raw, '=')
	lhs := raw
	if eqIdx >= 0 {
		lhs = raw[:eqIdx]
	}
	trimmed := strings.TrimSpace(lhs)
	for _, pref := range []string{"export ", "declare ", "const ", "let ", "var "} {
		if strings.HasPrefix(trimmed, pref) {
			trimmed = strings.TrimSpace(strings.TrimPrefix(trimmed, pref))
		}
	}
	if trimmed == "" {
		return nil, eqIdx
	}
	var out []string
	if strings.HasPrefix(trimmed, "{") {
		// Destructuring: `{ a, b: localB, c = 1 }`
		inner := trimmed[1:]
		if closeB := strings.IndexByte(inner, '}'); closeB >= 0 {
			inner = inner[:closeB]
		}
		for _, part := range splitTopLevelComma(inner) {
			p := strings.TrimSpace(part)
			if p == "" {
				continue
			}
			p = strings.TrimPrefix(p, "...")
			if defEq := strings.IndexByte(p, '='); defEq >= 0 {
				p = strings.TrimSpace(p[:defEq])
			}
			if colIdx := strings.IndexByte(p, ':'); colIdx >= 0 {
				p = strings.TrimSpace(p[colIdx+1:])
			}
			if reIdentToken.MatchString(p) {
				out = append(out, p)
			}
		}
		return out, eqIdx
	}
	if strings.HasPrefix(trimmed, "[") {
		inner := trimmed[1:]
		if closeB := strings.IndexByte(inner, ']'); closeB >= 0 {
			inner = inner[:closeB]
		}
		for _, part := range splitTopLevelComma(inner) {
			p := strings.TrimSpace(part)
			p = strings.TrimPrefix(p, "...")
			if defEq := strings.IndexByte(p, '='); defEq >= 0 {
				p = strings.TrimSpace(p[:defEq])
			}
			if reIdentToken.MatchString(p) {
				out = append(out, p)
			}
		}
		return out, eqIdx
	}
	// Simple binding: `name: Type` or `name` -> strip `: Type`
	if colIdx := strings.IndexByte(trimmed, ':'); colIdx >= 0 {
		trimmed = strings.TrimSpace(trimmed[:colIdx])
	}
	if reIdentToken.MatchString(trimmed) {
		out = append(out, trimmed)
	}
	return out, eqIdx
}

func isCallableLocalLine(lines []string, idx int, lang string) bool {
	if idx < 0 || idx >= len(lines) {
		return false
	}
	raw := lines[idx]
	switch lang {
	case "typescript", "javascript":
		if strings.Contains(raw, "=>") || strings.Contains(raw, "function") || reTSWrapperFn.MatchString(strings.TrimSpace(raw[strings.IndexByte(raw, '=')+1:])) {
			return true
		}
		// Check multiline arrow function starting on this line
		end := idx + 8
		if end > len(lines) {
			end = len(lines)
		}
		joined := strings.Join(lines[idx:end], " ")
		return strings.Contains(joined, "=>") || strings.Contains(joined, "function(") || strings.Contains(joined, "function ")
	case "go":
		return strings.Contains(raw, "func(") || strings.Contains(raw, "func (")
	case "python":
		return strings.Contains(raw, "lambda ") || rePyDef.MatchString(raw)
	case "java", "kotlin", "groovy":
		return strings.Contains(raw, "->") || strings.Contains(raw, "Function<") || strings.Contains(raw, "Runnable") || strings.Contains(raw, "Consumer<") || strings.Contains(raw, "Supplier<")
	}
	return false
}

func findLocalDeclarationInFile(absPath, relPath, content, lang, word string, cursorLine, cursorCol int, isCallSite bool) *Symbol {
	if cursorLine <= 0 || !reIdentToken.MatchString(word) {
		return nil
	}
	switch lang {
	case "java", "kotlin", "groovy", "go", "typescript", "javascript", "python":
	default:
		return nil
	}
	if javaStatementKeywords[word] {
		return nil
	}

	lines := strings.Split(content, "\n")
	if cursorLine > len(lines) {
		return nil
	}
	wordRe := regexp.MustCompile(`\b` + regexp.QuoteMeta(word) + `\b`)

	// Determine enclosing function/method start line by scanning upward
	funcStartLine := 1
	funcEndSigLine := 1
	if lang == "python" {
		targetIndent := len(lines[cursorLine-1]) - len(strings.TrimLeft(lines[cursorLine-1], " \t"))
		for i := cursorLine - 1; i >= 0; i-- {
			l := lines[i]
			if rePyDef.MatchString(l) {
				ind := len(l) - len(strings.TrimLeft(l, " \t"))
				if ind < targetIndent || i == cursorLine-1 {
					funcStartLine = i + 1
					funcEndSigLine = i + 1
					for j := i; j < len(lines) && j <= i+12; j++ {
						funcEndSigLine = j + 1
						if strings.Contains(lines[j], ")") {
							break
						}
					}
					break
				}
			}
		}
	} else {
		// Track reverse brace depth to locate enclosing method/function opening
		depth := 0
		for i := cursorLine - 1; i >= 0; i-- {
			trimmed := strings.TrimSpace(lines[i])
			if strings.HasPrefix(trimmed, "//") || strings.HasPrefix(trimmed, "*") || strings.HasPrefix(trimmed, "/*") {
				continue
			}
			opens, closes := countOpenCloseBraces(lines[i])
			if i == cursorLine-1 {
				if opens > 0 && (reGoFunc.MatchString(lines[i]) || reTSFunc.MatchString(lines[i]) || reTSMethod.MatchString(lines[i]) || strings.Contains(lines[i], "(")) {
					if closes == 0 {
						funcStartLine = i + 1
						funcEndSigLine = i + 1
						break
					}
				}
			} else {
				depth += closes - opens
				if depth < 0 {
					for j := i; j >= 0 && j >= i-6; j-- {
						cand := strings.TrimSpace(lines[j])
						if cand == "" || strings.HasPrefix(cand, "@") {
							continue
						}
						isFuncHeader := false
						switch lang {
						case "go":
							isFuncHeader = strings.HasPrefix(cand, "func ") || strings.Contains(cand, "func(")
						case "typescript", "javascript":
							isFuncHeader = reTSFunc.MatchString(lines[j]) || reTSConstFn.MatchString(lines[j]) || reTSMethod.MatchString(lines[j]) || reTSArrowProp.MatchString(lines[j])
						case "kotlin":
							isFuncHeader = strings.Contains(cand, "fun ")
						case "java", "groovy":
							isFuncHeader = strings.Contains(cand, "(") && !strings.HasPrefix(cand, "if ") && !strings.HasPrefix(cand, "if(") && !strings.HasPrefix(cand, "for ") && !strings.HasPrefix(cand, "for(") && !strings.HasPrefix(cand, "while") && !strings.HasPrefix(cand, "switch") && !strings.HasPrefix(cand, "try") && !strings.HasPrefix(cand, "catch")
						}
						if isFuncHeader {
							funcStartLine = j + 1
							funcEndSigLine = i + 1
							break
						}
					}
					if funcEndSigLine > 1 || funcStartLine > 1 {
						break
					}
					depth = 0
				}
			}
		}
	}

	// 1. Check enclosing function/method parameters (supports multi-line signatures)
	if funcStartLine >= 1 && (funcStartLine > 1 || rePyDef.MatchString(lines[0]) || reTSFunc.MatchString(lines[0]) || reGoFunc.MatchString(lines[0])) {
		sigEnd := funcEndSigLine
		if sigEnd < funcStartLine {
			sigEnd = funcStartLine
		}
		if sigEnd > funcStartLine+10 {
			sigEnd = funcStartLine + 10
		}
		var sigBuf strings.Builder
		for i := funcStartLine - 1; i < sigEnd && i < len(lines); i++ {
			sigBuf.WriteString(lines[i])
			sigBuf.WriteByte('\n')
		}
		sigText := sigBuf.String()
		if openP := strings.IndexByte(sigText, '('); openP >= 0 {
			if closeP := findMatchingParen(sigText, openP); closeP > openP {
				paramsBlock := sigText[openP+1 : closeP]
				for _, part := range splitTopLevelComma(paramsBlock) {
					p := strings.TrimSpace(part)
					if eqIdx := strings.IndexByte(p, '='); eqIdx >= 0 {
						p = strings.TrimSpace(p[:eqIdx])
					}
					if colIdx := strings.IndexByte(p, ':'); colIdx >= 0 && (lang == "python" || lang == "typescript" || lang == "javascript" || lang == "kotlin") {
						nameCand := strings.TrimSpace(strings.TrimLeft(strings.TrimPrefix(strings.TrimSpace(p[:colIdx]), "val "), "var "))
						nameCand = strings.TrimSuffix(nameCand, "?")
						nameCand = strings.TrimPrefix(nameCand, "...")
						if nameCand == word {
							for ln := funcStartLine; ln <= sigEnd && ln <= len(lines); ln++ {
								if wordRe.MatchString(lines[ln-1]) {
									// Guard against clicking a type annotation with same name on cursor line
									colPos := findTokenColumn(lines[ln-1], word)
									if ln == cursorLine && cursorCol > 0 && cursorCol > colPos+len(word)+1 {
										continue
									}
									return &Symbol{Name: word, Kind: "parameter", Path: absPath, RelPath: relPath, Line: ln, Column: colPos, Preview: trimPreview(lines[ln-1])}
								}
							}
						}
						continue
					}
					toks := strings.Fields(p)
					if len(toks) == 0 {
						continue
					}
					if lang == "go" && len(toks) >= 1 {
						if toks[0] == word {
							for ln := funcStartLine; ln <= sigEnd && ln <= len(lines); ln++ {
								if wordRe.MatchString(lines[ln-1]) {
									return &Symbol{Name: word, Kind: "parameter", Path: absPath, RelPath: relPath, Line: ln, Column: findTokenColumn(lines[ln-1], word), Preview: trimPreview(lines[ln-1])}
								}
							}
						}
						continue
					}
					last := strings.TrimPrefix(toks[len(toks)-1], "...")
					if last == word && !javaStatementKeywords[last] {
						for ln := funcStartLine; ln <= sigEnd && ln <= len(lines); ln++ {
							if wordRe.MatchString(lines[ln-1]) {
								return &Symbol{Name: word, Kind: "parameter", Path: absPath, RelPath: relPath, Line: ln, Column: findTokenColumn(lines[ln-1], word), Preview: trimPreview(lines[ln-1])}
							}
						}
					}
				}
			}
		}
	}

	// 2. Scan local variable declarations inside the enclosing function from funcStartLine up to cursorLine
	scanFrom := funcStartLine
	if scanFrom < 1 {
		scanFrom = 1
	}
	for i := cursorLine - 1; i >= scanFrom-1 && i >= 0; i-- {
		raw := lines[i]
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" || strings.HasPrefix(trimmed, "//") || strings.HasPrefix(trimmed, "#") || strings.HasPrefix(trimmed, "*") {
			continue
		}
		if !wordRe.MatchString(trimmed) {
			continue
		}
		lineNum := i + 1
		// If we're on the cursor line and the click is in the RHS (after `=`), never treat this line as declaring the RHS symbol!
		if lineNum == cursorLine && cursorCol > 0 {
			if eqIdx := strings.IndexByte(raw, '='); eqIdx >= 0 && cursorCol-1 > eqIdx {
				continue
			}
		}
		if !isCallSite {
			if mc := reCatchParam.FindStringSubmatch(trimmed); mc != nil && mc[1] == word {
				return &Symbol{Name: word, Kind: "variable", Path: absPath, RelPath: relPath, Line: lineNum, Column: findTokenColumn(raw, word), Preview: trimPreview(raw)}
			}
		}
		switch lang {
		case "go":
			if isCallSite && !isCallableLocalLine(lines, i, lang) {
				continue
			}
			if mg := reLocalGoRange.FindStringSubmatch(raw); mg != nil && mg[1] == word {
				return &Symbol{Name: word, Kind: "variable", Path: absPath, RelPath: relPath, Line: lineNum, Column: findTokenColumn(raw, word), Preview: trimPreview(raw)}
			}
			if mg := reLocalGoShort.FindStringSubmatch(raw); mg != nil && mg[1] == word {
				kind := "variable"
				if isCallableLocalLine(lines, i, lang) {
					kind = "function"
				}
				return &Symbol{Name: word, Kind: kind, Path: absPath, RelPath: relPath, Line: lineNum, Column: findTokenColumn(raw, word), Preview: trimPreview(raw)}
			}
			if mg := reLocalGoVar.FindStringSubmatch(raw); mg != nil && mg[1] == word {
				return &Symbol{Name: word, Kind: "variable", Path: absPath, RelPath: relPath, Line: lineNum, Column: findTokenColumn(raw, word), Preview: trimPreview(raw)}
			}
		case "typescript", "javascript":
			if reLocalTSDecl.MatchString(raw) {
				boundIdents, eqIdx := extractTSDeclaredIdents(raw)
				matchedBound := false
				for _, bi := range boundIdents {
					if bi == word {
						matchedBound = true
						break
					}
				}
				if !matchedBound {
					continue
				}
				// On cursor line, verify click is actually on the LHS binding, not on a type annotation after `:` or RHS after `=`
				if lineNum == cursorLine && cursorCol > 0 {
					if eqIdx >= 0 && cursorCol-1 >= eqIdx {
						continue
					}
				}
				callable := isCallableLocalLine(lines, i, lang)
				if isCallSite && !callable {
					continue
				}
				kind := "variable"
				if callable {
					kind = "function"
				}
				return &Symbol{Name: word, Kind: kind, Path: absPath, RelPath: relPath, Line: lineNum, Column: findTokenColumn(raw, word), Preview: trimPreview(raw)}
			}
		case "python":
			if isCallSite && !isCallableLocalLine(lines, i, lang) {
				continue
			}
			if mp := reLocalPyFor.FindStringSubmatch(raw); mp != nil && mp[1] == word {
				return &Symbol{Name: word, Kind: "variable", Path: absPath, RelPath: relPath, Line: lineNum, Column: findTokenColumn(raw, word), Preview: trimPreview(raw)}
			}
			if mp := reLocalPyAs.FindStringSubmatch(raw); mp != nil && mp[1] == word {
				return &Symbol{Name: word, Kind: "variable", Path: absPath, RelPath: relPath, Line: lineNum, Column: findTokenColumn(raw, word), Preview: trimPreview(raw)}
			}
			if mp := reLocalPyAsgn.FindStringSubmatch(raw); mp != nil && mp[1] == word && !strings.Contains(raw, "==") {
				kind := "variable"
				if isCallableLocalLine(lines, i, lang) {
					kind = "function"
				}
				return &Symbol{Name: word, Kind: kind, Path: absPath, RelPath: relPath, Line: lineNum, Column: findTokenColumn(raw, word), Preview: trimPreview(raw)}
			}
		case "java", "kotlin", "groovy":
			if isCallSite && !isCallableLocalLine(lines, i, lang) {
				continue
			}
			if strings.HasPrefix(trimmed, "for") && strings.Contains(trimmed, ":") {
				if mFor := regexp.MustCompile(`for\s*\(\s*(?:final\s+)?[A-Za-z0-9_<>\[\],\?\s\.]+\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*:`).FindStringSubmatch(trimmed); mFor != nil && mFor[1] == word {
					return &Symbol{Name: word, Kind: "variable", Path: absPath, RelPath: relPath, Line: lineNum, Column: findTokenColumn(raw, word), Preview: trimPreview(raw)}
				}
			}
			if !strings.HasPrefix(trimmed, "return ") && !strings.HasPrefix(trimmed, "throw ") && !strings.Contains(trimmed, "==") {
				if mj := reLocalJavaVar.FindStringSubmatch(trimmed); mj != nil && mj[1] == word {
					firstTok := strings.Fields(trimmed)[0]
					if !javaStatementKeywords[firstTok] && !javaStatementKeywords[word] {
						// Guard against clicking the type token on the same line (e.g. `UserService svc = ...`)
						varCol := findTokenColumn(raw, word)
						if lineNum == cursorLine && cursorCol > 0 && cursorCol < varCol {
							continue
						}
						return &Symbol{Name: word, Kind: "variable", Path: absPath, RelPath: relPath, Line: lineNum, Column: varCol, Preview: trimPreview(raw)}
					}
				}
			}
		}
	}

	return nil
}

func splitTopLevelComma(s string) []string {
	var parts []string
	depthAngle, depthParen, depthBracket, depthBrace := 0, 0, 0, 0
	start := 0
	for i := 0; i < len(s); i++ {
		switch s[i] {
		case '<':
			depthAngle++
		case '>':
			if depthAngle > 0 {
				depthAngle--
			}
		case '(':
			depthParen++
		case ')':
			if depthParen > 0 {
				depthParen--
			}
		case '[':
			depthBracket++
		case ']':
			if depthBracket > 0 {
				depthBracket--
			}
		case '{':
			depthBrace++
		case '}':
			if depthBrace > 0 {
				depthBrace--
			}
		case ',':
			if depthAngle == 0 && depthParen == 0 && depthBracket == 0 && depthBrace == 0 {
				parts = append(parts, s[start:i])
				start = i + 1
			}
		}
	}
	if start < len(s) {
		parts = append(parts, s[start:])
	}
	return parts
}

func langFamily(lang string) string {
	switch lang {
	case "typescript", "javascript":
		return "js"
	case "java", "kotlin", "groovy", "scala":
		return "jvm"
	case "c", "cpp":
		return "c"
	default:
		return lang
	}
}

func isCodeSearchableFile(p, fromLang string) bool {
	low := strings.ToLower(filepath.Base(p))
	if strings.HasSuffix(low, ".min.js") || strings.HasSuffix(low, ".min.css") || strings.HasSuffix(low, ".d.ts.map") {
		return false
	}
	ext := strings.ToLower(strings.TrimPrefix(filepath.Ext(low), "."))
	switch ext {
	case "lock", "map", "svg", "png", "jpg", "jpeg", "gif", "webp", "ico", "pdf",
		"zip", "tar", "gz", "jar", "war", "class", "exe", "dll", "so", "dylib", "wasm",
		"ttf", "otf", "woff", "woff2", "eot", "mp4", "mp3", "wav", "mov",
		"json", "jsonc", "txt", "csv", "tsv", "log", "yml", "yaml", "toml", "ini", "cfg", "conf", "properties", "env", "iml", "icls":
		return false
	case "md", "markdown":
		return fromLang == "markdown"
	case "xml":
		return fromLang == "xml"
	}
	return true
}

func resolveGoPackageFieldType(pkgDir, fieldName string) string {
	if pkgDir == "" || fieldName == "" {
		return ""
	}
	entries, err := os.ReadDir(pkgDir)
	if err != nil {
		return ""
	}
	reField := regexp.MustCompile(`^\s*` + regexp.QuoteMeta(fieldName) + `\s+\*?([A-Za-z_][A-Za-z0-9_.]*)`)
	for _, en := range entries {
		if en.IsDir() || !strings.HasSuffix(en.Name(), ".go") || strings.HasSuffix(en.Name(), "_test.go") {
			continue
		}
		if c, ok := readFastSmallFile(filepath.Join(pkgDir, en.Name()), 1024*1024); ok {
			for _, l := range strings.Split(c, "\n") {
				if m := reField.FindStringSubmatch(l); m != nil {
					t := simpleTypeName(m[1])
					if t != "" && t[0] >= 'A' && t[0] <= 'Z' {
						return t
					}
				}
			}
		}
	}
	return ""
}

func (m *Manager) FindDefinition(word string, fromPath ...string) ([]Symbol, error) {
	from := ""
	if len(fromPath) > 0 {
		from = fromPath[0]
	}
	return m.FindDefinitionAt(word, from, 0)
}

func (m *Manager) FindDefinitionAt(word, fromPath string, line int) ([]Symbol, error) {
	return m.FindDefinitionWithContext(DefinitionQuery{
		Word:     word,
		FromPath: fromPath,
		Line:     line,
	})
}

func (m *Manager) FindDefinitionWithContext(req DefinitionQuery) ([]Symbol, error) {
	root := m.Root()
	word := strings.TrimSpace(req.Word)
	if root == "" || word == "" {
		return []Symbol{}, nil
	}
	line := req.Line
	col := req.Column

	fromAbs := ""
	fromDir := ""
	fromPkg := ""
	fromContent := ""
	var fromImports map[string]string
	var fromWild []string
	var xImports *crossLangImportInfo
	recvName := ""
	recvChained := false
	recvType := ""
	enclosingType := ""
	fromLang := ""
	effectiveLang := ""
	isCall := false
	lookupWord := word

	if strings.TrimSpace(req.FromPath) != "" {
		if resolved, err := m.ResolvePath(req.FromPath); err == nil {
			fromAbs = resolved
			fromDir = filepath.Dir(resolved)
			fromLang = DetectLanguage(fromAbs)
			effectiveLang = fromLang
			lowAbs := strings.ToLower(fromAbs)
			if fromLang == "html" && (strings.HasSuffix(lowAbs, ".vue") || strings.HasSuffix(lowAbs, ".svelte")) {
				effectiveLang = "typescript"
			}
			content := req.Content
			ok := content != ""
			if !ok {
				content, ok = readFastSmallFile(fromAbs, 2*1024*1024)
			}
			if ok {
				fromContent = content
				// 1. Reverse MyBatis XML -> Java Mapper interface / method jump
				if fromLang == "xml" {
					if xmlDefs := m.findMyBatisXMLReverseDef(word, fromAbs, content, line); len(xmlDefs) > 0 {
						return xmlDefs, nil
					}
				}
				// 2. Direct Import Statement Click Navigation (Java/Kotlin/TS/JS/Python/Go)
				if impDefs := m.resolveImportTargetAtLine(root, fromAbs, content, effectiveLang, word, line); len(impDefs) > 0 {
					return impDefs, nil
				}
				fromPkg, fromImports, fromWild = extractFileImports(content)
				xImports = extractCrossLangImports(root, fromAbs, effectiveLang, content)

				if line > 0 {
					lines := strings.Split(content, "\n")
					if line <= len(lines) {
						isCall = isCallSiteAt(lines[line-1], word, col)
						recvName, recvChained = extractReceiverAtColumn(lines[line-1], word, col)
					}
					ftypes := parseFileTypes(fromAbs, m.RelPath(fromAbs), effectiveLang, content)
					for _, td := range ftypes {
						if line >= td.Line && (td.EndLine == 0 || line <= td.EndLine) {
							enclosingType = td.Name
						}
					}
					recvType = inferReceiverTypeInFile(content, effectiveLang, word, line, col, ftypes)
					if recvType == "" && recvChained && recvName != "" && effectiveLang == "go" {
						recvType = resolveGoPackageFieldType(fromDir, recvName)
					}

					// 3. Namespace / module-qualified call (`utils.foo()`, `ws.FindDefinitionAt()`, `mod.helper()`)
					if recvName != "" && xImports != nil {
						if nsPath, okNs := xImports.nsTarget[recvName]; okNs {
							if st, sErr := os.Stat(nsPath); sErr == nil {
								var nsHits []Symbol
								if !st.IsDir() {
									if nc, nok := readFastSmallFile(nsPath, 2*1024*1024); nok {
										for _, s := range ExtractSymbolsFromContent(nsPath, m.RelPath(nsPath), nc) {
											if s.Name == word {
												nsHits = append(nsHits, s)
											}
										}
									}
								} else if entries, rErr := os.ReadDir(nsPath); rErr == nil {
									for _, en := range entries {
										if en.IsDir() || !strings.HasSuffix(en.Name(), ".go") || strings.HasSuffix(en.Name(), "_test.go") {
											continue
										}
										fp := filepath.Join(nsPath, en.Name())
										if nc, nok := readFastSmallFile(fp, 2*1024*1024); nok {
											for _, s := range ExtractSymbolsFromContent(fp, m.RelPath(fp), nc) {
												if s.Name == word && s.Container == "" {
													nsHits = append(nsHits, s)
												}
											}
										}
									}
								}
								if len(nsHits) > 0 {
									return dedupSymbols(nsHits), nil
								}
							}
						}
					}

					// 4. Same-file parameter / local variable / local closure declaration (skip if clicking `obj.method` call)
					if recvName == "" {
						if localSym := findLocalDeclarationInFile(fromAbs, m.RelPath(fromAbs), content, effectiveLang, word, line, col, isCall); localSym != nil {
							return []Symbol{*localSym}, nil
						}
					}
				}
			}
		}
	}

	// 5. Direct named import resolution (TS/JS `import { foo as bar } from './mod'`, Python `from mod import foo`)
	preferredImportFile := ""
	if recvName == "" && xImports != nil {
		if targetFile, okImp := xImports.namedFile[word]; okImp {
			preferredImportFile = targetFile
			if orig := xImports.namedOrig[word]; orig != "" {
				lookupWord = orig
			}
			if ic, iok := readFastSmallFile(targetFile, 2*1024*1024); iok {
				var impHits []Symbol
				for _, s := range ExtractSymbolsFromContent(targetFile, m.RelPath(targetFile), ic) {
					if s.Name == lookupWord {
						impHits = append(impHits, s)
					}
				}
				if len(impHits) > 0 {
					return dedupSymbols(impHits), nil
				}
			}
		}
	}

	importedFQN := ""
	if fromImports != nil {
		importedFQN = fromImports[lookupWord]
	}
	staticOwnerFQN := ""
	if xImports != nil {
		staticOwnerFQN = xImports.javaStaticMember[lookupWord]
	}

	var matches []Symbol
	// Always scan live unsaved content of `fromAbs` first so newly typed / shifted functions resolve accurately!
	if fromAbs != "" && fromContent != "" && strings.Contains(fromContent, lookupWord) {
		for _, s := range ExtractSymbolsFromContent(fromAbs, m.RelPath(fromAbs), fromContent) {
			if s.Name == lookupWord {
				matches = append(matches, s)
			}
		}
	}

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
		if len(matches) >= 600 {
			return filepath.SkipAll
		}
		if fromAbs != "" && fromContent != "" && sameAbsPath(p, fromAbs) {
			return nil // already scanned live buffer above
		}
		if !isCodeSearchableFile(p, effectiveLang) {
			return nil
		}
		content, ok := readSmallTextFile(p, 2*1024*1024)
		if !ok || !strings.Contains(content, lookupWord) {
			return nil
		}
		syms := ExtractSymbolsFromContent(p, m.RelPath(p), content)
		for _, s := range syms {
			if s.Name == lookupWord {
				matches = append(matches, s)
			}
		}
		return nil
	})

	importPathSuffix := ""
	if importedFQN != "" {
		importPathSuffix = strings.ReplaceAll(importedFQN, ".", "/")
	}
	staticOwnerSuffix := ""
	staticOwnerSimple := ""
	if staticOwnerFQN != "" {
		staticOwnerSuffix = strings.ReplaceAll(staticOwnerFQN, ".", "/")
		staticOwnerSimple = simpleTypeName(staticOwnerFQN)
	}
	fromFamily := langFamily(effectiveLang)

	score := func(s Symbol) int {
		sc := symbolKindRank(s.Kind)
		if isCall && (s.Kind == "function" || s.Kind == "method") {
			sc += 140
		}
		if fromFamily != "" {
			sLang := DetectLanguage(s.Path)
			if sLang == "html" && (strings.HasSuffix(strings.ToLower(s.Path), ".vue") || strings.HasSuffix(strings.ToLower(s.Path), ".svelte")) {
				sLang = "typescript"
			}
			if langFamily(sLang) == fromFamily {
				sc += 300
			}
		}
		if preferredImportFile != "" && sameAbsPath(s.Path, preferredImportFile) {
			sc += 900
		}
		if recvType != "" && s.Container == recvType {
			if recvType != enclosingType {
				sc += 650
			} else {
				sc += 450
			}
		}
		if staticOwnerSimple != "" && s.Container == staticOwnerSimple {
			sc += 700
		}
		if fromAbs != "" {
			if sameAbsPath(s.Path, fromAbs) {
				sc += 500
			} else if sameAbsPath(filepath.Dir(s.Path), fromDir) {
				sc += 200
			}
		}
		normRel := filepath.ToSlash(s.RelPath)
		if staticOwnerSuffix != "" && strings.Contains(normRel, staticOwnerSuffix) {
			sc += 450
		}
		if importPathSuffix != "" && strings.Contains(normRel, importPathSuffix) {
			sc += 450
		} else if fromPkg != "" {
			pkgSlash := strings.ReplaceAll(fromPkg, ".", "/")
			if strings.Contains(normRel, pkgSlash+"/") {
				sc += 180
			}
		}
		for _, wp := range fromWild {
			if strings.Contains(normRel, strings.ReplaceAll(wp, ".", "/")+"/") {
				sc += 220
				break
			}
		}
		if xImports != nil {
			for _, sw := range xImports.javaStaticWild {
				if strings.Contains(normRel, strings.ReplaceAll(sw, ".", "/")) {
					sc += 320
					break
				}
			}
		}
		return sc
	}

	matches = dedupSymbols(matches)
	sort.Slice(matches, func(i, j int) bool {
		si, sj := score(matches[i]), score(matches[j])
		if si != sj {
			return si > sj
		}
		if matches[i].RelPath != matches[j].RelPath {
			return matches[i].RelPath < matches[j].RelPath
		}
		return matches[i].Line < matches[j].Line
	})

	if recvType != "" {
		var recvMatches []Symbol
		for _, s := range matches {
			if s.Container == recvType {
				recvMatches = append(recvMatches, s)
			}
		}
		if len(recvMatches) == 0 && len(matches) > 0 {
			// Check inherited methods declared on supertypes of `recvType` (e.g. `orderService.findById()` on `BaseService`)
			idx := m.buildWorkspaceTypeIndex()
			targets := idx.matchTypesByName(recvType, fromPkg, fromImports)
			superNames := map[string]bool{}
			for _, td := range targets {
				for _, sup := range idx.findSupertypes(td) {
					superNames[sup.Name] = true
				}
			}
			if len(superNames) > 0 {
				for _, s := range matches {
					if superNames[s.Container] {
						recvMatches = append(recvMatches, s)
					}
				}
			}
		}
		if len(recvMatches) > 0 {
			matches = recvMatches
		}
	} else if recvName == "" && preferredImportFile == "" && importedFQN == "" && staticOwnerFQN == "" && fromAbs != "" && len(matches) > 1 {
		var sameFile []Symbol
		for _, s := range matches {
			if sameAbsPath(s.Path, fromAbs) && (!isCall || s.Kind == "function" || s.Kind == "method") {
				sameFile = append(sameFile, s)
			}
		}
		if len(sameFile) > 0 {
			matches = sameFile
		}
	}
	if matches == nil {
		matches = []Symbol{}
	}
	return matches, nil
}

// ==================== WORKSPACE TYPE-HIERARCHY & IMPLEMENTATION INDEX ====================

type workspaceTypeIndex struct {
	all      []*typeDecl
	bySimple map[string][]*typeDecl
	byPath   map[string][]*typeDecl
}

func (m *Manager) buildWorkspaceTypeIndex() *workspaceTypeIndex {
	idx := &workspaceTypeIndex{
		bySimple: map[string][]*typeDecl{},
		byPath:   map[string][]*typeDecl{},
	}
	root := m.Root()
	if root == "" {
		return idx
	}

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
		lang := DetectLanguage(p)
		switch lang {
		case "java", "kotlin", "groovy", "typescript", "javascript", "python", "rust", "go":
		case "xml":
			base := strings.ToLower(d.Name())
			if base == "pom.xml" || base == "settings.xml" || strings.HasPrefix(base, "logback") || strings.HasSuffix(base, ".iml") {
				return nil
			}
		default:
			return nil
		}
		content, ok := readFastSmallFile(p, 1024*1024)
		if !ok {
			return nil
		}
		if lang == "xml" && !strings.Contains(content, "<mapper") {
			return nil
		}
		rel := m.RelPath(p)
		decls := parseFileTypes(p, rel, lang, content)
		for _, td := range decls {
			idx.all = append(idx.all, td)
			idx.bySimple[td.Name] = append(idx.bySimple[td.Name], td)
			idx.byPath[p] = append(idx.byPath[p], td)
		}
		return nil
	})

	idx.linkGoStructuralInterfaces()
	return idx
}

func (idx *workspaceTypeIndex) linkGoStructuralInterfaces() {
	// Merge Go struct method sets across multiple files in the same package/name.
	goStructsByName := map[string]*typeDecl{}
	goStructMethods := map[string]map[string]bool{}
	var goInterfaces []*typeDecl

	for _, td := range idx.all {
		if td.Lang != "go" {
			continue
		}
		if td.Kind == "interface" {
			goInterfaces = append(goInterfaces, td)
		} else if td.Kind == "struct" {
			if existing, ok := goStructsByName[td.Name]; ok {
				existing.Methods = append(existing.Methods, td.Methods...)
				existing.Parents = append(existing.Parents, td.Parents...)
				existing.FullParents = append(existing.FullParents, td.FullParents...)
			} else {
				goStructsByName[td.Name] = td
			}
			if goStructMethods[td.Name] == nil {
				goStructMethods[td.Name] = map[string]bool{}
			}
			for _, m := range td.Methods {
				goStructMethods[td.Name][m.Name] = true
			}
		}
	}

	for _, iface := range goInterfaces {
		if len(iface.Methods) == 0 {
			continue
		}
		for sName, st := range goStructsByName {
			if sName == iface.Name {
				continue
			}
			mset := goStructMethods[sName]
			allPresent := true
			for _, reqM := range iface.Methods {
				if !mset[reqM.Name] {
					allPresent = false
					break
				}
			}
			if allPresent {
				already := false
				for _, p := range st.Parents {
					if p == iface.Name {
						already = true
						break
					}
				}
				if !already {
					st.Parents = append(st.Parents, iface.Name)
					st.FullParents = append(st.FullParents, "")
				}
			}
		}
	}
}

func parentMatchesTarget(child *typeDecl, parentIdx int, target *typeDecl) bool {
	if parentIdx >= len(child.Parents) {
		return false
	}
	if child.Parents[parentIdx] != target.Name {
		return false
	}
	if child.Path == target.Path && child.Line == target.Line {
		return false
	}
	// If both child's parent reference AND target have explicit FQN, require them to agree!
	var parentFQN string
	if parentIdx < len(child.FullParents) {
		parentFQN = child.FullParents[parentIdx]
	}
	if parentFQN != "" && target.FullName != "" && !strings.HasSuffix(target.FullName, "#xml") {
		return parentFQN == target.FullName
	}
	// If child explicitly imported a DIFFERENT package for that same simple name, reject false match.
	if child.Imports != nil && target.FullName != "" && !strings.HasSuffix(target.FullName, "#xml") {
		if imp, ok := child.Imports[target.Name]; ok && imp != target.FullName {
			return false
		}
	}
	return true
}

func (idx *workspaceTypeIndex) findSubtypes(target *typeDecl) []*typeDecl {
	var result []*typeDecl
	visited := map[*typeDecl]bool{target: true}
	queue := []*typeDecl{target}

	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		for _, cand := range idx.all {
			if visited[cand] {
				continue
			}
			matched := false
			for pi := range cand.Parents {
				if parentMatchesTarget(cand, pi, cur) {
					matched = true
					break
				}
			}
			if matched {
				visited[cand] = true
				result = append(result, cand)
				queue = append(queue, cand)
			}
		}
	}
	return result
}

func (idx *workspaceTypeIndex) findSupertypes(child *typeDecl) []*typeDecl {
	var result []*typeDecl
	visited := map[*typeDecl]bool{child: true}
	queue := []*typeDecl{child}

	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		for pi, pSimple := range cur.Parents {
			cands := idx.bySimple[pSimple]
			for _, cand := range cands {
				if visited[cand] {
					continue
				}
				if parentMatchesTarget(cur, pi, cand) {
					visited[cand] = true
					result = append(result, cand)
					queue = append(queue, cand)
				}
			}
		}
	}
	return result
}

func typeDeclToSymbol(td *typeDecl, detail string) Symbol {
	kind := td.Kind
	if kind == "abstract_class" {
		kind = "class"
	} else if kind == "mapper_xml" {
		kind = "mapper"
	}
	return Symbol{
		Name:    td.Name,
		Kind:    kind,
		Detail:  detail,
		Preview: td.Preview,
		Path:    td.Path,
		RelPath: td.RelPath,
		Line:    td.Line,
		Column:  1,
	}
}

func implKindPriority(kind string) int {
	switch kind {
	case "class", "struct", "enum", "record":
		return 100
	case "mapper_xml", "mapper":
		return 95
	case "abstract_class":
		return 70
	case "interface", "trait":
		return 50
	default:
		return 40
	}
}

func sortImplementationSymbols(syms []Symbol) {
	sort.Slice(syms, func(i, j int) bool {
		pi, pj := implKindPriority(syms[i].Kind), implKindPriority(syms[j].Kind)
		if pi != pj {
			return pi > pj
		}
		if syms[i].Container != syms[j].Container {
			return syms[i].Container < syms[j].Container
		}
		if syms[i].Name != syms[j].Name {
			return syms[i].Name < syms[j].Name
		}
		if syms[i].RelPath != syms[j].RelPath {
			return syms[i].RelPath < syms[j].RelPath
		}
		return syms[i].Line < syms[j].Line
	})
}

func dedupSymbols(syms []Symbol) []Symbol {
	seen := map[string]bool{}
	out := make([]Symbol, 0, len(syms))
	for _, s := range syms {
		k := fmt.Sprintf("%s:%d:%s", s.RelPath, s.Line, s.Name)
		if seen[k] {
			continue
		}
		seen[k] = true
		out = append(out, s)
	}
	return out
}

func (idx *workspaceTypeIndex) findMethodImplementations(target *typeDecl, methodName string) []Symbol {
	subtypes := idx.findSubtypes(target)
	var out []Symbol
	for _, st := range subtypes {
		for _, md := range st.Methods {
			if md.Name == methodName {
				kind := "method"
				if st.Kind == "mapper_xml" {
					kind = "mapper"
				}
				detail := fmt.Sprintf("%s.%s%s", st.Name, md.Name, md.Detail)
				if st.Kind == "mapper_xml" {
					detail = fmt.Sprintf("%s · %s", st.Name, md.Detail)
				}
				out = append(out, Symbol{
					Name:      md.Name,
					Kind:      kind,
					Detail:    detail,
					Preview:   md.Preview,
					Container: st.Name,
					Path:      st.Path,
					RelPath:   st.RelPath,
					Line:      md.Line,
					Column:    1,
				})
			}
		}
	}
	out = dedupSymbols(out)
	sortImplementationSymbols(out)
	return out
}

func (idx *workspaceTypeIndex) findSuperMethods(child *typeDecl, methodName string) []Symbol {
	supers := idx.findSupertypes(child)
	var out []Symbol
	for _, sup := range supers {
		for _, md := range sup.Methods {
			if md.Name == methodName {
				out = append(out, Symbol{
					Name:      md.Name,
					Kind:      "method",
					Detail:    fmt.Sprintf("%s.%s%s", sup.Name, md.Name, md.Detail),
					Preview:   md.Preview,
					Container: sup.Name,
					Path:      sup.Path,
					RelPath:   sup.RelPath,
					Line:      md.Line,
					Column:    1,
				})
			}
		}
	}
	return dedupSymbols(out)
}

func (idx *workspaceTypeIndex) matchTypesByName(name, fromPkg string, fromImports map[string]string) []*typeDecl {
	cands := idx.bySimple[name]
	if len(cands) <= 1 {
		return cands
	}
	// Prefer exact imported FQN or same-package match if available
	if fromImports != nil {
		if impFQN, ok := fromImports[name]; ok {
			var exact []*typeDecl
			for _, c := range cands {
				if c.FullName == impFQN {
					exact = append(exact, c)
				}
			}
			if len(exact) > 0 {
				return exact
			}
		}
	}
	if fromPkg != "" {
		var samePkg []*typeDecl
		for _, c := range cands {
			if c.Package == fromPkg {
				samePkg = append(samePkg, c)
			}
		}
		if len(samePkg) > 0 {
			return samePkg
		}
	}
	return cands
}

// FindImplementations supports IntelliJ Go to Implementation (Cmd+Opt+B / Ctrl+Alt+B)
// across Java, Kotlin, TypeScript, JavaScript, Python, Rust, Go, and MyBatis XML mappers.
func (m *Manager) FindImplementations(word string) ([]Symbol, error) {
	return m.FindImplementationsAt(word, "", 0)
}

func (idx *workspaceTypeIndex) lookupByPath(abs string) []*typeDecl {
	if types, ok := idx.byPath[abs]; ok && len(types) > 0 {
		return types
	}
	for p, types := range idx.byPath {
		if sameAbsPath(p, abs) {
			return types
		}
	}
	return nil
}

// FindImplementationsAt resolves implementations with optional file+line context so:
// 1. Interface / abstract class / trait names jump to all direct & transitive implementations + MyBatis XML mappers
// 2. Interface / abstract methods jump directly to the exact implementing method lines
// 3. Call sites (`gateway.getById(id)`) resolve receiver type and jump directly to `GatewayImpl.getById`
func (m *Manager) FindImplementationsAt(word, fromPath string, line int) ([]Symbol, error) {
	return m.FindImplementationsWithContext(DefinitionQuery{
		Word:     word,
		FromPath: fromPath,
		Line:     line,
	})
}

func (m *Manager) FindImplementationsWithContext(req DefinitionQuery) ([]Symbol, error) {
	root := m.Root()
	word := strings.TrimSpace(req.Word)
	if root == "" || word == "" {
		return []Symbol{}, nil
	}
	line := req.Line
	col := req.Column

	idx := m.buildWorkspaceTypeIndex()

	var fromAbs, fromContent, fromLang, fromPkg string
	var fromImports map[string]string
	var fromTypes []*typeDecl

	if strings.TrimSpace(req.FromPath) != "" {
		if resolved, err := m.ResolvePath(req.FromPath); err == nil {
			fromAbs = resolved
			fromLang = DetectLanguage(fromAbs)
			if req.Content != "" {
				fromContent = req.Content
				fromPkg, fromImports, _ = extractFileImports(req.Content)
				fromTypes = parseFileTypes(fromAbs, m.RelPath(fromAbs), fromLang, req.Content)
			} else {
				if c, ok := readFastSmallFile(fromAbs, 2*1024*1024); ok {
					fromContent = c
					fromPkg, fromImports, _ = extractFileImports(c)
				}
				fromTypes = idx.lookupByPath(fromAbs)
			}
		}
	}

	var results []Symbol

	// Context-aware lookup when `fromPath` and `line` are provided
	if fromAbs != "" && line > 0 && len(fromTypes) > 0 {
		// 1. Cursor is directly on a type declaration line in `fromAbs`
		for _, td := range fromTypes {
			if td.Name == word && line >= td.Line && line <= td.Line+2 {
				for _, st := range idx.findSubtypes(td) {
					detail := "implements/extends " + td.Name
					if st.Kind == "mapper_xml" {
						detail = "MyBatis XML mapper for " + td.Name
					}
					results = append(results, typeDeclToSymbol(st, detail))
				}
				results = dedupSymbols(results)
				sortImplementationSymbols(results)
				return results, nil
			}
		}

		// 2. Cursor is directly on a method declaration inside an enclosing type in `fromAbs`
		for _, td := range fromTypes {
			for _, md := range td.Methods {
				if md.Name == word && line >= md.Line && line <= md.Line+2 {
					impls := idx.findMethodImplementations(td, word)
					if len(impls) > 0 {
						return impls, nil
					}
					if td.Kind == "interface" || td.Kind == "abstract_class" || td.Kind == "trait" {
						return []Symbol{}, nil
					}
				}
			}
		}

		// 3. Call-site resolution: `standardTrackMilestoneGateway.getById(id)`
		if fromContent != "" {
			if recvType := inferReceiverTypeInFile(fromContent, fromLang, word, line, col, fromTypes); recvType != "" {
				targets := idx.matchTypesByName(recvType, fromPkg, fromImports)
				for _, td := range targets {
					impls := idx.findMethodImplementations(td, word)
					results = append(results, impls...)
				}
				if len(results) > 0 {
					results = dedupSymbols(results)
					sortImplementationSymbols(results)
					return results, nil
				}
				// If receiver type is already concrete and directly defines `word`, jump to it!
				for _, td := range targets {
					for _, md := range td.Methods {
						if md.Name == word {
							results = append(results, Symbol{
								Name:      md.Name,
								Kind:      "method",
								Detail:    fmt.Sprintf("%s.%s%s", td.Name, md.Name, md.Detail),
								Preview:   md.Preview,
								Container: td.Name,
								Path:      td.Path,
								RelPath:   td.RelPath,
								Line:      md.Line,
								Column:    1,
							})
						}
					}
				}
				if len(results) > 0 {
					return dedupSymbols(results), nil
				}
			}
		}
	}

	// Global Lookup 1: `word` is a type (interface / class / trait) name
	if targets := idx.matchTypesByName(word, fromPkg, fromImports); len(targets) > 0 {
		for _, td := range targets {
			for _, st := range idx.findSubtypes(td) {
				detail := "implements/extends " + td.Name
				if st.Kind == "mapper_xml" {
					detail = "MyBatis XML mapper for " + td.Name
				}
				results = append(results, typeDeclToSymbol(st, detail))
			}
		}
		if len(results) > 0 {
			results = dedupSymbols(results)
			sortImplementationSymbols(results)
			return results, nil
		}
	}

	// Global Lookup 2: `word` is a method declared in one or more interfaces/abstract classes/traits
	for _, td := range idx.all {
		if td.Kind != "interface" && td.Kind != "abstract_class" && td.Kind != "trait" {
			continue
		}
		hasMethod := false
		for _, md := range td.Methods {
			if md.Name == word {
				hasMethod = true
				break
			}
		}
		if hasMethod {
			results = append(results, idx.findMethodImplementations(td, word)...)
		}
	}

	results = dedupSymbols(results)
	sortImplementationSymbols(results)
	if results == nil {
		results = []Symbol{}
	}
	return results, nil
}

// FindFileGutterNav computes IntelliJ-style clickable gutter icons (↓ Implementations / ↑ Super)
// for every type and method line in `filePath`.
func (m *Manager) FindFileGutterNav(filePath string) ([]GutterNavItem, error) {
	if m.Root() == "" || strings.TrimSpace(filePath) == "" {
		return []GutterNavItem{}, nil
	}
	abs, err := m.ResolvePath(filePath)
	if err != nil {
		return nil, err
	}
	lang := DetectLanguage(abs)
	switch lang {
	case "java", "kotlin", "groovy", "typescript", "javascript", "python", "rust", "go", "xml":
	default:
		return []GutterNavItem{}, nil
	}

	idx := m.buildWorkspaceTypeIndex()
	fileTypes := idx.lookupByPath(abs)
	if len(fileTypes) == 0 {
		return []GutterNavItem{}, nil
	}

	byLine := map[int]GutterNavItem{}

	for _, td := range fileTypes {
		subtypes := idx.findSubtypes(td)
		supertypes := idx.findSupertypes(td)
		isAbstractOrIface := td.Kind == "interface" || td.Kind == "abstract_class" || td.Kind == "trait"

		// Type declaration line gutter icon
		if len(subtypes) > 0 && (isAbstractOrIface || len(supertypes) == 0) {
			var targets []Symbol
			for _, st := range subtypes {
				detail := "implements/extends " + td.Name
				if st.Kind == "mapper_xml" {
					detail = "MyBatis XML mapper for " + td.Name
				}
				targets = append(targets, typeDeclToSymbol(st, detail))
			}
			targets = dedupSymbols(targets)
			sortImplementationSymbols(targets)
			tip := fmt.Sprintf("跳转到实现 (%d): %s", len(targets), targets[0].Name)
			if len(targets) > 1 {
				tip = fmt.Sprintf("跳转到实现 (%d 个实现类，点击选择)", len(targets))
			}
			byLine[td.Line] = GutterNavItem{
				Line:      td.Line,
				Direction: "implementations",
				Symbol:    td.Name,
				Tooltip:   tip,
				Targets:   targets,
			}
		} else if len(supertypes) > 0 {
			var targets []Symbol
			for _, sup := range supertypes {
				targets = append(targets, typeDeclToSymbol(sup, "super "+sup.Kind))
			}
			targets = dedupSymbols(targets)
			tip := fmt.Sprintf("跳转到父接口/父类: %s", targets[0].Name)
			if len(targets) > 1 {
				tip = fmt.Sprintf("跳转到父接口/父类 (%d 个)", len(targets))
			}
			byLine[td.Line] = GutterNavItem{
				Line:      td.Line,
				Direction: "super",
				Symbol:    td.Name,
				Tooltip:   tip,
				Targets:   targets,
			}
		}

		// Method declaration lines gutter icons
		for _, md := range td.Methods {
			if len(subtypes) > 0 && (isAbstractOrIface || md.Abstract || len(supertypes) == 0) {
				impls := idx.findMethodImplementations(td, md.Name)
				if len(impls) > 0 {
					firstLabel := impls[0].Container
					if firstLabel != "" {
						firstLabel += "." + impls[0].Name
					} else {
						firstLabel = impls[0].Name
					}
					tip := fmt.Sprintf("跳转到实现: %s (⌘⌥B)", firstLabel)
					if len(impls) > 1 {
						tip = fmt.Sprintf("跳转到实现 (%d 处实现，点击选择 · ⌘⌥B)", len(impls))
					}
					byLine[md.Line] = GutterNavItem{
						Line:      md.Line,
						Direction: "implementations",
						Symbol:    md.Name,
						Tooltip:   tip,
						Targets:   impls,
					}
					continue
				}
			}
			if len(supertypes) > 0 {
				supers := idx.findSuperMethods(td, md.Name)
				if len(supers) > 0 {
					firstLabel := supers[0].Container + "." + supers[0].Name
					tip := fmt.Sprintf("跳转到接口/父类定义: %s", firstLabel)
					if len(supers) > 1 {
						tip = fmt.Sprintf("跳转到接口/父类定义 (%d 处)", len(supers))
					}
					byLine[md.Line] = GutterNavItem{
						Line:      md.Line,
						Direction: "super",
						Symbol:    md.Name,
						Tooltip:   tip,
						Targets:   supers,
					}
				}
			}
		}
	}

	items := make([]GutterNavItem, 0, len(byLine))
	for _, it := range byLine {
		items = append(items, it)
	}
	sort.Slice(items, func(i, j int) bool {
		return items[i].Line < items[j].Line
	})
	return items, nil
}
