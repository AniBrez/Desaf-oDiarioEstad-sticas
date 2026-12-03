package app.wheremyeurosgo.notify

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import app.wheremyeurosgo.BuildConfig
import app.wheremyeurosgo.MainActivity
import app.wheremyeurosgo.R
import app.wheremyeurosgo.data.BudgetNote
import app.wheremyeurosgo.domain.BudgetState
import app.wheremyeurosgo.domain.Budgets
import app.wheremyeurosgo.domain.Money

/** The app's own notifications: a note after each payment on what's left of its budget, and "updated". */
object Notifier {
    private const val BUDGET_CHANNEL = "budget"
    const val EXTRA_OPEN = "open"
    const val OPEN_BUDGETS = "budgets"

    /** Whether Android lets the app show notifications (on Android 13 and later only once you allow it). */
    fun allowed(context: Context): Boolean {
        val granted = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        return granted && NotificationManagerCompat.from(context).areNotificationsEnabled()
    }

    private fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val channel = NotificationChannel(BUDGET_CHANNEL, "Budget updates", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "After a payment is recorded: what's left of its budget this week"
        }
        context.getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }

    /** The two lines of a budget note, also used for the message after adding a cash purchase. */
    fun budgetLines(note: BudgetNote): Pair<String, String> {
        val s = note.status
        val title = "${note.category.name}: ${Budgets.headline(s)}"
        val text = buildString {
            append("After ${Money.format(note.transaction.amountCents)} at ${note.transaction.merchant}. ")
            append("${Money.formatWhole(s.spentThisMonthCents)} of ${Money.formatWhole(s.plan.monthlyCents)} spent in ${Budgets.monthName(s.month)}.")
            val next = s.nextPart
            if (s.plan.weekly && next != null && s.state != BudgetState.OVER) {
                append(" From the 1st to Sunday: ${Money.format(next.leftCents)}.")
            }
        }
        return title to text
    }

    fun showBudget(context: Context, note: BudgetNote) {
        if (!allowed(context)) return
        ensureChannel(context)
        val (title, text) = budgetLines(note)
        val open = PendingIntent.getActivity(
            context,
            0,
            Intent(context, MainActivity::class.java)
                .putExtra(EXTRA_OPEN, OPEN_BUDGETS)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val n = NotificationCompat.Builder(context, BUDGET_CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_budget)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setContentIntent(open)
            .setAutoCancel(true)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .build()
        try {
            // One note per category: a new payment replaces the last note for its budget.
            NotificationManagerCompat.from(context).notify(BUDGET_NOTE_BASE + note.category.id.toInt(), n)
        } catch (_: SecurityException) {
            // Permission taken away in the meantime.
        }
    }

    private const val BUDGET_NOTE_BASE = 10_000
    private const val UPDATES_CHANNEL = "updates"
    private const val UPDATED_ID = 1

    /** "Updated to 1.2.0": Android closes the app to update it, and this brings you back. */
    fun showUpdated(context: Context) {
        if (!allowed(context)) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(UPDATES_CHANNEL, "App updates", NotificationManager.IMPORTANCE_LOW).apply {
                description = "When a new version of the app has been installed"
            }
            context.getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
        val open = PendingIntent.getActivity(
            context,
            1,
            Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val n = NotificationCompat.Builder(context, UPDATES_CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_budget)
            .setContentTitle("My Euros is updated to version ${BuildConfig.VERSION_NAME}")
            .setContentText("Tap to open it.")
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()
        try {
            NotificationManagerCompat.from(context).notify(UPDATED_ID, n)
        } catch (_: SecurityException) {
        }
    }
}
