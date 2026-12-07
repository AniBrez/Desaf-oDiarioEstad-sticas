import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_GROUPS, guideProblems, loadGuide, resolveGroups, type GuideCountry, type GuideRegion } from '../scripts/region-guide';
import { parseRegionGuide } from '../src/geo/regions';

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
    const parsed = parseRegionGuide(built);
    expect(parsed.countries.size).toBe(guides.length);
    for (const g of guides) expect(parsed.countries.get(g.cc)!.groups.map((x) => x.name)).toEqual(g.groups.map((x) => x.name));
  });
});
