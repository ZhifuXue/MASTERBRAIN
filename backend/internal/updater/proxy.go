package updater

import (
	"net/http"
	"net/url"

	"jetlite-core/internal/netproxy"
)

func buildProxyAwareTransport() *http.Transport {
	return netproxy.Transport()
}

func buildDirectTransport() *http.Transport {
	return netproxy.DirectTransport()
}

func parseMacOSScutilProxy(output string) *url.URL {
	return netproxy.ParseMacOSScutilProxy(output)
}

func parseWindowsRegProxy(output string) *url.URL {
	return netproxy.ParseWindowsRegProxy(output)
}
