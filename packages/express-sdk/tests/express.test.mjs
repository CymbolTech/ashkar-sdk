import assert from "node:assert/strict";
import { test } from "node:test";
import { ashkarError, ashkarRequest } from "../src/index.ts";

function fakeClient() {
  const calls = [];
  return {
    calls,
    startTransaction(options) {
      calls.push({ type: "transaction", options });
      return {
        finish(status) {
          calls.push({ type: "finish", status });
        },
      };
    },
    captureException(error, options) {
      calls.push({ type: "error", error, options });
      return Promise.resolve("event");
    },
  };
}

test("request middleware captures route, status, and trusted client address", () => {
  const client = fakeClient();
  const listeners = {};
  const request = {
    method: "GET",
    originalUrl: "/orders/42?token=secret",
    route: { path: "/orders/:id" },
    headers: { host: "shop.test", "x-forwarded-for": "8.8.8.8, 10.0.0.4" },
    socket: { remoteAddress: "10.0.0.4" },
  };
  const response = {
    statusCode: 201,
    on(name, handler) {
      listeners[name] = handler;
    },
  };
  let nextCalled = false;
  ashkarRequest(client, { trustedProxies: ["10.0.0.0/8"] })(request, response, () => {
    nextCalled = true;
  });
  response.statusCode = 201;
  listeners.finish();
  assert.equal(nextCalled, true);
  assert.equal(client.calls[0].options.name, "GET /orders/:id");
  assert.equal(client.calls[1].status, "ok");
  assert.equal(client.calls[0].options.request.clientIp, "8.8.8.8");
});

test("error middleware captures and preserves Express error flow", () => {
  const client = fakeClient();
  const request = {
    method: "POST",
    originalUrl: "/checkout?token=secret",
    route: { path: "/checkout" },
    headers: {},
    socket: { remoteAddress: "192.168.1.5" },
  };
  const response = { statusCode: 500 };
  const error = new Error("boom");
  let forwarded;
  ashkarError(client)(error, request, response, (nextError) => {
    forwarded = nextError;
  });
  assert.equal(forwarded, error);
  assert.equal(client.calls[0].options.mechanism, "express");
  assert.equal(client.calls[0].options.handled, false);
  assert.equal(client.calls[0].options.request.queryString, "token=[Filtered]");
});
