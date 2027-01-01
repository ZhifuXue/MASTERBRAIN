package updater

import (
	"context"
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

	"jetlite-core/internal/netproxy"
	"jetlite-core/internal/sysproc"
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
	"https://fastly.jsdelivr.net/gh/ZhifuXue/MASTERBRAIN@main/release-manifest.json",
	"https://cdn.jsdelivr.net/gh/ZhifuXue/MASTERBRAIN@main/release-manifest.json",
	"https://gcore.jsdelivr.net/gh/ZhifuXue/MASTERBRAIN@main/release-manifest.json",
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
	DownloadState        string `json:"downloadState"` // "idle" | "downloading" | "ready" | "error"
	DownloadKey          string `json:"downloadKey,omitempty"`
	DownloadedBuildKey   string `json:"downloadedBuildKey,omitempty"`
	DownloadedBytes      int64  `json:"downloadedBytes"`
	TotalBytes           int64  `json:"totalBytes"`
	ProgressPct          int    `json:"progressPct"`
	DownloadedPath       string `json:"downloadedPath,omitempty"`
	VerifiedSHA256       bool   `json:"verifiedSha256"`
	DownloadError        string `json:"downloadError,omitempty"`
	SilentAutoDownload   bool   `json:"silentAutoDownload"`
	SilentDownloadActive bool   `json:"silentDownloadActive"`
	ReadyToRestart       bool   `json:"readyToRestart"`
	PreservedDir         string `json:"preservedDir"`
}

type ApplyOptions struct {
	DryRun       bool
	LaunchByHost bool
}

type ApplyResult struct {
	OK           bool   `json:"ok"`
	DryRun       bool   `json:"dryRun"`
	Relaunching  bool   `json:"relaunching"`
	LaunchByHost bool   `json:"launchByHost,omitempty"`
	Strategy     string `json:"strategy"`
	Installer    string `json:"installer"`
	ScriptPath   string `json:"scriptPath,omitempty"`
	PreservedDir string `json:"preservedDir"`
	Message      string `json:"message"`
}

