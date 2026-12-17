package ir.ashkarhq.sdk

import java.nio.file.Path
import java.nio.file.Paths
import java.time.Instant
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread
import kotlin.time.Duration
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

public data class AshkarConfig(
    val projectKey: String,
    val endpoint: String = "https://app.ashkarhq.ir",
    val environment: String? = null,
    val release: String? = null,
    val queueDirectory: Path = Paths.get(
        System.getProperty("java.io.tmpdir"),
        "ashkar",
        "events",
    ),
    val maxQueuedEvents: Int = 1_000,
    val maxQueueBytes: Long = 10L * 1_024 * 1_024,
    val transportTimeoutMillis: Long = 2_000,
    val transport: EventTransport? = null,
    val startWorker: Boolean = true,
)

public class AshkarClient(public val config: AshkarConfig) : AutoCloseable {
    private val queue: DurableQueue
    private val transport: EventTransport
    private val scopeLock = Any()
    private var user: JsonObject? = null
    private val tags = linkedMapOf<String, String>()
    private val contexts = linkedMapOf<String, JsonObject>()
    private val breadcrumbs = ArrayDeque<JsonObject>()
    private val closed = AtomicBoolean(false)
    private val workerLock = Object()
    private val worker: Thread?

    init {
        require(config.projectKey.isNotBlank()) { "projectKey is required" }
        queue = DurableQueue(config.queueDirectory, config.maxQueuedEvents, config.maxQueueBytes)
        transport = config.transport ?: OkHttpEventTransport(
            config.endpoint,
            config.projectKey,
            config.transportTimeoutMillis.coerceIn(100, 30_000),
        )
        worker = if (config.startWorker) {
            thread(name = "ashkar-worker", isDaemon = true) { workerLoop() }
        } else {
            null
        }
    }

    public fun setUser(value: Map<String, Any?>?) = synchronized(scopeLock) {
        user = value?.let { Scrubber.map(it, allowPii = false) }
    }

    public fun setTag(key: String, value: String) = synchronized(scopeLock) {
        tags[Scrubber.text(key, 128)] = Scrubber.text(value, 512)
    }

    public fun setContext(key: String, value: Map<String, Any?>) = synchronized(scopeLock) {
        contexts[Scrubber.text(key, 128)] = Scrubber.map(value, allowPii = true)
    }

    public fun addBreadcrumb(
        message: String,
        category: String = "custom",
        data: Map<String, Any?> = emptyMap(),
    ) = synchronized(scopeLock) {
        breadcrumbs.addLast(
            buildJsonObject {
                put("id", UUID.randomUUID().toString())
                put("timestamp", now())
                put("type", "default")
                put("category", Scrubber.text(category, 128))
                put("message", Scrubber.text(message))
                put("level", "info")
                put("data", Scrubber.map(data, allowPii = true))
            },
        )
        while (breadcrumbs.size > 100) breadcrumbs.removeFirst()
    }

    public fun captureException(
        throwable: Throwable,
        mechanism: String = "generic",
        handled: Boolean = true,
    ): String = capture(
        message = throwable.message ?: throwable.javaClass.name,
        exception = buildException(throwable, mechanism, handled),
    )

    public fun captureMessage(message: String, level: String = "error"): String = capture(
        message = message,
        exception = null,
        level = level,
    )

    public fun flush(timeout: Duration): Boolean {
        val deadline = System.nanoTime() + timeout.inWholeNanoseconds.coerceAtLeast(0)
        while (queue.size() > 0 && System.nanoTime() <= deadline) {
            if (!drainOnce()) Thread.sleep(5)
        }
        return queue.size() == 0
    }

    public fun retryPendingNow() {
        queue.retryNow()
        wakeWorker()
    }

    override fun close() {
        if (closed.compareAndSet(false, true)) {
            wakeWorker()
            worker?.join(200)
        }
    }

