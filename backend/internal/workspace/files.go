package workspace

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

var DefaultIgnoredDirs = map[string]bool{
	".git":          true,
	"node_modules":  true,
	".venv":         true,
	"venv":          true,
	"__pycache__":   true,
	".pytest_cache": true,
	".mypy_cache":   true,
	".ruff_cache":   true,
	"target":        true,
	"build":         true,
	"dist":          true,
	"out":           true,
	".gradle":       true,
	".next":         true,
	".nuxt":         true,
	".cache":        true,
}

type FileNode struct {
	Name        string      `json:"name"`
	DisplayName string      `json:"displayName,omitempty"`
	Path        string      `json:"path"`
	RelPath     string      `json:"relPath"`
	IsDir       bool        `json:"isDir"`
	Compacted   bool        `json:"compacted,omitempty"`
	Role        string      `json:"role,omitempty"`  // "module", "sources", "resources", "test-sources", "test-resources", "package", "excluded"
	Badge       string      `json:"badge,omitempty"` // e.g. "Maven", "Spring Boot", "Gradle"
	Size        int64       `json:"size"`
	ModTime     time.Time   `json:"modTime"`
	Extension   string      `json:"extension,omitempty"`
	HasChildren bool        `json:"hasChildren"`
	Children    []*FileNode `json:"children,omitempty"`
}

type FileContent struct {
	Path      string    `json:"path"`
	RelPath   string    `json:"relPath"`
	Name      string    `json:"name"`
	Content   string    `json:"content"`
	Encoding  string    `json:"encoding"`
	IsBinary  bool      `json:"isBinary"`
	Size      int64     `json:"size"`
	LineCount int       `json:"lineCount"`
	EOL       string    `json:"eol"`
	ModTime   time.Time `json:"modTime"`
	Language  string    `json:"language"`
}

type Bookmark struct {
	ID      string `json:"id"`
	Path    string `json:"path"`
	Line    int    `json:"line"`
	Label   string `json:"label"`
	Created int64  `json:"created"`
}

type KeybindingRule struct {
	Source  string `json:"source"`  // "jetbrains", "vscode", "eclipse", "user"
	Key     string `json:"key"`     // e.g. "ctrl+shift+p" or "meta shift R"
	Command string `json:"command"` // IDE action/command ID
	When    string `json:"when,omitempty"`
}

type ImportedSDK struct {
	Name    string `json:"name"`
	Kind    string `json:"kind"` // "jdk", "python", "maven", "gradle", "node"
	Path    string `json:"path"`
	Version string `json:"version,omitempty"`
	Source  string `json:"source"`
}

type SessionTabSnapshot struct {
	ID           string `json:"id"`
	Kind         string `json:"kind"` // "file" | "database" | "compare" | "webpreview"
	Title        string `json:"title"`
	Path         string `json:"path,omitempty"`
	RelPath      string `json:"relPath,omitempty"`
	Language     string `json:"language,omitempty"`
	PreviewMode  string `json:"previewMode,omitempty"`
	PreviewURL   string `json:"previewUrl,omitempty"`
	Dirty        bool   `json:"dirty,omitempty"`
	DraftContent string `json:"draftContent,omitempty"`
	CursorLine   int    `json:"cursorLine,omitempty"`
	CursorCol    int    `json:"cursorCol,omitempty"`
}

type SessionSnapshot struct {
	ActiveWorkspace string               `json:"activeWorkspace,omitempty"`
	OpenTabs        []SessionTabSnapshot `json:"openTabs,omitempty"`
	ActiveTabID     string               `json:"activeTabId,omitempty"`
	SplitTabID      string               `json:"splitTabId,omitempty"`
	LeftTool        string               `json:"leftTool,omitempty"`
	RightTool       string               `json:"rightTool,omitempty"`
	LeftWidth       int                  `json:"leftWidth,omitempty"`
	RightWidth      int                  `json:"rightWidth,omitempty"`
	UpdatedAt       int64                `json:"updatedAt,omitempty"`
}

