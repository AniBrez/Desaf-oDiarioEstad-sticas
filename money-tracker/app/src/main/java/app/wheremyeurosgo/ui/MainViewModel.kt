package app.wheremyeurosgo.ui

import android.app.Application
import android.net.Uri
import android.provider.OpenableColumns
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import app.wheremyeurosgo.WhereMyEurosGoApp
import app.wheremyeurosgo.capture.NotificationSource
import app.wheremyeurosgo.data.CategoryEntity
import app.wheremyeurosgo.data.BatchSummary
import app.wheremyeurosgo.data.TransactionEntity
import app.wheremyeurosgo.domain.Budgets
import app.wheremyeurosgo.domain.Group
import app.wheremyeurosgo.domain.Money
import app.wheremyeurosgo.domain.Suggestion
import app.wheremyeurosgo.importer.NamedFile
import app.wheremyeurosgo.update.AppRelease
import app.wheremyeurosgo.update.UpdateState
import java.time.LocalDate
import java.time.YearMonth
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

sealed interface ImportOutcome {
    data class Done(val batch: BatchSummary) : ImportOutcome
    data class Failed(val message: String) : ImportOutcome
}

class MainViewModel(app: Application) : AndroidViewModel(app) {
    private val repo = (app as WhereMyEurosGoApp).container.repository
    private val updater = (app as WhereMyEurosGoApp).container.updater

    private val today = MutableStateFlow(LocalDate.now())
    private val _month = MutableStateFlow(YearMonth.now())
    val month: StateFlow<YearMonth> = _month

