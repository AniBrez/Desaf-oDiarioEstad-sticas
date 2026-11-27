/*
 * Hold'em Lab — a No-Limit Texas Hold'em trainer in one file.
 *
 * Everything lives here: the 7-card evaluator, outs/draw detection, the AI opponents and
 * their range model, the equity engine (exact enumeration on the turn and river, Monte Carlo
 * pre-flop and on the flop), the EV/pot-odds/MDF maths, the game engine (blinds, min-raise
 * rules, all-ins, side pots, split pots) and the React interface.
 *
 * The engine is exported by name so it can be tested without a browser; the default export
 * is the app component.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle, BookOpen, Bot, Brain, Calculator, Check, ChevronRight, Coins, Eye, Grid3x3,
  HelpCircle, History, Info, Layers, Lightbulb, ListChecks, Minus, Percent, Play, Plus,
  RotateCcw, Scale, Settings, Sigma, Spade, Target, Timer, TrendingUp, Trophy, Users, X,
} from 'lucide-react';

/* =========================================================================================
 * 1. Cards, combinatorics and randomness
 * ========================================================================================= */

export const RANK_CHARS = '23456789TJQKA';
export const SUIT_CHARS = 'shdc';
export const SUIT_SYMBOLS = ['♠', '♥', '♦', '♣'];
export const SUIT_NAMES = ['spades', 'hearts', 'diamonds', 'clubs'];
const RANK_NAMES = ['Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Jack', 'Queen', 'King', 'Ace'];
const RANK_PLURALS = ['Twos', 'Threes', 'Fours', 'Fives', 'Sixes', 'Sevens', 'Eights', 'Nines', 'Tens', 'Jacks', 'Queens', 'Kings', 'Aces'];

export const rankOf = (c) => c >> 2;
export const suitOf = (c) => c & 3;
export const makeCard = (r, s) => (r << 2) | s;
export const rankLabel = (r) => (r === 8 ? '10' : RANK_CHARS[r]);
export const cardCode = (c) => RANK_CHARS[c >> 2] + SUIT_CHARS[c & 3];
export const cardText = (c) => rankLabel(c >> 2) + SUIT_SYMBOLS[c & 3];

export function parseCard(str) {
  const r = RANK_CHARS.indexOf(str[0].toUpperCase());
  const s = SUIT_CHARS.indexOf(str[1].toLowerCase());
  if (r < 0 || s < 0 || str.length !== 2) throw new Error(`Bad card "${str}"`);
  return makeCard(r, s);
}
export const parseCards = (s) => s.trim().split(/\s+/).filter(Boolean).map(parseCard);

export function nCr(n, k) {
  if (k < 0 || k > n) return 0;
  k = Math.min(k, n - k);
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return Math.round(r);
}

/** Small, fast seedable PRNG (used by tests for reproducibility). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(arr, rng = Math.random) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = arr[i];
    arr[i] = arr[j];
    arr[j] = t;
  }
  return arr;
}
export const freshDeck = () => Array.from({ length: 52 }, (_, i) => i);

const sig = (x) => 1 / (1 + Math.exp(-x));
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/* =========================================================================================
 * 2. Hand evaluator
 *
 * score(cards) returns an integer that orders hands exactly: category in bits 20-23, then up
 * to five 4-bit rank fields (most significant first). Equal integers are exactly tied hands.
 * Works for 5, 6 or 7 cards. Straights use a 13-bit rank mask; the wheel (A-2-3-4-5) is a
 * straight whose top card is the Five.
 * ========================================================================================= */

export const CATEGORY_NAMES = [
  'High Card', 'One Pair', 'Two Pair', 'Three of a Kind', 'Straight', 'Flush', 'Full House',
  'Four of a Kind', 'Straight Flush',
];
export const categoryOf = (s) => s >> 20;
const highBit = (m) => 31 - Math.clz32(m);

/** STRAIGHT_HIGH[mask] = rank index of the top card of the best straight in mask, or -1. */
const STRAIGHT_HIGH = (() => {
  const t = new Int8Array(8192);
  for (let m = 0; m < 8192; m++) {
    let hi = -1;
    for (let top = 12; top >= 4; top--) {
      const w = 0x1f << (top - 4);
      if ((m & w) === w) { hi = top; break; }
    }
    if (hi < 0 && (m & 0x100f) === 0x100f) hi = 3; // A-2-3-4-5: the Five is the top card
    t[m] = hi;
  }
  return t;
})();

function top5(m) {
  let v = 0;
  for (let i = 0; i < 5; i++) {
    const b = highBit(m);
    v = (v << 4) | b;
    m &= ~(1 << b);
  }
  return v;
}

const CNT = new Int8Array(13);
const SC = new Int8Array(4);
const SM = new Int32Array(4);

export function score(cards, n = cards.length) {
  for (let r = 0; r < 13; r++) CNT[r] = 0;
  SC[0] = SC[1] = SC[2] = SC[3] = 0;
  SM[0] = SM[1] = SM[2] = SM[3] = 0;
  let all = 0;
  for (let i = 0; i < n; i++) {
    const c = cards[i];
    const r = c >> 2;
    const s = c & 3;
    CNT[r]++;
    SC[s]++;
    SM[s] |= 1 << r;
    all |= 1 << r;
  }
  let fs = -1;
  if (SC[0] >= 5) fs = 0; else if (SC[1] >= 5) fs = 1; else if (SC[2] >= 5) fs = 2; else if (SC[3] >= 5) fs = 3;
  if (fs >= 0) {
    const sh = STRAIGHT_HIGH[SM[fs]];
    if (sh >= 0) return (8 << 20) | (sh << 16);
  }
  let quad = -1, t1 = -1, t2 = -1, p1 = -1, p2 = -1;
  for (let r = 12; r >= 0; r--) {
    const k = CNT[r];
    if (k < 2) continue;
    if (k === 4) quad = r;
    else if (k === 3) { if (t1 < 0) t1 = r; else if (t2 < 0) t2 = r; }
    else if (p1 < 0) p1 = r;
    else if (p2 < 0) p2 = r;
  }
  if (quad >= 0) return (7 << 20) | (quad << 16) | (highBit(all & ~(1 << quad)) << 12);
  if (t1 >= 0 && (t2 >= 0 || p1 >= 0)) return (6 << 20) | (t1 << 16) | (Math.max(t2, p1) << 12);
  if (fs >= 0) return (5 << 20) | top5(SM[fs]);
  const sh = STRAIGHT_HIGH[all];
  if (sh >= 0) return (4 << 20) | (sh << 16);
  if (t1 >= 0) {
    let rest = all & ~(1 << t1);
    const k1 = highBit(rest); rest &= ~(1 << k1);
    const k2 = highBit(rest);
    return (3 << 20) | (t1 << 16) | (k1 << 12) | (k2 << 8);
  }
  if (p2 >= 0) {
    const k = highBit(all & ~(1 << p1) & ~(1 << p2));
    return (2 << 20) | (p1 << 16) | (p2 << 12) | (k << 8);
  }
  if (p1 >= 0) {
    let rest = all & ~(1 << p1);
    const k1 = highBit(rest); rest &= ~(1 << k1);
    const k2 = highBit(rest); rest &= ~(1 << k2);
    const k3 = highBit(rest);
    return (1 << 20) | (p1 << 16) | (k1 << 12) | (k2 << 8) | (k3 << 4);
  }
  return top5(all);
}

const field = (s, i) => (s >> (16 - 4 * i)) & 15;
const shortRank = (r) => rankLabel(r);

/** Human-readable name of an exact hand, e.g. "Two Pair, Aces and Tens, King kicker". */
export function describeScore(s) {
  const cat = s >> 20;
  const r0 = field(s, 0), r1 = field(s, 1), r2 = field(s, 2), r3 = field(s, 3), r4 = field(s, 4);
  switch (cat) {
    case 8:
      if (r0 === 12) return 'Royal Flush';
      if (r0 === 3) return 'Straight Flush, Five-high (steel wheel)';
      return `Straight Flush, ${RANK_NAMES[r0]}-high`;
    case 7: return `Four of a Kind, ${RANK_PLURALS[r0]}, ${RANK_NAMES[r1]} kicker`;
    case 6: return `Full House, ${RANK_PLURALS[r0]} full of ${RANK_PLURALS[r1]}`;
    case 5: return `Flush, ${RANK_NAMES[r0]}-high (${[r0, r1, r2, r3, r4].map(shortRank).join('-')})`;
    case 4:
      if (r0 === 12) return 'Straight, Ten to Ace (Broadway)';
      if (r0 === 3) return 'Straight, Ace to Five (the Wheel)';
      return `Straight, ${RANK_NAMES[r0 - 4]} to ${RANK_NAMES[r0]}`;
    case 3: return `Three of a Kind, ${RANK_PLURALS[r0]}, ${RANK_NAMES[r1]}-${RANK_NAMES[r2]} kickers`;
    case 2: return `Two Pair, ${RANK_PLURALS[r0]} and ${RANK_PLURALS[r1]}, ${RANK_NAMES[r2]} kicker`;
    case 1: return `One Pair, ${RANK_PLURALS[r0]}, ${[r1, r2, r3].map(shortRank).join('-')} kickers`;
    default: return `High Card, ${RANK_NAMES[r0]}-high, ${[r1, r2, r3, r4].map(shortRank).join('-')} kickers`;
  }
}

function kSubsets(n, k) {
  const out = [];
  const cur = [];
  (function rec(start) {
    if (cur.length === k) { out.push(cur.slice()); return; }
    for (let i = start; i < n; i++) { cur.push(i); rec(i + 1); cur.pop(); }
  })(0);
  return out;
}
const FIVE_SUBSETS = { 5: kSubsets(5, 5), 6: kSubsets(6, 5), 7: kSubsets(7, 5) };

function orderFive(five, s) {
  const cat = s >> 20;
  const cnt = new Array(13).fill(0);
  for (const c of five) cnt[c >> 2]++;
  let arr = five.slice().sort((a, b) => cnt[b >> 2] - cnt[a >> 2] || (b >> 2) - (a >> 2) || (a & 3) - (b & 3));
  if ((cat === 4 || cat === 8) && field(s, 0) === 3) {
    arr = arr.filter((c) => c >> 2 !== 12).concat(arr.filter((c) => c >> 2 === 12));
  }
  return arr;
}

/**
 * The best five cards out of 5-7. `cards` lists hole cards first; holeCount says how many.
 * Among equally strong five-card sets we keep the one that uses the fewest hole cards, so
 * holeUsed === 0 means the board plays.
 */
export function bestFive(cards, holeCount = 0) {
  const n = cards.length;
  if (n < 5 || n > 7) return null;
  const buf = [0, 0, 0, 0, 0];
  let best = -1, bestSet = null, bestHole = 99, ties = 0;
  for (const idx of FIVE_SUBSETS[n]) {
    let h = 0;
    for (let i = 0; i < 5; i++) { buf[i] = cards[idx[i]]; if (idx[i] < holeCount) h++; }
    const s = score(buf, 5);
    if (s > best) { best = s; bestSet = idx; bestHole = h; ties = 1; }
    else if (s === best) { ties++; if (h < bestHole) { bestSet = idx; bestHole = h; } }
  }
  const five = orderFive(bestSet.map((i) => cards[i]), best);
  return {
    score: best, category: best >> 20, name: CATEGORY_NAMES[best >> 20], desc: describeScore(best),
    five, holeUsed: bestHole, equivalentSets: ties,
  };
}

/* =========================================================================================
 * 3. Starting-hand combos, the 13x13 grid and the pre-flop ordering
 * ========================================================================================= */

export const NUM_COMBOS = 1326;
export const COMBO_A = new Uint8Array(NUM_COMBOS);
export const COMBO_B = new Uint8Array(NUM_COMBOS);
export const COMBO_CLASS = new Uint8Array(NUM_COMBOS);
export const COMBO_ID = new Int16Array(52 * 52).fill(-1);
export const CLASS_NAMES = new Array(169);
export const CLASS_COMBOS = new Uint8Array(169);

/** Grid index: row/col 0 = Ace ... 12 = Two; pairs on the diagonal, suited above, offsuit below. */
export function classOfCards(a, b) {
  const ra = a >> 2, rb = b >> 2;
  const hi = Math.max(ra, rb), lo = Math.min(ra, rb);
  const r = 12 - hi, c = 12 - lo;
  if (hi === lo) return r * 13 + r;
  return (a & 3) === (b & 3) ? r * 13 + c : c * 13 + r;
}

(() => {
  let k = 0;
  for (let a = 0; a < 52; a++) {
    for (let b = a + 1; b < 52; b++) {
      COMBO_A[k] = a; COMBO_B[k] = b;
      COMBO_ID[a * 52 + b] = k; COMBO_ID[b * 52 + a] = k;
      COMBO_CLASS[k] = classOfCards(a, b);
      k++;
    }
  }
  for (let i = 0; i < 13; i++) {
    for (let j = 0; j < 13; j++) {
      const hi = RANK_CHARS[12 - Math.min(i, j)], lo = RANK_CHARS[12 - Math.max(i, j)];
      const cls = i * 13 + j;
      CLASS_NAMES[cls] = i === j ? hi + hi : i < j ? `${hi}${lo}s` : `${hi}${lo}o`;
      CLASS_COMBOS[cls] = i === j ? 6 : i < j ? 4 : 12;
    }
  }
})();

/*
 * All-in equity of each of the 169 starting-hand classes against one uniformly random hand,
 * in grid order (row-major, A..2). Generated with this file's own evaluator by
 * tests/preflop-table.mjs (Monte Carlo, 200,000 deals per class; standard error about 0.11
 * percentage points). It is used only to ORDER starting hands for the opponents' pre-flop
 * strategy (the classic "top X% of hands" ordering); the equities you see in the app are
 * always computed live.
 */
export const PREFLOP_EQ = new Float64Array([
  0.8527, 0.6686, 0.6636, 0.6542, 0.6454, 0.6296, 0.6208, 0.6098, 0.5989, 0.5973, 0.5897, 0.5816, 0.5722,
  0.6531, 0.8251, 0.6344, 0.6254, 0.6155, 0.6001, 0.5848, 0.5765, 0.5655, 0.5588, 0.5495, 0.5405, 0.5305,
  0.6421, 0.6145, 0.7981, 0.6023, 0.5932, 0.5770, 0.5602, 0.5426, 0.5356, 0.5268, 0.5203, 0.5101, 0.5019,
  0.6362, 0.6049, 0.5823, 0.7735, 0.5753, 0.5573, 0.5410, 0.5237, 0.5064, 0.4993, 0.4899, 0.4829, 0.4721,
  0.6287, 0.5977, 0.5725, 0.5501, 0.7501, 0.5415, 0.5213, 0.5059, 0.4894, 0.4729, 0.4657, 0.4588, 0.4488,
  0.6058, 0.5761, 0.5521, 0.5327, 0.5151, 0.7195, 0.5098, 0.4928, 0.4734, 0.4564, 0.4391, 0.4314, 0.4234,
  0.5982, 0.5611, 0.5367, 0.5163, 0.4958, 0.4817, 0.6899, 0.4795, 0.4619, 0.4444, 0.4279, 0.4082, 0.4028,
  0.5891, 0.5526, 0.5169, 0.4979, 0.4789, 0.4636, 0.4492, 0.6636, 0.4528, 0.4364, 0.4175, 0.3989, 0.3811,
  0.5787, 0.5422, 0.5106, 0.4785, 0.4614, 0.4445, 0.4326, 0.4242, 0.6334, 0.4327, 0.4130, 0.3947, 0.3762,
  0.5778, 0.5340, 0.5029, 0.4720, 0.4430, 0.4243, 0.4140, 0.4057, 0.3987, 0.6027, 0.4151, 0.3963, 0.3796,
  0.5671, 0.5208, 0.4932, 0.4616, 0.4345, 0.4065, 0.3948, 0.3841, 0.3808, 0.3809, 0.5690, 0.3862, 0.3680,
  0.5596, 0.5149, 0.4811, 0.4527, 0.4270, 0.3990, 0.3732, 0.3665, 0.3592, 0.3609, 0.3508, 0.5364, 0.3605,
  0.5506, 0.5063, 0.4733, 0.4444, 0.4176, 0.3899, 0.3707, 0.3464, 0.3405, 0.3450, 0.3315, 0.3222, 0.5037
]);

export const PREFLOP_ORDER = Array.from({ length: 169 }, (_, i) => i).sort((a, b) => PREFLOP_EQ[b] - PREFLOP_EQ[a]);
/** Mid-point percentile of each class in the ordering (0 = best hand) and the top-X% where it ends. */
export const CLASS_PCT = new Float64Array(169);
export const CLASS_TOP = new Float64Array(169);
(() => {
  let cum = 0;
  for (const cls of PREFLOP_ORDER) {
    CLASS_PCT[cls] = (cum + CLASS_COMBOS[cls] / 2) / NUM_COMBOS;
    cum += CLASS_COMBOS[cls];
    CLASS_TOP[cls] = cum / NUM_COMBOS;
  }
})();

/* =========================================================================================
 * 4. Draws, outs and board texture
 * ========================================================================================= */

const rankMaskOf = (cards) => cards.reduce((m, c) => m | (1 << (c >> 2)), 0);
/** Rank mask with the Ace duplicated as bit 0 (ace-low), shifted so bit r+1 = rank r. */
const lowAceMask = (m) => ((m << 1) | ((m >> 12) & 1)) & 0x3fff;

/**
 * Every active draw for hero with 3 or 4 board cards, each with its exact out cards. Outs are
 * unseen cards that improve hero's hand category with at least one hole card in the best five
 * (so a card that only improves the board is never an out). Cards that complete more than one
 * draw are counted once.
 */
export function analyzeDraws(hole, board) {
  const cards = [...hole, ...board];
  const cur = score(cards);
  const curCat = cur >> 20;
  const known = new Set(cards);
  const unseen = [];
  for (let c = 0; c < 52; c++) if (!known.has(c)) unseen.push(c);
  const draws = [];
  const backdoors = [];

  // A candidate out is real only if it lifts hero's category and hero's hole cards play.
  const improves = (x, minCat = curCat + 1) => {
    const bf = bestFive([...hole, ...board, x], 2);
    return bf.category >= minCat && bf.holeUsed > 0 && bf.category > curCat;
  };
  const add = (id, name, outs, note) => {
    const real = outs.filter((x) => improves(x));
    if (real.length) draws.push({ id, name, outs: real, note });
  };

  // Flush draws
  for (let s = 0; s < 4; s++) {
    const hs = hole.filter((c) => (c & 3) === s).length;
    const bs = board.filter((c) => (c & 3) === s).length;
    if (curCat < 5 && hs >= 1 && hs + bs === 4) {
      const outs = unseen.filter((c) => (c & 3) === s);
      let nutRank = 12;
      while (board.some((c) => c === makeCard(nutRank, s))) nutRank--;
      const nut = hole.some((c) => c === makeCard(nutRank, s));
      add(`flush${s}`, nut ? 'Nut flush draw' : 'Flush draw', outs,
        `${hs + bs} ${SUIT_NAMES[s]} so far (${hs} in your hand); any of the ${outs.length} remaining ${SUIT_NAMES[s]} completes it.`);
    }
    if (board.length === 3 && curCat < 5 && hs >= 1 && hs + bs === 3) {
      const left = 13 - 3;
      backdoors.push({
        id: `bdfd${s}`, name: 'Backdoor flush draw',
        note: `Three ${SUIT_NAMES[s]}: you need both the turn and the river to be ${SUIT_NAMES[s]}.`,
        prob: nCr(left, 2) / nCr(unseen.length, 2),
      });
    }
  }

  // Straight draws: ranks that would complete a straight using a hole card
  if (curCat < 4) {
    const all = rankMaskOf(cards);
    const bm = rankMaskOf(board);
    const ranks = [];
    for (let x = 0; x < 13; x++) {
      if (all & (1 << x)) continue;
      const sh = STRAIGHT_HIGH[all | (1 << x)];
      if (sh < 0) continue;
      if (STRAIGHT_HIGH[bm | (1 << x)] >= sh) continue; // the board alone would make it
      ranks.push(x);
    }
    if (ranks.length) {
      const la = lowAceMask(all);
      let openEnded = false;
      for (let start = 1; start + 4 <= 13; start++) {
        const w = 0xf << start;
        if ((la & w) === w) openEnded = true;
      }
      let name;
      if (ranks.length >= 2) name = openEnded ? 'Open-ended straight draw' : 'Double gutshot';
      else {
        const oneEnded = ((la & 0xf) === 0xf) || ((la & (0xf << 10)) === (0xf << 10));
        name = oneEnded ? 'One-ended straight draw' : 'Gutshot (inside straight draw)';
      }
      const outs = unseen.filter((c) => ranks.includes(c >> 2));
      add('straight', name, outs, `Any ${ranks.map((r) => rankLabel(r)).join(' or ')} makes a straight (${outs.length} live card${outs.length === 1 ? '' : 's'}).`);
    }
  }

  const holeR = hole.map((c) => c >> 2);
  const boardR = board.map((c) => c >> 2);
  const maxBoard = Math.max(...boardR);
  const overcardDraw = () => {
    const overs = [...new Set(holeR.filter((r) => r > maxBoard))];
    if (!overs.length) return;
    const outs = unseen.filter((c) => overs.includes(c >> 2));
    add('overcards', overs.length === 2 ? 'Two overcards' : 'Overcard', outs,
      `Pairing your ${overs.map((r) => RANK_NAMES[r]).join(' or ')} gives you a pair above every board card.`);
  };

  if (curCat === 0) overcardDraw();
  if (curCat === 1) {
    const pr = field(cur, 0);
    const pocket = holeR[0] === holeR[1] && holeR[0] === pr && !boardR.includes(pr);
    if (pocket) {
      add('set', 'Set draw (pocket pair)', unseen.filter((c) => c >> 2 === pr), `Only two ${RANK_PLURALS[pr]} remain; either one gives you a set.`);
    } else if (holeR.includes(pr)) {
      const other = holeR.find((r) => r !== pr);
      const outs = unseen.filter((c) => c >> 2 === pr || (other !== undefined && c >> 2 === other));
      add('improvepair', 'Two pair / trips draw', outs, `Another ${RANK_NAMES[pr]} gives trips; pairing your ${other !== undefined ? RANK_NAMES[other] : 'kicker'} gives two pair.`);
    } else {
      overcardDraw();
    }
  }
  if (curCat === 2 || curCat === 3) {
    const ranksPresent = [...new Set([...holeR, ...boardR])];
    const outs = unseen.filter((c) => ranksPresent.includes(c >> 2));
    const before = draws.length;
    add('boat', curCat === 2 ? 'Full house draw' : 'Full house / quads draw', outs,
      curCat === 2 ? 'Any card that matches one of your pairs makes a full house.' : 'Pairing the board makes a full house; the case card makes quads.');
    if (draws.length > before) {
      // keep only cards that reach a full house or better
      const d = draws[draws.length - 1];
      d.outs = d.outs.filter((x) => score([...cards, x]) >> 20 >= 6);
      if (!d.outs.length) draws.pop();
    }
  }

  // Deduplicate
  const outMap = new Map();
  for (const d of draws) for (const c of d.outs) {
    if (!outMap.has(c)) outMap.set(c, []);
    outMap.get(c).push(d.name);
  }
  const outs = [...outMap.keys()].sort((a, b) => b - a);
  const naive = draws.reduce((s, d) => s + d.outs.length, 0);

  // Outs that may also help opponents
  const warnings = new Map();
  const holeSuits = new Set(hole.map((c) => c & 3));
  for (const c of outs) {
    const nb = [...board, c];
    const suitCount = [0, 0, 0, 0];
    nb.forEach((x) => suitCount[x & 3]++);
    const reasons = [];
    const madeFlush = score([...hole, ...nb]) >> 20 >= 5;
    if (!madeFlush && suitCount.some((k, s) => k >= 3 && !holeSuits.has(s) && k > board.filter((x) => (x & 3) === s).length)) reasons.push('puts three of a suit on the board');
    const pairsBoard = board.some((x) => x >> 2 === c >> 2);
    if (pairsBoard && score([...hole, ...nb]) >> 20 < 6) reasons.push('pairs the board (full houses become possible)');
    if (reasons.length) warnings.set(c, reasons);
  }

  const U = unseen.length;
  const N = outs.length;
  const cardsToCome = 5 - board.length;
  const pNext = U ? N / U : 0;
  const pByRiver = cardsToCome === 2 ? 1 - nCr(U - N, 2) / nCr(U, 2) : pNext;
  return {
    current: cur, currentCategory: curCat, draws, backdoors, outs, outMap, warnings,
    naiveCount: naive, overlap: naive - N, unseen: U, cardsToCome, pNext, pByRiver,
    rule: cardsToCome === 2 ? Math.min(1, (4 * N) / 100) : Math.min(1, (2 * N) / 100),
    ruleName: cardsToCome === 2 ? 'Rule of 4' : 'Rule of 2',
  };
}

/** Board texture summary used by the coach. */
export function boardTexture(board) {
  if (board.length < 3) return null;
  const suitCount = [0, 0, 0, 0];
  const rc = new Array(13).fill(0);
  for (const c of board) { suitCount[c & 3]++; rc[c >> 2]++; }
  const maxSuit = Math.max(...suitCount);
  const paired = rc.some((k) => k >= 2);
  const trips = rc.some((k) => k >= 3);
  const m = rankMaskOf(board);
  const la = lowAceMask(m);
  let bestWindow = 0;
  for (let start = 0; start + 5 <= 14; start++) {
    let k = 0;
    for (let i = 0; i < 5; i++) if (la & (1 << (start + i))) k++;
    bestWindow = Math.max(bestWindow, k);
  }
  const high = Math.max(...board.map((c) => c >> 2));
  const flushMade = maxSuit >= 5;
  const flushPossible = maxSuit >= 3;
  const flushDraws = board.length < 5 && maxSuit === 2;
  const straightPossible = bestWindow >= 3;
  const straightDraws = board.length < 5 && bestWindow >= 2;
  let wet = 0;
  if (flushPossible) wet += 2; else if (flushDraws) wet += 1;
  if (straightPossible) wet += 2; else if (straightDraws && bestWindow >= 2) wet += 1;
  if (paired) wet -= 1;
  const label = wet >= 3 ? 'Wet' : wet >= 1 ? 'Semi-wet' : 'Dry';
  const suitWord = board.length === 3
    ? (maxSuit === 3 ? 'monotone' : maxSuit === 2 ? 'two-tone' : 'rainbow')
    : (maxSuit >= 4 ? `${maxSuit} to a flush` : maxSuit === 3 ? 'three-flush' : maxSuit === 2 ? 'two-tone' : 'rainbow');
  const notes = [];
  if (flushMade) notes.push('a flush is on the board');
  else if (flushPossible) notes.push(`${maxSuit === 3 ? 'three' : 'four'} cards of one suit, so flushes are possible`);
  else if (flushDraws) notes.push('two of a suit, so flush draws are live');
  if (straightPossible) notes.push('three or more cards within a five-card window, so straights are possible');
  else if (straightDraws) notes.push('connected enough for straight draws');
  if (trips) notes.push('trips on board');
  else if (paired) notes.push('paired, which reduces the number of strong combinations');
  if (!notes.length) notes.push('few draws: hands rarely change on later streets');
  return { label, suitWord, paired, trips, flushPossible, flushDraws, straightPossible, high, notes, wet };
}

/* =========================================================================================
 * 5. Board strength table — the opponents' view of every possible holding
 *
 * For a board, each of the 1,326 combos gets its immediate hand-strength percentile (share of
 * all other live combos it currently beats, ties counting half) and a draw class. The AI's
 * strategy and the hero-side range model both read this same table, so the range the app
 * shows is the exact Bayesian posterior of the AI's real strategy.
 * ========================================================================================= */

const strengthCache = new Map();
export function boardStrength(board) {
  const key = board.join(',');
  const hit = strengthCache.get(key);
  if (hit) return hit;
  const dead = new Uint8Array(52);
  for (const c of board) dead[c] = 1;
  const hs = new Float32Array(NUM_COMBOS).fill(-1);
  const draw = new Int8Array(NUM_COMBOS);
  const cat = new Int8Array(NUM_COMBOS).fill(-1);
  const sc = new Int32Array(NUM_COMBOS);
  const live = [];
  const buf = [0, 0, ...board];
  const n = buf.length;
  const bm = rankMaskOf(board);
  const bsc = [0, 0, 0, 0];
  for (const c of board) bsc[c & 3]++;
  for (let k = 0; k < NUM_COMBOS; k++) {
    const a = COMBO_A[k], b = COMBO_B[k];
    if (dead[a] || dead[b]) continue;
    buf[0] = a; buf[1] = b;
    const s = score(buf, n);
    sc[k] = s;
    cat[k] = s >> 20;
    live.push(k);
    if (board.length < 5) {
      const c0 = s >> 20;
      let fd = false;
      if (c0 < 5) {
        const sa = a & 3, sb = b & 3;
        if (bsc[sa] + (sa === sb ? 2 : 1) === 4) fd = true;
        if (sa !== sb && bsc[sb] + 1 === 4) fd = true;
      }
      let nR = 0;
      const all = bm | (1 << (a >> 2)) | (1 << (b >> 2));
      if (c0 < 4 && STRAIGHT_HIGH[all] < 0) {
        for (let x = 0; x < 13; x++) {
          if (all & (1 << x)) continue;
          const sh = STRAIGHT_HIGH[all | (1 << x)];
          if (sh >= 0 && STRAIGHT_HIGH[bm | (1 << x)] < sh) nR++;
        }
      }
      draw[k] = fd && nR >= 1 ? 3 : fd || nR >= 2 ? 2 : nR === 1 ? 1 : 0;
    }
  }
  live.sort((x, y) => sc[x] - sc[y]);
  const N = live.length;
  let i = 0;
  while (i < N) {
    let j = i;
    while (j + 1 < N && sc[live[j + 1]] === sc[live[i]]) j++;
    const v = (i + 0.5 * (j - i)) / (N - 1);
    for (let t = i; t <= j; t++) hs[live[t]] = v;
    i = j + 1;
  }
  const res = { hs, draw, cat, score: sc, liveCount: N };
  if (strengthCache.size > 64) strengthCache.clear();
  strengthCache.set(key, res);
  return res;
}

/* =========================================================================================
 * 6. Opponent archetypes and their strategy
 *
 * Pre-flop, a hand's strength is its percentile in the ordering above (0 = best). Post-flop,
 * it is the board-strength percentile plus a draw class. Each archetype is a set of thresholds
 * and frequencies; actionProbs() turns them into smooth probabilities over the legal actions.
 * Bet sizes are drawn independently of the hand, so the size carries no extra information.
 * ========================================================================================= */

export const ARCHETYPES = {
  tag: {
    key: 'tag', name: 'Tight-Aggressive', short: 'TAG',
    blurb: 'Plays a narrow range of strong hands and plays them fast: raises rather than limps, bets often, and folds marginal hands to pressure.',
    pre: { open: 0.17, limp: 0.0, call: 0.2, threeBet: 0.055 },
    post: { value: 0.72, bluff: 0.16, semi: 0.6, callTh: 0.5, raiseTh: 0.88, aggr: 0.85 },
    sizes: [0.5, 0.66, 0.75],
  },
  lag: {
    key: 'lag', name: 'Loose-Aggressive', short: 'LAG',
    blurb: 'Plays many hands and applies constant pressure with large bets, bluffs and semi-bluffs.',
    pre: { open: 0.32, limp: 0.02, call: 0.36, threeBet: 0.11 },
    post: { value: 0.62, bluff: 0.32, semi: 0.75, callTh: 0.42, raiseTh: 0.82, aggr: 0.9 },
    sizes: [0.66, 0.75, 1.0],
  },
  lp: {
    key: 'lp', name: 'Loose-Passive', short: 'Fish',
    blurb: 'Limps and calls with a wide range, rarely raises without a very strong hand, and bluffs almost never.',
    pre: { open: 0.07, limp: 0.45, call: 0.5, threeBet: 0.025 },
    post: { value: 0.82, bluff: 0.05, semi: 0.15, callTh: 0.32, raiseTh: 0.95, aggr: 0.45 },
    sizes: [0.33, 0.5],
  },
  station: {
    key: 'station', name: 'Calling Station', short: 'Station',
    blurb: 'Calls with almost anything and almost never folds. Bluffing is pointless; value-bet relentlessly.',
    pre: { open: 0.05, limp: 0.65, call: 0.7, threeBet: 0.02 },
    post: { value: 0.86, bluff: 0.02, semi: 0.05, callTh: 0.12, raiseTh: 0.97, aggr: 0.35 },
    sizes: [0.33, 0.5],
  },
  nit: {
    key: 'nit', name: 'Nit (Tight-Passive)', short: 'Nit',
    blurb: 'Waits for premium hands, folds to most aggression and only puts money in when it is strong.',
    pre: { open: 0.09, limp: 0.02, call: 0.1, threeBet: 0.03 },
    post: { value: 0.8, bluff: 0.04, semi: 0.25, callTh: 0.62, raiseTh: 0.93, aggr: 0.6 },
    sizes: [0.5, 0.66],
  },
};
export const ARCHETYPE_KEYS = ['tag', 'lag', 'lp', 'station', 'nit'];
/** Fewer players means wider ranges. */
const TABLE_WIDEN = { 2: 1.8, 3: 1.35, 4: 1.15 };

/** Probabilities of fold / check / call / raise (bet counts as raise) for one holding. */
export function actionProbs(archKey, ctx, hand) {
  const A = ARCHETYPES[archKey] || ARCHETYPES.tag;
  let fold = 0, check = 0, call = 0, raise = 0;
  if (ctx.street === 0) {
    const widen = TABLE_WIDEN[ctx.numPlayers] || 1;
    const p = hand.pct;
    const inRange = (th, temp = 0.02) => sig((Math.min(0.95, th * widen) - p) / temp);
    const priceAdj = clamp(Math.sqrt(0.3 / Math.max(0.12, ctx.potOdds || 0.3)), 0.6, 1.4);
    if (ctx.raises === 0) {
      if (!ctx.facing) {
        raise = inRange(A.pre.open * 0.7);
        check = 1 - raise;
      } else {
        raise = inRange(A.pre.open);
        call = (1 - raise) * (A.pre.limp > 0 ? inRange(A.pre.limp) : 0);
        fold = 1 - raise - call;
      }
    } else if (ctx.raises === 1) {
      raise = inRange(A.pre.threeBet);
      call = (1 - raise) * inRange(A.pre.call * priceAdj);
      fold = 1 - raise - call;
    } else {
      raise = inRange(A.pre.threeBet * 0.4);
      call = (1 - raise) * inRange(Math.max(A.pre.threeBet * 1.5, A.pre.call * 0.35) * priceAdj);
      fold = 1 - raise - call;
    }
  } else {
    const P = A.post;
    const { hs, draw } = hand;
    const river = ctx.street === 3;
    const multi = ctx.nOpp > 1;
    const bluff = P.bluff * (multi ? 0.4 : 1);
    const semi = river ? 0 : P.semi * (multi ? 0.6 : 1);
    const drawAgg = draw >= 3 ? semi : draw === 2 ? semi * 0.85 : draw === 1 ? semi * 0.35 : 0;
    const air = sig((0.4 - hs) / 0.06);
    if (!ctx.facing) {
      const v = sig((hs - P.value) / 0.04);
      const thin = sig((hs - (P.value - 0.15)) / 0.04) * (1 - v);
      raise = P.aggr * v + P.aggr * 0.35 * thin + (1 - v - thin) * Math.max(drawAgg, bluff * air);
      raise = clamp(raise, 0.02, 0.97);
      check = 1 - raise;
    } else {
      const po = ctx.potOdds;
      const need = clamp(P.callTh + (po - 0.25) * 0.9, 0.03, 0.97);
      raise = P.aggr * sig((hs - P.raiseTh) / 0.03) + (river ? bluff * 0.25 * air : drawAgg * 0.3);
      if (ctx.raises >= 3) raise = 0.9 * sig((hs - 0.97) / 0.01);
      raise = clamp(raise, 0.01, 0.95);
      const cont = sig((hs - need) / 0.05);
      const drawCall = river ? 0 : draw >= 2 ? clamp(1.25 - po, 0.5, 0.95) : draw === 1 ? (po <= 0.25 ? 0.55 : 0.2) : 0;
      call = (1 - raise) * Math.max(cont, drawCall);
      fold = 1 - raise - call;
    }
  }
  // Legality, then a small floor so no holding is ever ruled out completely.
  if (!ctx.canRaise) {
    if (ctx.facing) call += raise; else check += raise;
    raise = 0;
  }
  if (!ctx.facing) { check += fold + call; fold = 0; call = 0; }
  else { fold += check; check = 0; }
  const FLOOR = 0.01;
  if (ctx.facing) { fold = Math.max(fold, FLOOR); call = Math.max(call, FLOOR); }
  else check = Math.max(check, FLOOR);
  if (ctx.canRaise) raise = Math.max(raise, FLOOR);
  const t = fold + check + call + raise;
  return { fold: fold / t, check: check / t, call: call / t, raise: raise / t };
}

