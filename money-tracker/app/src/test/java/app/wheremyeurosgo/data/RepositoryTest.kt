package app.wheremyeurosgo.data

import android.app.Application
import app.wheremyeurosgo.capture.NotificationSource
import app.wheremyeurosgo.domain.DefaultCategories
import app.wheremyeurosgo.importer.AbnAmroTxt
import app.wheremyeurosgo.importer.HistoryCsv
import app.wheremyeurosgo.importer.NamedFile
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime

/** The whole flow on a real (in-memory) database. All data here is made up. */
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35])
class RepositoryTest {
    private val zone = ZoneId.of("Europe/Amsterdam")
    private val nov6 = ZonedDateTime.of(2026, 11, 6, 12, 0, 0, 0, zone).toInstant().toEpochMilli()
    private var clock = nov6
    private lateinit var db: AppDatabase
    private lateinit var repo: Repository

    @Before fun setUp() = runBlocking {
        val app = RuntimeEnvironment.getApplication()
        db = AppDatabase.inMemory(app)
        repo = Repository(db, AppSettings(app), now = { clock }, zone = zone)
        repo.ensureDefaults()
    }

    @After fun tearDown() = db.close()

    private suspend fun category(name: String) = db.categories().all().first { it.name == name }.id
    private suspend fun all() = db.transactions().all()

    @Test fun `a Google Wallet payment is recorded and categorised`() = runBlocking {
        val out = repo.onPaymentNotification(NotificationSource.GOOGLE_WALLET, nov6, "Albert Heijn", "€12.34 with Visa ••1234")
        assertEquals(CaptureOutcome.RECORDED, out.outcome)
        val t = all().single()
        assertEquals(1234L, t.amountCents)
        assertEquals("Albert Heijn", t.merchant)
        assertEquals(Source.WALLET, t.source)
        assertEquals(LocalDate.of(2026, 11, 6), t.date)
        assertEquals(category("Groceries"), t.categoryId)
        assertFalse(t.needsReview)
    }

    @Test fun `the same payment from both apps is recorded once`() = runBlocking {
        repo.onPaymentNotification(NotificationSource.GOOGLE_WALLET, nov6, "Albert Heijn", "€12.34 with Visa ••1234")
        assertEquals(CaptureOutcome.IGNORED, repo.onPaymentNotification(NotificationSource.GOOGLE_WALLET, nov6 + 1_000, "Albert Heijn", "€12.34 with Visa ••1234").outcome)
        assertEquals(CaptureOutcome.MERGED, repo.onPaymentNotification(NotificationSource.ABN_AMRO, nov6 + 60_000, "Betaling", "Er is € 12,34 afgeschreven bij Albert Heijn 1234").outcome)
        assertEquals(1, all().size)
        // A different amount a minute later is a different payment.
        assertEquals(CaptureOutcome.RECORDED, repo.onPaymentNotification(NotificationSource.ABN_AMRO, nov6 + 120_000, "Betaling", "Er is € 3,00 afgeschreven bij NS Groep").outcome)
        assertEquals(2, all().size)
        assertEquals(3, db.captureLog().since(0).size) // exact reposts are not logged
    }

    @Test fun `notifications that are not understood are logged, not recorded`() = runBlocking {
        assertEquals(CaptureOutcome.NOT_UNDERSTOOD, repo.onPaymentNotification(NotificationSource.ABN_AMRO, nov6, "ABN AMRO", "Je saldo is € 1.234,56").outcome)
        assertTrue(all().isEmpty())
        assertEquals(CaptureOutcome.NOT_UNDERSTOOD, repo.captureLog.first().single().outcome)
    }

    private val statement = listOf(
        "123456789\tEUR\t20261107\t1000,00\t987,66\t20261107\t-12,34\tBEA, Google Pay  ALBERT HEIJN 1234,PAS123  NR:AB12CD, 06.11.26/12:00  AMSTERDAM",
        "123456789\tEUR\t20261107\t987,66\t3487,66\t20261107\t2500,00\t/TRTP/SEPA OVERBOEKING/IBAN/NL12INGB0001234567/BIC/INGBNL2A/NAME/Werkgever BV/REMI/Salaris/EREF/NOTPROVIDED",
        "123456789\tEUR\t20261108\t3487,66\t3387,66\t20261108\t-100,00\tGEA, Betaalpas  ABN AMRO Bank,PAS123  NR:CD34EF, 08.11.26/18:00  AMSTERDAM",
        "123456789\tEUR\t20261108\t3387,66\t3370,66\t20261108\t-17,00\tBEA, Betaalpas  XYZ HOLDING 42,PAS123  NR:CD34EG, 08.11.26/19:00  AMSTERDAM",
    ).joinToString("\n")

