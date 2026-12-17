# Ashkar Go SDK

```go
client, err := ashkar.New(ashkar.Config{
    ProjectKey:  os.Getenv("ASHKAR_SERVER_KEY"),
    Endpoint:    "https://app.ashkarhq.ir",
    Environment: "production",
    Release:     "api@1.0.0",
    StartWorker: true,
})
if err != nil { log.Fatal(err) }
defer client.Close()

handler := ashkar.HTTPMiddleware(client, ashkar.HTTPMiddlewareOptions{
    TrustedProxies: []string{"10.0.0.0/8"},
})(mux)
```

Use a secret Server key. Configure `TrustedProxies` only for proxies that overwrite
`X-Forwarded-For`. The SDK spools events to disk, retries transient delivery failures, scrubs
sensitive request headers, and sends the original visitor IP to Ashkar for server-side Tarkav
enrichment.
