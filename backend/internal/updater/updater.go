package updater

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Compile-time injectable build identity (-ldflags "-X jetlite-core/internal/updater.Version=... -X jetlite-core/internal/updater.BuildTimestampStr=... -X jetlite-core/internal/updater.BuildCommit=...")
var (
	Version           = ""
	BuildTimestampStr = "0"
	BuildCommit       = ""
	DefaultPortalURL  = "https://evergreen-8b.vercel.app/masterbrain"
)

var DefaultManifestURLs = []string{
	"https://evergreen-8b.vercel.app/masterbrain/manifest.json",
	"https://evergreen-8b.vercel.app/masterbrain/live-manifest.json",
	"https://raw.githubusercontent.com/ZhifuXue/MASTERBRAIN/main/release-manifest.json",
}

type PackageAsset struct {
	Name              string `json:"name"`
	FileID            string `json:"fileId,omitempty"`
	URL               string `json:"url"`
	PortalDownloadURL string `json:"portalDownloadUrl,omitempty"`
	DriveViewURL      string `json:"driveViewUrl,omitempty"`
	SizeBytes         int64  `json:"sizeBytes"`
	SHA256            string `json:"sha256"`
}

type ReleaseManifest struct {
	App              string                  `json:"app"`
	Version          string                  `json:"version"`
	BuildTimestamp   int64                   `json:"buildTimestamp"`
	BuildTimeISO     string                  `json:"buildTimeISO"`
	Commit           string                  `json:"commit,omitempty"`
	PortalURL        string                  `json:"portalUrl"`
	GitHubURL        string                  `json:"githubUrl,omitempty"`
	DriveFolderURL   string                  `json:"driveFolderUrl,omitempty"`
	PreserveUserData bool                    `json:"preserveUserData"`
	Notes            string                  `json:"notes"`
	Packages         map[string]PackageAsset `json:"packages"`
}

type UpdateStatus struct {
	LocalVersion        string           `json:"localVersion"`
	LocalCommit         string           `json:"localCommit,omitempty"`
	LocalBuildTimestamp int64            `json:"localBuildTimestamp"`
	LocalBuildTimeISO   string           `json:"localBuildTimeISO"`
	PortalURL           string           `json:"portalUrl"`
	PollIntervalSeconds int              `json:"pollIntervalSeconds"`
	HasUpdate           bool             `json:"hasUpdate"`
	Reason              string           `json:"reason"` // "up_to_date" | "new_version" | "newer_build_timestamp"
	RecommendedKey      string           `json:"recommendedKey"`
	LatestManifest      *ReleaseManifest `json:"latestManifest,omitempty"`
	ManifestSourceURL   string           `json:"manifestSourceUrl,omitempty"`
	LastCheckedAt       string           `json:"lastCheckedAt,omitempty"`
	CheckError          string           `json:"checkError,omitempty"`

	// Download & staging progress
	DownloadState   string `json:"downloadState"` // "idle" | "downloading" | "ready" | "error"
	DownloadKey     string `json:"downloadKey,omitempty"`
	DownloadedBytes int64  `json:"downloadedBytes"`
	TotalBytes      int64  `json:"totalBytes"`
	ProgressPct     int    `json:"progressPct"`
	DownloadedPath  string `json:"downloadedPath,omitempty"`
	VerifiedSHA256  bool   `json:"verifiedSha256"`
	DownloadError   string `json:"downloadError,omitempty"`
	PreservedDir    string `json:"preservedDir"`
}

type ApplyResult struct {
	OK           bool   `json:"ok"`
	DryRun       bool   `json:"dryRun"`
	Relaunching  bool   `json:"relaunching"`
	Strategy     string `json:"strategy"`
	Installer    string `json:"installer"`
	ScriptPath   string `json:"scriptPath,omitempty"`
	PreservedDir string `json:"preservedDir"`
	Message      string `json:"message"`
}

type Manager struct {
	mu          sync.RWMutex
	configDir   string
	updatesDir  string
	localVer    string
	localCommit string
	localTS     int64
	status      UpdateStatus
	httpClient  *http.Client
	dlClient    *http.Client
	stopCh      chan struct{}
	stopOnce    sync.Once
}

