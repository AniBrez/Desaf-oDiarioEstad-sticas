// Engine tests for Hold'em Lab. Run with `npm test` inside poker-lab/.
// Set FULL=1 to also enumerate all 133,784,560 seven-card hands (about a minute).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  score, bestFive, describeScore, parseCards, categoryOf, analyzeDraws, huEquityTable, aggregateEquity,
  multiwayEquity, runSync, mulberry32, newGame, startHand, applyAction, applyActionModeled, legalActions,
  runoutStep, buildPots, aiDecide, buildSnapshot, analyzeDecision, evOfChoice, rangeStats,
  COMBO_ID, NUM_COMBOS, CLASS_NAMES, PREFLOP_EQ, CLASS_TOP, dealDrill, sizingOptions, nCr, cardCode,
  compareHands, SHOWDOWN_EXAMPLES, mentalMath, keyLessons, headsUpPreflopEquity, PREFLOP_MATCHUPS, startingHandTier, gradeLabel,
  TRAINING_SESSIONS, makeSession, checkAnswer, starsFor, randomHandOfCategory, categoryWhy, COMBO_A, COMBO_B, friendlyClass, handRankText,
} from '../PokerLab.jsx';

const S = (str) => score(parseCards(str));
const cat = (str) => categoryOf(S(str));

/* ---------------- evaluator ---------------- */

test('all 2,598,960 five-card hands: exact category counts and 7,462 distinct ranks', () => {
  const counts = new Array(9).fill(0);
  const distinct = new Set();
  const h = [0, 0, 0, 0, 0];
  for (let a = 0; a < 52; a++) for (let b = a + 1; b < 52; b++) for (let c = b + 1; c < 52; c++)
    for (let d = c + 1; d < 52; d++) for (let e = d + 1; e < 52; e++) {
      h[0] = a; h[1] = b; h[2] = c; h[3] = d; h[4] = e;
      const s = score(h, 5);
      counts[s >> 20]++;
      distinct.add(s);
    }
  assert.deepEqual(counts, [1302540, 1098240, 123552, 54912, 10200, 5108, 3744, 624, 40]);
  assert.equal(distinct.size, 7462);
});

test('seven-card category counts over all C(52,7) hands', { skip: !process.env.FULL }, () => {
  const counts = new Array(9).fill(0);
  const h = [0, 0, 0, 0, 0, 0, 0];
  for (let a = 0; a < 52; a++) for (let b = a + 1; b < 52; b++) for (let c = b + 1; c < 52; c++)
    for (let d = c + 1; d < 52; d++) for (let e = d + 1; e < 52; e++) for (let f = e + 1; f < 52; f++)
      for (let g = f + 1; g < 52; g++) {
        h[0] = a; h[1] = b; h[2] = c; h[3] = d; h[4] = e; h[5] = f; h[6] = g;
        counts[score(h, 7) >> 20]++;
      }
  assert.deepEqual(counts, [23294460, 58627800, 31433400, 6461620, 6180020, 4047644, 3473184, 224848, 41584]);
});

test('wheel A-2-3-4-5 is the lowest straight; Broadway the highest', () => {
  const wheel = S('Ah 2c 3d 4s 5h');
  const six = S('2c 3d 4s 5h 6c');
  const broadway = S('Th Jc Qd Ks Ah');
  assert.equal(categoryOf(wheel), 4);
  assert.ok(wheel < six && six < broadway);
  assert.equal(describeScore(wheel), 'Straight, Ace to Five (the Wheel)');
  assert.equal(describeScore(broadway), 'Straight, Ten to Ace (Broadway)');
  // Ace does not wrap around: Q-K-A-2-3 is no straight
  assert.equal(cat('Qh Kc Ad 2s 3h'), 0);
  // 7 cards: the wheel is found among them, but a six-high straight beats it
  assert.equal(describeScore(S('Ah 2c 3d 4s 5h Kd 9c')), 'Straight, Ace to Five (the Wheel)');
  assert.equal(describeScore(S('Ah 2c 3d 4s 5h 6d 9c')), 'Straight, Two to Six');
  assert.equal(describeScore(S('As 2s 3s 4s 5s Kd 9c')), 'Straight Flush, Five-high (steel wheel)');
  assert.equal(describeScore(S('Ts Js Qs Ks As 2d 2c')), 'Royal Flush');
});

