package app.wheremyeurosgo.ui.charts

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import app.wheremyeurosgo.domain.Group
import app.wheremyeurosgo.domain.Money
import app.wheremyeurosgo.domain.Stats
import app.wheremyeurosgo.ui.GroupShare
import app.wheremyeurosgo.ui.MonthBar
import app.wheremyeurosgo.ui.OverviewState
import app.wheremyeurosgo.ui.theme.LocalChartColors
import java.time.YearMonth
import java.time.format.TextStyle as JTextStyle
import java.util.Locale
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.sqrt

/**
 * Round gridline values (in cents) from 0 that cover [max] with as little empty space above it as
 * possible: steps of 1, 2, 2.5 or 5 times a power of ten, two to five of them, four preferred.
 */
internal fun niceTicks(max: Long): List<Long> {
    if (max <= 0) return listOf(0, 10_000)
    val euros = max / 100.0
    val mag = 10.0.pow(floor(log10(euros)))
    val candidates = listOf(0.1, 0.2, 0.25, 0.5, 1.0, 2.0, 2.5, 5.0, 10.0).map { it * mag }
        .map { step -> step to ceil(euros / step - 1e-9).toInt() }
        .filter { (_, n) -> n in 2..5 }
    val (step, n) = candidates.minWith(compareBy<Pair<Double, Int>> { (step, n) -> step * n }.thenBy { (_, n) -> abs(n - 4) })
    return (0..n).map { (it * step * 100).toLong() }
}

/**
 * Spending per month, stacked by group in the fixed group order, the picked month at full
 * strength and the others faded. Tap a month to pick it. A month far above the rest is cut off at
 * the top (with a break mark and its total) so the ordinary months stay readable.
 */
@Composable
fun MonthlyBarChart(
    bars: List<MonthBar>,
    selected: YearMonth,
    onSelect: (YearMonth) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = LocalChartColors.current
    val measurer = rememberTextMeasurer()
    val scheme = MaterialTheme.colorScheme
    val labelStyle = MaterialTheme.typography.labelSmall.copy(color = scheme.onSurfaceVariant)
    val selectedLabelStyle = labelStyle.copy(color = scheme.onSurface, fontWeight = FontWeight.SemiBold)
    val valueStyle = MaterialTheme.typography.labelMedium.copy(color = scheme.onSurface, fontWeight = FontWeight.SemiBold)
    val surface = scheme.surfaceContainerLowest
    val ticks = remember(bars) {
        val highest = bars.maxOfOrNull { it.total } ?: 0L
        val t = niceTicks(Stats.chartCeiling(bars.map { it.total }))
        // Only cut a bar off when it is well above the scale, not when it just pokes over.
        if (highest <= t.last() * 1.15) niceTicks(highest) else t
    }
    val description = remember(bars) {
        "Spending per month: " + bars.filter { it.total != 0L }.joinToString(", ") { "${it.month.month.getDisplayName(JTextStyle.SHORT, Locale.ENGLISH)} ${it.month.year} ${Money.formatWhole(it.total)}" }
    }

    Canvas(
        modifier
            .fillMaxWidth()
            .height(210.dp)
            .semantics { contentDescription = description }
            .pointerInput(bars) {
                detectTapGestures { p ->
                    val left = 44.dp.toPx()
                    val slot = (size.width - left) / bars.size
                    val i = ((p.x - left) / slot).toInt().coerceIn(0, bars.lastIndex)
                    onSelect(bars[i].month)
                }
            },
    ) {
        val top = 22.dp.toPx()
        val bottomLabels = 20.dp.toPx()
        val left = 44.dp.toPx()
        val plotH = size.height - top - bottomLabels
        val base = top + plotH
        val yMax = ticks.last().toFloat()
        fun y(cents: Long) = base - (cents / yMax) * plotH

        // Gridlines and their labels.
        for (t in ticks) {
            val yy = y(t)
            drawLine(if (t == 0L) colors.axis else colors.grid, Offset(left, yy), Offset(size.width, yy), strokeWidth = 1.dp.toPx())
            val layout = measurer.measure(Money.formatAxis(t), labelStyle)
            drawText(layout, topLeft = Offset(left - 6.dp.toPx() - layout.size.width, yy - layout.size.height / 2f))
        }

        val slot = (size.width - left) / bars.size
        val barW = minOf(slot * 0.62f, 26.dp.toPx())
        val gap = 2.dp.toPx()
        val radius = 4.dp.toPx()
        val narrow = slot < 30.dp.toPx()
        bars.forEachIndexed { i, bar ->
            val isSel = bar.month == selected
            val alpha = if (isSel) 1f else 0.45f
            val x = left + i * slot + (slot - barW) / 2
            val segs = Group.spending.mapNotNull { g -> bar.byGroup[g]?.takeIf { it > 0 }?.let { g to it } }
            val clipped = bar.total > yMax
            clipRect(left = 0f, top = top - 2.dp.toPx(), right = size.width, bottom = size.height) {
                var acc = 0L
                segs.forEachIndexed { j, (g, v) ->
                    val y0 = y(acc)
                    acc += v
                    val y1 = y(acc)
                    val isTop = j == segs.lastIndex
                    // A 2dp gap separates segments, cut from the upper one, but only where it is tall
                    // enough to keep most of itself: small amounts stay visible at their true height.
                    val full = y0 - y1
                    val h = if (j > 0 && full >= 3 * gap) full - gap else full
                    if (h <= 0f) return@forEachIndexed
                    val rect = Rect(x, y1, x + barW, y1 + h)
                    val path = Path().apply {
                        addRoundRect(
                            RoundRect(
                                rect,
                                topLeft = if (isTop && !clipped) CornerRadius(radius) else CornerRadius.Zero,
                                topRight = if (isTop && !clipped) CornerRadius(radius) else CornerRadius.Zero,
                            ),
                        )
                    }
                    drawPath(path, colors.of(g), alpha = alpha)
                }
            }
            if (clipped) {
                // A slanted break near the top of a bar that runs off the scale.
                val by = top + 10.dp.toPx()
                drawLine(surface, Offset(x - 2, by + 4.dp.toPx()), Offset(x + barW + 2, by - 2.dp.toPx()), strokeWidth = 3.dp.toPx())
            }
            if (isSel || clipped) {
                val layout = measurer.measure(Money.formatWhole(bar.total), if (isSel) valueStyle else labelStyle)
                val ty = (if (clipped) top else y(bar.total)) - layout.size.height - 3.dp.toPx()
                val tx = (x + barW / 2 - layout.size.width / 2).coerceIn(left, size.width - layout.size.width)
                drawText(layout, topLeft = Offset(tx, ty.coerceAtLeast(0f)))
            }
            val name = bar.month.month.getDisplayName(JTextStyle.SHORT, Locale.ENGLISH).let { if (narrow) it.take(1) else it }
            val label = measurer.measure(name, if (isSel) selectedLabelStyle else labelStyle)
            drawText(label, topLeft = Offset(x + barW / 2 - label.size.width / 2, base + 4.dp.toPx()))
        }
    }
}

