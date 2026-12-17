"""Conservative client-side scrubbing before telemetry reaches Ashkar."""

import re
from typing import Any, Dict


SENSITIVE_KEYS = {
    "authorization",
    "cookie",
    "set-cookie",
    "password",
    "passwd",
    "secret",
    "token",
    "api-key",
    "api_key",
    "apikey",
    "credit-card",
    "credit_card",
    "national-code",
    "national_code",
}
SAFE_REQUEST_HEADERS = {
    "accept",
    "accept-language",
    "content-type",
    "host",
    "referer",
    "user-agent",
    "x-request-id",
}
_SECRET_VALUE = re.compile(
    r"(?i)\b(password|passwd|secret|token|api[_-]?key)\b(\s*[:=]?\s*)[^\s,;]+"
)


def scrub_text(value: str, limit: int = 4_096) -> str:
    return _SECRET_VALUE.sub(lambda match: "%s%s[Filtered]" % (match.group(1), match.group(2)), value)[
        :limit
    ]


def scrub_value(value: Any, depth: int = 0) -> Any:
    if depth > 6:
        return "[Truncated]"
    if isinstance(value, str):
        return scrub_text(value)
    if isinstance(value, dict):
        clean: Dict[str, Any] = {}
        for key, item in list(value.items())[:100]:
            normalized = str(key).lower()
            clean[str(key)[:128]] = (
                "[Filtered]" if normalized in SENSITIVE_KEYS else scrub_value(item, depth + 1)
            )
        return clean
    if isinstance(value, (list, tuple)):
        return [scrub_value(item, depth + 1) for item in list(value)[:100]]
    if value is None or isinstance(value, (bool, int, float)):
        return value
    return scrub_text(str(value))


def safe_headers(headers: Dict[str, str]) -> Dict[str, str]:
    return {
        str(key).lower(): scrub_text(str(value), 1_024)
        for key, value in headers.items()
        if str(key).lower() in SAFE_REQUEST_HEADERS
    }