test('kickers, two pair from three pairs, and ties', () => {
  assert.equal(describeScore(S('Ah Ad Tc Th Ks 3c 2d')), 'Two Pair, Aces and Tens, King kicker');
  // three pairs: best two plus the best remaining card as kicker
  assert.equal(describeScore(S('Ah Ad Tc Th 5s 5c 4d')), 'Two Pair, Aces and Tens, Five kicker');
  assert.ok(S('Ah Ad Kc 7h 4s') > S('Ac As Qc Jh Ts'), 'AA with K kicker beats AA with Q kicker');
  assert.equal(S('Ah Ad Kc 7h 4s'), S('Ac As Kd 7c 4h'), 'suits never break ties');
  assert.equal(describeScore(S('Kd Ks Kc 7h 7s 7d 2c')), 'Full House, Kings full of Sevens');
  assert.equal(describeScore(S('9h 9d 9c 9s Ad Kd Kc')), 'Four of a Kind, Nines, Ace kicker');
  assert.equal(describeScore(S('Jc Jd As Kh 8c 3d 2h')), 'One Pair, Jacks, A-K-8 kickers');
  assert.equal(describeScore(S('7s 7h 7d Kc Qs 3d 2h')), 'Three of a Kind, Sevens, King-Queen kickers');
  // flush beats straight when both are present
  assert.equal(cat('5h 6h 7c 8h 9d Kh 2h'), 5);
});

test('bestFive picks the exact five cards and detects when the board plays', () => {
  const r = bestFive(parseCards('Ah Td  As Ts Kc 4d 2h'), 2);
  assert.equal(r.desc, 'Two Pair, Aces and Tens, King kicker');
  assert.equal(r.five.map(cardCode).sort().join(' '), ['Ah', 'Td', 'As', 'Ts', 'Kc'].sort().join(' '));
  assert.equal(r.holeUsed, 2);
  const board = bestFive(parseCards('2c 3d  Ts Js Qs Ks As'), 2);
  assert.equal(board.holeUsed, 0);
  assert.equal(board.desc, 'Royal Flush');
  // Hole ace is irrelevant when the board has an ace kicker available too: fewest hole cards preferred
  // the board's two pair with an Ace kicker beats anything the Queen could add: the board plays
  const plays = bestFive(parseCards('Qc 2d  Ah Kc Kd 7h 7s'), 2);
  assert.equal(plays.holeUsed, 0);
  assert.equal(plays.desc, 'Two Pair, Kings and Sevens, Ace kicker');
  // two different five-card sets tie for best (either Seven is the kicker)
  const tie = bestFive(parseCards('Ah Ad  Kc Kd 7h 7s 2c'), 2);
  assert.equal(tie.desc, 'Two Pair, Aces and Kings, Seven kicker');
  assert.equal(tie.equivalentSets, 2);
  assert.equal(tie.holeUsed, 2);
});

/* ---------------- outs ---------------- */

const outsOf = (hole, board) => analyzeDraws(parseCards(hole), parseCards(board));

test('flush draw: 9 outs, nut flag', () => {
  const d = outsOf('Ah 7h', 'Kh 9h 2c');
  const fd = d.draws.find((x) => x.name.includes('flush'));
  assert.equal(fd.name, 'Nut flush draw');
  assert.equal(fd.outs.length, 9);
  assert.ok(Math.abs(d.pByRiver - (1 - nCr(47 - d.outs.length, 2) / nCr(47, 2))) < 1e-12);
});

test('open-ended straight draw: 8 outs', () => {
  const d = outsOf('8c 7d', '9h 6s 2c');
  assert.equal(d.draws.length, 1);
  assert.equal(d.draws[0].name, 'Open-ended straight draw');
  assert.equal(d.outs.length, 8);
});

test('combo draw outs are deduplicated: flush (9) + OESD (8) = 15 unique', () => {
  const d = outsOf('9h 8h', 'Th 7h 2c');
  assert.equal(d.naiveCount, 17);
  assert.equal(d.outs.length, 15);
  assert.equal(d.overlap, 2);
  assert.deepEqual([...d.outMap].filter(([, v]) => v.length > 1).map(([c]) => cardCode(c)).sort(), ['6h', 'Jh']);
  assert.ok(Math.abs(d.pByRiver - (1 - nCr(32, 2) / nCr(47, 2))) < 1e-12);
});

test('gutshot (4), one-ended wheel draw, overcards (6) and set draw (2)', () => {
  const g = outsOf('9c 7d', 'Jh Ts 2c');
  assert.equal(g.draws.find((x) => x.id === 'straight').name, 'Gutshot (inside straight draw)');
  assert.equal(g.draws.find((x) => x.id === 'straight').outs.length, 4);
  const w = outsOf('Ac 2d', '3h 4s Kc');
  const st = w.draws.find((x) => x.id === 'straight');
  assert.equal(st.name, 'One-ended straight draw');
  assert.equal(st.outs.length, 4);
  const o = outsOf('Ac Kd', '9h 7s 2c');
  assert.equal(o.draws[0].name, 'Two overcards');
  assert.equal(o.outs.length, 6);
  const s = outsOf('5c 5d', 'Kh 9s 2c');
  assert.equal(s.draws[0].name, 'Set draw (pocket pair)');
  assert.equal(s.outs.length, 2);
});

test('a card that completes a straight on the board alone is not an out', () => {
  const d = outsOf('Kc 2d', '5h 6s 7c 8d');
  assert.equal(d.draws.find((x) => x.id === 'straight'), undefined);
  assert.deepEqual(d.outs.map((c) => cardCode(c)[0]).sort(), ['K', 'K', 'K']);
});

