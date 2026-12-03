package app.wheremyeurosgo.ui

import android.Manifest
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.ReceiptLong
import androidx.compose.material.icons.rounded.DonutLarge
import androidx.compose.material.icons.rounded.Payments
import androidx.compose.material.icons.rounded.Savings
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import app.wheremyeurosgo.capture.PaymentNotificationListener
import app.wheremyeurosgo.data.BatchSummary
import app.wheremyeurosgo.data.ImportSummary
import app.wheremyeurosgo.domain.Suggestion
import app.wheremyeurosgo.notify.Notifier
import app.wheremyeurosgo.ui.screens.AllowInstallDialog
import app.wheremyeurosgo.ui.screens.BudgetsScreen
import app.wheremyeurosgo.ui.screens.WhatsNewDialog
import app.wheremyeurosgo.ui.screens.release
import app.wheremyeurosgo.update.AppRelease
import app.wheremyeurosgo.ui.screens.AddPurchaseSheet
import app.wheremyeurosgo.ui.screens.CaptureLogScreen
import app.wheremyeurosgo.ui.screens.CategoriesScreen
import app.wheremyeurosgo.ui.screens.EditTransactionSheet
import app.wheremyeurosgo.ui.screens.OverviewScreen
import app.wheremyeurosgo.ui.screens.SettingsScreen
import app.wheremyeurosgo.ui.screens.TransactionsScreen
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

private object Routes {
    const val OVERVIEW = "overview"
    const val TRANSACTIONS = "transactions"
    const val BUDGETS = "budgets"
    const val SETTINGS = "settings"
    const val CATEGORIES = "categories"
    const val LOG = "log"
}

private data class Tab(val route: String, val label: String, val icon: ImageVector)

