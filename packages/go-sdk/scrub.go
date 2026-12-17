package ashkar

import (
	"fmt"
	"regexp"
	"strings"
)

var secretPattern = regexp.MustCompile(`(?i)\b(password|passwd|secret|token|api[_-]?key)\b(\s*[:=]?\s*)[^\s,;]+`)

var sensitiveKeys = map[string]struct{}{
	"authorization": {}, "cookie": {}, "set-cookie": {}, "password": {}, "passwd": {},
	"secret": {}, "token": {}, "api-key": {}, "api_key": {}, "apikey": {},
	"credit-card": {}, "credit_card": {}, "national-code": {}, "national_code": {},
}

var safeRequestHeaders = map[string]struct{}{
	"accept": {}, "accept-language": {}, "content-type": {}, "host": {}, "referer": {},
	"user-agent": {}, "x-request-id": {},
}

func scrubText(value string, limit int) string {
	value = secretPattern.ReplaceAllString(value, "$1$2[Filtered]")
	if len(value) > limit {
		return value[:limit]
	}
	return value
}

func scrubAny(value any) any {
	switch item := value.(type) {
	case event:
		item.Message = scrubText(item.Message, 4096)
		if item.Exception != nil {
			item.Exception.Value = scrubText(item.Exception.Value, 4096)
		}
		item.User = scrubMap(item.User, false)
		item.Contexts = scrubMap(item.Contexts, true)
		for index := range item.Breadcrumbs {
			item.Breadcrumbs[index].Message = scrubText(item.Breadcrumbs[index].Message, 4096)
			item.Breadcrumbs[index].Data = scrubMap(item.Breadcrumbs[index].Data, true)
		}
		return item
	default:
		return value
	}
}

func scrubMap(value map[string]any, keepPII bool) map[string]any {
	return scrubMapAtDepth(value, keepPII, 0)
}

func scrubMapAtDepth(value map[string]any, keepPII bool, depth int) map[string]any {
	if value == nil {
		return nil
	}
	clean := make(map[string]any, len(value))
	kept := 0
	for key, item := range value {
		if kept >= 100 {
			break
		}
		normalized := strings.ToLower(key)
		if _, sensitive := sensitiveKeys[normalized]; sensitive || (!keepPII && normalized == "email") {
			continue
		}
		clean[scrubText(key, 128)] = scrubValue(item, keepPII, depth+1)
		kept++
	}
	return clean
}

func scrubValue(value any, keepPII bool, depth int) any {
	if depth > 6 {
		return "[Truncated]"
	}
	switch item := value.(type) {
	case string:
		return scrubText(item, 4096)
	case map[string]any:
		return scrubMapAtDepth(item, keepPII, depth)
	case []any:
		limit := len(item)
		if limit > 100 {
			limit = 100
		}
		clean := make([]any, 0, limit)
		for _, nested := range item[:limit] {
			clean = append(clean, scrubValue(nested, keepPII, depth+1))
		}
		return clean
	case []string:
		limit := len(item)
		if limit > 100 {
			limit = 100
		}
		clean := make([]any, 0, limit)
		for _, nested := range item[:limit] {
			clean = append(clean, scrubValue(nested, keepPII, depth+1))
		}
		return clean
	default:
		return item
	}
}

func safeHeaders(headers map[string][]string) map[string]string {
	clean := map[string]string{}
	for key, values := range headers {
		normalized := strings.ToLower(key)
		if _, safe := safeRequestHeaders[normalized]; safe {
			clean[normalized] = scrubText(strings.Join(values, ","), 1024)
		}
	}
	return clean
}

func stringifyPanic(value any) string {
	return scrubText(fmt.Sprint(value), 4096)
}