/* ---------------- equity ---------------- */

test('river: a royal flush has exactly 100% equity', () => {
  const t = runSync(huEquityTable(parseCards('As Ks'), parseCards('Qs Js Ts 2h 3d')));
  const e = aggregateEquity(t, null);
  assert.equal(t.method, 'exact');
  assert.equal(t.live.length, nCr(45, 2));
  assert.equal(e.E, 1);
});

test('turn: exact enumeration (flush draw vs a set wins on exactly 7 of 44 rivers)', () => {
  const t = runSync(huEquityTable(parseCards('Ah Kh'), parseCards('Qh 7h 2c 3d')));
  const k = COMBO_ID[parseCards('7c')[0] * 52 + parseCards('7d')[0]];
  assert.equal(t.cnt[k], 44);
  assert.equal(t.win[k], 7); // Jh Th 9h 8h 6h 5h 4h; 3h and 2h pair the board and give the set a full house
  assert.equal(t.tie[k], 0);
  assert.equal(t.trials, nCr(46, 2) * 44);
});

test('board plays: both players split (ties count half)', () => {
  const t = runSync(huEquityTable(parseCards('2c 3d'), parseCards('Ts Js Qs Ks As')));
  const e = aggregateEquity(t, null);
  assert.equal(e.win, 0);
  assert.equal(e.tie, 1);
  assert.equal(e.E, 0.5);
});

test('pre-flop Monte Carlo agrees with known equities', () => {
  const rng = mulberry32(7);
  const kk = new Float64Array(NUM_COMBOS);
  kk[COMBO_ID[parseCards('Kc')[0] * 52 + parseCards('Kd')[0]]] = 1;
  const aa = runSync(multiwayEquity(parseCards('Ah As'), [], [kk], 60000, rng));
  assert.ok(Math.abs(aa.E - 0.8195) < 0.008, `AA vs KK ${aa.E}`);
  const three = runSync(multiwayEquity(parseCards('Ah As'), [], [null, null], 40000, rng));
  assert.ok(Math.abs(three.E - 0.7345) < 0.012, `AA vs two random hands ${three.E}`);
  const t = runSync(huEquityTable(parseCards('Ah As'), [], rng));
  const e = aggregateEquity(t, null);
  assert.ok(t.trials >= 2000);
  assert.ok(Math.abs(e.E - 0.8527) < 0.01, `AA vs random ${e.E}`);
});

test('pre-flop table: known reference values and ordering', () => {
  const eq = (n) => PREFLOP_EQ[CLASS_NAMES.indexOf(n)];
  assert.ok(Math.abs(eq('AA') - 0.852) < 0.004);
  assert.ok(Math.abs(eq('KK') - 0.824) < 0.004);
  assert.ok(Math.abs(eq('AKs') - 0.670) < 0.004);
  assert.ok(Math.abs(eq('72o') - 0.346) < 0.004);
  assert.ok(eq('32o') < eq('72o'));
  assert.ok(CLASS_TOP[CLASS_NAMES.indexOf('AA')] < 0.005);
});

/* ---------------- game engine ---------------- */

/** Start a hand, then force hole cards and the board (deck pops from the end). */
function rig(game, holes, board) {
  const g = startHand(game, mulberry32(1));
  const used = new Set();
  holes.forEach((h, i) => { g.players[i].hole = parseCards(h); g.players[i].hole.forEach((c) => used.add(c)); });
  const b = parseCards(board);
  b.forEach((c) => used.add(c));
  const rest = [];
  for (let c = 0; c < 52; c++) if (!used.has(c)) rest.push(c);
  g.deck = [...rest, ...b.slice().reverse()];
  return g;
}
const chipsNow = (g) => g.players.reduce((s, p) => s + p.stack + p.streetBet, 0) + g.pot;
function play(g, script) {
  for (const [who, a] of script) {
    assert.equal(g.toAct, who, `expected seat ${who} to act, got ${g.toAct}`);
    g = applyAction(g, who, a);
  }
  return g;
}
const runToEnd = (g) => { while (!g.handOver) { assert.ok(g.runout, 'expected an all-in run-out'); g = runoutStep(g); } return g; };

test('heads-up: button posts SB and acts first pre-flop, BB gets its option, BB acts first after the flop', () => {
  let g = newGame({ numPlayers: 2 }, mulberry32(3));
  g.button = 1; g.handId = 1; // next hand moves the button to seat 0
  g = rig(g, ['Ah Kh', '7c 2d'], '9s 8s 3c 4d Jh');
  assert.equal(g.button, 0);
  assert.equal(g.sbIdx, 0);
  assert.equal(g.bbIdx, 1);
  assert.equal(g.players[0].streetBet, 5);
  assert.equal(g.players[1].streetBet, 10);
  assert.equal(g.toAct, 0);
  g = applyAction(g, 0, { type: 'call' });
  assert.equal(g.street, 'preflop', 'BB still has the option');
  assert.equal(g.toAct, 1);
  assert.ok(legalActions(g, 1).canCheck);
  g = applyAction(g, 1, { type: 'check' });
  assert.equal(g.street, 'flop');
  assert.equal(g.pot, 20);
  assert.equal(g.toAct, 1, 'non-button acts first post-flop');
  // check it down
  g = play(g, [[1, { type: 'check' }], [0, { type: 'check' }], [1, { type: 'check' }], [0, { type: 'check' }], [1, { type: 'check' }], [0, { type: 'check' }]]);
  assert.ok(g.handOver);
  assert.equal(g.result.type, 'showdown');
  assert.deepEqual(g.result.winners, [0]);
  assert.equal(g.players[0].stack, 1010);
  assert.equal(g.players[1].stack, 990);
});

