/**
 * Hedging for the provinces you cannot rule out. Expected score is linear in where the location can
 * be, so once you have narrowed a country down to a set of provinces S, the best pins are the ones
 * that maximise the expected score over S's locations alone:
 *
 *   V_S = max_p E[s | X in S] = max_p sum_{k in S} pi_k E[s | X in province k] / sum_{k in S} pi_k,
 *
 * where pi_k is province k's share of the country's locations. Knowing the province every time is
 * worth V_P - V_0 = sum_k pi_k max_p E[s | k] - max_p sum_k pi_k E[s | k] >= 0 over the country hedge.
 */
import type { Geo } from '../geo/geo';
import { cellCentre, type CountryHedge, type HedgePin, type Hedges, type PinPlace, type PinPlaces, type TeamPin } from '../geo/hedges';
import { mercatorX, mercatorY } from '../geo/mercator';
import type { CountryProvinces, Province } from '../geo/provinces';
import type { MapLabel } from '../map/WorldMap';
import type { HedgeResult, WeightedPoint } from './hedge';
import { distanceKm, expectedFor, type CellSet } from './practice';

const RAD = Math.PI / 180;
const COMPASS8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/** Each of the country's cells' part in the selected provinces (0 to 1). */
function selectionParts(cp: CountryProvinces, selected: ReadonlySet<number>): Float64Array {
  const parts = new Float64Array(cp.major.length);
  for (let i = 0; i < parts.length; i++) if (selected.has(cp.major[i])) parts[i] = cp.majorPart[i];
  for (const p of cp.parts) if (selected.has(p.k)) parts[p.cell] += p.part;
  return parts;
}

/** The country's locations in the selected provinces: its cells, weighted by their part in them and renormalised; null when they hold none. */
export function selectionCells(country: CountryHedge, cp: CountryProvinces, selected: ReadonlySet<number>): CellSet | null {
  const parts = selectionParts(cp, selected);
  const keep: number[] = [];
  let total = 0;
  for (let i = 0; i < parts.length; i++) {
    const w = country.weights[i] * Math.min(1, parts[i]);
    if (w > 0) { keep.push(i); total += w; }
  }
  if (keep.length === 0 || !(total > 0)) return null;
  const weights = new Float64Array(keep.length);
  keep.forEach((i, j) => { weights[j] = (country.weights[i] * Math.min(1, parts[i])) / total; });
  return { cells: keep.map((i) => country.cells[i]), weights };
}

/** Share of the country's locations in the selected provinces. */
export function selectionShare(cp: CountryProvinces, selected: ReadonlySet<number>): number {
  let s = 0;
  for (const p of cp.provinces) if (selected.has(p.k)) s += p.share;
  return Math.min(1, s);
}

/**
 * The cells as points for the optimiser, merged into blocks of 2 x 2, 4 x 4, ... cells (each at the
 * weighted mean of its cells) until there are at most `max`. Blocks of a degree or two shift the best
 * pins by a few kilometres at most: a round's score decays over 1,500 km or more.
 */
export function selectionPoints(hedges: Pick<Hedges, 'gridCols' | 'cellDeg'>, set: CellSet, max = 800): WeightedPoint[] {
  const cols = hedges.gridCols;
  for (let f = 1; ; f *= 2) {
    const blocks = new Map<number, { w: number; lat: number; lng: number }>();
    for (let i = 0; i < set.cells.length; i++) {
      const cell = set.cells[i], w = set.weights[i];
      const key = f === 1 ? cell : Math.floor(Math.floor(cell / cols) / f) * cols + Math.floor((cell % cols) / f);
      const c = cellCentre(hedges, cell);
      const b = blocks.get(key);
      if (b) { b.w += w; b.lat += w * c.lat; b.lng += w * c.lng; } else blocks.set(key, { w, lat: w * c.lat, lng: w * c.lng });
    }
    if (blocks.size <= max || f >= 64) {
      return [...blocks.values()].filter((b) => b.w > 0).map((b) => ({ lat: b.lat / b.w, lng: b.lng / b.w, w: b.w }));
    }
  }
}

/** A key for a selection: the same provinces of the same country on the same map. */
export const selectionKey = (slug: string, cc: string, selected: Iterable<number>): string => `${slug}:${cc}:${[...selected].sort((a, b) => a - b).join(',')}`;

/** Compass point of `to` as seen from `from`: 'N', 'NE', ... */
export function compassPoint(from: HedgePin, to: HedgePin): string {
  let dLng = to.lng - from.lng;
  if (dLng > 180) dLng -= 360; else if (dLng < -180) dLng += 360;
  const east = dLng * Math.cos(((from.lat + to.lat) / 2) * RAD), north = to.lat - from.lat;
  return COMPASS8[Math.round(((Math.atan2(east, north) / RAD + 360) % 360) / 45) % 8];
}

/**
 * A team's pins in the order the build writes them: the western pin first (the northern one when
 * they split north-south), each named by its side of the other ('W' and 'E'); 'A' and 'B' when both
 * are on the same spot.
 */
