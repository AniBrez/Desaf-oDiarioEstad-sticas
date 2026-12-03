package app.wheremyeurosgo.update

import org.json.JSONArray

/** A published version of the app: a GitHub release with an APK attached. */
data class AppRelease(
    val version: String,
    val code: Int,
    val notes: String,
    val apkUrl: String,
    val apkSize: Long,
    /** The SHA-256 GitHub records for the APK, in hex, when it gives one. */
    val sha256: String?,
    val pageUrl: String,
)

/** Reads the repository's list of releases and picks the newest version of this app in it. */
object ReleaseFeed {

    /** 1.2.3 → 10203, as in app/build.gradle.kts. Null for anything else. */
    fun versionCode(version: String): Int? {
        val p = version.trim().removePrefix("v").split('.')
        if (p.size != 3) return null
        val n = p.map { it.toIntOrNull()?.takeIf { v -> v in 0..99 } ?: return null }
        return n[0] * 10000 + n[1] * 100 + n[2]
    }

    /**
     * The releases in GitHub's JSON whose tag is [tagPrefix] plus a version, which are published
     * (not drafts or pre-releases) and carry an APK downloaded from this repository's releases.
     */
    fun parse(json: String, repo: String, tagPrefix: String): List<AppRelease> {
        val list = JSONArray(json)
        val downloads = "https://github.com/$repo/releases/download/".lowercase()
        return (0 until list.length()).mapNotNull { i ->
            val r = list.optJSONObject(i) ?: return@mapNotNull null
            if (r.optBoolean("draft") || r.optBoolean("prerelease")) return@mapNotNull null
            val tag = r.optString("tag_name")
            if (!tag.startsWith(tagPrefix)) return@mapNotNull null
            val version = tag.removePrefix(tagPrefix)
            val code = versionCode(version) ?: return@mapNotNull null
            val assets = r.optJSONArray("assets") ?: return@mapNotNull null
            val apk = (0 until assets.length()).mapNotNull { assets.optJSONObject(it) }.firstOrNull {
                it.optString("name").endsWith(".apk", ignoreCase = true) &&
                    it.optString("browser_download_url").lowercase().startsWith(downloads)
            } ?: return@mapNotNull null
            AppRelease(
                version = version,
                code = code,
                notes = r.optString("body").trim(),
                apkUrl = apk.getString("browser_download_url"),
                apkSize = apk.optLong("size", -1),
                sha256 = apk.optString("digest").takeIf { it.startsWith("sha256:") }?.removePrefix("sha256:")?.lowercase(),
                pageUrl = r.optString("html_url"),
            )
        }
    }

    /** The newest release above [installedCode], if any. */
    fun newest(releases: List<AppRelease>, installedCode: Int): AppRelease? =
        releases.filter { it.code > installedCode }.maxByOrNull { it.code }
}