type AppState struct {
	RecentWorkspaces    []string          `json:"recentWorkspaces"`
	LastActiveWorkspace string            `json:"lastActiveWorkspace,omitempty"`
	Session             *SessionSnapshot  `json:"session,omitempty"`
	Bookmarks           []Bookmark        `json:"bookmarks"`
	ActiveTheme         string            `json:"activeTheme"`
	Keymap              string            `json:"keymap"`
	FontSize            int               `json:"fontSize"`
	FontFamily          string            `json:"fontFamily,omitempty"`
	LineHeight          float64           `json:"lineHeight,omitempty"`
	TabSize             int               `json:"tabSize"`
	InsertSpaces        *bool             `json:"insertSpaces,omitempty"`
	WordWrap            string            `json:"wordWrap,omitempty"`     // "off", "on", "bounded"
	Minimap             *bool             `json:"minimap,omitempty"`
	FormatOnSave        bool              `json:"formatOnSave,omitempty"`
	AutoSave            string            `json:"autoSave,omitempty"`     // "off", "afterDelay", "onFocusChange"
	TrimTrailingWS      bool              `json:"trimTrailingWhitespace,omitempty"`
	Encoding            string            `json:"encoding,omitempty"`     // "UTF-8", etc.
	DefaultEOL          string            `json:"defaultEol,omitempty"`   // "LF", "CRLF"
	TerminalShell       string            `json:"terminalShell,omitempty"`
	PythonInterpreter   string            `json:"pythonInterpreter,omitempty"`
	JavaHome            string            `json:"javaHome,omitempty"`
	MavenHome           string            `json:"mavenHome,omitempty"`
	MavenSettingsPath   string            `json:"mavenSettingsPath,omitempty"`
	MavenLocalRepo      string            `json:"mavenLocalRepo,omitempty"`
	MavenVMOptions      string            `json:"mavenVmOptions,omitempty"`
	MavenOffline        bool              `json:"mavenOffline,omitempty"`
	MavenActiveProfiles []string          `json:"mavenActiveProfiles,omitempty"`
	GradleHome          string            `json:"gradleHome,omitempty"`
	GradleUserHome      string            `json:"gradleUserHome,omitempty"`
	GitPath             string            `json:"gitPath,omitempty"`
	DefaultCloneDir     string            `json:"defaultCloneDir,omitempty"`
	HTTPProxy           string            `json:"httpProxy,omitempty"`
	ExcludedGlobs         []string                     `json:"excludedGlobs,omitempty"`
	CustomKeybindings     []KeybindingRule             `json:"customKeybindings,omitempty"`
	ImportedSDKs          []ImportedSDK                `json:"importedSdks,omitempty"`
	FileAssociations      map[string]string            `json:"fileAssociations,omitempty"`
	DirectoryMarks        map[string]map[string]string `json:"directoryMarks,omitempty"` // workspaceRoot -> relPath -> role
	LastMigratedFrom      string                       `json:"lastMigratedFrom,omitempty"`
	FontLigatures         *bool                        `json:"fontLigatures,omitempty"`
	StickyScroll          *bool                        `json:"stickyScroll,omitempty"`
	BracketColorization   *bool                        `json:"bracketColorization,omitempty"`
	ShowLineNumbers       *bool                        `json:"showLineNumbers,omitempty"`
	OptimizeImportsOnSave bool                         `json:"optimizeImportsOnSave,omitempty"`
	ReopenLastProject     *bool                        `json:"reopenLastProject,omitempty"`
	AutoCheckUpdates      *bool                        `json:"autoCheckUpdates,omitempty"`
	DefaultCommitStyle    string                       `json:"defaultCommitStyle,omitempty"` // "jd-devhelper" | "joycode" | "zh-short" | "conventional"
	CommitReformat        bool                         `json:"commitReformat,omitempty"`
	CommitOptimizeImports bool                         `json:"commitOptimizeImports,omitempty"`
	DefaultTestRunner     string                       `json:"defaultTestRunner,omitempty"` // "auto" | "pytest" | "unittest"
	NodePath              string                       `json:"nodePath,omitempty"`
	PackageManager        string                       `json:"packageManager,omitempty"` // "auto" | "npm" | "pnpm" | "yarn" | "bun"
	SQLDefaultLimit       int                          `json:"sqlDefaultLimit,omitempty"`
	MarkdownDefaultView   string                       `json:"markdownDefaultView,omitempty"` // "split" | "editor" | "preview"
	CompactUI             bool                         `json:"compactUi,omitempty"`
	SemanticHighlighting  *bool                        `json:"semanticHighlighting,omitempty"`
	SemanticVarColors     bool                         `json:"semanticVarColors,omitempty"`
	RoleHighlightEnabled  *bool                        `json:"roleHighlightEnabled,omitempty"`
	RoleHighlightStyle    string                       `json:"roleHighlightStyle,omitempty"` // "gutter" | "tint" | "both"
	ScopeFileColors       *bool                        `json:"scopeFileColors,omitempty"`
	CustomRoleColors      []RoleColorRule              `json:"customRoleColors,omitempty"`
}

type RoleColorRule struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Color    string   `json:"color"`
	Keywords []string `json:"keywords"`
	Enabled  bool     `json:"enabled"`
}

type Manager struct {
	mu                  sync.RWMutex
	root                string
	configDir           string
	state               AppState
	defaultFileEncoding string
	fileEncodings       map[string]string // slash-relPath -> charset from .idea/encodings.xml or detected on read
	imlRoles            map[string]string // slash-relPath -> role from .idea/modules.xml + *.iml
	History             *HistoryManager
	searchIdx           *workspaceSearchIndex
}

func filterExistingDirs(paths []string) []string {
	seen := make(map[string]bool, len(paths))
	out := make([]string, 0, len(paths))
	for _, raw := range paths {
		p := strings.TrimSpace(raw)
		if p == "" {
			continue
		}
		clean := filepath.Clean(p)
		if seen[clean] {
			continue
		}
		if st, err := os.Stat(clean); err == nil && st.IsDir() {
			seen[clean] = true
			out = append(out, clean)
		}
	}
	return out
}

func NewManager(initialRoot string) *Manager {
	home, _ := os.UserHomeDir()
	cfgDir := filepath.Join(home, ".jetlite")
	if envCfg := strings.TrimSpace(os.Getenv("MASTERBRAIN_CONFIG_DIR")); envCfg != "" {
		if absCfg, err := filepath.Abs(envCfg); err == nil {
			cfgDir = absCfg
		} else {
			cfgDir = envCfg
		}
	}
	_ = os.MkdirAll(cfgDir, 0755)
	_ = os.MkdirAll(filepath.Join(cfgDir, "plugins"), 0755)
	_ = os.MkdirAll(filepath.Join(cfgDir, "themes"), 0755)

	insSpaces := true
	showMini := false
	m := &Manager{
		configDir: cfgDir,
		History:   NewHistoryManager(cfgDir),
		state: AppState{
			ActiveTheme:  "darcula",
			Keymap:       "intellij-mac",
			FontSize:     13,
			TabSize:      4,
			InsertSpaces: &insSpaces,
			WordWrap:     "off",
			Minimap:      &showMini,
			Encoding:     "UTF-8",
			DefaultEOL:   "LF",
		},
	}
	m.loadState()
	if initialRoot != "" {
		if abs, err := filepath.Abs(initialRoot); err == nil {
			if st, err := os.Stat(abs); err == nil && st.IsDir() {
				_ = m.SetRoot(abs)
			}
		}
	} else if os.Getenv("MASTERBRAIN_E2E_CLEAN_BOOT") != "1" && strings.TrimSpace(m.state.LastActiveWorkspace) != "" {
		if st, err := os.Stat(m.state.LastActiveWorkspace); err == nil && st.IsDir() {
			m.root = m.state.LastActiveWorkspace
		}
	}
	return m
}