/** Strength input for actionProbs for one combo on a board. */
export function handInfoForCombo(k, board) {
  if (board.length === 0) return { pct: CLASS_PCT[COMBO_CLASS[k]] };
  const st = boardStrength(board);
  return { hs: Math.max(0, st.hs[k]), draw: st.draw[k] };
}

/** Per-combo probability of one action kind ('fold' | 'check' | 'call' | 'raise'). */
export function actionProbTable(archKey, ctx, board, kind) {
  const out = new Float64Array(NUM_COMBOS);
  if (board.length === 0) {
    const byClass = new Float64Array(169);
    for (let cls = 0; cls < 169; cls++) byClass[cls] = actionProbs(archKey, ctx, { pct: CLASS_PCT[cls] })[kind];
    for (let k = 0; k < NUM_COMBOS; k++) out[k] = byClass[COMBO_CLASS[k]];
  } else {
    const st = boardStrength(board);
    for (let k = 0; k < NUM_COMBOS; k++) {
      if (st.hs[k] < 0) continue;
      out[k] = actionProbs(archKey, ctx, { hs: st.hs[k], draw: st.draw[k] })[kind];
    }
  }
  return out;
}

/** Bayesian range update: weight *= P(observed action | combo). Normalised to max 1. */
export function updateRange(weights, archKey, ctx, board, kind) {
  const like = actionProbTable(archKey, ctx, board, kind);
  const out = new Float64Array(NUM_COMBOS);
  let max = 0;
  for (let k = 0; k < NUM_COMBOS; k++) { out[k] = weights[k] * like[k]; if (out[k] > max) max = out[k]; }
  if (max > 0) for (let k = 0; k < NUM_COMBOS; k++) out[k] /= max;
  return out;
}

/** Range statistics from hero's seat: combos holding a dead card are removed. */
export function rangeStats(weights, dead) {
  const isDead = new Uint8Array(52);
  for (const c of dead) isDead[c] = 1;
  let W = 0, live = 0;
  const classW = new Float64Array(169), classN = new Float64Array(169);
  for (let k = 0; k < NUM_COMBOS; k++) {
    if (isDead[COMBO_A[k]] || isDead[COMBO_B[k]]) continue;
    live++;
    const w = weights ? weights[k] : 1;
    W += w;
    classW[COMBO_CLASS[k]] += w;
    classN[COMBO_CLASS[k]] += 1;
  }
  const classAvg = new Float64Array(169);
  for (let i = 0; i < 169; i++) classAvg[i] = classN[i] ? classW[i] / classN[i] : 0;
  return { combos: W, live, pct: live ? W / live : 0, classAvg, classW, classN };
}

/** What the range holds on the current board (shares of weighted combos). */
export function rangeComposition(weights, board, dead) {
  const isDead = new Uint8Array(52);
  for (const c of dead) isDead[c] = 1;
  const buckets = board.length === 0
    ? [['Pocket pairs', 0], ['Suited hands', 0], ['Offsuit hands', 0]]
    : [['Straight or better', 0], ['Two pair / trips', 0], ['One pair', 0], ['Draw, no pair', 0], ['No pair, no draw', 0]];
  const st = board.length ? boardStrength(board) : null;
  let W = 0;
  for (let k = 0; k < NUM_COMBOS; k++) {
    const a = COMBO_A[k], b = COMBO_B[k];
    if (isDead[a] || isDead[b]) continue;
    const w = weights ? weights[k] : 1;
    if (w <= 0) continue;
    W += w;
    if (!st) {
      const i = (a >> 2) === (b >> 2) ? 0 : (a & 3) === (b & 3) ? 1 : 2;
      buckets[i][1] += w;
    } else {
      const c = st.cat[k];
      if (c < 0) continue;
      const i = c >= 4 ? 0 : c >= 2 ? 1 : c === 1 ? 2 : st.draw[k] >= 1 ? 3 : 4;
      buckets[i][1] += w;
    }
  }
  return buckets.map(([label, w]) => ({ label, share: W ? w / W : 0 }));
}

/* =========================================================================================
 * 7. Equity engine
 * ========================================================================================= */

/**
 * Heads-up: hero's equity against every possible opponent combo, so any range (uniform, the
 * opponent's posterior, or the part of it that continues against a bet) is a weighted average.
 *  - river: exact (one showdown per combo)
 *  - turn: exact (every river card for every combo)
 *  - flop: Monte Carlo, K random turn+river runouts per combo
 *  - pre-flop: Monte Carlo, K random five-card boards per combo
 * Generator: yields regularly so the UI stays responsive; returns the table.
 */
export function* huEquityTable(hero, board, rng = Math.random, opts = {}) {
  const dead = new Uint8Array(52);
  for (const c of hero) dead[c] = 1;
  for (const c of board) dead[c] = 1;
  const deck = [];
  for (let c = 0; c < 52; c++) if (!dead[c]) deck.push(c);
  const live = [];
  for (let k = 0; k < NUM_COMBOS; k++) if (!dead[COMBO_A[k]] && !dead[COMBO_B[k]]) live.push(k);
  const win = new Float32Array(NUM_COMBOS), tie = new Float32Array(NUM_COMBOS), cnt = new Int32Array(NUM_COMBOS);
  const bl = board.length;
  const hb = new Int32Array(7), vb = new Int32Array(7);
  hb[0] = hero[0]; hb[1] = hero[1];
  for (let i = 0; i < bl; i++) { hb[2 + i] = board[i]; vb[2 + i] = board[i]; }
  let method, perCombo = 0, trials = 0;
  let ci = 0;
  if (bl === 5) {
    method = 'exact';
    const h = score(hb, 7);
    for (const k of live) {
      vb[0] = COMBO_A[k]; vb[1] = COMBO_B[k];
      const v = score(vb, 7);
      if (h > v) win[k] = 1; else if (h === v) tie[k] = 1;
      cnt[k] = 1;
    }
    trials = live.length;
    perCombo = 1;
  } else if (bl === 4) {
    method = 'exact';
    const heroAt = new Int32Array(52);
    for (const r of deck) { hb[6] = r; heroAt[r] = score(hb, 7); }
    perCombo = deck.length - 2;
    for (const k of live) {
      const a = COMBO_A[k], b = COMBO_B[k];
      vb[0] = a; vb[1] = b;
      let w = 0, t = 0, n = 0;
      for (const r of deck) {
        if (r === a || r === b) continue;
        vb[6] = r;
        const v = score(vb, 7);
        const h = heroAt[r];
        if (h > v) w++; else if (h === v) t++;
        n++;
      }
      win[k] = w; tie[k] = t; cnt[k] = n;
      trials += n;
      if ((++ci & 63) === 0) yield;
    }
  } else if (bl === 3) {
    method = 'monte-carlo';
    const nd = deck.length;
    const T = [], R = [], HS = [];
    for (let i = 0; i < nd; i++) {
      for (let j = i + 1; j < nd; j++) {
        hb[5] = deck[i]; hb[6] = deck[j];
        T.push(deck[i]); R.push(deck[j]); HS.push(score(hb, 7));
      }
    }
    const nRun = T.length;
    perCombo = opts.perCombo || Math.max(24, Math.ceil((opts.target || 36000) / live.length));
    for (const k of live) {
      const a = COMBO_A[k], b = COMBO_B[k];
      vb[0] = a; vb[1] = b;
      let w = 0, t = 0;
      for (let s = 0; s < perCombo; s++) {
        let idx;
        do { idx = Math.floor(rng() * nRun); } while (T[idx] === a || T[idx] === b || R[idx] === a || R[idx] === b);
        vb[5] = T[idx]; vb[6] = R[idx];
        const v = score(vb, 7);
        const h = HS[idx];
        if (h > v) w++; else if (h === v) t++;
      }
      win[k] = w; tie[k] = t; cnt[k] = perCombo;
      trials += perCombo;
      if ((++ci & 31) === 0) yield;
    }
  } else if (bl === 0) {
    method = 'monte-carlo';
    perCombo = opts.perCombo || Math.max(16, Math.ceil((opts.target || 30000) / live.length));
    const scratch = new Int32Array(48);
    for (const k of live) {
      const a = COMBO_A[k], b = COMBO_B[k];
      vb[0] = a; vb[1] = b;
      let m = 0;
      for (const c of deck) if (c !== a && c !== b) scratch[m++] = c;
      let w = 0, t = 0;
      for (let s = 0; s < perCombo; s++) {
        for (let i = 0; i < 5; i++) {
          const j = i + Math.floor(rng() * (m - i));
          const tmp = scratch[i]; scratch[i] = scratch[j]; scratch[j] = tmp;
          hb[2 + i] = scratch[i]; vb[2 + i] = scratch[i];
        }
        const h = score(hb, 7);
        const v = score(vb, 7);
        if (h > v) w++; else if (h === v) t++;
      }
      win[k] = w; tie[k] = t; cnt[k] = perCombo;
      trials += perCombo;
      if ((++ci & 31) === 0) yield;
    }
  } else {
    throw new Error('Board must have 0, 3, 4 or 5 cards');
  }
  return { win, tie, cnt, live, method, perCombo, trials, boardLen: bl, unseen: deck.length };
}

/** Weighted average of a heads-up equity table. weights = null means a uniform random hand. */
export function aggregateEquity(table, weights) {
  let W = 0, ww = 0, wt = 0, varSum = 0, wins = 0, ties = 0, losses = 0;
  const exact = table.method === 'exact';
  for (const k of table.live) {
    const w = weights ? weights[k] : 1;
    if (!(w > 0)) continue;
    const n = table.cnt[k];
    const pw = table.win[k] / n, pt = table.tie[k] / n;
    W += w; ww += w * pw; wt += w * pt;
    if (table.boardLen === 5) { if (pw === 1) wins += w; else if (pt === 1) ties += w; else losses += w; }
    if (!exact) { const e = pw + pt / 2; varSum += (w * w * Math.max(e * (1 - e), 0.25 / n)) / n; }
  }
  if (W === 0) return { win: 0, tie: 0, lose: 1, E: 0, se: 0, combos: 0 };
  const win = ww / W, tie = wt / W;
  return {
    win, tie, lose: Math.max(0, 1 - win - tie), E: win + tie / 2,
    se: exact ? 0 : Math.sqrt(varSum) / W, combos: W,
    counts: table.boardLen === 5 ? { wins, ties, losses } : null,
  };
}

function buildSampler(weights, dead) {
  const live = [], cum = [];
  let tot = 0;
  for (let k = 0; k < NUM_COMBOS; k++) {
    if (dead[COMBO_A[k]] || dead[COMBO_B[k]]) continue;
    const w = weights ? weights[k] : 1;
    if (!(w > 0)) continue;
    tot += w; live.push(k); cum.push(tot);
  }
  return { live, cum, tot };
}
function sampleCombo(s, rng) {
  const u = rng() * s.tot;
  let lo = 0, hi = s.cum.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (s.cum[mid] < u) lo = mid + 1; else hi = mid; }
  return s.live[lo];
}

/**
 * Multiway Monte Carlo: each trial deals every opponent a hand from their range (null = any
 * two cards) with card removal, completes the board and compares all hands. A split with k
 * other players counts 1/(k+1).
 */
export function* multiwayEquity(hero, board, oppWeights, iterations, rng = Math.random) {
  const dead = new Uint8Array(52);
  for (const c of hero) dead[c] = 1;
  for (const c of board) dead[c] = 1;
  const samplers = oppWeights.map((w) => buildSampler(w, dead));
  const used = new Uint8Array(52);
  const hb = new Int32Array(7), ob = new Int32Array(7);
  hb[0] = hero[0]; hb[1] = hero[1];
  const bl = board.length;
  let win = 0, tieAny = 0, share = 0, done = 0;
  const oppCards = new Int32Array(oppWeights.length * 2);
  for (let it = 0; it < iterations; it++) {
    used.set(dead);
    let ok = true;
    for (let o = 0; o < samplers.length && ok; o++) {
      let tries = 0, k;
      do { k = sampleCombo(samplers[o], rng); tries++; } while ((used[COMBO_A[k]] || used[COMBO_B[k]]) && tries < 200);
      if (used[COMBO_A[k]] || used[COMBO_B[k]]) { ok = false; break; }
      used[COMBO_A[k]] = used[COMBO_B[k]] = 1;
      oppCards[2 * o] = COMBO_A[k]; oppCards[2 * o + 1] = COMBO_B[k];
    }
    if (!ok) continue;
    for (let i = 0; i < bl; i++) hb[2 + i] = board[i];
    for (let i = bl; i < 5; i++) {
      let c;
      do { c = Math.floor(rng() * 52); } while (used[c]);
      used[c] = 1;
      hb[2 + i] = c;
    }
    for (let i = 2; i < 7; i++) ob[i] = hb[i];
    const h = score(hb, 7);
    let best = -1, nBest = 0;
    for (let o = 0; o < samplers.length; o++) {
      ob[0] = oppCards[2 * o]; ob[1] = oppCards[2 * o + 1];
      const v = score(ob, 7);
      if (v > best) { best = v; nBest = 1; } else if (v === best) nBest++;
    }
    if (h > best) win++;
    else if (h === best) { tieAny++; share += 1 / (nBest + 1); }
    done++;
    if ((it & 255) === 255) yield;
  }
  const N = Math.max(1, done);
  const E = (win + share) / N;
  return {
    win: win / N, tie: tieAny / N, lose: Math.max(0, 1 - (win + tieAny) / N), E,
    se: Math.sqrt(Math.max(E * (1 - E), 1e-4) / N), trials: done,
    combos: samplers.map((s) => s.tot), method: 'monte-carlo',
  };
}

/** Run a generator to completion synchronously (tests, small follow-up calculations). */
export function runSync(gen) {
  let r = gen.next();
  while (!r.done) r = gen.next();
  return r.value;
}

/* =========================================================================================
 * 8. Game engine
 * ========================================================================================= */

export const STREETS = ['preflop', 'flop', 'turn', 'river', 'showdown'];
export const STREET_LABEL = { preflop: 'Pre-flop', flop: 'Flop', turn: 'Turn', river: 'River', showdown: 'Showdown' };
const OPP_NAMES = ['Ava', 'Bruno', 'Chen'];
export const DEFAULT_CONFIG = { numPlayers: 2, archetypes: ['tag', 'lp', 'station'], startingStack: 1000, sb: 5, bb: 10 };

export function newGame(config = DEFAULT_CONFIG, rng = Math.random) {
  const cfg = { ...DEFAULT_CONFIG, ...config };
  const players = [];
  for (let i = 0; i < cfg.numPlayers; i++) {
    players.push({
      id: i, name: i === 0 ? 'You' : OPP_NAMES[i - 1], isHero: i === 0,
      arch: i === 0 ? null : cfg.archetypes[i - 1] || 'tag',
      stack: cfg.startingStack, rebuys: 0, hole: [], folded: false, allIn: false,
      streetBet: 0, totalBet: 0, hasActed: false, actedAtBet: 0, lastAction: null,
    });
  }
  return {
    config: cfg, players, button: Math.floor(rng() * cfg.numPlayers), handId: 0, handOver: true,
    board: [], deck: [], street: 'preflop', pot: 0, currentBet: 0, lastFullRaise: cfg.bb, raises: 0,
    lastAggressor: -1, lastAggressorAdded: 0, toAct: -1, sbIdx: -1, bbIdx: -1, log: [], ranges: {},
    rangeLog: {}, result: null, runout: false, revealAll: false, actionSeq: 0,
  };
}

function cloneGame(g) {
  return {
    ...g,
    players: g.players.map((p) => ({ ...p, hole: p.hole.slice() })),
    board: g.board.slice(), deck: g.deck.slice(), log: g.log.slice(), ranges: { ...g.ranges },
    rangeLog: { ...g.rangeLog },
  };
}

export const potTotal = (g) => g.pot + g.players.reduce((s, p) => s + p.streetBet, 0);
const streetIndex = (st) => Math.min(3, STREETS.indexOf(st));
const pushLog = (g, entry) => { g.log.push({ street: g.street, ...entry }); };

export function seatRoles(n, button) {
  const roles = new Array(n).fill('');
  if (n === 2) { roles[button] = 'BTN/SB'; roles[(button + 1) % 2] = 'BB'; return roles; }
  roles[button] = 'BTN';
  roles[(button + 1) % n] = 'SB';
  roles[(button + 2) % n] = 'BB';
  if (n === 4) roles[(button + 3) % n] = 'UTG';
  return roles;
}

function commit(p, amount) {
  const a = Math.min(amount, p.stack);
  p.stack -= a; p.streetBet += a; p.totalBet += a;
  if (p.stack === 0) p.allIn = true;
  return a;
}

export function startHand(game, rng = Math.random, config = null) {
  let g;
  if (config && config.numPlayers !== game.players.length) g = newGame({ ...game.config, ...config }, rng);
  else g = cloneGame(game);
  if (config) g.config = { ...g.config, ...config };
  const n = g.players.length;
  if (g.handId > 0) g.button = (g.button + 1) % n;
  g.handId += 1;
  g.log = [];
  g.street = 'preflop';
  pushLog(g, { kind: 'info', text: `Hand #${g.handId}. ${g.players[g.button].name} ${g.players[g.button].isHero ? 'have' : 'has'} the button.` });
  for (const p of g.players) {
    if (!p.isHero && config && config.archetypes) p.arch = config.archetypes[p.id - 1] || p.arch;
    if (p.stack <= 0) {
      p.stack = g.config.startingStack; p.rebuys += 1;
      pushLog(g, { kind: 'info', text: `${p.name} ${p.isHero ? 'rebuy' : 'rebuys'} for ${g.config.startingStack}.` });
    }
    Object.assign(p, { hole: [], folded: false, allIn: false, streetBet: 0, totalBet: 0, hasActed: false, actedAtBet: 0, lastAction: null });
  }
  g.deck = shuffle(freshDeck(), rng);
  g.board = [];
  g.pot = 0;
  g.result = null;
  g.handOver = false;
  g.runout = false;
  g.revealAll = false;
  g.ranges = {};
  g.rangeLog = {};
  const { sb, bb } = g.config;
  g.sbIdx = n === 2 ? g.button : (g.button + 1) % n;
  g.bbIdx = n === 2 ? (g.button + 1) % n : (g.button + 2) % n;
  const sbAmt = commit(g.players[g.sbIdx], sb);
  pushLog(g, { kind: 'blind', who: g.sbIdx, text: `${g.players[g.sbIdx].name} ${g.players[g.sbIdx].isHero ? 'post' : 'posts'} the small blind ${sbAmt}${g.players[g.sbIdx].allIn ? ' (all-in)' : ''}.` });
  const bbAmt = commit(g.players[g.bbIdx], bb);
  pushLog(g, { kind: 'blind', who: g.bbIdx, text: `${g.players[g.bbIdx].name} ${g.players[g.bbIdx].isHero ? 'post' : 'posts'} the big blind ${bbAmt}${g.players[g.bbIdx].allIn ? ' (all-in)' : ''}.` });
  g.players[g.sbIdx].lastAction = { kind: 'blind', text: `SB ${sbAmt}` };
  g.players[g.bbIdx].lastAction = { kind: 'blind', text: `BB ${bbAmt}` };
  g.currentBet = bb; // a short all-in big blind still sets the price at one full big blind
  g.lastFullRaise = bb;
  g.raises = 0;
  g.lastAggressor = g.bbIdx;
  g.lastAggressorAdded = bbAmt;
  for (let r = 0; r < 2; r++) for (let i = 1; i <= n; i++) g.players[(g.button + i) % n].hole.push(g.deck.pop());
  for (const p of g.players) if (!p.isHero) { g.ranges[p.id] = new Float64Array(NUM_COMBOS).fill(1); g.rangeLog[p.id] = [{ label: 'Dealt', pct: 1 }]; }
  g.actionSeq += 1;
  const first = n === 2 ? g.sbIdx : (g.bbIdx + 1) % n;
  const next = findNextToAct(g, first);
  if (next >= 0) { g.toAct = next; return g; }
  return endStreet(g);
}

function needsToAct(g, i) {
  const p = g.players[i];
  if (p.folded || p.allIn) return false;
  let canAct = 0, maxOther = 0;
  g.players.forEach((q, j) => {
    if (q.folded) return;
    if (!q.allIn) canAct++;
    if (j !== i) maxOther = Math.max(maxOther, q.streetBet);
  });
  if (canAct === 1) return p.streetBet < maxOther;
  return !p.hasActed || p.streetBet < g.currentBet;
}

function findNextToAct(g, from) {
  const n = g.players.length;
  for (let k = 0; k < n; k++) {
    const i = (from + k) % n;
    if (needsToAct(g, i)) return i;
  }
  return -1;
}

/** Everything the player whose turn it is may do. Amounts are "raise to" street totals. */
export function legalActions(g, idx) {
  const p = g.players[idx];
  const toCallRaw = Math.max(0, g.currentBet - p.streetBet);
  const callAmount = Math.min(toCallRaw, p.stack);
  const maxTo = p.streetBet + p.stack;
  const othersCanRespond = g.players.some((q, j) => j !== idx && !q.folded && !q.allIn);
  const reopened = !p.hasActed || g.currentBet - p.actedAtBet >= g.lastFullRaise;
  const isBet = g.currentBet === 0;
  let minTo = isBet ? g.config.bb : g.currentBet + g.lastFullRaise;
  const canRaise = p.stack > 0 && maxTo > g.currentBet && othersCanRespond && reopened;
  if (minTo > maxTo) minTo = maxTo;
  return {
    toCallRaw, callAmount, canFold: toCallRaw > 0, canCheck: toCallRaw === 0, canCall: toCallRaw > 0 && p.stack > 0,
    callIsAllIn: toCallRaw > 0 && p.stack <= toCallRaw, canRaise, isBet, minTo, maxTo,
    raiseLocked: !reopened && maxTo > g.currentBet && othersCanRespond,
  };
}

/** Context the strategy needs for the player at idx. */
export function policyContext(g, idx) {
  const p = g.players[idx];
  const legal = legalActions(g, idx);
  const pot = potTotal(g);
  const toCall = legal.callAmount;
  return {
    street: streetIndex(g.street), facing: legal.toCallRaw > 0, toCall, pot,
    potOdds: toCall > 0 ? toCall / (pot + toCall) : 0, raises: g.raises, canRaise: legal.canRaise,
    nOpp: g.players.filter((q, j) => j !== idx && !q.folded).length, numPlayers: g.players.length,
    stack: p.stack, bb: g.config.bb,
  };
}

const actionKindOf = (type) => (type === 'bet' || type === 'raise' ? 'raise' : type);

export function applyAction(game, idx, action) {
  if (game.handOver || game.toAct !== idx) throw new Error('Not this player’s turn');
  const g = cloneGame(game);
  const p = g.players[idx];
  const legal = legalActions(game, idx);
  const you = p.isHero;
  const name = p.name;
  let type = action.type;
  if (type === 'allin') {
    if (legal.canRaise && legal.maxTo > g.currentBet) type = g.currentBet === 0 ? 'bet' : 'raise';
    else type = 'call';
    action = { type, to: legal.maxTo };
  }
  if (type === 'bet' && g.currentBet > 0) type = 'raise';
  if (type === 'raise' && g.currentBet === 0) type = 'bet';
  switch (type) {
    case 'fold':
      if (!legal.canFold) throw new Error('Nothing to fold to: check instead');
      p.folded = true;
      p.lastAction = { kind: 'fold', text: 'Fold' };
      pushLog(g, { kind: 'action', who: idx, act: 'fold', text: `${name} ${you ? 'fold' : 'folds'}.` });
      break;
    case 'check':
      if (!legal.canCheck) throw new Error('You must call, raise or fold');
      p.actedAtBet = g.currentBet;
      p.lastAction = { kind: 'check', text: 'Check' };
      pushLog(g, { kind: 'action', who: idx, act: 'check', text: `${name} ${you ? 'check' : 'checks'}.` });
      break;
    case 'call': {
      if (!legal.canCall) throw new Error('Nothing to call');
      const amt = commit(p, legal.callAmount);
      p.actedAtBet = g.currentBet;
      p.lastAction = { kind: 'call', text: p.allIn ? `All-in ${amt}` : `Call ${amt}` };
      pushLog(g, { kind: 'action', who: idx, act: 'call', amount: amt, text: `${name} ${you ? 'call' : 'calls'} ${amt}${p.allIn ? ' and ' + (you ? 'are' : 'is') + ' all-in' : ''}.` });
      break;
    }
    case 'bet':
    case 'raise': {
      if (!legal.canRaise) throw new Error('Raising is not allowed here');
      const T = Math.round(action.to);
      if (!(T === legal.maxTo || (T >= legal.minTo && T <= legal.maxTo))) throw new Error(`Raise must be to between ${legal.minTo} and ${legal.maxTo}`);
      const amt = commit(p, T - p.streetBet);
      const inc = T - g.currentBet;
      const full = inc >= g.lastFullRaise;
      if (full) {
        g.lastFullRaise = inc;
        g.players.forEach((q, j) => { if (j !== idx && !q.folded && !q.allIn) q.hasActed = false; });
      }
      g.currentBet = T;
      g.raises += 1;
      g.lastAggressor = idx;
      g.lastAggressorAdded = amt;
      p.actedAtBet = T;
      const verb = type === 'bet' ? (you ? 'bet' : 'bets') : (you ? 'raise to' : 'raises to');
      p.lastAction = { kind: type, text: p.allIn ? `All-in ${T}` : type === 'bet' ? `Bet ${T}` : `Raise ${T}` };
      pushLog(g, {
        kind: 'action', who: idx, act: type, amount: amt, to: T,
        text: `${name} ${verb} ${T}${p.allIn ? ` (all-in${full ? '' : ', not a full raise, so it does not reopen the betting'})` : ''}.`,
      });
      break;
    }
    default:
      throw new Error(`Unknown action ${type}`);
  }
  p.hasActed = true;
  g.actionSeq += 1;
  return progress(g, idx);
}

/** Apply an action and, for an AI player, update hero's model of that player's range first. */
export function applyActionModeled(game, idx, action) {
  const p = game.players[idx];
  let newRange = null;
  const legal = legalActions(game, idx);
  let type = action.type;
  if (type === 'allin') type = legal.canRaise && legal.maxTo > game.currentBet ? 'raise' : 'call';
  if (!p.isHero && type !== 'fold' && game.ranges[idx]) {
    const ctx = policyContext(game, idx);
    newRange = updateRange(game.ranges[idx], p.arch, ctx, game.board, actionKindOf(type));
  }
  const g = applyAction(game, idx, action);
  if (newRange) {
    g.ranges = { ...g.ranges, [idx]: newRange };
    const st = rangeStats(newRange, game.board);
    const kind = actionKindOf(type);
    const what = kind === 'raise' ? (game.currentBet === 0 ? `bet ${Math.round(action.to ?? legal.maxTo)}` : `raise to ${Math.round(action.to ?? legal.maxTo)}`) : kind === 'call' ? `call ${legal.callAmount}` : 'check';
    const label = `${STREET_LABEL[game.street]}: ${what}`;
    g.rangeLog = { ...g.rangeLog, [idx]: [...(game.rangeLog[idx] || []), { label, pct: st.pct }] };
  }
  return g;
}

function progress(g, lastIdx) {
  const inHand = g.players.filter((p) => !p.folded);
  if (inHand.length === 1) return awardUncontested(g, inHand[0].id);
  const next = findNextToAct(g, (lastIdx + 1) % g.players.length);
  if (next >= 0) { g.toAct = next; return g; }
  return endStreet(g);
}

function refundUncalled(g) {
  let maxI = -1, max = 0, second = 0;
  g.players.forEach((p, i) => {
    if (p.streetBet > max) { second = max; max = p.streetBet; maxI = i; }
    else if (p.streetBet > second) second = p.streetBet;
  });
  if (maxI >= 0 && max > second) {
    const p = g.players[maxI];
    const refund = max - second;
    p.streetBet -= refund; p.totalBet -= refund; p.stack += refund;
    if (p.stack > 0) p.allIn = false;
    pushLog(g, { kind: 'info', who: maxI, text: `Uncalled ${refund} returned to ${p.name}.` });
  }
}

function collectBets(g) {
  for (const p of g.players) {
    g.pot += p.streetBet;
    p.streetBet = 0; p.hasActed = false; p.actedAtBet = 0;
  }
  g.currentBet = 0; g.lastFullRaise = g.config.bb; g.raises = 0; g.lastAggressor = -1; g.lastAggressorAdded = 0;
}

function dealStreet(g) {
  const nextStreet = STREETS[STREETS.indexOf(g.street) + 1];
  const k = nextStreet === 'flop' ? 3 : 1;
  const cards = [];
  for (let i = 0; i < k; i++) cards.push(g.deck.pop());
  g.board.push(...cards);
  g.street = nextStreet;
  for (const p of g.players) if (!p.folded && !p.allIn) p.lastAction = null;
  pushLog(g, { kind: 'deal', cards, pot: g.pot, text: `${STREET_LABEL[nextStreet]}: ${cards.map(cardText).join(' ')} (pot ${g.pot}).` });
}

function endStreet(g) {
  refundUncalled(g);
  collectBets(g);
  g.toAct = -1;
  if (g.street === 'river') return showdown(g);
  const inHand = g.players.filter((p) => !p.folded);
  const canAct = inHand.filter((p) => !p.allIn);
  if (canAct.length < 2) {
    g.runout = true;
    g.revealAll = true;
    pushLog(g, { kind: 'info', text: 'No more betting is possible: the remaining cards are dealt face up.' });
    return g;
  }
  dealStreet(g);
  g.actionSeq += 1;
  const next = findNextToAct(g, (g.button + 1) % g.players.length);
  if (next < 0) return endStreet(g);
  g.toAct = next;
  return g;
}

/** Deal the next street of an all-in run-out (or go to showdown after the river). */
export function runoutStep(game) {
  const g = cloneGame(game);
  if (g.street === 'river') return showdown(g);
  dealStreet(g);
  g.actionSeq += 1;
  return g;
}

function awardUncontested(g, winner) {
  refundUncalled(g);
  collectBets(g);
  const w = g.players[winner];
  w.stack += g.pot;
  g.result = { type: 'fold', pots: [{ amount: g.pot, winners: [winner], eligible: [winner] }], winners: [winner], hands: {} };
  pushLog(g, { kind: 'win', who: winner, text: `${w.name} ${w.isHero ? 'win' : 'wins'} ${g.pot} (everyone else folded).` });
  g.pot = 0;
  g.handOver = true; g.toAct = -1; g.runout = false;
  return g;
}

/** Side pots from total contributions. Folded players' chips are in the pots but they are not eligible. */
export function buildPots(players) {
  const remaining = players.map((p) => p.totalBet);
  const pots = [];
  for (let guard = 0; guard < 16; guard++) {
    const live = players.filter((p, i) => !p.folded && remaining[i] > 0).map((p) => p.id);
    if (!live.length) {
      const left = remaining.reduce((a, b) => a + b, 0);
      if (left > 0) {
        if (pots.length) pots[pots.length - 1].amount += left;
        else pots.push({ amount: left, eligible: players.filter((p) => !p.folded).map((p) => p.id) });
      }
      break;
    }
    const level = Math.min(...live.map((i) => remaining[i]));
    let amount = 0;
    for (let i = 0; i < remaining.length; i++) {
      const take = Math.min(remaining[i], level);
      amount += take; remaining[i] -= take;
    }
    const last = pots[pots.length - 1];
    if (last && last.eligible.length === live.length && last.eligible.every((e, j) => e === live[j])) last.amount += amount;
    else pots.push({ amount, eligible: live });
  }
  return pots;
}

function showdown(g) {
  g.street = 'showdown';
  g.toAct = -1; g.runout = false; g.revealAll = true;
  const n = g.players.length;
  const hands = {};
  for (const p of g.players) if (!p.folded) hands[p.id] = bestFive([...p.hole, ...g.board], 2);
  const pots = buildPots(g.players);
  const order = Array.from({ length: n }, (_, k) => (g.button + 1 + k) % n);
  const resultPots = [];
  const winnersAll = new Set();
  pots.forEach((pot, pi) => {
    const best = Math.max(...pot.eligible.map((i) => hands[i].score));
    const winners = order.filter((i) => pot.eligible.includes(i) && hands[i].score === best);
    const share = Math.floor(pot.amount / winners.length);
    let odd = pot.amount - share * winners.length;
    for (const w of winners) {
      const extra = odd > 0 ? 1 : 0;
      odd -= extra;
      g.players[w].stack += share + extra;
      winnersAll.add(w);
    }
    resultPots.push({ ...pot, winners, score: best, desc: describeScore(best), share });
    const potName = pots.length > 1 ? (pi === 0 ? 'the main pot' : `side pot ${pi}`) : 'the pot';
    const names = winners.map((w) => g.players[w].name).join(' and ');
    pushLog(g, {
      kind: 'win', who: winners[0],
      text: winners.length > 1
        ? `${names} split ${potName} of ${pot.amount} with ${describeScore(best)}.`
        : `${names} ${g.players[winners[0]].isHero ? 'win' : 'wins'} ${potName} of ${pot.amount} with ${describeScore(best)}.`,
    });
  });
  g.pot = 0;
  g.result = { type: 'showdown', pots: resultPots, winners: [...winnersAll], hands };
  g.handOver = true;
  return g;
}

/* ---------- AI decisions ---------- */

export function aiDecide(g, idx, rng = Math.random) {
  const p = g.players[idx];
  const ctx = policyContext(g, idx);
  const k = COMBO_ID[p.hole[0] * 52 + p.hole[1]];
  const probs = actionProbs(p.arch, ctx, handInfoForCombo(k, g.board));
  const legal = legalActions(g, idx);
  const u = rng();
  let type;
  if (u < probs.fold) type = 'fold';
  else if (u < probs.fold + probs.check) type = 'check';
  else if (u < probs.fold + probs.check + probs.call) type = 'call';
  else type = 'raise';
  if (type === 'fold' && legal.canCheck) type = 'check';
  if (type === 'raise' && !legal.canRaise) type = legal.canCheck ? 'check' : 'call';
  if (type !== 'raise') return { type };
  return { type: legal.isBet ? 'bet' : 'raise', to: aiSize(g, idx, legal, rng) };
}

