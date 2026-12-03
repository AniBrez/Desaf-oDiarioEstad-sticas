package app.wheremyeurosgo.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AssistChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.wheremyeurosgo.capture.NotificationSource
import app.wheremyeurosgo.data.CaptureOutcome
import app.wheremyeurosgo.data.CapturedNotificationEntity
import app.wheremyeurosgo.ui.AppCard
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

private val stamp = DateTimeFormatter.ofPattern("EEE d MMM, HH:mm", Locale.ENGLISH)

/**
 * The payment notifications the app read and what it did with each. Useful to check capture
 * works, and to add by hand a payment whose notification it didn't understand.
 */
@Composable
fun CaptureLogScreen(
    entries: List<CapturedNotificationEntity>,
    onAddByHand: (CapturedNotificationEntity) -> Unit,
    onClear: () -> Unit,
    contentPadding: PaddingValues,
) {
    LazyColumn(
        contentPadding = PaddingValues(
            start = 16.dp, end = 16.dp,
            top = contentPadding.calculateTopPadding() + 8.dp,
            bottom = contentPadding.calculateBottomPadding() + 24.dp,
        ),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item {
            Text(
                "Only notifications from Google Wallet and ABN AMRO are read. If one shows “Not understood”, add it by hand; " +
                    "the text helps improve the app later.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 4.dp),
            )
        }
        if (entries.isEmpty()) {
            item {
                AppCard {
                    Text("Nothing captured yet.", style = MaterialTheme.typography.titleSmall)
                    Spacer(Modifier.height(4.dp))
                    Text(
                        "After your next Google Wallet payment, it should appear here within seconds. If it doesn't, check that notification " +
                            "access is on and that Google Wallet's own notifications aren't turned off.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        items(entries, key = { it.id }) { e ->
            AppCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        (NotificationSource.forPackage(e.packageName)?.label ?: e.packageName) + " · " +
                            Instant.ofEpochMilli(e.postedAt).atZone(ZoneId.systemDefault()).format(stamp),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.weight(1f),
                    )
                    AssistChip(
                        onClick = {},
                        label = {
                            Text(
                                when (e.outcome) {
                                    CaptureOutcome.RECORDED -> "Recorded"
                                    CaptureOutcome.MERGED -> "Already recorded"
                                    CaptureOutcome.IGNORED -> "Ignored"
                                    CaptureOutcome.NOT_UNDERSTOOD -> "Not understood"
                                },
                            )
                        },
                    )
                }
                if (e.title.isNotBlank()) Text(e.title, style = MaterialTheme.typography.titleSmall)
                if (e.text.isNotBlank()) Text(e.text, style = MaterialTheme.typography.bodyMedium)
                if (e.outcome == CaptureOutcome.NOT_UNDERSTOOD) {
                    TextButton(onClick = { onAddByHand(e) }) { Text("Add it by hand") }
                }
            }
        }
        if (entries.isNotEmpty()) {
            item {
                TextButton(onClick = onClear, modifier = Modifier.fillMaxWidth()) { Text("Clear this list") }
            }
        }
    }
}
