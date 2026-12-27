package git

import (
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
)

// RepoSummary describes one Git repository discovered inside (or enclosing) the opened workspace.
type RepoSummary struct {
	Root            string `json:"root"`
	RelPath         string `json:"relPath"`
	Name            string `json:"name"`
	Branch          string `json:"branch"`
	Upstream        string `json:"upstream,omitempty"`
	Ahead           int    `json:"ahead"`
	Behind          int    `json:"behind"`
	ChangedCount    int    `json:"changedCount"`
	ConflictCount   int    `json:"conflictCount"`
	InProgressState string `json:"inProgressState,omitempty"`
	IsWorktree      bool   `json:"isWorktree,omitempty"`
}

var gitSkipWalkDirs = map[string]bool{
	"node_modules":  true,
	"target":        true,
	"build":         true,
	"dist":          true,
	"out":           true,
	".venv":         true,
	"venv":          true,
	"__pycache__":   true,
	".gradle":       true,
	".next":         true,
	".nuxt":         true,
	".cache":        true,
	".idea":         true,
	".vscode":       true,
	".settings":     true,
	"vendor":        true,
	"Pods":          true,
	".terraform":    true,
	"coverage":      true,
}

func resolveFallbackGitBin() string {
	var cands []string
	if runtime.GOOS == "windows" {
		prog := os.Getenv("ProgramFiles")
		if prog == "" {
			prog = `C:\Program Files`
		}
		prog86 := os.Getenv("ProgramFiles(x86)")
		if prog86 == "" {
			prog86 = `C:\Program Files (x86)`
		}
		cands = []string{
			filepath.Join(prog, "Git", "cmd", "git.exe"),
			filepath.Join(prog, "Git", "bin", "git.exe"),
			filepath.Join(prog86, "Git", "cmd", "git.exe"),
		}
	} else {
		cands = []string{
			"/opt/homebrew/bin/git",
			"/usr/local/bin/git",
			"/usr/bin/git",
			"/Applications/Xcode.app/Contents/Developer/usr/bin/git",
			"/Library/Developer/CommandLineTools/usr/bin/git",
		}
	}
	for _, c := range cands {
		if st, err := os.Stat(c); err == nil && !st.IsDir() {
			return c
		}
	}
	return "git"
}

func hasGitMarker(dir string) (bool, bool) {
	st, err := os.Stat(filepath.Join(dir, ".git"))
	if err != nil {
		return false, false
	}
	return true, !st.IsDir() // file .git means worktree or submodule
}