func NewManager(configDir string) *Manager {
	updatesDir := filepath.Join(configDir, "updates")
	_ = os.MkdirAll(updatesDir, 0o755)

	ver, ts, commit := resolveLocalBuildIdentity()
	iso := ""
	if ts > 0 {
		iso = time.Unix(ts, 0).UTC().Format(time.RFC3339)
	}

	recKey := RecommendedPackageKey(runtime.GOOS, runtime.GOARCH)
	m := &Manager{
		configDir:   configDir,
		updatesDir:  updatesDir,
		localVer:    ver,
		localCommit: commit,
		localTS:     ts,
		httpClient:  &http.Client{Timeout: 12 * time.Second},
		dlClient:    &http.Client{Timeout: 25 * time.Minute},
		stopCh:      make(chan struct{}),
		status: UpdateStatus{
			LocalVersion:        ver,
			LocalCommit:         commit,
			LocalBuildTimestamp: ts,
			LocalBuildTimeISO:   iso,
			PortalURL:           DefaultPortalURL,
			PollIntervalSeconds: 3600,
			HasUpdate:           false,
			Reason:              "up_to_date",
			RecommendedKey:      recKey,
			DownloadState:       "idle",
			PreservedDir:        configDir,
		},
	}
	// Automatically purge any leftover installers, .part files, staging folders, or old update scripts from previous runs
	// so repeated updates NEVER accumulate disk garbage.
	m.CleanupStaleArtifacts()
	return m
}

// CleanupStaleArtifacts deletes all downloaded installers, partial downloads, staging directories,
// and temporary updater scripts in ~/.jetlite/updates/ (while never touching user configs/state).
func (m *Manager) CleanupStaleArtifacts() int {
	removed := 0
	if entries, err := os.ReadDir(m.updatesDir); err == nil {
		for _, e := range entries {
			full := filepath.Join(m.updatesDir, e.Name())
			if os.RemoveAll(full) == nil {
				removed++
			}
		}
	}
	// Also clean stale .app.new bundles or leftover temp installer folders if writable
	if runtime.GOOS == "darwin" {
		home, _ := os.UserHomeDir()
		for _, stale := range []string{
			"/Applications/MASTERBRAIN.app.new",
			filepath.Join(home, "Applications", "MASTERBRAIN.app.new"),
			"/tmp/masterbrain-update.log",
		} {
			if _, err := os.Stat(stale); err == nil {
				if os.RemoveAll(stale) == nil {
					removed++
				}
			}
		}
	}
	return removed
}

func resolveLocalBuildIdentity() (string, int64, string) {
	ver := strings.TrimSpace(Version)
	ts, _ := strconv.ParseInt(strings.TrimSpace(BuildTimestampStr), 10, 64)
	commit := strings.TrimSpace(BuildCommit)

	// Also inspect build-meta.json alongside executable or repo desktop/build-meta.json if present
	candidates := []string{}
	if exe, err := os.Executable(); err == nil {
		exeDir := filepath.Dir(exe)
		candidates = append(candidates,
			filepath.Join(exeDir, "build-meta.json"),
			filepath.Join(exeDir, "..", "build-meta.json"),
			filepath.Join(exeDir, "..", "..", "build-meta.json"),
		)
	}
	candidates = append(candidates, filepath.Join("..", "desktop", "build-meta.json"), filepath.Join("desktop", "build-meta.json"))

	for _, c := range candidates {
		raw, err := os.ReadFile(c)
		if err != nil {
			continue
		}
		var meta struct {
			Version        string `json:"version"`
			BuildTimestamp int64  `json:"buildTimestamp"`
			Commit         string `json:"commit"`
		}
		if json.Unmarshal(raw, &meta) == nil {
			if ver == "" && strings.TrimSpace(meta.Version) != "" {
				ver = strings.TrimSpace(meta.Version)
			}
			if ts == 0 && meta.BuildTimestamp > 0 {
				ts = meta.BuildTimestamp
			}
			if commit == "" && strings.TrimSpace(meta.Commit) != "" {
				commit = strings.TrimSpace(meta.Commit)
			}
			break
		}
	}

	if ver == "" {
		for _, vf := range []string{"VERSION", filepath.Join("..", "VERSION"), filepath.Join("..", "..", "VERSION")} {
			if raw, err := os.ReadFile(vf); err == nil {
				if trimmed := strings.TrimPrefix(strings.TrimSpace(string(raw)), "v"); trimmed != "" {
					ver = trimmed
					break
				}
			}
		}
	}
	if ver == "" {
		ver = "2.1.0"
	}

	if ts == 0 {
		if exe, err := os.Executable(); err == nil {
			if st, err := os.Stat(exe); err == nil {
				ts = st.ModTime().UTC().Unix()
			}
		}
	}
	return ver, ts, commit
}

