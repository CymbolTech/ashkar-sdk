package ir.ashkarhq.sdk

/**
 * Adds Android app/device metadata without making the JVM artifact depend on the Android plugin.
 * Reflection is intentionally failure-isolated so the same artifact remains usable in server JVM apps.
 */
public fun AshkarClient.addAndroidContext(applicationContext: Any) {
    runCatching {
        val build = Class.forName("android.os.Build")
        val version = Class.forName("android.os.Build\$VERSION")
        setContext(
            "device",
            mapOf(
                "manufacturer" to build.getField("MANUFACTURER").get(null),
                "brand" to build.getField("BRAND").get(null),
                "model" to build.getField("MODEL").get(null),
                "device" to build.getField("DEVICE").get(null),
                "architecture" to System.getProperty("os.arch"),
            ),
        )
        setContext(
            "os",
            mapOf(
                "name" to "Android",
                "version" to version.getField("RELEASE").get(null),
                "apiLevel" to version.getField("SDK_INT").get(null),
            ),
        )
        val contextClass = applicationContext.javaClass
        val packageName = contextClass.getMethod("getPackageName").invoke(applicationContext) as String
        setContext("app", mapOf("identifier" to packageName))
    }
}