    @Test fun `a bank download confirms recorded payments and adds the rest, once`() = runBlocking {
        repo.onPaymentNotification(NotificationSource.GOOGLE_WALLET, nov6, "Albert Heijn", "€12.34 with Visa ••1234")
        val first = repo.importBank("ABN AMRO TXT", AbnAmroTxt.parse(statement))
        assertEquals(1, first.matched)
        assertEquals(3, first.added)
        assertEquals(1, first.toReview) // the unknown shop
        assertEquals(4, all().size)
        assertTrue(all().single { it.source == Source.WALLET }.bankRef != null)
        assertEquals(category(DefaultCategories.INCOME), all().single { it.amountCents == -250000L }.categoryId)
        assertEquals(category(DefaultCategories.CASH_WITHDRAWALS), all().single { it.amountCents == 10000L }.categoryId)

        val again = repo.importBank("ABN AMRO TXT", AbnAmroTxt.parse(statement))
        assertEquals(0, again.added)
        assertEquals(4, again.skipped)
        assertEquals(4, all().size)
    }

    @Test fun `several files at once, overlapping, in any order, with one that isn't a statement`() = runBlocking {
        val later = listOf(
            // 8 November is in both downloads.
            "123456789\tEUR\t20261108\t3487,66\t3387,66\t20261108\t-100,00\tGEA, Betaalpas  ABN AMRO Bank,PAS123  NR:CD34EF, 08.11.26/18:00  AMSTERDAM",
            "123456789\tEUR\t20261108\t3387,66\t3370,66\t20261108\t-17,00\tBEA, Betaalpas  XYZ HOLDING 42,PAS123  NR:CD34EG, 08.11.26/19:00  AMSTERDAM",
            "123456789\tEUR\t20261110\t3370,66\t3360,66\t20261110\t-10,00\tBEA, Betaalpas  JUMBO 123,PAS123  NR:CD34EH, 10.11.26/19:00  AMSTERDAM",
        ).joinToString("\n")
        // A purchase from the dashboard's CSV that the bank file also holds: it goes in first, and the bank line confirms it.
        val history = "date,merchant,category,subcategory,amount\n2026-11-07,Albert Heijn,Food,Groceries,12.34\n"
        val batch = repo.importFiles(
            listOf(
                NamedFile("november.txt", later.toByteArray()),
                NamedFile("photo.jpg", byteArrayOf(-1, -40, -1, -32, 0, 16)),
                NamedFile("october.txt", statement.toByteArray()),
                NamedFile("dashboard.csv", history.toByteArray()),
            ),
        )
        assertEquals(listOf("dashboard.csv", "october.txt", "november.txt", "photo.jpg"), batch.files.map { it.name })
        assertEquals("photo.jpg", batch.failed.single().name)
        assertEquals(3, batch.succeeded)
        assertEquals(1, batch.matched) // the Albert Heijn line
        assertEquals(2, batch.skipped) // 8 November, the second time
        assertEquals(5, all().size) // 1 from the CSV, 3 more from October, 1 more from November
        assertEquals(5, batch.added)
        assertEquals(LocalDate.of(2026, 11, 7), batch.from)
        assertEquals(LocalDate.of(2026, 11, 10), batch.to)
        // And all of it again adds nothing.
        val again = repo.importFiles(listOf(NamedFile("november.txt", later.toByteArray()), NamedFile("october.txt", statement.toByteArray())))
        assertEquals(0, again.added)
        assertEquals(5, all().size)
    }

    @Test fun `relabelling teaches the app`() = runBlocking {
        repo.importBank("ABN AMRO TXT", AbnAmroTxt.parse(statement))
        val shop = all().single { it.merchant.startsWith("Xyz") }
        assertTrue(shop.needsReview)
        val fitness = category("Fitness & Health")
        repo.relabel(shop.id, fitness, applyToSimilar = true, remember = true)
        assertEquals(fitness, db.transactions().byId(shop.id)!!.categoryId)
        assertFalse(db.transactions().byId(shop.id)!!.needsReview)
        assertEquals("xyz holding", db.rules().all().single().merchantKey)

        // The next payment there lands in Fitness by itself.
        clock += 86_400_000
        repo.onPaymentNotification(NotificationSource.GOOGLE_WALLET, clock, "XYZ Holding", "€17.00 with Visa ••1234")
        val next = all().single { it.source == Source.WALLET }
        assertEquals(fitness, next.categoryId)
        assertEquals(LabelSource.RULE, next.labelSource)

        // Forgetting the rule leaves the purchases where they are.
        repo.forgetRule("xyz holding")
        assertTrue(db.rules().all().isEmpty())
        assertEquals(fitness, db.transactions().byId(shop.id)!!.categoryId)
    }

    @Test fun `moving one purchase can move the others from the same shop`() = runBlocking {
        val day = LocalDate.of(2026, 11, 1)
        val ids = (0..2).map { repo.addManual(day.plusDays(it.toLong()), 500, "Kiosk am Platz", null, cash = true) }
        repo.addManual(day, 700, "Kiosk am Platz", category("Groceries"), cash = true) // you chose this one
        val other = category("Entertainment")
        val moved = repo.relabel(ids[0], other, applyToSimilar = true, remember = false)
        assertEquals(2, moved)
        assertEquals(3, all().count { it.categoryId == other })
        assertTrue(db.rules().all().isEmpty())
    }

