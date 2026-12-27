import assert from "node:assert/strict";
import { test } from "node:test";
import {
  captureRequestError,
  captureServerException,
  initNextServer,
  withAshkarRoute,
} from "../src/server.ts";

test("route wrapper preserves successful response", async () => {
  const client = initNextServer({
    projectKey: "server-key",
    startWorker: false,
    transport: { send: async () => undefined },
  });
  const handler = withAshkarRoute(client, async () => new Response("ok", { status: 201 }), {
    route: "/api/orders",
  });
  const response = await handler(
    new Request("https://example.test/api/orders", { method: "POST" }),
  );
  assert.equal(response.status, 201);
  assert.equal(await response.text(), "ok");
  await client.close();
});

test("route wrapper captures and rethrows server exception", async () => {
  const payloads = [];
  const client = initNextServer({
    projectKey: "server-key",
    startWorker: false,
    transport: {
      send: async (payload) => {
        payloads.push(JSON.parse(payload));
      },
    },
  });
  const handler = withAshkarRoute(
    client,
    async () => {
      throw new Error("route failed");
    },
    { route: "/api/orders" },
  );
  await assert.rejects(
    () => handler(new Request("https://example.test/api/orders", { method: "GET" })),
    /route failed/,
  );
  await client.flush();
  assert.equal(payloads[0].exception.mechanism, "nextjs");
  assert.equal(payloads[0].request.route, "/api/orders");
  await client.close();
});

test("onRequestError's plain-object request is reported with safe headers, route and Next context", async () => {
  const payloads = [];
  const client = initNextServer({
    projectKey: "server-key",
    startWorker: false,
    transport: {
      send: async (payload) => {
        payloads.push(JSON.parse(payload));
      },
    },
  });
  await captureRequestError(
    client,
    new Error("render failed"),
    {
      path: "/product/42?token=secret",
      method: "GET",
      headers: {
        "user-agent": "test-agent",
        accept: ["text/html", "application/json"],
        cookie: "session=secret",
        "x-missing": undefined,
      },
    },
    { routerKind: "Pages Router", routePath: "/product/[id]", routeType: "render" },
  );
  await client.flush();
  const [event] = payloads;
  assert.equal(event.exception.mechanism, "onRequestError");
  assert.equal(event.request.url, "/product/42");
  assert.equal(event.request.route, "/product/[id]");
  assert.equal(event.request.headers["user-agent"], "test-agent");
  assert.equal(event.request.headers.cookie, undefined);
  assert.ok(!JSON.stringify(event).includes("session=secret"));
  assert.equal(event.tags["next.routerKind"], "Pages Router");
  assert.equal(event.tags["next.routeType"], "render");
  await client.close();
});

test("captureServerException accepts the onRequestError request shape without throwing", async () => {
  const payloads = [];
  const client = initNextServer({
    projectKey: "server-key",
    startWorker: false,
    transport: {
      send: async (payload) => {
        payloads.push(JSON.parse(payload));
      },
    },
  });
  await captureServerException(client, "plain failure", {
    path: "/api/orders",
    method: "POST",
    headers: {},
  });
  await client.flush();
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].request.url, "/api/orders");
  assert.equal(payloads[0].message, "plain failure");
  await client.close();
});