test('minimum raise is the last full raise increment', () => {
  let g = newGame({ numPlayers: 2 }, mulberry32(3));
  g = rig(g, ['Ah Kh', '7c 2d'], '9s 8s 3c 4d Jh');
  const sb = g.toAct;
  assert.equal(legalActions(g, sb).minTo, 20);
  g = applyAction(g, sb, { type: 'raise', to: 30 });
  const bb = g.toAct;
  const l = legalActions(g, bb);
  assert.equal(l.minTo, 50);
  assert.throws(() => applyAction(g, bb, { type: 'raise', to: 45 }));
  g = applyAction(g, bb, { type: 'raise', to: 100 });
  assert.equal(legalActions(g, sb).minTo, 170);
  // post-flop minimum bet is one big blind
  g = applyAction(g, sb, { type: 'call' });
  assert.equal(g.street, 'flop');
  assert.equal(legalActions(g, g.toAct).minTo, 10);
});

test('all-in for less than the call: hero calls all-in, the excess is returned, board runs out', () => {
  let g = newGame({ numPlayers: 2 }, mulberry32(3));
  g.players[0].stack = 120;
  g = rig(g, ['Ah Ad', 'Kc Kd'], '2s 7h 9c 3d 4s');
  const before = chipsNow(g);
  const hero = 0, vil = 1;
  // get to the flop
  while (g.street === 'preflop') g = applyAction(g, g.toAct, legalActions(g, g.toAct).canCheck ? { type: 'check' } : { type: 'call' });
  if (g.toAct === hero) g = applyAction(g, hero, { type: 'check' });
  g = applyAction(g, vil, { type: 'bet', to: 500 });
  const l = legalActions(g, hero);
  assert.equal(l.callAmount, 110);
  assert.ok(l.callIsAllIn);
  assert.equal(l.canRaise, false);
  const snap = buildSnapshot(g, hero);
  assert.equal(snap.C, 110);
  assert.equal(snap.uncalled, 390, 'the part of the bet hero cannot match is not in the pot hero can win');
  g = applyAction(g, hero, { type: 'call' });
  assert.ok(g.runout);
  assert.ok(g.log.some((e) => /Uncalled 390 returned/.test(e.text)));
  g = runToEnd(g);
  assert.equal(chipsNow(g), before);
  assert.equal(g.players[hero].stack, 240);
});

test('calling an all-in ends the betting even with chips behind', () => {
  let g = newGame({ numPlayers: 2 }, mulberry32(5));
  g = rig(g, ['Ah Ad', 'Kc Kd'], '2s 7h 9c 3d 4s');
  g = applyAction(g, g.toAct, { type: 'allin' });
  assert.equal(g.players[g.sbIdx].allIn, true);
  g = applyAction(g, g.toAct, { type: 'call' });
  assert.ok(g.runout);
  assert.equal(g.toAct, -1);
  g = runToEnd(g);
  assert.equal(g.result.type, 'showdown');
  assert.equal(g.board.length, 5);
});

test('an all-in that is not a full raise does not reopen the betting', () => {
  let g = newGame({ numPlayers: 3 }, mulberry32(9));
  g = startHand(g, mulberry32(2));
  // reach the flop by calls and a check
  while (g.street === 'preflop') g = applyAction(g, g.toAct, legalActions(g, g.toAct).canCheck ? { type: 'check' } : { type: 'call' });
  const a = g.toAct;
  const b = (a + 1) % 3, c = (a + 2) % 3;
  g.players[b].stack = 150;
  g = applyAction(g, a, { type: 'bet', to: 100 });
  g = applyAction(g, b, { type: 'allin' }); // to 150: a raise of 50 < 100
  assert.equal(g.currentBet, 150);
  assert.equal(g.lastFullRaise, 100);
  assert.ok(legalActions(g, c).canRaise, 'C has not acted yet: may raise');
  g = applyAction(g, c, { type: 'call' });
  assert.equal(g.toAct, a);
  const la = legalActions(g, a);
  assert.equal(la.canRaise, false);
  assert.equal(la.raiseLocked, true);
  assert.equal(la.callAmount, 50);
});