    @Test fun `cash purchases`() = runBlocking {
        repo.addManual(LocalDate.of(2026, 11, 6), 350, "Market stall", category("Groceries"), cash = true, note = "apples")
        val t = all().single()
        assertEquals(Source.CASH, t.source)
        assertEquals(LabelSource.USER, t.labelSource)
        assertEquals("apples", t.note)
        assertEquals(nov6, t.time)
        assertFalse(t.needsReview)
    }

    @Test fun `history import keeps its categories and is idempotent`() = runBlocking {
        val csv = "date,merchant,category,subcategory,amount\n" +
            "2026-10-03,Albert Heijn,Food,Groceries,23.40\n" +
            "2026-10-04,Climbing gym,Lifestyle,Bouldering,15.00\n" +
            "2026-10-04,Climbing gym,Lifestyle,Bouldering,15.00\n"
        val s = repo.importHistory(HistoryCsv.parse(csv))
        assertEquals(3, s.added)
        val bouldering = db.categories().all().single { it.name == "Bouldering" }
        assertEquals("LIFESTYLE", bouldering.group.name)
        assertEquals(LabelSource.IMPORTED, all().first().labelSource)
        assertEquals(0, repo.importHistory(HistoryCsv.parse(csv)).added)
    }

    @Test fun `a backup restores everything, and restoring it twice adds nothing`() = runBlocking {
        repo.onPaymentNotification(NotificationSource.GOOGLE_WALLET, nov6, "Albert Heijn", "€12.34 with Visa ••1234")
        repo.importBank("ABN AMRO TXT", AbnAmroTxt.parse(statement))
        repo.addManual(LocalDate.of(2026, 11, 9), 350, "Market stall", category("Groceries"), cash = true)
        val backup = repo.exportCsv()
        assertEquals(0, repo.importHistory(HistoryCsv.parse(backup)).added)

        repo.eraseAll()
        assertTrue(all().isEmpty())
        val restored = repo.importHistory(HistoryCsv.parse(backup))
        assertEquals(5, restored.added)
        assertEquals(setOf(Source.WALLET, Source.BANK_FILE, Source.CASH), all().map { it.source }.toSet())
        // The bank file is still recognised after a restore.
        assertEquals(0, repo.importBank("ABN AMRO TXT", AbnAmroTxt.parse(statement)).added)
    }

    @Test fun `a backup sorts purchases with and without a time on the same day`() = runBlocking {
        repo.onPaymentNotification(NotificationSource.GOOGLE_WALLET, nov6, "Albert Heijn", "€12.34 with Visa ••1234")
        repo.addManual(LocalDate.of(2026, 11, 6), 350, "Market stall", category("Groceries"), cash = true)
        repo.addManual(LocalDate.of(2026, 11, 6).minusDays(1), 350, "Market stall", null, cash = true)
        clock += 86_400_000 // the next day: a purchase added for yesterday has no time
        repo.addManual(LocalDate.of(2026, 11, 6), 990, "Bakery", null, cash = true)
        assertEquals(4, HistoryCsv.parse(repo.exportCsv()).size)
    }

    @Test fun `after a payment, what's left of its budget`() = runBlocking {
        val groceries = category("Groceries")
        repo.setBudget(groceries, 300_00, weekly = true)
        // Friday 6 November; the week is 2 to 8 November, 7 of the 29 days left in November on the 2nd.
        repo.addManual(LocalDate.of(2026, 11, 2), 30_00, "Jumbo", groceries, cash = true)
        val paid = repo.onPaymentNotification(NotificationSource.GOOGLE_WALLET, nov6, "Albert Heijn", "€12.34 with Visa ••1234")
        val note = repo.budgetNote(paid.transactionId!!)!!
        assertEquals("Groceries", note.category.name)
        assertEquals(300_00L * 7 / 29, note.status.thisWeek.allowanceCents) // €72.41
        assertEquals(72_41L - 30_00 - 12_34, note.status.thisWeek.leftCents)
        // No budget, no note; and none for a purchase from another month.
        val bus = repo.addManual(LocalDate.of(2026, 11, 6), 3_00, "NS", category("Public Transit"), cash = false)
        assertNull(repo.budgetNote(bus))
        val old = repo.addManual(LocalDate.of(2026, 10, 6), 3_00, "Jumbo", groceries, cash = false)
        assertNull(repo.budgetNote(old))
        // A category's budget goes with it.
        repo.deleteCategory(db.categories().all().single { it.id == groceries })
        assertTrue(db.budgets().all().isEmpty())
    }

    @Test fun `deleting a category sends its purchases back for review`() = runBlocking {
        val id = repo.addCategory("Bouldering", app.wheremyeurosgo.domain.Group.LIFESTYLE)
        repo.addManual(LocalDate.of(2026, 11, 6), 1500, "Climbing gym", id, cash = false)
        repo.deleteCategory(db.categories().all().single { it.id == id })
        val t = all().single()
        assertEquals(category(DefaultCategories.UNCATEGORIZED), t.categoryId)
        assertTrue(t.needsReview)
        assertNull(db.categories().all().firstOrNull { it.name == "Bouldering" })
    }
}
