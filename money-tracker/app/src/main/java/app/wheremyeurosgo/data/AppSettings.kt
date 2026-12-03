package app.wheremyeurosgo.data

import android.content.Context
import app.wheremyeurosgo.capture.NotificationSource

/** Small preferences: which apps' payment notifications are recorded. */
class AppSettings(context: Context) {
    private val prefs = context.getSharedPreferences("settings", Context.MODE_PRIVATE)

    fun isEnabled(source: NotificationSource): Boolean = prefs.getBoolean("capture_${source.name}", true)

    fun setEnabled(source: NotificationSource, enabled: Boolean) {
        prefs.edit().putBoolean("capture_${source.name}", enabled).apply()
    }
}
