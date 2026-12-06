/**
 * Hedging with region knowledge: narrow a country down to the groups of the region guide you
 * cannot rule out, and find the best pins for what is left.
 *
 * Expected score is linear in where the locations can be, so the value of knowing the region is
 *   V_R - V_0 = sum_k pi_k max_p E[s | group k] - max_p sum_k pi_k E[s | group k] >= 0,
 * where pi_k is group k's share of the country's locations.
 */
import { cellCentre, type CountryHedge, type HedgePin, type Hedges, type PinPlace, type PinPlaces, type TeamPin } from '../geo/hedges';
import type { CountryRegionHedges, GuideGroup } from '../geo/regions';
import type { MapLabel } from '../map/WorldMap';
import { bestSoloHedge, bestTeamHedge, type WeightedPoint } from './hedge';
import { distanceKm, expectedFor, type CellSet } from './practice';

const RAD = Math.PI / 180;
const COMPASS8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/** The country's cells in the given groups, with their weights renormalised; null when they hold none. */
export function narrowCells(country: CellSet, rh: CountryRegionHedges, groups: ReadonlySet<number>): CellSet | null {
  const keep: number[] = [];
  let total = 0;
  for (let i = 0; i < country.cells.length; i++) {
    if (groups.has(rh.cellGroup[i])) { keep.push(i); total += country.weights[i]; }
  }
  if (keep.length === 0 || !(total > 0)) return null;
  const weights = new Float64Array(keep.length);
  keep.forEach((i, j) => { weights[j] = country.weights[i] / total; });
  return { cells: keep.map((i) => country.cells[i]), weights };
}

/** Share of the country's locations in the given groups. */
export function groupsShare(rh: CountryRegionHedges, groups: ReadonlySet<number>): number {
  let s = 0;
  rh.groups.forEach((g, k) => { if (groups.has(k)) s += g.share; });
  return s;
}

const targets = new WeakMap<CountryRegionHedges, Map<number, CountryHedge | null>>();

/**
 * The country as it looks once you know the group: the group's cells and best pins in place of
 * the country's, so anything that scores a country hedge can score a region hedge. Null when the
 * group has no locations on the map.
 */
export function groupTarget(country: CountryHedge, rh: CountryRegionHedges, k: number): CountryHedge | null {
  let cache = targets.get(rh);
  if (!cache) targets.set(rh, cache = new Map());
  if (cache.has(k)) return cache.get(k)!;
  const g = rh.groups[k];
  const set = g && g.solo && g.team ? narrowCells(country, rh, new Set([k])) : null;
  const target = set && g.solo && g.team ? { ...country, cells: set.cells, weights: set.weights, share: country.share !== null ? country.share * g.share : null, solo: g.solo, team: g.team } : null;
  cache.set(k, target);
  return target;
}

/** A group drawn by its share of the country's locations (groups without pins never come up); null when none has any. */
export function drawGroup(rh: CountryRegionHedges, random: () => number = Math.random): number | null {
  const pool = rh.groups.map((g, k) => ({ k, w: g.solo && g.team ? g.share : 0 })).filter((x) => x.w > 0);
  if (pool.length === 0) return null;
  let u = random() * pool.reduce((sum, x) => sum + x.w, 0);
  for (const x of pool) {
    u -= x.w;
    if (u < 0) return x.k;
  }
  return pool[pool.length - 1].k;
}

/** Compass point of `to` as seen from `from`: 'N', 'NE', ... */
export function compassPoint(from: HedgePin, to: HedgePin): string {
  let dLng = to.lng - from.lng;
  if (dLng > 180) dLng -= 360; else if (dLng < -180) dLng += 360;
  const east = dLng * Math.cos(((from.lat + to.lat) / 2) * RAD), north = to.lat - from.lat;
  return COMPASS8[Math.round(((Math.atan2(east, north) / RAD + 360) % 360) / 45) % 8];
}

/**
 * The places to remember a computed pin by: the three nearest cities a web map labels one zoom level
 * in from the view of the area the pin covers (from the map's city names; no small towns).
 */
