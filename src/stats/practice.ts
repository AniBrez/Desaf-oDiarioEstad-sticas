/**
 * The hedge practice game: score a player's pins against where a country's locations fall on a
 * map, draw rounds, and pair the player's pins with the best ones.
 */
import { cellCentre, type HedgePin, type Hedges } from '../geo/hedges';
import { roundScore } from './hedge';

const RAD = Math.PI / 180;
const EARTH_RADIUS_KM = 6371.0088;

export function distanceKm(a: HedgePin, b: HedgePin): number {
  const h = Math.sin(((b.lat - a.lat) * RAD) / 2) ** 2
    + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(((b.lng - a.lng) * RAD) / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** A round's score when the best of the guesses counts (a team keeps its better guess). */
export function bestOf(location: HedgePin, pins: HedgePin[], scaleKm: number): number {
  let d = Infinity;
  for (const p of pins) d = Math.min(d, distanceKm(location, p));
  return roundScore(d, scaleKm);
}

/** Where a country's locations can be (or part of it): grid cells and each one's share, summing to 1. */
export interface CellSet {
  cells: number[];
  weights: Float64Array;
}

const centres = new WeakMap<CellSet, HedgePin[]>();
function centresOf(hedges: Hedges, country: CellSet): HedgePin[] {
  let list = centres.get(country);
  if (!list) centres.set(country, list = country.cells.map((cell) => cellCentre(hedges, cell)));
  return list;
}

/** Expected round score of the pins (the best one counting) over where the country's locations fall. */
export function expectedFor(hedges: Hedges, country: CellSet, pins: HedgePin[]): number {
  const list = centresOf(hedges, country);
  let total = 0;
  for (let i = 0; i < list.length; i++) total += country.weights[i] * bestOf(list[i], pins, hedges.scoreScaleKm);
  return total;
}

/** The score each of the country's cells would give from the pins, for shading the map. */
export function cellScores(hedges: Hedges, country: CellSet, pins: HedgePin[]): number[] {
  return centresOf(hedges, country).map((c) => bestOf(c, pins, hedges.scoreScaleKm));
}

/** A random location of the country: a cell drawn by its weight, then a spot inside the cell. */
export function drawLocation(hedges: Hedges, country: CellSet, random: () => number = Math.random): HedgePin {
  let u = random();
  let i = 0;
  for (; i < country.weights.length - 1; i++) {
    u -= country.weights[i];
    if (u < 0) break;
  }
  const c = cellCentre(hedges, country.cells[i]);
  return { lat: c.lat + (random() - 0.5) * hedges.cellDeg, lng: c.lng + (random() - 0.5) * hedges.cellDeg };
}

/**
 * The next round's country: drawn by weight (how often it comes up on the map, or evenly), and
 * never the same country twice in a row when there is a choice.
 */
export function drawCountry(options: { cc: string; weight: number }[], previous: string | null, random: () => number = Math.random): string {
  const pool = options.length > 1 && previous ? options.filter((o) => o.cc !== previous) : options;
  const total = pool.reduce((s, o) => s + o.weight, 0);
  let u = random() * total;
  for (const o of pool) {
    u -= o.weight;
    if (u < 0) return o.cc;
  }
  return pool[pool.length - 1].cc;
}

/** For each of the player's pins, the index of the best pin it stands in for (the pairing with the least total distance). */
export function pairPins(player: HedgePin[], best: HedgePin[]): number[] {
  if (player.length === 1) {
    return [best.length === 1 || distanceKm(player[0], best[0]) <= distanceKm(player[0], best[1]) ? 0 : 1];
  }
  const straight = distanceKm(player[0], best[0]) + distanceKm(player[1], best[1]);
  const crossed = distanceKm(player[0], best[1]) + distanceKm(player[1], best[0]);
  return straight <= crossed ? [0, 1] : [1, 0];
}
