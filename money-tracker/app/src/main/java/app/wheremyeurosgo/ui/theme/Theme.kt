package app.wheremyeurosgo.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import app.wheremyeurosgo.domain.Group

private val Light = lightColorScheme(
    primary = Color(0xFF136F63),
    onPrimary = Color.White,
    primaryContainer = Color(0xFFCDEDE6),
    onPrimaryContainer = Color(0xFF00201B),
    secondary = Color(0xFF4A635E),
    secondaryContainer = Color(0xFFE3ECE9),
    onSecondaryContainer = Color(0xFF1B2B28),
    tertiaryContainer = Color(0xFFFFE9C7),
    onTertiaryContainer = Color(0xFF3D2A00),
    background = Color(0xFFF6F5F1),
    onBackground = Color(0xFF191919),
    surface = Color(0xFFF6F5F1),
    onSurface = Color(0xFF191919),
    onSurfaceVariant = Color(0xFF666666),
    surfaceContainerLowest = Color(0xFFFFFFFF),
    surfaceContainerLow = Color(0xFFFBFAF7),
    surfaceContainer = Color(0xFFF1F0EC),
    surfaceContainerHigh = Color(0xFFEBEAE6),
    surfaceContainerHighest = Color(0xFFE5E4E0),
    outline = Color(0xFFC2C2C2),
    outlineVariant = Color(0xFFE7E7E7),
    error = Color(0xFFBA1A1A),
)

private val Dark = darkColorScheme(
    primary = Color(0xFF7DD3C0),
    onPrimary = Color(0xFF00382F),
    primaryContainer = Color(0xFF005045),
    onPrimaryContainer = Color(0xFF9DF2DD),
    secondary = Color(0xFFB1CCC5),
    secondaryContainer = Color(0xFF2A3A37),
    onSecondaryContainer = Color(0xFFCDE8E1),
    tertiaryContainer = Color(0xFF4A3A10),
    onTertiaryContainer = Color(0xFFFFE9C7),
    background = Color(0xFF0B0B0B),
    onBackground = Color(0xFFEFEFEF),
    surface = Color(0xFF0B0B0B),
    onSurface = Color(0xFFEFEFEF),
    onSurfaceVariant = Color(0xFF9C9C9C),
    surfaceContainerLowest = Color(0xFF191919),
    surfaceContainerLow = Color(0xFF151515),
    surfaceContainer = Color(0xFF1F1F1F),
    surfaceContainerHigh = Color(0xFF262626),
    surfaceContainerHighest = Color(0xFF303030),
    outline = Color(0xFF474747),
    outlineVariant = Color(0xFF303030),
    error = Color(0xFFFFB4AB),
)

/** Colours for data: one fixed colour per spending group, plus the chart's inks. */
@Immutable
data class ChartColors(
    val groups: Map<Group, Color>,
    val grid: Color,
    val axis: Color,
    val good: Color,
    val bad: Color,
) {
    fun of(group: Group): Color = groups.getValue(group)
}

// The validated eight-slot categorical palette, in its CVD-safe order, one slot per group in the
// order the bars stack. Dark mode uses the same hues stepped for the dark surface.
private val lightChart = ChartColors(
    groups = mapOf(
        Group.HOUSING to Color(0xFF257DE0),
        Group.FOOD to Color(0xFFF47230),
        Group.TRANSPORT to Color(0xFF00B894),
        Group.LIFESTYLE to Color(0xFFF2A600),
        Group.SHOPPING to Color(0xFFEE7FAC),
        Group.ADMIN to Color(0xFF008A17),
        Group.EDUCATION to Color(0xFF6A4CE2),
        Group.OTHER to Color(0xFFEC4647),
        Group.MONEY_MOVES to Color(0xFF9C9C9C),
    ),
    grid = Color(0xFFE7E7E7),
    axis = Color(0xFFC2C2C2),
    good = Color(0xFF006C10),
    bad = Color(0xFFB8432F),
)

private val darkChart = ChartColors(
    groups = mapOf(
        Group.HOUSING to Color(0xFF338CED),
        Group.FOOD to Color(0xFFE76624),
        Group.TRANSPORT to Color(0xFF00A888),
        Group.LIFESTYLE to Color(0xFFD28E05),
        Group.SHOPPING to Color(0xFFE24D8B),
        Group.ADMIN to Color(0xFF0AAC23),
        Group.EDUCATION to Color(0xFF9887EF),
        Group.OTHER to Color(0xFFEB6263),
        Group.MONEY_MOVES to Color(0xFF777777),
    ),
    grid = Color(0xFF303030),
    axis = Color(0xFF474747),
    good = Color(0xFF53C556),
    bad = Color(0xFFF18A59),
)

val LocalChartColors = staticCompositionLocalOf { lightChart }

@Composable
fun AppTheme(dark: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalChartColors provides if (dark) darkChart else lightChart) {
        MaterialTheme(colorScheme = if (dark) Dark else Light, content = content)
    }
}
