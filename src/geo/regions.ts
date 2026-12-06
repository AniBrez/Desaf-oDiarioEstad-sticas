/**
 * The region guide. Per country, the guide splits the country into groups of regions you can tell
 * apart from the landscape and the infrastructure (public/data/region-guide.json). Per map, it
 * gives the best pins once you know the group (public/data/region-hedges*.json). Both files are
 * written by scripts/build-geodata.ts from data/region-guide/*.json.
 */
import { useEffect, useState } from 'react';
import { getJson, parseSolo, parseTeam, type CountryHedge, type Hedges, type SoloRecord, type TeamRecord } from './hedges';

export interface GuideGroup {
  id: string;
  name: string;
  /** Landscape, vegetation and climate. */
  look: string[];
  /** What confirms the group: signs, poles, plates, language, road numbers, phone codes. May be empty. */
  clues: string[];
  /** Natural Earth region ids, as in regions.topo.json. */
  regions: string[];
}

export interface CountryGuide {
  cc: string;
  /** Plonk It guide slugs, for https://www.plonkit.net/<slug>. */
  plonkit: string[];
  /** How to tell the groups apart, in a few sentences. */
  how: string;
  groups: GuideGroup[];
}

export interface RegionGuide {
  generated: string;
  countries: Map<string, CountryGuide>;
}

interface GuideFile {
  meta: { generated: string };
  countries: Record<string, { plonkit: string[]; how: string; groups: GuideGroup[] }>;
}

export interface GroupHedge {
  /** Share of the country's locations on the map that are in the group; 0 when it has none there. */
  share: number;
  /** The best pins once you know the group; null when it has no locations on the map. */
  solo: CountryHedge['solo'] | null;
  team: CountryHedge['team'] | null;
}

export interface CountryRegionHedges {
  cc: string;
  groups: GroupHedge[];
  /**
   * For each of the country's grid cells (in the hedge file's order), the group holding most of
   * its locations; -1 when unknown.
   */
  cellGroup: Int8Array;
  /** Expected round score when you know the group: each group's best score, weighted by its share. */
  known: { solo: number; team: number };
}

export interface RegionHedges {
  slug: string;
  countries: Map<string, CountryRegionHedges>;
}

interface RegionHedgeFile {
  meta: { map: string; scoreScaleKm: number };
  countries: Record<string, { groups: { sh: number; one?: SoloRecord; two?: TeamRecord }[]; g: string }>;
}

/** Group indices in the files' per-cell strings. */
export const GROUP_DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz';

/** Colours for up to nine groups, in the guide's order. */
export const GROUP_COLORS = ['--series-1', '--series-2', '--series-3', '--series-4', '--series-5', '--series-6', '--series-7', '--series-8', '--series-other'];
export const groupColor = (k: number): string => GROUP_COLORS[k % GROUP_COLORS.length];

/** Plonk It's guide for a slug. */
export const plonkitUrl = (slug: string): string => `https://www.plonkit.net/${slug}`;

/** "NO-E": a group's name in pin names (NO-E-N and NO-E-S are the East group's team pins). */
export const groupTag = (cc: string, group: GuideGroup): string => `${cc}-${group.id}`;

export function parseRegionGuide(file: GuideFile): RegionGuide {
  const countries = new Map<string, CountryGuide>();
  for (const [cc, c] of Object.entries(file.countries)) {
    countries.set(cc, {
      cc,
      plonkit: c.plonkit,
      how: c.how,
      groups: c.groups.map((g) => ({ id: g.id, name: g.name, look: g.look ?? [], clues: g.clues ?? [], regions: g.regions ?? [] })),
    });
  }
  return { generated: file.meta.generated, countries };
}

export function parseRegionHedges(file: RegionHedgeFile, hedges: Hedges, guide: RegionGuide): RegionHedges {
  const countries = new Map<string, CountryRegionHedges>();
  for (const [cc, rec] of Object.entries(file.countries)) {
    const country = hedges.countries.get(cc), countryGuide = guide.countries.get(cc);
    if (!country || !countryGuide) continue;
    const groups: GroupHedge[] = rec.groups.map((x, k) => {
      const group = countryGuide.groups[k];
      const has = x.sh > 0 && !!x.one && !!x.two;
      return {
        share: x.sh,
        solo: has ? parseSolo(x.one!) : null,
        team: has ? parseTeam(x.two!, group ? groupTag(cc, group) : `${cc}-${k + 1}`) : null,
      };
    });
    const cellGroup = new Int8Array(country.cells.length).fill(-1);
    // The per-cell groups follow the hedge file's cells; a file from another build would not line up.
    if (rec.g.length === country.cells.length) {
      for (let i = 0; i < rec.g.length; i++) cellGroup[i] = GROUP_DIGITS.indexOf(rec.g[i]);
    }
    const known = { solo: 0, team: 0 };
    for (const g of groups) {
      if (!g.solo || !g.team) continue;
      known.solo += g.share * g.solo.expected;
      known.team += g.share * g.team.expected;
    }
    countries.set(cc, { cc, groups, cellGroup, known });
  }
  return { slug: hedges.map.slug, countries };
}

let guidePending: Promise<RegionGuide> | null = null;

export function loadRegionGuide(): Promise<RegionGuide> {
  if (!guidePending) {
    guidePending = getJson('region-guide.json', 'the region guide').then((file: GuideFile) => parseRegionGuide(file));
    guidePending.catch(() => { guidePending = null; });
  }
  return guidePending;
}

const regionPending = new Map<string, Promise<RegionHedges>>();

/** The map's region pins; empty when the map has none. */
export function loadRegionHedges(hedges: Hedges, guide: RegionGuide): Promise<RegionHedges> {
  const file = hedges.map.regions;
  if (!file) return Promise.resolve({ slug: hedges.map.slug, countries: new Map() });
  let p = regionPending.get(hedges.map.slug);
  if (!p) {
    p = getJson(file, `the region pins for ${hedges.map.name}`).then((data: RegionHedgeFile) => parseRegionHedges(data, hedges, guide));
    regionPending.set(hedges.map.slug, p);
    p.catch(() => { regionPending.delete(hedges.map.slug); });
  }
  return p;
}

/** The region guide and the map's region pins, once loaded (null until then). */
export function useRegionHedges(hedges: Hedges | null): { guide: RegionGuide | null; regions: RegionHedges | null; error: string | null } {
  const [guide, setGuide] = useState<RegionGuide | null>(null);
  const [regions, setRegions] = useState<RegionHedges | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fail = (err: unknown) => setError(err instanceof Error ? err.message : 'The region guide could not be loaded.');
  useEffect(() => {
    let cancelled = false;
    loadRegionGuide().then((g) => { if (!cancelled) setGuide(g); }).catch((err: unknown) => { if (!cancelled) fail(err); });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    if (!hedges || !guide) return;
    let cancelled = false;
    loadRegionHedges(hedges, guide).then((r) => { if (!cancelled) setRegions(r); }).catch((err: unknown) => { if (!cancelled) fail(err); });
    return () => { cancelled = true; };
  }, [hedges, guide]);
  return { guide, regions: regions && hedges && regions.slug === hedges.map.slug ? regions : null, error };
}
