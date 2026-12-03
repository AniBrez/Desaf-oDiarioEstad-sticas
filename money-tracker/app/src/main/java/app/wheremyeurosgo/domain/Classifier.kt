package app.wheremyeurosgo.domain

import kotlin.math.exp
import kotlin.math.ln

/** A category the app proposes for a purchase, and why. */
data class Suggestion(
    val categoryId: Long?,
    val confidence: Double,
    val reason: Reason,
    /** The words, rule or merchant that decided it, for "why this category?". */
    val evidence: String = "",
) {
    enum class Reason { YOUR_RULE, LEARNED, KNOWN_MERCHANT, DESCRIPTION, MONEY_IN, CASH_MACHINE, NONE }

    val isConfident: Boolean get() = categoryId != null && reason != Reason.NONE
}

/** A purchase whose category a person chose (or that came from your history): the learning material. */
data class Example(val merchant: String, val categoryId: Long)

data class CategoryRef(val id: Long, val name: String, val group: Group)

data class Rule(val merchantKey: String, val categoryId: Long)

/**
 * Picks a category for a merchant, in this order:
 *
 * 1. A rule you made by relabelling ("always put EDEKA in Groceries").
 * 2. What it learned from your own labelled purchases, when that is clear-cut: a naive Bayes model
 *    over the words of the merchant names, so "EDEKA SUEDSTADT" follows the many "EDEKA" you
 *    labelled. Clear-cut means at least 80% sure, backed by at least two of your purchases.
 * 3. Known shops and services ([SeedRules]).
 * 4. The learned model when it is fairly sure (55%).
 * 5. Known words in the bank's description (for example "huur" for rent).
 *
 * Money coming in uses only 1, 2 and 4 (a refund from a shop you labelled lands in that shop's
 * category, as a minus amount); otherwise it is Income. Anything else is left Uncategorized and
 * flagged for review.
 */
class Classifier(
    categories: List<CategoryRef>,
    rules: List<Rule>,
    examples: List<Example>,
) {
    private val byId = categories.associateBy { it.id }
    private val idByName = categories.associate { it.name.lowercase() to it.id }
    private val rules = rules.filter { it.categoryId in byId }
    private val uncategorized = idByName[DefaultCategories.UNCATEGORIZED.lowercase()]
    private val income = idByName[DefaultCategories.INCOME.lowercase()]
    private val cashWithdrawals = idByName[DefaultCategories.CASH_WITHDRAWALS.lowercase()]

    // Naive Bayes counts: token -> category -> occurrences.
    private val tokenCounts = HashMap<String, HashMap<Long, Int>>()
    private val tokensPerCategory = HashMap<Long, Int>()
    private val docsPerCategory = HashMap<Long, Int>()
    private var docs = 0

    init {
        for (e in examples) {
            if (e.categoryId !in byId || e.categoryId == uncategorized) continue
            val tokens = MerchantKey.tokens(e.merchant).distinct()
            if (tokens.isEmpty()) continue
            docs++
            docsPerCategory.merge(e.categoryId, 1, Int::plus)
            for (t in tokens) {
                tokenCounts.getOrPut(t) { HashMap() }.merge(e.categoryId, 1, Int::plus)
                tokensPerCategory.merge(e.categoryId, 1, Int::plus)
            }
        }
    }

    fun suggest(merchant: String, details: String = "", isCredit: Boolean = false, cashMachine: Boolean = false): Suggestion {
        if (cashMachine && cashWithdrawals != null && !isCredit) {
            return Suggestion(cashWithdrawals, 0.95, Suggestion.Reason.CASH_MACHINE, "Cash machine")
        }
        val key = MerchantKey.of(merchant)
        ruleFor(key)?.let { return Suggestion(it.categoryId, 1.0, Suggestion.Reason.YOUR_RULE, it.merchantKey) }

        val tokens = MerchantKey.tokens(merchant)
        val learned = bayes(tokens)
        if (learned != null && learned.confidence >= 0.8 && learned.support >= 2) {
            return Suggestion(learned.categoryId, learned.confidence, Suggestion.Reason.LEARNED, learned.evidence)
        }
        if (!isCredit) {
            seed(tokens)?.let { (id, words) -> return Suggestion(id, 0.85, Suggestion.Reason.KNOWN_MERCHANT, words) }
        }
        if (learned != null && learned.confidence >= 0.55) {
            return Suggestion(learned.categoryId, learned.confidence, Suggestion.Reason.LEARNED, learned.evidence)
        }
        if (!isCredit && details.isNotBlank()) {
            seed(MerchantKey.tokens(details))?.let { (id, words) -> return Suggestion(id, 0.6, Suggestion.Reason.DESCRIPTION, words) }
        }
        if (isCredit && income != null) return Suggestion(income, 0.7, Suggestion.Reason.MONEY_IN)
        return Suggestion(uncategorized, 0.0, Suggestion.Reason.NONE)
    }

    /** The rule that applies to this merchant key: an exact one first, then the closest. */
    fun ruleFor(key: String): Rule? {
        if (key.isEmpty()) return null
        var best: Rule? = null
        var bestStrength = 0
        for (r in rules) {
            val s = MerchantKey.matchStrength(r.merchantKey, key)
            if (s > bestStrength) {
                best = r
                bestStrength = s
            }
        }
        return best
    }

    private fun seed(tokens: List<String>): Pair<Long, String>? {
        val entry = SeedRules.match(tokens) ?: return null
        val id = idByName[entry.category.lowercase()] ?: return null
        return id to entry.tokens.joinToString(" ")
    }

    private data class Learned(val categoryId: Long, val confidence: Double, val support: Int, val evidence: String)

    private fun bayes(tokens: List<String>): Learned? {
        val known = tokens.distinct().filter { it in tokenCounts }
        if (known.isEmpty() || docsPerCategory.isEmpty()) return null
        val vocab = tokenCounts.size.toDouble()
        val nCats = docsPerCategory.size.toDouble()
        val alpha = 0.5
        val scores = docsPerCategory.keys.associateWith { c ->
            var s = ln((docsPerCategory.getValue(c) + 1.0) / (docs + nCats))
            val total = tokensPerCategory.getValue(c)
            for (t in known) {
                val n = tokenCounts.getValue(t)[c] ?: 0
                s += ln((n + alpha) / (total + alpha * vocab))
            }
            s
        }
        val max = scores.values.max()
        val z = scores.values.sumOf { exp(it - max) }
        val (top, topScore) = scores.maxBy { it.value }
        val support = known.maxOf { tokenCounts.getValue(it)[top] ?: 0 }
        val evidence = known.filter { (tokenCounts.getValue(it)[top] ?: 0) > 0 }.joinToString(" ")
        return Learned(top, exp(topScore - max) / z, support, evidence)
    }
}
