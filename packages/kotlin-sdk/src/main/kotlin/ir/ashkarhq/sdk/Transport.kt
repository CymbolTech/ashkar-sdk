package ir.ashkarhq.sdk

import java.io.IOException
import java.util.concurrent.TimeUnit
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

public fun interface EventTransport {
    @Throws(Exception::class)
    public fun send(payload: String)
}

public class TransportException(
    message: String,
    public val retryable: Boolean,
    cause: Throwable? = null,
) : Exception(message, cause)

internal class OkHttpEventTransport(
    endpoint: String,
    private val projectKey: String,
    timeoutMillis: Long,
) : EventTransport {
    private val url = endpoint.trimEnd('/') + "/api/v1/events"
    private val client = OkHttpClient.Builder()
        .connectTimeout(timeoutMillis, TimeUnit.MILLISECONDS)
        .readTimeout(timeoutMillis, TimeUnit.MILLISECONDS)
        .writeTimeout(timeoutMillis, TimeUnit.MILLISECONDS)
        .build()

    override fun send(payload: String) {
        val request = Request.Builder()
            .url(url)
            .header("User-Agent", "ashkar-kotlin/0.1.0")
            .header("X-Ashkar-Project-Key", projectKey)
            .post(payload.toRequestBody("application/json".toMediaType()))
            .build()
        val response = try {
            client.newCall(request).execute()
        } catch (error: IOException) {
            throw TransportException("Ashkar transport failed", retryable = true, cause = error)
        }
        response.use {
            if (!it.isSuccessful) {
                throw TransportException(
                    "Ashkar returned HTTP ${it.code}",
                    retryable = it.code == 429 || it.code >= 500,
                )
            }
        }
    }
}
