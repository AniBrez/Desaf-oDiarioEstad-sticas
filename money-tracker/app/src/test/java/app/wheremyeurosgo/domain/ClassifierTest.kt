package app.wheremyeurosgo.domain

import org.junit.Assert.assertEquals
import org.junit.Test

class ClassifierTest {
    private val groceries = CategoryRef(1, "Groceries", Group.FOOD)
    private val dining = CategoryRef(2, "Dining Out & Cafes", Group.FOOD)
    private val uncategorized = CategoryRef(3, "Uncategorized", Group.OTHER)
    private val income = CategoryRef(4, "Income", Group.MONEY_MOVES)
    private val cash = CategoryRef(5, "Cash withdrawals", Group.MONEY_MOVES)
    private val subscriptions = CategoryRef(6, "Subscriptions", Group.LIFESTYLE)
    private val fitness = CategoryRef(7, "Fitness & Health", Group.LIFESTYLE)
    private val rent = CategoryRef(8, "Rent & Mortgage", Group.HOUSING)
    private val all = listOf(groceries, dining, uncategorized, income, cash, subscriptions, fitness, rent)

    private fun clf(rules: List<Rule> = emptyList(), examples: List<Example> = emptyList()) = Classifier(all, rules, examples)

    @Test fun `known shops are recognised from the start`() {
        val s = clf().suggest("ALBERT HEIJN 1234 AMSTERDAM")
        assertEquals(groceries.id, s.categoryId)
        assertEquals(Suggestion.Reason.KNOWN_MERCHANT, s.reason)
        assertEquals(dining.id, clf().suggest("Starbucks Hauptbahnhof").categoryId)
    }

    @Test fun `learns from your own labels`() {
        val examples = listOf(
            Example("Kletterhalle Thalkirchen", fitness.id),
            Example("KLETTERHALLE THALKIRCHEN 22", fitness.id),
            Example("Kletterhalle Freimann", fitness.id),
            Example("Jumbo", groceries.id),
        )
        val s = clf(examples = examples).suggest("KLETTERHALLE THALKIRCHEN MUENCHEN")
        assertEquals(fitness.id, s.categoryId)
        assertEquals(Suggestion.Reason.LEARNED, s.reason)
    }

    @Test fun `what you learned beats the built-in list when it is clear-cut`() {
        // You file a bakery's purchases under Groceries; the built-in list would say Dining.
        val examples = List(3) { Example("Bakkerij Bart", groceries.id) }
        assertEquals(groceries.id, clf(examples = examples).suggest("BAKKERIJ BART").categoryId)
    }

    @Test fun `your rules come first`() {
        val s = clf(rules = listOf(Rule("albert heijn", subscriptions.id))).suggest("Albert Heijn 1234")
        assertEquals(subscriptions.id, s.categoryId)
        assertEquals(Suggestion.Reason.YOUR_RULE, s.reason)
    }

    @Test fun `money in, cash machines and the unknown`() {
        assertEquals(income.id, clf().suggest("Werkgever BV", isCredit = true).categoryId)
        assertEquals(cash.id, clf().suggest("ABN AMRO Bank", cashMachine = true).categoryId)
        val unknown = clf().suggest("XYZ Holding 42")
        assertEquals(uncategorized.id, unknown.categoryId)
        assertEquals(Suggestion.Reason.NONE, unknown.reason)
    }

    @Test fun `a refund from a shop you labelled stays in that shop's category`() {
        val examples = List(3) { Example("Kletterhalle Thalkirchen", fitness.id) }
        assertEquals(fitness.id, clf(examples = examples).suggest("Kletterhalle Thalkirchen", isCredit = true).categoryId)
    }

    @Test fun `words in the bank's description help`() {
        val s = clf().suggest("J Doe", details = "Huur december")
        assertEquals(rent.id, s.categoryId)
        assertEquals(Suggestion.Reason.DESCRIPTION, s.reason)
    }

    @Test fun `a longer known phrase wins over a shorter one`() {
        assertEquals("shell recharge", SeedRules.match(MerchantKey.tokens("Shell Recharge Amsterdam"))?.tokens?.joinToString(" "))
    }
}
