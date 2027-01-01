package netproxy

import (
	"context"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"

	"jetlite-core/internal/sysproc"
)

// runtimeProxyState stores the live proxy resolved by the Electron host (including Windows PAC
// scripts via session.defaultSession.resolveProxy) so toggling Clash/v2rayN/Surge/corporate proxies
// ON or OFF takes effect immediately across Updater, AI Hub, and Plugin Marketplace without restart.
type runtimeProxyState struct {
	mu       sync.RWMutex
	hasValue bool
	direct   bool
	proxyURL *url.URL
}

type systemProxyCache struct {
	mu        sync.Mutex
	checkedAt time.Time
	proxyURL  *url.URL
}

var (
	rtProxy      runtimeProxyState
	osProxyCache systemProxyCache
	initOnce     sync.Once
)

func initFromEnv() {
	initOnce.Do(func() {
		if raw := strings.TrimSpace(os.Getenv("MASTERBRAIN_SYSTEM_PROXY")); raw != "" {
			SetRuntimeProxy(raw, true)
		}
	})
}

// ParseProxyString normalizes strings such as "127.0.0.1:7890", "http://127.0.0.1:7890",
// "PROXY 127.0.0.1:7890; DIRECT", or "SOCKS5 127.0.0.1:1080" into a *url.URL.
// Returns nil for empty or "DIRECT".
func ParseProxyString(raw string) *url.URL {
	raw = strings.TrimSpace(raw)
	if raw == "" || strings.EqualFold(raw, "direct") {
		return nil
	}
	// Handle Chromium/PAC semicolon lists like "PROXY 127.0.0.1:7890; DIRECT"
	if strings.Contains(raw, ";") || strings.Contains(raw, " ") {
		for _, part := range strings.Split(raw, ";") {
			t := strings.TrimSpace(part)
			if t == "" || strings.EqualFold(t, "direct") {
				continue
			}
			upper := strings.ToUpper(t)
			switch {
			case strings.HasPrefix(upper, "PROXY "):
				cand := strings.TrimSpace(t[6:])
				if u := parseSingleProxy(cand, "http://"); u != nil {
					return u
				}
			case strings.HasPrefix(upper, "HTTPS "):
				cand := strings.TrimSpace(t[6:])
				if u := parseSingleProxy(cand, "https://"); u != nil {
					return u
				}
			case strings.HasPrefix(upper, "SOCKS5 "):
				cand := strings.TrimSpace(t[7:])
				if u := parseSingleProxy(cand, "socks5://"); u != nil {
					return u
				}
			case strings.HasPrefix(upper, "SOCKS4 "):
				cand := strings.TrimSpace(t[7:])
				if u := parseSingleProxy(cand, "socks5://"); u != nil {
					return u
				}
			case strings.HasPrefix(upper, "SOCKS "):
				cand := strings.TrimSpace(t[6:])
				if u := parseSingleProxy(cand, "socks5://"); u != nil {
					return u
				}
			default:
				if u := parseSingleProxy(t, "http://"); u != nil {
					return u
				}
			}
		}
		return nil
	}
	return parseSingleProxy(raw, "http://")
}

func parseSingleProxy(raw, defaultScheme string) *url.URL {
	raw = strings.TrimSpace(raw)
	if raw == "" || strings.EqualFold(raw, "direct") {
		return nil
	}
	if !strings.Contains(raw, "://") {
		raw = defaultScheme + raw
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return nil
	}
	return u
}

// SetRuntimeProxy updates the live runtime proxy pushed from Electron or API callers.
// When explicit is true and raw is empty/"DIRECT", it records an explicit direct mode so stale
// proxy settings are immediately cleared without restarting jetlite-core.
func SetRuntimeProxy(raw string, explicit bool) string {
	u := ParseProxyString(raw)
	rtProxy.mu.Lock()
	defer rtProxy.mu.Unlock()
	if u != nil {
		rtProxy.hasValue = true
		rtProxy.direct = false
		rtProxy.proxyURL = u
		return u.String()
	}
	if explicit {
		rtProxy.hasValue = true
		rtProxy.direct = true
		rtProxy.proxyURL = nil
	}
	return ""
}

