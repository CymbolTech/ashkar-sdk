package ashkar

import (
	"net"
	"net/http"
	"net/url"
	"strings"
)

func NewRequestContext(request *http.Request, trustedProxies []string, route string) *RequestContext {
	cleanURL := *request.URL
	cleanURL.RawQuery = ""
	cleanURL.Fragment = ""
	if cleanURL.Scheme == "" {
		cleanURL.Scheme = "http"
		if request.TLS != nil {
			cleanURL.Scheme = "https"
		}
	}
	if cleanURL.Host == "" {
		cleanURL.Host = request.Host
	}
	return &RequestContext{
		URL: cleanURL.String(), Method: request.Method, QueryString: scrubText(request.URL.RawQuery, 2048),
		Headers: safeHeaders(request.Header), Route: route,
		ClientIP: clientIP(request.RemoteAddr, request.Header.Get("X-Forwarded-For"), trustedProxies),
	}
}

func clientIP(remoteAddr, forwarded string, trustedProxies []string) string {
	peerText := remoteAddr
	if host, _, err := net.SplitHostPort(remoteAddr); err == nil {
		peerText = host
	}
	peer := net.ParseIP(strings.Trim(peerText, "[]"))
	if peer == nil {
		return ""
	}
	networks := make([]*net.IPNet, 0, len(trustedProxies))
	for _, value := range trustedProxies {
		_, network, err := net.ParseCIDR(value)
		if err == nil {
			networks = append(networks, network)
		}
	}
	if !ipInNetworks(peer, networks) {
		return peer.String()
	}
	candidates := append(strings.Split(forwarded, ","), peer.String())
	for index := len(candidates) - 1; index >= 0; index-- {
		address := net.ParseIP(strings.TrimSpace(candidates[index]))
		if address != nil && !ipInNetworks(address, networks) {
			return address.String()
		}
	}
	return ""
}

func ipInNetworks(address net.IP, networks []*net.IPNet) bool {
	for _, network := range networks {
		if network.Contains(address) {
			return true
		}
	}
	return false
}

func sanitizedURL(value string) string {
	parsed, err := url.Parse(value)
	if err != nil {
		return ""
	}
	parsed.RawQuery = ""
	parsed.Fragment = ""
	return parsed.String()
}
