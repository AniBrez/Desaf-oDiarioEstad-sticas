# Where My Euros Go (Android)

A personal spending tracker for Android. It records Google Wallet and ABN AMRO payments as they
happen, sorts them into categories it learns from you, and shows where your money goes: this
month's total, every month side by side, and a breakdown by category. Set a monthly budget for
groceries or eating out and it tells you, week by week, how much you can still spend. Cash
purchases take a few taps, and new versions install from inside the app. It is the phone version
of the "Where My Euros Go" dashboard, and reads that dashboard's spending CSV, so your history
comes along.

<p>
<img src="app/screenshots/overview.png" width="260" alt="Overview: this month's total, what's left this week, month-by-month bars and the category ring">
<img src="app/screenshots/budgets.png" width="260" alt="Budgets: what's left this week for groceries and eating out, and this month for rent and transport">
<img src="app/screenshots/transactions.png" width="260" alt="Purchases by day, with the ones that need a category marked">
</p>

*(Screenshots use invented demo data.)*

## What it does

| | |
|---|---|
| **Month at a glance** | Spent so far this month, compared with the same day last month; tap the arrows or a bar to look at any month. |
| **Month by month** | Twelve months of stacked bars, one colour per group (Housing, Food, Transport…). A month far above the rest, such as tuition, is cut off with its total written on it, so ordinary months stay readable. |
| **Where it went** | A ring of the month's spending by group; tap a piece or row to see its categories. |
| **Automatic recording** | Reads payment notifications from Google Wallet and the ABN AMRO app (with your permission) and records each payment straight away. |
| **Budgets, week by week** | Give a category a monthly amount. For weekly shopping (groceries, eating out) it shows what you can still spend *this week*, counting what you've already bought; after each payment a notification says what's left. |
| **Everything from ABN AMRO** | Import the TXT or CAMT.053 files you download from ABN AMRO, several at once or zipped: direct debits, transfers, cash withdrawals and card payments. Payments already recorded are matched, and overlapping files add nothing twice. |
| **Learns your categories** | Relabel a purchase and choose “Always put X in Y”; it also learns from every purchase you sort. |
| **Cash** | The *Add cash* button: amount, what it was, done. It suggests the category as you type. |
| **Updates in the app** | Settings › *App updates* finds a new version (once a day, or when you ask), shows what's new and installs it after you confirm. Your data stays. |
| **Your data, your phone** | No account, no bank login, and nothing about your money leaves the phone. Back up to a CSV whenever you like. |

## Install it

