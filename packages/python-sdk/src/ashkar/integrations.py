"""Dependency-free WSGI, ASGI, Flask/FastAPI, and Django integrations."""

import ipaddress
from typing import Any, Dict, Iterable, List, Optional, Sequence

from .models import RequestContext


def extract_client_ip(
    peer_ip: Optional[str], headers: Dict[str, str], trusted_proxies: Sequence[str]
) -> Optional[str]:
    try:
        peer = ipaddress.ip_address((peer_ip or "").split("%", 1)[0])
    except ValueError:
        return None
    networks = []
    for value in trusted_proxies:
        try:
            networks.append(ipaddress.ip_network(value, strict=False))
        except ValueError:
            continue
    if not any(peer in network for network in networks):
        return str(peer)
    forwarded = headers.get("x-forwarded-for", "")
    candidates = [value.strip() for value in forwarded.split(",") if value.strip()] + [str(peer)]
    for value in reversed(candidates):
        try:
            address = ipaddress.ip_address(value.split("%", 1)[0])
        except ValueError:
            continue
        if not any(address in network for network in networks):
            return str(address)
    return None


class WSGIMiddleware:
    def __init__(self, app: Any, client: Any, trusted_proxies: Sequence[str] = (), mechanism: str = "wsgi"):
        self.app = app
        self.client = client
        self.trusted_proxies = tuple(trusted_proxies)
        self.mechanism = mechanism

    def __call__(self, environ: Dict[str, Any], start_response: Any) -> Iterable[bytes]:
        try:
            return self.app(environ, start_response)
        except BaseException as error:
            self.client.capture_exception(
                error,
                mechanism=self.mechanism,
                handled=False,
                request=_wsgi_request(environ, self.trusted_proxies),
            )
            raise


class FlaskMiddleware(WSGIMiddleware):
    def __init__(self, app: Any, client: Any, trusted_proxies: Sequence[str] = ()):
        super().__init__(app, client, trusted_proxies, mechanism="flask")


class ASGIMiddleware:
    def __init__(self, app: Any, client: Any, trusted_proxies: Sequence[str] = (), mechanism: str = "asgi"):
        self.app = app
        self.client = client
        self.trusted_proxies = tuple(trusted_proxies)
        self.mechanism = mechanism

    async def __call__(self, scope: Dict[str, Any], receive: Any, send: Any) -> None:
        try:
            await self.app(scope, receive, send)
        except BaseException as error:
            if scope.get("type") == "http":
                self.client.capture_exception(
                    error,
                    mechanism=self.mechanism,
                    handled=False,
                    request=_asgi_request(scope, self.trusted_proxies),
                )
            raise


class FastAPIMiddleware(ASGIMiddleware):
    def __init__(self, app: Any, client: Any, trusted_proxies: Sequence[str] = ()):
        super().__init__(app, client, trusted_proxies, mechanism="fastapi")


class DjangoMiddleware:
    def __init__(self, get_response: Any, client: Any, trusted_proxies: Sequence[str] = ()):
        self.get_response = get_response
        self.client = client
        self.trusted_proxies = tuple(trusted_proxies)

    def __call__(self, request: Any) -> Any:
        try:
            return self.get_response(request)
        except BaseException as error:
            meta = getattr(request, "META", {})
            headers = _wsgi_headers(meta)
            self.client.capture_exception(
                error,
                mechanism="django",
                handled=False,
                request=RequestContext(
                    url=request.build_absolute_uri(),
                    method=getattr(request, "method", None),
                    route=getattr(getattr(request, "resolver_match", None), "route", None),
                    headers=headers,
                    client_ip=extract_client_ip(meta.get("REMOTE_ADDR"), headers, self.trusted_proxies),
                ),
            )
            raise


def _wsgi_request(environ: Dict[str, Any], trusted_proxies: Sequence[str]) -> RequestContext:
    headers = _wsgi_headers(environ)
    scheme = environ.get("wsgi.url_scheme", "http")
    host = environ.get("HTTP_HOST") or environ.get("SERVER_NAME") or "localhost"
    path = environ.get("PATH_INFO", "/")
    query = environ.get("QUERY_STRING") or None
    return RequestContext(
        url="%s://%s%s" % (scheme, host, path),
        method=environ.get("REQUEST_METHOD"),
        query_string=query,
        headers=headers,
        route=environ.get("ashkar.route"),
        client_ip=extract_client_ip(environ.get("REMOTE_ADDR"), headers, trusted_proxies),
    )


def _wsgi_headers(environ: Dict[str, Any]) -> Dict[str, str]:
    headers: Dict[str, str] = {}
    for key, value in environ.items():
        if key.startswith("HTTP_"):
            headers[key[5:].replace("_", "-").lower()] = str(value)
    if environ.get("CONTENT_TYPE"):
        headers["content-type"] = str(environ["CONTENT_TYPE"])
    return headers


def _asgi_request(scope: Dict[str, Any], trusted_proxies: Sequence[str]) -> RequestContext:
    headers = {
        key.decode("latin-1").lower(): value.decode("latin-1")
        for key, value in scope.get("headers", [])
    }
    server = scope.get("server") or ("localhost", None)
    host = headers.get("host") or server[0]
    path = scope.get("path") or "/"
    query = (scope.get("query_string") or b"").decode("utf-8", "replace") or None
    client = scope.get("client") or (None, None)
    route = scope.get("route")
    return RequestContext(
        url="%s://%s%s" % (scope.get("scheme", "http"), host, path),
        method=scope.get("method"),
        query_string=query,
        headers=headers,
        route=getattr(route, "path", None),
        client_ip=extract_client_ip(client[0], headers, trusted_proxies),
    )
