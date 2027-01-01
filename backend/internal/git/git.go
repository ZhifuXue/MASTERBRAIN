package git

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"jetlite-core/internal/sysproc"
)

type Engine struct {
	GitBin string
}

func NewEngine() *Engine {
	return &Engine{}
}

func (e *Engine) gitExe() string {
	if strings.TrimSpace(e.GitBin) != "" {
		return strings.TrimSpace(e.GitBin)
	}
	if p, err := exec.LookPath("git"); err == nil && p != "" {
		return p
	}
	return resolveFallbackGitBin()
}

func (e *Engine) run(ctx context.Context, dir string, stdin string, args ...string) (string, string, error) {
	if ctx == nil {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
	}
	fullArgs := append([]string{
		"-c", "safe.directory=*",
		"-c", "core.quotepath=false",
		"-c", "i18n.logOutputEncoding=utf-8",
	}, args...)
	cmd := exec.CommandContext(ctx, e.gitExe(), fullArgs...)
	sysproc.HideWindow(cmd)
	if dir != "" {
		cmd.Dir = dir
	}
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "LC_ALL=C")
	if stdin != "" {
		cmd.Stdin = strings.NewReader(stdin)
	}
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	return stdout.String(), stderr.String(), err
}

type FileStatus struct {
	Path          string `json:"path"`
	WorkspacePath string `json:"workspacePath,omitempty"`
	RepoRoot      string `json:"repoRoot,omitempty"`
	OrigPath      string `json:"origPath,omitempty"`
	IndexCode     string `json:"indexCode"`
	WorkCode      string `json:"workCode"`
	Status        string `json:"status"` // modified, added, deleted, renamed, untracked, conflicted
	Staged        bool   `json:"staged"`
	Unstaged      bool   `json:"unstaged"`
	Conflicted    bool   `json:"conflicted"`
	Changelist    string `json:"changelist"`
}

type StatusReport struct {
	IsRepo          bool          `json:"isRepo"`
	Root            string        `json:"root"`
	ActiveRepo      string        `json:"activeRepo,omitempty"`
	Repos           []RepoSummary `json:"repos,omitempty"`
	Branch          string        `json:"branch"`
	Upstream        string        `json:"upstream"`
	Ahead           int           `json:"ahead"`
	Behind          int           `json:"behind"`
	InProgressState string        `json:"inProgressState"` // "", "MERGE", "REBASE", "CHERRY-PICK", "REVERT"
	MergeMessage    string        `json:"mergeMessage,omitempty"`
	ConflictCount   int           `json:"conflictCount"`
	Files           []FileStatus  `json:"files"`
	WorkspaceFiles  []FileStatus  `json:"workspaceFiles,omitempty"`
	Changelists     []string      `json:"changelists"`
}

type BranchInfo struct {
	Name      string `json:"name"`
	FullName  string `json:"fullName"`
	Hash      string `json:"hash"`
	Current   bool   `json:"current"`
	Remote    bool   `json:"remote"`
	Upstream  string `json:"upstream,omitempty"`
	Subject   string `json:"subject,omitempty"`
	Committer string `json:"committer,omitempty"`
	RelDate   string `json:"relDate,omitempty"`
}

type CommitInfo struct {
	Hash      string   `json:"hash"`
	ShortHash string   `json:"shortHash"`
	Parents   []string `json:"parents"`
	Author    string   `json:"author"`
	Email     string   `json:"email"`
	Date      string   `json:"date"`
	RelDate   string   `json:"relDate"`
	Subject   string   `json:"subject"`
	Body      string   `json:"body,omitempty"`
	Refs      []string `json:"refs"`
}

type CommitFile struct {
	Status  string `json:"status"`
	Path    string `json:"path"`
	OldPath string `json:"oldPath,omitempty"`
	Adds    int    `json:"adds"`
	Dels    int    `json:"dels"`
}

type BlameLine struct {
	Line        int    `json:"line"`
	Hash        string `json:"hash"`
	FullHash    string `json:"fullHash,omitempty"`
	Author      string `json:"author"`
	Email       string `json:"email,omitempty"`
	Time        int64  `json:"time"`
	DateStr     string `json:"dateStr,omitempty"`
	Summary     string `json:"summary"`
	Uncommitted bool   `json:"uncommitted,omitempty"`
}

type StashEntry struct {
	Ref     string `json:"ref"`
	Message string `json:"message"`
	Date    string `json:"date"`
}

type DiffHunk struct {
	Header   string   `json:"header"`
	OldStart int      `json:"oldStart"`
	OldCount int      `json:"oldCount"`
	NewStart int      `json:"newStart"`
	NewCount int      `json:"newCount"`
	Lines    []string `json:"lines"`
	Patch    string   `json:"patch"`
}

type FileDiff struct {
	Path      string     `json:"path"`
	Original  string     `json:"original"`
	Modified  string     `json:"modified"`
	Unified   string     `json:"unified"`
	Hunks     []DiffHunk `json:"hunks"`
	Staged    bool       `json:"staged"`
	Additions int        `json:"additions"`
	Deletions int        `json:"deletions"`
}

type ConflictHunk struct {
	ID          int      `json:"id"`
	StartLine   int      `json:"startLine"` // 0-indexed line in Merged
	EndLine     int      `json:"endLine"`   // 0-indexed inclusive line of >>>>>>>
	OursLabel   string   `json:"oursLabel"`
	TheirsLabel string   `json:"theirsLabel"`
	OursLines   []string `json:"oursLines"`
	BaseLines   []string `json:"baseLines,omitempty"`
	TheirsLines []string `json:"theirsLines"`
}

type ConflictData struct {
	Path   string         `json:"path"`
	Base   string         `json:"base"`
	Ours   string         `json:"ours"`
	Theirs string         `json:"theirs"`
	Merged string         `json:"merged"`
	Hunks  []ConflictHunk `json:"hunks"`
}

type changelistStore struct {
	Lists map[string][]string `json:"lists"`
}

func (e *Engine) changelistPath(repoRoot string) string {
	return filepath.Join(repoRoot, ".git", "jetlite-changelists.json")
}

func (e *Engine) loadChangelists(repoRoot string) changelistStore {
	s := changelistStore{Lists: map[string][]string{"Changes": {}}}
	data, err := os.ReadFile(e.changelistPath(repoRoot))
	if err == nil {
		_ = json.Unmarshal(data, &s)
	}
	if s.Lists == nil {
		s.Lists = map[string][]string{"Changes": {}}
	}
	if _, ok := s.Lists["Changes"]; !ok {
		s.Lists["Changes"] = []string{}
	}
	return s
}

func (e *Engine) SaveChangelistMove(repoRoot, filePath, targetList string) error {
	if targetList == "" {
		targetList = "Changes"
	}
	s := e.loadChangelists(repoRoot)
	for name, files := range s.Lists {
		var kept []string
		for _, f := range files {
			if f != filePath {
				kept = append(kept, f)
			}
		}
		s.Lists[name] = kept
	}
	s.Lists[targetList] = append(s.Lists[targetList], filePath)
	data, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(e.changelistPath(repoRoot), data, 0644)
}

func (e *Engine) CreateChangelist(repoRoot, name string) error {
	name = strings.TrimSpace(name)
	if name == "" {
		return errors.New("changelist name required")
	}
	s := e.loadChangelists(repoRoot)
	if _, exists := s.Lists[name]; !exists {
		s.Lists[name] = []string{}
	}
	data, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(e.changelistPath(repoRoot), data, 0644)
}

func (e *Engine) RepoRoot(dir string) (string, bool) {
	out, _, err := e.run(nil, dir, "", "rev-parse", "--show-toplevel")
	if err != nil {
		return "", false
	}
	return strings.TrimSpace(out), true
}

