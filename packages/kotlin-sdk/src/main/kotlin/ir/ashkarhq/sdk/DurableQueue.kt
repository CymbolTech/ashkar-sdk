package ir.ashkarhq.sdk

import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.time.Instant
import java.util.Base64
import java.util.Comparator
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

internal data class QueueItem(
    val eventId: String,
    val payload: String,
    val attempts: Int,
    val availableAt: Long,
    val createdAt: Long,
)

internal class DurableQueue(
    private val directory: Path,
    private val maxEvents: Int = 1_000,
    private val maxBytes: Long = 10L * 1_024 * 1_024,
) {
    private val lock = Any()

    init {
        Files.createDirectories(directory)
    }

    fun enqueue(eventId: String, payload: String) = synchronized(lock) {
        if (!Files.exists(path(eventId))) {
            write(QueueItem(eventId, payload, 0, now(), now()))
        }
        enforceBounds()
    }

    fun nextReady(): QueueItem? = synchronized(lock) {
        items().firstOrNull { it.availableAt <= now() }
    }

    fun acknowledge(eventId: String) = synchronized(lock) {
        Files.deleteIfExists(path(eventId))
    }

    fun retry(eventId: String, delayMillis: Long) = synchronized(lock) {
        val current = read(path(eventId)) ?: return@synchronized
        write(
            current.copy(
                attempts = current.attempts + 1,
                availableAt = now() + delayMillis.coerceAtLeast(0),
            ),
        )
    }

    fun retryNow() = synchronized(lock) {
        items().forEach { write(it.copy(availableAt = 0)) }
    }

    fun size(): Int = synchronized(lock) { items().size }

    private fun items(): List<QueueItem> = Files.list(directory).use { paths ->
        paths.filter { it.fileName.toString().endsWith(".json") }
            .map { read(it) }
            .filter { it != null }
            .map { it!! }
            .sorted(Comparator.comparingLong<QueueItem> { it.createdAt }.thenComparing { it.eventId })
            .toList()
    }

    private fun enforceBounds() {
        while (true) {
            val current = items()
            val bytes = current.sumOf { it.payload.toByteArray(StandardCharsets.UTF_8).size.toLong() }
            if (current.size <= maxEvents.coerceAtLeast(1) && bytes <= maxBytes.coerceAtLeast(1_024)) {
                return
            }
            current.firstOrNull()?.let { Files.deleteIfExists(path(it.eventId)) } ?: return
        }
    }

    private fun read(path: Path): QueueItem? = runCatching {
        val value = Json.parseToJsonElement(Files.readString(path)).jsonObject
        QueueItem(
            eventId = value.getValue("eventId").jsonPrimitive.content,
            payload = String(
                Base64.getDecoder().decode(value.getValue("payload").jsonPrimitive.content),
                StandardCharsets.UTF_8,
            ),
            attempts = value.getValue("attempts").jsonPrimitive.content.toInt(),
            availableAt = value.getValue("availableAt").jsonPrimitive.content.toLong(),
            createdAt = value.getValue("createdAt").jsonPrimitive.content.toLong(),
        )
    }.getOrNull()

    private fun write(item: QueueItem) {
        val value = buildJsonObject {
            put("eventId", item.eventId)
            put("payload", Base64.getEncoder().encodeToString(item.payload.toByteArray(StandardCharsets.UTF_8)))
            put("attempts", item.attempts)
            put("availableAt", item.availableAt)
            put("createdAt", item.createdAt)
        }.toString()
        val destination = path(item.eventId)
        val temporary = destination.resolveSibling("${destination.fileName}.tmp")
        Files.writeString(temporary, value, StandardCharsets.UTF_8)
        Files.move(
            temporary,
            destination,
            StandardCopyOption.REPLACE_EXISTING,
            StandardCopyOption.ATOMIC_MOVE,
        )
    }

    private fun path(eventId: String): Path = directory.resolve("$eventId.json")
    private fun now(): Long = Instant.now().toEpochMilli()
}