export function nearbyCities(pin: HedgePin, covered: HedgePin[], places: readonly MapLabel[] | null, max = 3): PinPlaces {
  if (!places || places.length === 0) return { town: null, cities: [] };
  let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
  for (const p of covered.length ? covered : [pin]) {
    minLat = Math.min(minLat, p.lat); maxLat = Math.max(maxLat, p.lat);
    minLng = Math.min(minLng, p.lng); maxLng = Math.max(maxLng, p.lng);
  }
  // Zoom at which a ~600 px wide map shows the area (the world is 256 * 2^z px wide), as in the pipeline.
  const width = Math.max((maxLng - minLng) / 360, (maxLat - minLat) / 180 / 0.75, 1e-4);
  const zoom = Math.min(10, Math.max(5, Math.floor(Math.log2(600 / (256 * width))) + 1));
  const near = places
    .filter((p) => (p.zoom ?? 0) <= zoom)
    .map((p) => ({ p, km: distanceKm(pin, p) }))
    .filter((x) => x.km <= 600)
    .sort((a, b) => a.km - b.km)
    .slice(0, max);
  const cities: PinPlace[] = near.map(({ p, km }) => ({
    name: p.name, cc: p.cc ?? '', lat: p.lat, lng: p.lng, km: Math.round(km), dir: km < 2 ? '' : compassPoint(p, pin),
  }));
  return { town: null, cities };
}

/** Where a computed pin is: its region (or the nearest one) and the cities around it. */
export type Describe = (pin: HedgePin, covered: HedgePin[]) => { region: string; near: boolean; places: PinPlaces };

/**
 * The best solo and team pins for a set of cells, worked out in the browser (for a mix of groups:
 * single groups and whole countries come precomputed, from finer data). Team pins are ordered and
 * named as the pipeline names them: the western pin first (the northern one when they split
 * north-south), each by its side of the other.
 */
export function hedgeForCells(hedges: Hedges, set: CellSet, name: string, describe: Describe): { solo: CountryHedge['solo']; team: CountryHedge['team'] } {
  const points: WeightedPoint[] = set.cells.map((c, i) => ({ ...cellCentre(hedges, c), w: set.weights[i] }));
  const scaleKm = hedges.scoreScaleKm;
  const one = bestSoloHedge(points, { scaleKm, candidates: 160 });
  const two = bestTeamHedge(points, { scaleKm, candidates: 160 });
  const soloPin = one.pins[0];
  const soloPlace = describe(soloPin, points);
  const solo: CountryHedge['solo'] = { pin: soloPin, expected: one.expected, miss: one.miss, region: soloPlace.region, near: soloPlace.near, places: soloPlace.places };

  let [a, b] = two.pins;
  let shareA = two.shares[0];
  let dLng = b.lng - a.lng;
  if (dLng > 180) dLng -= 360; else if (dLng < -180) dLng += 360;
  const dx = dLng * Math.cos(((a.lat + b.lat) / 2) * RAD), dy = b.lat - a.lat;
  const together = Math.hypot(dx, dy) < 1e-3;
  if (!together && (Math.abs(dx) >= Math.abs(dy) ? dx < 0 : dy > 0)) { [a, b] = [b, a]; shareA = 1 - shareA; }
  const dirs = together ? ['A', 'B'] : [compassPoint(b, a), compassPoint(a, b)];
  const coveredBy = (pin: HedgePin, other: HedgePin) => points.filter((p) => distanceKm(p, pin) <= distanceKm(p, other));
  const teamPin = (pin: HedgePin, other: HedgePin, i: 0 | 1): TeamPin => {
    const where = describe(pin, coveredBy(pin, other));
    return { pin, dir: dirs[i], id: `${name}-${dirs[i]}`, region: where.region, near: where.near, share: i === 0 ? shareA : 1 - shareA, places: where.places };
  };
  return {
    solo,
    team: { pins: [teamPin(a, b, 0), teamPin(b, a, 1)], expected: two.expected, miss: two.miss, together },
  };
}

/** Expected score of pins over a set of cells (a team keeps its best guess). */
export const expectedOver = (hedges: Hedges, set: CellSet, pins: HedgePin[]): number => expectedFor(hedges, set, pins);

/** A short name for a mix of groups: "East or West". */
export function groupsName(groups: GuideGroup[], picked: ReadonlySet<number>): string {
  const names = groups.filter((_, k) => picked.has(k)).map((g) => g.name.replace(/\s*\(.*\)$/, ''));
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
}