func (e *Engine) InitRepo(dir string) error {
	_, stderr, err := e.run(nil, dir, "", "init")
	if err != nil {
		return errors.New(strings.TrimSpace(stderr))
	}
	return nil
}

func (e *Engine) Status(dir string) (*StatusReport, error) {
	return e.StatusInWorkspace(dir, "")
}

func (e *Engine) statusSingleRepo(dir string) (*StatusReport, error) {
	root, ok := e.RepoRoot(dir)
	if !ok {
		return &StatusReport{IsRepo: false, Files: []FileStatus{}, Changelists: []string{"Changes"}}, nil
	}
	out, stderr, err := e.run(nil, root, "", "status", "--porcelain=v1", "-b", "-uall")
	if err != nil {
		return nil, fmt.Errorf("git status failed: %s", strings.TrimSpace(stderr))
	}

	clStore := e.loadChangelists(root)
	fileToCL := map[string]string{}
	clNames := []string{"Changes"}
	for name, files := range clStore.Lists {
		if name != "Changes" {
			clNames = append(clNames, name)
		}
		for _, f := range files {
			fileToCL[f] = name
		}
	}

	inProg, mergeMsg := e.DetectInProgressState(root)
	rep := &StatusReport{
		IsRepo:          true,
		Root:            root,
		InProgressState: inProg,
		MergeMessage:    mergeMsg,
		Files:           []FileStatus{},
		Changelists:     clNames,
	}

	lines := strings.Split(strings.TrimRight(out, "\n"), "\n")
	for _, line := range lines {
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "## ") {
			header := strings.TrimPrefix(line, "## ")
			if strings.HasPrefix(header, "No commits yet on ") {
				rep.Branch = strings.TrimPrefix(header, "No commits yet on ")
			} else if strings.HasPrefix(header, "HEAD (no branch)") {
				rep.Branch = "HEAD (detached)"
			} else {
				parts := strings.SplitN(header, "...", 2)
				rep.Branch = parts[0]
				if len(parts) == 2 {
					rest := parts[1]
					if idx := strings.Index(rest, " ["); idx >= 0 {
						rep.Upstream = rest[:idx]
						meta := strings.Trim(rest[idx+2:], "]")
						for _, tok := range strings.Split(meta, ",") {
							tok = strings.TrimSpace(tok)
							if strings.HasPrefix(tok, "ahead ") {
								rep.Ahead, _ = strconv.Atoi(strings.TrimPrefix(tok, "ahead "))
							} else if strings.HasPrefix(tok, "behind ") {
								rep.Behind, _ = strconv.Atoi(strings.TrimPrefix(tok, "behind "))
							}
						}
					} else {
						rep.Upstream = rest
					}
				}
			}
			continue
		}
		if len(line) < 4 {
			continue
		}
		x := string(line[0])
		y := string(line[1])
		p := line[3:]
		origPath := ""
		if strings.Contains(p, " -> ") {
			sp := strings.SplitN(p, " -> ", 2)
			origPath = strings.Trim(sp[0], `"`)
			p = strings.Trim(sp[1], `"`)
		} else {
			p = strings.Trim(p, `"`)
		}

		fs := FileStatus{
			Path:       p,
			OrigPath:   origPath,
			IndexCode:  x,
			WorkCode:   y,
			Changelist: "Changes",
		}
		if cl, ok := fileToCL[p]; ok {
			fs.Changelist = cl
		}

		xy := x + y
		switch {
		case xy == "??":
			fs.Status = "untracked"
			fs.Unstaged = true
		case xy == "UU" || xy == "AA" || xy == "DD" || x == "U" || y == "U":
			fs.Status = "conflicted"
			fs.Conflicted = true
			fs.Unstaged = true
			rep.ConflictCount++
		default:
			if x != " " && x != "?" {
				fs.Staged = true
			}
			if y != " " && y != "?" {
				fs.Unstaged = true
			}
			code := x
			if code == " " {
				code = y
			}
			switch code {
			case "A":
				fs.Status = "added"
			case "D":
				fs.Status = "deleted"
			case "R":
				fs.Status = "renamed"
			default:
				fs.Status = "modified"
			}
		}
		rep.Files = append(rep.Files, fs)
	}
	return rep, nil
}

func (e *Engine) Stage(dir string, paths []string) error {
	args := append([]string{"add", "--"}, paths...)
	if len(paths) == 0 {
		args = []string{"add", "-A"}
	}
	_, stderr, err := e.run(nil, dir, "", args...)
	if err != nil {
		return errors.New(strings.TrimSpace(stderr))
	}
	return nil
}

func (e *Engine) Unstage(dir string, paths []string) error {
	if len(paths) == 1 && (strings.TrimSpace(paths[0]) == "." || strings.TrimSpace(paths[0]) == "") {
		paths = nil
	}
	args := append([]string{"restore", "--staged", "--"}, paths...)
	if len(paths) == 0 {
		args = []string{"reset", "HEAD"}
	}
	_, stderr, err := e.run(nil, dir, "", args...)
	if err != nil {
		// Fallback for initial commit with no HEAD (-r supports directories cleanly)
		var args2 []string
		if len(paths) == 0 {
			args2 = []string{"rm", "-r", "--cached", "."}
		} else {
			args2 = append([]string{"rm", "-r", "--cached", "--"}, paths...)
		}
		_, stderr2, err2 := e.run(nil, dir, "", args2...)
		if err2 != nil {
			return errors.New(strings.TrimSpace(stderr + " " + stderr2))
		}
	}
	return nil
}

func safeJoinInsideRepo(root, rel string) (string, error) {
	cleanRel := filepath.ToSlash(strings.TrimSpace(rel))
	if cleanRel == "" || strings.HasPrefix(cleanRel, "/") || filepath.IsAbs(rel) {
		return "", fmt.Errorf("invalid repo-relative path: %s", rel)
	}
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	if evalRoot, err := filepath.EvalSymlinks(absRoot); err == nil {
		absRoot = evalRoot
	}
	joined := filepath.Clean(filepath.Join(absRoot, filepath.FromSlash(cleanRel)))
	relCheck, err := filepath.Rel(absRoot, joined)
	if err != nil || relCheck == "." || relCheck == ".." || strings.HasPrefix(relCheck, ".."+string(os.PathSeparator)) {
		return "", fmt.Errorf("path escapes repository root: %s", rel)
	}
	return joined, nil
}

func (e *Engine) hasValidHead(root string) bool {
	_, _, err := e.run(nil, root, "", "rev-parse", "--verify", "--quiet", "HEAD")
	return err == nil
}

func (e *Engine) pathExistsInHead(root, rel string) bool {
	_, _, err := e.run(nil, root, "", "cat-file", "-e", "HEAD:"+filepath.ToSlash(rel))
	return err == nil
}

