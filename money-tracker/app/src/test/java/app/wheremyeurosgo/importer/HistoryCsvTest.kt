package app.wheremyeurosgo.importer

import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.LocalDate

class HistoryCsvTest {

    @Test fun `the dashboard's spending file`() {
        // There "category" is the group and "subcategory" the category.
        val csv = "date,merchant,category,subcategory,amount,currency\n" +
            "2026-10-03,Albert Heijn,Food,Groceries,23.40,EUR\n" +
            "2026-10-04,\"Dean & David, Munich\",Food,Dining Out & Cafes,12.90,EUR\n" +
            "2026-10-05,Zalando,Shopping,Clothing,-29.95,EUR\n"
        val rows = HistoryCsv.parse(csv)
        assertEquals(3, rows.size)
        assertEquals("Groceries", rows[0].category)
        assertEquals("Food", rows[0].group)
        assertEquals("Dean & David, Munich", rows[1].merchant)
        assertEquals(-2995L, rows[2].amountCents)
    }

    @Test fun `the app's own backup reads back the same`() {
        val rows = listOf(
            HistoryRow("bank:abc", LocalDate.of(2026, 11, 1), "Albert Heijn", "Groceries", "Food", 1234, "EUR", "WALLET", "with \"quotes\"", "BEA, Google Pay\nline two"),
            HistoryRow("csv:def", LocalDate.of(2026, 11, 2), "Café", null, null, -500, "CHF", null, "", ""),
        )
        assertEquals(rows, HistoryCsv.parse(HistoryCsv.write(rows)))
    }

    @Test fun `semicolons, Dutch dates and comma decimals`() {
        val rows = HistoryCsv.parse("Datum;Omschrijving;Bedrag\n01-11-2026;Jumbo;12,34\n2-11-2026;NS;\"1.234,50\"\n")
        assertEquals(LocalDate.of(2026, 11, 1), rows[0].date)
        assertEquals(1234L, rows[0].amountCents)
        assertEquals(LocalDate.of(2026, 11, 2), rows[1].date)
        assertEquals(123450L, rows[1].amountCents)
    }
}
