package app.wheremyeurosgo.domain

import java.time.LocalDate
import java.time.temporal.ChronoUnit
import kotlin.math.abs

/**
 * Finds the purchase a bank statement line is about, so a payment recorded the moment it
 * happened (from a Google Wallet or ABN AMRO notification, or typed in) is not counted twice
 * when the bank's own record of it is imported later.
 */
object Matching {

    data class Candidate(val id: Long, val date: LocalDate, val amountCents: Long, val currency: String, val merchant: String)

    /**
     * The same amount, booked by the bank from one day before to four days after it was recorded
     * (banks book card payments a day or more later, weekends longer). Among several, the one whose
     * merchant name shares the most words wins, then the closest in time.
     */
    fun findForBankLine(date: LocalDate, amountCents: Long, merchant: String, candidates: List<Candidate>): Candidate? {
        return candidates
            .asSequence()
            .filter { it.amountCents == amountCents && it.currency == "EUR" }
            .map { it to ChronoUnit.DAYS.between(it.date, date) }
            .filter { (_, lag) -> lag in -1..4 }
            .maxWithOrNull(compareBy<Pair<Candidate, Long>> { MerchantKey.similarity(it.first.merchant, merchant) }.thenBy { -abs(it.second) })
            ?.first
    }

    /** Two notifications about one payment (Google Wallet and the bank app): same amount, within 15 minutes. */
    const val SAME_PAYMENT_WINDOW_MS: Long = 15 * 60 * 1000
}
