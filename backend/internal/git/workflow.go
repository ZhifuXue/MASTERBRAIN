package git

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// ==================== IN-PROGRESS MERGE / REBASE / CHERRY-PICK STATE ====================

func (e *Engine) gitDirPath(repoRoot string) string {
	out, _, err := e.run(nil, repoRoot, "", "rev-parse", "--git-dir")
	if err == nil {
		gd := strings.TrimSpace(out)
		if filepath.IsAbs(gd) {
			return gd
		}
		return filepath.Join(repoRoot, gd)
	}
	return filepath.Join(repoRoot, ".git")
}

func (e *Engine) DetectInProgressState(repoRoot string) (state string, mergeMsg string) {
	gd := e.gitDirPath(repoRoot)
	if _, err := os.Stat(filepath.Join(gd, "MERGE_HEAD")); err == nil {
		state = "MERGE"
		if b, err := os.ReadFile(filepath.Join(gd, "MERGE_MSG")); err == nil {
			mergeMsg = strings.TrimSpace(string(b))
		}
		return state, mergeMsg
	}
	if _, err := os.Stat(filepath.Join(gd, "rebase-merge")); err == nil {
		return "REBASE", ""
	}
	if _, err := os.Stat(filepath.Join(gd, "rebase-apply")); err == nil {
		return "REBASE", ""
	}
	if _, err := os.Stat(filepath.Join(gd, "CHERRY_PICK_HEAD")); err == nil {
		if b, err := os.ReadFile(filepath.Join(gd, "MERGE_MSG")); err == nil {
			mergeMsg = strings.TrimSpace(string(b))
		}
		return "CHERRY-PICK", mergeMsg
	}
	if _, err := os.Stat(filepath.Join(gd, "REVERT_HEAD")); err == nil {
		if b, err := os.ReadFile(filepath.Join(gd, "MERGE_MSG")); err == nil {
			mergeMsg = strings.TrimSpace(string(b))
		}
		return "REVERT", mergeMsg
	}
	return "", ""
}

// ==================== HUNK-BY-HUNK CONFLICT PARSER ====================

// ParseConflictHunks parses Git conflict markers (<<<<<<< / ||||||| / ======= / >>>>>>>)
// so the 3-Way UI can offer per-hunk Accept Left / Accept Right / Accept Both controls.
func ParseConflictHunks(mergedText string) []ConflictHunk {
	lines := strings.Split(strings.ReplaceAll(mergedText, "\r\n", "\n"), "\n")
	var hunks []ConflictHunk
	id := 1
	i := 0
	for i < len(lines) {
		if strings.HasPrefix(lines[i], "<<<<<<<") {
			start := i
			oursLabel := strings.TrimSpace(strings.TrimPrefix(lines[i], "<<<<<<<"))
			if oursLabel == "" {
				oursLabel = "Current (Ours)"
			}
			var ours, base, theirs []string
			section := "ours"
			theirsLabel := "Incoming (Theirs)"
			i++
			for i < len(lines) {
				if strings.HasPrefix(lines[i], "|||||||") && section == "ours" {
					section = "base"
					i++
					continue
				}
				if strings.HasPrefix(lines[i], "=======") && (section == "ours" || section == "base") {
					section = "theirs"
					i++
					continue
				}
				if strings.HasPrefix(lines[i], ">>>>>>>") && section == "theirs" {
					lbl := strings.TrimSpace(strings.TrimPrefix(lines[i], ">>>>>>>"))
					if lbl != "" {
						theirsLabel = lbl
					}
					hunks = append(hunks, ConflictHunk{
						ID:          id,
						StartLine:   start,
						EndLine:     i,
						OursLabel:   oursLabel,
						TheirsLabel: theirsLabel,
						OursLines:   ours,
						BaseLines:   base,
						TheirsLines: theirs,
					})
					id++
					i++
					break
				}
				switch section {
				case "ours":
					ours = append(ours, lines[i])
				case "base":
					base = append(base, lines[i])
				case "theirs":
					theirs = append(theirs, lines[i])
				}
				i++
			}
			continue
		}
		i++
	}
	if hunks == nil {
		hunks = []ConflictHunk{}
	}
	return hunks
}

