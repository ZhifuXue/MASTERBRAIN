package workspace

import (
	"bufio"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

type UsageItem struct {
	Path    string `json:"path"`
	RelPath string `json:"relPath"`
	Line    int    `json:"line"`
	Column  int    `json:"column"`
	Preview string `json:"preview"`
	Kind    string `json:"kind"` // "definition" | "usage"
}

type RenameLinePreview struct {
	Line   int    `json:"line"`
	Before string `json:"before"`
	After  string `json:"after"`
}

type RenameFilePreview struct {
	Path    string              `json:"path"`
	RelPath string              `json:"relPath"`
	Count   int                 `json:"count"`
	Matches []RenameLinePreview `json:"matches"`
}

type RenameReport struct {
	OldName          string              `json:"oldName"`
	NewName          string              `json:"newName"`
	DryRun           bool                `json:"dryRun"`
	TotalOccurrences int                 `json:"totalOccurrences"`
	FilesAffected    int                 `json:"filesAffected"`
	Changes          []RenameFilePreview `json:"changes"`
}

type ScratchFile struct {
	Name     string    `json:"name"`
	Path     string    `json:"path"`
	Language string    `json:"language"`
	Size     int64     `json:"size"`
	ModTime  time.Time `json:"modTime"`
}

var reValidIdent = regexp.MustCompile(`^[A-Za-z_$][A-Za-z0-9_$]*$`)

// FindUsages locates whole-word symbol references across the workspace, classifying
// symbol declarations as "definition" and all other occurrences as "usage".
func (m *Manager) FindUsages(word string, maxResults int) ([]UsageItem, error) {
	word = strings.TrimSpace(word)
	root := m.Root()
	if root == "" || word == "" {
		return []UsageItem{}, nil
	}
	if maxResults <= 0 {
		maxResults = 400
	}
	re, err := regexp.Compile(`\b` + regexp.QuoteMeta(word) + `\b`)
	if err != nil {
		return nil, err
	}

	var results []UsageItem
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
		if len(results) >= maxResults {
			return filepath.SkipAll
		}
		info, err := d.Info()
		if err != nil || info.Size() > 2*1024*1024 {
			return nil
		}
		data, err := os.ReadFile(p)
		if err != nil || IsBinaryBytes(data) {
			return nil
		}
		content := string(data)
		if !strings.Contains(content, word) {
			return nil
		}

		rel := m.RelPath(p)
		defLines := map[int]bool{}
		for _, sym := range ExtractSymbolsFromContent(p, rel, content) {
			if sym.Name == word {
				defLines[sym.Line] = true
			}
		}

		sc := bufio.NewScanner(strings.NewReader(content))
		sc.Buffer(make([]byte, 64*1024), 1024*1024)
		lineNum := 0
		for sc.Scan() {
			lineNum++
			line := sc.Text()
			loc := re.FindStringIndex(line)
			if loc == nil {
				continue
			}
			kind := "usage"
			if defLines[lineNum] {
				kind = "definition"
			}
			preview := strings.TrimSpace(line)
			if len(preview) > 200 {
				preview = preview[:200] + "..."
			}
			results = append(results, UsageItem{
				Path:    p,
				RelPath: rel,
				Line:    lineNum,
				Column:  loc[0] + 1,
				Preview: preview,
				Kind:    kind,
			})
			if len(results) >= maxResults {
				return filepath.SkipAll
			}
		}
		return nil
	})

	// Sort definitions first, then by relative path & line
	sort.Slice(results, func(i, j int) bool {
		if results[i].Kind != results[j].Kind {
			return results[i].Kind == "definition"
		}
		if results[i].RelPath != results[j].RelPath {
			return results[i].RelPath < results[j].RelPath
		}
		return results[i].Line < results[j].Line
	})
	return results, nil
}

