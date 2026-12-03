package app.wheremyeurosgo.ui

import android.app.Application
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import app.wheremyeurosgo.capture.NotificationSource
import app.wheremyeurosgo.data.BudgetEntity
import app.wheremyeurosgo.data.CaptureOutcome
import app.wheremyeurosgo.data.CapturedNotificationEntity
import app.wheremyeurosgo.domain.Suggestion
import app.wheremyeurosgo.ui.screens.AddPurchaseSheet
import app.wheremyeurosgo.ui.screens.BudgetsScreen
import app.wheremyeurosgo.ui.screens.CaptureLogScreen
import app.wheremyeurosgo.ui.screens.EditTransactionSheet
import app.wheremyeurosgo.ui.screens.OverviewScreen
import app.wheremyeurosgo.ui.screens.SettingsScreen
import app.wheremyeurosgo.ui.screens.TransactionsScreen
import app.wheremyeurosgo.ui.theme.AppTheme
import app.wheremyeurosgo.ui.screens.UpdatesCard
import app.wheremyeurosgo.update.AppRelease
import app.wheremyeurosgo.update.UpdateState
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.YearMonth

/**
 * Pictures of the main screens with invented data. Run `./gradlew recordRoborazziDebug` to
 * record them into screenshots/, and `verifyRoborazziDebug` to check a change against them.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class, sdk = [35], qualifiers = "w411dp-h891dp-xxhdpi")
class ScreenshotTest {
    @get:Rule val compose = createComposeRule()

    private val categoryMap = DemoData.categories.associateBy { it.id }
    private val overview = OverviewState.build(DemoData.transactions, DemoData.categories, YearMonth.from(DemoData.today), DemoData.today)

    private fun shot(name: String, dark: Boolean = false, content: @Composable () -> Unit) {
        compose.setContent {
            AppTheme(dark = dark) {
                // As in the app, where the Scaffold sets the background and the text colour on it.
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { content() }
            }
        }
        compose.onRoot().captureRoboImage("screenshots/$name.png")
    }

    private val pad = PaddingValues()

    private fun cat(name: String) = DemoData.categories.first { it.name == name }.id
    private val budgets = BudgetsState.build(
        DemoData.transactions,
        DemoData.categories,
        listOf(
            BudgetEntity(cat("Groceries"), 340_00, weekly = true),
            BudgetEntity(cat("Dining Out & Cafes"), 120_00, weekly = true),
            BudgetEntity(cat("Rent & Mortgage"), 950_00, weekly = false),
            BudgetEntity(cat("Public Transit"), 45_00, weekly = false),
        ),
        DemoData.today,
    )

    @Composable private fun Overview() = OverviewScreen(overview, categoryMap, {}, {}, {}, {}, {}, {}, {}, pad, weekBudgets = budgets.weekly)

    @Test fun overview() = shot("overview") { Overview() }

    @Test fun overviewDark() = shot("overview_dark", dark = true) { Overview() }

    private val newVersion = AppRelease(
        "1.2.0", 10200,
        "- **A home-screen widget** for adding cash.\n- Read **MT940** downloads too, and\n  convert foreign payments.",
        "https://github.com/x/y/releases/download/v/a.apk", 2_000_000, null, "",
    )

    @Test fun updateAvailable() = shot("update_available") {
        OverviewScreen(overview, categoryMap, {}, {}, {}, {}, {}, {}, {}, pad, update = UpdateState.Downloading(newVersion, 0.42f))
    }

    @Test fun settingsUpdate() = shot("settings_update") {
        androidx.compose.foundation.layout.Column(Modifier.padding(16.dp)) {
            UpdatesCard(UpdateState.Available(newVersion), "1.1.0", autoCheck = true, onAutoCheck = {}, onCheck = {}, onUpdate = {})
        }
    }

    @Test fun overviewTuitionMonth() = shot("overview_tuition") {
        val month = YearMonth.from(DemoData.today).minusMonths(3)
        OverviewScreen(OverviewState.build(DemoData.transactions, DemoData.categories, month, DemoData.today), categoryMap, {}, {}, {}, {}, {}, {}, {}, pad)
    }

    @Test fun overviewEmpty() = shot("overview_empty") {
        OverviewScreen(OverviewState.build(emptyList(), DemoData.categories, YearMonth.from(DemoData.today), DemoData.today), categoryMap, {}, {}, {}, {}, {}, {}, {}, pad)
    }

    @Test fun transactions() = shot("transactions") {
        TransactionsScreen(DemoData.transactions, categoryMap, YearMonth.from(DemoData.today), DemoData.today, {}, false, {}, {}, { _, _ -> }, pad)
    }

    @Test fun review() = shot("review") {
        TransactionsScreen(DemoData.transactions, categoryMap, YearMonth.from(DemoData.today), DemoData.today, {}, true, {}, {}, { _, _ -> }, pad)
    }

    @Test fun relabel() = shot("relabel") {
        val tx = DemoData.transactions.first { it.merchant == "Kiosk Centraal" }
        EditTransactionSheet(
            tx, DemoData.categories, DemoData.today,
            Suggestion(DemoData.categories.first { it.name == "Uncategorized" }.id, 0.0, Suggestion.Reason.NONE),
            similarCount = { 0 }, onSave = { _, _, _, _ -> }, onDelete = {},
        )
    }

    @Test fun addCash() = shot("add_cash") {
        AddPurchaseSheet(DemoData.categories, DemoData.today, "", suggest = { Suggestion(null, 0.0, Suggestion.Reason.NONE) }, onAdd = { _, _, _, _, _, _ -> }, autoFocus = false)
    }

    @Test fun settings() = shot("settings") {
        SettingsScreen(
            listenerAllowed = false,
            captureEnabled = NotificationSource.entries.associateWith { true },
            onToggleCapture = { _, _ -> }, onOpenListenerSettings = {}, onOpenAppInfo = {}, capturedCount = 3, onOpenLog = {},
            importing = false, onImport = {}, onExport = {}, onCategories = {}, onErase = {}, contentPadding = pad,
        )
    }

    @Composable private fun Budgets(state: BudgetsState) =
        BudgetsScreen(state, categoryMap, notesOn = true, notesAllowed = true, onNotes = {}, onAllowNotes = {}, onSave = { _, _, _ -> }, onRemove = {}, contentPadding = pad)

    @Test fun budgets() = shot("budgets") { Budgets(budgets) }

    @Test fun budgetsDark() = shot("budgets_dark", dark = true) { Budgets(budgets) }

    @Test fun budgetsEmpty() = shot("budgets_empty") { Budgets(BudgetsState.build(DemoData.transactions, DemoData.categories, emptyList(), DemoData.today)) }

    @Test fun captureLog() = shot("capture_log") {
        val t = DemoData.today.atTime(9, 12).atZone(java.time.ZoneId.systemDefault()).toInstant().toEpochMilli()
        CaptureLogScreen(
            listOf(
                CapturedNotificationEntity(3, NotificationSource.GOOGLE_WALLET.packageName, t, "Kiosk Centraal", "€17.45 with Visa ••1234", CaptureOutcome.RECORDED, 1),
                CapturedNotificationEntity(2, NotificationSource.ABN_AMRO.packageName, t - 40_000, "Betaling", "Er is € 17,45 afgeschreven bij Kiosk Centraal", CaptureOutcome.MERGED, 1),
                CapturedNotificationEntity(1, NotificationSource.ABN_AMRO.packageName, t - 86_400_000, "ABN AMRO", "Er is iets veranderd in je betaalverzoek", CaptureOutcome.NOT_UNDERSTOOD, null),
            ),
            onAddByHand = {}, onClear = {}, contentPadding = pad,
        )
    }
}