func (e *Engine) Discard(dir string, paths []string) error {
	root, ok := e.RepoRoot(dir)
	if !ok {
		return errors.New("not a git repository")
	}
	hasHead := e.hasValidHead(root)
	statusByPath := map[string]FileStatus{}
	var statusFiles []FileStatus
	if st, err := e.statusSingleRepo(root); err == nil && st != nil {
		statusFiles = st.Files
		for _, f := range st.Files {
			statusByPath[filepath.ToSlash(f.Path)] = f
		}
	}

	var targetPaths []string
	seen := map[string]bool{}
	addTarget := func(p string) {
		p = strings.Trim(filepath.ToSlash(strings.TrimSpace(p)), "/")
		if p != "" && p != "." && !seen[p] {
			seen[p] = true
			targetPaths = append(targetPaths, p)
		}
	}
	if len(paths) == 0 {
		for _, f := range statusFiles {
			addTarget(f.Path)
		}
	} else {
		for _, rawP := range paths {
			p := strings.Trim(filepath.ToSlash(strings.TrimSpace(rawP)), "/")
			if p == "" || p == "." {
				for _, f := range statusFiles {
					addTarget(f.Path)
				}
				continue
			}
			if _, ok := statusByPath[p]; ok {
				addTarget(p)
				continue
			}
			matched := 0
			for _, f := range statusFiles {
				fp := filepath.ToSlash(f.Path)
				op := filepath.ToSlash(f.OrigPath)
				if fp == p || strings.HasPrefix(fp, p+"/") || (op != "" && strings.HasPrefix(op, p+"/")) {
					addTarget(fp)
					matched++
				}
			}
			if matched == 0 {
				if abs, err := safeJoinInsideRepo(root, p); err == nil {
					if info, sErr := os.Stat(abs); sErr == nil && info.IsDir() {
						// Clean directory: no modified files inside to discard
						continue
					}
				}
				addTarget(p)
			}
		}
	}

	for _, p := range targetPaths {
		absTarget, err := safeJoinInsideRepo(root, p)
		if err != nil {
			return err
		}
		f, hasStatus := statusByPath[p]
		// 1. Untracked (??) -> remove from disk safely
		if hasStatus && f.Status == "untracked" {
			if err := os.RemoveAll(absTarget); err != nil {
				return err
			}
			continue
		}
		// 2. Renamed (R / RM) -> unstage both sides, remove new path, restore orig path from HEAD
		if hasStatus && f.OrigPath != "" {
			orig := filepath.ToSlash(f.OrigPath)
			if hasHead {
				_, _, _ = e.run(nil, root, "", "reset", "HEAD", "--", orig, p)
			} else {
				_, _, _ = e.run(nil, root, "", "rm", "--cached", "-f", "--", p)
			}
			_ = os.RemoveAll(absTarget)
			if hasHead && e.pathExistsInHead(root, orig) {
				if _, stderr, err := e.run(nil, root, "", "checkout", "HEAD", "--", orig); err != nil {
					return errors.New(strings.TrimSpace(stderr))
				}
			}
			continue
		}
		// 3. Newly staged file not in HEAD (A / AM) -> unstage back to untracked WITHOUT deleting user's new code
		if !hasHead || !e.pathExistsInHead(root, p) {
			if _, stderr, err := e.run(nil, root, "", "rm", "--cached", "-f", "--", p); err != nil {
				// Fallback if already unstaged/untracked
				if hasStatus {
					return errors.New(strings.TrimSpace(stderr))
				}
			}
			continue
		}
		// 4. Tracked in HEAD (M, MM, D, AD, UU, etc.) -> restore BOTH index and working tree to HEAD
		_, _, _ = e.run(nil, root, "", "reset", "HEAD", "--", p)
		if _, stderr, err := e.run(nil, root, "", "checkout", "HEAD", "--", p); err != nil {
			return errors.New(strings.TrimSpace(stderr))
		}
	}
	return nil
}

func (e *Engine) Commit(dir, message string, amend bool, stageAll bool, paths []string) (string, error) {
	if strings.TrimSpace(message) == "" {
		return "", errors.New("commit message cannot be empty")
	}
	root, ok := e.RepoRoot(dir)
	if !ok {
		return "", errors.New("not a git repository")
	}
	st, _ := e.statusSingleRepo(root)
	inProg := ""
	statusByPath := map[string]FileStatus{}
	if st != nil {
		inProg = st.InProgressState
		for _, f := range st.Files {
			statusByPath[filepath.ToSlash(f.Path)] = f
		}
	}

	// Deduplicate requested commit paths and include OrigPath for renamed files
	seen := map[string]bool{}
	var commitPaths []string
	addCommitPath := func(raw string) {
		p := filepath.ToSlash(strings.TrimSpace(raw))
		if p != "" && !seen[p] {
			seen[p] = true
			commitPaths = append(commitPaths, p)
		}
	}
	for _, raw := range paths {
		p := filepath.ToSlash(strings.TrimSpace(raw))
		if p == "" {
			continue
		}
		addCommitPath(p)
		if f, exists := statusByPath[p]; exists && f.OrigPath != "" {
			addCommitPath(f.OrigPath)
		}
	}

	if len(commitPaths) > 0 {
		stageArgs := append([]string{"add", "-A", "--"}, commitPaths...)
		if _, stderr, err := e.run(nil, root, "", stageArgs...); err != nil {
			return "", errors.New(strings.TrimSpace(stderr))
		}
		// Git forbids --only while concluding a MERGE or CHERRY-PICK commit
		if inProg == "MERGE" || inProg == "CHERRY-PICK" || inProg == "REVERT" {
			args := []string{"commit", "-m", message}
			if amend {
				args = append(args, "--amend")
			}
			out, stderr, err := e.run(nil, root, "", args...)
			if err != nil {
				return "", errors.New(strings.TrimSpace(stderr + "\n" + out))
			}
			return strings.TrimSpace(out), nil
		}
		args := []string{"commit", "-m", message}
		if amend {
			args = append(args, "--amend")
		}
		args = append(args, "--only", "--")
		args = append(args, commitPaths...)
		out, stderr, err := e.run(nil, root, "", args...)
		if err != nil {
			return "", errors.New(strings.TrimSpace(stderr + "\n" + out))
		}
		return strings.TrimSpace(out), nil
	}

	if stageAll {
		if err := e.Stage(root, nil); err != nil {
			return "", err
		}
	}
	if !amend && inProg == "" {
		stagedOut, _, _ := e.run(nil, root, "", "diff", "--cached", "--name-only")
		if strings.TrimSpace(stagedOut) == "" {
			return "", errors.New("请至少勾选一个要提交的文件")
		}
	}
	args := []string{"commit", "-m", message}
	if amend {
		args = append(args, "--amend")
	}
	out, stderr, err := e.run(nil, root, "", args...)
	if err != nil {
		return "", errors.New(strings.TrimSpace(stderr + "\n" + out))
	}
	return strings.TrimSpace(out), nil
}

func (e *Engine) ApplyHunkPatch(dir, patch string, reverse bool) error {
	if patch != "" && !strings.HasSuffix(patch, "\n") {
		patch += "\n"
	}
	baseArgs := []string{"apply", "--cached", "--unidiff-zero", "--whitespace=nowarn"}
	if reverse {
		baseArgs = append(baseArgs, "--reverse")
	}
	_, stderr, err := e.run(nil, dir, patch, append(baseArgs, "-")...)
	if err == nil {
		return nil
	}
	// Fallback for Windows CRLF repos or context line-ending mismatch
	normPatch := strings.ReplaceAll(patch, "\r\n", "\n")
	if _, stderr2, err2 := e.run(nil, dir, normPatch, append(append([]string{}, baseArgs...), "--ignore-space-change", "--recount", "-")...); err2 == nil {
		return nil
	} else {
		return errors.New(strings.TrimSpace(stderr + " " + stderr2))
	}
}

func (e *Engine) ShowFileAtRef(dir, ref, relPath string) (string, error) {
	out, stderr, err := e.run(nil, dir, "", "show", fmt.Sprintf("%s:%s", ref, relPath))
	if err != nil {
		return "", errors.New(strings.TrimSpace(stderr))
	}
	return out, nil
}

