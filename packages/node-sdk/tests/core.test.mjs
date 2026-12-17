import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AshkarNodeClient,
  MemoryQueue,
  resolveClientIp,
  scrub,
  scrubRequest,
} from "../src/index.ts";

test("scrubs sensitive keys and secret-like text recursively", () => {
  const value = scrub({
    password: "secret",
    nested: { token: "abc", message: "token=xyz" },
    safe: "ok",
  });
  assert.deepEqual(value, {
    password: "[Filtered]",
    nested: { token: "[Filtered]", message: "token=[Filtered]" },
    safe: "ok",
  });
});

test("uses forwarded client address only when peer is trusted", () => {
  assert.equal(resolveClientIp("10.0.0.4:443", "8.8.8.8, 10.0.0.4", ["10.0.0.0/8"]), "8.8.8.8");
  assert.equal(resolveClientIp("192.168.1.4:443", "8.8.8.8", ["10.0.0.0/8"]), "192.168.1.4");
  assert.equal(
    resolveClientIp("10.0.0.4:443", "10.0.0.1, 192.168.0.3", ["10.0.0.0/8"]),
    "192.168.0.3",
  );
});

test("sanitizes request metadata and removes query secrets", () => {
  const request = scrubRequest({
    url: "https://example.test/pay?token=abc&order=42#fragment",
    method: "post",
    headers: {
      authorization: "Bearer secret",
      accept: "application/json",
      "x-request-id": "req-1",
    },
    route: "/pay/:id",
    clientIp: "8.8.8.8",
  });
  assert.deepEqual(request, {
    url: "https://example.test/pay",
    method: "POST",
    queryString: "token=[Filtered]&order=42",
    headers: { accept: "application/json", "x-request-id": "req-1" },
    route: "/pay/:id",
    clientIp: "8.8.8.8",
  });
});

test("bounded queue evicts the oldest item", () => {
  const queue = new MemoryQueue(2);
  queue.push({ eventId: "1", payload: "one", attempts: 0, nextAttemptAt: 0 });
  queue.push({ eventId: "2", payload: "two", attempts: 0, nextAttemptAt: 0 });
  queue.push({ eventId: "3", payload: "three", attempts: 0, nextAttemptAt: 0 });
  assert.deepEqual(
    queue.values().map((item) => item.eventId),
    ["2", "3"],
  );
});

test("capture returns an id and does not reject when transport fails", async () => {
  const client = new AshkarNodeClient({
    projectKey: "ashkar_server_test",
    transport: {
      send: async () => {
        throw new Error("offline");
      },
    },
    startWorker: false,
  });
  const eventId = await client.captureException(new Error("boom"), {
    mechanism: "test",
    handled: false,
  });
  assert.match(eventId ?? "", /^[0-9a-f-]{36}$/);
  await client.close();
});
