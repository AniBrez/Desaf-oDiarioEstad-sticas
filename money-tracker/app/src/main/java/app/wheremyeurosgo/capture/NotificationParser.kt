package app.wheremyeurosgo.capture

import app.wheremyeurosgo.domain.Money

/** The apps whose notifications are read. Notifications from any other app are ignored unread. */
enum class NotificationSource(val packageName: String, val label: String) {
    GOOGLE_WALLET("com.google.android.apps.walletnfcrel", "Google Wallet"),
    ABN_AMRO("com.abnamro.nl.mobile.payments", "ABN AMRO");

    companion object {
        fun forPackage(packageName: String): NotificationSource? = entries.firstOrNull { it.packageName == packageName }
    }
}

/** A payment read from a notification. [amountCents] is always positive; [isCredit] says money came in. */
data class ParsedPayment(
    val amountCents: Long,
    val currency: String,
    val merchant: String?,
    val isCredit: Boolean,
)

/**
 * Reads the amount, direction and merchant out of a payment notification's title and text.
 *
 * Neither Google nor ABN AMRO documents these notifications, and their wording depends on the
 * phone's language, so this reads them loosely, in English, Dutch and German: the first amount
 * with a currency, words such as "paid"/"betaald"/"bezahlt" or "refund"/"bijgeschreven", and the
 * merchant from the title or from "at …"/"bij …"/"bei …". Notifications it cannot read are kept
 * in the in-app log, so the parser can be improved from real examples.
 */
object NotificationParser {

    private const val CODES = "EUR|CHF|USD|GBP|RON|PLN|CZK|SEK|NOK|DKK|HUF|TRY|JPY|AUD|CAD"
    private const val NUM = "\\d{1,3}(?:[.,\u00a0\u202f]\\d{3})+(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?"

    private val amountRe = Regex(
        "(?<signA>[-−+])?\\s?(?<curA>€|\\$|£|\\b(?:$CODES)\\b)\\s?(?<signA2>[-−])?\\s?(?<numA>$NUM)(?!\\d)" +
            "|(?<signB>[-−+])?(?<numB>(?<!\\d)(?:$NUM))\\s?(?<curB>€|\\b(?:$CODES)\\b)",
    )

    private val creditWords = Regex(
        "(?i)\\b(refund|refunded|terugbetaling|terugbetaald|terugstorting|erstattung|erstattet|r[üu]ckzahlung|" +
            "gutschrift|gutgeschrieben|bijgeschreven|bijschrijving|ontvangen|received|credited|incoming|money in|" +
            "eingegangen|zahlungseingang)\\b",
    )
    private val debitWords = Regex(
        "(?i)\\b(paid|betaald|bezahlt|afgeschreven|afschrijving|debited|spent|uitgegeven|abgebucht|payment|" +
            "betaling|zahlung|purchase|aankoop|kauf|charged|pinbetaling|contactless|contactloos|kontaktlos)\\b",
    )
    private val notAPayment = Regex(
        "(?i)\\b(saldo|balance|kontostand|limit|limiet|verify|verifieer|code|pass|ticket|boarding)\\b",
    )
    /** Offers and rewards mention amounts and "purchase" but are never a payment. */
    private val promotion = Regex(
        "(?i)\\b(cashback|reward|rewards|beloning|offer|aanbieding|angebot|bonus|korting|rabatt|discount|win|gewinnen)\\b",
    )
    private val genericTitle = Regex(
        "(?i)^(google wallet|google pay|wallet|abn amro|abn amro bank|abn amro app|payment|payments|payment made|" +
            "betaling|betalingen|zahlung|transaction|transactie|transaktion|afschrijving|bijschrijving|purchase|" +
            "aankoop|card payment|kaartbetaling|pinbetaling|notification|melding|mitteilung|new transaction|" +
            "nieuwe transactie|paid|betaald|bezahlt)$",
    )
    private val merchantAfterWord = Regex(
        "(?i)\\b(?:at|bij|bei|aan|naar|to|an|voor|for|from|van|von)\\s+(.+?)" +
            "(?=\\s+(?:op|on|am|via|met|with|mit|using|is|was|has|have|heeft|wurde|ist)\\b|[.,;:!\\n(]|\\s+[-–]|\\s*$)",
    )
    private val cardRef = Regex("[•·*]{2,}\\s?\\d{2,4}")

    fun parse(source: NotificationSource, title: String, text: String): ParsedPayment? {
        val all = "$title\n$text"
        val m = amountRe.find(all) ?: return null
        val g = m.groups
        val numText = g["numA"]?.value ?: g["numB"]?.value ?: return null
        val cents = Money.parse(numText) ?: return null
        if (cents <= 0) return null
        val currency = when (val c = g["curA"]?.value ?: g["curB"]?.value) {
            "€" -> "EUR"
            "$" -> "USD"
            "£" -> "GBP"
            null -> "EUR"
            else -> c.uppercase()
        }
        val sign = g["signA"]?.value ?: g["signA2"]?.value ?: g["signB"]?.value
        if (promotion.containsMatchIn(all)) return null
        val credit = creditWords.containsMatchIn(all)
        val debit = debitWords.containsMatchIn(all)
        if (notAPayment.containsMatchIn(all) && !credit && !debit) return null
        val isCredit = sign == "+" || (credit && sign != "-" && sign != "−")
        if (source == NotificationSource.ABN_AMRO && !credit && !debit && sign == null) return null

        val titleClean = clean(title)
        val titleUsable = titleClean.isNotEmpty() && !genericTitle.matches(titleClean) && amountRe.find(titleClean) == null
        val fromText = merchantAfterWord.find(text)?.groupValues?.get(1)?.let(::clean)?.takeIf { it.isNotEmpty() && amountRe.find(it) == null }
        val merchant = when (source) {
            NotificationSource.GOOGLE_WALLET -> if (titleUsable) titleClean else fromText
            NotificationSource.ABN_AMRO -> fromText ?: if (titleUsable) titleClean else null
        }
        return ParsedPayment(cents, currency, merchant, isCredit)
    }

    private fun clean(s: String): String =
        s.replace(cardRef, "").replace(Regex("\\s+"), " ").trim().trim('.', ',', ':', '-', '–', '"', '\'').trim()
}
