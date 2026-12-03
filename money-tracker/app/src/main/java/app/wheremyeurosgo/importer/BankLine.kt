package app.wheremyeurosgo.importer

import java.security.MessageDigest
import java.time.LocalDate

/** One line of a bank statement. [amountCents] carries the bank's sign: negative is money out. */
data class BankLine(
    val date: LocalDate,
    val amountCents: Long,
    val currency: String,
    val merchant: String,
    val details: String,
    val kind: Kind,
    /** Stable across re-imports of an overlapping period, so nothing is added twice. */
    val externalId: String,
    val paidWithPhone: Boolean = false,
) {
    enum class Kind { CARD, CASH_MACHINE, TRANSFER, DIRECT_DEBIT, IDEAL, BANK_FEE, OTHER }

    /** In the app's convention: positive is spent. */
    val spentCents: Long get() = -amountCents
}

internal object LineIds {
    /** A hash of the line's own content, with a counter for identical lines in one file. */
    fun assign(prefix: String, keys: List<String>): List<String> {
        val seen = HashMap<String, Int>()
        return keys.map { k ->
            val n = seen.merge(k, 1, Int::plus)!!
            "$prefix:" + sha1(k).take(16) + if (n > 1) "#$n" else ""
        }
    }

    private fun sha1(s: String): String =
        MessageDigest.getInstance("SHA-1").digest(s.toByteArray()).joinToString("") { "%02x".format(it) }
}