func (m *Manager) ConfigDir() string {
	return m.configDir
}

func (m *Manager) Root() string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.root
}

func (m *Manager) SetRoot(dir string) error {
	abs, err := filepath.Abs(dir)
	if err != nil {
		return err
	}
	st, err := os.Stat(abs)
	if err != nil {
		return err
	}
	if !st.IsDir() {
		return errors.New("path is not a directory")
	}
	m.mu.Lock()
	m.root = abs
	m.state.LastActiveWorkspace = abs
	// Move to front of recent workspaces and prune any deleted paths
	filtered := []string{abs}
	for _, r := range filterExistingDirs(m.state.RecentWorkspaces) {
		if r != abs {
			filtered = append(filtered, r)
		}
		if len(filtered) >= 15 {
			break
		}
	}
	m.state.RecentWorkspaces = filtered
	m.mu.Unlock()
	m.ResetSearchIndex()
	m.saveState()
	return nil
}

func (m *Manager) RemoveRecentWorkspace(target string) AppState {
	cleanTarget := filepath.Clean(strings.TrimSpace(target))
	m.mu.Lock()
	next := make([]string, 0, len(m.state.RecentWorkspaces))
	for _, r := range filterExistingDirs(m.state.RecentWorkspaces) {
		if r != cleanTarget && r != target {
			next = append(next, r)
		}
	}
	m.state.RecentWorkspaces = next
	cp := m.state
	m.mu.Unlock()
	m.saveState()
	return cp
}

func (m *Manager) ClearRecentWorkspaces() AppState {
	m.mu.Lock()
	if m.root != "" {
		m.state.RecentWorkspaces = []string{m.root}
	} else {
		m.state.RecentWorkspaces = []string{}
	}
	cp := m.state
	m.mu.Unlock()
	m.saveState()
	return cp
}

func (m *Manager) CloseRoot() {
	m.mu.Lock()
	m.root = ""
	m.state.LastActiveWorkspace = ""
	if m.state.Session != nil {
		m.state.Session.ActiveWorkspace = ""
		m.state.Session.OpenTabs = nil
		m.state.Session.ActiveTabID = ""
		m.state.Session.SplitTabID = ""
	}
	m.state.RecentWorkspaces = filterExistingDirs(m.state.RecentWorkspaces)
	m.mu.Unlock()
	m.ResetSearchIndex()
	m.saveState()
}

func (m *Manager) SaveSession(snap SessionSnapshot) SessionSnapshot {
	snap.UpdatedAt = time.Now().UTC().Unix()
	m.mu.Lock()
	if snap.ActiveWorkspace == "" && m.root != "" {
		snap.ActiveWorkspace = m.root
	}
	cp := snap
	m.state.Session = &cp
	if snap.ActiveWorkspace != "" {
		m.state.LastActiveWorkspace = snap.ActiveWorkspace
	}
	m.mu.Unlock()
	m.saveState()
	return snap
}

func (m *Manager) FlushState() {
	m.saveState()
}

func (m *Manager) State() AppState {
	m.mu.RLock()
	cp := m.state
	m.mu.RUnlock()
	cp.RecentWorkspaces = filterExistingDirs(cp.RecentWorkspaces)
	return cp
}

func (m *Manager) UpdateState(fn func(s *AppState)) AppState {
	m.mu.Lock()
	fn(&m.state)
	m.state.RecentWorkspaces = filterExistingDirs(m.state.RecentWorkspaces)
	cp := m.state
	m.mu.Unlock()
	m.saveState()
	return cp
}

// ResetSettingsDefaults restores JetBrains-aligned IDE preferences while preserving recent projects, session & bookmarks.
func (m *Manager) ResetSettingsDefaults() AppState {
	insSpaces := true
	showMini := false
	ligatures := true
	sticky := true
	brackets := true
	lineNums := true
	reopen := true
	autoUpd := true
	return m.UpdateState(func(cur *AppState) {
		recent := cur.RecentWorkspaces
		lastWS := cur.LastActiveWorkspace
		sess := cur.Session
		bms := cur.Bookmarks
		sdks := cur.ImportedSDKs
		marks := cur.DirectoryMarks
		*cur = AppState{
			RecentWorkspaces:    recent,
			LastActiveWorkspace: lastWS,
			Session:             sess,
			Bookmarks:           bms,
			ImportedSDKs:        sdks,
			DirectoryMarks:      marks,
			ActiveTheme:         "darcula",
			Keymap:              "intellij-mac",
			FontSize:            13,
			FontFamily:          "JetBrains Mono",
			LineHeight:          1.5,
			TabSize:             4,
			InsertSpaces:        &insSpaces,
			WordWrap:            "off",
			Minimap:             &showMini,
			Encoding:            "UTF-8",
			DefaultEOL:          "LF",
			FontLigatures:       &ligatures,
			StickyScroll:        &sticky,
			BracketColorization: &brackets,
			ShowLineNumbers:     &lineNums,
			ReopenLastProject:   &reopen,
			AutoCheckUpdates:    &autoUpd,
			DefaultCommitStyle:  "jd-devhelper",
			DefaultTestRunner:   "auto",
			PackageManager:      "auto",
			SQLDefaultLimit:     500,
			MarkdownDefaultView: "split",
		}
	})
}

