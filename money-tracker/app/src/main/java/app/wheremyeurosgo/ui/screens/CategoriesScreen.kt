package app.wheremyeurosgo.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.wheremyeurosgo.data.CategoryEntity
import app.wheremyeurosgo.data.MerchantRuleEntity
import app.wheremyeurosgo.data.TransactionEntity
import app.wheremyeurosgo.domain.DefaultCategories
import app.wheremyeurosgo.domain.Group
import app.wheremyeurosgo.ui.AppCard
import app.wheremyeurosgo.ui.CategoryBadge
import app.wheremyeurosgo.ui.SectionTitle

@Composable
fun CategoriesScreen(
    categories: List<CategoryEntity>,
    transactions: List<TransactionEntity>,
    rules: List<MerchantRuleEntity>,
    onAdd: (String, Group) -> Unit,
    onUpdate: (CategoryEntity) -> Unit,
    onDelete: (CategoryEntity) -> Unit,
    onForgetRule: (String) -> Unit,
    contentPadding: PaddingValues,
) {
    var editing by remember { mutableStateOf<CategoryEntity?>(null) }
    var adding by remember { mutableStateOf(false) }
    val counts = remember(transactions) { transactions.groupingBy { it.categoryId }.eachCount() }
    val byId = categories.associateBy { it.id }

    LazyColumn(
        contentPadding = PaddingValues(
            start = 16.dp, end = 16.dp,
            top = contentPadding.calculateTopPadding() + 8.dp,
            bottom = contentPadding.calculateBottomPadding() + 24.dp,
        ),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            FilledTonalButton(onClick = { adding = true }) {
                Icon(Icons.Rounded.Add, contentDescription = null)
                Spacer(Modifier.width(6.dp))
                Text("New category")
            }
        }
        Group.entries.forEach { g ->
            val inGroup = categories.filter { it.group == g }
            if (inGroup.isEmpty()) return@forEach
            item(key = g.name) {
                AppCard {
                    SectionTitle(g.label)
                    if (!g.countsAsSpending) {
                        Text("Not counted as spending", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    inGroup.forEach { c ->
                        Row(
                            Modifier.fillMaxWidth().clickable { editing = c }.padding(vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            CategoryBadge(c, 34)
                            Spacer(Modifier.width(12.dp))
                            Text(c.name, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                            Text("${counts[c.id] ?: 0}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            }
        }
        item {
            AppCard {
                SectionTitle("Merchants you've taught")
                Text(
                    "Made when you relabel a purchase with “Always put … in …”. Remove one to let the app decide again.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (rules.isEmpty()) {
                    Text("None yet.", style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(top = 8.dp))
                }
                rules.forEach { r ->
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(r.merchantKey, style = MaterialTheme.typography.bodyLarge)
                            Text("→ ${byId[r.categoryId]?.name ?: "?"}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        IconButton(onClick = { onForgetRule(r.merchantKey) }) { Icon(Icons.Rounded.Close, contentDescription = "Forget this rule") }
                    }
                }
            }
        }
    }

    if (adding) {
        CategoryDialog(null, onDismiss = { adding = false }, onSave = { name, group -> onAdd(name, group); adding = false }, onDelete = null)
    }
    editing?.let { c ->
        CategoryDialog(
            c,
            onDismiss = { editing = null },
            onSave = { name, group -> onUpdate(c.copy(name = name, group = group)); editing = null },
            onDelete = if (c.name == DefaultCategories.UNCATEGORIZED) null else ({ onDelete(c); editing = null }),
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CategoryDialog(
    existing: CategoryEntity?,
    onDismiss: () -> Unit,
    onSave: (String, Group) -> Unit,
    onDelete: (() -> Unit)?,
) {
    var name by remember { mutableStateOf(existing?.name.orEmpty()) }
    var group by remember { mutableStateOf(existing?.group ?: Group.OTHER) }
    var confirmDelete by remember { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (existing == null) "New category" else "Edit category") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(name, { name = it }, label = { Text("Name") }, singleLine = true)
                Text("Group (sets its colour, and whether it counts as spending)", style = MaterialTheme.typography.bodySmall)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Group.entries.forEach { g -> FilterChip(group == g, { group = g }, label = { Text(g.label) }) }
                }
                if (onDelete != null) {
                    TextButton(onClick = { confirmDelete = true }) { Text("Delete category", color = MaterialTheme.colorScheme.error) }
                }
            }
        },
        confirmButton = { TextButton(enabled = name.isNotBlank(), onClick = { onSave(name, group) }) { Text("Save") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
    if (confirmDelete && onDelete != null) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text("Delete ${existing?.name}?") },
            text = { Text("Its purchases move to Uncategorized and wait for you to sort them.") },
            confirmButton = { TextButton(onClick = onDelete) { Text("Delete", color = MaterialTheme.colorScheme.error) } },
            dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text("Cancel") } },
        )
    }
}