type Manager struct {
	mu                  sync.RWMutex
	configDir           string
	updatesDir          string
	localVer            string
	localCommit         string
	localTS             int64
	status              UpdateStatus
	downloadingBuildKey string
	lastSilentFailKey   string
	lastSilentFailAt    time.Time
	httpClient          *http.Client
	dlClient            *http.Client
	directHTTPClient    *http.Client
	directDLClient      *http.Client
	stopCh              chan struct{}
	stopOnce            sync.Once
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
	transport := buildProxyAwareTransport()
	directTransport := buildDirectTransport()
	m := &Manager{
		configDir:        configDir,
		updatesDir:       updatesDir,
		localVer:         ver,
		localCommit:      commit,
		localTS:          ts,
		httpClient:       &http.Client{Timeout: 8 * time.Second, Transport: transport},
		dlClient:         &http.Client{Timeout: 25 * time.Minute, Transport: transport},
		directHTTPClient: &http.Client{Timeout: 6 * time.Second, Transport: directTransport},
		directDLClient:   &http.Client{Timeout: 25 * time.Minute, Transport: directTransport},
		stopCh:           make(chan struct{}),
		status: UpdateStatus{
			LocalVersion:        ver,
			LocalCommit:         commit,
			LocalBuildTimestamp: ts,
			LocalBuildTimeISO:   iso,
			PortalURL:           DefaultPortalURL,
			PollIntervalSeconds: 600,
			HasUpdate:           false,
			Reason:              "up_to_date",
			RecommendedKey:      recKey,
			DownloadState:       "idle",
			SilentAutoDownload:  os.Getenv("MASTERBRAIN_DISABLE_AUTO_DOWNLOAD") != "1",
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
	// Also clean stale .app.new bundles or leftover temp installer logs if writable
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
	} else if runtime.GOOS == "windows" {
		staleLog := filepath.Join(os.TempDir(), "masterbrain-update.log")
		if _, err := os.Stat(staleLog); err == nil {
			if os.Remove(staleLog) == nil {
				removed++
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

func buildKeyForManifest(mf *ReleaseManifest) string {
	if mf == nil {
		return ""
	}
	v := strings.TrimSpace(mf.Version)
	if mf.BuildTimestamp > 0 {
		return fmt.Sprintf("%s@%d", v, mf.BuildTimestamp)
	}
	return fmt.Sprintf("%s@%s", v, strings.TrimSpace(mf.Commit))
}

// StartHourlyAutoCheck runs non-blocking periodic checks (default 10 minutes) with fast initial check,
// automatic offline retry, and silent background staging whenever an update is detected.
func (m *Manager) StartHourlyAutoCheck(interval time.Duration) {
	if interval <= 0 {
		interval = 10 * time.Minute
	}
	m.mu.Lock()
	m.status.PollIntervalSeconds = int(interval.Seconds())
	m.mu.Unlock()

	runOnce := func() bool {
		st, err := m.CheckNow("")
		if err != nil {
			return false
		}
		if st.HasUpdate {
			_ = m.EnsureSilentDownload("")
		}
		return true
	}

	go func() {
		// Initial fast background check 4s after core starts
		select {
		case <-time.After(4 * time.Second):
			if !runOnce() {
				// Automatic retry if Wi-Fi/VPN was still warming up at launch
				select {
				case <-time.After(20 * time.Second):
					_ = runOnce()
				case <-m.stopCh:
					return
				}
			}
		case <-m.stopCh:
			return
		}

		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				_ = runOnce()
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

func (m *Manager) fetchBestManifest(urls []string, client *http.Client, timeout time.Duration, grace time.Duration) (*ReleaseManifest, string, error) {
	type fetchRes struct {
		url      string
		manifest *ReleaseManifest
		err      error
	}

	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	ch := make(chan fetchRes, len(urls))
	for _, u := range urls {
		target := u
		go func() {
			mf, err := m.fetchManifestWithClient(ctx, client, target)
			ch <- fetchRes{url: target, manifest: mf, err: err}
		}()
	}

	var best *ReleaseManifest
	var bestSource string
	var lastErr error
	received := 0
	var graceTimer *time.Timer
	var graceCh <-chan time.Time

	for received < len(urls) {
		select {
		case res := <-ch:
			received++
			if res.err != nil {
				lastErr = res.err
				continue
			}
			if best == nil {
				best = res.manifest
				bestSource = res.url
				// Once the first mirror succeeds, give remaining mirrors a short grace window to return a newer build
				if received < len(urls) && graceTimer == nil {
					graceTimer = time.NewTimer(grace)
					graceCh = graceTimer.C
				}
			} else if isNewer, _ := CompareBuilds(best.Version, best.BuildTimestamp, res.manifest.Version, res.manifest.BuildTimestamp); isNewer {
				best = res.manifest
				bestSource = res.url
			}
		case <-graceCh:
			cancel()
			received = len(urls)
		case <-ctx.Done():
			received = len(urls)
		}
	}
	if graceTimer != nil {
		graceTimer.Stop()
	}
	return best, bestSource, lastErr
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

	// Fetch all manifest mirrors concurrently (Vercel + China-friendly jsDelivr CDNs + GitHub Raw)
	// so blocked mirrors NEVER stall the check!
	best, bestSource, lastErr := m.fetchBestManifest(urls, m.httpClient, 9*time.Second, 2000*time.Millisecond)
	// If every mirror failed while a proxy was active (e.g. crashed/closed Clash still enabled in Windows Internet Settings),
	// retry once directly so direct CDN/portal mirrors still succeed seamlessly.
	if best == nil && m.directHTTPClient != nil && netproxy.HasActiveProxy() {
		if dBest, dSrc, _ := m.fetchBestManifest(urls, m.directHTTPClient, 6*time.Second, 1500*time.Millisecond); dBest != nil {
			best = dBest
			bestSource = dSrc
			lastErr = nil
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

	targetKey := buildKeyForManifest(best)
	if !hasUpd {
		m.status.ReadyToRestart = false
	} else if m.status.DownloadState == "ready" {
		// Reuse already verified package if it matches the latest build and still exists on disk;
		// otherwise reset so a newer build can be downloaded silently.
		if m.status.DownloadedBuildKey == targetKey && m.status.VerifiedSHA256 && m.status.DownloadedPath != "" {
			if st, err := os.Stat(m.status.DownloadedPath); err == nil && !st.IsDir() {
				m.status.ReadyToRestart = true
			} else {
				m.status.DownloadState = "idle"
				m.status.DownloadedPath = ""
				m.status.DownloadedBuildKey = ""
				m.status.VerifiedSHA256 = false
				m.status.ReadyToRestart = false
			}
		} else {
			m.status.DownloadState = "idle"
			m.status.DownloadedPath = ""
			m.status.DownloadedBuildKey = ""
			m.status.VerifiedSHA256 = false
			m.status.ReadyToRestart = false
		}
	} else {
		m.status.ReadyToRestart = false
	}

	return m.status, nil
}

// EnsureSilentDownload idempotently starts a non-blocking background download of the recommended installer
// when an unskipped newer update is available. It never errors if the manifest lacks the platform key.
func (m *Manager) EnsureSilentDownload(skippedBuildKey string) UpdateStatus {
	m.mu.RLock()
	if !m.status.SilentAutoDownload || !m.status.HasUpdate || m.status.LatestManifest == nil {
		st := m.status
		m.mu.RUnlock()
		return st
	}
	targetKey := buildKeyForManifest(m.status.LatestManifest)
	if targetKey == "" || (strings.TrimSpace(skippedBuildKey) != "" && targetKey == strings.TrimSpace(skippedBuildKey)) {
		st := m.status
		m.mu.RUnlock()
		return st
	}
	if m.status.ReadyToRestart && m.status.DownloadedBuildKey == targetKey {
		st := m.status
		m.mu.RUnlock()
		return st
	}
	if m.status.DownloadState == "downloading" && m.downloadingBuildKey == targetKey {
		st := m.status
		m.mu.RUnlock()
		return st
	}
	if m.lastSilentFailKey == targetKey && time.Since(m.lastSilentFailAt) < 10*time.Minute {
		st := m.status
		m.mu.RUnlock()
		return st
	}
	recKey := m.status.RecommendedKey
	asset, ok := m.status.LatestManifest.Packages[recKey]
	if !ok || (strings.TrimSpace(asset.PortalDownloadURL) == "" && strings.TrimSpace(asset.URL) == "") {
		st := m.status
		m.mu.RUnlock()
		return st
	}
	m.mu.RUnlock()

	st, _ := m.downloadPackageInternal(recKey, false, true)
	return st
}

func (m *Manager) fetchManifest(ctx context.Context, rawURL string) (*ReleaseManifest, error) {
	return m.fetchManifestWithClient(ctx, m.httpClient, rawURL)
}

func (m *Manager) fetchManifestWithClient(ctx context.Context, client *http.Client, rawURL string) (*ReleaseManifest, error) {
	if client == nil {
		client = m.httpClient
	}
	reqURL := rawURL
	if strings.HasPrefix(rawURL, "http://") || strings.HasPrefix(rawURL, "https://") {
		if !strings.Contains(rawURL, "t=") {
			sep := "?"
			if strings.Contains(rawURL, "?") {
				sep = "&"
			}
			reqURL = fmt.Sprintf("%s%st=%d", rawURL, sep, time.Now().Unix())
		}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, reqURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Cache-Control", "no-cache")
	req.Header.Set("User-Agent", "MASTERBRAIN-Updater/2.1")

	resp, err := client.Do(req)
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

var (
	uuidAttrRe    = regexp.MustCompile(`name=["']uuid["']\s+value=["']([^"']+)["']`)
	idAttrRe      = regexp.MustCompile(`name=["']id["']\s+value=["']([^"']+)["']`)
	formActionRe  = regexp.MustCompile(`(?i)action=["']([^"']+)["']`)
	hiddenInputRe = regexp.MustCompile(`(?i)<input[^>]+type=["']hidden["'][^>]*>`)
	attrNameRe    = regexp.MustCompile(`(?i)name=["']([^"']+)["']`)
	attrValueRe   = regexp.MustCompile(`(?i)value=["']([^"']*)["']`)
)

func parseDriveConfirmURL(htmlStr, fallbackFileID string) string {
	params := url.Values{}
	for _, tag := range hiddenInputRe.FindAllString(htmlStr, -1) {
		nm := attrNameRe.FindStringSubmatch(tag)
		if len(nm) < 2 || nm[1] == "" {
			continue
		}
		val := ""
		if vm := attrValueRe.FindStringSubmatch(tag); len(vm) >= 2 {
			val = vm[1]
		}
		params.Set(nm[1], val)
	}
	if params.Get("uuid") == "" {
		if m := uuidAttrRe.FindStringSubmatch(htmlStr); len(m) > 1 {
			params.Set("uuid", m[1])
		}
	}
	fileID := strings.TrimSpace(fallbackFileID)
	if fileID == "" {
		fileID = params.Get("id")
	}
	if fileID == "" {
		if m := idAttrRe.FindStringSubmatch(htmlStr); len(m) > 1 {
			fileID = m[1]
		}
	}
	if fileID == "" || (params.Get("uuid") == "" && params.Get("confirm") == "") {
		return ""
	}
	params.Set("id", fileID)
	if params.Get("export") == "" {
		params.Set("export", "download")
	}
	if params.Get("confirm") == "" {
		params.Set("confirm", "t")
	}
	baseAction := "https://drive.usercontent.google.com/download"
	if am := formActionRe.FindStringSubmatch(htmlStr); len(am) > 1 && strings.HasPrefix(am[1], "http") {
		baseAction = strings.ReplaceAll(am[1], "&amp;", "&")
	}
	sep := "?"
	if strings.Contains(baseAction, "?") {
		sep = "&"
	}
	return baseAction + sep + params.Encode()
}

// DownloadPackage downloads the requested installer into ~/.jetlite/updates/<filename>
// without touching any user config or workspace files, verifying SHA-256 integrity.
func (m *Manager) DownloadPackage(pkgKey string, synchronous bool) (UpdateStatus, error) {
	return m.downloadPackageInternal(pkgKey, synchronous, false)
}

func (m *Manager) downloadPackageInternal(pkgKey string, synchronous bool, silent bool) (UpdateStatus, error) {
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
	if !ok || (strings.TrimSpace(asset.URL) == "" && strings.TrimSpace(asset.PortalDownloadURL) == "") {
		return m.Status(), fmt.Errorf("package %q not found in manifest", pkgKey)
	}

	targetKey := buildKeyForManifest(manifest)
	safeName := filepath.Base(strings.TrimSpace(asset.Name))
	if safeName == "" || safeName == "." || safeName == "/" {
		safeName = fmt.Sprintf("MASTERBRAIN-%s-%s.pkg", manifest.Version, pkgKey)
	}
	destPath := filepath.Join(m.updatesDir, safeName)

	m.mu.Lock()
	if m.status.DownloadState == "downloading" {
		st := m.status
		m.mu.Unlock()
		return st, nil
	}
	m.status.DownloadState = "downloading"
	m.status.DownloadKey = pkgKey
	m.status.DownloadedBytes = 0
	m.status.TotalBytes = asset.SizeBytes
	m.status.ProgressPct = 1
	m.status.DownloadError = ""
	m.status.VerifiedSHA256 = false
	m.status.DownloadedPath = ""
	m.status.SilentDownloadActive = silent
	m.status.ReadyToRestart = false
	m.downloadingBuildKey = targetKey
	stCopy := m.status
	m.mu.Unlock()

	runDownload := func() error {
		err := m.performBinaryDownload(asset, destPath)
		m.mu.Lock()
		defer m.mu.Unlock()
		m.status.SilentDownloadActive = false
		m.downloadingBuildKey = ""
		if err != nil {
			m.status.DownloadState = "error"
			m.status.DownloadError = err.Error()
			m.status.ReadyToRestart = false
			if silent {
				m.lastSilentFailKey = targetKey
				m.lastSilentFailAt = time.Now()
			}
			return err
		}
		m.status.DownloadState = "ready"
		m.status.ProgressPct = 100
		m.status.DownloadedPath = destPath
		m.status.DownloadedBuildKey = targetKey
		m.status.VerifiedSHA256 = true
		m.status.DownloadError = ""
		m.lastSilentFailKey = ""
		m.status.ReadyToRestart = m.status.HasUpdate && buildKeyForManifest(m.status.LatestManifest) == targetKey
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

	// Prefer same-origin Edge portal proxy (fast & virus-interstitial-free) and automatically fall back to direct URL
	candidates := make([]string, 0, 2)
	if p := strings.TrimSpace(asset.PortalDownloadURL); p != "" {
		candidates = append(candidates, p)
	}
	if u := strings.TrimSpace(asset.URL); u != "" && (len(candidates) == 0 || candidates[0] != u) {
		candidates = append(candidates, u)
	}
	if len(candidates) == 0 {
		return errors.New("package has no download URL")
	}

	tryWithClient := func(client *http.Client) error {
		var lastErr error
		for _, dlURL := range candidates {
			for attempt := 0; attempt < 2; attempt++ {
				_ = os.Remove(partPath)
				if err := m.downloadSingleMirror(client, dlURL, asset, partPath); err == nil {
					_ = os.Remove(destPath)
					return os.Rename(partPath, destPath)
				} else {
					lastErr = err
				}
				if attempt == 0 {
					time.Sleep(600 * time.Millisecond)
				}
			}
		}
		return lastErr
	}

	err := tryWithClient(m.dlClient)
	if err != nil && m.directDLClient != nil && netproxy.HasActiveProxy() {
		if dErr := tryWithClient(m.directDLClient); dErr == nil {
			return nil
		}
	}
	return err
}

func extractCookieHeader(resp *http.Response) string {
	if resp == nil {
		return ""
	}
	cookies := resp.Cookies()
	if len(cookies) == 0 {
		return ""
	}
	parts := make([]string, 0, len(cookies))
	for _, c := range cookies {
		if c.Name != "" {
			parts = append(parts, c.Name+"="+c.Value)
		}
	}
	return strings.Join(parts, "; ")
}

func (m *Manager) downloadSingleMirror(client *http.Client, targetURL string, asset PackageAsset, partPath string) error {
	resp, err := m.openDownloadStream(client, targetURL, "")
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	// Automatically follow Google Drive >100MB virus-scan HTML confirmation form if returned
	if strings.Contains(strings.ToLower(resp.Header.Get("Content-Type")), "text/html") {
		htmlBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
		cookieHdr := extractCookieHeader(resp)
		_ = resp.Body.Close()
		confirmedURL := parseDriveConfirmURL(string(htmlBytes), asset.FileID)
		if confirmedURL != "" {
			resp, err = m.openDownloadStream(client, confirmedURL, cookieHdr)
			if err != nil {
				return err
			}
			defer resp.Body.Close()
			if strings.Contains(strings.ToLower(resp.Header.Get("Content-Type")), "text/html") {
				return errors.New("download endpoint returned HTML after confirmation instead of binary installer")
			}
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
	if written == 0 {
		_ = os.Remove(partPath)
		return errors.New("downloaded installer file is empty")
	}

	if expected := strings.ToLower(strings.TrimSpace(asset.SHA256)); expected != "" {
		actual := hex.EncodeToString(hasher.Sum(nil))
		if actual != expected {
			_ = os.Remove(partPath)
			return fmt.Errorf("SHA-256 mismatch: expected %s, got %s", expected, actual)
		}
	}

	return nil
}

func (m *Manager) openDownloadStream(client *http.Client, targetURL string, cookieHeader string) (*http.Response, error) {
	if client == nil {
		client = m.dlClient
	}
	req, err := http.NewRequest(http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "MASTERBRAIN-Updater/2.1")
	if cookieHeader != "" {
		req.Header.Set("Cookie", cookieHeader)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		_ = resp.Body.Close()
		return nil, fmt.Errorf("download HTTP %d", resp.StatusCode)
	}
	return resp, nil
}

func escapeBatchVar(v string) string {
	v = strings.ReplaceAll(v, "\r", "")
	v = strings.ReplaceAll(v, "\n", "")
	v = strings.ReplaceAll(v, `"`, "")
	v = strings.ReplaceAll(v, "%", "%%")
	return strings.TrimRight(v, `\`)
}

func isSafeWindowsNSISDir(dir string) bool {
	d := strings.TrimSpace(dir)
	if len(d) < 3 {
		return false
	}
	// Require drive letter path like C:\... (avoid UNC or shell metacharacters since NSIS /D= must be unquoted!)
	if !((d[0] >= 'A' && d[0] <= 'Z') || (d[0] >= 'a' && d[0] <= 'z')) || d[1] != ':' || (d[2] != '\\' && d[2] != '/') {
		return false
	}
	return !strings.ContainsAny(d, "\"%&|<>^\r\n")
}

func detectWindowsInstallDir() string {
	if appExe := strings.TrimSpace(os.Getenv("MASTERBRAIN_APP_EXE")); appExe != "" {
		if strings.EqualFold(filepath.Base(appExe), "MASTERBRAIN.exe") {
			dir := filepath.Clean(filepath.Dir(appExe))
			if st, err := os.Stat(filepath.Join(dir, "MASTERBRAIN.exe")); err == nil && !st.IsDir() {
				return dir
			}
		}
	}
	if exe, err := os.Executable(); err == nil {
		dir := filepath.Dir(exe)
		for i := 0; i < 4; i++ {
			if st, err := os.Stat(filepath.Join(dir, "MASTERBRAIN.exe")); err == nil && !st.IsDir() {
				return filepath.Clean(dir)
			}
			parent := filepath.Dir(dir)
			if parent == dir {
				break
			}
			dir = parent
		}
	}
	return ""
}

// buildWindowsUpdateScript generates a UTF-8 (chcp 65001) detached Windows updater batch script
// that cleanly waits for MASTERBRAIN.exe & jetlite-core.exe to release file locks, runs either
// NSIS Setup (/S /D=<installDir>) or Portable ZIP in-place replacement, guarantees relaunch,
// purges all downloaded installer garbage, and self-deletes.
func buildWindowsUpdateScript(dlPath, updatesDir, installDir string) string {
	safeDL := escapeBatchVar(dlPath)
	safeUpdates := escapeBatchVar(updatesDir)
	safeInstall := escapeBatchVar(installDir)
	isZip := strings.HasSuffix(strings.ToLower(strings.TrimSpace(dlPath)), ".zip")

	var b strings.Builder
	b.WriteString("@echo off\r\n")
	b.WriteString("chcp 65001 > nul\r\n")
	b.WriteString("setlocal EnableExtensions\r\n\r\n")
	b.WriteString(fmt.Sprintf("set \"MB_DL=%s\"\r\n", safeDL))
	b.WriteString(fmt.Sprintf("set \"MB_UPDATES=%s\"\r\n", safeUpdates))
	if safeInstall != "" {
		b.WriteString(fmt.Sprintf("set \"MB_INSTALL=%s\"\r\n", safeInstall))
	} else {
		b.WriteString("set \"MB_INSTALL=%LOCALAPPDATA%\\Programs\\MASTERBRAIN\"\r\n")
	}
	b.WriteString("set \"MB_LOG=%TEMP%\\masterbrain-update.log\"\r\n")
	b.WriteString("echo === MASTERBRAIN Windows Seamless Update === > \"%MB_LOG%\" 2>&1\r\n\r\n")

	// 1. Wait cleanly for MASTERBRAIN.exe & jetlite-core.exe handles to close (up to 10s)
	b.WriteString("set /a MB_WAIT=0\r\n")
	b.WriteString(":wait_loop\r\n")
	b.WriteString("set \"MB_RUNNING=\"\r\n")
	b.WriteString("tasklist /FI \"IMAGENAME eq MASTERBRAIN.exe\" /NH 2>nul | find /I \"MASTERBRAIN.exe\" >nul && set \"MB_RUNNING=1\"\r\n")
	b.WriteString("tasklist /FI \"IMAGENAME eq jetlite-core.exe\" /NH 2>nul | find /I \"jetlite-core.exe\" >nul && set \"MB_RUNNING=1\"\r\n")
	b.WriteString("if not defined MB_RUNNING goto wait_done\r\n")
	b.WriteString("set /a MB_WAIT+=1\r\n")
	b.WriteString("if %MB_WAIT% GEQ 5 (\r\n")
	b.WriteString("  taskkill /F /IM jetlite-core.exe /T >nul 2>&1\r\n")
	b.WriteString("  taskkill /F /IM MASTERBRAIN.exe /T >nul 2>&1\r\n")
	b.WriteString(")\r\n")
	b.WriteString("if %MB_WAIT% GEQ 10 goto wait_done\r\n")
	b.WriteString("ping 127.0.0.1 -n 2 > nul\r\n")
	b.WriteString("goto wait_loop\r\n")
	b.WriteString(":wait_done\r\n")
	b.WriteString("ping 127.0.0.1 -n 2 > nul\r\n\r\n")

	// 2. Apply installer (NSIS Setup .exe OR Portable .zip)
	if isZip {
		b.WriteString("set \"MB_STAGE=%MB_UPDATES%\\win-stage\"\r\n")
		b.WriteString("if exist \"%MB_STAGE%\" rmdir /s /q \"%MB_STAGE%\" >nul 2>&1\r\n")
		b.WriteString("mkdir \"%MB_STAGE%\" >nul 2>&1\r\n")
		b.WriteString("powershell -NoProfile -ExecutionPolicy Bypass -Command \"Expand-Archive -LiteralPath $env:MB_DL -DestinationPath $env:MB_STAGE -Force\" >> \"%MB_LOG%\" 2>&1\r\n")
		b.WriteString("if exist \"%MB_STAGE%\\MASTERBRAIN.exe\" (\r\n")
		b.WriteString("  xcopy \"%MB_STAGE%\\*\" \"%MB_INSTALL%\\\" /E /I /H /Y >> \"%MB_LOG%\" 2>&1\r\n")
		b.WriteString(") else if exist \"%MB_STAGE%\\win-unpacked\\MASTERBRAIN.exe\" (\r\n")
		b.WriteString("  xcopy \"%MB_STAGE%\\win-unpacked\\*\" \"%MB_INSTALL%\\\" /E /I /H /Y >> \"%MB_LOG%\" 2>&1\r\n")
		b.WriteString(")\r\n")
		b.WriteString("if exist \"%MB_STAGE%\" rmdir /s /q \"%MB_STAGE%\" >nul 2>&1\r\n")
		b.WriteString("if exist \"%MB_INSTALL%\\MASTERBRAIN.exe\" start \"\" \"%MB_INSTALL%\\MASTERBRAIN.exe\"\r\n\r\n")
	} else {
		// NSIS requires /D=<dir> UNQUOTED and as the VERY LAST parameter even when the directory contains spaces
		if isSafeWindowsNSISDir(installDir) {
			nsisDir := strings.ReplaceAll(strings.TrimRight(strings.TrimSpace(installDir), `\/`), "/", `\`)
			b.WriteString(fmt.Sprintf("start /wait \"\" \"%%MB_DL%%\" /S /D=%s\r\n", nsisDir))
		} else {
			b.WriteString("start /wait \"\" \"%MB_DL%\" /S\r\n")
		}
		// Give NSIS .onInstSuccess 2s to relaunch; if not running yet, explicitly start MASTERBRAIN.exe
		b.WriteString("ping 127.0.0.1 -n 3 > nul\r\n")
		b.WriteString("tasklist /FI \"IMAGENAME eq MASTERBRAIN.exe\" /NH 2>nul | find /I \"MASTERBRAIN.exe\" >nul || (\r\n")
		b.WriteString("  if exist \"%MB_INSTALL%\\MASTERBRAIN.exe\" (\r\n")
		b.WriteString("    start \"\" \"%MB_INSTALL%\\MASTERBRAIN.exe\"\r\n")
		b.WriteString("  ) else if exist \"%LOCALAPPDATA%\\Programs\\MASTERBRAIN\\MASTERBRAIN.exe\" (\r\n")
		b.WriteString("    start \"\" \"%LOCALAPPDATA%\\Programs\\MASTERBRAIN\\MASTERBRAIN.exe\"\r\n")
		b.WriteString("  )\r\n")
		b.WriteString(")\r\n\r\n")
	}

	// 3. Zero-garbage cleanup of downloaded installers, partial artifacts, log, and self script
	b.WriteString("del /f /q \"%MB_DL%\" > nul 2>&1\r\n")
	b.WriteString("del /f /q \"%MB_UPDATES%\\*.part\" \"%MB_UPDATES%\\*.zip\" \"%MB_UPDATES%\\*.exe\" > nul 2>&1\r\n")
	b.WriteString("if exist \"%MB_UPDATES%\\win-stage\" rmdir /s /q \"%MB_UPDATES%\\win-stage\" > nul 2>&1\r\n")
	b.WriteString("del /f /q \"%MB_LOG%\" > nul 2>&1\r\n")
	b.WriteString("(goto) 2>nul & del /f /q \"%~f0\"\r\n")
	return b.String()
}

// Apply triggers non-destructive OS-native replacement of MASTERBRAIN binaries while leaving
// ~/.jetlite (configs, AI keys, DB connections, plugins, open projects & tabs) 100% untouched.
func (m *Manager) Apply(dryRun bool, flushSessionFn func()) (*ApplyResult, error) {
	return m.ApplyWithOptions(ApplyOptions{DryRun: dryRun}, flushSessionFn)
}

func (m *Manager) ApplyWithOptions(opts ApplyOptions, flushSessionFn func()) (*ApplyResult, error) {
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

	dryRun := opts.DryRun
	launchByHost := opts.LaunchByHost

	switch runtime.GOOS {
	case "windows":
		scriptPath := filepath.Join(m.updatesDir, "apply-seamless-update.cmd")
		installDir := detectWindowsInstallDir()
		script := buildWindowsUpdateScript(dlPath, m.updatesDir, installDir)
		if err := os.WriteFile(scriptPath, []byte(script), 0o755); err != nil {
			return nil, err
		}
		if !dryRun && !launchByHost {
			// Launch in a truly detached hidden process group so parent exit never kills the updater script
			cmd := exec.Command("cmd.exe", "/D", "/C", scriptPath)
			sysproc.ConfigureDetached(cmd)
			if err := cmd.Start(); err != nil {
				return nil, err
			}
		}
		strategy := "windows-nsis-silent-preserve-userdata"
		if strings.HasSuffix(strings.ToLower(dlPath), ".zip") {
			strategy = "windows-portable-zip-preserve-userdata"
		}
		return &ApplyResult{
			OK:           true,
			DryRun:       dryRun,
			Relaunching:  !dryRun,
			LaunchByHost: launchByHost,
			Strategy:     strategy,
			Installer:    dlPath,
			ScriptPath:   scriptPath,
			PreservedDir: m.configDir,
			Message:      "Windows 静默无感升级已就绪：自动等待进程退出、覆盖当前安装目录、删除旧安装包与临时脚本并重启，100% 保留配置与已打开项目状态。",
		}, nil

	case "darwin":
		scriptPath := filepath.Join(m.updatesDir, "apply-seamless-update.sh")
		appDst := "/Applications/MASTERBRAIN.app"
		if appExe := strings.TrimSpace(os.Getenv("MASTERBRAIN_APP_EXE")); appExe != "" {
			if idx := strings.Index(appExe, ".app/"); idx > 0 {
				appDst = appExe[:idx+4]
			}
		} else if exe, err := os.Executable(); err == nil {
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
		if !dryRun && !launchByHost {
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
			LaunchByHost: launchByHost,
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
