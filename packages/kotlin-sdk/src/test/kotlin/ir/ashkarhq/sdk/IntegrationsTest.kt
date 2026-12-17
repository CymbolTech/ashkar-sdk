package ir.ashkarhq.sdk

import java.nio.file.Files
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineExceptionHandler
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class IntegrationsTest {
    @Test
    fun `uncaught handler captures then chains to the previous handler`() {
        val transport = RecordingTransport()
        val client = testClient(transport)
        val chained = AtomicBoolean(false)
        val previous = Thread.UncaughtExceptionHandler { _, _ -> chained.set(true) }
        val handler = AshkarUncaughtExceptionHandler(client, previous, flushTimeoutMillis = 50)

        handler.uncaughtException(Thread.currentThread(), IllegalStateException("uncaught"))

        assertTrue(client.flush(1.seconds))
        assertTrue(chained.get())
        assertTrue(transport.payloads.single().contains("android.uncaught"))
        client.close()
    }

    @Test
    fun `coroutine handler captures an unhandled coroutine failure`() {
        val transport = RecordingTransport()
        val client = testClient(transport)
        val handler: CoroutineExceptionHandler = client.coroutineExceptionHandler()

        handler.handleException(EmptyCoroutineContext, IllegalArgumentException("coroutine"))

        assertTrue(client.flush(1.seconds))
        assertTrue(transport.payloads.single().contains("kotlin.coroutine"))
        client.close()
    }

    @Test
    fun `OkHttp interceptor records a response breadcrumb without secrets`() {
        val transport = RecordingTransport()
        val client = testClient(transport)
        val http = OkHttpClient.Builder()
            .addInterceptor(AshkarOkHttpInterceptor(client))
            .addInterceptor { chain ->
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(503)
                    .message("unavailable")
                    .body("".toResponseBody())
                    .build()
            }
            .build()

        http.newCall(
            Request.Builder().url("https://api.example.com/orders?token=secret").build(),
        ).execute().close()
        client.captureMessage("after request")

        assertTrue(client.flush(1.seconds))
        assertTrue(transport.payloads.single().contains("http.client"))
        assertTrue(transport.payloads.single().contains("503"))
        assertEquals(false, transport.payloads.single().contains("token=secret"))
        client.close()
    }

    private fun testClient(transport: RecordingTransport): AshkarClient = AshkarClient(
        AshkarConfig(
            projectKey = "ashkar_public_test",
            queueDirectory = Files.createTempDirectory("ashkar-kotlin-integrations"),
            transport = transport,
            startWorker = false,
        ),
    )
}
