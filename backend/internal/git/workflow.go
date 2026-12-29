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
	OK             bool     `json:"ok"`
	Output         string   `json:"output"`
	Command        string   `json:"command,omitempty"`
	Summary        string   `json:"summary,omitempty"`
	UpToDate       bool     `json:"upToDate,omitempty"`
	UpdatedFiles   int      `json:"updatedFiles,omitempty"`
	UpdatedCommits int      `json:"updatedCommits,omitempty"`
	OldHead        string   `json:"oldHead,omitempty"`
	NewHead        string   `json:"newHead,omitempty"`
	HasConflicts   bool     `json:"hasConflicts,omitempty"`
	PushRejected   bool     `json:"pushRejected,omitempty"`
	NoUpstream     bool     `json:"noUpstream,omitempty"`
	ConflictList   []string `json:"conflictList,omitempty"`
	ErrorMessage   string   `json:"errorMessage,omitempty"`
}

// PullOptions mirrors IntelliJ IDEA's "Pull Changes" dialog options.
type PullOptions struct {
	Remote                  string `json:"remote"`
	Branch                  string `json:"branch"`
	Strategy                string `json:"strategy"` // "merge" | "rebase" | "ff-only"
	Rebase                  bool   `json:"rebase"`
	FFOnly                  bool   `json:"ffOnly"`
	NoCommit                bool   `json:"noCommit"`
	NoFF                    bool   `json:"noFF"`
	Squash                  bool   `json:"squash"`
	Autostash               bool   `json:"autostash"`
	Prune                   bool   `json:"prune"`
	Tags                    bool   `json:"tags"`
	NoTags                  bool   `json:"noTags"`
	NoVerify                bool   `json:"noVerify"`
	AllowUnrelatedHistories bool   `json:"allowUnrelatedHistories"`
	StrategyOption          string `json:"strategyOption"` // "" | "ours" | "theirs"
}

func isValidGitRefArg(v string) bool {
	if v == "" {
		return true
	}
	if strings.HasPrefix(v, "-") {
		return false
	}
	if strings.ContainsAny(v, " \t\r\n\x00") {
		return false
	}
	return true
}

func (e *Engine) headRev(dir string) (full string, short string) {
	if out, _, err := e.run(nil, dir, "", "rev-parse", "HEAD"); err == nil {
		full = strings.TrimSpace(out)
		if len(full) >= 7 {
			short = full[:7]
		} else {
			short = full
		}
	}
	return full, short
}

func (e *Engine) computeHeadDelta(dir, oldFull, newFull string) (commits int, files int) {
	if oldFull == "" || newFull == "" || oldFull == newFull {
		return 0, 0
	}
	if out, _, err := e.run(nil, dir, "", "rev-list", "--count", oldFull+".."+newFull); err == nil {
		if n, convErr := strconv.Atoi(strings.TrimSpace(out)); convErr == nil {
			commits = n
		}
	}
	if out, _, err := e.run(nil, dir, "", "diff", "--name-only", oldFull+".."+newFull); err == nil {
		for _, ln := range strings.Split(out, "\n") {
			if strings.TrimSpace(ln) != "" {
				files++
			}
		}
	}
	return commits, files
}

func conciseGitErrorSummary(fallback, combined string) string {
	for _, raw := range strings.Split(combined, "\n") {
		ln := strings.TrimSpace(raw)
		if ln == "" {
			continue
		}
		lower := strings.ToLower(ln)
		if strings.HasPrefix(lower, "fatal:") || strings.HasPrefix(lower, "error:") {
			return ln
		}
	}
	for _, raw := range strings.Split(combined, "\n") {
		ln := strings.TrimSpace(raw)
		if ln != "" {
			if len(ln) > 140 {
				return ln[:140] + "…"
			}
			return ln
		}
	}
	return fallback
}

