package app.wheremyeurosgo.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.LocalDate
import java.time.YearMonth

class BudgetsTest {
    private val groceries = 7L
    private val plan = BudgetPlan(groceries, monthlyCents = 300_00, weekly = true)
    private fun day(d: Int, m: Int = 12) = LocalDate.of(2026, m, d)
    private fun buy(d: LocalDate, cents: Long, cat: Long = groceries) = Spend(d, cents, cat)

    @Test fun `the first week of December gets its days' share of the month`() {
        // Thursday 3 December. The week began on Monday 30 November, so December's part is 1 to 6 December.
        val s = Budgets.status(plan, listOf(buy(day(2), 20_00), buy(day(30, 11), 99_00), buy(day(2), 5_00, cat = 99)), day(3))
        assertEquals(day(1), s.thisWeek.from)
        assertEquals(day(6), s.thisWeek.to)
        assertEquals(300_00L * 6 / 31, s.thisWeek.allowanceCents) // €58.06
        assertEquals(20_00L, s.thisWeek.spentCents) // November's shopping is November's budget
        assertEquals(58_06L - 20_00, s.thisWeek.leftCents)
        assertEquals(280_00L, s.leftThisMonthCents)
        assertEquals(4, s.daysLeftInWeek)
        assertNull(s.nextPart)
        assertEquals(BudgetState.ON_TRACK, s.state)
        assertEquals("€38.06 left this week", Budgets.headline(s))
    }

    @Test fun `spending more one week leaves less for the next`() {
        val spends = listOf(buy(day(2), 70_00), buy(day(5), 30_00))
        val s = Budgets.status(plan, spends, day(9)) // Wednesday; the week is 7 to 13 December
        // €200 left on the 7th, over the 25 days to the 31st: 7 of them this week.
        assertEquals(200_00L * 7 / 25, s.thisWeek.allowanceCents) // €56
        val calm = Budgets.status(plan, listOf(buy(day(2), 40_00)), day(9))
        assertEquals(260_00L * 7 / 25, calm.thisWeek.allowanceCents) // €72.80
    }

    @Test fun `over this week, and over the month`() {
        // 7 to 13 December may cost €300 × 7/25 = €84.
        val week = Budgets.status(plan, listOf(buy(day(8), 90_00)), day(9))
        assertEquals(BudgetState.OVER_THIS_WEEK, week.state)
        assertEquals("€6.00 over this week", Budgets.headline(week))
        val month = Budgets.status(plan, listOf(buy(day(2), 250_00), buy(day(8), 60_00)), day(9))
        assertEquals(BudgetState.OVER, month.state)
        assertEquals(50_00L * 7 / 25, month.thisWeek.allowanceCents) // €50 was left on the 7th
        assertEquals("€10.00 over the December budget", Budgets.headline(month))
    }

    @Test fun `a week that runs into the next month is paid from both`() {
        // Monday 30 November: the last day of November, then 1 to 6 December from December's budget.
        val s = Budgets.status(plan, listOf(buy(day(10, 11), 250_00), buy(day(30, 11), 10_00)), day(30, 11))
        assertEquals(day(30, 11), s.thisWeek.from)
        assertEquals(day(30, 11), s.thisWeek.to)
        assertEquals(50_00L, s.thisWeek.allowanceCents) // all that is left of November
        assertEquals(40_00L, s.thisWeek.leftCents)
        assertEquals(day(1), s.nextPart!!.from)
        assertEquals(day(6), s.nextPart!!.to)
        assertEquals(300_00L * 6 / 31, s.nextPart!!.allowanceCents)
        assertEquals("€40.00 left until the end of November", Budgets.headline(s))
    }

    @Test fun `a monthly budget only counts the month`() {
        val rent = BudgetPlan(1, 1_200_00, weekly = false)
        val s = Budgets.status(rent, listOf(Spend(day(1), 1_150_00, 1)), day(3))
        assertEquals(BudgetState.ON_TRACK, s.state)
        assertEquals(50_00L, s.leftCents)
        assertEquals(1_200_00L * 3 / 31, s.paceCents)
        assertEquals("€50.00 left in December", Budgets.headline(s))
    }

    @Test fun `refunds give money back`() {
        val s = Budgets.status(plan, listOf(buy(day(1), 40_00), buy(day(2), -15_00)), day(3))
        assertEquals(25_00L, s.thisWeek.spentCents)
        assertEquals(275_00L, s.leftThisMonthCents)
    }

    @Test fun `the suggested budget is the recent monthly average, rounded up`() {
        val spends = listOf(
            Spend(day(5, 9), 250_00, groceries),
            Spend(day(5, 10), 310_00, groceries),
            Spend(day(5, 11), 290_00, groceries),
            Spend(day(6, 11), 999_00, 8), // another category
            Spend(day(1), 500_00, groceries), // this month is not over yet
        )
        val months = setOf(YearMonth.of(2026, 9), YearMonth.of(2026, 10), YearMonth.of(2026, 11))
        assertEquals(285_00L, Budgets.suggest(groceries, spends, months, day(3)))
        // Months before the app had any data don't pull the average down.
        assertEquals(290_00L, Budgets.suggest(groceries, spends, setOf(YearMonth.of(2026, 11)), day(3)))
        assertNull(Budgets.suggest(groceries, spends, emptySet(), day(3)))
    }

    @Test fun `things paid once a month are planned by the month`() {
        assertEquals(false, Budgets.weeklyByDefault("Rent & Mortgage", Group.HOUSING))
        assertEquals(false, Budgets.weeklyByDefault("Subscriptions", Group.LIFESTYLE))
        assertEquals(true, Budgets.weeklyByDefault("Groceries", Group.FOOD))
        assertEquals(true, Budgets.weeklyByDefault("Dining Out & Cafes", Group.FOOD))
    }
}
