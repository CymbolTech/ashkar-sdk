# @ashkarhq/node

Server-side Ashkar SDK for Node.js. Use a secret Server key from an environment variable; never
ship it to browser code. The SDK captures errors and transactions asynchronously, scrubs sensitive
data, and retries delivery through a bounded queue.

```ts
import { init } from "@ashkarhq/node";

export const ashkar = init({
  projectKey: process.env.ASHKAR_SERVER_KEY!,
  endpoint: "https://app.ashkarhq.ir",
  environment: process.env.NODE_ENV,
});
```