func (e *Engine) PullWithOptions(dir string, opts PullOptions) OpResult {
	remote := strings.TrimSpace(opts.Remote)
	branch := strings.TrimSpace(opts.Branch)

	if !isValidGitRefArg(remote) {
		return OpResult{OK: false, Summary: "Invalid remote name", ErrorMessage: "invalid remote name: " + remote}
	}
	if !isValidGitRefArg(branch) {
		return OpResult{OK: false, Summary: "Invalid branch name", ErrorMessage: "invalid branch name: " + branch}
	}

	if branch != "" {
		branch = strings.TrimPrefix(branch, "refs/heads/")
		if remote != "" {
			branch = strings.TrimPrefix(branch, "refs/remotes/"+remote+"/")
			branch = strings.TrimPrefix(branch, remote+"/")
		}
	}

	strategy := strings.ToLower(strings.TrimSpace(opts.Strategy))
	if strategy == "" {
		switch {
		case opts.Rebase:
			strategy = "rebase"
		case opts.FFOnly:
			strategy = "ff-only"
		default:
			strategy = "merge"
		}
	}
	if strategy != "merge" && strategy != "rebase" && strategy != "ff-only" {
		return OpResult{OK: false, Summary: "Unsupported pull strategy", ErrorMessage: "unsupported pull strategy: " + strategy}
	}

	args := []string{"pull"}
	switch strategy {
	case "rebase":
		args = append(args, "--rebase")
	case "ff-only":
		args = append(args, "--ff-only")
	default:
		args = append(args, "--no-rebase")
	}

	// Universal options supported across pull strategies
	if opts.Autostash {
		args = append(args, "--autostash")
	}
	if opts.Prune {
		args = append(args, "--prune")
	}
	if opts.Tags && !opts.NoTags {
		args = append(args, "--tags")
	} else if opts.NoTags {
		args = append(args, "--no-tags")
	}

	// Merge-only / non-rebase options
	if strategy != "rebase" {
		if opts.NoCommit {
			args = append(args, "--no-commit")
		}
		if opts.AllowUnrelatedHistories {
			args = append(args, "--allow-unrelated-histories")
		}
		if opts.NoVerify {
			args = append(args, "--no-verify")
		}
	}
	if strategy == "merge" {
		if opts.NoFF && !opts.Squash {
			args = append(args, "--no-ff")
		}
		if opts.Squash {
			args = append(args, "--squash")
		}
		stratOpt := strings.ToLower(strings.TrimSpace(opts.StrategyOption))
		if stratOpt == "ours" || stratOpt == "theirs" {
			args = append(args, "-X", stratOpt)
		}
	}

	if remote != "" {
		args = append(args, remote)
		if branch != "" {
			args = append(args, branch)
		}
	} else if branch != "" {
		args = append(args, "origin", branch)
	}

	cmdStr := "git " + strings.Join(args, " ")
	oldFull, oldShort := e.headRev(dir)
	out, stderr, err := e.run(nil, dir, "", args...)
	combined := strings.TrimSpace(out + "\n" + stderr)
	lower := strings.ToLower(combined)

	if err == nil {
		newFull, newShort := e.headRev(dir)
		commits, files := e.computeHeadDelta(dir, oldFull, newFull)
		if (opts.NoCommit || opts.Squash) && files == 0 {
			if stOut, _, stErr := e.run(nil, dir, "", "diff", "--cached", "--name-only"); stErr == nil {
				for _, ln := range strings.Split(stOut, "\n") {
					if strings.TrimSpace(ln) != "" {
						files++
					}
				}
			}
		}
		upToDate := strings.Contains(lower, "already up to date") ||
			strings.Contains(lower, "already up-to-date") ||
			(oldFull != "" && oldFull == newFull && files == 0 && !opts.NoCommit && !opts.Squash)

		summary := "Pull completed"
		switch {
		case upToDate:
			summary = "All files are up-to-date"
		case opts.NoCommit || opts.Squash:
			if files > 0 {
				summary = fmt.Sprintf("Pulled %d file(s) (staged, not committed)", files)
			} else {
				summary = "Pulled changes (not committed)"
			}
		case files > 0 && commits > 0:
			summary = fmt.Sprintf("Updated %d file(s) in %d commit(s)", files, commits)
		case files > 0:
			summary = fmt.Sprintf("Updated %d file(s)", files)
		case commits > 0:
			summary = fmt.Sprintf("Pulled %d commit(s)", commits)
		}

		return OpResult{
			OK:             true,
			Output:         combined,
			Command:        cmdStr,
			Summary:        summary,
			UpToDate:       upToDate,
			UpdatedFiles:   files,
			UpdatedCommits: commits,
			OldHead:        oldShort,
			NewHead:        newShort,
		}
	}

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
	summary := conciseGitErrorSummary("Git pull failed", combined)
	if hasConflicts {
		summary = fmt.Sprintf("Pull resulted in conflicts (%d file(s))", max(1, len(conflicts)))
	}
	return OpResult{
		OK:           false,
		Output:       combined,
		Command:      cmdStr,
		Summary:      summary,
		OldHead:      oldShort,
		HasConflicts: hasConflicts,
		ConflictList: conflicts,
		ErrorMessage: combined,
	}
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

	cmdStr := "git " + strings.Join(args, " ")
	var oldFull, oldShort string
	if op == "pull" || op == "pull-rebase" || op == "merge" || op == "merge-no-ff" || op == "rebase" {
		oldFull, oldShort = e.headRev(dir)
	}

	out, stderr, err := e.run(nil, dir, "", args...)
	combined := strings.TrimSpace(out + "\n" + stderr)
	lower := strings.ToLower(combined)
	if err == nil {
		res := OpResult{OK: true, Output: combined, Command: cmdStr, OldHead: oldShort}
		switch op {
		case "fetch":
			res.Summary = "Fetch Successful"
		case "pull", "pull-rebase":
			newFull, newShort := e.headRev(dir)
			commits, files := e.computeHeadDelta(dir, oldFull, newFull)
			res.NewHead = newShort
			res.UpdatedCommits = commits
			res.UpdatedFiles = files
			res.UpToDate = strings.Contains(lower, "already up to date") ||
				strings.Contains(lower, "already up-to-date") ||
				(oldFull != "" && oldFull == newFull && files == 0)
			if res.UpToDate {
				res.Summary = "All files are up-to-date"
			} else if files > 0 && commits > 0 {
				res.Summary = fmt.Sprintf("Updated %d file(s) in %d commit(s)", files, commits)
			} else if files > 0 {
				res.Summary = fmt.Sprintf("Updated %d file(s)", files)
			} else if commits > 0 {
				res.Summary = fmt.Sprintf("Pulled %d commit(s)", commits)
			} else {
				res.Summary = "Pull completed"
			}
		case "push", "push-set-upstream", "push-force-lease":
			if strings.Contains(lower, "everything up-to-date") {
				res.UpToDate = true
				res.Summary = "Everything up-to-date"
			} else {
				res.Summary = "Push Successful"
			}
		default:
			res.Summary = fmt.Sprintf("Git %s completed", op)
		}
		return res
	}

	// Inspect structured failure reasons so UI can show IntelliJ-grade 1-click recovery actions!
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
		Command:      cmdStr,
		Summary:      conciseGitErrorSummary(fmt.Sprintf("Git %s failed", op), combined),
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

// ==================== REMOTES, TAGS, .GITIGNORE, REVISION COMPARE & PATCH ====================

type RemoteInfo struct {
	Name     string `json:"name"`
	FetchURL string `json:"fetchUrl"`
	PushURL  string `json:"pushUrl"`
}

func (e *Engine) ListRemotes(dir string) ([]RemoteInfo, error) {
	root, ok := e.RepoRoot(dir)
	if !ok {
		return nil, errors.New("not a git repository")
	}
	out, stderr, err := e.run(nil, root, "", "remote", "-v")
	if err != nil {
		return nil, errors.New(strings.TrimSpace(stderr))
	}
	order := []string{}
	byName := map[string]*RemoteInfo{}
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		parts := strings.Fields(line)
		if len(parts) < 2 {
			continue
		}
		name, rurl := parts[0], parts[1]
		ri, exists := byName[name]
		if !exists {
			ri = &RemoteInfo{Name: name}
			byName[name] = ri
			order = append(order, name)
		}
		if len(parts) >= 3 && strings.Contains(parts[2], "push") {
			ri.PushURL = rurl
		} else {
			ri.FetchURL = rurl
		}
	}
	res := make([]RemoteInfo, 0, len(order))
	for _, name := range order {
		ri := byName[name]
		if ri.PushURL == "" {
			ri.PushURL = ri.FetchURL
		}
		if ri.FetchURL == "" {
			ri.FetchURL = ri.PushURL
		}
		res = append(res, *ri)
	}
	return res, nil
}

