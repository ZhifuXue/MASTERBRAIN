package ai

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

type VisualDiffHunk struct {
	ID            int      `json:"id"`
	OldStart      int      `json:"oldStart"` // 1-indexed line in Original
	OldCount      int      `json:"oldCount"`
	NewStart      int      `json:"newStart"` // 1-indexed line in Proposed
	NewCount      int      `json:"newCount"`
	ContextBefore []string `json:"contextBefore"`
	RemovedLines  []string `json:"removedLines"`
	AddedLines    []string `json:"addedLines"`
	ContextAfter  []string `json:"contextAfter"`
}

type PlannedFileChange struct {
	ID        string           `json:"id"`
	Path      string           `json:"path"` // Relative slash path
	AbsPath   string           `json:"absPath"`
	Action    string           `json:"action"` // "create" or "modify"
	Language  string           `json:"language"`
	Original  string           `json:"original"`
	Proposed  string           `json:"proposed"`
	Additions int              `json:"additions"`
	Deletions int              `json:"deletions"`
	Hunks     []VisualDiffHunk `json:"hunks"`
}

type VisualEditPlan struct {
	Changes        []PlannedFileChange `json:"changes"`
	TotalAdditions int                 `json:"totalAdditions"`
	TotalDeletions int                 `json:"totalDeletions"`
	NewFiles       int                 `json:"newFiles"`
	ModifiedFiles  int                 `json:"modifiedFiles"`
}

type ApplyChangeItem struct {
	Path    string `json:"path"`
	Content string `json:"content"`
}

type CheckpointEntry struct {
	Path            string `json:"path"`
	AbsPath         string `json:"absPath"`
	Existed         bool   `json:"existed"`
	OriginalContent string `json:"originalContent,omitempty"`
}

type Checkpoint struct {
	ID        string            `json:"id"`
	CreatedAt string            `json:"createdAt"`
	Summary   string            `json:"summary"`
	Files     []CheckpointEntry `json:"files"`
}

type ApplyPlanResult struct {
	OK            bool     `json:"ok"`
	CheckpointID  string   `json:"checkpointId"`
	Summary       string   `json:"summary"`
	AppliedPaths  []string `json:"appliedPaths"`
	CreatedPaths  []string `json:"createdPaths"`
	ModifiedPaths []string `json:"modifiedPaths"`
}

type RollbackResult struct {
	OK            bool     `json:"ok"`
	CheckpointID  string   `json:"checkpointId"`
	RestoredPaths []string `json:"restoredPaths"`
	RemovedPaths  []string `json:"removedPaths"`
}

var (
	reFencePathColon   = regexp.MustCompile(`^(?:file|path):(.+)$`)
	reFenceLangPath    = regexp.MustCompile(`^([A-Za-z0-9_+#.-]+):([^\s]+)$`)
	reFenceKeyValPath  = regexp.MustCompile(`(?:file|path)=["']?([^\s"']+)["']?`)
	reFirstLineFileCmt = regexp.MustCompile(`^\s*(?://|#|/\*|<!--|--)\s*(?:file|path)\s*:\s*([^\s*<>]+)\s*(?:\*/|-->)?\s*$`)
	reHeadingFilePath  = regexp.MustCompile(`(?:^|\s|[` + "`" + `"'(*])([A-Za-z0-9_./-]+\.[A-Za-z0-9]{1,10})(?:[` + "`" + `"')*:]|\s|$)`)
	reSearchReplaceBlk = regexp.MustCompile(`(?s)<<<<<<<\s*SEARCH\r?\n(.*?)\r?\n=======\r?\n(.*?)\r?\n>>>>>>>\s*REPLACE`)
)

func looksLikeFilePath(s string) bool {
	s = strings.TrimSpace(strings.Trim(s, "`\"'()[]"))
	if s == "" || strings.ContainsAny(s, " \t\n\r<>|?*") {
		return false
	}
	if strings.HasPrefix(s, "http://") || strings.HasPrefix(s, "https://") {
		return false
	}
	base := filepath.Base(s)
	if base == "Makefile" || base == "Dockerfile" || base == ".gitignore" || base == ".env" {
		return true
	}
	ext := filepath.Ext(base)
	return len(ext) >= 2 && len(ext) <= 12
}

func cleanRelFilePath(p string) string {
	p = strings.TrimSpace(strings.Trim(p, "`\"'()[]"))
	p = strings.ReplaceAll(p, "\\", "/")
	p = strings.TrimPrefix(p, "./")
	p = strings.TrimPrefix(p, "/")
	return filepath.ToSlash(filepath.Clean(p))
}