func parseHunks(filePath, unified string) ([]DiffHunk, int, int) {
	lines := strings.Split(unified, "\n")
	var hunks []DiffHunk
	var headerLines []string
	var cur *DiffHunk
	adds, dels := 0, 0

	flush := func() {
		if cur != nil {
			var patch strings.Builder
			for _, hl := range headerLines {
				patch.WriteString(hl)
				patch.WriteByte('\n')
			}
			patch.WriteString(cur.Header)
			patch.WriteByte('\n')
			for _, l := range cur.Lines {
				patch.WriteString(l)
				patch.WriteByte('\n')
			}
			cur.Patch = patch.String()
			hunks = append(hunks, *cur)
			cur = nil
		}
	}

	for _, l := range lines {
		if strings.HasPrefix(l, "diff --git") || strings.HasPrefix(l, "--- ") || strings.HasPrefix(l, "+++ ") {
			headerLines = append(headerLines, l)
			continue
		}
		if strings.HasPrefix(l, "@@ ") {
			flush()
			h := &DiffHunk{Header: l}
			// Parse @@ -a,b +c,d @@
			parts := strings.Split(l, " ")
			if len(parts) >= 3 {
				parseRange := func(s string) (int, int) {
					s = strings.TrimLeft(s, "+-")
					sp := strings.Split(s, ",")
					start, _ := strconv.Atoi(sp[0])
					cnt := 1
					if len(sp) > 1 {
						cnt, _ = strconv.Atoi(sp[1])
					}
					return start, cnt
				}
				h.OldStart, h.OldCount = parseRange(parts[1])
				h.NewStart, h.NewCount = parseRange(parts[2])
			}
			cur = h
			continue
		}
		if cur != nil {
			if strings.HasPrefix(l, "+") && !strings.HasPrefix(l, "+++") {
				adds++
			} else if strings.HasPrefix(l, "-") && !strings.HasPrefix(l, "---") {
				dels++
			}
			cur.Lines = append(cur.Lines, l)
		}
	}
	flush()
	if len(headerLines) == 0 && len(hunks) > 0 {
		for i := range hunks {
			hunks[i].Patch = fmt.Sprintf("--- a/%s\n+++ b/%s\n%s", filePath, filePath, hunks[i].Patch)
		}
	}
	return hunks, adds, dels
}

func isBinarySample(data []byte) bool {
	limit := len(data)
	if limit > 8000 {
		limit = 8000
	}
	for i := 0; i < limit; i++ {
		if data[i] == 0 {
			return true
		}
	}
	return false
}

// synthesizeUntrackedDiff builds a standard unified diff for an unversioned/untracked file
// so AI Commit Message, AI Code Review, and Hunk preview work seamlessly on newly created files.
func synthesizeUntrackedDiff(root, relPath string, maxBytes int) string {
	norm := filepath.ToSlash(strings.TrimSpace(relPath))
	if norm == "" {
		return ""
	}
	abs := filepath.Join(root, filepath.FromSlash(norm))
	st, err := os.Stat(abs)
	if err != nil || st.IsDir() {
		return ""
	}
	var sb strings.Builder
	sb.WriteString(fmt.Sprintf("diff --git a/%s b/%s\nnew file mode 100644\n", norm, norm))
	if st.Size() == 0 {
		sb.WriteString("--- /dev/null\n+++ b/" + norm + "\n")
		return sb.String()
	}
	f, err := os.Open(abs)
	if err != nil {
		return sb.String()
	}
	defer f.Close()

	if maxBytes <= 0 {
		maxBytes = 24 * 1024
	}
	buf := make([]byte, maxBytes)
	n, _ := f.Read(buf)
	data := buf[:n]
	if isBinarySample(data) {
		sb.WriteString(fmt.Sprintf("Binary files /dev/null and b/%s differ (%d bytes)\n", norm, st.Size()))
		return sb.String()
	}

	text := strings.ReplaceAll(string(data), "\r\n", "\n")
	lines := strings.Split(strings.TrimSuffix(text, "\n"), "\n")
	const maxLines = 220
	truncated := int64(n) < st.Size()
	if len(lines) > maxLines {
		lines = lines[:maxLines]
		truncated = true
	}
	sb.WriteString(fmt.Sprintf("--- /dev/null\n+++ b/%s\n@@ -0,0 +1,%d @@\n", norm, len(lines)))
	for _, l := range lines {
		sb.WriteString("+" + l + "\n")
	}
	if truncated {
		sb.WriteString(fmt.Sprintf("+... (truncated, total %d bytes)\n", st.Size()))
	}
	return sb.String()
}

func (e *Engine) FileDiff(dir, relPath string, staged bool) (*FileDiff, error) {
	root, ok := e.RepoRoot(dir)
	if !ok {
		return nil, errors.New("not a git repository")
	}
	var orig, mod, unified string
	if staged {
		orig, _ = e.ShowFileAtRef(root, "HEAD", relPath)
		mod, _ = e.ShowFileAtRef(root, "", relPath) // index :relPath
		unified, _, _ = e.run(nil, root, "", "diff", "--cached", "--", relPath)
	} else {
		orig, _ = e.ShowFileAtRef(root, "", relPath)
		if orig == "" {
			orig, _ = e.ShowFileAtRef(root, "HEAD", relPath)
		}
		if data, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(relPath))); err == nil {
			mod = string(data)
		}
		unified, _, _ = e.run(nil, root, "", "diff", "--", relPath)
		if strings.TrimSpace(unified) == "" && orig == "" && mod != "" {
			unified = synthesizeUntrackedDiff(root, relPath, 64*1024)
		}
	}
	hunks, adds, dels := parseHunks(relPath, unified)
	return &FileDiff{
		Path:      relPath,
		Original:  orig,
		Modified:  mod,
		Unified:   unified,
		Hunks:     hunks,
		Staged:    staged,
		Additions: adds,
		Deletions: dels,
	}, nil
}

func (e *Engine) FullWorkingDiff(dir string, stagedOnly bool) (string, error) {
	return e.FullWorkingDiffForPaths(dir, stagedOnly, nil, false)
}

func isLowSignalDiffFile(p string) bool {
	low := strings.ToLower(filepath.ToSlash(p))
	base := filepath.Base(low)
	switch base {
	case "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "go.sum", "cargo.lock", "poetry.lock", "composer.lock", "gemfile.lock", "pipfile.lock":
		return true
	}
	return strings.HasSuffix(low, ".min.js") || strings.HasSuffix(low, ".min.css") || strings.HasSuffix(low, ".map")
}

func truncateAtLineBoundary(s string, maxBytes int) string {
	if maxBytes <= 0 || len(s) <= maxBytes {
		return s
	}
	cut := strings.LastIndexByte(s[:maxBytes], '\n')
	if cut <= 0 || cut < maxBytes/2 {
		cut = maxBytes
	}
	return s[:cut] + "\n... [file diff truncated]\n"
}

