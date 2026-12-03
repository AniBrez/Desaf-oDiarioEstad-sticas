package app.wheremyeurosgo.ui

import android.app.Application
import android.net.Uri
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import app.wheremyeurosgo.WhereMyEurosGoApp
import app.wheremyeurosgo.capture.NotificationSource
import app.wheremyeurosgo.data.CategoryEntity
import app.wheremyeurosgo.data.ImportSummary
import app.wheremyeurosgo.data.TransactionEntity
import app.wheremyeurosgo.domain.Group
import app.wheremyeurosgo.domain.Suggestion
import app.wheremyeurosgo.importer.FileImport
import app.wheremyeurosgo.importer.ImportException
import app.wheremyeurosgo.importer.ImportedFile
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
    data class Done(val summary: ImportSummary) : ImportOutcome
    data class Failed(val message: String) : ImportOutcome
}

class MainViewModel(app: Application) : AndroidViewModel(app) {
    private val repo = (app as WhereMyEurosGoApp).container.repository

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

    private val _messages = MutableSharedFlow<String>(extraBufferCapacity = 4)
    val messages = _messages.asSharedFlow()

    val importOutcome = MutableStateFlow<ImportOutcome?>(null)
    val importing = MutableStateFlow(false)

    private val _capture = MutableStateFlow(NotificationSource.entries.associateWith { repo.settings.isEnabled(it) })
    val captureEnabled: StateFlow<Map<NotificationSource, Boolean>> = _capture

    fun onResume() {
        today.value = LocalDate.now()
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
            repo.addManual(date, amountCents, merchant, categoryId, cash, note)
            _messages.tryEmit("Added ${app.wheremyeurosgo.domain.Money.format(amountCents)}${if (merchant.isNotBlank()) " · ${merchant.trim()}" else ""}")
        }

    fun importFrom(uri: Uri) = runImport {
        getApplication<Application>().contentResolver.openInputStream(uri)?.use { it.readBytes() }
            ?: throw ImportException("The file couldn't be opened.")
    }

    /** For text shared straight into the app rather than as a file. */
    fun importText(text: String) = runImport { text.toByteArray() }

    private fun runImport(read: suspend () -> ByteArray) = viewModelScope.launch {
        importing.value = true
        importOutcome.value = try {
            val summary = withContext(Dispatchers.IO) {
                when (val f = FileImport.read(read())) {
                    is ImportedFile.Bank -> repo.importBank(f.format, f.lines)
                    is ImportedFile.History -> repo.importHistory(f.rows)
                }
            }
            summary.to?.let { _month.value = YearMonth.from(it) }
            ImportOutcome.Done(summary)
        } catch (e: ImportException) {
            ImportOutcome.Failed(e.message ?: "The file couldn't be imported.")
        } catch (e: Exception) {
            ImportOutcome.Failed("The file couldn't be imported (${e.javaClass.simpleName}).")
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
