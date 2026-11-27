# Hold'em Lab

A No-Limit Texas Hold'em trainer in one React file ([`PokerLab.jsx`](PokerLab.jsx)), for Android and the web: play against AI opponents, get an analysis of every decision after each hand, and train your eye with hand-recognition sessions.

- **Android:** install the APK (see [Android app](#android-app) below).
- **Browser:** open [`holdem-lab.html`](holdem-lab.html). It is one self-contained file and works offline.

## What is in it

Three tabs, at the bottom of the screen on a phone:

| Tab | What you get |
|---|---|
| **Play** | A thumb-friendly table: large Fold / Check-Call / Raise buttons, bet-size chips, and your hand named as you play. Heads-up by default, 3 or 4 players in *Table settings*. **After each hand** a review opens: what happened (every opponent's cards are revealed for practice, and the showdown is explained), then each of your decisions with its grade, what it cost, and the key takeaway. Tap a decision for the full mental maths: your hand and draws, the price (with the bet-size shortcut), outs with the Rule of 2 and 4 next to the exact odds, your equity against what the opponent likely holds, the comparison, and how every option scored. *Table settings* can switch the analysis to after each move, or to only when you ask. The history button shows your stats and every recent hand. |
| **Train** | Eleven hand-recognition and quick-maths sessions of ten questions each, with stars and best scores: *Which hand is higher?*, *Name the hand*, *Best five of seven*, *Who wins?*, *Tricky boards*, *Spot the draw*, *Count the outs*, *Pot odds flash cards*, *Kickers and split pots*, *Find the nuts*, and a timed twenty-question *Mixed exam*. Every question is new each time, and every answer is explained by the evaluator. |
| **Learn** | The mental maths guide (the one idea, what matters, a 5-step routine, pot-odds and outs shortcuts, made hands, value bets and bluffs, starting-hand tiers, the opponents, EV, glossary) and the full rules (showdown comparison step by step, 14 worked examples, side pots and other special cases). |

Keyboard on a computer: `F` fold · `C` check/call · `R` bet/raise · `A` all-in · `N` next hand · `Enter` continue.

## Android app

**Install.** Copy `holdem-lab-1.0.0-release.apk` to the phone (or download it there), open it, and allow your browser or file manager to *install unknown apps* when Android asks. The app needs Android 8.0 or newer, requests no permissions and works offline: React, the fonts and the whole engine are inside the 0.3 MB APK. Your settings and statistics are kept on the phone.

**Updates** install over the previous version only if both are signed with the same key. Builds from GitHub Actions use a throwaway key unless the release-key secrets below are set; installing one of those over a release-signed app needs an uninstall first (which clears the saved stats).

**Build it yourself** (JDK 17+ and the Android SDK with platform 35; set `ANDROID_HOME`):

```bash
cd poker-lab
npm install
npm run android          # bundles the app into android/app/src/main/assets, then runs Gradle
# -> android/app/build/outputs/apk/release/holdem-lab-1.0.0-release.apk
```

Release signing reads `android/keystore.properties` (never committed):

```properties
storeFile=/path/to/holdem-lab-release.jks
storePassword=...
keyAlias=holdemlab
keyPassword=...
```

Without it, the release APK is signed with the local debug key.

**GitHub Actions** ([`.github/workflows/android.yml`](../.github/workflows/android.yml)) tests and builds the APK whenever `poker-lab/` changes and attaches it to the run. To sign with your release key there, add the repository secrets `HOLDEM_KEYSTORE_BASE64` (the `.jks` file, base64-encoded), `HOLDEM_STORE_PASSWORD`, `HOLDEM_KEY_ALIAS` and `HOLDEM_KEY_PASSWORD`.

The Android project ([`android/`](android)) is a single `MainActivity` hosting a WebView that loads the bundled page from the APK's assets. It keeps the game running through screen rotation, sends the back button to the app first (closing an open sheet, then returning to the table), and pads the page for the status and navigation bars. The fonts (Inter, Bricolage Grotesque, JetBrains Mono) are downloaded at build time and shipped with their SIL Open Font Licences.

## The maths

**Evaluator.** A deterministic 5-to-7-card evaluator returns one integer per hand: category, then ranks and kickers in order, so equal integers are exact ties. The wheel (A-2-3-4-5) is a straight whose top card is the Five. The tests enumerate all 2,598,960 five-card hands (exact category counts and 7,462 distinct ranks) and, with `FULL=1`, all 133,784,560 seven-card hands.

**Equity.** $E = P(\text{win}) + \tfrac{1}{2}P(\text{tie})$. Heads-up, the app computes your equity against every one of the up-to-1,326 opponent holdings, so any range is a weighted average of the same table:

| Street | Method |
|---|---|
| River | exact: every opponent hand, $\binom{45}{2} = 990$ showdowns |
| Turn | exact: $\binom{46}{2} \times 44 = 45{,}540$ showdowns |
| Flop | Monte Carlo, ~36,000 trials (random turn + river for each opponent hand), with its standard error |
| Pre-flop | Monte Carlo, ~30,000 trials (random boards for each opponent hand), with its standard error |

With 2–3 opponents in the hand it runs 6,000 joint Monte Carlo trials. **Raw equity** weights every opponent hand equally; **range-adjusted equity** weights them by the opponent's estimated range.

**Ranges.** Each opponent's strategy gives a probability of folding, checking, calling or raising with every holding, from its pre-flop percentile or its post-flop hand-strength percentile and draws. After each action, every holding's weight is multiplied by the probability that the strategy takes that action with it (Bayes' rule). Bet sizes are drawn independently of the hand, so the range shown is the exact posterior of the strategy the opponent actually plays.

**Decision maths** (with $P_0$ = pot before the bet, $B$ = the bet, $P = P_0 + B$, $C$ = the amount to call):

$$\text{Pot odds} = \frac{C}{P + C}, \qquad \text{call is +EV} \iff E > \frac{C}{P + C}, \qquad \text{MDF} = \frac{P_0}{P_0 + B}$$

$$\text{EV(Fold)} = 0, \qquad \text{EV(Check)} = E \cdot P, \qquad \text{EV(Call)} = E\,(P + C) - C$$

$$\text{EV(Bet)} = f\,P + (1 - f)\left[E_{\text{called}}\,(P + 2B_{\text{hero}}) - B_{\text{hero}}\right]$$

For a raise, $B_{\text{hero}}$ includes the call, and the pot if called is $P + 2B_{\text{hero}} - C$. The model's fold equity $f$ is the share of the opponent's range that folds to that size under its strategy, and $E_{\text{called}}$ is your equity against the part that continues. When you cannot cover a bet, or the opponent cannot cover your raise, the uncalled chips are excluded.

**Model limits, stated in the app too.** EV counts only the chips from this decision to showdown: no later betting, so position and implied odds are discussed but not priced in. An opponent's raise is treated as a call. Multiway, opponents fold independently and one caller is assumed. The opponents play a parametric strategy, not a solver equilibrium; their pre-flop hand order is all-in equity against a random hand, precomputed with this evaluator by [`tests/preflop-table.mjs`](tests/preflop-table.mjs).

## Build and test

```bash
cd poker-lab
npm install
npm test                 # 35 engine tests (FULL=1 npm test adds the 7-card enumeration)
npm run build            # rebuilds holdem-lab.html from PokerLab.jsx
node build.mjs --script tests/bench.mjs   # evaluator speed and equity timings
```

`PokerLab.jsx` is the only source file. Its default export is the app component (it imports `react` and `lucide-react`; styles are Tailwind classes plus a small embedded stylesheet), and the engine is exported by name for the tests. `node build.mjs --artifact <file>` also writes a variant that loads React from cdnjs.