function aiSize(g, idx, legal, rng) {
  const p = g.players[idx];
  const A = ARCHETYPES[p.arch] || ARCHETYPES.tag;
  const bb = g.config.bb;
  const pot = potTotal(g);
  let T;
  if (g.street === 'preflop') {
    if (g.raises === 0) {
      const limpers = g.players.filter((q, j) => j !== idx && !q.folded && q.streetBet >= bb && j !== g.bbIdx).length;
      T = (g.players.length === 2 ? 2.5 : 3) * bb + limpers * bb;
    } else if (g.raises === 1) T = g.currentBet * (rng() < 0.5 ? 3 : 3.5);
    else T = g.currentBet * 2.3;
  } else if (legal.isBet) {
    T = A.sizes[Math.floor(rng() * A.sizes.length)] * pot;
  } else {
    const toCall = legal.callAmount;
    T = g.currentBet + (0.75 + 0.25 * rng()) * (pot + toCall);
  }
  T = Math.round(T);
  if (T > 0.6 * legal.maxTo) T = legal.maxTo;
  return clamp(T, legal.minTo, legal.maxTo);
}

/* =========================================================================================
 * 9. Decision analysis — pot odds, MDF, EV of each action, recommendation
 * ========================================================================================= */

/** Bet/raise sizes offered as quick buttons and analysed in the lab. */
export function sizingOptions(g, idx) {
  const legal = legalActions(g, idx);
  if (!legal.canRaise) return [];
  const p = g.players[idx];
  const P = potTotal(g);
  const C = legal.callAmount;
  const bb = g.config.bb;
  const out = [];
  const addTo = (key, label, T) => {
    T = Math.round(T);
    if (T >= legal.maxTo) T = legal.maxTo;
    if (T < legal.minTo) return;
    if (out.some((o) => o.to === T)) return;
    out.push({ key, label, to: T, allIn: T === legal.maxTo });
  };
  if (g.street === 'preflop' && g.raises === 0) {
    addTo('2.5x', '2.5 BB', 2.5 * bb);
    addTo('3x', '3 BB', 3 * bb);
    addTo('4x', '4 BB', 4 * bb);
  } else if (g.street === 'preflop') {
    addTo('3xr', '3×', 3 * g.currentBet);
  }
  const fracs = [[1 / 3, '1/3 pot'], [0.5, '1/2 pot'], [0.75, '3/4 pot'], [1, 'Pot']];
  for (const [f, label] of fracs) {
    const T = legal.isBet ? f * P : g.currentBet + f * (P + C);
    addTo(`f${f}`, label, T);
  }
  if (!out.length || out[0].to > legal.minTo) addTo('min', legal.isBet ? 'Min bet' : 'Min raise', legal.minTo);
  addTo('allin', 'All-in', legal.maxTo);
  out.sort((a, b) => a.to - b.to);
  return out.map((o) => ({ ...o, add: o.to - p.streetBet }));
}

/** A frozen copy of what hero knows at a decision point. */
export function buildSnapshot(g, heroIdx = 0) {
  const hero = g.players[heroIdx];
  const legal = legalActions(g, heroIdx);
  const P = potTotal(g);
  const C = legal.callAmount;
  const facingVoluntary = legal.toCallRaw > 0 && (g.street !== 'preflop' || g.raises > 0);
  let B = 0;
  if (legal.toCallRaw > 0) B = g.lastAggressorAdded;
  const P0 = P - B;
  // The pot hero can actually win: from each player no more than hero's own total commitment.
  const heroCap = hero.totalBet + C;
  const Peff = g.players.reduce((s, q, i) => s + (i === heroIdx ? q.totalBet : Math.min(q.totalBet, heroCap)), 0);
  const opps = g.players
    .filter((q, i) => i !== heroIdx && !q.folded)
    .map((q) => ({ idx: q.id, name: q.name, arch: q.arch, weights: g.ranges[q.id], log: g.rangeLog[q.id] || [], stack: q.stack, streetBet: q.streetBet, totalBet: q.totalBet, allIn: q.allIn }));
  const n = g.players.length;
  const order = Array.from({ length: n }, (_, k) => (g.button + 1 + k) % n).filter((i) => !g.players[i].folded && (!g.players[i].allIn || i === heroIdx));
  const ip = order[order.length - 1] === heroIdx;
  const roles = seatRoles(n, g.button);
  const effStack = Math.min(hero.stack, Math.max(0, ...opps.map((o) => o.stack)));
  return {
    key: `${g.handId}:${g.actionSeq}`, handId: g.handId, street: g.street, streetIdx: streetIndex(g.street),
    hero: hero.hole.slice(), heroIdx, board: g.board.slice(), bb: g.config.bb, sb: g.config.sb,
    P, P0, B, C, Peff, uncalled: P - Peff, toCallRaw: legal.toCallRaw, facingVoluntary,
    heroStack: hero.stack, heroStreetBet: hero.streetBet, heroTotal: hero.totalBet,
    currentBet: g.currentBet, raises: g.raises, legal, sizes: sizingOptions(g, heroIdx), opps,
    numPlayers: n, ip, role: roles[heroIdx], spr: P > 0 ? effStack / P : 0, effStack,
  };
}

function villainFacingCtx(snap, opp, T) {
  const toCallRaw = Math.max(0, T - opp.streetBet);
  const toCall = Math.min(toCallRaw, opp.stack);
  const pot = snap.P + (T - snap.heroStreetBet);
  const heroLeft = snap.heroStack - (T - snap.heroStreetBet);
  return {
    street: snap.streetIdx, facing: true, toCall, pot, potOdds: toCall / (pot + toCall), raises: snap.raises + 1,
    canRaise: opp.stack > toCallRaw && heroLeft > 0, nOpp: snap.opps.length, numPlayers: snap.numPlayers, stack: opp.stack, bb: snap.bb,
  };
}

/** Chips hero adds (heroEff) and the opponent adds (V) if the opponent calls a raise to T. */
function calledAmounts(snap, opp, T) {
  const V = Math.min(Math.max(0, T - opp.streetBet), opp.stack);
  const heroTotalStreet = Math.min(T, opp.streetBet + V);
  const heroEff = Math.max(0, heroTotalStreet - snap.heroStreetBet);
  return { V, heroEff, potIfCalled: snap.P + heroEff + V };
}

/** EV of betting / raising to T, heads-up, using the per-combo equity table. */
export function betEVHeadsUp(snap, table, T, fOverride = null) {
  const opp = snap.opps[0];
  const ctx = villainFacingCtx(snap, opp, T);
  const fold = actionProbTable(opp.arch, ctx, snap.board, 'fold');
  const w = opp.weights;
  let wf = 0, wc = 0;
  const cont = new Float64Array(NUM_COMBOS);
  for (const k of table.live) {
    const wk = w ? w[k] : 1;
    wf += wk * fold[k];
    cont[k] = wk * (1 - fold[k]);
    wc += cont[k];
  }
  const fModel = wf + wc > 0 ? wf / (wf + wc) : 0;
  const called = aggregateEquity(table, cont);
  const { V, heroEff, potIfCalled } = calledAmounts(snap, opp, T);
  const f = fOverride == null ? fModel : fOverride;
  const ev = f * snap.P + (1 - f) * (called.E * potIfCalled - heroEff);
  return { to: T, B_hero: T - snap.heroStreetBet, f, fModel, E_called: called.E, V, heroEff, potIfCalled, ev, P: snap.P, C: snap.C };
}

/** Multiway version: f = probability that every opponent folds (treated as independent); when
 *  anyone continues we use equity against all continuing ranges and a single caller. */
export function* betEVMultiway(snap, T, rng, iterations = 2500) {
  let fAll = 1;
  const contWeights = snap.opps.map((opp) => {
    const ctx = villainFacingCtx(snap, opp, T);
    const fold = actionProbTable(opp.arch, ctx, snap.board, 'fold');
    const out = new Float64Array(NUM_COMBOS);
    let wf = 0, wt = 0;
    const isDead = new Uint8Array(52);
    for (const c of [...snap.hero, ...snap.board]) isDead[c] = 1;
    for (let k = 0; k < NUM_COMBOS; k++) {
      if (isDead[COMBO_A[k]] || isDead[COMBO_B[k]]) continue;
      const wk = opp.weights ? opp.weights[k] : 1;
      wf += wk * fold[k]; wt += wk;
      out[k] = wk * (1 - fold[k]);
    }
    fAll *= wt > 0 ? wf / wt : 0;
    return out;
  });
  const eq = yield* multiwayEquity(snap.hero, snap.board, contWeights, iterations, rng);
  const caller = snap.opps.reduce((a, b) => (b.stack + b.streetBet > a.stack + a.streetBet ? b : a));
  const { V, heroEff, potIfCalled } = calledAmounts(snap, caller, T);
  const f = fAll;
  const ev = f * snap.P + (1 - f) * (eq.E * potIfCalled - heroEff);
  return { to: T, B_hero: T - snap.heroStreetBet, f, fModel: f, E_called: eq.E, V, heroEff, potIfCalled, ev, P: snap.P, C: snap.C, se: eq.se };
}

export function gradeLabel(lossBB) {
  if (lossBB <= 0.25) return { key: 'best', label: 'Best move', tone: 'pos' };
  if (lossBB <= 1.5) return { key: 'small', label: 'Slightly worse', tone: 'warn' };
  if (lossBB <= 5) return { key: 'mistake', label: 'Mistake', tone: 'neg' };
  return { key: 'blunder', label: 'Big mistake', tone: 'neg' };
}

const pct = (x, d = 1) => `${(x * 100).toFixed(d)}%`;
const chips = (x) => (Math.abs(x - Math.round(x)) < 1e-9 ? String(Math.round(x)) : x.toFixed(1));

/**
 * Full analysis of hero's decision. Generator (yields while computing equity).
 * Returns equities, pot odds, MDF, the EV of every legal action and the recommendation.
 */
export function* analyzeDecision(snap, rng = Math.random) {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const { hero, board } = snap;
  const hand = board.length >= 3 ? bestFive([...hero, ...board], 2) : null;
  const pre = board.length === 0 ? (() => {
    const cls = classOfCards(hero[0], hero[1]);
    return { cls, name: CLASS_NAMES[cls], top: CLASS_TOP[cls], eqRandom: PREFLOP_EQ[cls] };
  })() : null;
  const draws = board.length === 3 || board.length === 4 ? analyzeDraws(hero, board) : null;
  const texture = boardTexture(board);
  const multi = snap.opps.length > 1;
  let table = null, raw, range;
  if (!multi) {
    table = yield* huEquityTable(hero, board, rng);
    raw = aggregateEquity(table, null);
    range = aggregateEquity(table, snap.opps[0].weights);
  } else {
    const iters = 6000;
    raw = yield* multiwayEquity(hero, board, snap.opps.map(() => null), iters, rng);
    range = yield* multiwayEquity(hero, board, snap.opps.map((o) => o.weights), iters, rng);
  }
  const dead = [...hero, ...board];
  const oppRanges = snap.opps.map((o) => ({ ...o, stats: rangeStats(o.weights, dead) }));
  const E = range.E;
  const { P, C, Peff, P0, B } = snap;
  const potOdds = C > 0 ? C / (Peff + C) : 0;
  const mdf = snap.facingVoluntary && B > 0 ? P0 / (P0 + B) : null;

  const actions = [];
  if (snap.legal.canFold) actions.push({ key: 'fold', type: 'fold', label: 'Fold', ev: 0 });
  if (snap.legal.canCheck) actions.push({ key: 'check', type: 'check', label: 'Check', ev: E * P });
  if (snap.legal.canCall) {
    actions.push({ key: 'call', type: 'call', label: snap.legal.callIsAllIn ? `Call ${C} (all-in)` : `Call ${C}`, amount: C, ev: E * (Peff + C) - C });
  }
  for (const s of snap.sizes) {
    const verb = snap.legal.isBet ? 'Bet' : 'Raise to';
    const m = multi ? yield* betEVMultiway(snap, s.to, rng) : betEVHeadsUp(snap, table, s.to);
    actions.push({
      key: `r${s.to}`, type: snap.legal.isBet ? 'bet' : 'raise', to: s.to, sizeLabel: s.label,
      label: `${verb} ${s.to}${s.allIn ? ' (all-in)' : ''}`, ev: m.ev, model: m,
    });
  }
  const ranked = actions.slice().sort((a, b) => b.ev - a.ev);
  const best = ranked[0];
  const explanation = explainDecision({ snap, E, raw, range, potOdds, mdf, best, ranked, draws, texture, hand, pre, multi });
  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    key: snap.key, snap, hand, pre, draws, texture, table, raw, range, oppRanges, multi,
    pot: { P, P0, B, C, Peff, uncalled: P - Peff, potOdds, ratio: C > 0 ? Peff / C : null, mdf, alpha: mdf != null ? 1 - mdf : null },
    actions, ranked, best, explanation, ms: t1 - t0,
    method: multi ? 'monte-carlo' : table.method,
  };
}

/** EV of the exact action hero chose (bet sizes not in the list are computed on demand). */
export function evOfChoice(an, choice, rng = Math.random) {
  const { snap } = an;
  if (choice.type === 'fold') return 0;
  if (choice.type === 'check') return an.actions.find((a) => a.type === 'check')?.ev ?? 0;
  if (choice.type === 'call') return an.actions.find((a) => a.type === 'call')?.ev ?? 0;
  const T = choice.to;
  const hit = an.actions.find((a) => a.to === T);
  if (hit) return hit.ev;
  if (!an.multi) return betEVHeadsUp(snap, an.table, T).ev;
  return runSync(betEVMultiway(snap, T, rng)).ev;
}

function explainDecision({ snap, E, raw, range, potOdds, mdf, best, ranked, draws, texture, hand, pre, multi }) {
  const lines = [];
  const bbv = snap.bb;
  const second = ranked[1];
  const margin = second ? best.ev - second.ev : 0;
  const evText = `${best.ev >= 0 ? '+' : '\u2212'}${Math.abs(best.ev).toFixed(1)} chips, ${(best.ev / bbv).toFixed(2)} BB`;
  if (!second) lines.push(`${best.label} is the only option (${evText}).`);
  else if (margin < 0.05 * bbv) lines.push(`${best.label} has the highest expected value (${evText}), practically tied with ${second.label.toLowerCase()} (within ${margin.toFixed(2)} chips): either is fine.`);
  else lines.push(`${best.label} has the highest expected value (${evText}), ${margin.toFixed(1)} chips (${(margin / bbv).toFixed(2)} BB) more than ${second.label.toLowerCase()}.`);
  const oppWord = multi ? 'the opponents’ ranges' : `${snap.opps[0].name}’s range`;
  if (snap.C > 0) {
    const cmp = E > potOdds ? 'above' : 'below';
    lines.push(`Your equity against ${oppWord} is ${pct(E)}, ${cmp} the ${pct(potOdds)} the price demands (C / (P + C) = ${snap.C} / ${chips(snap.Peff + snap.C)}), so a call is ${E > potOdds ? '+EV' : '−EV'} at showdown.`);
    if (Math.abs(raw.E - E) > 0.03) {
      lines.push(`Against a random hand you would have ${pct(raw.E)}; the range the opponent has shown is ${raw.E > E ? 'stronger' : 'weaker'} than random, which is why the range-adjusted figure drives the decision.`);
    }
  } else {
    lines.push(`Nothing to call. Checking keeps your ${pct(E)} share of the ${chips(snap.P)}-chip pot (EV = E × P = ${chips(E * snap.P)}).`);
  }
  if (best.model) {
    const m = best.model;
    lines.push(`At ${best.to} the model expects folds ${pct(m.f)} of the time (you win P = ${chips(m.P)} at once). When called, your equity against the continuing range is ${pct(m.E_called)} in a ${chips(m.potIfCalled)}-chip pot.`);
    if (m.E_called < E - 0.05) lines.push(`Note the trade-off: getting called drops your equity from ${pct(E)} to ${pct(m.E_called)}, because the hands that continue are the stronger part of the range.`);
  } else if (best.type === 'check' || best.type === 'call') {
    const bets = ranked.filter((a) => a.model);
    if (bets.length) {
      const b = bets[0];
      lines.push(`Betting or raising is worse here: at ${b.to} the model folds out only ${pct(b.model.f)} and you have ${pct(b.model.E_called)} when called, so it gains less than ${best.type === 'check' ? 'checking' : 'calling'}.`);
    }
  } else if (best.type === 'fold') {
    lines.push(`Folding costs nothing more. Every other option loses chips on average with ${pct(E)} equity at this price.`);
  }
  if (mdf != null) {
    lines.push(`Minimum defence frequency: you need to continue with ${pct(mdf)} of your hands (P0 / (P0 + B) = ${chips(snap.P0)} / ${chips(snap.P0 + snap.B)}) or the opponent profits by bluffing with any two cards.`);
  }
  if (draws && draws.outs.length) {
    lines.push(`You have ${draws.outs.length} clean out${draws.outs.length === 1 ? '' : 's'} (${draws.draws.map((d) => d.name.toLowerCase()).join(', ')}): ${pct(draws.pNext)} to hit on the next card${draws.cardsToCome === 2 ? `, ${pct(draws.pByRiver)} by the river` : ''}.`);
  }
  if (hand) lines.push(`Your hand right now: ${hand.desc}${hand.holeUsed === 0 ? ' (the board plays: your hole cards do not improve it)' : ''}.`);
  if (pre) lines.push(`${pre.name} is in the top ${pct(pre.top, 0)} of starting hands (${pct(pre.eqRandom)} against a random hand).`);
  if (texture) lines.push(`Board texture: ${texture.label.toLowerCase()}, ${texture.suitWord}; ${texture.notes.join('; ')}.`);
  if (snap.street !== 'river') {
    lines.push(snap.ip
      ? 'You are in position: you act last on later streets, see the opponent’s action first and realise more of your equity than these showdown numbers credit.'
      : 'You are out of position: you act first on later streets, so you will realise less equity than these showdown numbers assume. Prefer the simpler, lower-variance line when EVs are close.');
  }
  if (snap.spr > 0 && snap.street !== 'river') lines.push(`Stack-to-pot ratio ${snap.spr.toFixed(1)}: ${snap.spr < 2 ? 'low, so top-pair-plus hands are happy to get all the chips in' : snap.spr < 6 ? 'medium, so one-pair hands should be cautious about stacking off' : 'deep, so implied odds for draws and sets are large'}.`);
  lines.push('Model: EV counts only the chips from this decision to showdown (no later bets), and treats any opponent raise as a call.');
  return lines;
}

/* ---------- Hand-recognition drill ---------- */

const DRILL_TARGETS = ['straight', 'wheel', 'broadway', 'flush', 'flushOverStraight', 'fullHouse', 'twoTrips', 'threePair', 'boardPlays', 'quads', 'straightFlush', 'counterfeit'];

function rankCounts(cards) {
  const rc = new Array(13).fill(0);
  for (const c of cards) rc[c >> 2]++;
  return rc;
}

function drillMatches(target, hole, board, bf) {
  const cards = [...hole, ...board];
  const cat = bf.category;
  const top = field(bf.score, 0);
  const rc = rankCounts(cards);
  switch (target) {
    case 'straight': return cat === 4;
    case 'wheel': return (cat === 4 || cat === 8) && top === 3;
    case 'broadway': return cat === 4 && top === 12;
    case 'flush': return cat === 5;
    case 'flushOverStraight': return cat === 5 && STRAIGHT_HIGH[rankMaskOf(cards)] >= 0;
    case 'fullHouse': return cat === 6;
    case 'twoTrips': return rc.filter((k) => k === 3).length === 2;
    case 'threePair': return cat === 2 && rc.filter((k) => k === 2).length === 3;
    case 'boardPlays': return bf.holeUsed === 0;
    case 'quads': return cat === 7;
    case 'straightFlush': return cat === 8;
    case 'counterfeit': {
      const brc = rankCounts(board);
      const boardPairs = brc.map((k, r) => (k === 2 ? r : -1)).filter((r) => r >= 0);
      return boardPairs.length === 2 && hole[0] >> 2 === hole[1] >> 2 && hole[0] >> 2 < Math.min(...boardPairs) && brc[hole[0] >> 2] === 0;
    }
    default: return true;
  }
}

/** Deal 2 hole cards + a 5-card board. "tricky" mode steers towards hands people misread. */
export function dealDrill(rng = Math.random, mode = 'natural') {
  const deal = () => {
    const d = shuffle(freshDeck(), rng);
    return { hole: d.slice(0, 2), board: d.slice(2, 7) };
  };
  if (mode === 'tricky' && rng() > 0.15) {
    const target = DRILL_TARGETS[Math.floor(rng() * DRILL_TARGETS.length)];
    for (let i = 0; i < 300000; i++) {
      const x = deal();
      const bf = bestFive([...x.hole, ...x.board], 2);
      if (drillMatches(target, x.hole, x.board, bf)) return { ...x, best: bf, target };
    }
  }
  const x = deal();
  return { ...x, best: bestFive([...x.hole, ...x.board], 2), target: null };
}

export function choiceLabel(c, legal) {
  if (c.type === 'fold') return 'Fold';
  if (c.type === 'check') return 'Check';
  if (c.type === 'call') return `Call ${legal.callAmount}${legal.callIsAllIn ? ' (all-in)' : ''}`;
  return `${legal.isBet ? 'Bet' : 'Raise to'} ${c.to}${c.to === legal.maxTo ? ' (all-in)' : ''}`;
}

/* =========================================================================================
 * 9b. Plain-language analysis: comparing hands, starting-hand tiers, the mental-maths check
 * ========================================================================================= */

const ORDINAL = ['first', 'second', 'third', 'fourth', 'fifth'];
const KICKER_ORD = ['', 'top', 'second', 'third'];

/** Which of two exact hands wins and why, in plain English. winner: 1 = first, -1 = second, 0 = split. */
export function compareHands(sa, sb) {
  if (sa === sb) {
    return { winner: 0, decider: 'tie', reason: `Both make the same five-card hand (${describeScore(sa)}). Suits never break ties, so the pot is split.` };
  }
  const winner = sa > sb ? 1 : -1;
  const hi = Math.max(sa, sb), lo = Math.min(sa, sb);
  const ch = hi >> 20, cl = lo >> 20;
  if (ch !== cl) {
    return { winner, decider: 'category', reason: `${CATEGORY_NAMES[ch]} beats ${CATEGORY_NAMES[cl]}. The type of hand is compared first; once it differs, nothing else matters.` };
  }
  let i = 0;
  while (i < 4 && field(hi, i) === field(lo, i)) i++;
  const a = field(hi, i), b = field(lo, i);
  const N = (r) => RANK_NAMES[r], Pl = (r) => RANK_PLURALS[r];
  const t0 = field(hi, 0), t1 = field(hi, 1);
  let reason;
  switch (ch) {
    case 0: reason = i === 0 ? `Neither has a pair, so the highest card decides: ${N(a)} beats ${N(b)}.`
      : `Neither has a pair and the top ${i === 1 ? 'card is' : `${i} cards are`} the same, so the ${ORDINAL[i]} card decides: ${N(a)} beats ${N(b)}.`; break;
    case 1: reason = i === 0 ? `Both have one pair; the higher pair wins: ${Pl(a)} beat ${Pl(b)}.`
      : `Both have a pair of ${Pl(t0)}, so the kickers decide, highest first: the ${KICKER_ORD[i]} kicker is ${N(a)} against ${N(b)}.`; break;
    case 2: reason = i === 0 ? `Both have two pair; the higher top pair wins: ${Pl(a)} beat ${Pl(b)}.`
      : i === 1 ? `Both have two pair with ${Pl(t0)} on top, so the second pair decides: ${Pl(a)} beat ${Pl(b)}.`
        : `Both have ${Pl(t0)} and ${Pl(t1)}, so the fifth card (the kicker) decides: ${N(a)} beats ${N(b)}.`; break;
    case 3: reason = i === 0 ? `Both have three of a kind; the higher one wins: three ${Pl(a)} beat three ${Pl(b)}.`
      : `Both have three ${Pl(t0)}, so the kickers decide: the ${KICKER_ORD[i]} kicker is ${N(a)} against ${N(b)}.`; break;
    case 4: reason = `Both have a straight; the higher top card wins: ${N(a)}-high beats ${N(b)}-high${b === 3 ? ' (A-2-3-4-5, the wheel, is the lowest straight)' : ''}.`; break;
    case 5: reason = i === 0 ? `Both have a flush; compare the highest card first: ${N(a)}-high beats ${N(b)}-high.`
      : `Both have a flush with the same top ${i === 1 ? 'card' : `${i} cards`}, so the ${ORDINAL[i]} card decides: ${N(a)} beats ${N(b)}.`; break;
    case 6: reason = i === 0 ? `Both have a full house; the three of a kind is compared first: ${Pl(a)} full beats ${Pl(b)} full.`
      : `Both have ${Pl(t0)} full, so the pair decides: ${Pl(a)} beat ${Pl(b)}.`; break;
    case 7: reason = i === 0 ? `Four ${Pl(a)} beat four ${Pl(b)}.` : `Same four of a kind, so the fifth card decides: ${N(a)} beats ${N(b)}.`; break;
    default: reason = `Both have a straight flush; the higher top card wins: ${N(a)}-high beats ${N(b)}-high.`;
  }
  return { winner, decider: i, reason };
}

/** Starting-hand tiers by the pre-flop ordering (share of all 1,326 hands at or above the class). */
export const TIERS = [
  { key: 'premium', label: 'Premium', max: 0.05, note: 'Raise from any seat, and re-raise when someone else raises.' },
  { key: 'strong', label: 'Strong', max: 0.15, note: 'Raise from any seat; usually call or re-raise a single raise.' },
  { key: 'playable', label: 'Playable', max: 0.35, note: 'Raise when nobody has raised yet, especially heads-up or late in the order; often fold to a big re-raise.' },
  { key: 'marginal', label: 'Marginal', max: 0.6, note: 'Worth playing heads-up or from the button when it is cheap; fold it to raises.' },
  { key: 'weak', label: 'Weak', max: 1, note: 'Usually fold, unless you can see the flop for free in the big blind.' },
];
/**
 * Tier of a starting hand. The thresholds describe a full table; with fewer players more hands
 * are worth playing, so the percentile is scaled by the same factor the opponents' strategy uses.
 */
export function startingHandTier(cls, numPlayers = 0) {
  const top = CLASS_TOP[cls] / (TABLE_WIDEN[numPlayers] || 1);
  return TIERS.find((t) => top <= t.max + 1e-9) || TIERS[TIERS.length - 1];
}

/** Where a starting hand ranks, said from the nearer end: "top 4%" or "among the weakest 2%". */
export function handRankText(cls) {
  if (CLASS_TOP[cls] <= 0.5) return `in the top ${Math.max(1, Math.round(CLASS_TOP[cls] * 100))}% of starting hands`;
  return `among the weakest ${Math.max(1, Math.round((1 - CLASS_PCT[cls]) * 100))}% of starting hands`;
}

/** "A-K suited", "7-5 offsuit", "pair of Queens". */
export function friendlyClass(cls) {
  const name = CLASS_NAMES[cls];
  const r = (ch) => rankLabel(RANK_CHARS.indexOf(ch));
  if (name.length === 2) return `pair of ${RANK_PLURALS[RANK_CHARS.indexOf(name[0])]}`;
  return `${r(name[0])}-${r(name[1])} ${name[2] === 's' ? 'suited' : 'offsuit'}`;
}

const fracWord = (f) => {
  const known = [[0.25, 'quarter-pot'], [1 / 3, 'third-pot'], [0.5, 'half-pot'], [2 / 3, 'two-thirds-pot'], [0.75, 'three-quarter-pot'], [1, 'pot-sized'], [1.5, '1.5× pot'], [2, '2× pot']];
  const hit = known.find(([v]) => Math.abs(v - f) < 0.04);
  return hit ? hit[1] : `${Math.round(f * 100)}%-of-pot`;
};

/**
 * The numbers a player can work out in their head at this decision, next to the exact values:
 * the price (pot odds) and its bet-size shortcut, outs with the Rule of 2 and 4, equity, the
 * comparison, and for bets the fold equity and the bluff break-even.
 */
export function mentalMath(an) {
  const s = an.snap;
  const res = { street: s.street, facing: s.C > 0 };
  if (s.C > 0) {
    const potAfter = s.Peff + s.C;
    const needed = s.C / potAfter;
    let betFrac = null, shortcut = null;
    if (s.facingVoluntary && s.B > 0 && s.P0 > 0 && s.C === s.B) {
      betFrac = s.B / s.P0;
      shortcut = betFrac / (1 + 2 * betFrac);
    }
    res.price = { C: s.C, pot: s.Peff, potAfter, needed, ratio: s.Peff / s.C, betFrac, betWord: betFrac != null ? fracWord(betFrac) : null, shortcut };
  }
  const d = an.draws;
  if (d && d.outs.length) {
    const N = d.outs.length;
    res.outs = {
      N, draws: d.draws.map((x) => ({ name: x.name, n: x.outs.length })), overlap: d.overlap, unseen: d.unseen, cardsToCome: d.cardsToCome,
      next: { rule: Math.min(1, (2 * N) / 100), exact: d.pNext },
      river: d.cardsToCome === 2 ? { rule: Math.min(1, (4 * N) / 100), exact: d.pByRiver } : null,
      allIn: s.legal.callIsAllIn || s.opps.every((o) => o.allIn || o.stack <= s.C),
    };
  }
  res.equity = { E: an.range.E, raw: an.raw.E, win: an.range.win, tie: an.range.tie };
  if (!an.multi) {
    const o = an.oppRanges[0];
    const comp = rangeComposition(o.weights, s.board, [...s.hero, ...s.board]);
    const pairPlus = s.board.length ? comp.slice(0, 3).reduce((t, c) => t + c.share, 0) : null;
    res.read = { name: o.name, arch: ARCHETYPES[o.arch], pct: o.stats.pct, pairPlus, comp, acted: (o.log || []).length > 1 };
  }
  if (res.price) res.verdict = { profitable: an.range.E > res.price.needed, margin: an.range.E - res.price.needed };
  const bets = an.actions.filter((a) => a.model);
  if (bets.length) {
    const pick = an.best.model ? an.best : bets.find((b) => b.sizeLabel === '1/2 pot') || bets[Math.floor(bets.length / 2)];
    const m = pick.model;
    res.bet = { label: pick.label, sizeLabel: pick.sizeLabel, to: pick.to, add: m.B_hero, f: m.f, E_called: m.E_called, bluffNeed: m.B_hero / (s.P + m.B_hero), ev: pick.ev, isBest: pick === an.best };
  }
  if (an.pre) res.tier = startingHandTier(an.pre.cls, s.numPlayers);
  return res;
}

/** Two or three short lessons about the move hero made. */
export function keyLessons(an, choice) {
  const s = an.snap;
  const mm = mentalMath(an);
  const E = an.range.E;
  const best = an.best;
  const L = [];
  const aggro = (t) => t === 'bet' || t === 'raise';
  const who = an.multi ? 'the other players' : `${s.opps[0].name}`;
  const p0 = (x) => pct(x, 0);
  const costly = an.best.ev - evOfChoice(an, choice) > 0.25 * s.bb;
  if (mm.price) {
    const need = mm.price.needed;
    if (choice.type === 'fold' && E > need + 0.03) L.push(`You folded with ${p0(E)} equity when the price only asked for ${p0(need)}. Calling there makes money on average.`);
    else if (choice.type === 'call' && E < need - 0.03) L.push(`Calling needed ${p0(need)} equity, but against ${who}’s likely hands you had about ${p0(E)}, so the call loses chips over time.`);
    else if (choice.type === 'fold') L.push(`Folding was right on the numbers: you needed ${p0(need)} and had about ${p0(E)}.`);
    else L.push(`The key comparison: you needed ${p0(need)} and had about ${p0(E)}, so ${E > need ? 'putting more chips in was justified' : 'the price was too high'}.`);
  } else if (!aggro(choice.type) && !aggro(best.type)) {
    L.push(`Checking was right: betting would mostly fold out hands you beat and get called by hands that beat you.`);
  }
  if (costly && aggro(best.type) && !aggro(choice.type) && best.model) {
    const m = best.model;
    if (m.E_called >= 0.5) L.push(`Betting was better for value: even against the hands that would call ${best.label.toLowerCase()}, you win ${p0(m.E_called)} of the time, so you get paid by worse hands.`);
    else L.push(`Betting was better as a semi-bluff: about ${p0(m.f)} of ${who}’s range folds to ${best.label.toLowerCase()}, and you still win ${p0(m.E_called)} when called.`);
  } else if (costly && aggro(choice.type) && !aggro(best.type)) {
    const near = an.actions.filter((a) => a.model).sort((x, y) => Math.abs(x.to - choice.to) - Math.abs(y.to - choice.to))[0];
    if (near) L.push(`Your ${choice.type} mostly gets called by better hands (you win about ${p0(near.model.E_called)} when called) and only ${p0(near.model.f)} of hands fold, so it loses value compared with ${best.label.toLowerCase()}.`);
  } else if (costly && aggro(choice.type) && aggro(best.type) && choice.to !== best.to) {
    L.push(`Betting was right; the size mattered: ${best.label.toLowerCase()} earned the most here.`);
  }
  if (mm.tier && an.pre) L.push(`${friendlyClass(an.pre.cls)} is a ${mm.tier.label.toLowerCase()} starting hand ${s.numPlayers === 2 ? 'heads-up' : `with ${s.numPlayers} players`}. ${mm.tier.note}`);
  if (mm.outs && mm.price && !mm.outs.allIn && mm.outs.river && (an.hand?.category ?? 0) <= 1) {
    L.push(`With more betting to come, count on seeing one card at a time: ${mm.outs.N} outs × 2 ≈ ${p0(mm.outs.next.rule)} for the next card. Use × 4 only when you are all-in or certain to see both cards.`);
  }
  if (mm.read && s.facingVoluntary && mm.read.pairPlus != null) {
    L.push(`Read the bet: a ${mm.read.arch.short} who plays like this holds about ${p0(mm.read.pct)} of all hands, and ${p0(mm.read.pairPlus)} of those have a pair or better.`);
  }
  return L.slice(0, 3);
}

/** All-in equity of one specific hand against another before the flop (Monte Carlo, fixed seed). */
export function headsUpPreflopEquity(handA, handB, iterations = 40000, seed = 7) {
  const A = parseCards(handA), B = parseCards(handB);
  const w = new Float64Array(NUM_COMBOS);
  w[COMBO_ID[B[0] * 52 + B[1]]] = 1;
  return runSync(multiwayEquity(A, [], [w], iterations, mulberry32(seed)));
}

export const PREFLOP_MATCHUPS = [
  ['Ah As', 'Kc Kd', 'Big pair vs. smaller pair', 'The smaller pair needs one of the two remaining cards of its rank.'],
  ['Ah Kd', 'Qs Qc', 'Two overcards vs. a pair', 'The famous coin flip, slightly in favour of the pair.'],
  ['2h 2d', 'Ac Kd', 'Small pair vs. two overcards', 'Even the smallest pair is a tiny favourite.'],
  ['Ah Kd', 'As Qc', 'Same ace, better kicker', 'Dominated: the worse kicker mostly needs to pair its Queen.'],
  ['9h 9d', 'As 8c', 'Pair vs. one over, one under', 'Only the Ace (and straights) can save the other hand.'],
  ['Kh Qd', '8s 7c', 'Two high cards vs. two low cards', 'Higher cards win more often, but connected low cards are not dead.'],
  ['Ah 9d', 'Kc Qs', 'Ace-nine vs. two face cards', 'The Ace makes it a modest favourite, but two live face cards still win often.'],
];

