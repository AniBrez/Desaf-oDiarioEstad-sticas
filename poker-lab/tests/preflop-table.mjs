// Regenerates PREFLOP_EQ in PokerLab.jsx: all-in equity of each starting-hand class against one
// uniformly random hand, by Monte Carlo with this project's own evaluator.
//   node build.mjs --script tests/preflop-table.mjs [deals-per-class] [--write]
import fs from 'node:fs';
import { score, mulberry32, makeCard, CLASS_NAMES } from '../PokerLab.jsx';

const DEALS = Number(process.argv.find((a) => /^\d+$/.test(a)) || 200000);
const rng = mulberry32(20261127);
const eq = new Array(169);
const hb = new Int32Array(7), vb = new Int32Array(7);
for (let i = 0; i < 13; i++) for (let j = 0; j < 13; j++) {
  const cls = i * 13 + j;
  const hi = 12 - Math.min(i, j), lo = 12 - Math.max(i, j);
  const a = makeCard(hi, 0), b = makeCard(lo, i === j ? 1 : i < j ? 0 : 1);
  const deck = []; for (let c = 0; c < 52; c++) if (c !== a && c !== b) deck.push(c);
  hb[0] = a; hb[1] = b;
  let w = 0, t = 0;
  for (let d = 0; d < DEALS; d++) {
    for (let k = 0; k < 7; k++) { const r = k + Math.floor(rng() * (50 - k)); const x = deck[k]; deck[k] = deck[r]; deck[r] = x; }
    vb[0] = deck[0]; vb[1] = deck[1];
    for (let k = 0; k < 5; k++) { hb[2 + k] = deck[2 + k]; vb[2 + k] = deck[2 + k]; }
    const h = score(hb, 7), v = score(vb, 7);
    if (h > v) w++; else if (h === v) t++;
  }
  eq[cls] = (w + t / 2) / DEALS;
}
const rows = [];
for (let i = 0; i < 13; i++) rows.push('  ' + eq.slice(i * 13, i * 13 + 13).map((x) => x.toFixed(4)).join(', ') + ',');
const text = rows.join('\n');
console.log(text);
for (const n of ['AA', 'KK', 'AKs', 'AKo', '72o', '32o', 'T9s', '22']) console.log(n, (eq[CLASS_NAMES.indexOf(n)] * 100).toFixed(2));
if (process.argv.includes('--write')) {
  const file = new URL('../PokerLab.jsx', import.meta.url);
  const src = fs.readFileSync(file, 'utf8');
  const re = /(export const PREFLOP_EQ = new Float64Array\(\[\n)[\s\S]*?(\n\]\);)/;
  if (!re.test(src)) throw new Error('PREFLOP_EQ block not found');
  fs.writeFileSync(file, src.replace(re, (_, a, b) => a + text.replace(/,$/, '') + b));
  console.log('PokerLab.jsx updated');
}