test('side pots with three different stacks', () => {
  const players = [
    { id: 0, folded: false, totalBet: 100 },
    { id: 1, folded: false, totalBet: 300 },
    { id: 2, folded: false, totalBet: 300 },
    { id: 3, folded: true, totalBet: 40 },
  ];
  const pots = buildPots(players);
  assert.deepEqual(pots.map((p) => p.amount), [340, 400]);
  assert.deepEqual(pots[0].eligible, [0, 1, 2]);
  assert.deepEqual(pots[1].eligible, [1, 2]);
});

test('three-way all-in: short stack can only win the main pot; chips are conserved', () => {
  let g = newGame({ numPlayers: 3 }, mulberry32(4));
  g.players[0].stack = 100; g.players[1].stack = 300; g.players[2].stack = 1000;
  g = rig(g, ['Ah Ad', 'Kc Kd', 'Qc Qd'], '2s 7h 9c 3d 4s');
  const before = chipsNow(g);
  while (!g.handOver && !g.runout) g = applyAction(g, g.toAct, legalActions(g, g.toAct).canRaise ? { type: 'allin' } : { type: 'call' });
  g = runToEnd(g);
  assert.equal(chipsNow(g), before);
  assert.equal(g.result.pots.length, 2);
  assert.equal(g.result.pots[0].amount, 300);
  assert.deepEqual(g.result.pots[0].winners, [0]);
  assert.equal(g.result.pots[1].amount, 400);
  assert.deepEqual(g.result.pots[1].winners, [1]);
  assert.equal(g.players[0].stack, 300);
  assert.equal(g.players[1].stack, 400);
  assert.equal(g.players[2].stack, 700);
});

test('split pot when the board plays, odd chip to the first winner left of the button', () => {
  let g = newGame({ numPlayers: 3 }, mulberry32(4));
  g = rig(g, ['2c 3d', '2d 3c', '4h 5h'], 'Ts Js Qs Ks As');
  // everyone calls to the flop, then checks down
  while (!g.handOver) g = applyAction(g, g.toAct, legalActions(g, g.toAct).canCheck ? { type: 'check' } : { type: 'call' });
  const pot = g.result.pots[0];
  assert.equal(pot.amount, 30);
  assert.equal(pot.winners.length, 3);
  for (const p of g.players) assert.equal(p.stack, 1000);
  // odd chip: 3 winners of a 31-chip pot
  const players = [{ id: 0, folded: false, totalBet: 11 }, { id: 1, folded: false, totalBet: 10 }, { id: 2, folded: false, totalBet: 10 }];
  assert.equal(buildPots(players).reduce((s, p) => s + p.amount, 0), 31);
});

test('random self-play: every hand finishes and chips are conserved (2-4 players, all archetypes)', () => {
  const rng = mulberry32(11);
  const archs = ['tag', 'lag', 'lp', 'station', 'nit'];
  for (const n of [2, 3, 4]) {
    const cfg = { numPlayers: n, archetypes: [archs[n], archs[(n + 1) % 5], archs[(n + 2) % 5]] };
    let g = newGame(cfg, rng);
    for (let hand = 0; hand < 400; hand++) {
      g = startHand(g, rng, cfg);
      const rebuys = g.players.reduce((s, p) => s + p.rebuys, 0);
      const start = chipsNow(g);
      assert.equal(start, n * 1000 + 1000 * rebuys, 'chips on the table = starting stacks + rebuys');
      let steps = 0;
      while (!g.handOver) {
        if (g.runout) g = runoutStep(g);
        else if (g.players[g.toAct].isHero) {
          const l = legalActions(g, g.toAct);
          const u = rng();
          const a = u < 0.15 && l.canFold ? { type: 'fold' } : u < 0.3 && l.canRaise ? { type: 'raise', to: l.minTo } : u < 0.35 && (l.canRaise || l.canCall) ? { type: 'allin' } : l.canCheck ? { type: 'check' } : { type: 'call' };
          g = applyActionModeled(g, g.toAct, a);
        } else g = applyActionModeled(g, g.toAct, aiDecide(g, g.toAct, rng));
        assert.ok(++steps < 200, 'hand did not terminate');
      }
      assert.equal(chipsNow(g), start, `chips changed in hand ${hand} (${n} players)`);
      for (const p of g.players) assert.ok(p.stack >= 0);
    }
  }
});

test('Bayesian range update narrows the range after a TAG raise', () => {
  let g = newGame({ numPlayers: 2, archetypes: ['tag'] }, mulberry32(8));
  g = rig(g, ['7c 2d', 'Ah Kh'], '2s 7h 9c 3d 4s');
  // make the AI the small blind / button
  if (g.sbIdx !== 1) { g = newGame({ numPlayers: 2, archetypes: ['tag'] }, mulberry32(8)); g.button = 0; g.handId = 1; g = rig(g, ['7c 2d', 'Ah Kh'], '2s 7h 9c 3d 4s'); }
  assert.equal(g.sbIdx, 1);
  g = applyActionModeled(g, 1, { type: 'raise', to: 25 });
  const w = g.ranges[1];
  const st = rangeStats(w, g.players[0].hole);
  assert.ok(st.pct > 0.2 && st.pct < 0.42, `TAG heads-up opening range ${st.pct}`);
  const id = (a, b) => COMBO_ID[parseCards(a)[0] * 52 + parseCards(b)[0]];
  assert.ok(w[id('As', 'Ad')] > 0.9);
  assert.ok(w[id('8s', '3d')] < 0.1);
});

