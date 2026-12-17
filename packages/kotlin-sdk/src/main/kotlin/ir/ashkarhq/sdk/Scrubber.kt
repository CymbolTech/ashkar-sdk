package ir.ashkarhq.sdk

import java.net.URI
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

internal object Scrubber {
    private val secretPattern = Regex(
        "(?i)\\b(password|passwd|secret|token|api[_-]?key)\\b(\\s*[:=]?\\s*)[^\\s,;]+",
    )
    private val sensitiveKeys = setOf(
        "authorization", "cookie", "set-cookie", "password", "passwd", "secret", "token",
        "api-key", "api_key", "apikey", "credit-card", "credit_card", "national-code",
        "national_code",
    )
    private val safeHeaders = setOf(
        "accept", "accept-language", "content-type", "host", "referer", "user-agent",
        "x-request-id",
    )

    fun text(value: String, limit: Int = 4_096): String = secretPattern.replace(value) {
        "${it.groupValues[1]}${it.groupValues[2]}[Filtered]"
    }.take(limit)

    fun map(value: Map<String, Any?>, allowPii: Boolean = false): JsonObject =
        mapAtDepth(value, allowPii, depth = 0)

    private fun mapAtDepth(
        value: Map<String, Any?>,
        allowPii: Boolean,
        depth: Int,
    ): JsonObject = JsonObject(
        value.entries.take(100).mapNotNull { (key, item) ->
            val normalized = key.lowercase()
            if (normalized in sensitiveKeys || (!allowPii && normalized == "email")) {
                null
            } else {
                key.take(128) to element(item, allowPii, depth + 1)
            }
        }.toMap(),
    )

    fun headers(value: Map<String, List<String>>): JsonObject = JsonObject(
        value.mapNotNull { (key, values) ->
            key.lowercase().takeIf { it in safeHeaders }?.let { safe ->
                safe to JsonPrimitive(text(values.joinToString(","), 1_024))
            }
        }.toMap(),
    )

    fun url(value: String): String = runCatching {
        val parsed = URI(value)
        URI(parsed.scheme, parsed.authority, parsed.path, null, null).toString()
    }.getOrDefault("")

    private fun element(value: Any?, allowPii: Boolean, depth: Int): JsonElement {
        if (depth > 6) return JsonPrimitive("[Truncated]")
        return when (value) {
            null -> JsonNull
            is String -> JsonPrimitive(text(value))
            is Boolean -> JsonPrimitive(value)
            is Number -> JsonPrimitive(value)
            is Map<*, *> -> mapAtDepth(
                value.entries.associate { it.key.toString() to it.value },
                allowPii,
                depth,
            )
            is Iterable<*> -> JsonArray(value.take(100).map { element(it, allowPii, depth + 1) })
            else -> JsonPrimitive(text(value.toString()))
        }
    }
}
