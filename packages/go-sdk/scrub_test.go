package ashkar

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestScrubberBoundsNestedMapsAndCollections(t *testing.T) {
	root := map[string]any{}
	cursor := root
	for index := 0; index < 9; index++ {
		next := map[string]any{}
		cursor["child"] = next
		cursor = next
	}
	root["items"] = []any{map[string]any{"token": "secret-value", "safe": "visible"}}

	payload, err := json.Marshal(scrubMap(root, true))
	if err != nil {
		t.Fatal(err)
	}
	serialized := string(payload)
	if !strings.Contains(serialized, "[Truncated]") {
		t.Fatalf("deep values were not bounded: %s", serialized)
	}
	if strings.Contains(serialized, "secret-value") {
		t.Fatalf("secret nested in a collection escaped scrubbing: %s", serialized)
	}
}
