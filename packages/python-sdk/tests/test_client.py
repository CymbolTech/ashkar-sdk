import json
import tempfile
import threading
import unittest
from pathlib import Path

from ashkar import Ashkar, RequestContext
from ashkar.transport import TransportError

CONFORMANCE_FIXTURE = (
    Path(__file__).resolve().parents[2] / "sdk-conformance" / "fixtures" / "error-event-v1.json"
)


class RecordingTransport:
    def __init__(self, failures=0):
        self.failures = failures
        self.payloads = []

    def send(self, payload):
        if self.failures:
            self.failures -= 1
            raise TransportError("temporary", retryable=True)
        self.payloads.append(json.loads(payload))


class BlockingTransport:
    def __init__(self):
        self.started = threading.Event()
        self.release = threading.Event()

    def send(self, payload):
        del payload
        self.started.set()
        self.release.wait(timeout=2)


class ClientTests(unittest.TestCase):
    def test_capture_exception_matches_backend_error_envelope(self):
        with tempfile.TemporaryDirectory() as directory:
            transport = RecordingTransport()
            client = Ashkar(
                project_key="ashkar_server_test",
                endpoint="https://app.ashkarhq.ir",
                queue_path=Path(directory) / "events.sqlite3",
                transport=transport,
                start_worker=False,
                environment="production",
                release="checkout@1.0.0",
            )
            client.set_user({"id": "customer-42", "email": "hidden@example.com"})
            client.set_tag("region", "ir-thr")
            client.add_breadcrumb("cart submitted", category="checkout")

            try:
                raise ValueError("card token secret-card-token failed")
            except ValueError as error:
                event_id = client.capture_exception(
                    error,
                    mechanism="fastapi",
                    handled=False,
                    request=RequestContext(
                        url="https://shop.example/api/checkout?token=secret",
                        method="POST",
                        status_code=500,
                        query_string="token=secret",
                        route="/api/checkout",
                        headers={"accept": "application/json", "authorization": "Bearer secret"},
                        client_ip="8.8.8.8",
                    ),
                )

            self.assertTrue(event_id)
            self.assertTrue(client.flush(timeout=1))
            payload = transport.payloads[0]
            self.assertEqual(payload["platform"], "python")
            self.assertEqual(payload["exception"]["kind"], "ValueError")
            self.assertEqual(payload["exception"]["mechanism"], "fastapi")
            self.assertFalse(payload["exception"]["handled"])
            self.assertTrue(payload["exception"]["stacktrace"]["frames"][-1]["inApp"])
            self.assertEqual(payload["request"]["url"], "https://shop.example/api/checkout")
            self.assertEqual(payload["request"]["clientIp"], "8.8.8.8")
            self.assertNotIn("authorization", payload["request"]["headers"])
            self.assertNotIn("email", payload["user"])
            self.assertNotIn("secret-card-token", json.dumps(payload))
            fixture = json.loads(CONFORMANCE_FIXTURE.read_text(encoding="utf-8"))
            self.assertEqual(set(payload), set(fixture))
            self.assertEqual(set(payload["exception"]), set(fixture["exception"]))
            self.assertEqual(
                set(payload["exception"]["stacktrace"]["frames"][0]),
                set(fixture["exception"]["stacktrace"]["frames"][0]),
            )
            self.assertEqual(set(payload["request"]), set(fixture["request"]))
            client.close()

    def test_retry_keeps_event_until_transport_recovers(self):
        with tempfile.TemporaryDirectory() as directory:
            transport = RecordingTransport(failures=1)
            client = Ashkar(
                project_key="ashkar_server_test",
                endpoint="https://app.ashkarhq.ir",
                queue_path=Path(directory) / "events.sqlite3",
                transport=transport,
                start_worker=False,
            )

            client.capture_message("retry me")
            self.assertFalse(client.flush(timeout=0.01))
            client.retry_pending_now()
            self.assertTrue(client.flush(timeout=1))
            self.assertEqual(transport.payloads[0]["message"], "retry me")
            client.close()

    def test_close_does_not_close_the_queue_under_an_inflight_transport(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "events.sqlite3"
            transport = BlockingTransport()
            client = Ashkar(
                project_key="ashkar_server_test",
                queue_path=path,
                transport=transport,
            )
            client.capture_message("in flight")
            self.assertTrue(transport.started.wait(timeout=1))

            client.close(timeout=0.01)
            transport.release.set()
            self.assertIsNotNone(client._worker)
            client._worker.join(timeout=1)
            self.assertFalse(client._worker.is_alive())

            reopened = Ashkar(
                project_key="ashkar_server_test",
                queue_path=path,
                transport=RecordingTransport(),
                start_worker=False,
            )
            self.assertEqual(reopened._queue.size(), 0)
            reopened.close()


if __name__ == "__main__":
    unittest.main()