func (m *Manager) loadState() {
	primary := filepath.Join(m.configDir, "state.json")
	backup := filepath.Join(m.configDir, "state.json.bak")
	data, err := os.ReadFile(primary)
	if err != nil || json.Unmarshal(data, &m.state) != nil {
		if bakData, berr := os.ReadFile(backup); berr == nil {
			_ = json.Unmarshal(bakData, &m.state)
		}
	}
	if m.state.ActiveTheme == "" {
		m.state.ActiveTheme = "darcula"
	}
	if m.state.FontSize == 0 {
		m.state.FontSize = 13
	}
	if m.state.TabSize == 0 {
		m.state.TabSize = 4
	}
	pruned := filterExistingDirs(m.state.RecentWorkspaces)
	dirty := len(pruned) != len(m.state.RecentWorkspaces)
	m.state.RecentWorkspaces = pruned
	if m.state.LastActiveWorkspace != "" {
		if st, err := os.Stat(m.state.LastActiveWorkspace); err != nil || !st.IsDir() {
			m.state.LastActiveWorkspace = ""
			dirty = true
		}
	}
	if dirty {
		m.saveState()
	}
}

func (m *Manager) saveState() {
	m.mu.RLock()
	data, err := json.MarshalIndent(m.state, "", "  ")
	m.mu.RUnlock()
	if err != nil {
		return
	}
	primary := filepath.Join(m.configDir, "state.json")
	tmp := filepath.Join(m.configDir, "state.json.tmp")
	backup := filepath.Join(m.configDir, "state.json.bak")
	if err := os.WriteFile(tmp, data, 0644); err != nil {
		return
	}
	if prev, perr := os.ReadFile(primary); perr == nil && len(prev) > 2 {
		_ = os.WriteFile(backup, prev, 0644)
	}
	if err := os.Rename(tmp, primary); err != nil {
		_ = os.Remove(tmp)
		// Windows Defender / concurrent reader lock fallback so settings & session always persist
		_ = os.WriteFile(primary, data, 0644)
	}
}

func DefaultProjectsDir() string {
	home, err := os.UserHomeDir()
	if err != nil || strings.TrimSpace(home) == "" {
		return filepath.Join(os.TempDir(), "JetLiteProjects")
	}
	return filepath.Join(home, "JetLiteProjects")
}

func (m *Manager) ResolvePath(p string) (string, error) {
	p = strings.TrimSpace(p)
	if p == "" {
		r := m.Root()
		if r == "" {
			return "", errors.New("no workspace opened")
		}
		return r, nil
	}
	norm := filepath.FromSlash(p)
	if filepath.IsAbs(norm) {
		return filepath.Clean(norm), nil
	}
	r := m.Root()
	if r == "" {
		return filepath.Abs(norm)
	}
	return filepath.Clean(filepath.Join(r, norm)), nil
}

func (m *Manager) RelPath(absPath string) string {
	r := m.Root()
	if r == "" {
		return absPath
	}
	rel, err := filepath.Rel(r, absPath)
	if err != nil || strings.HasPrefix(rel, "..") {
		return absPath
	}
	return filepath.ToSlash(rel)
}

func (m *Manager) ListDir(dir string, showHidden bool, depth int) ([]*FileNode, error) {
	return m.ListDirCompact(dir, showHidden, depth, false)
}

func isVisibleTreeEntry(name string, showHidden bool) bool {
	if showHidden || !strings.HasPrefix(name, ".") {
		return true
	}
	return name == ".idea" || name == ".run" || name == ".vscode" ||
		name == ".project" || name == ".classpath" || name == ".settings" ||
		name == ".env" || name == ".gitignore" || name == ".editorconfig" || name == ".github"
}

func isInsidePackageSourceRoot(absPath string) bool {
	slash := strings.ToLower(filepath.ToSlash(absPath))
	for _, marker := range []string{
		"/src/main/java/", "/src/test/java/",
		"/src/main/kotlin/", "/src/test/kotlin/",
		"/src/main/scala/", "/src/test/scala/",
		"/src/main/groovy/", "/src/test/groovy/",
		"/src/java/", "/src/kotlin/",
	} {
		if strings.Contains(slash, marker) {
			return true
		}
	}
	return false
}

func isInsideCustomSourceRoot(relPath string, marks map[string]string) bool {
	if len(marks) == 0 || relPath == "" {
		return false
	}
	norm := strings.Trim(filepath.ToSlash(relPath), "/")
	for markRel, role := range marks {
		if role != "sources" && role != "test-sources" {
			continue
		}
		m := strings.Trim(filepath.ToSlash(markRel), "/")
		if m != "" && strings.HasPrefix(norm, m+"/") {
			return true
		}
	}
	return false
}

func dirHasVisibleChildren(absDir string, showHidden bool) bool {
	entries, err := os.ReadDir(absDir)
	if err != nil {
		return false
	}
	for _, e := range entries {
		if isVisibleTreeEntry(e.Name(), showHidden) {
			return true
		}
	}
	return false
}

func (m *Manager) SetIdeaProjectOverlays(defaultEnc string, fileEncs map[string]string, imlRoles map[string]string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.defaultFileEncoding = NormalizeCharset(defaultEnc)
	m.fileEncodings = map[string]string{}
	for k, v := range fileEncs {
		nk := strings.Trim(filepath.ToSlash(k), "/")
		if nk != "" && v != "" {
			m.fileEncodings[nk] = NormalizeCharset(v)
		}
	}
	m.imlRoles = map[string]string{}
	for k, v := range imlRoles {
		nk := strings.Trim(filepath.ToSlash(k), "/")
		if nk != "" && v != "" {
			m.imlRoles[nk] = v
		}
	}
}

