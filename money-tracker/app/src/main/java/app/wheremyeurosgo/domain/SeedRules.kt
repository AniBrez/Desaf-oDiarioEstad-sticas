package app.wheremyeurosgo.domain

/**
 * What the app knows before it has learned anything from you: common shops and services in the
 * Netherlands and Germany (and a few beyond), by category name. Your own labels always win over
 * these, and as you label purchases the learned model takes over.
 *
 * Each entry is matched as whole words, so "bar" does not match "barber". When several match, the
 * longest phrase wins ("uber eats" beats "uber", "amazon prime" beats "amazon").
 */
object SeedRules {

    private val table: Map<String, List<String>> = mapOf(
        "Groceries" to listOf(
            "albert heijn", "ah to go", "jumbo", "lidl", "aldi", "dirk", "dekamarkt", "vomar",
            "hoogvliet", "coop", "spar", "picnic", "crisp", "ekoplaza", "marqt", "edeka", "rewe",
            "penny", "netto", "kaufland", "nahkauf", "v markt", "tegut", "norma", "denns",
            "alnatura", "migros", "denner", "carrefour", "intermarche", "mercadona", "tesco",
            "sainsbury", "mega image", "profi", "billa", "hofer", "lidl sagt danke", "flink",
            "getir", "gorillas", "supermarkt", "supermarket",
        ),
        "Dining Out & Cafes" to listOf(
            "starbucks", "mcdonald", "mcdonalds", "burger king", "kfc", "subway", "dominos",
            "new york pizza", "thuisbezorgd", "takeaway", "lieferando", "uber eats", "deliveroo",
            "wolt", "just eat", "cafe", "coffee", "koffie", "kaffee", "espresso", "bakery",
            "bakkerij", "bakker", "baeckerei", "backerei", "backstube", "bistro", "restaurant",
            "ristorante", "trattoria", "pizzeria", "pizza", "sushi", "kebab", "doener", "doner",
            "imbiss", "burger", "burgermeister", "grill", "brasserie", "eetcafe", "bar", "pub",
            "kneipe", "biergarten", "wirtshaus", "gasthaus", "gasthof", "braeu", "brauhaus",
            "kantine", "mensa", "canteen", "deandavid", "rischart", "vapiano", "five guys",
            "la place", "febo", "smullers", "kiosk", "dunkin", "tim hortons", "pret a manger",
        ),
        "Public Transit" to listOf(
            "ns", "ns groep", "ns reizigers", "gvb", "ret", "htm", "ov chipkaart", "ovpay",
            "translink", "arriva", "connexxion", "qbuzz", "keolis", "mvg", "mvv", "db vertrieb",
            "deutsche bahn", "db bahn", "bahn", "bvg", "hvv", "rmv", "vbb", "flixbus", "flixtrain",
            "sbb", "oebb", "sncf", "eurostar", "trenitalia", "renfe", "vbz", "stb",
        ),
        "Rideshare & Taxi" to listOf(
            "uber", "bolt", "lime", "tier", "dott", "felyx", "go sharing", "voi", "freenow",
            "free now", "taxi", "cabify", "share now", "miles mobility", "greenwheels", "mywheels",
            "swapfiets",
        ),
        "Flights & Hotels" to listOf(
            "klm", "transavia", "ryanair", "easyjet", "lufthansa", "eurowings", "wizz air",
            "wizzair", "vueling", "condor", "air france", "airfrance", "booking", "airbnb", "hotel",
            "hostel", "motel", "expedia", "trivago", "agoda", "hotels", "ibis", "marriott", "hilton",
        ),
        "Fuel & Charging" to listOf(
            "shell", "bp", "esso", "totalenergies", "aral", "tango", "tinq", "texaco", "avia", "omv",
            "agip", "lukoil", "rompetrol", "petrom", "fastned", "allego", "ionity", "supercharger",
            "chargepoint", "shell recharge",
        ),
        "Rent & Mortgage" to listOf(
            "huur", "miete", "kaltmiete", "warmmiete", "rent", "hypotheek", "mortgage",
        ),
        "Utilities & Internet" to listOf(
            "vodafone", "kpn", "ziggo", "odido", "t mobile", "tmobile", "simyo", "lebara", "lyca",
            "tele", "youfone", "drillisch", "telekom", "congstar", "eneco", "vattenfall", "essent",
            "greenchoice", "budget energie", "vandebron", "stadtwerke", "swm", "eon", "waternet",
            "vitens", "evides", "internet", "energie", "strom",
        ),
        "Subscriptions" to listOf(
            "spotify", "netflix", "disney", "disney plus", "videoland", "hbo", "youtube",
            "youtube premium", "google one", "google storage", "google play", "apple bill",
            "itunes", "icloud", "chatgpt", "openai", "anthropic", "claude", "mullvad", "nordvpn",
            "proton", "amazon prime", "prime video", "amazon digital", "amazon monthly digital",
            "amzn digital", "audible", "kindle", "geoguessr", "duolingo", "patreon", "dropbox",
            "microsoft", "adobe", "notion", "github", "deezer", "tidal", "dazn", "viaplay",
        ),
        "Fitness & Health" to listOf(
            "fit star", "fitstar", "basic fit", "mcfit", "anytime fitness", "sportcity",
            "trainmore", "urban sports", "gym", "fitness", "apotheke", "apotheek", "pharmacy",
            "huisarts", "tandarts", "zahnarzt", "arzt", "doctor", "dokter", "klinik", "kliniek",
            "hospital", "ziekenhuis", "physio", "fysio", "specsavers", "pearle", "zilveren kruis",
            "menzis", "vgz",
        ),
        "Entertainment" to listOf(
            "cinema", "kino", "pathe", "vue", "cineplex", "ticketmaster", "eventbrite", "eventim",
            "steam", "playstation", "nintendo", "xbox", "museum", "theater", "theatre", "concert",
            "festival", "zoo", "botanischer garten", "bowling",
        ),
        "Clothing" to listOf(
            "hm", "zara", "uniqlo", "primark", "ca", "tom tailor", "zalando", "about you", "asos",
            "nike", "adidas", "decathlon", "we fashion", "jack jones", "bershka", "pull bear",
            "mango", "snipes", "foot locker", "tk maxx", "peek cloppenburg", "esprit",
        ),
        "Electronics" to listOf(
            "mediamarkt", "media markt", "saturn", "coolblue", "apple store", "alternate", "conrad",
            "cyberport", "notebooksbilliger", "belsimpel",
        ),
        "Household & Personal Care" to listOf(
            "amazon", "amzn", "amzn mktp", "bol", "hema", "action", "kruidvat", "etos", "dm",
            "dm drogerie", "rossmann", "mueller", "muller", "ikea", "gamma", "praxis", "karwei",
            "hornbach", "obi", "bauhaus", "xenos", "blokker", "flying tiger", "tedi", "douglas",
            "sanifair", "duty free",
        ),
        "Fees & Fines" to listOf(
            "cjib", "belastingdienst", "gemeente", "kvr", "finanzamt", "rundfunk",
            "beitragsservice", "abn amro bank", "inkasso", "incasso bureau", "deurwaarder", "boete",
        ),
        "Tuition" to listOf(
            "tum", "duo", "university", "universiteit", "universitaet", "hochschule",
            "studiengebuehr", "collegegeld", "tuition", "coursera", "udemy",
        ),
        "Cash withdrawals" to listOf("geldmaat", "geldautomaat", "atm", "cash withdrawal"),
        "Savings & Investments" to listOf(
            "spaarrekening", "savings", "degiro", "trade republic", "scalable capital", "bux",
            "meesman", "brand new day",
        ),
    )

    data class Entry(val tokens: List<String>, val category: String)

    val entries: List<Entry> = table.flatMap { (category, phrases) ->
        phrases.map { Entry(MerchantKey.tokens(it).ifEmpty { listOf(it) }, category) }
    }.sortedWith(compareByDescending<Entry> { it.tokens.size }.thenByDescending { it.tokens.sumOf { t -> t.length } })

    /** The best-matching seed for these words, or null. */
    fun match(tokens: List<String>): Entry? = entries.firstOrNull { e -> containsRun(tokens, e.tokens) }

    private fun containsRun(hay: List<String>, needle: List<String>): Boolean {
        if (needle.isEmpty() || needle.size > hay.size) return false
        for (i in 0..hay.size - needle.size) {
            var ok = true
            for (j in needle.indices) if (hay[i + j] != needle[j]) { ok = false; break }
            if (ok) return true
        }
        return false
    }
}
