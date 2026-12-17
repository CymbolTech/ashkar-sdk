package ashkar

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"
)

func TestHTTPMiddlewareCapturesPanicWithRouteAndClientIP(t *testing.T) {
	transport := &recordingTransport{}
	client, err := New(Config{
		ProjectKey: "ashkar_server_test",
		SpoolPath:  filepath.Join(t.TempDir(), "events"),
		Transport:  transport,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)
	middleware := HTTPMiddleware(client, HTTPMiddlewareOptions{
		TrustedProxies: []string{"10.0.0.0/8"},
		Route:          func(*http.Request) string { return "/orders/:id" },
	})
	handler := middleware(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		panic("checkout failed")
	}))
	request := httptest.NewRequest("GET", "https://shop.example/orders/42", nil)
	request.RemoteAddr = "10.0.0.1:4000"
	request.Header.Set("X-Forwarded-For", "8.8.8.8")
	response := httptest.NewRecorder()

	handler.ServeHTTP(response, request)
	if response.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d", response.Code)
	}
	if !client.Flush(time.Second) {
		t.Fatal("panic event was not delivered")
	}
	if len(transport.payloads) != 1 {
		t.Fatalf("payload count = %d", len(transport.payloads))
	}
}