// ResetRuntimeProxy clears any runtime proxy override (primarily for tests).
func ResetRuntimeProxy() {
	rtProxy.mu.Lock()
	rtProxy.hasValue = false
	rtProxy.direct = false
	rtProxy.proxyURL = nil
	rtProxy.mu.Unlock()
}

// CurrentRuntimeProxy returns the currently active runtime proxy URL string (or "").
func CurrentRuntimeProxy() string {
	initFromEnv()
	rtProxy.mu.RLock()
	defer rtProxy.mu.RUnlock()
	if rtProxy.proxyURL != nil {
		return rtProxy.proxyURL.String()
	}
	return ""
}

// IsLoopbackHost returns true for local hosts that must never be sent through an outbound proxy.
func IsLoopbackHost(host string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	return h == "127.0.0.1" || h == "localhost" || h == "::1" || strings.HasSuffix(h, ".local")
}

// ResolveForRequest determines the effective proxy URL for an outbound HTTP request.
func ResolveForRequest(req *http.Request) (*url.URL, error) {
	initFromEnv()
	if req != nil && req.URL != nil && IsLoopbackHost(req.URL.Hostname()) {
		return nil, nil
	}
	// 1. Honor explicit shell HTTP_PROXY / HTTPS_PROXY / ALL_PROXY environment variables first
	if req != nil {
		if u, err := http.ProxyFromEnvironment(req); err == nil && u != nil {
			return u, nil
		}
	}
	// 2. Honor live runtime proxy pushed from Electron (handles Windows PAC AutoConfigURL & live toggles!)
	rtProxy.mu.RLock()
	hasVal := rtProxy.hasValue
	isDirect := rtProxy.direct
	rtURL := rtProxy.proxyURL
	rtProxy.mu.RUnlock()
	if hasVal {
		if isDirect {
			return nil, nil
		}
		if rtURL != nil {
			return rtURL, nil
		}
	}
	// 3. Fallback to OS GUI System Proxy (macOS scutil / Windows Internet Settings registry)
	return osProxyCache.get(), nil
}

// HasActiveProxy reports whether outbound non-loopback requests would currently route through a proxy.
func HasActiveProxy() bool {
	probe, _ := http.NewRequest(http.MethodGet, "https://evergreen-8b.vercel.app/", nil)
	u, err := ResolveForRequest(probe)
	return err == nil && u != nil
}

// Transport returns a cloned http.Transport wired to dynamic environment + Electron PAC + OS GUI proxies.
func Transport() *http.Transport {
	base := http.DefaultTransport.(*http.Transport).Clone()
	base.Proxy = ResolveForRequest
	return base
}

// DirectTransport returns a cloned http.Transport that strictly bypasses all proxies (used as a
// fallback when a stale/dead local system proxy rejects connections on Windows).
func DirectTransport() *http.Transport {
	base := http.DefaultTransport.(*http.Transport).Clone()
	base.Proxy = nil
	return base
}

// NewClient returns an *http.Client equipped with the dynamic proxy-aware transport.
func NewClient(timeout time.Duration) *http.Client {
	return &http.Client{
		Timeout:   timeout,
		Transport: Transport(),
	}
}

// NewDirectClient returns an *http.Client that bypasses system/env proxies.
func NewDirectClient(timeout time.Duration) *http.Client {
	return &http.Client{
		Timeout:   timeout,
		Transport: DirectTransport(),
	}
}

func (c *systemProxyCache) get() *url.URL {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.checkedAt.IsZero() && time.Since(c.checkedAt) < 8*time.Second {
		return c.proxyURL
	}
	c.checkedAt = time.Now()
	c.proxyURL = detectOSSystemProxy()
	return c.proxyURL
}

func detectOSSystemProxy() *url.URL {
	switch runtime.GOOS {
	case "darwin":
		return detectMacOSSystemProxy()
	case "windows":
		return detectWindowsSystemProxy()
	default:
		return nil
	}
}

