# @ashkarhq/express

Express middleware for `@ashkarhq/node`.

```ts
import { init } from "@ashkarhq/node";
import { ashkarError, ashkarRequest } from "@ashkarhq/express";

const client = init({ projectKey: process.env.ASHKAR_SERVER_KEY! });
app.use(ashkarRequest(client));
app.use(ashkarError(client));
```
