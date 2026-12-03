package app.wheremyeurosgo.data

import androidx.room.Dao
import androidx.room.Delete
import androidx.room.Insert
import androidx.room.Query
import androidx.room.Update
import androidx.room.Upsert
import java.time.LocalDate
import kotlinx.coroutines.flow.Flow

@Dao
interface TransactionDao {
    @Query("SELECT * FROM transactions ORDER BY date DESC, COALESCE(time, 0) DESC, id DESC")
    fun observeAll(): Flow<List<TransactionEntity>>

    @Query("SELECT * FROM transactions")
    suspend fun all(): List<TransactionEntity>

    @Query("SELECT * FROM transactions WHERE id = :id")
    suspend fun byId(id: Long): TransactionEntity?

    @Query("SELECT * FROM transactions WHERE date BETWEEN :from AND :to")
    suspend fun between(from: LocalDate, to: LocalDate): List<TransactionEntity>

    @Query("SELECT * FROM transactions WHERE time BETWEEN :from AND :to")
    suspend fun withTimeBetween(from: Long, to: Long): List<TransactionEntity>

    @Query("SELECT externalId FROM transactions WHERE externalId IS NOT NULL UNION SELECT bankRef FROM transactions WHERE bankRef IS NOT NULL")
    suspend fun knownRefs(): List<String>

    @Query("SELECT merchant, categoryId FROM transactions WHERE labelSource IN ('USER', 'IMPORTED') AND categoryId IS NOT NULL")
    suspend fun labelled(): List<LabelledMerchant>

    @Insert
    suspend fun insert(t: TransactionEntity): Long

    @Update
    suspend fun update(t: TransactionEntity)

    @Update
    suspend fun updateAll(list: List<TransactionEntity>)

    @Delete
    suspend fun delete(t: TransactionEntity)

    @Query("UPDATE transactions SET categoryId = :to, needsReview = :review WHERE categoryId = :from")
    suspend fun moveCategory(from: Long, to: Long?, review: Boolean)

    @Query("DELETE FROM transactions")
    suspend fun deleteAll()
}

@Dao
interface CategoryDao {
    @Query("SELECT * FROM categories ORDER BY sortOrder, name")
    fun observeAll(): Flow<List<CategoryEntity>>

    @Query("SELECT * FROM categories ORDER BY sortOrder, name")
    suspend fun all(): List<CategoryEntity>

    @Query("SELECT COUNT(*) FROM categories")
    suspend fun count(): Int

    @Insert
    suspend fun insert(c: CategoryEntity): Long

    @Insert
    suspend fun insertAll(list: List<CategoryEntity>)

    @Update
    suspend fun update(c: CategoryEntity)

    @Delete
    suspend fun delete(c: CategoryEntity)

    @Query("DELETE FROM categories")
    suspend fun deleteAll()
}

@Dao
interface RuleDao {
    @Query("SELECT * FROM merchant_rules")
    suspend fun all(): List<MerchantRuleEntity>

    @Query("SELECT * FROM merchant_rules ORDER BY merchantKey")
    fun observeAll(): Flow<List<MerchantRuleEntity>>

    @Upsert
    suspend fun upsert(r: MerchantRuleEntity)

    @Query("DELETE FROM merchant_rules WHERE merchantKey = :key")
    suspend fun delete(key: String)

    @Query("DELETE FROM merchant_rules WHERE categoryId = :categoryId")
    suspend fun deleteForCategory(categoryId: Long)

    @Query("DELETE FROM merchant_rules")
    suspend fun deleteAll()
}

@Dao
interface CaptureLogDao {
    @Query("SELECT * FROM captured_notifications ORDER BY postedAt DESC LIMIT :limit")
    fun observeRecent(limit: Int): Flow<List<CapturedNotificationEntity>>

    @Query("SELECT * FROM captured_notifications WHERE postedAt >= :since")
    suspend fun since(since: Long): List<CapturedNotificationEntity>

    @Insert
    suspend fun insert(e: CapturedNotificationEntity): Long

    @Query("DELETE FROM captured_notifications WHERE id NOT IN (SELECT id FROM captured_notifications ORDER BY postedAt DESC LIMIT :keep)")
    suspend fun prune(keep: Int)

    @Query("DELETE FROM captured_notifications")
    suspend fun deleteAll()
}

@Dao
interface BudgetDao {
    @Query("SELECT * FROM budgets")
    fun observeAll(): Flow<List<BudgetEntity>>

    @Query("SELECT * FROM budgets")
    suspend fun all(): List<BudgetEntity>

    @Query("SELECT * FROM budgets WHERE categoryId = :categoryId")
    suspend fun forCategory(categoryId: Long): BudgetEntity?

    @Upsert
    suspend fun upsert(b: BudgetEntity)

    @Query("DELETE FROM budgets WHERE categoryId = :categoryId")
    suspend fun delete(categoryId: Long)

    @Query("DELETE FROM budgets")
    suspend fun deleteAll()
}