func (m *Manager) IsExcludedDir(absPath, baseName string) bool {
	if DefaultIgnoredDirs[baseName] {
		return true
	}
	rel := strings.Trim(filepath.ToSlash(m.RelPath(absPath)), "/")
	if rel == "" || rel == "." {
		return false
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.state.DirectoryMarks != nil && m.root != "" {
		if role, ok := m.state.DirectoryMarks[m.root][rel]; ok {
			if role == "excluded" {
				return true
			}
			if role == "sources" || role == "test-sources" || role == "resources" || role == "unmarked" {
				return false
			}
		}
	}
	if m.imlRoles != nil && m.imlRoles[rel] == "excluded" {
		return true
	}
	for _, g := range m.state.ExcludedGlobs {
		gt := strings.Trim(strings.TrimSpace(g), "/")
		if gt == "" {
			continue
		}
		if matched, _ := filepath.Match(gt, baseName); matched {
			return true
		}
		if gt == rel {
			return true
		}
	}
	return false
}

func (m *Manager) directoryMarksForRoot() map[string]string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.root == "" {
		return nil
	}
	var src map[string]string
	if m.state.DirectoryMarks != nil {
		src = m.state.DirectoryMarks[m.root]
	}
	if len(src) == 0 && len(m.imlRoles) == 0 {
		return nil
	}
	cp := make(map[string]string, len(src)+len(m.imlRoles))
	for k, v := range m.imlRoles {
		cp[strings.Trim(filepath.ToSlash(k), "/")] = v
	}
	// Explicit user marks take precedence over .iml roles
	for k, v := range src {
		cp[strings.Trim(filepath.ToSlash(k), "/")] = v
	}
	return cp
}

func (m *Manager) SetDirectoryMark(relPath, role string) AppState {
	normRel := strings.Trim(filepath.ToSlash(strings.TrimSpace(relPath)), "/")
	normRole := strings.TrimSpace(strings.ToLower(role))
	st := m.UpdateState(func(cur *AppState) {
		root := m.root
		if root == "" || normRel == "" {
			return
		}
		if cur.DirectoryMarks == nil {
			cur.DirectoryMarks = map[string]map[string]string{}
		}
		if cur.DirectoryMarks[root] == nil {
			cur.DirectoryMarks[root] = map[string]string{}
		}
		if normRole == "reset" || normRole == "default" {
			delete(cur.DirectoryMarks[root], normRel)
		} else if normRole == "" || normRole == "unmark" || normRole == "unmarked" {
			cur.DirectoryMarks[root][normRel] = "unmarked"
		} else {
			cur.DirectoryMarks[root][normRel] = normRole
		}
	})
	m.InvalidateSearchIndex()
	return st
}

func inferQuickDirRole(absPath, name string) string {
	slash := strings.ToLower(filepath.ToSlash(absPath))
	switch {
	case strings.HasSuffix(slash, "/src/main/java") || strings.HasSuffix(slash, "/src/main/kotlin") || strings.HasSuffix(slash, "/src/main/scala") || strings.HasSuffix(slash, "/src/main/groovy") || strings.HasSuffix(slash, "/src/java") || strings.HasSuffix(slash, "/src/kotlin"):
		return "sources"
	case strings.HasSuffix(slash, "/src/main/resources"):
		return "resources"
	case strings.HasSuffix(slash, "/src/test/java") || strings.HasSuffix(slash, "/src/test/kotlin") || strings.HasSuffix(slash, "/src/test/scala"):
		return "test-sources"
	case strings.HasSuffix(slash, "/src/test/resources"):
		return "test-resources"
	case name == "target" || name == "build" || name == "out" || name == "node_modules" || name == ".venv" || name == "venv" || name == "__pycache__":
		return "excluded"
	}
	if _, err := os.Stat(filepath.Join(absPath, "pom.xml")); err == nil {
		return "module"
	}
	if _, err := os.Stat(filepath.Join(absPath, "build.gradle")); err == nil {
		return "module"
	}
	if _, err := os.Stat(filepath.Join(absPath, "build.gradle.kts")); err == nil {
		return "module"
	}
	if _, err := os.Stat(filepath.Join(absPath, "go.mod")); err == nil {
		return "module"
	}
	return ""
}

func (m *Manager) ListDirCompact(dir string, showHidden bool, depth int, compact bool) ([]*FileNode, error) {
	abs, err := m.ResolvePath(dir)
	if err != nil {
		return nil, err
	}
	if depth <= 0 {
		depth = 1
	}
	marks := m.directoryMarksForRoot()
	return m.readDirRecursive(abs, showHidden, depth, compact, marks)
}

