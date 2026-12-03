package app.wheremyeurosgo.domain

import kotlin.math.abs
import kotlin.math.roundToLong

/**
 * Amounts are whole cents in a Long. In a transaction, a positive amount is money spent and a
 * negative one is money coming back (a refund, a payback) or coming in.
 */
object Money {

    private val symbols = mapOf("EUR" to "€", "USD" to "$", "GBP" to "£")

    /** "€1,234.56", "-€30.00", "CHF 10.00". */
    fun format(cents: Long, currency: String = "EUR", plusSign: Boolean = false): String {
        val sign = when {
            cents < 0 -> "-"
            plusSign && cents > 0 -> "+"
            else -> ""
        }
        val a = abs(cents)
        val whole = group(a / 100)
        val frac = (a % 100).toString().padStart(2, '0')
        val symbol = symbols[currency]
        return if (symbol != null) "$sign$symbol$whole.$frac" else "$sign$currency $whole.$frac"
    }

    /** Whole euros: "€1,235". */
    fun formatWhole(cents: Long, currency: String = "EUR"): String {
        val rounded = (cents / 100.0).roundToLong()
        val sign = if (rounded < 0) "-" else ""
        val symbol = symbols[currency] ?: "$currency "
        return "$sign$symbol${group(abs(rounded))}"
    }

    /** Compact axis label: "€0", "€500", "€1.5k", "€12k". */
    fun formatAxis(cents: Long): String {
        val euros = cents / 100.0
        return when {
            abs(euros) >= 10_000 -> "€${(euros / 1000).roundToLong()}k"
            abs(euros) >= 1_000 -> {
                val k = (euros / 100).roundToLong() / 10.0
                if (k % 1.0 == 0.0) "€${k.toLong()}k" else "€${k}k"
            }
            else -> "€${euros.roundToLong()}"
        }
    }

    private fun group(n: Long): String {
        val s = n.toString()
        val sb = StringBuilder()
        s.forEachIndexed { i, c ->
            if (i > 0 && (s.length - i) % 3 == 0) sb.append(',')
            sb.append(c)
        }
        return sb.toString()
    }

    /**
     * Reads an amount written by a person or a bank: "12,50", "12.50", "1.234,56", "1,234.56",
     * "1 234,56", "-3", "€ 4,50". A separator followed by one or two digits at the end is the
     * decimal point; any other separator groups thousands. Returns null if there is no number.
     */
    fun parse(text: String): Long? {
        var s = text.trim()
            .replace('−', '-') // minus sign
            .replace(Regex("[€$£\\s  ]|EUR|CHF|USD|GBP"), "")
        if (s.isEmpty()) return null
        var negative = false
        if (s.startsWith("-")) {
            negative = true
            s = s.substring(1)
        } else if (s.startsWith("+")) {
            s = s.substring(1)
        }
        if (s.endsWith("-")) { // some bank exports put the sign last
            negative = true
            s = s.dropLast(1)
        }
        if (!Regex("[0-9.,']+").matches(s) || s.none { it.isDigit() }) return null
        s = s.replace("'", "")
        val lastSep = maxOf(s.lastIndexOf('.'), s.lastIndexOf(','))
        val cents: Long = if (lastSep >= 0 && s.length - lastSep - 1 in 1..2) {
            val intPart = s.substring(0, lastSep).replace(".", "").replace(",", "")
            val frac = s.substring(lastSep + 1).padEnd(2, '0')
            (if (intPart.isEmpty()) 0L else intPart.toLongOrNull() ?: return null) * 100 + frac.toLong()
        } else {
            val digits = s.replace(".", "").replace(",", "")
            (digits.toLongOrNull() ?: return null) * 100
        }
        return if (negative) -cents else cents
    }

    /** Plain editable text for an amount field: 1250 -> "12.50". */
    fun toInput(cents: Long): String {
        val a = abs(cents)
        val s = "${a / 100}.${(a % 100).toString().padStart(2, '0')}"
        return if (cents < 0) "-$s" else s
    }
}
