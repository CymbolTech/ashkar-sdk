package ashkar

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

type recordingTransport struct {
	failures int
	payloads [][]byte
}

func (transport *recordingTransport) Send(_ context.Context, payload []byte) error {
	if transport.failures > 0 {
		transport.failures--
		return &TransportError{Err: errors.New("temporary"), Retryable: true}
	}
	transport.payloads = append(transport.payloads, append([]byte(nil), payload...))
	return nil
}

func TestCaptureErrorProducesBackendEnvelope(t *testing.T) {
	transport := &recordingTransport{}
	client, err := New(Config{
		ProjectKey:  "ashkar_server_test",
		Endpoint:    "https://app.ashkarhq.ir",
		Environment: "production",
		Release:     "checkout@1.0.0",
		SpoolPath:   filepath.Join(t.TempDir(), "events"),
		Transport:   transport,
		StartWorker: false,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)
	client.SetUser(map[string]any{"id": "customer-42", "email": "hidden@example.com"})
	client.SetTag("region", "ir-thr")
	client.AddBreadcrumb("checkout token secret-value", "checkout", nil)

	request := httptest.NewRequest("POST", "https://shop.example/api/checkout?token=secret", nil)
	request.RemoteAddr = "10.0.0.1:42000"
	request.Header.Set("X-Forwarded-For", "8.8.8.8")
	request.Header.Set("Authorization", "Bearer secret")
	requestContext := NewRequestContext(request, []string{"10.0.0.0/8"}, "/api/checkout")
	requestContext.StatusCode = 500
	eventID := client.CaptureError(
		errors.New("payment token secret-card-token failed"),
		requestContext,
		"net/http",
		false,
	)

	if eventID == "" || !client.Flush(time.Second) {
		t.Fatalf("event was not delivered: %q", eventID)
	}
	var payload map[string]any
	if err := json.Unmarshal(transport.payloads[0], &payload); err != nil {
		t.Fatal(err)
	}
	if payload["platform"] != "go" {
		t.Fatalf("platform = %v", payload["platform"])
	}
	exception := payload["exception"].(map[string]any)
	if exception["mechanism"] != "net/http" || exception["handled"] != false {
		t.Fatalf("unexpected exception metadata: %#v", exception)
	}
	frames := exception["stacktrace"].(map[string]any)["frames"].([]any)
	if len(frames) == 0 || frames[len(frames)-1].(map[string]any)["inApp"] != true {
		t.Fatalf("application stack was not captured: %#v", frames)
	}
	requestPayload := payload["request"].(map[string]any)
	if requestPayload["clientIp"] != "8.8.8.8" {
		t.Fatalf("client IP = %v", requestPayload["clientIp"])
	}
	if strings.Contains(string(transport.payloads[0]), "secret-card-token") ||
		strings.Contains(string(transport.payloads[0]), "Bearer secret") ||
		strings.Contains(string(transport.payloads[0]), "hidden@example.com") {
		t.Fatal("sensitive data escaped the scrubber")
	}
	fixtureBytes, err := os.ReadFile(filepath.Join("..", "sdk-conformance", "fixtures", "error-event-v1.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fixture map[string]any
	if err := json.Unmarshal(fixtureBytes, &fixture); err != nil {
		t.Fatal(err)
	}
	assertSameJSONKeys(t, payload, fixture, "event")
	assertJSONHasKeys(
		t,
		exception,
		[]string{"kind", "value", "mechanism", "handled", "stacktrace"},
		"exception",
	)
	assertSameJSONKeys(
		t,
		frames[0].(map[string]any),
		fixture["exception"].(map[string]any)["stacktrace"].(map[string]any)["frames"].([]any)[0].(map[string]any),
		"frame",
	)
	assertSameJSONKeys(t, requestPayload, fixture["request"].(map[string]any), "request")
}

func assertJSONHasKeys(t *testing.T, actual map[string]any, expected []string, label string) {
	t.Helper()
	for _, key := range expected {
		if _, found := actual[key]; !found {
			t.Fatalf("%s is missing shared contract key %q: %v", label, key, actual)
		}
	}
}

func assertSameJSONKeys(t *testing.T, actual, expected map[string]any, label string) {
	t.Helper()
	actualKeys := make(map[string]struct{}, len(actual))
	expectedKeys := make(map[string]struct{}, len(expected))
	for key := range actual {
		actualKeys[key] = struct{}{}
	}
	for key := range expected {
		expectedKeys[key] = struct{}{}
	}
	if !reflect.DeepEqual(actualKeys, expectedKeys) {
		t.Fatalf("%s keys drifted from the shared fixture: actual=%v expected=%v", label, actualKeys, expectedKeys)
	}
}

func TestRetryKeepsEventUntilTransportRecovers(t *testing.T) {
	transport := &recordingTransport{failures: 1}
	client, err := New(Config{
		ProjectKey: "ashkar_server_test",
		SpoolPath:  filepath.Join(t.TempDir(), "events"),
		Transport:  transport,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)

	client.CaptureMessage("retry me", "error")
	if client.Flush(10 * time.Millisecond) {
		t.Fatal("flush unexpectedly succeeded during transport failure")
	}
	client.RetryPendingNow()
	if !client.Flush(time.Second) || len(transport.payloads) != 1 {
		t.Fatal("event was not delivered after retry")
	}
}

func TestCaptureFramesExcludesSDKInternals(t *testing.T) {
	for _, frame := range captureFrames(1) {
		if strings.Contains(frame.Function, "/packages/go-sdk.captureFrames") ||
			strings.Contains(frame.Function, "/packages/go-sdk.(*Client).Capture") {
			t.Fatalf("SDK frame escaped stack filtering: %s", frame.Function)
		}
	}
}
