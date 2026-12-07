import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseHedges, type HedgeMapInfo, type HedgePin } from '../src/geo/hedges';
import { parseProvinces, type ProvinceFile, type ProvinceRecord } from '../src/geo/provinces';
import { parseRegionGuide } from '../src/geo/regions';
import type { HedgeResult } from '../src/stats/hedge';
import { cachedHedge, isAbort, runHedge } from '../src/stats/hedgeJobs';
import { expectedFor } from '../src/stats/practice';
import {
  compassPoint, drawProvince, fromSolo, fromTeam, mentions, nearbyCities, orderTeam, provincesOf, provinceTarget,
  selectionCells, selectionKey, selectionPoints, selectionShare, type Describe,
} from '../src/stats/provinces';

const DATA = path.resolve(__dirname, '../public/data');
const readJson = (file: string) => JSON.parse(fs.readFileSync(path.join(DATA, file), 'utf8'));

const info: HedgeMapInfo = { slug: 'test', name: 'Test', file: 'test.json', creator: null, url: null, locations: 10, scoreScaleKm: 1000, countries: 1 };
// Two clusters of five cells on the equator, 20 degrees apart: the west one heavier.
const west = Array.from({ length: 5 }, (_, i) => 360 * 1440 + 720 + i);
const east = Array.from({ length: 5 }, (_, i) => 360 * 1440 + 800 + i);
const cells = [...west, ...east];
const hedges = parseHedges({
  meta: { scoreScaleKm: 1000, gridCols: 1440, cellDeg: 0.25 },
  countries: {
    XX: {
      n: 10, sh: 1,
      one: { p: [0.1, 10], e: 1000, m: [1, 2, 3] },
      two: { p: [[0.1, 0.6], [0.1, 20.6]], e: 4900, s: 0.6, m: [1, 2, 3], d: ['W', 'E'] },
      cells: cells.map((c, i) => (i === 0 ? c : c - cells[i - 1])),
      w: cells.map((_, i) => (i < 5 ? 0 : 8)),
    },
  },
}, info);
const country = hedges.countries.get('XX')!;
const w = country.weights;
const sum = (xs: ArrayLike<number>) => Array.from(xs).reduce((s, x) => s + x, 0);

// Three provinces: XX-1 is the west cluster; XX-2 the east one but for most of its last cell, which is XX-3's.
const shares = [sum(w.slice(0, 5)), sum(w.slice(5, 9)) + 0.4 * w[9], 0.6 * w[9]];
const record = (id: string, share: number, solo: [number, number], team: [[number, number], [number, number]], parent: number, there?: [number, number]): ProvinceRecord =>
  [id, +share.toFixed(5), solo, 4800, team, 4900, 0.5, ['W', 'E'], parent, ...(there ?? [])] as ProvinceRecord;
const file: ProvinceFile = {
  meta: { map: 'test', scoreScaleKm: 1000 },
  countries: {
    XX: {
      n: 10,
      p: [
        record('XX-1', shares[0], [0.125, 0.625], [[0.125, 0.375], [0.125, 0.875]], 0, [1800, 4700]),
        record('XX-2', shares[1], [0.125, 20.5], [[0.125, 20.3], [0.125, 20.9]], 1, [1900, 4750]),
        record('XX-3', shares[2], [0.125, 21.125], [[0.125, 21], [0.125, 21.2]], 7),
      ],
      g: ['West', 'East'],
      a: [0, 5, 1, 4, 2, 1],
      x: [9, 1, 400],
    },
  },
};
const data = parseProvinces(file, hedges);
const cp = data.countries.get('XX')!;
const describe0: Describe = () => ({ region: 'R', near: false, places: { town: null, cities: [] } });