func (e *Engine) MutateRemote(dir, op, name, remoteURL, newName string) (string, error) {
	root, ok := e.RepoRoot(dir)
	if !ok {
		return "", errors.New("not a git repository")
	}
	name = strings.TrimSpace(name)
	remoteURL = strings.TrimSpace(remoteURL)
	newName = strings.TrimSpace(newName)
	if name == "" || strings.HasPrefix(name, "-") {
		return "", errors.New("invalid remote name")
	}
	if strings.HasPrefix(remoteURL, "-") || strings.HasPrefix(newName, "-") {
		return "", errors.New("invalid remote argument")
	}
	var args []string
	switch strings.ToLower(strings.TrimSpace(op)) {
	case "add":
		if remoteURL == "" {
			return "", errors.New("remote URL is required")
		}
		args = []string{"remote", "add", name, remoteURL}
	case "set-url":
		if remoteURL == "" {
			return "", errors.New("remote URL is required")
		}
		args = []string{"remote", "set-url", name, remoteURL}
	case "rename":
		if newName == "" {
			return "", errors.New("new remote name is required")
		}
		args = []string{"remote", "rename", name, newName}
	case "remove", "delete":
		args = []string{"remote", "remove", name}
	default:
		return "", errors.New("unsupported remote op: " + op)
	}
	out, stderr, err := e.run(nil, root, "", args...)
	combined := strings.TrimSpace(out + "\n" + stderr)
	if err != nil {
		return combined, errors.New(combined)
	}
	return combined, nil
}

