package app.wheremyeurosgo.update

import android.app.Application
import app.wheremyeurosgo.BuildConfig
import app.wheremyeurosgo.data.AppSettings
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File
import java.net.InetSocketAddress

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35])
class UpdaterTest {
    private val repo = BuildConfig.UPDATE_REPO
    private val prefix = BuildConfig.UPDATE_TAG_PREFIX

    private fun release(tag: String, apk: String? = "where-my-euros-go.apk", draft: Boolean = false, pre: Boolean = false, repoOfApk: String = repo, digest: String? = null) = """
        {"tag_name": "$tag", "draft": $draft, "prerelease": $pre, "html_url": "https://github.com/$repo/releases/tag/$tag",
         "body": "## What's new\n- Budgets\n- Several files at once",
         "assets": [${if (apk == null) "" else """{"name": "$apk", "size": 1234, ${if (digest != null) "\"digest\": \"$digest\"," else ""}
           "browser_download_url": "https://github.com/$repoOfApk/releases/download/$tag/$apk"}"""}]}
    """.trimIndent()

    private val feed = "[" + listOf(
        release("${prefix}1.4.0", draft = true),
        release("${prefix}1.3.0-beta", pre = true),
        release("${prefix}1.3.0", pre = true),
        release("v9.0.0"), // another project in the same repository
        release("${prefix}1.2.5", apk = null), // no APK attached
        release("${prefix}1.2.4", repoOfApk = "someone/else"), // an APK from somewhere else
        release("${prefix}1.2.0", digest = "sha256:ABCDEF0123"),
        release("${prefix}1.1.0"),
        release("${prefix}1.0.0"),
    ).joinToString(",") + "]"

    @Test fun `version codes match the build's`() {
        assertEquals(10100, ReleaseFeed.versionCode("1.1.0"))
        assertEquals(10203, ReleaseFeed.versionCode("v1.2.3"))
        assertEquals(BuildConfig.VERSION_CODE, ReleaseFeed.versionCode(BuildConfig.VERSION_NAME))
        assertNull(ReleaseFeed.versionCode("1.2"))
        assertNull(ReleaseFeed.versionCode("1.2.3-beta"))
        assertNull(ReleaseFeed.versionCode("1.100.0"))
    }

    @Test fun `only published releases of this app with an APK from this repository count`() {
        val releases = ReleaseFeed.parse(feed, repo, prefix)
        assertEquals(listOf("1.2.0", "1.1.0", "1.0.0"), releases.map { it.version })
        val newest = ReleaseFeed.newest(releases, installedCode = 10100)!!
        assertEquals("1.2.0", newest.version)
        assertEquals("abcdef0123", newest.sha256)
        assertEquals(1234L, newest.apkSize)
        assertTrue(newest.notes.contains("Budgets"))
        assertNull(ReleaseFeed.newest(releases, installedCode = 10200))
    }

    @Test fun `checking asks GitHub once a day, and finds the new version`() = runBlocking {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        var requests = 0
        var userAgent: String? = null
        server.createContext("/repos/$repo/releases") { ex ->
            requests++
            userAgent = ex.requestHeaders.getFirst("User-Agent")
            val body = feed.toByteArray()
            ex.sendResponseHeaders(200, body.size.toLong())
            ex.responseBody.use { it.write(body) }
        }
        server.start()
        try {
            val app = RuntimeEnvironment.getApplication()
            val settings = AppSettings(app)
            val updater = Updater(app, settings, api = "http://127.0.0.1:${server.address.port}", installedCode = 10100)
            updater.checkIfDue()
            val state = updater.state.value
            assertTrue(state.toString(), state is UpdateState.Available)
            assertEquals("1.2.0", (state as UpdateState.Available).release.version)
            assertEquals("WhereMyEurosGo-Android", userAgent)
            updater.checkIfDue() // not again within a day
            assertEquals(1, requests)

            val current = Updater(app, settings, api = "http://127.0.0.1:${server.address.port}", installedCode = 10200)
            current.check()
            assertTrue(current.state.value is UpdateState.UpToDate)
            settings.checkForUpdates = false
            settings.lastUpdateCheck = 0
            current.checkIfDue() // switched off
            assertEquals(2, requests)
        } finally {
            server.stop(0)
        }
    }

    @Test fun `release notes read as plain text`() {
        val notes = File("../CHANGELOG.md").readText().substringAfter("## 1.1.0").substringAfter("\n").substringBefore("\n## ") // as the release workflow cuts it
        val lines = app.wheremyeurosgo.ui.screens.noteLines(notes)
        assertEquals(3, lines.count { it.startsWith("• ") })
        assertTrue(lines.first(), lines.first().startsWith("• Budgets. Give a category a monthly amount. For things you buy every week, such as groceries or eating"))
        assertTrue(lines.none { it.contains("**") })
    }

    @Test fun `no connection is a plain message`() = runBlocking {
        val app = RuntimeEnvironment.getApplication()
        val updater = Updater(app, AppSettings(app), api = "http://127.0.0.1:9", installedCode = 10100)
        updater.check()
        val state = updater.state.value
        assertTrue(state.toString(), state is UpdateState.Failed)
        assertTrue((state as UpdateState.Failed).message.startsWith("Couldn't reach GitHub"))
    }
}
