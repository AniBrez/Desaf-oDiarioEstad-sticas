# Hold'em Lab

A No-Limit Texas Hold'em trainer in one React file ([`PokerLab.jsx`](PokerLab.jsx)): play against AI opponents, read hands, and see the exact maths behind every decision.

**Play it:** open [`holdem-lab.html`](holdem-lab.html) in any browser. It is a single self-contained file (React, Tailwind and Lucide icons are inlined) and works offline.

## What is in it

| Area | What you get |
|---|---|
| **Table** | Heads-up by default, or 3 / 4 players. Blinds 5/10, 1,000-chip stacks, rotating button, pre-flop → flop → turn → river → showdown, legal min-bet / min-raise sizing, all-ins, side pots, split pots with the odd chip rule, automatic rebuys. Quick sizes 1/3, 1/2, 3/4, Pot (plus 2.5 / 3 / 4 BB opens) and a slider. |
| **Opponents** | Tight-Aggressive, Loose-Aggressive, Loose-Passive, Calling Station, Nit, chosen per seat. |
| **Guide** | ⓘ buttons on the button, blinds, pot, street, position, board, your hand and every action explain the rule and what is legal right now. |
| **Hand reading** | Your best five cards highlighted on the table with the exact name ("Two Pair, Aces and Tens, King kicker"), set vs. trips, and when the board plays. |
| **Outs** | Every draw (flush, nut flush, open-ended, double gutshot, gutshot, one-ended, overcards, set, two pair / trips, full house) with its exact out cards, deduplicated, plus outs that may also help the opponent and backdoor draws. |
| **Math & Strategy Lab** | Decision (EV ranking and the reasons), Equity (raw vs. range-adjusted, win / tie / lose), Odds & MDF, EV (with a fold-equity slider and chart), Outs, Range (13×13 grid, how it narrowed, what it holds) and Session. |
| **Coach / Training** | Coach shows everything before you act. Training hides it, optionally asks for your equity estimate, then grades the move by EV loss and tracks accuracy, cumulative EV loss and estimate error. |
| **Hand drill** | Seven cards: pick the best five and name the category. "Tricky spots" deals wheels, Broadway, flush-over-straight, three pairs, two trips, counterfeits and board-plays. |
| **Rules & rankings** | Hand rankings with exact 5-card and 7-card frequencies, the betting rules and the key formulas. |

Keyboard: `F` fold · `C` check/call · `R` bet/raise · `A` all-in · `N` next hand. In the drill, `1`–`9` picks a category and `Enter` checks.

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
npm test                 # 27 engine tests (FULL=1 npm test adds the 7-card enumeration)
npm run build            # rebuilds holdem-lab.html from PokerLab.jsx
node build.mjs --script tests/bench.mjs   # evaluator speed and equity timings
```

`PokerLab.jsx` is the only source file. Its default export is the app component (it imports `react` and `lucide-react`; styles are Tailwind classes plus a small embedded stylesheet), and the engine is exported by name for the tests. `node build.mjs --artifact <file>` also writes a variant that loads React from cdnjs.
