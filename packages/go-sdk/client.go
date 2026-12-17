package ashkar

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

type Config struct {
	ProjectKey  string
	Endpoint    string
	Environment string
	Release     string
	SpoolPath   string
	MaxEvents   int
	MaxBytes    int64
	Transport   Transport
	StartWorker bool
}

type Client struct {
	config      Config
	spool       *diskSpool
	transport   Transport
	mu          sync.RWMutex
	user        map[string]any
	tags        map[string]string
	contexts    map[string]any
	breadcrumbs []breadcrumb
	stop        chan struct{}
	wake        chan struct{}
	closeOnce   sync.Once
}

func New(config Config) (*Client, error) {
	if strings.TrimSpace(config.ProjectKey) == "" {
		return nil, errors.New("project key is required")
	}
	if config.Endpoint == "" {
		config.Endpoint = "https://app.ashkarhq.ir"
	}
	if config.SpoolPath == "" {
		cache, err := os.UserCacheDir()
		if err != nil {
			return nil, err
		}
		config.SpoolPath = filepath.Join(cache, "ashkar", "events")
	}
	if config.MaxEvents == 0 {
		config.MaxEvents = 1000
	}
	if config.MaxBytes == 0 {
		config.MaxBytes = 10 * 1024 * 1024
	}
	spool, err := openSpool(config.SpoolPath, config.MaxEvents, config.MaxBytes)
	if err != nil {
		return nil, err
	}
	transport := config.Transport
	if transport == nil {
		transport = newHTTPTransport(config.Endpoint, config.ProjectKey)
	}
	client := &Client{
		config: config, spool: spool, transport: transport, tags: map[string]string{},
		contexts: map[string]any{}, stop: make(chan struct{}), wake: make(chan struct{}, 1),
	}
	if config.StartWorker {
		go client.worker()
	}
	return client, nil
}

func (client *Client) SetUser(user map[string]any) {
	client.mu.Lock()
	defer client.mu.Unlock()
	client.user = scrubMap(user, false)
}

func (client *Client) SetTag(key, value string) {
	client.mu.Lock()
	defer client.mu.Unlock()
	client.tags[scrubText(key, 128)] = scrubText(value, 512)
}

func (client *Client) SetContext(key string, value any) {
	client.mu.Lock()
	defer client.mu.Unlock()
	client.contexts[scrubText(key, 128)] = value
}

func (client *Client) AddBreadcrumb(message, category string, data map[string]any) {
	client.mu.Lock()
	defer client.mu.Unlock()
	client.breadcrumbs = append(client.breadcrumbs, breadcrumb{
		ID: newEventID(), Timestamp: nowMillis(), Type: "default", Category: scrubText(category, 128),
		Message: scrubText(message, 4096), Level: "info", Data: scrubMap(data, true),
	})
	if len(client.breadcrumbs) > 100 {
		client.breadcrumbs = append([]breadcrumb(nil), client.breadcrumbs[len(client.breadcrumbs)-100:]...)
	}
}

func (client *Client) CaptureError(failure error, request *RequestContext, mechanism string, handled bool) string {
	if failure == nil {
		return ""
	}
	eventID := newEventID()
	value := client.baseEvent(eventID)
	value.Message = scrubText(failure.Error(), 4096)
	value.Exception = &exception{
		Kind: fmt.Sprintf("%T", failure), Value: scrubText(failure.Error(), 4096),
		Mechanism: scrubText(mechanism, 128), Handled: handled,
		Stacktrace: stacktrace{Frames: captureFrames(3)},
	}
	value.Request = request
	client.enqueue(eventID, value)
	return eventID
}

func (client *Client) CapturePanic(recovered any, request *RequestContext, mechanism string) string {
	eventID := newEventID()
	value := client.baseEvent(eventID)
	message := stringifyPanic(recovered)
	value.Message = message
	value.Exception = &exception{
		Kind: "panic", Value: message, Mechanism: scrubText(mechanism, 128), Handled: false,
		Stacktrace: stacktrace{Frames: captureFrames(3)},
	}
	value.Request = request
	client.enqueue(eventID, value)
	return eventID
}

func (client *Client) CaptureMessage(message, level string) string {
	eventID := newEventID()
	value := client.baseEvent(eventID)
	value.Message = scrubText(message, 4096)
	value.Level = level
	client.enqueue(eventID, value)
	return eventID
}