func (m *Manager) readDirRecursive(abs string, showHidden bool, depth int, compact bool, marks map[string]string) ([]*FileNode, error) {
	entries, err := os.ReadDir(abs)
	if err != nil {
		return nil, err
	}
	nodes := make([]*FileNode, 0, len(entries))
	for _, entry := range entries {
		name := entry.Name()
		if !isVisibleTreeEntry(name, showHidden) {
			continue
		}
		full := filepath.Join(abs, name)
		info, err := entry.Info()
		if err != nil {
			continue
		}
		node := &FileNode{
			Name:    name,
			Path:    full,
			RelPath: m.RelPath(full),
			IsDir:   entry.IsDir(),
			Size:    info.Size(),
			ModTime: info.ModTime(),
		}
		if !node.IsDir {
			node.Extension = strings.ToLower(strings.TrimPrefix(filepath.Ext(name), "."))
		} else {
			normRel := strings.Trim(filepath.ToSlash(node.RelPath), "/")
			inPkgRoot := isInsidePackageSourceRoot(full) || isInsideCustomSourceRoot(normRel, marks)
			if inPkgRoot {
				node.Role = "package"
			} else {
				node.Role = inferQuickDirRole(full, name)
			}
			if override, ok := marks[normRel]; ok {
				if override == "unmarked" || override == "" {
					node.Role = ""
				} else {
					node.Role = override
				}
			}

			checkedChildren := false

			// IntelliJ Compact Middle Packages: collapse single-child package chains (com.jd.intl.core.track.infra)
			// ignoring macOS .DS_Store and hidden dotfiles when !showHidden!
			if compact && inPkgRoot && !DefaultIgnoredDirs[name] && node.Role != "excluded" {
				segments := []string{name}
				curPath := full
				for step := 0; step < 24; step++ {
					subEntries, sErr := os.ReadDir(curPath)
					if sErr != nil {
						break
					}
					var visible []os.DirEntry
					for _, se := range subEntries {
						if isVisibleTreeEntry(se.Name(), showHidden) {
							visible = append(visible, se)
						}
					}
					if len(visible) == 1 && visible[0].IsDir() && !DefaultIgnoredDirs[visible[0].Name()] {
						nextName := visible[0].Name()
						segments = append(segments, nextName)
						curPath = filepath.Join(curPath, nextName)
					} else {
						node.HasChildren = len(visible) > 0
						checkedChildren = true
						break
					}
				}
				if len(segments) > 1 {
					node.Name = segments[len(segments)-1]
					node.DisplayName = strings.Join(segments, ".")
					node.Path = curPath
					node.RelPath = m.RelPath(curPath)
					node.Compacted = true
					node.Role = "package"
					full = curPath
				}
			}

			if depth > 1 && !DefaultIgnoredDirs[name] && node.Role != "excluded" {
				children, err := m.readDirRecursive(full, showHidden, depth-1, compact, marks)
				if err == nil {
					node.Children = children
					node.HasChildren = len(children) > 0
					checkedChildren = true
				}
			}

			// Accurate empty-folder detection even at depth==1 (eliminates fake '>' chevrons on empty packages like 'cache')
			if !checkedChildren {
				if DefaultIgnoredDirs[name] || node.Role == "excluded" {
					node.HasChildren = true
				} else {
					node.HasChildren = dirHasVisibleChildren(full, showHidden)
				}
			}
		}
		nodes = append(nodes, node)
	}
	sort.Slice(nodes, func(i, j int) bool {
		if nodes[i].IsDir != nodes[j].IsDir {
			return nodes[i].IsDir
		}
		li := nodes[i].DisplayName
		if li == "" {
			li = nodes[i].Name
		}
		lj := nodes[j].DisplayName
		if lj == "" {
			lj = nodes[j].Name
		}
		return strings.ToLower(li) < strings.ToLower(lj)
	})
	return nodes, nil
}

func IsBinaryBytes(data []byte) bool {
	sample := data
	if len(sample) > 8192 {
		sample = sample[:8192]
	}
	if bytes.IndexByte(sample, 0) >= 0 {
		return true
	}
	return false
}

func DetectLanguage(path string) string {
	base := strings.ToLower(filepath.Base(path))
	switch base {
	case "dockerfile":
		return "dockerfile"
	case "makefile":
		return "makefile"
	case "pom.xml":
		return "xml"
	case "cmakelists.txt":
		return "cmake"
	}
	ext := strings.ToLower(strings.TrimPrefix(filepath.Ext(path), "."))
	switch ext {
	case "java":
		return "java"
	case "kt", "kts":
		return "kotlin"
	case "py", "pyi", "pyw":
		return "python"
	case "ts", "tsx", "mts", "cts":
		return "typescript"
	case "js", "jsx", "mjs", "cjs":
		return "javascript"
	case "go":
		return "go"
	case "rs":
		return "rust"
	case "c", "h":
		return "c"
	case "cpp", "cc", "cxx", "hpp", "hh", "hxx":
		return "cpp"
	case "cs":
		return "csharp"
	case "scala", "sc":
		return "scala"
	case "sql":
		return "sql"
	case "xml", "iml", "icls", "svg", "xsd", "wsdl", "launch", "project", "classpath":
		return "xml"
	case "html", "htm", "vue", "svelte":
		return "html"
	case "css":
		return "css"
	case "scss":
		return "scss"
	case "less":
		return "less"
	case "json", "jsonc", "code-workspace", "code-snippets":
		return "json"
	case "yaml", "yml":
		return "yaml"
	case "toml", "ini", "cfg", "conf", "properties", "editorconfig", "prefs", "epf":
		return "ini"
	case "md", "markdown":
		return "markdown"
	case "sh", "bash", "zsh", "command":
		return "shell"
	case "ps1":
		return "powershell"
	case "bat", "cmd":
		return "bat"
	case "gradle", "groovy":
		return "groovy"
	case "http", "rest":
		return "http"
	case "rb":
		return "ruby"
	case "php":
		return "php"
	case "swift":
		return "swift"
	case "proto":
		return "protobuf"
	case "graphql", "gql":
		return "graphql"
	default:
		return "plaintext"
	}
}

func (m *Manager) ReadFile(path string) (*FileContent, error) {
	abs, err := m.ResolvePath(path)
	if err != nil {
		return nil, err
	}
	info, err := os.Stat(abs)
	if err != nil {
		return nil, err
	}
	if info.IsDir() {
		return nil, errors.New("cannot read directory as file")
	}
	const maxTextSize = 20 * 1024 * 1024 // 20MB safety cap for text editor
	if info.Size() > maxTextSize {
		return &FileContent{
			Path:     abs,
			RelPath:  m.RelPath(abs),
			Name:     filepath.Base(abs),
			IsBinary: true,
			Size:     info.Size(),
			ModTime:  info.ModTime(),
			Language: DetectLanguage(abs),
		}, nil
	}
	data, err := os.ReadFile(abs)
	if err != nil {
		return nil, err
	}
	return m.decodeFileBytes(abs, info, data, "")
}

