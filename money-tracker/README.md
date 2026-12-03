# Where My Euros Go (Android)

A personal spending tracker for Android. It records Google Wallet and ABN AMRO payments as they
happen, sorts them into categories it learns from you, and shows where your money goes: this
month's total, every month side by side, and a breakdown by category. Cash purchases take a few
taps. It is the phone version of the "Where My Euros Go" dashboard, and reads that dashboard's
spending CSV, so your history comes along.

<p>
<img src="app/screenshots/overview.png" width="260" alt="Overview: this month's total, month-by-month bars and the category ring">
<img src="app/screenshots/transactions.png" width="260" alt="Purchases by day, with the ones that need a category marked">
<img src="app/screenshots/add_cash.png" width="260" alt="Adding a cash purchase">
</p>

*(Screenshots use invented demo data.)*

## What it does

| | |
|---|---|
| **Month at a glance** | Spent so far this month, compared with the same day last month; tap the arrows or a bar to look at any month. |
| **Month by month** | Twelve months of stacked bars, one colour per group (Housing, Food, Transport…). A month far above the rest, such as tuition, is cut off with its total written on it, so ordinary months stay readable. |
| **Where it went** | A ring of the month's spending by group; tap a piece or row to see its categories. |
| **Automatic recording** | Reads payment notifications from Google Wallet and the ABN AMRO app (with your permission) and records each payment straight away. |
| **Everything from ABN AMRO** | Import the TXT or CAMT.053 file you download from ABN AMRO: direct debits, transfers, cash withdrawals and card payments. Payments already recorded are matched, not added twice. |
| **Learns your categories** | Relabel a purchase and choose “Always put X in Y”; it also learns from every purchase you sort. |
| **Cash** | The *Add cash* button: amount, what it was, done. It suggests the category as you type. |
| **Your data, your phone** | No internet permission, no account, no bank login. Back up to a CSV whenever you like. |

## Install it

1. Download `app-release.apk` (from the chat where it was built, or from the latest run of the
   **Money tracker (Android)** workflow under the repository's Actions tab).
2. Open it on your phone and allow installing from that source when Android asks.
3. Open **My Euros** → **Settings** → **Allow notification access**, and switch it on for My Euros.
   Android 13 and later grey this switch out for apps installed from a file ("restricted setting").
   Then: **Open App info** → **⋮** (top right) → **Allow restricted settings**, and try again.
4. To bring in your history, choose **Choose a file** in Settings and pick the spending CSV from the
   dashboard, or an ABN AMRO download.

To update, install a newer APK over the old one. Android only allows that when both were signed
with the same key; see [Signing](#signing).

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
or Internet Banking (look for *Download transactions* / *Mutaties downloaden*) and share the file to
My Euros or pick it in Settings. Each line is matched to a payment already recorded (same amount,
booked up to 4 days later), or added. Importing an overlapping period again adds nothing.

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

## Privacy

- No `INTERNET` permission: the app cannot send anything anywhere.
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
  "restricted" mode covers your own accounts. Needs your sign-up and an internet permission, so it
  is deliberately not in v1.
- Read **MT940** downloads too.
- A home-screen widget or quick-settings tile for adding cash.
- Monthly budgets per category, with a gentle notification when one is nearly used up.
- Convert foreign-currency payments automatically (now they are flagged for you to enter the euro
  amount from your statement).
- A running-total chart for the current month against your average.
- Send a month's data back to the web dashboard.

## Working on it

Kotlin, Jetpack Compose (Material 3), Room. Minimum Android 8.0 (API 26).

```
app/src/main/java/app/wheremyeurosgo/
  domain/     money, categories, merchant names, the classifier, matching, statistics (plain Kotlin)
  capture/    the notification listener and the notification parser
  importer/   ABN AMRO TXT and CAMT.053, spending CSVs, file detection
  data/       Room database, Repository (the only place that writes data), settings
  ui/         screens, charts, theme, view model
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

Changing the database: bump `version` in `AppDatabase` and add a `Migration`, or existing installs
lose their data. Releasing: raise `versionCode` (and `versionName`) in `app/build.gradle.kts`.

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
`WMEG_KEY_PASSWORD`. For the GitHub workflow, add the key as repository secrets (see the top of
`.github/workflows/money-tracker-android.yml`). Keep the `.jks` file and its password somewhere
safe, such as a password manager: without them, the next version has to be installed fresh, after
a CSV backup.