// ==================== SMART CHECKOUT & STRUCTURED BRANCH OPS ====================

type CheckoutResult struct {
	OK           bool   `json:"ok"`
	Output       string `json:"output"`
	DirtyTree    bool   `json:"dirtyTree,omitempty"`
	Stashed      bool   `json:"stashed,omitempty"`
	PopConflict  bool   `json:"popConflict,omitempty"`
	ErrorMessage string `json:"errorMessage,omitempty"`
}

func (e *Engine) SmartCheckout(dir, branch string, create bool, startPoint string, smartStash bool, force bool) CheckoutResult {
	branch = strings.TrimSpace(branch)
	if branch == "" {
		return CheckoutResult{OK: false, ErrorMessage: "branch name is required"}
	}
	args := []string{"checkout"}
	if force {
		args = append(args, "--force")
	}
	if create {
		args = append(args, "-b", branch)
		if strings.TrimSpace(startPoint) != "" {
			args = append(args, strings.TrimSpace(startPoint))
		}
	} else {
		// Handle checking out remote tracking branches cleanly (e.g. origin/feat-x -> feat-x)
		if strings.HasPrefix(branch, "origin/") {
			localName := strings.TrimPrefix(branch, "origin/")
			// Check if local branch already exists
			if _, _, err := e.run(nil, dir, "", "show-ref", "--verify", "--quiet", "refs/heads/"+localName); err == nil {
				args = append(args, localName)
			} else {
				args = append(args, "-t", branch)
			}
		} else {
			args = append(args, branch)
		}
	}

	if smartStash {
		st, _ := e.Status(dir)
		hasDirty := st != nil && len(st.Files) > 0
		stashed := false
		if hasDirty {
			msg := fmt.Sprintf("JetLite Smart Checkout -> %s", branch)
			if _, stderr, err := e.run(nil, dir, "", "stash", "push", "-u", "-m", msg); err != nil {
				return CheckoutResult{OK: false, ErrorMessage: "自动暂存失败: " + strings.TrimSpace(stderr)}
			}
			stashed = true
		}
		out, stderr, err := e.run(nil, dir, "", args...)
		if err != nil {
			if stashed {
				_, _, _ = e.run(nil, dir, "", "stash", "pop")
			}
			return CheckoutResult{OK: false, ErrorMessage: strings.TrimSpace(stderr + "\n" + out)}
		}
		if stashed {
			popOut, popErr, errPop := e.run(nil, dir, "", "stash", "pop")
			if errPop != nil {
				return CheckoutResult{
					OK:          true,
					Stashed:     true,
					PopConflict: true,
					Output:      fmt.Sprintf("已切换至 %s，恢复暂存改动时发生冲突，请使用三路冲突解决器处理。\n%s", branch, strings.TrimSpace(popOut+"\n"+popErr)),
				}
			}
			return CheckoutResult{
				OK:      true,
				Stashed: true,
				Output:  fmt.Sprintf("Smart Checkout 成功：已自动暂存 → 切换至 %s → 还原本地改动", branch),
			}
		}
		return CheckoutResult{OK: true, Output: strings.TrimSpace(out + "\n" + stderr)}
	}

	out, stderr, err := e.run(nil, dir, "", args...)
	if err != nil {
		combined := strings.TrimSpace(stderr + "\n" + out)
		lower := strings.ToLower(combined)
		dirty := strings.Contains(lower, "would be overwritten") ||
			strings.Contains(lower, "please commit your changes or stash them") ||
			strings.Contains(lower, "untracked working tree files")
		return CheckoutResult{
			OK:           false,
			DirtyTree:    dirty,
			ErrorMessage: combined,
		}
	}
	return CheckoutResult{OK: true, Output: strings.TrimSpace(out + "\n" + stderr)}
}

