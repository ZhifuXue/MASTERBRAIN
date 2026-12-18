package workspace

import (
	"bufio"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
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
	reJavaClass    = regexp.MustCompile(`^\s*(?:(?:public|protected|private|abstract|final|static|sealed|non-sealed|strictfp|open|data|internal|value)\s+)*(class|interface|enum|record|@interface)\s+([A-Za-z_$][A-Za-z0-9_$]*)`)
	reKotlinType   = regexp.MustCompile(`^\s*(?:(?:public|private|protected|internal|open|abstract|sealed|data|inner|enum|annotation|value|final)\s+)*(class|interface|object)\s+([A-Za-z_][A-Za-z0-9_]*)`)
	reKotlinFun    = regexp.MustCompile(`^\s*(?:(?:public|private|protected|internal|open|override|abstract|suspend|inline|operator|infix|tailrec|external|actual|expect|final)\s+)*fun\s+(?:<[^>]*>\s+)?(?:[A-Za-z0-9_$.<>?]+\.)?([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)`)
	reJavaField    = regexp.MustCompile(`^\s*(?:public|protected|private)\s+(?:static\s+)?(?:final\s+)?([\w<>\[\],\?.]+)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*(?:=|;)`)
	reJavaPkgLine  = regexp.MustCompile(`^\s*package\s+([A-Za-z0-9_.]+)\s*;?`)
	reJavaImpLine  = regexp.MustCompile(`^\s*import\s+(?:static\s+)?([A-Za-z0-9_.*]+)\s*;?`)
	rePyClass      = regexp.MustCompile(`^(\s*)class\s+([A-Za-z_][A-Za-z0-9_]*)`)
	rePyDef        = regexp.MustCompile(`^(\s*)(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)`)
	reTSClass      = regexp.MustCompile(`^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(abstract\s+)?(class|interface|type|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)`)
	reTSFunc       = regexp.MustCompile(`^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]*>)?\s*\(([^)]*)`)
	reTSConstFn    = regexp.MustCompile(`^\s*(?:export\s+)?(?:const|let)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>`)
	reTSMethod     = regexp.MustCompile(`^\s*(?:(?:public|private|protected|static|async|readonly|abstract|override|get|set)\s+)*([a-zA-Z_$][a-zA-Z0-9_$]*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)\s*(?::\s*[^\{;]+)?\s*[\{;]`)
	reTSArrowProp  = regexp.MustCompile(`^\s*(?:(?:public|private|protected|static|readonly|override)\s+)*([a-zA-Z_$][a-zA-Z0-9_$]*)\s*=\s*(?:async\s+)?\(([^)]*)\)\s*(?::\s*[^=]+)?=>`)
	reGoType       = regexp.MustCompile(`^\s*type\s+([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?\s+(struct|interface|\S+)`)
	reGoFunc       = regexp.MustCompile(`^\s*func\s+(?:\(\s*[A-Za-z0-9_]*\s+\*?([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?\s*\)\s+)?([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?\s*\(([^)]*)`)
	reGoIfaceMeth  = regexp.MustCompile(`^\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)`)
	reRustItem     = regexp.MustCompile(`^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(struct|enum|trait|fn|mod|type)\s+([A-Za-z_][A-Za-z0-9_]*)`)
	reRustImpl     = regexp.MustCompile(`^\s*impl(?:\s*<[^>]*>)?\s+(?:([A-Za-z0-9_:]+)(?:<[^>]*>)?\s+for\s+)?([A-Za-z_][A-Za-z0-9_]*)`)
	reSQLCreate    = regexp.MustCompile(`(?i)^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMP(?:ORARY)?\s+)?(TABLE|VIEW|INDEX|FUNCTION|PROCEDURE|TRIGGER)\s+(?:IF\s+NOT\s+EXISTS\s+)?([` + "`" + `"\[\]\w\.]+)`)
	reMDHeading    = regexp.MustCompile(`^(#{1,6})\s+(.+)$`)
	reXMLArtifact  = regexp.MustCompile(`<artifactId>([^<]+)</artifactId>`)
	reXMLNamespace = regexp.MustCompile(`\bnamespace\s*=\s*["']([^"']+)["']`)
	reXMLStmtStart = regexp.MustCompile(`<(?i)(select|insert|update|delete)\b`)
	reXMLAttrID    = regexp.MustCompile(`\bid\s*=\s*["']([^"']+)["']`)
	reIdentToken   = regexp.MustCompile(`^[A-Za-z_$][A-Za-z0-9_$]*$`)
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
				imp := m[1]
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
							if strings.Contains(joined, "(") && findMatchingParen(joined, strings.IndexByte(joined, '(')) < 0 {
								for j := i + 1; j < len(cleanLines) && j <= i+10; j++ {
									part := strings.TrimSpace(cleanLines[j])
									if part != "" {
										joined += " " + part
									}
									endIdx = j
									if findMatchingParen(joined, strings.IndexByte(joined, '(')) >= 0 {
										// Peek one more line if `{` or `;` is on the next line (Allman brace / throws)
										if !strings.ContainsAny(joined[findMatchingParen(joined, strings.IndexByte(joined, '(')):], "{;") && j+1 < len(cleanLines) {
											nextPart := strings.TrimSpace(cleanLines[j+1])
											if strings.HasPrefix(nextPart, "{") || strings.HasPrefix(nextPart, ";") || strings.HasPrefix(nextPart, "throws") {
												joined += " " + nextPart
												endIdx = j + 1
											}
										}
										break
									}
								}
							} else if strings.Contains(joined, "(") {
								if closeIdx := findMatchingParen(joined, strings.IndexByte(joined, '(')); closeIdx >= 0 {
									if !strings.ContainsAny(joined[closeIdx:], "{;") && i+1 < len(cleanLines) {
										nextPart := strings.TrimSpace(cleanLines[i+1])
										if strings.HasPrefix(nextPart, "{") || strings.HasPrefix(nextPart, ";") || strings.HasPrefix(nextPart, "throws") {
											joined += " " + nextPart
											endIdx = i + 1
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
								if mName, mParams, mAbs, ok := extractJavaMethodSig(joined, top.decl.Name); ok {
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
						if strings.Contains(joined, "(") && findMatchingParen(joined, strings.IndexByte(joined, '(')) < 0 {
							for j := i + 1; j < len(cleanLines) && j <= i+6; j++ {
								joined += " " + strings.TrimSpace(cleanLines[j])
								if findMatchingParen(joined, strings.IndexByte(joined, '(')) >= 0 {
									break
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
						} else if m := reTSArrowProp.FindStringSubmatch(joined); m != nil && !tsKeywords[m[1]] {
							top.decl.Methods = append(top.decl.Methods, methodDecl{
								Name:    m[1],
								Line:    lineNum,
								Detail:  "(" + strings.TrimSpace(m[2]) + ")",
								Preview: trimPreview(rawLine),
							})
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
				if dm := rePyDef.FindStringSubmatch(rawLine); dm != nil && len(dm[1]) > curIndent {
					cur.Methods = append(cur.Methods, methodDecl{
						Name:     dm[2],
						Line:     lineNum,
						Detail:   "(" + strings.TrimSpace(dm[3]) + ")",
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

func ExtractSymbolsFromContent(absPath, relPath, content string) []Symbol {
	lang := DetectLanguage(absPath)
	var syms []Symbol

	switch lang {
	case "java", "kotlin", "groovy":
		types := parseFileTypes(absPath, relPath, lang, content)
		for _, td := range types {
			kind := td.Kind
			detail := ""
			if kind == "abstract_class" {
				kind = "class"
				detail = "abstract"
			}
			syms = append(syms, Symbol{
				Name:    td.Name,
				Kind:    kind,
				Detail:  detail,
				Preview: td.Preview,
				Path:    absPath,
				RelPath: relPath,
				Line:    td.Line,
				Column:  1,
			})
			for _, md := range td.Methods {
				syms = append(syms, Symbol{
					Name:      md.Name,
					Kind:      "method",
					Detail:    md.Detail,
					Preview:   md.Preview,
					Container: td.Name,
					Path:      absPath,
					RelPath:   relPath,
					Line:      md.Line,
					Column:    1,
				})
			}
		}
		// Also extract fields for Java Outline/Navigation
		lines := strings.Split(content, "\n")
		inBlock := false
		for i, rawLine := range lines {
			codeLine := stripCommentsFromLine(rawLine, &inBlock)
			if m := reJavaField.FindStringSubmatch(codeLine); m != nil {
				container := ""
				for _, td := range types {
					if i+1 >= td.Line && (td.EndLine == 0 || i+1 <= td.EndLine) {
						container = td.Name
					}
				}
				if container != "" {
					syms = append(syms, Symbol{
						Name:      m[2],
						Kind:      "field",
						Detail:    m[1],
						Preview:   trimPreview(rawLine),
						Container: container,
						Path:      absPath,
						RelPath:   relPath,
						Line:      i + 1,
						Column:    1,
					})
				}
			}
		}
		sort.Slice(syms, func(i, j int) bool {
			return syms[i].Line < syms[j].Line
		})
	case "python":
		lines := strings.Split(content, "\n")
		currentClass := ""
		for i, line := range lines {
			lineNum := i + 1
			prev := trimPreview(line)
			if m := rePyClass.FindStringSubmatch(line); m != nil {
				currentClass = m[2]
				syms = append(syms, Symbol{
					Name: m[2], Kind: "class", Preview: prev, Path: absPath, RelPath: relPath, Line: lineNum, Column: len(m[1]) + 1,
				})
			} else if m := rePyDef.FindStringSubmatch(line); m != nil {
				kind := "function"
				container := ""
				if len(m[1]) > 0 && currentClass != "" {
					kind = "method"
					container = currentClass
				} else {
					currentClass = ""
				}
				syms = append(syms, Symbol{
					Name: m[2], Kind: kind, Detail: "(" + strings.TrimSpace(m[3]) + ")", Preview: prev, Container: container, Path: absPath, RelPath: relPath, Line: lineNum, Column: len(m[1]) + 1,
				})
			}
		}
	case "typescript", "javascript":
		types := parseFileTypes(absPath, relPath, lang, content)
		seenLine := map[int]bool{}
		for _, td := range types {
			kind := td.Kind
			detail := ""
			if kind == "abstract_class" {
				kind = "class"
				detail = "abstract"
			}
			syms = append(syms, Symbol{
				Name: td.Name, Kind: kind, Detail: detail, Preview: td.Preview, Path: absPath, RelPath: relPath, Line: td.Line, Column: 1,
			})
			seenLine[td.Line] = true
			for _, md := range td.Methods {
				syms = append(syms, Symbol{
					Name: md.Name, Kind: "method", Detail: md.Detail, Preview: md.Preview, Container: td.Name, Path: absPath, RelPath: relPath, Line: md.Line, Column: 1,
				})
				seenLine[md.Line] = true
			}
		}
		lines := strings.Split(content, "\n")
		for i, line := range lines {
			lineNum := i + 1
			if seenLine[lineNum] {
				continue
			}
			prev := trimPreview(line)
			if m := reTSClass.FindStringSubmatch(line); m != nil && (m[2] == "type" || m[2] == "enum") {
				syms = append(syms, Symbol{
					Name: m[3], Kind: m[2], Preview: prev, Path: absPath, RelPath: relPath, Line: lineNum, Column: 1,
				})
			} else if m := reTSFunc.FindStringSubmatch(line); m != nil {
				syms = append(syms, Symbol{
					Name: m[1], Kind: "function", Detail: "(" + strings.TrimSpace(m[2]) + ")", Preview: prev, Path: absPath, RelPath: relPath, Line: lineNum, Column: 1,
				})
			} else if m := reTSConstFn.FindStringSubmatch(line); m != nil {
				syms = append(syms, Symbol{
					Name: m[1], Kind: "function", Preview: prev, Path: absPath, RelPath: relPath, Line: lineNum, Column: 1,
				})
			}
		}
		sort.Slice(syms, func(i, j int) bool {
			return syms[i].Line < syms[j].Line
		})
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
					Name: m[1], Kind: kind, Preview: prev, Path: absPath, RelPath: relPath, Line: lineNum, Column: 1,
				})
			} else if inIface != "" {
				if strings.TrimSpace(line) == "}" {
					inIface = ""
				} else if mm := reGoIfaceMeth.FindStringSubmatch(line); mm != nil {
					syms = append(syms, Symbol{
						Name: mm[1], Kind: "method", Detail: "(" + strings.TrimSpace(mm[2]) + ")", Preview: prev, Container: inIface, Path: absPath, RelPath: relPath, Line: lineNum, Column: 1,
					})
				}
			} else if m := reGoFunc.FindStringSubmatch(line); m != nil {
				kind := "function"
				container := m[1]
				if container != "" {
					kind = "method"
				}
				syms = append(syms, Symbol{
					Name: m[2], Kind: kind, Detail: "(" + strings.TrimSpace(m[3]) + ")", Preview: prev, Container: container, Path: absPath, RelPath: relPath, Line: lineNum, Column: 1,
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
					Name: m[2], Kind: kind, Preview: prev, Path: absPath, RelPath: relPath, Line: lineNum, Column: 1,
				})
			}
		}
	case "sql":
		lines := strings.Split(content, "\n")
		for i, line := range lines {
			lineNum := i + 1
			prev := trimPreview(line)
			if m := reSQLCreate.FindStringSubmatch(line); m != nil {
				syms = append(syms, Symbol{
					Name: m[2], Kind: strings.ToLower(m[1]), Preview: prev, Path: absPath, RelPath: relPath, Line: lineNum, Column: 1,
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
					Name: strings.TrimSpace(m[2]), Kind: "heading", Detail: "H" + string(rune('0'+len(m[1]))), Preview: prev, Path: absPath, RelPath: relPath, Line: lineNum, Column: 1,
				})
			}
		}
	case "xml":
		lines := strings.Split(content, "\n")
		for i, line := range lines {
			lineNum := i + 1
			prev := trimPreview(line)
			if m := reXMLArtifact.FindStringSubmatch(line); m != nil {
				syms = append(syms, Symbol{
					Name: m[1], Kind: "tag", Detail: "artifactId", Preview: prev, Path: absPath, RelPath: relPath, Line: lineNum, Column: 1,
				})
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

// inferReceiverTypeInFile inspects `line` for `receiver.word` or `Type::word` and resolves `receiver`'s declared type.
func inferReceiverTypeInFile(content, lang, word string, line int, fileTypes []*typeDecl) string {
	lines := strings.Split(content, "\n")
	if line < 1 || line > len(lines) {
		return ""
	}
	targetLine := lines[line-1]
	qw := regexp.QuoteMeta(word)
	reCall := regexp.MustCompile(`([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:\.|::)\s*` + qw + `\b`)
	m := reCall.FindStringSubmatch(targetLine)
	if m == nil {
		return ""
	}
	recv := m[1]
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
	// Static / method-reference receiver starting with Uppercase (e.g. StandardTrackMilestoneGateway::getById)
	if len(recv) > 0 && recv[0] >= 'A' && recv[0] <= 'Z' {
		return recv
	}

	qr := regexp.QuoteMeta(recv)
	// Search declarations in file (preferring declarations before `line`, then anywhere in file for fields).
	reJavaDecl := regexp.MustCompile(`\b([A-Z][A-Za-z0-9_$.]*)(?:<[^;{}()]*>)?(?:\[\])?\s+` + qr + `\b`)
	reColonDecl := regexp.MustCompile(`\b` + qr + `\s*:\s*(?:readonly\s+)?([A-Z][A-Za-z0-9_$.]*)`)
	reGoDecl := regexp.MustCompile(`\b` + qr + `\s+\*?([A-Za-z_][A-Za-z0-9_.]*)`)
	rePyAssign := regexp.MustCompile(`\b` + qr + `\s*=\s*([A-Z][A-Za-z0-9_]*)\s*\(`)

	checkLine := func(l string) string {
		switch lang {
		case "java", "groovy":
			if dm := reJavaDecl.FindStringSubmatch(l); dm != nil {
				return simpleTypeName(dm[1])
			}
		case "kotlin", "typescript", "javascript":
			if dm := reColonDecl.FindStringSubmatch(l); dm != nil {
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
			if dm := reGoDecl.FindStringSubmatch(l); dm != nil {
				return simpleTypeName(dm[1])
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
	return ""
}

func extractFileImports(content string) (pkg string, imports map[string]string, wild []string) {
	imports = map[string]string{}
	for _, l := range strings.Split(content, "\n") {
		if m := reJavaPkgLine.FindStringSubmatch(l); m != nil {
			pkg = m[1]
		} else if m := reJavaImpLine.FindStringSubmatch(l); m != nil {
			imp := m[1]
			if strings.HasSuffix(imp, ".*") {
				wild = append(wild, strings.TrimSuffix(imp, ".*"))
			} else {
				imports[simpleTypeName(imp)] = imp
			}
		}
	}
	return pkg, imports, wild
}

func (m *Manager) FindDefinition(word string, fromPath ...string) ([]Symbol, error) {
	from := ""
	if len(fromPath) > 0 {
		from = fromPath[0]
	}
	return m.FindDefinitionAt(word, from, 0)
}

func (m *Manager) FindDefinitionAt(word, fromPath string, line int) ([]Symbol, error) {
	root := m.Root()
	word = strings.TrimSpace(word)
	if root == "" || word == "" {
		return []Symbol{}, nil
	}
	fromAbs := ""
	fromDir := ""
	fromPkg := ""
	var fromImports map[string]string
	var fromWild []string
	recvType := ""
	enclosingType := ""

	if strings.TrimSpace(fromPath) != "" {
		if resolved, err := m.ResolvePath(fromPath); err == nil {
			fromAbs = resolved
			fromDir = filepath.Dir(resolved)
			if content, ok := readFastSmallFile(fromAbs, 2*1024*1024); ok {
				fromPkg, fromImports, fromWild = extractFileImports(content)
				lang := DetectLanguage(fromAbs)
				if line > 0 {
					ftypes := parseFileTypes(fromAbs, m.RelPath(fromAbs), lang, content)
					for _, td := range ftypes {
						if line >= td.Line && (td.EndLine == 0 || line <= td.EndLine) {
							enclosingType = td.Name
						}
					}
					recvType = inferReceiverTypeInFile(content, lang, word, line, ftypes)
				}
			}
		}
	}

	importedFQN := ""
	if fromImports != nil {
		importedFQN = fromImports[word]
	}

	var matches []Symbol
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
		if len(matches) >= 120 {
			return filepath.SkipAll
		}
		content, ok := readSmallTextFile(p, 2*1024*1024)
		if !ok || !strings.Contains(content, word) {
			return nil
		}
		syms := ExtractSymbolsFromContent(p, m.RelPath(p), content)
		for _, s := range syms {
			if s.Name == word {
				matches = append(matches, s)
			}
		}
		return nil
	})

	importPathSuffix := ""
	if importedFQN != "" {
		importPathSuffix = strings.ReplaceAll(importedFQN, ".", "/")
	}

	score := func(s Symbol) int {
		sc := symbolKindRank(s.Kind)
		if recvType != "" && s.Container == recvType {
			if recvType != enclosingType {
				sc += 650
			} else {
				sc += 450
			}
		}
		if fromAbs != "" {
			if s.Path == fromAbs {
				sc += 500
			} else if filepath.Dir(s.Path) == fromDir {
				sc += 200
			}
		}
		normRel := filepath.ToSlash(s.RelPath)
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
		return sc
	}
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
		if len(recvMatches) > 0 {
			matches = recvMatches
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
			if DefaultIgnoredDirs[d.Name()] {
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

// FindImplementationsAt resolves implementations with optional file+line context so:
// 1. Interface / abstract class / trait names jump to all direct & transitive implementations + MyBatis XML mappers
// 2. Interface / abstract methods jump directly to the exact implementing method lines
// 3. Call sites (`gateway.getById(id)`) resolve receiver type and jump directly to `GatewayImpl.getById`
func (m *Manager) FindImplementationsAt(word, fromPath string, line int) ([]Symbol, error) {
	root := m.Root()
	word = strings.TrimSpace(word)
	if root == "" || word == "" {
		return []Symbol{}, nil
	}

	idx := m.buildWorkspaceTypeIndex()

	var fromAbs, fromContent, fromLang, fromPkg string
	var fromImports map[string]string
	var fromTypes []*typeDecl

	if strings.TrimSpace(fromPath) != "" {
		if resolved, err := m.ResolvePath(fromPath); err == nil {
			fromAbs = resolved
			fromLang = DetectLanguage(fromAbs)
			if c, ok := readFastSmallFile(fromAbs, 2*1024*1024); ok {
				fromContent = c
				fromPkg, fromImports, _ = extractFileImports(c)
			}
			fromTypes = idx.byPath[fromAbs]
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
					// If cursor is on an overriding method of a concrete class, maybe check sibling impls?
					// No, IntelliJ returns empty if concrete leaf has no subclasses overriding it.
					// Still fall through only if `td` is NOT concrete leaf? Return empty cleanly for concrete leaf.
					if td.Kind == "interface" || td.Kind == "abstract_class" || td.Kind == "trait" {
						return []Symbol{}, nil
					}
				}
			}
		}

		// 3. Call-site resolution: `standardTrackMilestoneGateway.getById(id)`
		if fromContent != "" {
			if recvType := inferReceiverTypeInFile(fromContent, fromLang, word, line, fromTypes); recvType != "" {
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
	case "java", "kotlin", "groovy", "typescript", "javascript", "python", "rust", "go":
	default:
		return []GutterNavItem{}, nil
	}

	idx := m.buildWorkspaceTypeIndex()
	fileTypes := idx.byPath[abs]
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
