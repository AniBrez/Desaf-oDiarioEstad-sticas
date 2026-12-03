package app.wheremyeurosgo.importer

import app.wheremyeurosgo.domain.Money
import org.w3c.dom.Element
import org.xml.sax.InputSource
import java.io.StringReader
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import javax.xml.parsers.DocumentBuilderFactory

class ImportException(message: String) : Exception(message)

/**
 * ABN AMRO's TXT download: tab-separated, no header, one transaction per line:
 * account, currency, transaction date (yyyyMMdd), opening balance, closing balance,
 * interest date, amount (comma decimal, negative is money out), description.
 */
object AbnAmroTxt {
    private val ymd = DateTimeFormatter.BASIC_ISO_DATE

    fun looksLike(text: String): Boolean {
        val first = text.lineSequence().firstOrNull { it.isNotBlank() } ?: return false
        val f = first.split('\t')
        return f.size >= 8 && Regex("\\d{8}").matches(f[2].trim()) && Money.parse(f[6]) != null
    }

    fun parse(text: String): List<BankLine> {
        data class Raw(val account: String, val date: LocalDate, val amount: Long, val currency: String, val desc: String)
        val raws = text.lineSequence().filter { it.isNotBlank() }.mapIndexed { i, line ->
            val f = line.split('\t')
            if (f.size < 8) throw ImportException("Line ${i + 1} of the file isn't in ABN AMRO's TXT layout.")
            val date = runCatching { LocalDate.parse(f[2].trim(), ymd) }.getOrNull()
                ?: throw ImportException("Line ${i + 1} has a date I can't read: ${f[2]}")
            val amount = Money.parse(f[6]) ?: throw ImportException("Line ${i + 1} has an amount I can't read: ${f[6]}")
            Raw(f[0].trim(), date, amount, f[1].trim().ifEmpty { "EUR" }, f.drop(7).joinToString(" "))
        }.toList()
        val ids = LineIds.assign("bank", raws.map { BankKeys.key(it.account, it.date, it.amount) })
        return raws.mapIndexed { i, r ->
            val d = AbnAmroDescription.parse(r.desc)
            BankLine(
                date = r.date,
                amountCents = r.amount,
                currency = r.currency,
                merchant = d.merchant,
                details = r.desc.replace(Regex("\\s{2,}"), "  ").trim(),
                kind = d.kind,
                externalId = ids[i],
                paidWithPhone = d.paidWithPhone,
            )
        }
    }
}

/** ISO 20022 CAMT.053 bank-to-customer statements, as ABN AMRO (and most European banks) export them. */
object Camt053 {

    fun looksLike(text: String): Boolean = text.trimStart().startsWith("<") && text.contains("BkToCstmrStmt")

