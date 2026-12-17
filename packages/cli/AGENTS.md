# Ashkar CLI architecture guard

Scope: every file under `packages/cli/**`.

- Keep `main.rs` limited to process startup and error presentation.
- Keep command parsing in `cli.rs`, API transport/contracts in `api.rs`, and persistence in `config.rs`.
- Put each user capability in its own `commands/` module; do not grow one command dispatcher into a monolith.
- Never write a secret to `ashkar.toml`, `.env`, source code, logs, or command output.
- Store interactive credentials only in the user config directory with owner-only permissions on Unix.
- Repository changes must be planned, idempotent, and refuse to overwrite unrecognized user content unless an explicit force flag exists.
- `init --dry-run` must not change the repository or invoke package managers.
- Use the public project key only for event ingestion. Use the authenticated CLI token for organizations, projects, and artifacts.
- Source-map discovery must not follow symlinks and must enforce the API's 20 MB file limit locally.
- Document filesystem safety, credential handling, and idempotency decisions where the invariant is not obvious from the types.
- Before finishing, run `npx nx run-many --target=lint,typecheck,test,build --projects=cli` (rustfmt, Clippy with warnings denied, the Rust tests and the npm wrapper tests).
- The npm wrapper (`bin/`, `lib/`) only finds and starts the native binary; keep CLI behaviour in Rust.
- Releases: bump `version` in both `Cargo.toml` and `package.json`, merge, then push a `cli@<version>` tag.
