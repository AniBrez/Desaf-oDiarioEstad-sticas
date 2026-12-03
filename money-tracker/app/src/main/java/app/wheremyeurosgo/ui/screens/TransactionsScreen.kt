package app.wheremyeurosgo.ui.screens

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.AssistChip
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import app.wheremyeurosgo.data.CategoryEntity
import app.wheremyeurosgo.data.TransactionEntity
import app.wheremyeurosgo.domain.Money
import app.wheremyeurosgo.ui.CategoryIcons
import app.wheremyeurosgo.ui.MonthSwitcher
import app.wheremyeurosgo.ui.TransactionRow
import app.wheremyeurosgo.ui.dayLabel
import app.wheremyeurosgo.ui.theme.LocalChartColors
import java.time.LocalDate
import java.time.YearMonth

@Composable
fun TransactionsScreen(
    transactions: List<TransactionEntity>,
    categories: Map<Long, CategoryEntity>,
    month: YearMonth,
    today: LocalDate,
    onShiftMonth: (Long) -> Unit,
    reviewOnly: Boolean,
    onReviewOnly: (Boolean) -> Unit,
    onOpen: (TransactionEntity) -> Unit,
    onQuickLabel: (TransactionEntity, Long) -> Unit,
    contentPadding: PaddingValues,
) {
    var query by rememberSaveable { mutableStateOf("") }
    val reviewCount = transactions.count { it.needsReview }
    val shown = remember(transactions, categories, month, query, reviewOnly) {
        val q = query.trim().lowercase()
        when {
            q.isNotEmpty() -> transactions.filter { t ->
                t.merchant.lowercase().contains(q) || t.note.lowercase().contains(q) ||
                    (t.categoryId?.let(categories::get)?.name?.lowercase()?.contains(q) == true) ||
                    Money.format(t.amountCents).contains(q)
            }
            reviewOnly -> transactions.filter { it.needsReview }
            else -> transactions.filter { YearMonth.from(it.date) == month }
        }
    }
    // The categories you use most, offered as one-tap answers when sorting.
    val usual = remember(transactions, categories) {
        transactions.filter { !it.needsReview }.groupingBy { it.categoryId }.eachCount()
            .entries.sortedByDescending { it.value }.mapNotNull { it.key?.let(categories::get) }.take(6)
    }

    LazyColumn(
        contentPadding = PaddingValues(
            start = 16.dp, end = 16.dp,
            top = contentPadding.calculateTopPadding() + 8.dp,
            bottom = contentPadding.calculateBottomPadding() + 88.dp,
        ),
    ) {
        item {
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                modifier = Modifier.fillMaxWidth(),
                placeholder = { Text("Search all purchases") },
                leadingIcon = { Icon(Icons.Rounded.Search, contentDescription = null) },
                trailingIcon = {
                    if (query.isNotEmpty()) IconButton(onClick = { query = "" }) { Icon(Icons.Rounded.Close, contentDescription = "Clear search") }
                },
                singleLine = true,
                shape = RoundedCornerShape(16.dp),
            )
        }
        item {
            Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(selected = !reviewOnly, onClick = { onReviewOnly(false) }, label = { Text("By month") })
                FilterChip(selected = reviewOnly, onClick = { onReviewOnly(true) }, label = { Text("Needs a category ($reviewCount)") })
            }
        }
        if (query.isBlank() && !reviewOnly) {
            item { MonthSwitcher(month, onShiftMonth, canGoForward = month < YearMonth.from(today)) }
        }
        item {
            // Counted as on the overview: income, transfers and cash withdrawals are not spending.
            val spent = shown.filter { t -> t.categoryId?.let(categories::get)?.group?.countsAsSpending != false }.sumOf { it.amountCents }
            Text(
                when {
                    shown.isEmpty() && reviewOnly -> "All sorted. Nice."
                    shown.isEmpty() -> "Nothing here."
                    else -> "${shown.size} ${if (shown.size == 1) "transaction" else "transactions"} · ${Money.format(spent)} spent"
                },
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(start = 6.dp, top = 8.dp, bottom = 4.dp),
            )
        }
        var lastDay: LocalDate? = null
        shown.forEach { t ->
            if (t.date != lastDay) {
                lastDay = t.date
                item(key = "day-${t.date}") {
                    Text(
                        dayLabel(t.date, today),
                        style = MaterialTheme.typography.labelLarge,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(start = 6.dp, top = 14.dp, bottom = 2.dp),
                    )
                }
            }
            item(key = t.id) {
                Column {
                    TransactionRow(t, t.categoryId?.let(categories::get), onClick = { onOpen(t) })
                    if (reviewOnly && t.needsReview) QuickLabels(usual) { onQuickLabel(t, it.id) }
                }
            }
        }
    }
}

@Composable
private fun QuickLabels(usual: List<CategoryEntity>, onPick: (CategoryEntity) -> Unit) {
    if (usual.isEmpty()) return
    val chart = LocalChartColors.current
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(start = 58.dp, bottom = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        usual.forEach { c ->
            AssistChip(
                onClick = { onPick(c) },
                label = { Text(c.name) },
                leadingIcon = { Icon(CategoryIcons.of(c.name, c.group), contentDescription = null, tint = chart.of(c.group), modifier = Modifier.size(18.dp)) },
            )
        }
    }
    Spacer(Modifier.height(2.dp))
}
