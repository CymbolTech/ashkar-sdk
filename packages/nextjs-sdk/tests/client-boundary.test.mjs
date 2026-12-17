import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { initNextClient } from "../src/client.ts";

test("client entry has no server imports or server credential API", async () => {
  const source = await readFile(new URL("../src/client.ts", import.meta.url), "utf8");
  assert.equal(source.includes("@ashkarhq/node"), false);
  assert.equal(source.includes("node:"), false);
});

test("client initialization delegates to browser SDK", () => {
  const client = initNextClient({
    dsn: "/api/v1/events",
    projectKey: "public-key",
    captureGlobalErrors: false,
  });
  assert.equal(typeof client.captureException, "function");
  client.destroy();
});
