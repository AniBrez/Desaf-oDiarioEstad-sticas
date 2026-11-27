# Hold'em Lab

A No-Limit Texas Hold'em trainer in one React file ([`PokerLab.jsx`](PokerLab.jsx)): play against AI opponents, and after every move check the mental maths you did against the exact numbers.

**Play it:** open [`holdem-lab.html`](holdem-lab.html) in any browser. It is a single self-contained file (React, Tailwind and Lucide icons are inlined) and works offline.

## What is in it

| Page | What you get |
|---|---|
| **Play** | Just play. Heads-up by default (3 or 4 players in *Table settings*), blinds 5/10, 1,000-chip stacks. After **every move** the game pauses and a pop-up checks your thinking: your hand and draws, the price you were offered (with the bet-size shortcut), your outs with the Rule of 2 and 4 next to the exact odds, your equity against what the opponent likely holds, the comparison, how every option scored, and two or three takeaways. A collapsed *Full breakdown* holds the exact equity, pot odds and MDF, the EV maths per bet size, every out card, and the opponent's range. You never type in estimates or parameters. |
| **Guide** | How to think through a hand: the one idea (chance vs. price), which terms matter and which to skip, a 5-step routine, pot-odds and outs shortcut tables with exact values, playing made hands, value bets vs. bluffs, starting-hand tiers, how to beat each opponent style, EV explained, and a glossary. |
| **Rules** | How you win, the button and blinds (including heads-up), how a hand unfolds, your options, bet sizes and minimum raises, hand rankings with frequencies, how to compare hands at a showdown step by step, 14 worked showdown examples (decided live by the evaluator), and special situations: side pots, uncalled bets, split pots and odd chips, counterfeits, three pairs, boards that play, short blinds. |
| **Hand drill** | Seven cards: pick the best five and name the hand. "Tricky spots" deals wheels, Broadway, flush-over-straight, three pairs, two sets of trips, counterfeits and boards that play. |

*Table settings* holds everything optional: players and opponent styles, speed, the four-colour deck, whether your hand is named and highlighted, rule hints on the table, and whether the game pauses for the analysis (otherwise a short note appears with a button to open it).

Keyboard: `F` fold · `C` check/call · `R` bet/raise · `A` all-in · `N` next hand · `Enter` continue. In the drill, `1`–`9` picks a hand type and `Enter` checks.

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
npm test                 # 32 engine tests (FULL=1 npm test adds the 7-card enumeration)
npm run build            # rebuilds holdem-lab.html from PokerLab.jsx
node build.mjs --script tests/bench.mjs   # evaluator speed and equity timings
```

`PokerLab.jsx` is the only source file. Its default export is the app component (it imports `react` and `lucide-react`; styles are Tailwind classes plus a small embedded stylesheet), and the engine is exported by name for the tests. `node build.mjs --artifact <file>` also writes a variant that loads React from cdnjs.
