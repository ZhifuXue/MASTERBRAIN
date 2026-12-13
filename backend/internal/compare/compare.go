package compare

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"jetlite-core/internal/workspace"
)

type FolderCompareRequest struct {
	LeftDir       string `json:"leftDir"`
	RightDir      string `json:"rightDir"`
	Mode          string `json:"mode"`          // "quick" (size+mtime), "crc32", "sha256"
	IgnoreHidden  bool   `json:"ignoreHidden"`
	IgnoreIgnored bool   `json:"ignoreIgnored"` // skip .git, node_modules, etc.
}

type FolderDiffItem struct {
	RelPath      string    `json:"relPath"`
	Name         string    `json:"name"`
	IsDir        bool      `json:"isDir"`
	Status       string    `json:"status"` // "same", "different", "left-only", "right-only", "type-mismatch"
	LeftExists   bool      `json:"leftExists"`
	RightExists  bool      `json:"rightExists"`
	LeftPath     string    `json:"leftPath,omitempty"`
	RightPath    string    `json:"rightPath,omitempty"`
	LeftSize     int64     `json:"leftSize"`
	RightSize    int64     `json:"rightSize"`
	LeftModTime  time.Time `json:"leftModTime,omitempty"`
	RightModTime time.Time `json:"rightModTime,omitempty"`
	NewerSide    string    `json:"newerSide,omitempty"` // "left", "right", "equal"
	LeftHash     string    `json:"leftHash,omitempty"`
	RightHash    string    `json:"rightHash,omitempty"`
}

type FolderCompareResult struct {
	LeftDir     string           `json:"leftDir"`
	RightDir    string           `json:"rightDir"`
	Mode        string           `json:"mode"`
	DurationMs  int64            `json:"durationMs"`
	TotalItems  int              `json:"totalItems"`
	SameCount   int              `json:"sameCount"`
	DiffCount   int              `json:"diffCount"`
	LeftOnly    int              `json:"leftOnly"`
	RightOnly   int              `json:"rightOnly"`
	Items       []FolderDiffItem `json:"items"`
}

type SyncRequest struct {
	LeftDir   string   `json:"leftDir"`
	RightDir  string   `json:"rightDir"`
	Direction string   `json:"direction"` // "left-to-right", "right-to-left", "mirror-l2r", "mirror-r2l", "delete-left", "delete-right"
	RelPaths  []string `json:"relPaths"`  // if empty, applies to all differences
	DryRun    bool     `json:"dryRun"`
}

type SyncAction struct {
	Action  string `json:"action"` // copy-l2r, copy-r2l, delete-left, delete-right
	RelPath string `json:"relPath"`
	Status  string `json:"status"` // planned, ok, error
	Error   string `json:"error,omitempty"`
}

type HexCompareRequest struct {
	LeftPath  string `json:"leftPath"`
	RightPath string `json:"rightPath"`
	Offset    int64  `json:"offset"`
	Length    int    `json:"length"` // bytes per page, default 1024 (64 rows x 16 bytes)
}

type HexRow struct {
	Offset     int64  `json:"offset"`
	LeftBytes  []int  `json:"leftBytes"`  // -1 if EOF
	RightBytes []int  `json:"rightBytes"` // -1 if EOF
	DiffMask   []bool `json:"diffMask"`
	HasDiff    bool   `json:"hasDiff"`
	LeftASCII  string `json:"leftAscii"`
	RightASCII string `json:"rightAscii"`
}

type HexCompareResult struct {
	LeftPath    string   `json:"leftPath"`
	RightPath   string   `json:"rightPath"`
	LeftSize    int64    `json:"leftSize"`
	RightSize   int64    `json:"rightSize"`
	Offset      int64    `json:"offset"`
	Length      int      `json:"length"`
	Identical   bool     `json:"identical"`
	TotalDiffs  int      `json:"totalDiffs"`
	FirstDiffAt int64    `json:"firstDiffAt"`
	Rows        []HexRow `json:"rows"`
}

