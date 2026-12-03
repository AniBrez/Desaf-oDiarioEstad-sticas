package app.wheremyeurosgo.domain

/**
 * Every category belongs to one of these groups. The first eight are spending, drawn in the
 * charts in this order with one fixed colour each; MONEY_MOVES holds money that is not spending
 * (income, transfers between your own accounts, cash withdrawals), which the totals leave out.
 * The set is fixed on purpose: a ninth colour would no longer be told apart from the others.
 */
enum class Group(val label: String) {
    HOUSING("Housing"),
    FOOD("Food"),
    TRANSPORT("Transport"),
    LIFESTYLE("Lifestyle"),
    SHOPPING("Shopping"),
    ADMIN("Admin"),
    EDUCATION("Education"),
    OTHER("Other"),
    MONEY_MOVES("Not spending");

    val countsAsSpending: Boolean get() = this != MONEY_MOVES

    companion object {
        val spending: List<Group> = entries.filter { it.countsAsSpending }

        fun fromName(name: String?): Group? =
            entries.firstOrNull { it.name.equals(name, true) || it.label.equals(name, true) }
    }
}

data class CategorySeed(val name: String, val group: Group)

object DefaultCategories {
    const val UNCATEGORIZED = "Uncategorized"
    const val INCOME = "Income"
    const val TRANSFERS = "Transfers"
    const val CASH_WITHDRAWALS = "Cash withdrawals"

    /** Names match the "Where My Euros Go" dashboard, so its history imports one to one. */
    val all: List<CategorySeed> = listOf(
        CategorySeed("Rent & Mortgage", Group.HOUSING),
        CategorySeed("Utilities & Internet", Group.HOUSING),
        CategorySeed("Groceries", Group.FOOD),
        CategorySeed("Dining Out & Cafes", Group.FOOD),
        CategorySeed("Public Transit", Group.TRANSPORT),
        CategorySeed("Flights & Hotels", Group.TRANSPORT),
        CategorySeed("Fuel & Charging", Group.TRANSPORT),
        CategorySeed("Rideshare & Taxi", Group.TRANSPORT),
        CategorySeed("Subscriptions", Group.LIFESTYLE),
        CategorySeed("Fitness & Health", Group.LIFESTYLE),
        CategorySeed("Entertainment", Group.LIFESTYLE),
        CategorySeed("Clothing", Group.SHOPPING),
        CategorySeed("Electronics", Group.SHOPPING),
        CategorySeed("Household & Personal Care", Group.SHOPPING),
        CategorySeed("Fees & Fines", Group.ADMIN),
        CategorySeed("Tuition", Group.EDUCATION),
        CategorySeed("Gifts & Donations", Group.OTHER),
        CategorySeed(UNCATEGORIZED, Group.OTHER),
        CategorySeed(INCOME, Group.MONEY_MOVES),
        CategorySeed(TRANSFERS, Group.MONEY_MOVES),
        CategorySeed(CASH_WITHDRAWALS, Group.MONEY_MOVES),
        CategorySeed("Savings & Investments", Group.MONEY_MOVES),
    )
}
