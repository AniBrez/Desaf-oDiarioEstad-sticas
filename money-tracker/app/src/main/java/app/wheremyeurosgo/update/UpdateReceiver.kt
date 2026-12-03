package app.wheremyeurosgo.update

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import androidx.core.content.IntentCompat
import app.wheremyeurosgo.WhereMyEurosGoApp
import app.wheremyeurosgo.notify.Notifier

/** Hears back from Android's installer: it needs your confirmation, or it's done. Not exported. */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION_INSTALL_STATUS) return
        val updater = (context.applicationContext as WhereMyEurosGoApp).container.updater
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            // Android's "Do you want to update this app?" screen.
            val confirm = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java)
            val opened = confirm != null && runCatching { context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.isSuccess
            if (!opened) updater.onConfirmFailed()
        } else {
            updater.onInstallResult(status, intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE))
        }
    }

    companion object {
        const val ACTION_INSTALL_STATUS = "app.wheremyeurosgo.INSTALL_STATUS"
    }
}

/** After an update, Android stops the app; a notification says it's done and opens it again. */
class UpdatedReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        // A protected broadcast: only Android sends it, and only to the app that was updated.
        if (intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) Notifier.showUpdated(context)
    }
}