    private fun capture(message: String, exception: JsonObject?, level: String = "error"): String {
        val eventId = UUID.randomUUID().toString()
        runCatching {
            val snapshot = synchronized(scopeLock) {
                ScopeSnapshot(
                    user,
                    tags.toMap(),
                    contexts.toMap(),
                    breadcrumbs.toList(),
                )
            }
            val payload = buildJsonObject {
                put("schemaVersion", 1)
                put("eventId", eventId)
                put("timestamp", now())
                put("level", level)
                put("platform", "kotlin")
                putNullable("environment", config.environment)
                putNullable("release", config.release)
                put("fingerprint", JsonNull)
                put("message", Scrubber.text(message))
                put("exception", exception ?: JsonNull)
                put("tags", JsonObject(snapshot.tags.mapValues { JsonPrimitive(it.value) }))
                val runtimeContexts = snapshot.contexts.toMutableMap()
                runtimeContexts.putIfAbsent(
                    "runtime",
                    buildJsonObject {
                        put("name", "JVM")
                        put("version", System.getProperty("java.version"))
                        put("language", "Kotlin")
                    },
                )
                runtimeContexts.putIfAbsent(
                    "os",
                    buildJsonObject {
                        put("name", System.getProperty("os.name"))
                        put("version", System.getProperty("os.version"))
                        put("architecture", System.getProperty("os.arch"))
                    },
                )
                put("contexts", JsonObject(runtimeContexts))
                put("breadcrumbs", JsonArray(snapshot.breadcrumbs))
                put("session", JsonNull)
                put("trace", JsonNull)
                put("featureFlags", JsonObject(emptyMap()))
                put("user", snapshot.user ?: JsonNull)
                put("request", JsonNull)
            }.toString()
            queue.enqueue(eventId, payload)
            wakeWorker()
        }
        return eventId
    }

    private fun buildException(
        throwable: Throwable,
        mechanism: String,
        handled: Boolean,
    ): JsonObject = buildJsonObject {
        put("kind", throwable.javaClass.name)
        put("value", Scrubber.text(throwable.message ?: throwable.javaClass.name))
        put("module", throwable.javaClass.`package`?.name ?: "")
        put("threadId", Thread.currentThread().id.toString())
        put("mechanism", Scrubber.text(mechanism, 128))
        put("handled", handled)
        put(
            "stacktrace",
            buildJsonObject {
                put(
                    "frames",
                    buildJsonArray {
                        throwable.stackTrace.reversed().takeLast(128).forEach { frame ->
                            add(
                                buildJsonObject {
                                    put("filename", frame.fileName ?: "")
                                    put("function", "${frame.className}.${frame.methodName}")
                                    put("lineno", frame.lineNumber.coerceAtLeast(0))
                                    put("colno", JsonNull)
                                    put("source", JsonNull)
                                    put("symbolicated", false)
                                    put("sourceMapId", JsonNull)
                                    put("generatedFilename", JsonNull)
                                    put("generatedFunction", JsonNull)
                                    put("generatedLineno", JsonNull)
                                    put("generatedColno", JsonNull)
                                    put("module", frame.className.substringBeforeLast('.', ""))
                                    put("package", frame.className.substringBeforeLast('.', ""))
                                    put("inApp", isApplicationFrame(frame.className))
                                    put("native", frame.isNativeMethod)
                                    put("vars", JsonObject(emptyMap()))
                                },
                            )
                        }
                    },
                )
            },
        )
    }

    private fun drainOnce(): Boolean {
        val item = queue.nextReady() ?: return false
        return try {
            transport.send(item.payload)
            queue.acknowledge(item.eventId)
            true
        } catch (error: TransportException) {
            if (error.retryable) {
                queue.retry(item.eventId, retryDelay(item.attempts))
            } else {
                queue.acknowledge(item.eventId)
            }
            false
        } catch (_: Exception) {
            queue.retry(item.eventId, retryDelay(item.attempts))
            false
        }
    }

    private fun workerLoop() {
        while (!closed.get()) {
            if (!drainOnce()) synchronized(workerLock) { workerLock.wait(500) }
        }
    }

    private fun wakeWorker() = synchronized(workerLock) { workerLock.notifyAll() }

    private fun retryDelay(attempts: Int): Long = (1_000L shl attempts.coerceIn(0, 6)).coerceAtMost(60_000)
    private fun now(): Long = Instant.now().toEpochMilli()
    private fun isApplicationFrame(className: String): Boolean = !className.startsWith("java.") &&
        !className.startsWith("kotlin.") &&
        !className.startsWith("kotlinx.") &&
        !className.startsWith("ir.ashkarhq.sdk.AshkarClient")

    private data class ScopeSnapshot(
        val user: JsonObject?,
        val tags: Map<String, String>,
        val contexts: Map<String, JsonObject>,
        val breadcrumbs: List<JsonObject>,
    )
}

private fun kotlinx.serialization.json.JsonObjectBuilder.putNullable(key: String, value: String?) {
    put(key, value?.let(::JsonPrimitive) ?: JsonNull)
}