    val transactions = repo.transactions.stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())
    val categories = repo.categories.stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())
    val captureLog = repo.captureLog.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())
    val rules = repo.rules.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())

    val overview: StateFlow<OverviewState> = combine(transactions, categories, _month, today) { t, c, m, d ->
        OverviewState.build(t, c, m, d)
    }.flowOn(Dispatchers.Default).stateIn(viewModelScope, SharingStarted.Eagerly, OverviewState.empty(LocalDate.now()))

    val budgets: StateFlow<BudgetsState> = combine(transactions, categories, repo.budgets, today) { t, c, b, d ->
        BudgetsState.build(t, c, b, d)
    }.flowOn(Dispatchers.Default).stateIn(viewModelScope, SharingStarted.Eagerly, BudgetsState.empty(LocalDate.now()))

    private val _budgetNotes = MutableStateFlow(repo.settings.budgetNotes)
    val budgetNotes: StateFlow<Boolean> = _budgetNotes

    /** Set when a budget notification is tapped: the app opens on the budgets. */
    val openBudgets = MutableStateFlow(false)

    private val _messages = MutableSharedFlow<String>(extraBufferCapacity = 4)
    val messages = _messages.asSharedFlow()

    val importOutcome = MutableStateFlow<ImportOutcome?>(null)
    val importing = MutableStateFlow(false)

    private val _capture = MutableStateFlow(NotificationSource.entries.associateWith { repo.settings.isEnabled(it) })
    val captureEnabled: StateFlow<Map<NotificationSource, Boolean>> = _capture

    val update: StateFlow<UpdateState> = updater.state
    val installedVersion: String get() = updater.installedVersion
    private val _autoUpdate = MutableStateFlow(repo.settings.checkForUpdates)
    val autoUpdate: StateFlow<Boolean> = _autoUpdate

    fun onResume() {
        today.value = LocalDate.now()
        viewModelScope.launch { updater.checkIfDue() }
    }

    fun checkForUpdates() = viewModelScope.launch { updater.check() }

    fun canInstallUpdates(): Boolean = updater.canInstall()

    fun installUpdate(release: AppRelease) = viewModelScope.launch { updater.install(release) }

    fun setAutoUpdate(on: Boolean) {
        repo.settings.checkForUpdates = on
        _autoUpdate.value = on
        if (on) viewModelScope.launch { updater.checkIfDue() }
    }

    fun setMonth(m: YearMonth) {
        _month.value = m
    }

    fun shiftMonth(delta: Long) {
        _month.value = _month.value.plusMonths(delta)
    }

    suspend fun suggest(merchant: String): Suggestion = withContext(Dispatchers.IO) { repo.suggest(merchant) }

    suspend fun similarCount(tx: TransactionEntity, categoryId: Long): Int = withContext(Dispatchers.IO) { repo.similarTo(tx, categoryId).size }

    fun save(edited: TransactionEntity, categoryId: Long?, applyToSimilar: Boolean, remember: Boolean) = viewModelScope.launch(Dispatchers.IO) {
        repo.saveDetails(edited)
        val original = transactions.value.firstOrNull { it.id == edited.id }
        if (categoryId != null && categoryId != original?.categoryId) {
            val moved = repo.relabel(edited.id, categoryId, applyToSimilar, remember)
            val name = categories.value.firstOrNull { it.id == categoryId }?.name ?: "the new category"
            _messages.tryEmit(if (moved > 0) "Moved to $name, with $moved more from ${edited.merchant}" else "Moved to $name")
        } else if (categoryId != null && original?.needsReview == true) {
            // Confirming the suggested category is a label too.
            repo.relabel(edited.id, categoryId, applyToSimilar = false, remember = remember)
        }
    }

    fun quickLabel(tx: TransactionEntity, categoryId: Long) = viewModelScope.launch(Dispatchers.IO) {
        val moved = repo.relabel(tx.id, categoryId, applyToSimilar = true, remember = true)
        val name = categories.value.firstOrNull { it.id == categoryId }?.name ?: ""
        _messages.tryEmit(if (moved > 0) "$name, and $moved more from ${tx.merchant}" else name)
    }

    fun delete(tx: TransactionEntity) = viewModelScope.launch(Dispatchers.IO) {
        repo.delete(tx.id)
        _messages.tryEmit("Deleted ${tx.merchant}")
    }

    fun addManual(date: LocalDate, amountCents: Long, merchant: String, categoryId: Long?, cash: Boolean, note: String) =
        viewModelScope.launch(Dispatchers.IO) {
            val id = repo.addManual(date, amountCents, merchant, categoryId, cash, note)
            val added = "Added ${Money.format(amountCents)}${if (merchant.isNotBlank()) " · ${merchant.trim()}" else ""}"
            // With a budget for its category: what's left of it now.
            val budget = repo.budgetNote(id)?.let { "${it.category.name}: ${Budgets.headline(it.status)}" }
            _messages.tryEmit(if (budget != null) "$added. $budget" else added)
        }

    fun setBudget(categoryId: Long, monthlyCents: Long, weekly: Boolean) = viewModelScope.launch(Dispatchers.IO) {
        repo.setBudget(categoryId, monthlyCents, weekly)
    }

    fun removeBudget(categoryId: Long) = viewModelScope.launch(Dispatchers.IO) {
        repo.removeBudget(categoryId)
        val name = categories.value.firstOrNull { it.id == categoryId }?.name
        _messages.tryEmit("Removed the budget${if (name != null) " for $name" else ""}")
    }

    fun setBudgetNotes(on: Boolean) {
        repo.settings.budgetNotes = on
        _budgetNotes.value = on
    }

    /** One or more files picked or shared into the app. */
    fun importFrom(uris: List<Uri>) = runImport {
        val resolver = getApplication<Application>().contentResolver
        uris.map { uri ->
            val name = runCatching {
                resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                    if (c.moveToFirst()) c.getString(0) else null
                }
            }.getOrNull() ?: uri.lastPathSegment?.substringAfterLast('/') ?: "file"
            val bytes = runCatching { resolver.openInputStream(uri)?.use { it.readBytes() } }.getOrNull()
            NamedFile(name, bytes ?: ByteArray(0))
        }
    }

    /** For text shared straight into the app rather than as a file. */
    fun importText(text: String) = runImport { listOf(NamedFile("Shared text", text.toByteArray())) }

    private fun runImport(read: suspend () -> List<NamedFile>) = viewModelScope.launch {
        importing.value = true
        importOutcome.value = try {
            val batch = withContext(Dispatchers.IO) { repo.importFiles(read()) }
            batch.to?.let { _month.value = YearMonth.from(it) }
            ImportOutcome.Done(batch)
        } catch (e: Exception) {
            ImportOutcome.Failed("The files couldn't be imported (${e.javaClass.simpleName}).")
        } finally {
            importing.value = false
        }
    }

    fun exportTo(uri: Uri) = viewModelScope.launch(Dispatchers.IO) {
        try {
            val csv = repo.exportCsv()
            getApplication<Application>().contentResolver.openOutputStream(uri, "wt")?.use { it.write(csv.toByteArray()) }
            _messages.tryEmit("Saved ${transactions.value.size} transactions")
        } catch (e: Exception) {
            _messages.tryEmit("Couldn't save the file")
        }
    }

    fun setCapture(source: NotificationSource, enabled: Boolean) {
        repo.settings.setEnabled(source, enabled)
        _capture.value = _capture.value + (source to enabled)
    }

    fun addCategory(name: String, group: Group) = viewModelScope.launch(Dispatchers.IO) { repo.addCategory(name, group) }
    fun updateCategory(c: CategoryEntity) = viewModelScope.launch(Dispatchers.IO) { repo.updateCategory(c) }
    fun deleteCategory(c: CategoryEntity) = viewModelScope.launch(Dispatchers.IO) {
        repo.deleteCategory(c)
        _messages.tryEmit("Deleted ${c.name}; its purchases are waiting for a new category")
    }
    fun forgetRule(key: String) = viewModelScope.launch(Dispatchers.IO) { repo.forgetRule(key) }
    fun clearCaptureLog() = viewModelScope.launch(Dispatchers.IO) { repo.clearCaptureLog() }
    fun eraseAll() = viewModelScope.launch(Dispatchers.IO) {
        repo.eraseAll()
        _messages.tryEmit("Everything was erased")
    }
}