/**
 * The month's spending by group as a ring, in the same colours as the bars. Tap a piece (or a
 * row in the list beside it) to fade the others and open that group's categories.
 */
@Composable
fun SpendingDonut(
    state: OverviewState,
    highlighted: Group?,
    onSelect: (Group?) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = LocalChartColors.current
    val measurer = rememberTextMeasurer()
    val scheme = MaterialTheme.colorScheme
    val totalStyle = MaterialTheme.typography.titleLarge.copy(color = scheme.onSurface, fontWeight = FontWeight.SemiBold)
    val subStyle: TextStyle = MaterialTheme.typography.bodySmall.copy(color = scheme.onSurfaceVariant)
    val groups: List<GroupShare> = state.groups
    val positiveTotal = groups.sumOf { it.cents }
    val description = "Share of spending by group: " + groups.joinToString(", ") { "${it.group.label} ${(it.share * 100).toInt()}%" }

    Canvas(
        modifier
            .aspectRatio(1f)
            .semantics { contentDescription = description }
            .pointerInput(groups) {
                detectTapGestures { p ->
                    val c = Offset(size.width / 2f, size.height / 2f)
                    val d = p - c
                    val r = sqrt(d.x * d.x + d.y * d.y)
                    val outer = minOf(size.width, size.height) / 2f
                    val inner = outer - 30.dp.toPx()
                    if (r < inner - 8.dp.toPx() || r > outer + 8.dp.toPx() || positiveTotal <= 0) {
                        onSelect(null)
                        return@detectTapGestures
                    }
                    var a = (atan2(d.y, d.x) * 180 / PI + 90).toFloat()
                    if (a < 0) a += 360f
                    var acc = 0f
                    for (g in groups) {
                        acc += (g.cents.toFloat() / positiveTotal) * 360f
                        if (a <= acc) {
                            onSelect(if (highlighted == g.group) null else g.group)
                            return@detectTapGestures
                        }
                    }
                }
            },
    ) {
        val stroke = 26.dp.toPx()
        val outer = size.minDimension / 2f
        val r = outer - stroke / 2
        val topLeft = Offset(center.x - r, center.y - r)
        val arcSize = Size(r * 2, r * 2)
        if (positiveTotal <= 0) {
            drawArc(colors.grid, 0f, 360f, false, topLeft, arcSize, style = Stroke(stroke))
        } else {
            val gapDeg = if (groups.size > 1) (2.dp.toPx() / outer) * 180f / PI.toFloat() else 0f
            var start = -90f
            for (g in groups) {
                val sweep = g.cents.toFloat() / positiveTotal * 360f
                val alpha = if (highlighted == null || highlighted == g.group) 1f else 0.3f
                if (sweep - gapDeg > 0.2f) {
                    drawArc(colors.of(g.group), start + gapDeg / 2, sweep - gapDeg, false, topLeft, arcSize, alpha = alpha, style = Stroke(stroke))
                }
                start += sweep
            }
        }
        val focus = groups.firstOrNull { it.group == highlighted }
        val big = measurer.measure(Money.formatWhole(focus?.cents ?: state.total), totalStyle)
        val small = measurer.measure(focus?.group?.label ?: OverviewState.monthName(state.month), subStyle)
        val h = big.size.height + small.size.height
        drawText(big, topLeft = Offset(center.x - big.size.width / 2, center.y - h / 2))
        drawText(small, topLeft = Offset(center.x - small.size.width / 2, center.y - h / 2 + big.size.height))
    }
}