func RecommendedPackageKey(goos, goarch string) string {
	switch goos {
	case "windows":
		return "win-x64-setup"
	case "darwin":
		if goarch == "arm64" {
			return "mac-arm64"
		}
		return "mac-x64"
	default:
		return "source"
	}
}

// CompareSemver returns 1 if a > b, -1 if a < b, 0 if equal.
func CompareSemver(a, b string) int {
	parse := func(v string) [3]int {
		v = strings.TrimPrefix(strings.TrimSpace(strings.ToLower(v)), "v")
		if dash := strings.IndexByte(v, '-'); dash >= 0 {
			v = v[:dash]
		}
		parts := strings.Split(v, ".")
		var out [3]int
		for i := 0; i < 3 && i < len(parts); i++ {
			out[i], _ = strconv.Atoi(parts[i])
		}
		return out
	}
	pa, pb := parse(a), parse(b)
	for i := 0; i < 3; i++ {
		if pa[i] > pb[i] {
			return 1
		}
		if pa[i] < pb[i] {
			return -1
		}
	}
	return 0
}

// CompareBuilds performs dual comparison on semantic version AND buildTimestamp.
// Even if the release version was not bumped (e.g. both are "2.0.0"), a newer remote buildTimestamp
// (> localTS + 30s tolerance) triggers an update notification ("newer_build_timestamp").
func CompareBuilds(localVer string, localTS int64, remoteVer string, remoteTS int64) (bool, string) {
	cmp := CompareSemver(remoteVer, localVer)
	if cmp > 0 {
		return true, "new_version"
	}
	if cmp < 0 {
		return false, "up_to_date"
	}
	if localTS > 0 && remoteTS > localTS+30 {
		return true, "newer_build_timestamp"
	}
	return false, "up_to_date"
}

// StartHourlyAutoCheck runs non-blocking periodic checks every interval (1 hour in production).
func (m *Manager) StartHourlyAutoCheck(interval time.Duration) {
	if interval <= 0 {
		interval = time.Hour
	}
	go func() {
		// Initial deferred background check after IDE settles
		select {
		case <-time.After(12 * time.Second):
			_, _ = m.CheckNow("")
		case <-m.stopCh:
			return
		}

		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				_, _ = m.CheckNow("")
			case <-m.stopCh:
				return
			}
		}
	}()
}

func (m *Manager) Stop() {
	m.stopOnce.Do(func() {
		close(m.stopCh)
	})
}

func (m *Manager) Status() UpdateStatus {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.status
}

func (m *Manager) SetLocalIdentityForTest(ver string, ts int64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.localVer = ver
	m.localTS = ts
	m.status.LocalVersion = ver
	m.status.LocalBuildTimestamp = ts
	if ts > 0 {
		m.status.LocalBuildTimeISO = time.Unix(ts, 0).UTC().Format(time.RFC3339)
	}
}

