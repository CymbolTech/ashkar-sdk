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
