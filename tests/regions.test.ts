import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GROUP_DIGITS, MAX_GROUPS, guideProblems, loadGuide, resolveGroups, type GuideCountry, type GuideRegion } from '../scripts/region-guide';
import { cellCentre, parseHedges, type HedgeMapInfo } from '../src/geo/hedges';
import { parseRegionGuide, parseRegionHedges } from '../src/geo/regions';
import { compassPoint, drawGroup, groupsName, groupsShare, groupTarget, hedgeForCells, narrowCells, nearbyCities } from '../src/stats/regions';
import { expectedFor } from '../src/stats/practice';

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'public/data');
const readJson = (file: string) => JSON.parse(fs.readFileSync(path.join(DATA, file), 'utf8'));

const group = (id: string, regions: string[], extra: Partial<GuideCountry['groups'][number]> = {}) => ({
  id, name: `Group ${id}`, regions, look: ['Some landscape.'], clues: [], ...extra,
});
const guideOf = (groups: GuideCountry['groups']): GuideCountry => ({ cc: 'XX', plonkit: ['xx'], how: 'How to tell.', groups });
const region = (index: number, iso: string, area = '', used = true): GuideRegion => ({ index, iso, name: `Name ${iso}`, area, used });

describe('region guide files', () => {
  it('accept a well-formed guide', () => {
    expect(guideProblems(guideOf([group('N', ['XX-1']), group('S', ['rest'])]))).toEqual([]);
  });

  it('report what is wrong with a malformed one', () => {
    expect(guideProblems({ ...guideOf([group('N', ['XX-1']), group('S', ['XX-2'])]), cc: 'xx' })).toContain('cc must be an ISO 3166-1 alpha-2 code');
    expect(guideProblems(guideOf([group('N', ['XX-1'])]))).toContain(`groups must hold 2 to ${MAX_GROUPS} regions`);
    expect(guideProblems(guideOf([group('N', ['XX-1']), group('N', ['XX-2'])])).join()).toMatch(/used twice/);
    expect(guideProblems(guideOf([group('N', ['XX-1'], { look: [] }), group('S', ['XX-2'])])).join()).toMatch(/look must describe/);
    expect(guideProblems(guideOf([group('N', ['rest']), group('S', ['rest'])]))).toContain('only one group can take the rest');
    expect(guideProblems(guideOf([group('TOOLONGID', ['XX-1']), group('S', ['XX-2'])])).join()).toMatch(/id must be/);
  });
});

describe('resolving groups to regions', () => {
  const regions = [region(0, 'XX-1', 'North'), region(1, 'XX-2', 'North'), region(2, 'XX-3', 'South'), region(3, 'XX-4', '', false)];

  it('matches ISO codes, Natural Earth areas, names and the rest', () => {
    expect(resolveGroups(guideOf([group('N', ['region:North']), group('S', ['rest'])]), regions)).toEqual([[0, 1], [2, 3]]);
    expect(resolveGroups(guideOf([group('N', ['XX-1', 'name:Name XX-2']), group('S', ['XX-3'])]), regions)).toEqual([[0, 1], [2]]);
  });

  it('refuses a region in two groups, a selector that matches nothing and a region with locations left out', () => {
    expect(() => resolveGroups(guideOf([group('N', ['region:North']), group('S', ['XX-2', 'XX-3'])]), regions)).toThrow(/XX-2 is in both N and S/);
    expect(() => resolveGroups(guideOf([group('N', ['XX-1', 'XX-2']), group('S', ['XX-3', 'XX-9'])]), regions)).toThrow(/XX-9 matches no region/);
    expect(() => resolveGroups(guideOf([group('N', ['XX-1']), group('S', ['XX-3'])]), regions)).toThrow(/XX-2 \(Name XX-2\) has locations but no group/);
    // An unused region may stay unclaimed, but a group needs a region with locations.
    expect(() => resolveGroups(guideOf([group('N', ['XX-1', 'XX-2', 'XX-3']), group('S', ['XX-4'])]), regions)).toThrow(/S has no region with locations/);
  });
});