1. Download the APK: from the latest
   [release](https://github.com/AniBrez/Desaf-oDiarioEstad-sticas/releases) (`where-my-euros-go-1.x.y.apk`),
   or from the chat where it was built.
2. Open it on your phone and allow installing from that source when Android asks.
3. Open **My Euros** → **Settings** → **Allow notification access**, and switch it on for My Euros.
   Android 13 and later grey this switch out for apps installed from a file ("restricted setting").
   Then: **Open App info** → **⋮** (top right) → **Allow restricted settings**, and try again.
4. To bring in your history, choose **Choose files** in Settings and pick the spending CSV from the
   dashboard, or ABN AMRO downloads (as many as you like).
5. On the **Budgets** tab, add a budget for the categories you want to keep an eye on. Allow
   notifications when Android asks, for the note after each payment.

**Updates.** From version 1.1.0 on, the app updates itself: *Settings › App updates* (or a banner on
the overview) offers a new version once it is released here; tap **Update**. The first time,
Android asks you to allow updates from this app ("Allow from this source"). Android then shows its
own "update this app?" screen; your data stays. Version 1.0.0 has no updater, so install 1.1.0 over
it by hand once. Android only installs an update signed with the same key as the installed app;
see [Signing](#signing).

## How payments get in

**Google Wallet.** Google Wallet has no API for other apps. When you pay with your phone it shows a
notification (merchant and amount); My Euros reads that notification and records the payment. Make
sure Google Wallet's own notifications are on. Notifications from every other app are ignored
unread.

**ABN AMRO app.** If you have payment notifications on in the ABN AMRO app, those are read the same
way, which also catches card payments made with the physical card. When both apps announce the same
payment, it is recorded once (same amount within 15 minutes).

**ABN AMRO download.** Notifications don't cover everything (direct debits, transfers, payments made
while the phone was off). Download your transactions as **TXT** or **CAMT.053** from the ABN AMRO app
or Internet Banking (look for *Download transactions* / *Mutaties downloaden*) and share the files to
My Euros or pick them in Settings. Several at once is fine (several accounts or months, or a zip of
them); spending CSVs go in first, then the bank files from the oldest on, and the summary lists
each file. Each line is matched to a payment already recorded (same amount, booked up to 4 days
later), or added. Importing an overlapping period again adds nothing.

**Why not a direct bank connection?** ABN AMRO's account-information API (PSD2) is only open to
licensed third parties, so a personal app can't call it directly, and the app never asks for your
bank login. A licensed aggregator could do it later; see the roadmap.

**The wording of payment notifications is not documented** by Google or ABN AMRO and depends on your
phone's language. The parser reads English, Dutch and German phrasing, but was built from typical
examples, not from your phone. Settings → **What was captured** lists every notification it saw and
what it did; one marked *Not understood* can be added by hand, and its text is what's needed to
teach the parser (add it as a case in `NotificationParserTest`).

## How it picks a category

In this order:

1. **Your rules**: “Always put Albert Heijn in Groceries”, made when you relabel a purchase.
2. **What it learned** from purchases you sorted (and your imported history): a small naive Bayes
   model over the words in merchant names, used first when it is at least 80% sure and backed by
   two or more of your purchases.
3. **Known shops**: a built-in list of common Dutch, German and international merchants.
4. What it learned, when it is at least 55% sure.
5. **Words in the bank's description**, such as *huur* for rent.

Anything else lands in *Uncategorized* and shows in **Needs a category**, with one-tap answers for
your most used categories. Money coming in goes to *Income* unless it is a refund from a shop it
knows (then it reduces that category). Cash withdrawals go to *Cash withdrawals*, which, like
*Income*, *Transfers* and *Savings & Investments*, is not counted as spending.

## Budgets

Each budget is a monthly amount for one category. Things paid once a month (rent, subscriptions,
tuition) are best kept monthly: the app shows what's left this month. Things you buy every week are
planned *week by week* (weeks run Monday to Sunday):

$$
\text{this week} = \big(B - S_{\text{before}}\big)\cdot\frac{d_{\text{week}}}{d_{\text{left}}}
\qquad
\text{left this week} = \text{this week} - S_{\text{week}}
$$

where $B$ is the monthly budget, $S_{\text{before}}$ what you spent in the category this month
before Monday, $d_{\text{week}}$ the days of this week in the month and $d_{\text{left}}$ the days
from Monday to the end of the month. So spending more one week leaves a little less for each week
after, and spending less leaves more. A week that runs across two months is split, each part paid
from its own month. The overview shows what's left this week, and with notifications allowed, a
note after each recorded payment says what's left of its budget. The code is
`domain/Budgets.kt`, with the cases in `BudgetsTest`.

## Privacy

- Nothing about your money leaves the phone. The app's only use of the internet is to ask GitHub
  for its own releases and download a new version (`update/Updater.kt`), with a plain client name
  and nothing else. Switch off *Check once a day* and it only goes online when you tap *Check now*.
- It never asks for bank credentials.
- It reads notifications only from Google Wallet and ABN AMRO, and only while you allow it.
- Data lives in the app's own database on the phone. If your phone backs up apps to your Google
  account, Android includes it there (so it survives a new phone). Settings → *Save everything as a
  CSV file* makes your own backup.
- **This repository is public.** Never commit your bank files, CSV exports or signing key here
  (`.gitignore` blocks the usual names, and `private/` is ignored for your own files).

## Roadmap

Ideas, roughly in order of use:

- **Direct ABN AMRO sync** through a licensed aggregator such as Enable Banking, whose free
  "restricted" mode covers your own accounts. Needs your sign-up and would send bank data through
  the aggregator, so it is deliberately left out so far.
- A budget for a whole group (all of Food) and an overall monthly budget.
- Read **MT940** downloads too.
- A home-screen widget or quick-settings tile for adding cash.
- Convert foreign-currency payments automatically (now they are flagged for you to enter the euro
  amount from your statement).
- A running-total chart for the current month against your average.
- Send a month's data back to the web dashboard.

## Working on it

Kotlin, Jetpack Compose (Material 3), Room. Minimum Android 8.0 (API 26).

```
app/src/main/java/app/wheremyeurosgo/
  domain/     money, categories, merchant names, the classifier, matching, statistics, budgets (plain Kotlin)
  capture/    the notification listener and the notification parser
  importer/   ABN AMRO TXT and CAMT.053, spending CSVs, zips, file detection
  data/       Room database, Repository (the only place that writes data), settings
  notify/     the budget note after a payment, and "updated"
  update/     the in-app updater: GitHub releases, download, checks, Android's installer
  ui/         screens, charts, theme, view models
app/src/test/ unit tests, Robolectric tests on a real database, screenshot tests
app/schemas/  Room schema history (commit it)
```

Commands (from `money-tracker/`, with an Android SDK; set `sdk.dir` in `local.properties`):

| | |
|---|---|
| `./gradlew testDebugUnitTest` | all tests |
| `./gradlew recordRoborazziDebug --tests '*ScreenshotTest*'` | re-record the screenshots in `app/screenshots/` |
| `./gradlew assembleDebug` | a debug APK |
| `./gradlew assembleRelease` | the APK to install, signed as below |

Changing the database: bump `version` in `AppDatabase`, add a migration (an `AutoMigration` where
Room can work it out), commit the new schema file and extend `MigrationTest`, or existing installs
lose their data.

### Releasing a new version

1. Add a `## 1.2.0` section to [CHANGELOG.md](CHANGELOG.md): the app shows it as "What's new".
2. Raise the default `appVersion` in `app/build.gradle.kts` to match (local builds use it).
3. Commit and push, then start the **Money tracker release** workflow with the version: from the
   Actions tab (*Run workflow*, once the workflow is on the default branch), or by pushing a tag
   from any branch: `git tag money-tracker-v1.2.0 && git push origin money-tracker-v1.2.0`.

The workflow checks the version is higher than the last release, runs the tests, builds the APK
signed with your key (`-PappVersion=1.2.0` sets the version name and code, 1.2.0 → 10200), and
publishes it as release `money-tracker-v1.2.0` with the changelog section as its notes. Phones
pick it up within a day, or straight away with *Check now*. It needs the signing secrets below;
without them it stops rather than publish an APK that couldn't update the app.

The chart colours are a validated colour-blind-safe palette, one fixed colour per group in both light
and dark themes; there are deliberately only eight spending groups.

### Signing

Android installs an update only if it is signed with the same key as the installed app. The release
build reads the key from `keystore.properties` next to `settings.gradle.kts` (never committed):

```
storeFile=/absolute/path/to/where-my-euros-go-release.jks
storePassword=…
keyAlias=wheremyeurosgo
keyPassword=…
```

or from the environment variables `WMEG_STORE_FILE`, `WMEG_STORE_PASSWORD`, `WMEG_KEY_ALIAS` and
`WMEG_KEY_PASSWORD`. For the GitHub workflows, add the key as repository secrets (Settings ›
Secrets and variables › Actions): `WMEG_KEYSTORE_BASE64` (the `.jks` file, `base64 -w0 your.jks`),
`WMEG_STORE_PASSWORD`, `WMEG_KEY_ALIAS` and `WMEG_KEY_PASSWORD`. Keep the `.jks` file and its password somewhere
safe, such as a password manager: without them, the next version has to be installed fresh, after
a CSV backup.
