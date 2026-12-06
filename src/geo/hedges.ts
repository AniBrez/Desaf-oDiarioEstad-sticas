/**
 * Precomputed duel hedges, one file per map (written by scripts/build-geodata.ts):
 * public/data/hedge-maps.json lists the maps, public/data/hedges*.json holds each map's pins.
 */
import { fmtPct } from '../util/format';

export interface HedgePin {
  lat: number;
  lng: number;
}

export interface HedgeMapInfo {
  slug: string;
  name: string;
  file: string;
  creator: string | null;
  url: string | null;
  /** Locations on the map (for World: Street View locations in the coverage source). */
  locations: number;
  scoreScaleKm: number;
  countries: number;
}

export interface TeamPin {
  pin: HedgePin;
  /** The pin's side of the other one: 'W', 'E', 'N', 'S', 'NW', ... */
  dir: string;
  /** The pin's own name: country code and side, such as 'US-W'. */
  id: string;
  /** The region the pin is in, or the nearest one when it is offshore or over a border. */
  region: string;
  near: boolean;
  /** Share of the country's locations closer to this pin than to the other. */
  share: number;
}

export interface CountryHedge {
  cc: string;
  /** Locations behind the estimate: the map's count in the country, or Street View locations for World. */
  locations: number;
  /** Share of the map's rounds in this country (maps with a published distribution only). */
  share: number | null;
  /** The coverage source has no data here, so the map's locations were spread evenly over the land. */
  spreadOverLand: boolean;
  solo: { pin: HedgePin; expected: number; miss: [number, number, number]; region: string; near: boolean };
  /**
   * The western (or northern) pin first. `together`: all of the country's locations are in one spot,
   * so both pins are on it (they are named A and B).
   */
  team: { pins: [TeamPin, TeamPin]; expected: number; miss: [number, number, number]; together: boolean };
  /** 0.25 degree grid cells with locations. */
  cells: number[];
  /** Each cell's share of the country's locations (sums to 1). */
  weights: Float64Array;
}

export interface Hedges {
  map: HedgeMapInfo;
  scoreScaleKm: number;
  gridCols: number;
  cellDeg: number;
  /** For maps with a published distribution: how much of it matched to subdivisions, and the fitted spread. */
  matchedShare: number | null;
  alpha: number | null;
  countries: Map<string, CountryHedge>;
}

interface HedgeFile {
  meta: { scoreScaleKm: number; gridCols: number; cellDeg: number; matchedShare?: number; alpha?: number };
  countries: Record<string, {
    n: number;
    sh?: number;
    area?: number;
    one: { p: [number, number]; e: number; m: [number, number, number]; r?: string; near?: number };
    two: {
      p: [[number, number], [number, number]]; e: number; s: number; m: [number, number, number];
      d?: [string, string]; r?: [string, string]; near?: [number, number];
    };
    cells: number[];
    w?: number[];
  }>;
}

export function parseHedges(file: HedgeFile, map: HedgeMapInfo): Hedges {
  const countries = new Map<string, CountryHedge>();
  for (const [cc, c] of Object.entries(file.countries)) {
    let acc = 0;
    const cells = c.cells.map((d) => (acc += d));
    const weights = new Float64Array(cells.length);
    let total = 0;
    for (let i = 0; i < cells.length; i++) total += weights[i] = c.w ? Math.exp(-c.w[i] / 20) : 1;
    for (let i = 0; i < cells.length; i++) weights[i] /= total;
    const dirs = c.two.d ?? ['A', 'B'];
    const teamPin = (i: 0 | 1): TeamPin => ({
      pin: { lat: c.two.p[i][0], lng: c.two.p[i][1] },
      dir: dirs[i],
      id: `${cc}-${dirs[i]}`,
      region: c.two.r?.[i] ?? '',
      near: !!c.two.near?.[i],
      share: i === 0 ? c.two.s : 1 - c.two.s,
    });
    countries.set(cc, {
      cc,
      locations: c.n,
      share: c.sh ?? null,
      spreadOverLand: !!c.area,
      solo: { pin: { lat: c.one.p[0], lng: c.one.p[1] }, expected: c.one.e, miss: c.one.m, region: c.one.r ?? '', near: !!c.one.near },
      team: {
        pins: [teamPin(0), teamPin(1)],
        expected: c.two.e,
        miss: c.two.m,
        together: dirs[0] === 'A' || (c.two.p[0][0] === c.two.p[1][0] && c.two.p[0][1] === c.two.p[1][1]),
      },
      cells,
      weights,
    });
  }
  return {
    map,
    scoreScaleKm: file.meta.scoreScaleKm,
    gridCols: file.meta.gridCols,
    cellDeg: file.meta.cellDeg,
    matchedShare: file.meta.matchedShare ?? null,
    alpha: file.meta.alpha ?? null,
    countries,
  };
}

