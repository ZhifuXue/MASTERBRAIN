package workspace

import (
	"bytes"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

const (
	maxIndexedFiles       = 50000
	maxIndexedDirs        = 15000
	maxSymbolIndexedFiles = 25000
	maxSymbolFileBytes    = 1024 * 1024 // 1 MB per source file
	searchIndexFreshTTL   = 4 * time.Second
)

type indexedSymbol struct {
	Name      string
	Kind      string
	Container string
	Package   string
	FullName  string
	Detail    string
	Line      int
}

type indexedFile struct {
	Path            string
	RelPath         string // forward-slash normalized relative path
	Name            string
	IsDir           bool
	ModTimeUnixNano int64
	Size            int64
	SymbolsParsed   bool
	Symbols         []indexedSymbol
}

type workspaceSearchIndex struct {
	mu           sync.RWMutex
	buildMu      sync.Mutex
	root         string
	builtAt      time.Time
	dirty        bool
	symbolsBuilt bool
	generation   uint64
	files        []*indexedFile
	dirs         []*indexedFile
	byPath       map[string]*indexedFile
}

func isSymbolIndexableExt(name string) bool {
	ext := strings.ToLower(filepath.Ext(name))
	switch ext {
	case ".java", ".kt", ".kts", ".groovy", ".scala",
		".py",
		".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".svelte",
		".go", ".rs",
		".c", ".cc", ".cpp", ".cxx", ".h", ".hpp",
		".cs", ".php", ".rb", ".swift",
		".sql", ".xml", ".sh":
		return true
	}
	return false
}

// isLowPrioritySearchExt marks log/archive/binary-adjacent text files so they
// never crowd out real source files or eat symbol scan budgets.
func isLowPrioritySearchExt(name string) bool {
	ext := strings.ToLower(filepath.Ext(name))
	switch ext {
	case ".log", ".out", ".map", ".lock", ".sum", ".bak", ".tmp":
		return true
	}
	return false
}

func (m *Manager) ensureSearchIndex() *workspaceSearchIndex {
	m.mu.RLock()
	idx := m.searchIdx
	m.mu.RUnlock()
	if idx != nil {
		return idx
	}
	m.mu.Lock()
	if m.searchIdx == nil {
		m.searchIdx = &workspaceSearchIndex{
			byPath: map[string]*indexedFile{},
			dirty:  true,
		}
	}
	idx = m.searchIdx
	m.mu.Unlock()
	return idx
}

// InvalidateSearchIndex marks the cached index dirty so the next query
// performs a fast incremental mtime refresh while reusing unchanged file symbols.
func (m *Manager) InvalidateSearchIndex() {
	idx := m.ensureSearchIndex()
	idx.mu.Lock()
	idx.dirty = true
	idx.mu.Unlock()
}

// ResetSearchIndex clears the cached index when switching or closing workspaces.
func (m *Manager) ResetSearchIndex() {
	idx := m.ensureSearchIndex()
	idx.mu.Lock()
	idx.root = ""
	idx.dirty = true
	idx.symbolsBuilt = false
	idx.generation++
	idx.files = nil
	idx.dirs = nil
	idx.byPath = map[string]*indexedFile{}
	idx.mu.Unlock()
}

// WarmSearchIndexAsync pre-builds the workspace file & symbol index in the
// background right after opening a project so Search Everywhere is instant (<5ms).
func (m *Manager) WarmSearchIndexAsync() {
	root := m.Root()
	if root == "" {
		return
	}
	idx := m.ensureSearchIndex()
	idx.mu.RLock()
	gen := idx.generation
	idx.mu.RUnlock()
	go func() {
		if m.Root() != root {
			return
		}
		_, _, _ = m.getSearchSnapshot(true, gen)
	}()
}

// getSearchSnapshot returns a race-safe snapshot of all indexed workspace files & dirs
// along with whether the snapshot was served directly from warm RAM cache.
// When wantSymbols is true, ensures all source files (up to maxSymbolIndexedFiles) have
// their symbols extracted concurrently with mtime+size incremental caching.
func (m *Manager) getSearchSnapshot(wantSymbols bool, expectedGen ...uint64) ([]*indexedFile, []*indexedFile, bool) {
	root := m.Root()
	if root == "" {
		return nil, nil, false
	}
	idx := m.ensureSearchIndex()

	// Fast lock-free-friendly path: serve warm snapshot directly from RAM
	idx.mu.RLock()
	if idx.root == root && !idx.dirty && time.Since(idx.builtAt) < searchIndexFreshTTL && (!wantSymbols || idx.symbolsBuilt) {
		files := idx.files
		dirs := idx.dirs
		idx.mu.RUnlock()
		return files, dirs, true
	}
	idx.mu.RUnlock()

	idx.buildMu.Lock()
	defer idx.buildMu.Unlock()

	// Re-check after acquiring buildMu
	if m.Root() != root {
		return nil, nil, false
	}
	idx.mu.RLock()
	if len(expectedGen) > 0 && idx.generation != expectedGen[0] {
		idx.mu.RUnlock()
		return nil, nil, false
	}
	if idx.root == root && !idx.dirty && time.Since(idx.builtAt) < searchIndexFreshTTL && (!wantSymbols || idx.symbolsBuilt) {
		files := idx.files
		dirs := idx.dirs
		idx.mu.RUnlock()
		return files, dirs, true
	}
	var prevByPath map[string]*indexedFile
	prevSymbolsBuilt := false
	if idx.root == root {
		prevByPath = idx.byPath
		prevSymbolsBuilt = idx.symbolsBuilt
	}
	idx.mu.RUnlock()

	needSymbols := wantSymbols || prevSymbolsBuilt

	files := make([]*indexedFile, 0, 512)
	dirs := make([]*indexedFile, 0, 128)
	newByPath := make(map[string]*indexedFile, 512)
	var toParse []*indexedFile
	symbolEligibleCount := 0

	_ = filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if p == root {
			return nil
		}
		name := d.Name()
		if d.IsDir() {
			if m.IsExcludedDir(p, name) {
				return filepath.SkipDir
			}
			if len(dirs) < maxIndexedDirs {
				rel := filepath.ToSlash(m.RelPath(p))
				dirs = append(dirs, &indexedFile{
					Path:    p,
					RelPath: rel,
					Name:    name,
					IsDir:   true,
				})
			}
			return nil
		}

		if len(files) >= maxIndexedFiles {
			return filepath.SkipAll
		}
		rel := filepath.ToSlash(m.RelPath(p))

		var modNano int64
		var size int64
		if info, iErr := d.Info(); iErr == nil {
			modNano = info.ModTime().UnixNano()
			size = info.Size()
		}

		// Reuse cached entry & symbols if mtime + size are unchanged (immutable snapshot guarantee)
		if prevByPath != nil {
			if prev, ok := prevByPath[p]; ok && prev.ModTimeUnixNano == modNano && prev.Size == size {
				if prev.SymbolsParsed || !needSymbols || !isSymbolIndexableExt(name) || size <= 0 || size > maxSymbolFileBytes {
					files = append(files, prev)
					newByPath[p] = prev
					if prev.SymbolsParsed {
						symbolEligibleCount++
					}
					return nil
				}
				// Upgrade files-only cached entry into a brand-new entry for symbol parsing
			}
		}

		entry := &indexedFile{
			Path:            p,
			RelPath:         rel,
			Name:            name,
			IsDir:           false,
			ModTimeUnixNano: modNano,
			Size:            size,
		}
		files = append(files, entry)
		newByPath[p] = entry

		if needSymbols && isSymbolIndexableExt(name) && size > 0 && size <= maxSymbolFileBytes && symbolEligibleCount < maxSymbolIndexedFiles {
			symbolEligibleCount++
			toParse = append(toParse, entry)
		}
		return nil
	})

	// Parse new/changed source files concurrently using a bounded worker pool
	if len(toParse) > 0 {
		workers := runtime.NumCPU()
		if workers < 2 {
			workers = 2
		}
		if workers > 8 {
			workers = 8
		}
		if workers > len(toParse) {
			workers = len(toParse)
		}

		jobs := make(chan *indexedFile, len(toParse))
		for _, f := range toParse {
			jobs <- f
		}
		close(jobs)

		var wg sync.WaitGroup
		for w := 0; w < workers; w++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for entry := range jobs {
					data, err := os.ReadFile(entry.Path)
					if err != nil || len(data) == 0 || IsBinaryBytes(data) {
						entry.SymbolsParsed = true
						entry.Symbols = nil
						continue
					}
					// Skip noisy non-Maven/non-MyBatis XML files to keep symbol index razor-sharp
					if strings.EqualFold(filepath.Ext(entry.Name), ".xml") {
						if !strings.EqualFold(entry.Name, "pom.xml") && !bytes.Contains(data, []byte("<mapper")) {
							entry.SymbolsParsed = true
							entry.Symbols = nil
							continue
						}
					}
					rawSyms := ExtractSymbolsFromContent(entry.Path, entry.RelPath, string(data))
					if len(rawSyms) > 0 {
						compact := make([]indexedSymbol, 0, len(rawSyms))
						for _, s := range rawSyms {
							compact = append(compact, indexedSymbol{
								Name:      s.Name,
								Kind:      s.Kind,
								Container: s.Container,
								Package:   s.Package,
								FullName:  s.FullName,
								Detail:    s.Detail,
								Line:      s.Line,
							})
						}
						entry.Symbols = compact
					} else {
						entry.Symbols = nil
					}
					entry.SymbolsParsed = true
				}
			}()
		}
		wg.Wait()
	}

	// Only commit snapshot if workspace root has not changed mid-build
	if m.Root() != root {
		return files, dirs, false
	}
	idx.mu.Lock()
	if len(expectedGen) == 0 || idx.generation == expectedGen[0] {
		idx.root = root
		idx.builtAt = time.Now()
		idx.dirty = false
		idx.symbolsBuilt = needSymbols
		idx.files = files
		idx.dirs = dirs
		idx.byPath = newByPath
	}
	idx.mu.Unlock()
	return files, dirs, false
}
