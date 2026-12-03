package app.wheremyeurosgo.domain

import java.text.Normalizer
import java.util.Locale

/**
 * Turns the many spellings of one shop ("ALBERT HEIJN 1234 AMSTERDAM", "Albert Heijn",
 * "Bäckerei Riedmair", "BAECKEREI RIEDMAIR GMBH") into comparable word lists.
 */
object MerchantKey {

    /** Legal forms, articles, web suffixes and payment processors: they say nothing about the shop. */
    private val noise = setOf(
        "bv", "nv", "vof", "gmbh", "mbh", "ag", "kg", "ohg", "ug", "ev", "eg", "co", "ltd", "limited",
        "inc", "llc", "plc", "sa", "sas", "sarl", "srl", "sl", "spa", "ab", "oy", "as", "aps",
        "the", "and", "und", "en", "et", "de", "der", "die", "das", "het", "van", "von", "zum",
        "zur", "du", "la", "le", "les", "com", "www", "nl", "eu", "via", "nr",
        "sumup", "zettle", "izettle", "adyen", "mollie", "stripe", "ccv", "worldline", "payu",
        "buckaroo", "pos", "betaalautomaat",
    )

    fun normalize(text: String): String {
        var s = text.lowercase(Locale.ROOT)
            .replace("ä", "ae").replace("ö", "oe").replace("ü", "ue").replace("ß", "ss")
        s = Normalizer.normalize(s, Normalizer.Form.NFD).replace(Regex("\\p{Mn}+"), "")
        s = s.replace(Regex("['’`´]"), "")
        s = s.replace(Regex("(?<=[a-z0-9])&(?=[a-z0-9])"), "") // h&m -> hm, dean&david -> deandavid
        return s.replace(Regex("[^a-z0-9]+"), " ").trim()
    }

    /** Meaningful words, in order: no numbers (store numbers, card references, dates) and no noise. */
    fun tokens(text: String): List<String> =
        normalize(text).split(' ').filter { it.length >= 2 && it.none(Char::isDigit) && it !in noise }

    /** The first three meaningful words: enough to name a shop, short enough to drop the town. */
    fun of(text: String): String = tokens(text).take(3).joinToString(" ")

    /**
     * Whether two keys name the same merchant: identical, or sharing their first two words, or
     * one is a single word that the other starts with ("edeka" and "edeka suedstadt").
     * Returns the number of leading words shared, or 0.
     */
    fun matchStrength(a: String, b: String): Int {
        if (a.isEmpty() || b.isEmpty()) return 0
        if (a == b) return 100
        val ta = a.split(' ')
        val tb = b.split(' ')
        var shared = 0
        while (shared < ta.size && shared < tb.size && ta[shared] == tb[shared]) shared++
        return when {
            shared >= 2 -> shared
            shared == 1 && (ta.size == 1 || tb.size == 1) && ta[0].length >= 3 -> 1
            else -> 0
        }
    }

    /** Word overlap between two descriptions, 0 to 1. */
    fun similarity(a: String, b: String): Double {
        val sa = tokens(a).toSet()
        val sb = tokens(b).toSet()
        if (sa.isEmpty() || sb.isEmpty()) return 0.0
        return (sa intersect sb).size.toDouble() / (sa union sb).size
    }
}
