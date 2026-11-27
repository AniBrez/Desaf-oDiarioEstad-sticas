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
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Info, Brain, Calculator, Target, TrendingUp, RotateCcw, Play, ChevronRight,
  X, Check, Eye, EyeOff, BookOpen, Layers, Sigma, Percent, Scale, Trophy, Zap, Shuffle,
  GraduationCap, Lightbulb, History, Users, Bot, Coins, HelpCircle, AlertTriangle, Timer,
  Grid3x3, Sparkles, ListChecks, Crosshair,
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
    .map((q) => ({ idx: q.id, name: q.name, arch: q.arch, weights: g.ranges[q.id], stack: q.stack, streetBet: q.streetBet, totalBet: q.totalBet, allIn: q.allIn }));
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
  if (lossBB <= 0.25) return { key: 'best', label: 'Best play', tone: 'pos' };
  if (lossBB <= 1.5) return { key: 'small', label: 'Small leak', tone: 'warn' };
  if (lossBB <= 5) return { key: 'mistake', label: 'Mistake', tone: 'neg' };
  return { key: 'blunder', label: 'Blunder', tone: 'neg' };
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
 * 10. Interface
 * ========================================================================================= */

const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,600;12..96,800&family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;600&display=swap');
.hl-root{--ink:#0b1114;--panel:#121b20;--panel2:#18242b;--line:#25343c;--line2:#34474f;--text:#e8ede9;--muted:#9fb0ac;--faint:#7a8c88;--brass:#d9a441;--brass-ink:#1c1405;--pos:#338ced;--neg:#eb6263;--mid:#6b7780;--good:#0aac23;--warn:#fbb315;--serious:#f18a59;--crit:#dc3c3d;
color-scheme:dark;background:var(--ink);color:var(--text);font-family:Inter,ui-sans-serif,system-ui,-apple-system,'Segoe UI',sans-serif;font-size:14px;line-height:1.5;min-height:100vh;
padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px));padding-block:12px 48px;box-sizing:border-box}
.hl-root *{box-sizing:border-box}
.hl-display{font-family:'Bricolage Grotesque',Inter,ui-sans-serif,system-ui,sans-serif;letter-spacing:-0.01em;text-wrap:balance}
.hl-mono{font-family:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-variant-numeric:tabular-nums}
.hl-num{font-variant-numeric:tabular-nums}
.hl-panel{background:var(--panel);border:1px solid var(--line);border-radius:14px}
.hl-sub{background:var(--panel2);border:1px solid var(--line);border-radius:10px}
.hl-muted{color:var(--muted)}.hl-faint{color:var(--faint)}.hl-brass{color:var(--brass)}
.hl-bl{border-color:var(--line)}
.hl-label{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--faint);font-weight:600}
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
.hl-btn{border-radius:10px;padding:.55rem .9rem;font-weight:600;border:1px solid var(--line2);background:var(--panel2);color:var(--text);transition:background .15s,border-color .15s,box-shadow .15s;cursor:pointer;line-height:1.2}
.hl-btn:hover:not(:disabled){border-color:#4a616b;background:#1f2e36}
.hl-btn:disabled{opacity:.45;cursor:not-allowed}
.hl-btn-primary{background:var(--brass);color:var(--brass-ink);border-color:var(--brass)}
.hl-btn-primary:hover:not(:disabled){background:#e8b85c;border-color:#e8b85c}
.hl-best{box-shadow:0 0 0 2px var(--brass),0 0 16px rgba(217,164,65,.35)}
.hl-chipbtn{border-radius:999px;padding:.3rem .7rem;font-size:12px;font-weight:600;border:1px solid var(--line2);background:transparent;color:var(--text);cursor:pointer}
.hl-chipbtn[aria-pressed=true]{background:var(--brass);color:var(--brass-ink);border-color:var(--brass)}
.hl-seg{display:inline-flex;border:1px solid var(--line2);border-radius:10px;padding:2px;background:var(--panel2);gap:2px}
.hl-seg button{border-radius:8px;padding:.35rem .7rem;font-size:13px;font-weight:600;color:var(--muted);background:transparent;cursor:pointer;display:inline-flex;align-items:center;gap:.35rem}
.hl-seg button[aria-pressed=true]{background:var(--brass);color:var(--brass-ink)}
.hl-tab{padding:.45rem .7rem;font-size:13px;font-weight:600;color:var(--muted);border-bottom:2px solid transparent;white-space:nowrap;display:inline-flex;align-items:center;gap:.35rem;cursor:pointer;background:transparent}
.hl-tab[aria-selected=true]{color:var(--text);border-bottom-color:var(--brass)}
.hl-range{accent-color:var(--brass);width:100%}
.hl-select{background:var(--panel2);border:1px solid var(--line2);border-radius:8px;color:var(--text);padding:.3rem .5rem;font-size:13px}
.hl-input{background:var(--panel2);border:1px solid var(--line2);border-radius:8px;color:var(--text);padding:.35rem .5rem;font-size:14px;width:6.5rem}
.hl-root button:focus-visible,.hl-root input:focus-visible,.hl-root select:focus-visible,.hl-root [tabindex]:focus-visible{outline:2px solid var(--brass);outline-offset:2px}
.hl-chip{background:radial-gradient(circle at 35% 30%,#f4dc9c,#d9a441 55%,#9c711f);border:2px dashed rgba(255,255,255,.55);width:16px;height:16px;border-radius:999px;display:inline-block}
.hl-dealer{background:#f6f1e6;color:#1c1405;border:2px solid #c9bea6;font-weight:800;font-size:11px;width:22px;height:22px;border-radius:999px;display:flex;align-items:center;justify-content:center}
.hl-var{font-family:'JetBrains Mono',ui-monospace,monospace;font-style:italic;color:var(--brass)}
.hl-tip{background:#0b1114;border:1px solid var(--line2);border-radius:8px;padding:6px 8px;font-size:12px;pointer-events:none;white-space:nowrap}
@keyframes hl-in{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}
.hl-in{animation:hl-in .22s ease-out both}
@keyframes hl-pulse{0%,100%{opacity:.35}50%{opacity:1}}
.hl-pulse{animation:hl-pulse 1.1s ease-in-out infinite}
@media (prefers-reduced-motion:reduce){.hl-in,.hl-pulse{animation:none}.hl-hl,.hl-sel{transform:none}.hl-card{transition:none}}
`;

const fmtPct = (x, d = 1) => (x == null || !Number.isFinite(x) ? '–' : `${(x * 100).toFixed(d)}%`);
const fmtSigned = (x, d = 1) => (x == null || !Number.isFinite(x) ? '–' : `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(d)}`);
const fmtInt = (x) => Math.round(x).toLocaleString('en-US');
const fmtNum = (x, d = 1) => (Math.abs(x - Math.round(x)) < 1e-9 ? fmtInt(x) : x.toFixed(d));

const DEFAULT_SETTINGS = {
  numPlayers: 2, archetypes: ['tag', 'lp', 'station'], mode: 'coach', fourColor: true, hints: true,
  speed: 'normal', estimate: true, drillMode: 'tricky',
};
const SPEED_MS = { slow: 1300, normal: 750, fast: 260 };
const configFromSettings = (s) => ({ numPlayers: s.numPlayers, archetypes: s.archetypes.slice(0, s.numPlayers - 1), startingStack: 1000, sb: 5, bb: 10 });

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
function Section({ title, icon: Icon, children, right }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="hl-display text-[15px] font-semibold flex items-center gap-2">{Icon && <Icon size={16} className="hl-brass" />}{title}</h3>
        {right}
      </div>
      {children}
    </section>
  );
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
function Toggle({ checked, onChange, label, id }) {
  return (
    <label htmlFor={id} className="inline-flex items-center gap-2 text-[13px] cursor-pointer select-none hl-muted">
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="hl-range w-4 h-4" style={{ width: 16 }} />
      {label}
    </label>
  );
}

/** Tall segmented bar: one whole split into Win / Tie / Lose. */
function WTLBar({ win, tie, lose, id }) {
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
            className="relative flex items-center pl-1.5 overflow-visible" style={{ width: `${p.v * 100}%`, background: p.color, borderRadius: 4, minWidth: 2, outline: hover === p ? '2px solid var(--text)' : 'none' }}>
            {p.v >= 0.14 && <span className="text-[12px] font-semibold hl-num" style={{ color: p.ink }}>{fmtPct(p.v, 0)}</span>}
          </div>
        ))}
        {hover && <div className="hl-tip absolute -top-9 left-0 z-10"><strong className="hl-num">{fmtPct(hover.v, 2)}</strong> <span className="hl-muted">{hover.name}</span></div>}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[12px] hl-muted" id={id}>
        {parts.map((p) => <span key={p.name} className="inline-flex items-center gap-1.5"><span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ background: p.color }} />{p.name} <span className="hl-num" style={{ color: 'var(--text)' }}>{fmtPct(p.v)}</span></span>)}
      </div>
    </div>
  );
}

/** Horizontal bars around a zero baseline (EV of each action). */
function EVBars({ actions, bestKey, bb }) {
  const max = Math.max(1e-9, ...actions.map((a) => Math.abs(a.ev)));
  return (
    <div className="flex flex-col gap-1.5" role="table" aria-label="Expected value of each action">
      {actions.map((a) => {
        const w = (Math.abs(a.ev) / max) * 50;
        const pos = a.ev >= 0;
        return (
          <div key={a.key} role="row" className="grid items-center gap-2 text-[13px]" style={{ gridTemplateColumns: 'minmax(0,1.3fr) minmax(0,1fr) 4.6rem' }} title={`${a.label}: EV ${fmtSigned(a.ev)} chips (${fmtSigned(a.ev / bb, 2)} BB)`}>
            <span role="cell" className="flex items-center gap-1.5 min-w-0">
              {a.key === bestKey ? <Check size={14} className="hl-brass shrink-0" /> : <span className="w-3.5 shrink-0" />}
              <span className={`truncate ${a.key === bestKey ? 'font-semibold' : ''}`}>{a.label}</span>
            </span>
            <span role="cell" className="relative h-3" aria-hidden="true">
              <span className="absolute top-[-3px] bottom-[-3px] left-1/2 w-px" style={{ background: 'var(--line2)' }} />
              <span className="absolute top-0 h-3" style={{
                left: pos ? '50%' : `${50 - w}%`, width: `${Math.max(w, a.ev === 0 ? 0 : 0.6)}%`, background: pos ? 'var(--pos)' : 'var(--neg)',
                borderRadius: pos ? '0 4px 4px 0' : '4px 0 0 4px',
              }} />
            </span>
            <span role="cell" className="hl-mono text-right">{fmtSigned(a.ev)}</span>
          </div>
        );
      })}
      <div className="flex justify-between text-[11px] hl-faint pt-1"><span>Chips from this decision on. 1 BB = {bb}.</span><span className="inline-flex items-center gap-2"><span className="inline-flex items-center gap-1"><span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ background: 'var(--neg)' }} />loses</span><span className="inline-flex items-center gap-1"><span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ background: 'var(--pos)' }} />wins</span></span></div>
    </div>
  );
}

function niceTicks(min, max, count = 4) {
  const raw = (max - min || 1) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return { lo, hi, ticks };
}

/** EV of a bet as a function of fold equity f: a straight line from (0, X) to (1, P). */
function EVLine({ P, X, fModel, fUser, refEV, refLabel }) {
  const W = 340, H = 150, L = 44, R = 10, T = 12, B = 26;
  const ys = [X, P, 0, refEV ?? 0];
  const { lo, hi, ticks } = niceTicks(Math.min(...ys), Math.max(...ys));
  const x = (f) => L + f * (W - L - R);
  const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const ev = (f) => f * P + (1 - f) * X;
  const [hf, setHf] = useState(null);
  const svgRef = useRef(null);
  const onMove = (e) => {
    const rect = svgRef.current.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * W;
    setHf(clamp((px - L) / (W - L - R), 0, 1));
  };
  const breakEven = X < 0 && P - X !== 0 ? -X / (P - X) : null;
  return (
    <div className="relative w-full">
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" onPointerMove={onMove} onPointerLeave={() => setHf(null)} role="img"
        aria-label={`EV of this bet rises from ${fmtNum(X)} chips at zero fold equity to ${fmtNum(P)} chips if the opponent always folds.`}>
        {ticks.map((t, i) => (
          <g key={i}>
            <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="#25343c" strokeWidth="1" />
            <text x={L - 6} y={y(t) + 4} textAnchor="end" fontSize="10" fill="#9fb0ac" className="hl-mono">{t.toLocaleString('en-US')}</text>
          </g>
        ))}
        <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} stroke="#6b7780" strokeWidth="1" />
        {[0, 0.25, 0.5, 0.75, 1].map((f) => <text key={f} x={x(f)} y={H - 8} textAnchor="middle" fontSize="10" fill="#9fb0ac" className="hl-mono">{Math.round(f * 100)}%</text>)}
        {refEV != null && (
          <g>
            <line x1={L} x2={W - R} y1={y(refEV)} y2={y(refEV)} stroke="#9fb0ac" strokeWidth="1" />
            <text x={W - R} y={y(refEV) - 4} textAnchor="end" fontSize="10" fill="#9fb0ac">{refLabel} {fmtSigned(refEV)}</text>
          </g>
        )}
        <line x1={x(0)} y1={y(ev(0))} x2={x(1)} y2={y(ev(1))} stroke="#d9a441" strokeWidth="2" strokeLinecap="round" />
        {breakEven != null && breakEven > 0 && breakEven < 1 && <line x1={x(breakEven)} x2={x(breakEven)} y1={y(0) - 5} y2={y(0) + 5} stroke="#e8ede9" strokeWidth="1.5" />}
        <circle cx={x(fModel)} cy={y(ev(fModel))} r="5" fill="#d9a441" stroke="#121b20" strokeWidth="2" />
        {Math.abs(fUser - fModel) > 0.001 && <circle cx={x(fUser)} cy={y(ev(fUser))} r="5" fill="#338ced" stroke="#121b20" strokeWidth="2" />}
        {hf != null && <line x1={x(hf)} x2={x(hf)} y1={T} y2={H - B} stroke="#9fb0ac" strokeWidth="1" />}
        <rect x={L} y={T} width={W - L - R} height={H - T - B} fill="transparent" />
      </svg>
      {hf != null && (
        <div className="hl-tip absolute top-1" style={{ left: `${(x(hf) / W) * 100}%`, transform: 'translateX(-50%)' }}>
          <strong className="hl-num">{fmtSigned(ev(hf))} chips</strong> <span className="hl-muted">at f = {fmtPct(hf, 0)}</span>
        </div>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] hl-muted pl-10">
        <span>x: fold equity f</span><span>y: EV in chips</span>
        <span className="inline-flex items-center gap-1"><span className="inline-block w-2 h-2 rounded-full" style={{ background: '#d9a441' }} />model f</span>
        <span className="inline-flex items-center gap-1"><span className="inline-block w-2 h-2 rounded-full" style={{ background: '#338ced' }} />your f</span>
        {breakEven != null && breakEven > 0 && breakEven < 1 && <span>break-even f = {fmtPct(breakEven)}</span>}
      </div>
    </div>
  );
}

/** 13x13 starting-hand grid shaded by range weight. */
function RangeGrid({ classAvg, classN }) {
  const [hover, setHover] = useState(null);
  const cells = [];
  for (let i = 0; i < 13; i++) for (let j = 0; j < 13; j++) cells.push(i * 13 + j);
  const info = hover != null ? `${CLASS_NAMES[hover]}: weight ${fmtPct(classAvg[hover], 0)} of ${classN[hover]} live combo${classN[hover] === 1 ? '' : 's'} (${fmtNum(classAvg[hover] * classN[hover], 1)} weighted)` : 'Hover or focus a cell for its weight. Brighter = more likely.';
  return (
    <div className="flex flex-col gap-2">
      <div className="grid gap-[2px] w-full max-w-[420px]" style={{ gridTemplateColumns: 'repeat(13,minmax(0,1fr))' }} role="grid" aria-label="Opponent range by starting hand">
        {cells.map((cls) => {
          const w = classN[cls] ? classAvg[cls] : 0;
          const alpha = classN[cls] ? 0.06 + 0.94 * w : 0;
          return (
            <div key={cls} role="gridcell" tabIndex={0} onMouseEnter={() => setHover(cls)} onFocus={() => setHover(cls)} onMouseLeave={() => setHover(null)}
              aria-label={`${CLASS_NAMES[cls]} ${fmtPct(w, 0)}`}
              className="aspect-square flex items-center justify-center text-[8px] sm:text-[10px] font-semibold rounded-[3px] select-none"
              style={{ background: classN[cls] ? `rgba(217,164,65,${alpha})` : 'transparent', border: classN[cls] ? 'none' : '1px solid #25343c', color: alpha > 0.55 ? '#1c1405' : '#c7d3d0', outline: hover === cls ? '2px solid #e8ede9' : 'none' }}>
              {CLASS_NAMES[cls]}
            </div>
          );
        })}
      </div>
      <div className="flex items-center gap-2 text-[11px] hl-muted">
        <span>0%</span><span className="h-2 w-28 rounded" style={{ background: 'linear-gradient(90deg, rgba(217,164,65,.06), rgba(217,164,65,1))' }} /><span>100%</span>
        <span className="ml-1">suited above the diagonal, offsuit below</span>
      </div>
      <div className="text-[12px] min-h-[1.5em]" aria-live="polite">{info}</div>
    </div>
  );
}

/* ---------- Mechanics guide ---------- */

function hintContent(topic, g) {
  const n = g.players.length;
  const roles = seatRoles(n, g.button);
  const hero = g.players[0];
  const heroTurn = !g.handOver && g.toAct === 0;
  const legal = heroTurn ? legalActions(g, 0) : null;
  const P = potTotal(g);
  const bets = P - g.pot;
  const { sb, bb } = g.config;
  const name = (i) => (g.players[i].isHero ? 'you' : g.players[i].name);
  const order = (() => {
    const pre = g.street === 'preflop';
    const start = pre ? (n === 2 ? g.sbIdx : (g.bbIdx + 1) % n) : (g.button + 1) % n;
    return Array.from({ length: n }, (_, k) => (start + k) % n).filter((i) => !g.players[i].folded).map((i) => `${g.players[i].isHero ? 'You' : g.players[i].name} (${roles[i]})`);
  })();
  const now = (s) => `Right now: ${s}`;
  switch (topic) {
    case 'button': return {
      title: 'The dealer button',
      body: [
        'The button (D) marks the nominal dealer. It moves one seat to the left after every hand, so everyone takes turns in every position.',
        'After the flop the button always acts last. Acting last is an advantage: you see what everyone else did before you decide.',
        n === 2 ? 'Heads-up the button also posts the small blind and acts first before the flop, then last on the flop, turn and river.' : 'The two seats to the button’s left post the small and big blinds.',
        now(`${g.players[g.button].isHero ? 'you have' : g.players[g.button].name + ' has'} the button.`),
      ],
    };
    case 'blinds': return {
      title: 'Small blind and big blind',
      body: [
        `Blinds are forced bets that seed the pot before any cards are seen: small blind ${sb}, big blind ${bb}.`,
        'The big blind is the opening bet. Before the flop everyone must call it, raise, or fold. If nobody raises, the big blind gets an option to check or raise when the action comes back.',
        'A player who cannot cover a blind posts what they have and is all-in. The others still have to call the full big blind to play.',
        now(`${name(g.sbIdx)} posted the small blind, ${name(g.bbIdx)} the big blind.`),
      ],
    };
    case 'pot': return {
      title: 'The pot',
      body: [
        'The pot holds every chip put in this hand. Chips bet on the current street sit in front of each player until the round ends, then are swept into the middle.',
        'In the math lab: P0 = the pot before the latest bet, B = that bet, P = P0 + B = everything in the middle now, C = what you must add to call.',
        'If a player is all-in, the chips they cannot match form side pots: each player can only win, from each opponent, as much as they put in themselves.',
        'Uncalled chips are returned. If you bet 100 and the only caller has 60, the extra 40 comes back to you.',
        now(`${g.pot} collected from earlier streets + ${bets} bet this street = P ${P}.`),
      ],
    };
    case 'street': return {
      title: 'Streets',
      body: [
        'A hand has up to four betting rounds: pre-flop (two hole cards each), flop (three shared cards), turn (a fourth) and river (a fifth). Then the showdown.',
        'A round ends when everyone still in has acted and has put in the same amount, or is all-in. If everyone checks, the round ends with no bets.',
        'When only one player who can still bet is left (the others are all-in), there is no more betting: the remaining cards are dealt straight out.',
        now(`${STREET_LABEL[g.street]}.`),
      ],
    };
    case 'position': {
      const snapIp = (() => {
        const ord = Array.from({ length: n }, (_, k) => (g.button + 1 + k) % n).filter((i) => !g.players[i].folded);
        return ord[ord.length - 1] === 0;
      })();
      return {
        title: 'Position and order of action',
        body: [
          'Pre-flop the action starts left of the big blind (heads-up: with the button). After the flop it starts with the first player left of the button, and the button acts last.',
          'Acting later is worth chips: you see bets and checks before deciding, you can control the pot size and you get to bluff when others show weakness.',
          `Your seat this hand: ${roles[0]}. ${hero.folded ? 'You have folded.' : snapIp ? 'After the flop you are in position (you act last).' : 'After the flop you are out of position (someone acts after you).'}`,
          `Order this street: ${order.join(' → ')}.`,
        ],
      };
    }
    case 'board': return {
      title: 'The board',
      body: [
        'Community cards that every player shares. Your hand is the best five cards out of your two hole cards and the board; you may use both, one or none of your hole cards.',
        'Board texture: a "wet" board (suited, connected) gives many draws, so strong hands should bet to deny equity. A "dry" board (rainbow, disconnected) changes little on later streets.',
        g.board.length ? now(`${g.board.map(cardText).join(' ')}.`) : now('no community cards yet.'),
      ],
    };
    case 'fold': return {
      title: 'Fold',
      body: [
        'Give up the hand. The chips you already put in stay in the pot, so folding has EV 0 from this point.',
        'You can only fold when facing a bet. With nothing to call, check instead: it is free.',
        legal ? (legal.canFold ? now(`you face ${legal.toCallRaw} more, so folding is legal.`) : now('no bet to fold to: checking is free.')) : 'It is not your turn.',
      ],
    };
    case 'check': return {
      title: 'Check',
      body: [
        'Pass without betting. Only legal when nobody has bet this round (or, pre-flop, when you are the big blind and nobody raised).',
        legal ? now(legal.canCheck ? 'checking is legal.' : `you face a bet of ${legal.toCallRaw}, so you must call, raise or fold.`) : 'It is not your turn.',
      ],
    };
    case 'call': return {
      title: 'Call',
      body: [
        'Match the current bet. If you have fewer chips than the bet, you can still call all-in for what you have; the unmatched part of the bet is returned or forms a side pot you cannot win.',
        'A call is profitable at showdown when your equity E is above the pot odds C / (P + C).',
        legal ? (legal.canCall ? now(`calling costs ${legal.callAmount}${legal.callIsAllIn ? ' (your whole stack)' : ''}.`) : now('there is nothing to call.')) : 'It is not your turn.',
      ],
    };
    case 'raise': return {
      title: 'Bet and raise',
      body: [
        'A bet opens the betting on a street (minimum one big blind). A raise increases an existing bet.',
        'Minimum raise: the new total must be at least the current bet plus the size of the last full raise. Example: blinds 5/10, someone raises to 30 (a raise of 20), so the next raise must be to at least 50.',
        'In no-limit you may bet up to all of your chips. An all-in for less than a full raise does not reopen the betting for players who already acted: they may only call or fold.',
        legal ? (legal.canRaise ? now(`${legal.isBet ? 'bet' : 'raise to'} anything from ${legal.minTo} to ${legal.maxTo} (all-in).`) : legal.raiseLocked ? now('the last all-in was not a full raise, so you may only call or fold.') : now('raising is not possible (no opponent can respond, or you cannot cover more than a call).')) : 'It is not your turn.',
      ],
    };
    case 'allin': return {
      title: 'All-in',
      body: [
        'Put every chip you have in. Nobody can make you fold once you are all-in: you play for the pot you have matched, and the rest of the board is dealt.',
        'If your all-in is smaller than a full raise it still counts, but does not let players who already acted re-raise.',
        legal ? now(`your stack is ${hero.stack} (total ${legal.maxTo} this street).`) : 'It is not your turn.',
      ],
    };
    case 'sizing': return {
      title: 'Bet sizing buttons',
      body: [
        'Pot-fraction sizes: a bet of 1/2 pot is half of P. A raise of "1/2 pot" calls first and then raises half of the pot after your call: raise to = current bet + fraction × (P + C).',
        'Bigger bets give the opponent worse pot odds and must be called less often, but risk more when they are called.',
        heroTurn && legal?.canRaise ? now(`legal range ${legal.minTo}–${legal.maxTo}.`) : 'Sizes appear when you can bet or raise.',
      ],
    };
    case 'hand': return {
      title: 'Your best hand',
      body: [
        'Highlighted cards are the five that make your best hand. Hands compare by category first (straight flush, four of a kind, full house, flush, straight, three of a kind, two pair, one pair, high card), then by the ranks inside the category, then by kickers.',
        'Suits never break ties. If two players’ best five have identical ranks, they split the pot.',
        'A-2-3-4-5 is the lowest straight (the wheel: the Ace plays low); 10-J-Q-K-A is the highest (Broadway).',
      ],
    };
    default: return { title: 'Guide', body: [] };
  }
}

function HintDialog({ topic, game, onClose }) {
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  if (!topic) return null;
  const h = hintContent(topic, game);
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center" style={{ background: 'rgba(5,8,10,.6)', paddingBottom: 'env(safe-area-inset-bottom, 0px)' }} onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby="hl-hint-title" className="hl-panel hl-in w-full sm:max-w-md m-0 sm:m-4 p-4 sm:p-5 flex flex-col gap-3 max-h-[80vh] overflow-y-auto" style={{ borderRadius: 16 }} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <h2 id="hl-hint-title" className="hl-display text-lg font-semibold flex items-center gap-2"><Lightbulb size={18} className="hl-brass" />{h.title}</h2>
          <button type="button" className="hl-btn !p-1.5" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        {h.body.map((p, i) => <p key={i} className={p.startsWith('Right now') ? 'hl-sub px-3 py-2 text-[13px]' : 'text-[14px] hl-muted'} style={p.startsWith('Right now') ? { color: 'var(--text)' } : undefined}>{p}</p>)}
      </div>
    </div>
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

function Seat({ g, i, settings, highlightFive, onHint, analysisReady }) {
  const p = g.players[i];
  const n = g.players.length;
  const roles = seatRoles(n, g.button);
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
      <div className={`hl-panel px-2 sm:px-2.5 py-1 flex flex-col items-center min-w-[84px] ${isTurn ? 'hl-best' : ''}`} style={won ? { borderColor: 'var(--brass)' } : undefined}>
        <div className="flex items-center gap-1.5 text-[12px] font-semibold whitespace-nowrap">
          {p.isHero ? <Users size={12} className="hl-brass" /> : <Bot size={12} className="hl-muted" />}
          <span>{p.name}</span>
          {!p.isHero && <span className="hl-faint font-medium hidden sm:inline">{ARCHETYPES[p.arch]?.short}</span>}
          <span className="rounded px-1 text-[10px] font-bold" style={{ background: '#25343c', color: '#cfd9d6' }}>{roles[i]}</span>
          {p.isHero && <HintButton topic="position" onHint={onHint} show={settings.hints} label="Position" />}
          {i === g.bbIdx && !p.isHero && <HintButton topic="blinds" onHint={onHint} show={settings.hints} label="Blinds" />}
        </div>
        <div className="hl-mono text-[13px]">{fmtInt(p.stack)}</div>
        <div className="text-[11px] h-4 leading-4 whitespace-nowrap">
          {isTurn && !p.isHero ? <span className="hl-pulse hl-brass">thinking…</span>
            : isTurn && p.isHero ? <span className="hl-brass">your move{settings.mode === 'coach' && !analysisReady ? ' · computing…' : ''}</span>
              : won ? <span className="hl-brass font-semibold">wins {fmtInt(winAmt)}{hand ? ` · ${hand.name}` : ''}</span>
                : p.lastAction ? <span className="hl-muted">{p.lastAction.text}</span>
                  : p.allIn ? <span className="hl-muted">all-in</span> : <span>&nbsp;</span>}
        </div>
      </div>
    </div>
  );
}

function PokerTable({ g, settings, onHint, heroFive, analysisReady }) {
  const n = g.players.length;
  const seats = SEATS[n];
  const betPos = BET_POS[n];
  const P = g.handOver && g.result ? g.result.pots.reduce((s, pt) => s + pt.amount, 0) : potTotal(g);
  const showdownFive = g.result?.type === 'showdown' ? (() => {
    const best = g.result.pots[0];
    return g.result.hands[best.winners[0]]?.five || null;
  })() : null;
  const five = showdownFive || heroFive;
  const boardState = (c) => (five ? (five.includes(c) ? 'hl' : 'dim') : null);
  const dealer = DEALER_POS[n][g.button];
  return (
    <div className="relative w-full px-1 pt-[76px] pb-[104px] sm:pt-[92px] sm:pb-[128px]">
      <div className="hl-felt relative w-full mx-auto rounded-[999px] aspect-[5/4] sm:aspect-[2/1] max-w-[820px]">
        {/* street + hand number */}
        <div className="absolute flex items-center gap-1.5" style={{ left: '50%', top: '33%', transform: 'translate(-50%,-50%)' }}>
          <span className="rounded-full px-2.5 py-0.5 text-[12px] font-semibold" style={{ background: 'rgba(0,0,0,.35)', color: '#f1ead8' }}>{STREET_LABEL[g.street]} · Hand {g.handId}</span>
          <HintButton topic="street" onHint={onHint} show={settings.hints} label="Streets" />
        </div>
        {/* board */}
        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 flex items-center gap-1 sm:gap-1.5">
          {[0, 1, 2, 3, 4].map((k) => <div key={k} className={g.board[k] != null ? 'hl-in' : ''}><PlayingCard card={g.board[k] ?? null} size="board" fourColor={settings.fourColor} state={g.board[k] != null ? boardState(g.board[k]) : null} /></div>)}
          <span className="absolute -right-2.5 -top-2.5"><HintButton topic="board" onHint={onHint} show={settings.hints} label="Board" /></span>
        </div>
        {/* pot */}
        <div className="absolute left-1/2 flex items-center gap-1.5" style={{ top: '66%', transform: 'translate(-50%,-50%)' }}>
          <span className="rounded-full px-3 py-1 text-[13px] font-semibold flex items-center gap-1.5" style={{ background: 'rgba(0,0,0,.4)', color: '#f6efdc' }}>
            <span className="hl-chip" /> Pot <span className="hl-mono">{fmtInt(P)}</span>
            {P !== g.pot && g.pot > 0 && <span className="text-[11px] font-normal" style={{ color: '#cfe0d6' }}>({fmtInt(g.pot)} + {fmtInt(P - g.pot)} bet)</span>}
          </span>
          <HintButton topic="pot" onHint={onHint} show={settings.hints} label="Pot" />
        </div>
        {/* bets in front of players */}
        {g.players.map((p, i) => p.streetBet > 0 && (
          <div key={`b${i}`} className="absolute flex items-center gap-1 rounded-full px-2 py-0.5 text-[12px] font-semibold hl-mono" style={{ left: `${betPos[i].x}%`, top: `${betPos[i].y}%`, transform: 'translate(-50%,-50%)', background: 'rgba(0,0,0,.45)', color: '#f6efdc' }}>
            <span className="hl-chip" />{fmtInt(p.streetBet)}
          </div>
        ))}
        {/* dealer button */}
        <div className="absolute flex items-center gap-1" style={{ left: `${dealer.x}%`, top: `${dealer.y}%`, transform: 'translate(-50%,-50%)' }}>
          <span className="hl-dealer" title="Dealer button">D</span>
          <HintButton topic="button" onHint={onHint} show={settings.hints} label="Dealer button" />
        </div>
        {/* seats */}
        {g.players.map((p, i) => (
          <div key={p.id} className="absolute" style={{ left: `${seats[i].x}%`, top: `${seats[i].y}%`, transform: `translate(-50%, ${seats[i].ty}%)` }}>
            <Seat g={g} i={i} settings={settings} onHint={onHint} analysisReady={analysisReady} highlightFive={p.isHero ? five : g.result?.type === 'showdown' && !p.folded ? five : null} />
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------- Action bar ---------- */

function ActionBar({ g, settings, an, onAct, onNext, raiseTo, setRaiseTo, estimate, setEstimate, onHint }) {
  const heroTurn = !g.handOver && g.toAct === 0;
  const hero = g.players[0];
  const coach = settings.mode === 'coach';
  const ready = an && an.status === 'done';
  const legal = heroTurn ? legalActions(g, 0) : null;
  const sizes = heroTurn ? sizingOptions(g, 0) : [];
  const customEV = useMemo(() => {
    if (!coach || !ready || !legal?.canRaise || !raiseTo) return null;
    try { return evOfChoice(an, { type: legal.isBet ? 'bet' : 'raise', to: raiseTo }); } catch (e) { return null; }
  }, [coach, ready, an, raiseTo, legal?.canRaise, legal?.isBet]);
  if (g.handOver) {
    const r = g.result;
    const net = hero.stack - g.config.startingStack * (1 + hero.rebuys);
    return (
      <div className="hl-panel p-3 sm:p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-0.5 min-w-0">
          <div className="hl-display text-[16px] font-semibold flex items-center gap-2"><Trophy size={16} className="hl-brass" />
            {r ? (r.winners.includes(0) ? (r.winners.length > 1 && r.pots.every((pt) => pt.winners.length > 1) ? 'Split pot' : 'You win the pot') : `${r.winners.map((w) => g.players[w].name).join(' and ')} ${r.winners.length > 1 ? 'win' : 'wins'}`) : 'Ready'}
          </div>
          <div className="text-[13px] hl-muted">{r ? r.pots.map((pt, k) => `${r.pots.length > 1 ? (k === 0 ? 'Main pot' : `Side pot ${k}`) + ' ' : ''}${fmtInt(pt.amount)}: ${pt.winners.map((w) => g.players[w].name).join(' & ')}${pt.desc ? ` (${pt.desc})` : ''}`).join(' · ') : ''}</div>
          <div className="text-[12px] hl-faint">Session: {net >= 0 ? '+' : '−'}{fmtInt(Math.abs(net))} chips ({fmtSigned(net / g.config.bb, 1)} BB) over {g.handId} hand{g.handId === 1 ? '' : 's'}{hero.rebuys ? `, ${hero.rebuys} rebuy${hero.rebuys > 1 ? 's' : ''}` : ''}</div>
        </div>
        <button type="button" className="hl-btn hl-btn-primary flex items-center gap-2" onClick={onNext}><Play size={16} />Deal next hand <span className="text-[11px] opacity-70">N</span></button>
      </div>
    );
  }
  if (!heroTurn) {
    return (
      <div className="hl-panel p-3 sm:p-4 flex items-center gap-2 text-[14px] hl-muted min-h-[64px]">
        <Timer size={16} className="hl-brass hl-pulse" />
        {g.runout ? 'Everyone left is all-in: dealing the rest of the board.' : hero.folded ? `You folded. ${g.players[g.toAct]?.name ?? 'The table'} to act…` : `${g.players[g.toAct]?.name ?? 'Opponent'} is thinking…`}
      </div>
    );
  }
  const evFor = (key) => (coach && ready ? an.actions.find((a) => a.key === key)?.ev : null);
  const bestKey = coach && ready ? an.best.key : null;
  const raiseKey = sizes.find((s) => s.to === raiseTo) ? `r${raiseTo}` : null;
  const EVTag = ({ v }) => (v == null ? null : <span className="hl-mono text-[11px] font-medium opacity-80">EV {fmtSigned(v)}</span>);
  const raiseVerb = legal.isBet ? 'Bet' : 'Raise to';
  const bestIsRaise = bestKey && bestKey.startsWith('r');
  return (
    <div className="hl-panel p-3 sm:p-4 flex flex-col gap-3">
      {settings.mode === 'training' && settings.estimate && (
        <div className="hl-sub px-3 py-2 flex flex-wrap items-center gap-3">
          <label htmlFor="hl-estimate" className="text-[13px] flex items-center gap-1.5"><Crosshair size={14} className="hl-brass" />Your equity estimate</label>
          <input id="hl-estimate" type="range" min="0" max="100" step="1" value={Math.round(estimate * 100)} onChange={(e) => setEstimate(Number(e.target.value) / 100)} className="hl-range flex-1 min-w-[140px]" />
          <span className="hl-mono w-12 text-right">{Math.round(estimate * 100)}%</span>
        </div>
      )}
      <div className="flex flex-wrap items-stretch gap-2">
        {legal.canFold && (
          <div className="flex items-center gap-1">
            <button type="button" className={`hl-btn flex flex-col items-start ${bestKey === 'fold' ? 'hl-best' : ''}`} onClick={() => onAct({ type: 'fold' })}>
              <span>Fold <span className="text-[11px] opacity-60">F</span></span><EVTag v={evFor('fold')} />
            </button>
            <HintButton topic="fold" onHint={onHint} show={settings.hints} label="Fold" />
          </div>
        )}
        {legal.canCheck && (
          <div className="flex items-center gap-1">
            <button type="button" className={`hl-btn flex flex-col items-start ${bestKey === 'check' ? 'hl-best' : ''}`} onClick={() => onAct({ type: 'check' })}>
              <span>Check <span className="text-[11px] opacity-60">C</span></span><EVTag v={evFor('check')} />
            </button>
            <HintButton topic="check" onHint={onHint} show={settings.hints} label="Check" />
          </div>
        )}
        {legal.canCall && (
          <div className="flex items-center gap-1">
            <button type="button" className={`hl-btn flex flex-col items-start ${bestKey === 'call' ? 'hl-best' : ''}`} onClick={() => onAct({ type: 'call' })}>
              <span>Call {fmtInt(legal.callAmount)}{legal.callIsAllIn ? ' (all-in)' : ''} <span className="text-[11px] opacity-60">C</span></span><EVTag v={evFor('call')} />
            </button>
            <HintButton topic="call" onHint={onHint} show={settings.hints} label="Call" />
          </div>
        )}
        {legal.canRaise && (
          <div className="flex items-center gap-1">
            <button type="button" className={`hl-btn hl-btn-primary flex flex-col items-start ${raiseKey && raiseKey === bestKey ? 'hl-best' : ''}`} onClick={() => onAct({ type: legal.isBet ? 'bet' : 'raise', to: raiseTo })}>
              <span>{raiseVerb} {fmtInt(raiseTo)}{raiseTo === legal.maxTo ? ' (all-in)' : ''} <span className="text-[11px] opacity-60">R</span></span>
              {customEV != null && <span className="hl-mono text-[11px] font-medium opacity-80">EV {fmtSigned(customEV)}</span>}
            </button>
            <HintButton topic="raise" onHint={onHint} show={settings.hints} label={legal.isBet ? 'Bet' : 'Raise'} />
          </div>
        )}
        {legal.canRaise && raiseTo !== legal.maxTo && (
          <div className="flex items-center gap-1">
            <button type="button" className={`hl-btn flex flex-col items-start ${bestKey === `r${legal.maxTo}` ? 'hl-best' : ''}`} onClick={() => onAct({ type: 'allin' })}>
              <span>All-in {fmtInt(legal.maxTo)} <span className="text-[11px] opacity-60">A</span></span><EVTag v={evFor(`r${legal.maxTo}`)} />
            </button>
            <HintButton topic="allin" onHint={onHint} show={settings.hints} label="All-in" />
          </div>
        )}
        {!legal.canRaise && legal.raiseLocked && <span className="self-center text-[12px] hl-muted">The last all-in was not a full raise: you may only call or fold.</span>}
      </div>
      {legal.canRaise && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {sizes.map((s) => {
              const ev = evFor(`r${s.to}`);
              return (
                <button key={s.key} type="button" className="hl-chipbtn flex items-center gap-1" aria-pressed={raiseTo === s.to} onClick={() => setRaiseTo(s.to)}
                  style={bestIsRaise && bestKey === `r${s.to}` ? { borderColor: 'var(--brass)' } : undefined} title={`${raiseVerb} ${s.to}`}>
                  {bestIsRaise && bestKey === `r${s.to}` && <Check size={12} />}{s.label}<span className="hl-mono opacity-70">{s.to}</span>{ev != null && <span className="hl-mono opacity-70">· {fmtSigned(ev, 0)}</span>}
                </button>
              );
            })}
            <HintButton topic="sizing" onHint={onHint} show={settings.hints} label="Bet sizing" />
          </div>
          <div className="flex items-center gap-3">
            <input type="range" aria-label={`${raiseVerb} amount`} min={legal.minTo} max={legal.maxTo} step="1" value={raiseTo} onChange={(e) => setRaiseTo(Number(e.target.value))} className="hl-range flex-1" />
            <input type="number" aria-label={`${raiseVerb} amount in chips`} className="hl-input hl-mono" min={legal.minTo} max={legal.maxTo} value={raiseTo}
              onChange={(e) => setRaiseTo(clamp(Math.round(Number(e.target.value) || legal.minTo), legal.minTo, legal.maxTo))} />
          </div>
          <div className="text-[11px] hl-faint">Legal: {legal.isBet ? 'bet' : 'raise to'} {legal.minTo}–{legal.maxTo}. {legal.isBet ? 'Minimum bet is one big blind.' : `Minimum raise adds the last full raise (${g.lastFullRaise}) to the current bet (${g.currentBet}).`}</div>
        </div>
      )}
    </div>
  );
}

/* ---------- Hand readout and log ---------- */

function HandReadout({ g, settings, onHint }) {
  const hero = g.players[0];
  const showHero = settings.mode === 'coach' || g.handOver;
  if (g.result?.type === 'showdown') {
    return (
      <div className="hl-panel p-3 sm:p-4 flex flex-col gap-2">
        <h3 className="hl-display text-[15px] font-semibold flex items-center gap-2"><Eye size={16} className="hl-brass" />Showdown</h3>
        {g.players.filter((p) => !p.folded).map((p) => {
          const h = g.result.hands[p.id];
          const won = g.result.winners.includes(p.id);
          return (
            <div key={p.id} className="flex flex-wrap items-center gap-2 text-[13px]">
              <span className="w-14 font-semibold">{p.name}</span>
              <div className="flex gap-1">{h.five.map((c) => <PlayingCard key={c} card={c} size="xs" fourColor={settings.fourColor} state={won ? 'hl' : null} />)}</div>
              <span className={won ? 'font-semibold' : 'hl-muted'}>{h.desc}{h.holeUsed === 0 ? ' (board plays)' : ''}</span>
              {won && <Trophy size={14} className="hl-brass" />}
            </div>
          );
        })}
      </div>
    );
  }
  if (hero.folded || !hero.hole.length) return null;
  if (!showHero) {
    return <div className="hl-panel p-3 text-[13px] hl-muted flex items-center gap-2"><EyeOff size={14} />Training mode: read your own hand. Your best five, highlighted, appears with the grade in the lab after you act.</div>;
  }
  if (g.board.length < 3) {
    const cls = classOfCards(hero.hole[0], hero.hole[1]);
    return (
      <div className="hl-panel p-3 sm:p-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
        <span className="hl-label">Your hand</span>
        <span className="hl-display text-[16px] font-semibold">{CLASS_NAMES[cls]}</span>
        <span className="hl-muted">top {fmtPct(CLASS_TOP[cls], 1)} of starting hands · {fmtPct(PREFLOP_EQ[cls])} all-in vs a random hand</span>
      </div>
    );
  }
  const bf = bestFive([...hero.hole, ...g.board], 2);
  const used = bf.five.filter((c) => hero.hole.includes(c));
  const rc = rankCounts([...hero.hole, ...g.board]);
  let setNote = '';
  if (bf.category === 3) {
    const tr = field(bf.score, 0);
    const holeTr = hero.hole.filter((c) => c >> 2 === tr).length;
    setNote = holeTr === 2 ? 'A set: a pocket pair plus one on the board (well hidden).' : holeTr === 1 ? 'Trips: one hole card plus a pair on the board (your kicker matters).' : '';
  }
  return (
    <div className="hl-panel p-3 sm:p-4 flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="hl-label">Your best five</span>
        <HintButton topic="hand" onHint={onHint} show={settings.hints} label="Hand ranking" />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex gap-1">{bf.five.map((c) => <PlayingCard key={c} card={c} size="sm" fourColor={settings.fourColor} state="hl" />)}</div>
        <div className="flex flex-col min-w-0">
          <span className="hl-display text-[16px] font-semibold">{bf.desc}</span>
          <span className="text-[12px] hl-muted">
            {bf.holeUsed === 0 ? 'The board plays: your hole cards do not improve the best five.' : `Uses ${used.length === 2 ? 'both hole cards' : `one hole card (${used.map(cardText).join('')})`} and ${5 - used.length} from the board.`}
            {setNote && ` ${setNote}`}
            {rc.filter((k) => k === 2).length === 3 && ' Three pairs in seven cards: only the best two count.'}
          </span>
        </div>
      </div>
    </div>
  );
}

function ActionLog({ g }) {
  const groups = [];
  for (const e of g.log) {
    const label = STREET_LABEL[e.street] || 'Showdown';
    if (!groups.length || groups[groups.length - 1].label !== label) groups.push({ label, items: [] });
    groups[groups.length - 1].items.push(e);
  }
  return (
    <div className="hl-panel p-3 sm:p-4 flex flex-col gap-2">
      <h3 className="hl-display text-[15px] font-semibold flex items-center gap-2"><History size={16} className="hl-brass" />Hand history</h3>
      <div className="flex flex-col gap-2 max-h-72 overflow-y-auto pr-1">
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
    </div>
  );
}

/* ---------- Math & Strategy Lab ---------- */

const LAB_TABS = [
  { key: 'decision', label: 'Decision', icon: Target },
  { key: 'equity', label: 'Equity', icon: Percent },
  { key: 'odds', label: 'Odds & MDF', icon: Scale },
  { key: 'ev', label: 'EV', icon: Sigma },
  { key: 'outs', label: 'Outs', icon: Layers },
  { key: 'range', label: 'Range', icon: Grid3x3 },
  { key: 'session', label: 'Session', icon: ListChecks },
];

function GradeBadge({ grade }) {
  const map = { best: ['var(--good)', Check], small: ['var(--warn)', AlertTriangle], mistake: ['var(--serious)', AlertTriangle], blunder: ['var(--crit)', X] };
  const [c, Icon] = map[grade.key] || map.best;
  return <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] font-semibold" style={{ border: `1px solid ${c}`, color: 'var(--text)' }}><Icon size={13} color={c} strokeWidth={3} />{grade.label}</span>;
}

function ReviewCard({ review, bb, previous = false, fourColor = true }) {
  if (!review) return null;
  return (
    <div className="hl-sub p-3 flex flex-col gap-2 hl-in text-left">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="hl-label">{previous ? 'Your previous decision' : 'Your decision'} · {STREET_LABEL[review.street]}</span>
        <GradeBadge grade={gradeLabel(review.lossBB)} />
      </div>
      {review.handDesc && (
        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          <span className="hl-muted">Your hand:</span>
          {(review.five || review.hole || []).map((c) => <PlayingCard key={c} card={c} size="xs" fourColor={fourColor} state={review.five ? 'hl' : null} />)}
          <span className="font-semibold">{review.handDesc}</span>
        </div>
      )}
      <div className="text-[14px]">You chose <strong>{review.label}</strong> (EV <span className="hl-mono">{fmtSigned(review.ev)}</span>). Best: <strong>{review.bestLabel}</strong> (EV <span className="hl-mono">{fmtSigned(review.bestEV)}</span>).</div>
      <div className="text-[13px] hl-muted">EV loss: <span className="hl-mono" style={{ color: 'var(--text)' }}>{fmtNum(review.loss, 1)} chips = {review.lossBB.toFixed(2)} BB</span></div>
      {review.estimate != null && (
        <div className="text-[13px] hl-muted">Equity estimate: you said <span className="hl-mono" style={{ color: 'var(--text)' }}>{fmtPct(review.estimate, 0)}</span>, actual {fmtPct(review.E)} against the range (off by {(review.estErr * 100).toFixed(1)} points).</div>
      )}
      <div className="text-[11px] hl-faint">1 BB = {bb} chips. Graded by EV loss: under 0.25 BB is best play, under 1.5 BB a small leak, under 5 BB a mistake, more is a blunder.</div>
    </div>
  );
}

function DecisionTab({ an, review, bb, fourColor }) {
  return (
    <div className="flex flex-col gap-4">
      <ReviewCard review={review} bb={bb} fourColor={fourColor} />
      <div className="hl-sub p-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col">
          <span className="hl-label">Highest-EV play</span>
          <span className="hl-display text-[20px] font-semibold flex items-center gap-2"><Sparkles size={18} className="hl-brass" />{an.best.label}</span>
        </div>
        <div className="text-right">
          <div className="hl-mono text-[18px]">{fmtSigned(an.best.ev)}</div>
          <div className="hl-mono text-[12px] hl-muted">{fmtSigned(an.best.ev / bb, 2)} BB</div>
        </div>
      </div>
      <Section title="Every legal action, ranked by EV" icon={TrendingUp}>
        <EVBars actions={an.ranked} bestKey={an.best.key} bb={bb} />
      </Section>
      <Section title="Why" icon={Brain}>
        <ul className="flex flex-col gap-1.5 text-[13px] leading-relaxed">
          {an.explanation.map((l, i) => <li key={i} className="flex gap-2"><ChevronRight size={14} className="hl-brass shrink-0 mt-1" /><span className={i === an.explanation.length - 1 ? 'hl-faint' : ''}>{l}</span></li>)}
        </ul>
      </Section>
    </div>
  );
}

function equityMethodText(an) {
  const s = an.snap;
  const U = 52 - 2 - s.board.length;
  if (an.multi) {
    return `Monte Carlo: ${fmtInt(an.range.trials)} trials. Each deals all ${s.opps.length} opponents a hand (from their range, or any two cards for the raw figure, with card removal) and completes the board.`;
  }
  const t = an.table;
  if (s.board.length === 5) return `Exact: every one of the C(${U},2) = ${fmtInt(nCr(U, 2))} possible opponent hands is compared with yours.`;
  if (s.board.length === 4) return `Exact enumeration: C(${U},2) = ${fmtInt(nCr(U, 2))} opponent hands × ${U - 2} river cards = ${fmtInt(t.trials)} showdowns.`;
  if (s.board.length === 3) return `Monte Carlo: ${t.perCombo} random turn-and-river runouts for each of the ${fmtInt(t.live.length)} possible opponent hands = ${fmtInt(t.trials)} trials (exact would need ${fmtInt(t.live.length * nCr(U - 2, 2))} showdowns).`;
  return `Monte Carlo: ${t.perCombo} random five-card boards for each of the ${fmtInt(t.live.length)} possible opponent hands = ${fmtInt(t.trials)} trials.`;
}

function EquityTab({ an }) {
  const s = an.snap;
  const opp = s.opps.length === 1 ? s.opps[0] : null;
  const rs = an.oppRanges;
  const Col = ({ title, sub, e }) => (
    <div className="hl-sub p-3 flex flex-col gap-2 min-w-0">
      <div className="flex flex-col">
        <span className="hl-label">{title}</span>
        <span className="text-[12px] hl-muted">{sub}</span>
      </div>
      <div className="flex flex-col"><span className="hl-display text-[28px] font-semibold hl-num leading-tight">{fmtPct(e.E)}</span><span className="text-[12px] hl-muted">equity E · {e.se > 0 ? `± ${(e.se * 100).toFixed(2)} pts (1 SE)` : 'exact'}</span></div>
      <WTLBar win={e.win} tie={e.tie} lose={e.lose} />
    </div>
  );
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Col title="Raw equity" sub={`vs ${s.opps.length === 1 ? 'a uniformly random hand' : `${s.opps.length} random hands`}`} e={an.raw} />
        <Col title="Range-adjusted equity" sub={opp ? `vs ${opp.name}’s range: ${fmtPct(rs[0].stats.pct)} of hands` : `vs the ranges: ${rs.map((r) => `${r.name} ${fmtPct(r.stats.pct, 0)}`).join(', ')}`} e={an.range} />
      </div>
      <Section title="How it is computed" icon={Calculator}>
        <Formula><Vr>E</Vr> = P(win) + 0.5 · P(tie) = {fmtPct(an.range.win, 2)} + 0.5 · {fmtPct(an.range.tie, 2)} = <strong>{fmtPct(an.range.E, 2)}</strong></Formula>
        <p className="text-[13px] hl-muted">{equityMethodText(an)}</p>
        {an.range.se > 0 && <p className="text-[12px] hl-faint">± is one standard error of the Monte Carlo estimate. The range figure weights each opponent hand by how likely the model says it is, given every action so far.</p>}
        {an.raw.counts && (
          <p className="text-[13px] hl-muted">Against any two cards you beat <span className="hl-mono" style={{ color: 'var(--text)' }}>{fmtInt(an.raw.counts.wins)}</span>, tie <span className="hl-mono" style={{ color: 'var(--text)' }}>{fmtInt(an.raw.counts.ties)}</span> and lose to <span className="hl-mono" style={{ color: 'var(--text)' }}>{fmtInt(an.raw.counts.losses)}</span> of the {fmtInt(an.raw.combos)} possible hands. Weighted by the range: {fmtNum(an.range.counts.wins, 1)} / {fmtNum(an.range.counts.ties, 1)} / {fmtNum(an.range.counts.losses, 1)} of {fmtNum(an.range.combos, 1)} weighted combos.</p>
        )}
      </Section>
      {an.draws && an.draws.outs.length > 0 && (
        <Section title="Outs vs. the Rule of 2 and 4" icon={Layers}>
          <OutsMath d={an.draws} />
          <p className="text-[12px] hl-faint">Hitting an out is not the same as equity: equity also counts the times you win without improving, and the times an out still loses.</p>
        </Section>
      )}
    </div>
  );
}

function OutsMath({ d }) {
  const N = d.outs.length, U = d.unseen;
  const exact = d.pByRiver;
  const err = d.rule - exact;
  return (
    <div className="flex flex-col gap-1">
      {d.cardsToCome === 2 ? (
        <>
          <Formula>P(hit by river) = 1 − <Frac n={`C(${U - N},2)`} d={`C(${U},2)`} /> = 1 − <Frac n={fmtInt(nCr(U - N, 2))} d={fmtInt(nCr(U, 2))} /> = <strong>{fmtPct(exact, 2)}</strong></Formula>
          <Formula>P(hit on the turn) = <Frac n={<Vr>N</Vr>} d={<Vr>U</Vr>} /> = <Frac n={N} d={U} /> = {fmtPct(d.pNext, 2)}</Formula>
          <Formula>Rule of 4: 4 × {N} = {fmtPct(d.rule, 0)} → error {fmtSigned(err * 100, 2)} pts</Formula>
        </>
      ) : (
        <>
          <Formula>P(hit on the river) = <Frac n={<Vr>N</Vr>} d={<Vr>U</Vr>} /> = <Frac n={N} d={U} /> = <strong>{fmtPct(exact, 2)}</strong></Formula>
          <Formula>Rule of 2: 2 × {N} = {fmtPct(d.rule, 0)} → error {fmtSigned(err * 100, 2)} pts</Formula>
        </>
      )}
      <p className="text-[12px] hl-faint"><Vr>N</Vr> = {N} outs, <Vr>U</Vr> = {U} unseen cards (52 minus your 2 and the {52 - 2 - U} on the board; opponents’ cards are unknown, so they count as unseen).</p>
    </div>
  );
}

function OddsTab({ an, bb }) {
  const { pot, snap: s } = an;
  const E = an.range.E;
  if (pot.C === 0) {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-[13px] hl-muted">Nothing to call: no pot odds to compare. Here is the price each bet size would give your opponent{an.multi ? 's' : ''}.</p>
        <Formula><Vr>P</Vr> = {fmtInt(s.P)} (pot now)</Formula>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px] hl-num">
            <thead><tr className="hl-label text-left"><th className="py-1 pr-2 font-semibold">Bet</th><th className="pr-2 font-semibold">Their pot odds B/(P+2B)</th><th className="pr-2 font-semibold">They must defend P/(P+B)</th><th className="font-semibold">Bluff works if folds &gt;</th></tr></thead>
            <tbody>
              {s.sizes.map((z) => {
                const Bh = z.to - s.heroStreetBet;
                return (
                  <tr key={z.key} className="border-t hl-bl">
                    <td className="py-1 pr-2 hl-mono">{z.label} ({Bh})</td>
                    <td className="pr-2 hl-mono">{fmtPct(Bh / (s.P + 2 * Bh))}</td>
                    <td className="pr-2 hl-mono">{fmtPct(s.P / (s.P + Bh))}</td>
                    <td className="hl-mono">{fmtPct(Bh / (s.P + Bh))}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-[12px] hl-faint">A pure bluff of B into P breaks even when the opponent folds B/(P+B) of the time. The opponent’s minimum defence frequency is the other side of the same number.</p>
      </div>
    );
  }
  const needed = pot.potOdds;
  const plus = E > needed;
  const rawEV = an.raw.E * (pot.Peff + pot.C) - pot.C;
  return (
    <div className="flex flex-col gap-4">
      <Section title="The variables" icon={Coins}>
        <div className="grid grid-cols-2 gap-2 text-[13px]">
          {[
            ['P0', pot.P0, 'pot before the latest bet'],
            ['B', pot.B, s.facingVoluntary ? 'the opponent’s bet (chips added)' : 'the big blind you face'],
            ['P', pot.P, 'P0 + B: the pot now'],
            ['C', pot.C, 'what you must add to call'],
          ].map(([k, v, d]) => (
            <div key={k} className="hl-sub px-3 py-2"><div className="flex items-baseline justify-between"><Vr>{k}</Vr><span className="hl-mono text-[15px]">{fmtInt(v)}</span></div><div className="text-[11px] hl-muted">{d}</div></div>
          ))}
        </div>
        {pot.uncalled > 0 && <p className="text-[12px] hl-muted">You can only call {pot.C} of the {s.toCallRaw} bet, so {fmtInt(pot.uncalled)} of it can never be won by you. The pot you are playing for is P′ = {fmtInt(pot.Peff)}, and the formulas below use P′.</p>}
      </Section>
      <Section title="Pot odds" icon={Scale}>
        <Formula>Pot odds = <Frac n={<Vr>C</Vr>} d={<><Vr>P</Vr> + <Vr>C</Vr></>} /> = <Frac n={fmtInt(pot.C)} d={`${fmtInt(pot.Peff)} + ${fmtInt(pot.C)}`} /> = <strong>{fmtPct(needed, 2)}</strong></Formula>
        <Formula>As a ratio: <Vr>P</Vr> : <Vr>C</Vr> = {fmtInt(pot.Peff)} : {fmtInt(pot.C)} = <strong>{(pot.Peff / pot.C).toFixed(2)} : 1</strong></Formula>
        <div className="hl-sub px-3 py-2 text-[13px]">
          A call is +EV if and only if <Vr>E</Vr> &gt; <Frac n={<Vr>C</Vr>} d={<><Vr>P</Vr> + <Vr>C</Vr></>} />. Here <Vr>E</Vr> = <span className="hl-mono">{fmtPct(E, 2)}</span> {plus ? '>' : '≤'} <span className="hl-mono">{fmtPct(needed, 2)}</span>, so calling is <strong>{plus ? '+EV' : '−EV'}</strong> ({fmtSigned(E * (pot.Peff + pot.C) - pot.C)} chips).
        </div>
        <p className="text-[12px] hl-muted">With raw equity ({fmtPct(an.raw.E)}) the call would look {an.raw.E > needed ? '+EV' : '−EV'} ({fmtSigned(rawEV)} chips). The range-adjusted number is the one to trust: it accounts for what the opponent’s actions say about their hand.</p>
      </Section>
      {pot.mdf != null ? (
        <Section title="Minimum defence frequency" icon={Target}>
          <Formula>MDF = <Frac n={<Vr>P0</Vr>} d={<><Vr>P0</Vr> + <Vr>B</Vr></>} /> = <Frac n={fmtInt(pot.P0)} d={`${fmtInt(pot.P0)} + ${fmtInt(pot.B)}`} /> = <strong>{fmtPct(pot.mdf, 1)}</strong></Formula>
          <p className="text-[13px] hl-muted">A bluff that risks B = {fmtInt(pot.B)} to win P0 = {fmtInt(pot.P0)} needs you to fold only α = B/(P0+B) = {fmtPct(pot.alpha, 1)} of the time to break even. If you continue (call or raise) with less than {fmtPct(pot.mdf, 0)} of your hands, the opponent profits by betting any two cards. MDF is a defence target for your whole range; whether this particular hand should continue is what the pot odds and EV decide.</p>
          {an.multi && <p className="text-[12px] hl-faint">Multiway, MDF is shared among everyone still to act, so each player can defend less.</p>}
        </Section>
      ) : (
        <p className="text-[12px] hl-faint">MDF applies to a voluntary bet. You are only facing the big blind, so it does not apply here.</p>
      )}
    </div>
  );
}

function EVTab({ an, bb }) {
  const s = an.snap;
  const { pot } = an;
  const E = an.range.E;
  const bets = an.actions.filter((a) => a.model);
  const [sel, setSel] = useState(() => (an.best.model ? an.best.key : bets[0]?.key));
  const [fUser, setFUser] = useState(null);
  const chosen = bets.find((b) => b.key === sel) || bets[0];
  useEffect(() => { setFUser(null); }, [sel, an.key]);
  const passive = an.actions.find((a) => a.type === 'check' || a.type === 'call');
  const fold = an.actions.find((a) => a.type === 'fold');
  const ref = passive || fold;
  return (
    <div className="flex flex-col gap-4">
      <p className="text-[13px] hl-muted"><Vr>E</Vr> = {fmtPct(E, 2)} (range-adjusted), <Vr>P</Vr> = {fmtInt(pot.P)}{pot.C > 0 ? <>, <Vr>C</Vr> = {fmtInt(pot.C)}</> : null}. EV counts chips won from this point, so chips already in the pot are sunk.</p>
      <div className="flex flex-col gap-1">
        {fold && <Formula>EV(Fold) = <strong>0</strong></Formula>}
        {an.actions.find((a) => a.type === 'check') && <Formula>EV(Check) = <Vr>E</Vr> · <Vr>P</Vr> = {E.toFixed(3)} × {fmtInt(pot.P)} = <strong>{fmtSigned(E * pot.P)}</strong></Formula>}
        {an.actions.find((a) => a.type === 'call') && <Formula>EV(Call) = <Vr>E</Vr> · (<Vr>P</Vr> + <Vr>C</Vr>) − <Vr>C</Vr> = {E.toFixed(3)} × ({fmtInt(pot.Peff)} + {fmtInt(pot.C)}) − {fmtInt(pot.C)} = <strong>{fmtSigned(E * (pot.Peff + pot.C) - pot.C)}</strong></Formula>}
      </div>
      {chosen ? (
        <Section title={s.legal.isBet ? 'EV of a bet' : 'EV of a raise'} icon={Sigma}>
          <div className="flex flex-wrap gap-1.5">
            {bets.map((b) => <button key={b.key} type="button" className="hl-chipbtn" aria-pressed={b.key === chosen.key} onClick={() => setSel(b.key)}>{b.sizeLabel} · {b.to}</button>)}
          </div>
          {(() => {
            const m = chosen.model;
            const f = fUser ?? m.f;
            const X = m.E_called * m.potIfCalled - m.heroEff;
            const ev = f * m.P + (1 - f) * X;
            const isRaise = !s.legal.isBet;
            return (
              <div className="flex flex-col gap-2">
                {isRaise ? (
                  <Formula>EV(Raise) = <Vr>f</Vr>·<Vr>P</Vr> + (1 − <Vr>f</Vr>)·[<Vr>E</Vr><sub>called</sub>·(<Vr>P</Vr> + 2·<Vr>B</Vr><sub>hero</sub> − <Vr>C</Vr>) − <Vr>B</Vr><sub>hero</sub>]</Formula>
                ) : (
                  <Formula>EV(Bet) = <Vr>f</Vr>·<Vr>P</Vr> + (1 − <Vr>f</Vr>)·[<Vr>E</Vr><sub>called</sub>·(<Vr>P</Vr> + 2·<Vr>B</Vr><sub>hero</sub>) − <Vr>B</Vr><sub>hero</sub>]</Formula>
                )}
                <Formula>= {f.toFixed(3)}×{fmtInt(m.P)} + {(1 - f).toFixed(3)}×[{m.E_called.toFixed(3)}×{fmtInt(m.potIfCalled)} − {fmtInt(m.heroEff)}] = <strong>{fmtSigned(ev)}</strong> chips ({fmtSigned(ev / bb, 2)} BB)</Formula>
                <p className="text-[12px] hl-muted">
                  <Vr>B</Vr><sub>hero</sub> = {fmtInt(m.B_hero)} chips you add{isRaise ? ` (${fmtInt(pot.C)} to call + ${fmtInt(m.B_hero - pot.C)} raise)` : ''}. Pot if called = {fmtInt(m.potIfCalled)}.
                  {m.heroEff < m.B_hero && ` The opponent can only call ${fmtInt(m.V)} more, so only ${fmtInt(m.heroEff)} of your chips are really at risk.`}
                  {' '}<Vr>E</Vr><sub>called</sub> = {fmtPct(m.E_called)}: your equity against only the hands that continue{an.multi ? ' (all opponents’ continuing ranges)' : ''}.
                </p>
                <div className="hl-sub p-3 flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2 text-[13px]">
                    <label htmlFor="hl-f">Fold equity <Vr>f</Vr></label>
                    <span className="hl-mono">{fmtPct(f, 0)} {fUser == null ? '(model)' : `(model ${fmtPct(m.fModel, 0)})`}</span>
                  </div>
                  <input id="hl-f" type="range" min="0" max="100" step="1" value={Math.round(f * 100)} onChange={(e) => setFUser(Number(e.target.value) / 100)} className="hl-range" />
                  <div className="flex items-center justify-between text-[12px] hl-muted">
                    <span>Model f = {an.multi ? 'chance every opponent folds' : `share of ${s.opps[0].name}’s range that folds to this size`}, from the {an.multi ? 'archetypes’' : `${ARCHETYPES[s.opps[0].arch]?.short}`} strategy.</span>
                    {fUser != null && <button type="button" className="hl-chipbtn shrink-0" onClick={() => setFUser(null)}><RotateCcw size={11} className="inline mr-1" />model</button>}
                  </div>
                  <EVLine P={m.P} X={X} fModel={m.fModel} fUser={f} refEV={ref?.ev} refLabel={ref ? `EV(${ref.type === 'check' ? 'Check' : ref.type === 'call' ? 'Call' : 'Fold'})` : ''} />
                  {ref && <p className="text-[12px]">{ev > ref.ev ? `At f = ${fmtPct(f, 0)} this ${isRaise ? 'raise' : 'bet'} beats ${ref.label.toLowerCase()} by ${fmtNum(ev - ref.ev, 1)} chips.` : `At f = ${fmtPct(f, 0)} ${ref.label.toLowerCase()} is better by ${fmtNum(ref.ev - ev, 1)} chips.`}</p>}
                </div>
              </div>
            );
          })()}
        </Section>
      ) : <p className="text-[13px] hl-muted">No bet or raise is possible here.</p>}
    </div>
  );
}

function OutsTab({ an, settings }) {
  const d = an.draws;
  if (!d) {
    return <p className="text-[13px] hl-muted">{an.snap.board.length === 0 ? 'Outs are counted once the flop is dealt. Pre-flop, the equity tab compares your hand with every possible holding.' : 'On the river there are no cards to come, so no outs: the hand is what it is.'}</p>;
  }
  return (
    <div className="flex flex-col gap-4">
      <p className="text-[13px]">Current hand: <strong>{describeScore(d.current)}</strong>. An out is an unseen card that improves your hand category with at least one of your hole cards in the best five.</p>
      {d.draws.length === 0 && <p className="text-[13px] hl-muted">No draws: no single card improves your hand in a way that uses your hole cards.</p>}
      {d.draws.map((dr) => (
        <div key={dr.id} className="hl-sub p-3 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2"><span className="font-semibold text-[14px]">{dr.name}</span><span className="hl-mono text-[13px]">{dr.outs.length} out{dr.outs.length === 1 ? '' : 's'}</span></div>
          <p className="text-[12px] hl-muted">{dr.note}</p>
          <div className="flex flex-wrap gap-1">{dr.outs.map((c) => <PlayingCard key={c} card={c} size="xs" fourColor={settings.fourColor} state={d.outMap.get(c).length > 1 ? 'hl' : null} title={`${cardText(c)}: ${d.outMap.get(c).join(' + ')}`} />)}</div>
        </div>
      ))}
      {d.draws.length > 0 && (
        <div className="hl-sub p-3 text-[13px] flex flex-col gap-1">
          <div>Sum over draws: {d.draws.map((x) => x.outs.length).join(' + ')} = {d.naiveCount}. Cards counted twice: {d.overlap}{d.overlap > 0 ? ` (${[...d.outMap].filter(([, v]) => v.length > 1).map(([c]) => cardText(c)).join(' ')}, highlighted)` : ''}.</div>
          <div className="font-semibold">Unique outs N = {d.outs.length}</div>
        </div>
      )}
      {d.outs.length > 0 && <OutsMath d={d} />}
      {d.warnings.size > 0 && (
        <Section title="Outs that may also help the opponent" icon={AlertTriangle}>
          <ul className="text-[13px] hl-muted flex flex-col gap-1">{[...d.warnings].map(([c, r]) => <li key={c}><span className="hl-mono" style={{ color: 'var(--text)' }}>{cardText(c)}</span> {r.join('; ')}</li>)}</ul>
        </Section>
      )}
      {d.backdoors.length > 0 && (
        <Section title="Backdoor draws" icon={Layers}>
          {d.backdoors.map((b) => <p key={b.id} className="text-[13px] hl-muted"><strong style={{ color: 'var(--text)' }}>{b.name}</strong>: {b.note} P = C(10,2)/C({d.unseen},2) = {fmtPct(b.prob, 2)}.</p>)}
        </Section>
      )}
    </div>
  );
}

function RangeTab({ g, settings }) {
  const hero = g.players[0];
  const dead = [...hero.hole, ...g.board];
  const opps = g.players.filter((p) => !p.isHero);
  return (
    <div className="flex flex-col gap-5">
      <p className="text-[13px] hl-muted">The model starts each opponent on all 1,326 hands, then multiplies every hand’s weight by the probability that the opponent’s strategy takes the action it took with that hand (Bayes’ rule). Hands that contain your cards or board cards are removed.</p>
      {opps.map((p) => {
        const w = g.ranges[p.id];
        if (!w) return null;
        const st = rangeStats(w, dead);
        const comp = rangeComposition(w, g.board, dead);
        const hist = g.rangeLog[p.id] || [];
        const A = ARCHETYPES[p.arch];
        return (
          <div key={p.id} className={`flex flex-col gap-3 ${p.folded ? 'opacity-60' : ''}`}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h4 className="hl-display text-[15px] font-semibold">{p.name} · {A.name}{p.folded ? ' (folded)' : ''}</h4>
              <span className="text-[13px]"><span className="hl-mono">{fmtPct(st.pct)}</span> <span className="hl-muted">of hands ({fmtNum(st.combos, 1)} of {fmtInt(st.live)} live combos)</span></span>
            </div>
            <p className="text-[12px] hl-muted">{A.blurb}</p>
            <RangeGrid classAvg={st.classAvg} classN={st.classN} />
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <span className="hl-label">Range narrowing</span>
                {hist.map((h, i) => (
                  <div key={i} className="grid items-center gap-2 text-[12px]" style={{ gridTemplateColumns: 'minmax(0,1fr) 7rem 3.2rem' }}>
                    <span className="truncate hl-muted">{h.label}</span>
                    <span className="h-2 rounded-r" style={{ width: `${Math.max(2, h.pct * 100)}%`, background: 'var(--brass)', borderRadius: '0 4px 4px 0' }} />
                    <span className="hl-mono text-right">{fmtPct(h.pct, 0)}</span>
                  </div>
                ))}
              </div>
              <div className="flex flex-col gap-1.5">
                <span className="hl-label">{g.board.length ? 'What the range holds now' : 'Range make-up'}</span>
                {comp.map((c) => (
                  <div key={c.label} className="grid items-center gap-2 text-[12px]" style={{ gridTemplateColumns: 'minmax(0,1fr) 7rem 3.2rem' }}>
                    <span className="truncate hl-muted">{c.label}</span>
                    <span className="h-2" style={{ width: `${Math.max(1, c.share * 100)}%`, background: 'var(--brass)', borderRadius: '0 4px 4px 0' }} />
                    <span className="hl-mono text-right">{fmtPct(c.share, 0)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function SessionTab({ reviews, setReviews, bb, game }) {
  const tr = reviews.filter((r) => r.mode === 'training');
  const co = reviews.filter((r) => r.mode === 'coach');
  const n = tr.length;
  const best = tr.filter((r) => r.lossBB <= 0.25).length;
  const loss = tr.reduce((s, r) => s + r.loss, 0);
  const est = tr.filter((r) => r.estErr != null);
  const mae = est.length ? est.reduce((s, r) => s + r.estErr, 0) / est.length : null;
  const followed = co.filter((r) => r.lossBB <= 0.25).length;
  const counts = { best: 0, small: 0, mistake: 0, blunder: 0 };
  tr.forEach((r) => { counts[gradeLabel(r.lossBB).key]++; });
  const hero = game.players[0];
  const net = (game.handOver ? hero.stack : hero.stack + hero.totalBet) - game.config.startingStack * (1 + hero.rebuys);
  const Tile = ({ label, value, sub }) => (
    <div className="hl-sub px-3 py-2 flex flex-col"><span className="hl-label">{label}</span><span className="hl-display text-[22px] font-semibold">{value}</span>{sub && <span className="text-[11px] hl-muted">{sub}</span>}</div>
  );
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-2">
        <Tile label="Training decisions" value={fmtInt(n)} sub={`${fmtInt(co.length)} more in coach mode`} />
        <Tile label="Best-play accuracy" value={n ? fmtPct(best / n, 0) : '–'} sub={n ? `${best} of ${n} within 0.25 BB of best` : 'act in training mode'} />
        <Tile label="Cumulative EV loss" value={n ? `${(loss / bb).toFixed(1)} BB` : '–'} sub={n ? `${fmtNum(loss, 0)} chips · ${(loss / bb / n).toFixed(2)} BB per decision` : ''} />
        <Tile label="Equity estimate error" value={mae != null ? `${(mae * 100).toFixed(1)} pts` : '–'} sub={mae != null ? `mean absolute, ${est.length} estimates` : 'use the estimate slider'} />
      </div>
      {n > 0 && (
        <div className="flex flex-wrap gap-2">{Object.entries(counts).map(([k, v]) => <span key={k} className="flex items-center gap-1.5 text-[12px]"><GradeBadge grade={{ key: k, label: { best: 'Best play', small: 'Small leak', mistake: 'Mistake', blunder: 'Blunder' }[k] }} /><span className="hl-mono">{v}</span></span>)}</div>
      )}
      {co.length > 0 && <p className="text-[12px] hl-muted">Coach mode: you followed the top-EV advice (within 0.25 BB) in {followed} of {co.length} decisions.</p>}
      <p className="text-[12px] hl-muted">Chip result this session: {net >= 0 ? '+' : '−'}{fmtInt(Math.abs(net))} chips ({fmtSigned(net / bb, 1)} BB){hero.rebuys ? `, after ${hero.rebuys} rebuy${hero.rebuys > 1 ? 's' : ''}` : ''}. Results swing with the cards; EV loss measures decisions.</p>
      {reviews.length > 0 && (
        <Section title="Recent decisions" icon={History} right={<button type="button" className="hl-chipbtn" onClick={() => setReviews([])}><RotateCcw size={11} className="inline mr-1" />Reset stats</button>}>
          <div className="flex flex-col gap-1">
            {reviews.slice(0, 14).map((r, i) => (
              <div key={i} className="grid items-center gap-2 text-[12px]" style={{ gridTemplateColumns: '4.2rem minmax(0,1fr) 4.2rem' }}>
                <span className="hl-muted">{STREET_LABEL[r.street]}</span>
                <span className="truncate">{r.label}{r.lossBB > 0.25 ? <span className="hl-muted"> · best {r.bestLabel}</span> : ''}</span>
                <span className="hl-mono text-right" title={gradeLabel(r.lossBB).label}>{r.lossBB <= 0.25 ? <Check size={12} className="inline" color="var(--good)" /> : `−${r.lossBB.toFixed(1)} BB`}</span>
              </div>
            ))}
          </div>
        </Section>
      )}
    </div>
  );
}

function MathLab({ g, settings, an, review, prevReview, reviews, setReviews, tab, setTab, heroTurn, lastLabel }) {
  const training = settings.mode === 'training';
  const locked = training && heroTurn;
  const bb = g.config.bb;
  const needsAn = !['range', 'session'].includes(tab);
  let body;
  if (tab === 'session') body = <SessionTab reviews={reviews} setReviews={setReviews} bb={bb} game={g} />;
  else if (locked) {
    body = (
      <div className="flex flex-col gap-3">
      <ReviewCard review={prevReview} bb={bb} previous fourColor={settings.fourColor} />
      <div className="flex flex-col items-center text-center gap-2 py-8 px-4">
        <EyeOff size={22} className="hl-brass" />
        <div className="hl-display text-[16px] font-semibold">Hidden until you act</div>
        <p className="text-[13px] hl-muted max-w-sm">Training mode: decide on your own{settings.estimate ? ' and set your equity estimate' : ''}. Once you act, the full analysis of this spot appears here with your grade.</p>
      </div>
      </div>
    );
  } else if (tab === 'range') body = <RangeTab g={g} settings={settings} />;
  else if (!an) body = <p className="text-[13px] hl-muted py-6 text-center">{g.handOver ? 'The analysis of your last decision this hand shows here. Deal the next hand to continue.' : 'The analysis appears when it is your turn to act.'}</p>;
  else if (an.status === 'computing') body = <p className="text-[13px] hl-muted py-6 text-center flex items-center justify-center gap-2"><Calculator size={15} className="hl-pulse hl-brass" />Computing equity…</p>;
  else if (an.status === 'error') body = <p className="text-[13px] py-6 text-center">The analysis failed: {an.error}</p>;
  else if (tab === 'decision') body = <DecisionTab an={an} review={review} bb={bb} fourColor={settings.fourColor} />;
  else if (tab === 'equity') body = <EquityTab an={an} />;
  else if (tab === 'odds') body = <OddsTab an={an} bb={bb} />;
  else if (tab === 'ev') body = <EVTab key={an.key} an={an} bb={bb} />;
  else if (tab === 'outs') body = <OutsTab an={an} settings={settings} />;
  return (
    <aside className="hl-panel flex flex-col min-w-0" aria-label="Math and Strategy Lab">
      <div className="px-3 sm:px-4 pt-3 flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <h2 className="hl-display text-[17px] font-semibold flex items-center gap-2"><Calculator size={18} className="hl-brass" />Math &amp; Strategy Lab</h2>
          {an?.status === 'done' && needsAn && !locked && <span className="text-[11px] hl-faint hl-mono">{an.method === 'exact' ? 'exact' : 'Monte Carlo'} · {Math.round(an.ms)} ms</span>}
        </div>
        <div className="text-[12px] hl-muted min-h-[1.2em]">
          {locked ? 'Your decision: analysis locked.' : heroTurn ? 'Live: your current decision.' : an?.status === 'done' && needsAn ? `Your last decision${lastLabel ? `: ${lastLabel}` : ''} (${STREET_LABEL[an.snap.street]}).` : ''}
        </div>
      </div>
      <div className="flex overflow-x-auto border-b hl-bl px-2 mt-1" role="tablist" aria-label="Lab sections">
        {LAB_TABS.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} className="hl-tab" onClick={() => setTab(t.key)}><t.icon size={14} />{t.label}</button>
        ))}
      </div>
      <div className="p-3 sm:p-4" role="tabpanel">{body}</div>
    </aside>
  );
}

/* ---------- Play view ---------- */

function TableControls({ settings, setSettings, onNewSession, pendingChange }) {
  const set = (patch) => setSettings((s) => ({ ...s, ...patch }));
  return (
    <div className="hl-panel p-3 flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3 justify-between">
        <Seg label="Table mode" value={settings.mode} onChange={(v) => set({ mode: v })} options={[
          { value: 'coach', label: 'Coach mode', icon: GraduationCap, title: 'See equity, outs, odds, EV and the recommended move before you act' },
          { value: 'training', label: 'Training mode', icon: Target, title: 'Act first; the analysis and your grade appear afterwards' },
        ]} />
        <div className="flex flex-wrap items-center gap-3">
          <Toggle id="hl-4c" checked={settings.fourColor} onChange={(v) => set({ fourColor: v })} label="4-colour deck" />
          <Toggle id="hl-hints" checked={settings.hints} onChange={(v) => set({ hints: v })} label="Guide hints" />
          {settings.mode === 'training' && <Toggle id="hl-est" checked={settings.estimate} onChange={(v) => set({ estimate: v })} label="Estimate equity first" />}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-2 text-[13px]"><Users size={14} className="hl-muted" /><span className="hl-muted">Players</span>
          <Seg label="Number of players" value={settings.numPlayers} onChange={(v) => set({ numPlayers: v })} options={[{ value: 2, label: 'Heads-up' }, { value: 3, label: '3' }, { value: 4, label: '4' }]} />
        </div>
        {Array.from({ length: settings.numPlayers - 1 }, (_, i) => (
          <label key={i} className="flex items-center gap-1.5 text-[13px]"><Bot size={14} className="hl-muted" /><span className="hl-muted">{['Ava', 'Bruno', 'Chen'][i]}</span>
            <select className="hl-select" value={settings.archetypes[i]} onChange={(e) => { const a = settings.archetypes.slice(); a[i] = e.target.value; set({ archetypes: a }); }}>
              {ARCHETYPE_KEYS.map((k) => <option key={k} value={k}>{ARCHETYPES[k].name}</option>)}
            </select>
          </label>
        ))}
        <label className="flex items-center gap-1.5 text-[13px]"><Zap size={14} className="hl-muted" /><span className="hl-muted">Speed</span>
          <select className="hl-select" value={settings.speed} onChange={(e) => set({ speed: e.target.value })}><option value="slow">Slow</option><option value="normal">Normal</option><option value="fast">Fast</option></select>
        </label>
        <button type="button" className="hl-chipbtn flex items-center gap-1" onClick={onNewSession}><RotateCcw size={12} />New session</button>
      </div>
      {pendingChange && <div className="text-[12px] hl-brass">Table changes apply from the next hand.</div>}
    </div>
  );
}

function PlayView({ settings, setSettings, reviews, setReviews, onHint, hint, setHint }) {
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const [game, setGame] = useState(() => { const cfg = configFromSettings(settings); return startHand(newGame(cfg), Math.random, cfg); });
  const analyses = useRef(new Map());
  const [anTick, setAnTick] = useState(0);
  const [lastKey, setLastKey] = useState(null);
  const [lastLabel, setLastLabel] = useState('');
  const [pending, setPending] = useState(null);
  const [raiseTo, setRaiseTo] = useState(0);
  const [estimate, setEstimate] = useState(0.5);
  const [tab, setTab] = useState('decision');
  const heroTurn = !game.handOver && game.toAct === 0;
  const curKey = heroTurn ? `${game.handId}:${game.actionSeq}` : null;
  const delay = SPEED_MS[settings.speed] || 750;

  // Opponents act after a short pause.
  useEffect(() => {
    if (game.handOver || game.runout || game.toAct < 0 || game.players[game.toAct].isHero) return undefined;
    const t = setTimeout(() => {
      const act = aiDecide(game, game.toAct);
      setGame((g) => (g === game ? applyActionModeled(g, g.toAct, act) : g));
    }, delay);
    return () => clearTimeout(t);
  }, [game, delay]);

  // All-in run-outs deal one street at a time.
  useEffect(() => {
    if (!game.runout || game.handOver) return undefined;
    const t = setTimeout(() => setGame((g) => (g === game ? runoutStep(g) : g)), Math.max(700, delay + 150));
    return () => clearTimeout(t);
  }, [game, delay]);

  // Analyse every hero decision as soon as it comes up (results are kept by decision key).
  useEffect(() => {
    if (!heroTurn) return;
    const key = curKey;
    if (analyses.current.has(key)) return;
    const snap = buildSnapshot(game, 0);
    analyses.current.set(key, { status: 'computing', key });
    if (analyses.current.size > 40) analyses.current.delete(analyses.current.keys().next().value);
    runGenerator(analyzeDecision(snap),
      (res) => { analyses.current.set(key, { status: 'done', ...res }); setAnTick((t) => t + 1); },
      (err) => { analyses.current.set(key, { status: 'error', key, error: String(err && err.message ? err.message : err) }); setAnTick((t) => t + 1); });
    setAnTick((t) => t + 1);
  }, [heroTurn, curKey, game]);

  // Default bet size for each new decision.
  useEffect(() => {
    if (!heroTurn) return;
    const legal = legalActions(game, 0);
    if (!legal.canRaise) return;
    const sizes = sizingOptions(game, 0);
    const pick = sizes.find((s) => s.key === '2.5x') || sizes.find((s) => s.key === '3xr') || sizes.find((s) => s.key === 'f0.5') || sizes.find((s) => s.key === 'f0.75') || sizes[0];
    setRaiseTo(pick ? pick.to : legal.minTo);
  }, [curKey]);
  useEffect(() => { if (curKey) setEstimate(0.5); }, [curKey]);

  // Grade the decision once its analysis is ready.
  useEffect(() => {
    if (!pending) return;
    const an = analyses.current.get(pending.key);
    if (!an || an.status === 'computing') return;
    setPending(null);
    if (an.status !== 'done') return;
    const ev = evOfChoice(an, pending.choice);
    const bestEV = Math.max(an.best.ev, ev);
    const bestLabel = ev >= an.best.ev ? pending.label : an.best.label;
    const loss = Math.max(0, bestEV - ev);
    const bb = an.snap.bb;
    const r = {
      key: pending.key, t: Date.now(), mode: pending.mode, street: pending.street, label: pending.label, ev, bestEV, bestLabel,
      loss, lossBB: loss / bb, E: an.range.E, estimate: pending.estimate, estErr: pending.estimate != null ? Math.abs(pending.estimate - an.range.E) : null,
      five: an.hand ? an.hand.five : null, hole: an.snap.hero,
      handDesc: an.hand ? `${an.hand.desc}${an.hand.holeUsed === 0 ? ' (the board plays)' : ''}` : an.pre ? `${an.pre.name}, top ${fmtPct(an.pre.top, 0)} of starting hands` : null,
    };
    setReviews((list) => [r, ...list].slice(0, 300));
  }, [pending, anTick, setReviews]);

  const act = useCallback((choice) => {
    if (!heroTurn) return;
    const legal = legalActions(game, 0);
    let c = choice;
    if (c.type === 'allin') c = legal.canRaise ? { type: legal.isBet ? 'bet' : 'raise', to: legal.maxTo } : { type: 'call' };
    if ((c.type === 'bet' || c.type === 'raise') && !(c.to === legal.maxTo || (c.to >= legal.minTo && c.to <= legal.maxTo))) return;
    const label = choiceLabel(c, legal);
    const s = settingsRef.current;
    setPending({ key: curKey, choice: c, label, mode: s.mode, street: game.street, estimate: s.mode === 'training' && s.estimate ? estimate : null });
    setLastKey(curKey);
    setLastLabel(label);
    setGame((g) => (g === game ? applyActionModeled(g, 0, c) : g));
  }, [heroTurn, game, curKey, estimate]);

  const nextHand = useCallback(() => {
    setGame((g) => (g.handOver ? startHand(g, Math.random, configFromSettings(settingsRef.current)) : g));
  }, []);
  const newSession = useCallback(() => {
    const cfg = configFromSettings(settingsRef.current);
    analyses.current.clear();
    setLastKey(null);
    setGame(startHand(newGame(cfg), Math.random, cfg));
  }, []);

  // Keyboard: F fold, C check/call, R bet/raise, A all-in, N next hand.
  useEffect(() => {
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target && e.target.tagName) || '';
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(tag) && e.target.type !== 'range') return;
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
  }, [game, heroTurn, act, nextHand, raiseTo]);

  const curAn = curKey ? analyses.current.get(curKey) : null;
  const shownAn = heroTurn ? curAn : lastKey ? analyses.current.get(lastKey) : null;
  const lastReview = lastKey ? reviews.find((r) => r.key === lastKey) : null;
  const review = heroTurn ? null : lastReview;
  const heroFive = settings.mode === 'coach' && !game.players[0].folded && game.board.length >= 3 && !game.result
    ? bestFive([...game.players[0].hole, ...game.board], 2).five : null;
  const pendingChange = settings.numPlayers !== game.players.length || game.players.some((p, i) => !p.isHero && p.arch !== settings.archetypes[i - 1]);
  void anTick;

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(360px,440px)] items-start">
      <div className="flex flex-col gap-3 min-w-0 lg:col-start-1">
        <TableControls settings={settings} setSettings={setSettings} onNewSession={newSession} pendingChange={pendingChange} />
        <PokerTable g={game} settings={settings} onHint={onHint} heroFive={heroFive} analysisReady={curAn?.status === 'done'} />
        <ActionBar g={game} settings={settings} an={curAn} onAct={act} onNext={nextHand} raiseTo={raiseTo} setRaiseTo={setRaiseTo} estimate={estimate} setEstimate={setEstimate} onHint={onHint} />
        <HandReadout g={game} settings={settings} onHint={onHint} />
      </div>
      <div className="flex flex-col gap-3 min-w-0 lg:col-start-2 lg:row-start-1 lg:row-span-2 lg:sticky lg:top-3">
        <MathLab g={game} settings={settings} an={shownAn} review={review} prevReview={heroTurn ? lastReview : null} reviews={reviews} setReviews={setReviews} tab={tab} setTab={setTab} heroTurn={heroTurn} lastLabel={lastLabel} />
      </div>
      <div className="min-w-0 lg:col-start-1">
        <ActionLog g={game} />
      </div>
      {hint && <HintDialog topic={hint} game={game} onClose={() => setHint(null)} />}
    </div>
  );
}

/* ---------- Drill view ---------- */

function DrillView({ settings, setSettings }) {
  const [deal, setDeal] = useState(() => dealDrill(Math.random, settings.drillMode));
  const [sel, setSel] = useState([]);
  const [cat, setCat] = useState(null);
  const [revealed, setRevealed] = useState(false);
  const [t0, setT0] = useState(() => Date.now());
  const [stats, setStats] = usePersistentState('holdem-lab:drill', { attempts: 0, five: 0, cat: 0, both: 0, streak: 0, bestStreak: 0, time: 0 });
  const cards = [...deal.hole, ...deal.board];
  const selScore = sel.length === 5 ? score(sel, 5) : null;
  const fiveOK = selScore === deal.best.score;
  const catOK = cat === deal.best.category;
  const next = useCallback(() => {
    setDeal(dealDrill(Math.random, settings.drillMode));
    setSel([]); setCat(null); setRevealed(false); setT0(Date.now());
  }, [settings.drillMode]);
  const submit = () => {
    if (sel.length !== 5 || cat == null || revealed) return;
    setRevealed(true);
    const both = fiveOK && catOK;
    setStats((s) => {
      const streak = both ? s.streak + 1 : 0;
      return { attempts: s.attempts + 1, five: s.five + (fiveOK ? 1 : 0), cat: s.cat + (catOK ? 1 : 0), both: s.both + (both ? 1 : 0), streak, bestStreak: Math.max(s.bestStreak, streak), time: s.time + (Date.now() - t0) };
    });
  };
  useEffect(() => {
    const onKey = (e) => {
      const tag = (e.target && e.target.tagName) || '';
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(tag)) return;
      if (e.key === 'Enter') { e.preventDefault(); if (revealed) next(); else submit(); }
      else if (/^[1-9]$/.test(e.key) && !revealed) setCat(Number(e.key) - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const toggle = (c) => {
    if (revealed) return;
    setSel((s) => (s.includes(c) ? s.filter((x) => x !== c) : s.length >= 5 ? s : [...s, c]));
  };
  const stateOf = (c) => {
    if (!revealed) return sel.includes(c) ? 'sel' : null;
    const inBest = deal.best.five.includes(c);
    const picked = sel.includes(c);
    if (fiveOK) return picked ? 'right' : 'dim';
    if (inBest) return 'right';
    return picked ? 'wrong' : 'dim';
  };
  const badgeOf = (c) => {
    if (!revealed) return null;
    if (fiveOK) return sel.includes(c) ? 'right' : null;
    if (deal.best.five.includes(c)) return 'right';
    return sel.includes(c) ? 'wrong' : null;
  };
  const yourDesc = selScore != null ? describeScore(selScore) : null;
  const avg = stats.attempts ? stats.time / stats.attempts / 1000 : 0;
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px] items-start">
      <div className="hl-panel p-4 sm:p-5 flex flex-col gap-5 min-w-0">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="hl-display text-[20px] font-semibold">Hand recognition drill</h2>
            <p className="text-[13px] hl-muted">Tap the five cards that make the best hand, then name its category. Enter checks; 1–9 picks a category.</p>
          </div>
          <Seg label="Deal mode" value={settings.drillMode} onChange={(v) => setSettings((s) => ({ ...s, drillMode: v }))} options={[
            { value: 'tricky', label: 'Tricky spots', icon: Sparkles, title: 'Mostly wheels, Broadway, board-plays, three pairs, flush-vs-straight and other misreads' },
            { value: 'natural', label: 'Natural odds', icon: Shuffle, title: 'Uniformly random deals' },
          ]} />
        </div>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2"><span className="hl-label">Your hole cards</span>
            <div className="flex gap-2">{deal.hole.map((c) => <PlayingCard key={c} card={c} size="lg" fourColor={settings.fourColor} state={stateOf(c)} badge={badgeOf(c)} onClick={() => toggle(c)} />)}</div>
          </div>
          <div className="flex flex-col gap-2"><span className="hl-label">Board</span>
            <div className="flex flex-wrap gap-2">{deal.board.map((c) => <PlayingCard key={c} card={c} size="lg" fourColor={settings.fourColor} state={stateOf(c)} badge={badgeOf(c)} onClick={() => toggle(c)} />)}</div>
          </div>
          <div className="text-[13px] hl-muted">{sel.length} of 5 selected{sel.length === 5 && !revealed ? `: ${sel.map(cardText).join(' ')}` : ''}</div>
        </div>
        <div className="flex flex-col gap-2">
          <span className="hl-label">Category</span>
          <div className="flex flex-wrap gap-1.5">
            {CATEGORY_NAMES.map((name, i) => {
              const st = revealed ? (i === deal.best.category ? { borderColor: 'var(--good)', boxShadow: '0 0 0 1px var(--good)' } : i === cat ? { borderColor: 'var(--crit)' } : undefined) : undefined;
              return <button key={name} type="button" className="hl-chipbtn" aria-pressed={cat === i} disabled={revealed && i !== cat && i !== deal.best.category} style={st} onClick={() => !revealed && setCat(i)}><span className="opacity-60 mr-1">{i + 1}</span>{name}</button>;
            }).reverse()}
          </div>
        </div>
        {!revealed ? (
          <div className="flex gap-2">
            <button type="button" className="hl-btn hl-btn-primary" disabled={sel.length !== 5 || cat == null} onClick={submit}>Check answer</button>
            <button type="button" className="hl-btn" onClick={next}>Skip</button>
          </div>
        ) : (
          <div className="hl-sub p-3 flex flex-col gap-2 hl-in">
            <div className="flex flex-wrap items-center gap-2">
              <GradeBadge grade={fiveOK && catOK ? { key: 'best', label: 'Correct' } : fiveOK || catOK ? { key: 'small', label: 'Half right' } : { key: 'blunder', label: 'Not quite' }} />
              <span className="hl-display text-[16px] font-semibold">{deal.best.desc}</span>
            </div>
            <ul className="text-[13px] flex flex-col gap-1">
              <li className="flex gap-2">{fiveOK ? <Check size={15} color="var(--good)" /> : <X size={15} color="var(--crit)" />}<span>Five cards: {fiveOK ? 'right' : `your five make ${yourDesc}; the best five are ${deal.best.five.map(cardText).join(' ')}`}.{deal.best.equivalentSets > 1 ? ` (${deal.best.equivalentSets} different five-card sets tie for best here; any of them counts.)` : ''}</span></li>
              <li className="flex gap-2">{catOK ? <Check size={15} color="var(--good)" /> : <X size={15} color="var(--crit)" />}<span>Category: {catOK ? 'right' : `you said ${CATEGORY_NAMES[cat]}, it is ${deal.best.name}`}.</span></li>
              {deal.best.holeUsed === 0 && <li className="hl-muted">The board plays: neither hole card improves the best five, so anyone still in at least splits.</li>}
              {drillMatches('wheel', deal.hole, deal.board, deal.best) && <li className="hl-muted">The Ace plays low here: A-2-3-4-5 is the lowest straight.</li>}
              {drillMatches('flushOverStraight', deal.hole, deal.board, deal.best) && <li className="hl-muted">A straight is also present, but the flush ranks higher.</li>}
              {drillMatches('threePair', deal.hole, deal.board, deal.best) && <li className="hl-muted">Three pairs: only the top two count, and the best remaining card is the kicker.</li>}
              {drillMatches('twoTrips', deal.hole, deal.board, deal.best) && <li className="hl-muted">Two sets of trips make a full house: the higher three, with two of the lower.</li>}
              {drillMatches('counterfeit', deal.hole, deal.board, deal.best) && <li className="hl-muted">Counterfeited: the board’s two pairs outrank your pocket pair, so your pair does not play.</li>}
            </ul>
            <button type="button" className="hl-btn hl-btn-primary self-start flex items-center gap-1.5" onClick={next}><Shuffle size={15} />Next hand <span className="text-[11px] opacity-70">Enter</span></button>
          </div>
        )}
      </div>
      <div className="hl-panel p-4 flex flex-col gap-3">
        <h3 className="hl-display text-[15px] font-semibold flex items-center gap-2"><ListChecks size={16} className="hl-brass" />Drill stats</h3>
        <div className="grid grid-cols-2 gap-2 text-[13px]">
          {[
            ['Hands', fmtInt(stats.attempts)], ['Fully correct', stats.attempts ? fmtPct(stats.both / stats.attempts, 0) : '–'],
            ['Five cards right', stats.attempts ? fmtPct(stats.five / stats.attempts, 0) : '–'], ['Category right', stats.attempts ? fmtPct(stats.cat / stats.attempts, 0) : '–'],
            ['Streak', `${stats.streak} (best ${stats.bestStreak})`], ['Avg time', stats.attempts ? `${avg.toFixed(1)} s` : '–'],
          ].map(([k, v]) => <div key={k} className="hl-sub px-3 py-2"><div className="hl-label">{k}</div><div className="hl-mono text-[16px]">{v}</div></div>)}
        </div>
        <button type="button" className="hl-chipbtn self-start" onClick={() => setStats({ attempts: 0, five: 0, cat: 0, both: 0, streak: 0, bestStreak: 0, time: 0 })}><RotateCcw size={11} className="inline mr-1" />Reset</button>
        <p className="text-[12px] hl-muted">Tricky spots mixes in wheels, Broadway, flushes that also contain a straight, three pairs, two sets of trips, counterfeited pairs and boards that play. Natural odds deals uniformly, so most hands are one pair or two pair, as at the table.</p>
      </div>
    </div>
  );
}

/* ---------- Rules & rankings ---------- */

const RANKING_EXAMPLES = [
  ['Straight Flush', 'Ah Kh Qh Jh Th', 40, 41584, 'Five in sequence, all one suit. Ace-high is the Royal Flush; 5-4-3-2-A suited is the lowest.'],
  ['Four of a Kind', 'Qc Qd Qh Qs 7d', 624, 224848, 'Four cards of one rank plus the best kicker.'],
  ['Full House', 'Kd Ks Kc 7h 7s', 3744, 3473184, 'Three of a kind plus a pair. The trips decide first.'],
  ['Flush', 'Ad Jd 9d 6d 3d', 5108, 4047644, 'Five of one suit. Compared card by card from the top.'],
  ['Straight', '5c 4d 3s 2h Ac', 10200, 6180020, 'Five in sequence. The Ace plays high (10-J-Q-K-A) or low (A-2-3-4-5), never in the middle.'],
  ['Three of a Kind', '7s 7h 7d Kc 2s', 54912, 6461620, 'Three of one rank. With a pocket pair it is a set; with one hole card and a board pair, trips.'],
  ['Two Pair', 'As Ad Tc Th Ks', 123552, 31433400, 'Higher pair first, then lower pair, then the kicker.'],
  ['One Pair', 'Jc Jd As Kh 8c', 1098240, 58627800, 'The pair, then three kickers in order.'],
  ['High Card', 'Ah Kd 9s 7c 4h', 1302540, 23294460, 'No pair: five cards compared from the top.'],
];

function LearnView({ settings }) {
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] items-start">
      <div className="hl-panel p-4 sm:p-5 flex flex-col gap-3 min-w-0">
        <h2 className="hl-display text-[20px] font-semibold">Hand rankings</h2>
        <p className="text-[13px] hl-muted">Best first. Counts are exact: the number of 5-card hands in a 52-card deck, and how often each is the best hand from 7 cards (every one of the C(52,7) = 133,784,560 seven-card combinations). The names below are generated by the same evaluator the game uses.</p>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px] hl-num">
            <thead><tr className="hl-label text-left"><th className="py-1 pr-2 font-semibold">Hand</th><th className="pr-2 font-semibold">Example</th><th className="pr-2 font-semibold text-right">5-card</th><th className="font-semibold text-right">7-card</th></tr></thead>
            <tbody>
              {RANKING_EXAMPLES.map(([name, ex, c5, c7, note]) => {
                const cards = parseCards(ex);
                return (
                  <tr key={name} className="border-t hl-bl align-top">
                    <td className="py-2 pr-2"><div className="font-semibold">{name}</div><div className="text-[12px] hl-muted max-w-[240px]">{note}</div></td>
                    <td className="py-2 pr-2"><div className="flex gap-0.5">{cards.map((c) => <PlayingCard key={c} card={c} size="xs" fourColor={settings.fourColor} />)}</div><div className="text-[11px] hl-faint mt-1 max-w-[220px]">{describeScore(score(cards))}</div></td>
                    <td className="py-2 pr-2 text-right hl-mono whitespace-nowrap">{fmtInt(c5)}<div className="text-[11px] hl-faint">{fmtPct(c5 / 2598960, 4)}</div></td>
                    <td className="py-2 text-right hl-mono whitespace-nowrap">{fmtPct(c7 / 133784560, 2)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      <div className="flex flex-col gap-4 min-w-0">
        <div className="hl-panel p-4 sm:p-5 flex flex-col gap-2">
          <h2 className="hl-display text-[18px] font-semibold flex items-center gap-2"><BookOpen size={18} className="hl-brass" />How a hand runs</h2>
          <ol className="text-[13px] flex flex-col gap-1.5 list-decimal pl-5">
            <li>The two players left of the button post the blinds (heads-up: the button posts the small blind).</li>
            <li>Everyone gets two private hole cards. Pre-flop betting starts left of the big blind.</li>
            <li>The flop: three shared cards, then a betting round starting left of the button.</li>
            <li>The turn (one card) and the river (one card), each followed by a betting round.</li>
            <li>Showdown: the best five-card hand from seven cards wins. Identical hands split the pot; an odd chip goes to the first winner left of the button.</li>
          </ol>
        </div>
        <div className="hl-panel p-4 sm:p-5 flex flex-col gap-2">
          <h2 className="hl-display text-[18px] font-semibold flex items-center gap-2"><Scale size={18} className="hl-brass" />No-limit betting rules</h2>
          <ul className="text-[13px] flex flex-col gap-1.5 list-disc pl-5">
            <li>Minimum bet: one big blind. Maximum: everything you have.</li>
            <li>Minimum raise: the previous raise size on top of the current bet (blinds 5/10, raise to 30, next raise at least to 50).</li>
            <li>An all-in smaller than a full raise does not reopen the betting for players who already acted.</li>
            <li>A round ends when everyone still in has acted and matched the bet, or is all-in.</li>
            <li>All-in for less than a bet: you can still call; you play for a main pot, and the rest forms a side pot among the others (or is returned).</li>
          </ul>
        </div>
        <div className="hl-panel p-4 sm:p-5 flex flex-col gap-2">
          <h2 className="hl-display text-[18px] font-semibold flex items-center gap-2"><Sigma size={18} className="hl-brass" />Key formulas</h2>
          <Formula><Vr>E</Vr> = P(win) + 0.5·P(tie)</Formula>
          <Formula>Pot odds = <Frac n={<Vr>C</Vr>} d={<><Vr>P</Vr> + <Vr>C</Vr></>} />, call is +EV ⇔ <Vr>E</Vr> &gt; <Frac n={<Vr>C</Vr>} d={<><Vr>P</Vr> + <Vr>C</Vr></>} /></Formula>
          <Formula>EV(Call) = <Vr>E</Vr>·(<Vr>P</Vr> + <Vr>C</Vr>) − <Vr>C</Vr></Formula>
          <Formula>EV(Bet) = <Vr>f</Vr>·<Vr>P</Vr> + (1 − <Vr>f</Vr>)·[<Vr>E</Vr><sub>called</sub>·(<Vr>P</Vr> + 2<Vr>B</Vr>) − <Vr>B</Vr>]</Formula>
          <Formula>MDF = <Frac n={<Vr>P0</Vr>} d={<><Vr>P0</Vr> + <Vr>B</Vr></>} /></Formula>
          <p className="text-[12px] hl-muted">P0 = pot before the bet, B = the bet, P = P0 + B, C = the amount to call, f = how often the opponent folds.</p>
        </div>
      </div>
    </div>
  );
}

/* ---------- App ---------- */

export default function HoldemLab() {
  const [settings, setSettings] = usePersistentState('holdem-lab:settings', DEFAULT_SETTINGS);
  const [reviews, setReviews] = usePersistentState('holdem-lab:reviews', []);
  const [view, setView] = useState('play');
  const [hint, setHint] = useState(null);
  const onHint = useCallback((topic) => setHint(topic), []);
  const views = [
    { key: 'play', label: 'Play', icon: Play },
    { key: 'drill', label: 'Hand drill', icon: Crosshair },
    { key: 'learn', label: 'Rules & rankings', icon: BookOpen },
  ];
  return (
    <div className="hl-root">
      <style>{CSS}</style>
      <div className="mx-auto w-full max-w-[1360px] flex flex-col gap-4">
        <header className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex items-center gap-3">
            <div className="flex items-center justify-center w-10 h-10 rounded-xl" style={{ background: 'radial-gradient(circle at 35% 30%,#2b7d59,#13402f)', boxShadow: '0 0 0 2px #5a3a22' }}>
              <span className="text-[20px] leading-none" style={{ color: '#fbf8f1' }}>{SUIT_SYMBOLS[0]}</span>
            </div>
            <div>
              <h1 className="hl-display text-[22px] sm:text-[26px] font-extrabold leading-none">Hold&apos;em Lab</h1>
              <p className="text-[12px] hl-muted">No-Limit Texas Hold&apos;em from first principles: play, read hands, and see the exact maths behind every decision.</p>
            </div>
          </div>
          <nav className="hl-seg" aria-label="Sections">
            {views.map((v) => <button key={v.key} type="button" aria-pressed={view === v.key} onClick={() => setView(v.key)}><v.icon size={14} />{v.label}</button>)}
          </nav>
        </header>
        <div hidden={view !== 'play'}>
          <PlayView settings={settings} setSettings={setSettings} reviews={reviews} setReviews={setReviews} onHint={onHint} hint={hint} setHint={setHint} />
        </div>
        {view === 'drill' && <DrillView settings={settings} setSettings={setSettings} />}
        {view === 'learn' && <LearnView settings={settings} />}
        <footer className="text-[11px] hl-faint flex flex-wrap gap-x-4 gap-y-1 pt-2">
          <span className="flex items-center gap-1"><HelpCircle size={12} />Keys: F fold · C check/call · R bet/raise · A all-in · N next hand</span>
          <span>Blinds 5/10, stacks 1,000 (100 BB). Busted players rebuy automatically.</span>
        </footer>
      </div>
    </div>
  );
}
