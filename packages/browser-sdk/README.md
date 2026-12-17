# @ashkarhq/browser

Framework-agnostic browser error, performance, session, and privacy-first Replay SDK for Ashkar.

```ts
import { init } from "@ashkarhq/browser";

const ashkar = init({
  dsn: "https://ashkar.example/api/v1/events",
  projectKey: "your-public-project-key",
  environment: "production",
  release: "web@1.0.0",
});
```

Telemetry failures never throw into the host application. Session Replay is opt-in and masks visible text and inputs by default.

## Browser and network context

The browser SDK adds browser/OS versions, viewport and screen characteristics, locale, timezone,
page/route metadata, connection hints, device capability hints, and SDK identity to error,
performance, session, and Replay signals. Availability varies by browser and privacy policy.

The SDK does **not** discover or trust a public IP address. Ashkar derives the client address from
the direct HTTP connection or an explicitly trusted reverse proxy, then optionally enriches it
from Tarkav network intelligence. A project owner can disable raw client-IP storage while retaining
the less-identifying Geo/ASN/ISP result; spoofed IP, location, ASN, and ISP values in an SDK payload
are discarded by ingestion.
