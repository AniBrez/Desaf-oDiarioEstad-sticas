package app.wheremyeurosgo.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import app.wheremyeurosgo.capture.NotificationSource
import app.wheremyeurosgo.ui.AppCard
import app.wheremyeurosgo.ui.SectionTitle
import app.wheremyeurosgo.ui.theme.LocalChartColors
import app.wheremyeurosgo.update.AppRelease
import app.wheremyeurosgo.update.UpdateState

@Composable
fun SettingsScreen(
    listenerAllowed: Boolean,
    captureEnabled: Map<NotificationSource, Boolean>,
    onToggleCapture: (NotificationSource, Boolean) -> Unit,
    onOpenListenerSettings: () -> Unit,
    onOpenAppInfo: () -> Unit,
    capturedCount: Int,
    onOpenLog: () -> Unit,
    importing: Boolean,
    onImport: () -> Unit,
    onExport: () -> Unit,
    onCategories: () -> Unit,
    onErase: () -> Unit,
    contentPadding: PaddingValues,
    update: UpdateState = UpdateState.Idle,
    installedVersion: String = "",
    autoUpdate: Boolean = true,
    onAutoUpdate: (Boolean) -> Unit = {},
    onCheckUpdate: () -> Unit = {},
    onUpdate: (AppRelease) -> Unit = {},
) {
    var askErase by remember { mutableStateOf(false) }
    val chart = LocalChartColors.current
    LazyColumn(
        contentPadding = PaddingValues(
            start = 16.dp, end = 16.dp,
            top = contentPadding.calculateTopPadding() + 8.dp,
            bottom = contentPadding.calculateBottomPadding() + 24.dp,
        ),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Text("Connections & data", style = MaterialTheme.typography.headlineSmall, modifier = Modifier.padding(start = 4.dp, top = 8.dp, bottom = 4.dp))
        }
        item {
            AppCard {
                SectionTitle("Record payments automatically")
                Spacer(Modifier.height(6.dp))
                Text(
                    "When Google Wallet or the ABN AMRO app shows a payment notification, the app records it and sorts it into a category straight away.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(12.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        if (listenerAllowed) Icons.Rounded.CheckCircle else Icons.Rounded.ErrorOutline,
                        contentDescription = null,
                        tint = if (listenerAllowed) chart.good else MaterialTheme.colorScheme.error,
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(
                        if (listenerAllowed) "Notification access is on" else "Notification access is off",
                        style = MaterialTheme.typography.titleSmall,
                        modifier = Modifier.weight(1f),
                    )
                }
                if (!listenerAllowed) {
                    Spacer(Modifier.height(10.dp))
                    Button(onClick = onOpenListenerSettings, modifier = Modifier.fillMaxWidth()) { Text("Allow notification access") }
                    Spacer(Modifier.height(8.dp))
                    Text(
                        "If Android greys the switch out or says it's a restricted setting (it does this for apps installed from a file): " +
                            "open App info, tap ⋮ at the top right, choose “Allow restricted settings”, then come back here.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    TextButton(onClick = onOpenAppInfo) { Text("Open App info") }
                }
                Spacer(Modifier.height(4.dp))
                NotificationSource.entries.forEach { s ->
                    ListItem(
                        headlineContent = { Text(s.label) },
                        supportingContent = {
                            Text(
                                when (s) {
                                    NotificationSource.GOOGLE_WALLET -> "Tap-to-pay purchases, as they happen"
                                    NotificationSource.ABN_AMRO -> "Payment notifications, if they're on in the ABN AMRO app"
                                },
                            )
                        },
                        trailingContent = { Switch(captureEnabled[s] == true, { onToggleCapture(s, it) }) },
                        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                    )
                }
                ListItem(
                    headlineContent = { Text("What was captured") },
                    supportingContent = { Text(if (capturedCount == 0) "Nothing yet" else "$capturedCount recent notifications") },
                    trailingContent = { Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, contentDescription = null) },
                    modifier = Modifier.clickable(onClick = onOpenLog),
                    colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                )
            }
        }
        item {
            AppCard {
                SectionTitle("Bring in your ABN AMRO transactions")
                Spacer(Modifier.height(6.dp))
                Text(
                    "Everything, including direct debits, transfers and cash withdrawals, from your own download:",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(8.dp))
                Steps(
                    "In the ABN AMRO app or Internet Banking, find “Download transactions” (Mutaties downloaden).",
                    "Pick the account and period, choose TXT or CAMT.053, and download.",
                    "Share the files to Where My Euros Go, or pick them below. Several at once is fine, from several accounts or months, and so is a zip.",
                )
                Spacer(Modifier.height(8.dp))
                Text(
                    "Payments already recorded from notifications or by hand are matched, not added twice, and files that overlap, or a period imported again, add nothing.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(12.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Button(onClick = onImport, enabled = !importing) { Text("Choose files") }
                    if (importing) {
                        Spacer(Modifier.width(12.dp))
                        CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp)
                    }
                }
            }
        }
        item {
            AppCard {
                SectionTitle("Categories and backup")
                Spacer(Modifier.height(8.dp))
                FilledTonalButton(onClick = onCategories, modifier = Modifier.fillMaxWidth()) { Text("Categories and learned rules") }
                Spacer(Modifier.height(8.dp))
                OutlinedButton(onClick = onExport, modifier = Modifier.fillMaxWidth()) { Text("Save everything as a CSV file") }
                Spacer(Modifier.height(8.dp))
                Text(
                    "The same “Choose files” button reads such a CSV back, and also the spending CSV from your Where My Euros Go dashboard (its categories come along and teach the app).",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        item { UpdatesCard(update, installedVersion, autoUpdate, onAutoUpdate, onCheckUpdate, onUpdate) }
        item {
            AppCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Rounded.Lock, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                    Spacer(Modifier.width(10.dp))
                    Text("Private by design", style = MaterialTheme.typography.titleMedium)
                }
                Spacer(Modifier.height(6.dp))
                Text(
                    "The app never asks for your bank login, and nothing about your money leaves the phone: it uses the internet only to check " +
                        "for and download its own updates. It reads notifications only from the apps switched on above and ignores all others " +
                        "unread. Your data stays in its own storage on this phone; if the phone backs up apps to your Google account, Android " +
                        "includes it there, so it comes back on a new phone.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(8.dp))
                HorizontalDivider()
                TextButton(onClick = { askErase = true }) { Text("Erase all data", color = MaterialTheme.colorScheme.error) }
            }
        }
    }
    if (askErase) {
        AlertDialog(
            onDismissRequest = { askErase = false },
            title = { Text("Erase everything?") },
            text = { Text("All transactions, learned rules, budgets and the capture log are deleted from this phone. Save a CSV first if you may want them back.") },
            confirmButton = { TextButton(onClick = { askErase = false; onErase() }) { Text("Erase", color = MaterialTheme.colorScheme.error) } },
            dismissButton = { TextButton(onClick = { askErase = false }) { Text("Cancel") } },
        )
    }
}

@Composable
private fun Steps(vararg steps: String) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        steps.forEachIndexed { i, s ->
            Row {
                Text("${i + 1}.", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.primary, modifier = Modifier.width(22.dp))
                Text(s, style = MaterialTheme.typography.bodyMedium)
            }
        }
    }
}