type OpResult struct {
	OK           bool     `json:"ok"`
	Output       string   `json:"output"`
	HasConflicts bool     `json:"hasConflicts,omitempty"`
	PushRejected bool     `json:"pushRejected,omitempty"`
	NoUpstream   bool     `json:"noUpstream,omitempty"`
	ConflictList []string `json:"conflictList,omitempty"`
	ErrorMessage string   `json:"errorMessage,omitempty"`
}

func (e *Engine) RunSmartOp(dir, op, target, newName string) OpResult {
	var args []string
	switch op {
	case "merge":
		args = []string{"merge", target}
	case "merge-no-ff":
		args = []string{"merge", "--no-ff", target}
	case "abort-merge":
		args = []string{"merge", "--abort"}
	case "continue-merge":
		args = []string{"commit", "--no-edit"}
	case "rebase":
		args = []string{"rebase", target}
	case "abort-rebase":
		args = []string{"rebase", "--abort"}
	case "continue-rebase":
		// Use GIT_EDITOR=true equivalent via -c core.editor=true so rebase --continue never hangs waiting for TTY editor!
		args = []string{"-c", "core.editor=true", "rebase", "--continue"}
	case "skip-rebase":
		args = []string{"rebase", "--skip"}
	case "cherry-pick":
		args = []string{"cherry-pick", target}
	case "abort-cherry-pick":
		args = []string{"cherry-pick", "--abort"}
	case "continue-cherry-pick":
		args = []string{"-c", "core.editor=true", "cherry-pick", "--continue"}
	case "revert":
		if strings.TrimSpace(target) == "" {
			return OpResult{OK: false, ErrorMessage: "commit hash is required for revert"}
		}
		args = []string{"revert", "--no-edit", strings.TrimSpace(target)}
	case "abort-revert":
		args = []string{"revert", "--abort"}
	case "continue-revert":
		args = []string{"-c", "core.editor=true", "revert", "--continue"}
	case "reset-soft":
		if strings.TrimSpace(target) == "" {
			return OpResult{OK: false, ErrorMessage: "target revision is required for reset"}
		}
		args = []string{"reset", "--soft", strings.TrimSpace(target)}
	case "reset-mixed":
		if strings.TrimSpace(target) == "" {
			return OpResult{OK: false, ErrorMessage: "target revision is required for reset"}
		}
		args = []string{"reset", "--mixed", strings.TrimSpace(target)}
	case "reset-hard":
		if strings.TrimSpace(target) == "" {
			return OpResult{OK: false, ErrorMessage: "target revision is required for reset"}
		}
		args = []string{"reset", "--hard", strings.TrimSpace(target)}
	case "rename":
		args = []string{"branch", "-m", target, newName}
	case "delete":
		args = []string{"branch", "-d", target}
	case "force-delete":
		args = []string{"branch", "-D", target}
	case "fetch":
		args = []string{"fetch", "--all", "--prune"}
	case "pull":
		args = []string{"pull"}
	case "pull-rebase":
		args = []string{"pull", "--rebase"}
	case "push":
		args = []string{"push"}
	case "push-set-upstream":
		args = []string{"push", "-u", "origin", "HEAD"}
	case "push-force-lease":
		args = []string{"push", "--force-with-lease"}
	default:
		return OpResult{OK: false, ErrorMessage: "unsupported git op: " + op}
	}

	out, stderr, err := e.run(nil, dir, "", args...)
	combined := strings.TrimSpace(out + "\n" + stderr)
	if err == nil {
		return OpResult{OK: true, Output: combined}
	}

	// Inspect structured failure reasons so UI can show IntelliJ-grade 1-click recovery actions!
	lower := strings.ToLower(combined)
	st, _ := e.Status(dir)
	var conflicts []string
	if st != nil {
		for _, f := range st.Files {
			if f.Conflicted {
				conflicts = append(conflicts, f.Path)
			}
		}
	}
	hasConflicts := len(conflicts) > 0 || strings.Contains(lower, "conflict") || strings.Contains(lower, "fix conflicts")
	pushRejected := (op == "push" || op == "push-set-upstream") && (strings.Contains(lower, "non-fast-forward") ||
		strings.Contains(lower, "fetch first") ||
		strings.Contains(lower, "rejected") ||
		strings.Contains(lower, "updates were rejected"))
	noUpstream := op == "push" && (strings.Contains(lower, "no upstream branch") || strings.Contains(lower, "has no upstream"))

	return OpResult{
		OK:           false,
		Output:       combined,
		HasConflicts: hasConflicts,
		PushRejected: pushRejected,
		NoUpstream:   noUpstream,
		ConflictList: conflicts,
		ErrorMessage: combined,
	}
}

