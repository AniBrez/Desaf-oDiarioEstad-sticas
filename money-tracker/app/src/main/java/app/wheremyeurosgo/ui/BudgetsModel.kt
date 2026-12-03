package app.wheremyeurosgo.ui

import app.wheremyeurosgo.data.BudgetEntity
import app.wheremyeurosgo.data.CategoryEntity
import app.wheremyeurosgo.data.TransactionEntity
import app.wheremyeurosgo.domain.BudgetPlan
import app.wheremyeurosgo.domain.BudgetStatus
import app.wheremyeurosgo.domain.Budgets
import app.wheremyeurosgo.domain.DefaultCategories
import app.wheremyeurosgo.domain.Group
import app.wheremyeurosgo.domain.Spend
import java.time.LocalDate
import java.time.YearMonth

data class BudgetRow(val category: CategoryEntity, val status: BudgetStatus)

/** A category without a budget yet, with a starting amount from what you usually spend on it. */
data class BudgetCandidate(val category: CategoryEntity, val suggestedCents: Long?, val weeklyByDefault: Boolean)

/** Everything the budgets screen shows, worked out for today. */
data class BudgetsState(
    val today: LocalDate,
    val weekly: List<BudgetRow>,
    val monthly: List<BudgetRow>,
    val candidates: List<BudgetCandidate>,
) {
    val all: List<BudgetRow> get() = weekly + monthly
    val month: YearMonth get() = YearMonth.from(today)
    val totalBudgetCents: Long get() = all.sumOf { it.status.plan.monthlyCents }
    val totalSpentCents: Long get() = all.sumOf { it.status.spentThisMonthCents }

    /** Left this week across the weekly budgets, counting a budget that's over as nothing left. */
    val weeklyLeftCents: Long get() = weekly.sumOf { maxOf(0L, it.status.thisWeek.leftCents) }

    fun candidate(categoryId: Long): BudgetCandidate? = candidates.firstOrNull { it.category.id == categoryId }

    companion object {
        fun empty(today: LocalDate) = BudgetsState(today, emptyList(), emptyList(), emptyList())

        fun build(transactions: List<TransactionEntity>, categories: List<CategoryEntity>, budgets: List<BudgetEntity>, today: LocalDate): BudgetsState {
            val spends = transactions.map { Spend(it.date, it.amountCents, it.categoryId) }
            val byCategory = budgets.associateBy { it.categoryId }
            val ordered = categories.sortedWith(compareBy({ it.group.ordinal }, { it.sortOrder }, { it.name }))
            val rows = ordered.mapNotNull { c ->
                val b = byCategory[c.id] ?: return@mapNotNull null
                BudgetRow(c, Budgets.status(BudgetPlan(c.id, b.monthlyCents, b.weekly), spends, today))
            }
            val monthsWithData = transactions.map { YearMonth.from(it.date) }.toSet()
            val candidates = ordered
                .filter { it.group != Group.MONEY_MOVES && it.name != DefaultCategories.UNCATEGORIZED && it.id !in byCategory }
                .map { BudgetCandidate(it, Budgets.suggest(it.id, spends, monthsWithData, today), Budgets.weeklyByDefault(it.name, it.group)) }
                // The categories you spend most on first.
                .sortedWith(compareByDescending<BudgetCandidate> { it.suggestedCents ?: 0L })
            return BudgetsState(today, rows.filter { it.status.plan.weekly }, rows.filterNot { it.status.plan.weekly }, candidates)
        }
    }
}