var reScutilField = regexp.MustCompile(`^\s*([A-Za-z0-9_]+)\s*:\s*(.+?)\s*$`)

// ParseMacOSScutilProxy extracts HTTP/HTTPS/SOCKS5 proxy settings from `scutil --proxy` output.
func ParseMacOSScutilProxy(output string) *url.URL {
	vals := map[string]string{}
	for _, line := range strings.Split(output, "\n") {
		if m := reScutilField.FindStringSubmatch(line); len(m) == 3 {
			vals[m[1]] = strings.TrimSpace(m[2])
		}
	}
	if vals["HTTPSEnable"] == "1" && vals["HTTPSProxy"] != "" && vals["HTTPSPort"] != "" {
		if u, err := url.Parse("http://" + vals["HTTPSProxy"] + ":" + vals["HTTPSPort"]); err == nil {
			return u
		}
	}
	if vals["HTTPEnable"] == "1" && vals["HTTPProxy"] != "" && vals["HTTPPort"] != "" {
		if u, err := url.Parse("http://" + vals["HTTPProxy"] + ":" + vals["HTTPPort"]); err == nil {
			return u
		}
	}
	if vals["SOCKSEnable"] == "1" && vals["SOCKSProxy"] != "" && vals["SOCKSPort"] != "" {
		if u, err := url.Parse("socks5://" + vals["SOCKSProxy"] + ":" + vals["SOCKSPort"]); err == nil {
			return u
		}
	}
	return nil
}

func detectMacOSSystemProxy() *url.URL {
	ctx, cancel := context.WithTimeout(context.Background(), 1200*time.Millisecond)
	defer cancel()
	out, err := exec.CommandContext(ctx, "scutil", "--proxy").Output()
	if err != nil {
		return nil
	}
	return ParseMacOSScutilProxy(string(out))
}

// ParseWindowsRegProxy extracts ProxyEnable / ProxyServer values from Windows Internet Settings registry output.
func ParseWindowsRegProxy(output string) *url.URL {
	enabled := false
	server := ""
	for _, line := range strings.Split(output, "\n") {
		fields := strings.Fields(strings.TrimSpace(line))
		if len(fields) < 3 {
			continue
		}
		key := strings.ToLower(fields[0])
		val := strings.TrimSpace(fields[len(fields)-1])
		if key == "proxyenable" && (val == "0x1" || val == "1") {
			enabled = true
		}
		if key == "proxyserver" {
			server = val
		}
	}
	if !enabled || server == "" {
		return nil
	}
	chosen := ""
	if strings.Contains(server, "=") {
		for _, part := range strings.Split(server, ";") {
			kv := strings.SplitN(strings.TrimSpace(part), "=", 2)
			if len(kv) != 2 {
				continue
			}
			k := strings.ToLower(strings.TrimSpace(kv[0]))
			v := strings.TrimSpace(kv[1])
			if k == "https" && v != "" {
				chosen = v
				break
			}
			if k == "http" && chosen == "" && v != "" {
				chosen = v
			}
			if k == "socks" && chosen == "" && v != "" {
				chosen = "socks5://" + strings.TrimPrefix(v, "socks5://")
			}
		}
	} else {
		chosen = server
	}
	if chosen == "" {
		return nil
	}
	if !strings.Contains(chosen, "://") {
		chosen = "http://" + chosen
	}
	u, err := url.Parse(chosen)
	if err != nil {
		return nil
	}
	return u
}

func detectWindowsSystemProxy() *url.URL {
	ctx, cancel := context.WithTimeout(context.Background(), 1200*time.Millisecond)
	defer cancel()
	cmd := exec.CommandContext(
		ctx,
		"reg", "query",
		`HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings`,
	)
	sysproc.HideWindow(cmd)
	out, err := cmd.Output()
	if err != nil {
		return nil
	}
	return ParseWindowsRegProxy(string(out))
}
