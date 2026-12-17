package ashkar

import "encoding/json"

type event struct {
	SchemaVersion int               `json:"schemaVersion"`
	EventID       string            `json:"eventId"`
	Timestamp     int64             `json:"timestamp"`
	Level         string            `json:"level"`
	Platform      string            `json:"platform"`
	Environment   string            `json:"environment,omitempty"`
	Release       string            `json:"release,omitempty"`
	Fingerprint   []string          `json:"fingerprint"`
	Message       string            `json:"message,omitempty"`
	Exception     *exception        `json:"exception"`
	Tags          map[string]string `json:"tags"`
	Contexts      map[string]any    `json:"contexts"`
	Breadcrumbs   []breadcrumb      `json:"breadcrumbs"`
	Session       any               `json:"session"`
	Trace         any               `json:"trace"`
	FeatureFlags  map[string]string `json:"featureFlags"`
	User          map[string]any    `json:"user,omitempty"`
	Request       *RequestContext   `json:"request"`
}

type exception struct {
	Kind       string     `json:"kind,omitempty"`
	Value      string     `json:"value,omitempty"`
	Module     string     `json:"module,omitempty"`
	ThreadID   string     `json:"threadId,omitempty"`
	Mechanism  string     `json:"mechanism,omitempty"`
	Handled    bool       `json:"handled"`
	Stacktrace stacktrace `json:"stacktrace"`
}

type stacktrace struct {
	Frames []frame `json:"frames"`
}

type frame struct {
	Filename          string         `json:"filename,omitempty"`
	Function          string         `json:"function,omitempty"`
	Lineno            int            `json:"lineno,omitempty"`
	Colno             *int           `json:"colno"`
	Source            *string        `json:"source"`
	Symbolicated      bool           `json:"symbolicated"`
	SourceMapID       *string        `json:"sourceMapId"`
	GeneratedFilename *string        `json:"generatedFilename"`
	GeneratedFunction *string        `json:"generatedFunction"`
	GeneratedLineno   *int           `json:"generatedLineno"`
	GeneratedColno    *int           `json:"generatedColno"`
	Module            string         `json:"module,omitempty"`
	Package           string         `json:"package,omitempty"`
	InApp             bool           `json:"inApp"`
	Native            bool           `json:"native"`
	Vars              map[string]any `json:"vars"`
}

type breadcrumb struct {
	ID        string         `json:"id"`
	Timestamp int64          `json:"timestamp"`
	Type      string         `json:"type"`
	Category  string         `json:"category"`
	Message   string         `json:"message"`
	Level     string         `json:"level"`
	Data      map[string]any `json:"data"`
}

// RequestContext is sanitized request metadata. ClientIP is accepted by the API only with a
// server ingestion key and is removed before canonical persistence.
type RequestContext struct {
	URL         string            `json:"url,omitempty"`
	Method      string            `json:"method,omitempty"`
	StatusCode  int               `json:"statusCode,omitempty"`
	QueryString string            `json:"queryString,omitempty"`
	Headers     map[string]string `json:"headers"`
	Route       string            `json:"route,omitempty"`
	ClientIP    string            `json:"clientIp,omitempty"`
}

func encodeEvent(value event) ([]byte, error) {
	return json.Marshal(scrubAny(value))
}
