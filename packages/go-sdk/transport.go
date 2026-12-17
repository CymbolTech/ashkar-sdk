package ashkar

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// Transport sends one already-scrubbed Error Envelope.
type Transport interface {
	Send(context.Context, []byte) error
}

type TransportError struct {
	Err       error
	Retryable bool
}

func (failure *TransportError) Error() string { return failure.Err.Error() }
func (failure *TransportError) Unwrap() error { return failure.Err }

type httpTransport struct {
	url        string
	projectKey string
	client     *http.Client
}

func newHTTPTransport(endpoint, projectKey string) Transport {
	return &httpTransport{
		url: strings.TrimRight(endpoint, "/") + "/api/v1/events", projectKey: projectKey,
		client: &http.Client{Timeout: 2 * time.Second},
	}
}

func (transport *httpTransport) Send(ctx context.Context, payload []byte) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, transport.url, bytes.NewReader(payload))
	if err != nil {
		return &TransportError{Err: err}
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("User-Agent", "ashkar-go/0.1.0")
	request.Header.Set("X-Ashkar-Project-Key", transport.projectKey)
	response, err := transport.client.Do(request)
	if err != nil {
		return &TransportError{Err: err, Retryable: true}
	}
	defer response.Body.Close()
	_, _ = io.CopyN(io.Discard, response.Body, 4096)
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return &TransportError{
			Err:       errors.New(fmt.Sprintf("Ashkar returned HTTP %d", response.StatusCode)),
			Retryable: response.StatusCode == http.StatusTooManyRequests || response.StatusCode >= 500,
		}
	}
	return nil
}