/** Showdown examples for the rules page. expect: 1 = first hand wins, -1 = second, 0 = split. */
export const SHOWDOWN_EXAMPLES = [
  { title: 'The type of hand comes first', a: 'Ah Kd', b: '7c 7d', board: 'Ac 7h 2s 9d Kc', expect: -1, note: 'Top two pair looks strong, but three of a kind is a higher category.' },
  { title: 'Same pair: the kicker decides', a: 'Ah Kd', b: 'As Qc', board: 'Ad 9h 6s 4c 2d', expect: 1, note: 'This is why A-K beats A-Q so often: when an Ace comes, the second card usually settles it.' },
  { title: 'A kicker only counts if it is in the best five', a: 'Ah 4c', b: 'Ad 3s', board: 'Kh Kd Qs Qc 9h', expect: 0, note: 'Both best fives are K-K-Q-Q-A. The 4 and the 3 are the sixth and seventh cards, so they never play.' },
  { title: 'Counterfeited pair', a: '7c 7d', b: 'Ah 2s', board: 'Kc Kh Qd Qs 5c', expect: -1, note: 'The board’s two pairs are higher than the Sevens, so the pocket pair is reduced to a kicker, and the Ace is a better kicker.' },
  { title: 'Three pairs: only the best two count', a: 'Ah 2d', b: 'Qc Qd', board: 'Ks Kd 6h 6c 2s', expect: -1, note: 'The first player has Kings, Sixes and Twos but only two pairs play: Kings and Sixes with an Ace. Kings and Queens is higher.' },
  { title: 'Two sets of trips make a full house', a: '8c 8d', b: 'Ah Kd', board: '8s 5h 5d 5c Kc', expect: 1, note: 'Seven cards can hold two sets of three. You build a full house from three of the higher rank and two of the lower.' },
  { title: 'Straights: the higher top card wins', a: '9c 8d', b: '3c 2d', board: '7h 6s 5d 4c Kd', expect: 1, note: '5-6-7-8-9 against 3-4-5-6-7. Only the top card of each straight matters.' },
  { title: 'The wheel is the lowest straight', a: 'Ac 2d', b: '6c 2h', board: '3h 4s 5d Kc Qh', expect: -1, note: 'The Ace plays low in A-2-3-4-5, so that straight is Five-high and loses to Six-high.' },
  { title: 'Flush against flush', a: 'Ah 3h', b: 'Kh Qh', board: '9h 7h 2h Jc 4s', expect: 1, note: 'If the top cards matched, you would compare the second cards, then the third, and so on down to the fifth.' },
  { title: 'A flush on the board', a: 'Ac 2d', b: 'Kh 3c', board: 'Qh Jh 9h 6h 2h', expect: -1, note: 'Everyone has at least the board’s flush. One heart higher than the board’s lowest heart improves it.' },
  { title: 'Full house: three of a kind first', a: 'Kc Kd', b: 'Qc Qd', board: 'Ks Qs 4h 4d 9c', expect: 1, note: 'Kings full of Fours beats Queens full of Fours; the pair only matters when the three of a kind is the same.' },
  { title: 'Four of a kind on the board', a: 'Ah 2c', b: 'Kh Kd', board: 'Qs Qh Qd Qc 3h', expect: 1, note: 'Both have four Queens, so the single best remaining card plays. The pair of Kings counts as one King.' },
  { title: 'Suits never break ties', a: 'Ah Kh', b: 'Ad Kc', board: 'Qs Js Ts 3h 2d', expect: 0, note: 'Both make the same Ten-to-Ace straight. Hearts, diamonds and clubs carry no extra value.' },
  { title: 'The board plays', a: '2c 3d', b: '4c 5d', board: 'Ah Kh Qh Jh Th', expect: 0, note: 'A royal flush on the board is everyone’s best hand. Nobody can beat it, so the pot is split.' },
];

/* =========================================================================================
 * 9c. Training sessions: question generators for hand recognition and quick maths
 *
 * Every generator takes an rng and returns one question:
 *   { session, kind: 'choice' | 'best5', prompt, cards: { label, cards }[], options, answer, explain }
 * Options are { id, label, sub?, cards? }. Answers and explanations come from the evaluator.
 * ========================================================================================= */

const rint = (rng, n) => Math.floor(rng() * n);
const pick = (rng, arr) => arr[rint(rng, arr.length)];

function dealDistinct(rng, n, exclude = []) {
  const d = freshDeck().filter((c) => !exclude.includes(c));
  for (let i = 0; i < n; i++) { const j = i + rint(rng, d.length - i); const t = d[i]; d[i] = d[j]; d[j] = t; }
  return d.slice(0, n);
}

/** A random five-card hand of a given category (built directly for the rare ones). */
export function randomHandOfCategory(rng, cat) {
  const suits = () => shuffle([0, 1, 2, 3], rng);
  if (cat === 8) {
    const s = rint(rng, 4), top = 3 + rint(rng, 10);
    const ranks = top === 3 ? [12, 0, 1, 2, 3] : [top, top - 1, top - 2, top - 3, top - 4];
    return ranks.map((r) => makeCard(r, s));
  }
  if (cat === 7) {
    const r = rint(rng, 13); let k = rint(rng, 12); if (k >= r) k++;
    return [0, 1, 2, 3].map((s) => makeCard(r, s)).concat(makeCard(k, rint(rng, 4)));
  }
  if (cat === 6) {
    const t = rint(rng, 13); let p = rint(rng, 12); if (p >= t) p++;
    return suits().slice(0, 3).map((s) => makeCard(t, s)).concat(suits().slice(0, 2).map((s) => makeCard(p, s)));
  }
  for (let i = 0; i < 200000; i++) {
    const h = dealDistinct(rng, 5);
    if (score(h, 5) >> 20 === cat) return h;
  }
  throw new Error(`could not deal category ${cat}`);
}

/** Why five cards are the hand they are, in one sentence. */
export function categoryWhy(cards) {
  const s = score(cards);
  const cat = s >> 20;
  const rc = rankCounts(cards);
  const byCount = (k) => rc.map((n, r) => (n === k ? r : -1)).filter((r) => r >= 0).sort((a, b) => b - a);
  const suitName = SUIT_NAMES[cards[0] & 3];
  const run = () => { const top = field(s, 0); return top === 3 ? 'A-2-3-4-5' : [top - 4, top - 3, top - 2, top - 1, top].map(rankLabel).join('-'); };
  switch (cat) {
    case 8: return `Five in a row (${run()}), all ${suitName}.`;
    case 7: return `Four ${RANK_PLURALS[byCount(4)[0]]}.`;
    case 6: return `Three ${RANK_PLURALS[byCount(3)[0]]} and two ${RANK_PLURALS[byCount(2)[0]]}.`;
    case 5: return `All five cards are ${suitName}, but they are not in a row.`;
    case 4: return `Five ranks in a row (${run()}) in mixed suits.`;
    case 3: return `Three ${RANK_PLURALS[byCount(3)[0]]}; the other two cards do not pair.`;
    case 2: return `Two ${RANK_PLURALS[byCount(2)[0]]} and two ${RANK_PLURALS[byCount(2)[1]]}.`;
    case 1: return `Two ${RANK_PLURALS[byCount(2)[0]]}; nothing else matches.`;
    default: return 'No pair, not five in a row, and not five of one suit.';
  }
}

const CAT_OPTIONS = CATEGORY_NAMES.map((name, i) => ({ id: i, label: name })).reverse();

function genRank(rng) {
  const a = rint(rng, 9);
  let b;
  if (rng() < 0.5) b = a === 0 ? 1 : a === 8 ? 7 : a + (rng() < 0.5 ? 1 : -1);
  else { do { b = rint(rng, 9); } while (b === a); }
  const ha = randomHandOfCategory(rng, a);
  const hb = randomHandOfCategory(rng, b);
  const sa = score(ha), sb = score(hb);
  return {
    session: 'rank', kind: 'choice', prompt: 'Which hand is higher?', cards: [],
    options: [{ id: 'A', label: 'Hand A', cards: orderFive(ha, sa), sub: describeScore(sa) }, { id: 'B', label: 'Hand B', cards: orderFive(hb, sb), sub: describeScore(sb) }],
    hideSubs: true, answer: sa > sb ? 'A' : 'B',
    explain: `${compareHands(sa, sb).reason} Order, best first: ${CATEGORY_NAMES.slice().reverse().join(' > ')}.`,
  };
}

function genName5(rng) {
  const cat = rint(rng, 9);
  const h = randomHandOfCategory(rng, cat);
  const s = score(h);
  return {
    session: 'name5', kind: 'choice', prompt: 'What hand is this?', cards: [{ label: 'Five cards', cards: shuffle(h.slice(), rng) }],
    options: CAT_OPTIONS, answer: cat, compact: true,
    explain: `${describeScore(s)}. ${categoryWhy(h)}`,
  };
}

function genBest5(rng, tricky) {
  const d = dealDrill(rng, tricky ? 'tricky' : 'natural');
  return { session: tricky ? 'best5tricky' : 'best5', kind: 'best5', prompt: 'Tap the five cards that make the best hand, then name it.', hole: d.hole, board: d.board, best: d.best, target: d.target };
}

function showdownQuestion(rng, session, accept) {
  for (let i = 0; i < 20000; i++) {
    const c = dealDistinct(rng, 9);
    const board = c.slice(0, 5), p1 = c.slice(5, 7), p2 = c.slice(7, 9);
    const h1 = bestFive([...p1, ...board], 2), h2 = bestFive([...p2, ...board], 2);
    if (!accept(h1, h2)) continue;
    const cmp = compareHands(h1.score, h2.score);
    return {
      session, kind: 'choice', prompt: 'Who wins at the showdown?',
      cards: [{ label: 'Board', cards: board }, { label: 'Player 1', cards: p1 }, { label: 'Player 2', cards: p2 }],
      options: [{ id: 1, label: 'Player 1' }, { id: -1, label: 'Player 2' }, { id: 0, label: 'Split pot' }],
      answer: cmp.winner,
      explain: `Player 1: ${h1.desc}. Player 2: ${h2.desc}. ${cmp.reason}`,
      reveal: [{ label: 'Player 1 best five', cards: h1.five }, { label: 'Player 2 best five', cards: h2.five }],
    };
  }
  throw new Error('no showdown question');
}

function genWhoWins(rng) {
  return showdownQuestion(rng, 'whowins', (a, b) => a.category !== b.category || rng() < 0.35);
}

function genKickers(rng) {
  const wantSplit = rng() < 0.25;
  return showdownQuestion(rng, 'kickers', (a, b) => a.category === b.category && a.category <= 6 && (wantSplit ? a.score === b.score : a.score !== b.score));
}

function genNuts(rng) {
  for (let tries = 0; tries < 500; tries++) {
    const board = dealDistinct(rng, 5);
    const dead = new Uint8Array(52);
    board.forEach((c) => { dead[c] = 1; });
    const byScore = new Map();
    for (let k = 0; k < NUM_COMBOS; k++) {
      const a = COMBO_A[k], b = COMBO_B[k];
      if (dead[a] || dead[b]) continue;
      const s = score([a, b, ...board]);
      if (!byScore.has(s)) byScore.set(s, []);
      byScore.get(s).push(k);
    }
    const tiers = [...byScore.keys()].sort((x, y) => y - x);
    const nutCombos = byScore.get(tiers[0]);
    if (tiers.length < 6 || nutCombos.length > 60) continue;
    if (bestFive([COMBO_A[nutCombos[0]], COMBO_B[nutCombos[0]], ...board], 2).holeUsed === 0) continue;
    // Four holdings that never share a card, as at a real table: the nuts and three weaker hands.
    const used = new Set();
    const mk = (s, id) => {
      const free = byScore.get(s).filter((k) => !used.has(COMBO_A[k]) && !used.has(COMBO_B[k]));
      if (!free.length) return null;
      const k = pick(rng, free);
      used.add(COMBO_A[k]); used.add(COMBO_B[k]);
      return { id, cards: [COMBO_A[k], COMBO_B[k]].sort((x, y) => y - x), sub: describeScore(s), score: s };
    };
    const chosen = [mk(tiers[0], 'nut')];
    for (const s of shuffle(tiers.slice(1, Math.min(tiers.length, 14)), rng)) {
      if (chosen.length === 4) break;
      const o = mk(s, `o${chosen.length}`);
      if (o) chosen.push(o);
    }
    if (chosen.length < 4) continue;
    const opts = shuffle(chosen, rng).map((o, i) => ({ ...o, label: `Hand ${'ABCD'[i]}` }));
    const runner = opts.filter((o) => o.id !== 'nut').sort((x, y) => y.score - x.score)[0];
    const suitMax = Math.max(...[0, 1, 2, 3].map((x) => board.filter((c) => (c & 3) === x).length));
    const hints = [];
    if (rankCounts(board).some((k) => k >= 2)) hints.push('the board is paired, so full houses and four of a kind are possible');
    if (suitMax >= 3) hints.push(`${suitMax} cards share a suit, so a flush is possible`);
    if (boardTexture(board).straightPossible) hints.push('three ranks fit inside five in a row, so a straight is possible');
    if (!hints.length) hints.push('no pair, no three of a suit and no three close ranks, so a set (three of a kind) is the best anyone can have');
    return {
      session: 'nuts', kind: 'choice', prompt: 'Which holding is the best possible hand (the nuts) on this board?',
      cards: [{ label: 'Board', cards: board }], options: opts, answer: 'nut', hideSubs: true,
      explain: `The nuts here is ${describeScore(tiers[0])}${nutCombos.length > 1 ? ` (${nutCombos.length} holdings make it)` : ''}. The next best option makes ${runner.sub}: ${compareHands(tiers[0], runner.score).reason} Reading the board: ${hints.join('; ')}.`,
    };
  }
  throw new Error('no nuts question');
}

const DRAW_OPTIONS = [
  { id: 'flush', label: 'Flush draw' }, { id: 'oesd', label: 'Open-ended straight draw' }, { id: 'gutshot', label: 'Gutshot (inside straight)' },
  { id: 'combo', label: 'Flush draw + straight draw' }, { id: 'none', label: 'No straight or flush draw' },
];
function drawClass(d) {
  const fl = d.draws.some((x) => x.id.startsWith('flush'));
  const st = d.draws.find((x) => x.id === 'straight');
  if (st && (st.name === 'Double gutshot' || st.name === 'One-ended straight draw')) return null;
  if (fl && st) return 'combo';
  if (fl) return 'flush';
  if (st) return st.name === 'Open-ended straight draw' ? 'oesd' : 'gutshot';
  return 'none';
}

function genDraws(rng) {
  const target = pick(rng, DRAW_OPTIONS).id;
  for (let i = 0; i < 100000; i++) {
    const c = dealDistinct(rng, 5);
    const hole = c.slice(0, 2), board = c.slice(2);
    const d = analyzeDraws(hole, board);
    if (d.currentCategory > 1 || drawClass(d) !== target) continue;
    const parts = d.draws.filter((x) => x.id.startsWith('flush') || x.id === 'straight');
    return {
      session: 'draws', kind: 'choice', prompt: 'What are you drawing to?',
      cards: [{ label: 'Your cards', cards: hole }, { label: 'Flop', cards: board }], options: DRAW_OPTIONS, answer: target,
      explain: parts.length ? parts.map((x) => `${x.name}: ${x.note}`).join(' ') : `Neither a flush nor a straight is one card away. You have ${describeScore(d.current)}.`,
    };
  }
  throw new Error('no draw question');
}

function genOuts(rng) {
  for (let i = 0; i < 100000; i++) {
    const n = rng() < 0.7 ? 3 : 4;
    const c = dealDistinct(rng, 2 + n);
    const hole = c.slice(0, 2), board = c.slice(2);
    const d = analyzeDraws(hole, board);
    if (!d.outs.length || d.currentCategory > 1 || d.draws.some((x) => !(x.id.startsWith('flush') || x.id === 'straight'))) continue;
    const N = d.outs.length;
    const distract = shuffle([...new Set([d.naiveCount, N + 1, N - 1, N + 2, N - 2, N + 4, N - 4, 2 * N].filter((x) => x > 0 && x !== N))], rng).slice(0, 3);
    const options = shuffle([N, ...distract], rng).sort((a, b) => a - b).map((x) => ({ id: x, label: `${x} outs` }));
    return {
      session: 'outs', kind: 'choice', prompt: `How many outs do you have ${n === 3 ? 'on the flop' : 'on the turn'}?`,
      cards: [{ label: 'Your cards', cards: hole }, { label: n === 3 ? 'Flop' : 'Turn', cards: board }], options, answer: N,
      explain: `${d.draws.length === 1 ? `${d.draws[0].name}: ${N} outs.` : `${d.draws.map((x) => `${x.name} ${x.outs.length}`).join(' + ')}${d.overlap ? ` − ${d.overlap} counted twice` : ''} = ${N} outs.`} ${n === 3 ? `By the river: about ${4 * N}% (exact ${pct(d.pByRiver, 0)}); next card about ${2 * N}%.` : `On the river: about ${2 * N}% (exact ${pct(d.pNext, 0)}).`}`,
      reveal: [{ label: 'The outs', cards: d.outs }],
    };
  }
  throw new Error('no outs question');
}

function genPotOdds(rng) {
  const pot = pick(rng, [20, 30, 40, 60, 80, 90, 100, 120, 150, 180, 200, 240, 300]);
  const f = pick(rng, [0.25, 1 / 3, 0.5, 2 / 3, 0.75, 1, 1.5, 2]);
  const bet = Math.max(5, Math.round((pot * f) / 5) * 5);
  const need = bet / (pot + 2 * bet);
  const r = (x) => Math.round(x * 100);
  const cand = [r(need), r(bet / pot), r(bet / (pot + bet)), r(need) + 5, r(need) - 5, r(need) + 10, r(need) - 10, r(bet / (2 * pot))];
  const uniq = [...new Set(cand.filter((x) => x > 0 && x < 100))];
  const opts = [uniq[0], ...shuffle(uniq.slice(1), rng).slice(0, 3)].sort((a, b) => a - b);
  return {
    session: 'potodds', kind: 'choice', prompt: `The pot is ${pot}. Your opponent bets ${bet}. How often must you win to call?`, cards: [],
    options: opts.map((x) => ({ id: x, label: `${x}%` })), answer: r(need),
    explain: `You call ${bet} to win ${pot + bet} (the pot plus their bet): ${bet} ÷ (${pot + bet} + ${bet}) = ${bet} ÷ ${pot + 2 * bet} = ${pct(need, 1)}. A bet of ${Math.round((bet / pot) * 100)}% of the pot always asks for about ${r(need)}%.`,
  };
}

export const TRAINING_SESSIONS = [
  { key: 'rank', title: 'Which hand is higher?', level: 'Beginner', blurb: 'Two hands of different types. Tap the stronger one and learn the ranking order.', count: 10, gen: genRank },
  { key: 'name5', title: 'Name the hand', level: 'Beginner', blurb: 'Five cards: what type of hand is it? Rare hands come up as often as common ones.', count: 10, gen: genName5 },
  { key: 'best5', title: 'Best five of seven', level: 'Beginner', blurb: 'Your two cards plus the board: tap the five that play and name the hand.', count: 10, gen: (rng) => genBest5(rng, false) },
  { key: 'whowins', title: 'Who wins?', level: 'Intermediate', blurb: 'Two players, one board. Who takes the pot, or is it a split?', count: 10, gen: genWhoWins },
  { key: 'best5tricky', title: 'Tricky boards', level: 'Intermediate', blurb: 'Wheels, three pairs, boards that play, flush over straight and counterfeits.', count: 10, gen: (rng) => genBest5(rng, true) },
  { key: 'draws', title: 'Spot the draw', level: 'Intermediate', blurb: 'Your cards and the flop: flush draw, open-ended, gutshot, both or nothing?', count: 10, gen: genDraws },
  { key: 'outs', title: 'Count the outs', level: 'Intermediate', blurb: 'How many unseen cards complete your draw? Count each card once.', count: 10, gen: genOuts },
  { key: 'potodds', title: 'Pot odds flash cards', level: 'Intermediate', blurb: 'A bet into a pot: what share of the time must you win to call?', count: 10, gen: genPotOdds },
  { key: 'kickers', title: 'Kickers and split pots', level: 'Advanced', blurb: 'Both players make the same type of hand. Find what decides it, or spot the split.', count: 10, gen: genKickers },
  { key: 'nuts', title: 'Find the nuts', level: 'Advanced', blurb: 'Four holdings, one board: which is the best possible hand?', count: 10, gen: genNuts },
  { key: 'exam', title: 'Mixed exam', level: 'Test', blurb: 'Twenty questions from every session, timed. Aim for three stars.', count: 20, timed: true },
];

/** Build the questions for one session (the exam mixes every other session). */
export function makeSession(key, rng = Math.random) {
  const def = TRAINING_SESSIONS.find((s) => s.key === key);
  if (!def) throw new Error(`unknown session ${key}`);
  const qs = [];
  if (key === 'exam') {
    const pool = TRAINING_SESSIONS.filter((s) => s.gen);
    const order = shuffle([...pool, ...pool].slice(0, def.count), rng);
    for (const s of order) qs.push(s.gen(rng));
  } else {
    for (let i = 0; i < def.count; i++) qs.push(def.gen(rng));
  }
  return qs;
}

/** Is an answer right? For best-five questions the answer is { five: cards[], category }. */
export function checkAnswer(q, ans) {
  if (q.kind === 'best5') {
    const fiveOK = ans.five.length === 5 && score(ans.five, 5) === q.best.score;
    const catOK = ans.category === q.best.category;
    return { correct: fiveOK && catOK, fiveOK, catOK };
  }
  return { correct: ans === q.answer };
}

export function starsFor(correct, total) {
  const r = total ? correct / total : 0;
  return r >= 1 ? 3 : r >= 0.8 ? 2 : r >= 0.6 ? 1 : 0;
}

/* =========================================================================================
 * 10. Interface
 * ========================================================================================= */

