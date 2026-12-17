"""Language-neutral event models used by the Python SDK."""

from dataclasses import dataclass, field
from typing import Dict, Optional
from urllib.parse import urlsplit, urlunsplit

from .scrubbing import safe_headers, scrub_text


@dataclass(frozen=True)
class RequestContext:
    url: Optional[str] = None
    method: Optional[str] = None
    status_code: Optional[int] = None
    query_string: Optional[str] = None
    headers: Dict[str, str] = field(default_factory=dict)
    route: Optional[str] = None
    client_ip: Optional[str] = None

    def to_payload(self) -> Dict[str, object]:
        url = self.url
        if url:
            parts = urlsplit(url)
            url = urlunsplit((parts.scheme, parts.netloc, parts.path, "", ""))
        payload = {
            "url": scrub_text(url, 2_048) if url else None,
            "method": self.method.upper()[:16] if self.method else None,
            "statusCode": self.status_code,
            "queryString": scrub_text(self.query_string, 2_048) if self.query_string else None,
            "headers": safe_headers(self.headers),
            "route": scrub_text(self.route, 512) if self.route else None,
            "clientIp": self.client_ip,
        }
        return {key: value for key, value in payload.items() if value not in (None, {}, "")}
