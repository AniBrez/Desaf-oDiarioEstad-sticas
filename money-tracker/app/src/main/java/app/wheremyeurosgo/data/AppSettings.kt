package app.wheremyeurosgo.data

import android.content.Context
import app.wheremyeurosgo.capture.NotificationSource

/** Small preferences: which apps' payment notifications are recorded, budget notes, update checks. */
class AppSettings(context: Context) {
    private val prefs = context.getSharedPreferences("settings", Context.MODE_PRIVATE)

    fun isEnabled(source: NotificationSource): Boolean = prefs.getBoolean("capture_${source.name}", true)

    fun setEnabled(source: NotificationSource, enabled: Boolean) {
        prefs.edit().putBoolean("capture_${source.name}", enabled).apply()
    }

    /** After a payment is recorded, say what's left of its budget (needs Android's notification permission too). */
    var budgetNotes: Boolean
        get() = prefs.getBoolean("budget_notes", true)
        set(value) = prefs.edit().putBoolean("budget_notes", value).apply()

    /** Look for a new version of the app now and then (at most once a day, when the app is opened). */
    var checkForUpdates: Boolean
        get() = prefs.getBoolean("check_updates", true)
        set(value) = prefs.edit().putBoolean("check_updates", value).apply()

    var lastUpdateCheck: Long
        get() = prefs.getLong("last_update_check", 0)
        set(value) = prefs.edit().putLong("last_update_check", value).apply()
}
