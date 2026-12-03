package app.wheremyeurosgo.data

import androidx.room.withTransaction
import app.wheremyeurosgo.capture.NotificationParser
import app.wheremyeurosgo.capture.NotificationSource
import app.wheremyeurosgo.domain.BudgetPlan
import app.wheremyeurosgo.domain.BudgetStatus
import app.wheremyeurosgo.domain.Budgets
import app.wheremyeurosgo.domain.CategoryRef
import app.wheremyeurosgo.domain.Classifier
import app.wheremyeurosgo.domain.DefaultCategories
import app.wheremyeurosgo.domain.Example
import app.wheremyeurosgo.domain.Group
import app.wheremyeurosgo.domain.Matching
import app.wheremyeurosgo.domain.MerchantKey
import app.wheremyeurosgo.domain.Rule
import app.wheremyeurosgo.domain.Spend
import app.wheremyeurosgo.domain.Suggestion
import app.wheremyeurosgo.importer.BankLine
import app.wheremyeurosgo.importer.FileImport
import app.wheremyeurosgo.importer.HistoryCsv
import app.wheremyeurosgo.importer.HistoryRow
import app.wheremyeurosgo.importer.ImportException
import app.wheremyeurosgo.importer.ImportedFile
import app.wheremyeurosgo.importer.NamedFile
import java.security.MessageDigest
import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** What an import did, for the summary shown afterwards. */
data class ImportSummary(
    val format: String,
    val added: Int,
    val matched: Int,
    val skipped: Int,
    val toReview: Int,
    val from: LocalDate?,
    val to: LocalDate?,
)

/** What became of a payment notification, and the transaction it recorded or merged into. */
data class CaptureResult(val outcome: CaptureOutcome, val transactionId: Long? = null)

/** A transaction's category and how that category's budget stands now, for a note after a payment. */
data class BudgetNote(val transaction: TransactionEntity, val category: CategoryEntity, val status: BudgetStatus)

/** One file of an import: what it added, or why it couldn't be read. */
data class FileResult(val name: String, val summary: ImportSummary?, val error: String?)

/** An import of one or more files. */
data class BatchSummary(val files: List<FileResult>) {
    private val done get() = files.mapNotNull { it.summary }
    val added: Int get() = done.sumOf { it.added }
    val matched: Int get() = done.sumOf { it.matched }
    val skipped: Int get() = done.sumOf { it.skipped }
    val toReview: Int get() = done.sumOf { it.toReview }
    val from: LocalDate? get() = done.mapNotNull { it.from }.minOrNull()
    val to: LocalDate? get() = done.mapNotNull { it.to }.maxOrNull()
    val failed: List<FileResult> get() = files.filter { it.error != null }
    val succeeded: Int get() = done.size
}

/**
 * The one place that writes data. Everything that records a transaction (a notification, a bank
 * file, a cash purchase, a restored backup) comes through here, so categorising, learning and
 * de-duplication work the same way whatever the source.
 */
