"""Small bounded SQLite spool used when the network is unavailable."""

import sqlite3
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Optional


@dataclass(frozen=True)
class QueueItem:
    event_id: str
    payload: str
    attempts: int


class DurableQueue:
    def __init__(self, path: Path, max_events: int = 1_000, max_bytes: int = 10_485_760):
        self._path = Path(path)
        self._path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._max_events = max(1, max_events)
        self._max_bytes = max(1_024, max_bytes)
        self._closed = False
        self._connection = sqlite3.connect(str(self._path), check_same_thread=False)
        self._connection.execute(
            """CREATE TABLE IF NOT EXISTS events (
                event_id TEXT PRIMARY KEY,
                payload TEXT NOT NULL,
                attempts INTEGER NOT NULL DEFAULT 0,
                available_at REAL NOT NULL,
                created_at REAL NOT NULL
            )"""
        )
        self._connection.commit()

    def enqueue(self, event_id: str, payload: str) -> None:
        now = time.time()
        with self._lock:
            self._connection.execute(
                "INSERT OR IGNORE INTO events VALUES (?, ?, 0, ?, ?)",
                (event_id, payload, now, now),
            )
            self._enforce_bounds()
            self._connection.commit()

    def next_ready(self) -> Optional[QueueItem]:
        with self._lock:
            row = self._connection.execute(
                """SELECT event_id, payload, attempts FROM events
                   WHERE available_at <= ? ORDER BY created_at, event_id LIMIT 1""",
                (time.time(),),
            ).fetchone()
        return QueueItem(*row) if row else None

    def acknowledge(self, event_id: str) -> None:
        with self._lock:
            self._connection.execute("DELETE FROM events WHERE event_id = ?", (event_id,))
            self._connection.commit()

    def retry(self, event_id: str, delay_seconds: float) -> None:
        with self._lock:
            self._connection.execute(
                """UPDATE events SET attempts = attempts + 1, available_at = ?
                   WHERE event_id = ?""",
                (time.time() + max(0.0, delay_seconds), event_id),
            )
            self._connection.commit()

    def retry_now(self) -> None:
        with self._lock:
            self._connection.execute("UPDATE events SET available_at = ?", (time.time(),))
            self._connection.commit()

    def size(self) -> int:
        with self._lock:
            return int(self._connection.execute("SELECT COUNT(*) FROM events").fetchone()[0])

    def close(self) -> None:
        with self._lock:
            if not self._closed:
                self._connection.close()
                self._closed = True

    def _enforce_bounds(self) -> None:
        while True:
            count, size = self._connection.execute(
                "SELECT COUNT(*), COALESCE(SUM(LENGTH(payload)), 0) FROM events"
            ).fetchone()
            if count <= self._max_events and size <= self._max_bytes:
                return
            self._connection.execute(
                """DELETE FROM events WHERE event_id = (
                    SELECT event_id FROM events ORDER BY created_at, event_id LIMIT 1
                )"""
            )
