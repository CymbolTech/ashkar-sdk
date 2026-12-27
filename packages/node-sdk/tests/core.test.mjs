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

function capturingTransport() {
  const payloads = [];
  return {
    payloads,
    transport: {
      send: async (payload) => {
        payloads.push(JSON.parse(payload));
      },
    },
  };
}

test("scrub leaves undefined values out instead of writing the string 'undefined'", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(scrub({ kept: "x", missing: undefined }))), {
    kept: "x",
  });
  assert.equal(scrub(undefined), undefined);
});

test("an event without user, request or contexts has none of them as the string 'undefined'", async () => {
  const { payloads, transport } = capturingTransport();
  const client = new AshkarNodeClient({
    projectKey: "ashkar_server_test",
    transport,
    startWorker: false,
  });
  await client.captureException(new Error("boom"));
  await client.captureMessage("hello");
  await client.flush(1000);
  assert.equal(payloads.length, 2);
  for (const payload of payloads) {
    assert.equal(payload.user, undefined);
    assert.equal(payload.request, undefined);
    assert.equal(payload.release, undefined);
    assert.equal(payload.environment, undefined);
    assert.deepEqual(Object.keys(payload.contexts), ["runtime"]);
    assert.ok(!JSON.stringify(payload).includes('"undefined"'));
  }
  await client.close();
});

test("dsn accepts the full events URL that the browser SDK uses, and endpoint as an alias", async () => {
  const requests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    requests.push(String(url));
    return new Response(null, { status: 202 });
  };
  try {
    for (const options of [
      { dsn: "https://org.example.test/api/v1/events" },
      { dsn: "https://org.example.test/" },
      { endpoint: "https://org.example.test" },
    ]) {
      const client = new AshkarNodeClient({
        projectKey: "ashkar_server_test",
        startWorker: false,
        ...options,
      });
      await client.captureMessage("hello");
      await client.flush(1000);
      await client.close();
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(requests, [
    "https://org.example.test/api/v1/events",
    "https://org.example.test/api/v1/events",
    "https://org.example.test/api/v1/events",
  ]);
});

test("the delivery worker does not keep the process alive", async () => {
  const client = new AshkarNodeClient({
    projectKey: "ashkar_server_test",
    transport: { send: async () => {} },
  });
  const timer = Reflect.get(client, "workerTimer");
  assert.equal(timer.hasRef(), false);
  await client.close();
});
