package app.wheremyeurosgo.importer

/**
 * Reads the free-text description ABN AMRO puts on each transaction. The formats seen in its
 * TXT export (and in CAMT.053's additional entry information):
 *
 * - Card payments: `BEA, Google Pay   ALBERT HEIJN 1234,PAS123   NR:AB12CD, 01.11.26/14:22   AMSTERDAM`
 *   (BEA = payment terminal, GEA = cash machine, ECOM = online card payment).
 * - SEPA, structured: `/TRTP/SEPA OVERBOEKING/IBAN/NL..../BIC/ABNANL2A/NAME/J Doe/REMI/dinner/EREF/NOTPROVIDED`
 *   (also iDEAL and SEPA Incasso direct debits).
 * - SEPA, labelled (older): `SEPA Overboeking   IBAN: NL..   BIC: ..   Naam: J Doe   Omschrijving: dinner`.
 * - Bank costs: `ABN AMRO Bank N.V.   Basic Package ...`.
 */
object AbnAmroDescription {

    data class Parsed(val merchant: String, val remittance: String, val kind: BankLine.Kind, val paidWithPhone: Boolean)

    private val cardRe = Regex(
        "^(BEA|GEA|ECOM|eCom|CCV)\\b,?\\s*(Betaalpas|Google Pay|Apple Pay|Garmin Pay|Fitbit Pay|Creditcard|Debit Mastercard|Visa Debit)?\\s*(?:contactloos\\s+)?(.+?)(?:,\\s?PAS\\s?\\d+|\\s+NR:|$)",
        RegexOption.IGNORE_CASE,
    )
    private val sepaMarkers = setOf(
        "TRTP", "CSID", "NAME", "MARF", "REMI", "IBAN", "BIC", "EREF", "ORDP", "BENM", "ADDR", "ID",
        "RTRN", "PURP", "ULTD", "ULTB", "SVCL", "CNTP", "ISDT", "PREF",
    )
    private val markerAt = Regex("(?=/([A-Z]{2,4})/)")
    private val labelRe = Regex("\\b(IBAN|BIC|Naam|Omschrijving|Kenmerk|Machtiging|Incassant|Voor|Betalingskenm\\.?):\\s*", RegexOption.IGNORE_CASE)

    fun parse(raw: String): Parsed {
        val text = raw.replace(Regex("\\s+"), " ").trim()

        cardRe.find(text)?.let { m ->
            val prefix = m.groupValues[1].uppercase()
            val method = m.groupValues[2]
            val merchant = m.groupValues[3].trim().trimEnd(',')
            val kind = if (prefix == "GEA") BankLine.Kind.CASH_MACHINE else BankLine.Kind.CARD
            val phone = method.contains("Google", true) || method.contains("Apple", true) ||
                method.contains("Garmin", true) || method.contains("Fitbit", true)
            if (merchant.isNotEmpty()) return Parsed(titleCase(merchant), "", kind, phone)
        }

        if (text.contains("/TRTP/") || text.startsWith("/")) {
            val fields = sepaFields(text)
            val type = fields["TRTP"].orEmpty()
            val kind = when {
                type.contains("iDEAL", true) -> BankLine.Kind.IDEAL
                type.contains("Incasso", true) -> BankLine.Kind.DIRECT_DEBIT
                type.contains("Overboeking", true) || type.contains("Transfer", true) -> BankLine.Kind.TRANSFER
                else -> BankLine.Kind.OTHER
            }
            val name = fields["NAME"].orEmpty().trim()
            val remi = fields["REMI"].orEmpty().trim()
            return Parsed(nameFor(name, remi), remi, kind, false)
        }

        if (labelRe.containsMatchIn(text)) {
            val fields = labelledFields(text)
            val head = text.substringBefore(":").substringBeforeLast(" ").lowercase()
            val kind = when {
                head.contains("ideal") -> BankLine.Kind.IDEAL
                head.contains("incasso") -> BankLine.Kind.DIRECT_DEBIT
                head.contains("overboeking") -> BankLine.Kind.TRANSFER
                else -> BankLine.Kind.OTHER
            }
            val name = fields["naam"] ?: fields["incassant"] ?: ""
            val remi = fields["omschrijving"].orEmpty()
            if (name.isNotBlank() || remi.isNotBlank()) return Parsed(nameFor(name, remi), remi, kind, false)
        }

        if (text.startsWith("ABN AMRO Bank", true)) {
            return Parsed("ABN AMRO Bank", text.removePrefix("ABN AMRO Bank N.V.").trim(), BankLine.Kind.BANK_FEE, false)
        }

        return Parsed(text.take(40).trim().ifEmpty { "Bank transaction" }, text, BankLine.Kind.OTHER, false)
    }

    private fun nameFor(name: String, remi: String): String {
        if (name.contains("TIKKIE", true)) {
            // "Tikkie ID 001234567890, Pizza avond, Van J Doe, NL12ABNA0123456789"
            val what = remi.split(',').map { it.trim() }.getOrNull(1)?.takeIf { it.isNotEmpty() && !it.startsWith("Van ", true) }
            return if (what != null) "Tikkie · $what" else "Tikkie"
        }
        return name.ifEmpty { remi.take(40) }.ifEmpty { "Bank transfer" }
    }

    private fun sepaFields(text: String): Map<String, String> {
        // Markers share slashes ("/TRTP/iDEAL/IBAN/"), so look for every "/XXXX/" with a lookahead.
        val found = mutableListOf<Pair<String, Int>>()
        var lastEnd = -1
        for (m in markerAt.findAll(text)) {
            val name = m.groupValues[1]
            val start = m.range.first
            if (name !in sepaMarkers || start < lastEnd) continue
            found += name to start
            lastEnd = start + name.length + 1 // the closing slash, which may open the next marker
        }
        val out = LinkedHashMap<String, String>()
        for ((i, f) in found.withIndex()) {
            val valueStart = f.second + f.first.length + 2
            val valueEnd = found.getOrNull(i + 1)?.second ?: text.length
            if (valueStart <= valueEnd) out.putIfAbsent(f.first, text.substring(valueStart, valueEnd).trim())
        }
        return out
    }

    private fun labelledFields(text: String): Map<String, String> {
        val marks = labelRe.findAll(text).toList()
        val out = HashMap<String, String>()
        for ((idx, m) in marks.withIndex()) {
            val end = marks.getOrNull(idx + 1)?.range?.first ?: text.length
            out.putIfAbsent(m.groupValues[1].lowercase().trimEnd('.'), text.substring(m.range.last + 1, end).trim())
        }
        return out
    }

    /** "ALBERT HEIJN 1234" -> "Albert Heijn 1234"; mixed-case names are left alone. */
    fun titleCase(s: String): String {
        if (s.any { it.isLowerCase() }) return s
        return s.lowercase().split(' ').joinToString(" ") { w ->
            if (w.length <= 3 && w.all { it.isLetter() } && w in setOf("bv", "nv", "dm", "bp", "hm", "kfc", "ns", "gvb", "ret", "htm", "mvg", "db")) w.uppercase()
            else w.replaceFirstChar { it.titlecase() }
        }
    }
}
