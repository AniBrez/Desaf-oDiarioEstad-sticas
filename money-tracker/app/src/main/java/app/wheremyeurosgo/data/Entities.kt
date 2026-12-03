package app.wheremyeurosgo.data

import androidx.room.Entity
import androidx.room.Index
import androidx.room.PrimaryKey
import app.wheremyeurosgo.domain.Group
import java.time.LocalDate

/** Where a transaction came from. */
enum class Source(val label: String) {
    WALLET("Google Wallet"),
    BANK_APP("ABN AMRO app"),
    BANK_FILE("ABN AMRO statement"),
    CASH("Cash"),
    MANUAL("Added by hand"),
    HISTORY("Imported history"),
}

/** Who chose the category: the app (AUTO, or a RULE you made), you (USER), or an imported file (IMPORTED). */
enum class LabelSource { AUTO, RULE, USER, IMPORTED }

@Entity(tableName = "categories")
data class CategoryEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val name: String,
    val group: Group,
    val sortOrder: Int = 0,
)

@Entity(
    tableName = "transactions",
    indices = [Index("date"), Index("externalId"), Index("bankRef"), Index("time")],
)
data class TransactionEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val date: LocalDate,
    /** Epoch milliseconds when the moment is known (notifications), else null. */
    val time: Long? = null,
    /** Positive is spent; negative is a refund or money coming in. */
    val amountCents: Long,
    val currency: String = "EUR",
    val merchant: String,
    /** The original text: a notification, or the bank's description. */
    val details: String = "",
    val categoryId: Long?,
    val labelSource: LabelSource = LabelSource.AUTO,
    val source: Source,
    /** The id this record has in the file or feed it came from, to skip it on re-import. */
    val externalId: String? = null,
    /** Set once a bank statement line has been matched to this transaction. */
    val bankRef: String? = null,
    val note: String = "",
    val needsReview: Boolean = false,
    val createdAt: Long = System.currentTimeMillis(),
)

/** "Always put this merchant in this category", made when you relabel a purchase. */
@Entity(tableName = "merchant_rules")
data class MerchantRuleEntity(
    @PrimaryKey val merchantKey: String,
    val categoryId: Long,
    val updatedAt: Long = System.currentTimeMillis(),
)

/** What happened to each payment notification read, so you can check the capture is working. */
enum class CaptureOutcome { RECORDED, MERGED, IGNORED, NOT_UNDERSTOOD }

@Entity(tableName = "captured_notifications", indices = [Index("postedAt")])
data class CapturedNotificationEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val packageName: String,
    val postedAt: Long,
    val title: String,
    val text: String,
    val outcome: CaptureOutcome,
    val transactionId: Long? = null,
)

/** A monthly budget for one category; [weekly] plans it week by week (see domain/Budgets.kt). */
@Entity(tableName = "budgets")
data class BudgetEntity(
    @PrimaryKey val categoryId: Long,
    val monthlyCents: Long,
    val weekly: Boolean,
    val updatedAt: Long = System.currentTimeMillis(),
)

/** A labelled merchant, read for learning. */
data class LabelledMerchant(val merchant: String, val categoryId: Long)