private val tabs = listOf(
    Tab(Routes.OVERVIEW, "Overview", Icons.Rounded.DonutLarge),
    Tab(Routes.TRANSACTIONS, "Purchases", Icons.AutoMirrored.Rounded.ReceiptLong),
    Tab(Routes.BUDGETS, "Budgets", Icons.Rounded.Savings),
    Tab(Routes.SETTINGS, "Settings", Icons.Rounded.Tune),
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AppRoot(vm: MainViewModel) {
    val nav = rememberNavController()
    val context = LocalContext.current
    val overview by vm.overview.collectAsStateWithLifecycle()
    val transactions by vm.transactions.collectAsStateWithLifecycle()
    val categories by vm.categories.collectAsStateWithLifecycle()
    val month by vm.month.collectAsStateWithLifecycle()
    val captureLog by vm.captureLog.collectAsStateWithLifecycle()
    val rules by vm.rules.collectAsStateWithLifecycle()
    val importing by vm.importing.collectAsStateWithLifecycle()
    val importOutcome by vm.importOutcome.collectAsStateWithLifecycle()
    val captureEnabled by vm.captureEnabled.collectAsStateWithLifecycle()
    val budgets by vm.budgets.collectAsStateWithLifecycle()
    val budgetNotes by vm.budgetNotes.collectAsStateWithLifecycle()
    val openBudgets by vm.openBudgets.collectAsStateWithLifecycle()
    val update by vm.update.collectAsStateWithLifecycle()
    val autoUpdate by vm.autoUpdate.collectAsStateWithLifecycle()
    var askInstallPermission by rememberSaveable { mutableStateOf(false) }
    var showWhatsNew by rememberSaveable { mutableStateOf(false) }
    fun startUpdate(release: AppRelease) {
        showWhatsNew = false
        if (vm.canInstallUpdates()) vm.installUpdate(release) else askInstallPermission = true
    }
    val categoryMap = remember(categories) { categories.associateBy { it.id } }

    var listenerAllowed by remember { mutableStateOf(PaymentNotificationListener.isAllowed(context)) }
    var notesAllowed by remember { mutableStateOf(Notifier.allowed(context)) }
    LifecycleResumeEffect(Unit) {
        listenerAllowed = PaymentNotificationListener.isAllowed(context)
        notesAllowed = Notifier.allowed(context)
        vm.onResume()
        onPauseOrDispose { }
    }

    var editingId by rememberSaveable { mutableStateOf<Long?>(null) }
    var adding by rememberSaveable { mutableStateOf(false) }
    var addMerchant by rememberSaveable { mutableStateOf("") }
    var addCash by rememberSaveable { mutableStateOf(true) }
    var reviewOnly by rememberSaveable { mutableStateOf(false) }

    val snackbar = remember { SnackbarHostState() }
    LaunchedEffect(Unit) { vm.messages.collect { snackbar.showSnackbar(it) } }

    val openFiles = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isNotEmpty()) vm.importFrom(uris)
    }
    // Android 13 and later ask before an app may show notifications. If you said no before, Android
    // doesn't ask again: then the app's notification settings open instead.
    var askedForNotes by rememberSaveable { mutableStateOf(false) }
    val askNotes = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        notesAllowed = Notifier.allowed(context)
        if (!granted) openNotificationSettings(context)
    }
    fun allowNotes() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !askedForNotes) {
            askedForNotes = true
            askNotes.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            openNotificationSettings(context)
        }
    }
    LaunchedEffect(openBudgets) {
        if (openBudgets) {
            nav.goToTab(Routes.BUDGETS)
            vm.openBudgets.value = false
        }
    }

    val saveFile = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("text/csv")) { uri -> uri?.let(vm::exportTo) }

    val backStack by nav.currentBackStackEntryAsState()
    val route = backStack?.destination?.route ?: Routes.OVERVIEW
    val tabRoute = when (route) {
        Routes.CATEGORIES, Routes.LOG -> Routes.SETTINGS
        else -> route
    }
    val today = overview.today

    fun startAdding(merchant: String = "", cash: Boolean = true) {
        addMerchant = merchant
        addCash = cash
        adding = true
    }

    Scaffold(
        topBar = {
            val title = when (route) {
                Routes.CATEGORIES -> "Categories"
                Routes.LOG -> "What was captured"
                else -> null
            }
            if (title != null) {
                TopAppBar(
                    title = { Text(title) },
                    navigationIcon = {
                        IconButton(onClick = { nav.popBackStack() }) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "Back") }
                    },
                    colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
                )
            }
        },
        bottomBar = {
            NavigationBar {
                tabs.forEach { tab ->
                    NavigationBarItem(
                        selected = tabRoute == tab.route,
                        onClick = { nav.goToTab(tab.route) },
                        icon = {
                            if (tab.route == Routes.TRANSACTIONS && overview.reviewCount > 0) {
                                BadgedBox(badge = { Badge { Text("${overview.reviewCount}") } }) { Icon(tab.icon, contentDescription = null) }
                            } else {
                                Icon(tab.icon, contentDescription = null)
                            }
                        },
                        label = { Text(tab.label) },
                    )
                }
            }
        },
        floatingActionButton = {
            if (route == Routes.OVERVIEW || route == Routes.TRANSACTIONS) {
                ExtendedFloatingActionButton(
                    onClick = { startAdding() },
                    icon = { Icon(Icons.Rounded.Payments, contentDescription = null) },
                    text = { Text("Add cash") },
                )
            }
        },
        snackbarHost = { SnackbarHost(snackbar) },
        containerColor = MaterialTheme.colorScheme.background,
    ) { padding ->
        NavHost(nav, startDestination = Routes.OVERVIEW) {
            composable(Routes.OVERVIEW) {
                OverviewScreen(
                    state = overview,
                    categories = categoryMap,
                    onShiftMonth = vm::shiftMonth,
                    onSelectMonth = vm::setMonth,
                    onOpen = { editingId = it.id },
                    onSeeAll = { reviewOnly = false; nav.goToTab(Routes.TRANSACTIONS) },
                    onReview = { reviewOnly = true; nav.goToTab(Routes.TRANSACTIONS) },
                    onAddCash = { startAdding() },
                    onSetup = { nav.goToTab(Routes.SETTINGS) },
                    contentPadding = padding,
                    weekBudgets = budgets.weekly,
                    onBudgets = { nav.goToTab(Routes.BUDGETS) },
                    update = update,
                    onUpdate = ::startUpdate,
                    onUpdateDetails = { showWhatsNew = true },
                )
            }
            composable(Routes.TRANSACTIONS) {
                TransactionsScreen(
                    transactions = transactions,
                    categories = categoryMap,
                    month = month,
                    today = today,
                    onShiftMonth = vm::shiftMonth,
                    reviewOnly = reviewOnly,
                    onReviewOnly = { reviewOnly = it },
                    onOpen = { editingId = it.id },
                    onQuickLabel = { tx, categoryId -> vm.quickLabel(tx, categoryId) },
                    contentPadding = padding,
                )
            }
            composable(Routes.BUDGETS) {
                BudgetsScreen(
                    state = budgets,
                    categories = categoryMap,
                    notesOn = budgetNotes,
                    notesAllowed = notesAllowed,
                    onNotes = { on ->
                        vm.setBudgetNotes(on)
                        if (on && !notesAllowed) allowNotes()
                    },
                    onAllowNotes = { allowNotes() },
                    onSave = { categoryId, cents, weekly ->
                        // The first budget is when a note after each payment starts to make sense: ask then.
                        if (budgets.all.isEmpty() && budgetNotes && !notesAllowed) allowNotes()
                        vm.setBudget(categoryId, cents, weekly)
                    },
                    onRemove = vm::removeBudget,
                    contentPadding = padding,
                )
            }
            composable(Routes.SETTINGS) {
                SettingsScreen(
                    listenerAllowed = listenerAllowed,
                    captureEnabled = captureEnabled,
                    onToggleCapture = vm::setCapture,
                    onOpenListenerSettings = { openListenerSettings(context) },
                    onOpenAppInfo = { openAppInfo(context) },
                    capturedCount = captureLog.size,
                    onOpenLog = { nav.navigate(Routes.LOG) },
                    importing = importing,
                    onImport = { openFiles.launch(arrayOf("*/*")) },
                    onExport = { saveFile.launch("where-my-euros-go-${LocalDate.now()}.csv") },
                    onCategories = { nav.navigate(Routes.CATEGORIES) },
                    onErase = vm::eraseAll,
                    contentPadding = padding,
                    update = update,
                    installedVersion = vm.installedVersion,
                    autoUpdate = autoUpdate,
                    onAutoUpdate = vm::setAutoUpdate,
                    onCheckUpdate = { vm.checkForUpdates() },
                    onUpdate = ::startUpdate,
                )
            }
            composable(Routes.CATEGORIES) {
                CategoriesScreen(
                    categories = categories,
                    transactions = transactions,
                    rules = rules,
                    onAdd = { name, group -> vm.addCategory(name, group) },
                    onUpdate = { vm.updateCategory(it) },
                    onDelete = { vm.deleteCategory(it) },
                    onForgetRule = { vm.forgetRule(it) },
                    contentPadding = padding,
                )
            }
            composable(Routes.LOG) {
                CaptureLogScreen(
                    entries = captureLog,
                    onAddByHand = { startAdding(merchant = it.title, cash = false) },
                    onClear = { vm.clearCaptureLog() },
                    contentPadding = padding,
                )
            }
        }
    }

    val editing = editingId?.let { id -> transactions.firstOrNull { it.id == id } }
    if (editingId != null && editing == null && transactions.isNotEmpty()) editingId = null
    if (editing != null) {
        var suggestion by remember(editing.id) { mutableStateOf<Suggestion?>(null) }
        LaunchedEffect(editing.id) { suggestion = vm.suggest(editing.merchant) }
        ModalBottomSheet(
            onDismissRequest = { editingId = null },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        ) {
            EditTransactionSheet(
                tx = editing,
                categories = categories,
                today = today,
                suggestion = suggestion,
                similarCount = { categoryId -> vm.similarCount(editing, categoryId) },
                onSave = { edited, categoryId, applyToSimilar, remember ->
                    vm.save(edited, categoryId, applyToSimilar, remember)
                    editingId = null
                },
                onDelete = {
                    vm.delete(editing)
                    editingId = null
                },
            )
        }
    }

    if (adding) {
        ModalBottomSheet(
            onDismissRequest = { adding = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        ) {
            AddPurchaseSheet(
                categories = categories,
                today = today,
                initialMerchant = addMerchant,
                suggest = vm::suggest,
                onAdd = { date, cents, merchant, categoryId, cash, note ->
                    vm.addManual(date, cents, merchant, categoryId, cash, note)
                    adding = false
                },
                initialCash = addCash,
            )
        }
    }

    if (showWhatsNew) {
        val release = update.release
        if (release == null) {
            showWhatsNew = false
        } else {
            WhatsNewDialog(release, vm.installedVersion, onUpdate = { startUpdate(release) }, onDismiss = { showWhatsNew = false })
        }
    }
    if (askInstallPermission) {
        AllowInstallDialog(
            onOpenSettings = {
                askInstallPermission = false
                runCatching {
                    context.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}")))
                }
            },
            onDismiss = { askInstallPermission = false },
        )
    }

    importOutcome?.let { outcome ->
        val batch = (outcome as? ImportOutcome.Done)?.batch
        val toReview = batch?.toReview ?: 0
        AlertDialog(
            onDismissRequest = { vm.importOutcome.value = null },
            title = { Text(if (batch != null) importTitle(batch) else "Couldn't import that") },
            text = {
                Text(
                    when (outcome) {
                        is ImportOutcome.Done -> describe(outcome.batch)
                        is ImportOutcome.Failed -> outcome.message
                    },
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                )
            },
            confirmButton = {
                if (toReview > 0) {
                    TextButton(onClick = {
                        vm.importOutcome.value = null
                        reviewOnly = true
                        nav.goToTab(Routes.TRANSACTIONS)
                    }) { Text("Sort them now") }
                } else {
                    TextButton(onClick = { vm.importOutcome.value = null }) { Text("OK") }
                }
            },
            dismissButton = if (toReview > 0) {
                { TextButton(onClick = { vm.importOutcome.value = null }) { Text("Later") } }
            } else {
                null
            },
        )
    }
}

