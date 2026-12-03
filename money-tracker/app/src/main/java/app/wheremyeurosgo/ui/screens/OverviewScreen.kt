package app.wheremyeurosgo.ui.screens

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.TrendingDown
import androidx.compose.material.icons.automirrored.rounded.TrendingUp
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.KeyboardArrowUp
import androidx.compose.material.icons.rounded.Warning
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import app.wheremyeurosgo.data.CategoryEntity
import app.wheremyeurosgo.data.TransactionEntity
import app.wheremyeurosgo.domain.BudgetState
import app.wheremyeurosgo.domain.Budgets
import app.wheremyeurosgo.domain.Group
import app.wheremyeurosgo.domain.Money
import app.wheremyeurosgo.ui.AppCard
import app.wheremyeurosgo.ui.BudgetRow
import app.wheremyeurosgo.ui.Dot
import app.wheremyeurosgo.ui.GroupShare
import app.wheremyeurosgo.ui.MonthSwitcher
import app.wheremyeurosgo.ui.OverviewState
import app.wheremyeurosgo.ui.SectionTitle
import app.wheremyeurosgo.ui.TransactionRow
import app.wheremyeurosgo.ui.charts.MonthlyBarChart
import app.wheremyeurosgo.ui.charts.SpendingDonut
import app.wheremyeurosgo.ui.theme.LocalChartColors
import app.wheremyeurosgo.update.AppRelease
import app.wheremyeurosgo.update.UpdateState
import java.time.YearMonth
import kotlin.math.roundToInt