export function orderTeam(pins: [HedgePin, HedgePin], firstShare: number): { pins: [HedgePin, HedgePin]; share: number; dirs: [string, string]; together: boolean } {
  let [a, b] = pins;
  let share = firstShare;
  let dLng = b.lng - a.lng;
  if (dLng > 180) dLng -= 360; else if (dLng < -180) dLng += 360;
  const dx = dLng * Math.cos(((a.lat + b.lat) / 2) * RAD), dy = b.lat - a.lat;
  if (Math.hypot(dx, dy) < 1e-3) return { pins: [a, b], share, dirs: ['A', 'B'], together: true };
  if (Math.abs(dx) >= Math.abs(dy) ? dx < 0 : dy > 0) { [a, b] = [b, a]; share = 1 - share; }
  return { pins: [a, b], share, dirs: [compassPoint(b, a), compassPoint(a, b)], together: false };
}

/**
 * The places to remember a computed pin by, from the map's city names: the place nearest the pin
 * (within 60 km), and the three nearest cities a web map labels one zoom level in from the view of
 * the area the pin covers (no further than 600 km).
 */
export function nearbyCities(pin: HedgePin, covered: HedgePin[], places: readonly MapLabel[] | null, max = 3): PinPlaces {
  if (!places || places.length === 0) return { town: null, cities: [] };
  let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
  for (const p of covered.length ? covered : [pin]) {
    minLat = Math.min(minLat, p.lat); maxLat = Math.max(maxLat, p.lat);
    minLng = Math.min(minLng, p.lng); maxLng = Math.max(maxLng, p.lng);
  }
  // Zoom at which a ~600 px wide map shows the area (the world is 256 * 2^z px wide), as in the build.
  const width = Math.max((maxLng - minLng) / 360, (maxLat - minLat) / 180 / 0.75, 1e-4);
  const zoom = Math.min(10, Math.max(5, Math.floor(Math.log2(600 / (256 * width))) + 1));
  const ranked = places
    .map((p) => ({ p, km: distanceKm(pin, p) }))
    .filter((x) => x.km <= 600)
    .sort((a, b) => a.km - b.km);
  const place = ({ p, km }: { p: MapLabel; km: number }): PinPlace => ({
    name: p.name, cc: p.cc ?? '', lat: p.lat, lng: p.lng, km: Math.round(km), dir: km < 2 ? '' : compassPoint(p, pin),
  });
  const town = ranked.length && ranked[0].km <= 60 ? ranked[0] : null;
  const seen = new Set<string>(town ? [town.p.name] : []);
  const cities = ranked
    .filter((x) => x !== town && (x.p.zoom ?? 0) <= zoom && !(town && distanceKm(x.p, town.p) <= 10))
    .filter((x) => !seen.has(x.p.name) && !!seen.add(x.p.name))
    .slice(0, max);
  return { town: town ? place(town) : null, cities: cities.map(place) };
}

/** Where a pin is: its region (or the nearest one), and the places around it. */
export type Describe = (pin: HedgePin, covered: HedgePin[]) => { region: string; near: boolean; places: PinPlaces };

/** Describes pins in country `cc` from the map's regions and city names. */
export function describer(geo: Geo, cc: string, places: readonly MapLabel[] | null): Describe {
  return (pin, covered) => {
    const idx = geo.locate(pin.lat, pin.lng, cc);
    const inside = idx >= 0 && geo.regionAt(mercatorX(pin.lng), mercatorY(pin.lat)) === idx;
    return { region: idx >= 0 ? geo.regions[idx].name : '', near: !inside, places: nearbyCities(pin, covered, places) };
  };
}

/** The centres of a set's cells (what a pin covers, for naming it). */
export const setPoints = (hedges: Pick<Hedges, 'gridCols' | 'cellDeg'>, set: CellSet): HedgePin[] => set.cells.map((c) => cellCentre(hedges, c));

/** Weighted quantiles of the distance from each cell to its nearest pin: median, 90th percentile, farthest. */
export function missOver(hedges: Pick<Hedges, 'gridCols' | 'cellDeg'>, set: CellSet, pins: HedgePin[]): [number, number, number] {
  if (set.cells.length === 0 || pins.length === 0) return [0, 0, 0];
  const d = set.cells.map((c, i) => {
    const at = cellCentre(hedges, c);
    return { km: Math.min(...pins.map((p) => distanceKm(at, p))), w: set.weights[i] };
  }).sort((a, b) => a.km - b.km);
  const total = d.reduce((s, x) => s + x.w, 0);
  const q = (p: number) => {
    let acc = 0;
    for (const x of d) { acc += x.w; if (acc >= p * total - 1e-12) return x.km; }
    return d[d.length - 1].km;
  };
  return [q(0.5), q(0.9), d[d.length - 1].km];
}

/** Each pin's share of the set's locations (those closer to it than to the other). */
function pinShares(hedges: Pick<Hedges, 'gridCols' | 'cellDeg'>, set: CellSet, a: HedgePin, b: HedgePin): number {
  let first = 0, total = 0;
  set.cells.forEach((c, i) => {
    const at = cellCentre(hedges, c);
    total += set.weights[i];
    if (distanceKm(at, a) <= distanceKm(at, b)) first += set.weights[i];
  });
  return total > 0 ? first / total : 0.5;
}

