/**
 * Place names for the duel hedge pins: the town at or next to each pin, and the major cities
 * around it, from two public datasets:
 *
 *   - GeoNames places with at least 1,000 people (CC BY 4.0), as packaged by the all-the-cities
 *     npm package (cities.pbf, protocol buffers); https://www.geonames.org/
 *   - Natural Earth 1:10m populated places (public domain), whose min_zoom is the web-map zoom
 *     level from which a city is labelled; https://www.naturalearthdata.com/
 */
import zlib from 'node:zlib';

const RAD = Math.PI / 180;
const EARTH_RADIUS_KM = 6371.0088;
const COMPASS8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

export interface Place {
  name: string;
  /** ISO 3166-1 alpha-2, or '' when the source has none. */
  cc: string;
  lat: number;
  lng: number;
  pop: number;
  /** Natural Earth: the web-map zoom level from which the place is labelled. */
  minZoom: number;
}

export function distanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const h = Math.sin(((lat2 - lat1) * RAD) / 2) ** 2
    + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(((lng2 - lng1) * RAD) / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Compass point of `to` as seen from `from`: "NE". */
export function compassFrom(from: { lat: number; lng: number }, to: { lat: number; lng: number }): string {
  let dLng = to.lng - from.lng;
  if (dLng > 180) dLng -= 360; else if (dLng < -180) dLng += 360;
  const east = dLng * Math.cos(((from.lat + to.lat) / 2) * RAD), north = to.lat - from.lat;
  return COMPASS8[Math.round(((Math.atan2(east, north) / RAD + 360) % 360) / 45) % 8];
}

/** One file out of an npm package tarball (.tgz). */
export function fileFromTgz(tgz: Uint8Array, wanted: string): Buffer {
  const tar = zlib.gunzipSync(tgz);
  for (let off = 0; off + 512 <= tar.length;) {
    const field = (start: number, len: number) => tar.toString('utf8', off + start, off + start + len).replace(/\0[\s\S]*$/, '');
    const name = field(0, 100);
    if (!name) break;
    const size = parseInt(field(124, 12).trim(), 8) || 0;
    const prefix = field(345, 155);
    if ((prefix ? `${prefix}/${name}` : name) === wanted) return tar.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error(`${wanted} is not in the archive`);
}

/**
 * Decodes all-the-cities' cities.pbf: a run of length-prefixed messages with 1 id, 2 name,
 * 3 country, 7 feature code, 8 admin code, 9 population, and 10/11 longitude/latitude in
 * 1e-5 degrees, delta-encoded from one record to the next.
 */
export function readTowns(buf: Uint8Array): Place[] {
  const text = new TextDecoder();
  let pos = 0;
  const varint = (): number => {
    let result = 0, mul = 1, b: number;
    do { b = buf[pos++]; result += (b & 0x7f) * mul; mul *= 128; } while (b & 0x80);
    return result;
  };
  const svarint = (): number => { const n = varint(); return n % 2 === 1 ? -(n + 1) / 2 : n / 2; };
  const out: Place[] = [];
  let lastLng = 0, lastLat = 0;
  while (pos < buf.length) {
    const end = varint() + pos;
    const p: Place = { name: '', cc: '', lat: 0, lng: 0, pop: 0, minZoom: Infinity };
    while (pos < end) {
      const key = varint();
      const tag = Math.floor(key / 8), type = key % 8;
      if (type === 2) {
        const len = varint();
        const s = text.decode(buf.subarray(pos, pos + len));
        pos += len;
        if (tag === 2) p.name = s; else if (tag === 3) p.cc = s;
      } else if (type === 0) {
        if (tag === 10) p.lng = (lastLng += svarint()) / 1e5;
        else if (tag === 11) p.lat = (lastLat += svarint()) / 1e5;
        else if (tag === 9) p.pop = varint();
        else varint();
      } else {
        throw new Error(`Unexpected protobuf wire type ${type} at byte ${pos}`);
      }
    }
    if (p.name) out.push(p);
  }
  return out;
}

/** Natural Earth populated places (the "simple" GeoJSON). */
export function readCities(geojson: { features: { properties: Record<string, unknown> }[] }): Place[] {
  return geojson.features.map(({ properties: p }) => ({
    name: String(p.name).replace(/\s+/g, ' ').trim(),
    cc: typeof p.iso_a2 === 'string' && /^[A-Z]{2}$/.test(p.iso_a2) ? p.iso_a2 : '',
    lat: Number(p.latitude),
    lng: Number(p.longitude),
    pop: Number(p.pop_max) || 0,
    minZoom: Number(p.min_zoom),
  })).filter((p) => p.name && Number.isFinite(p.lat) && Number.isFinite(p.lng) && Number.isFinite(p.minZoom));
}

/** Places bucketed by 1 degree squares, for searches around a point. */
export class PlaceIndex {
  private readonly buckets = new Map<number, Place[]>();

  constructor(readonly places: Place[]) {
    for (const p of places) {
      const key = this.key(Math.floor(p.lat), Math.floor(p.lng));
      let list = this.buckets.get(key);
      if (!list) this.buckets.set(key, list = []);
      list.push(p);
    }
  }

  private key(row: number, col: number): number {
    return (row + 90) * 360 + (((col % 360) + 540) % 360);
  }

  /** Places within `km` of the point, with their distances. */
  within(lat: number, lng: number, km: number, keep: (p: Place) => boolean = () => true): { p: Place; d: number }[] {
    const dLat = km / 111.2;
    const dLng = Math.min(180, km / (111.2 * Math.max(0.02, Math.cos(Math.min(89, Math.abs(lat) + dLat) * RAD))));
    const out: { p: Place; d: number }[] = [];
    const row0 = Math.max(-90, Math.floor(lat - dLat)), row1 = Math.min(89, Math.floor(lat + dLat));
    const cols = dLng >= 180 ? 360 : Math.floor(lng + dLng) - Math.floor(lng - dLng) + 1;
    for (let row = row0; row <= row1; row++) {
      for (let i = 0; i < cols; i++) {
        const list = this.buckets.get(this.key(row, Math.floor(lng - dLng) + i));
        if (!list) continue;
        for (const p of list) {
          if (!keep(p)) continue;
          const d = distanceKm(lat, lng, p.lat, p.lng);
          if (d <= km) out.push({ p, d });
        }
      }
    }
    return out.sort((a, b) => a.d - b.d);
  }

  /** The `k` nearest places (searching out to `maxKm`). */
  nearest(lat: number, lng: number, k: number, maxKm: number, keep?: (p: Place) => boolean): { p: Place; d: number }[] {
    for (let km = 100; ; km *= 2) {
      const found = this.within(lat, lng, Math.min(km, maxKm), keep);
      if (found.length >= k || km >= maxKm) return found.slice(0, k);
    }
  }
}

/** [name, country, lat, lng, km from the place to the pin, compass point of the pin from the place] */
export type PlaceRef = [string, string, number, number, number, string];

const ref = (p: Place, d: number, pin: { lat: number; lng: number }): PlaceRef => [
  p.name, p.cc, Math.round(p.lat * 1000) / 1000, Math.round(p.lng * 1000) / 1000, Math.round(d), d < 2 ? '' : compassFrom(p, pin),
];

/**
 * The town to name a pin by: among towns within 30 km, the one that best balances size against
 * distance (population / (1 + (d / 5 km)^2)), so a sizeable town 15 km away beats a hamlet next
 * door; failing that, the nearest town within 300 km. Towns in the pin's own country (`cc`) come
 * first, so a pin near a border is named after a town on its side.
 */
export function townFor(towns: PlaceIndex, pin: { lat: number; lng: number }, cc = ''): PlaceRef | null {
  const close = towns.within(pin.lat, pin.lng, 30);
  const home = close.filter((c) => c.p.cc === cc);
  const pool = home.length ? home : close;
  if (pool.length) {
    let best = pool[0], bestScore = -1;
    for (const c of pool) {
      const score = Math.max(1, c.p.pop) / (1 + (c.d / 5) ** 2);
      if (score > bestScore) { bestScore = score; best = c; }
    }
    return ref(best.p, best.d, pin);
  }
  const [nearest] = (cc ? towns.nearest(pin.lat, pin.lng, 1, 300, (p) => p.cc === cc) : [])
    .concat(towns.nearest(pin.lat, pin.lng, 1, 300));
  return nearest ? ref(nearest.p, nearest.d, pin) : null;
}

/**
 * Whether a web map labels a place at zoom level `zoom`. Natural Earth's min_zoom has fractions
 * (5.1, 5.6, 5.7, ...) that rank places within a level; a place counts from the nearest whole level.
 */
export const labelledAt = (minZoom: number, zoom: number): boolean => Math.round(minZoom) <= zoom;

/**
 * The major cities around a pin: those labelled on a web map by zoom level `zoom`, nearest first,
 * up to three within 600 km (the nearest is always kept, however far). A city next to the pin's
 * town (within 10 km) is left out, as the town already names that spot, and so is a city with the
 * town's name or the name of a city already listed (Natural Earth has both Kansas Citys).
 */
export function citiesFor(cities: PlaceIndex, pin: { lat: number; lng: number }, zoom: number, town: PlaceRef | null): PlaceRef[] {
  const seen = new Set<string>(town ? [town[0]] : []);
  const found = cities.nearest(pin.lat, pin.lng, 6, 4000, (p) => labelledAt(p.minZoom, zoom))
    .filter((c) => !town || distanceKm(c.p.lat, c.p.lng, town[2], town[3]) > 10)
    .filter((c) => !seen.has(c.p.name) && !!seen.add(c.p.name));
  return found.filter((c, i) => i === 0 || c.d <= 600).slice(0, 3).map((c) => ref(c.p, c.d, pin));
}

/** Web Mercator y for a latitude, as a share of the world's width. */
const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, Math.min(85, lat)) * RAD) / 2)) / (2 * Math.PI);