// DiscoverRepoPaths locates all Git roots relevant to workspaceDir:
// 1. workspaceDir itself (or enclosing parent repo via git rev-parse)
// 2. Mappings declared in .idea/vcs.xml
// 3. Nested repositories inside workspaceDir up to depth 3 (multi-repo IntelliJ workspaces)
func (e *Engine) DiscoverRepoPaths(workspaceDir string) []string {
	workspaceDir = strings.TrimSpace(workspaceDir)
	if workspaceDir == "" {
		return nil
	}
	absWS, err := filepath.Abs(workspaceDir)
	if err != nil {
		absWS = filepath.Clean(workspaceDir)
	}
	seen := map[string]bool{}
	var roots []string

	addCandidate := func(dir string) {
		if dir == "" {
			return
		}
		abs, err := filepath.Abs(dir)
		if err != nil {
			return
		}
		if real, err := filepath.EvalSymlinks(abs); err == nil {
			abs = real
		}
		if seen[abs] {
			return
		}
		if ok, _ := hasGitMarker(abs); ok {
			seen[abs] = true
			roots = append(roots, abs)
			return
		}
		if top, ok := e.RepoRoot(abs); ok && top != "" {
			if real, err := filepath.EvalSymlinks(top); err == nil {
				top = real
			}
			if !seen[top] {
				seen[top] = true
				roots = append(roots, top)
			}
		}
	}

	// 1. Direct or enclosing repo for workspace root
	addCandidate(absWS)

	// 2. Parse .idea/vcs.xml for IntelliJ multi-repo mappings
	if vcsXML, err := os.ReadFile(filepath.Join(absWS, ".idea", "vcs.xml")); err == nil {
		home, _ := os.UserHomeDir()
		re := regexp.MustCompile(`(?i)<mapping\s+[^>]*directory="([^"]*)"[^>]*vcs="git"|<mapping\s+[^>]*vcs="git"[^>]*directory="([^"]*)"`)
		for _, m := range re.FindAllStringSubmatch(string(vcsXML), -1) {
			rawDir := m[1]
			if rawDir == "" {
				rawDir = m[2]
			}
			rawDir = strings.TrimSpace(rawDir)
			if rawDir == "" || rawDir == "$PROJECT_DIR$" {
				addCandidate(absWS)
				continue
			}
			expanded := strings.ReplaceAll(rawDir, "$PROJECT_DIR$", absWS)
			if home != "" {
				expanded = strings.ReplaceAll(expanded, "$USER_HOME$", home)
			}
			expanded = filepath.Clean(filepath.FromSlash(expanded))
			if filepath.IsAbs(expanded) {
				addCandidate(expanded)
			} else {
				addCandidate(filepath.Join(absWS, expanded))
			}
		}
	}

	// 3. Bounded BFS/DFS scan up to depth 3 for nested .git folders/files
	const maxDepth = 3
	const maxRepos = 24
	var scan func(dir string, depth int)
	scan = func(dir string, depth int) {
		if depth > maxDepth || len(roots) >= maxRepos {
			return
		}
		entries, err := os.ReadDir(dir)
		if err != nil {
			return
		}
		for _, entry := range entries {
			if len(roots) >= maxRepos {
				return
			}
			name := entry.Name()
			if name == ".git" {
				addCandidate(dir)
				continue
			}
			if !entry.IsDir() {
				continue
			}
			if gitSkipWalkDirs[name] || (strings.HasPrefix(name, ".") && name != ".git") {
				continue
			}
			sub := filepath.Join(dir, name)
			if ok, _ := hasGitMarker(sub); ok {
				addCandidate(sub)
				// Still inspect 1 more level only if depth == 1 (for nested submodules/monorepo sub-repos)
				if depth < 2 {
					scan(sub, depth+1)
				}
				continue
			}
			scan(sub, depth+1)
		}
	}
	scan(absWS, 1)

	// Sort deterministically: workspace root first, then alphabetical by path
	realWS := absWS
	if r, err := filepath.EvalSymlinks(absWS); err == nil {
		realWS = r
	}
	sort.SliceStable(roots, func(i, j int) bool {
		if roots[i] == realWS || roots[i] == absWS {
			return true
		}
		if roots[j] == realWS || roots[j] == absWS {
			return false
		}
		return strings.ToLower(roots[i]) < strings.ToLower(roots[j])
	})
	return roots
}

// ResolveRepoForFile finds the tightest Git repository containing filePath (absolute or workspace-relative)
// and returns (repoRoot, repoRelPath, true).
func (e *Engine) ResolveRepoForFile(workspaceDir, filePath string) (string, string, bool) {
	filePath = strings.TrimSpace(filePath)
	if filePath == "" {
		if root, ok := e.RepoRoot(workspaceDir); ok {
			return root, "", true
		}
		repos := e.DiscoverRepoPaths(workspaceDir)
		if len(repos) > 0 {
			return repos[0], "", true
		}
		return "", "", false
	}
	abs := filePath
	if !filepath.IsAbs(abs) && workspaceDir != "" {
		abs = filepath.Join(workspaceDir, filepath.FromSlash(filePath))
	}
	abs = filepath.Clean(abs)
	dir := abs
	if st, err := os.Stat(abs); err != nil || !st.IsDir() {
		dir = filepath.Dir(abs)
	}
	if root, ok := e.RepoRoot(dir); ok && root != "" {
		rel, err := filepath.Rel(root, abs)
		if err == nil && !strings.HasPrefix(rel, "..") {
			return root, filepath.ToSlash(rel), true
		}
		// Try with symlink resolution (macOS /var -> /private/var)
		realRoot, rErr1 := filepath.EvalSymlinks(root)
		realAbs, rErr2 := filepath.EvalSymlinks(abs)
		if rErr1 == nil && rErr2 == nil {
			if rel2, err2 := filepath.Rel(realRoot, realAbs); err2 == nil && !strings.HasPrefix(rel2, "..") {
				return realRoot, filepath.ToSlash(rel2), true
			}
		}
		return root, filepath.ToSlash(filePath), true
	}
	return "", filepath.ToSlash(filePath), false
}