/** A solo pin with what to remember it by. */
export function soloPins(hedges: Pick<Hedges, 'gridCols' | 'cellDeg'>, set: CellSet, pin: HedgePin, expected: number, describe: Describe): CountryHedge['solo'] {
  const where = describe(pin, setPoints(hedges, set));
  return { pin, expected, miss: missOver(hedges, set, [pin]), region: where.region, near: where.near, places: where.places };
}

/**
 * Two pins as a team: ordered and named by side, each described by the locations it covers.
 * `name` prefixes the pins' ids ('Pin' gives 'Pin W' and 'Pin E').
 */
export function teamPins(
  hedges: Pick<Hedges, 'gridCols' | 'cellDeg'>, set: CellSet, pins: [HedgePin, HedgePin], expected: number, name: string, describe: Describe,
  known?: { share: number; dirs: [string, string] },
): CountryHedge['team'] {
  const ordered = orderTeam(pins, known?.share ?? pinShares(hedges, set, pins[0], pins[1]));
  const dirs = known?.dirs ?? ordered.dirs;
  const [a, b] = known ? pins : ordered.pins;
  const share = known ? known.share : ordered.share;
  const together = dirs[0] === 'A';
  const points = setPoints(hedges, set);
  const coveredBy = (pin: HedgePin, other: HedgePin) => points.filter((p) => distanceKm(p, pin) <= distanceKm(p, other));
  const teamPin = (pin: HedgePin, other: HedgePin, i: 0 | 1): TeamPin => {
    const where = describe(pin, coveredBy(pin, other));
    return { pin, dir: dirs[i], id: `${name} ${dirs[i]}`, region: where.region, near: where.near, share: i === 0 ? share : 1 - share, places: where.places };
  };
  return { pins: [teamPin(a, b, 0), teamPin(b, a, 1)], expected, miss: missOver(hedges, set, [a, b]), together };
}

/**
 * Optimiser results as pins, scored over the set's cells (the optimiser works on merged blocks of
 * them). With `country`, its own pins are kept when they score better there, as they can by a point
 * or two on a set that is nearly the whole country: the best pins are never worse than the country's.
 */
export function fromSolo(hedges: Hedges, set: CellSet, r: HedgeResult, describe: Describe, country?: CountryHedge): CountryHedge['solo'] {
  let pin = r.pins[0], expected = expectedFor(hedges, set, [pin]);
  const theirs = country ? expectedFor(hedges, set, [country.solo.pin]) : -Infinity;
  if (country && theirs > expected) { pin = country.solo.pin; expected = theirs; }
  return soloPins(hedges, set, pin, expected, describe);
}
export function fromTeam(hedges: Hedges, set: CellSet, r: HedgeResult, name: string, describe: Describe, country?: CountryHedge): CountryHedge['team'] {
  let pins: [HedgePin, HedgePin] = [r.pins[0], r.pins[1] ?? r.pins[0]];
  let expected = expectedFor(hedges, set, pins);
  if (country) {
    const theirs: [HedgePin, HedgePin] = [country.team.pins[0].pin, country.team.pins[1].pin];
    const e = expectedFor(hedges, set, theirs);
    if (e > expected) { pins = theirs; expected = e; }
  }
  return teamPins(hedges, set, pins, expected, name, describe);
}

/**
 * The country as it looks once you know the province: the province's cells and its own best pins
 * in place of the country's, so anything that scores a country hedge can score it. Null when the
 * province holds none of the country's cells.
 */
export function provinceTarget(country: CountryHedge, hedges: Hedges, cp: CountryProvinces, province: Province, name: string, describe: Describe): CountryHedge | null {
  const set = selectionCells(country, cp, new Set([province.k]));
  if (!set) return null;
  return {
    ...country,
    cells: set.cells,
    weights: set.weights,
    share: country.share !== null ? country.share * province.share : null,
    solo: soloPins(hedges, set, province.solo.pin, province.solo.expected, describe),
    team: teamPins(hedges, set, province.team.pins, province.team.expected, name, describe, { share: province.team.share, dirs: province.team.dirs }),
  };
}

/** A province drawn by its share of the country's locations. */
export function drawProvince(cp: CountryProvinces, random: () => number = Math.random): Province | null {
  const pool = cp.provinces.filter((p) => p.share > 0);
  if (pool.length === 0) return null;
  let u = random() * pool.reduce((s, p) => s + p.share, 0);
  for (const p of pool) {
    u -= p.share;
    if (u < 0) return p;
  }
  return pool[pool.length - 1];
}

/** Whether a clue names a place, as a whole word ("Kansas: white reflectors ..." names Kansas). */
export function mentions(text: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}])${escaped}($|[^\\p{L}])`, 'iu').test(text);
}

/** The provinces a list of Natural Earth region ids covers (a region guide note's, say). */
export const provincesOf = (cp: CountryProvinces, ids: readonly string[]): number[] => {
  const want = new Set(ids);
  return cp.provinces.filter((p) => want.has(p.id)).map((p) => p.k);
};
