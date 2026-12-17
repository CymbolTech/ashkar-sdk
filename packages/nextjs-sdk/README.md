# @ashkarhq/nextjs

Next.js client and server integration. Install one package, but import the runtime-specific entry:

```ts
// instrumentation-client.ts — public key only
import { initNextClient } from "@ashkarhq/nextjs/client";
export const ashkar = initNextClient({
  dsn: "/api/v1/events",
  projectKey: process.env.NEXT_PUBLIC_ASHKAR_KEY!,
});
```

```ts
// app/api/orders/route.ts — server key only
import { initNextServer, withAshkarRoute } from "@ashkarhq/nextjs/server";
const ashkar = initNextServer({ projectKey: process.env.ASHKAR_SERVER_KEY! });
export const POST = withAshkarRoute(ashkar, async () => Response.json({ ok: true }), {
  route: "/api/orders",
});
```
