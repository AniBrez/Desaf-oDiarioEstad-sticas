package app.wheremyeurosgo.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CalendarMonth
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material.icons.rounded.Lightbulb
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import app.wheremyeurosgo.data.CategoryEntity
import app.wheremyeurosgo.data.LabelSource
import app.wheremyeurosgo.data.Source
import app.wheremyeurosgo.data.TransactionEntity
import app.wheremyeurosgo.domain.Money
import app.wheremyeurosgo.domain.Suggestion
import app.wheremyeurosgo.ui.CategoryBadge
import app.wheremyeurosgo.ui.CategoryPicker
import app.wheremyeurosgo.ui.dayLabel
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.delay

fun explain(s: Suggestion, categoryName: String): String = when (s.reason) {
    Suggestion.Reason.YOUR_RULE -> "You put “${s.evidence}” in $categoryName before"
    Suggestion.Reason.LEARNED -> "Learned from your purchases (“${s.evidence}”)"
    Suggestion.Reason.KNOWN_MERCHANT -> "Recognised “${s.evidence}” as $categoryName"
    Suggestion.Reason.DESCRIPTION -> "The bank's description mentions “${s.evidence}”"
    Suggestion.Reason.MONEY_IN -> "Money coming in, not counted as spending"
    Suggestion.Reason.CASH_MACHINE -> "A cash machine withdrawal: not counted, so cash you log isn't counted twice"
    Suggestion.Reason.NONE -> "Not recognised yet: pick a category and the app will remember"
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EditTransactionSheet(
    tx: TransactionEntity,
    categories: List<CategoryEntity>,
    today: LocalDate,
    suggestion: Suggestion?,
    similarCount: suspend (Long) -> Int,
    onSave: (edited: TransactionEntity, categoryId: Long?, applyToSimilar: Boolean, remember: Boolean) -> Unit,
    onDelete: () -> Unit,
) {
    var merchant by remember(tx.id) { mutableStateOf(tx.merchant) }
    var amountText by remember(tx.id) { mutableStateOf(Money.toInput(tx.amountCents)) }
    var currency by remember(tx.id) { mutableStateOf(tx.currency) }
    var date by remember(tx.id) { mutableStateOf(tx.date) }
    var note by remember(tx.id) { mutableStateOf(tx.note) }
    var categoryId by remember(tx.id) { mutableStateOf(tx.categoryId) }
    var rememberIt by remember(tx.id) { mutableStateOf(true) }
    var applyToSimilar by remember(tx.id) { mutableStateOf(true) }
    var similar by remember(tx.id) { mutableIntStateOf(0) }
    var askDelete by remember { mutableStateOf(false) }
    var pickDate by remember { mutableStateOf(false) }
    val amount = Money.parse(amountText)
    val changedCategory = categoryId != tx.categoryId
    val category = categories.firstOrNull { it.id == categoryId }

    LaunchedEffect(categoryId) {
        similar = categoryId?.takeIf { changedCategory }?.let { similarCount(it) } ?: 0
    }

    Column(Modifier.fillMaxWidth()) {
    Column(
        Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).padding(bottom = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            CategoryBadge(category, 48)
            Spacer(Modifier.width(14.dp))
            Column(Modifier.weight(1f)) {
                Text(tx.merchant, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
                Text(sourceLine(tx, today), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Spacer(Modifier.width(8.dp))
            Text(Money.format(tx.amountCents, tx.currency), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
        }

        Text("Category", style = MaterialTheme.typography.titleSmall)
        if (suggestion != null && (tx.labelSource == LabelSource.AUTO || tx.labelSource == LabelSource.RULE) && !changedCategory) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Rounded.Lightbulb, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(6.dp))
                Text(explain(suggestion, category?.name ?: "this category"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        CategoryPicker(categories, categoryId, onSelect = { categoryId = it.id })
        if (changedCategory) {
            Column {
                CheckRow(rememberIt, { rememberIt = it }, "Always put ${tx.merchant} in ${category?.name}")
                if (similar > 0) CheckRow(applyToSimilar, { applyToSimilar = it }, "Also move $similar other ${if (similar == 1) "purchase" else "purchases"} from ${tx.merchant}")
            }
        }

        HorizontalDivider()
        OutlinedTextField(merchant, { merchant = it }, label = { Text("Merchant") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        OutlinedTextField(
            amountText, { amountText = it },
            label = { Text(if (currency == "EUR") "Amount (minus for a refund)" else "Amount in $currency") },
            prefix = { Text(if (currency == "EUR") "€ " else "$currency ") },
            isError = amount == null,
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
            modifier = Modifier.fillMaxWidth(),
        )
        if (currency != "EUR") {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Rounded.Info, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(6.dp))
                Text(
                    "Paid in $currency. Type what it cost in euros (your bank statement shows it) and switch to euros.",
                    style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.weight(1f),
                )
                TextButton(onClick = { currency = "EUR" }) { Text("Use €") }
            }
        }
        OutlinedButton(onClick = { pickDate = true }, modifier = Modifier.fillMaxWidth()) {
            Icon(Icons.Rounded.CalendarMonth, contentDescription = null, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
            Text(dayLabel(date, today))
        }
        OutlinedTextField(note, { note = it }, label = { Text("Note") }, modifier = Modifier.fillMaxWidth())
        if (tx.details.isNotBlank() && tx.details != tx.merchant) {
            Text("Original text", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(tx.details, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
        HorizontalDivider()
        Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TextButton(onClick = { askDelete = true }) { Text("Delete", color = MaterialTheme.colorScheme.error) }
            Spacer(Modifier.weight(1f))
            Button(
                enabled = amount != null,
                onClick = {
                    onSave(
                        tx.copy(merchant = merchant, amountCents = amount ?: tx.amountCents, currency = currency, date = date, note = note),
                        categoryId, applyToSimilar && similar > 0, rememberIt,
                    )
                },
            ) { Text(if (changedCategory && category != null) "Save in ${category.name}" else "Save") }
        }
    }

    if (askDelete) {
        AlertDialog(
            onDismissRequest = { askDelete = false },
            title = { Text("Delete this transaction?") },
            text = { Text("${tx.merchant}, ${Money.format(tx.amountCents, tx.currency)}. If it came from a bank file, importing that file again brings it back.") },
            confirmButton = { TextButton(onClick = { askDelete = false; onDelete() }) { Text("Delete") } },
            dismissButton = { TextButton(onClick = { askDelete = false }) { Text("Keep") } },
        )
    }
    if (pickDate) DatePick(date, onPicked = { date = it; pickDate = false }, onDismiss = { pickDate = false })
}

private val timeFormat = DateTimeFormatter.ofPattern("HH:mm", Locale.ENGLISH)

private fun sourceLine(tx: TransactionEntity, today: LocalDate): String {
    val time = tx.time?.let { " at " + Instant.ofEpochMilli(it).atZone(ZoneId.systemDefault()).format(timeFormat) }.orEmpty()
    val confirmed = if (tx.bankRef != null && tx.source != Source.BANK_FILE) " · confirmed by your bank statement" else ""
    return "${dayLabel(tx.date, today)}$time · ${tx.source.label}$confirmed"
}

@Composable
private fun CheckRow(checked: Boolean, onChange: (Boolean) -> Unit, text: String) {
    Row(
        Modifier.fillMaxWidth().clickable { onChange(!checked) },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Checkbox(checked, onChange)
        Text(text, style = MaterialTheme.typography.bodyMedium)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DatePick(initial: LocalDate, onPicked: (LocalDate) -> Unit, onDismiss: () -> Unit) {
    val state = rememberDatePickerState(initialSelectedDateMillis = initial.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli())
    DatePickerDialog(
        onDismissRequest = onDismiss,
        confirmButton = {
            TextButton(onClick = {
                state.selectedDateMillis?.let { onPicked(Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate()) } ?: onDismiss()
            }) { Text("OK") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    ) { DatePicker(state) }
}

/** A cash purchase (or any other) typed in: amount first, then what it was; the category follows. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AddPurchaseSheet(
    categories: List<CategoryEntity>,
    today: LocalDate,
    initialMerchant: String,
    suggest: suspend (String) -> Suggestion,
    onAdd: (date: LocalDate, amountCents: Long, merchant: String, categoryId: Long?, cash: Boolean, note: String) -> Unit,
    autoFocus: Boolean = true,
    initialCash: Boolean = true,
) {
    var cash by remember { mutableStateOf(initialCash) }
    var amountText by remember { mutableStateOf("") }
    var merchant by remember { mutableStateOf(initialMerchant) }
    var note by remember { mutableStateOf("") }
    var date by remember { mutableStateOf(today) }
    var categoryId by remember { mutableStateOf<Long?>(null) }
    var picked by remember { mutableStateOf(false) }
    var hint by remember { mutableStateOf<String?>(null) }
    var pickDate by remember { mutableStateOf(false) }
    val focus = remember { FocusRequester() }
    val amount = Money.parse(amountText)

    LaunchedEffect(merchant) {
        if (merchant.isBlank()) { hint = null; return@LaunchedEffect }
        delay(250)
        val s = suggest(merchant)
        val name = categories.firstOrNull { it.id == s.categoryId }?.name
        if (s.reason != Suggestion.Reason.NONE && name != null) {
            hint = "Suggested: $name"
            if (!picked) categoryId = s.categoryId
        } else hint = null
    }
    if (autoFocus) LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }

    Column(Modifier.fillMaxWidth()) {
    Column(
        Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).padding(bottom = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(if (cash) "Add a cash purchase" else "Add a purchase", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
            SegmentedButton(cash, { cash = true }, SegmentedButtonDefaults.itemShape(0, 2)) { Text("Cash") }
            SegmentedButton(!cash, { cash = false }, SegmentedButtonDefaults.itemShape(1, 2)) { Text("Card or other") }
        }
        OutlinedTextField(
            amountText, { amountText = it },
            label = { Text("Amount") },
            prefix = { Text("€ ") },
            textStyle = MaterialTheme.typography.headlineSmall,
            singleLine = true,
            isError = amountText.isNotBlank() && amount == null,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
            modifier = Modifier.fillMaxWidth().focusRequester(focus),
            shape = RoundedCornerShape(16.dp),
        )
        OutlinedTextField(
            merchant, { merchant = it },
            label = { Text("What was it? (shop, market, coffee…)") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            supportingText = hint?.let { h -> { Text(h) } },
            modifier = Modifier.fillMaxWidth(),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            FilterChip(date == today, { date = today }, label = { Text("Today") })
            FilterChip(date == today.minusDays(1), { date = today.minusDays(1) }, label = { Text("Yesterday") })
            FilterChip(
                date != today && date != today.minusDays(1), { pickDate = true },
                label = { Text(if (date != today && date != today.minusDays(1)) dayLabel(date, today) else "Other day") },
                leadingIcon = { Icon(Icons.Rounded.CalendarMonth, contentDescription = null, modifier = Modifier.size(18.dp)) },
            )
        }
        Text("Category", style = MaterialTheme.typography.titleSmall)
        CategoryPicker(categories, categoryId, onSelect = { categoryId = it.id; picked = true })
        OutlinedTextField(note, { note = it }, label = { Text("Note (optional)") }, modifier = Modifier.fillMaxWidth())
    }
        // Always in view, and it says where the purchase will go, so a suggested category needs no scrolling.
        val chosen = categories.firstOrNull { it.id == categoryId }?.name
        Button(
            enabled = amount != null && amount != 0L,
            onClick = { onAdd(date, amount!!, merchant, categoryId, cash, note) },
            modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 10.dp).height(52.dp),
        ) {
            Text(
                when {
                    amount == null || amount == 0L -> "Add"
                    chosen != null -> "Add ${Money.format(amount)} · $chosen"
                    else -> "Add ${Money.format(amount)}"
                },
                maxLines = 1,
            )
        }
    }
    if (pickDate) DatePick(date, onPicked = { date = it; pickDate = false }, onDismiss = { pickDate = false })
}