const getJson = (file: string, what: string) => fetch(`${import.meta.env.BASE_URL}data/${file}`)
  .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`Could not load ${what} (${res.status})`))));

let mapsPending: Promise<HedgeMapInfo[]> | null = null;

/** The maps with hedges, the default (the current competitive map) first. */
export function loadHedgeMaps(): Promise<HedgeMapInfo[]> {
  if (!mapsPending) {
    mapsPending = getJson('hedge-maps.json', 'the list of duel maps').then((index: { maps: HedgeMapInfo[] }) => index.maps);
    mapsPending.catch(() => { mapsPending = null; });
  }
  return mapsPending;
}

const pending = new Map<string, Promise<Hedges>>();

export function loadHedges(map: HedgeMapInfo): Promise<Hedges> {
  let p = pending.get(map.slug);
  if (!p) {
    p = getJson(map.file, `the duel hedges for ${map.name}`).then((file: HedgeFile) => parseHedges(file, map));
    pending.set(map.slug, p);
    p.catch(() => { pending.delete(map.slug); });
  }
  return p;
}

/** The centre of a grid cell. */
export function cellCentre(hedges: Pick<Hedges, 'gridCols' | 'cellDeg'>, cell: number): HedgePin {
  const row = Math.floor(cell / hedges.gridCols), col = cell % hedges.gridCols;
  return { lat: -90 + (row + 0.5) * hedges.cellDeg, lng: -180 + (col + 0.5) * hedges.cellDeg };
}

/** "38.46° N, 88.28° W" */
export function formatLatLng(p: HedgePin): string {
  const lat = `${Math.abs(p.lat).toFixed(2)}° ${p.lat >= 0 ? 'N' : 'S'}`;
  const lng = `${Math.abs(p.lng).toFixed(2)}° ${p.lng >= 0 ? 'E' : 'W'}`;
  return `${lat}, ${lng}`;
}

/** "38.4585, -88.2831": pastes straight into Google Maps' search box. */
export const decimalLatLng = (p: HedgePin): string => `${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}`;

export const mapsLink = (p: HedgePin): string => `https://www.google.com/maps/search/?api=1&query=${p.lat.toFixed(5)},${p.lng.toFixed(5)}`;

const SIDE_NAMES: Record<string, string> = {
  N: 'north', NE: 'north-east', E: 'east', SE: 'south-east', S: 'south', SW: 'south-west', W: 'west', NW: 'north-west', A: 'first', B: 'second',
};
/** 'W' -> 'west' */
export const sideName = (dir: string): string => SIDE_NAMES[dir] ?? dir;

/** What a team pin covers: "Covers 40% of locations, to the west", or the same spot as its partner. */
export function coverNote(team: CountryHedge['team'], i: 0 | 1): string {
  const p = team.pins[i];
  return team.together
    ? `Same spot as ${team.pins[1 - i].id}: all of the country's locations are in one place`
    : `Covers ${fmtPct(p.share)} of locations, to the ${sideName(p.dir)}`;
}

/** "Utah" or "near Jawa Tengah" */
export const regionLabel = (region: string, near: boolean): string => (region ? `${near ? 'near ' : ''}${region}` : '');
