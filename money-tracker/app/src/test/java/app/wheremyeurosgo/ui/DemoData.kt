package app.wheremyeurosgo.ui

import app.wheremyeurosgo.data.CategoryEntity
import app.wheremyeurosgo.data.LabelSource
import app.wheremyeurosgo.data.Source
import app.wheremyeurosgo.data.TransactionEntity
import app.wheremyeurosgo.domain.DefaultCategories
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import kotlin.random.Random

/** A year of invented spending, for screenshots. Nothing here is anyone's real data. */
object DemoData {
    val today: LocalDate = LocalDate.of(2026, 11, 24)

    val categories: List<CategoryEntity> = DefaultCategories.all.mapIndexed { i, c ->
        CategoryEntity(id = i + 1L, name = c.name, group = c.group, sortOrder = i)
    }
    private fun cat(name: String) = categories.first { it.name == name }.id

    val transactions: List<TransactionEntity> = buildList {
        val r = Random(7)
        var id = 1L
        fun add(date: LocalDate, cents: Long, merchant: String, category: String?, source: Source, review: Boolean = false, hour: Int = 12) {
            if (date.isAfter(today)) return
            add(
                TransactionEntity(
                    id = id++, date = date, amountCents = cents, merchant = merchant,
                    time = if (source == Source.WALLET || source == Source.BANK_APP) date.atTime(hour, r.nextInt(60)).atZone(ZoneId.of("Europe/Amsterdam")).toInstant().toEpochMilli() else null,
                    categoryId = category?.let(::cat), source = source,
                    labelSource = if (category == null) LabelSource.AUTO else LabelSource.AUTO, needsReview = review,
                ),
            )
        }
        val groceries = listOf("Albert Heijn", "Jumbo", "Lidl", "Ekoplaza")
        val dining = listOf("Starbucks", "Bakkerij Bart", "Pizzeria Napoli", "Sushi Time", "Cafe de Jaren")
        for (m in 0..11) {
            val month = YearMonth.from(today).minusMonths(11L - m)
            // This month only up to today: nothing is bought in the future.
            val days = if (month == YearMonth.from(today)) today.dayOfMonth else month.lengthOfMonth()
            fun day(d: Int) = month.atDay(minOf(d, days))
            // ...and so far only as many purchases as the days so far.
            fun times(n: Int) = (n * days + month.lengthOfMonth() / 2) / month.lengthOfMonth()
            add(day(1), 95_000, "Woonstichting De Linie", "Rent & Mortgage", Source.BANK_FILE)
            add(day(3), 6_500 + r.nextLong(0, 2_500), "Vattenfall", "Utilities & Internet", Source.BANK_FILE)
            add(day(5), 3_000, "Odido", "Utilities & Internet", Source.BANK_FILE)
            add(day(8), 1_399, "Spotify", "Subscriptions", Source.BANK_FILE)
            add(day(12), 3_490, "Basic-Fit", "Fitness & Health", Source.BANK_FILE)
            repeat(times(9)) { add(day(1 + r.nextInt(days)), 900 + r.nextLong(0, 5_500), groceries[r.nextInt(groceries.size)], "Groceries", Source.WALLET, hour = 18) }
            repeat(times(6)) { add(day(1 + r.nextInt(days)), 350 + r.nextLong(0, 3_800), dining[r.nextInt(dining.size)], "Dining Out & Cafes", Source.WALLET) }
            repeat(times(4)) { add(day(1 + r.nextInt(days)), 320 + r.nextLong(0, 1_200), "NS Groep", "Public Transit", Source.WALLET, hour = 8) }
            if (r.nextInt(3) == 0) add(day(1 + r.nextInt(days)), 2_000 + r.nextLong(0, 9_000), "Zalando", "Clothing", Source.BANK_FILE)
            if (r.nextInt(4) == 0) add(day(1 + r.nextInt(days)), 1_500 + r.nextLong(0, 4_000), "Pathe", "Entertainment", Source.WALLET, hour = 20)
            if (m == 2) add(day(20), 32_000, "KLM", "Flights & Hotels", Source.BANK_FILE)
            if (m == 8) add(day(15), 450_000, "Universiteit van Amsterdam", "Tuition", Source.BANK_FILE)
            add(day(25), -310_000, "Werkgever BV", "Income", Source.BANK_FILE)
            add(day(14), 5_000, "ABN AMRO Bank", "Cash withdrawals", Source.BANK_FILE)
            if (r.nextInt(2) == 0) add(day(1 + r.nextInt(days)), 1_000 + r.nextLong(0, 2_000), "Weekly market", "Groceries", Source.CASH)
        }
        add(today, 1_745, "Kiosk Centraal", "Uncategorized", Source.WALLET, review = true, hour = 9)
        add(today.minusDays(1), 4_200, "Tikkie · Pizza avond", "Uncategorized", Source.BANK_FILE, review = true)
        add(today.minusDays(2), -2_995, "Zalando", "Clothing", Source.BANK_FILE)
    }.sortedWith(compareByDescending<TransactionEntity> { it.date }.thenByDescending { it.time ?: 0L })
}