type TagInfo struct {
	Name    string `json:"name"`
	Hash    string `json:"hash"`
	Subject string `json:"subject"`
	Date    string `json:"date"`
}

func (e *Engine) ListTags(dir string) ([]TagInfo, error) {
	root, ok := e.RepoRoot(dir)
	if !ok {
		return nil, errors.New("not a git repository")
	}
	out, stderr, err := e.run(
		nil, root, "",
		"for-each-ref", "--sort=-creatordate",
		"--format=%(refname:short)|%(objectname:short)|%(contents:subject)|%(creatordate:relative)",
		"refs/tags",
	)
	if err != nil {
		return nil, errors.New(strings.TrimSpace(stderr))
	}
	tags := []TagInfo{}
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		parts := strings.SplitN(line, "|", 4)
		if len(parts) < 4 {
			continue
		}
		tags = append(tags, TagInfo{
			Name:    parts[0],
			Hash:    parts[1],
			Subject: parts[2],
			Date:    parts[3],
		})
	}
	return tags, nil
}

func (e *Engine) MutateTag(dir, op, name, target, message string) (string, error) {
	root, ok := e.RepoRoot(dir)
	if !ok {
		return "", errors.New("not a git repository")
	}
	name = strings.TrimSpace(name)
	target = strings.TrimSpace(target)
	message = strings.TrimSpace(message)
	if name == "" || strings.HasPrefix(name, "-") {
		return "", errors.New("invalid tag name")
	}
	if strings.HasPrefix(target, "-") {
		return "", errors.New("invalid tag target")
	}
	var args []string
	switch strings.ToLower(strings.TrimSpace(op)) {
	case "create", "add":
		if message != "" {
			args = []string{"tag", "-a", name, "-m", message}
		} else {
			args = []string{"tag", name}
		}
		if target != "" {
			args = append(args, target)
		}
	case "delete", "remove":
		args = []string{"tag", "-d", name}
	default:
		return "", errors.New("unsupported tag op: " + op)
	}
	out, stderr, err := e.run(nil, root, "", args...)
	combined := strings.TrimSpace(out + "\n" + stderr)
	if err != nil {
		return combined, errors.New(combined)
	}
	return combined, nil
}

func (e *Engine) AddToGitIgnore(dir, relPath string, isDir bool) (string, bool, error) {
	root, ok := e.RepoRoot(dir)
	if !ok {
		return "", false, errors.New("not a git repository")
	}
	clean := strings.Trim(filepath.ToSlash(strings.TrimSpace(relPath)), "/")
	if clean == "" || clean == "." || clean == ".git" || strings.HasPrefix(clean, "../") {
		return "", false, errors.New("invalid path for .gitignore")
	}
	pattern := "/" + clean
	if isDir {
		pattern += "/"
	}
	ignorePath := filepath.Join(root, ".gitignore")
	existingBytes, _ := os.ReadFile(ignorePath)
	existing := string(existingBytes)
	for _, line := range strings.Split(existing, "\n") {
		t := strings.TrimSpace(strings.TrimRight(line, "\r"))
		if t == pattern || t == clean || (isDir && t == clean+"/") {
			return pattern, false, nil
		}
	}
	var sb strings.Builder
	sb.WriteString(existing)
	if len(existing) > 0 && !strings.HasSuffix(existing, "\n") {
		sb.WriteByte('\n')
	}
	sb.WriteString(pattern)
	sb.WriteByte('\n')
	if err := os.WriteFile(ignorePath, []byte(sb.String()), 0o644); err != nil {
		return "", false, err
	}
	return pattern, true, nil
}

