"""HTTP transport isolated from capture and queue behavior."""

import urllib.error
import urllib.request


class TransportError(Exception):
    def __init__(self, message: str, retryable: bool):
        super().__init__(message)
        self.retryable = retryable


class HTTPTransport:
    def __init__(self, endpoint: str, project_key: str, timeout: float = 2.0):
        self._url = endpoint.rstrip("/") + "/api/v1/events"
        self._project_key = project_key
        self._timeout = max(0.1, timeout)

    def send(self, payload: str) -> None:
        request = urllib.request.Request(
            self._url,
            data=payload.encode("utf-8"),
            method="POST",
            headers={
                "content-type": "application/json",
                "user-agent": "ashkar-python/0.1.0",
                "x-ashkar-project-key": self._project_key,
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=self._timeout) as response:
                if response.status < 200 or response.status >= 300:
                    raise TransportError(
                        "Ashkar returned HTTP %d" % response.status,
                        retryable=response.status == 429 or response.status >= 500,
                    )
        except urllib.error.HTTPError as error:
            raise TransportError(
                "Ashkar returned HTTP %d" % error.code,
                retryable=error.code == 429 or error.code >= 500,
            ) from error
        except (urllib.error.URLError, TimeoutError, OSError) as error:
            raise TransportError("Ashkar transport failed", retryable=True) from error