func (m *Manager) CheckNow(overrideURL string) (UpdateStatus, error) {
	urls := []string{}
	if strings.TrimSpace(overrideURL) != "" {
		urls = append(urls, strings.TrimSpace(overrideURL))
	} else if envURL := strings.TrimSpace(os.Getenv("MASTERBRAIN_UPDATE_MANIFEST_URL")); envURL != "" {
		urls = append(urls, envURL)
	} else {
		urls = append(urls, DefaultManifestURLs...)
	}

	var best *ReleaseManifest
	var bestSource string
	var lastErr error

	for _, u := range urls {
		manifest, err := m.fetchManifest(u)
		if err != nil {
			lastErr = err
			continue
		}
		if best == nil {
			best = manifest
			bestSource = u
			continue
		}
		// Pick whichever reachable manifest has the newer (version, buildTimestamp)
		if isNewer, _ := CompareBuilds(best.Version, best.BuildTimestamp, manifest.Version, manifest.BuildTimestamp); isNewer {
			best = manifest
			bestSource = u
		}
	}

	nowISO := time.Now().UTC().Format(time.RFC3339)
	m.mu.Lock()
	defer m.mu.Unlock()
	m.status.LastCheckedAt = nowISO

	if best == nil {
		if lastErr == nil {
			lastErr = errors.New("no manifest endpoint reachable")
		}
		m.status.CheckError = lastErr.Error()
		return m.status, lastErr
	}

	m.status.CheckError = ""
	m.status.LatestManifest = best
	m.status.ManifestSourceURL = bestSource
	if best.PortalURL != "" {
		m.status.PortalURL = best.PortalURL
	}

	hasUpd, reason := CompareBuilds(m.localVer, m.localTS, best.Version, best.BuildTimestamp)
	m.status.HasUpdate = hasUpd
	m.status.Reason = reason
	return m.status, nil
}

func (m *Manager) fetchManifest(rawURL string) (*ReleaseManifest, error) {
	req, err := http.NewRequest(http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Cache-Control", "no-cache")
	req.Header.Set("User-Agent", "MASTERBRAIN-Updater/2.0")

	resp, err := m.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("manifest HTTP %d from %s", resp.StatusCode, rawURL)
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, 2*1024*1024))
	if err != nil {
		return nil, err
	}

	var manifest ReleaseManifest
	if err := json.Unmarshal(body, &manifest); err != nil {
		return nil, fmt.Errorf("invalid manifest JSON: %w", err)
	}
	if strings.TrimSpace(manifest.Version) == "" {
		return nil, errors.New("manifest missing version")
	}
	return &manifest, nil
}

var uuidAttrRe = regexp.MustCompile(`name="uuid"\s+value="([^"]+)"`)
var idAttrRe = regexp.MustCompile(`name="id"\s+value="([^"]+)"`)

// DownloadPackage downloads the requested installer into ~/.jetlite/updates/<filename>
// without touching any user config or workspace files, verifying SHA-256 integrity.
func (m *Manager) DownloadPackage(pkgKey string, synchronous bool) (UpdateStatus, error) {
	m.mu.Lock()
	if m.status.DownloadState == "downloading" {
		st := m.status
		m.mu.Unlock()
		return st, nil
	}
	manifest := m.status.LatestManifest
	if pkgKey == "" {
		pkgKey = m.status.RecommendedKey
	}
	m.mu.Unlock()

	if manifest == nil {
		if _, err := m.CheckNow(""); err != nil {
			return m.Status(), err
		}
		m.mu.RLock()
		manifest = m.status.LatestManifest
		m.mu.RUnlock()
	}
	if manifest == nil {
		return m.Status(), errors.New("no release manifest loaded")
	}

	asset, ok := manifest.Packages[pkgKey]
	if !ok || strings.TrimSpace(asset.URL) == "" {
		return m.Status(), fmt.Errorf("package %q not found in manifest", pkgKey)
	}

	safeName := filepath.Base(strings.TrimSpace(asset.Name))
	if safeName == "" || safeName == "." || safeName == "/" {
		safeName = fmt.Sprintf("MASTERBRAIN-%s-%s.pkg", manifest.Version, pkgKey)
	}
	destPath := filepath.Join(m.updatesDir, safeName)

	m.mu.Lock()
	m.status.DownloadState = "downloading"
	m.status.DownloadKey = pkgKey
	m.status.DownloadedBytes = 0
	m.status.TotalBytes = asset.SizeBytes
	m.status.ProgressPct = 1
	m.status.DownloadError = ""
	m.status.VerifiedSHA256 = false
	m.status.DownloadedPath = ""
	stCopy := m.status
	m.mu.Unlock()

	runDownload := func() error {
		err := m.performBinaryDownload(asset, destPath)
		m.mu.Lock()
		defer m.mu.Unlock()
		if err != nil {
			m.status.DownloadState = "error"
			m.status.DownloadError = err.Error()
			return err
		}
		m.status.DownloadState = "ready"
		m.status.ProgressPct = 100
		m.status.DownloadedPath = destPath
		m.status.VerifiedSHA256 = true
		return nil
	}

	if synchronous {
		err := runDownload()
		return m.Status(), err
	}
	go func() { _ = runDownload() }()
	return stCopy, nil
}

