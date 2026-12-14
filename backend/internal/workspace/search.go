package workspace

import (
	"bufio"
	"bytes"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"unicode"
)

type SearchOptions struct {
	Query         string `json:"query"`
	Regex         bool   `json:"regex"`
	CaseSensitive bool   `json:"caseSensitive"`
	WholeWord     bool   `json:"wholeWord"`
	IncludeGlob   string `json:"includeGlob"`
	ExcludeGlob   string `json:"excludeGlob"`
	MaxResults    int    `json:"maxResults"`
}

type SearchMatch struct {
	Path    string `json:"path"`
	RelPath string `json:"relPath"`
	Line    int    `json:"line"`
	Column  int    `json:"column"`
	Length  int    `json:"length"`
	Preview string `json:"preview"`
}

type SearchResult struct {
	Matches      []SearchMatch `json:"matches"`
	TotalMatches int           `json:"totalMatches"`
	FilesScanned int           `json:"filesScanned"`
	Truncated    bool          `json:"truncated"`
}

type ReplaceRequest struct {
	SearchOptions
	Replacement string   `json:"replacement"`
	Files       []string `json:"files,omitempty"` // optional restrict to specific files
}

type ReplaceResult struct {
	FilesModified int `json:"filesModified"`
	Replacements  int `json:"replacements"`
}

type EverywhereItem struct {
	Kind    string `json:"kind"` // file, symbol
	Name    string `json:"name"`
	Detail  string `json:"detail"`
	Path    string `json:"path"`
	RelPath string `json:"relPath"`
	Line    int    `json:"line,omitempty"`
	Score   int    `json:"score"`
}

func buildSearchRegex(opts SearchOptions) (*regexp.Regexp, error) {
	pattern := opts.Query
	if !opts.Regex {
		pattern = regexp.QuoteMeta(pattern)
	}
	if opts.WholeWord {
		pattern = `\b` + pattern + `\b`
	}
	if !opts.CaseSensitive {
		pattern = `(?i)` + pattern
	}
	return regexp.Compile(pattern)
}

func matchGlobList(relPath, globStr string) bool {
	if strings.TrimSpace(globStr) == "" {
		return true
	}
	normRel := filepath.ToSlash(relPath)
	base := filepath.Base(relPath)
	parts := strings.Split(globStr, ",")
	for _, g := range parts {
		g = strings.TrimSpace(g)
		if g == "" {
			continue
		}
		normG := strings.TrimPrefix(filepath.ToSlash(g), "./")
		if strings.HasSuffix(normG, "/**") {
			prefix := strings.TrimSuffix(normG, "/**")
			if normRel == prefix || strings.HasPrefix(normRel, prefix+"/") {
				return true
			}
		}
		if strings.HasSuffix(normG, "/") {
			if strings.HasPrefix(normRel, normG) {
				return true
			}
		}
		if ok, _ := filepath.Match(g, base); ok {
			return true
		}
		if ok, _ := filepath.Match(normG, normRel); ok {
			return true
		}
		if strings.HasPrefix(normG, "**/") {
			if ok, _ := filepath.Match(strings.TrimPrefix(normG, "**/"), base); ok {
				return true
			}
		}
	}
	return false
}