class Repository(
    private val db: AppDatabase,
    val settings: AppSettings,
    private val now: () -> Long = System::currentTimeMillis,
    private val zone: ZoneId = ZoneId.systemDefault(),
) {
    val transactions: Flow<List<TransactionEntity>> = db.transactions().observeAll()
    val categories: Flow<List<CategoryEntity>> = db.categories().observeAll()
    val captureLog: Flow<List<CapturedNotificationEntity>> = db.captureLog().observeRecent(300)
    val rules: Flow<List<MerchantRuleEntity>> = db.rules().observeAll()
    val budgets: Flow<List<BudgetEntity>> = db.budgets().observeAll()

    private val lock = Mutex()

    suspend fun ensureDefaults() = lock.withLock {
        if (db.categories().count() == 0) {
            db.categories().insertAll(DefaultCategories.all.mapIndexed { i, c -> CategoryEntity(name = c.name, group = c.group, sortOrder = i) })
        }
    }

    suspend fun classifier(): Classifier {
        val cats = db.categories().all().map { CategoryRef(it.id, it.name, it.group) }
        val rules = db.rules().all().map { Rule(it.merchantKey, it.categoryId) }
        val examples = db.transactions().labelled().map { Example(it.merchant, it.categoryId) }
        return Classifier(cats, rules, examples)
    }

    suspend fun suggest(merchant: String, isCredit: Boolean = false): Suggestion = classifier().suggest(merchant, isCredit = isCredit)

    private fun labelFor(s: Suggestion) = if (s.reason == Suggestion.Reason.YOUR_RULE) LabelSource.RULE else LabelSource.AUTO

    private fun today(): LocalDate = Instant.ofEpochMilli(now()).atZone(zone).toLocalDate()

    // ---- adding and editing by hand ----

    /** A cash (or other) purchase typed in. A category you pick yourself is also something to learn from. */
    suspend fun addManual(
        date: LocalDate,
        amountCents: Long,
        merchant: String,
        categoryId: Long?,
        cash: Boolean,
        note: String = "",
    ): Long = lock.withLock {
        val name = merchant.trim().ifEmpty { if (cash) "Cash purchase" else "Purchase" }
        val s = if (categoryId == null) classifier().suggest(name, isCredit = amountCents < 0) else null
        db.transactions().insert(
            TransactionEntity(
                date = date,
                time = if (date == today()) now() else null,
                amountCents = amountCents,
                merchant = name,
                categoryId = categoryId ?: s?.categoryId,
                labelSource = if (categoryId != null) LabelSource.USER else labelFor(s!!),
                source = if (cash) Source.CASH else Source.MANUAL,
                note = note.trim(),
                needsReview = categoryId == null && s?.reason == Suggestion.Reason.NONE,
                createdAt = now(),
            ),
        )
    }

    /** Saves edits to amount, currency, merchant, date and note. Categories change through [relabel]. */
    suspend fun saveDetails(tx: TransactionEntity) = lock.withLock {
        val old = db.transactions().byId(tx.id) ?: return@withLock
        val uncategorized = db.categories().all().firstOrNull { it.name == DefaultCategories.UNCATEGORIZED }?.id
        db.transactions().update(
            old.copy(
                date = tx.date,
                amountCents = tx.amountCents,
                currency = tx.currency,
                merchant = tx.merchant.trim().ifEmpty { old.merchant },
                note = tx.note.trim(),
                needsReview = old.categoryId == null || old.categoryId == uncategorized || tx.currency != "EUR",
            ),
        )
    }

    /** Other purchases from the same merchant that relabelling one of them would also move. */
    suspend fun similarTo(tx: TransactionEntity, newCategoryId: Long): List<TransactionEntity> {
        val key = MerchantKey.of(tx.merchant)
        if (key.isEmpty()) return emptyList()
        return db.transactions().all().filter {
            it.id != tx.id && it.categoryId != newCategoryId && it.labelSource != LabelSource.USER &&
                MerchantKey.matchStrength(key, MerchantKey.of(it.merchant)) > 0
        }
    }

    /**
     * You put a purchase in a category. The app learns from it in two ways: the purchase becomes an
     * example for the model, and with [remember] a rule sends this merchant there from now on.
     * With [applyToSimilar], the other purchases from the merchant that you have not labelled
     * yourself move too. Returns how many others moved.
     */
    suspend fun relabel(txId: Long, categoryId: Long, applyToSimilar: Boolean, remember: Boolean): Int = lock.withLock {
        db.withTransaction {
            val tx = db.transactions().byId(txId) ?: return@withTransaction 0
            db.transactions().update(tx.copy(categoryId = categoryId, labelSource = LabelSource.USER, needsReview = tx.currency != "EUR"))
            val key = MerchantKey.of(tx.merchant)
            if (remember && key.isNotEmpty()) db.rules().upsert(MerchantRuleEntity(key, categoryId, now()))
            if (!applyToSimilar) return@withTransaction 0
            val moved = similarTo(tx, categoryId).map { it.copy(categoryId = categoryId, labelSource = LabelSource.RULE, needsReview = it.currency != "EUR") }
            db.transactions().updateAll(moved)
            moved.size
        }
    }

    suspend fun delete(txId: Long) = lock.withLock {
        db.transactions().byId(txId)?.let { db.transactions().delete(it) }
    }

    suspend fun forgetRule(merchantKey: String) = lock.withLock { db.rules().delete(merchantKey) }

    // ---- automatic capture ----

    /**
     * A notification from Google Wallet or the ABN AMRO app. Reposts of the same notification are
     * ignored, and the second app's notification about a payment already recorded from the first
     * (same amount within 15 minutes) is merged into it.
     */
    suspend fun onPaymentNotification(source: NotificationSource, postedAt: Long, title: String, text: String): CaptureResult = lock.withLock {
        val log = db.captureLog()
        val recent = log.since(postedAt - 2 * 60 * 60 * 1000)
        if (recent.any { it.packageName == source.packageName && it.title == title && it.text == text }) return@withLock CaptureResult(CaptureOutcome.IGNORED)

        fun entry(outcome: CaptureOutcome, txId: Long? = null) =
            CapturedNotificationEntity(packageName = source.packageName, postedAt = postedAt, title = title, text = text, outcome = outcome, transactionId = txId)

        val parsed = NotificationParser.parse(source, title, text)
        if (parsed == null) {
            log.insert(entry(CaptureOutcome.NOT_UNDERSTOOD))
            log.prune(500)
            return@withLock CaptureResult(CaptureOutcome.NOT_UNDERSTOOD)
        }
        val spent = if (parsed.isCredit) -parsed.amountCents else parsed.amountCents
        val window = Matching.SAME_PAYMENT_WINDOW_MS
        val same = db.transactions().withTimeBetween(postedAt - window, postedAt + window).firstOrNull {
            (it.source == Source.WALLET || it.source == Source.BANK_APP) && it.amountCents == spent && it.currency == parsed.currency
        }
        if (same != null) {
            if (same.merchant.endsWith(" payment") && parsed.merchant != null) {
                db.transactions().update(same.copy(merchant = parsed.merchant))
            }
            log.insert(entry(CaptureOutcome.MERGED, same.id))
            log.prune(500)
            return@withLock CaptureResult(CaptureOutcome.MERGED, same.id)
        }
        val merchant = parsed.merchant ?: "${source.label} payment"
        val s = classifier().suggest(merchant, isCredit = parsed.isCredit)
        val id = db.transactions().insert(
            TransactionEntity(
                date = Instant.ofEpochMilli(postedAt).atZone(zone).toLocalDate(),
                time = postedAt,
                amountCents = spent,
                currency = parsed.currency,
                merchant = merchant,
                details = listOf(title, text).filter { it.isNotBlank() }.joinToString(" · "),
                categoryId = s.categoryId,
                labelSource = labelFor(s),
                source = if (source == NotificationSource.GOOGLE_WALLET) Source.WALLET else Source.BANK_APP,
                needsReview = s.reason == Suggestion.Reason.NONE || parsed.currency != "EUR" || parsed.merchant == null,
                createdAt = now(),
            ),
        )
        log.insert(entry(CaptureOutcome.RECORDED, id))
        log.prune(500)
        CaptureResult(CaptureOutcome.RECORDED, id)
    }

    suspend fun clearCaptureLog() = lock.withLock { db.captureLog().deleteAll() }

    // ---- imports and export ----

    private val matchable = setOf(Source.WALLET, Source.BANK_APP, Source.MANUAL, Source.HISTORY)

    /**
     * Lines from an ABN AMRO download. A line already imported is skipped; a line about a payment
     * already recorded (from a notification, by hand, or in imported history) is attached to it;
     * anything else is added and categorised.
     */
    suspend fun importBank(format: String, lines: List<BankLine>): ImportSummary = lock.withLock {
        db.withTransaction {
            val clf = classifier()
            val known = db.transactions().knownRefs().toHashSet()
            val all = db.transactions().all()
            val byId = all.associateBy { it.id }
            val candidates = all.filter { it.bankRef == null && it.source in matchable }
                .map { Matching.Candidate(it.id, it.date, it.amountCents, it.currency, it.merchant) }
                .toMutableList()
            var added = 0
            var matched = 0
            var skipped = 0
            var review = 0
            for (line in lines) {
                if (line.externalId in known) {
                    skipped++
                    continue
                }
                known += line.externalId
                val m = Matching.findForBankLine(line.date, line.spentCents, line.merchant, candidates)
                if (m != null) {
                    candidates.remove(m)
                    val t = byId.getValue(m.id)
                    db.transactions().update(t.copy(bankRef = line.externalId, details = t.details.ifBlank { line.details }))
                    matched++
                    continue
                }
                val s = clf.suggest(line.merchant, line.details, isCredit = line.amountCents > 0, cashMachine = line.kind == BankLine.Kind.CASH_MACHINE)
                val needsReview = s.reason == Suggestion.Reason.NONE
                db.transactions().insert(
                    TransactionEntity(
                        date = line.date,
                        amountCents = line.spentCents,
                        currency = line.currency,
                        merchant = line.merchant,
                        details = line.details,
                        categoryId = s.categoryId,
                        labelSource = labelFor(s),
                        source = Source.BANK_FILE,
                        externalId = line.externalId,
                        bankRef = line.externalId,
                        needsReview = needsReview,
                        createdAt = now(),
                    ),
                )
                added++
                if (needsReview) review++
            }
            ImportSummary(format, added, matched, skipped, review, lines.minOfOrNull { it.date }, lines.maxOfOrNull { it.date })
        }
    }

    /** A spending CSV: the dashboard's history or one of this app's backups. Its categories are kept. */
    suspend fun importHistory(rows: List<HistoryRow>): ImportSummary = lock.withLock {
        db.withTransaction {
            val cats = db.categories().all().toMutableList()
            suspend fun categoryFor(name: String?, group: String?): Long? {
                if (name.isNullOrBlank()) return null
                cats.firstOrNull { it.name.equals(name.trim(), true) }?.let { return it.id }
                val c = CategoryEntity(name = name.trim(), group = Group.fromName(group) ?: Group.OTHER, sortOrder = cats.size)
                val id = db.categories().insert(c)
                cats += c.copy(id = id)
                return id
            }
            val clf = classifier()
            // Restoring a backup onto the phone it came from adds nothing twice.
            val known = (db.transactions().knownRefs() + db.transactions().all().map(::backupId)).toHashSet()
            val seen = HashMap<String, Int>()
            var added = 0
            var skipped = 0
            var review = 0
            for (r in rows) {
                val ext = r.id ?: run {
                    val k = "${r.date}|${r.amountCents}|${MerchantKey.of(r.merchant)}"
                    val n = seen.merge(k, 1, Int::plus)!!
                    "csv:" + sha1(k).take(16) + if (n > 1) "#$n" else ""
                }
                if (ext in known) {
                    skipped++
                    continue
                }
                known += ext
                val catId = categoryFor(r.category, r.group)
                val s = if (catId == null) clf.suggest(r.merchant, r.details, isCredit = r.amountCents < 0) else null
                val source = r.source?.let { v -> Source.entries.firstOrNull { it.name.equals(v, true) || it.label.equals(v, true) } } ?: Source.HISTORY
                val needsReview = (catId == null && s?.reason == Suggestion.Reason.NONE) || r.currency != "EUR"
                db.transactions().insert(
                    TransactionEntity(
                        date = r.date,
                        amountCents = r.amountCents,
                        currency = r.currency,
                        merchant = r.merchant,
                        details = r.details,
                        categoryId = catId ?: s?.categoryId,
                        labelSource = if (catId != null) LabelSource.IMPORTED else labelFor(s!!),
                        source = source,
                        externalId = ext,
                        note = r.note,
                        needsReview = needsReview,
                        createdAt = now(),
                    ),
                )
                added++
                if (needsReview) review++
            }
            ImportSummary("Spending CSV", added, 0, skipped, review, rows.minOfOrNull { it.date }, rows.maxOfOrNull { it.date })
        }
    }

    /**
     * Several files at once: bank downloads (also zipped), spending CSVs, or a mix. Spending CSVs go
     * first, so bank lines can be matched to the purchases they hold, then bank files from the
     * oldest period on. A file that can't be read is reported and the others still go in; files
     * that overlap add nothing twice.
     */
    suspend fun importFiles(files: List<NamedFile>): BatchSummary {
        val results = mutableListOf<FileResult>()
        val parsed = mutableListOf<Pair<String, ImportedFile>>()
        for (f in files) {
            val parts = try {
                FileImport.expand(f)
            } catch (e: ImportException) {
                results += FileResult(f.name, null, e.message)
                continue
            }
            for (part in parts) {
                try {
                    parsed += part.name to FileImport.read(part.bytes)
                } catch (e: ImportException) {
                    results += FileResult(part.name, null, e.message)
                }
            }
        }
        val ordered = parsed.sortedWith(
            compareBy<Pair<String, ImportedFile>>({ if (it.second is ImportedFile.History) 0 else 1 })
                .thenBy { (it.second as? ImportedFile.Bank)?.lines?.minOfOrNull { l -> l.date } ?: LocalDate.MIN },
        )
        val done = ordered.map { (name, f) ->
            try {
                val s = when (f) {
                    is ImportedFile.Bank -> importBank(f.format, f.lines)
                    is ImportedFile.History -> importHistory(f.rows)
                }
                FileResult(name, s, null)
            } catch (e: Exception) {
                FileResult(name, null, "couldn't be imported (${e.javaClass.simpleName})")
            }
        }
        return BatchSummary(done + results)
    }

    /** Every transaction as a CSV that [importHistory] reads back: the backup. */
    suspend fun exportCsv(): String {
        val cats = db.categories().all().associateBy { it.id }
        val rows = db.transactions().all().sortedWith(compareBy({ it.date }, { it.time ?: 0L }, { it.id })).map { t ->
            val c = t.categoryId?.let(cats::get)
            HistoryRow(
                id = backupId(t),
                date = t.date,
                merchant = t.merchant,
                category = c?.name,
                group = c?.group?.label,
                amountCents = t.amountCents,
                currency = t.currency,
                source = t.source.name,
                note = t.note,
                details = t.details,
            )
        }
        return HistoryCsv.write(rows)
    }

    // ---- categories ----

    suspend fun addCategory(name: String, group: Group): Long = lock.withLock {
        val n = db.categories().count()
        db.categories().insert(CategoryEntity(name = name.trim(), group = group, sortOrder = n))
    }

    suspend fun updateCategory(c: CategoryEntity) = lock.withLock { db.categories().update(c.copy(name = c.name.trim())) }

    /** Its purchases go back to Uncategorized, for review, and rules pointing to it are dropped. */
    suspend fun deleteCategory(c: CategoryEntity) = lock.withLock {
        db.withTransaction {
            val uncategorized = db.categories().all().firstOrNull { it.name == DefaultCategories.UNCATEGORIZED }
            if (uncategorized?.id == c.id) return@withTransaction
            db.transactions().moveCategory(c.id, uncategorized?.id, review = true)
            db.rules().deleteForCategory(c.id)
            db.budgets().delete(c.id)
            db.categories().delete(c)
        }
    }

    // ---- budgets ----

    suspend fun setBudget(categoryId: Long, monthlyCents: Long, weekly: Boolean) = lock.withLock {
        db.budgets().upsert(BudgetEntity(categoryId, monthlyCents, weekly, updatedAt = now()))
    }

    suspend fun removeBudget(categoryId: Long) = lock.withLock { db.budgets().delete(categoryId) }

    /**
     * How the budget of [transactionId]'s category stands today, if it has one: for the note after
     * a payment or a cash purchase. Null when the purchase isn't this month or its category is a guess.
     */
    suspend fun budgetNote(transactionId: Long): BudgetNote? {
        val t = db.transactions().byId(transactionId) ?: return null
        val categoryId = t.categoryId ?: return null
        if (t.needsReview) return null
        val today = today()
        if (YearMonth.from(t.date) != YearMonth.from(today)) return null
        val budget = db.budgets().forCategory(categoryId) ?: return null
        val category = db.categories().all().firstOrNull { it.id == categoryId } ?: return null
        val month = YearMonth.from(today)
        val spends = db.transactions().between(month.atDay(1), month.atEndOfMonth().plusDays(7)).map { Spend(it.date, it.amountCents, it.categoryId) }
        return BudgetNote(t, category, Budgets.status(BudgetPlan(categoryId, budget.monthlyCents, budget.weekly), spends, today))
    }

    /** Deletes every transaction, rule, budget and log entry, and restores the default categories. */
    suspend fun eraseAll() = lock.withLock {
        db.withTransaction {
            db.transactions().deleteAll()
            db.rules().deleteAll()
            db.captureLog().deleteAll()
            db.budgets().deleteAll()
            db.categories().deleteAll()
            db.categories().insertAll(DefaultCategories.all.mapIndexed { i, c -> CategoryEntity(name = c.name, group = c.group, sortOrder = i) })
        }
    }

    /** A transaction's id in a backup file: its bank or import id, or one made from what it is. */
    private fun backupId(t: TransactionEntity): String =
        t.externalId ?: t.bankRef ?: ("app:" + sha1("${t.date}|${t.amountCents}|${t.merchant}|${t.createdAt}").take(16))

    private fun sha1(s: String): String =
        MessageDigest.getInstance("SHA-1").digest(s.toByteArray()).joinToString("") { "%02x".format(it) }
}