/* ---------------- decision maths ---------------- */

test('pot odds, MDF and EV formulas use the documented variables', () => {
  let g = newGame({ numPlayers: 2, archetypes: ['tag'] }, mulberry32(12));
  g = rig(g, ['Ah Qh', 'Kc Kd'], 'Kh 7h 2c 3s 9d');
  while (g.street === 'preflop') g = applyAction(g, g.toAct, legalActions(g, g.toAct).canCheck ? { type: 'check' } : { type: 'call' });
  if (g.toAct === 0) g = applyAction(g, 0, { type: 'check' });
  g = applyActionModeled(g, 1, { type: 'bet', to: 15 });
  const snap = buildSnapshot(g, 0);
  assert.equal(snap.P0, 20);
  assert.equal(snap.B, 15);
  assert.equal(snap.P, 35);
  assert.equal(snap.C, 15);
  const an = runSync(analyzeDecision(snap, mulberry32(1)));
  assert.ok(Math.abs(an.pot.potOdds - 15 / 50) < 1e-12);
  assert.ok(Math.abs(an.pot.mdf - 20 / 35) < 1e-12);
  const E = an.range.E;
  const call = an.actions.find((a) => a.type === 'call');
  assert.ok(Math.abs(call.ev - (E * 50 - 15)) < 1e-9);
  assert.equal(an.actions.find((a) => a.type === 'fold').ev, 0);
  for (const a of an.actions.filter((x) => x.model)) {
    const m = a.model;
    const ev = m.f * m.P + (1 - m.f) * (m.E_called * (m.P + 2 * m.B_hero - snap.C) - m.B_hero);
    assert.ok(Math.abs(a.ev - ev) < 1e-9, 'raise EV matches f·P + (1−f)·[E_called·(P + 2·B_hero − C) − B_hero]');
    assert.ok(m.f > 0 && m.f < 1);
  }
  assert.equal(an.best.ev, Math.max(...an.actions.map((a) => a.ev)));
  // a size that is not one of the buttons is evaluated on demand
  const odd = runSync(analyzeDecision(snap, mulberry32(1)));
  assert.ok(Number.isFinite(evOfChoice(odd, { type: 'raise', to: 77 })));
});

test('EV(bet) with no bet to face reduces to the spec formula', () => {
  let g = newGame({ numPlayers: 2, archetypes: ['station'] }, mulberry32(13));
  g = rig(g, ['Ah Ad', '7c 2d'], 'Ac 8h 2s 3s 9d');
  while (g.street === 'preflop') g = applyAction(g, g.toAct, legalActions(g, g.toAct).canCheck ? { type: 'check' } : { type: 'call' });
  if (g.toAct === 1) g = applyActionModeled(g, 1, { type: 'check' });
  assert.equal(g.toAct, 0);
  const snap = buildSnapshot(g, 0);
  const an = runSync(analyzeDecision(snap, mulberry32(2)));
  assert.ok(Math.abs(an.actions.find((a) => a.type === 'check').ev - an.range.E * snap.P) < 1e-9);
  for (const a of an.actions.filter((x) => x.model)) {
    const m = a.model;
    assert.equal(snap.C, 0);
    const ev = m.f * snap.P + (1 - m.f) * (m.E_called * (snap.P + 2 * m.B_hero) - m.B_hero);
    assert.ok(Math.abs(a.ev - ev) < 1e-9);
  }
  // pot-fraction sizes: 1/2 pot bet on a 20 pot is 10
  assert.ok(sizingOptions(g, 0).some((s) => s.label === '1/2 pot' && s.to === 10));
});

test('hand drill deals: tricky mode hits its targets', () => {
  const rng = mulberry32(21);
  let n = 0;
  for (let i = 0; i < 60; i++) {
    const d = dealDrill(rng, 'tricky');
    assert.equal(d.hole.length + d.board.length, 7);
    assert.equal(new Set([...d.hole, ...d.board]).size, 7);
    assert.equal(d.best.score, score([...d.hole, ...d.board]));
    if (d.target === 'wheel') assert.ok(d.best.desc.includes('Five'));
    if (d.target === 'boardPlays') assert.equal(d.best.holeUsed, 0);
    n++;
  }
  assert.equal(n, 60);
});

/* ---------------- plain-language analysis ---------------- */