// FullWorkingDiffForPaths builds a unified diff scoped to `paths` (if provided) and automatically
// synthesizes unified new-file diffs for checked or unversioned (untracked) files.
// Always prepends a full Changed Files Manifest and applies a fair per-file budget so large
// lockfiles or generated files never starve remaining source files.
func (e *Engine) FullWorkingDiffForPaths(dir string, stagedOnly bool, paths []string, includeUntracked bool) (string, error) {
	root, ok := e.RepoRoot(dir)
	if !ok {
		return "", errors.New("not a git repository")
	}

	const maxTotalBytes = 64 * 1024
	statusByPath := map[string]FileStatus{}
	var allStatusFiles []FileStatus
	if st, err := e.statusSingleRepo(root); err == nil && st != nil {
		allStatusFiles = st.Files
		for _, f := range st.Files {
			statusByPath[filepath.ToSlash(f.Path)] = f
		}
	}

	// Build deduplicated target file list
	var ordered []string
	seen := map[string]bool{}
	addTarget := func(raw string) {
		p := filepath.ToSlash(strings.TrimSpace(raw))
		if p != "" && !seen[p] {
			seen[p] = true
			ordered = append(ordered, p)
		}
	}
	if len(paths) > 0 {
		for _, rawP := range paths {
			p := strings.Trim(filepath.ToSlash(strings.TrimSpace(rawP)), "/")
			if p == "" || p == "." {
				for _, f := range allStatusFiles {
					if stagedOnly && !f.Staged {
						continue
					}
					if !includeUntracked && f.Status == "untracked" {
						continue
					}
					addTarget(f.Path)
				}
				continue
			}
			if _, exact := statusByPath[p]; exact {
				addTarget(p)
				continue
			}
			matched := 0
			for _, f := range allStatusFiles {
				if stagedOnly && !f.Staged {
					continue
				}
				if !includeUntracked && f.Status == "untracked" {
					continue
				}
				fp := filepath.ToSlash(f.Path)
				if strings.HasPrefix(fp, p+"/") {
					addTarget(fp)
					matched++
				}
			}
			if matched == 0 {
				addTarget(p)
			}
		}
	} else {
		for _, f := range allStatusFiles {
			if stagedOnly && !f.Staged {
				continue
			}
			if !includeUntracked && f.Status == "untracked" {
				continue
			}
			addTarget(f.Path)
		}
	}

	// Partition primary source/doc/config files ahead of low-signal lock/minified files
	var primary, lowSignal []string
	for _, p := range ordered {
		if isLowSignalDiffFile(p) {
			lowSignal = append(lowSignal, p)
		} else {
			primary = append(primary, p)
		}
	}
	prioritized := append(primary, lowSignal...)

	var sb strings.Builder
	if len(prioritized) > 0 {
		sb.WriteString("=== Changed Files Manifest ===\n")
		for _, p := range prioritized {
			label := "modified"
			if f, ok := statusByPath[p]; ok && f.Status != "" {
				label = f.Status
				if f.OrigPath != "" {
					p = fmt.Sprintf("%s -> %s", f.OrigPath, f.Path)
				}
			}
			sb.WriteString(fmt.Sprintf("%s\t%s\n", label, p))
		}
		sb.WriteString("\n")
	}

	primaryCount := len(primary)
	if primaryCount == 0 {
		primaryCount = len(prioritized)
	}
	if primaryCount == 0 {
		primaryCount = 1
	}
	perFileCap := (maxTotalBytes - sb.Len()) / primaryCount
	if perFileCap > 18000 {
		perFileCap = 18000
	}
	if perFileCap < 4500 {
		perFileCap = 4500
	}

	appendSection := func(chunk string, fileCap int) {
		chunk = strings.TrimSpace(chunk)
		if chunk == "" || sb.Len() >= maxTotalBytes {
			return
		}
		if fileCap > 0 && len(chunk) > fileCap {
			chunk = truncateAtLineBoundary(chunk, fileCap)
		}
		rem := maxTotalBytes - sb.Len() - 2
		if rem <= 128 {
			return
		}
		if len(chunk) > rem {
			chunk = truncateAtLineBoundary(chunk, rem)
		}
		if sb.Len() > 0 {
			sb.WriteString("\n")
		}
		sb.WriteString(chunk)
		sb.WriteString("\n")
	}

	if len(prioritized) == 0 {
		return "", nil
	}

	for _, p := range prioritized {
		if sb.Len() >= maxTotalBytes-128 {
			break
		}
		capForThis := perFileCap
		if isLowSignalDiffFile(p) {
			capForThis = 1800
		}
		var combinedFileDiff strings.Builder
		var gotAny bool
		if stagedOut, _, err := e.run(nil, root, "", "diff", "--cached", "--", p); err == nil && strings.TrimSpace(stagedOut) != "" {
			combinedFileDiff.WriteString(strings.TrimSpace(stagedOut))
			combinedFileDiff.WriteString("\n")
			gotAny = true
		}
		if !stagedOnly {
			if workOut, _, err := e.run(nil, root, "", "diff", "--", p); err == nil && strings.TrimSpace(workOut) != "" {
				combinedFileDiff.WriteString(strings.TrimSpace(workOut))
				combinedFileDiff.WriteString("\n")
				gotAny = true
			}
		}
		if !gotAny {
			f, inStatus := statusByPath[p]
			if (inStatus && f.Status == "untracked") || (!inStatus && len(paths) > 0 && !e.pathExistsInHead(root, p)) {
				synCap := capForThis
				if synCap > 20*1024 {
					synCap = 20 * 1024
				}
				if syn := synthesizeUntrackedDiff(root, p, synCap); syn != "" {
					combinedFileDiff.WriteString(syn)
				}
			}
		}
		if combinedFileDiff.Len() > 0 {
			appendSection(combinedFileDiff.String(), capForThis)
		}
	}

	return sb.String(), nil
}

var (
	reDiffHunkFunc = regexp.MustCompile(`@@[^@]+@@\s*(?:func\s+(?:\([^)]+\)\s*)?|(?:export\s+)?(?:async\s+)?function\s+|def\s+|class\s+|interface\s+|type\s+|(?:public|private|protected)\s+(?:static\s+|final\s+|abstract\s+|synchronized\s+)*[\w<>\[\],?\s]+\s+)([A-Za-z_][A-Za-z0-9_]*)`)
	reDiffAddedSym = regexp.MustCompile(`^\+\s*(?:func\s+(?:\([^)]+\)\s*)?|(?:export\s+)?(?:async\s+)?function\s+|def\s+|class\s+|interface\s+|struct\s+|(?:public|private|protected)\s+(?:static\s+|final\s+|abstract\s+|synchronized\s+)*(?:class|interface|enum|record|[\w<>\[\],?]+)\s+)([A-Za-z_][A-Za-z0-9_]*)\b`)
)

func isIgnoredCommitSymbol(name string) bool {
	switch strings.ToLower(name) {
	case "", "if", "for", "while", "switch", "return", "new", "var", "let", "const", "true", "false", "null", "nil", "void", "main", "init", "string", "int", "bool", "error", "err", "override", "class", "interface", "public", "private", "protected", "static", "final":
		return true
	}
	return len(name) < 3
}

// CommitDraftOptions controls the language, JD DevHelper/JoyCode style, and ticket prefix of drafted commit messages.
type CommitDraftOptions struct {
	Lang         string `json:"lang"`         // "zh" or "en"
	Style        string `json:"style"`        // "devhelper-zh", "joycode-detailed", "single-line-zh", "conventional-en"
	Branch       string `json:"branch"`       // current Git branch for auto ticket extraction
	TicketPrefix string `json:"ticketPrefix"` // explicit ticket/issue override (e.g. "JD-1024")
	AutoTicket   bool   `json:"autoTicket"`
}

var reBranchTicket = regexp.MustCompile(`(?i)\b([A-Z]{2,10}-\d+)\b|#(\d{2,8})`)

// ExtractBranchTicket pulls a Jira/JD issue key such as JD-1024 or REQ-2048 from a Git branch name.
func ExtractBranchTicket(branch string) string {
	branch = strings.TrimSpace(branch)
	if branch == "" {
		return ""
	}
	m := reBranchTicket.FindStringSubmatch(branch)
	if len(m) > 1 && m[1] != "" {
		return strings.ToUpper(m[1])
	}
	if len(m) > 2 && m[2] != "" {
		return "#" + m[2]
	}
	return ""
}

// DraftConventionalCommitMessage generates a high-signal Conventional Commit message directly from
// a unified diff & file list as an instant local fallback whenever no AI provider is configured or reachable.
func DraftConventionalCommitMessage(diff string, paths []string) string {
	return DraftConventionalCommitMessageWithOpts(diff, paths, CommitDraftOptions{Lang: "en", Style: "conventional-en"})
}