describe('the shipped region guide', () => {
  const guides = loadGuide(path.join(ROOT, 'data/region-guide'));
  const built = readJson('region-guide.json');

  it('has a valid guide for every country it lists', () => {
    expect(guides.length).toBeGreaterThanOrEqual(48);
    for (const g of guides) {
      expect(g.groups.length).toBeLessThanOrEqual(MAX_GROUPS);
      expect(g.plonkit.length).toBeGreaterThan(0);
      for (const grp of g.groups) expect(grp.look.every((t) => t.length > 10)).toBe(true);
    }
  });

  it('matches the built file, whose regions all exist on the map', () => {
    expect(Object.keys(built.countries).sort()).toEqual(guides.map((g) => g.cc).sort());
    const topo = readJson('regions.topo.json');
    const ids = new Set<string>();
    for (const obj of Object.values(topo.objects) as { geometries?: { id?: string | number }[] }[]) {
      for (const geom of obj.geometries ?? []) ids.add(String(geom.id));
    }
    for (const g of guides) {
      const b = built.countries[g.cc];
      expect(b.groups.map((x: { id: string }) => x.id)).toEqual(g.groups.map((x) => x.id));
      for (const grp of b.groups) {
        expect(grp.regions.length).toBeGreaterThan(0);
        for (const id of grp.regions) expect(ids.has(id), `${g.cc} ${grp.id} ${id}`).toBe(true);
      }
    }
  });

  it('gives every map region pins that line up with its hedges, and knowing the region never costs points', () => {
    const guide = parseRegionGuide(built);
    for (const info of readJson('hedge-maps.json').maps as (HedgeMapInfo & { regions: string })[]) {
      const hedges = parseHedges(readJson(info.file), info);
      const file = readJson(info.regions);
      const regions = parseRegionHedges(file, hedges, guide);
      expect(regions.countries.size).toBe(Object.keys(file.countries).length);
      for (const [cc, rh] of regions.countries) {
        const country = hedges.countries.get(cc)!;
        expect(file.countries[cc].g.length).toBe(country.cells.length);
        expect(rh.groups.length).toBe(guide.countries.get(cc)!.groups.length);
        expect([...rh.cellGroup].every((k) => k >= 0 && k < rh.groups.length)).toBe(true);
        expect(rh.groups.reduce((s, g) => s + g.share, 0)).toBeCloseTo(1, 3);
        // V_R >= V_0: the best pin per group is at least as good as one pin for all of them.
        expect(rh.known.solo).toBeGreaterThanOrEqual(country.solo.expected);
        expect(rh.known.team).toBeGreaterThanOrEqual(country.team.expected);
        for (const g of rh.groups) if (g.solo && g.team) expect(g.team.expected).toBeGreaterThanOrEqual(g.solo.expected - 0.5);
      }
    }
  });
});

