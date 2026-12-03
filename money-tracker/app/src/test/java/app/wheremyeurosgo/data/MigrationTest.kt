package app.wheremyeurosgo.data

import android.app.Application
import android.database.sqlite.SQLiteDatabase
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File
import java.time.LocalDate

/**
 * A phone with version 1.0.0 of the app has a version 1 database. This builds one exactly as that
 * version did, from the schema file committed under app/schemas, then opens it with the current app
 * and checks that everything is still there.
 */
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35])
class MigrationTest {

    private fun createVersion1(file: File) {
        val schema = JSONObject(File("schemas/app.wheremyeurosgo.data.AppDatabase/1.json").readText()).getJSONObject("database")
        val db = SQLiteDatabase.openOrCreateDatabase(file, null)
        val entities = schema.getJSONArray("entities")
        for (i in 0 until entities.length()) {
            val e = entities.getJSONObject(i)
            val table = e.getString("tableName")
            db.execSQL(e.getString("createSql").replace("\${TABLE_NAME}", table))
            val indices = e.optJSONArray("indices") ?: continue
            for (j in 0 until indices.length()) db.execSQL(indices.getJSONObject(j).getString("createSql").replace("\${TABLE_NAME}", table))
        }
        val setup = schema.getJSONArray("setupQueries")
        for (i in 0 until setup.length()) db.execSQL(setup.getString(i))
        db.execSQL("INSERT INTO categories (id, name, `group`, sortOrder) VALUES (1, 'Groceries', 'FOOD', 0)")
        db.execSQL(
            "INSERT INTO transactions (date, time, amountCents, currency, merchant, details, categoryId, labelSource, source, note, needsReview, createdAt) " +
                "VALUES (${LocalDate.of(2026, 11, 6).toEpochDay()}, NULL, 1234, 'EUR', 'Albert Heijn', '', 1, 'USER', 'WALLET', '', 0, 0)",
        )
        db.execSQL("INSERT INTO merchant_rules (merchantKey, categoryId, updatedAt) VALUES ('albert heijn', 1, 0)")
        db.version = 1
        db.close()
    }

    @Test fun `a version 1 database opens with its data, and budgets work`() = runBlocking {
        val app = RuntimeEnvironment.getApplication()
        val file = app.getDatabasePath(AppDatabase.NAME)
        file.parentFile?.mkdirs()
        createVersion1(file)

        val db = AppDatabase.open(app)
        try {
            val t = db.transactions().all().single()
            assertEquals("Albert Heijn", t.merchant)
            assertEquals(1234L, t.amountCents)
            assertEquals(LocalDate.of(2026, 11, 6), t.date)
            assertEquals("Groceries", db.categories().all().single().name)
            assertEquals(1, db.rules().all().size)
            assertTrue(db.budgets().all().isEmpty())
            db.budgets().upsert(BudgetEntity(1, 300_00, weekly = true))
            assertEquals(300_00L, db.budgets().forCategory(1)!!.monthlyCents)
        } finally {
            db.close()
        }
    }
}