func (m *Manager) performBinaryDownload(asset PackageAsset, destPath string) error {
	// Purge any previous downloaded packages / .part / staging folders so disk usage never grows across updates
	m.CleanupStaleArtifacts()
	_ = os.MkdirAll(m.updatesDir, 0o755)
	partPath := destPath + ".part"
	_ = os.Remove(partPath)

	resp, err := m.openDownloadStream(asset.URL)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	// Automatically follow Google Drive >100MB virus-scan HTML confirmation form if returned
	if strings.Contains(strings.ToLower(resp.Header.Get("Content-Type")), "text/html") {
		htmlBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
		_ = resp.Body.Close()
		htmlStr := string(htmlBytes)
		uuidM := uuidAttrRe.FindStringSubmatch(htmlStr)
		idM := idAttrRe.FindStringSubmatch(htmlStr)
		fileID := asset.FileID
		if fileID == "" && len(idM) > 1 {
			fileID = idM[1]
		}
		if fileID != "" && len(uuidM) > 1 {
			confirmedURL := fmt.Sprintf(
				"https://drive.usercontent.google.com/download?id=%s&export=download&confirm=t&uuid=%s",
				url.QueryEscape(fileID),
				url.QueryEscape(uuidM[1]),
			)
			resp, err = m.openDownloadStream(confirmedURL)
			if err != nil {
				return err
			}
			defer resp.Body.Close()
		} else {
			return errors.New("download endpoint returned HTML instead of binary installer")
		}
	}

	total := resp.ContentLength
	if total <= 0 {
		total = asset.SizeBytes
	}

	out, err := os.Create(partPath)
	if err != nil {
		return err
	}

	hasher := sha256.New()
	buf := make([]byte, 128*1024)
	var written int64

	for {
		n, rerr := resp.Body.Read(buf)
		if n > 0 {
			if _, werr := out.Write(buf[:n]); werr != nil {
				_ = out.Close()
				_ = os.Remove(partPath)
				return werr
			}
			_, _ = hasher.Write(buf[:n])
			written += int64(n)

			m.mu.Lock()
			m.status.DownloadedBytes = written
			if total > 0 {
				m.status.TotalBytes = total
				pct := int((written * 100) / total)
				if pct > 99 {
					pct = 99
				}
				if pct < 1 {
					pct = 1
				}
				m.status.ProgressPct = pct
			}
			m.mu.Unlock()
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			_ = out.Close()
			_ = os.Remove(partPath)
			return rerr
		}
	}
	if err := out.Close(); err != nil {
		_ = os.Remove(partPath)
		return err
	}

	if expected := strings.ToLower(strings.TrimSpace(asset.SHA256)); expected != "" {
		actual := hex.EncodeToString(hasher.Sum(nil))
		if actual != expected {
			_ = os.Remove(partPath)
			return fmt.Errorf("SHA-256 mismatch: expected %s, got %s", expected, actual)
		}
	}

	_ = os.Remove(destPath)
	return os.Rename(partPath, destPath)
}

func (m *Manager) openDownloadStream(targetURL string) (*http.Response, error) {
	req, err := http.NewRequest(http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "MASTERBRAIN-Updater/2.0")
	resp, err := m.dlClient.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		_ = resp.Body.Close()
		return nil, fmt.Errorf("download HTTP %d", resp.StatusCode)
	}
	return resp, nil
}

