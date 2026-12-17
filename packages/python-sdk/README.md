# Ashkar Python SDK

Capture Python exceptions without putting telemetry delivery on your request path.

```python
from ashkar import Ashkar
from ashkar.integrations import FastAPIMiddleware

ashkar = Ashkar(
    project_key="YOUR_SERVER_KEY",
    endpoint="https://app.ashkarhq.ir",
    environment="production",
    release="api@1.0.0",
)
app.add_middleware(FastAPIMiddleware, client=ashkar, trusted_proxies=["10.0.0.0/8"])
```

Use a **Server key** for Python. Never put that key in browser or mobile code. `trusted_proxies`
must contain only reverse proxies that overwrite `X-Forwarded-For`; without it, Ashkar records the
direct request peer. Events are kept in a bounded SQLite queue and retried outside request handling.

Framework-independent capture:

```python
try:
    charge_order()
except Exception as error:
    ashkar.capture_exception(error, mechanism="checkout", handled=True)
```
