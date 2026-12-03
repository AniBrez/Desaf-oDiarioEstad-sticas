package app.wheremyeurosgo.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.Savings
import androidx.compose.material.icons.rounded.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import app.wheremyeurosgo.data.CategoryEntity
import app.wheremyeurosgo.domain.BudgetState
import app.wheremyeurosgo.domain.BudgetStatus
import app.wheremyeurosgo.domain.Budgets
import app.wheremyeurosgo.domain.Money
import app.wheremyeurosgo.ui.AppCard
import app.wheremyeurosgo.ui.BudgetCandidate
import app.wheremyeurosgo.ui.BudgetRow
import app.wheremyeurosgo.ui.BudgetsState
import app.wheremyeurosgo.ui.CategoryBadge
import app.wheremyeurosgo.ui.OverviewState
import app.wheremyeurosgo.ui.SectionTitle
import app.wheremyeurosgo.ui.theme.LocalChartColors
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

private val dayMonth = DateTimeFormatter.ofPattern("d MMM", Locale.ENGLISH)

/** "1–6 Dec", or "30 Nov" for a single day. */
internal fun dayRange(from: LocalDate, to: LocalDate): String = when {
    from == to -> from.format(dayMonth)
    from.month == to.month -> "${from.dayOfMonth}–${to.format(dayMonth)}"
    else -> "${from.format(dayMonth)} – ${to.format(dayMonth)}"
}

