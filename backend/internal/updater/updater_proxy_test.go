package updater

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"jetlite-core/internal/netproxy"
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
		t.Fatalf("expected parallel CheckNow to cancel blocked mirror within grace window, took %v", elapsed)
	}
}

func TestDefaultManifestURLsIncludeChinaCDNMirrors(t *testing.T) {
	joined := strings.Join(DefaultManifestURLs, "\n")
	for _, want := range []string{
		"evergreen-8b.vercel.app/masterbrain/manifest.json",
		"fastly.jsdelivr.net/gh/ZhifuXue/MASTERBRAIN@main/release-manifest.json",
		"cdn.jsdelivr.net/gh/ZhifuXue/MASTERBRAIN@main/release-manifest.json",
		"gcore.jsdelivr.net/gh/ZhifuXue/MASTERBRAIN@main/release-manifest.json",
		"raw.githubusercontent.com/ZhifuXue/MASTERBRAIN/main/release-manifest.json",
	} {
		if !strings.Contains(joined, want) {
			t.Fatalf("expected DefaultManifestURLs to include %q, got %v", want, DefaultManifestURLs)
		}
	}
}

func TestWindowsUpdateScriptGeneration(t *testing.T) {
	// 1. NSIS Setup .exe with Chinese Windows username & space-containing custom install dir
	nsisScript := buildWindowsUpdateScript(
		`C:\Users\张伟\.jetlite\updates\MASTERBRAIN-Setup-2.1.8-win-x64.exe`,
		`C:\Users\张伟\.jetlite\updates`,
		`D:\My Dev Tools\MASTERBRAIN`,
	)
	for _, must := range []string{
		"@echo off\r\n",
		"chcp 65001 > nul\r\n",
		"setlocal EnableExtensions\r\n",
		`tasklist /FI "IMAGENAME eq MASTERBRAIN.exe"`,
		`tasklist /FI "IMAGENAME eq jetlite-core.exe"`,
		`start /wait "" "%MB_DL%" /S /D=D:\My Dev Tools\MASTERBRAIN` + "\r\n",
		`del /f /q "%MB_DL%"`,
		`(goto) 2>nul & del /f /q "%~f0"`,
	} {
		if !strings.Contains(nsisScript, must) {
			t.Fatalf("Windows NSIS update script missing %q:\n%s", must, nsisScript)
		}
	}

	// 2. Portable ZIP update strategy uses PowerShell Expand-Archive + xcopy into running install dir
	zipScript := buildWindowsUpdateScript(
		`C:\Users\张伟\.jetlite\updates\MASTERBRAIN-2.1.8-win-x64.zip`,
		`C:\Users\张伟\.jetlite\updates`,
		`E:\Portable\MASTERBRAIN`,
	)
	for _, must := range []string{
		"chcp 65001 > nul",
		"Expand-Archive -LiteralPath $env:MB_DL -DestinationPath $env:MB_STAGE -Force",
		`xcopy "%MB_STAGE%\*" "%MB_INSTALL%\" /E /I /H /Y`,
		`start "" "%MB_INSTALL%\MASTERBRAIN.exe"`,
	} {
		if !strings.Contains(zipScript, must) {
			t.Fatalf("Windows Portable ZIP update script missing %q:\n%s", must, zipScript)
		}
	}

	// 3. Unsafe install dir containing shell metacharacters MUST NOT inject unquoted /D=
	unsafeScript := buildWindowsUpdateScript(
		`C:\Users\dev\.jetlite\updates\MASTERBRAIN-Setup-2.1.8-win-x64.exe`,
		`C:\Users\dev\.jetlite\updates`,
		`C:\Bad&Inject\MASTERBRAIN`,
	)
	if strings.Contains(unsafeScript, "/D=") {
		t.Fatalf("expected unsafe installDir to omit unquoted /D=, got:\n%s", unsafeScript)
	}
}

func TestDriveConfirmParserAndRuntimeProxyToggle(t *testing.T) {
	html := `<form id="download-form" action="https://drive.usercontent.google.com/download" method="get">
		<input type="hidden" value="abc-uuid-123" name="uuid">
		<input type="hidden" name="id" value="FILE_ID_999">
		<input type="hidden" name="export" value="download">
		<input type="hidden" name="confirm" value="t">
	</form>`
	got := parseDriveConfirmURL(html, "")
	if !strings.Contains(got, "id=FILE_ID_999") || !strings.Contains(got, "uuid=abc-uuid-123") || !strings.Contains(got, "confirm=t") {
		t.Fatalf("unexpected parsed Drive confirm URL: %q", got)
	}

	defer netproxy.ResetRuntimeProxy()
	eff := netproxy.SetRuntimeProxy("PROXY 127.0.0.1:7890; DIRECT", true)
	if eff != "http://127.0.0.1:7890" || netproxy.CurrentRuntimeProxy() != "http://127.0.0.1:7890" {
		t.Fatalf("expected runtime proxy http://127.0.0.1:7890, got eff=%q cur=%q", eff, netproxy.CurrentRuntimeProxy())
	}
	if !netproxy.HasActiveProxy() {
		t.Fatalf("expected HasActiveProxy() == true when runtime proxy is set")
	}
	// Turning VPN OFF (explicit DIRECT) clears stale proxy immediately without restart
	cleared := netproxy.SetRuntimeProxy("", true)
	if cleared != "" || netproxy.CurrentRuntimeProxy() != "" {
		t.Fatalf("expected runtime proxy cleared to direct, got cleared=%q cur=%q", cleared, netproxy.CurrentRuntimeProxy())
	}
}