func (client *Client) Flush(timeout time.Duration) bool {
	deadline := time.Now().Add(max(0, timeout))
	for client.spool.size() > 0 && time.Now().Before(deadline) {
		if !client.drainOnce() {
			time.Sleep(min(10*time.Millisecond, time.Until(deadline)))
		}
	}
	return client.spool.size() == 0
}

func (client *Client) RetryPendingNow() {
	_ = client.spool.retryNow()
	client.signalWorker()
}

func (client *Client) Close() {
	client.closeOnce.Do(func() { close(client.stop) })
}

func (client *Client) baseEvent(eventID string) event {
	client.mu.RLock()
	defer client.mu.RUnlock()
	contexts := cloneAnyMap(client.contexts)
	contexts["runtime"] = map[string]any{"name": "go", "version": runtime.Version()}
	contexts["os"] = map[string]any{"name": runtime.GOOS, "architecture": runtime.GOARCH}
	return event{
		SchemaVersion: 1, EventID: eventID, Timestamp: nowMillis(), Level: "error", Platform: "go",
		Environment: client.config.Environment, Release: client.config.Release,
		Tags: cloneStringMap(client.tags), Contexts: contexts,
		Breadcrumbs: append([]breadcrumb(nil), client.breadcrumbs...), FeatureFlags: map[string]string{},
		User: cloneAnyMap(client.user),
	}
}

func (client *Client) enqueue(eventID string, value event) {
	payload, err := encodeEvent(value)
	if err == nil {
		_ = client.spool.enqueue(eventID, payload)
		client.signalWorker()
	}
}

func (client *Client) drainOnce() bool {
	item, err := client.spool.nextReady(time.Now())
	if err != nil || item == nil {
		return false
	}
	err = client.transport.Send(context.Background(), item.Payload)
	if err == nil {
		_ = client.spool.acknowledge(item.EventID)
		return true
	}
	var transportFailure *TransportError
	if errors.As(err, &transportFailure) && !transportFailure.Retryable {
		_ = client.spool.acknowledge(item.EventID)
		return false
	}
	delay := time.Second * time.Duration(1<<min(item.Attempts, 6))
	_ = client.spool.retry(item.EventID, delay)
	return false
}

func (client *Client) worker() {
	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-client.stop:
			return
		case <-client.wake:
			client.drainOnce()
		case <-ticker.C:
			client.drainOnce()
		}
	}
}

func (client *Client) signalWorker() {
	select {
	case client.wake <- struct{}{}:
	default:
	}
}

func captureFrames(skip int) []frame {
	pcs := make([]uintptr, 64)
	count := runtime.Callers(skip, pcs)
	iterator := runtime.CallersFrames(pcs[:count])
	frames := make([]frame, 0, count)
	for {
		value, more := iterator.Next()
		if !strings.HasPrefix(value.Function, "runtime.") &&
			!strings.Contains(value.Function, "/packages/go-sdk.(*Client).Capture") &&
			!strings.Contains(value.Function, "/packages/go-sdk.captureFrames") {
			module := value.Function
			if index := strings.LastIndex(module, "."); index >= 0 {
				module = module[:index]
			}
			frames = append(frames, frame{
				Filename: value.File, Function: value.Function, Lineno: value.Line, Module: module,
				Package: module, InApp: !strings.Contains(value.File, "/pkg/mod/"), Vars: map[string]any{},
			})
		}
		if !more {
			break
		}
	}
	for left, right := 0, len(frames)-1; left < right; left, right = left+1, right-1 {
		frames[left], frames[right] = frames[right], frames[left]
	}
	return frames
}

func newEventID() string {
	value := make([]byte, 16)
	if _, err := rand.Read(value); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	value[6] = (value[6] & 0x0f) | 0x40
	value[8] = (value[8] & 0x3f) | 0x80
	return fmt.Sprintf("%08x-%04x-%04x-%04x-%012x", value[0:4], value[4:6], value[6:8], value[8:10], value[10:16])
}

func nowMillis() int64 { return time.Now().UnixMilli() }

func cloneAnyMap(value map[string]any) map[string]any {
	if value == nil {
		return nil
	}
	copy := make(map[string]any, len(value))
	for key, item := range value {
		copy[key] = item
	}
	return copy
}

func cloneStringMap(value map[string]string) map[string]string {
	copy := make(map[string]string, len(value))
	for key, item := range value {
		copy[key] = item
	}
	return copy
}
