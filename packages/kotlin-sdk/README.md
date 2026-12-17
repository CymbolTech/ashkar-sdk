# Ashkar Kotlin / Android SDK

```kotlin
val ashkar = AshkarClient(
    AshkarConfig(
        projectKey = BuildConfig.ASHKAR_PROJECT_KEY,
        endpoint = "https://app.ashkarhq.ir",
        environment = "production",
        release = "android@1.0.0",
    ),
)

ashkar.addAndroidContext(applicationContext)
ashkar.installUncaughtExceptionHandler()
```

Add `AshkarOkHttpInterceptor(ashkar)` to record sanitized network breadcrumbs, and add
`ashkar.coroutineExceptionHandler()` to a root coroutine scope when you want uncaught coroutine
failures captured. The Android SDK uses a public mobile project key. It never discovers or submits
the user's IP; Ashkar resolves the connection address at ingestion and enriches it through Tarkav.

The bounded file queue survives process restarts. Sensitive headers, query strings, and common
secret fields are filtered before transport.
