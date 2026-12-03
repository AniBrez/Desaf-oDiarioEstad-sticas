package app.wheremyeurosgo.domain

import java.time.LocalDate
import java.time.YearMonth

/** One purchase as the statistics see it. */
data class Spend(val date: LocalDate, val amountCents: Long, val categoryId: Long?)

data class MonthTotals(
    val month: YearMonth,
    val totalCents: Long,
    val byGroup: Map<Group, Long>,
    val byCategory: Map<Long?, Long>,
)

/**
 * Month totals count only spending: categories in the "Not spending" group (income, transfers,
 * cash withdrawals, savings) are left out. Purchases without a category count as Other.
 * Refunds reduce their own category.
 */
object Stats {

    fun byMonth(spends: List<Spend>, groupOf: (Long?) -> Group): Map<YearMonth, MonthTotals> {
        return spends
            .filter { groupOf(it.categoryId).countsAsSpending }
            .groupBy { YearMonth.from(it.date) }
            .mapValues { (month, list) ->
                MonthTotals(
                    month = month,
                    totalCents = list.sumOf { it.amountCents },
                    byGroup = list.groupBy { groupOf(it.categoryId) }.mapValues { (_, l) -> l.sumOf { it.amountCents } },
                    byCategory = list.groupBy { it.categoryId }.mapValues { (_, l) -> l.sumOf { it.amountCents } },
                )
            }
    }

    /** Spending in [month] from day 1 to [day] inclusive (a shorter month stops at its last day). */
    fun spentThrough(spends: List<Spend>, month: YearMonth, day: Int, groupOf: (Long?) -> Group): Long {
        val last = month.atDay(minOf(day, month.lengthOfMonth()))
        return spends
            .filter { YearMonth.from(it.date) == month && !it.date.isAfter(last) && groupOf(it.categoryId).countsAsSpending }
            .sumOf { it.amountCents }
    }

    /**
     * The months the bar chart shows: twelve, ending at [selected] unless a later month up to
     * [today] fits in the same window, so the chart does not jump as you step back a month or two.
     */
    fun window(selected: YearMonth, today: YearMonth, size: Int = 12): List<YearMonth> {
        val end = if (!selected.isAfter(today) && selected.isAfter(today.minusMonths(size.toLong()))) today else selected
        return (size - 1 downTo 0).map { end.minusMonths(it.toLong()) }
    }

    /**
     * The top of the bar chart's scale. When one month dwarfs the rest (a year's tuition, a deposit),
     * the scale is set by the others and that bar is drawn cut off with its value on it, so the
     * ordinary months stay readable.
     */
    fun chartCeiling(totals: List<Long>): Long {
        val positive = totals.filter { it > 0 }.sorted()
        if (positive.isEmpty()) return 0
        val max = positive.last()
        if (positive.size < 4) return max
        val median = positive[positive.size / 2]
        val secondHighest = positive[positive.size - 2]
        return if (max > 2.5 * median && max > 1.6 * secondHighest) maxOf(secondHighest, (median * 2.2).toLong()) else max
    }
}
