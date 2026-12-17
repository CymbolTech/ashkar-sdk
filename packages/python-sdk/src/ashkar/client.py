"""Thread-safe Ashkar client and Error Envelope v1 serializer."""

import json
import linecache
import platform
import sys
import threading
import time
import traceback
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

from .models import RequestContext
from .queue import DurableQueue
from .scrubbing import scrub_text, scrub_value
from .transport import HTTPTransport, TransportError


class Ashkar:
    def __init__(
        self,
        project_key: str,
        endpoint: str = "https://app.ashkarhq.ir",
        environment: Optional[str] = None,
        release: Optional[str] = None,
        queue_path: Optional[Path] = None,
        transport: Optional[Any] = None,
        start_worker: bool = True,
        send_default_pii: bool = False,
    ):
        if not project_key or not project_key.strip():
            raise ValueError("project_key is required")
        self._environment = environment
        self._release = release
        self._send_default_pii = send_default_pii
        self._queue = DurableQueue(queue_path or Path.home() / ".cache" / "ashkar" / "events.sqlite3")
        self._transport = transport or HTTPTransport(endpoint, project_key)
        self._lock = threading.RLock()
        self._user: Optional[Dict[str, Any]] = None
        self._tags: Dict[str, str] = {}
        self._contexts: Dict[str, Any] = {}
        self._breadcrumbs: List[Dict[str, Any]] = []
        self._stop = threading.Event()
        self._wake = threading.Event()
        self._worker: Optional[threading.Thread] = None
        if start_worker:
            self._worker = threading.Thread(target=self._run_worker, name="ashkar-worker", daemon=True)
            self._worker.start()

    def set_user(self, user: Optional[Dict[str, Any]]) -> None:
        with self._lock:
            if user is None:
                self._user = None
                return
            clean = scrub_value(user)
            if not self._send_default_pii:
                clean.pop("email", None)
                clean.pop("ipAddress", None)
                clean.pop("ip_address", None)
            self._user = clean

    def set_tag(self, key: str, value: str) -> None:
        with self._lock:
            self._tags[str(key)[:128]] = scrub_text(str(value), 512)

    def set_context(self, key: str, value: Any) -> None:
        with self._lock:
            self._contexts[str(key)[:128]] = scrub_value(value)

    def add_breadcrumb(
        self,
        message: str,
        category: str = "custom",
        level: str = "info",
        data: Optional[Dict[str, Any]] = None,
    ) -> None:
        breadcrumb = {
            "id": str(uuid.uuid4()),
            "timestamp": _now_ms(),
            "type": "default",
            "category": category[:128],
            "message": scrub_text(message),
            "level": level,
            "data": scrub_value(data or {}),
        }
        with self._lock:
            self._breadcrumbs = (self._breadcrumbs + [breadcrumb])[-100:]

    def capture_exception(
        self,
        error: BaseException,
        mechanism: str = "generic",
        handled: bool = True,
        request: Optional[RequestContext] = None,
    ) -> str:
        event_id = str(uuid.uuid4())
        try:
            event = self._base_event(event_id)
            event["message"] = scrub_text(str(error))
            event["exception"] = {
                "kind": type(error).__name__,
                "value": scrub_text(str(error)),
                "module": type(error).__module__,
                "threadId": str(threading.get_ident()),
                "mechanism": mechanism[:128],
                "handled": handled,
                "stacktrace": {"frames": _exception_frames(error)},
            }
            event["request"] = request.to_payload() if request else None
            self._enqueue(event_id, event)
        except Exception:
            pass
        return event_id

    def capture_message(self, message: str, level: str = "error") -> str:
        event_id = str(uuid.uuid4())
        try:
            event = self._base_event(event_id)
            event["level"] = level
            event["message"] = scrub_text(message)
            event["exception"] = None
            event["request"] = None
            self._enqueue(event_id, event)
        except Exception:
            pass
        return event_id

    def flush(self, timeout: float = 2.0) -> bool:
        deadline = time.monotonic() + max(0.0, timeout)
        while self._queue.size() and time.monotonic() <= deadline:
            if not self._drain_once():
                time.sleep(min(0.01, max(0.0, deadline - time.monotonic())))
        return self._queue.size() == 0

    def retry_pending_now(self) -> None:
        self._queue.retry_now()
        self._wake.set()

    def close(self, timeout: float = 0.2) -> None:
        self._stop.set()
        self._wake.set()
        if self._worker:
            self._worker.join(timeout=max(0.0, timeout))
        else:
            self._queue.close()

    def _base_event(self, event_id: str) -> Dict[str, Any]:
        with self._lock:
            user = dict(self._user) if self._user else None
            tags = dict(self._tags)
            contexts = dict(self._contexts)
            breadcrumbs = list(self._breadcrumbs)
        contexts.setdefault("runtime", {"name": platform.python_implementation(), "version": platform.python_version()})
        contexts.setdefault("os", {"name": platform.system(), "version": platform.release()})
        return {
            "schemaVersion": 1,
            "eventId": event_id,
            "timestamp": _now_ms(),
            "level": "error",
            "platform": "python",
            "environment": self._environment,
            "release": self._release,
            "fingerprint": None,
            "tags": tags,
            "contexts": contexts,
            "breadcrumbs": breadcrumbs,
            "session": None,
            "trace": None,
            "featureFlags": {},
            "user": user,
        }

    def _enqueue(self, event_id: str, event: Dict[str, Any]) -> None:
        payload = json.dumps(scrub_value(event), separators=(",", ":"), ensure_ascii=False)
        self._queue.enqueue(event_id, payload)
        self._wake.set()

    def _drain_once(self) -> bool:
        item = self._queue.next_ready()
        if item is None:
            return False
        try:
            self._transport.send(item.payload)
        except TransportError as error:
            if error.retryable:
                self._queue.retry(item.event_id, min(60.0, 2.0 ** min(item.attempts, 6)))
            else:
                self._queue.acknowledge(item.event_id)
            return False
        except Exception:
            self._queue.retry(item.event_id, min(60.0, 2.0 ** min(item.attempts, 6)))
            return False
        self._queue.acknowledge(item.event_id)
        return True

    def _run_worker(self) -> None:
        try:
            while not self._stop.is_set():
                progressed = self._drain_once()
                if not progressed:
                    self._wake.wait(0.5)
                    self._wake.clear()
        finally:
            # The worker owns the SQLite connection lifecycle so an in-flight
            # transport can finish before the durable queue is closed.
            self._queue.close()


def _now_ms() -> int:
    return int(time.time() * 1_000)


def _exception_frames(error: BaseException) -> List[Dict[str, Any]]:
    frames = []
    for frame in traceback.extract_tb(error.__traceback__):
        source = frame.line or linecache.getline(frame.filename, frame.lineno).strip() or None
        normalized = frame.filename.replace("\\", "/")
        in_app = "/site-packages/" not in normalized and not normalized.endswith(
            ("/ashkar/client.py", "/ashkar/integrations.py")
        )
        frames.append(
            {
                "filename": frame.filename,
                "function": frame.name,
                "lineno": frame.lineno,
                "colno": None,
                "source": scrub_text(source, 1_024) if source else None,
                "symbolicated": False,
                "sourceMapId": None,
                "generatedFilename": None,
                "generatedFunction": None,
                "generatedLineno": None,
                "generatedColno": None,
                "module": None,
                "package": None,
                "inApp": in_app,
                "native": False,
                "vars": {},
            }
        )
    return frames
