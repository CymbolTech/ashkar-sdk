package ir.ashkarhq.sdk

import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.CoroutineExceptionHandler
import okhttp3.Interceptor
import okhttp3.Response

public class AshkarUncaughtExceptionHandler(
    private val client: AshkarClient,
    private val previous: Thread.UncaughtExceptionHandler?,
    private val flushTimeoutMillis: Long = 200,
) : Thread.UncaughtExceptionHandler {
    override fun uncaughtException(thread: Thread, throwable: Throwable) {
        try {
            client.setContext("thread", mapOf("id" to thread.id, "name" to thread.name))
            client.captureException(throwable, mechanism = "android.uncaught", handled = false)
            client.flush(flushTimeoutMillis.coerceIn(0, 2_000).milliseconds)
        } finally {
            previous?.uncaughtException(thread, throwable)
        }
    }
}

public fun AshkarClient.installUncaughtExceptionHandler(
    flushTimeoutMillis: Long = 200,
): AshkarUncaughtExceptionHandler {
    val handler = AshkarUncaughtExceptionHandler(
        this,
        Thread.getDefaultUncaughtExceptionHandler(),
        flushTimeoutMillis,
    )
    Thread.setDefaultUncaughtExceptionHandler(handler)
    return handler
}

public fun AshkarClient.coroutineExceptionHandler(): CoroutineExceptionHandler =
    CoroutineExceptionHandler { _, throwable ->
        captureException(throwable, mechanism = "kotlin.coroutine", handled = false)
    }

public class AshkarOkHttpInterceptor(
    private val client: AshkarClient,
) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val started = System.nanoTime()
        return try {
            val response = chain.proceed(request)
            client.addBreadcrumb(
                message = "${request.method} ${Scrubber.url(request.url.toString())} → ${response.code}",
                category = "http.client",
                data = mapOf(
                    "method" to request.method,
                    "url" to Scrubber.url(request.url.toString()),
                    "statusCode" to response.code,
                    "durationMs" to (System.nanoTime() - started) / 1_000_000,
                ),
            )
            response
        } catch (error: Exception) {
            client.addBreadcrumb(
                message = "${request.method} ${Scrubber.url(request.url.toString())} failed",
                category = "http.client",
                data = mapOf(
                    "method" to request.method,
                    "url" to Scrubber.url(request.url.toString()),
                    "error" to error.javaClass.name,
                ),
            )
            throw error
        }
    }
}