describe('province files', () => {
  it('decode provinces, their parents and how the cells split between them', () => {
    expect(cp.provinces.map((p) => p.id)).toEqual(['XX-1', 'XX-2', 'XX-3']);
    expect(cp.parents).toEqual(['West', 'East']);
    // A parent index outside the list is no parent.
    expect(cp.provinces.map((p) => p.parent)).toEqual([0, 1, -1]);
    expect([...cp.major]).toEqual([0, 0, 0, 0, 0, 1, 1, 1, 1, 2]);
    expect(cp.majorPart[9]).toBeCloseTo(0.6, 9);
    expect(cp.parts).toEqual([{ cell: 9, k: 1, part: 0.4 }]);
    expect(cp.provinces[0].there).toEqual({ solo: 1800, team: 4700 });
    expect(cp.provinces[2].there).toBeNull();
    // V_P: each province's best score, weighted by its share.
    expect(cp.known.solo).toBeCloseTo(4800, 1);
    expect(cp.known.team).toBeCloseTo(4900, 1);
  });

  it('leave out a country whose cells do not line up with the hedge file', () => {
    const other = (patch: Partial<ProvinceFile['countries'][string]>) => parseProvinces({ ...file, countries: { XX: { ...file.countries.XX, ...patch } } }, hedges).countries.size;
    expect(other({ n: 11 })).toBe(0);
    expect(other({ a: [0, 5, 1, 4] })).toBe(0);
    expect(other({ p: [] })).toBe(0);
    expect(parseProvinces({ ...file, countries: { YY: file.countries.XX } }, hedges).countries.size).toBe(0);
  });
});

describe('hedging on a set of provinces', () => {
  it('keeps the chosen provinces\' locations, split cells in part, with weights summing to 1', () => {
    const one = selectionCells(country, cp, new Set([0]))!;
    expect(one.cells).toEqual(west);
    expect(sum(one.weights)).toBeCloseTo(1, 9);
    const two = selectionCells(country, cp, new Set([1]))!;
    expect(two.cells).toEqual(east);
    // The last cell counts for 0.4 of its weight in XX-2.
    expect(two.weights[4] / two.weights[0]).toBeCloseTo(0.4, 9);
    expect(selectionCells(country, cp, new Set([2]))!.cells).toEqual([east[4]]);
    // All of them: the whole country.
    const all = selectionCells(country, cp, new Set([0, 1, 2]))!;
    expect(all.cells).toEqual(cells);
    all.weights.forEach((x, i) => expect(x).toBeCloseTo(w[i], 9));
    expect(selectionCells(country, cp, new Set())).toBeNull();
    expect(selectionShare(cp, new Set([1, 2]))).toBeCloseTo(shares[1] + shares[2], 4);
    expect(selectionShare(cp, new Set([0, 1, 2]))).toBeCloseTo(1, 4);
    expect(selectionKey('test', 'XX', [2, 0])).toBe('test:XX:0,2');
    expect(provincesOf(cp, ['XX-2', 'XX-9'])).toEqual([1]);
  });

  it('merges cells into blocks for the optimiser until there are few enough', () => {
    const all = selectionCells(country, cp, new Set([0, 1, 2]))!;
    expect(selectionPoints(hedges, all)).toHaveLength(10);
    const blocks = selectionPoints(hedges, all, 2);
    expect(blocks).toHaveLength(2);
    // Each block sits at its cells' weighted mean and carries their weight.
    expect(blocks[0].lng).toBeCloseTo(0.625, 9);
    expect(blocks[1].lng).toBeCloseTo(20.625, 9);
    expect(blocks[0].lat).toBeCloseTo(0.125, 9);
    expect(blocks[0].w).toBeCloseTo(shares[0], 4);
  });

  it('scores a province round over the province alone, against its own pins', () => {
    const target = provinceTarget(country, hedges, cp, cp.provinces[0], 'Pin', describe0)!;
    expect(target.cells).toEqual(west);
    expect(target.share).toBeCloseTo(shares[0], 4);
    expect(target.solo.pin).toEqual({ lat: 0.125, lng: 0.625 });
    expect(target.team.pins.map((p) => p.id)).toEqual(['Pin W', 'Pin E']);
    expect(target.team.pins[0].share).toBeCloseTo(0.5, 9);
    // In the middle of the western cluster the pin is worth over 4,800 there, but little over the whole country.
    expect(expectedFor(hedges, target, [target.solo.pin])).toBeGreaterThan(4800);
    expect(expectedFor(hedges, country, [target.solo.pin])).toBeLessThan(4000);
  });

  it('draws provinces by their share', () => {
    let u = 0;
    const seq = () => (u = (u + 0.37) % 1);
    const counts = [0, 0, 0];
    for (let i = 0; i < 1000; i++) counts[drawProvince(cp, seq)!.k]++;
    expect(counts[0] / 1000).toBeCloseTo(shares[0], 1);
    expect(counts[2]).toBeGreaterThan(0);
    const none = { ...cp, provinces: cp.provinces.map((p) => ({ ...p, share: p.k === 1 ? p.share : 0 })) };
    expect(drawProvince(none, () => 0.01)!.k).toBe(1);
  });

  it('rescores the optimiser\'s pins over the cells, keeping the country\'s pins when they do better', () => {
    const set = selectionCells(country, cp, new Set([0]))!;
    const far: HedgeResult = { pins: [{ lat: 50, lng: 50 }, { lat: 51, lng: 51 }], expected: 9999, shares: [0.5, 0.5], miss: [0, 0, 0] };
    const own = fromSolo(hedges, set, far, describe0);
    expect(own.pin).toEqual({ lat: 50, lng: 50 });
    expect(own.expected).toBeLessThan(100);
    const kept = fromSolo(hedges, set, far, describe0, country);
    expect(kept.pin).toEqual(country.solo.pin);
    expect(kept.expected).toBeCloseTo(expectedFor(hedges, set, [country.solo.pin]), 9);
    const team = fromTeam(hedges, set, far, 'Pin', describe0, country);
    expect(team.pins.map((p) => p.pin)).toContainEqual(country.team.pins[0].pin);
    expect(team.expected).toBeGreaterThan(4500);
    // Good pins are kept as they are.
    const good: HedgeResult = { pins: [{ lat: 0.125, lng: 0.625 }, { lat: 0.125, lng: 0.875 }], expected: 1, shares: [0.5, 0.5], miss: [0, 0, 0] };
    expect(fromSolo(hedges, set, good, describe0, country).pin).toEqual({ lat: 0.125, lng: 0.625 });
  });
});

