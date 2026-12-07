/**
 * Provinces: each country's first-level regions (states, provinces, counties, ...) on a map, with
 * their share of the country's locations and their own best pins, and how the country's grid cells
 * split between them (public/data/provinces*.json, written by scripts/build-geodata.ts). With them
 * the app can find the best pins for any set of provinces you cannot rule out.
 */
import { useEffect, useState } from 'react';
import { getJson, type HedgePin, type Hedges } from './hedges';

/** [id, share, solo pin, its expected score, team pins, their expected score, first pin's share, sides, parent, country's solo pin there, country's team pins there] */
export type ProvinceRecord = [
  id: string, share: number, solo: [number, number], soloExpected: number,
  team: [[number, number], [number, number]], teamExpected: number, teamShare: number, dirs: [string, string], parent: number,
  countrySolo?: number, countryTeam?: number,
];

export interface ProvinceFile {
  meta: { map: string; scoreScaleKm: number };
  countries: Record<string, { n: number; p: ProvinceRecord[]; g?: string[]; a: number[]; x: number[] }>;
}

export interface Province {
  /** Index in the country's list of provinces. */
  k: number;
  /** Natural Earth region id, as in regions.topo.json. */
  id: string;
  /** Share of the country's locations on the map. */
  share: number;
  /** The best pin once you know the province, and its expected score. */
  solo: { pin: HedgePin; expected: number };
  /** The best pair of pins (the western or northern one first), their expected score, the first pin's share and each pin's side of the other. */
  team: { pins: [HedgePin, HedgePin]; expected: number; share: number; dirs: [string, string] };
  /** Index into the country's `parents`, or -1. */
  parent: number;
  /** What the country's own solo pin and team pins score in the province, on the same footing as `solo` and `team` (null in older files). */
  there: { solo: number; team: number } | null;
}

export interface CountryProvinces {
  cc: string;
  provinces: Province[];
  /** Natural Earth's groups of provinces (US census regions, French régions, ...); empty when it has none. */
  parents: string[];
  /** For each of the country's grid cells (in the hedge file's order): the province holding most of its locations ... */
  major: Int32Array;
  /** ... and that province's part of the cell. */
  majorPart: Float64Array;
  /** The other provinces' parts of split cells. */
  parts: { cell: number; k: number; part: number }[];
  /** Expected round score when you know the province: each province's best score, weighted by its share. */
  known: { solo: number; team: number };
}

export interface ProvinceData {
  slug: string;
  countries: Map<string, CountryProvinces>;
}

const pin = ([lat, lng]: [number, number]): HedgePin => ({ lat, lng });

/** The provinces of every country in `hedges`; a country whose cells do not line up with the hedge file (another build) is left out. */
export function parseProvinces(file: ProvinceFile, hedges: Hedges): ProvinceData {
  const countries = new Map<string, CountryProvinces>();
  for (const [cc, rec] of Object.entries(file.countries)) {
    const country = hedges.countries.get(cc);
    if (!country || rec.n !== country.cells.length || rec.p.length === 0) continue;
    const provinces: Province[] = rec.p.map(([id, share, solo, soloE, team, teamE, teamShare, dirs, parent, countrySolo, countryTeam], k) => ({
      k, id, share,
      solo: { pin: pin(solo), expected: soloE },
      team: { pins: [pin(team[0]), pin(team[1])], expected: teamE, share: teamShare, dirs },
      parent: rec.g && parent >= 0 && parent < rec.g.length ? parent : -1,
      there: typeof countrySolo === 'number' && typeof countryTeam === 'number' ? { solo: countrySolo, team: countryTeam } : null,
    }));
    const n = rec.n;
    const major = new Int32Array(n).fill(-1);
    let cell = 0;
    for (let i = 0; i + 1 < rec.a.length; i += 2) {
      for (let j = 0; j < rec.a[i + 1] && cell < n; j++) major[cell++] = rec.a[i];
    }
    if (cell !== n) continue;
    const majorPart = new Float64Array(n).fill(1);
    const parts: CountryProvinces['parts'] = [];
    for (let i = 0; i + 2 < rec.x.length; i += 3) {
      const [c, k, thousandths] = [rec.x[i], rec.x[i + 1], rec.x[i + 2]];
      if (c < 0 || c >= n || k < 0 || k >= provinces.length) continue;
      const part = thousandths / 1000;
      parts.push({ cell: c, k, part });
      majorPart[c] -= part;
    }
    for (let i = 0; i < n; i++) if (majorPart[i] < 0) majorPart[i] = 0;
    const known = { solo: 0, team: 0 };
    for (const p of provinces) {
      known.solo += p.share * p.solo.expected;
      known.team += p.share * p.team.expected;
    }
    countries.set(cc, { cc, provinces, parents: rec.g ?? [], major, majorPart, parts, known });
  }
  return { slug: hedges.map.slug, countries };
}

const pending = new Map<string, Promise<ProvinceData>>();

/** The map's provinces; empty when the map has none. */
export function loadProvinces(hedges: Hedges): Promise<ProvinceData> {
  const file = hedges.map.provinces;
  if (!file) return Promise.resolve({ slug: hedges.map.slug, countries: new Map() });
  let p = pending.get(hedges.map.slug);
  if (!p) {
    p = getJson(file, `the provinces of ${hedges.map.name}`).then((data: ProvinceFile) => parseProvinces(data, hedges));
    pending.set(hedges.map.slug, p);
    p.catch(() => { pending.delete(hedges.map.slug); });
  }
  return p;
}

/** The map's provinces once loaded (null until then). */
export function useProvinces(hedges: Hedges | null): { provinces: ProvinceData | null; error: string | null } {
  const [data, setData] = useState<ProvinceData | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!hedges) return;
    let cancelled = false;
    loadProvinces(hedges)
      .then((d) => { if (!cancelled) setData(d); })
      .catch((err: unknown) => { if (!cancelled) setError(err instanceof Error ? err.message : 'The provinces could not be loaded.'); });
    return () => { cancelled = true; };
  }, [hedges]);
  return { provinces: data && hedges && data.slug === hedges.map.slug ? data : null, error };
}
