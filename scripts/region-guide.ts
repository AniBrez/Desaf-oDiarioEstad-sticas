/**
 * The region guide: for each country worth splitting, a few broad regions you can tell apart from
 * Street View (landscape and vegetation first, then infrastructure), written up in data/region-guide/
 * as one JSON file per country. build-geodata resolves each region group to Natural Earth admin-1
 * regions and works out the best pins for a duel when you know the region (see README).
 *
 * A guide file:
 *   {
 *     "cc": "NO",
 *     "plonkit": ["norway"],                      Plonk It guide slugs the clues summarise
 *     "how": "How to tell the regions apart, in a sentence or two.",
 *     "groups": [
 *       { "id": "N", "name": "Northern Norway", "regions": ["NO-18", "NO-19", "NO-20"],
 *         "look": ["landscape, vegetation, climate ..."], "clues": ["signs, poles, language ..."] },
 *       ...
 *     ]
 *   }
 *
 * A group's regions are selectors:
 *   "NO-18"            a Natural Earth region by its ISO 3166-2 code (as Natural Earth records it)
 *   "region:Siberian"  every region whose Natural Earth `region` field is "Siberian"
 *   "name:Jervis Bay Territory"  a region by name
 *   "rest"             every region of the country no other group claims
 * Together a country's groups must claim every region with Street View exactly once.
 */
import fs from 'node:fs';
import path from 'node:path';

export interface GuideGroup {
  id: string;
  name: string;
  regions: string[];
  look: string[];
  clues: string[];
}

export interface GuideCountry {
  cc: string;
  plonkit: string[];
  how: string;
  groups: GuideGroup[];
}

/** What a selector is matched against. */
export interface GuideRegion {
  index: number;
  iso: string;
  name: string;
  /** Natural Earth's `region` field (federal district, statistical region, ...), or ''. */
  area: string;
  /** Whether the region has locations (only those must be claimed). */
  used: boolean;
}

export const MAX_GROUPS = 9;
const ID = /^[A-Za-z][A-Za-z0-9]{0,5}$/;

const isStrings = (x: unknown): x is string[] => Array.isArray(x) && x.every((s) => typeof s === 'string' && s.trim() !== '');

/** Checks a parsed guide file's shape; returns the problems found (none when it is valid). */
export function guideProblems(raw: unknown): string[] {
  const out: string[] = [];
  const g = raw as Partial<GuideCountry>;
  if (!g || typeof g !== 'object') return ['not an object'];
  if (typeof g.cc !== 'string' || !/^[A-Z]{2}$/.test(g.cc)) out.push('cc must be an ISO 3166-1 alpha-2 code');
  if (!isStrings(g.plonkit) || g.plonkit.some((s) => !/^[a-z0-9-]+$/.test(s))) out.push('plonkit must list guide slugs');
  if (typeof g.how !== 'string' || !g.how.trim()) out.push('how must say how to tell the regions apart');
  if (!Array.isArray(g.groups) || g.groups.length < 2 || g.groups.length > MAX_GROUPS) {
    out.push(`groups must hold 2 to ${MAX_GROUPS} regions`);
    return out;
  }
  const ids = new Set<string>();
  g.groups.forEach((grp, i) => {
    const at = `groups[${i}]`;
    if (!grp || typeof grp !== 'object') { out.push(`${at} is not an object`); return; }
    if (typeof grp.id !== 'string' || !ID.test(grp.id)) out.push(`${at}.id must be 1-6 letters or digits`);
    else if (ids.has(grp.id)) out.push(`${at}.id ${grp.id} is used twice`);
    else ids.add(grp.id);
    if (typeof grp.name !== 'string' || !grp.name.trim()) out.push(`${at}.name is missing`);
    if (!isStrings(grp.regions) || grp.regions.length === 0) out.push(`${at}.regions must list selectors`);
    if (!isStrings(grp.look) || grp.look.length === 0) out.push(`${at}.look must describe the landscape`);
    if (!isStrings(grp.clues)) out.push(`${at}.clues must be a list`);
  });
  if (g.groups.filter((grp) => grp?.regions?.includes('rest')).length > 1) out.push('only one group can take the rest');
  return out;
}

/**
 * The regions (indices) of each group, in the guide's order. Throws with every problem found:
 * a selector that matches nothing, a region claimed twice, or a region with locations left out.
 */
export function resolveGroups(guide: GuideCountry, regions: GuideRegion[]): number[][] {
  const problems: string[] = [];
  const owner = new Map<number, number>();
  const out: number[][] = guide.groups.map(() => []);
  const claim = (gi: number, r: GuideRegion, selector: string) => {
    const before = owner.get(r.index);
    if (before !== undefined && before !== gi) {
      problems.push(`${r.iso || r.name} is in both ${guide.groups[before].id} and ${guide.groups[gi].id} (${selector})`);
      return;
    }
    if (before === undefined) { owner.set(r.index, gi); out[gi].push(r.index); }
  };
  guide.groups.forEach((grp, gi) => {
    for (const sel of grp.regions) {
      if (sel === 'rest') continue;
      let hits: GuideRegion[];
      if (sel.startsWith('region:')) hits = regions.filter((r) => r.area === sel.slice(7));
      else if (sel.startsWith('name:')) hits = regions.filter((r) => r.name === sel.slice(5));
      else hits = regions.filter((r) => r.iso === sel);
      if (hits.length === 0) problems.push(`${grp.id}: ${sel} matches no region of ${guide.cc}`);
      for (const r of hits) claim(gi, r, sel);
    }
  });
  const rest = guide.groups.findIndex((grp) => grp.regions.includes('rest'));
  for (const r of regions) {
    if (owner.has(r.index)) continue;
    if (rest >= 0) claim(rest, r, 'rest');
    else if (r.used) problems.push(`${r.iso || r.name} (${r.name}) has locations but no group`);
  }
  out.forEach((list, gi) => {
    if (!list.some((i) => regions.find((r) => r.index === i)?.used)) problems.push(`${guide.groups[gi].id} has no region with locations`);
  });
  if (problems.length) throw new Error(`Region guide ${guide.cc}:\n  ${problems.join('\n  ')}`);
  return out;
}

/** Every guide file in a directory, checked; throws listing the files with problems. */
export function loadGuide(dir: string): GuideCountry[] {
  if (!fs.existsSync(dir)) return [];
  const problems: string[] = [];
  const out: GuideCountry[] = [];
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    } catch (e) {
      problems.push(`${file}: ${(e as Error).message}`);
      continue;
    }
    const list = guideProblems(raw);
    if (list.length) problems.push(`${file}: ${list.join('; ')}`);
    else if (`${(raw as GuideCountry).cc}.json` !== file) problems.push(`${file}: cc is ${(raw as GuideCountry).cc}`);
    else out.push(raw as GuideCountry);
  }
  if (problems.length) throw new Error(`Region guide:\n  ${problems.join('\n  ')}`);
  return out;
}

/** One character per group index, for the per-cell group strings in the hedge files. */
export const GROUP_DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz';