describe('naming computed pins', () => {
  it('orders a team west to east (north to south when they split that way), each pin named by its side', () => {
    const a: HedgePin = { lat: 0, lng: 10 }, b: HedgePin = { lat: 0, lng: 0 };
    expect(orderTeam([a, b], 0.3)).toEqual({ pins: [b, a], share: 0.7, dirs: ['W', 'E'], together: false });
    const n: HedgePin = { lat: 10, lng: 0 };
    expect(orderTeam([b, n], 0.4)).toEqual({ pins: [n, b], share: 0.6, dirs: ['N', 'S'], together: false });
    expect(orderTeam([b, { ...b }], 0.5).dirs).toEqual(['A', 'B']);
    expect(compassPoint({ lat: 0, lng: 0 }, { lat: 1, lng: 1 })).toBe('NE');
    expect(compassPoint({ lat: 0, lng: 179 }, { lat: 0, lng: -179 })).toBe('E');
  });

  it('names the nearest place as the town, and bigger cities around it', () => {
    const places = [
      { name: 'Big', lat: 0.1, lng: 1.6, zoom: 3, cc: 'XX' },
      { name: 'Small', lat: 0.1, lng: 0.7, zoom: 9, cc: 'XX' },
      { name: 'Suburb', lat: 0.1, lng: 0.74, zoom: 4, cc: 'XX' },
      { name: 'Big', lat: 0.1, lng: 1.65, zoom: 4, cc: 'XX' },
      { name: 'Far', lat: 30, lng: 30, zoom: 2, cc: 'YY' },
    ];
    const pin = { lat: 0.1, lng: 0.6 };
    const wide = nearbyCities(pin, [{ lat: 0, lng: 0 }, { lat: 0, lng: 40 }], places);
    expect(wide.town!.name).toBe('Small');
    expect(wide.town!.dir).toBe('W');
    expect(wide.town!.km).toBe(11);
    // Not the town again, nor a place within 10 km of it, nor a name twice, nor anything over 600 km away.
    expect(wide.cities.map((c) => c.name)).toEqual(['Big']);
    expect(wide.cities[0].km).toBeGreaterThan(100);
    // No town further than 60 km away.
    expect(nearbyCities({ lat: 0.1, lng: 3 }, [], places).town).toBeNull();
    expect(nearbyCities(pin, [], null)).toEqual({ town: null, cities: [] });
  });
});