func guessLangFromPath(p, fallback string) string {
	ext := strings.ToLower(strings.TrimPrefix(filepath.Ext(p), "."))
	switch ext {
	case "ts", "tsx":
		return "typescript"
	case "js", "jsx", "mjs":
		return "javascript"
	case "go":
		return "go"
	case "java":
		return "java"
	case "kt":
		return "kotlin"
	case "py":
		return "python"
	case "rs":
		return "rust"
	case "sql":
		return "sql"
	case "json":
		return "json"
	case "xml", "pom":
		return "xml"
	case "html", "htm":
		return "html"
	case "css", "scss":
		return "css"
	case "yaml", "yml":
		return "yaml"
	case "sh", "bash":
		return "shell"
	case "md":
		return "markdown"
	}
	if fallback != "" && fallback != "file" && fallback != "diff" {
		return fallback
	}
	return "plaintext"
}

func extractFenceMeta(info string, precedingText string, body string) (relPath string, lang string, cleanBody string) {
	info = strings.TrimSpace(info)
	cleanBody = body

	if info != "" {
		// 1. file:path/to/foo.go
		if m := reFencePathColon.FindStringSubmatch(info); m != nil && looksLikeFilePath(m[1]) {
			relPath = cleanRelFilePath(m[1])
			lang = guessLangFromPath(relPath, "")
		} else if m := reFenceKeyValPath.FindStringSubmatch(info); m != nil && looksLikeFilePath(m[1]) {
			// 2. go file=path/to/foo.go
			relPath = cleanRelFilePath(m[1])
			toks := strings.Fields(info)
			if len(toks) > 0 && !strings.Contains(toks[0], "=") {
				lang = toks[0]
			}
		} else if m := reFenceLangPath.FindStringSubmatch(info); m != nil && looksLikeFilePath(m[2]) {
			// 3. go:path/to/foo.go
			lang = m[1]
			relPath = cleanRelFilePath(m[2])
		} else {
			toks := strings.Fields(info)
			if len(toks) >= 2 && looksLikeFilePath(toks[1]) {
				lang = toks[0]
				relPath = cleanRelFilePath(toks[1])
			} else if len(toks) == 1 {
				if looksLikeFilePath(toks[0]) {
					relPath = cleanRelFilePath(toks[0])
					lang = guessLangFromPath(relPath, "")
				} else {
					lang = toks[0]
				}
			}
		}
	}

	// 4. First line comment inside code block: // File: src/App.tsx
	if relPath == "" {
		lines := strings.Split(body, "\n")
		if len(lines) > 0 {
			if m := reFirstLineFileCmt.FindStringSubmatch(lines[0]); m != nil && looksLikeFilePath(m[1]) {
				relPath = cleanRelFilePath(m[1])
				cleanBody = strings.Join(lines[1:], "\n")
			}
		}
	}

	// 5. Inspect last 2 non-empty lines before the fence (e.g., "### src/Service.java" or "**`src/app.py`**")
	if relPath == "" && strings.TrimSpace(precedingText) != "" {
		prevLines := strings.Split(strings.TrimRight(precedingText, "\r\n"), "\n")
		checked := 0
		for i := len(prevLines) - 1; i >= 0 && checked < 2; i-- {
			l := strings.TrimSpace(prevLines[i])
			if l == "" {
				continue
			}
			checked++
			if len(l) <= 180 {
				if m := reHeadingFilePath.FindStringSubmatch(l); m != nil && looksLikeFilePath(m[1]) {
					relPath = cleanRelFilePath(m[1])
					break
				}
			}
		}
	}

	lang = guessLangFromPath(relPath, strings.ToLower(lang))
	return relPath, lang, cleanBody
}