test('compareHands names the deciding factor', () => {
  const c = (a, b) => compareHands(S(a), S(b));
  assert.match(c('Ah Ad Tc Th Ks', 'Ac As Tc Td Qh').reason, /kicker\) decides: King beats Queen/);
  assert.equal(c('Ah Ad Tc Th Ks', 'Ac As Tc Td Qh').winner, 1);
  assert.match(c('7s 7h 7d 2c 3d', 'Ah Ad Kc Kh 9s').reason, /Three of a Kind beats Two Pair/);
  assert.match(c('2c 3d 4s 5h 6c', 'Ah 2c 3d 4s 5h').reason, /Six-high beats Five-high \(A-2-3-4-5, the wheel/);
  assert.match(c('Kd Ks Kc 7h 7s', 'Kd Ks Kc 9h 9s').reason, /Kings full, so the pair decides: Nines beat Sevens/);
  assert.equal(c('Kd Ks Kc 7h 7s', 'Kd Ks Kc 9h 9s').winner, -1);
  assert.match(c('Ah Jh 9h 6h 3h', 'Ad Jd 9d 5d 4d').reason, /fourth card decides: Six beats Five/);
  assert.match(c('Jc Jd As Kh 8c', 'Jh Js Ad Kc 7h').reason, /third kicker is Eight against Seven/);
  assert.equal(c('Ah Kh Qs Js Ts', 'Ad Kc Qh Jd Tc').winner, 0);
});

test('every showdown example on the rules page has the stated winner', () => {
  for (const ex of SHOWDOWN_EXAMPLES) {
    const board = parseCards(ex.board);
    const all = [...parseCards(ex.a), ...parseCards(ex.b), ...board];
    assert.equal(new Set(all).size, 9, `duplicate card in "${ex.title}"`);
    const a = score([...parseCards(ex.a), ...board]);
    const b = score([...parseCards(ex.b), ...board]);
    assert.equal(compareHands(a, b).winner, ex.expect, ex.title);
  }
});

test('mental maths: price, bet-size shortcut, outs and the Rule of 2 and 4', () => {
  let g = newGame({ numPlayers: 2, archetypes: ['tag'] }, mulberry32(31));
  g = rig(g, ['Ah 7h', 'Kc Kd'], 'Kh 9h 2c 3s 9d');
  while (g.street === 'preflop') g = applyAction(g, g.toAct, legalActions(g, g.toAct).canCheck ? { type: 'check' } : { type: 'call' });
  if (g.toAct === 0) g = applyAction(g, 0, { type: 'check' });
  g = applyActionModeled(g, 1, { type: 'bet', to: 10 }); // half the 20-chip pot
  const an = runSync(analyzeDecision(buildSnapshot(g, 0), mulberry32(3)));
  const mm = mentalMath(an);
  assert.equal(mm.price.C, 10);
  assert.equal(mm.price.potAfter, 40);
  assert.equal(mm.price.needed, 0.25);
  assert.equal(mm.price.betWord, 'half-pot');
  assert.equal(mm.price.shortcut, 0.25);
  // nut flush draw (9) + the three remaining Aces for top pair = 12 outs
  assert.equal(mm.outs.N, 12);
  assert.deepEqual(mm.outs.draws.map((d) => [d.name, d.n]), [['Nut flush draw', 9], ['Overcard', 3]]);
  assert.ok(Math.abs(mm.outs.next.rule - 0.24) < 1e-12);
  assert.ok(Math.abs(mm.outs.next.exact - 12 / 47) < 1e-12);
  assert.ok(Math.abs(mm.outs.river.rule - 0.48) < 1e-12);
  assert.ok(Math.abs(mm.outs.river.exact - (1 - nCr(35, 2) / nCr(47, 2))) < 1e-12);
  assert.equal(mm.verdict.profitable, an.range.E > 0.25);
  assert.equal(mm.read.name, 'Ava');
  const lessons = keyLessons(an, { type: 'fold' });
  assert.ok(lessons.length >= 1 && lessons.length <= 3);
  assert.ok(lessons.every((l) => typeof l === 'string' && l.length > 20));
});

test('pre-flop matchups shown in the guide match reference equities', () => {
  const ref = { 'Ah As|Kc Kd': 0.82, 'Ah Kd|Qs Qc': 0.43, '2h 2d|Ac Kd': 0.52, 'Ah Kd|As Qc': 0.74, '9h 9d|As 8c': 0.70 };
  for (const [a, b] of PREFLOP_MATCHUPS) {
    const e = headsUpPreflopEquity(a, b, 40000, 7).E;
    assert.ok(e > 0 && e < 1);
    const r = ref[`${a}|${b}`];
    if (r != null) assert.ok(Math.abs(e - r) < 0.015, `${a} vs ${b}: ${e}`);
  }
});

