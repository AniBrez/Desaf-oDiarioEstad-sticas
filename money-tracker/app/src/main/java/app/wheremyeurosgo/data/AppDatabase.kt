package app.wheremyeurosgo.data

import android.content.Context
import androidx.room.AutoMigration
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.TypeConverter
import androidx.room.TypeConverters
import app.wheremyeurosgo.domain.Group
import java.time.LocalDate

class Converters {
    @TypeConverter fun dateToDay(d: LocalDate?): Long? = d?.toEpochDay()
    @TypeConverter fun dayToDate(n: Long?): LocalDate? = n?.let(LocalDate::ofEpochDay)
    @TypeConverter fun groupToText(g: Group): String = g.name
    @TypeConverter fun textToGroup(s: String): Group = Group.fromName(s) ?: Group.OTHER
    @TypeConverter fun sourceToText(s: Source): String = s.name
    @TypeConverter fun textToSource(s: String): Source = Source.entries.firstOrNull { it.name == s } ?: Source.MANUAL
    @TypeConverter fun labelToText(s: LabelSource): String = s.name
    @TypeConverter fun textToLabel(s: String): LabelSource = LabelSource.entries.firstOrNull { it.name == s } ?: LabelSource.AUTO
    @TypeConverter fun outcomeToText(s: CaptureOutcome): String = s.name
    @TypeConverter fun textToOutcome(s: String): CaptureOutcome = CaptureOutcome.entries.firstOrNull { it.name == s } ?: CaptureOutcome.IGNORED
}

/**
 * Everything is stored on the phone, in this database. When the schema changes, raise [version],
 * add a migration (an [AutoMigration] where Room can work it out), commit the new file under
 * app/schemas, and extend MigrationTest, so existing data carries over to the new version.
 *
 * Version 2 (app 1.1.0): budgets.
 */
@Database(
    entities = [TransactionEntity::class, CategoryEntity::class, MerchantRuleEntity::class, CapturedNotificationEntity::class, BudgetEntity::class],
    version = 2,
    exportSchema = true,
    autoMigrations = [AutoMigration(from = 1, to = 2)],
)
@TypeConverters(Converters::class)
abstract class AppDatabase : RoomDatabase() {
    abstract fun transactions(): TransactionDao
    abstract fun categories(): CategoryDao
    abstract fun rules(): RuleDao
    abstract fun captureLog(): CaptureLogDao
    abstract fun budgets(): BudgetDao

    companion object {
        const val NAME = "where-my-euros-go.db"

        fun open(context: Context): AppDatabase =
            Room.databaseBuilder(context, AppDatabase::class.java, NAME).build()

        fun inMemory(context: Context): AppDatabase =
            Room.inMemoryDatabaseBuilder(context, AppDatabase::class.java).allowMainThreadQueries().build()
    }
}