type TextCompareOptions struct {
	LeftText         string `json:"leftText"`
	RightText        string `json:"rightText"`
	IgnoreWhitespace bool   `json:"ignoreWhitespace"`
	IgnoreCase       bool   `json:"ignoreCase"`
	IgnoreEOL        bool   `json:"ignoreEol"`
}

type DiffBlock struct {
	ID         int      `json:"id"`
	Type       string   `json:"type"` // "equal", "change", "insert", "delete"
	LeftStart  int      `json:"leftStart"`
	LeftCount  int      `json:"leftCount"`
	RightStart int      `json:"rightStart"`
	RightCount int      `json:"rightCount"`
	LeftLines  []string `json:"leftLines"`
	RightLines []string `json:"rightLines"`
}

type TextCompareResult struct {
	Identical  bool        `json:"identical"`
	DiffBlocks int         `json:"diffBlocks"`
	Blocks     []DiffBlock `json:"blocks"`
}

type fileEntry struct {
	abs     string
	rel     string
	isDir   bool
	size    int64
	modTime time.Time
}

func scanTree(root string, ignoreHidden, ignoreIgnored bool) (map[string]fileEntry, error) {
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	st, err := os.Stat(absRoot)
	if err != nil || !st.IsDir() {
		return nil, fmt.Errorf("invalid directory: %s", root)
	}
	entries := make(map[string]fileEntry)
	err = filepath.WalkDir(absRoot, func(p string, d os.DirEntry, err error) error {
		if err != nil || p == absRoot {
			return nil
		}
		name := d.Name()
		if ignoreHidden && strings.HasPrefix(name, ".") {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if ignoreIgnored && d.IsDir() && workspace.DefaultIgnoredDirs[name] {
			return filepath.SkipDir
		}
		rel, err := filepath.Rel(absRoot, p)
		if err != nil {
			return nil
		}
		rel = filepath.ToSlash(rel)
		info, err := d.Info()
		if err != nil {
			return nil
		}
		entries[rel] = fileEntry{
			abs:     p,
			rel:     rel,
			isDir:   d.IsDir(),
			size:    info.Size(),
			modTime: info.ModTime(),
		}
		return nil
	})
	return entries, err
}

func fileHash(path, mode string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	if mode == "crc32" {
		h := crc32.NewIEEE()
		if _, err := io.Copy(h, f); err != nil {
			return "", err
		}
		return fmt.Sprintf("%08x", h.Sum32()), nil
	}
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil))[:16], nil
}