// ==================== COMPARE BRANCHES (IntelliJ: Compare with Branch) ====================

type BranchCompareReport struct {
	CurrentBranch        string       `json:"currentBranch"`
	TargetBranch         string       `json:"targetBranch"`
	CommitsOnlyInTarget  []CommitInfo `json:"commitsOnlyInTarget"`
	CommitsOnlyInCurrent []CommitInfo `json:"commitsOnlyInCurrent"`
	ChangedFiles         []CommitFile `json:"changedFiles"`
}

func (e *Engine) logRange(dir, revRange string, limit int) []CommitInfo {
	sep := "\x1f"
	rec := "\x1e"
	format := strings.Join([]string{"%H", "%h", "%P", "%an", "%ae", "%aI", "%ar", "%s", "%D"}, sep) + rec
	out, _, err := e.run(nil, dir, "", "log", fmt.Sprintf("-n%d", limit), "--format="+format, revRange)
	if err != nil {
		return []CommitInfo{}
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
		commits = append(commits, CommitInfo{
			Hash:      parts[0],
			ShortHash: parts[1],
			Parents:   parents,
			Author:    parts[3],
			Email:     parts[4],
			Date:      parts[5],
			RelDate:   parts[6],
			Subject:   parts[7],
		})
	}
	if commits == nil {
		commits = []CommitInfo{}
	}
	return commits
}

func (e *Engine) CompareBranches(dir, target string) (*BranchCompareReport, error) {
	root, ok := e.RepoRoot(dir)
	if !ok {
		return nil, errors.New("not a git repository")
	}
	target = strings.TrimSpace(target)
	if target == "" {
		return nil, errors.New("target branch is required")
	}
	curOut, _, _ := e.run(nil, root, "", "rev-parse", "--abbrev-ref", "HEAD")
	curBranch := strings.TrimSpace(curOut)
	if curBranch == "" {
		curBranch = "HEAD"
	}

	onlyInTarget := e.logRange(root, "HEAD.."+target, 100)
	onlyInCurrent := e.logRange(root, target+"..HEAD", 100)

	// Diff files between target and current HEAD
	statMap := map[string][2]int{}
	outNum, _, _ := e.run(nil, root, "", "diff", "--numstat", target, "HEAD")
	for _, l := range strings.Split(strings.TrimRight(outNum, "\n"), "\n") {
		fields := strings.Split(l, "\t")
		if len(fields) >= 3 {
			a, _ := strconv.Atoi(fields[0])
			d, _ := strconv.Atoi(fields[1])
			statMap[fields[2]] = [2]int{a, d}
		}
	}
	outStatus, stderr, err := e.run(nil, root, "", "diff", "--name-status", target, "HEAD")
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
	if files == nil {
		files = []CommitFile{}
	}
	return &BranchCompareReport{
		CurrentBranch:        curBranch,
		TargetBranch:         target,
		CommitsOnlyInTarget:  onlyInTarget,
		CommitsOnlyInCurrent: onlyInCurrent,
		ChangedFiles:         files,
	}, nil
}

