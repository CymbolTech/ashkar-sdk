package echoashkar

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/CymbolTech/ashkar-sdk/packages/go-sdk"
	"github.com/labstack/echo/v4"
)

type transport struct{ payloads [][]byte }

func (value *transport) Send(_ context.Context, payload []byte) error {
	value.payloads = append(value.payloads, payload)
	return nil
}

func TestMiddlewareCapturesPanic(t *testing.T) {
	sender := &transport{}
	client, err := ashkar.New(ashkar.Config{
		ProjectKey: "ashkar_server_test", SpoolPath: filepath.Join(t.TempDir(), "events"), Transport: sender,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)
	server := echo.New()
	server.Use(Middleware(client, Options{}))
	server.GET("/orders/:id", func(echo.Context) error { panic("echo failed") })
	request := httptest.NewRequest(http.MethodGet, "/orders/42", nil)
	request.RemoteAddr = "8.8.8.8:4000"
	response := httptest.NewRecorder()

	server.ServeHTTP(response, request)
	if response.Code != http.StatusInternalServerError || !client.Flush(time.Second) {
		t.Fatalf("status=%d flush=false", response.Code)
	}
	var payload map[string]any
	if err := json.Unmarshal(sender.payloads[0], &payload); err != nil {
		t.Fatal(err)
	}
	if payload["exception"].(map[string]any)["mechanism"] != "echo" ||
		payload["request"].(map[string]any)["route"] != "/orders/:id" {
		t.Fatalf("unexpected payload: %#v", payload)
	}
}