private val shortDate = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.ENGLISH)

private fun plural(n: Int, one: String, many: String = one + "s") = "$n ${if (n == 1) one else many}"

internal fun importTitle(b: BatchSummary): String = when {
    b.succeeded == 0 -> if (b.files.size == 1) "Couldn't import that file" else "Couldn't import those files"
    b.failed.isNotEmpty() -> "Imported, with problems"
    else -> "Imported"
}

internal fun describe(b: BatchSummary): String {
    val one = b.files.singleOrNull()
    if (one != null) return one.summary?.let(::describe) ?: (one.error ?: "That file couldn't be read.")
    return buildString {
        if (b.succeeded > 0) {
            append("From ${plural(b.succeeded, "file")}")
            if (b.from != null && b.to != null) append(", ${b.from!!.format(shortDate)} to ${b.to!!.format(shortDate)}")
            append(":\n\n")
            append("• ${plural(b.added, "new transaction")} added\n")
            if (b.matched > 0) append("• ${plural(b.matched, "payment")} already recorded from a notification or by hand, now confirmed\n")
            if (b.skipped > 0) append("• ${plural(b.skipped, "transaction")} already in the app (or in two of the files), skipped\n")
            append("\n")
        }
        for (f in b.files) {
            val s = f.summary
            if (s != null) {
                append("✓ ${f.name}: ${s.format}")
                if (s.from != null && s.to != null) append(", ${s.from.format(shortDate)} to ${s.to.format(shortDate)}")
                append(", ${s.added} added\n")
            } else {
                append("✗ ${f.name}: ${f.error}\n")
            }
        }
        if (b.toReview > 0) append("\n${plural(b.toReview, "purchase")} need a category. Each one you sort teaches the app.")
        else if (b.added > 0) append("\nEverything was sorted into a category.")
    }.trimEnd()
}

