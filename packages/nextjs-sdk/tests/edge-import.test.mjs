import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("server entry keeps Node-only queue out of the client entry", async () => {
  const client = await readFile(new URL("../src/client.ts", import.meta.url), "utf8");
  assert.equal(client.includes("fs/promises"), false);
  assert.equal(client.includes("process"), false);
});