const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,600;12..96,800&family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;600&display=swap');
.hl-root{--ink:#0b1114;--panel:#121b20;--panel2:#18242b;--line:#25343c;--line2:#34474f;--text:#e8ede9;--muted:#9fb0ac;--faint:#7a8c88;--brass:#d9a441;--brass-ink:#1c1405;--pos:#338ced;--neg:#eb6263;--mid:#6b7780;--good:#0aac23;--warn:#fbb315;--serious:#f18a59;--crit:#dc3c3d;
color-scheme:dark;background:var(--ink);color:var(--text);font-family:Inter,ui-sans-serif,system-ui,-apple-system,'Segoe UI',sans-serif;font-size:14px;line-height:1.5;min-height:100vh;
--hl-nav:calc(64px + env(safe-area-inset-bottom,0px));box-sizing:border-box}
@media (min-width:768px){.hl-root{--hl-nav:0px}}
.hl-root *{box-sizing:border-box}
.hl-display{font-family:'Bricolage Grotesque',Inter,ui-sans-serif,system-ui,sans-serif;letter-spacing:-0.01em;text-wrap:balance}
.hl-mono{font-family:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-variant-numeric:tabular-nums}
.hl-num{font-variant-numeric:tabular-nums}
.hl-panel{background:var(--panel);border:1px solid var(--line);border-radius:14px}
.hl-sub{background:var(--panel2);border:1px solid var(--line);border-radius:10px}
.hl-muted{color:var(--muted)}.hl-faint{color:var(--faint)}.hl-brass{color:var(--brass)}
.hl-bl{border-color:var(--line)}
.hl-label{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--faint);font-weight:600}
.hl-prose p,.hl-prose li{color:var(--muted);font-size:14px;line-height:1.6}
.hl-prose strong{color:var(--text);font-weight:600}
.hl-prose h3{font-family:'Bricolage Grotesque',Inter,sans-serif;font-size:17px;font-weight:600;color:var(--text);margin-top:.25rem}
.hl-felt{background:radial-gradient(ellipse at 50% 42%,#2b7d59 0%,#1e5f45 48%,#13402f 100%);box-shadow:inset 0 0 0 2px rgba(255,255,255,.05),inset 0 0 70px rgba(0,0,0,.55),0 0 0 9px #5a3a22,0 0 0 11px #2e1d11,0 16px 40px rgba(0,0,0,.55)}
.hl-cardface{background:#fbf8f1;border:1px solid #d6cfbf}
.hl-cardback{background:repeating-linear-gradient(45deg,#8a2433 0 4px,#9e3141 4px 8px);border:2px solid #f3ece0}
.hl-slot{border:1.5px dashed rgba(255,255,255,.22);background:rgba(0,0,0,.08)}
.hl-card{transition:transform .18s ease,box-shadow .18s ease,opacity .18s ease}
.hl-hl{box-shadow:0 0 0 2px var(--brass),0 0 14px rgba(217,164,65,.6);transform:translateY(-4px)}
.hl-sel{box-shadow:0 0 0 3px var(--pos);transform:translateY(-4px)}
.hl-right{box-shadow:0 0 0 3px var(--good),0 0 12px rgba(10,172,35,.45)}
.hl-wrong{box-shadow:0 0 0 3px var(--crit)}
.hl-dim{opacity:.42;filter:saturate(.55)}
.hl-btn{border-radius:10px;padding:.6rem 1rem;font-weight:600;border:1px solid var(--line2);background:var(--panel2);color:var(--text);transition:background .15s,border-color .15s,box-shadow .15s;cursor:pointer;line-height:1.2}
.hl-btn:hover:not(:disabled){border-color:#4a616b;background:#1f2e36}
.hl-btn:disabled{opacity:.45;cursor:not-allowed}
.hl-btn-primary{background:var(--brass);color:var(--brass-ink);border-color:var(--brass)}
.hl-btn-primary:hover:not(:disabled){background:#e8b85c;border-color:#e8b85c}
.hl-chipbtn{border-radius:999px;padding:.3rem .7rem;font-size:12px;font-weight:600;border:1px solid var(--line2);background:transparent;color:var(--text);cursor:pointer}
.hl-chipbtn[aria-pressed=true]{background:var(--brass);color:var(--brass-ink);border-color:var(--brass)}
.hl-seg{display:inline-flex;flex-wrap:wrap;border:1px solid var(--line2);border-radius:10px;padding:2px;background:var(--panel2);gap:2px}
.hl-seg button{border-radius:8px;padding:.35rem .7rem;font-size:13px;font-weight:600;color:var(--muted);background:transparent;cursor:pointer;display:inline-flex;align-items:center;gap:.35rem}
.hl-seg button[aria-pressed=true]{background:var(--brass);color:var(--brass-ink)}
.hl-tab{padding:.45rem .7rem;font-size:13px;font-weight:600;color:var(--muted);border-bottom:2px solid transparent;white-space:nowrap;display:inline-flex;align-items:center;gap:.35rem;cursor:pointer;background:transparent}
.hl-tab[aria-selected=true]{color:var(--text);border-bottom-color:var(--brass)}
.hl-range{accent-color:var(--brass);width:100%}
.hl-select{background:var(--panel2);border:1px solid var(--line2);border-radius:8px;color:var(--text);padding:.3rem .5rem;font-size:13px;max-width:100%}
.hl-input{background:var(--panel2);border:1px solid var(--line2);border-radius:8px;color:var(--text);padding:.35rem .5rem;font-size:14px;width:6.5rem}
.hl-root button:focus-visible,.hl-root input:focus-visible,.hl-root select:focus-visible,.hl-root summary:focus-visible,.hl-root [tabindex]:focus-visible{outline:2px solid var(--brass);outline-offset:2px}
.hl-chip{background:radial-gradient(circle at 35% 30%,#f4dc9c,#d9a441 55%,#9c711f);border:2px dashed rgba(255,255,255,.55);width:16px;height:16px;border-radius:999px;display:inline-block}
.hl-dealer{background:#f6f1e6;color:#1c1405;border:2px solid #c9bea6;font-weight:800;font-size:11px;width:22px;height:22px;border-radius:999px;display:flex;align-items:center;justify-content:center}
.hl-var{font-family:'JetBrains Mono',ui-monospace,monospace;font-style:italic;color:var(--brass)}
.hl-tip{background:#0b1114;border:1px solid var(--line2);border-radius:8px;padding:6px 8px;font-size:12px;pointer-events:none;white-space:nowrap}
.hl-step{width:26px;height:26px;border-radius:999px;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:13px;background:rgba(217,164,65,.15);color:var(--brass);border:1px solid rgba(217,164,65,.45)}
.hl-details>summary{cursor:pointer;list-style:none;display:flex;align-items:center;gap:.5rem;font-weight:600}
.hl-details>summary::-webkit-details-marker{display:none}
.hl-details[open]>summary .hl-caret{transform:rotate(90deg)}
.hl-caret{transition:transform .15s}
.hl-table{width:100%;font-size:13px;border-collapse:collapse}
.hl-table th{font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--faint);font-weight:600;text-align:left;padding:.35rem .5rem .35rem 0}
.hl-table td{border-top:1px solid var(--line);padding:.45rem .5rem .45rem 0;vertical-align:top}
body::before{content:"";position:fixed;inset:0 0 auto;height:env(safe-area-inset-top,0px);z-index:40;background:#0b1114}
.hl-top{position:sticky;top:env(safe-area-inset-top,0px);z-index:30;background:rgba(11,17,20,.94);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);border-bottom:1px solid var(--line);padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px))}
.hl-main{padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px));padding-block:12px calc(var(--hl-nav) + 24px)}
.hl-bottom{position:fixed;left:0;right:0;bottom:0;z-index:30;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));background:rgba(18,27,32,.97);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);border-top:1px solid var(--line);padding-bottom:env(safe-area-inset-bottom,0px);padding-left:env(safe-area-inset-left,0px);padding-right:env(safe-area-inset-right,0px)}
.hl-bottom button{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;min-height:64px;font-size:12px;font-weight:600;color:var(--muted);background:transparent;cursor:pointer}
.hl-bottom button[aria-current=page]{color:var(--brass)}
@media (min-width:768px){.hl-bottom{display:none}}
.hl-tablewrap{padding-top:76px;padding-bottom:84px}
.hl-feltbox{aspect-ratio:5/4}
@media (min-width:640px){.hl-tablewrap{padding-top:92px;padding-bottom:116px}.hl-feltbox{aspect-ratio:2/1}}
@media (max-width:639px) and (max-height:700px){.hl-tablewrap{padding-top:68px;padding-bottom:78px}.hl-feltbox{aspect-ratio:4/3}.hl-bottom button{min-height:54px}.hl-top .hl-iconbtn{width:36px;height:36px}.hl-big{min-height:48px}}
.hl-dock{background:rgba(18,27,32,.97);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);border:1px solid var(--line2);border-radius:16px;padding:10px;display:flex;flex-direction:column;gap:8px;box-shadow:0 -6px 24px rgba(0,0,0,.4)}
.hl-big{min-height:52px;font-size:15px;border-radius:12px}
.hl-iconbtn{width:40px;height:40px;flex:none;display:inline-flex;align-items:center;justify-content:center;border-radius:12px;border:1px solid var(--line2);background:var(--panel2);color:var(--text);cursor:pointer}
.hl-noscroll{scrollbar-width:none}.hl-noscroll::-webkit-scrollbar{display:none}
.hl-noselect{-webkit-user-select:none;user-select:none}
.hl-root button,.hl-root input,.hl-root summary{touch-action:manipulation;-webkit-tap-highlight-color:transparent}
@keyframes hl-in{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}
.hl-in{animation:hl-in .22s ease-out both}
@keyframes hl-up{from{opacity:0;transform:translateY(16px)}to{opacity:1;transform:none}}
.hl-up{animation:hl-up .22s ease-out both}
@keyframes hl-pulse{0%,100%{opacity:.35}50%{opacity:1}}
.hl-pulse{animation:hl-pulse 1.1s ease-in-out infinite}
@media (prefers-reduced-motion:reduce){.hl-in,.hl-up,.hl-pulse{animation:none}.hl-hl,.hl-sel{transform:none}.hl-card,.hl-caret{transition:none}}
`;

const fmtPct = (x, d = 1) => (x == null || !Number.isFinite(x) ? '–' : `${(x * 100).toFixed(d)}%`);
const fmtSigned = (x, d = 1) => (x == null || !Number.isFinite(x) ? '–' : `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(d)}`);
const fmtInt = (x) => Math.round(x).toLocaleString('en-US');
const fmtNum = (x, d = 1) => (Math.abs(x - Math.round(x)) < 1e-9 ? fmtInt(x) : x.toFixed(d));

const DEFAULT_SETTINGS = {
  numPlayers: 2, archetypes: ['tag', 'lp', 'station'], speed: 'normal', fourColor: true, showHand: true,
  hints: false, analysisMode: 'hand',
};
const SPEED_MS = { slow: 1300, normal: 750, fast: 260 };
const configFromSettings = (s) => ({ numPlayers: s.numPlayers, archetypes: s.archetypes.slice(0, s.numPlayers - 1), startingStack: 1000, sb: 5, bb: 10 });
const choiceKey = (c) => (c.type === 'bet' || c.type === 'raise' ? `r${c.to}` : c.type);

function usePersistentState(key, initial) {
  const [v, setV] = useState(() => {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (initial && typeof initial === 'object' && !Array.isArray(initial) && parsed && typeof parsed === 'object') return { ...initial, ...parsed };
        return parsed;
      }
    } catch (e) { /* storage unavailable */ }
    return initial;
  });
  useEffect(() => {
    try { window.localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* storage unavailable */ }
  }, [key, v]);
  return [v, setV];
}

/** Drive a generator in ~14 ms slices so the page stays responsive. */
function runGenerator(gen, onDone, onError) {
  let cancelled = false;
  const step = () => {
    if (cancelled) return;
    const t0 = performance.now();
    try {
      while (performance.now() - t0 < 14) {
        const r = gen.next();
        if (r.done) { onDone(r.value); return; }
      }
    } catch (e) { onError(e); return; }
    setTimeout(step, 0);
  };
  setTimeout(step, 0);
  return () => { cancelled = true; };
}

/* ---------- Small building blocks ---------- */

const SUIT_COLOR_4 = ['text-slate-900', 'text-red-600', 'text-blue-700', 'text-green-700'];
const SUIT_COLOR_2 = ['text-slate-900', 'text-red-600', 'text-red-600', 'text-slate-900'];
const CARD_SIZES = {
  xs: 'w-7 h-10 text-[11px]',
  sm: 'w-9 h-[52px] text-xs sm:w-10 sm:h-14 sm:text-sm',
  md: 'w-11 h-16 text-sm sm:w-14 sm:h-20 sm:text-base',
  lg: 'w-12 h-[70px] text-base sm:w-16 sm:h-[92px] sm:text-lg',
  board: 'w-9 h-[52px] text-xs sm:w-14 sm:h-20 sm:text-base',
};

function PlayingCard({ card, size = 'md', faceDown = false, fourColor = true, state = null, onClick, title, badge }) {
  const sz = CARD_SIZES[size];
  if (card == null && !faceDown) return <div className={`hl-slot rounded-md shrink-0 ${sz}`} aria-hidden="true" />;
  if (faceDown) return <div className={`hl-cardback hl-card rounded-md shrink-0 shadow ${sz} ${state === 'dim' ? 'hl-dim' : ''}`} aria-label="Face-down card" role="img" />;
  const r = card >> 2, s = card & 3;
  const color = (fourColor ? SUIT_COLOR_4 : SUIT_COLOR_2)[s];
  const stCls = state === 'hl' ? 'hl-hl' : state === 'sel' ? 'hl-sel' : state === 'right' ? 'hl-right' : state === 'wrong' ? 'hl-wrong' : state === 'dim' ? 'hl-dim' : '';
  const label = `${RANK_NAMES[r]} of ${SUIT_NAMES[s]}`;
  const inner = (
    <>
      <span className={`absolute left-1 top-0.5 flex flex-col items-center leading-none font-bold ${color}`}>
        <span>{rankLabel(r)}</span>
        <span className="text-[0.95em]">{SUIT_SYMBOLS[s]}</span>
      </span>
      <span className={`absolute inset-0 flex items-end justify-end pr-1 pb-0.5 text-[1.55em] leading-none ${color}`}>{SUIT_SYMBOLS[s]}</span>
      {badge && <span className="absolute -top-2 -right-2 rounded-full p-0.5" style={{ background: badge === 'right' ? 'var(--good)' : 'var(--crit)' }}>{badge === 'right' ? <Check size={10} color="#fff" strokeWidth={3} /> : <X size={10} color="#fff" strokeWidth={3} />}</span>}
    </>
  );
  const cls = `hl-cardface hl-card relative rounded-md shrink-0 shadow ${sz} ${stCls}`;
  if (onClick) return <button type="button" className={cls} onClick={onClick} aria-label={label} aria-pressed={state === 'sel'} title={title || label}>{inner}</button>;
  return <div className={cls} role="img" aria-label={label} title={title || label}>{inner}</div>;
}

function Cards({ cards, size = 'xs', fourColor = true, state = null, gap = 'gap-0.5' }) {
  return <span className={`inline-flex ${gap} align-middle`}>{cards.map((c) => <PlayingCard key={c} card={c} size={size} fourColor={fourColor} state={typeof state === 'function' ? state(c) : state} />)}</span>;
}

function HintButton({ topic, onHint, show, label }) {
  if (!show) return null;
  return (
    <button type="button" onClick={() => onHint(topic)} aria-label={`Explain: ${label || topic}`} title={`What is this? (${label || topic})`}
      className="inline-flex items-center justify-center rounded-full w-5 h-5 shrink-0" style={{ background: 'rgba(11,17,20,.55)', color: 'var(--brass)', border: '1px solid rgba(217,164,65,.5)' }}>
      <Info size={12} strokeWidth={2.5} />
    </button>
  );
}

function Frac({ n, d }) {
  return (
    <span className="inline-flex flex-col items-center align-middle mx-0.5 leading-none text-[0.95em]">
      <span className="px-1 pb-0.5" style={{ borderBottom: '1px solid currentColor' }}>{n}</span>
      <span className="px-1 pt-0.5">{d}</span>
    </span>
  );
}
const Vr = ({ children }) => <span className="hl-var">{children}</span>;
function Formula({ children }) {
  return <div className="hl-mono text-[13px] leading-8 py-0.5" style={{ overflowWrap: 'anywhere' }}>{children}</div>;
}
function Seg({ value, options, onChange, label }) {
  return (
    <div className="hl-seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)} title={o.title}>
          {o.icon && <o.icon size={14} />}{o.label}
        </button>
      ))}
    </div>
  );
}
function Toggle({ checked, onChange, label, id, sub }) {
  return (
    <label htmlFor={id} className="flex items-start gap-2.5 text-[13px] cursor-pointer select-none">
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="hl-range mt-0.5" style={{ width: 16, height: 16, flex: 'none' }} />
      <span className="flex flex-col"><span>{label}</span>{sub && <span className="text-[12px] hl-faint">{sub}</span>}</span>
    </label>
  );
}
function Collapsible({ title, icon: Icon, children, defaultOpen = false, id }) {
  return (
    <details className="hl-details hl-panel" open={defaultOpen} id={id}>
      <summary className="px-4 py-3 text-[14px]"><ChevronRight size={16} className="hl-caret hl-brass" />{Icon && <Icon size={16} className="hl-muted" />}{title}</summary>
      <div className="px-4 pb-4">{children}</div>
    </details>
  );
}
function Modal({ labelledBy, onClose, children, wide = false }) {
  useBackHandler(true, onClose);
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  useEffect(() => {
    const prev = document.activeElement;
    return () => { if (prev && prev.focus) prev.focus(); };
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center" style={{ background: 'rgba(5,8,10,.66)' }} onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby={labelledBy} onClick={(e) => e.stopPropagation()}
        className={`hl-panel hl-up w-full ${wide ? 'sm:max-w-2xl' : 'sm:max-w-md'} m-0 sm:m-4 flex flex-col max-h-[92vh] sm:max-h-[88vh]`}
        style={{ borderRadius: 16, paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}>
        {children}
      </div>
    </div>
  );
}

/** Tall segmented bar: one whole split into Win / Tie / Lose. */
function WTLBar({ win, tie, lose }) {
  const parts = [
    { name: 'Win', v: win, color: 'var(--pos)', ink: '#fff' },
    { name: 'Tie', v: tie, color: 'var(--mid)', ink: '#fff' },
    { name: 'Lose', v: lose, color: 'var(--neg)', ink: '#0b0b0b' },
  ];
  const [hover, setHover] = useState(null);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="relative flex w-full gap-[2px]" style={{ height: 28 }} role="img" aria-label={`Win ${fmtPct(win)}, tie ${fmtPct(tie)}, lose ${fmtPct(lose)}`}>
        {parts.map((p) => p.v > 0.0005 && (
          <div key={p.name} tabIndex={0} onMouseEnter={() => setHover(p)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(p)} onBlur={() => setHover(null)}
            className="relative flex items-center pl-1.5" style={{ width: `${p.v * 100}%`, background: p.color, borderRadius: 4, minWidth: 2, outline: hover === p ? '2px solid var(--text)' : 'none' }}>
            {p.v >= 0.14 && <span className="text-[12px] font-semibold hl-num" style={{ color: p.ink }}>{fmtPct(p.v, 0)}</span>}
          </div>
        ))}
        {hover && <div className="hl-tip absolute -top-9 left-0 z-10"><strong className="hl-num">{fmtPct(hover.v, 2)}</strong> <span className="hl-muted">{hover.name}</span></div>}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[12px] hl-muted">
        {parts.map((p) => <span key={p.name} className="inline-flex items-center gap-1.5"><span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ background: p.color }} />{p.name} <span className="hl-num" style={{ color: 'var(--text)' }}>{fmtPct(p.v)}</span></span>)}
      </div>
    </div>
  );
}

/** Horizontal bars around a zero baseline: the average result of each option. */
function EVBars({ rows, bestKey, chosenKey, bb }) {
  const max = Math.max(1e-9, ...rows.map((a) => Math.abs(a.ev)));
  return (
    <div className="flex flex-col gap-1.5" role="table" aria-label="Average result of each option">
      {rows.map((a) => {
        const w = (Math.abs(a.ev) / max) * 50;
        const pos = a.ev >= 0;
        const mine = a.key === chosenKey;
        return (
          <div key={a.key} role="row" className="grid items-center gap-2 text-[13px]" style={{ gridTemplateColumns: 'minmax(0,1.4fr) minmax(0,1fr) 4.4rem' }} title={`${a.label}: ${fmtSigned(a.ev)} chips on average (${fmtSigned(a.ev / bb, 2)} BB)`}>
            <span role="cell" className="flex items-center gap-1.5 min-w-0">
              {a.key === bestKey ? <Check size={14} className="hl-brass shrink-0" aria-label="best" /> : <span className="w-3.5 shrink-0" />}
              <span className={`truncate ${mine ? 'font-semibold' : 'hl-muted'}`} style={mine ? { color: 'var(--text)' } : undefined}>{a.label}</span>
              {mine && <span className="shrink-0 rounded px-1 text-[10px] font-bold" style={{ background: '#25343c', color: '#cfd9d6' }}>YOU</span>}
            </span>
            <span role="cell" className="relative h-3" aria-hidden="true">
              <span className="absolute top-[-3px] bottom-[-3px] left-1/2 w-px" style={{ background: 'var(--line2)' }} />
              <span className="absolute top-0 h-3" style={{ left: pos ? '50%' : `${50 - w}%`, width: `${Math.max(w, a.ev === 0 ? 0 : 0.6)}%`, background: pos ? 'var(--pos)' : 'var(--neg)', borderRadius: pos ? '0 4px 4px 0' : '4px 0 0 4px' }} />
            </span>
            <span role="cell" className="hl-mono text-right">{fmtSigned(a.ev)}</span>
          </div>
        );
      })}
      <div className="flex flex-wrap justify-between gap-2 text-[11px] hl-faint pt-1">
        <span>Average chips won or lost from this point (1 BB = {bb}).</span>
        <span className="inline-flex items-center gap-2"><span className="inline-flex items-center gap-1"><span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ background: 'var(--neg)' }} />loses</span><span className="inline-flex items-center gap-1"><span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ background: 'var(--pos)' }} />wins</span></span>
      </div>
    </div>
  );
}

/** 13x13 starting-hand grid; shade(cls) returns { alpha, text } for each cell. */
function HandGrid({ shade, describe, label }) {
  const [hover, setHover] = useState(null);
  const cells = [];
  for (let i = 0; i < 13; i++) for (let j = 0; j < 13; j++) cells.push(i * 13 + j);
  return (
    <div className="flex flex-col gap-2">
      <div className="grid gap-[2px] w-full max-w-[420px]" style={{ gridTemplateColumns: 'repeat(13,minmax(0,1fr))' }} role="grid" aria-label={label}>
        {cells.map((cls) => {
          const { alpha, empty } = shade(cls);
          return (
            <div key={cls} role="gridcell" tabIndex={0} onMouseEnter={() => setHover(cls)} onFocus={() => setHover(cls)} onMouseLeave={() => setHover(null)}
              aria-label={describe(cls)}
              className="aspect-square flex items-center justify-center text-[8px] sm:text-[10px] font-semibold rounded-[3px] select-none"
              style={{ background: empty ? 'transparent' : `rgba(217,164,65,${alpha})`, border: empty ? '1px solid #25343c' : 'none', color: alpha > 0.55 ? '#1c1405' : '#c7d3d0', outline: hover === cls ? '2px solid #e8ede9' : 'none' }}>
              {CLASS_NAMES[cls]}
            </div>
          );
        })}
      </div>
      <div className="text-[12px] min-h-[1.5em]" aria-live="polite">{hover != null ? describe(hover) : 'Hover or tap a cell for details. Pairs on the diagonal, suited hands above it, offsuit below.'}</div>
    </div>
  );
}

function RangeGrid({ classAvg, classN }) {
  return (
    <HandGrid label="Opponent range by starting hand"
      shade={(cls) => (classN[cls] ? { alpha: 0.06 + 0.94 * classAvg[cls] } : { alpha: 0, empty: true })}
      describe={(cls) => `${CLASS_NAMES[cls]}: weight ${fmtPct(classAvg[cls], 0)} of ${classN[cls]} live combo${classN[cls] === 1 ? '' : 's'}`} />
  );
}

function GradeBadge({ grade }) {
  const map = { best: ['var(--good)', Check], small: ['var(--warn)', AlertTriangle], mistake: ['var(--serious)', AlertTriangle], blunder: ['var(--crit)', X] };
  const [c, Icon] = map[grade.key] || map.best;
  return <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] font-semibold whitespace-nowrap" style={{ border: `1px solid ${c}`, color: 'var(--text)' }}><Icon size={13} color={c} strokeWidth={3} />{grade.label}</span>;
}

/* ---------- On-table guide ---------- */

function hintContent(topic, g) {
  const n = g.players.length;
  const roles = seatRoles(n, g.button);
  const hero = g.players[0];
  const heroTurn = !g.handOver && g.toAct === 0;
  const legal = heroTurn ? legalActions(g, 0) : null;
  const P = potTotal(g);
  const { sb, bb } = g.config;
  const name = (i) => (g.players[i].isHero ? 'you' : g.players[i].name);
  const now = (s) => `Right now: ${s}`;
  switch (topic) {
    case 'options': {
      if (!legal) return { title: 'Your options', body: ['It is not your turn yet.'] };
      const body = [];
      if (legal.canFold) body.push(`Fold: give up the hand. The ${hero.totalBet} chips you already put in stay in the pot; you lose nothing more.`);
      if (legal.canCheck) body.push('Check: stay in without adding chips. Possible because nobody has bet more than you this round.');
      if (legal.canCall) body.push(`Call ${legal.callAmount}: match the bet to stay in.${legal.callIsAllIn ? ' That is all your chips: you can win only as much from each opponent as you put in.' : ''}`);
      if (legal.canRaise) body.push(`${legal.isBet ? 'Bet' : 'Raise to'} ${legal.minTo}–${legal.maxTo}: ${legal.isBet ? 'open the betting; the minimum is one big blind' : `the minimum is the current bet (${g.currentBet}) plus the last raise size (${g.lastFullRaise})`}. The top of the range is all-in.`);
      else if (legal.raiseLocked) body.push('You cannot raise: the last all-in was smaller than a full raise, so the betting was not reopened for you.');
      body.push(`The pot is ${P} chips.`);
      return { title: 'Your options right now', body };
    }
    case 'button': return {
      title: 'The dealer button',
      body: [
        'The button (D) marks the nominal dealer and moves one seat to the left after every hand.',
        'After the flop the button always acts last, the best seat at the table: you see everyone else’s decision before making yours.',
        n === 2 ? 'Heads-up the button also posts the small blind and acts first before the flop.' : 'The two seats to the button’s left post the small and big blinds.',
        now(`${g.players[g.button].isHero ? 'you have' : `${g.players[g.button].name} has`} the button.`),
      ],
    };
    case 'blinds': return {
      title: 'Blinds',
      body: [
        `Forced bets that start each pot: small blind ${sb}, big blind ${bb}. Without them nobody would have a reason to bet.`,
        'Before the flop everyone must call the big blind, raise or fold. If nobody raises, the big blind may still raise when the action comes back.',
        now(`${name(g.sbIdx)} posted the small blind and ${name(g.bbIdx)} the big blind.`),
      ],
    };
    case 'pot': return {
      title: 'The pot',
      body: [
        'Every chip put in this hand. Bets made this round sit in front of each player until the round ends.',
        'When someone is all-in for less, the extra chips form a side pot that only the others can win.',
        now(`${P} chips in total.`),
      ],
    };
    case 'street': return {
      title: 'Betting rounds',
      body: [
        'Four rounds: pre-flop (two private cards each), flop (three shared cards), turn (one more) and river (one more). Then the showdown.',
        'A round ends when everyone still in has acted and put in the same amount, or is all-in.',
        now(`${STREET_LABEL[g.street]}.`),
      ],
    };
    case 'position': return {
      title: 'Position',
      body: [
        'After the flop the player left of the button acts first and the button acts last. Acting last means seeing what others do before you decide.',
        `Your seat this hand: ${roles[0]}.`,
      ],
    };
    default: return { title: 'Guide', body: [] };
  }
}

function HintDialog({ topic, game, onClose }) {
  const h = hintContent(topic, game);
  return (
    <Modal labelledBy="hl-hint-title" onClose={onClose}>
      <div className="p-4 sm:p-5 flex flex-col gap-3 overflow-y-auto">
        <div className="flex items-start justify-between gap-3">
          <h2 id="hl-hint-title" className="hl-display text-lg font-semibold flex items-center gap-2"><Lightbulb size={18} className="hl-brass" />{h.title}</h2>
          <button type="button" className="hl-btn !p-1.5" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        {h.body.map((p, i) => <p key={i} className={p.startsWith('Right now') ? 'hl-sub px-3 py-2 text-[13px]' : 'text-[14px] hl-muted'}>{p}</p>)}
        <p className="text-[12px] hl-faint">Every rule is explained in detail on the Rules page.</p>
      </div>
    </Modal>
  );
}

/* ---------- Table ---------- */

// Seat anchors on the felt in % (hero is seat 0 at the bottom; play moves clockwise = to hero's left).
const SEATS = {
  2: [{ x: 50, y: 100, ty: -38 }, { x: 50, y: 0, ty: -62 }],
  3: [{ x: 50, y: 100, ty: -38 }, { x: 22, y: 2, ty: -60 }, { x: 78, y: 2, ty: -60 }],
  4: [{ x: 50, y: 100, ty: -38 }, { x: 13, y: 18, ty: -50 }, { x: 50, y: 0, ty: -62 }, { x: 87, y: 18, ty: -50 }],
};
const BET_POS = {
  2: [{ x: 50, y: 75 }, { x: 50, y: 23 }],
  3: [{ x: 50, y: 75 }, { x: 33, y: 24 }, { x: 67, y: 24 }],
  4: [{ x: 50, y: 75 }, { x: 12, y: 45 }, { x: 50, y: 23 }, { x: 88, y: 45 }],
};
const DEALER_POS = {
  2: [{ x: 72, y: 84 }, { x: 70, y: 20 }],
  3: [{ x: 72, y: 84 }, { x: 8, y: 22 }, { x: 92, y: 22 }],
  4: [{ x: 72, y: 84 }, { x: 12, y: 57 }, { x: 66, y: 24 }, { x: 88, y: 57 }],
};

function Seat({ g, i, settings, highlightFive, onHint }) {
  const p = g.players[i];
  const roles = seatRoles(g.players.length, g.button);
  const isTurn = !g.handOver && g.toAct === i;
  const won = g.result && g.result.winners.includes(i);
  const reveal = p.isHero || (g.revealAll && !p.folded);
  const hand = g.result?.hands?.[i];
  const winAmt = g.result ? g.result.pots.filter((pt) => pt.winners.includes(i)).reduce((s, pt) => s + Math.floor(pt.amount / pt.winners.length), 0) : 0;
  const cardState = (c) => {
    if (p.folded) return 'dim';
    if (highlightFive) return highlightFive.includes(c) ? 'hl' : 'dim';
    return null;
  };
  return (
    <div className={`flex flex-col items-center gap-1 ${p.folded ? 'opacity-60' : ''}`}>
      <div className="flex gap-1">
        {p.hole.length ? p.hole.map((c, k) => <PlayingCard key={k} card={c} size={p.isHero ? 'lg' : 'sm'} faceDown={!reveal} fourColor={settings.fourColor} state={reveal ? cardState(c) : p.folded ? 'dim' : null} />)
          : [0, 1].map((k) => <PlayingCard key={k} card={null} size={p.isHero ? 'lg' : 'sm'} />)}
      </div>
      <div className="hl-panel px-2 sm:px-2.5 py-1 flex flex-col items-center min-w-[84px]" style={isTurn ? { borderColor: 'var(--brass)', boxShadow: '0 0 0 1px var(--brass)' } : won ? { borderColor: 'var(--brass)' } : undefined}>
        <div className="flex items-center gap-1.5 text-[12px] font-semibold whitespace-nowrap">
          {p.isHero ? <Users size={12} className="hl-brass" /> : <Bot size={12} className="hl-muted" />}
          <span>{p.name}</span>
          {!p.isHero && <span className="hl-faint font-medium hidden sm:inline">{ARCHETYPES[p.arch]?.short}</span>}
          <span className="rounded px-1 text-[10px] font-bold" style={{ background: '#25343c', color: '#cfd9d6' }}>{roles[i]}</span>
          {p.isHero && <HintButton topic="position" onHint={onHint} show={settings.hints} label="Position" />}
          {i === g.bbIdx && !p.isHero && <HintButton topic="blinds" onHint={onHint} show={settings.hints} label="Blinds" />}
        </div>
        {p.isHero ? (
          <div className="text-[12px] leading-4 whitespace-nowrap flex items-center gap-1.5">
            <span className="hl-mono text-[13px]">{fmtInt(p.stack)}</span>
            {isTurn ? <span className="hl-brass">· your move</span>
              : won ? <span className="hl-brass font-semibold">· wins {fmtInt(winAmt)}</span>
                : p.lastAction ? <span className="hl-muted">· {p.lastAction.text}</span> : null}
          </div>
        ) : (
          <>
            <div className="hl-mono text-[13px]">{fmtInt(p.stack)}</div>
            <div className="text-[11px] h-4 leading-4 whitespace-nowrap">
              {isTurn ? <span className="hl-pulse hl-brass">thinking…</span>
                : won ? <span className="hl-brass font-semibold">wins {fmtInt(winAmt)}{hand ? ` · ${hand.name}` : ''}</span>
                  : p.lastAction ? <span className="hl-muted">{p.lastAction.text}</span>
                    : p.allIn ? <span className="hl-muted">all-in</span> : <span>&nbsp;</span>}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function PokerTable({ g, settings, onHint, heroFive }) {
  const n = g.players.length;
  const seats = SEATS[n];
  const betPos = BET_POS[n];
  const P = g.handOver && g.result ? g.result.pots.reduce((s, pt) => s + pt.amount, 0) : potTotal(g);
  const showdownFive = g.result?.type === 'showdown' ? g.result.hands[g.result.pots[0].winners[0]]?.five || null : null;
  const five = showdownFive || heroFive;
  const boardState = (c) => (five ? (five.includes(c) ? 'hl' : 'dim') : null);
  const dealer = DEALER_POS[n][g.button];
  return (
    <div className="relative w-full px-1 hl-tablewrap">
      <div className="hl-felt hl-feltbox relative w-full mx-auto rounded-[999px] max-w-[820px]">
        <div className="absolute flex items-center gap-1.5" style={{ left: '50%', top: '33%', transform: 'translate(-50%,-50%)' }}>
          <span className="rounded-full px-2.5 py-0.5 text-[12px] font-semibold whitespace-nowrap" style={{ background: 'rgba(0,0,0,.35)', color: '#f1ead8' }}>{STREET_LABEL[g.street]} · Hand {g.handId}</span>
          <HintButton topic="street" onHint={onHint} show={settings.hints} label="Betting rounds" />
        </div>
        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 flex items-center gap-1 sm:gap-1.5">
          {[0, 1, 2, 3, 4].map((k) => <div key={k} className={g.board[k] != null ? 'hl-in' : ''}><PlayingCard card={g.board[k] ?? null} size="board" fourColor={settings.fourColor} state={g.board[k] != null ? boardState(g.board[k]) : null} /></div>)}
        </div>
        <div className="absolute flex items-center gap-1.5" style={{ left: '50%', top: '66%', transform: 'translate(-50%,-50%)' }}>
          <span className="rounded-full px-3 py-1 text-[13px] font-semibold flex items-center gap-1.5 whitespace-nowrap" style={{ background: 'rgba(0,0,0,.4)', color: '#f6efdc' }}>
            <span className="hl-chip" /> Pot <span className="hl-mono">{fmtInt(P)}</span>
          </span>
          <HintButton topic="pot" onHint={onHint} show={settings.hints} label="Pot" />
        </div>
        {g.players.map((p, i) => p.streetBet > 0 && (
          <div key={`b${i}`} className="absolute flex items-center gap-1 rounded-full px-2 py-0.5 text-[12px] font-semibold hl-mono" style={{ left: `${betPos[i].x}%`, top: `${betPos[i].y}%`, transform: 'translate(-50%,-50%)', background: 'rgba(0,0,0,.45)', color: '#f6efdc' }}>
            <span className="hl-chip" />{fmtInt(p.streetBet)}
          </div>
        ))}
        <div className="absolute flex items-center gap-1" style={{ left: `${dealer.x}%`, top: `${dealer.y}%`, transform: 'translate(-50%,-50%)' }}>
          <span className="hl-dealer" title="Dealer button">D</span>
          <HintButton topic="button" onHint={onHint} show={settings.hints} label="Dealer button" />
        </div>
        {g.players.map((p, i) => (
          <div key={p.id} className="absolute" style={{ left: `${seats[i].x}%`, top: `${seats[i].y}%`, transform: `translate(-50%, ${seats[i].ty}%)` }}>
            <Seat g={g} i={i} settings={settings} onHint={onHint} highlightFive={p.isHero ? five : g.result?.type === 'showdown' && !p.folded ? five : null} />
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------- Action area ---------- */

function showdownStory(g) {
  const r = g.result;
  if (!r) return null;
  if (r.type === 'fold') {
    const w = g.players[r.winners[0]];
    return w.isHero ? 'Everyone else folded, so you win without showing your cards.' : `${w.name} wins because everyone else folded. No cards are shown.`;
  }
  const hero = g.players[0];
  if (hero.folded) return null;
  const mine = r.hands[0];
  const others = g.players.filter((p) => !p.isHero && !p.folded);
  if (!others.length) return null;
  const best = others.reduce((a, b) => (r.hands[b.id].score > r.hands[a.id].score ? b : a));
  const cmp = compareHands(mine.score, r.hands[best.id].score);
  return `Your ${mine.desc} vs ${best.name}’s ${r.hands[best.id].desc}. ${cmp.reason}`;
}

function ActionLog({ g }) {
  const groups = [];
  for (const e of g.log) {
    const label = STREET_LABEL[e.street] || 'Showdown';
    if (!groups.length || groups[groups.length - 1].label !== label) groups.push({ label, items: [] });
    groups[groups.length - 1].items.push(e);
  }
  return (
    <div className="flex flex-col gap-2 max-h-80 overflow-y-auto pr-1">
      {groups.map((gr, i) => (
        <div key={i} className="flex flex-col gap-0.5">
          <div className="hl-label">{gr.label}</div>
          {gr.items.map((e, k) => (
            <div key={k} className={`text-[13px] ${e.kind === 'win' ? 'font-semibold' : e.who === 0 ? '' : 'hl-muted'}`}>
              {e.kind === 'deal' ? <span className="flex flex-wrap items-center gap-1">{e.cards.map((c) => <span key={c} className="hl-mono rounded px-1" style={{ background: '#fbf8f1', color: ['#0f172a', '#dc2626', '#1d4ed8', '#15803d'][c & 3] }}>{cardText(c)}</span>)}<span className="hl-muted text-[12px]">pot {fmtInt(e.pot)}</span></span> : e.text}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/* ---------- The analysis pop-up ---------- */

function Step({ n, title, children }) {
  return (
    <li className="grid gap-x-3" style={{ gridTemplateColumns: '26px minmax(0,1fr)' }}>
      <span className="hl-step" aria-hidden="true">{n}</span>
      <div className="flex flex-col gap-1 min-w-0">
        <div className="font-semibold text-[14px] leading-[26px]">{title}</div>
        <div className="text-[13px] hl-muted flex flex-col gap-1">{children}</div>
      </div>
    </li>
  );
}
const Strong = ({ children }) => <strong style={{ color: 'var(--text)' }} className="hl-num">{children}</strong>;

function MentalMathSteps({ an, mm, fourColor }) {
  const s = an.snap;
  const steps = [];
  const opp = s.opps.length === 1 ? s.opps[0].name : 'the other players';
  steps.push(
    <Step key="hand" n={steps.length + 1} title="What you had">
      {an.hand ? (
        <div className="flex flex-wrap items-center gap-2"><Cards cards={an.hand.five} fourColor={fourColor} state="hl" /><span><Strong>{an.hand.desc}</Strong>{an.hand.holeUsed === 0 ? ' (the board plays)' : ''}</span></div>
      ) : (
        <div className="flex flex-wrap items-center gap-2"><Cards cards={s.hero} fourColor={fourColor} /><span><Strong>{friendlyClass(an.pre.cls)}</Strong> ({an.pre.name}): {handRankText(an.pre.cls)}; {mm.tier.label.toLowerCase()} {s.numPlayers === 2 ? 'heads-up' : `with ${s.numPlayers} players`}.</span></div>
      )}
      {mm.outs && <span>Draws: {mm.outs.draws.map((d) => `${d.name.toLowerCase()} (${d.n})`).join(', ')}.</span>}
    </Step>,
  );
  if (mm.price) {
    const p = mm.price;
    steps.push(
      <Step key="price" n={steps.length + 1} title="The price (pot odds)">
        <span>Call <Strong>{fmtInt(p.C)}</Strong> to win a pot of <Strong>{fmtInt(p.pot)}</Strong>: {fmtInt(p.C)} ÷ ({fmtInt(p.pot)} + {fmtInt(p.C)}) = <Strong>{fmtPct(p.needed)}</Strong>. You need to win at least that often.</span>
        {p.shortcut != null && <span>Shortcut: a {p.betWord} bet always asks for {fmtPct(p.shortcut, 0)}.</span>}
        <span className="hl-faint">As odds: {p.ratio.toFixed(1)} to 1.</span>
      </Step>,
    );
  } else {
    steps.push(
      <Step key="price" n={steps.length + 1} title="The price">
        <span>Nothing to call, so checking was free. The question was whether to bet: do worse hands call, or do better hands fold?</span>
      </Step>,
    );
  }
  if (mm.outs) {
    const o = mm.outs;
    steps.push(
      <Step key="outs" n={steps.length + 1} title="Outs and the Rule of 2 and 4">
        <span><Strong>{o.N}</Strong> unseen card{o.N === 1 ? '' : 's'} improve{o.N === 1 ? 's' : ''} you{o.overlap > 0 ? ` (${o.overlap} counted in two draws, so counted once)` : ''}.</span>
        <span>Next card: {o.N} × 2 ≈ <Strong>{fmtPct(o.next.rule, 0)}</Strong> <span className="hl-faint">(exact {fmtPct(o.next.exact)} = {o.N}/{o.unseen})</span></span>
        {o.river && <span>By the river: {o.N} × 4 ≈ <Strong>{fmtPct(o.river.rule, 0)}</Strong> <span className="hl-faint">(exact {fmtPct(o.river.exact)})</span>. Use this only if you will see both cards{o.allIn ? ', which you will: someone is all-in' : ''}.</span>}
      </Step>,
    );
  }
  steps.push(
    <Step key="equity" n={steps.length + 1} title="Your chance to win (equity)">
      {Math.abs(mm.equity.E - mm.equity.raw) < 0.005
        ? <span>Against any two cards: <Strong>{fmtPct(mm.equity.E, 0)}</Strong>.</span>
        : <span>Against the hands {opp} likely has: <Strong>{fmtPct(mm.equity.E, 0)}</Strong>. <span className="hl-faint">Against any two cards: {fmtPct(mm.equity.raw, 0)}.</span></span>}
      {mm.read && !mm.read.acted && <span>{mm.read.name} has not acted yet, so they could hold any two cards.</span>}
      {mm.read && mm.read.acted && (
        <span>
          {mm.read.name} plays {mm.read.arch.short === 'TAG' ? 'tight and aggressive' : mm.read.arch.name.toLowerCase()}; their actions point to about <Strong>{fmtPct(mm.read.pct, 0)}</Strong> of all hands
          {mm.read.pairPlus != null ? <>, and <Strong>{fmtPct(mm.read.pairPlus, 0)}</Strong> of those have a pair or better.</> : '.'}
        </span>
      )}
      {!an.hand && <span className="hl-faint">Before the flop there are no outs to count: think in starting-hand strength and how strong their action is.</span>}
    </Step>,
  );
  if (mm.verdict) {
    steps.push(
      <Step key="compare" n={steps.length + 1} title="Compare">
        <span><Strong>{fmtPct(mm.equity.E, 0)}</Strong> {mm.verdict.profitable ? '>' : '<'} <Strong>{fmtPct(mm.price.needed, 0)}</Strong> needed, so continuing {mm.verdict.profitable ? 'makes' : 'loses'} money on average{mm.verdict.profitable ? '' : ' unless you expect to win a lot more on later streets'}.</span>
        {mm.bet && <span className="hl-faint">Raising to {mm.bet.to}: about {fmtPct(mm.bet.f, 0)} of their hands fold; when called you win {fmtPct(mm.bet.E_called, 0)}.</span>}
      </Step>,
    );
  } else if (mm.bet) {
    steps.push(
      <Step key="bet" n={steps.length + 1} title="If you bet">
        <span>{mm.bet.label}: about <Strong>{fmtPct(mm.bet.f, 0)}</Strong> of their hands fold, and when called you win <Strong>{fmtPct(mm.bet.E_called, 0)}</Strong>.</span>
        <span>{mm.bet.E_called >= 0.5 ? 'You beat most hands that call: that is a value bet.' : 'You are behind the hands that call, so the bet works mainly by making better hands fold.'} As a pure bluff it would need folds {fmtPct(mm.bet.bluffNeed, 0)} of the time (bet ÷ (pot + bet)).</span>
      </Step>,
    );
  }
  return <ol className="flex flex-col gap-4">{steps}</ol>;
}

function equityMethodText(an) {
  const s = an.snap;
  const U = 52 - 2 - s.board.length;
  if (an.multi) return `Monte Carlo: ${fmtInt(an.range.trials)} simulated deals, each giving every opponent a hand from their range and completing the board.`;
  const t = an.table;
  if (s.board.length === 5) return `Exact: compared with every one of the C(${U},2) = ${fmtInt(nCr(U, 2))} possible opponent hands.`;
  if (s.board.length === 4) return `Exact: ${fmtInt(nCr(U, 2))} opponent hands × ${U - 2} river cards = ${fmtInt(t.trials)} showdowns.`;
  if (s.board.length === 3) return `Monte Carlo: ${t.perCombo} random turn-and-river runouts for each of the ${fmtInt(t.live.length)} possible opponent hands (${fmtInt(t.trials)} deals).`;
  return `Monte Carlo: ${t.perCombo} random boards for each of the ${fmtInt(t.live.length)} possible opponent hands (${fmtInt(t.trials)} deals).`;
}

function BreakdownEquity({ an }) {
  const s = an.snap;
  const Col = ({ title, sub, e }) => (
    <div className="hl-sub p-3 flex flex-col gap-2 min-w-0">
      <div className="flex flex-col"><span className="hl-label">{title}</span><span className="text-[12px] hl-muted">{sub}</span></div>
      <div className="flex flex-col"><span className="hl-display text-[26px] font-semibold hl-num leading-tight">{fmtPct(e.E)}</span><span className="text-[12px] hl-muted">equity · {e.se > 0 ? `± ${(e.se * 100).toFixed(2)} pts` : 'exact'}</span></div>
      <WTLBar win={e.win} tie={e.tie} lose={e.lose} />
    </div>
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Col title="Against any hand" sub={s.opps.length === 1 ? 'a uniformly random hand' : `${s.opps.length} random hands`} e={an.raw} />
        <Col title="Against their likely hands" sub={an.oppRanges.map((r) => `${r.name}: ${fmtPct(r.stats.pct, 0)} of hands`).join(', ')} e={an.range} />
      </div>
      <Formula><Vr>E</Vr> = P(win) + ½ P(tie) = {fmtPct(an.range.win, 1)} + ½ × {fmtPct(an.range.tie, 1)} = <strong>{fmtPct(an.range.E, 1)}</strong></Formula>
      <p className="text-[13px] hl-muted">{equityMethodText(an)} Equity assumes every remaining card is dealt with no more betting.</p>
    </div>
  );
}

function BreakdownPrice({ an }) {
  const { pot, snap: s } = an;
  if (pot.C === 0) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-[13px] hl-muted">Nothing to call. This is the price each bet would give the opponent, and how often a pure bluff must work.</p>
        <table className="hl-table hl-num">
          <thead><tr><th>Bet</th><th>Their price</th><th>Bluff needs folds</th></tr></thead>
          <tbody>
            {s.sizes.map((z) => {
              const Bh = z.to - s.heroStreetBet;
              return <tr key={z.key}><td className="hl-mono">{z.label} ({Bh})</td><td className="hl-mono">{fmtPct(Bh / (s.P + 2 * Bh))}</td><td className="hl-mono">{fmtPct(Bh / (s.P + Bh))}</td></tr>;
            })}
          </tbody>
        </table>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <Formula>Pot odds = <Frac n={<Vr>C</Vr>} d={<><Vr>P</Vr> + <Vr>C</Vr></>} /> = <Frac n={fmtInt(pot.C)} d={`${fmtInt(pot.Peff)} + ${fmtInt(pot.C)}`} /> = <strong>{fmtPct(pot.potOdds, 1)}</strong></Formula>
      <p className="text-[13px] hl-muted"><Vr>P</Vr> = {fmtInt(pot.P)} is the pot including the bet ({fmtInt(pot.P0)} before it + {fmtInt(pot.B)}), <Vr>C</Vr> = {fmtInt(pot.C)} is your call.{pot.uncalled > 0 ? ` You can only call ${pot.C}, so ${fmtInt(pot.uncalled)} of the bet would be returned and the pot you play for is ${fmtInt(pot.Peff)}.` : ''}</p>
      {pot.mdf != null && (
        <>
          <Formula>MDF = <Frac n={<Vr>P0</Vr>} d={<><Vr>P0</Vr> + <Vr>B</Vr></>} /> = <Frac n={fmtInt(pot.P0)} d={`${fmtInt(pot.P0)} + ${fmtInt(pot.B)}`} /> = <strong>{fmtPct(pot.mdf, 0)}</strong></Formula>
          <p className="text-[13px] hl-muted">Minimum defence frequency: across all the hands you could hold here, you should continue with about this share, or the bettor profits by betting anything. It guides your overall strategy; for this one hand, the price comparison decides.</p>
        </>
      )}
    </div>
  );
}

function BreakdownBets({ an }) {
  const s = an.snap;
  const E = an.range.E;
  const bets = an.actions.filter((a) => a.model);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col">
        {an.actions.find((a) => a.type === 'fold') && <Formula>EV(Fold) = <strong>0</strong></Formula>}
        {an.actions.find((a) => a.type === 'check') && <Formula>EV(Check) = <Vr>E</Vr> × <Vr>P</Vr> = {E.toFixed(3)} × {fmtInt(s.P)} = <strong>{fmtSigned(E * s.P)}</strong></Formula>}
        {an.actions.find((a) => a.type === 'call') && <Formula>EV(Call) = <Vr>E</Vr> × (<Vr>P</Vr> + <Vr>C</Vr>) − <Vr>C</Vr> = {E.toFixed(3)} × {fmtInt(an.pot.Peff + s.C)} − {fmtInt(s.C)} = <strong>{fmtSigned(E * (an.pot.Peff + s.C) - s.C)}</strong></Formula>}
      </div>
      {bets.length > 0 && (
        <>
          <Formula>EV({s.legal.isBet ? 'Bet' : 'Raise'}) = <Vr>f</Vr> × <Vr>P</Vr> + (1 − <Vr>f</Vr>) × [<Vr>E</Vr><sub>called</sub> × pot if called − chips you add]</Formula>
          <div className="overflow-x-auto">
            <table className="hl-table hl-num">
              <thead><tr><th>Size</th><th>They fold (f)</th><th>You win if called</th><th className="text-right">EV</th></tr></thead>
              <tbody>
                {bets.map((b) => (
                  <tr key={b.key}><td className="hl-mono">{b.sizeLabel} · {b.to}</td><td className="hl-mono">{fmtPct(b.model.f, 0)}</td><td className="hl-mono">{fmtPct(b.model.E_called, 0)}</td><td className="hl-mono text-right">{fmtSigned(b.ev)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-[12px] hl-faint">f comes from {s.opps.length === 1 ? `${s.opps[0].name}’s` : 'each opponent’s'} playing style applied to the hands they can still have. EV here counts chips from this decision to showdown, assumes no later bets and treats an opponent raise as a call{an.multi ? '; with several opponents, folds are treated as independent and one caller is assumed' : ''}.</p>
        </>
      )}
    </div>
  );
}

function BreakdownOuts({ an, fourColor }) {
  const d = an.draws;
  if (!d) return <p className="text-[13px] hl-muted">{an.snap.board.length === 0 ? 'Outs are counted after the flop.' : 'No cards to come on the river, so no outs.'}</p>;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-[13px] hl-muted">An out is an unseen card that improves your hand type using at least one of your own cards.</p>
      {d.draws.length === 0 && <p className="text-[13px] hl-muted">No single card improves your hand.</p>}
      {d.draws.map((dr) => (
        <div key={dr.id} className="hl-sub p-3 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2"><span className="font-semibold text-[14px]">{dr.name}</span><span className="hl-mono text-[13px]">{dr.outs.length}</span></div>
          <p className="text-[12px] hl-muted">{dr.note}</p>
          <div className="flex flex-wrap gap-1">{dr.outs.map((c) => <PlayingCard key={c} card={c} size="xs" fourColor={fourColor} state={d.outMap.get(c).length > 1 ? 'hl' : null} title={`${cardText(c)}: ${d.outMap.get(c).join(' + ')}`} />)}</div>
        </div>
      ))}
      {d.overlap > 0 && <p className="text-[13px] hl-muted">{d.naiveCount} outs listed, but {d.overlap} card{d.overlap > 1 ? 's' : ''} (highlighted) complete two draws at once: <Strong>{d.outs.length} unique outs</Strong>.</p>}
      {d.warnings.size > 0 && (
        <p className="text-[13px] hl-muted">Careful with {[...d.warnings].map(([c]) => cardText(c)).join(' ')}: {[...new Set([...d.warnings.values()].flat())].join('; ')}. Such outs may also help the opponent.</p>
      )}
      {d.backdoors.map((b) => <p key={b.id} className="text-[13px] hl-muted"><Strong>{b.name}</Strong>: {b.note} About {fmtPct(b.prob, 1)}.</p>)}
    </div>
  );
}

function BreakdownRange({ an }) {
  const s = an.snap;
  const dead = [...s.hero, ...s.board];
  return (
    <div className="flex flex-col gap-4">
      <p className="text-[13px] hl-muted">Each opponent starts on all 1,326 possible hands. Every action re-weights each hand by how likely this playing style is to take that action with it.</p>
      {an.oppRanges.map((o) => {
        const comp = rangeComposition(o.weights, s.board, dead);
        return (
          <div key={o.idx} className="flex flex-col gap-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="font-semibold">{o.name} · {ARCHETYPES[o.arch].name}</span>
              <span className="text-[13px]"><span className="hl-mono">{fmtPct(o.stats.pct, 0)}</span> <span className="hl-muted">of hands</span></span>
            </div>
            <RangeGrid classAvg={o.stats.classAvg} classN={o.stats.classN} />
            <div className="flex flex-col gap-1.5">
              <span className="hl-label">How the range narrowed</span>
              {o.log.map((h, i) => (
                <div key={i} className="grid items-center gap-2 text-[12px]" style={{ gridTemplateColumns: 'minmax(0,1fr) 6rem 3rem' }}>
                  <span className="hl-muted">{h.label}</span>
                  <span className="h-2" style={{ width: `${Math.max(2, h.pct * 100)}%`, background: 'var(--brass)', borderRadius: '0 4px 4px 0' }} />
                  <span className="hl-mono text-right">{fmtPct(h.pct, 0)}</span>
                </div>
              ))}
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="hl-label">{s.board.length ? 'What the range holds on this board' : 'Range make-up'}</span>
              {comp.map((c) => (
                <div key={c.label} className="grid items-center gap-2 text-[12px]" style={{ gridTemplateColumns: 'minmax(0,1fr) 6rem 3rem' }}>
                  <span className="hl-muted">{c.label}</span>
                  <span className="h-2" style={{ width: `${Math.max(1, c.share * 100)}%`, background: 'var(--brass)', borderRadius: '0 4px 4px 0' }} />
                  <span className="hl-mono text-right">{fmtPct(c.share, 0)}</span>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

const BREAKDOWN_TABS = [
  { key: 'equity', label: 'Equity', icon: Percent },
  { key: 'price', label: 'Price', icon: Scale },
  { key: 'bets', label: 'EV maths', icon: Sigma },
  { key: 'outs', label: 'Outs', icon: Layers },
  { key: 'range', label: 'Range', icon: Grid3x3 },
];

/* ---------- Long-form pages: shared layout ---------- */

function Page({ title, intro, sections, children }) {
  const go = (id) => { const el = document.getElementById(id); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  return (
    <div className="mx-auto w-full max-w-[1100px] grid gap-6 lg:grid-cols-[220px_minmax(0,1fr)] items-start">
      <nav className="hl-panel p-3 flex lg:flex-col gap-1 overflow-x-auto lg:sticky lg:top-3" aria-label={`${title} sections`}>
        {sections.map((s) => <button key={s.id} type="button" className="text-left text-[13px] px-2 py-1.5 rounded-md hl-muted whitespace-nowrap hover:bg-[#1f2e36]" onClick={() => go(s.id)}>{s.label}</button>)}
      </nav>
      <div className="flex flex-col gap-5 min-w-0">
        <header className="flex flex-col gap-2">
          <h2 className="hl-display text-[26px] sm:text-[30px] font-extrabold leading-tight">{title}</h2>
          <p className="text-[15px] hl-muted max-w-[68ch]">{intro}</p>
        </header>
        {children}
      </div>
    </div>
  );
}
function Block({ id, title, icon: Icon, children }) {
  return (
    <section id={id} className="hl-panel p-4 sm:p-6 flex flex-col gap-3 scroll-mt-4">
      <h2 className="hl-display text-[20px] font-semibold flex items-center gap-2">{Icon && <Icon size={19} className="hl-brass" />}{title}</h2>
      <div className="hl-prose flex flex-col gap-3 max-w-[72ch]">{children}</div>
    </section>
  );
}
function Callout({ children, title }) {
  return <div className="hl-sub px-4 py-3 text-[14px] flex flex-col gap-1">{title && <span className="font-semibold">{title}</span>}<div className="hl-muted">{children}</div></div>;
}
function Tag({ level }) {
  const map = { essential: ['Use every hand', 'var(--brass)'], important: ['Use often', '#9fb0ac'], know: ['Good to know', '#6f817d'], skip: ['Skip for now', '#4b5b60'] };
  const [label, c] = map[level];
  return <span className="inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap" style={{ border: `1px solid ${c}`, color: level === 'essential' ? 'var(--brass)' : 'var(--muted)' }}>{label}</span>;
}

/* ---------- Guide: thinking and mental maths ---------- */

const GUIDE_SECTIONS = [
  { id: 'g-idea', label: 'The one idea' },
  { id: 'g-matters', label: 'What matters' },
  { id: 'g-routine', label: 'The 5-step routine' },
  { id: 'g-price', label: 'The price (pot odds)' },
  { id: 'g-outs', label: 'Outs, Rule of 2 & 4' },
  { id: 'g-made', label: 'With a made hand' },
  { id: 'g-betting', label: 'Value bets and bluffs' },
  { id: 'g-preflop', label: 'Before the flop' },
  { id: 'g-opponents', label: 'Reading opponents' },
  { id: 'g-ev', label: 'EV: the scoreboard' },
  { id: 'g-glossary', label: 'Glossary' },
];

const COMMON_DRAWS = [
  ['Flush draw', 9, 'four cards of one suit'],
  ['Open-ended straight draw', 8, 'e.g. 8-7 on a 9-6-2 board'],
  ['Flush draw + open-ended', 15, 'both at once (the shared cards counted once)'],
  ['Flush draw + gutshot', 12, ''],
  ['Pair + flush draw', 14, 'flush (9), trips (2) or pairing your other card (3)'],
  ['Two overcards', 6, 'both your cards above the board'],
  ['One pair → two pair or trips', 5, 'pair your kicker (3) or hit trips (2)'],
  ['Gutshot (inside straight)', 4, 'one rank fills the gap'],
  ['Pocket pair → set', 2, ''],
];

const GLOSSARY = [
  ['Equity', 'essential', 'Your share of the pot if all cards were dealt now: how often you win (plus half your ties).'],
  ['Pot odds (the price)', 'essential', 'How often you must win for a call to break even: call ÷ (pot + call).'],
  ['Outs', 'essential', 'Unseen cards that would give you the best hand.'],
  ['Rule of 2 and 4', 'essential', 'Outs × 2 ≈ chance of hitting on the next card; outs × 4 ≈ chance by the river.'],
  ['Position', 'essential', 'Your place in the order of action. Acting last after the flop is a big advantage.'],
  ['Kicker', 'essential', 'A card that is not part of your pair, trips or quads but still counts toward the best five. It breaks ties.'],
  ['Range', 'important', 'All the hands an opponent could have, given how they have played.'],
  ['Value bet', 'important', 'A bet made because worse hands will call it.'],
  ['Bluff', 'important', 'A bet with a weak hand to make better hands fold.'],
  ['Semi-bluff', 'important', 'A bet with a draw: you win if they fold now, or if you hit later.'],
  ['Fold equity', 'important', 'The extra value from the chance that your bet makes the opponent fold.'],
  ['Implied odds', 'important', 'Chips you expect to win on later streets if you hit, which make a call slightly below the price still worthwhile.'],
  ['Reverse implied odds', 'know', 'The opposite: when you hit a weak version of your hand, you can lose more later (e.g. a low flush).'],
  ['Expected value (EV)', 'know', 'The average chips a decision wins or loses if you could repeat it many times. The app measures every move by it.'],
  ['Dominated hand', 'know', 'A hand sharing a card with a better one (A-Q against A-K). It wins only about a quarter of the time.'],
  ['Nuts', 'know', 'The best possible hand on this board.'],
  ['Board texture', 'know', 'How connected and suited the board is. "Wet" boards give many draws; "dry" ones few.'],
  ['C-bet', 'know', 'A continuation bet: the pre-flop raiser bets again on the flop.'],
  ['Check-raise', 'know', 'Checking, then raising when someone bets. Usually a strong hand or a strong draw.'],
  ['Effective stack', 'know', 'The smaller of your stack and your opponent’s: the most either of you can win or lose.'],
  ['SPR (stack-to-pot ratio)', 'know', 'Effective stack ÷ pot. Low SPR (under ~3): one pair is often worth all your chips. High: be careful with one pair.'],
  ['Variance', 'know', 'The luck in short-term results. A good decision can lose; judge decisions by EV, not by outcome.'],
  ['MDF (minimum defence frequency)', 'skip', 'How often you must continue against a bet so the bettor cannot profit by bluffing every hand. A strategy idea, not an in-hand calculation.'],
  ['Blockers', 'skip', 'Cards you hold that make some opponent hands impossible (holding the A♥ means nobody else has the nut heart flush).'],
  ['GTO', 'skip', '"Game-theory optimal": an unexploitable strategy computed by solvers. Not needed to beat these opponents.'],
];

const ADJUSTMENTS = [
  ['tag', 'Plays few hands and bets them hard. Folds weak hands when you push back.', 'Respect their raises. Take pots when they check. Do not call big bets with marginal hands.'],
  ['lag', 'Plays many hands and bets and bluffs often.', 'Call down more with decent hands and let them bluff. Re-raise your strong hands.'],
  ['lp', 'Calls too much, rarely raises.', 'Value-bet more hands, bluff rarely. When they finally raise, believe them.'],
  ['station', 'Almost never folds.', 'Never bluff. Bet your good hands, and bet bigger. Thin value bets (top pair, weak kicker) are profitable.'],
  ['nit', 'Waits for premium hands.', 'Steal their blinds and bet when they check. Fold when they bet or raise big.'],
];

function GuideView({ settings }) {
  const [matchups, setMatchups] = useState(null);
  useEffect(() => {
    const t = setTimeout(() => setMatchups(PREFLOP_MATCHUPS.map(([a, b, label, note]) => ({ a, b, label, note, eq: headsUpPreflopEquity(a, b) }))), 30);
    return () => clearTimeout(t);
  }, []);
  const priceRows = [[0.25, '¼ pot'], [1 / 3, '⅓ pot'], [0.5, '½ pot'], [2 / 3, '⅔ pot'], [0.75, '¾ pot'], [1, 'Pot'], [1.5, '1.5× pot'], [2, '2× pot']];
  const tierShade = { premium: 1, strong: 0.72, playable: 0.46, marginal: 0.24, weak: 0.07 };
  return (
    <Page title="How to think through a hand" sections={GUIDE_SECTIONS}
      intro="A practical guide to the few numbers that drive good poker decisions, how to estimate them in your head in a few seconds, and which terms you can safely ignore. After each move in Play, the pop-up repeats these same steps with the exact numbers so you can check yourself.">
      <Block id="g-idea" title="The one idea behind every decision" icon={Lightbulb}>
        <p>Every poker decision is a bet against a price. When you call, you pay chips for a chance to win the pot. <strong>If your chance of winning is bigger than the price, the call makes money over time</strong>, even though you will lose many individual hands.</p>
        <Callout title="Example">
          The pot is 100 and your opponent bets 50. To call you put in 50, and the pot you are playing for becomes 100 + 50 + 50 = 200. You need to win more than 50 ÷ 200 = <strong>25%</strong> of the time. If your hand wins one time in three (33%), then over 100 such spots you pay 100 × 50 = 5,000 chips and collect 33 × 200 = 6,600: a profit of 1,600 even though you lost 67 of them.
        </Callout>
        <p>Everything below is a way to estimate those two numbers, <strong>the price</strong> and <strong>your chance</strong>, in your head.</p>
      </Block>

      <Block id="g-matters" title="What matters, and what you can skip" icon={ListChecks}>
        <p>Poker has a lot of jargon. Only a handful of ideas drive most decisions; the rest refine them. The labels below are used throughout this guide.</p>
        <div className="overflow-x-auto">
          <table className="hl-table">
            <thead><tr><th>Idea</th><th>In plain words</th><th>How much</th></tr></thead>
            <tbody>
              {[
                ['Pot odds', 'The price: how often you must win to call.', 'essential'],
                ['Equity', 'Your chance to win the hand.', 'essential'],
                ['Outs', 'Cards that would make your hand best.', 'essential'],
                ['Position', 'Who acts last. Acting last is worth chips.', 'essential'],
                ['Ranges', 'What the opponent could have, from how they played.', 'important'],
                ['Value vs. bluff', 'Why you are betting: to get called by worse, or to fold out better.', 'important'],
                ['Implied odds', 'Extra chips you can win later when you hit.', 'important'],
                ['Expected value', 'The scoreboard. The app calculates it for you.', 'know'],
                ['SPR, board texture', 'Context that shifts how strong a hand needs to be.', 'know'],
                ['MDF, blockers, GTO', 'Advanced theory. Not needed to beat these opponents.', 'skip'],
              ].map(([a, b, l]) => <tr key={a}><td className="font-semibold" style={{ color: 'var(--text)' }}>{a}</td><td className="hl-muted">{b}</td><td><Tag level={l} /></td></tr>)}
            </tbody>
          </table>
        </div>
      </Block>

      <Block id="g-routine" title="The 5-step routine for every decision" icon={Target}>
        <ol className="flex flex-col gap-3">
          {[
            ['What do I have?', 'Name your hand (pair of Kings, flush draw, nothing). Is it likely the best right now, or are you drawing to improve?'],
            ['What do they probably have?', 'Their actions are information. A raise or a big bet usually means a strong hand or a strong draw. Checking usually means weak or medium. Their style matters: a calling station bets only good hands; a loose-aggressive player bluffs often.'],
            ['What is my chance?', 'Drawing: count your outs and multiply by 2 for one card or 4 for two. Ahead: estimate the share of their likely hands you beat. Neither is exact; within 5 to 10 points is good enough.'],
            ['What is the price?', 'Facing a bet: call ÷ (pot + call), where the pot includes their bet. Use the shortcut table below. Nothing to call: the question becomes whether betting gains more than checking.'],
            ['Decide.', 'Chance above the price: call, or raise if you are strong. Chance below the price: fold, unless you will win a lot more later (implied odds). Nobody bet: bet when worse hands will call or better hands will fold; otherwise check.'],
          ].map(([t, d], i) => (
            <li key={t} className="grid gap-x-3" style={{ gridTemplateColumns: '26px minmax(0,1fr)' }}><span className="hl-step">{i + 1}</span><div><strong className="leading-[26px]">{t}</strong><p>{d}</p></div></li>
          ))}
        </ol>
        <Callout>Do it in this order every time, then compare with the pop-up after your move: it shows each of these numbers worked out exactly.</Callout>
      </Block>

      <Block id="g-price" title="The price: pot odds" icon={Scale}>
        <Formula>you need to win = <Frac n="what you call" d="pot (including their bet) + what you call" /></Formula>
        <p>The bigger the bet compared with the pot, the more often you need to win. You rarely need to compute it: bets come in a few standard sizes, and each size always asks for the same share.</p>
        <div className="overflow-x-auto">
          <table className="hl-table hl-num">
            <thead><tr><th>They bet</th><th>Example (pot 100)</th><th>You need</th><th>Odds</th></tr></thead>
            <tbody>
              {priceRows.map(([f, label]) => (
                <tr key={label}><td style={{ color: 'var(--text)' }}>{label}</td><td className="hl-mono hl-muted">call {Math.round(100 * f)} to win {Math.round(100 + 100 * f)}</td><td className="hl-mono" style={{ color: 'var(--text)' }}>{fmtPct(f / (1 + 2 * f), 0)}</td><td className="hl-mono hl-muted">{((1 + f) / f).toFixed(1)} : 1</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <Callout title="Memorise three">Half pot → <strong>25%</strong>. Two-thirds pot → about <strong>30%</strong>. Pot → <strong>33%</strong>. Even a huge bet never asks for more than 50%.</Callout>
        <p>Before the flop the same rule applies. On the button heads-up you have posted 5 and the big blind is 10: calling 5 more to play for a pot of 20 needs only 5 ÷ 20 = 25%. That is why you can play many hands there.</p>
      </Block>

      <Block id="g-outs" title="Your chance when drawing: outs and the Rule of 2 and 4" icon={Layers}>
        <p>An <strong>out</strong> is an unseen card that would give you the best hand. Count them, then:</p>
        <ul className="list-disc pl-5 flex flex-col gap-1">
          <li><strong>Outs × 2</strong> ≈ your chance on the <strong>next card</strong>.</li>
          <li><strong>Outs × 4</strong> ≈ your chance by the <strong>river</strong>, when two cards are still to come and you will see both.</li>
        </ul>
        <p>Why it works: after the flop 47 cards are unseen, so each out is about 1/47 ≈ 2% per card. Your opponent’s cards are unknown, so they count as unseen too.</p>
        <div className="overflow-x-auto">
          <table className="hl-table hl-num">
            <thead><tr><th>Draw (on the flop)</th><th>Outs</th><th>Next card</th><th>By the river</th></tr></thead>
            <tbody>
              {COMMON_DRAWS.map(([name, n, note]) => {
                const next = n / 47, river = 1 - nCr(47 - n, 2) / nCr(47, 2);
                return (
                  <tr key={name}>
                    <td><span style={{ color: 'var(--text)' }}>{name}</span>{note && <div className="text-[12px] hl-faint">{note}</div>}</td>
                    <td className="hl-mono" style={{ color: 'var(--text)' }}>{n}</td>
                    <td className="hl-mono">{fmtPct(next, 0)} <span className="hl-faint">(×2: {2 * n}%)</span></td>
                    <td className="hl-mono">{fmtPct(river, 0)} <span className="hl-faint">(×4: {4 * n}%)</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <Callout title="Which multiplier?">
          Facing a bet on the flop with chips still behind, you only know you will see the turn: use <strong>× 2</strong>. If you or the opponent are all-in, you will see both cards: use <strong>× 4</strong>. On the turn there is one card left: always × 2. With more than 8 outs, × 4 overshoots a little: subtract the outs above 8 (15 outs: 60 − 7 = 53%; exact 54%).
        </Callout>
        <p><strong>Count each card once.</strong> With a flush draw and an open-ended straight draw, two of the straight cards are also flush cards: 9 + 8 − 2 = 15 outs, not 17.</p>
        <p><strong>Discount dirty outs.</strong> A card that completes your straight but puts a third suited card on the board may give someone a flush. A card that pairs the board can give an opponent a full house.</p>
        <p><strong>Why the app’s equity can look better than × 2.</strong> The equity in the pop-up assumes all remaining cards are dealt with no more betting. Facing a bet on the flop, it counts the river too, so it flatters draws a little. If the turn misses and they bet again, you will often have to fold. What makes these calls work anyway is <strong>implied odds</strong>: when you do hit, you usually win more chips later.</p>
      </Block>

      <Block id="g-made" title="When you have a made hand" icon={Eye}>
        <p>Outs are for drawing hands. With a pair or better, the question is different: <strong>of the hands this opponent would play this way, how many do I beat?</strong></p>
        <ul className="list-disc pl-5 flex flex-col gap-1">
          <li><strong>Very strong</strong> (two pair, a set, a straight or better): you beat almost everything that bets or calls. Bet and raise.</li>
          <li><strong>Strong</strong> (top pair with a good kicker, an overpair): usually best against one opponent, but be careful against big raises.</li>
          <li><strong>Medium</strong> (top pair weak kicker, middle pair): good enough to call a small bet or check; rarely good enough to call several big ones.</li>
          <li><strong>Weak</strong> (bottom pair, Ace-high): wins at showdown sometimes, but fold to real pressure.</li>
        </ul>
        <p>Read their action. A raise is stronger than a bet; a check-raise is very strong; a big bet on the river from a passive player almost never is a bluff. Every time you see their cards, ask whether their actions matched.</p>
        <p>Before the flop, these are the matchups to know. Each figure is the first hand’s chance to win if both players go all-in now:</p>
        <div className="flex flex-col gap-2">
          {!matchups && <p className="text-[13px] hl-faint">Simulating matchups…</p>}
          {matchups && matchups.map((m) => (
            <div key={m.label} className="hl-sub px-3 py-2 grid items-center gap-3" style={{ gridTemplateColumns: 'auto minmax(0,1fr) auto' }}>
              <span className="flex items-center gap-1"><Cards cards={parseCards(m.a)} fourColor={settings.fourColor} /><span className="text-[11px] hl-faint px-1">vs</span><Cards cards={parseCards(m.b)} fourColor={settings.fourColor} /></span>
              <span className="min-w-0"><span className="text-[14px] font-semibold" style={{ color: 'var(--text)' }}>{m.label}</span><span className="block text-[12px] hl-muted">{m.note}</span></span>
              <span className="hl-mono text-[15px]" style={{ color: 'var(--text)' }}>{fmtPct(m.eq.E, 0)}</span>
            </div>
          ))}
          {matchups && <p className="text-[12px] hl-faint">Computed with the app’s own evaluator ({fmtInt(40000)} simulated boards each, ties counted half).</p>}
        </div>
      </Block>

      <Block id="g-betting" title="When nobody has bet: value bets and bluffs" icon={Coins}>
        <p>When you can check, ask <strong>why</strong> you would bet. There are only two good reasons:</p>
        <ul className="list-disc pl-5 flex flex-col gap-1">
          <li><strong>Value</strong>: worse hands will call. With a strong hand, betting builds the pot you expect to win. Against calling stations, bet even medium-strong hands.</li>
          <li><strong>Bluff</strong>: better hands will fold. A pure bluff of size B into a pot P must work B ÷ (P + B) of the time.</li>
        </ul>
        <div className="overflow-x-auto">
          <table className="hl-table hl-num">
            <thead><tr><th>Your bet</th><th>⅓ pot</th><th>½ pot</th><th>⅔ pot</th><th>¾ pot</th><th>Pot</th><th>2× pot</th></tr></thead>
            <tbody><tr><td style={{ color: 'var(--text)' }}>A bluff must work</td>{[1 / 3, 0.5, 2 / 3, 0.75, 1, 2].map((f) => <td key={f} className="hl-mono" style={{ color: 'var(--text)' }}>{fmtPct(f / (1 + f), 0)}</td>)}</tr></tbody>
          </table>
        </div>
        <p><strong>Semi-bluff</strong>: betting a draw combines both: they may fold now, and if called you can still hit. It is usually better than a pure bluff.</p>
        <p><strong>If neither reason applies, check.</strong> A medium hand that beats bluffs but loses to anything that calls should usually check: betting folds out the hands you beat and gets called by the hands that beat you.</p>
        <p><strong>Sizing</strong>: bet bigger with strong hands on boards full of draws (make draws pay the wrong price); smaller on dry boards and with thin value.</p>
      </Block>

      <Block id="g-preflop" title="Before the flop" icon={Grid3x3}>
        <p>There are 169 distinct starting hands. This chart groups them into five tiers by how they fare all-in against a random hand. Brighter means stronger. The tiers describe a full table: with fewer players every hand moves up, so the label shown for your hand in Play already accounts for how many are at the table.</p>
        <HandGrid label="Starting-hand tiers"
          shade={(cls) => ({ alpha: tierShade[startingHandTier(cls).key] })}
          describe={(cls) => `${CLASS_NAMES[cls]}: ${startingHandTier(cls).label} (top ${fmtPct(CLASS_TOP[cls], 0)} of hands)`} />
        <div className="flex flex-col gap-1.5">
          {TIERS.map((t) => (
            <div key={t.key} className="grid items-start gap-3 text-[13px]" style={{ gridTemplateColumns: '14px 6.5rem minmax(0,1fr)' }}>
              <span className="mt-1 inline-block w-3.5 h-3.5 rounded-sm" style={{ background: `rgba(217,164,65,${tierShade[t.key]})`, border: '1px solid #34474f' }} />
              <span className="font-semibold" style={{ color: 'var(--text)' }}>{t.label}</span>
              <span className="hl-muted">top {Math.round(t.max * 100)}% at a full table. {t.note}</span>
            </div>
          ))}
        </div>
        <ul className="list-disc pl-5 flex flex-col gap-1">
          <li><strong>Fewer players, more hands.</strong> Heads-up, even marginal hands are worth playing from the button. At four players, stick to playable and better.</li>
          <li><strong>Position.</strong> Play more hands when you will act last after the flop, fewer when you act first.</li>
          <li><strong>Raise, don’t limp.</strong> When nobody has raised, raising (2.5 to 3 big blinds) wins the blinds outright some of the time and gives you the lead.</li>
          <li><strong>Respect re-raises.</strong> A re-raise from a tight player narrows them to the top few percent; marginal hands fold.</li>
        </ul>
      </Block>

      <Block id="g-opponents" title="Reading the opponents in this app" icon={Bot}>
        <p>Each opponent plays one fixed style. Learning the style is the cheapest edge in poker: it tells you how to read their bets.</p>
        <div className="overflow-x-auto">
          <table className="hl-table">
            <thead><tr><th>Style</th><th>What they do</th><th>How to beat them</th></tr></thead>
            <tbody>{ADJUSTMENTS.map(([k, what, how]) => <tr key={k}><td className="font-semibold whitespace-nowrap" style={{ color: 'var(--text)' }}>{ARCHETYPES[k].name}</td><td className="hl-muted">{what}</td><td className="hl-muted">{how}</td></tr>)}</tbody>
          </table>
        </div>
      </Block>

      <Block id="g-ev" title="Expected value (EV): the scoreboard" icon={Sigma}>
        <p><strong>EV is the average result of a decision</strong> if you could replay the exact spot many times. Cards are random, so a single result says little; the average says whether the decision was good. The pop-up ranks your options by EV and grades your move by how much average value you gave up.</p>
        <Formula>EV(fold) = 0 <span className="hl-faint">(chips already in the pot are gone either way)</span></Formula>
        <Formula>EV(call) = <Vr>E</Vr> × (<Vr>P</Vr> + <Vr>C</Vr>) − <Vr>C</Vr></Formula>
        <Formula>EV(bet) = <Vr>f</Vr> × <Vr>P</Vr> + (1 − <Vr>f</Vr>) × [<Vr>E</Vr><sub>called</sub> × pot if called − your bet]</Formula>
        <p><Vr>E</Vr> is your equity, <Vr>P</Vr> the pot including their bet, <Vr>C</Vr> your call, <Vr>f</Vr> how often they fold, and <Vr>E</Vr><sub>called</sub> your equity against only the hands that call.</p>
        <Callout title="Same example as at the top">
          Pot 100, they bet 50, you call 50 with 33%: EV = 0.33 × 200 − 50 = <strong>+16 chips</strong> per decision. With 20%: 0.20 × 200 − 50 = −10, a losing call. EV(call) is positive exactly when your equity beats the price, so the pot-odds comparison and EV always agree.
        </Callout>
        <p><strong>You don’t need to compute EV at the table.</strong> If you compare your chance with the price, and bet for a clear reason, you are already making the EV decision. In the app, EV counts the chips from that decision to showdown only, so it ignores later bets: position and implied odds are not priced in.</p>
      </Block>

      <Block id="g-glossary" title="Glossary" icon={BookOpen}>
        <dl className="flex flex-col">
          {GLOSSARY.map(([term, level, def]) => (
            <div key={term} className="grid gap-x-4 gap-y-1 py-2.5 border-t hl-bl sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)]">
              <dt className="flex flex-wrap items-center gap-2"><span className="font-semibold" style={{ color: 'var(--text)' }}>{term}</span><Tag level={level} /></dt>
              <dd className="text-[14px] hl-muted">{def}</dd>
            </div>
          ))}
        </dl>
      </Block>
    </Page>
  );
}

/* ---------- Rules ---------- */

const RULES_SECTIONS = [
  { id: 'r-goal', label: 'How you win' },
  { id: 'r-seats', label: 'Button and blinds' },
  { id: 'r-flow', label: 'How a hand unfolds' },
  { id: 'r-actions', label: 'Your options' },
  { id: 'r-sizes', label: 'How much you can bet' },
  { id: 'r-rankings', label: 'Hand rankings' },
  { id: 'r-compare', label: 'Comparing hands' },
  { id: 'r-examples', label: 'Showdown examples' },
  { id: 'r-special', label: 'Special situations' },
];

const RANKING_EXAMPLES = [
  ['Straight Flush', 'Ah Kh Qh Jh Th', 40, 41584, 'Five in a row, all one suit. Ace-high is the Royal Flush.'],
  ['Four of a Kind', 'Qc Qd Qh Qs 7d', 624, 224848, 'Four cards of one rank, plus the best other card.'],
  ['Full House', 'Kd Ks Kc 7h 7s', 3744, 3473184, 'Three of a kind plus a pair.'],
  ['Flush', 'Ad Jd 9d 6d 3d', 5108, 4047644, 'Five cards of one suit, in any order.'],
  ['Straight', '5c 4d 3s 2h Ac', 10200, 6180020, 'Five ranks in a row, mixed suits. The Ace can be high (10-J-Q-K-A) or low (A-2-3-4-5).'],
  ['Three of a Kind', '7s 7h 7d Kc 2s', 54912, 6461620, 'Three cards of one rank. Called a set with a pocket pair, trips with one card plus a board pair.'],
  ['Two Pair', 'As Ad Tc Th Ks', 123552, 31433400, 'Two different pairs plus a fifth card.'],
  ['One Pair', 'Jc Jd As Kh 8c', 1098240, 58627800, 'Two cards of one rank plus three others.'],
  ['High Card', 'Ah Kd 9s 7c 4h', 1302540, 23294460, 'None of the above: your five highest cards.'],
];

const TIEBREAKS = [
  ['Straight Flush', 'The top card. (A-2-3-4-5 suited is the lowest.)'],
  ['Four of a Kind', 'The rank of the four, then the fifth card.'],
  ['Full House', 'The three of a kind first, then the pair.'],
  ['Flush', 'Highest card, then the second, third, fourth and fifth.'],
  ['Straight', 'The top card only. A-2-3-4-5 counts as Five-high, the lowest.'],
  ['Three of a Kind', 'The three of a kind, then the two other cards.'],
  ['Two Pair', 'The higher pair, then the lower pair, then the fifth card.'],
  ['One Pair', 'The pair, then the three other cards, highest first.'],
  ['High Card', 'All five cards, from the highest down.'],
];

function ShowdownExample({ ex, fourColor }) {
  const board = parseCards(ex.board), a = parseCards(ex.a), b = parseCards(ex.b);
  const ha = bestFive([...a, ...board], 2), hb = bestFive([...b, ...board], 2);
  const cmp = compareHands(ha.score, hb.score);
  const Row = ({ who, hole, h, win }) => (
    <div className="flex flex-wrap items-center gap-2">
      <span className="w-16 text-[13px] font-semibold" style={{ color: 'var(--text)' }}>{who}</span>
      <Cards cards={hole} fourColor={fourColor} />
      <span className="text-[11px] hl-faint">best five</span>
      <Cards cards={h.five} fourColor={fourColor} state={win ? 'hl' : null} />
      <span className={`text-[13px] ${win ? 'font-semibold' : 'hl-muted'}`} style={win ? { color: 'var(--text)' } : undefined}>{h.desc}{win && cmp.winner !== 0 ? ' · wins' : ''}</span>
    </div>
  );
  return (
    <div className="hl-sub p-3 sm:p-4 flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold text-[15px]" style={{ color: 'var(--text)' }}>{ex.title}</span>
        <span className="flex items-center gap-1.5"><span className="text-[11px] hl-faint">board</span><Cards cards={board} fourColor={fourColor} /></span>
      </div>
      <Row who="Player 1" hole={a} h={ha} win={cmp.winner >= 0} />
      <Row who="Player 2" hole={b} h={hb} win={cmp.winner <= 0} />
      <p className="text-[13px]" style={{ color: 'var(--text)' }}>{cmp.winner === 0 ? 'Split pot. ' : `Player ${cmp.winner > 0 ? 1 : 2} wins. `}<span className="hl-muted">{cmp.reason}</span></p>
      <p className="text-[13px] hl-muted">{ex.note}</p>
    </div>
  );
}

function RulesView({ settings }) {
  const sidePlayers = [
    { id: 0, folded: false, totalBet: 100 }, { id: 1, folded: false, totalBet: 300 }, { id: 2, folded: false, totalBet: 300 },
  ];
  const sidePots = buildPots(sidePlayers);
  return (
    <Page title="Rules of No-Limit Texas Hold'em" sections={RULES_SECTIONS}
      intro="Everything the game in this app follows, from the blinds to the trickiest showdowns. Rules are explained the way you would explain them at a kitchen table, with examples worked out by the same code that runs the game.">
      <Block id="r-goal" title="How you win" icon={Trophy}>
        <p>You win the chips in the middle (the <strong>pot</strong>) in one of two ways:</p>
        <ul className="list-disc pl-5 flex flex-col gap-1">
          <li><strong>Everyone else folds.</strong> If you bet and nobody calls, you take the pot without showing your cards. This is why bluffing works.</li>
          <li><strong>The best hand at the showdown.</strong> If two or more players are still in after the last betting round, they show their cards and the best five-card hand wins.</li>
        </ul>
        <p>Each player has two private cards (<strong>hole cards</strong>). Five shared cards (the <strong>board</strong>) are dealt face up in the middle. Your hand is the best five cards you can make from those seven.</p>
      </Block>

      <Block id="r-seats" title="The button, the blinds and the order of play" icon={Users}>
        <p>The <strong>dealer button</strong> (the D disc) marks who is the dealer for this hand. It moves one seat to the left after every hand, so everyone takes turns in every seat.</p>
        <p>The two players to the left of the button post forced bets before any cards are dealt: the <strong>small blind</strong> (5 here) and the <strong>big blind</strong> (10). They give everyone something to play for. Chip amounts are often described in big blinds (BB): a 1,000-chip stack is 100 BB.</p>
        <p>Play always moves clockwise (to the left). With four players the seats are named, in order: button (BTN), small blind (SB), big blind (BB), and under the gun (UTG, first to act before the flop).</p>
        <Callout title="Heads-up (two players) is different">The button posts the small blind and acts first before the flop, then acts last on the flop, turn and river. The other player posts the big blind.</Callout>
        <p>Before the flop, the first player to act is the one left of the big blind. On every later street the first player still in to the left of the button acts first, so <strong>the button acts last</strong>, the best position.</p>
      </Block>

      <Block id="r-flow" title="How a hand unfolds" icon={Play}>
        <ol className="flex flex-col gap-3">
          {[
            ['Blinds and cards', 'The blinds are posted and everyone gets two hole cards, face down.'],
            ['Pre-flop betting', 'Starting left of the big blind, each player folds, calls the big blind or raises. The big blind acts last and may check if nobody raised.'],
            ['The flop', 'Three board cards are dealt face up, then a betting round starting left of the button.'],
            ['The turn', 'A fourth board card, then a betting round.'],
            ['The river', 'The fifth and last board card, then the final betting round.'],
            ['Showdown', 'Remaining players show their cards; the best five-card hand wins the pot.'],
          ].map(([t, d], i) => <li key={t} className="grid gap-x-3" style={{ gridTemplateColumns: '26px minmax(0,1fr)' }}><span className="hl-step">{i + 1}</span><div><strong className="leading-[26px]">{t}</strong><p>{d}</p></div></li>)}
        </ol>
        <p>A betting round ends when every player still in has acted at least once and has put in the same amount (or is all-in). If everyone checks, the round ends with no bets and the next card comes. The hand ends early whenever only one player is left.</p>
      </Block>

      <Block id="r-actions" title="Your options when it is your turn" icon={HelpCircle}>
        <div className="overflow-x-auto">
          <table className="hl-table">
            <thead><tr><th>Action</th><th>When you can</th><th>What it does</th></tr></thead>
            <tbody>
              {[
                ['Check', 'Nobody has bet more than you this round', 'Pass without adding chips. You stay in.'],
                ['Bet', 'Nobody has bet yet this round', 'Put chips in; others must match, raise or fold.'],
                ['Call', 'Someone has bet more than you', 'Match the bet to stay in.'],
                ['Raise', 'Someone has bet', 'Increase the bet; everyone else must respond again.'],
                ['Fold', 'Facing a bet', 'Give up. You lose what you already put in, but nothing more.'],
                ['All-in', 'Any time you can bet, raise or call', 'Put in all your chips. Nobody can force you out after that.'],
              ].map(([a, w, d]) => <tr key={a}><td className="font-semibold" style={{ color: 'var(--text)' }}>{a}</td><td className="hl-muted">{w}</td><td className="hl-muted">{d}</td></tr>)}
            </tbody>
          </table>
        </div>
        <p>You never have to fold when you can check: checking is free. The app only offers the actions that are legal at that moment.</p>
      </Block>

      <Block id="r-sizes" title="How much you can bet" icon={Coins}>
        <p>In <strong>no-limit</strong> you can bet any amount from the minimum up to all your chips.</p>
        <ul className="list-disc pl-5 flex flex-col gap-1.5">
          <li><strong>Minimum bet:</strong> one big blind (10).</li>
          <li><strong>Minimum raise:</strong> you must raise by at least as much as the previous bet or raise on this street. Example: blinds 5/10. A raises to 30 (a raise of 20). B must raise to at least 50 (30 + 20). If B raises to 100 (a raise of 70), the next raise must be to at least 170.</li>
          <li><strong>Maximum:</strong> everything in front of you (all-in). You can never win more from a player than you put in yourself.</li>
          <li><strong>A short all-in does not reopen the betting.</strong> If someone goes all-in for less than a full raise, players who already acted can only call or fold, not re-raise.</li>
          <li><strong>The big blind’s option:</strong> if everyone just calls the big blind, the big blind may still raise.</li>
        </ul>
        <p>Sizes are usually described as a fraction of the pot: a half-pot bet into 100 is 50. A half-pot raise first calls, then adds half of the pot after the call.</p>
      </Block>

      <Block id="r-rankings" title="Hand rankings" icon={ListChecks}>
        <p>Best first. Any hand in a higher row beats any hand in a lower row. The counts show how rare each one is: out of all 2,598,960 possible five-card hands, and how often it is the best hand you can make from seven cards.</p>
        <div className="overflow-x-auto">
          <table className="hl-table hl-num">
            <thead><tr><th>Hand</th><th>Example</th><th className="text-right">5-card hands</th><th className="text-right">Best of 7</th></tr></thead>
            <tbody>
              {RANKING_EXAMPLES.map(([name, ex, c5, c7, note]) => {
                const cards = parseCards(ex);
                return (
                  <tr key={name}>
                    <td><div className="font-semibold" style={{ color: 'var(--text)' }}>{name}</div><div className="text-[12px] hl-muted max-w-[240px]">{note}</div></td>
                    <td><Cards cards={cards} fourColor={settings.fourColor} /><div className="text-[11px] hl-faint mt-1 max-w-[220px]">{describeScore(score(cards))}</div></td>
                    <td className="text-right hl-mono whitespace-nowrap">{fmtInt(c5)}</td>
                    <td className="text-right hl-mono whitespace-nowrap">{fmtPct(c7 / 133784560, 2)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p>Suits have no rank: a heart flush is no better than a club flush of the same cards.</p>
      </Block>

      <Block id="r-compare" title="Comparing hands at the showdown" icon={Scale}>
        <ol className="flex flex-col gap-3">
          {[
            ['Build each best five', 'Each player makes the best five-card hand from their two cards plus the five on the board. You can use both of your cards, one, or none. Only five cards ever count; the other two are ignored.'],
            ['Compare the hand types', 'A higher type always wins: any flush beats any straight, any two pair beats any one pair. Nothing else matters once the types differ.'],
            ['Same type: compare inside it', 'Use the order in the table below: first the most important part (for two pair, the higher pair), then the next, then the leftover cards (kickers).'],
            ['Still equal: split', 'If both best fives have the same ranks, the pot is split equally. Suits never break a tie.'],
          ].map(([t, d], i) => <li key={t} className="grid gap-x-3" style={{ gridTemplateColumns: '26px minmax(0,1fr)' }}><span className="hl-step">{i + 1}</span><div><strong className="leading-[26px]">{t}</strong><p>{d}</p></div></li>)}
        </ol>
        <div className="overflow-x-auto">
          <table className="hl-table">
            <thead><tr><th>When both have</th><th>Compare, in this order</th></tr></thead>
            <tbody>{TIEBREAKS.map(([a, b]) => <tr key={a}><td className="font-semibold whitespace-nowrap" style={{ color: 'var(--text)' }}>{a}</td><td className="hl-muted">{b}</td></tr>)}</tbody>
          </table>
        </div>
        <Callout title="Kickers">A <strong>kicker</strong> is a card in your best five that is not part of your pair, trips, two pair or quads. It only counts if it is among the best five. If the board’s cards are higher than your kicker, your kicker does not play.</Callout>
      </Block>

      <Block id="r-examples" title="Showdown examples" icon={Eye}>
        <p>Each winner below is decided live by the app’s hand evaluator, so these are exactly the rules the game uses. The highlighted cards are the winning five.</p>
        <div className="flex flex-col gap-3">{SHOWDOWN_EXAMPLES.map((ex) => <ShowdownExample key={ex.title} ex={ex} fourColor={settings.fourColor} />)}</div>
      </Block>

      <Block id="r-special" title="Special situations" icon={AlertTriangle}>
        <h3>All-in for less, and side pots</h3>
        <p>You can always call with all your chips, even if the bet is bigger than your stack. You can then only win, from each opponent, as much as you put in. The extra chips form a <strong>side pot</strong> that only the players who covered it can win.</p>
        <Callout title="Worked example">
          Player A goes all-in for 100. B and C each put in 300. The pots are built level by level:
          <ul className="list-disc pl-5 mt-1">
            <li><strong>Main pot {fmtInt(sidePots[0].amount)}</strong> (100 from each of the three): A, B and C can win it.</li>
            <li><strong>Side pot {fmtInt(sidePots[1].amount)}</strong> (the extra 200 from B and C): only B and C can win it.</li>
          </ul>
          If A has the best hand, A wins the main pot, and the better of B and C wins the side pot.
        </Callout>
        <h3>Uncalled bets come back</h3>
        <p>If you bet 300 and your only opponent calls all-in for 120, the 180 nobody could match is returned to you before the showdown. When everyone folds to a bet, the bet is simply returned with the pot.</p>
        <h3>Everyone folds: no showdown</h3>
        <p>The last player left wins without showing their cards. Nobody ever has to show a hand that did not reach the showdown.</p>
        <h3>Split pots and odd chips</h3>
        <p>Tied hands split the pot equally. If the chips cannot be split evenly, the leftover chip goes to the tied player sitting closest to the left of the button.</p>
        <h3>The board plays</h3>
        <p>Sometimes the five board cards are the best hand available to everyone, such as a straight on the board that nobody can improve. Then every player still in splits the pot, whatever their own cards.</p>
        <h3>The Ace is high or low, but never in the middle</h3>
        <p>A-2-3-4-5 (the wheel) is a straight, and 10-J-Q-K-A (Broadway) is a straight, but Q-K-A-2-3 is not.</p>
        <h3>Counterfeiting</h3>
        <p>Your hand can get worse relative to others when the board pairs. With 7-7 on K-K-Q-Q, your best five is K-K-Q-Q-7: the board’s two pairs are higher than yours, so your Sevens are only a kicker, and any player with a card higher than a Seven beats you.</p>
        <h3>Short blinds</h3>
        <p>A player who cannot cover a blind posts what they have and is all-in. The others still need to call the full big blind to play.</p>
        <h3>Who shows first</h3>
        <p>In a casino the last player to bet or raise on the river shows first; if everyone checked, the first player left of the button shows first. Others may then give up without showing (muck). In this app every hand that reaches the showdown is shown automatically, so you can learn from them.</p>
        <h3>Running out of chips</h3>
        <p>In this app a player who loses all their chips is given a fresh 1,000 for the next hand, so practice never stops. Your session result counts rebuys.</p>
      </Block>
    </Page>
  );
}

/* ---------- Android back button ---------- */

// Open sheets register a close handler; the Android back button (and Escape) closes the topmost.
const backStack = [];
function useBackHandler(active, handler) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!active) return undefined;
    const entry = () => ref.current();
    backStack.push(entry);
    return () => { const i = backStack.lastIndexOf(entry); if (i >= 0) backStack.splice(i, 1); };
  }, [active]);
}

/* ---------- Move analysis (shared by the hand review and the per-move pop-up) ---------- */

function verdictText(review) {
  if (review.lossBB <= 0.25) return 'That was the highest-value option.';
  return <>Best was <Strong>{review.bestLabel}</Strong>. Your choice gave up <Strong>{fmtNum(review.loss, 1)} chips ({review.lossBB.toFixed(2)} BB)</Strong> on average.</>;
}

function AnalysisBody({ an, review, settings }) {
  const [tab, setTab] = useState('equity');
  const [open, setOpen] = useState(false);
  if (!an || an.status !== 'done' || !review) {
    return <p className="text-[14px] hl-muted flex items-center gap-2 py-6 justify-center"><Calculator size={16} className="hl-pulse hl-brass" />Working out the numbers…</p>;
  }
  const mm = mentalMath(an);
  const lessons = keyLessons(an, review.choice);
  const ck = choiceKey(review.choice);
  const rows = an.ranked.slice();
  if (!rows.some((a) => a.key === ck)) rows.push({ key: ck, label: review.label, ev: review.ev });
  rows.sort((a, b) => b.ev - a.ev);
  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-3">
        <h3 className="hl-display text-[16px] font-semibold flex items-center gap-2"><Brain size={16} className="hl-brass" />Check your mental maths</h3>
        <MentalMathSteps an={an} mm={mm} fourColor={settings.fourColor} />
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="hl-display text-[16px] font-semibold flex items-center gap-2"><TrendingUp size={16} className="hl-brass" />How each option scored</h3>
        <EVBars rows={rows} bestKey={an.best.key} chosenKey={ck} bb={an.snap.bb} />
      </section>
      {lessons.length > 0 && (
        <section className="flex flex-col gap-2">
          <h3 className="hl-display text-[16px] font-semibold flex items-center gap-2"><Lightbulb size={16} className="hl-brass" />Takeaways</h3>
          <ul className="flex flex-col gap-1.5 text-[14px]">
            {lessons.map((l, i) => <li key={i} className="flex gap-2"><ChevronRight size={15} className="hl-brass shrink-0 mt-0.5" /><span>{l}</span></li>)}
          </ul>
        </section>
      )}
      <details className="hl-details hl-sub" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary className="px-3 py-3 text-[14px]"><ChevronRight size={16} className="hl-caret hl-brass" />Full breakdown</summary>
        {open && (
          <div className="px-3 pb-3 flex flex-col gap-3">
            <div className="flex overflow-x-auto hl-noscroll border-b hl-bl" role="tablist" aria-label="Breakdown sections">
              {BREAKDOWN_TABS.map((t) => <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} className="hl-tab" onClick={() => setTab(t.key)}><t.icon size={14} />{t.label}</button>)}
            </div>
            <div role="tabpanel">
              {tab === 'equity' && <BreakdownEquity an={an} />}
              {tab === 'price' && <BreakdownPrice an={an} />}
              {tab === 'bets' && <BreakdownBets an={an} />}
              {tab === 'outs' && <BreakdownOuts an={an} fourColor={settings.fourColor} />}
              {tab === 'range' && <BreakdownRange an={an} />}
            </div>
          </div>
        )}
      </details>
    </div>
  );
}

function AnalysisDialog({ an, review, settings, onClose, onGuide }) {
  useEffect(() => {
    const k = (e) => { if (e.key === 'Enter' && e.target.tagName !== 'BUTTON' && e.target.tagName !== 'SUMMARY') { e.preventDefault(); onClose(); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const ready = an && an.status === 'done' && review;
  return (
    <Modal labelledBy="hl-an-title" onClose={onClose} wide>
      <div className="flex items-start justify-between gap-3 px-4 sm:px-5 pt-4 pb-3 border-b hl-bl">
        <div className="flex flex-col gap-1.5 min-w-0">
          <span className="hl-label">{ready ? `${STREET_LABEL[an.snap.street]} · your move` : 'Your move'}</span>
          <h2 id="hl-an-title" className="hl-display text-[20px] font-semibold flex flex-wrap items-center gap-2">{review ? review.label : '…'}{ready && <GradeBadge grade={gradeLabel(review.lossBB)} />}</h2>
          {ready && <p className="text-[13px] hl-muted">{verdictText(review)}</p>}
        </div>
        <button type="button" className="hl-btn !p-2 shrink-0" onClick={onClose} aria-label="Close"><X size={18} /></button>
      </div>
      <div className="overflow-y-auto px-4 sm:px-5 py-4"><AnalysisBody an={an} review={review} settings={settings} /></div>
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 sm:px-5 py-3 border-t hl-bl">
        <button type="button" className="hl-chipbtn flex items-center gap-1" onClick={onGuide}><BookOpen size={12} />How to do this maths</button>
        <button type="button" className="hl-btn hl-btn-primary hl-big px-6" onClick={onClose} autoFocus>Continue</button>
      </div>
    </Modal>
  );
}

/* ---------- Action dock (sticks to the bottom of the screen while you play) ---------- */

function resultHeadline(g) {
  const r = g.result;
  if (!r) return '';
  const heroWon = r.winners.includes(0);
  if (heroWon && r.pots.every((pt) => pt.winners.length > 1)) return 'Split pot';
  if (heroWon) return 'You win the pot';
  return `${r.winners.map((w) => g.players[w].name).join(' and ')} ${r.winners.length > 1 ? 'win' : 'wins'}`;
}

function handShortLabel(g) {
  const hero = g.players[0];
  if (hero.folded || !hero.hole.length) return null;
  if (g.board.length < 3) {
    const cls = classOfCards(hero.hole[0], hero.hole[1]);
    return `${friendlyClass(cls)} · ${startingHandTier(cls, g.players.length).label.toLowerCase()} hand`;
  }
  const bf = bestFive([...hero.hole, ...g.board], 2);
  return bf.holeUsed === 0 ? `${bf.desc} (board plays)` : bf.desc;
}

function useMediaQuery(query) {
  const get = () => typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia(query).matches;
  const [match, setMatch] = useState(get);
  useEffect(() => {
    if (!window.matchMedia) return undefined;
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    on();
    if (mq.addEventListener) mq.addEventListener('change', on); else mq.addListener(on);
    return () => { if (mq.removeEventListener) mq.removeEventListener('change', on); else mq.removeListener(on); };
  }, [query]);
  return match;
}

function ActionDock({ g, settings, onAct, onNext, raiseTo, setRaiseTo, onHint, onReview, canReview }) {
  const [custom, setCustom] = useState(false);
  const [showSizes, setShowSizes] = useState(false);
  // On short phone screens the size chips fold away behind a "Size" button so the table stays visible.
  const short = useMediaQuery('(max-width: 639px) and (max-height: 700px)');
  const heroTurn = !g.handOver && g.toAct === 0;
  const hero = g.players[0];
  if (g.handOver) {
    const story = showdownStory(g);
    return (
      <div className="hl-dock">
        <div className="flex flex-col gap-0.5 px-1">
          <span className="hl-display text-[16px] font-semibold flex items-center gap-2"><Trophy size={16} className="hl-brass" />{resultHeadline(g)}</span>
          {story && <span className="text-[13px] hl-muted">{story}</span>}
        </div>
        <div className="grid gap-2" style={{ gridTemplateColumns: canReview ? '1fr 1fr' : '1fr' }}>
          {canReview && <button type="button" className="hl-btn hl-big flex items-center justify-center gap-2" onClick={onReview}><Brain size={17} />Review hand</button>}
          <button type="button" className="hl-btn hl-btn-primary hl-big flex items-center justify-center gap-2" onClick={onNext}><Play size={17} />Next hand</button>
        </div>
      </div>
    );
  }
  if (!heroTurn) {
    return (
      <div className="hl-dock">
        <div className="min-h-[52px] flex items-center gap-2 px-1 text-[14px] hl-muted">
          <Timer size={16} className="hl-brass hl-pulse" />
          {g.runout ? 'Everyone left is all-in: dealing the rest of the board.' : hero.folded ? `You folded. ${g.players[g.toAct]?.name ?? 'The table'} to act…` : `${g.players[g.toAct]?.name ?? 'Opponent'} is thinking…`}
        </div>
      </div>
    );
  }
  const legal = legalActions(g, 0);
  const sizes = sizingOptions(g, 0);
  const verb = legal.isBet ? 'Bet' : 'Raise to';
  const step = g.config.bb;
  const main = [];
  if (legal.canFold) main.push(<button key="f" type="button" className="hl-btn hl-big" onClick={() => onAct({ type: 'fold' })}>Fold</button>);
  if (legal.canCheck) main.push(<button key="k" type="button" className="hl-btn hl-big" onClick={() => onAct({ type: 'check' })}>Check</button>);
  if (legal.canCall) main.push(<button key="c" type="button" className="hl-btn hl-big" onClick={() => onAct({ type: 'call' })}>{legal.callIsAllIn ? 'All-in ' : 'Call '}<span className="hl-mono">{fmtInt(legal.callAmount)}</span></button>);
  if (legal.canRaise) {
    main.push(
      <button key="r" type="button" className="hl-btn hl-btn-primary hl-big leading-tight" onClick={() => onAct({ type: legal.isBet ? 'bet' : 'raise', to: raiseTo })}>
        {raiseTo === legal.maxTo ? 'All-in' : verb} <span className="hl-mono">{fmtInt(raiseTo)}</span>
      </button>,
    );
  }
  return (
    <div className="hl-dock">
      <div className="flex items-center justify-between gap-2 px-1 text-[13px] min-w-0">
        {settings.showHand && handShortLabel(g)
          ? <span className="truncate"><span className="hl-muted">You have </span><strong>{handShortLabel(g)}</strong></span>
          : <span className="hl-muted">Pot <span className="hl-mono" style={{ color: 'var(--text)' }}>{fmtInt(potTotal(g))}</span>{legal.toCallRaw > 0 ? <> · to call <span className="hl-mono" style={{ color: 'var(--text)' }}>{fmtInt(legal.callAmount)}</span></> : ''}</span>}
        <span className="flex items-center gap-1.5 shrink-0">
          {short && legal.canRaise && <button type="button" className="hl-chipbtn" aria-pressed={showSizes} onClick={() => setShowSizes((v) => !v)}>Size</button>}
          <button type="button" className="hl-chipbtn flex items-center gap-1" onClick={() => onHint('options')}><HelpCircle size={13} />Options</button>
        </span>
      </div>
      {legal.canRaise && (!short || showSizes) && (
        <>
          <div className="flex gap-1.5 overflow-x-auto hl-noscroll -mx-1 px-1">
            {sizes.map((s) => (
              <button key={s.key} type="button" className="hl-chipbtn shrink-0 !py-1.5" aria-pressed={!custom && raiseTo === s.to} onClick={() => { setRaiseTo(s.to); setCustom(false); }}>{s.label}</button>
            ))}
            <button type="button" className="hl-chipbtn shrink-0 !py-1.5" aria-pressed={custom} onClick={() => setCustom((v) => !v)}>Custom</button>
          </div>
          {custom && <div className="flex items-center gap-2">
            <button type="button" className="hl-iconbtn" aria-label="Smaller" onClick={() => setRaiseTo(Math.max(legal.minTo, raiseTo - step))}><Minus size={16} /></button>
            <input type="range" aria-label={`${verb} amount`} min={legal.minTo} max={legal.maxTo} step="1" value={raiseTo} onChange={(e) => setRaiseTo(Number(e.target.value))} className="hl-range flex-1" />
            <button type="button" className="hl-iconbtn" aria-label="Bigger" onClick={() => setRaiseTo(Math.min(legal.maxTo, raiseTo + step))}><Plus size={16} /></button>
          </div>}
        </>
      )}
      <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${main.length}, minmax(0, 1fr))` }}>{main}</div>
      {!legal.canRaise && legal.raiseLocked && <span className="text-[12px] hl-muted px-1">The last all-in was not a full raise, so you may only call or fold.</span>}
    </div>
  );
}

