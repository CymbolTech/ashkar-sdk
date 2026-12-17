package ginashkar

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/CymbolTech/ashkar-sdk/packages/go-sdk"
	"github.com/gin-gonic/gin"
)

type transport struct{ payloads [][]byte }

func (value *transport) Send(_ context.Context, payload []byte) error {
	value.payloads = append(value.payloads, payload)
	return nil
}

func TestMiddlewareCapturesPanic(t *testing.T) {
	gin.SetMode(gin.TestMode)
	sender := &transport{}
	client, err := ashkar.New(ashkar.Config{
		ProjectKey: "ashkar_server_test", SpoolPath: filepath.Join(t.TempDir(), "events"), Transport: sender,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)
	router := gin.New()
	router.Use(Middleware(client, Options{}))
	router.GET("/orders/:id", func(*gin.Context) { panic("gin failed") })
	request := httptest.NewRequest(http.MethodGet, "/orders/42", nil)
	request.RemoteAddr = "8.8.8.8:4000"
	response := httptest.NewRecorder()

	router.ServeHTTP(response, request)
	if response.Code != http.StatusInternalServerError || !client.Flush(time.Second) {
		t.Fatalf("status=%d flush=false", response.Code)
	}
	var payload map[string]any
	if err := json.Unmarshal(sender.payloads[0], &payload); err != nil {
		t.Fatal(err)
	}
	if payload["exception"].(map[string]any)["mechanism"] != "gin" ||
		payload["request"].(map[string]any)["route"] != "/orders/:id" {
		t.Fatalf("unexpected payload: %#v", payload)
	}
}