type RevisionDiffReport struct {
	Ref          string       `json:"ref"`
	Path         string       `json:"path"`
	IsDir        bool         `json:"isDir"`
	ChangedFiles []CommitFile `json:"changedFiles,omitempty"`
	FileDiff     *FileDiff    `json:"fileDiff,omitempty"`
}

func (e *Engine) CompareWithRevision(dir, ref, relPath string) (*RevisionDiffReport, error) {
	root, ok := e.RepoRoot(dir)
	if !ok {
		return nil, errors.New("not a git repository")
	}
	ref = strings.TrimSpace(ref)
	if ref == "" || strings.HasPrefix(ref, "-") {
		return nil, errors.New("invalid revision ref")
	}
	clean := strings.Trim(filepath.ToSlash(strings.TrimSpace(relPath)), "/")
	if clean == "." {
		clean = ""
	}
	isDir := clean == ""
	if !isDir {
		if st, err := os.Stat(filepath.Join(root, filepath.FromSlash(clean))); err == nil && st.IsDir() {
			isDir = true
		}
	}

	if isDir {
		numArgs := []string{"diff", "--numstat", ref}
		stArgs := []string{"diff", "--name-status", ref}
		if clean != "" {
			numArgs = append(numArgs, "--", clean)
			stArgs = append(stArgs, "--", clean)
		}
		statMap := map[string][2]int{}
		if outNum, _, err := e.run(nil, root, "", numArgs...); err == nil {
			for _, l := range strings.Split(strings.TrimSpace(outNum), "\n") {
				fields := strings.Split(l, "\t")
				if len(fields) >= 3 {
					a, _ := strconv.Atoi(fields[0])
					d, _ := strconv.Atoi(fields[1])
					statMap[filepath.ToSlash(fields[2])] = [2]int{a, d}
				}
			}
		}
		files := []CommitFile{}
		seen := map[string]bool{}
		if outSt, stderr, err := e.run(nil, root, "", stArgs...); err != nil {
			return nil, errors.New(strings.TrimSpace(stderr))
		} else {
			for _, l := range strings.Split(strings.TrimSpace(outSt), "\n") {
				if l == "" {
					continue
				}
				fields := strings.Split(l, "\t")
				if len(fields) < 2 {
					continue
				}
				stCode := fields[0]
				fp := filepath.ToSlash(fields[len(fields)-1])
				sc := statMap[fp]
				files = append(files, CommitFile{
					Status: stCode,
					Path:   fp,
					Adds:   sc[0],
					Dels:   sc[1],
				})
				seen[fp] = true
			}
		}
		if st, err := e.statusSingleRepo(root); err == nil && st != nil {
			for _, f := range st.Files {
				if f.Status != "untracked" {
					continue
				}
				fp := filepath.ToSlash(f.Path)
				if clean != "" && fp != clean && !strings.HasPrefix(fp, clean+"/") {
					continue
				}
				if seen[fp] {
					continue
				}
				adds := 0
				if data, rErr := os.ReadFile(filepath.Join(root, filepath.FromSlash(fp))); rErr == nil {
					if len(data) > 0 {
						adds = strings.Count(string(data), "\n") + 1
					}
				}
				files = append(files, CommitFile{Status: "A", Path: fp, Adds: adds})
			}
		}
		return &RevisionDiffReport{
			Ref:          ref,
			Path:         clean,
			IsDir:        true,
			ChangedFiles: files,
		}, nil
	}

	orig, _ := e.ShowFileAtRef(root, ref, clean)
	mod := ""
	if abs, err := safeJoinInsideRepo(root, clean); err == nil {
		if data, rErr := os.ReadFile(abs); rErr == nil {
			mod = string(data)
		}
	}
	unified, _, _ := e.run(nil, root, "", "diff", ref, "--", clean)
	hunks, adds, dels := parseHunks(clean, unified)
	return &RevisionDiffReport{
		Ref:   ref,
		Path:  clean,
		IsDir: false,
		FileDiff: &FileDiff{
			Path:      clean,
			Original:  orig,
			Modified:  mod,
			Unified:   unified,
			Hunks:     hunks,
			Additions: adds,
			Deletions: dels,
		},
	}, nil
}