test('starting-hand tiers and grade labels', () => {
  assert.equal(startingHandTier(CLASS_NAMES.indexOf('AA')).key, 'premium');
  assert.equal(startingHandTier(CLASS_NAMES.indexOf('72o')).key, 'weak');
  // fewer players: the same hand rates higher
  const s75 = CLASS_NAMES.indexOf('75s');
  const order = ['weak', 'marginal', 'playable', 'strong', 'premium'];
  assert.ok(order.indexOf(startingHandTier(s75, 2).key) > order.indexOf(startingHandTier(s75).key));
  assert.equal(friendlyClass(CLASS_NAMES.indexOf('AKs')), 'A-K suited');
  assert.equal(friendlyClass(CLASS_NAMES.indexOf('T9o')), '10-9 offsuit');
  assert.equal(friendlyClass(CLASS_NAMES.indexOf('QQ')), 'pair of Queens');
  assert.equal(handRankText(CLASS_NAMES.indexOf('AA')), 'in the top 1% of starting hands');
  assert.match(handRankText(CLASS_NAMES.indexOf('32o')), /^among the weakest [12]% of starting hands$/);
  assert.equal(gradeLabel(0.1).label, 'Best move');
  assert.equal(gradeLabel(1).label, 'Slightly worse');
  assert.equal(gradeLabel(3).label, 'Mistake');
  assert.equal(gradeLabel(9).label, 'Big mistake');
});

/* ---------------- training sessions ---------------- */

test('randomHandOfCategory deals every category, including the rare ones', () => {
  const rng = mulberry32(41);
  for (let cat = 0; cat < 9; cat++) for (let i = 0; i < 30; i++) {
    const h = randomHandOfCategory(rng, cat);
    assert.equal(new Set(h).size, 5);
    assert.equal(score(h) >> 20, cat);
    assert.ok(categoryWhy(h).length > 5);
  }
});

test('every training session produces valid questions whose answers agree with the evaluator', () => {
  const rng = mulberry32(42);
  for (const def of TRAINING_SESSIONS) {
    const t0 = Date.now();
    const rounds = def.key === 'exam' ? 2 : 8;
    for (let r = 0; r < rounds; r++) {
      const qs = makeSession(def.key, rng);
      assert.equal(qs.length, def.count);
      for (const q of qs) {
        if (q.kind === 'best5') {
          const seven = [...q.hole, ...q.board];
          assert.equal(new Set(seven).size, 7);
          assert.equal(q.best.score, score(seven));
          assert.ok(checkAnswer(q, { five: q.best.five, category: q.best.category }).correct);
          assert.ok(!checkAnswer(q, { five: q.best.five, category: (q.best.category + 1) % 9 }).correct);
          continue;
        }
        const ids = q.options.map((o) => o.id);
        assert.equal(new Set(ids).size, ids.length, `duplicate options in ${q.session}`);
        assert.ok(ids.includes(q.answer), `answer missing from options in ${q.session}`);
        assert.ok(q.explain && q.explain.length > 20);
        const shown = q.cards.flatMap((g) => g.cards).concat(q.options.flatMap((o) => o.cards || []));
        if (q.session !== 'rank') assert.equal(new Set(shown).size, shown.length, `card shown twice in ${q.session}`);
        assert.ok(checkAnswer(q, q.answer).correct);
        if (q.session === 'rank') {
          const [a, b] = q.options.map((o) => score(o.cards));
          assert.notEqual(a >> 20, b >> 20);
          assert.equal(q.answer, a > b ? 'A' : 'B');
        }
        if (q.session === 'name5') assert.equal(score(q.cards[0].cards) >> 20, q.answer);
        if (q.session === 'whowins' || q.session === 'kickers') {
          const [board, p1, p2] = q.cards.map((g) => g.cards);
          const s1 = score([...p1, ...board]), s2 = score([...p2, ...board]);
          assert.equal(q.answer, Math.sign(s1 - s2));
          if (q.session === 'kickers') assert.equal(s1 >> 20, s2 >> 20);
        }
        if (q.session === 'nuts') {
          const board = q.cards[0].cards;
          let max = -1;
          for (let k = 0; k < NUM_COMBOS; k++) {
            if (board.includes(COMBO_A[k]) || board.includes(COMBO_B[k])) continue;
            max = Math.max(max, score([COMBO_A[k], COMBO_B[k], ...board]));
          }
          for (const o of q.options) {
            const s = score([...o.cards, ...board]);
            if (o.id === 'nut') assert.equal(s, max); else assert.ok(s < max);
          }
        }
        if (q.session === 'outs') {
          const [hole, board] = q.cards.map((g) => g.cards);
          assert.equal(q.answer, analyzeDraws(hole, board).outs.length);
        }
        if (q.session === 'potodds') {
          const [, pot, bet] = q.prompt.match(/pot is (\d+)\. Your opponent bets (\d+)/).map(Number);
          assert.equal(q.answer, Math.round((bet / (pot + 2 * bet)) * 100));
        }
      }
    }
    assert.ok(Date.now() - t0 < 4000 * rounds, `${def.key} is too slow to generate`);
  }
});

test('session stars', () => {
  assert.equal(starsFor(10, 10), 3);
  assert.equal(starsFor(8, 10), 2);
  assert.equal(starsFor(6, 10), 1);
  assert.equal(starsFor(5, 10), 0);
});
