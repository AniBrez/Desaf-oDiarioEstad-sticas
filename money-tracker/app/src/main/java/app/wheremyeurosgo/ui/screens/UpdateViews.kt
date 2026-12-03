package app.wheremyeurosgo.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.SystemUpdate
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import app.wheremyeurosgo.ui.AppCard
import app.wheremyeurosgo.ui.SectionTitle
import app.wheremyeurosgo.update.AppRelease
import app.wheremyeurosgo.update.UpdateState
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt

/** The release being offered, downloaded or installed, if any. */
val UpdateState.release: AppRelease?
    get() = when (this) {
        is UpdateState.Available -> release
        is UpdateState.Downloading -> release
        is UpdateState.Installing -> release
        is UpdateState.Failed -> release
        else -> null
    }

/**
 * Release notes (Markdown, from CHANGELOG.md) as plain paragraphs: headings and bullets kept as
 * text, wrapped lines joined, bold and code marks dropped. At most [max].
 */
internal fun noteLines(notes: String, max: Int = 12): List<String> {
    val out = mutableListOf<String>()
    var continuing = false
    for (raw in notes.lines()) {
        val t = raw.trim()
        when {
            t.isEmpty() -> continuing = false
            t.startsWith("#") -> { out += t.trimStart('#').trim(); continuing = false }
            t.startsWith("- ") || t.startsWith("* ") -> { out += "• " + t.drop(2); continuing = true }
            continuing && raw.startsWith(" ") -> out[out.lastIndex] = out.last() + " " + t
            else -> { out += t; continuing = true }
        }
    }
    return out.map { it.replace("**", "").replace("`", "") }.filter { it.isNotBlank() }.take(max)
}

/** On the overview, while there's a new version to install. */
@Composable
fun UpdateBanner(state: UpdateState, onUpdate: (AppRelease) -> Unit, onDetails: () -> Unit) {
    val release = state.release ?: return
    Card(
        modifier = Modifier.fillMaxWidth().clickable(onClick = onDetails),
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer),
    ) {
        Column(Modifier.padding(horizontal = 18.dp, vertical = 14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Rounded.SystemUpdate, contentDescription = null, tint = MaterialTheme.colorScheme.onSecondaryContainer)
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text("Version ${release.version} is ready", style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSecondaryContainer)
                    Text(
                        when (state) {
                            is UpdateState.Downloading -> "Downloading… ${(state.progress * 100).roundToInt()}%"
                            is UpdateState.Installing -> "Android will ask you to confirm"
                            is UpdateState.Failed -> state.message
                            else -> "Tap to see what's new"
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSecondaryContainer.copy(alpha = 0.8f),
                    )
                }
                if (state is UpdateState.Available || state is UpdateState.Failed) {
                    Spacer(Modifier.width(8.dp))
                    FilledTonalButton(onClick = { onUpdate(release) }) { Text(if (state is UpdateState.Failed) "Try again" else "Update") }
                }
            }
            if (state is UpdateState.Downloading) {
                Spacer(Modifier.height(10.dp))
                LinearProgressIndicator(
                    progress = { state.progress },
                    modifier = Modifier.fillMaxWidth(),
                    trackColor = MaterialTheme.colorScheme.surfaceContainerLowest,
                )
            }
        }
    }
}

@Composable
fun WhatsNewDialog(release: AppRelease, installedVersion: String, onUpdate: () -> Unit, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        icon = { Icon(Icons.Rounded.SystemUpdate, contentDescription = null) },
        title = { Text("What's new in ${release.version}") },
        text = {
            Column(Modifier.heightIn(max = 360.dp).verticalScroll(rememberScrollState())) {
                val lines = noteLines(release.notes, max = 40)
                if (lines.isEmpty()) Text("No notes for this version.")
                lines.forEach { Text(it, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(bottom = 4.dp)) }
                Spacer(Modifier.height(8.dp))
                Text(
                    "You have $installedVersion. Your purchases, categories and budgets stay as they are.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        },
        confirmButton = { Button(onClick = onUpdate) { Text("Update") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Later") } },
    )
}

private val checkedAt = DateTimeFormatter.ofPattern("d MMM, HH:mm", Locale.ENGLISH)

/** In Settings: the version, a check, and the update itself. */
@Composable
fun UpdatesCard(
    state: UpdateState,
    installedVersion: String,
    autoCheck: Boolean,
    onAutoCheck: (Boolean) -> Unit,
    onCheck: () -> Unit,
    onUpdate: (AppRelease) -> Unit,
) {
    AppCard {
        SectionTitle("App updates")
        Text("This is version $installedVersion", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.height(10.dp))
        when (state) {
            UpdateState.Idle -> Unit
            UpdateState.Checking -> Row(verticalAlignment = Alignment.CenterVertically) {
                CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                Spacer(Modifier.width(10.dp))
                Text("Looking for a new version…", style = MaterialTheme.typography.bodyMedium)
            }
            is UpdateState.UpToDate -> Text(
                "You have the latest version (checked ${Instant.ofEpochMilli(state.checkedAt).atZone(ZoneId.systemDefault()).format(checkedAt)}).",
                style = MaterialTheme.typography.bodyMedium,
            )
            is UpdateState.Available -> {
                Text("Version ${state.release.version} is ready", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                noteLines(state.release.notes, max = 3).forEach { Text(it, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 4.dp)) }
                Spacer(Modifier.height(8.dp))
                Button(onClick = { onUpdate(state.release) }) { Text("Update to ${state.release.version}") }
            }
            is UpdateState.Downloading -> {
                Text("Downloading ${state.release.version}… ${(state.progress * 100).roundToInt()}%", style = MaterialTheme.typography.bodyMedium)
                Spacer(Modifier.height(6.dp))
                LinearProgressIndicator(progress = { state.progress }, modifier = Modifier.fillMaxWidth())
            }
            is UpdateState.Installing -> Text("Android will ask you to confirm the update to ${state.release.version}.", style = MaterialTheme.typography.bodyMedium)
            is UpdateState.Failed -> {
                Text(state.message, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
                state.release?.let {
                    Spacer(Modifier.height(6.dp))
                    FilledTonalButton(onClick = { onUpdate(it) }) { Text("Try again") }
                }
            }
        }
        Spacer(Modifier.height(10.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Check once a day", style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
            Switch(autoCheck, onAutoCheck)
        }
        val busy = state is UpdateState.Checking || state is UpdateState.Downloading || state is UpdateState.Installing
        OutlinedButton(onClick = onCheck, enabled = !busy, modifier = Modifier.fillMaxWidth()) { Text("Check now") }
        Spacer(Modifier.height(8.dp))
        Text(
            "New versions come from the app's page on GitHub. Checking and downloading is the only thing the app uses the internet for; " +
                "it sends nothing about you or your money. Android asks you to confirm each update, and your data stays.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

/** Shown once, before Android's "allow from this source" screen. */
@Composable
fun AllowInstallDialog(onOpenSettings: () -> Unit, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Allow updates") },
        text = {
            Text(
                "Android asks once whether My Euros may install its own updates. On the next screen, switch on " +
                    "“Allow from this source”, then come back and tap Update again.",
            )
        },
        confirmButton = { Button(onClick = onOpenSettings) { Text("Open the setting") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Not now") } },
    )
}
