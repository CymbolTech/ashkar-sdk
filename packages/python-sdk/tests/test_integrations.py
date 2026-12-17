import tempfile
import unittest
from pathlib import Path

from ashkar import Ashkar
from ashkar.integrations import ASGIMiddleware, DjangoMiddleware, WSGIMiddleware, extract_client_ip


class RecordingTransport:
    def __init__(self):
        self.payloads = []

    def send(self, payload):
        import json

        self.payloads.append(json.loads(payload))


class IntegrationsTests(unittest.TestCase):
    def test_forwarded_ip_is_used_only_for_a_trusted_proxy(self):
        headers = {"x-forwarded-for": "8.8.8.8, 10.0.0.2"}

        self.assertEqual(extract_client_ip("10.0.0.1", headers, ["10.0.0.0/8"]), "8.8.8.8")
        self.assertEqual(extract_client_ip("203.0.113.8", headers, ["10.0.0.0/8"]), "203.0.113.8")

    def test_wsgi_middleware_captures_and_reraises(self):
        client, transport, cleanup = self.make_client()

        def app(environ, start_response):
            raise RuntimeError("wsgi failed")

        middleware = WSGIMiddleware(app, client, trusted_proxies=["10.0.0.0/8"])
        environ = {
            "REQUEST_METHOD": "GET",
            "wsgi.url_scheme": "https",
            "HTTP_HOST": "shop.example",
            "PATH_INFO": "/boom",
            "QUERY_STRING": "debug=true",
            "REMOTE_ADDR": "10.0.0.1",
            "HTTP_X_FORWARDED_FOR": "8.8.8.8",
        }

        with self.assertRaisesRegex(RuntimeError, "wsgi failed"):
            middleware(environ, lambda *_: None)
        self.assertTrue(client.flush(timeout=1))
        self.assertEqual(transport.payloads[0]["request"]["clientIp"], "8.8.8.8")
        self.assertEqual(transport.payloads[0]["exception"]["mechanism"], "wsgi")
        cleanup()

    def test_django_middleware_uses_request_meta(self):
        client, transport, cleanup = self.make_client()

        class Request:
            method = "POST"
            path = "/checkout"
            META = {"REMOTE_ADDR": "8.8.8.8", "HTTP_HOST": "shop.example"}

            @staticmethod
            def build_absolute_uri():
                return "https://shop.example/checkout"

        middleware = DjangoMiddleware(lambda _request: (_ for _ in ()).throw(ValueError("bad")), client)
        with self.assertRaises(ValueError):
            middleware(Request())
        self.assertTrue(client.flush(timeout=1))
        self.assertEqual(transport.payloads[0]["exception"]["mechanism"], "django")
        cleanup()

    def test_asgi_middleware_captures_and_reraises(self):
        import asyncio

        client, transport, cleanup = self.make_client()

        async def app(scope, receive, send):
            raise LookupError("asgi failed")

        middleware = ASGIMiddleware(app, client, trusted_proxies=[])
        scope = {
            "type": "http",
            "method": "GET",
            "scheme": "https",
            "server": ("shop.example", 443),
            "path": "/missing",
            "query_string": b"",
            "client": ("8.8.8.8", 42000),
            "headers": [(b"accept", b"application/json")],
            "route": None,
        }

        with self.assertRaises(LookupError):
            asyncio.run(middleware(scope, None, None))
        self.assertTrue(client.flush(timeout=1))
        self.assertEqual(transport.payloads[0]["exception"]["mechanism"], "asgi")
        cleanup()

    def make_client(self):
        directory = tempfile.TemporaryDirectory()
        transport = RecordingTransport()
        client = Ashkar(
            project_key="ashkar_server_test",
            endpoint="https://app.ashkarhq.ir",
            queue_path=Path(directory.name) / "events.sqlite3",
            transport=transport,
            start_worker=False,
        )

        def cleanup():
            client.close()
            directory.cleanup()

        return client, transport, cleanup


if __name__ == "__main__":
    unittest.main()