func (m *Manager) ReadFileWithEncoding(path string, overrideCharset string) (*FileContent, error) {
	abs, err := m.ResolvePath(path)
	if err != nil {
		return nil, err
	}
	info, err := os.Stat(abs)
	if err != nil {
		return nil, err
	}
	if info.IsDir() {
		return nil, errors.New("cannot read directory as file")
	}
	data, err := os.ReadFile(abs)
	if err != nil {
		return nil, err
	}
	return m.decodeFileBytes(abs, info, data, overrideCharset)
}

func (m *Manager) preferredCharsetForRel(rel string) string {
	norm := strings.Trim(filepath.ToSlash(rel), "/")
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.fileEncodings != nil {
		if cs, ok := m.fileEncodings[norm]; ok && cs != "" {
			return cs
		}
	}
	if strings.HasSuffix(strings.ToLower(norm), ".properties") && m.defaultFileEncoding != "" {
		return m.defaultFileEncoding
	}
	if m.defaultFileEncoding != "" {
		return m.defaultFileEncoding
	}
	if m.state.Encoding != "" {
		return m.state.Encoding
	}
	return "UTF-8"
}

func (m *Manager) decodeFileBytes(abs string, info os.FileInfo, data []byte, overrideCharset string) (*FileContent, error) {
	rel := m.RelPath(abs)
	pref := strings.TrimSpace(overrideCharset)
	if pref == "" {
		pref = m.preferredCharsetForRel(rel)
	}
	str, detectedCS, isBin := DecodeTextBytes(data, pref)
	if isBin {
		return &FileContent{
			Path:     abs,
			RelPath:  rel,
			Name:     filepath.Base(abs),
			IsBinary: true,
			Size:     info.Size(),
			ModTime:  info.ModTime(),
			Language: DetectLanguage(abs),
		}, nil
	}
	normRel := strings.Trim(filepath.ToSlash(rel), "/")
	if normRel != "" && detectedCS != "" {
		m.mu.Lock()
		if m.fileEncodings == nil {
			m.fileEncodings = map[string]string{}
		}
		m.fileEncodings[normRel] = detectedCS
		m.mu.Unlock()
	}
	eol := "LF"
	if strings.Contains(str, "\r\n") {
		eol = "CRLF"
	}
	lineCount := strings.Count(str, "\n") + 1
	return &FileContent{
		Path:      abs,
		RelPath:   rel,
		Name:      filepath.Base(abs),
		Content:   str,
		Encoding:  detectedCS,
		IsBinary:  false,
		Size:      info.Size(),
		LineCount: lineCount,
		EOL:       eol,
		ModTime:   info.ModTime(),
		Language:  DetectLanguage(abs),
	}, nil
}

func (m *Manager) WriteFile(path string, content string) error {
	return m.WriteFileWithEncoding(path, content, "")
}

func (m *Manager) WriteFileWithEncoding(path string, content string, overrideCharset string) error {
	abs, err := m.ResolvePath(path)
	if err != nil {
		return err
	}
	rel := m.RelPath(abs)
	normRel := strings.Trim(filepath.ToSlash(rel), "/")
	targetCS := strings.TrimSpace(overrideCharset)
	if targetCS != "" {
		targetCS = NormalizeCharset(targetCS)
		if normRel != "" {
			m.mu.Lock()
			if m.fileEncodings == nil {
				m.fileEncodings = map[string]string{}
			}
			m.fileEncodings[normRel] = targetCS
			m.mu.Unlock()
		}
	} else {
		targetCS = m.preferredCharsetForRel(rel)
	}

	rawBytes, encErr := EncodeTextString(content, targetCS)
	if encErr != nil {
		rawBytes = []byte(content)
	}

	// Resolve symlinks if target already exists so saving a symlinked file doesn't replace the symlink with a plain file,
	// and preserve existing file mode (e.g., 0755 executable shell/mvnw/gradlew scripts!).
	writeTarget := abs
	perm := os.FileMode(0644)
	if lstat, lErr := os.Lstat(abs); lErr == nil {
		if lstat.Mode()&os.ModeSymlink != 0 {
			if realPath, rErr := filepath.EvalSymlinks(abs); rErr == nil {
				writeTarget = realPath
			}
		}
		if st, sErr := os.Stat(writeTarget); sErr == nil {
			perm = st.Mode().Perm()
			if perm == 0 {
				perm = 0644
			}
		}
	}

	if err := os.MkdirAll(filepath.Dir(writeTarget), 0755); err != nil {
		return err
	}
	// Preserve pre-edit state in Local History if file already existed and has no snapshot yet
	if m.History != nil {
		if prev, err := os.ReadFile(writeTarget); err == nil && len(m.History.List(abs)) == 0 {
			_, _ = m.History.RecordSnapshot(abs, prev, "Before edit")
		}
	}
	tmp := writeTarget + ".jetlite.tmp"
	if err := os.WriteFile(tmp, rawBytes, perm); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, writeTarget); err != nil {
		_ = os.Remove(tmp)
		// Fallback in-place write when Windows file locking blocks atomic rename
		if wErr := os.WriteFile(writeTarget, rawBytes, perm); wErr != nil {
			return err
		}
	}
	if m.History != nil {
		_, _ = m.History.RecordSnapshot(abs, []byte(content), "")
	}
	m.InvalidateSearchIndex()
	return nil
}

func (m *Manager) CreateEntry(path string, isDir bool) error {
	_, err := m.CreateEntryWithContent(path, isDir, "")
	return err
}

