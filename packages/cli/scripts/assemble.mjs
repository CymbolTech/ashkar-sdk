// Builds the npm packages for a CLI release from prebuilt binaries:
//   node packages/cli/scripts/assemble.mjs <binaries-dir> <out-dir>
// <binaries-dir> holds one folder per platform, named cli-<platform> (as the cli-binaries workflow
// uploads them), each with the `ashkar` or `ashkar.exe` binary. <out-dir> receives one package
// folder per platform plus `cli`, the @ashkarhq/cli wrapper that depends on all of them.
// Publish the platform packages first, then `cli`.
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [binaries, out] = process.argv.slice(2).map((path) => resolve(path));
if (!binaries || !out) {
  console.error("usage: assemble.mjs <binaries-dir> <out-dir>");
  process.exit(2);
}

const wrapper = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const cargoVersion = /^version = "([^"]+)"/m.exec(
  readFileSync(join(root, "Cargo.toml"), "utf8"),
)?.[1];
if (cargoVersion !== wrapper.version) {
  console.error(
    `Cargo.toml version ${cargoVersion} does not match package.json ${wrapper.version}`,
  );
  process.exit(1);
}

const platforms = [
  { name: "linux-x64", os: "linux", cpu: "x64", exe: "ashkar" },
  { name: "linux-arm64", os: "linux", cpu: "arm64", exe: "ashkar" },
  { name: "darwin-x64", os: "darwin", cpu: "x64", exe: "ashkar" },
  { name: "darwin-arm64", os: "darwin", cpu: "arm64", exe: "ashkar" },
  { name: "win32-x64", os: "win32", cpu: "x64", exe: "ashkar.exe" },
];

rmSync(out, { recursive: true, force: true });
const optionalDependencies = {};
for (const platform of platforms) {
  const source = join(binaries, `cli-${platform.name}`, platform.exe);
  if (!existsSync(source)) {
    console.error(`missing binary ${source}`);
    process.exit(1);
  }
  const name = `@ashkarhq/cli-${platform.name}`;
  const dir = join(out, platform.name);
  mkdirSync(join(dir, "bin"), { recursive: true });
  cpSync(source, join(dir, "bin", platform.exe));
  chmodSync(join(dir, "bin", platform.exe), 0o755);
  writeFileSync(
    join(dir, "package.json"),
    `${JSON.stringify(
      {
        name,
        version: wrapper.version,
        description: `The ${platform.name} binary of @ashkarhq/cli. Install @ashkarhq/cli instead.`,
        license: wrapper.license,
        repository: wrapper.repository,
        homepage: wrapper.homepage,
        os: [platform.os],
        cpu: [platform.cpu],
        files: ["bin"],
        preferUnplugged: true,
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    join(dir, "README.md"),
    `# ${name}\n\nThe ${platform.name} binary of [\`@ashkarhq/cli\`](https://www.npmjs.com/package/@ashkarhq/cli). ` +
      "npm installs it automatically on this platform; install `@ashkarhq/cli` instead.\n",
  );
  optionalDependencies[name] = wrapper.version;
}

const cli = join(out, "cli");
mkdirSync(cli, { recursive: true });
for (const entry of ["bin", "lib", "README.md"])
  cpSync(join(root, entry), join(cli, entry), { recursive: true });
chmodSync(join(cli, "bin", "ashkar.js"), 0o755);
writeFileSync(
  join(cli, "package.json"),
  `${JSON.stringify({ ...wrapper, optionalDependencies }, null, 2)}\n`,
);
console.log(
  `assembled @ashkarhq/cli ${wrapper.version} and ${platforms.length} platform packages in ${out}`,
);