func applySearchReplaceBlocks(original, body string) (string, bool) {
	matches := reSearchReplaceBlk.FindAllStringSubmatch(body, -1)
	if len(matches) == 0 {
		return body, false
	}
	cur := strings.ReplaceAll(original, "\r\n", "\n")
	for _, m := range matches {
		search := strings.ReplaceAll(m[1], "\r\n", "\n")
		replace := strings.ReplaceAll(m[2], "\r\n", "\n")
		if search == "" {
			if cur != "" && !strings.HasSuffix(cur, "\n") {
				cur += "\n"
			}
			cur += replace
			continue
		}
		if idx := strings.Index(cur, search); idx >= 0 {
			cur = cur[:idx] + replace + cur[idx+len(search):]
			continue
		}
		// Trimmed-line fallback match when indentation slightly differs
		origLines := strings.Split(cur, "\n")
		sLines := strings.Split(search, "\n")
		matchedAt := -1
		for i := 0; i+len(sLines) <= len(origLines); i++ {
			ok := true
			for j := 0; j < len(sLines); j++ {
				if strings.TrimSpace(origLines[i+j]) != strings.TrimSpace(sLines[j]) {
					ok = false
					break
				}
			}
			if ok {
				matchedAt = i
				break
			}
		}
		if matchedAt >= 0 {
			rLines := strings.Split(replace, "\n")
			next := make([]string, 0, len(origLines)-len(sLines)+len(rLines))
			next = append(next, origLines[:matchedAt]...)
			next = append(next, rLines...)
			next = append(next, origLines[matchedAt+len(sLines):]...)
			cur = strings.Join(next, "\n")
		}
	}
	return cur, true
}

type diffOp struct {
	kind byte // '=', '-', '+'
	text string
	oldL int
	newL int
}