// DraftConventionalCommitMessageWithOpts generates an English or JD DevHelper / JoyCode-style Chinese
// Conventional Commit message with optional branch ticket extraction and file/symbol summary bullets.
func DraftConventionalCommitMessageWithOpts(diff string, paths []string, opts CommitDraftOptions) string {
	fileOrder := make([]string, 0, len(paths))
	seen := map[string]bool{}
	addFile := func(p string) {
		p = filepath.ToSlash(strings.TrimSpace(p))
		if p != "" && !seen[p] {
			seen[p] = true
			fileOrder = append(fileOrder, p)
		}
	}
	for _, p := range paths {
		addFile(p)
	}

	addedFiles := map[string]bool{}
	deletedFiles := map[string]bool{}
	headingsByFile := map[string]string{}
	symbolsByFile := map[string][]string{}
	seenSymGlobal := map[string]bool{}
	var topSymbols []string
	recordSym := func(file, sym string) {
		if isIgnoredCommitSymbol(sym) {
			return
		}
		if file != "" {
			list := symbolsByFile[file]
			dup := false
			for _, x := range list {
				if x == sym {
					dup = true
					break
				}
			}
			if !dup && len(list) < 3 {
				symbolsByFile[file] = append(list, sym)
			}
		}
		if !seenSymGlobal[sym] && len(topSymbols) < 4 {
			seenSymGlobal[sym] = true
			topSymbols = append(topSymbols, sym)
		}
	}

	curFile := ""
	inManifest := false
	for _, line := range strings.Split(diff, "\n") {
		if strings.HasPrefix(line, "=== Changed Files Manifest ===") {
			inManifest = true
			continue
		}
		if inManifest {
			if strings.TrimSpace(line) == "" {
				inManifest = false
				continue
			}
			if parts := strings.SplitN(line, "\t", 2); len(parts) == 2 {
				statusLabel := strings.TrimSpace(parts[0])
				p := strings.TrimSpace(parts[1])
				if strings.Contains(p, " -> ") {
					sp := strings.SplitN(p, " -> ", 2)
					p = strings.TrimSpace(sp[1])
				}
				addFile(p)
				if statusLabel == "added" || statusLabel == "untracked" {
					addedFiles[p] = true
				} else if statusLabel == "deleted" {
					deletedFiles[p] = true
				}
			}
			continue
		}
		if strings.HasPrefix(line, "diff --git ") {
			fields := strings.Fields(line)
			if len(fields) >= 4 {
				bPath := strings.TrimPrefix(fields[3], "b/")
				curFile = bPath
				addFile(bPath)
			}
			continue
		}
		if curFile != "" {
			if strings.HasPrefix(line, "new file mode") {
				addedFiles[curFile] = true
			} else if strings.HasPrefix(line, "deleted file mode") {
				deletedFiles[curFile] = true
			} else if strings.HasPrefix(line, "@@ ") {
				if m := reDiffHunkFunc.FindStringSubmatch(line); len(m) > 1 {
					recordSym(curFile, m[1])
				}
			} else if headingsByFile[curFile] == "" && strings.HasPrefix(line, "+#") {
				h := strings.TrimSpace(strings.TrimLeft(strings.TrimPrefix(line, "+"), "#"))
				if h != "" && len(h) <= 72 {
					headingsByFile[curFile] = h
				}
			} else if strings.HasPrefix(line, "+") && !strings.HasPrefix(line, "+++") {
				if m := reDiffAddedSym.FindStringSubmatch(line); len(m) > 1 {
					recordSym(curFile, m[1])
				}
			}
		}
	}

	if len(fileOrder) == 0 {
		return ""
	}

	allDocs := true
	allTests := true
	allConfig := true
	allAdded := true
	allDeleted := true
	for _, f := range fileOrder {
		low := strings.ToLower(f)
		ext := strings.ToLower(filepath.Ext(low))
		if ext != ".md" && ext != ".txt" && ext != ".rst" && !strings.Contains(low, "readme") && !strings.Contains(low, "doc") {
			allDocs = false
		}
		if !strings.Contains(low, "test") && !strings.Contains(low, "spec") {
			allTests = false
		}
		if ext != ".json" && ext != ".yml" && ext != ".yaml" && ext != ".toml" && ext != ".xml" && ext != ".properties" && !strings.Contains(low, "hook") {
			allConfig = false
		}
		if !addedFiles[f] {
			allAdded = false
		}
		if !deletedFiles[f] {
			allDeleted = false
		}
	}

	commitType := "feat"
	lowDiff := strings.ToLower(diff)
	hasFixSym := false
	for _, sym := range topSymbols {
		if strings.HasPrefix(strings.ToLower(sym), "fix") {
			hasFixSym = true
			break
		}
	}
	switch {
	case allDocs:
		commitType = "docs"
	case allTests:
		commitType = "test"
	case allConfig:
		commitType = "chore"
	case hasFixSym || strings.Contains(lowDiff, "fix ") || strings.Contains(lowDiff, "fix:") || strings.Contains(lowDiff, "修复") || strings.Contains(lowDiff, "bug"):
		commitType = "fix"
	}

	useZH := strings.EqualFold(opts.Lang, "zh") ||
		opts.Style == "dongboot-zh" ||
		opts.Style == "devhelper-zh" ||
		opts.Style == "joycode-detailed" ||
		opts.Style == "single-line-zh"
	singleLine := opts.Style == "single-line-zh"

	shortBase := func(p string) string {
		b := filepath.Base(p)
		ext := filepath.Ext(b)
		if ext != "" && len(b) > len(ext)+2 {
			return strings.TrimSuffix(b, ext)
		}
		return b
	}

	inferScope := func(p string) string {
		dir := filepath.ToSlash(filepath.Dir(p))
		if dir == "." || dir == "" {
			return ""
		}
		segs := strings.Split(dir, "/")
		for i := len(segs) - 1; i >= 0; i-- {
			s := strings.ToLower(segs[i])
			if s == "" || s == "src" || s == "main" || s == "java" || s == "resources" || s == "com" || s == "org" || s == "internal" || s == "pkg" || s == "components" {
				continue
			}
			if len(s) <= 18 {
				return s
			}
		}
		return ""
	}

	ticket := strings.TrimSpace(opts.TicketPrefix)
	if ticket == "" && opts.AutoTicket {
		ticket = ExtractBranchTicket(opts.Branch)
	}
	headerPrefix := commitType
	if scope := inferScope(fileOrder[0]); scope != "" && useZH && opts.Style != "dongboot-zh" {
		headerPrefix = fmt.Sprintf("%s(%s)", commitType, scope)
	}
	ticketTag := ""
	if ticket != "" {
		if strings.HasPrefix(ticket, "[") || strings.HasPrefix(ticket, "#") {
			ticketTag = ticket + " "
		} else {
			ticketTag = "[" + ticket + "] "
		}
	}

	var subject string
	if useZH {
		verbZH := "更新"
		if allAdded {
			verbZH = "新增"
		} else if allDeleted {
			verbZH = "移除"
		}
		if !allDocs && len(fileOrder) == 1 && len(topSymbols) > 0 {
			symPart := strings.Join(topSymbols[:minInt(2, len(topSymbols))], ", ")
			subject = fmt.Sprintf("%s: %s%s %s (%s)", headerPrefix, ticketTag, verbZH, shortBase(fileOrder[0]), symPart)
		}
		if subject == "" {
			switch len(fileOrder) {
			case 1:
				subject = fmt.Sprintf("%s: %s%s %s", headerPrefix, ticketTag, verbZH, shortBase(fileOrder[0]))
			case 2:
				subject = fmt.Sprintf("%s: %s%s %s 与 %s", headerPrefix, ticketTag, verbZH, shortBase(fileOrder[0]), shortBase(fileOrder[1]))
			default:
				subject = fmt.Sprintf("%s: %s%s %s 等 %d 个文件", headerPrefix, ticketTag, verbZH, shortBase(fileOrder[0]), len(fileOrder))
			}
		}
		if singleLine {
			return subject
		}
	} else {
		verb := "update"
		if allAdded {
			verb = "add"
		} else if allDeleted {
			verb = "remove"
		}
		if !allDocs && len(fileOrder) == 1 && len(topSymbols) > 0 {
			symPart := strings.Join(topSymbols[:minInt(2, len(topSymbols))], ", ")
			cand := fmt.Sprintf("%s: %s%s %s in %s", commitType, ticketTag, verb, symPart, shortBase(fileOrder[0]))
			if len(cand) <= 72 {
				subject = cand
			}
		}
		if subject == "" {
			switch len(fileOrder) {
			case 1:
				subject = fmt.Sprintf("%s: %s%s %s", commitType, ticketTag, verb, shortBase(fileOrder[0]))
			case 2:
				subject = fmt.Sprintf("%s: %s%s %s and %s", commitType, ticketTag, verb, shortBase(fileOrder[0]), shortBase(fileOrder[1]))
			default:
				subject = fmt.Sprintf("%s: %s%s %s and %d more files", commitType, ticketTag, verb, shortBase(fileOrder[0]), len(fileOrder)-1)
			}
		}
		if len(subject) > 72 {
			subject = fmt.Sprintf("%s: %s%s %d files", commitType, ticketTag, verb, len(fileOrder))
		}
	}

	var sb strings.Builder
	sb.WriteString(subject)
	sb.WriteString("\n")
	limit := len(fileOrder)
	if limit > 8 {
		limit = 8
	}
	for i := 0; i < limit; i++ {
		f := fileOrder[i]
		action := "Update"
		if useZH {
			action = "修改"
			if addedFiles[f] {
				action = "新增"
			} else if deletedFiles[f] {
				action = "删除"
			}
		} else {
			if addedFiles[f] {
				action = "Add"
			} else if deletedFiles[f] {
				action = "Remove"
			}
		}
		if h := headingsByFile[f]; h != "" {
			sb.WriteString(fmt.Sprintf("\n- %s %s (%s)", action, f, h))
		} else if syms := symbolsByFile[f]; len(syms) > 0 {
			sb.WriteString(fmt.Sprintf("\n- %s %s (%s)", action, f, strings.Join(syms, ", ")))
		} else {
			sb.WriteString(fmt.Sprintf("\n- %s %s", action, f))
		}
	}
	if len(fileOrder) > limit {
		if useZH {
			sb.WriteString(fmt.Sprintf("\n- ... 另有 %d 个文件", len(fileOrder)-limit))
		} else {
			sb.WriteString(fmt.Sprintf("\n- ... and %d more files", len(fileOrder)-limit))
		}
	}
	return strings.TrimSpace(sb.String())
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func (e *Engine) Branches(dir string) ([]BranchInfo, error) {
	format := "%(HEAD)|%(refname:short)|%(refname)|%(objectname:short)|%(upstream:short)|%(contents:subject)|%(authorname)|%(committerdate:relative)"
	out, stderr, err := e.run(nil, dir, "", "for-each-ref", "--sort=-committerdate", "--format="+format, "refs/heads", "refs/remotes")
	if err != nil {
		return nil, errors.New(strings.TrimSpace(stderr))
	}
	var branches []BranchInfo
	for _, line := range strings.Split(strings.TrimRight(out, "\n"), "\n") {
		if line == "" {
			continue
		}
		parts := strings.SplitN(line, "|", 8)
		if len(parts) < 8 {
			continue
		}
		branches = append(branches, BranchInfo{
			Current:   parts[0] == "*",
			Name:      parts[1],
			FullName:  parts[2],
			Hash:      parts[3],
			Remote:    strings.HasPrefix(parts[2], "refs/remotes/"),
			Upstream:  parts[4],
			Subject:   parts[5],
			Committer: parts[6],
			RelDate:   parts[7],
		})
	}
	return branches, nil
}

func (e *Engine) Checkout(dir, branch string, create bool) (string, error) {
	args := []string{"checkout"}
	if create {
		args = append(args, "-b")
	}
	args = append(args, branch)
	out, stderr, err := e.run(nil, dir, "", args...)
	if err != nil {
		return "", errors.New(strings.TrimSpace(stderr + "\n" + out))
	}
	return strings.TrimSpace(out + "\n" + stderr), nil
}

func (e *Engine) BranchOp(dir, op, target string) (string, error) {
	var args []string
	switch op {
	case "merge":
		args = []string{"merge", target}
	case "rebase":
		args = []string{"rebase", target}
	case "cherry-pick":
		args = []string{"cherry-pick", target}
	case "delete":
		args = []string{"branch", "-d", target}
	case "force-delete":
		args = []string{"branch", "-D", target}
	case "fetch":
		args = []string{"fetch", "--all", "--prune"}
	case "pull":
		args = []string{"pull"}
	case "push":
		args = []string{"push"}
	default:
		return "", fmt.Errorf("unsupported git op: %s", op)
	}
	out, stderr, err := e.run(nil, dir, "", args...)
	if err != nil {
		return "", errors.New(strings.TrimSpace(stderr + "\n" + out))
	}
	return strings.TrimSpace(out + "\n" + stderr), nil
}

func (e *Engine) Log(dir string, limit int, filePath string, search string) ([]CommitInfo, error) {
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	sep := "\x1f"
	rec := "\x1e"
	format := strings.Join([]string{"%H", "%h", "%P", "%an", "%ae", "%aI", "%ar", "%s", "%D"}, sep) + rec
	args := []string{"log", fmt.Sprintf("-n%d", limit), "--topo-order", "--format=" + format}
	if filePath == "" {
		args = append(args, "--all")
	}
	if strings.TrimSpace(search) != "" {
		args = append(args, "--grep="+search, "-i")
	}
	if filePath != "" {
		args = append(args, "--follow", "--", filePath)
	}
	out, stderr, err := e.run(nil, dir, "", args...)
	if err != nil {
		if strings.Contains(stderr, "does not have any commits yet") {
			return []CommitInfo{}, nil
		}
		return nil, errors.New(strings.TrimSpace(stderr))
	}
	var commits []CommitInfo
	for _, raw := range strings.Split(out, rec) {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			continue
		}
		parts := strings.Split(raw, sep)
		if len(parts) < 9 {
			continue
		}
		var parents []string
		if strings.TrimSpace(parts[2]) != "" {
			parents = strings.Fields(parts[2])
		}
		var refs []string
		if strings.TrimSpace(parts[8]) != "" {
			for _, r := range strings.Split(parts[8], ",") {
				r = strings.TrimSpace(r)
				if r != "" {
					refs = append(refs, r)
				}
			}
		}
		commits = append(commits, CommitInfo{
			Hash:      parts[0],
			ShortHash: parts[1],
			Parents:   parents,
			Author:    parts[3],
			Email:     parts[4],
			Date:      parts[5],
			RelDate:   parts[6],
			Subject:   parts[7],
			Refs:      refs,
		})
	}
	return commits, nil
}

