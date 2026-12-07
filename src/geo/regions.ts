/**
 * The region guide: notes on telling a country's regions apart from the landscape and the
 * infrastructure, each with the provinces it covers (public/data/region-guide.json, written by
 * scripts/build-geodata.ts from data/region-guide/*.json). The Region page shows them next to the
 * province picker; they are reading material and shortcuts, not a fixed split of the country.
 */
import { useEffect, useState } from 'react';
import { getJson } from './hedges';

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

/** Colours for up to nine notes, in the guide's order. */
export const GROUP_COLORS = ['--series-1', '--series-2', '--series-3', '--series-4', '--series-5', '--series-6', '--series-7', '--series-8', '--series-other'];
export const groupColor = (k: number): string => GROUP_COLORS[k % GROUP_COLORS.length];

/** Plonk It's guide for a slug. */
export const plonkitUrl = (slug: string): string => `https://www.plonkit.net/${slug}`;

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

let guidePending: Promise<RegionGuide> | null = null;

export function loadRegionGuide(): Promise<RegionGuide> {
  if (!guidePending) {
    guidePending = getJson('region-guide.json', 'the region guide').then((file: GuideFile) => parseRegionGuide(file));
    guidePending.catch(() => { guidePending = null; });
  }
  return guidePending;
}

/** The region guide once loaded (null until then, or for good if it fails: the guide is an extra). */
export function useRegionGuide(): RegionGuide | null {
  const [guide, setGuide] = useState<RegionGuide | null>(null);
  useEffect(() => {
    let cancelled = false;
    loadRegionGuide().then((g) => { if (!cancelled) setGuide(g); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  return guide;
}
