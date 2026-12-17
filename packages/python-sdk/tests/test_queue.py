import json
import tempfile
import unittest
from pathlib import Path

from ashkar.queue import DurableQueue


class DurableQueueTests(unittest.TestCase):
    def test_queue_survives_reopen_and_evicts_oldest_event(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "events.sqlite3"
            queue = DurableQueue(path, max_events=2, max_bytes=10_000)
            queue.enqueue("first", json.dumps({"message": "first"}))
            queue.enqueue("second", json.dumps({"message": "second"}))
            queue.enqueue("third", json.dumps({"message": "third"}))
            queue.close()

            reopened = DurableQueue(path, max_events=2, max_bytes=10_000)
            self.assertEqual(reopened.size(), 2)
            self.assertEqual(reopened.next_ready().event_id, "second")
            reopened.close()

    def test_retry_hides_item_until_it_becomes_available(self):
        with tempfile.TemporaryDirectory() as directory:
            queue = DurableQueue(Path(directory) / "events.sqlite3")
            queue.enqueue("event", "{}")
            item = queue.next_ready()
            queue.retry(item.event_id, delay_seconds=60)

            self.assertIsNone(queue.next_ready())
            queue.retry_now()
            self.assertEqual(queue.next_ready().attempts, 1)
            queue.close()


if __name__ == "__main__":
    unittest.main()
