package updater

import (
	"context"
	"net/http"
	"net/url"
	"os/exec"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"
)

// systemProxyCache resolves OS-level GUI HTTP/HTTPS/SOCKS5 proxies (e.g. macOS scutil --proxy
// or Windows Internet Settings when launched from Finder/Start Menu without shell HTTP_PROXY env vars)
// with a short 8-second TTL so toggling Clash/Surge/VPN takes effect immediately.
type systemProxyCache struct {
	mu        sync.Mutex
	checkedAt time.Time
	proxyURL  *url.URL
}

var osProxyCache systemProxyCache

func buildProxyAwareTransport() *http.Transport {
	base := http.DefaultTransport.(*http.Transport).Clone()
	base.Proxy = func(req *http.Request) (*url.URL, error) {
		// 1. Honor explicit HTTP_PROXY / HTTPS_PROXY / ALL_PROXY env vars first
		if u, err := http.ProxyFromEnvironment(req); err == nil && u != nil {
			return u, nil
		}
		// Never proxy loopback requests (127.0.0.1 / localhost)
		if req != nil && req.URL != nil {
			h := strings.ToLower(req.URL.Hostname())
			if h == "127.0.0.1" || h == "localhost" || h == "::1" {
				return nil, nil
			}
		}
		// 2. Fallback to OS GUI System Proxy (macOS scutil / Windows Registry)
		return osProxyCache.get(), nil
	}
	return base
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

var (
	reScutilField = regexp.MustCompile(`^\s*([A-Za-z0-9_]+)\s*:\s*(.+?)\s*$`)
)

func parseMacOSScutilProxy(output string) *url.URL {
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
	return parseMacOSScutilProxy(string(out))
}

func parseWindowsRegProxy(output string) *url.URL {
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
	// Handle both "127.0.0.1:7890" and "http=127.0.0.1:7890;https=127.0.0.1:7890"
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
	out, err := exec.CommandContext(
		ctx,
		"reg", "query",
		`HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings`,
	).Output()
	if err != nil {
		return nil
	}
	return parseWindowsRegProxy(string(out))
}