func CompareFolders(req FolderCompareRequest) (*FolderCompareResult, error) {
	start := time.Now()
	if req.Mode == "" {
		req.Mode = "sha256"
	}
	leftMap, err := scanTree(req.LeftDir, req.IgnoreHidden, req.IgnoreIgnored)
	if err != nil {
		return nil, fmt.Errorf("left folder error: %w", err)
	}
	rightMap, err := scanTree(req.RightDir, req.IgnoreHidden, req.IgnoreIgnored)
	if err != nil {
		return nil, fmt.Errorf("right folder error: %w", err)
	}

	allKeys := make(map[string]struct{}, len(leftMap)+len(rightMap))
	for k := range leftMap {
		allKeys[k] = struct{}{}
	}
	for k := range rightMap {
		allKeys[k] = struct{}{}
	}

	keys := make([]string, 0, len(allKeys))
	for k := range allKeys {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	items := make([]FolderDiffItem, len(keys))
	var wg sync.WaitGroup
	sem := make(chan struct{}, 8)

	for i, k := range keys {
		l, lok := leftMap[k]
		r, rok := rightMap[k]
		item := FolderDiffItem{
			RelPath:     k,
			Name:        filepath.Base(k),
			LeftExists:  lok,
			RightExists: rok,
		}
		if lok {
			item.LeftPath = l.abs
			item.LeftSize = l.size
			item.LeftModTime = l.modTime
			item.IsDir = l.isDir
		}
		if rok {
			item.RightPath = r.abs
			item.RightSize = r.size
			item.RightModTime = r.modTime
			if !lok {
				item.IsDir = r.isDir
			}
		}

		switch {
		case lok && !rok:
			item.Status = "left-only"
			item.NewerSide = "left"
			items[i] = item
		case !lok && rok:
			item.Status = "right-only"
			item.NewerSide = "right"
			items[i] = item
		case l.isDir != r.isDir:
			item.Status = "type-mismatch"
			items[i] = item
		case l.isDir && r.isDir:
			item.Status = "same"
			items[i] = item
		default:
			if l.modTime.After(r.modTime.Add(time.Second)) {
				item.NewerSide = "left"
			} else if r.modTime.After(l.modTime.Add(time.Second)) {
				item.NewerSide = "right"
			} else {
				item.NewerSide = "equal"
			}
			if req.Mode == "quick" {
				if l.size == r.size && l.modTime.Truncate(2*time.Second).Equal(r.modTime.Truncate(2*time.Second)) {
					item.Status = "same"
				} else {
					item.Status = "different"
				}
				items[i] = item
			} else {
				if l.size != r.size {
					item.Status = "different"
					items[i] = item
				} else {
					idx := i
					items[idx] = item
					wg.Add(1)
					sem <- struct{}{}
					go func(it *FolderDiffItem, lp, rp, mode string) {
						defer wg.Done()
						defer func() { <-sem }()
						lh, err1 := fileHash(lp, mode)
						rh, err2 := fileHash(rp, mode)
						it.LeftHash = lh
						it.RightHash = rh
						if err1 == nil && err2 == nil && lh == rh {
							it.Status = "same"
						} else {
							it.Status = "different"
						}
					}(&items[idx], l.abs, r.abs, req.Mode)
				}
			}
		}
	}
	wg.Wait()

	// Propagate directory difference status upward (Beyond Compare behavior!)
	dirDiff := map[string]bool{}
	for _, it := range items {
		if !it.IsDir && it.Status != "same" {
			parent := filepath.ToSlash(filepath.Dir(it.RelPath))
			for parent != "." && parent != "/" && parent != "" {
				dirDiff[parent] = true
				parent = filepath.ToSlash(filepath.Dir(parent))
			}
		}
	}
	res := &FolderCompareResult{
		LeftDir:    req.LeftDir,
		RightDir:   req.RightDir,
		Mode:       req.Mode,
		DurationMs: time.Since(start).Milliseconds(),
		TotalItems: len(items),
	}
	for i := range items {
		if items[i].IsDir && items[i].Status == "same" && dirDiff[items[i].RelPath] {
			items[i].Status = "different"
		}
		if !items[i].IsDir {
			switch items[i].Status {
			case "same":
				res.SameCount++
			case "different", "type-mismatch":
				res.DiffCount++
			case "left-only":
				res.LeftOnly++
			case "right-only":
				res.RightOnly++
			}
		}
	}
	res.Items = items
	return res, nil
}

func SyncFolders(req SyncRequest) ([]SyncAction, error) {
	if req.LeftDir == "" || req.RightDir == "" {
		return nil, errors.New("leftDir and rightDir are required")
	}
	paths := req.RelPaths
	if len(paths) == 0 {
		cmp, err := CompareFolders(FolderCompareRequest{
			LeftDir:       req.LeftDir,
			RightDir:      req.RightDir,
			Mode:          "sha256",
			IgnoreIgnored: true,
		})
		if err != nil {
			return nil, err
		}
		for _, it := range cmp.Items {
			if it.IsDir {
				continue
			}
			switch req.Direction {
			case "left-to-right":
				if it.Status == "left-only" || it.Status == "different" {
					paths = append(paths, it.RelPath)
				}
			case "right-to-left":
				if it.Status == "right-only" || it.Status == "different" {
					paths = append(paths, it.RelPath)
				}
			case "mirror-l2r":
				if it.Status != "same" {
					paths = append(paths, it.RelPath)
				}
			case "mirror-r2l":
				if it.Status != "same" {
					paths = append(paths, it.RelPath)
				}
			}
		}
	}

	var actions []SyncAction
	for _, rel := range paths {
		lp := filepath.Join(req.LeftDir, filepath.FromSlash(rel))
		rp := filepath.Join(req.RightDir, filepath.FromSlash(rel))
		_, lerr := os.Stat(lp)
		_, rerr := os.Stat(rp)

		act := SyncAction{RelPath: rel, Status: "planned"}
		switch req.Direction {
		case "left-to-right":
			act.Action = "copy-l2r"
			if !req.DryRun {
				if err := workspace.CopyFileOrDir(lp, rp); err != nil {
					act.Status = "error"
					act.Error = err.Error()
				} else {
					act.Status = "ok"
				}
			}
		case "right-to-left":
			act.Action = "copy-r2l"
			if !req.DryRun {
				if err := workspace.CopyFileOrDir(rp, lp); err != nil {
					act.Status = "error"
					act.Error = err.Error()
				} else {
					act.Status = "ok"
				}
			}
		case "mirror-l2r":
			if lerr == nil {
				act.Action = "copy-l2r"
				if !req.DryRun {
					if err := workspace.CopyFileOrDir(lp, rp); err != nil {
						act.Status = "error"
						act.Error = err.Error()
					} else {
						act.Status = "ok"
					}
				}
			} else if rerr == nil {
				act.Action = "delete-right"
				if !req.DryRun {
					if err := os.RemoveAll(rp); err != nil {
						act.Status = "error"
						act.Error = err.Error()
					} else {
						act.Status = "ok"
					}
				}
			}
		case "mirror-r2l":
			if rerr == nil {
				act.Action = "copy-r2l"
				if !req.DryRun {
					if err := workspace.CopyFileOrDir(rp, lp); err != nil {
						act.Status = "error"
						act.Error = err.Error()
					} else {
						act.Status = "ok"
					}
				}
			} else if lerr == nil {
				act.Action = "delete-left"
				if !req.DryRun {
					if err := os.RemoveAll(lp); err != nil {
						act.Status = "error"
						act.Error = err.Error()
					} else {
						act.Status = "ok"
					}
				}
			}
		case "delete-left":
			act.Action = "delete-left"
			if !req.DryRun {
				if err := os.RemoveAll(lp); err != nil {
					act.Status = "error"
					act.Error = err.Error()
				} else {
					act.Status = "ok"
				}
			}
		case "delete-right":
			act.Action = "delete-right"
			if !req.DryRun {
				if err := os.RemoveAll(rp); err != nil {
					act.Status = "error"
					act.Error = err.Error()
				} else {
					act.Status = "ok"
				}
			}
		default:
			return nil, fmt.Errorf("unknown direction: %s", req.Direction)
		}
		actions = append(actions, act)
	}
	return actions, nil
}

func CompareHex(req HexCompareRequest) (*HexCompareResult, error) {
	if req.Length <= 0 || req.Length > 16384 {
		req.Length = 1024
	}
	if req.Offset < 0 {
		req.Offset = 0
	}
	lInfo, err := os.Stat(req.LeftPath)
	if err != nil {
		return nil, fmt.Errorf("left file error: %w", err)
	}
	rInfo, err := os.Stat(req.RightPath)
	if err != nil {
		return nil, fmt.Errorf("right file error: %w", err)
	}

	readSlice := func(path string, offset int64, length int) ([]byte, error) {
		f, err := os.Open(path)
		if err != nil {
			return nil, err
		}
		defer f.Close()
		if _, err := f.Seek(offset, io.SeekStart); err != nil {
			return []byte{}, nil
		}
		buf := make([]byte, length)
		n, err := io.ReadFull(f, buf)
		if err != nil && err != io.EOF && err != io.ErrUnexpectedEOF {
			return nil, err
		}
		return buf[:n], nil
	}

	lb, err := readSlice(req.LeftPath, req.Offset, req.Length)
	if err != nil {
		return nil, err
	}
	rb, err := readSlice(req.RightPath, req.Offset, req.Length)
	if err != nil {
		return nil, err
	}

	maxLen := len(lb)
	if len(rb) > maxLen {
		maxLen = len(rb)
	}

	var rows []HexRow
	totalDiffs := 0
	firstDiff := int64(-1)

	for i := 0; i < maxLen; i += 16 {
		row := HexRow{
			Offset:     req.Offset + int64(i),
			LeftBytes:  make([]int, 16),
			RightBytes: make([]int, 16),
			DiffMask:   make([]bool, 16),
		}
		var la, ra strings.Builder
		for j := 0; j < 16; j++ {
			idx := i + j
			lv, rv := -1, -1
			if idx < len(lb) {
				lv = int(lb[idx])
				if lv >= 32 && lv <= 126 {
					la.WriteByte(byte(lv))
				} else {
					la.WriteByte('.')
				}
			} else {
				la.WriteByte(' ')
			}
			if idx < len(rb) {
				rv = int(rb[idx])
				if rv >= 32 && rv <= 126 {
					ra.WriteByte(byte(rv))
				} else {
					ra.WriteByte('.')
				}
			} else {
				ra.WriteByte(' ')
			}
			row.LeftBytes[j] = lv
			row.RightBytes[j] = rv
			if lv != rv {
				row.DiffMask[j] = true
				row.HasDiff = true
				totalDiffs++
				if firstDiff < 0 {
					firstDiff = req.Offset + int64(idx)
				}
			}
		}
		row.LeftASCII = la.String()
		row.RightASCII = ra.String()
		rows = append(rows, row)
	}

	identical := lInfo.Size() == rInfo.Size() && totalDiffs == 0 && bytes.Equal(lb, rb)
	return &HexCompareResult{
		LeftPath:    req.LeftPath,
		RightPath:   req.RightPath,
		LeftSize:    lInfo.Size(),
		RightSize:   rInfo.Size(),
		Offset:      req.Offset,
		Length:      req.Length,
		Identical:   identical,
		TotalDiffs:  totalDiffs,
		FirstDiffAt: firstDiff,
		Rows:        rows,
	}, nil
}

func normalizeLine(s string, opts TextCompareOptions) string {
	if opts.IgnoreEOL {
		s = strings.TrimRight(s, "\r")
	}
	if opts.IgnoreWhitespace {
		s = strings.Join(strings.Fields(s), " ")
	}
	if opts.IgnoreCase {
		s = strings.ToLower(s)
	}
	return s
}

// CompareText computes structured line diff blocks (LCS-backed for fast chunk-level apply L->R / R->L).
func CompareText(opts TextCompareOptions) *TextCompareResult {
	leftRaw := strings.Split(strings.ReplaceAll(opts.LeftText, "\r\n", "\n"), "\n")
	rightRaw := strings.Split(strings.ReplaceAll(opts.RightText, "\r\n", "\n"), "\n")
	n, m := len(leftRaw), len(rightRaw)

	leftNorm := make([]string, n)
	rightNorm := make([]string, m)
	for i := 0; i < n; i++ {
		leftNorm[i] = normalizeLine(leftRaw[i], opts)
	}
	for j := 0; j < m; j++ {
		rightNorm[j] = normalizeLine(rightRaw[j], opts)
	}

	// Trim common prefix and suffix for O(D) speed on large files
	prefix := 0
	for prefix < n && prefix < m && leftNorm[prefix] == rightNorm[prefix] {
		prefix++
	}
	suffix := 0
	for suffix < (n-prefix) && suffix < (m-prefix) && leftNorm[n-1-suffix] == rightNorm[m-1-suffix] {
		suffix++
	}

	var blocks []DiffBlock
	blockID := 1
	if prefix > 0 {
		blocks = append(blocks, DiffBlock{
			ID: blockID, Type: "equal", LeftStart: 1, LeftCount: prefix, RightStart: 1, RightCount: prefix,
			LeftLines: leftRaw[:prefix], RightLines: rightRaw[:prefix],
		})
		blockID++
	}

	midL := leftNorm[prefix : n-suffix]
	midR := rightNorm[prefix : m-suffix]
	midLRaw := leftRaw[prefix : n-suffix]
	midRRaw := rightRaw[prefix : m-suffix]

	if len(midL) > 0 || len(midR) > 0 {
		// Standard DP LCS if reasonable size, otherwise single change block
		if len(midL)*len(midR) <= 4_000_000 {
			a, b := len(midL), len(midR)
			dp := make([][]int, a+1)
			for i := range dp {
				dp[i] = make([]int, b+1)
			}
			for i := a - 1; i >= 0; i-- {
				for j := b - 1; j >= 0; j-- {
					if midL[i] == midR[j] {
						dp[i][j] = dp[i+1][j+1] + 1
					} else if dp[i+1][j] >= dp[i][j+1] {
						dp[i][j] = dp[i+1][j]
					} else {
						dp[i][j] = dp[i][j+1]
					}
				}
			}
			i, j := 0, 0
			for i < a || j < b {
				if i < a && j < b && midL[i] == midR[j] {
					si, sj := i, j
					for i < a && j < b && midL[i] == midR[j] {
						i++
						j++
					}
					blocks = append(blocks, DiffBlock{
						ID: blockID, Type: "equal",
						LeftStart: prefix + si + 1, LeftCount: i - si,
						RightStart: prefix + sj + 1, RightCount: j - sj,
						LeftLines: midLRaw[si:i], RightLines: midRRaw[sj:j],
					})
					blockID++
				} else {
					si, sj := i, j
					for i < a || j < b {
						if i < a && j < b && midL[i] == midR[j] {
							break
						}
						if i < a && (j == b || dp[i+1][j] >= dp[i][j+1]) {
							i++
						} else {
							j++
						}
					}
					btype := "change"
					if i == si {
						btype = "insert"
					} else if j == sj {
						btype = "delete"
					}
					blocks = append(blocks, DiffBlock{
						ID: blockID, Type: btype,
						LeftStart: prefix + si + 1, LeftCount: i - si,
						RightStart: prefix + sj + 1, RightCount: j - sj,
						LeftLines: midLRaw[si:i], RightLines: midRRaw[sj:j],
					})
					blockID++
				}
			}
		} else {
			blocks = append(blocks, DiffBlock{
				ID: blockID, Type: "change",
				LeftStart: prefix + 1, LeftCount: len(midL),
				RightStart: prefix + 1, RightCount: len(midR),
				LeftLines: midLRaw, RightLines: midRRaw,
			})
			blockID++
		}
	}

	if suffix > 0 {
		blocks = append(blocks, DiffBlock{
			ID: blockID, Type: "equal",
			LeftStart: n - suffix + 1, LeftCount: suffix,
			RightStart: m - suffix + 1, RightCount: suffix,
			LeftLines: leftRaw[n-suffix:], RightLines: rightRaw[m-suffix:],
		})
	}

	diffBlocks := 0
	for _, b := range blocks {
		if b.Type != "equal" {
			diffBlocks++
		}
	}
	return &TextCompareResult{
		Identical:  diffBlocks == 0,
		DiffBlocks: diffBlocks,
		Blocks:     blocks,
	}
}
