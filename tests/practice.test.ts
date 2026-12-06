import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createRandom } from '../src/data/demo';
import { cellCentre, citiesLine, coverNote, fromPlace, landmarks, parseHedges, placeName, townLine, type HedgeMapInfo, type Hedges } from '../src/geo/hedges';
import { haversineKm } from '../src/geo/mercator';
import { roundScore } from '../src/stats/hedge';
import { bestOf, cellScores, distanceKm, drawCountry, drawLocation, expectedFor, pairPins } from '../src/stats/practice';

type HedgeFile = Parameters<typeof parseHedges>[0];

const DATA = path.resolve(__dirname, '../public/data');
const readJson = (file: string) => JSON.parse(fs.readFileSync(path.join(DATA, file), 'utf8'));

const TEST_MAP: HedgeMapInfo = { slug: 'test', name: 'Test', file: 'test.json', creator: null, url: null, locations: 10, scoreScaleKm: 1000, countries: 1 };

/** A small country: three cells next to each other on the equator, the first the heaviest. */
function testFile(two?: Partial<HedgeFile['countries'][string]['two']>): HedgeFile {
  const row = 360, col = 720; // the cell with its south-west corner at 0, 0
  return {
    meta: { scoreScaleKm: 1000, gridCols: 1440, cellDeg: 0.25 },
    countries: {
      XX: {
        n: 10,
        sh: 0.5,
        one: { p: [0.125, 0.375], e: 4900, m: [10, 20, 30], r: 'Middle' },
        two: { p: [[0.125, 0.125], [0.125, 0.625]], e: 4950, s: 0.3, m: [5, 10, 15], d: ['W', 'E'], r: ['West', 'East'], near: [0, 1], ...two },
        cells: [row * 1440 + col, 1, 1],
        w: [0, 20, 40],
      },
    },
  };
}

describe('hedge files', () => {
  it('decode cells, weights, pin names and shares', () => {
    const hedges = parseHedges(testFile(), TEST_MAP);
    const xx = hedges.countries.get('XX')!;
    expect(xx.cells).toEqual([360 * 1440 + 720, 360 * 1440 + 721, 360 * 1440 + 722]);
    expect(cellCentre(hedges, xx.cells[0])).toEqual({ lat: 0.125, lng: 0.125 });
    expect(cellCentre(hedges, xx.cells[2])).toEqual({ lat: 0.125, lng: 0.625 });
    // exp(-w / 20) relative to the heaviest, normalised to sum to one.
    const raw = [1, Math.exp(-1), Math.exp(-2)];
    const total = raw.reduce((a, b) => a + b, 0);
    xx.weights.forEach((w, i) => expect(w).toBeCloseTo(raw[i] / total, 12));
    expect(xx.share).toBe(0.5);
    expect(xx.spreadOverLand).toBe(false);
    const [p1, p2] = xx.team.pins;
    expect([p1.id, p2.id]).toEqual(['XX-W', 'XX-E']);
    expect([p1.region, p2.region]).toEqual(['West', 'East']);
    expect([p1.near, p2.near]).toEqual([false, true]);
    expect(p1.share).toBeCloseTo(0.3, 12);
    expect(p2.share).toBeCloseTo(0.7, 12);
    expect(xx.team.together).toBe(false);
    expect(coverNote(xx.team, 0)).toBe('Covers 30% of locations, to the west');
  });

  it('name both pins A and B when they share one spot', () => {
    const hedges = parseHedges(testFile({ p: [[0.125, 0.125], [0.125, 0.125]], s: 1, d: ['A', 'B'] }), TEST_MAP);
    const team = hedges.countries.get('XX')!.team;
    expect(team.together).toBe(true);
    expect(team.pins.map((p) => p.id)).toEqual(['XX-A', 'XX-B']);
    expect(coverNote(team, 1)).toBe("Same spot as XX-A: all of the country's locations are in one place");
  });
});