// RenameSymbol previews (dryRun=true) or applies a whole-word workspace symbol rename,
// capturing Local History snapshots before writing so every rename is safely undoable.
func (m *Manager) RenameSymbol(oldName, newName string, dryRun bool, includePaths []string) (RenameReport, error) {
	oldName = strings.TrimSpace(oldName)
	newName = strings.TrimSpace(newName)
	if oldName == "" || newName == "" {
		return RenameReport{}, fmt.Errorf("oldName and newName are required")
	}
	if !reValidIdent.MatchString(newName) {
		return RenameReport{}, fmt.Errorf("invalid identifier: %s", newName)
	}
	if oldName == newName {
		return RenameReport{OldName: oldName, NewName: newName, DryRun: dryRun, Changes: []RenameFilePreview{}}, nil
	}
	root := m.Root()
	if root == "" {
		return RenameReport{}, fmt.Errorf("no workspace opened")
	}

	re := regexp.MustCompile(`\b` + regexp.QuoteMeta(oldName) + `\b`)
	allowed := map[string]bool{}
	for _, p := range includePaths {
		if abs, err := m.ResolvePath(p); err == nil {
			allowed[abs] = true
		}
	}

	report := RenameReport{
		OldName: oldName,
		NewName: newName,
		DryRun:  dryRun,
		Changes: []RenameFilePreview{},
	}

	err := filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if DefaultIgnoredDirs[d.Name()] {
				return filepath.SkipDir
			}
			return nil
		}
		if len(allowed) > 0 && !allowed[p] {
			return nil
		}
		info, err := d.Info()
		if err != nil || info.Size() > 2*1024*1024 {
			return nil
		}
		data, err := os.ReadFile(p)
		if err != nil || IsBinaryBytes(data) {
			return nil
		}
		content := string(data)
		if !strings.Contains(content, oldName) {
			return nil
		}
		matches := re.FindAllStringIndex(content, -1)
		if len(matches) == 0 {
			return nil
		}

		lines := strings.Split(content, "\n")
		var linePreviews []RenameLinePreview
		for i, line := range lines {
			if re.MatchString(line) {
				after := re.ReplaceAllString(line, newName)
				if len(linePreviews) < 25 {
					linePreviews = append(linePreviews, RenameLinePreview{
						Line:   i + 1,
						Before: strings.TrimSpace(line),
						After:  strings.TrimSpace(after),
					})
				}
			}
		}

		if !dryRun {
			updated := re.ReplaceAllString(content, newName)
			if m.History != nil {
				_, _ = m.History.RecordSnapshot(p, data, fmt.Sprintf("Before Rename %s -> %s", oldName, newName))
			}
			if err := m.WriteFile(p, updated); err != nil {
				return err
			}
		}

		report.TotalOccurrences += len(matches)
		report.FilesAffected++
		report.Changes = append(report.Changes, RenameFilePreview{
			Path:    p,
			RelPath: m.RelPath(p),
			Count:   len(matches),
			Matches: linePreviews,
		})
		return nil
	})

	return report, err
}

// ==================== INTELLIJ SCRATCH FILES ====================

func (m *Manager) scratchesDir() string {
	dir := filepath.Join(m.configDir, "scratches")
	_ = os.MkdirAll(dir, 0755)
	return dir
}

func (m *Manager) ListScratches() ([]ScratchFile, error) {
	dir := m.scratchesDir()
	entries, err := os.ReadDir(dir)
	if err != nil {
		return []ScratchFile{}, nil
	}
	out := make([]ScratchFile, 0, len(entries))
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		full := filepath.Join(dir, e.Name())
		out = append(out, ScratchFile{
			Name:     e.Name(),
			Path:     full,
			Language: DetectLanguage(full),
			Size:     info.Size(),
			ModTime:  info.ModTime(),
		})
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].ModTime.After(out[j].ModTime)
	})
	return out, nil
}

func (m *Manager) CreateScratch(name, ext, initialContent string) (ScratchFile, error) {
	dir := m.scratchesDir()
	ext = strings.TrimPrefix(strings.TrimSpace(ext), ".")
	if ext == "" {
		ext = "sql"
	}
	name = strings.TrimSpace(name)
	if name == "" {
		// Pick next scratch_N.<ext>
		for i := 1; i < 9999; i++ {
			cand := fmt.Sprintf("scratch_%d.%s", i, ext)
			if _, err := os.Stat(filepath.Join(dir, cand)); os.IsNotExist(err) {
				name = cand
				break
			}
		}
	} else {
		name = filepath.Base(name)
		if !strings.Contains(name, ".") {
			name += "." + ext
		}
	}
	full := filepath.Join(dir, name)
	if initialContent == "" {
		switch ext {
		case "sql":
			initialContent = "-- JetLite SQL Scratch (Cmd/Ctrl+Enter to execute against active DB)\nSELECT 1 AS ok;\n"
		case "http":
			initialContent = "### JetLite HTTP Scratch\nGET https://httpbin.org/get\nAccept: application/json\n"
		case "json":
			initialContent = "{\n  \"scratch\": true\n}\n"
		case "py":
			initialContent = "# JetLite Python Scratch\nprint('Hello from JetLite Scratch!')\n"
		}
	}
	if err := os.WriteFile(full, []byte(initialContent), 0644); err != nil {
		return ScratchFile{}, err
	}
	info, _ := os.Stat(full)
	return ScratchFile{
		Name:     name,
		Path:     full,
		Language: DetectLanguage(full),
		Size:     info.Size(),
		ModTime:  info.ModTime(),
	}, nil
}

func (m *Manager) DeleteScratch(path string) error {
	dir := filepath.Clean(m.scratchesDir())
	abs := filepath.Clean(path)
	if !strings.HasPrefix(abs, dir+string(os.PathSeparator)) {
		return fmt.Errorf("path is not a scratch file")
	}
	return os.Remove(abs)
}