describe('clues', () => {
  it('know when they name a place, as a whole word', () => {
    expect(mentions('Kansas: white reflectors on rural stop-sign posts.', 'Kansas')).toBe(true);
    expect(mentions('Red soil, as in São Paulo state.', 'são paulo')).toBe(true);
    expect(mentions('Arkansas has pines.', 'Kansas')).toBe(false);
    expect(mentions('Dry grass (Utah)', 'Utah')).toBe(true);
    expect(mentions('Signs in Côte-d\'Or', 'Côte-d\'Or')).toBe(true);
    expect(mentions('Nothing here', 'A.B')).toBe(false);
  });
});

describe('hedge jobs', () => {
  const points = Array.from({ length: 30 }, (_, i) => ({ lat: 10 + (i % 5) * 0.1, lng: 20 + Math.floor(i / 5) * 0.1, w: 1 }));
  const job = { kind: 'solo' as const, points, scaleKm: 1500 };

  it('work out pins off the page (on the main thread without workers) and keep answers by key', async () => {
    const r = await runHedge(job, { key: 'test:solo' });
    expect(r.pins[0].lat).toBeCloseTo(10.2, 1);
    expect(r.pins[0].lng).toBeCloseTo(20.25, 1);
    expect(cachedHedge('test:solo')).toBe(r);
    expect(await runHedge(job, { key: 'test:solo' })).toBe(r);
    expect(cachedHedge('test:other')).toBeNull();
    const team = await runHedge({ ...job, kind: 'team' });
    expect(team.pins).toHaveLength(2);
    expect(team.expected).toBeGreaterThanOrEqual(r.expected);
  });

  it('drop jobs whose answer is no longer wanted, queued or running', async () => {
    const a = new AbortController(), b = new AbortController();
    const running = runHedge(job, { signal: a.signal });
    const queued = runHedge(job, { signal: b.signal });
    b.abort();
    a.abort();
    await expect(running).rejects.toSatisfy(isAbort);
    await expect(queued).rejects.toSatisfy(isAbort);
    await expect(runHedge(job, { signal: AbortSignal.abort() })).rejects.toSatisfy(isAbort);
    // The next job still runs.
    expect((await runHedge(job)).pins).toHaveLength(1);
  });
});

describe('the shipped provinces', () => {
  const guide = parseRegionGuide(readJson('region-guide.json'));
  for (const map of readJson('hedge-maps.json').maps as HedgeMapInfo[]) {
    it(`line up with the hedges on ${map.name}, and knowing the province never costs points`, () => {
      const mapHedges = parseHedges(readJson(map.file), map);
      const shipped = readJson(map.provinces!) as ProvinceFile;
      const provinces = parseProvinces(shipped, mapHedges);
      expect(provinces.countries.size).toBe(Object.keys(shipped.countries).length);
      expect(provinces.countries.size).toBeGreaterThan(100);
      for (const [cc, c] of provinces.countries) {
        const hedge = mapHedges.countries.get(cc)!;
        expect(sum(c.provinces.map((p) => p.share)), cc).toBeCloseTo(1, 2);
        // The cells' split agrees with the shares.
        const fromCells = new Float64Array(c.provinces.length);
        c.major.forEach((k, i) => { if (k >= 0) fromCells[k] += hedge.weights[i] * c.majorPart[i]; });
        for (const x of c.parts) fromCells[x.k] += hedge.weights[x.cell] * x.part;
        c.provinces.forEach((p, k) => expect(Math.abs(fromCells[k] - p.share), `${cc} ${p.id}`).toBeLessThan(0.01));
        // Each province's pins do at least as well there as the country's (the build keeps the better) ...
        for (const p of c.provinces) {
          expect(p.there, `${cc} ${p.id}`).not.toBeNull();
          expect(p.solo.expected, `${cc} ${p.id}`).toBeGreaterThanOrEqual(p.there!.solo);
          expect(p.team.expected, `${cc} ${p.id}`).toBeGreaterThanOrEqual(p.there!.team);
        }
        // ... so V_P >= V_0, up to rounding.
        expect(c.known.solo, cc).toBeGreaterThanOrEqual(hedge.solo.expected - 2);
        expect(c.known.team, cc).toBeGreaterThanOrEqual(hedge.team.expected - 2);
        // Every province of a country with region notes is in a note.
        const notes = guide.countries.get(cc);
        if (notes) {
          const covered = new Set(notes.groups.flatMap((g) => provincesOf(c, g.regions)));
          expect(c.provinces.filter((p) => !covered.has(p.k)).map((p) => p.id), cc).toEqual([]);
        }
      }
    });
  }
});