describe('practice scoring', () => {
  const hedges = parseHedges(testFile(), TEST_MAP);
  const xx = hedges.countries.get('XX')!;

  it('measures great-circle distance', () => {
    expect(distanceKm({ lat: 0, lng: 0 }, { lat: 0, lng: 1 })).toBeCloseTo(111.195, 2);
    expect(distanceKm({ lat: 51.5074, lng: -0.1278 }, { lat: 48.8566, lng: 2.3522 })).toBeCloseTo(haversineKm(51.5074, -0.1278, 48.8566, 2.3522), 6);
    // Across the date line.
    expect(distanceKm({ lat: 0, lng: 179.5 }, { lat: 0, lng: -179.5 })).toBeCloseTo(111.195, 2);
  });

  it('counts the nearer pin', () => {
    const at = { lat: 0, lng: 0 };
    const near = { lat: 0, lng: 0.5 }, far = { lat: 0, lng: 3 };
    expect(bestOf(at, [far, near], 1000)).toBeCloseTo(roundScore(distanceKm(at, near), 1000), 9);
    expect(bestOf(at, [near], 1000)).toBe(bestOf(at, [near, far], 1000));
  });

  it('averages the score over the cells by weight', () => {
    const pin = { lat: 0.125, lng: 0.125 };
    const manual = xx.cells.reduce((s, cell, i) => s + xx.weights[i] * roundScore(distanceKm(cellCentre(hedges, cell), pin), 1000), 0);
    expect(expectedFor(hedges, xx, [pin])).toBeCloseTo(manual, 9);
    // Pins on two of the three cells miss the third; a pin on every cell scores the maximum.
    const centres = xx.cells.map((c) => cellCentre(hedges, c));
    expect(expectedFor(hedges, xx, centres.slice(0, 2))).toBeLessThan(5000);
    expect(expectedFor(hedges, xx, centres)).toBeCloseTo(5000, 9);
    expect(cellScores(hedges, xx, [pin])[0]).toBe(5000);
  });

  it('draws locations inside the country, as often as the weights say', () => {
    const random = createRandom(7);
    const counts = [0, 0, 0];
    const n = 30000;
    for (let i = 0; i < n; i++) {
      const p = drawLocation(hedges, xx, random);
      expect(p.lat).toBeGreaterThanOrEqual(0);
      expect(p.lat).toBeLessThanOrEqual(0.25);
      const col = Math.floor(p.lng / 0.25);
      expect(col).toBeGreaterThanOrEqual(0);
      expect(col).toBeLessThanOrEqual(2);
      counts[col]++;
    }
    counts.forEach((c, i) => expect(c / n).toBeCloseTo(xx.weights[i], 2));
  });

  it('draws countries by weight and never the same one twice running', () => {
    const random = createRandom(11);
    const options = [{ cc: 'AA', weight: 6 }, { cc: 'BB', weight: 3 }, { cc: 'CC', weight: 1 }];
    const counts: Record<string, number> = { AA: 0, BB: 0, CC: 0 };
    let previous: string | null = null;
    for (let i = 0; i < 20000; i++) {
      const cc = drawCountry(options, previous, random);
      expect(cc).not.toBe(previous);
      counts[cc]++;
      previous = cc;
    }
    // With no repeats the shares even out a little, but the order stays.
    expect(counts.AA).toBeGreaterThan(counts.BB);
    expect(counts.BB).toBeGreaterThan(counts.CC);
    // Without a previous country it is plain weighted drawing.
    const fresh: Record<string, number> = { AA: 0, BB: 0, CC: 0 };
    for (let i = 0; i < 20000; i++) fresh[drawCountry(options, null, random)]++;
    expect(fresh.AA / 20000).toBeCloseTo(0.6, 1);
    expect(fresh.CC / 20000).toBeCloseTo(0.1, 1);
    // One country: it comes up every time.
    expect(drawCountry([{ cc: 'AA', weight: 1 }], 'AA', random)).toBe('AA');
  });

  it('pairs the player\'s pins with the best ones', () => {
    const west = { lat: 40, lng: -110 }, east = { lat: 38, lng: -88 };
    expect(pairPins([{ lat: 41, lng: -108 }, { lat: 37, lng: -90 }], [west, east])).toEqual([0, 1]);
    expect(pairPins([{ lat: 37, lng: -90 }, { lat: 41, lng: -108 }], [west, east])).toEqual([1, 0]);
    expect(pairPins([{ lat: 37, lng: -90 }], [west, east])).toEqual([1]);
    expect(pairPins([{ lat: 37, lng: -90 }], [west])).toEqual([0]);
  });
});

/** How far (in degrees) a bearing from one point to another is outside a compass point's 45 degree sector. */
function outsideSector(dir: string, from: { lat: number; lng: number }, to: { lat: number; lng: number }): number {
  const dLng = ((to.lng - from.lng + 540) % 360) - 180;
  const east = dLng * Math.cos(((from.lat + to.lat) / 2) * Math.PI / 180), north = to.lat - from.lat;
  const bearing = (Math.atan2(east, north) * 180 / Math.PI + 360) % 360;
  const centre = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'].indexOf(dir) * 45;
  const off = Math.abs(((bearing - centre + 540) % 360) - 180);
  return Math.max(0, off - 22.5);
}