    fun parse(text: String): List<BankLine> {
        val factory = DocumentBuilderFactory.newInstance().apply {
            isNamespaceAware = true
            isExpandEntityReferences = false
            runCatching { setFeature("http://apache.org/xml/features/disallow-doctype-decl", true) }
        }
        val doc = runCatching { factory.newDocumentBuilder().parse(InputSource(StringReader(text))) }
            .getOrElse { throw ImportException("The CAMT.053 file couldn't be read as XML.") }

        data class Raw(val account: String, val date: LocalDate, val amount: Long, val currency: String, val merchant: String, val details: String, val kind: BankLine.Kind, val phone: Boolean)
        val raws = mutableListOf<Raw>()
        for (stmt in doc.documentElement.descendants("Stmt")) {
            val account = stmt.child("Acct")?.child("Id")?.let { it.child("IBAN")?.text() ?: it.descendants("Id").firstOrNull()?.text() }.orEmpty()
            for (e in stmt.childrenNamed("Ntry")) {
                val status = e.child("Sts")?.let { it.child("Cd")?.text() ?: it.text() }.orEmpty()
                if (status.isNotEmpty() && !status.equals("BOOK", true)) continue
                val amtEl = e.child("Amt") ?: continue
                val value = Money.parse(amtEl.text()) ?: continue
                val debit = e.child("CdtDbtInd")?.text().equals("DBIT", true)
                val date = (e.child("BookgDt") ?: e.child("ValDt"))?.let { it.child("Dt")?.text() ?: it.child("DtTm")?.text()?.take(10) }
                    ?.let { runCatching { LocalDate.parse(it.take(10)) }.getOrNull() } ?: continue
                val tx = e.descendants("TxDtls").firstOrNull()
                val party = tx?.let { t ->
                    val rp = t.descendants("RltdPties").firstOrNull()
                    val side = rp?.descendants(if (debit) "Cdtr" else "Dbtr")?.firstOrNull()
                    side?.descendants("Nm")?.firstOrNull()?.text()
                }.orEmpty()
                val ustrd = tx?.descendants("Ustrd")?.joinToString(" ") { it.text() }.orEmpty()
                val addtl = e.child("AddtlNtryInf")?.text().orEmpty()
                val fromText = if (addtl.isNotBlank()) AbnAmroDescription.parse(addtl) else null
                val family = e.descendants("Fmly").firstOrNull()
                val fam = family?.child("Cd")?.text().orEmpty()
                val sub = family?.child("SubFmlyCd")?.text().orEmpty()
                val kind = when {
                    fromText != null && fromText.kind != BankLine.Kind.OTHER -> fromText.kind
                    fam == "CCRD" && sub == "CWDL" -> BankLine.Kind.CASH_MACHINE
                    fam == "CCRD" -> BankLine.Kind.CARD
                    fam == "IDDT" || fam == "RDDT" -> BankLine.Kind.DIRECT_DEBIT
                    fam == "ICDT" || fam == "RCDT" -> BankLine.Kind.TRANSFER
                    else -> BankLine.Kind.OTHER
                }
                val merchant = when {
                    party.isNotBlank() && !(kind == BankLine.Kind.CARD && fromText != null) -> AbnAmroDescription.titleCase(party.trim())
                    fromText != null -> fromText.merchant
                    ustrd.isNotBlank() -> ustrd.take(40)
                    else -> "Bank transaction"
                }
                val details = listOf(addtl, ustrd).filter { it.isNotBlank() }.joinToString(" · ")
                raws += Raw(account, date, if (debit) -value else value, amtEl.getAttribute("Ccy").ifEmpty { "EUR" }, merchant, details, kind, fromText?.paidWithPhone == true)
            }
        }
        val ids = LineIds.assign("bank", raws.map { BankKeys.key(it.account, it.date, it.amount) })
        return raws.mapIndexed { i, r -> BankLine(r.date, r.amount, r.currency, r.merchant, r.details, r.kind, ids[i], r.phone) }
    }

    private fun Element.text(): String = textContent.trim()
    private fun Element.child(name: String): Element? = childrenNamed(name).firstOrNull()
    private fun Element.childrenNamed(name: String): List<Element> {
        val out = mutableListOf<Element>()
        val nodes = childNodes
        for (i in 0 until nodes.length) {
            val n = nodes.item(i)
            if (n is Element && (n.localName ?: n.nodeName) == name) out += n
        }
        return out
    }
    private fun Element.descendants(name: String): List<Element> {
        val list = getElementsByTagNameNS("*", name)
        return (0 until list.length).map { list.item(it) as Element }
    }
}

/**
 * The same transaction gets the same id whether it arrives in a TXT or a CAMT.053 file, and in
 * any download that overlaps an earlier one: account, booking date and amount, plus a counter for
 * identical ones on the same day.
 */
internal object BankKeys {
    fun key(account: String, date: LocalDate, amountCents: Long): String {
        val digits = account.filter { it.isDigit() }.takeLast(10).trimStart('0')
        return "$digits|$date|$amountCents"
    }
}