func (e *Engine) BranchFileDiff(dir, target, relPath string) (*FileDiff, error) {
	root, ok := e.RepoRoot(dir)
	if !ok {
		return nil, errors.New("not a git repository")
	}
	orig, _ := e.ShowFileAtRef(root, target, relPath)
	mod, _ := e.ShowFileAtRef(root, "HEAD", relPath)
	unified, _, _ := e.run(nil, root, "", "diff", target, "HEAD", "--", relPath)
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

// ==================== RICH STASH PREVIEW & BRANCH CREATION ====================

func (e *Engine) StashFiles(dir, ref string) ([]CommitFile, error) {
	if strings.TrimSpace(ref) == "" {
		ref = "stash@{0}"
	}
	statMap := map[string][2]int{}
	outNum, _, _ := e.run(nil, dir, "", "stash", "show", "--include-untracked", "--numstat", ref)
	for _, l := range strings.Split(strings.TrimRight(outNum, "\n"), "\n") {
		fields := strings.Split(l, "\t")
		if len(fields) >= 3 {
			a, _ := strconv.Atoi(fields[0])
			d, _ := strconv.Atoi(fields[1])
			statMap[fields[2]] = [2]int{a, d}
		}
	}
	outStatus, stderr, err := e.run(nil, dir, "", "stash", "show", "--include-untracked", "--name-status", ref)
	if err != nil {
		return nil, errors.New(strings.TrimSpace(stderr))
	}
	seen := map[string]bool{}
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
		seen[cf.Path] = true
		files = append(files, cf)
	}
	// Also inspect ref^3 (untracked files saved by git stash push -u) for older Git compatibility
	if _, _, err3 := e.run(nil, dir, "", "rev-parse", "--verify", "--quiet", ref+"^3"); err3 == nil {
		outUntracked, _, _ := e.run(nil, dir, "", "ls-tree", "-r", "--name-only", ref+"^3")
		for _, p := range strings.Split(strings.TrimRight(outUntracked, "\n"), "\n") {
			p = strings.TrimSpace(p)
			if p == "" || seen[p] {
				continue
			}
			seen[p] = true
			files = append(files, CommitFile{Status: "A", Path: p})
		}
	}
	if files == nil {
		files = []CommitFile{}
	}
	return files, nil
}

