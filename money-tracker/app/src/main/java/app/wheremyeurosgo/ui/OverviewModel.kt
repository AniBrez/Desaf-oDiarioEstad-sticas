package app.wheremyeurosgo.ui

import app.wheremyeurosgo.data.CategoryEntity
import app.wheremyeurosgo.data.TransactionEntity
import app.wheremyeurosgo.domain.Group
import app.wheremyeurosgo.domain.Money
import app.wheremyeurosgo.domain.Spend
import app.wheremyeurosgo.domain.Stats
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.TextStyle
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToInt

data class MonthBar(val month: YearMonth, val byGroup: Map<Group, Long>, val total: Long)

data class CategoryShare(val category: CategoryEntity?, val cents: Long, val shareOfGroup: Double)

data class GroupShare(val group: Group, val cents: Long, val share: Double, val categories: List<CategoryShare>)

data class Comparison(val text: String, val deltaCents: Long)

/** Everything the overview shows, worked out from the data in one place. */
data class OverviewState(
    val month: YearMonth,
    val today: LocalDate,
    val total: Long,
    val comparison: Comparison?,
    val bars: List<MonthBar>,
    val averageCents: Long?,
    val averageMonths: Int,
    val groups: List<GroupShare>,
    val recent: List<TransactionEntity>,
    val reviewCount: Int,
    val hasData: Boolean,
) {
    val isCurrentMonth: Boolean get() = month == YearMonth.from(today)

    companion object {
        fun empty(today: LocalDate) = OverviewState(
            YearMonth.from(today), today, 0, null, Stats.window(YearMonth.from(today), YearMonth.from(today)).map { MonthBar(it, emptyMap(), 0) },
            null, 0, emptyList(), emptyList(), 0, false,
        )

        fun build(transactions: List<TransactionEntity>, categories: List<CategoryEntity>, month: YearMonth, today: LocalDate): OverviewState {
            val catById = categories.associateBy { it.id }
            val groupOf: (Long?) -> Group = { id -> id?.let(catById::get)?.group ?: Group.OTHER }
            val spends = transactions.map { Spend(it.date, it.amountCents, it.categoryId) }
            val byMonth = Stats.byMonth(spends, groupOf)
            val thisMonth = YearMonth.from(today)
            val current = byMonth[month]
            val total = current?.totalCents ?: 0

            val prev = month.minusMonths(1)
            val comparison = if (byMonth.containsKey(prev)) {
                if (month == thisMonth) {
                    val sameDay = Stats.spentThrough(spends, prev, today.dayOfMonth, groupOf)
                    val delta = total - sameDay
                    Comparison(
                        "${Money.formatWhole(abs(delta))} ${if (delta > 0) "more" else "less"} than by this day in ${monthName(prev)}",
                        delta,
                    )
                } else {
                    val p = byMonth.getValue(prev).totalCents
                    val delta = total - p
                    val pct = if (p > 0) " (${if (delta >= 0) "+" else "-"}${(abs(delta) * 100.0 / p).roundToInt()}%)" else ""
                    Comparison("${Money.formatWhole(abs(delta))} ${if (delta > 0) "more" else "less"} than ${monthName(prev)}$pct", delta)
                }
            } else null

            val window = Stats.window(month, thisMonth)
            val bars = window.map { m ->
                val t = byMonth[m]
                MonthBar(m, t?.byGroup.orEmpty(), t?.totalCents ?: 0)
            }
            val complete = bars.filter { it.month != thisMonth && byMonth.containsKey(it.month) }
            val average = if (complete.size >= 2) complete.sumOf { it.total } / complete.size else null

            val positiveGroups = current?.byGroup.orEmpty().filter { it.value > 0 }
            val positiveTotal = positiveGroups.values.sum()
            val groups = positiveGroups.entries
                .sortedByDescending { it.value }
                .map { (g, cents) ->
                    val cats = current!!.byCategory
                        .filter { (id, v) -> groupOf(id) == g && v != 0L }
                        .entries.sortedByDescending { it.value }
                        .map { (id, v) -> CategoryShare(id?.let(catById::get), v, if (cents > 0) v.toDouble() / cents else 0.0) }
                    GroupShare(g, cents, if (positiveTotal > 0) cents.toDouble() / positiveTotal else 0.0, cats)
                }

            return OverviewState(
                month = month,
                today = today,
                total = total,
                comparison = comparison,
                bars = bars,
                averageCents = average,
                averageMonths = complete.size,
                groups = groups,
                recent = transactions.filter { YearMonth.from(it.date) == month }.take(5),
                reviewCount = transactions.count { it.needsReview },
                hasData = transactions.isNotEmpty(),
            )
        }

        fun monthName(m: YearMonth): String = m.month.getDisplayName(TextStyle.FULL, Locale.ENGLISH)
        fun monthTitle(m: YearMonth): String = "${monthName(m)} ${m.year}"
    }
}