describe('pin place names', () => {
  const town = { name: 'Morgan', cc: 'US', lat: 41.036, lng: -111.677, km: 21, dir: 'NE' };
  const city = { name: 'Salt Lake City', cc: 'US', lat: 40.777, lng: -111.932, km: 56, dir: 'NE' };
  const abroad = { name: 'Johor Bahru', cc: 'MY', lat: 1.482, lng: 103.728, km: 18, dir: 'SE' };

  it('say where the pin is from each place', () => {
    expect(fromPlace(town, 'US')).toBe('21 km NE of Morgan');
    expect(fromPlace({ ...town, km: 1, dir: '' }, 'US')).toBe('in Morgan');
    expect(placeName(abroad, 'SG')).toBe('Johor Bahru, Malaysia');
    expect(placeName(abroad, 'MY')).toBe('Johor Bahru');
    expect(townLine({ town, cities: [city] }, 'US')).toBe('21 km NE of Morgan');
    expect(townLine({ town: null, cities: [city] }, 'US')).toBe('');
    expect(citiesLine({ town, cities: [city, abroad] }, 'US')).toBe('56 km NE of Salt Lake City · 18 km SE of Johor Bahru, Malaysia');
    expect(landmarks({ town, cities: [city] }).map((p) => p.name)).toEqual(['Morgan', 'Salt Lake City']);
  });

  it('decode from the hedge files, and are empty in files without them', () => {
    const file = testFile({
      t: [['Westville', 'XX', 0.1, 0.1, 3, 'NE'], null],
      c: [[['Big City', 'XX', 0.5, 0.2, 42, 'S']], []],
    });
    file.countries.XX.one.t = ['Middleton', 'XX', 0.12, 0.38, 1, ''];
    const xx = parseHedges(file, TEST_MAP).countries.get('XX')!;
    expect(xx.solo.places).toEqual({ town: { name: 'Middleton', cc: 'XX', lat: 0.12, lng: 0.38, km: 1, dir: '' }, cities: [] });
    expect(xx.team.pins[0].places.town?.name).toBe('Westville');
    expect(xx.team.pins[0].places.cities).toEqual([{ name: 'Big City', cc: 'XX', lat: 0.5, lng: 0.2, km: 42, dir: 'S' }]);
    expect(xx.team.pins[1].places).toEqual({ town: null, cities: [] });
    const plain = parseHedges(testFile(), TEST_MAP).countries.get('XX')!;
    expect(plain.solo.places).toEqual({ town: null, cities: [] });
  });
});

describe('city names for the map labels', () => {
  const places = readJson('places.json').places as [string, string, number, number, number][];

  it('come most prominent first, down to the ones labelled at zoom 8', () => {
    expect(places.length).toBeGreaterThan(5000);
    for (let i = 1; i < places.length; i++) expect(places[i][4]).toBeGreaterThanOrEqual(places[i - 1][4]);
    expect(Math.round(places[places.length - 1][4])).toBeLessThanOrEqual(8);
    const zoomOf = (name: string) => places.find((p) => p[0] === name)?.[4];
    expect(zoomOf('Tokyo')).toBeLessThan(2);
    expect(zoomOf('Salt Lake City')).toBeLessThanOrEqual(5);
    for (const p of places) {
      expect(Math.abs(p[2])).toBeLessThanOrEqual(90);
      expect(Math.abs(p[3])).toBeLessThanOrEqual(180);
    }
  });
});