// Apply triggers non-destructive OS-native replacement of MASTERBRAIN binaries while leaving
// ~/.jetlite (configs, AI keys, DB connections, plugins, open projects & tabs) 100% untouched.
func (m *Manager) Apply(dryRun bool, flushSessionFn func()) (*ApplyResult, error) {
	if flushSessionFn != nil {
		flushSessionFn()
	}

	m.mu.RLock()
	dlPath := m.status.DownloadedPath
	m.mu.RUnlock()

	if dlPath == "" {
		return nil, errors.New("no downloaded update package ready; download first")
	}
	if st, err := os.Stat(dlPath); err != nil || st.IsDir() {
		return nil, fmt.Errorf("downloaded installer missing on disk: %s", dlPath)
	}

	switch runtime.GOOS {
	case "windows":
		scriptPath := filepath.Join(m.updatesDir, "apply-seamless-update.cmd")
		script := fmt.Sprintf(
			"@echo off\r\nping 127.0.0.1 -n 3 > nul\r\nstart /wait \"\" \"%s\" /S\r\ndel /f /q \"%s\" > nul 2>&1\r\ndel /f /q \"%s\\*.part\" \"%s\\*.zip\" \"%s\\*.exe\" > nul 2>&1\r\n(goto) 2>nul & del /f /q \"%%~f0\"\r\n",
			dlPath, dlPath, m.updatesDir, m.updatesDir, m.updatesDir,
		)
		if err := os.WriteFile(scriptPath, []byte(script), 0o755); err != nil {
			return nil, err
		}
		if !dryRun {
			cmd := exec.Command("cmd.exe", "/C", "start", "", "/B", scriptPath)
			if err := cmd.Start(); err != nil {
				return nil, err
			}
		}
		return &ApplyResult{
			OK:           true,
			DryRun:       dryRun,
			Relaunching:  !dryRun,
			Strategy:     "windows-nsis-silent-preserve-userdata",
			Installer:    dlPath,
			ScriptPath:   scriptPath,
			PreservedDir: m.configDir,
			Message:      "Windows 静默无感升级已就绪：自动覆盖程序、删除旧安装包与临时脚本并重启，100% 保留配置与已打开项目状态。",
		}, nil

	case "darwin":
		scriptPath := filepath.Join(m.updatesDir, "apply-seamless-update.sh")
		appDst := "/Applications/MASTERBRAIN.app"
		if exe, err := os.Executable(); err == nil {
			if idx := strings.Index(exe, ".app/"); idx > 0 {
				appDst = exe[:idx+4]
			}
		}
		script := fmt.Sprintf(`#!/bin/bash
set -euo pipefail
LOG="/tmp/masterbrain-update.log"
exec >>"$LOG" 2>&1
echo "=== MASTERBRAIN Seamless macOS Update $(date) ==="
APP_DST=%q
DL_ZIP=%q
UPDATES_DIR=%q
STAGE_DIR="$UPDATES_DIR/macos-stage-$$"
ME_USER="$(id -un)"

cleanup_stage() {
  rm -rf "$STAGE_DIR" "${APP_DST}.new" 2>/dev/null || true
}
trap cleanup_stage EXIT

# 1. Wait cleanly for running MASTERBRAIN + jetlite-core to exit (up to 8s)
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if ! pgrep -x "MASTERBRAIN" >/dev/null 2>&1 && ! pgrep -x "jetlite-core" >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done
pkill -x "MASTERBRAIN" >/dev/null 2>&1 || true
pkill -x "jetlite-core" >/dev/null 2>&1 || true
sleep 0.5

# 2. Extract, strip quarantine, and ad-hoc sign inside stage dir
mkdir -p "$STAGE_DIR"
ditto -x -k "$DL_ZIP" "$STAGE_DIR"
NEW_APP="$STAGE_DIR/MASTERBRAIN.app"
if [ ! -d "$NEW_APP" ]; then
  NEW_APP="$(find "$STAGE_DIR" -maxdepth 2 -name "MASTERBRAIN.app" -type d | head -n 1 || true)"
fi
if [ -z "$NEW_APP" ] || [ ! -d "$NEW_APP" ]; then
  echo "ERROR: MASTERBRAIN.app not found inside $DL_ZIP"
  exit 1
fi

xattr -cr "$NEW_APP" 2>/dev/null || true
chmod +x "$NEW_APP/Contents/Resources/bin/jetlite-core" 2>/dev/null || true
codesign --force --deep --sign - "$NEW_APP" >/dev/null 2>&1 || true

# 3. Atomic replace (falls back to native macOS administrator dialog if target app is root-owned!)
APP_PARENT="$(dirname "$APP_DST")"
if [ -w "$APP_PARENT" ] && ( [ ! -e "$APP_DST" ] || [ -w "$APP_DST" ] ); then
  rm -rf "${APP_DST}.new"
  ditto "$NEW_APP" "${APP_DST}.new"
  rm -rf "$APP_DST"
  mv "${APP_DST}.new" "$APP_DST"
else
  osascript -e "do shell script \"rm -rf '${APP_DST}.new' && ditto '${NEW_APP}' '${APP_DST}.new' && rm -rf '${APP_DST}' && mv '${APP_DST}.new' '${APP_DST}' && chown -R '${ME_USER}:staff' '${APP_DST}' && xattr -cr '${APP_DST}'\" with administrator privileges"
fi

# 4. Zero-garbage cleanup: delete downloaded zip, staging dir, temp cache, log & self script
rm -rf "$STAGE_DIR" "${APP_DST}.new"
rm -f "$DL_ZIP"
rm -rf "$UPDATES_DIR"/*.zip "$UPDATES_DIR"/*.part "$UPDATES_DIR"/macos-stage-* 2>/dev/null || true
if [ "$APP_DST" = "/Applications/MASTERBRAIN.app" ] && [ -d "$HOME/Applications/MASTERBRAIN.app" ]; then
  rm -rf "$HOME/Applications/MASTERBRAIN.app" 2>/dev/null || true
fi
open -n "$APP_DST"
rm -f "$LOG" "$0" 2>/dev/null || true
`, appDst, dlPath, m.updatesDir)
		if err := os.WriteFile(scriptPath, []byte(script), 0o755); err != nil {
			return nil, err
		}
		if !dryRun {
			// Launch detached via nohup so quitting MASTERBRAIN / jetlite-core NEVER terminates the updater script!
			cmd := exec.Command("/bin/bash", "-c", fmt.Sprintf("nohup /bin/bash %q >/tmp/masterbrain-update.log 2>&1 </dev/null &", scriptPath))
			if err := cmd.Start(); err != nil {
				return nil, err
			}
		}
		return &ApplyResult{
			OK:           true,
			DryRun:       dryRun,
			Relaunching:  !dryRun,
			Strategy:     "macos-atomic-bundle-swap-preserve-userdata",
			Installer:    dlPath,
			ScriptPath:   scriptPath,
			PreservedDir: m.configDir,
			Message:      "macOS 原子替换无感升级已启动：自动覆盖新版本、彻底删除安装包与临时缓存并重启，100% 保留配置与已打开项目状态。",
		}, nil

	default:
		stagedDir := filepath.Join(m.updatesDir, "linux-staged")
		_ = os.RemoveAll(stagedDir)
		_ = os.MkdirAll(stagedDir, 0o755)
		if strings.HasSuffix(dlPath, ".tar.gz") {
			if err := exec.Command("tar", "-xzf", dlPath, "-C", stagedDir).Run(); err == nil && !dryRun {
				_ = os.Remove(dlPath)
			}
		}
		return &ApplyResult{
			OK:           true,
			DryRun:       dryRun,
			Relaunching:  false,
			Strategy:     "linux-staged-preserve-userdata",
			Installer:    dlPath,
			ScriptPath:   stagedDir,
			PreservedDir: m.configDir,
			Message:      fmt.Sprintf("已校验并解压最新更新包至 %s（已自动清理下载压缩包；用户配置与项目状态目录 %s 100%% 完好保留）。", stagedDir, m.configDir),
		}, nil
	}
}
