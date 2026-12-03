package app.wheremyeurosgo.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.LocalDate
import java.time.YearMonth

class MatchingAndStatsTest {
    private val d = LocalDate.of(2026, 11, 6)

    @Test fun `a bank line finds the payment recorded earlier`() {
        val wallet = Matching.Candidate(1, d, 1234, "EUR", "Albert Heijn")
        assertEquals(1L, Matching.findForBankLine(d.plusDays(1), 1234, "Albert Heijn 1234", listOf(wallet))?.id)
        assertEquals(1L, Matching.findForBankLine(d.plusDays(4), 1234, "Albert Heijn 1234", listOf(wallet))?.id)
        assertNull(Matching.findForBankLine(d.plusDays(5), 1234, "Albert Heijn 1234", listOf(wallet)))
        assertNull(Matching.findForBankLine(d.plusDays(1), 1235, "Albert Heijn 1234", listOf(wallet)))
        assertNull(Matching.findForBankLine(d, 1234, "Albert Heijn", listOf(wallet.copy(currency = "CHF"))))
    }

    @Test fun `among equal amounts the most similar merchant wins`() {
        val a = Matching.Candidate(1, d, 500, "EUR", "Bakkerij Bart")
        val b = Matching.Candidate(2, d, 500, "EUR", "Albert Heijn")
        assertEquals(2L, Matching.findForBankLine(d.plusDays(1), 500, "ALBERT HEIJN 1234", listOf(a, b))?.id)
    }

    private val groups = mapOf<Long?, Group>(1L to Group.FOOD, 2L to Group.MONEY_MOVES, 3L to Group.HOUSING)
    private val groupOf: (Long?) -> Group = { groups[it] ?: Group.OTHER }

    @Test fun `month totals leave out money that is not spending`() {
        val spends = listOf(
            Spend(d, 1000, 1),
            Spend(d.plusDays(1), -200, 1), // a refund
            Spend(d, 50_000, 2), // a transfer to savings
            Spend(d, 80_000, 3),
            Spend(d, 300, null),
            Spend(d.minusMonths(1), 999, 1),
        )
        val m = Stats.byMonth(spends, groupOf).getValue(YearMonth.from(d))
        assertEquals(81_100L, m.totalCents)
        assertEquals(800L, m.byGroup[Group.FOOD])
        assertEquals(300L, m.byGroup[Group.OTHER])
        assertNull(m.byGroup[Group.MONEY_MOVES])
        assertEquals(81_300L, Stats.spentThrough(spends, YearMonth.from(d), 6, groupOf))
    }

    @Test fun `the chart shows twelve months and keeps its place`() {
        val today = YearMonth.of(2026, 12)
        val w = Stats.window(YearMonth.of(2026, 10), today)
        assertEquals(12, w.size)
        assertEquals(YearMonth.of(2026, 1), w.first())
        assertEquals(today, w.last())
        assertEquals(YearMonth.of(2025, 5), Stats.window(YearMonth.of(2025, 5), today).last())
    }

    @Test fun `one huge month does not flatten the others`() {
        assertEquals(130L, Stats.chartCeiling(listOf(100, 110, 120, 130)))
        // A tuition month: the scale follows the ordinary months and that bar is drawn cut off.
        assertEquals(264L, Stats.chartCeiling(listOf(90, 100, 110, 120, 130, 600)))
        assertEquals(0L, Stats.chartCeiling(emptyList()))
    }
}
