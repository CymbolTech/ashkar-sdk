import assert from "node:assert/strict";
import { test } from "node:test";
import { initNextServer, withAshkarRoute } from "../src/server.ts";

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
