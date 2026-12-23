# Ashkar CLI architecture

The CLI is one Rust binary with capability-oriented commands:

```text
main.rs
  └── cli.rs             command surface and dispatch
        ├── api.rs       Ashkar HTTP client and wire contracts
        ├── config.rs    owner-only credentials and repository config
        └── commands/
              ├── auth.rs
              ├── projects.rs
              ├── init.rs
              ├── doctor.rs
              ├── events.rs
              ├── source_maps.rs
              ├── releases.rs       release/Git/package metadata
              ├── deploy.rs         delivery orchestration
              ├── ci.rs             project token lifecycle
              └── context.rs        linked/env project resolution
```

`ashkar.toml` is safe to commit and contains only the API/dashboard location plus the linked project's public identity. A CLI bearer token is stored separately in the user's config directory. Device authorization creates a revocable token without collecting a password in the terminal.

Repository setup follows a plan/apply model. Generated files carry a marker, known edits are idempotent, and existing unknown content is preserved. Framework-specific integrations can grow inside `commands/init.rs` until they warrant dedicated adapters.

Delivery commands resolve public project context from an explicit flag, `ASHKAR_PROJECT`, or `ashkar.toml`. Authentication resolves `ASHKAR_AUTH_TOKEN` before the interactive credential file so CI never needs a developer credential on disk. `deploy` owns the ordered create → build → artifact upload → finalize workflow and deliberately leaves a release open when a step fails.

Source map upload is incremental. `commands/source_maps.rs` reads each map once to validate it and compute a SHA-256, then drops the bytes. It asks the server which `(minifiedUrl, checksum)` pairs are missing (1,000 per request), groups the missing maps into batches of at most 100 files and 32 MiB, and uploads them with a bounded number of parallel requests (a `JoinSet` capped at `--concurrency`). Each map is read again when its batch is sent and must still match its checksum, so memory stays bounded by the batches in flight. `api.rs` owns the retry policy: connection errors, timeouts, 429 and 5xx are retried up to three attempts; other 4xx responses fail at once. A 404/405 from the check or batch endpoint means an older server, and the upload falls back to the single-file endpoint.