@Composable
fun BudgetsScreen(
    state: BudgetsState,
    categories: Map<Long, CategoryEntity>,
    notesOn: Boolean,
    notesAllowed: Boolean,
    onNotes: (Boolean) -> Unit,
    onAllowNotes: () -> Unit,
    onSave: (categoryId: Long, monthlyCents: Long, weekly: Boolean) -> Unit,
    onRemove: (categoryId: Long) -> Unit,
    contentPadding: PaddingValues,
) {
    var editingId by rememberSaveable { mutableStateOf<Long?>(null) }
    var choosing by rememberSaveable { mutableStateOf(false) }

    LazyColumn(
        contentPadding = PaddingValues(
            start = 16.dp, end = 16.dp,
            top = contentPadding.calculateTopPadding() + 8.dp,
            bottom = contentPadding.calculateBottomPadding() + 24.dp,
        ),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Column(Modifier.padding(start = 4.dp, top = 8.dp, bottom = 4.dp)) {
                Text("Budgets", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                Text(OverviewState.monthTitle(state.month), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
            }
        }
        if (state.all.isEmpty()) {
            item { EmptyBudgets { choosing = true } }
        } else {
            item { BudgetHero(state) }
            if (state.weekly.isNotEmpty()) {
                item {
                    val week = state.weekly.first().status.thisWeek
                    SectionHeader("This week", dayRange(week.from, week.to))
                }
                state.weekly.forEach { row -> item(key = "w${row.category.id}") { BudgetCard(row) { editingId = row.category.id } } }
            }
            if (state.monthly.isNotEmpty()) {
                item { SectionHeader("This month", "${state.all.first().status.daysLeftInMonth} days left in ${Budgets.monthName(state.month)}") }
                state.monthly.forEach { row -> item(key = "m${row.category.id}") { BudgetCard(row) { editingId = row.category.id } } }
            }
            if (state.candidates.isNotEmpty()) {
                item {
                    OutlinedButton(onClick = { choosing = true }, modifier = Modifier.fillMaxWidth()) {
                        Icon(Icons.Rounded.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(8.dp))
                        Text("Add a budget")
                    }
                }
            }
            item { NotesCard(notesOn, notesAllowed, onNotes, onAllowNotes) }
        }
        item { HowItWorks() }
    }

    if (choosing) {
        ChooseCategoryDialog(
            candidates = state.candidates,
            onChoose = {
                choosing = false
                editingId = it
            },
            onDismiss = { choosing = false },
        )
    }
    editingId?.let { id ->
        val row = state.all.firstOrNull { it.category.id == id }
        val candidate = state.candidate(id)
        val category = row?.category ?: candidate?.category ?: categories[id]
        if (category == null) {
            editingId = null
        } else {
            BudgetDialog(
                category = category,
                existing = row?.status,
                candidate = candidate,
                onSave = { cents, weekly ->
                    onSave(id, cents, weekly)
                    editingId = null
                },
                onRemove = {
                    onRemove(id)
                    editingId = null
                },
                onDismiss = { editingId = null },
            )
        }
    }
}

@Composable
private fun SectionHeader(title: String, detail: String) {
    Row(Modifier.fillMaxWidth().padding(start = 4.dp, end = 4.dp, top = 4.dp), verticalAlignment = Alignment.Bottom) {
        Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
        Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun BudgetHero(state: BudgetsState) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(24.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer),
    ) {
        Column(Modifier.padding(20.dp)) {
            val onContainer = MaterialTheme.colorScheme.onPrimaryContainer
            if (state.weekly.isNotEmpty()) {
                val s = state.weekly.first().status
                Text(
                    if (s.nextPart != null) "You can still spend, until the end of ${Budgets.monthName(state.month)}" else "You can still spend this week",
                    style = MaterialTheme.typography.titleSmall,
                    color = onContainer.copy(alpha = 0.8f),
                )
                Text(Money.format(state.weeklyLeftCents), style = MaterialTheme.typography.displaySmall, fontWeight = FontWeight.SemiBold, color = onContainer)
                Text(
                    state.weekly.singleOrNull()?.let { "on ${it.category.name}" } ?: "across your ${state.weekly.size} weekly budgets",
                    style = MaterialTheme.typography.bodyMedium,
                    color = onContainer,
                )
                Spacer(Modifier.height(10.dp))
            }
            val left = state.totalBudgetCents - state.totalSpentCents
            Text(
                if (left >= 0) {
                    "${Money.formatWhole(left)} left of the ${Money.formatWhole(state.totalBudgetCents)} budgeted for ${Budgets.monthName(state.month)}"
                } else {
                    "${Money.formatWhole(-left)} over the ${Money.formatWhole(state.totalBudgetCents)} budgeted for ${Budgets.monthName(state.month)}"
                },
                style = if (state.weekly.isEmpty()) MaterialTheme.typography.titleMedium else MaterialTheme.typography.bodyMedium,
                color = onContainer,
            )
        }
    }
}

/** A budget: the amount you can still spend, a bar of what's used, and the month alongside. */
@Composable
private fun BudgetCard(row: BudgetRow, onClick: () -> Unit) {
    val s = row.status
    val chart = LocalChartColors.current
    val weekly = s.plan.weekly
    val overMonth = s.state == BudgetState.OVER
    val over = s.state != BudgetState.ON_TRACK
    // A weekly budget shows the week, unless the month's budget is already used up: then the month.
    val showWeek = weekly && !overMonth
    val spent = if (showWeek) s.thisWeek.spentCents else s.spentThisMonthCents
    val of = if (showWeek) s.thisWeek.allowanceCents else s.plan.monthlyCents
    val left = if (showWeek) s.thisWeek.leftCents else s.leftThisMonthCents
    AppCard(Modifier.clickable(onClick = onClick)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            CategoryBadge(row.category)
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(row.category.name, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                Text(
                    if (weekly) "${Money.formatWhole(s.plan.monthlyCents)} a month · weekly" else "${Money.formatWhole(s.plan.monthlyCents)} a month",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Column(horizontalAlignment = Alignment.End) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (over) {
                        Icon(Icons.Rounded.Warning, contentDescription = null, tint = chart.bad, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                    }
                    Text(
                        Money.format(if (left < 0) -left else left),
                        style = MaterialTheme.typography.titleLarge,
                        fontWeight = FontWeight.SemiBold,
                        color = if (over) chart.bad else MaterialTheme.colorScheme.onSurface,
                    )
                }
                Text(
                    when {
                        overMonth -> "over the ${Budgets.monthName(s.month)} budget"
                        left < 0 -> "over this week"
                        weekly -> "left ${Budgets.weekWords(s)}"
                        else -> "left this month"
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = if (over) chart.bad else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Spacer(Modifier.height(12.dp))
        UsageBar(spent, of, chart.of(row.category.group), chart.bad)
        Spacer(Modifier.height(8.dp))
        Text(detailLine(s), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

internal fun detailLine(s: BudgetStatus): String = buildString {
    val month = Budgets.monthName(s.month)
    val week = dayRange(s.thisWeek.from, s.thisWeek.to)
    when {
        s.state == BudgetState.OVER -> {
            append("${Money.formatWhole(s.spentThisMonthCents)} of ${Money.formatWhole(s.plan.monthlyCents)} spent in $month")
            if (s.plan.weekly) append(", ${Money.formatWhole(s.thisWeek.spentCents)} of it $week. Nothing left until the 1st.") else append(".")
        }
        s.plan.weekly -> {
            append("${Money.formatWhole(s.thisWeek.spentCents)} of ${Money.formatWhole(s.thisWeek.allowanceCents)} spent $week. ")
            append("${Money.formatWhole(s.leftThisMonthCents)} left in $month.")
            if (s.thisWeek.leftCents < 0) append(" The weeks after this one get a little less.")
        }
        else -> {
            append("${Money.formatWhole(s.spentThisMonthCents)} of ${Money.formatWhole(s.plan.monthlyCents)} spent in $month, ")
            append(if (s.daysLeftInMonth == 1) "last day" else "${s.daysLeftInMonth} days to go")
        }
    }
    if (s.plan.weekly) s.nextPart?.let { append(" Then ${Money.formatWhole(it.leftCents)} for ${dayRange(it.from, it.to)}.") }
}

/** What's used of an amount, as a bar. Past the amount it fills completely in the "over" colour. */
@Composable
private fun UsageBar(spent: Long, of: Long, color: Color, overColor: Color) {
    val fraction = when {
        of <= 0 -> if (spent > 0) 1f else 0f
        else -> (spent.toFloat() / of).coerceIn(0f, 1f)
    }
    val over = spent > of
    val track = MaterialTheme.colorScheme.surfaceContainerHighest
    Box(
        Modifier
            .fillMaxWidth()
            .height(8.dp)
            .clip(RoundedCornerShape(4.dp))
            .background(track)
            .semantics { contentDescription = "${Money.formatWhole(spent)} of ${Money.formatWhole(of)} used" },
    ) {
        if (fraction > 0f) {
            Box(
                Modifier
                    .fillMaxWidth(fraction)
                    .fillMaxHeight()
                    .clip(RoundedCornerShape(4.dp))
                    .background(if (over) overColor else color),
            )
        }
    }
}

@Composable
private fun EmptyBudgets(onAdd: () -> Unit) {
    AppCard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Rounded.Savings, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
            Spacer(Modifier.width(10.dp))
            Text("Set a budget", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
        }
        Spacer(Modifier.height(8.dp))
        Text(
            "Give a category a monthly amount, such as groceries or eating out. The app then tells you, every week, how much you can still spend on it, counting what you've already bought.",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(12.dp))
        Button(onClick = onAdd) { Text("Add a budget") }
    }
}

@Composable
private fun NotesCard(on: Boolean, allowed: Boolean, onNotes: (Boolean) -> Unit, onAllow: () -> Unit) {
    AppCard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Rounded.NotificationsActive, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text("A note after each payment", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                Text(
                    "When a payment is recorded, a notification says what's left of its budget.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Spacer(Modifier.width(8.dp))
            Switch(on, onNotes)
        }
        if (on && !allowed) {
            Spacer(Modifier.height(10.dp))
            Text(
                "Android isn't letting My Euros show notifications yet.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.height(6.dp))
            FilledTonalButton(onClick = onAllow) { Text("Allow notifications") }
        }
    }
}

@Composable
private fun HowItWorks() {
    AppCard {
        SectionTitle("How the weekly amount is worked out")
        Spacer(Modifier.height(6.dp))
        Text(
            "At the start of each week (Monday), what's left of the month's budget is spread evenly over the days left in the month, and this week gets its days' share. " +
                "What you spend this week comes off it. Spend more one week and the weeks after get a little less; spend less and they get more. " +
                "A week that runs into the next month is split: its last days are paid from the next month's budget.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(6.dp))
        Text(
            "Purchases count in the category they are in now: move one, and the amounts follow.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun ChooseCategoryDialog(candidates: List<BudgetCandidate>, onChoose: (Long) -> Unit, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Budget for…") },
        text = {
            Column(Modifier.heightIn(max = 420.dp).verticalScroll(rememberScrollState())) {
                candidates.forEachIndexed { i, c ->
                    if (i > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    Row(
                        Modifier.fillMaxWidth().clickable { onChoose(c.category.id) }.padding(vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        CategoryBadge(c.category, size = 32)
                        Spacer(Modifier.width(12.dp))
                        Text(c.category.name, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                        c.suggestedCents?.let {
                            Text("~${Money.formatWhole(it)}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

@Composable
private fun BudgetDialog(
    category: CategoryEntity,
    existing: BudgetStatus?,
    candidate: BudgetCandidate?,
    onSave: (Long, Boolean) -> Unit,
    onRemove: () -> Unit,
    onDismiss: () -> Unit,
) {
    val start = existing?.plan?.monthlyCents ?: candidate?.suggestedCents
    var amountText by rememberSaveable(category.id) { mutableStateOf(start?.let { Money.toInput(it).removeSuffix(".00") } ?: "") }
    var weekly by rememberSaveable(category.id) { mutableStateOf(existing?.plan?.weekly ?: candidate?.weeklyByDefault ?: true) }
    val cents = Money.parse(amountText)?.takeIf { it > 0 }
    AlertDialog(
        onDismissRequest = onDismiss,
        icon = { CategoryBadge(category) },
        title = { Text(category.name) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedTextField(
                    amountText, { amountText = it },
                    label = { Text("Each month") },
                    prefix = { Text("€ ") },
                    isError = amountText.isNotBlank() && cents == null,
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    modifier = Modifier.fillMaxWidth(),
                )
                candidate?.suggestedCents?.let {
                    Text(
                        "You've spent about ${Money.formatWhole(it)} a month on this lately.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Plan it week by week", style = MaterialTheme.typography.bodyLarge)
                        Text(
                            if (weekly && cents != null) {
                                "About ${Money.formatWhole(cents * 12 / 52)} a week, adjusted as you spend"
                            } else {
                                "For things you buy every week, like groceries or eating out"
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Spacer(Modifier.width(8.dp))
                    Switch(weekly, { weekly = it })
                }
            }
        },
        confirmButton = { Button(onClick = { cents?.let { onSave(it, weekly) } }, enabled = cents != null) { Text("Save") } },
        dismissButton = {
            Row {
                if (existing != null) TextButton(onClick = onRemove) { Text("Remove", color = MaterialTheme.colorScheme.error) }
                TextButton(onClick = onDismiss) { Text("Cancel") }
            }
        },
    )
}