// ComputeVisualDiffHunks computes accurate line-level LCS diff hunks with context lines.
func ComputeVisualDiffHunks(original, proposed string) ([]VisualDiffHunk, int, int) {
	origNorm := strings.ReplaceAll(original, "\r\n", "\n")
	propNorm := strings.ReplaceAll(proposed, "\r\n", "\n")
	if origNorm == propNorm {
		return []VisualDiffHunk{}, 0, 0
	}

	var a, b []string
	if origNorm != "" {
		a = strings.Split(origNorm, "\n")
	}
	if propNorm != "" {
		b = strings.Split(propNorm, "\n")
	}

	// Fast brand-new file or full-delete case
	if len(a) == 0 && len(b) > 0 {
		return []VisualDiffHunk{{
			ID: 1, OldStart: 1, OldCount: 0, NewStart: 1, NewCount: len(b),
			ContextBefore: []string{}, RemovedLines: []string{}, AddedLines: b, ContextAfter: []string{},
		}}, len(b), 0
	}
	if len(b) == 0 && len(a) > 0 {
		return []VisualDiffHunk{{
			ID: 1, OldStart: 1, OldCount: len(a), NewStart: 1, NewCount: 0,
			ContextBefore: []string{}, RemovedLines: a, AddedLines: []string{}, ContextAfter: []string{},
		}}, 0, len(a)
	}

	// Trim common prefix and suffix for O(changed^2) speed
	prefix := 0
	for prefix < len(a) && prefix < len(b) && a[prefix] == b[prefix] {
		prefix++
	}
	suffix := 0
	for suffix < len(a)-prefix && suffix < len(b)-prefix && a[len(a)-1-suffix] == b[len(b)-1-suffix] {
		suffix++
	}

	midA := a[prefix : len(a)-suffix]
	midB := b[prefix : len(b)-suffix]

	var ops []diffOp
	for i := 0; i < prefix; i++ {
		ops = append(ops, diffOp{kind: '=', text: a[i], oldL: i + 1, newL: i + 1})
	}

	// Guard DP memory for ultra-massive files (>1200 changed lines in one block)
	if len(midA)*len(midB) <= 1_400_000 {
		m, n := len(midA), len(midB)
		dp := make([][]int, m+1)
		for i := range dp {
			dp[i] = make([]int, n+1)
		}
		for i := m - 1; i >= 0; i-- {
			for j := n - 1; j >= 0; j-- {
				if midA[i] == midB[j] {
					dp[i][j] = dp[i+1][j+1] + 1
				} else if dp[i+1][j] >= dp[i][j+1] {
					dp[i][j] = dp[i+1][j]
				} else {
					dp[i][j] = dp[i][j+1]
				}
			}
		}
		i, j := 0, 0
		for i < m && j < n {
			if midA[i] == midB[j] {
				ops = append(ops, diffOp{kind: '=', text: midA[i], oldL: prefix + i + 1, newL: prefix + j + 1})
				i++
				j++
			} else if dp[i+1][j] >= dp[i][j+1] {
				ops = append(ops, diffOp{kind: '-', text: midA[i], oldL: prefix + i + 1, newL: prefix + j + 1})
				i++
			} else {
				ops = append(ops, diffOp{kind: '+', text: midB[j], oldL: prefix + i + 1, newL: prefix + j + 1})
				j++
			}
		}
		for i < m {
			ops = append(ops, diffOp{kind: '-', text: midA[i], oldL: prefix + i + 1, newL: prefix + j + 1})
			i++
		}
		for j < n {
			ops = append(ops, diffOp{kind: '+', text: midB[j], oldL: prefix + i + 1, newL: prefix + j + 1})
			j++
		}
	} else {
		for i, l := range midA {
			ops = append(ops, diffOp{kind: '-', text: l, oldL: prefix + i + 1, newL: prefix + 1})
		}
		for j, l := range midB {
			ops = append(ops, diffOp{kind: '+', text: l, oldL: prefix + len(midA) + 1, newL: prefix + j + 1})
		}
	}

	for s := 0; s < suffix; s++ {
		ai := len(a) - suffix + s
		bi := len(b) - suffix + s
		ops = append(ops, diffOp{kind: '=', text: a[ai], oldL: ai + 1, newL: bi + 1})
	}

	// Group non-'=' runs into hunks (merging changes separated by <= 2 equal lines)
	var hunks []VisualDiffHunk
	adds, dels := 0, 0
	nOps := len(ops)
	idx := 0
	hunkID := 1
	for idx < nOps {
		if ops[idx].kind == '=' {
			idx++
			continue
		}
		start := idx
		end := idx
		for end < nOps {
			if ops[end].kind != '=' {
				end++
				continue
			}
			// Look ahead: if <= 2 equal lines followed by another change, merge into same hunk
			gap := 0
			for end+gap < nOps && ops[end+gap].kind == '=' {
				gap++
			}
			if gap <= 2 && end+gap < nOps {
				end += gap
				continue
			}
			break
		}

		ctxBefore := []string{}
		for k := maxInt(0, start-2); k < start; k++ {
			ctxBefore = append(ctxBefore, ops[k].text)
		}
		ctxAfter := []string{}
		for k := end; k < minInt(nOps, end+2); k++ {
			ctxAfter = append(ctxAfter, ops[k].text)
		}

		removed := []string{}
		added := []string{}
		oldStart := ops[start].oldL
		newStart := ops[start].newL
		oldCount, newCount := 0, 0
		for k := start; k < end; k++ {
			switch ops[k].kind {
			case '=':
				removed = append(removed, ops[k].text)
				added = append(added, ops[k].text)
				oldCount++
				newCount++
			case '-':
				removed = append(removed, ops[k].text)
				oldCount++
				dels++
			case '+':
				added = append(added, ops[k].text)
				newCount++
				adds++
			}
		}

		hunks = append(hunks, VisualDiffHunk{
			ID:            hunkID,
			OldStart:      oldStart,
			OldCount:      oldCount,
			NewStart:      newStart,
			NewCount:      newCount,
			ContextBefore: ctxBefore,
			RemovedLines:  removed,
			AddedLines:    added,
			ContextAfter:  ctxAfter,
		})
		hunkID++
		idx = end
	}
	if hunks == nil {
		hunks = []VisualDiffHunk{}
	}
	return hunks, adds, dels
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

// ParseVisualEditPlan extracts multi-file or single-file code edits from any LLM output
// and computes exact line-level diff hunks against the workspace files.
func ParseVisualEditPlan(workspaceRoot, activeRelPath, activeContent, aiOutput string) *VisualEditPlan {
	plan := &VisualEditPlan{Changes: []PlannedFileChange{}}
	lines := strings.Split(strings.ReplaceAll(aiOutput, "\r\n", "\n"), "\n")

	type rawBlock struct {
		info       string
		body       string
		preceding  string
	}
	var blocks []rawBlock
	inFence := false
	fenceInfo := ""
	var bodyLines []string
	var proseLines []string

	for _, l := range lines {
		trimmed := strings.TrimSpace(l)
		if !inFence {
			if strings.HasPrefix(trimmed, "```") {
				inFence = true
				fenceInfo = strings.TrimSpace(strings.TrimPrefix(trimmed, "```"))
				bodyLines = nil
				continue
			}
			proseLines = append(proseLines, l)
		} else {
			if trimmed == "```" {
				blocks = append(blocks, rawBlock{
					info:      fenceInfo,
					body:      strings.Join(bodyLines, "\n"),
					preceding: strings.Join(proseLines, "\n"),
				})
				inFence = false
				fenceInfo = ""
				proseLines = nil
				continue
			}
			bodyLines = append(bodyLines, l)
		}
	}
	// Support live preview even while final fence is still streaming!
	if inFence && len(bodyLines) > 0 {
		blocks = append(blocks, rawBlock{
			info:      fenceInfo,
			body:      strings.Join(bodyLines, "\n"),
			preceding: strings.Join(proseLines, "\n"),
		})
	}

	activeClean := ""
	if strings.TrimSpace(activeRelPath) != "" {
		activeClean = cleanRelFilePath(activeRelPath)
	}

	order := []string{}
	byPath := map[string]*PlannedFileChange{}

	for _, blk := range blocks {
		if strings.TrimSpace(blk.body) == "" {
			continue
		}
		relPath, lang, cleanBody := extractFenceMeta(blk.info, blk.preceding, blk.body)
		// Skip pure shell/command snippet blocks unless explicitly targeted with a file path
		if relPath == "" {
			if lang == "bash" || lang == "sh" || lang == "shell" || lang == "zsh" || lang == "powershell" || lang == "console" {
				if activeClean == "" || (!strings.HasSuffix(activeClean, ".sh") && !strings.HasSuffix(activeClean, ".bash")) {
					continue
				}
			}
			if activeClean != "" {
				relPath = activeClean
				lang = guessLangFromPath(relPath, lang)
			} else {
				continue
			}
		}

		// Prevent path traversal outside workspace
		if strings.HasPrefix(relPath, "..") || filepath.IsAbs(relPath) {
			continue
		}

		absPath := filepath.Join(workspaceRoot, filepath.FromSlash(relPath))
		existing, exists := byPath[relPath]
		if !exists {
			orig := ""
			action := "create"
			if activeClean != "" && relPath == activeClean && activeContent != "" {
				orig = activeContent
				action = "modify"
			} else if workspaceRoot != "" {
				if data, err := os.ReadFile(absPath); err == nil {
					orig = string(data)
					action = "modify"
				}
			}
			existing = &PlannedFileChange{
				ID:       fmt.Sprintf("chg-%d", len(order)+1),
				Path:     relPath,
				AbsPath:  absPath,
				Action:   action,
				Language: lang,
				Original: orig,
				Proposed: orig,
			}
			byPath[relPath] = existing
			order = append(order, relPath)
		}

		// Apply SEARCH/REPLACE blocks onto current proposed content, or replace full file
		if patched, isSR := applySearchReplaceBlocks(existing.Proposed, cleanBody); isSR {
			existing.Proposed = patched
		} else {
			existing.Proposed = cleanBody
		}
	}

	for _, p := range order {
		c := byPath[p]
		hunks, adds, dels := ComputeVisualDiffHunks(c.Original, c.Proposed)
		c.Hunks = hunks
		c.Additions = adds
		c.Deletions = dels
		plan.TotalAdditions += adds
		plan.TotalDeletions += dels
		if c.Action == "create" {
			plan.NewFiles++
		} else {
			plan.ModifiedFiles++
		}
		plan.Changes = append(plan.Changes, *c)
	}
	return plan
}

// ==================== CHECKPOINTS & 1-CLICK ROLLBACK ====================

func (m *Manager) checkpointsPath() string {
	return filepath.Join(filepath.Dir(m.configPath), "ai-checkpoints.json")
}

func (m *Manager) loadCheckpointsLocked() []Checkpoint {
	var list []Checkpoint
	if data, err := os.ReadFile(m.checkpointsPath()); err == nil {
		_ = json.Unmarshal(data, &list)
	}
	if list == nil {
		list = []Checkpoint{}
	}
	return list
}

func (m *Manager) saveCheckpointsLocked(list []Checkpoint) {
	if len(list) > 25 {
		list = list[len(list)-25:]
	}
	if b, err := json.MarshalIndent(list, "", "  "); err == nil {
		_ = os.WriteFile(m.checkpointsPath(), b, 0600)
	}
}

func (m *Manager) ListCheckpoints() []Checkpoint {
	m.mu.RLock()
	defer m.mu.RUnlock()
	list := m.loadCheckpointsLocked()
	// Return newest first without full file bodies for lightweight UI listing
	out := make([]Checkpoint, 0, len(list))
	for i := len(list) - 1; i >= 0; i-- {
		cp := list[i]
		slimFiles := make([]CheckpointEntry, len(cp.Files))
		for j, f := range cp.Files {
			slimFiles[j] = CheckpointEntry{Path: f.Path, AbsPath: f.AbsPath, Existed: f.Existed}
		}
		cp.Files = slimFiles
		out = append(out, cp)
	}
	return out
}

func (m *Manager) ApplyVisualPlan(workspaceRoot string, summary string, items []ApplyChangeItem, writeFn func(absPath, content string) error) (*ApplyPlanResult, error) {
	if workspaceRoot == "" {
		return nil, errors.New("no workspace open")
	}
	if len(items) == 0 {
		return nil, errors.New("no changes selected to apply")
	}
	cleanRoot := filepath.Clean(workspaceRoot)

	cp := Checkpoint{
		ID:        fmt.Sprintf("ai-cp-%d", time.Now().UnixNano()),
		CreatedAt: time.Now().Format(time.RFC3339),
		Summary:   strings.TrimSpace(summary),
		Files:     []CheckpointEntry{},
	}
	res := &ApplyPlanResult{
		OK:            true,
		CheckpointID:  cp.ID,
		AppliedPaths:  []string{},
		CreatedPaths:  []string{},
		ModifiedPaths: []string{},
	}

	for _, it := range items {
		rel := cleanRelFilePath(it.Path)
		if rel == "" || strings.HasPrefix(rel, "..") || filepath.IsAbs(rel) {
			return nil, fmt.Errorf("invalid target path: %s", it.Path)
		}
		abs := filepath.Clean(filepath.Join(cleanRoot, filepath.FromSlash(rel)))
		if !strings.HasPrefix(abs, cleanRoot+string(os.PathSeparator)) && abs != cleanRoot {
			return nil, fmt.Errorf("path escapes workspace: %s", it.Path)
		}

		entry := CheckpointEntry{Path: rel, AbsPath: abs}
		if prevBytes, err := os.ReadFile(abs); err == nil {
			entry.Existed = true
			entry.OriginalContent = string(prevBytes)
			res.ModifiedPaths = append(res.ModifiedPaths, rel)
		} else {
			entry.Existed = false
			res.CreatedPaths = append(res.CreatedPaths, rel)
		}
		cp.Files = append(cp.Files, entry)

		if err := os.MkdirAll(filepath.Dir(abs), 0755); err != nil {
			return nil, err
		}
		if writeFn != nil {
			if err := writeFn(abs, it.Content); err != nil {
				return nil, err
			}
		} else if err := os.WriteFile(abs, []byte(it.Content), 0644); err != nil {
			return nil, err
		}
		res.AppliedPaths = append(res.AppliedPaths, rel)
	}

	if cp.Summary == "" {
		cp.Summary = fmt.Sprintf("AI 变更 %d 个文件（新建 %d · 修改 %d）", len(res.AppliedPaths), len(res.CreatedPaths), len(res.ModifiedPaths))
	}
	res.Summary = cp.Summary

	m.mu.Lock()
	list := m.loadCheckpointsLocked()
	list = append(list, cp)
	m.saveCheckpointsLocked(list)
	m.mu.Unlock()

	return res, nil
}

func (m *Manager) RollbackCheckpoint(checkpointID string, writeFn func(absPath, content string) error) (*RollbackResult, error) {
	m.mu.Lock()
	list := m.loadCheckpointsLocked()
	foundIdx := -1
	for i := len(list) - 1; i >= 0; i-- {
		if checkpointID == "" || list[i].ID == checkpointID {
			foundIdx = i
			break
		}
	}
	if foundIdx < 0 {
		m.mu.Unlock()
		return nil, errors.New("checkpoint not found")
	}
	cp := list[foundIdx]
	list = append(list[:foundIdx], list[foundIdx+1:]...)
	m.saveCheckpointsLocked(list)
	m.mu.Unlock()

	res := &RollbackResult{
		OK:            true,
		CheckpointID:  cp.ID,
		RestoredPaths: []string{},
		RemovedPaths:  []string{},
	}
	for _, f := range cp.Files {
		if f.Existed {
			if writeFn != nil {
				_ = writeFn(f.AbsPath, f.OriginalContent)
			} else {
				_ = os.WriteFile(f.AbsPath, []byte(f.OriginalContent), 0644)
			}
			res.RestoredPaths = append(res.RestoredPaths, f.Path)
		} else {
			if err := os.Remove(f.AbsPath); err == nil {
				res.RemovedPaths = append(res.RemovedPaths, f.Path)
			}
		}
	}
	return res, nil
}