func (m *Manager) SearchInFiles(opts SearchOptions) (*SearchResult, error) {
	root := m.Root()
	if root == "" || opts.Query == "" {
		return &SearchResult{Matches: []SearchMatch{}}, nil
	}
	if opts.MaxResults <= 0 || opts.MaxResults > 2000 {
		opts.MaxResults = 500
	}
	re, err := buildSearchRegex(opts)
	if err != nil {
		return nil, err
	}

	filesCh := make(chan string, 256)
	var mu sync.Mutex
	var matches []SearchMatch
	filesScanned := 0
	truncated := false

	workers := runtime.NumCPU()
	if workers < 2 {
		workers = 2
	}
	if workers > 8 {
		workers = 8
	}

	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for p := range filesCh {
				mu.Lock()
				if len(matches) >= opts.MaxResults {
					truncated = true
					mu.Unlock()
					continue
				}
				filesScanned++
				mu.Unlock()

				info, err := os.Stat(p)
				if err != nil || info.Size() > 5*1024*1024 {
					continue
				}
				f, err := os.Open(p)
				if err != nil {
					continue
				}
				head := make([]byte, 512)
				n, _ := f.Read(head)
				if bytes.IndexByte(head[:n], 0) >= 0 {
					f.Close()
					continue
				}
				_, _ = f.Seek(0, 0)

				rel := m.RelPath(p)
				sc := bufio.NewScanner(f)
				sc.Buffer(make([]byte, 64*1024), 2*1024*1024)
				lineNo := 0
				var localMatches []SearchMatch
				for sc.Scan() {
					lineNo++
					line := sc.Text()
					locs := re.FindAllStringIndex(line, 10)
					for _, loc := range locs {
						preview := line
						if len(preview) > 240 {
							start := loc[0] - 60
							if start < 0 {
								start = 0
							}
							end := start + 240
							if end > len(preview) {
								end = len(preview)
							}
							preview = preview[start:end]
						}
						localMatches = append(localMatches, SearchMatch{
							Path:    p,
							RelPath: rel,
							Line:    lineNo,
							Column:  loc[0] + 1,
							Length:  loc[1] - loc[0],
							Preview: preview,
						})
					}
					if len(localMatches) >= 100 {
						break
					}
				}
				f.Close()

				if len(localMatches) > 0 {
					mu.Lock()
					for _, lm := range localMatches {
						if len(matches) >= opts.MaxResults {
							truncated = true
							break
						}
						matches = append(matches, lm)
					}
					mu.Unlock()
				}
			}
		}()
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
		rel := m.RelPath(p)
		if opts.IncludeGlob != "" && !matchGlobList(rel, opts.IncludeGlob) {
			return nil
		}
		if opts.ExcludeGlob != "" && matchGlobList(rel, opts.ExcludeGlob) {
			return nil
		}
		filesCh <- p
		return nil
	})
	close(filesCh)
	wg.Wait()

	sort.Slice(matches, func(i, j int) bool {
		if matches[i].RelPath != matches[j].RelPath {
			return matches[i].RelPath < matches[j].RelPath
		}
		return matches[i].Line < matches[j].Line
	})

	return &SearchResult{
		Matches:      matches,
		TotalMatches: len(matches),
		FilesScanned: filesScanned,
		Truncated:    truncated,
	}, nil
}

func (m *Manager) ReplaceInFiles(req ReplaceRequest) (*ReplaceResult, error) {
	re, err := buildSearchRegex(req.SearchOptions)
	if err != nil {
		return nil, err
	}
	targetFiles := map[string]bool{}
	if len(req.Files) > 0 {
		for _, f := range req.Files {
			if abs, err := m.ResolvePath(f); err == nil {
				targetFiles[abs] = true
			}
		}
	} else {
		sr, err := m.SearchInFiles(req.SearchOptions)
		if err != nil {
			return nil, err
		}
		for _, match := range sr.Matches {
			targetFiles[match.Path] = true
		}
	}

	res := &ReplaceResult{}
	for p := range targetFiles {
		data, err := os.ReadFile(p)
		if err != nil || IsBinaryBytes(data) {
			continue
		}
		text := string(data)
		count := len(re.FindAllStringIndex(text, -1))
		if count == 0 {
			continue
		}
		updated := re.ReplaceAllString(text, req.Replacement)
		if updated != text {
			if err := m.WriteFile(p, updated); err == nil {
				res.FilesModified++
				res.Replacements += count
			}
		}
	}
	return res, nil
}

// FuzzyScore implements IntelliJ-style CamelCase + prefix + subsequence scoring.
func FuzzyScore(query, target string) int {
	if query == "" {
		return 1
	}
	q := strings.ToLower(query)
	t := strings.ToLower(target)
	if t == q {
		return 1000
	}
	if strings.HasPrefix(t, q) {
		return 800 - (len(target) - len(query))
	}
	if idx := strings.Index(t, q); idx >= 0 {
		return 600 - idx*2 - (len(target) - len(query))
	}
	// CamelCase initials check (e.g., "GPM" matches "GitPushManager")
	var initials []rune
	for i, r := range target {
		if i == 0 || unicode.IsUpper(r) || target[i-1] == '_' || target[i-1] == '-' || target[i-1] == '/' {
			initials = append(initials, unicode.ToLower(r))
		}
	}
	if strings.Contains(string(initials), q) {
		return 500
	}
	// Subsequence match
	qi := 0
	score := 300
	lastIdx := -1
	for ti := 0; ti < len(t) && qi < len(q); ti++ {
		if t[ti] == q[qi] {
			if lastIdx >= 0 && ti == lastIdx+1 {
				score += 10
			}
			lastIdx = ti
			qi++
		}
	}
	if qi == len(q) {
		return score - len(target)
	}
	return 0
}