func (e *Engine) StashFileDiff(dir, ref, relPath string) (*FileDiff, error) {
	if strings.TrimSpace(ref) == "" {
		ref = "stash@{0}"
	}
	orig, _ := e.ShowFileAtRef(dir, ref+"^1", relPath)
	mod, err := e.ShowFileAtRef(dir, ref, relPath)
	if err != nil {
		// Untracked files saved with stash -u live in the 3rd parent (ref^3)!
		mod, _ = e.ShowFileAtRef(dir, ref+"^3", relPath)
	}
	unified, _, _ := e.run(nil, dir, "", "diff", ref+"^1", ref, "--", relPath)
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

// ==================== CLONE / PULL PROJECT FROM VERSION CONTROL ====================

type CloneRequest struct {
	URL               string `json:"url"`
	ParentDir         string `json:"parentDir"`
	DirName           string `json:"dirName"`
	TargetDir         string `json:"targetDir"`
	Branch            string `json:"branch"`
	Depth             int    `json:"depth"`
	RecurseSubmodules bool   `json:"recurseSubmodules"`
	AuthUser          string `json:"authUser"`
	AuthToken         string `json:"authToken"`
	PullIfExists      bool   `json:"pullIfExists"`
}

type CloneResult struct {
	OK            bool   `json:"ok"`
	Action        string `json:"action"` // "cloned", "pulled", "opened"
	TargetDir     string `json:"targetDir"`
	RepoName      string `json:"repoName"`
	Branch        string `json:"branch"`
	Output        string `json:"output"`
	AlreadyExists bool   `json:"alreadyExists,omitempty"`
	IsGitRepo     bool   `json:"isGitRepo,omitempty"`
	ErrorMessage  string `json:"errorMessage,omitempty"`
}

func DeriveRepoDirName(rawURL string) string {
	u := strings.TrimSpace(rawURL)
	if idx := strings.IndexAny(u, "?#"); idx >= 0 {
		u = u[:idx]
	}
	u = strings.TrimRight(u, `/\`)
	if strings.HasSuffix(strings.ToLower(u), ".git") {
		u = u[:len(u)-4]
	}
	u = strings.TrimRight(u, `/\`)
	lastSep := strings.LastIndexAny(u, `/\:`)
	name := u
	if lastSep >= 0 && lastSep+1 < len(u) {
		name = u[lastSep+1:]
	}
	// Strip unsafe filesystem chars across Windows/macOS/Linux
	var clean strings.Builder
	for _, r := range name {
		switch r {
		case '<', '>', ':', '"', '/', '\\', '|', '?', '*':
			clean.WriteRune('-')
		default:
			if r >= 32 {
				clean.WriteRune(r)
			}
		}
	}
	res := strings.Trim(clean.String(), " .")
	if res == "" {
		return "cloned-project"
	}
	return res
}

func sanitizeGitSecret(text, secret string) string {
	if secret == "" || text == "" {
		return text
	}
	return strings.ReplaceAll(text, secret, "***")
}

func buildGitAuthConfigArgs(authUser, authToken string) []string {
	tok := strings.TrimSpace(authToken)
	if tok == "" {
		return nil
	}
	usr := strings.TrimSpace(authUser)
	if usr == "" {
		usr = "oauth2"
	}
	b64 := base64.StdEncoding.EncodeToString([]byte(usr + ":" + tok))
	return []string{"-c", "http.extraHeader=Authorization: Basic " + b64}
}

func (e *Engine) CloneOrPullProject(req CloneRequest) (*CloneResult, error) {
	rawURL := strings.TrimSpace(req.URL)
	var target string
	if strings.TrimSpace(req.TargetDir) != "" {
		target = filepath.Clean(filepath.FromSlash(strings.TrimSpace(req.TargetDir)))
	} else {
		if rawURL == "" {
			return nil, errors.New("请输入 Git 仓库地址 (HTTPS / SSH / 本地路径)")
		}
		dirName := strings.TrimSpace(req.DirName)
		if dirName == "" {
			dirName = DeriveRepoDirName(rawURL)
		}
		parent := strings.TrimSpace(req.ParentDir)
		if parent == "" {
			home, _ := os.UserHomeDir()
			if home == "" {
				home = os.TempDir()
			}
			parent = filepath.Join(home, "JetLiteProjects")
		} else {
			parent = filepath.Clean(filepath.FromSlash(parent))
		}
		target = filepath.Join(parent, dirName)
	}

	targetAbs, err := filepath.Abs(target)
	if err != nil {
		return nil, err
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	authArgs := buildGitAuthConfigArgs(req.AuthUser, req.AuthToken)

	// Check if target directory already exists
	if st, statErr := os.Stat(targetAbs); statErr == nil {
		if !st.IsDir() {
			return &CloneResult{
				OK:            false,
				TargetDir:     targetAbs,
				AlreadyExists: true,
				ErrorMessage:  "目标路径已存在同名文件，请更换目标文件夹名称",
			}, nil
		}
		if root, isRepo := e.RepoRoot(targetAbs); isRepo && filepath.Clean(root) == filepath.Clean(targetAbs) {
			if !req.PullIfExists {
				return &CloneResult{
					OK:            false,
					TargetDir:     targetAbs,
					RepoName:      filepath.Base(targetAbs),
					AlreadyExists: true,
					IsGitRepo:     true,
					ErrorMessage:  "目标目录已存在 Git 工程，可点击『直接打开并 Pull 最新代码』",
				}, nil
			}
			// Pull latest changes into existing repository
			var logParts []string
			if br := strings.TrimSpace(req.Branch); br != "" {
				coRes := e.SmartCheckout(targetAbs, br, false, "", true, false)
				if coRes.Output != "" {
					logParts = append(logParts, coRes.Output)
				}
			}
			pullArgs := append([]string{}, authArgs...)
			pullArgs = append(pullArgs, "pull", "--autostash")
			out, stderr, pErr := e.run(ctx, targetAbs, "", pullArgs...)
			combined := sanitizeGitSecret(strings.TrimSpace(out+"\n"+stderr), req.AuthToken)
			if combined != "" {
				logParts = append(logParts, combined)
			}
			rep, _ := e.Status(targetAbs)
			curBr := ""
			if rep != nil {
				curBr = rep.Branch
			}
			if pErr != nil {
				return &CloneResult{
					OK:           false,
					Action:       "pulled",
					TargetDir:    targetAbs,
					RepoName:     filepath.Base(targetAbs),
					Branch:       curBr,
					IsGitRepo:    true,
					Output:       strings.Join(logParts, "\n"),
					ErrorMessage: "Git Pull 遇到错误（例如离线或需解决合并冲突），但您仍可直接打开本地工程",
				}, nil
			}
			return &CloneResult{
				OK:        true,
				Action:    "pulled",
				TargetDir: targetAbs,
				RepoName:  filepath.Base(targetAbs),
				Branch:    curBr,
				IsGitRepo: true,
				Output:    strings.Join(logParts, "\n"),
			}, nil
		}

		// Directory exists and is not a Git repository root — check if empty
		entries, rdErr := os.ReadDir(targetAbs)
		if rdErr == nil && len(entries) > 0 {
			return &CloneResult{
				OK:            false,
				TargetDir:     targetAbs,
				AlreadyExists: true,
				IsGitRepo:     false,
				ErrorMessage:  "目标目录已存在且非空（且不是 Git 仓库），请更换文件夹名称或选择空目录",
			}, nil
		}
	}

	if rawURL == "" {
		return nil, errors.New("请输入 Git 仓库地址 (HTTPS / SSH)")
	}

	parentDir := filepath.Dir(targetAbs)
	if err := os.MkdirAll(parentDir, 0755); err != nil {
		return nil, fmt.Errorf("无法创建父级目录 %s: %w", parentDir, err)
	}

	cloneArgs := append([]string{}, authArgs...)
	cloneArgs = append(cloneArgs, "clone", "--progress")
	if br := strings.TrimSpace(req.Branch); br != "" {
		cloneArgs = append(cloneArgs, "--branch", br)
	}
	if req.Depth > 0 {
		cloneArgs = append(cloneArgs, "--depth", strconv.Itoa(req.Depth))
	}
	if req.RecurseSubmodules {
		cloneArgs = append(cloneArgs, "--recurse-submodules")
	}
	cloneArgs = append(cloneArgs, "--", rawURL, targetAbs)

	out, stderr, cErr := e.run(ctx, parentDir, "", cloneArgs...)
	combined := sanitizeGitSecret(strings.TrimSpace(out+"\n"+stderr), req.AuthToken)
	if cErr != nil {
		msg := combined
		if msg == "" {
			msg = cErr.Error()
		}
		return &CloneResult{
			OK:           false,
			Action:       "cloned",
			TargetDir:    targetAbs,
			RepoName:     filepath.Base(targetAbs),
			Output:       combined,
			ErrorMessage: msg,
		}, nil
	}

	curBr := strings.TrimSpace(req.Branch)
	if rep, sErr := e.Status(targetAbs); sErr == nil && rep != nil && rep.Branch != "" {
		curBr = rep.Branch
	}

	return &CloneResult{
		OK:        true,
		Action:    "cloned",
		TargetDir: targetAbs,
		RepoName:  filepath.Base(targetAbs),
		Branch:    curBr,
		IsGitRepo: true,
		Output:    combined,
	}, nil
}
