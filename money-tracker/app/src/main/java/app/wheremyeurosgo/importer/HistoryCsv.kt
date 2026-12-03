package app.wheremyeurosgo.importer

import app.wheremyeurosgo.domain.Money
import java.time.LocalDate
import java.time.format.DateTimeFormatter

/** A purchase in a spending CSV: the app's own backup, or the "Where My Euros Go" dashboard's file. */
data class HistoryRow(
    val id: String?,
    val date: LocalDate,
    val merchant: String,
    val category: String?,
    val group: String?,
    /** Positive is spent. */
    val amountCents: Long,
    val currency: String = "EUR",
    val source: String? = null,
    val note: String = "",
    val details: String = "",
)

/**
 * Reads and writes spending CSVs. Columns are found by name, in any order:
 * date, merchant (or description), amount, and optionally id, category, subcategory, group,
 * currency, source, note, details. In the dashboard's file "category" is the group (Food) and
 * "subcategory" the category (Groceries); in the app's own file they are "group" and "category".
 * Amounts are positive for spending, negative for refunds.
 */
object HistoryCsv {

    val header = listOf("id", "date", "merchant", "category", "group", "amount", "currency", "source", "note", "details")

    fun looksLike(text: String): Boolean {
        val head = text.lineSequence().firstOrNull { it.isNotBlank() }?.lowercase() ?: return false
        return (head.contains("date") || head.contains("datum")) &&
            (head.contains("amount") || head.contains("bedrag") || head.contains("betrag"))
    }

    fun parse(text: String): List<HistoryRow> {
        val firstLine = text.lineSequence().firstOrNull { it.isNotBlank() } ?: throw ImportException("The file is empty.")
        val sep = if (firstLine.count { it == ';' } > firstLine.count { it == ',' }) ';' else ','
        val rows = Csv.parse(text, sep)
        if (rows.isEmpty()) throw ImportException("The file is empty.")
        val head = rows.first().map { it.trim().lowercase() }
        fun col(vararg names: String) = names.firstNotNullOfOrNull { n -> head.indexOf(n).takeIf { it >= 0 } }
        val iDate = col("date", "datum", "booking date", "transaction date") ?: throw ImportException("The CSV has no date column.")
        val iAmount = col("amount", "bedrag", "betrag", "value") ?: throw ImportException("The CSV has no amount column.")
        val iMerchant = col("merchant", "description", "payee", "name", "omschrijving")
        val iSub = col("subcategory")
        val iCat = col("category")
        val iGroup = col("group")
        val iId = col("id")
        val iCurrency = col("currency")
        val iSource = col("source")
        val iNote = col("note", "notes")
        val iDetails = col("details")
        return rows.drop(1).filter { r -> r.any { it.isNotBlank() } }.mapIndexed { n, r ->
            fun at(i: Int?) = i?.let { r.getOrNull(it) }?.trim().orEmpty()
            val date = parseDate(at(iDate)) ?: throw ImportException("Row ${n + 2}: can't read the date \"${at(iDate)}\".")
            val amount = Money.parse(at(iAmount)) ?: throw ImportException("Row ${n + 2}: can't read the amount \"${at(iAmount)}\".")
            val (category, group) = if (iSub != null) at(iSub) to at(iCat) else at(iCat) to at(iGroup)
            HistoryRow(
                id = at(iId).ifEmpty { null },
                date = date,
                merchant = at(iMerchant).ifEmpty { "Purchase" },
                category = category.ifEmpty { null },
                group = group.ifEmpty { null },
                amountCents = amount,
                currency = at(iCurrency).ifEmpty { "EUR" }.uppercase(),
                source = at(iSource).ifEmpty { null },
                note = at(iNote),
                details = at(iDetails),
            )
        }
    }

    fun write(rows: List<HistoryRow>): String {
        val sb = StringBuilder()
        sb.append(header.joinToString(",")).append('\n')
        for (r in rows) {
            val cells = listOf(
                r.id.orEmpty(), r.date.toString(), r.merchant, r.category.orEmpty(), r.group.orEmpty(),
                Money.toInput(r.amountCents), r.currency, r.source.orEmpty(), r.note, r.details,
            )
            sb.append(cells.joinToString(",") { Csv.quote(it) }).append('\n')
        }
        return sb.toString()
    }

    private val dateFormats = listOf("yyyy-MM-dd", "dd-MM-yyyy", "dd.MM.yyyy", "dd/MM/yyyy", "yyyyMMdd", "d-M-yyyy", "d.M.yyyy", "d/M/yyyy")
        .map { DateTimeFormatter.ofPattern(it) }

    fun parseDate(s: String): LocalDate? {
        val t = s.trim().take(10)
        return dateFormats.firstNotNullOfOrNull { f -> runCatching { LocalDate.parse(t, f) }.getOrNull() }
    }
}

/** RFC 4180 CSV: quoted fields may hold separators, quotes ("") and line breaks. */
object Csv {
    fun parse(text: String, sep: Char = ','): List<List<String>> {
        val rows = mutableListOf<List<String>>()
        var row = mutableListOf<String>()
        val cell = StringBuilder()
        var quoted = false
        var i = 0
        val s = text.removePrefix("﻿")
        while (i < s.length) {
            val c = s[i]
            if (quoted) {
                if (c == '"') {
                    if (i + 1 < s.length && s[i + 1] == '"') { cell.append('"'); i++ } else quoted = false
                } else cell.append(c)
            } else when (c) {
                '"' -> quoted = true
                sep -> { row += cell.toString(); cell.clear() }
                '\r' -> {}
                '\n' -> { row += cell.toString(); cell.clear(); rows += row; row = mutableListOf() }
                else -> cell.append(c)
            }
            i++
        }
        if (cell.isNotEmpty() || row.isNotEmpty()) { row += cell.toString(); rows += row }
        return rows
    }

    fun quote(s: String): String =
        if (s.any { it == ',' || it == '"' || it == '\n' || it == '\r' || it == ';' }) "\"" + s.replace("\"", "\"\"") + "\"" else s
}
