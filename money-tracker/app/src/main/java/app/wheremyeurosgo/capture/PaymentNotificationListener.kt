package app.wheremyeurosgo.capture

import android.app.Notification
import android.content.ComponentName
import android.content.Context
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import androidx.core.app.NotificationManagerCompat
import app.wheremyeurosgo.WhereMyEurosGoApp
import app.wheremyeurosgo.data.CaptureOutcome
import app.wheremyeurosgo.notify.Notifier
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Android hands every notification on the phone to a listener the user has allowed. This one looks
 * only at the package name, and drops anything that isn't Google Wallet or ABN AMRO (and those you
 * switched off) before reading a word of it. Nothing it reads leaves the phone.
 */
class PaymentNotificationListener : NotificationListenerService() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val source = NotificationSource.forPackage(sbn.packageName) ?: return
        val app = applicationContext as WhereMyEurosGoApp
        val repo = app.container.repository
        if (!repo.settings.isEnabled(source)) return
        val n = sbn.notification ?: return
        if (n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return
        val extras = n.extras ?: return
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty()
        val text = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString().orEmpty()
        if (title.isBlank() && text.isBlank()) return
        scope.launch {
            val result = repo.onPaymentNotification(source, sbn.postTime, title, text)
            if (result.outcome == CaptureOutcome.RECORDED && repo.settings.budgetNotes) {
                result.transactionId?.let { repo.budgetNote(it) }?.let { Notifier.showBudget(app, it) }
            }
        }
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    companion object {
        fun isAllowed(context: Context): Boolean =
            NotificationManagerCompat.getEnabledListenerPackages(context).contains(context.packageName)

        fun component(context: Context) = ComponentName(context, PaymentNotificationListener::class.java)
    }
}