@Composable
fun OverviewScreen(
    state: OverviewState,
    categories: Map<Long, CategoryEntity>,
    onShiftMonth: (Long) -> Unit,
    onSelectMonth: (YearMonth) -> Unit,
    onOpen: (TransactionEntity) -> Unit,
    onSeeAll: () -> Unit,
    onReview: () -> Unit,
    onAddCash: () -> Unit,
    onSetup: () -> Unit,
    contentPadding: PaddingValues,
    weekBudgets: List<BudgetRow> = emptyList(),
    onBudgets: () -> Unit = {},
    update: UpdateState = UpdateState.Idle,
    onUpdate: (AppRelease) -> Unit = {},
    onUpdateDetails: () -> Unit = {},
) {
    var highlighted by rememberSaveable(state.month) { mutableStateOf<Group?>(null) }
    LazyColumn(
        contentPadding = PaddingValues(
            start = 16.dp, end = 16.dp,
            top = contentPadding.calculateTopPadding() + 8.dp,
            bottom = contentPadding.calculateBottomPadding() + 88.dp,
        ),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Column {
                Text("Where my euros go", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(start = 4.dp))
                MonthSwitcher(state.month, onShiftMonth, canGoForward = state.month < YearMonth.from(state.today), modifier = Modifier.padding(top = 2.dp))
            }
        }
        if (update.release != null) item { UpdateBanner(update, onUpdate, onUpdateDetails) }
        item { HeroCard(state) }
        if (state.isCurrentMonth && weekBudgets.isNotEmpty()) item { WeekBudgetsCard(weekBudgets, onBudgets) }
        if (state.reviewCount > 0) item { ReviewBanner(state.reviewCount, onReview) }
        if (!state.hasData) item { WelcomeCard(onSetup, onAddCash) }
        item {
            AppCard {
                SectionTitle("Month by month")
                Text("Tap a month to look at it", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Spacer(Modifier.height(12.dp))
                MonthlyBarChart(state.bars, state.month, onSelectMonth)
                Spacer(Modifier.height(10.dp))
                GroupLegend(state.bars.flatMap { it.byGroup.filter { e -> e.value > 0 }.keys }.toSet())
                state.averageCents?.let {
                    Spacer(Modifier.height(8.dp))
                    Text(
                        "On average ${Money.formatWhole(it)} a month over the last ${state.averageMonths} complete months shown",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        item {
            AppCard {
                SectionTitle("Where it went")
                Text("Tap a piece or a row to see its categories", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Spacer(Modifier.height(12.dp))
                if (state.groups.isEmpty()) {
                    Text("Nothing spent in ${OverviewState.monthName(state.month)} yet.", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                } else {
                    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                        SpendingDonut(state, highlighted, { highlighted = it }, Modifier.widthIn(max = 210.dp).fillMaxWidth(0.62f))
                    }
                    Spacer(Modifier.height(14.dp))
                    state.groups.forEach { g ->
                        GroupRow(g, expanded = highlighted == g.group, onClick = { highlighted = if (highlighted == g.group) null else g.group })
                    }
                }
            }
        }
        if (state.recent.isNotEmpty()) {
            item {
                AppCard {
                    SectionTitle("Latest in ${OverviewState.monthName(state.month)}") {
                        TextButton(onClick = onSeeAll) { Text("See all") }
                    }
                    state.recent.forEach { t -> TransactionRow(t, t.categoryId?.let(categories::get), onClick = { onOpen(t) }) }
                }
            }
        }
    }
}

@Composable
private fun HeroCard(state: OverviewState) {
    val chart = LocalChartColors.current
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(24.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer),
    ) {
        Column(Modifier.padding(20.dp)) {
            Text(
                if (state.isCurrentMonth) "Spent so far this month" else "Spent in ${OverviewState.monthName(state.month)}",
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.onPrimaryContainer.copy(alpha = 0.8f),
            )
            Text(
                Money.format(state.total),
                style = MaterialTheme.typography.displaySmall,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onPrimaryContainer,
            )
            state.comparison?.let { c ->
                Spacer(Modifier.height(6.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    val less = c.deltaCents <= 0
                    Icon(
                        if (less) Icons.AutoMirrored.Rounded.TrendingDown else Icons.AutoMirrored.Rounded.TrendingUp,
                        contentDescription = null,
                        tint = if (less) chart.good else chart.bad,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(Modifier.width(6.dp))
                    Text(c.text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onPrimaryContainer)
                }
            }
        }
    }
}

/** What's left this week of each weekly budget; the whole story is a tap away. */
@Composable
private fun WeekBudgetsCard(rows: List<BudgetRow>, onOpen: () -> Unit) {
    val chart = LocalChartColors.current
    AppCard(Modifier.clickable(onClick = onOpen)) {
        val s = rows.first().status
        SectionTitle(if (s.nextPart != null) "Until the end of ${Budgets.monthName(s.month)} you can spend" else "This week you can spend") {
            TextButton(onClick = onOpen) { Text("Budgets") }
        }
        rows.forEach { row ->
            val st = row.status
            val over = st.state != BudgetState.ON_TRACK
            val overMonth = st.state == BudgetState.OVER
            val left = if (overMonth) st.leftThisMonthCents else st.thisWeek.leftCents
            Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Dot(chart.of(row.category.group))
                Spacer(Modifier.width(10.dp))
                Text(row.category.name, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                if (over) {
                    Icon(Icons.Rounded.Warning, contentDescription = null, tint = chart.bad, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(4.dp))
                }
                Text(
                    when {
                        overMonth -> "${Money.format(-left)} over the month"
                        left < 0 -> "${Money.format(-left)} over"
                        else -> Money.format(left)
                    },
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = if (over) chart.bad else MaterialTheme.colorScheme.onSurface,
                )
            }
        }
    }
}

@Composable
private fun ReviewBanner(count: Int, onReview: () -> Unit) {
    Card(
        modifier = Modifier.fillMaxWidth().clickable(onClick = onReview),
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.tertiaryContainer),
    ) {
        Row(Modifier.padding(horizontal = 18.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Rounded.AutoAwesome, contentDescription = null, tint = MaterialTheme.colorScheme.onTertiaryContainer)
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    if (count == 1) "1 purchase needs a category" else "$count purchases need a category",
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.onTertiaryContainer,
                )
                Text("Each one you sort teaches the app", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onTertiaryContainer.copy(alpha = 0.8f))
            }
            FilledTonalButton(onClick = onReview) { Text("Sort") }
        }
    }
}

@Composable
private fun WelcomeCard(onSetup: () -> Unit, onAddCash: () -> Unit) {
    AppCard {
        SectionTitle("Let's get started")
        Spacer(Modifier.height(6.dp))
        Text(
            "Turn on automatic recording for Google Wallet and ABN AMRO payments, bring in your ABN AMRO history or your " +
                "spending CSV, or add a cash purchase.",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(12.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = onSetup) { Text("Set up") }
            OutlinedButton(onClick = onAddCash) { Text("Add cash") }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun GroupLegend(groups: Set<Group>) {
    val chart = LocalChartColors.current
    FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Group.spending.filter { it in groups }.forEach { g ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Dot(chart.of(g))
                Spacer(Modifier.width(5.dp))
                Text(g.label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

@Composable
private fun GroupRow(g: GroupShare, expanded: Boolean, onClick: () -> Unit) {
    val chart = LocalChartColors.current
    val color = chart.of(g.group)
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(if (expanded) MaterialTheme.colorScheme.surfaceContainer else MaterialTheme.colorScheme.surfaceContainerLowest)) {
        Row(
            Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 10.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Dot(color, 12)
            Spacer(Modifier.width(10.dp))
            Text(g.group.label, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
            Text(Money.format(g.cents), style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
            Text(
                "${(g.share * 100).roundToInt()}%",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.width(44.dp).padding(start = 8.dp),
            )
            Icon(if (expanded) Icons.Rounded.KeyboardArrowUp else Icons.Rounded.KeyboardArrowDown, contentDescription = if (expanded) "Hide categories" else "Show categories", tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        AnimatedVisibility(expanded) {
            Column(Modifier.padding(start = 32.dp, end = 12.dp, bottom = 12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                g.categories.forEach { c ->
                    Column {
                        Row {
                            Text(c.category?.name ?: "Uncategorized", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f))
                            Text(Money.format(c.cents), style = MaterialTheme.typography.bodyMedium)
                        }
                        Spacer(Modifier.height(4.dp))
                        Box(Modifier.fillMaxWidth().height(4.dp).clip(RoundedCornerShape(2.dp)).background(MaterialTheme.colorScheme.outlineVariant)) {
                            Box(Modifier.fillMaxWidth(c.shareOfGroup.toFloat().coerceIn(0f, 1f)).height(4.dp).clip(RoundedCornerShape(2.dp)).background(color))
                        }
                    }
                }
            }
        }
    }
}
