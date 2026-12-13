package workspace

import (
	"bufio"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

type Symbol struct {
	Name      string `json:"name"`
	Kind      string `json:"kind"` // class, interface, method, function, field, struct, enum, heading, tag, table
	Detail    string `json:"detail,omitempty"`
	Preview   string `json:"preview,omitempty"`
	Path      string `json:"path"`
	RelPath   string `json:"relPath"`
	Line      int    `json:"line"`
	Column    int    `json:"column"`
	Container string `json:"container,omitempty"`
}

var (
	reJavaClass   = regexp.MustCompile(`^\s*(?:public|protected|private|abstract|final|static|sealed|\s)*(class|interface|enum|record|@interface)\s+([A-Za-z_][A-Za-z0-9_]*)`)
	reJavaMethod  = regexp.MustCompile(`^\s*(?:public|protected|private|static|final|synchronized|abstract|default|native|\s)+[\w<>\[\],\?\s]+\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]*)\)\s*(?:throws\s+[\w,\s]+)?\s*\{?`)
	reJavaField   = regexp.MustCompile(`^\s*(?:public|protected|private)\s+(?:static\s+)?(?:final\s+)?([\w<>\[\],\?]+)\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:=|;)`)
	rePyClass     = regexp.MustCompile(`^(\s*)class\s+([A-Za-z_][A-Za-z0-9_]*)`)
	rePyDef       = regexp.MustCompile(`^(\s*)(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)`)
	reTSClass     = regexp.MustCompile(`^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?(class|interface|type|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)`)
	reTSFunc      = regexp.MustCompile(`^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(([^)]*)`)
	reTSConstFn   = regexp.MustCompile(`^\s*(?:export\s+)?(?:const|let)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>`)
	reTSMethod    = regexp.MustCompile(`^\s{2,}(?:public\s+|private\s+|protected\s+|static\s+|async\s+|readonly\s+)*([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\(([^)]*)\)\s*(?::\s*[^\{]+)?\s*\{`)
	reGoType      = regexp.MustCompile(`^\s*type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(struct|interface|\S+)`)
	reGoFunc      = regexp.MustCompile(`^\s*func\s+(?:\(\s*[A-Za-z0-9_]*\s+\*?([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?\s*\)\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)`)
	reRustItem    = regexp.MustCompile(`^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(struct|enum|trait|fn|mod|type)\s+([A-Za-z_][A-Za-z0-9_]*)`)
	reSQLCreate   = regexp.MustCompile(`(?i)^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMP(?:ORARY)?\s+)?(TABLE|VIEW|INDEX|FUNCTION|PROCEDURE|TRIGGER)\s+(?:IF\s+NOT\s+EXISTS\s+)?([` + "`" + `"\[\]\w\.]+)`)
	reMDHeading   = regexp.MustCompile(`^(#{1,6})\s+(.+)$`)
	reXMLArtifact = regexp.MustCompile(`<artifactId>([^<]+)</artifactId>`)
)

func trimPreview(line string) string {
	s := strings.TrimSpace(line)
	if len(s) > 140 {
		s = s[:140] + "…"
	}
	return s
}

func ExtractSymbolsFromContent(absPath, relPath, content string) []Symbol {
	lang := DetectLanguage(absPath)
	lines := strings.Split(content, "\n")
	var syms []Symbol
	currentClass := ""
	tsKeywords := map[string]bool{
		"if": true, "for": true, "while": true, "switch": true, "catch": true, "return": true, "new": true, "constructor": false,
	}

	for i, line := range lines {
		lineNum := i + 1
		prev := trimPreview(line)
		switch lang {
		case "java", "kotlin", "groovy":
			if m := reJavaClass.FindStringSubmatch(line); m != nil {
				currentClass = m[2]
				syms = append(syms, Symbol{
					Name: m[2], Kind: m[1], Preview: prev, Path: absPath, RelPath: relPath, Line: lineNum, Column: 1,
				})
			} else if m := reJavaMethod.FindStringSubmatch(line); m != nil {
				name := m[1]
				if name != "if" && name != "for" && name != "while" && name != "switch" && name != "catch" && name != "return" && name != "new" {
					syms = append(syms, Symbol{
						Name: name, Kind: "method", Detail: "(" + strings.TrimSpace(m[2]) + ")", Preview: prev, Container: currentClass, Path: absPath, RelPath: relPath, Line: lineNum, Column: 1,
					})
				}
			} else if m := reJavaField.FindStringSubmatch(line); m != nil && currentClass != "" {
				syms = append(syms, Symbol{
					Name: m[2], Kind: "field", Detail: m[1], Preview: prev, Container: currentClass, Path: absPath, RelPath: relPath, Line: lineNum, Column: 1,
				})
			}
		case "python":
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
		case "typescript", "javascript":
			if m := reTSClass.FindStringSubmatch(line); m != nil {
				currentClass = m[2]
				syms = append(syms, Symbol{
					Name: m[2], Kind: m[1], Preview: prev, Path: absPath, RelPath: relPath, Line: lineNum, Column: 1,
				})
			} else if m := reTSFunc.FindStringSubmatch(line); m != nil {
				currentClass = ""
				syms = append(syms, Symbol{
					Name: m[1], Kind: "function", Detail: "(" + strings.TrimSpace(m[2]) + ")", Preview: prev, Path: absPath, RelPath: relPath, Line: lineNum, Column: 1,
				})
			} else if m := reTSConstFn.FindStringSubmatch(line); m != nil {
				syms = append(syms, Symbol{
					Name: m[1], Kind: "function", Preview: prev, Path: absPath, RelPath: relPath, Line: lineNum, Column: 1,
				})
			} else if currentClass != "" {
				if m := reTSMethod.FindStringSubmatch(line); m != nil && !tsKeywords[m[1]] {
					syms = append(syms, Symbol{
						Name: m[1], Kind: "method", Detail: "(" + strings.TrimSpace(m[2]) + ")", Preview: prev, Container: currentClass, Path: absPath, RelPath: relPath, Line: lineNum, Column: 1,
					})
				}
			}
		case "go":
			if m := reGoType.FindStringSubmatch(line); m != nil {
				kind := "type"
				if m[2] == "struct" || m[2] == "interface" {
					kind = m[2]
				}
				syms = append(syms, Symbol{
					Name: m[1], Kind: kind, Preview: prev, Path: absPath, RelPath: relPath, Line: lineNum, Column: 1,
				})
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
		case "rust":
			if m := reRustItem.FindStringSubmatch(line); m != nil {
				kind := m[1]
				if kind == "fn" {
					kind = "function"
				}
				syms = append(syms, Symbol{
					Name: m[2], Kind: kind, Preview: prev, Path: absPath, RelPath: relPath, Line: lineNum, Column: 1,
				})
			}
		case "sql":
			if m := reSQLCreate.FindStringSubmatch(line); m != nil {
				syms = append(syms, Symbol{
					Name: m[2], Kind: strings.ToLower(m[1]), Preview: prev, Path: absPath, RelPath: relPath, Line: lineNum, Column: 1,
				})
			}
		case "markdown":
			if m := reMDHeading.FindStringSubmatch(line); m != nil {
				syms = append(syms, Symbol{
					Name: strings.TrimSpace(m[2]), Kind: "heading", Detail: "H" + string(rune('0'+len(m[1]))), Preview: prev, Path: absPath, RelPath: relPath, Line: lineNum, Column: 1,
				})
			}
		case "xml":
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

func (m *Manager) FindDefinition(word string, fromPath ...string) ([]Symbol, error) {
	root := m.Root()
	if root == "" || strings.TrimSpace(word) == "" {
		return []Symbol{}, nil
	}
	fromAbs := ""
	fromDir := ""
	if len(fromPath) > 0 && strings.TrimSpace(fromPath[0]) != "" {
		if resolved, err := m.ResolvePath(fromPath[0]); err == nil {
			fromAbs = resolved
			fromDir = filepath.Dir(resolved)
		}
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
		if len(matches) >= 80 {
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

	score := func(s Symbol) int {
		sc := symbolKindRank(s.Kind)
		if fromAbs != "" {
			if s.Path == fromAbs {
				sc += 500
			} else if filepath.Dir(s.Path) == fromDir {
				sc += 200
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
	if matches == nil {
		matches = []Symbol{}
	}
	return matches, nil
}

// FindImplementations supports IntelliJ Go to Implementation (Cmd+Opt+B / Ctrl+Alt+B)
// across Java, Kotlin, TypeScript, JavaScript, Python, Rust, and Go interfaces/structs.
func (m *Manager) FindImplementations(word string) ([]Symbol, error) {
	root := m.Root()
	word = strings.TrimSpace(word)
	if root == "" || word == "" {
		return []Symbol{}, nil
	}
	qw := regexp.QuoteMeta(word)
	reJavaTSImpl := regexp.MustCompile(`\b(?:class|interface|enum|record)\s+([A-Za-z_$][A-Za-z0-9_$]*)[^\{\n]*\b(?:implements|extends)\b[^\{\n]*\b` + qw + `\b`)
	rePySub := regexp.MustCompile(`^\s*class\s+([A-Za-z_][A-Za-z0-9_]*)\s*\([^)]*\b` + qw + `\b[^)]*\)`)
	reRustImpl := regexp.MustCompile(`^\s*impl(?:\s*<[^>]*>)?\s+(?:[\w:]+::)?` + qw + `\b(?:<[^>]*>)?\s+for\s+([A-Za-z_][A-Za-z0-9_]*)`)
	reGoIfaceStart := regexp.MustCompile(`^\s*type\s+` + qw + `\s+interface\s*\{`)
	reGoIfaceMethod := regexp.MustCompile(`^\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(`)
	reGoStructStart := regexp.MustCompile(`^\s*type\s+([A-Za-z_][A-Za-z0-9_]*)\s+struct\s*\{`)

	var results []Symbol
	seen := map[string]bool{}
	addSym := func(s Symbol) {
		key := s.RelPath + ":" + s.Name
		if seen[key] {
			return
		}
		seen[key] = true
		results = append(results, s)
	}

	// Collect Go interface methods (if word is a Go interface) and all Go struct method sets
	var goIfaceMethods []string
	goStructs := map[string]Symbol{}
	goStructMethods := map[string]map[string]bool{}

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
		default:
			return nil
		}
		content, ok := readSmallTextFile(p, 1024*1024)
		if !ok {
			return nil
		}
		rel := m.RelPath(p)
		lines := strings.Split(content, "\n")

		if lang == "go" {
			inIface := false
			curStruct := ""
			for i, line := range lines {
				if reGoIfaceStart.MatchString(line) {
					inIface = true
					continue
				}
				if inIface {
					if strings.TrimSpace(line) == "}" {
						inIface = false
						continue
					}
					if mm := reGoIfaceMethod.FindStringSubmatch(line); mm != nil {
						goIfaceMethods = append(goIfaceMethods, mm[1])
					}
				}
				if sm := reGoStructStart.FindStringSubmatch(line); sm != nil {
					curStruct = sm[1]
					goStructs[curStruct] = Symbol{
						Name: curStruct, Kind: "struct", Detail: "implements " + word, Preview: trimPreview(line), Path: p, RelPath: rel, Line: i + 1, Column: 1,
					}
					continue
				}
				if curStruct != "" {
					trimmed := strings.TrimSpace(line)
					if trimmed == "}" {
						curStruct = ""
						continue
					}
					// Embedded interface/struct directly
					if trimmed == word || trimmed == "*"+word {
						if sym, ok := goStructs[curStruct]; ok {
							addSym(sym)
						}
					}
				}
				if fm := reGoFunc.FindStringSubmatch(line); fm != nil && fm[1] != "" {
					if goStructMethods[fm[1]] == nil {
						goStructMethods[fm[1]] = map[string]bool{}
					}
					goStructMethods[fm[1]][fm[2]] = true
				}
			}
			return nil
		}

		if !strings.Contains(content, word) {
			return nil
		}
		for i, line := range lines {
			lineNum := i + 1
			switch lang {
			case "java", "kotlin", "groovy", "typescript", "javascript":
				if m := reJavaTSImpl.FindStringSubmatch(line); m != nil && m[1] != word {
					addSym(Symbol{
						Name: m[1], Kind: "class", Detail: "implements/extends " + word, Preview: trimPreview(line), Path: p, RelPath: rel, Line: lineNum, Column: 1,
					})
				}
			case "python":
				if m := rePySub.FindStringSubmatch(line); m != nil && m[1] != word {
					addSym(Symbol{
						Name: m[1], Kind: "class", Detail: "subclass of " + word, Preview: trimPreview(line), Path: p, RelPath: rel, Line: lineNum, Column: 1,
					})
				}
			case "rust":
				if m := reRustImpl.FindStringSubmatch(line); m != nil {
					addSym(Symbol{
						Name: m[1], Kind: "struct", Detail: "impl " + word, Preview: trimPreview(line), Path: p, RelPath: rel, Line: lineNum, Column: 1,
					})
				}
			}
		}
		return nil
	})

	// Match Go structural interface implementations!
	if len(goIfaceMethods) > 0 {
		for sName, sSym := range goStructs {
			if sName == word {
				continue
			}
			mset := goStructMethods[sName]
			if len(mset) == 0 {
				continue
			}
			implementsAll := true
			for _, reqM := range goIfaceMethods {
				if !mset[reqM] {
					implementsAll = false
					break
				}
			}
			if implementsAll {
				addSym(sSym)
			}
		}
	}

	sort.Slice(results, func(i, j int) bool {
		if results[i].Name != results[j].Name {
			return results[i].Name < results[j].Name
		}
		return results[i].RelPath < results[j].RelPath
	})
	if results == nil {
		results = []Symbol{}
	}
	return results, nil
}