func (m *Manager) CreateEntryWithContent(path string, isDir bool, content string) (string, error) {
	if strings.TrimSpace(path) == "" {
		return "", errors.New("file or directory path is required")
	}
	abs, err := m.ResolvePath(path)
	if err != nil {
		return "", err
	}
	if isDir {
		if err := os.MkdirAll(abs, 0755); err != nil {
			return "", err
		}
		m.InvalidateSearchIndex()
		return abs, nil
	}
	if err := os.MkdirAll(filepath.Dir(abs), 0755); err != nil {
		return "", err
	}
	f, err := os.OpenFile(abs, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
	if err != nil {
		return "", err
	}
	if content != "" {
		if _, wErr := f.WriteString(content); wErr != nil {
			_ = f.Close()
			return "", wErr
		}
	}
	if err := f.Close(); err != nil {
		return "", err
	}
	if content != "" && m.History != nil {
		_, _ = m.History.RecordSnapshot(abs, []byte(content), "Created file")
	}
	m.InvalidateSearchIndex()
	return abs, nil
}

func (m *Manager) RenameEntry(oldPath, newPath string) error {
	src, err := m.ResolvePath(oldPath)
	if err != nil {
		return err
	}
	dst, err := m.ResolvePath(newPath)
	if err != nil {
		return err
	}
	if filepath.Clean(src) == filepath.Clean(dst) {
		return nil
	}
	srcInfo, err := os.Stat(src)
	if err != nil {
		return err
	}
	// Guard against moving a directory into itself or its own subdirectory
	if srcInfo.IsDir() {
		sep := string(filepath.Separator)
		if strings.HasPrefix(filepath.Clean(dst)+sep, filepath.Clean(src)+sep) {
			return errors.New("cannot move a directory into its own subdirectory")
		}
	}
	// Prevent silent atomic overwrite of an existing distinct target file/folder!
	if dstInfo, dErr := os.Stat(dst); dErr == nil {
		if !os.SameFile(srcInfo, dstInfo) {
			return fmt.Errorf("target already exists: %s", filepath.Base(dst))
		}
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0755); err != nil {
		return err
	}
	if err := os.Rename(src, dst); err != nil {
		return err
	}
	m.InvalidateSearchIndex()
	return nil
}

func (m *Manager) CopyEntry(srcPath, dstPath string) (string, error) {
	src, err := m.ResolvePath(srcPath)
	if err != nil {
		return "", err
	}
	dst, err := m.ResolvePath(dstPath)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(src)
	if err != nil {
		return "", err
	}
	// If dst is an existing directory and differs from src parent, copy src into dst/<basename>
	if dstInfo, dErr := os.Stat(dst); dErr == nil && dstInfo.IsDir() {
		dst = filepath.Join(dst, filepath.Base(src))
	}
	// Prevent copying a directory into itself
	if info.IsDir() {
		rel, rErr := filepath.Rel(src, dst)
		if rErr == nil && rel != "" && !strings.HasPrefix(rel, "..") && rel != "." {
			return "", errors.New("cannot copy directory into itself")
		}
	}
	// If target already exists (e.g., Copy + Paste in same directory or Duplicate), pick a clean unique name
	if _, err := os.Stat(dst); err == nil {
		dir := filepath.Dir(dst)
		base := filepath.Base(dst)
		ext := ""
		stem := base
		if !info.IsDir() {
			ext = filepath.Ext(base)
			stem = strings.TrimSuffix(base, ext)
		}
		for i := 1; i <= 999; i++ {
			suffix := "Copy"
			if i > 1 {
				suffix = fmt.Sprintf("Copy%d", i)
			}
			cand := filepath.Join(dir, stem+suffix+ext)
			if _, cErr := os.Stat(cand); os.IsNotExist(cErr) {
				dst = cand
				break
			}
		}
	}
	if err := CopyFileOrDir(src, dst); err != nil {
		return "", err
	}
	m.InvalidateSearchIndex()
	return dst, nil
}

func (m *Manager) DeleteEntry(path string) error {
	abs, err := m.ResolvePath(path)
	if err != nil {
		return err
	}
	r := m.Root()
	if r != "" && abs == r {
		return errors.New("refusing to delete workspace root")
	}
	if err := os.RemoveAll(abs); err != nil {
		return err
	}
	m.InvalidateSearchIndex()
	return nil
}

func CopyFileOrDir(src, dst string) error {
	info, err := os.Stat(src)
	if err != nil {
		return err
	}
	if info.IsDir() {
		if err := os.MkdirAll(dst, info.Mode()); err != nil {
			return err
		}
		entries, err := os.ReadDir(src)
		if err != nil {
			return err
		}
		for _, e := range entries {
			if err := CopyFileOrDir(filepath.Join(src, e.Name()), filepath.Join(dst, e.Name())); err != nil {
				return err
			}
		}
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0755); err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, info.Mode())
	if err != nil {
		return err
	}
	defer out.Close()
	if _, err := io.Copy(out, in); err != nil {
		return err
	}
	return out.Close()
}

func ListSystemDrivesOrHome() []map[string]string {
	home, _ := os.UserHomeDir()
	res := []map[string]string{}
	if home != "" {
		res = append(res, map[string]string{"name": "Home", "path": home})
	}
	if cwd, err := os.Getwd(); err == nil {
		res = append(res, map[string]string{"name": "Current Dir", "path": cwd})
	}
	res = append(res, map[string]string{"name": "Root", "path": string(filepath.Separator)})
	if fmt.Sprintf("%c", filepath.Separator) == `\` {
		for ch := 'C'; ch <= 'Z'; ch++ {
			drv := fmt.Sprintf("%c:\\", ch)
			if _, err := os.Stat(drv); err == nil {
				res = append(res, map[string]string{"name": drv, "path": drv})
			}
		}
	}
	return res
}
