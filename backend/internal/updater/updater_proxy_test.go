package updater

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestParseOSSystemProxies(t *testing.T) {
	macOut := `<dictionary> {
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7891
  HTTPSProxy : 127.0.0.1
}`
	if u := parseMacOSScutilProxy(macOut); u == nil || u.String() != "http://127.0.0.1:7891" {
		t.Fatalf("expected macOS HTTPS proxy http://127.0.0.1:7891, got %v", u)
	}

	macSocks := `<dictionary> {
  HTTPEnable : 0
  HTTPSEnable : 0
  SOCKSEnable : 1
  SOCKSProxy : 127.0.0.1
  SOCKSPort : 1080
}`
	if u := parseMacOSScutilProxy(macSocks); u == nil || u.String() != "socks5://127.0.0.1:1080" {
		t.Fatalf("expected macOS SOCKS5 proxy socks5://127.0.0.1:1080, got %v", u)
	}

	if u := parseMacOSScutilProxy("HTTPEnable : 0\nHTTPSEnable : 0\n"); u != nil {
		t.Fatalf("expected nil when macOS proxy disabled, got %v", u)
	}

	winPlain := `
HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Internet Settings
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    127.0.0.1:7890
`
	if u := parseWindowsRegProxy(winPlain); u == nil || u.String() != "http://127.0.0.1:7890" {
		t.Fatalf("expected Windows plain proxy http://127.0.0.1:7890, got %v", u)
	}

	winMapped := `
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    http=127.0.0.1:8080;https=127.0.0.1:8443
`
	if u := parseWindowsRegProxy(winMapped); u == nil || u.String() != "http://127.0.0.1:8443" {
		t.Fatalf("expected Windows mapped HTTPS proxy http://127.0.0.1:8443, got %v", u)
	}

	winOff := `
    ProxyEnable    REG_DWORD    0x0
    ProxyServer    REG_SZ    127.0.0.1:7890
`
	if u := parseWindowsRegProxy(winOff); u != nil {
		t.Fatalf("expected nil when Windows ProxyEnable=0x0, got %v", u)
	}
}

func TestParallelCheckNowDoesNotStallOnBlockedMirror(t *testing.T) {
	fastSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(ReleaseManifest{
			App:            "MASTERBRAIN",
			Version:        "9.8.7",
			BuildTimestamp: 1999990000,
			PortalURL:      "https://evergreen-8b.vercel.app/masterbrain",
		})
	}))
	defer fastSrv.Close()

	blockedDone := make(chan struct{})
	slowSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
		case <-time.After(15 * time.Second):
		case <-blockedDone:
		}
	}))
	defer func() {
		close(blockedDone)
		slowSrv.Close()
	}()

	origURLs := DefaultManifestURLs
	DefaultManifestURLs = []string{slowSrv.URL + "/blocked.json", fastSrv.URL + "/fast.json"}
	defer func() { DefaultManifestURLs = origURLs }()

	mgr := NewManager(t.TempDir())
	mgr.SetLocalIdentityForTest("2.1.6", 1798717755)
	if mgr.Status().PollIntervalSeconds != 600 {
		t.Fatalf("expected default poll interval 600s (10 min), got %d", mgr.Status().PollIntervalSeconds)
	}

	start := time.Now()
	st, err := mgr.CheckNow("")
	elapsed := time.Since(start)
	if err != nil {
		t.Fatalf("expected parallel CheckNow to succeed via fast mirror, got err=%v", err)
	}
	if !st.HasUpdate || st.LatestManifest == nil || st.LatestManifest.Version != "9.8.7" {
		t.Fatalf("expected detected update v9.8.7, got %+v", st)
	}
	if elapsed > 3500*time.Millisecond {
		t.Fatalf("expected parallel CheckNow to cancel blocked mirror within ~1.5s grace window, took %v", elapsed)
	}
}
