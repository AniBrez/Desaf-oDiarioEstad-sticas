import { score, mulberry32, runSync, huEquityTable, aggregateEquity, parseCards } from '../PokerLab.jsx';
const rng = mulberry32(1);
const N = 2_000_000;
const hands = [];
for (let i = 0; i < 1000; i++) { const d = Array.from({length:52},(_,j)=>j); for (let k=0;k<7;k++){const j=k+Math.floor(rng()*(52-k)); [d[k],d[j]]=[d[j],d[k]];} hands.push(d.slice(0,7)); }
let t = performance.now(), acc = 0;
for (let i = 0; i < N; i++) acc += score(hands[i % 1000], 7);
let dt = performance.now() - t;
console.log(`score(): ${(N / dt / 1000).toFixed(1)} M evals/s (${(dt*1e6/N).toFixed(0)} ns each)`, acc % 7);
for (const b of ['', 'Ah 7d 2c', 'Ah 7d 2c 9s', 'Ah 7d 2c 9s Kd']) {
  t = performance.now();
  const tab = runSync(huEquityTable(parseCards('As Ks'), b ? parseCards(b) : [], rng));
  const e = aggregateEquity(tab, null);
  console.log(`board "${b}": ${tab.method} trials=${tab.trials} E=${(e.E*100).toFixed(2)}% se=${(e.se*100).toFixed(2)} ${(performance.now()-t).toFixed(0)} ms`);
}