/**
 * The zoom level at which GeoGuessr's guess map shows the given spread of locations (the middle
 * 95% of their weight, around `centre`) when it fills a large guess map of 1000 x 700 pixels:
 * whole web-map zoom levels, a 256-pixel world at zoom 0.
 */
export function fitZoom(points: { lat: number; lng: number; w: number }[], centre: { lat: number; lng: number }): number {
  if (!points.length) return 10;
  const quantiles = (values: { v: number; w: number }[]) => {
    values.sort((a, b) => a.v - b.v);
    const total = values.reduce((s, x) => s + x.w, 0);
    let acc = 0, lo = values[0].v, hi = values[values.length - 1].v;
    let gotLo = false;
    for (const x of values) {
      acc += x.w;
      if (!gotLo && acc >= 0.025 * total) { lo = x.v; gotLo = true; }
      if (acc >= 0.975 * total) { hi = x.v; break; }
    }
    return hi - lo;
  };
  const dLng = quantiles(points.map((p) => {
    let d = p.lng - centre.lng;
    if (d > 180) d -= 360; else if (d < -180) d += 360;
    return { v: d, w: p.w };
  }));
  const dY = quantiles(points.map((p) => ({ v: mercY(p.lat), w: p.w })));
  const zx = Math.log2(1000 / (256 * Math.max(1e-4, dLng / 360)));
  const zy = Math.log2(700 / (256 * Math.max(1e-4, dY)));
  return Math.floor(Math.min(zx, zy));
}