// StatusInWorkspace inspects Git status across a single-repo or multi-repo workspace.
// If workspaceDir itself is not a Git repository, it automatically discovers nested Git repos
// (e.g. IntelliJ multi-repo workspaces with .idea/vcs.xml or sibling repos), selects preferredRepo
// (or the first discovered repo), and aggregates workspace-relative file statuses across all repos.
func (e *Engine) StatusInWorkspace(workspaceDir, preferredRepo string) (*StatusReport, error) {
	workspaceDir = strings.TrimSpace(workspaceDir)
	if workspaceDir == "" {
		return &StatusReport{IsRepo: false, Files: []FileStatus{}, Changelists: []string{"Changes"}, Repos: []RepoSummary{}}, nil
	}
	absWS, err := filepath.Abs(workspaceDir)
	if err != nil {
		absWS = filepath.Clean(workspaceDir)
	}
	realWS := absWS
	if r, err := filepath.EvalSymlinks(absWS); err == nil {
		realWS = r
	}

	repoPaths := e.DiscoverRepoPaths(absWS)
	if len(repoPaths) == 0 {
		return &StatusReport{IsRepo: false, Files: []FileStatus{}, Changelists: []string{"Changes"}, Repos: []RepoSummary{}}, nil
	}

	// Resolve preferred active repo
	activeRoot := repoPaths[0]
	if pref := strings.TrimSpace(preferredRepo); pref != "" {
		prefAbs, _ := filepath.Abs(pref)
		if realP, err := filepath.EvalSymlinks(prefAbs); err == nil {
			prefAbs = realP
		}
		for _, rp := range repoPaths {
			if rp == prefAbs || rp == pref {
				activeRoot = rp
				break
			}
		}
	}

	var activeReport *StatusReport
	summaries := make([]RepoSummary, 0, len(repoPaths))
	allWorkspaceFiles := make([]FileStatus, 0, 32)

	for _, rp := range repoPaths {
		rep, rErr := e.statusSingleRepo(rp)
		if rErr != nil || rep == nil || !rep.IsRepo {
			continue
		}
		relRepo := "."
		if r, err := filepath.Rel(realWS, rp); err == nil && !strings.HasPrefix(r, "..") {
			relRepo = filepath.ToSlash(r)
		} else if r, err := filepath.Rel(absWS, rp); err == nil && !strings.HasPrefix(r, "..") {
			relRepo = filepath.ToSlash(r)
		}
		if relRepo == "" {
			relRepo = "."
		}
		_, isWT := hasGitMarker(rp)
		summaries = append(summaries, RepoSummary{
			Root:            rp,
			RelPath:         relRepo,
			Name:            filepath.Base(rp),
			Branch:          rep.Branch,
			Upstream:        rep.Upstream,
			Ahead:           rep.Ahead,
			Behind:          rep.Behind,
			ChangedCount:    len(rep.Files),
			ConflictCount:   rep.ConflictCount,
			InProgressState: rep.InProgressState,
			IsWorktree:      isWT,
		})

		// Map repo-relative file paths into workspace-relative paths for Project Tree coloring
		for i := range rep.Files {
			wsRel := rep.Files[i].Path
			if relRepo != "." {
				wsRel = relRepo + "/" + rep.Files[i].Path
			}
			rep.Files[i].WorkspacePath = wsRel
			wf := rep.Files[i]
			wf.Path = wsRel
			wf.RepoRoot = rp
			allWorkspaceFiles = append(allWorkspaceFiles, wf)
		}
		if rp == activeRoot {
			activeReport = rep
		}
	}

	if activeReport == nil {
		if len(summaries) == 0 {
			return &StatusReport{IsRepo: false, Files: []FileStatus{}, Changelists: []string{"Changes"}, Repos: []RepoSummary{}}, nil
		}
		activeReport, _ = e.statusSingleRepo(summaries[0].Root)
		if activeReport == nil {
			return &StatusReport{IsRepo: false, Files: []FileStatus{}, Changelists: []string{"Changes"}, Repos: []RepoSummary{}}, nil
		}
		activeRoot = summaries[0].Root
	}

	activeReport.ActiveRepo = activeRoot
	activeReport.Repos = summaries
	activeReport.WorkspaceFiles = allWorkspaceFiles
	return activeReport, nil
}
