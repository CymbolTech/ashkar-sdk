"use strict";

/** Platforms with a prebuilt binary package, as `${process.platform}-${process.arch}`. */
const SUPPORTED = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "win32-x64"];

/**
 * Finds the native `ashkar` binary: ASHKAR_CLI_BINARY when set, otherwise the
 * @ashkarhq/cli-<platform>-<arch> package npm installed next to this one.
 */
function resolveBinary({ platform, arch, env, resolve }) {
  if (env.ASHKAR_CLI_BINARY) return env.ASHKAR_CLI_BINARY;
  const target = `${platform}-${arch}`;
  const executable = platform === "win32" ? "ashkar.exe" : "ashkar";
  if (!SUPPORTED.includes(target)) {
    throw new Error(
      `@ashkarhq/cli has no prebuilt binary for ${target}. Supported: ${SUPPORTED.join(", ")}. ` +
        "Build it from source (packages/cli in github.com/CymbolTech/ashkar-sdk) and set ASHKAR_CLI_BINARY to its path.",
    );
  }
  try {
    return resolve(`@ashkarhq/cli-${target}/bin/${executable}`);
  } catch {
    throw new Error(
      `The @ashkarhq/cli-${target} package is missing. It is an optional dependency of @ashkarhq/cli; ` +
        "reinstall without --no-optional / --omit=optional, and keep platform packages when copying node_modules between machines.",
    );
  }
}

module.exports = { SUPPORTED, resolveBinary };