describe('hedging on part of a country', () => {
  const info: HedgeMapInfo = { slug: 'test', name: 'Test', file: 'test.json', creator: null, url: null, locations: 10, scoreScaleKm: 1000, countries: 1 };
  // Two clusters of cells on the equator, 20 degrees apart: group 0 in the west, group 1 in the east.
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
  const guide = parseRegionGuide({ meta: { generated: '' }, countries: { XX: { plonkit: ['xx'], how: '', groups: [group('W', ['XX-1']), group('E', ['XX-2'])].map((g) => ({ ...g, regions: [] })) } } });
  const pins = (lng: number) => ({ p: [0.1, lng] as [number, number], e: 4800, m: [1, 2, 3] as [number, number, number] });
  const team = (a: number, b: number) => ({ p: [[0.1, a], [0.1, b]] as [[number, number], [number, number]], e: 4900, s: 0.5, m: [1, 2, 3] as [number, number, number], d: ['W', 'E'] as [string, string] });
  const regions = parseRegionHedges({
    meta: { map: 'test', scoreScaleKm: 1000 },
    countries: { XX: { groups: [{ sh: 0.6, one: pins(0.6), two: team(0.3, 1.1) }, { sh: 0.4, one: pins(20.6), two: team(20.3, 21.1) }], g: '0000011111' } },
  }, hedges, guide);
  const rh = regions.countries.get('XX')!;

  it('keeps only the chosen groups, with their weights summing to 1', () => {
    const set = narrowCells(country, rh, new Set([1]))!;
    expect(set.cells).toEqual(east);
    expect(set.weights.reduce((s, w) => s + w, 0)).toBeCloseTo(1, 9);
    expect(narrowCells(country, rh, new Set([5]))).toBeNull();
    expect(groupsShare(rh, new Set([0, 1]))).toBeCloseTo(1, 9);
    expect(rh.known.solo).toBeCloseTo(4800, 6);
    expect(groupsName(guide.countries.get('XX')!.groups, new Set([0, 1]))).toBe('Group W or Group E');
  });

  it('scores a group target over the group alone', () => {
    const target = groupTarget(country, rh, 0)!;
    expect(target.cells).toEqual(west);
    expect(target.solo.pin).toEqual({ lat: 0.1, lng: 0.6 });
    expect(target.team.pins[0].id).toBe('XX-W-W');
    expect(groupTarget(country, rh, 0)).toBe(target);
    // In the middle of the western cluster (1.25 degrees wide) the pin is worth about 4,830 there, but little over the whole country.
    expect(expectedFor(hedges, target, [{ lat: 0.125, lng: 0.6 }])).toBeGreaterThan(4800);
    expect(expectedFor(hedges, country, [{ lat: 0.125, lng: 0.6 }])).toBeLessThan(4000);
  });

  it('draws groups by their share, never one without pins', () => {
    let u = 0;
    const seq = () => (u = (u + 0.37) % 1);
    const counts = [0, 0];
    for (let i = 0; i < 1000; i++) counts[drawGroup(rh, seq)!]++;
    expect(counts[0] / 1000).toBeGreaterThan(0.5);
    expect(counts[0] / 1000).toBeLessThan(0.7);
    const empty = { ...rh, groups: [{ ...rh.groups[0], share: 0.6, solo: null, team: null }, rh.groups[1]] };
    expect(drawGroup(empty, () => 0.01)).toBe(1);
  });

  it('works out pins for a mix of groups, the western team pin first', () => {
    const set = narrowCells(country, rh, new Set([0, 1]))!;
    const result = hedgeForCells(hedges, set, 'XX-W+E', () => ({ region: 'R', near: false, places: { town: null, cities: [] } }));
    const [a, b] = result.team.pins;
    expect(a.pin.lng).toBeLessThan(b.pin.lng);
    expect(a.dir).toBe('W');
    expect(b.dir).toBe('E');
    expect(a.id).toBe('XX-W+E-W');
    expect(Math.abs(a.pin.lng - 0.6)).toBeLessThan(0.5);
    expect(Math.abs(b.pin.lng - 20.6)).toBeLessThan(0.5);
    expect(result.team.expected).toBeGreaterThan(result.solo.expected + 1000);
    expect(a.share + b.share).toBeCloseTo(1, 9);
  });

  it('names directions and nearby cities', () => {
    expect(compassPoint({ lat: 0, lng: 0 }, { lat: 1, lng: 1 })).toBe('NE');
    expect(compassPoint({ lat: 0, lng: 179 }, { lat: 0, lng: -179 })).toBe('E');
    const places = [
      { name: 'Big', lat: 0.1, lng: 1.6, zoom: 3, cc: 'XX' },
      { name: 'Small', lat: 0.1, lng: 0.7, zoom: 9, cc: 'XX' },
      { name: 'Far', lat: 30, lng: 30, zoom: 2, cc: 'YY' },
    ];
    // A pin covering a wide area is remembered by big cities only (labelled from zoom 5 in)...
    const wide = nearbyCities({ lat: 0.1, lng: 0.6 }, [{ lat: 0, lng: 0 }, { lat: 0, lng: 40 }], places);
    expect(wide.cities.map((c) => c.name)).toEqual(['Big']);
    expect(wide.cities[0].dir).toBe('W');
    expect(wide.cities[0].km).toBeGreaterThan(100);
    // ... and one covering a small area by smaller places too, nearest first; never by places over 600 km away.
    const small = nearbyCities({ lat: 0.1, lng: 0.6 }, west.map((c) => cellCentre(hedges, c)), places);
    expect(small.cities.map((c) => c.name)).toEqual(['Small', 'Big']);
  });
});

describe('group digits', () => {
  it('cover the most groups a guide may have', () => {
    expect(GROUP_DIGITS.length).toBeGreaterThanOrEqual(MAX_GROUPS);
  });
});
