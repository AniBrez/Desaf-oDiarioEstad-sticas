package app.wheremyeurosgo.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.rounded.AccountBalance
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.Payments
import androidx.compose.material.icons.rounded.PhoneAndroid
import androidx.compose.material.icons.rounded.Wallet
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.wheremyeurosgo.data.CategoryEntity
import app.wheremyeurosgo.data.Source
import app.wheremyeurosgo.data.TransactionEntity
import app.wheremyeurosgo.domain.Group
import app.wheremyeurosgo.domain.Money
import app.wheremyeurosgo.ui.theme.LocalChartColors
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.util.Locale

@Composable
fun AppCard(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Card(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLowest),
    ) {
        Column(Modifier.padding(18.dp), content = content)
    }
}

@Composable
fun SectionTitle(text: String, modifier: Modifier = Modifier, trailing: @Composable (() -> Unit)? = null) {
    Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(text, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
        trailing?.invoke()
    }
}

@Composable
fun MonthSwitcher(month: YearMonth, onShift: (Long) -> Unit, canGoForward: Boolean, modifier: Modifier = Modifier) {
    Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = { onShift(-1) }) { Icon(Icons.AutoMirrored.Rounded.KeyboardArrowLeft, contentDescription = "Previous month") }
        Text(OverviewState.monthTitle(month), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
        IconButton(onClick = { onShift(1) }, enabled = canGoForward) { Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, contentDescription = "Next month") }
    }
}

@Composable
fun CategoryBadge(category: CategoryEntity?, size: Int = 40) {
    val color = LocalChartColors.current.of(category?.group ?: Group.OTHER)
    Box(
        Modifier.size(size.dp).clip(CircleShape).background(color.copy(alpha = 0.16f)),
        contentAlignment = Alignment.Center,
    ) {
        Icon(CategoryIcons.of(category?.name, category?.group), contentDescription = null, tint = color, modifier = Modifier.size((size * 0.52f).dp))
    }
}

fun sourceIcon(source: Source): ImageVector = when (source) {
    Source.WALLET -> Icons.Rounded.Wallet
    Source.BANK_APP -> Icons.Rounded.PhoneAndroid
    Source.BANK_FILE -> Icons.Rounded.AccountBalance
    Source.CASH -> Icons.Rounded.Payments
    Source.MANUAL -> Icons.Rounded.Edit
    Source.HISTORY -> Icons.Rounded.History
}

@Composable
fun TransactionRow(tx: TransactionEntity, category: CategoryEntity?, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val chart = LocalChartColors.current
    Row(
        modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).clickable(onClick = onClick).padding(horizontal = 6.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        CategoryBadge(category)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(tx.merchant, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(sourceIcon(tx.source), contentDescription = tx.source.label, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(13.dp))
                Spacer(Modifier.width(4.dp))
                Text(
                    if (tx.needsReview) "Needs a look · ${category?.name ?: "Uncategorized"}" else category?.name ?: "Uncategorized",
                    style = MaterialTheme.typography.bodySmall,
                    color = if (tx.needsReview) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        Spacer(Modifier.width(8.dp))
        Text(
            Money.format(tx.amountCents, tx.currency),
            style = MaterialTheme.typography.bodyLarge,
            fontWeight = FontWeight.Medium,
            color = if (tx.amountCents < 0) chart.good else MaterialTheme.colorScheme.onSurface,
        )
    }
}

private val dayFormat = DateTimeFormatter.ofPattern("EEE d MMM", Locale.ENGLISH)
private val dayYearFormat = DateTimeFormatter.ofPattern("EEE d MMM yyyy", Locale.ENGLISH)

fun dayLabel(date: LocalDate, today: LocalDate): String = when (date) {
    today -> "Today"
    today.minusDays(1) -> "Yesterday"
    else -> if (date.year == today.year) date.format(dayFormat) else date.format(dayYearFormat)
}

/**
 * Categories as chips, grouped, each with its group's colour. [highlight] puts a few first
 * (the suggestion and the most used), so the usual choice is one tap away.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun CategoryPicker(
    categories: List<CategoryEntity>,
    selectedId: Long?,
    onSelect: (CategoryEntity) -> Unit,
    modifier: Modifier = Modifier,
) {
    val chart = LocalChartColors.current
    Column(modifier, verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Group.entries.forEach { g ->
            val inGroup = categories.filter { it.group == g }
            if (inGroup.isEmpty()) return@forEach
            Column {
                Text(g.label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    inGroup.forEach { c ->
                        val color = chart.of(g)
                        val sel = c.id == selectedId
                        FilterChip(
                            selected = sel,
                            onClick = { onSelect(c) },
                            label = { Text(c.name) },
                            leadingIcon = {
                                Icon(
                                    if (sel) Icons.Rounded.Check else CategoryIcons.of(c.name, c.group),
                                    contentDescription = null,
                                    tint = if (sel) MaterialTheme.colorScheme.onSecondaryContainer else color,
                                    modifier = Modifier.size(18.dp),
                                )
                            },
                            colors = FilterChipDefaults.filterChipColors(selectedContainerColor = color.copy(alpha = 0.22f)),
                        )
                    }
                }
            }
        }
    }
}

@Composable
fun Dot(color: Color, size: Int = 10) {
    Box(Modifier.size(size.dp).clip(RoundedCornerShape(3.dp)).background(color))
}