func (e *Engine) CreatePatch(dir string, paths []string, includeUntracked bool) (string, error) {
	root, ok := e.RepoRoot(dir)
	if !ok {
		return "", errors.New("not a git repository")
	}
	hasHead := e.hasValidHead(root)
	statusByPath := map[string]FileStatus{}
	var allFiles []FileStatus
	if st, err := e.statusSingleRepo(root); err == nil && st != nil {
		allFiles = st.Files
		for _, f := range st.Files {
			statusByPath[filepath.ToSlash(f.Path)] = f
		}
	}
	var targetPaths []string
	seen := map[string]bool{}
	add := func(p string) {
		p = strings.Trim(filepath.ToSlash(strings.TrimSpace(p)), "/")
		if p != "" && p != "." && !seen[p] {
			seen[p] = true
			targetPaths = append(targetPaths, p)
		}
	}
	if len(paths) == 0 {
		for _, f := range allFiles {
			add(f.Path)
		}
	} else {
		for _, rawP := range paths {
			p := strings.Trim(filepath.ToSlash(strings.TrimSpace(rawP)), "/")
			if p == "" || p == "." {
				for _, f := range allFiles {
					add(f.Path)
				}
				continue
			}
			if _, ok := statusByPath[p]; ok {
				add(p)
				continue
			}
			for _, f := range allFiles {
				fp := filepath.ToSlash(f.Path)
				if strings.HasPrefix(fp, p+"/") {
					add(fp)
				}
			}
		}
	}

	var tracked []string
	var untracked []string
	for _, p := range targetPaths {
		if f, ok := statusByPath[p]; ok && f.Status == "untracked" {
			untracked = append(untracked, p)
		} else {
			tracked = append(tracked, p)
		}
	}

	var sb strings.Builder
	if len(tracked) > 0 {
		args := []string{"diff"}
		if hasHead {
			args = append(args, "HEAD")
		} else {
			args = append(args, "--cached")
		}
		args = append(args, "--")
		args = append(args, tracked...)
		out, stderr, err := e.run(nil, root, "", args...)
		if err != nil {
			return "", errors.New(strings.TrimSpace(stderr))
		}
		if strings.TrimSpace(out) != "" {
			sb.WriteString(out)
			if !strings.HasSuffix(out, "\n") {
				sb.WriteByte('\n')
			}
		}
	}
	if includeUntracked && len(untracked) > 0 {
		for _, p := range untracked {
			abs, err := safeJoinInsideRepo(root, p)
			if err != nil {
				continue
			}
			data, err := os.ReadFile(abs)
			if err != nil {
				continue
			}
			// Build standard git-apply-compatible new file patch
			content := strings.ReplaceAll(string(data), "\r\n", "\n")
			lines := strings.Split(content, "\n")
			if len(lines) > 0 && lines[len(lines)-1] == "" {
				lines = lines[:len(lines)-1]
			}
			sb.WriteString(fmt.Sprintf("diff --git a/%s b/%s\n", p, p))
			sb.WriteString("new file mode 100644\n")
			sb.WriteString("--- /dev/null\n")
			sb.WriteString(fmt.Sprintf("+++ b/%s\n", p))
			if len(lines) > 0 {
				sb.WriteString(fmt.Sprintf("@@ -0,0 +1,%d @@\n", len(lines)))
				for _, l := range lines {
					sb.WriteByte('+')
					sb.WriteString(l)
					sb.WriteByte('\n')
				}
			}
		}
	}
	return sb.String(), nil
}

func (e *Engine) ApplyPatch(dir, patchContent string) (string, error) {
	root, ok := e.RepoRoot(dir)
	if !ok {
		return "", errors.New("not a git repository")
	}
	if strings.TrimSpace(patchContent) == "" {
		return "", errors.New("patch content is empty")
	}
	out, stderr, err := e.run(nil, root, patchContent, "apply", "--whitespace=nowarn", "-")
	if err == nil {
		msg := strings.TrimSpace(out + "\n" + stderr)
		if msg == "" {
			msg = "Patch applied cleanly."
		}
		return msg, nil
	}
	out3, stderr3, err3 := e.run(nil, root, patchContent, "apply", "--3way", "--whitespace=nowarn", "-")
	combined3 := strings.TrimSpace(out3 + "\n" + stderr3)
	if err3 != nil {
		return combined3, errors.New(strings.TrimSpace(stderr + "\n" + combined3))
	}
	if combined3 == "" {
		combined3 = "Patch applied via 3-way merge."
	}
	return combined3, nil
}

