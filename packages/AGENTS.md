# SDK engineering guide

Scope: every language SDK below `packages/`.

- All SDKs serialize the same Error Envelope v1 fixture under `packages/sdk-conformance/fixtures`.
- Capture APIs must never throw into customer application code. Delivery happens outside request,
  render, and crash paths through a bounded durable queue.
- Public browser/mobile keys may ship in client artifacts and can never authorize a submitted IP.
  Python and Go use secret server keys; never log, persist in plaintext, or expose those keys.
- Backend middleware trusts forwarded client addresses only through an explicit proxy CIDR list.
- Scrub authorization, cookies, tokens, passwords, API keys, card identifiers, email, and URL query
  secrets before transport. The API remains a second privacy boundary.
- Keep framework adapters separate from core capture and transport code. Optional framework imports
  must not prevent use of the core SDK.
- Add a failing behavior test before changing a protocol, retry, queue, privacy, or integration rule.
- Register build, lint/typecheck, and test targets in Nx. Package output must be reproducible from a
  clean checkout with the documented language toolchain.
