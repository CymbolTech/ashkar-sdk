# Ashkar SDKs

Official client SDKs and command-line tool for [Ashkar](https://ashkarhq.ir), an Iran-first error, performance and
session Replay monitoring platform.

| Package          | Install                                                   | Source                                         |
| ---------------- | --------------------------------------------------------- | ---------------------------------------------- |
| Browser          | `npm i @ashkarhq/browser`                                 | [`packages/browser-sdk`](packages/browser-sdk) |
| React            | `npm i @ashkarhq/react`                                   | [`packages/react`](packages/react)             |
| Vue              | `npm i @ashkarhq/vue`                                     | [`packages/vue`](packages/vue)                 |
| Next.js          | `npm i @ashkarhq/nextjs`                                  | [`packages/nextjs-sdk`](packages/nextjs-sdk)   |
| Node.js          | `npm i @ashkarhq/node`                                    | [`packages/node-sdk`](packages/node-sdk)       |
| Express          | `npm i @ashkarhq/express`                                 | [`packages/express-sdk`](packages/express-sdk) |
| NestJS           | `npm i @ashkarhq/nestjs`                                  | [`packages/nestjs-sdk`](packages/nestjs-sdk)   |
| Python           | not yet published                                         | [`packages/python-sdk`](packages/python-sdk)   |
| Go               | `go get github.com/CymbolTech/ashkar-sdk/packages/go-sdk` | [`packages/go-sdk`](packages/go-sdk)           |
| Kotlin / Android | not yet published                                         | [`packages/kotlin-sdk`](packages/kotlin-sdk)   |
| CLI              | `npx @ashkarhq/cli`                                       | [`packages/cli`](packages/cli)                 |

Each package's README explains setup for that runtime.

## Event contract

Every SDK serializes the same Error Envelope v1, defined by the fixture in
[`packages/sdk-conformance/fixtures`](packages/sdk-conformance/fixtures). The Ashkar ingestion API
tests against a pinned copy of that fixture, so a change to it is a protocol change.

## Development

Requires Node.js 22, Python 3.10+, Go 1.23+, JDK 17 and stable Rust (for the CLI).

```bash
npm ci
npm run verify          # format, lint, typecheck, test and build every SDK
npm run verify:js       # only the npm packages
npx nx run go-sdk:test  # one target of one project
```

See [`packages/AGENTS.md`](packages/AGENTS.md) for the rules every SDK follows (no throwing into
customer code, bounded durable delivery, scrubbing before transport).

## Releasing

Each npm package is released on its own by pushing a tag named `<short-name>@<version>`, where the
version must equal the `version` in that package's `package.json`:

```bash
# after bumping packages/browser-sdk/package.json to 0.1.2 and merging to main
git tag browser@0.1.2
git push origin browser@0.1.2
```

Short names: `browser`, `react`, `vue`, `nextjs`, `node`, `express`, `nestjs`. The release workflow
builds and tests the package, then publishes it to npm with provenance through npm trusted
publishing, so no npm token is stored in the repository.

Go releases use Go's own tag format: `packages/go-sdk/v0.1.0`.

The CLI is released by a `cli@<version>` tag. Its `package.json` and `Cargo.toml` must both carry
that version. The workflow builds the `ashkar` binary for Linux (x64, arm64; static musl), macOS
(x64, arm64) and Windows (x64), publishes one `@ashkarhq/cli-<platform>` package per binary, then
`@ashkarhq/cli`, which installs the matching one as an optional dependency.

## License

[MIT](LICENSE)