/* ---------- Hand review: the analysis of every decision, after each hand ---------- */

function DecisionRow({ review, an, settings, open, onToggle }) {
  const grade = review ? gradeLabel(review.lossBB) : null;
  const lesson = review && an && an.status === 'done' ? keyLessons(an, review.choice)[0] : null;
  return (
    <div className="hl-sub">
      <button type="button" className="w-full text-left px-3 py-3 flex flex-col gap-1.5" aria-expanded={open} onClick={onToggle}>
        <span className="flex flex-wrap items-center gap-2">
          <span className="hl-label w-16 shrink-0">{review ? STREET_LABEL[review.street] : '…'}</span>
          <span className="font-semibold text-[15px]">{review ? review.label : 'Analysing…'}</span>
          {grade && <GradeBadge grade={grade} />}
          <ChevronRight size={16} className="hl-brass ml-auto shrink-0" style={{ transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .15s' }} />
        </span>
        {review && <span className="text-[13px] hl-muted">{verdictText(review)}</span>}
        {!open && lesson && <span className="text-[13px] flex gap-1.5"><Lightbulb size={14} className="hl-brass shrink-0 mt-0.5" />{lesson}</span>}
      </button>
      {open && (
        <div className="px-3 pb-4 pt-1 border-t hl-bl">
          {an ? <AnalysisBody an={an} review={review} settings={settings} /> : <p className="text-[13px] hl-muted py-3">The detailed numbers for this move are no longer in memory; only the most recent hands keep them.</p>}
        </div>
      )}
    </div>
  );
}

function HandReview({ record, reviews, analyses, settings, onClose, onNext, onGuide }) {
  const [openKey, setOpenKey] = useState(null);
  const rows = record.keys.map((k) => ({ k, review: reviews.find((r) => r.key === k), an: analyses.get(k) }));
  const graded = rows.filter((r) => r.review);
  const best = graded.filter((r) => r.review.lossBB <= 0.25).length;
  const lost = graded.reduce((s, r) => s + r.review.lossBB, 0);
  return (
    <Modal labelledBy="hl-hand-title" onClose={onClose} wide>
      <div className="flex items-start justify-between gap-3 px-4 sm:px-5 pt-4 pb-3 border-b hl-bl">
        <div className="flex flex-col gap-1 min-w-0">
          <span className="hl-label">Hand {record.handId} review</span>
          <h2 id="hl-hand-title" className="hl-display text-[20px] font-semibold flex flex-wrap items-center gap-2">
            {record.headline}
            <span className="hl-mono text-[15px] rounded-full px-2 py-0.5" style={{ border: '1px solid var(--line2)', color: 'var(--text)' }}>{record.net >= 0 ? '+' : '−'}{fmtInt(Math.abs(record.net))}</span>
          </h2>
          {graded.length > 0 && <p className="text-[13px] hl-muted">{graded.length} decision{graded.length === 1 ? '' : 's'} · {best} best move{best === 1 ? '' : 's'} · gave up {lost.toFixed(2)} BB</p>}
        </div>
        <button type="button" className="hl-btn !p-2 shrink-0" onClick={onClose} aria-label="Close"><X size={18} /></button>
      </div>
      <div className="overflow-y-auto px-4 sm:px-5 py-4 flex flex-col gap-5">
        <section className="flex flex-col gap-2.5">
          <h3 className="hl-display text-[16px] font-semibold flex items-center gap-2"><Eye size={16} className="hl-brass" />What happened</h3>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
            <span className="flex items-center gap-1.5"><span className="hl-faint w-12">You</span><Cards cards={record.heroHole} fourColor={settings.fourColor} /></span>
            {record.board.length > 0 && <span className="flex items-center gap-1.5"><span className="hl-faint">Board</span><Cards cards={record.board} fourColor={settings.fourColor} /></span>}
          </div>
          {record.opponents.map((o) => (
            <div key={o.name} className="flex flex-wrap items-center gap-2 text-[13px]">
              <span className="hl-faint w-12">{o.name}</span>
              <Cards cards={o.hole} fourColor={settings.fourColor} />
              <span className="hl-muted">{ARCHETYPES[o.arch]?.short} · {o.shown ? 'shown at the showdown' : o.folded ? 'folded (revealed here for practice)' : 'not shown (revealed here for practice)'}{o.desc ? ` · ${o.desc}` : ''}</span>
            </div>
          ))}
          {record.story && <p className="text-[14px] hl-muted">{record.story}</p>}
        </section>
        <section className="flex flex-col gap-2">
          <h3 className="hl-display text-[16px] font-semibold flex items-center gap-2"><Brain size={16} className="hl-brass" />Your decisions</h3>
          {rows.length === 0 && <p className="text-[13px] hl-muted">You had no decision to make this hand.</p>}
          {rows.map((r) => <DecisionRow key={r.k} review={r.review} an={r.an} settings={settings} open={openKey === r.k} onToggle={() => setOpenKey(openKey === r.k ? null : r.k)} />)}
          {rows.length > 0 && <p className="text-[12px] hl-faint">Tap a decision for the full mental maths: your hand, the price, outs, equity and how each option scored.</p>}
        </section>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 sm:px-5 py-3 border-t hl-bl">
        <button type="button" className="hl-chipbtn flex items-center gap-1" onClick={onGuide}><BookOpen size={12} />How to do this maths</button>
        {onNext
          ? <button type="button" className="hl-btn hl-btn-primary hl-big px-6 flex items-center gap-2" onClick={onNext} autoFocus><Play size={16} />Next hand</button>
          : <button type="button" className="hl-btn hl-big px-6" onClick={onClose} autoFocus>Close</button>}
      </div>
    </Modal>
  );
}

/* ---------- History and settings sheets ---------- */

function sessionStats(reviews) {
  const n = reviews.length;
  const best = reviews.filter((r) => r.lossBB <= 0.25).length;
  return { n, best, rate: n ? best / n : null, lost: reviews.reduce((s, r) => s + r.lossBB, 0) };
}

function HistorySheet({ hands, reviews, game, onOpenHand, onClose, onResetStats }) {
  const st = sessionStats(reviews);
  const hero = game.players[0];
  const net = (game.handOver ? hero.stack : hero.stack + hero.totalBet) - game.config.startingStack * (1 + hero.rebuys);
  const Tile = ({ label, value, sub }) => <div className="hl-sub px-3 py-2 flex flex-col"><span className="hl-label">{label}</span><span className="hl-display text-[20px] font-semibold">{value}</span>{sub && <span className="text-[11px] hl-muted">{sub}</span>}</div>;
  const gradeColor = { best: 'var(--good)', small: 'var(--warn)', mistake: 'var(--serious)', blunder: 'var(--crit)' };
  return (
    <Modal labelledBy="hl-hist-title" onClose={onClose} wide>
      <div className="flex items-center justify-between gap-3 px-4 sm:px-5 pt-4 pb-3 border-b hl-bl">
        <h2 id="hl-hist-title" className="hl-display text-[20px] font-semibold flex items-center gap-2"><History size={18} className="hl-brass" />Your play</h2>
        <button type="button" className="hl-btn !p-2" onClick={onClose} aria-label="Close"><X size={18} /></button>
      </div>
      <div className="overflow-y-auto px-4 sm:px-5 py-4 flex flex-col gap-5">
        <div className="grid grid-cols-2 gap-2">
          <Tile label="Decisions" value={fmtInt(st.n)} sub="graded so far" />
          <Tile label="Best moves" value={st.rate == null ? '–' : fmtPct(st.rate, 0)} sub="within 0.25 BB of the best" />
          <Tile label="Given up" value={`${st.lost.toFixed(1)} BB`} sub="average value lost to mistakes" />
          <Tile label="Chips this session" value={`${net >= 0 ? '+' : '−'}${fmtInt(Math.abs(net))}`} sub={`${game.handId} hands${hero.rebuys ? `, ${hero.rebuys} rebuy${hero.rebuys > 1 ? 's' : ''}` : ''}`} />
        </div>
        <section className="flex flex-col gap-2">
          <h3 className="hl-display text-[16px] font-semibold">Recent hands</h3>
          {hands.length === 0 && <p className="text-[13px] hl-muted">Finished hands appear here. Tap one to review it.</p>}
          {hands.map((h) => {
            const rs = h.keys.map((k) => reviews.find((r) => r.key === k)).filter(Boolean);
            return (
              <button key={h.handId} type="button" className="hl-sub px-3 py-2.5 flex items-center gap-3 text-left" onClick={() => onOpenHand(h.handId)}>
                <span className="hl-mono text-[12px] hl-faint w-10">#{h.handId}</span>
                <span className="flex-1 min-w-0">
                  <span className="block text-[14px] font-semibold truncate">{h.headline}</span>
                  <span className="flex items-center gap-1 mt-1" aria-label={`${rs.length} decisions`}>{rs.map((r) => <span key={r.key} className="inline-block w-2.5 h-2.5 rounded-full" style={{ background: gradeColor[gradeLabel(r.lossBB).key] }} title={`${r.label}: ${gradeLabel(r.lossBB).label}`} />)}{rs.length === 0 && <span className="text-[12px] hl-faint">no decisions</span>}</span>
                </span>
                <span className="hl-mono text-[14px]">{h.net >= 0 ? '+' : '−'}{fmtInt(Math.abs(h.net))}</span>
                <ChevronRight size={16} className="hl-brass" />
              </button>
            );
          })}
        </section>
        <Collapsible title="This hand, action by action" icon={ListChecks}><ActionLog g={game} /></Collapsible>
        <button type="button" className="hl-chipbtn self-start flex items-center gap-1" onClick={onResetStats}><RotateCcw size={12} />Reset decision stats</button>
      </div>
    </Modal>
  );
}

function SettingsSheet({ settings, setSettings, onNewSession, onClose, pendingChange }) {
  const set = (patch) => setSettings((s) => ({ ...s, ...patch }));
  return (
    <Modal labelledBy="hl-set-title" onClose={onClose} wide>
      <div className="flex items-center justify-between gap-3 px-4 sm:px-5 pt-4 pb-3 border-b hl-bl">
        <h2 id="hl-set-title" className="hl-display text-[20px] font-semibold flex items-center gap-2"><Settings size={18} className="hl-brass" />Table settings</h2>
        <button type="button" className="hl-btn !p-2" onClick={onClose} aria-label="Close"><X size={18} /></button>
      </div>
      <div className="overflow-y-auto px-4 sm:px-5 py-4 flex flex-col gap-5">
        <section className="flex flex-col gap-2">
          <span className="hl-label">When to show the analysis</span>
          <div className="flex flex-col gap-1.5">
            {[
              ['hand', 'After each hand', 'Play the hand without interruptions, then review every decision. Recommended.'],
              ['move', 'After each move', 'Pause after every decision to check your maths straight away.'],
              ['off', 'Only when I ask', 'A small note after each hand; open the review from it or from Your play.'],
            ].map(([v, l, d]) => (
              <label key={v} className="hl-sub px-3 py-2.5 flex items-start gap-3 cursor-pointer">
                <input type="radio" name="hl-analysis" className="hl-range mt-1" style={{ width: 16, height: 16, flex: 'none' }} checked={settings.analysisMode === v} onChange={() => set({ analysisMode: v })} />
                <span className="flex flex-col"><span className="text-[14px] font-semibold">{l}</span><span className="text-[12px] hl-muted">{d}</span></span>
              </label>
            ))}
          </div>
        </section>
        <section className="flex flex-col gap-3">
          <span className="hl-label">Table</span>
          <div className="flex flex-wrap items-center gap-2 text-[13px]"><span className="hl-muted w-20">Players</span>
            <Seg label="Number of players" value={settings.numPlayers} onChange={(v) => set({ numPlayers: v })} options={[{ value: 2, label: 'Heads-up' }, { value: 3, label: '3' }, { value: 4, label: '4' }]} />
          </div>
          {Array.from({ length: settings.numPlayers - 1 }, (_, i) => (
            <label key={i} className="flex flex-wrap items-center gap-2 text-[13px]"><span className="hl-muted w-20">{['Ava', 'Bruno', 'Chen'][i]}</span>
              <select className="hl-select" value={settings.archetypes[i]} onChange={(e) => { const a = settings.archetypes.slice(); a[i] = e.target.value; set({ archetypes: a }); }}>
                {ARCHETYPE_KEYS.map((k) => <option key={k} value={k}>{ARCHETYPES[k].name}</option>)}
              </select>
            </label>
          ))}
          <div className="flex flex-wrap items-center gap-2 text-[13px]"><span className="hl-muted w-20">Speed</span>
            <Seg label="Opponent speed" value={settings.speed} onChange={(v) => set({ speed: v })} options={[{ value: 'slow', label: 'Slow' }, { value: 'normal', label: 'Normal' }, { value: 'fast', label: 'Fast' }]} />
          </div>
          {pendingChange && <span className="text-[12px] hl-brass">Table changes apply from the next hand.</span>}
        </section>
        <section className="flex flex-col gap-3">
          <span className="hl-label">Display</span>
          <Toggle id="hl-showhand" checked={settings.showHand} onChange={(v) => set({ showHand: v })} label="Name and highlight my hand" sub="Turn off to practise reading hands yourself." />
          <Toggle id="hl-4c" checked={settings.fourColor} onChange={(v) => set({ fourColor: v })} label="Four-colour deck" sub="Spades black, hearts red, diamonds blue, clubs green." />
          <Toggle id="hl-hints" checked={settings.hints} onChange={(v) => set({ hints: v })} label="Rule hints on the table (ⓘ)" />
        </section>
        <button type="button" className="hl-chipbtn self-start flex items-center gap-1" onClick={() => { onNewSession(); onClose(); }}><RotateCcw size={12} />New session (reset chips)</button>
      </div>
    </Modal>
  );
}

/* ---------- Play ---------- */

function PlayView({ settings, setSettings, reviews, setReviews, onGoGuide, active, sheet, setSheet }) {
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const [game, setGame] = useState(() => { const cfg = configFromSettings(settings); return startHand(newGame(cfg), Math.random, cfg); });
  const analyses = useRef(new Map());
  const [anTick, setAnTick] = useState(0);
  const [pending, setPending] = useState([]);
  const [dialogKey, setDialogKey] = useState(null);
  const [hands, setHands] = useState([]);
  const [reviewHand, setReviewHand] = useState(null);
  const [toast, setToast] = useState(null);
  const [raiseTo, setRaiseTo] = useState(0);
  const [hint, setHint] = useState(null);
  const decisions = useRef([]);
  const handStart = useRef({ handId: game.handId, chips: game.players[0].stack + game.players[0].totalBet });
  const heroTurn = !game.handOver && game.toAct === 0;
  const curKey = heroTurn ? `${game.handId}:${game.actionSeq}` : null;
  const delay = SPEED_MS[settings.speed] || 750;
  const paused = dialogKey != null || hint != null || sheet != null || reviewHand != null || !active;

  useEffect(() => {
    if (paused || game.handOver || game.runout || game.toAct < 0 || game.players[game.toAct].isHero) return undefined;
    const t = setTimeout(() => {
      const act = aiDecide(game, game.toAct);
      setGame((g) => (g === game ? applyActionModeled(g, g.toAct, act) : g));
    }, delay);
    return () => clearTimeout(t);
  }, [game, delay, paused]);

  useEffect(() => {
    if (paused || !game.runout || game.handOver) return undefined;
    const t = setTimeout(() => setGame((g) => (g === game ? runoutStep(g) : g)), Math.max(700, delay + 150));
    return () => clearTimeout(t);
  }, [game, delay, paused]);

  useEffect(() => {
    handStart.current = { handId: game.handId, chips: game.players[0].stack + game.players[0].totalBet };
  }, [game.handId]);

  // Analyse each decision as soon as it comes up; nothing is shown until you have acted.
  useEffect(() => {
    if (!heroTurn || analyses.current.has(curKey)) return;
    const key = curKey;
    const snap = buildSnapshot(game, 0);
    analyses.current.set(key, { status: 'computing', key });
    if (analyses.current.size > 150) analyses.current.delete(analyses.current.keys().next().value);
    runGenerator(analyzeDecision(snap),
      (res) => { analyses.current.set(key, { status: 'done', ...res }); setAnTick((t) => t + 1); },
      (err) => { analyses.current.set(key, { status: 'error', key, error: String(err && err.message ? err.message : err) }); setAnTick((t) => t + 1); });
  }, [heroTurn, curKey, game]);

  useEffect(() => {
    if (!heroTurn) return;
    const legal = legalActions(game, 0);
    if (!legal.canRaise) return;
    const sizes = sizingOptions(game, 0);
    const pickSize = sizes.find((s) => s.key === '2.5x') || sizes.find((s) => s.key === '3xr') || sizes.find((s) => s.key === 'f0.5') || sizes.find((s) => s.key === 'f0.75') || sizes[0];
    setRaiseTo(pickSize ? pickSize.to : legal.minTo);
  }, [curKey]);

  // Grade each move once its analysis is ready.
  useEffect(() => {
    if (!pending.length) return;
    const ready = pending.filter((p) => { const an = analyses.current.get(p.key); return an && an.status !== 'computing'; });
    if (!ready.length) return;
    setPending((list) => list.filter((p) => !ready.includes(p)));
    const graded = ready.filter((p) => analyses.current.get(p.key).status === 'done').map((p) => {
      const an = analyses.current.get(p.key);
      const ev = evOfChoice(an, p.choice);
      const bestEV = Math.max(an.best.ev, ev);
      const loss = Math.max(0, bestEV - ev);
      return {
        key: p.key, handId: p.handId, t: Date.now(), street: p.street, label: p.label, choice: p.choice, ev, bestEV,
        bestLabel: ev >= an.best.ev ? p.label : an.best.label, loss, lossBB: loss / an.snap.bb, E: an.range.E,
      };
    });
    if (graded.length) setReviews((list) => [...graded.reverse(), ...list].slice(0, 400));
  }, [pending, anTick, setReviews]);

  // When a hand ends, keep a record of it and open its review.
  useEffect(() => {
    if (!game.handOver) return undefined;
    const hero = game.players[0];
    const keys = decisions.current.filter((d) => d.handId === game.handId).map((d) => d.key);
    const record = {
      handId: game.handId, headline: resultHeadline(game), story: showdownStory(game), net: hero.stack - handStart.current.chips,
      heroHole: hero.hole.slice(), board: game.board.slice(), keys,
      opponents: game.players.filter((p) => !p.isHero).map((p) => ({ name: p.name, arch: p.arch, hole: p.hole.slice(), folded: p.folded, shown: game.result?.type === 'showdown' && !p.folded, desc: game.result?.hands?.[p.id]?.desc })),
    };
    setHands((list) => (list.some((h) => h.handId === record.handId) ? list : [record, ...list].slice(0, 30)));
    const mode = settingsRef.current.analysisMode;
    if (keys.length && mode === 'hand') {
      const t = setTimeout(() => setReviewHand(record.handId), 700);
      return () => clearTimeout(t);
    }
    if (keys.length && mode === 'off') setToast(record.handId);
    return undefined;
  }, [game.handOver, game.handId]);

  useEffect(() => {
    if (toast == null) return undefined;
    const t = setTimeout(() => setToast(null), 7000);
    return () => clearTimeout(t);
  }, [toast]);

  const act = useCallback((choice) => {
    if (!heroTurn || paused) return;
    const legal = legalActions(game, 0);
    let c = choice;
    if (c.type === 'allin') c = legal.canRaise ? { type: legal.isBet ? 'bet' : 'raise', to: legal.maxTo } : { type: 'call' };
    if ((c.type === 'bet' || c.type === 'raise') && !(c.to === legal.maxTo || (c.to >= legal.minTo && c.to <= legal.maxTo))) return;
    decisions.current.push({ key: curKey, handId: game.handId });
    if (decisions.current.length > 600) decisions.current.splice(0, 200);
    setPending((list) => [...list, { key: curKey, handId: game.handId, choice: c, label: choiceLabel(c, legal), street: game.street }]);
    if (settingsRef.current.analysisMode === 'move') setDialogKey(curKey);
    setGame((g) => (g === game ? applyActionModeled(g, 0, c) : g));
  }, [heroTurn, paused, game, curKey]);

  const nextHand = useCallback(() => {
    setReviewHand(null);
    setToast(null);
    setGame((g) => (g.handOver ? startHand(g, Math.random, configFromSettings(settingsRef.current)) : g));
  }, []);
  const newSession = useCallback(() => {
    const cfg = configFromSettings(settingsRef.current);
    analyses.current.clear();
    decisions.current = [];
    setHands([]); setDialogKey(null); setReviewHand(null); setToast(null);
    setGame(startHand(newGame(cfg), Math.random, cfg));
  }, []);
  const closeDialog = useCallback(() => setDialogKey(null), []);
  const closeHint = useCallback(() => setHint(null), []);
  const closeSheet = useCallback(() => setSheet(null), [setSheet]);
  const closeReview = useCallback(() => setReviewHand(null), []);

  useEffect(() => {
    if (!active) return undefined;
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || paused) return;
      const tag = (e.target && e.target.tagName) || '';
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(tag) && e.target.type !== 'range' && e.target.type !== 'checkbox') return;
      const k = e.key.toLowerCase();
      if (game.handOver) { if (k === 'n') { e.preventDefault(); nextHand(); } return; }
      if (!heroTurn) return;
      const legal = legalActions(game, 0);
      if (k === 'f' && legal.canFold) act({ type: 'fold' });
      else if (k === 'c' || k === 'k') act(legal.canCheck ? { type: 'check' } : { type: 'call' });
      else if ((k === 'r' || k === 'b') && legal.canRaise) act({ type: legal.isBet ? 'bet' : 'raise', to: raiseTo });
      else if (k === 'a' && (legal.canRaise || legal.canCall)) act({ type: 'allin' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, paused, game, heroTurn, act, nextHand, raiseTo]);

  const heroFive = settings.showHand && !game.players[0].folded && game.board.length >= 3 && !game.result
    ? bestFive([...game.players[0].hole, ...game.board], 2).five : null;
  const pendingChange = settings.numPlayers !== game.players.length || game.players.some((p, i) => !p.isHero && p.arch !== settings.archetypes[i - 1]);
  const currentRecord = game.handOver ? hands.find((h) => h.handId === game.handId) : null;
  const reviewRecord = reviewHand != null ? hands.find((h) => h.handId === reviewHand) : null;
  void anTick;

  return (
    <div className="mx-auto w-full max-w-[920px] flex flex-col gap-2 hl-noselect">
      <PokerTable g={game} settings={settings} onHint={setHint} heroFive={heroFive} />
      <div className="sticky z-20" style={{ bottom: 'calc(var(--hl-nav) + 8px)' }}>
        <ActionDock g={game} settings={settings} onAct={act} onNext={nextHand} raiseTo={raiseTo} setRaiseTo={setRaiseTo} onHint={setHint}
          onReview={() => setReviewHand(game.handId)} canReview={!!currentRecord && currentRecord.keys.length > 0} />
      </div>
      {toast != null && (
        <div className="fixed left-1/2 z-40 hl-panel hl-up px-3 py-2 flex items-center gap-3 text-[13px] shadow-lg" style={{ bottom: 'calc(var(--hl-nav) + 150px)', transform: 'translateX(-50%)', maxWidth: 'calc(100vw - 32px)' }} role="status">
          <Brain size={16} className="hl-brass" />
          <span>Hand {toast} is ready to review.</span>
          <button type="button" className="hl-chipbtn shrink-0" onClick={() => { setReviewHand(toast); setToast(null); }}>Review</button>
        </div>
      )}
      {dialogKey && <AnalysisDialog key={dialogKey} an={analyses.current.get(dialogKey)} review={reviews.find((r) => r.key === dialogKey)} settings={settings} onClose={closeDialog} onGuide={() => { closeDialog(); onGoGuide(); }} />}
      {reviewRecord && (
        <HandReview key={reviewRecord.handId} record={reviewRecord} reviews={reviews} analyses={analyses.current} settings={settings} onClose={closeReview}
          onNext={game.handOver && reviewRecord.handId === game.handId ? nextHand : null} onGuide={() => { closeReview(); onGoGuide(); }} />
      )}
      {sheet === 'history' && <HistorySheet hands={hands} reviews={reviews} game={game} onClose={closeSheet} onOpenHand={(id) => { setSheet(null); setReviewHand(id); }} onResetStats={() => setReviews([])} />}
      {sheet === 'settings' && <SettingsSheet settings={settings} setSettings={setSettings} onNewSession={newSession} onClose={closeSheet} pendingChange={pendingChange} />}
      {hint && <HintDialog topic={hint} game={game} onClose={closeHint} />}
    </div>
  );
}

/* ---------- Train: hand-recognition sessions ---------- */

const LEVELS = ['Beginner', 'Intermediate', 'Advanced', 'Test'];
const Stars = ({ n, size = 14 }) => (
  <span className="inline-flex gap-0.5" aria-label={`${n} of 3 stars`}>
    {[0, 1, 2].map((i) => <span key={i} style={{ fontSize: size, lineHeight: 1, color: i < n ? 'var(--brass)' : '#34474f' }}>★</span>)}
  </span>
);

function TrainHub({ progress, onStart }) {
  const totals = TRAINING_SESSIONS.reduce((a, s) => {
    const p = progress[s.key];
    if (p) { a.answered += p.answered; a.correct += p.correct; a.stars += p.bestStars; }
    return a;
  }, { answered: 0, correct: 0, stars: 0 });
  return (
    <div className="mx-auto w-full max-w-[920px] flex flex-col gap-5">
      <div className="hl-panel p-4 flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="hl-display text-[22px] font-extrabold">Train your eye</h2>
          <p className="text-[14px] hl-muted">Short sessions of ten questions. Each one teaches a skill you use at the table: ranking hands, reading the board, comparing hands at a showdown, spotting draws and doing the maths fast.</p>
        </div>
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="hl-sub py-2"><div className="hl-display text-[20px] font-semibold">{fmtInt(totals.answered)}</div><div className="hl-label">answered</div></div>
          <div className="hl-sub py-2"><div className="hl-display text-[20px] font-semibold">{totals.answered ? fmtPct(totals.correct / totals.answered, 0) : '–'}</div><div className="hl-label">correct</div></div>
          <div className="hl-sub py-2"><div className="hl-display text-[20px] font-semibold">{totals.stars}<span className="text-[13px] hl-muted">/{TRAINING_SESSIONS.length * 3}</span></div><div className="hl-label">stars</div></div>
        </div>
      </div>
      {LEVELS.map((lvl) => (
        <section key={lvl} className="flex flex-col gap-2">
          <h3 className="hl-label px-1">{lvl}</h3>
          <div className="grid gap-2 sm:grid-cols-2">
            {TRAINING_SESSIONS.filter((s) => s.level === lvl).map((s) => {
              const p = progress[s.key];
              return (
                <button key={s.key} type="button" className="hl-panel p-4 text-left flex flex-col gap-2 hover:border-[#4a616b]" onClick={() => onStart(s.key)}>
                  <span className="flex items-center justify-between gap-2">
                    <span className="hl-display text-[17px] font-semibold">{s.title}</span>
                    <Stars n={p ? p.bestStars : 0} />
                  </span>
                  <span className="text-[13px] hl-muted">{s.blurb}</span>
                  <span className="flex items-center justify-between text-[12px] hl-faint">
                    <span>{s.count} questions{s.timed ? ' · timed' : ''}</span>
                    <span>{p ? `best ${p.best}/${s.count} · played ${p.attempts}×` : 'not played yet'}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

function CardGroup({ label, cards, fourColor, size = 'lg', state }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="hl-label">{label}</span>
      <div className="flex flex-wrap gap-1.5">{cards.map((c) => <PlayingCard key={c} card={c} size={size} fourColor={fourColor} state={state ? state(c) : null} />)}</div>
    </div>
  );
}

function ChoiceQuestion({ q, answer, onAnswer, fourColor }) {
  const done = answer !== undefined;
  const tiles = q.options.some((o) => o.cards);
  const styleFor = (o) => {
    if (!done) return {};
    if (o.id === q.answer) return { borderColor: 'var(--good)', boxShadow: '0 0 0 1px var(--good)' };
    if (o.id === answer) return { borderColor: 'var(--crit)', boxShadow: '0 0 0 1px var(--crit)' };
    return { opacity: 0.55 };
  };
  const mark = (o) => (done && o.id === q.answer ? <Check size={16} color="var(--good)" strokeWidth={3} /> : done && o.id === answer ? <X size={16} color="var(--crit)" strokeWidth={3} /> : null);
  return (
    <div className="flex flex-col gap-4">
      {q.cards.length > 0 && (
        <div className="flex flex-wrap gap-x-6 gap-y-3">
          {q.cards.map((g) => <CardGroup key={g.label} label={g.label} cards={g.cards} fourColor={fourColor} size={g.cards.length > 2 ? 'lg' : 'md'} />)}
        </div>
      )}
      {tiles ? (
        <div className="grid grid-cols-2 gap-2">
          {q.options.map((o) => (
            <button key={o.id} type="button" disabled={done} onClick={() => onAnswer(o.id)} className="hl-sub p-3 flex flex-col items-start gap-2 text-left disabled:cursor-default" style={styleFor(o)}>
              <span className="flex items-center gap-2 text-[13px] font-semibold w-full">{o.label}<span className="ml-auto">{mark(o)}</span></span>
              <span className="flex flex-wrap gap-1">{o.cards.map((c) => <PlayingCard key={c} card={c} size={o.cards.length > 2 ? 'sm' : 'md'} fourColor={fourColor} />)}</span>
              {(done || !q.hideSubs) && o.sub && <span className="text-[12px] hl-muted">{o.sub}</span>}
            </button>
          ))}
        </div>
      ) : (
        <div className="grid gap-2" style={{ gridTemplateColumns: q.options.length > 3 ? 'repeat(2, minmax(0,1fr))' : `repeat(${q.options.length}, minmax(0,1fr))` }}>
          {q.options.map((o) => (
            <button key={o.id} type="button" disabled={done} onClick={() => onAnswer(o.id)} className="hl-btn hl-big flex items-center justify-center gap-2 text-center disabled:cursor-default !opacity-100" style={styleFor(o)}>
              {o.label}{mark(o)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Best5Question({ q, answer, onAnswer, fourColor }) {
  const [sel, setSel] = useState([]);
  const [cat, setCat] = useState(null);
  const done = answer !== undefined;
  const result = done ? checkAnswer(q, answer) : null;
  const toggle = (c) => { if (done) return; setSel((s) => (s.includes(c) ? s.filter((x) => x !== c) : s.length >= 5 ? s : [...s, c])); };
  const stateOf = (c) => {
    if (!done) return sel.includes(c) ? 'sel' : null;
    if (result.fiveOK) return answer.five.includes(c) ? 'right' : 'dim';
    if (q.best.five.includes(c)) return 'right';
    return answer.five.includes(c) ? 'wrong' : 'dim';
  };
  const Row = ({ label, cards }) => (
    <div className="flex flex-col gap-1.5"><span className="hl-label">{label}</span>
      <div className="flex flex-wrap gap-1.5">{cards.map((c) => <PlayingCard key={c} card={c} size="lg" fourColor={fourColor} state={stateOf(c)} onClick={done ? undefined : () => toggle(c)} />)}</div>
    </div>
  );
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-x-6 gap-y-3"><Row label="Your cards" cards={q.hole} /><Row label="Board" cards={q.board} /></div>
      <span className="text-[13px] hl-muted">{done ? (result.fiveOK ? 'Right five cards.' : 'Green: the best five.') : `${sel.length} of 5 cards selected`}</span>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
        {CAT_OPTIONS.map((o) => (
          <button key={o.id} type="button" disabled={done} className="hl-chipbtn !py-2.5 !text-[13px] disabled:cursor-default" aria-pressed={!done && cat === o.id}
            style={done ? (o.id === q.best.category ? { borderColor: 'var(--good)', boxShadow: '0 0 0 1px var(--good)' } : o.id === answer.category ? { borderColor: 'var(--crit)' } : { opacity: 0.5 }) : undefined}
            onClick={() => setCat(o.id)}>{o.label}</button>
        ))}
      </div>
      {!done && <button type="button" className="hl-btn hl-btn-primary hl-big" disabled={sel.length !== 5 || cat == null} onClick={() => onAnswer({ five: sel, category: cat })}>Check</button>}
    </div>
  );
}

function feedbackFor(q, answer) {
  if (q.kind === 'best5') {
    const r = checkAnswer(q, answer);
    const notes = [`The best hand is ${q.best.desc}.`];
    if (!r.fiveOK) notes.push(`Your five made ${describeScore(score(answer.five, 5))}.`);
    if (!r.catOK) notes.push(`You named it ${CATEGORY_NAMES[answer.category]}; it is ${q.best.name}.`);
    if (q.best.holeUsed === 0) notes.push('The board plays: neither of your cards improves the best five.');
    if (q.best.equivalentSets > 1) notes.push(`${q.best.equivalentSets} different sets of five tie for best here; any of them counts.`);
    return { correct: r.correct, text: notes.join(' '), reveal: r.fiveOK ? [] : [{ label: 'Best five', cards: q.best.five }] };
  }
  return { correct: answer === q.answer, text: q.explain, reveal: q.reveal || [] };
}

function SessionRunner({ run, setRun, onExit, onDone, fourColor }) {
  const def = TRAINING_SESSIONS.find((s) => s.key === run.key);
  const q = run.questions[run.idx];
  const answer = run.answers[run.idx];
  const done = answer !== undefined;
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!def.timed || run.finished) return undefined;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [def.timed, run.finished]);
  const answerIt = (a) => setRun((r) => ({ ...r, answers: Object.assign([...r.answers], { [r.idx]: a }) }));
  const next = () => {
    if (run.idx + 1 < run.questions.length) setRun((r) => ({ ...r, idx: r.idx + 1 }));
    else { setRun((r) => ({ ...r, finished: Date.now() })); onDone(run); }
  };
  useEffect(() => {
    const k = (e) => { if (e.key === 'Enter' && done && e.target.tagName !== 'BUTTON') { e.preventDefault(); next(); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });
  if (run.finished) return <SessionSummary run={run} def={def} onRetry={() => onExit(run.key)} onBack={() => onExit(null)} fourColor={fourColor} />;
  const fb = done ? feedbackFor(q, answer) : null;
  const elapsed = Math.round(((run.finished || now) - run.t0) / 1000);
  return (
    <div className="mx-auto w-full max-w-[720px] flex flex-col gap-4 hl-noselect">
      <div className="flex items-center gap-3">
        <button type="button" className="hl-iconbtn" aria-label="Leave session" onClick={() => onExit(null)}><X size={18} /></button>
        <div className="flex-1 flex flex-col gap-1">
          <div className="flex items-center justify-between text-[13px]"><span className="font-semibold">{def.title}</span><span className="hl-mono hl-muted">{run.idx + 1} / {run.questions.length}{def.timed ? ` · ${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}` : ''}</span></div>
          <div className="h-1.5 rounded-full overflow-hidden" style={{ background: '#25343c' }}><div className="h-full rounded-full" style={{ width: `${((run.idx + (done ? 1 : 0)) / run.questions.length) * 100}%`, background: 'var(--brass)', transition: 'width .25s' }} /></div>
        </div>
      </div>
      <div className="hl-panel p-4 sm:p-5 flex flex-col gap-4">
        <h2 className="hl-display text-[19px] font-semibold">{q.prompt}</h2>
        {q.kind === 'best5'
          ? <Best5Question key={run.idx} q={q} answer={answer} onAnswer={answerIt} fourColor={fourColor} />
          : <ChoiceQuestion key={run.idx} q={q} answer={answer} onAnswer={answerIt} fourColor={fourColor} />}
      </div>
      {fb && (
        <div className="hl-panel p-4 flex flex-col gap-3 hl-in" role="status">
          <span className="flex items-center gap-2 hl-display text-[17px] font-semibold">
            {fb.correct ? <Check size={18} color="var(--good)" strokeWidth={3} /> : <X size={18} color="var(--crit)" strokeWidth={3} />}{fb.correct ? 'Correct' : 'Not quite'}
          </span>
          <p className="text-[14px] hl-muted">{fb.text}</p>
          {fb.reveal.map((g) => <CardGroup key={g.label} label={g.label} cards={g.cards} fourColor={fourColor} size="sm" />)}
          <button type="button" className="hl-btn hl-btn-primary hl-big" onClick={next} autoFocus>{run.idx + 1 < run.questions.length ? 'Next question' : 'See results'}</button>
        </div>
      )}
    </div>
  );
}

function SessionSummary({ run, def, onRetry, onBack, fourColor }) {
  const results = run.questions.map((q, i) => ({ q, a: run.answers[i], fb: feedbackFor(q, run.answers[i]) }));
  const correct = results.filter((r) => r.fb.correct).length;
  const stars = starsFor(correct, results.length);
  const secs = Math.round((run.finished - run.t0) / 1000);
  const [open, setOpen] = useState(null);
  return (
    <div className="mx-auto w-full max-w-[720px] flex flex-col gap-4">
      <div className="hl-panel p-5 flex flex-col items-center text-center gap-2 hl-in">
        <span className="hl-label">{def.title}</span>
        <Stars n={stars} size={34} />
        <span className="hl-display text-[34px] font-extrabold">{correct} / {results.length}</span>
        <span className="text-[14px] hl-muted">{stars === 3 ? 'Perfect session.' : stars === 2 ? 'Strong: one more push for three stars.' : stars === 1 ? 'Getting there. Read the explanations below, then try again.' : 'Review the misses below; each one explains the rule.'} {Math.floor(secs / 60)}:{String(secs % 60).padStart(2, '0')} total.</span>
        <div className="grid grid-cols-2 gap-2 w-full mt-2">
          <button type="button" className="hl-btn hl-big" onClick={onBack}>All sessions</button>
          <button type="button" className="hl-btn hl-btn-primary hl-big flex items-center justify-center gap-2" onClick={onRetry}><RotateCcw size={16} />New questions</button>
        </div>
      </div>
      <section className="flex flex-col gap-2">
        <h3 className="hl-label px-1">Your answers</h3>
        {results.map((r, i) => (
          <div key={i} className="hl-sub">
            <button type="button" className="w-full text-left px-3 py-3 flex items-center gap-2" aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)}>
              {r.fb.correct ? <Check size={16} color="var(--good)" strokeWidth={3} className="shrink-0" /> : <X size={16} color="var(--crit)" strokeWidth={3} className="shrink-0" />}
              <span className="text-[14px] flex-1 min-w-0 truncate">{i + 1}. {r.q.prompt}</span>
              <ChevronRight size={16} className="hl-brass shrink-0" style={{ transform: open === i ? 'rotate(90deg)' : 'none' }} />
            </button>
            {open === i && (
              <div className="px-3 pb-3 flex flex-col gap-2">
                {r.q.kind === 'best5'
                  ? <CardGroup label="Your cards + board" cards={[...r.q.hole, ...r.q.board]} fourColor={fourColor} size="sm" state={(c) => (r.q.best.five.includes(c) ? 'hl' : null)} />
                  : r.q.cards.map((g) => <CardGroup key={g.label} label={g.label} cards={g.cards} fourColor={fourColor} size="sm" />)}
                <p className="text-[13px] hl-muted">{r.fb.text}</p>
              </div>
            )}
          </div>
        ))}
      </section>
    </div>
  );
}

function TrainView({ settings, active }) {
  const [progress, setProgress] = usePersistentState('holdem-lab:training:v1', {});
  const [run, setRun] = useState(null);
  useBackHandler(active && run != null, () => setRun(null));
  const start = useCallback((key) => { setRun({ key, questions: makeSession(key), idx: 0, answers: [], t0: Date.now(), finished: null }); window.scrollTo({ top: 0 }); }, []);
  const onDone = useCallback((r) => {
    const correct = r.questions.filter((q, i) => feedbackFor(q, r.answers[i]).correct).length;
    setProgress((p) => {
      const old = p[r.key] || { attempts: 0, best: 0, bestStars: 0, answered: 0, correct: 0 };
      return { ...p, [r.key]: { attempts: old.attempts + 1, best: Math.max(old.best, correct), bestStars: Math.max(old.bestStars, starsFor(correct, r.questions.length)), answered: old.answered + r.questions.length, correct: old.correct + correct, last: Date.now() } };
    });
  }, [setProgress]);
  useEffect(() => { if (run) window.scrollTo({ top: 0 }); }, [run && run.idx]);
  if (run) return <SessionRunner run={run} setRun={setRun} onExit={(again) => { if (again) start(again); else setRun(null); }} onDone={onDone} fourColor={settings.fourColor} />;
  return <TrainHub progress={progress} onStart={start} />;
}

/* ---------- Learn ---------- */

function LearnView({ settings, page, setPage }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="mx-auto w-full max-w-[1100px]">
        <Seg label="Learn" value={page} onChange={setPage} options={[{ value: 'guide', label: 'Mental maths guide', icon: Brain }, { value: 'rules', label: 'Rules', icon: BookOpen }]} />
      </div>
      {page === 'guide' ? <GuideView settings={settings} /> : <RulesView settings={settings} />}
    </div>
  );
}

/* ---------- App ---------- */

export default function HoldemLab() {
  const [settings, setSettings] = usePersistentState('holdem-lab:settings:v3', DEFAULT_SETTINGS);
  const [reviews, setReviews] = usePersistentState('holdem-lab:moves:v3', []);
  const [view, setView] = useState('play');
  const [learnPage, setLearnPage] = useState('guide');
  const [playSheet, setPlaySheet] = useState(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const go = useCallback((v, page) => { setView(v); if (page) setLearnPage(page); window.scrollTo({ top: 0 }); }, []);
  useEffect(() => {
    // Android back button: close the topmost sheet, else return to the table, else leave the app.
    window.__holdemBack = () => {
      const top = backStack[backStack.length - 1];
      if (top) { top(); return true; }
      if (viewRef.current !== 'play') { go('play'); return true; }
      return false;
    };
    return () => { delete window.__holdemBack; };
  }, [go]);
  const views = [
    { key: 'play', label: 'Play', icon: Spade },
    { key: 'train', label: 'Train', icon: Target },
    { key: 'learn', label: 'Learn', icon: BookOpen },
  ];
  const isApp = typeof window !== 'undefined' && window.__HOLDEM_ANDROID__;
  return (
    <div className="hl-root">
      <style>{CSS}</style>
      <header className="hl-top">
        <div className="mx-auto w-full max-w-[1100px] flex items-center justify-between gap-3 py-2">
          <div className="flex items-center gap-2.5">
            <div className="flex items-center justify-center w-8 h-8 rounded-lg" style={{ background: 'radial-gradient(circle at 35% 30%,#2b7d59,#13402f)', boxShadow: '0 0 0 2px #5a3a22' }}>
              <span className="text-[16px] leading-none" style={{ color: '#fbf8f1' }}>{SUIT_SYMBOLS[0]}</span>
            </div>
            <span className="hl-display text-[19px] font-extrabold leading-none">Hold&apos;em Lab</span>
          </div>
          <div className="flex items-center gap-2">
            <div className="hidden md:block">
              <nav className="hl-seg" aria-label="Sections">
                {views.map((v) => <button key={v.key} type="button" aria-pressed={view === v.key} onClick={() => go(v.key)}><v.icon size={14} />{v.label}</button>)}
              </nav>
            </div>
            {view === 'play' && (
              <>
                <button type="button" className="hl-iconbtn" aria-label="Your play and hand history" onClick={() => setPlaySheet('history')}><History size={18} /></button>
                <button type="button" className="hl-iconbtn" aria-label="Table settings" onClick={() => setPlaySheet('settings')}><Settings size={18} /></button>
              </>
            )}
          </div>
        </div>
      </header>
      <main className="hl-main">
        <div hidden={view !== 'play'}>
          <PlayView settings={settings} setSettings={setSettings} reviews={reviews} setReviews={setReviews} onGoGuide={() => go('learn', 'guide')} active={view === 'play'} sheet={playSheet} setSheet={setPlaySheet} />
        </div>
        {view === 'train' && <TrainView settings={settings} active />}
        {view === 'learn' && <LearnView settings={settings} page={learnPage} setPage={setLearnPage} />}
        {!isApp && (
          <footer className="hidden md:flex mx-auto w-full max-w-[1100px] text-[11px] hl-faint flex-wrap gap-x-4 gap-y-1 pt-6">
            <span className="flex items-center gap-1"><HelpCircle size={12} />Keys: F fold · C check/call · R bet/raise · A all-in · N next hand · Enter continue</span>
            <span>Blinds 5/10, stacks 1,000 (100 BB).</span>
          </footer>
        )}
      </main>
      <nav className="hl-bottom md:hidden" aria-label="Sections">
        {views.map((v) => (
          <button key={v.key} type="button" aria-current={view === v.key ? 'page' : undefined} onClick={() => go(v.key)}>
            <v.icon size={22} strokeWidth={view === v.key ? 2.4 : 1.8} />{v.label}
          </button>
        ))}
      </nav>
    </div>
  );
}