func (e *Engine) CommitFiles(dir, hash string) ([]CommitFile, error) {
	out, stderr, err := e.run(nil, dir, "", "show", "--numstat", "--name-status", "--format=", hash)
	if err != nil {
		return nil, errors.New(strings.TrimSpace(stderr))
	}
	statMap := map[string][2]int{}
	outNum, _, _ := e.run(nil, dir, "", "show", "--numstat", "--format=", hash)
	for _, l := range strings.Split(strings.TrimRight(outNum, "\n"), "\n") {
		fields := strings.Split(l, "\t")
		if len(fields) >= 3 {
			a, _ := strconv.Atoi(fields[0])
			d, _ := strconv.Atoi(fields[1])
			statMap[fields[2]] = [2]int{a, d}
		}
	}
	_ = out
	outStatus, stderr, err := e.run(nil, dir, "", "show", "--name-status", "--format=", hash)
	if err != nil {
		return nil, errors.New(strings.TrimSpace(stderr))
	}
	var files []CommitFile
	for _, l := range strings.Split(strings.TrimRight(outStatus, "\n"), "\n") {
		if l == "" {
			continue
		}
		fields := strings.Split(l, "\t")
		if len(fields) < 2 {
			continue
		}
		cf := CommitFile{Status: fields[0], Path: fields[1]}
		if len(fields) >= 3 {
			cf.OldPath = fields[1]
			cf.Path = fields[2]
		}
		if st, ok := statMap[cf.Path]; ok {
			cf.Adds = st[0]
			cf.Dels = st[1]
		}
		files = append(files, cf)
	}
	return files, nil
}

