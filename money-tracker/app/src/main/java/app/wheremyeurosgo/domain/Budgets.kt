package app.wheremyeurosgo.domain

import java.time.DayOfWeek
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.TextStyle
import java.time.temporal.ChronoUnit
import java.time.temporal.TemporalAdjusters
import java.util.Locale

/**
 * A monthly budget for one category. With [weekly], it is planned week by week, for things bought
 * every week such as groceries or eating out; without, only the month counts (rent, a subscription).
 */
data class BudgetPlan(val categoryId: Long, val monthlyCents: Long, val weekly: Boolean)

/**
 * The days of the current week (Monday to Sunday) that fall in one month. A budget is monthly, so a
 * week that runs across two months is split, each part paid for from its own month.
 */
data class WeekPart(
    val from: LocalDate,
    val to: LocalDate,
    /** What these days may cost: what was left of the month's budget when they began, spread evenly over the days left in that month. */
    val allowanceCents: Long,
    /** Spent on these days so far. */
    val spentCents: Long,
) {
    val leftCents: Long get() = allowanceCents - spentCents
    val days: Int get() = (ChronoUnit.DAYS.between(from, to) + 1).toInt()
}

enum class BudgetState { ON_TRACK, OVER_THIS_WEEK, OVER }

data class BudgetStatus(
    val plan: BudgetPlan,
    val today: LocalDate,
    val spentThisMonthCents: Long,
    /** Where spending would be by the end of today if the budget were spent evenly through the month. */
    val paceCents: Long,
    /** This week's days in this month, today included. */
    val thisWeek: WeekPart,
    /** When this week runs on into next month: those days, paid from next month's budget. */
    val nextPart: WeekPart?,
) {
    val month: YearMonth get() = YearMonth.from(today)
    val leftThisMonthCents: Long get() = plan.monthlyCents - spentThisMonthCents
    val daysLeftInMonth: Int get() = month.lengthOfMonth() - today.dayOfMonth + 1

    /** Days of [thisWeek] from today on, today included. */
    val daysLeftInWeek: Int get() = (ChronoUnit.DAYS.between(today, thisWeek.to) + 1).toInt()

    val state: BudgetState
        get() = when {
            spentThisMonthCents > plan.monthlyCents -> BudgetState.OVER
            plan.weekly && thisWeek.leftCents < 0 -> BudgetState.OVER_THIS_WEEK
            else -> BudgetState.ON_TRACK
        }

    /** The number that matters: left this week for a weekly budget, left this month for the others. */
    val leftCents: Long get() = if (plan.weekly) thisWeek.leftCents else leftThisMonthCents
}

object Budgets {
    val WEEK_STARTS: DayOfWeek = DayOfWeek.MONDAY

    fun weekStart(day: LocalDate): LocalDate = day.with(TemporalAdjusters.previousOrSame(WEEK_STARTS))

    /**
     * How [plan] stands on [today], from [spends] (any categories; others are ignored).
     *
     * A week's allowance is what was left of the month's budget at the start of the week, times the
     * share of the month's remaining days that the week covers. Spending more one week leaves less
     * for the weeks after it, and spending less leaves more; once the month's budget is used up the
     * allowance is zero.
     */
    fun status(plan: BudgetPlan, spends: List<Spend>, today: LocalDate): BudgetStatus {
        val mine = spends.filter { it.categoryId == plan.categoryId }
        fun spent(from: LocalDate, to: LocalDate): Long =
            if (to.isBefore(from)) 0 else mine.filter { !it.date.isBefore(from) && !it.date.isAfter(to) }.sumOf { it.amountCents }

        fun part(from: LocalDate, to: LocalDate): WeekPart {
            val m = YearMonth.from(from)
            val leftAtStart = maxOf(0L, plan.monthlyCents - spent(m.atDay(1), from.minusDays(1)))
            val days = ChronoUnit.DAYS.between(from, to) + 1
            val daysToMonthEnd = ChronoUnit.DAYS.between(from, m.atEndOfMonth()) + 1
            // Rounded down, so the allowances of a month never add up to more than its budget.
            return WeekPart(from, to, leftAtStart * days / daysToMonthEnd, spent(from, to))
        }

        val month = YearMonth.from(today)
        val start = weekStart(today)
        val end = start.plusDays(6)
        val thisWeek = part(maxOf(start, month.atDay(1)), minOf(end, month.atEndOfMonth()))
        val nextPart = if (end.isAfter(month.atEndOfMonth())) part(month.plusMonths(1).atDay(1), end) else null
        return BudgetStatus(
            plan = plan,
            today = today,
            spentThisMonthCents = spent(month.atDay(1), month.atEndOfMonth()),
            paceCents = plan.monthlyCents * today.dayOfMonth / month.lengthOfMonth(),
            thisWeek = thisWeek,
            nextPart = nextPart,
        )
    }

    /**
     * A starting amount for a new budget: the average spent in the category over the last three
     * whole months that the app has data for, rounded up to five euros. Null without such months.
     */
    fun suggest(categoryId: Long, spends: List<Spend>, monthsWithData: Set<YearMonth>, today: LocalDate): Long? {
        val months = (1L..3L).map { YearMonth.from(today).minusMonths(it) }.filter { it in monthsWithData }
        if (months.isEmpty()) return null
        val total = spends.filter { it.categoryId == categoryId && YearMonth.from(it.date) in months }.sumOf { it.amountCents }
        val average = total / months.size
        if (average <= 0) return null
        return (average + 499) / 500 * 500
    }

    /** Whether a new budget for this category is planned by the week: not for things paid once a month. */
    fun weeklyByDefault(name: String, group: Group): Boolean =
        group !in setOf(Group.HOUSING, Group.ADMIN, Group.EDUCATION) && !name.contains("subscription", ignoreCase = true)

    /** One line for a notification or a message, such as "€38.06 left this week". */
    fun headline(s: BudgetStatus): String = when {
        s.state == BudgetState.OVER -> "${Money.format(-s.leftThisMonthCents)} over the ${monthName(s.month)} budget"
        s.plan.weekly && s.thisWeek.leftCents < 0 -> "${Money.format(-s.thisWeek.leftCents)} over this week"
        s.plan.weekly -> "${Money.format(s.thisWeek.leftCents)} left ${weekWords(s)}"
        else -> "${Money.format(s.leftThisMonthCents)} left in ${monthName(s.month)}"
    }

    /** "this week", or "until the end of November" when the week runs on into the next month. */
    fun weekWords(s: BudgetStatus): String = if (s.nextPart != null) "until the end of ${monthName(s.month)}" else "this week"

    fun monthName(m: YearMonth): String = m.month.getDisplayName(TextStyle.FULL, Locale.ENGLISH)
}