describe('shipped hedge data', () => {
  const index = readJson('hedge-maps.json') as { maps: HedgeMapInfo[] };
  const maps: Hedges[] = index.maps.map((m) => parseHedges(readJson(m.file), m));
  const OPPOSITE: Record<string, string> = { W: 'E', SW: 'NE', NW: 'SE', N: 'S', NE: 'SW', A: 'B' };

  it('lists Supersonic first, then An Informed World, then World', () => {
    expect(index.maps.map((m) => m.slug)).toEqual(['supersonic', 'an-informed-world', 'world']);
    for (const h of maps) expect(h.countries.size).toBe(h.map.countries);
    expect(maps[0].scoreScaleKm).toBeCloseTo(1849.9075, 3);
    expect(maps[1].scoreScaleKm).toBeCloseTo(1849.9075, 3);
    expect(maps[2].scoreScaleKm).toBeCloseTo(1491.6862, 3);
  });

  it('give every team pin a name of its own, the western (or northern) pin first', () => {
    for (const h of maps) {
      for (const [cc, c] of h.countries) {
        const [p1, p2] = c.team.pins;
        expect(OPPOSITE[p1.dir], `${h.map.slug} ${cc}`).toBe(p2.dir);
        expect(p1.id).toBe(`${cc}-${p1.dir}`);
        expect(p2.id).toBe(`${cc}-${p2.dir}`);
        expect(c.team.together).toBe(p1.dir === 'A');
        if (c.team.together) continue;
        const dLng = ((p2.pin.lng - p1.pin.lng + 540) % 360) - 180; // the short way round
        const dx = dLng * Math.cos(((p1.pin.lat + p2.pin.lat) / 2) * Math.PI / 180);
        const dy = p2.pin.lat - p1.pin.lat;
        if (Math.abs(dx) >= Math.abs(dy)) expect(dx, `${h.map.slug} ${cc} west first`).toBeGreaterThan(0);
        else expect(dy, `${h.map.slug} ${cc} north first`).toBeLessThan(0);
        expect(p1.share + p2.share).toBeCloseTo(1, 9);
      }
    }
    const us = maps[0].countries.get('US')!;
    expect(us.team.pins.map((p) => p.id)).toEqual(['US-W', 'US-E']);
  });

  it('have weights that sum to one over increasing cells', () => {
    for (const h of maps) {
      for (const [cc, c] of h.countries) {
        expect(c.cells.length, cc).toBeGreaterThan(0);
        for (let i = 1; i < c.cells.length; i++) expect(c.cells[i]).toBeGreaterThan(c.cells[i - 1]);
        let total = 0;
        for (const w of c.weights) { expect(w).toBeGreaterThan(0); total += w; }
        expect(total).toBeCloseTo(1, 9);
      }
    }
  });

  it('add up to the map: shares and counts of the community maps', () => {
    for (const map of maps.filter((h) => h.map.slug !== 'world')) {
      let share = 0, n = 0;
      for (const c of map.countries.values()) { share += c.share ?? 0; n += c.locations; }
      expect(share, map.map.slug).toBeCloseTo(1, 3);
      expect(Math.abs(n - map.map.locations) / map.map.locations, map.map.slug).toBeLessThan(0.001);
    }
  });

  it('name every pin by its town and the major cities around it', () => {
    let towns = 0, pins = 0;
    for (const h of maps) {
      for (const [cc, c] of h.countries) {
        for (const [what, pin, places] of [['solo', c.solo.pin, c.solo.places], ...c.team.pins.map((p) => [p.id, p.pin, p.places] as const)] as const) {
          const label = `${h.map.slug} ${cc} ${what}`;
          pins++;
          if (places.town) {
            towns++;
            expect(places.town.km, label).toBeLessThanOrEqual(300);
          }
          expect(places.cities.length, label).toBeGreaterThan(0);
          expect(places.cities.length, label).toBeLessThanOrEqual(3);
          const names = places.cities.map((p) => p.name);
          expect(new Set(names).size, label).toBe(names.length);
          if (places.town) expect(names, label).not.toContain(places.town.name);
          for (let i = 1; i < places.cities.length; i++) expect(places.cities[i].km, label).toBeGreaterThanOrEqual(places.cities[i - 1].km);
          for (const p of landmarks(places)) {
            // The distance and direction are from the place to the pin.
            expect(Math.abs(haversineKm(p.lat, p.lng, pin.lat, pin.lng) - p.km), `${label} ${p.name}`).toBeLessThan(1.5);
            // Coordinates are rounded in the files, so a bearing right on a sector's edge may fall a little outside it.
            if (p.km >= 5) expect(outsideSector(p.dir, p, pin), `${label} ${p.name} ${p.dir}`).toBeLessThan(2);
          }
        }
      }
    }
    // A town for all but the emptiest places (Greenland's east coast has none within 300 km).
    expect(towns / pins).toBeGreaterThan(0.99);
    const us = maps[0].countries.get('US')!;
    expect(us.team.pins[0].places.cities.map((p) => p.name)).toContain('Salt Lake City');
    expect(us.team.pins[1].places.cities.map((p) => p.name)).toContain('St. Louis');
  });

  it('score in the game as the pipeline scored them, and the best pins are hard to beat', () => {
    for (const h of maps) {
      const top = [...h.countries.values()].sort((a, b) => (b.share ?? b.locations) - (a.share ?? a.locations)).slice(0, 12);
      for (const c of top) {
        const solo = expectedFor(h, c, [c.solo.pin]);
        const team = expectedFor(h, c, c.team.pins.map((p) => p.pin));
        // The game scores on 0.25 degree cells, the pipeline on finer points.
        expect(Math.abs(solo - c.solo.expected), `${h.map.slug} ${c.cc} solo`).toBeLessThan(25);
        expect(Math.abs(team - c.team.expected), `${h.map.slug} ${c.cc} team`).toBeLessThan(25);
        expect(team).toBeGreaterThan(solo);
        // Moving the solo pin 100 km any way does not help (beyond the grid's rounding).
        for (let k = 0; k < 8; k++) {
          const t = (k * Math.PI) / 4;
          const moved = {
            lat: c.solo.pin.lat + (100 * Math.cos(t)) / 111.195,
            lng: c.solo.pin.lng + (100 * Math.sin(t)) / (111.195 * Math.cos((c.solo.pin.lat * Math.PI) / 180)),
          };
          expect(expectedFor(h, c, [moved]), `${h.map.slug} ${c.cc} moved ${k}`).toBeLessThan(solo + 3);
        }
      }
    }
  });
});