func (e *Engine) CommitFileDiff(dir, hash, relPath string) (*FileDiff, error) {
	orig, _ := e.ShowFileAtRef(dir, hash+"^", relPath)
	mod, _ := e.ShowFileAtRef(dir, hash, relPath)
	unified, _, _ := e.run(nil, dir, "", "show", hash, "--", relPath)
	hunks, adds, dels := parseHunks(relPath, unified)
	return &FileDiff{
		Path:      relPath,
		Original:  orig,
		Modified:  mod,
		Unified:   unified,
		Hunks:     hunks,
		Additions: adds,
		Deletions: dels,
	}, nil
}

func (e *Engine) Blame(dir, relPath string) ([]BlameLine, error) {
	out, stderr, err := e.run(nil, dir, "", "blame", "--line-porcelain", "--", relPath)
	if err != nil {
		// If file is untracked or repo has no HEAD commit yet, return uncommitted blame lines so gutter click always works!
		full := filepath.Join(dir, filepath.FromSlash(relPath))
		if filepath.IsAbs(relPath) {
			full = relPath
		}
		if b, rErr := os.ReadFile(full); rErr == nil {
			now := time.Now()
			dateStr := now.Format("2006-01-02 15:04:05")
			lineCount := strings.Count(string(b), "\n") + 1
			res := make([]BlameLine, 0, lineCount)
			for i := 1; i <= lineCount; i++ {
				res = append(res, BlameLine{
					Line:        i,
					Hash:        "local",
					FullHash:    "",
					Author:      "本地未提交 (Uncommitted)",
					Time:        now.Unix(),
					DateStr:     dateStr,
					Summary:     "新建或尚未纳入 Git 版本控制的文件",
					Uncommitted: true,
				})
			}
			return res, nil
		}
		return nil, errors.New(strings.TrimSpace(stderr))
	}
	var res []BlameLine
	lines := strings.Split(out, "\n")
	var cur BlameLine
	for _, l := range lines {
		if strings.HasPrefix(l, "\t") {
			if cur.Time > 0 {
				cur.DateStr = time.Unix(cur.Time, 0).Format("2006-01-02 15:04:05")
			}
			if strings.HasPrefix(cur.FullHash, "00000000") {
				cur.Uncommitted = true
				cur.Hash = "local"
				cur.Author = "本地未提交 (Not Committed Yet)"
				if cur.Summary == "" || cur.Summary == "Not Committed Yet" {
					cur.Summary = "当前工作区尚未提交的修改"
				}
			}
			res = append(res, cur)
			cur = BlameLine{}
			continue
		}
		if cur.Hash == "" && len(l) >= 40 {
			fields := strings.Fields(l)
			if len(fields) >= 3 && len(fields[0]) == 40 {
				cur.FullHash = fields[0]
				cur.Hash = fields[0][:8]
				cur.Line, _ = strconv.Atoi(fields[2])
			}
			continue
		}
		if strings.HasPrefix(l, "author ") {
			cur.Author = strings.TrimPrefix(l, "author ")
		} else if strings.HasPrefix(l, "author-mail ") {
			cur.Email = strings.Trim(strings.TrimPrefix(l, "author-mail "), "<> ")
		} else if strings.HasPrefix(l, "author-time ") {
			cur.Time, _ = strconv.ParseInt(strings.TrimPrefix(l, "author-time "), 10, 64)
		} else if strings.HasPrefix(l, "summary ") {
			cur.Summary = strings.TrimPrefix(l, "summary ")
		}
	}
	return res, nil
}

func (e *Engine) GetUserConfig(dir string) map[string]string {
	name, _, _ := e.run(nil, dir, "", "config", "user.name")
	email, _, _ := e.run(nil, dir, "", "config", "user.email")
	ver, _, _ := e.run(nil, dir, "", "--version")
	return map[string]string{
		"userName":  strings.TrimSpace(name),
		"userEmail": strings.TrimSpace(email),
		"version":   strings.TrimSpace(ver),
		"gitBin":    e.gitExe(),
	}
}

func (e *Engine) SetUserConfig(dir, userName, userEmail string, global bool) error {
	scope := "--local"
	if global || strings.TrimSpace(dir) == "" {
		scope = "--global"
	}
	if strings.TrimSpace(userName) != "" {
		if _, stderr, err := e.run(nil, dir, "", "config", scope, "user.name", strings.TrimSpace(userName)); err != nil {
			return errors.New(strings.TrimSpace(stderr))
		}
	}
	if strings.TrimSpace(userEmail) != "" {
		if _, stderr, err := e.run(nil, dir, "", "config", scope, "user.email", strings.TrimSpace(userEmail)); err != nil {
			return errors.New(strings.TrimSpace(stderr))
		}
	}
	return nil
}

func (e *Engine) StashList(dir string) ([]StashEntry, error) {
	out, _, err := e.run(nil, dir, "", "stash", "list", "--format=%gd|%gs|%cr")
	if err != nil {
		return []StashEntry{}, nil
	}
	var list []StashEntry
	for _, l := range strings.Split(strings.TrimRight(out, "\n"), "\n") {
		if l == "" {
			continue
		}
		p := strings.SplitN(l, "|", 3)
		if len(p) == 3 {
			list = append(list, StashEntry{Ref: p[0], Message: p[1], Date: p[2]})
		}
	}
	return list, nil
}

func (e *Engine) StashOp(dir, op, ref, message string) (string, error) {
	var args []string
	switch op {
	case "save":
		args = []string{"stash", "push", "-u"}
		if strings.TrimSpace(message) != "" {
			args = append(args, "-m", message)
		}
	case "apply":
		args = []string{"stash", "apply", ref}
	case "pop":
		args = []string{"stash", "pop", ref}
	case "drop":
		args = []string{"stash", "drop", ref}
	case "branch":
		branchName := strings.TrimSpace(message)
		if branchName == "" {
			return "", errors.New("branch name is required for stash branch")
		}
		args = []string{"stash", "branch", branchName}
		if strings.TrimSpace(ref) != "" {
			args = append(args, strings.TrimSpace(ref))
		}
	default:
		return "", fmt.Errorf("unknown stash op: %s", op)
	}
	out, stderr, err := e.run(nil, dir, "", args...)
	if err != nil {
		return "", errors.New(strings.TrimSpace(stderr + "\n" + out))
	}
	return strings.TrimSpace(out + "\n" + stderr), nil
}

func (e *Engine) ConflictVersions(dir, relPath string) (*ConflictData, error) {
	root, ok := e.RepoRoot(dir)
	if !ok {
		return nil, errors.New("not a git repo")
	}
	base, _ := e.ShowFileAtRef(root, ":1", relPath)
	ours, _ := e.ShowFileAtRef(root, ":2", relPath)
	theirs, _ := e.ShowFileAtRef(root, ":3", relPath)
	mergedBytes, _ := os.ReadFile(filepath.Join(root, filepath.FromSlash(relPath)))
	merged := string(mergedBytes)
	return &ConflictData{
		Path:   relPath,
		Base:   base,
		Ours:   ours,
		Theirs: theirs,
		Merged: merged,
		Hunks:  ParseConflictHunks(merged),
	}, nil
}

func (e *Engine) ResolveConflict(dir, relPath, resolvedContent string) error {
	root, ok := e.RepoRoot(dir)
	if !ok {
		return errors.New("not a git repo")
	}
	full := filepath.Join(root, filepath.FromSlash(relPath))
	if err := os.WriteFile(full, []byte(resolvedContent), 0644); err != nil {
		return err
	}
	return e.Stage(root, []string{relPath})
}