func isClassKind(kind string) bool {
	switch kind {
	case "class", "interface", "struct", "enum", "record", "trait", "type", "table", "view":
		return true
	}
	return false
}

var reFileLineSuffix = regexp.MustCompile(`^(.+):(\d+)$`)

func (m *Manager) SearchEverywhere(query string, includeSymbols bool, limit int) ([]EverywhereItem, error) {
	scope := "all"
	if !includeSymbols {
		scope = "files"
	}
	return m.SearchEverywhereScoped(query, scope, limit)
}

func (m *Manager) SearchEverywhereScoped(query string, scope string, limit int) ([]EverywhereItem, error) {
	root := m.Root()
	if root == "" {
		return []EverywhereItem{}, nil
	}
	if limit <= 0 {
		limit = 60
	}
	scope = strings.ToLower(strings.TrimSpace(scope))
	if scope == "" {
		scope = "all"
	}

	// Support IntelliJ file:line syntax (e.g. "App.tsx:120")
	targetLine := 0
	trimmedQ := strings.TrimSpace(query)
	if lm := reFileLineSuffix.FindStringSubmatch(trimmedQ); lm != nil {
		trimmedQ = strings.TrimSpace(lm[1])
		for _, ch := range lm[2] {
			targetLine = targetLine*10 + int(ch-'0')
		}
	}

	wantFiles := scope == "all" || scope == "files"
	wantSymbols := scope == "all" || scope == "symbols" || scope == "classes"
	onlyClasses := scope == "classes"

	var items []EverywhereItem
	fileCount := 0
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
		fileCount++
		if fileCount > 15000 {
			return filepath.SkipAll
		}
		name := d.Name()
		rel := m.RelPath(p)

		if wantFiles {
			s1 := FuzzyScore(trimmedQ, name)
			s2 := FuzzyScore(trimmedQ, rel)
			score := s1
			if s2 > score {
				score = s2
			}
			if score > 0 {
				detail := rel
				if targetLine > 0 {
					detail = rel + ":" + reFileLineSuffix.FindStringSubmatch(strings.TrimSpace(query))[2]
				}
				items = append(items, EverywhereItem{
					Kind:    "file",
					Name:    name,
					Detail:  detail,
					Path:    p,
					RelPath: rel,
					Line:    targetLine,
					Score:   score + 50,
				})
			}
		}

		// Extract symbols when requested: for classes/symbols scopes scan even on empty/short queries!
		minLen := 2
		if scope == "classes" || scope == "symbols" {
			minLen = 0
		}
		if wantSymbols && len(trimmedQ) >= minLen && fileCount <= 1500 {
			ext := strings.ToLower(filepath.Ext(name))
			switch ext {
			case ".java", ".kt", ".groovy", ".py", ".ts", ".tsx", ".js", ".jsx", ".go", ".rs", ".sql":
				info, err := d.Info()
				if err == nil && info.Size() <= 512*1024 {
					if data, err := os.ReadFile(p); err == nil && !IsBinaryBytes(data) {
						for _, sym := range ExtractSymbolsFromContent(p, rel, string(data)) {
							if onlyClasses && !isClassKind(sym.Kind) {
								continue
							}
							ss := FuzzyScore(trimmedQ, sym.Name)
							if ss > 0 {
								detail := rel
								if sym.Container != "" {
									detail = sym.Container + " · " + rel
								} else if sym.Detail != "" {
									detail = rel + " " + sym.Detail
								}
								items = append(items, EverywhereItem{
									Kind:    "symbol:" + sym.Kind,
									Name:    sym.Name,
									Detail:  detail,
									Path:    p,
									RelPath: rel,
									Line:    sym.Line,
									Score:   ss + symbolKindRank(sym.Kind)/2,
								})
							}
						}
					}
				}
			}
		}
		return nil
	})

	sort.Slice(items, func(i, j int) bool {
		if items[i].Score != items[j].Score {
			return items[i].Score > items[j].Score
		}
		return len(items[i].RelPath) < len(items[j].RelPath)
	})
	if len(items) > limit {
		items = items[:limit]
	}
	if items == nil {
		items = []EverywhereItem{}
	}
	return items, nil
}
