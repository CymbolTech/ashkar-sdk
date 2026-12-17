"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { resolveBinary } = require("../lib/resolve.js");

const noResolve = () => {
  throw new Error("not installed");
};

test("ASHKAR_CLI_BINARY wins over the platform package", () => {
  const path = resolveBinary({
    platform: "linux",
    arch: "x64",
    env: { ASHKAR_CLI_BINARY: "/opt/ashkar" },
    resolve: noResolve,
  });
  assert.equal(path, "/opt/ashkar");
});

test("resolves the binary inside the matching platform package", () => {
  const seen = [];
  const resolve = (request) => (seen.push(request), `/node_modules/${request}`);
  assert.equal(
    resolveBinary({ platform: "darwin", arch: "arm64", env: {}, resolve }),
    "/node_modules/@ashkarhq/cli-darwin-arm64/bin/ashkar",
  );
  assert.equal(
    resolveBinary({ platform: "win32", arch: "x64", env: {}, resolve }),
    "/node_modules/@ashkarhq/cli-win32-x64/bin/ashkar.exe",
  );
  assert.equal(seen.length, 2);
});

test("explains an unsupported platform", () => {
  assert.throws(
    () => resolveBinary({ platform: "freebsd", arch: "x64", env: {}, resolve: noResolve }),
    /no prebuilt binary for freebsd-x64/,
  );
});

test("explains a missing optional platform package", () => {
  assert.throws(
    () => resolveBinary({ platform: "linux", arch: "arm64", env: {}, resolve: noResolve }),
    /@ashkarhq\/cli-linux-arm64 package is missing/,
  );
});
