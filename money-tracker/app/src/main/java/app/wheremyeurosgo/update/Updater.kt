package app.wheremyeurosgo.update

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.pm.PackageInfoCompat
import app.wheremyeurosgo.BuildConfig
import app.wheremyeurosgo.data.AppSettings
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

sealed interface UpdateState {
    data object Idle : UpdateState
    data object Checking : UpdateState
    data class UpToDate(val checkedAt: Long) : UpdateState
    data class Available(val release: AppRelease) : UpdateState
    data class Downloading(val release: AppRelease, val progress: Float) : UpdateState
    /** Handed to Android's installer, which asks you to confirm. */
    data class Installing(val release: AppRelease) : UpdateState
    data class Failed(val message: String, val release: AppRelease?) : UpdateState
}

/**
 * Keeps the app up to date from the GitHub releases of its repository (see
 * .github/workflows/money-tracker-release.yml). This is the app's only use of the internet: it asks
 * GitHub for the list of releases and downloads the new APK, and sends nothing else. The download
 * is checked (size, SHA-256, package name, version and signing key) before Android's own installer
 * takes it, and Android shows its usual "update this app?" screen.
 */
class Updater(
    private val context: Context,
    private val settings: AppSettings,
    private val api: String = "https://api.github.com",
    private val installedCode: Int = BuildConfig.VERSION_CODE,
) {
    private val _state = MutableStateFlow<UpdateState>(UpdateState.Idle)
    val state: StateFlow<UpdateState> = _state
    private val lock = Mutex()

    val installedVersion: String get() = BuildConfig.VERSION_NAME

    /** Checks once a day at most, when automatic checks are on. */
    suspend fun checkIfDue(now: Long = System.currentTimeMillis()) {
        if (!settings.checkForUpdates) return
        if (now - settings.lastUpdateCheck < DAY_MS) return
        if (_state.value !is UpdateState.Idle && _state.value !is UpdateState.UpToDate) return
        check(quiet = true)
    }

    /** Asks GitHub for the newest release. With [quiet], a failure leaves no message (it's tried again tomorrow). */
    suspend fun check(quiet: Boolean = false) = lock.withLock {
        val before = _state.value
        if (before is UpdateState.Downloading || before is UpdateState.Installing) return@withLock
        _state.value = UpdateState.Checking
        _state.value = try {
            val json = withContext(Dispatchers.IO) { fetch("$api/repos/${BuildConfig.UPDATE_REPO}/releases?per_page=30") }
            settings.lastUpdateCheck = System.currentTimeMillis()
            val newest = ReleaseFeed.newest(ReleaseFeed.parse(json, BuildConfig.UPDATE_REPO, BuildConfig.UPDATE_TAG_PREFIX), installedCode)
            if (newest != null) UpdateState.Available(newest) else UpdateState.UpToDate(System.currentTimeMillis())
        } catch (e: Exception) {
            if (quiet) UpdateState.Idle else UpdateState.Failed(problem(e), null)
        }
    }

    /** Whether Android lets this app install updates; if not, the user allows it once in Settings. */
    fun canInstall(): Boolean = context.packageManager.canRequestPackageInstalls()

    /** Downloads [release], checks it, and hands it to Android's installer. */
    suspend fun install(release: AppRelease) = lock.withLock {
        _state.value = UpdateState.Downloading(release, 0f)
        try {
            val apk = withContext(Dispatchers.IO) { download(release) }
            withContext(Dispatchers.IO) { verify(apk, release) }
            _state.value = UpdateState.Installing(release)
            withContext(Dispatchers.IO) { startInstall(apk) }
        } catch (e: Exception) {
            _state.value = UpdateState.Failed(problem(e), release)
        }
    }

    /** From [UpdateReceiver]: Android's installer is done, or stopped. */
    internal fun onInstallResult(status: Int, message: String?) {
        val release = (_state.value as? UpdateState.Installing)?.release
        _state.value = when (status) {
            PackageInstaller.STATUS_SUCCESS -> UpdateState.UpToDate(System.currentTimeMillis())
            PackageInstaller.STATUS_FAILURE_ABORTED -> release?.let { UpdateState.Available(it) } ?: UpdateState.Idle
            PackageInstaller.STATUS_FAILURE_CONFLICT, PackageInstaller.STATUS_FAILURE_INCOMPATIBLE ->
                UpdateState.Failed("Android refused the update: it isn't signed with the same key as the app on this phone.", release)
            PackageInstaller.STATUS_FAILURE_STORAGE -> UpdateState.Failed("Not enough free space on the phone for the update.", release)
            else -> UpdateState.Failed("The update couldn't be installed${message?.let { " ($it)" } ?: ""}.", release)
        }
    }

    internal fun onConfirmFailed() {
        val release = (_state.value as? UpdateState.Installing)?.release
        _state.value = UpdateState.Failed("Android's install screen didn't open. Open the app and tap Update again.", release)
    }

    private fun connect(url: String, accept: String): HttpURLConnection {
        val c = URL(url).openConnection() as HttpURLConnection
        c.connectTimeout = 15_000
        c.readTimeout = 30_000
        c.instanceFollowRedirects = true
        // A plain client name: nothing about you or your phone.
        c.setRequestProperty("User-Agent", "WhereMyEurosGo-Android")
        c.setRequestProperty("Accept", accept)
        return c
    }

    private fun fetch(url: String): String {
        val c = connect(url, "application/vnd.github+json")
        c.setRequestProperty("X-GitHub-Api-Version", "2022-11-28")
        try {
            when (val code = c.responseCode) {
                200 -> return c.inputStream.bufferedReader().use { it.readText() }
                403, 429 -> throw IOException("GitHub is limiting requests right now; try again in an hour.")
                404 -> throw IOException("The releases page wasn't found ($code).")
                else -> throw IOException("GitHub answered $code.")
            }
        } finally {
            c.disconnect()
        }
    }

    private fun download(release: AppRelease): File {
        val dir = File(context.cacheDir, "updates").apply { mkdirs() }
        dir.listFiles()?.forEach { it.delete() } // an earlier, older download
        val file = File(dir, "where-my-euros-go-${release.version}.apk")
        val c = connect(release.apkUrl, "application/octet-stream")
        try {
            if (c.responseCode != 200) throw IOException("The download failed (${c.responseCode}).")
            val total = if (release.apkSize > 0) release.apkSize else c.contentLengthLong
            if (total > MAX_APK_BYTES) throw IOException("The download is larger than expected.")
            val digest = MessageDigest.getInstance("SHA-256")
            var done = 0L
            var shown = 0f
            c.inputStream.use { input ->
                file.outputStream().use { out ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                        digest.update(buf, 0, n)
                        done += n
                        if (done > MAX_APK_BYTES) throw IOException("The download is larger than expected.")
                        if (total > 0) {
                            val p = (done.toFloat() / total).coerceAtMost(1f)
                            if (p - shown >= 0.02f) {
                                shown = p
                                _state.value = UpdateState.Downloading(release, p)
                            }
                        }
                    }
                }
            }
            if (release.apkSize > 0 && done != release.apkSize) throw IOException("The download was incomplete.")
            val hex = digest.digest().joinToString("") { "%02x".format(it) }
            if (release.sha256 != null && hex != release.sha256) throw IOException("The download doesn't match the release's checksum.")
            return file
        } catch (e: Exception) {
            file.delete()
            throw e
        } finally {
            c.disconnect()
        }
    }

    /** The APK must be this app, a newer version, and signed with the same key. */
    private fun verify(apk: File, release: AppRelease) {
        val pm = context.packageManager
        @Suppress("DEPRECATION")
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
        val archive = pm.getPackageArchiveInfo(apk.path, flags) ?: throw IOException("The download isn't an Android app.")
        if (archive.packageName != context.packageName) throw IOException("The download is a different app.")
        if (PackageInfoCompat.getLongVersionCode(archive) <= installedCode) throw IOException("The download isn't newer than this version.")
        val installed = pm.getPackageInfo(context.packageName, flags)
        val theirs = signers(archive)
        val ours = signers(installed)
        // Older Android versions don't read an archive's signatures; then Android's installer checks them.
        if (theirs.isNotEmpty() && ours.isNotEmpty() && theirs != ours) {
            throw IOException("Version ${release.version} isn't signed with the same key as this app, so Android wouldn't install it over this one.")
        }
    }

    @Suppress("DEPRECATION")
    private fun signers(info: PackageInfo): Set<String> {
        val sigs = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.signingInfo?.apkContentsSigners else info.signatures
        return sigs.orEmpty().map { it.toCharsString() }.toSet()
    }

    private fun startInstall(apk: File) {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName)
            setSize(apk.length())
            // Once this app installed itself, later updates may need no extra tap (Android 12 and later).
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        }
        val id = installer.createSession(params)
        try {
            installer.openSession(id).use { session ->
                session.openWrite("base.apk", 0, apk.length()).use { out ->
                    apk.inputStream().use { it.copyTo(out) }
                    session.fsync(out)
                }
                val intent = Intent(context, UpdateReceiver::class.java).setAction(UpdateReceiver.ACTION_INSTALL_STATUS)
                // Mutable, so the installer can add its result; explicit, so only this app receives it.
                val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
                session.commit(PendingIntent.getBroadcast(context, id, intent, flags).intentSender)
            }
        } catch (e: Exception) {
            runCatching { installer.abandonSession(id) }
            throw e
        }
    }

    private fun problem(e: Exception): String = when (e) {
        is java.net.UnknownHostException, is java.net.ConnectException, is java.net.SocketTimeoutException ->
            "Couldn't reach GitHub. Check the internet connection and try again."
        is IOException -> e.message ?: "Something went wrong with the download."
        is org.json.JSONException -> "GitHub's answer couldn't be read."
        else -> "Something went wrong (${e.javaClass.simpleName})."
    }

    private companion object {
        const val DAY_MS = 24 * 60 * 60 * 1000L
        const val MAX_APK_BYTES = 100L * 1024 * 1024
    }
}