internal fun describe(s: ImportSummary): String = buildString {
    append("From your ${s.format}")
    if (s.from != null && s.to != null) append(", ${s.from.format(shortDate)} to ${s.to.format(shortDate)}")
    append(":\n\n")
    append("• ${plural(s.added, "new transaction")} added\n")
    if (s.matched > 0) append("• ${plural(s.matched, "payment")} already recorded from a notification or by hand, now confirmed\n")
    if (s.skipped > 0) append("• ${plural(s.skipped, "transaction")} already in the app, skipped\n")
    if (s.toReview > 0) append("\n${plural(s.toReview, "purchase")} need a category. Each one you sort teaches the app.")
    else if (s.added > 0) append("\nEverything was sorted into a category.")
}.trimEnd()

private fun NavHostController.goToTab(route: String) {
    navigate(route) {
        popUpTo(graph.findStartDestination().id) { saveState = true }
        launchSingleTop = true
        restoreState = true
    }
}

private fun openListenerSettings(context: Context) {
    val detail = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS)
            .putExtra(Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME, PaymentNotificationListener.component(context).flattenToString())
    } else {
        null
    }
    // Some phones don't have the per-app page; the list of all listeners always exists.
    val opened = detail != null && runCatching { context.startActivity(detail) }.isSuccess
    if (!opened) runCatching { context.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }
}

private fun openNotificationSettings(context: Context) {
    val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
    } else {
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
    }
    runCatching { context.startActivity(intent) }
}

private fun openAppInfo(context: Context) {
    runCatching {
        context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
    }
}
