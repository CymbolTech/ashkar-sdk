package ir.ashkarhq.sdk

import java.nio.file.Files
import java.nio.file.Path
import kotlin.time.Duration.Companion.seconds
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AshkarClientTest {
    @Test
    fun `capture produces the shared Kotlin error envelope and scrubs secrets`() {
        val transport = RecordingTransport()
        val client = AshkarClient(
            AshkarConfig(
                projectKey = "ashkar_public_test",
                endpoint = "https://app.ashkarhq.ir",
                environment = "production",
                release = "android@1.0.0",
                queueDirectory = Files.createTempDirectory("ashkar-kotlin-test"),
                transport = transport,
                startWorker = false,
            ),
        )
        client.setUser(mapOf("id" to "customer-42", "email" to "hidden@example.com"))
        client.setTag("region", "ir-thr")
        client.addBreadcrumb("token secret-value", "navigation")

        val eventId = client.captureException(
            IllegalStateException("payment token secret-card-token failed"),
            mechanism = "android.uncaught",
            handled = false,
        )

        assertTrue(eventId.isNotBlank())
        assertTrue(client.flush(1.seconds))
        val payload = Json.parseToJsonElement(transport.payloads.single()).jsonObject
        assertEquals("kotlin", payload["platform"]?.jsonPrimitive?.content)
        val exception = payload["exception"]!!.jsonObject
        assertEquals("java.lang.IllegalStateException", exception["kind"]?.jsonPrimitive?.content)
        assertEquals("android.uncaught", exception["mechanism"]?.jsonPrimitive?.content)
        assertFalse(exception["handled"]!!.jsonPrimitive.content.toBoolean())
        assertTrue(exception["stacktrace"]!!.jsonObject["frames"]!!.jsonArray.isNotEmpty())
        assertFalse(transport.payloads.single().contains("secret-card-token"))
        assertFalse(transport.payloads.single().contains("hidden@example.com"))
        val fixture = Json.parseToJsonElement(
            Files.readString(
                Path.of("..", "sdk-conformance", "fixtures", "error-event-v1.json"),
            ),
        ).jsonObject
        assertEquals(fixture.keys, payload.keys)
        assertEquals(fixture["exception"]!!.jsonObject.keys, exception.keys)
        assertEquals(
            fixture["exception"]!!.jsonObject["stacktrace"]!!.jsonObject["frames"]!!
                .jsonArray.first().jsonObject.keys,
            exception["stacktrace"]!!.jsonObject["frames"]!!.jsonArray.first().jsonObject.keys,
        )
        client.close()
    }

    @Test
    fun `durable queue survives reopen and evicts the oldest event`() {
        val directory = Files.createTempDirectory("ashkar-kotlin-queue")
        val first = DurableQueue(directory, maxEvents = 2, maxBytes = 10_000)
        first.enqueue("first", "{\"message\":\"first\"}")
        Thread.sleep(2)
        first.enqueue("second", "{\"message\":\"second\"}")
        Thread.sleep(2)
        first.enqueue("third", "{\"message\":\"third\"}")

        val reopened = DurableQueue(directory, maxEvents = 2, maxBytes = 10_000)
        assertEquals(2, reopened.size())
        assertEquals("second", reopened.nextReady()?.eventId)
    }

    @Test
    fun `scrubber bounds nested maps inside collections`() {
        val root = linkedMapOf<String, Any?>()
        var cursor = root
        repeat(9) {
            val next = linkedMapOf<String, Any?>()
            cursor["child"] = listOf(next)
            cursor = next
        }
        cursor["token"] = "secret-value"

        val serialized = Scrubber.map(root, allowPii = true).toString()

        assertTrue(serialized.contains("[Truncated]"))
        assertFalse(serialized.contains("secret-value"))
    }
}

internal class RecordingTransport : EventTransport {
    val payloads = mutableListOf<String>()

    override fun send(payload: String) {
        payloads += payload
    }
}
