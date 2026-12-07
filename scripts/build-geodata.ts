/**
 * Builds the static geodata the app ships with:
 *
 *   public/data/regions.topo.json   admin-1 regions of the world (simplified TopoJSON)
 *   public/data/coverage.json       Street View coverage statistics per country and region
 *   public/data/coverage-grid.bin   0.25 degree bitmap of where Street View exists
 *   public/data/hedges.json         best hedge pins per country for solo and team duels (World)
 *   public/data/hedges-<map>.json   the same for each map in data/maps (see scripts/fetch-map.ts)
 *   public/data/hedge-maps.json     the list of maps with hedges, in data/maps' order, World last
 *   public/data/places.json         city names for map labels, with the zoom level each appears at
 *   public/data/region-guide.json   the region guide (data/region-guide/*.json) with each group's regions
 *   public/data/provinces*.json     per map: each country's provinces (first-level regions) with their
 *                                   share of its locations and own best pins, and how its grid cells
 *                                   split between them, so the app can hedge any set of provinces
 *
 * Sources (both public):
 *   - Natural Earth 1:10m admin-1 states/provinces (public domain)
 *       https://github.com/nvkelso/natural-earth-vector
 *   - "coverage date maps" by emily: Street View locations for every country and
 *     dependency on Google Maps, refreshed roughly monthly
 *       https://geo.emily.bz/coverage-dates
 *   - Place names for the pins: Natural Earth 1:10m populated places (public domain) and GeoNames
 *     places with 1,000+ people (CC BY 4.0) from the all-the-cities npm package; see places.ts
 *
 * Only aggregates derived from the coverage points are written to the repository;
 * the raw points are never redistributed.
 *
 * Usage (from the repository root):
 *   npm run build:geodata -- [--download] [--cache <dir>] [--out <dir>]
 *
 * With --download the inputs are fetched into the cache directory first (about
 * 700 MB, one file at a time). Without it the script expects them to be there:
 *   <cache>/ne/ne_10m_admin_1_states_provinces.geojson
 *   <cache>/coverage/<territory>.json
 *   <cache>/places/ne_10m_populated_places_simple.geojson and <cache>/places/cities.pbf
 *   (or --ne, --coverage and --places <dir>)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { topology } from 'topojson-server';
import { presimplify, simplify } from 'topojson-simplify';
import { feature } from 'topojson-client';
import { bestSoloHedge, bestTeamHedge, expectedScore, type HedgeResult, type Pin, type WeightedPoint } from '../src/stats/hedge';
import { citiesFor, fileFromTgz, fitZoom, labelledAt, PlaceIndex, readCities, readTowns, townFor, type PlaceRef } from './places';
import { loadGuide, resolveGroups, type GuideCountry } from './region-guide';
import { subdivisionCodesFor } from './subdivisions';

const ROOT = process.cwd();
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const CACHE = path.resolve(opt('--cache', path.join(ROOT, '.cache', 'geodata')));
const OUT = path.resolve(opt('--out', path.join(ROOT, 'public', 'data')));
const NE_DIR = path.resolve(opt('--ne', path.join(CACHE, 'ne')));
const COVERAGE_DIR = path.resolve(opt('--coverage', path.join(CACHE, 'coverage')));
const MAPS_DIR = path.resolve(opt('--maps', path.join(ROOT, 'data', 'maps')));
const PLACES_DIR = path.resolve(opt('--places', path.join(CACHE, 'places')));
const GUIDE_DIR = path.resolve(opt('--guide', path.join(ROOT, 'data', 'region-guide')));

const NE_FILE = 'ne_10m_admin_1_states_provinces.geojson';
const NE_URL = `https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/${NE_FILE}`;
const COVERAGE_INDEX = 'https://geo.emily.bz/coverage-dates';
const CITIES_FILE = 'ne_10m_populated_places_simple.geojson';
const CITIES_URL = `https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/${CITIES_FILE}`;
const TOWNS_FILE = 'cities.pbf';
const TOWNS_URL = 'https://registry.npmjs.org/all-the-cities/-/all-the-cities-3.1.0.tgz';

/** Grid used to measure coverage. Coarser than the sparsest country's sampling (see README). */
const CELL_DEG = 0.25;
const GRID_COLS = Math.round(360 / CELL_DEG);
const GRID_ROWS = Math.round(180 / CELL_DEG);

const EARTH_RADIUS_KM = 6371.0088;
/** GeoGuessr "World" map: score = 5000 * exp(-10 * d / maxErrorDistance), maxErrorDistance = 14,916.862 km. */
const SCORE_SCALE_KM = 1491.6862;
const RAD = Math.PI / 180;

// ---------------------------------------------------------------------------------------------
// Download helpers
// ---------------------------------------------------------------------------------------------

const UA = 'Mozilla/5.0 (compatible; geodata-build)';

async function download(url, file) {
  const res = await fetch(url, { headers: { 'user-agent': UA } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.part', buf);
  fs.renameSync(file + '.part', file);
  return buf.length;
}

async function downloadInputs() {
  const neFile = path.join(NE_DIR, NE_FILE);
  if (!fs.existsSync(neFile)) {
    process.stdout.write(`Downloading ${NE_FILE} ... `);
    console.log(`${(await download(NE_URL, neFile) / 1e6).toFixed(1)} MB`);
  }
  const citiesFile = path.join(PLACES_DIR, CITIES_FILE);
  if (!fs.existsSync(citiesFile)) {
    process.stdout.write(`Downloading ${CITIES_FILE} ... `);
    console.log(`${(await download(CITIES_URL, citiesFile) / 1e6).toFixed(1)} MB`);
  }
  const townsFile = path.join(PLACES_DIR, TOWNS_FILE);
  if (!fs.existsSync(townsFile)) {
    process.stdout.write(`Downloading GeoNames towns (all-the-cities) ... `);
    const res = await fetch(TOWNS_URL, { headers: { 'user-agent': UA } });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${TOWNS_URL}`);
    const pbf = fileFromTgz(new Uint8Array(await res.arrayBuffer()), `package/${TOWNS_FILE}`);
    fs.mkdirSync(PLACES_DIR, { recursive: true });
    fs.writeFileSync(townsFile, pbf);
    console.log(`${(pbf.length / 1e6).toFixed(1)} MB`);
  }
  const res = await fetch(COVERAGE_INDEX, { headers: { 'user-agent': UA } });
  if (!res.ok) throw new Error(`${res.status} for ${COVERAGE_INDEX}`);
  const html = await res.text();
  const files = [...new Set([...html.matchAll(/href="(coverage-dates\/[^"]+\.json)"/g)].map((m) => m[1]))].sort();
  if (files.length === 0) throw new Error('No coverage files found on the index page - has the site layout changed?');
  console.log(`Coverage index lists ${files.length} territories`);
  for (const rel of files) {
    const file = path.join(COVERAGE_DIR, path.basename(rel));
    if (fs.existsSync(file) && fs.statSync(file).size > 0) continue;
    process.stdout.write(`  ${path.basename(rel)} ... `);
    const bytes = await download(`https://geo.emily.bz/${rel}`, file);
    console.log(`${(bytes / 1e6).toFixed(1)} MB`);
    await new Promise((r) => setTimeout(r, 400)); // one request at a time, with a pause
  }
}

// ---------------------------------------------------------------------------------------------
// Natural Earth: properties
// ---------------------------------------------------------------------------------------------

const FRENCH_OVERSEAS = { 'FR-GF': 'GF', 'FR-MQ': 'MQ', 'FR-GP': 'GP', 'FR-RE': 'RE', 'FR-YT': 'YT' };

/** ISO 3166-1 alpha-2 code for a Natural Earth admin-1 feature, matching what GeoGuessr reports. */
function countryCode(p) {
  const sub = p.iso_3166_2 || '';
  if (FRENCH_OVERSEAS[sub]) return FRENCH_OVERSEAS[sub];
  if (sub === 'NO-21' || sub === 'NO-22') return 'SJ'; // Svalbard and Jan Mayen
  if (/^NL-BQ/.test(sub)) return 'BQ'; // Caribbean Netherlands
  const a2 = String(p.iso_a2 || '').toUpperCase();
  if (/^[A-Z]{2}$/.test(a2)) return a2;
  switch (p.adm0_a3) {
    case 'CYN': // Northern Cyprus
    case 'ESB': // Dhekelia
    case 'WSB': // Akrotiri
      return 'CY';
    case 'SOL':
      return 'SO';
    case 'KAS':
      return 'IN';
    case 'KAB':
      return 'KZ';
    case 'USG':
      return 'CU';
    case 'CSI':
      return 'AU';
    case 'CLP':
      return 'FR';
    case 'IOA':
      return /christmas/i.test(p.name || '') ? 'CX' : 'CC';
    default:
      return 'XX';
  }
}

/** Names for codes that Natural Earth files under their parent state. */
const NAME_OVERRIDES = {
  GF: 'French Guiana', MQ: 'Martinique', GP: 'Guadeloupe', RE: 'Réunion', YT: 'Mayotte',
  SJ: 'Svalbard and Jan Mayen', BQ: 'Caribbean Netherlands', CX: 'Christmas Island',
  CC: 'Cocos (Keeling) Islands', XX: 'Other', PS: 'Palestine', MK: 'North Macedonia', CZ: 'Czechia',
  RS: 'Serbia', TZ: 'Tanzania', US: 'United States', HK: 'Hong Kong', MO: 'Macau', BS: 'Bahamas',
};

function regionName(p) {
  return p.name_en || p.name || p.gn_name || p.woe_name || `${p.admin} (other)`;
}

/** English names for regions that Natural Earth's other fields would name in another language. */
const NAME_FIXES: Record<string, string> = {
  'UKR-321': 'Kyiv Oblast', 'UKR-4826': 'Kyiv City', 'RUS-2364': 'Moscow Oblast', 'RUS-2365': 'Moscow City',
  'RUS-2400': 'Altai Republic', 'RUS-2399': 'Altai Krai', 'BGR-2244': 'Sofia Province', 'BGR-2243': 'Sofia City',
  'HRV-1588': 'Zagreb County', 'HRV-1589': 'City of Zagreb', 'BLR-2345': 'Minsk Region', 'BLR-4825': 'Minsk City',
  'UZB-372': 'Tashkent Region', 'UZB-4828': 'Tashkent City', 'MOZ-1927': 'Maputo Province', 'MOZ-5854': 'Maputo City',
};

/**
 * Natural Earth's English names repeat within some countries: a city and the province around it
 * (Buenos Aires, Cork, Kyiv), Washington state and the District of Columbia, or Latvian
 * municipalities under their old district's name. A list of provinces to pick from needs them
 * apart, so a repeated name becomes Natural Earth's own name field when that tells them apart,
 * else the name with each region's type ("Cork (city)"), else with its ISO code, else numbered.
 * Returns how many regions were renamed.
 */
function distinctRegionNames(regions: { id: string; name: string; cc: string }[], props: Record<string, unknown>[]): number {
  const byName = new Map<string, number[]>();
  regions.forEach((r, i) => {
    const key = `${r.cc}\u0000${r.name}`;
    const list = byName.get(key);
    if (list) list.push(i); else byName.set(key, [i]);
  });
  let renamed = 0;
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    const base = regions[group[0]].name;
    const field = (k: string) => group.map((i) => String(props[i][k] ?? '').trim());
    const distinct = (xs: string[]) => xs.every(Boolean) && new Set(xs).size === xs.length;
    const own = field('name'), types = field('type_en').map((t) => t.toLowerCase()), isos = field('iso_3166_2');
    const labels = distinct(own) ? own
      : distinct(types) ? types.map((t) => `${base} (${t})`)
        : distinct(isos) ? isos.map((x) => `${base} (${x})`)
          : group.map((_, k) => `${base} (${k + 1})`);
    group.forEach((i, k) => { regions[i].name = NAME_FIXES[regions[i].id] ?? labels[k]; renamed++; });
  }
  return renamed;
}

// ---------------------------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------------------------

/** Polygons of a GeoJSON geometry as arrays of rings. */
function polygonsOf(geometry) {
  if (!geometry) return [];
  return geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.type === 'MultiPolygon' ? geometry.coordinates : [];
}

/** Area of a ring in km², via the (area-preserving) Lambert cylindrical projection. */
function ringAreaKm2(ring) {
  let sum = 0;
  for (let i = 0, n = ring.length - 1; i < n; i++) {
    const x1 = ring[i][0] * RAD, y1 = Math.sin(ring[i][1] * RAD);
    const x2 = ring[i + 1][0] * RAD, y2 = Math.sin(ring[i + 1][1] * RAD);
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2 * EARTH_RADIUS_KM * EARTH_RADIUS_KM;
}

function geometryAreaKm2(geometry) {
  let area = 0;
  for (const poly of polygonsOf(geometry)) {
    poly.forEach((ring, i) => { area += (i === 0 ? 1 : -1) * ringAreaKm2(ring); });
  }
  return Math.max(0, area);
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const dLat = (lat2 - lat1) * RAD, dLng = (lng2 - lng1) * RAD;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Point-in-polygon index for one feature. Edges are bucketed by latitude band so that a
 * ray cast only looks at the handful of edges near the query latitude.
 */
const BAND_DEG = 0.25;
class FeatureIndex {
  constructor(geometry) {
    this.minX = Infinity; this.minY = Infinity; this.maxX = -Infinity; this.maxY = -Infinity;
    const bands = new Map();
    for (const poly of polygonsOf(geometry)) {
      for (const ring of poly) {
        for (let i = 0, n = ring.length - 1; i < n; i++) {
          const x1 = ring[i][0], y1 = ring[i][1], x2 = ring[i + 1][0], y2 = ring[i + 1][1];
          if (x1 < this.minX) this.minX = x1; if (x1 > this.maxX) this.maxX = x1;
          if (y1 < this.minY) this.minY = y1; if (y1 > this.maxY) this.maxY = y1;
          const b0 = Math.floor(Math.min(y1, y2) / BAND_DEG), b1 = Math.floor(Math.max(y1, y2) / BAND_DEG);
          for (let b = b0; b <= b1; b++) {
            let arr = bands.get(b);
            if (!arr) bands.set(b, arr = []);
            arr.push(x1, y1, x2, y2);
          }
        }
      }
    }
    this.bands = new Map();
    for (const [b, arr] of bands) this.bands.set(b, Float64Array.from(arr));
  }

  contains(x, y) {
    if (x < this.minX || x > this.maxX || y < this.minY || y > this.maxY) return false;
    const edges = this.bands.get(Math.floor(y / BAND_DEG));
    if (!edges) return false;
    let inside = false;
    for (let i = 0; i < edges.length; i += 4) {
      const y1 = edges[i + 1], y2 = edges[i + 3];
      if ((y1 > y) !== (y2 > y)) {
        const x1 = edges[i], x2 = edges[i + 2];
        if (x < x1 + ((y - y1) * (x2 - x1)) / (y2 - y1)) inside = !inside;
      }
    }
    return inside;
  }

  /** Approximate distance in km from a point to the nearest edge (searching nearby latitude bands). */
  distanceKm(x, y, reachDeg) {
    if (x < this.minX - reachDeg * 2 || x > this.maxX + reachDeg * 2 || y < this.minY - reachDeg || y > this.maxY + reachDeg) return Infinity;
    const kx = Math.cos(y * RAD) * 111.195, ky = 111.195;
    let best = Infinity;
    const b0 = Math.floor((y - reachDeg) / BAND_DEG), b1 = Math.floor((y + reachDeg) / BAND_DEG);
    for (let b = b0; b <= b1; b++) {
      const edges = this.bands.get(b);
      if (!edges) continue;
      for (let i = 0; i < edges.length; i += 4) {
        const ax = (edges[i] - x) * kx, ay = (edges[i + 1] - y) * ky;
        const bx = (edges[i + 2] - x) * kx, by = (edges[i + 3] - y) * ky;
        const dx = bx - ax, dy = by - ay;
        const len2 = dx * dx + dy * dy;
        let t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const px = ax + t * dx, py = ay + t * dy;
        const d2 = px * px + py * py;
        if (d2 < best) best = d2;
      }
    }
    return Math.sqrt(best);
  }
}

function quantiles(sorted, probs) {
  if (sorted.length === 0) return probs.map(() => 0);
  return probs.map((p) => {
    const pos = p * (sorted.length - 1);
    const lo = Math.floor(pos), hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  });
}

const HEDGE_FIELDS = 'n: locations behind the estimate; one: solo hedge {p: [lat, lng], e: expected round score, m: miss distance km [median, 90th percentile, max], r: region the pin is in (or nearest, near = 1)}; two: team hedge {p: [[lat, lng], [lat, lng]] (western or northern pin first), e, s: share of locations the first pin is closer to, m, d: each pin\'s side of the other (W/E, N/S, ...; A/B when both are on the same spot), r, near, t, c (one per pin)}; t: the town at or next to the pin, c: up to three major cities around it, each [name, country, lat, lng, km from the place to the pin, compass point of the pin from the place]; cells: 0.25 degree cells with locations, delta-encoded; w: weight of each cell, exp(-w / 20) relative to the heaviest';

// ---------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------

async function main() {
  if (flag('--download')) await downloadInputs();

  const neFile = path.join(NE_DIR, NE_FILE);
  if (!fs.existsSync(neFile)) throw new Error(`Missing ${neFile}. Run with --download or pass --ne <dir>.`);
  if (!fs.existsSync(COVERAGE_DIR)) throw new Error(`Missing ${COVERAGE_DIR}. Run with --download or pass --coverage <dir>.`);
  for (const file of [CITIES_FILE, TOWNS_FILE]) {
    if (!fs.existsSync(path.join(PLACES_DIR, file))) throw new Error(`Missing ${path.join(PLACES_DIR, file)}. Run with --download or pass --places <dir>.`);
  }
  const majorCities = readCities(JSON.parse(fs.readFileSync(path.join(PLACES_DIR, CITIES_FILE), 'utf8')));
  const cityIndex = new PlaceIndex(majorCities);
  const townIndex = new PlaceIndex(readTowns(fs.readFileSync(path.join(PLACES_DIR, TOWNS_FILE))));
  console.log(`Places: ${majorCities.length.toLocaleString()} Natural Earth cities, ${townIndex.places.length.toLocaleString()} GeoNames towns`);

  console.time('total');
  const ne = JSON.parse(fs.readFileSync(neFile, 'utf8'));
  const features = ne.features.filter((f) => f.geometry);
  console.log(`Natural Earth admin-1: ${features.length} regions`);

  const regions = features.map((f, index) => ({
    index,
    id: f.properties.adm1_code,
    name: regionName(f.properties),
    cc: countryCode(f.properties),
    countryName: f.properties.admin,
    area: String(f.properties.region || ''),
    props: {
      iso_3166_2: f.properties.iso_3166_2, iso_a2: f.properties.iso_a2,
      region_cod: f.properties.region_cod, geonunit: f.properties.geonunit,
    },
    areaKm2: geometryAreaKm2(f.geometry),
    geometry: f.geometry,
    fi: new FeatureIndex(f.geometry),
    cells: new Set(),
    points: 0,
  }));
  const renamed = distinctRegionNames(regions, features.map((f) => f.properties));
  const still = new Set<string>(), repeated: string[] = [];
  for (const r of regions) { const key = `${r.cc}:${r.name}`; if (still.has(key)) repeated.push(key); still.add(key); }
  console.log(`  ${renamed} regions renamed so that names do not repeat within a country${repeated.length ? `; still repeated: ${repeated.join(', ')}` : ''}`);

  // 1 degree lookup grid: which regions' bounding boxes touch each cell.
  const lookup = new Map();
  for (const r of regions) {
    for (let gy = Math.floor(r.fi.minY); gy <= Math.floor(r.fi.maxY); gy++) {
      for (let gx = Math.floor(r.fi.minX); gx <= Math.floor(r.fi.maxX); gx++) {
        const key = gy * 1000 + gx;
        let arr = lookup.get(key);
        if (!arr) lookup.set(key, arr = []);
        arr.push(r.index);
      }
    }
  }

  const nearCache = new Map();
  const NEAR_REACH_DEG = 0.3; // about 33 km: coast roads, piers and islets missing from 1:10m outlines
  function locate(lng, lat) {
    const gy = Math.floor(lat), gx = Math.floor(lng);
    const candidates = lookup.get(gy * 1000 + gx);
    if (candidates) {
      for (const idx of candidates) if (regions[idx].fi.contains(lng, lat)) return idx;
    }
    const key = Math.round(lat * 50) * 100000 + Math.round(lng * 50);
    const cached = nearCache.get(key);
    if (cached !== undefined) return cached;
    let best = -1, bestD = 35;
    const seen = new Set();
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const arr = lookup.get((gy + dy) * 1000 + gx + dx);
        if (!arr) continue;
        for (const idx of arr) {
          if (seen.has(idx)) continue;
          seen.add(idx);
          const d = regions[idx].fi.distanceKm(lng, lat, NEAR_REACH_DEG);
          if (d < bestD) { bestD = d; best = idx; }
        }
      }
    }
    nearCache.set(key, best);
    return best;
  }

  // ---- Coverage points -> regions and grid cells -------------------------------------------
  // The assignment is cached so the (fast) topology step can be re-run on its own.
  const assignmentFile = path.join(CACHE, 'assignment.json');
  let grid = new Uint8Array((GRID_COLS * GRID_ROWS) / 8);
  let totalPoints = 0, unassigned = 0, nearAssigned = 0, territories = 0;
  let newest = '';
  // Locations per region on a fine grid (count and mean position per cell): the weights for the
  // duel hedges. The source samples Street View evenly along the roads, so these counts follow
  // how much Street View there is (dense in cities and road networks).
  const FINE_DEG = 0.05, FINE_COLS = Math.round(360 / FINE_DEG), FINE_ROWS = Math.round(180 / FINE_DEG);
  const fineByRegion = new Map(); // region index -> Map(fineCell -> [count, sumLat, sumLng])
  if (flag('--reuse-assignment') && fs.existsSync(assignmentFile)) {
    const saved = JSON.parse(fs.readFileSync(assignmentFile, 'utf8'));
    ({ totalPoints, unassigned, nearAssigned, territories, newest } = saved);
    grid = Uint8Array.from(Buffer.from(saved.grid, 'base64'));
    saved.regions.forEach(([points, cells], i) => { regions[i].points = points; regions[i].cells = new Set(cells); });
    if (!saved.fineRegions) throw new Error('The cached assignment predates per-region weights; run once without --reuse-assignment.');
    for (const [idx, flat] of Object.entries(saved.fineRegions)) {
      const m = new Map();
      for (let i = 0; i < flat.length; i += 4) m.set(flat[i], [flat[i + 1], flat[i + 2] * flat[i + 1], flat[i + 3] * flat[i + 1]]);
      fineByRegion.set(Number(idx), m);
    }
    console.log(`  reused cached assignment (${totalPoints.toLocaleString()} points)`);
  } else {
    const files = fs.readdirSync(COVERAGE_DIR).filter((f) => f.endsWith('.json')).sort();
    territories = files.length;
    // Optional: keep every Nth point with its true region, to measure what simplification costs.
    const sample = opt('--sample-out', null) ? [] : null;
    const SAMPLE_EVERY = 40;
    for (const file of files) {
      const data = JSON.parse(fs.readFileSync(path.join(COVERAGE_DIR, file), 'utf8'));
      const points = data.customCoordinates || [];
      for (const p of points) {
        const lat = p.lat, lng = p.lng;
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
        totalPoints++;
        const tags = p.extra && p.extra.tags;
        if (tags) for (const t of tags) if (/^\d{4}-\d{2}$/.test(t) && t > newest) newest = t;
        const row = Math.min(GRID_ROWS - 1, Math.floor((lat + 90) / CELL_DEG));
        const col = Math.min(GRID_COLS - 1, Math.floor((lng + 180) / CELL_DEG));
        const cell = row * GRID_COLS + col;
        grid[cell >> 3] |= 1 << (cell & 7);
        const before = nearCache.size;
        const idx = locate(lng, lat);
        if (idx < 0) { unassigned++; continue; }
        if (nearCache.size !== before) nearAssigned++;
        const r = regions[idx];
        r.points++;
        r.cells.add(cell);
        const fineCell = Math.min(FINE_ROWS - 1, Math.floor((lat + 90) / FINE_DEG)) * FINE_COLS + Math.min(FINE_COLS - 1, Math.floor((lng + 180) / FINE_DEG));
        let perRegion = fineByRegion.get(idx);
        if (!perRegion) fineByRegion.set(idx, perRegion = new Map());
        const acc = perRegion.get(fineCell);
        if (acc) { acc[0]++; acc[1] += lat; acc[2] += lng; } else perRegion.set(fineCell, [1, lat, lng]);
        if (sample && totalPoints % SAMPLE_EVERY === 0) sample.push([+lat.toFixed(5), +lng.toFixed(5), r.id]);
      }
      if (process.stdout.isTTY) process.stdout.write(`\r  coverage: ${file.padEnd(48)} ${totalPoints.toLocaleString()} points`);
    }
    if (process.stdout.isTTY) process.stdout.write('\n');
    fs.mkdirSync(CACHE, { recursive: true });
    if (sample) fs.writeFileSync(path.resolve(opt('--sample-out', '')), JSON.stringify(sample));
    fs.writeFileSync(assignmentFile, JSON.stringify({
      totalPoints, unassigned, nearAssigned, territories, newest,
      grid: Buffer.from(grid).toString('base64'),
      regions: regions.map((r) => [r.points, [...r.cells]]),
      // Per region index: flat [fineCell, count, meanLat, meanLng, ...]
      fineRegions: Object.fromEntries([...fineByRegion.entries()].map(([idx, m]) => [idx, [...m.entries()].flatMap(([k, [n, sLat, sLng]]) => [k, n, +(sLat / n).toFixed(5), +(sLng / n).toFixed(5)])])),
    }));
  }
  console.log(`  ${territories} territories, ${totalPoints.toLocaleString()} points, ${unassigned.toLocaleString()} outside every region`);
  console.log(`  newest capture tag: ${newest}`);

  const cellCenter = (cell) => {
    const row = Math.floor(cell / GRID_COLS), col = cell % GRID_COLS;
    return [-90 + (row + 0.5) * CELL_DEG, -180 + (col + 0.5) * CELL_DEG];
  };
  const cellAreaKm2 = (cell) => {
    const row = Math.floor(cell / GRID_COLS);
    const lat0 = (-90 + row * CELL_DEG) * RAD, lat1 = (-90 + (row + 1) * CELL_DEG) * RAD;
    return EARTH_RADIUS_KM * EARTH_RADIUS_KM * CELL_DEG * RAD * (Math.sin(lat1) - Math.sin(lat0));
  };

  // ---- Per country: footprint, best single guess, distances -------------------------------
  const byCountry = new Map();
  for (const r of regions) {
    let c = byCountry.get(r.cc);
    if (!c) byCountry.set(r.cc, c = { cc: r.cc, nameArea: new Map(), regions: [], areaKm2: 0, cells: new Set(), points: 0 });
    c.nameArea.set(r.countryName, (c.nameArea.get(r.countryName) || 0) + r.areaKm2);
    c.regions.push(r);
    c.areaKm2 += r.areaKm2;
    c.points += r.points;
    for (const cell of r.cells) c.cells.add(cell);
  }

  const countriesOut = {};
  const regionsOut = {};
  const hedgesOut = {};
  const names = {};
  const QUANT = [0, 0.25, 0.5, 0.75, 1];
  const generated = new Date().toISOString().slice(0, 10);

  /** Fine cells of several regions merged: fineCell -> [weight, weight * lat, weight * lng]. */
  const mergeFine = (maps: Iterable<Map<number, number[]>>) => {
    const out = new Map<number, number[]>();
    for (const m of maps) {
      for (const [k, v] of m) {
        const acc = out.get(k);
        if (acc) { acc[0] += v[0]; acc[1] += v[1]; acc[2] += v[2]; } else out.set(k, [v[0], v[1], v[2]]);
      }
    }
    return out;
  };

  /**
   * With --dump-regions <file>: every region's share of its country's locations and their mean
   * position, per map, for drawing region groups (data/region-guide.json).
   */
  const regionDump = {};
  const dumpRegions = (slug: string, c, perRegion: Map<number, Map<number, number[]>>) => {
    if (!opt('--dump-regions', null)) return;
    let total = 0;
    const rows = [];
    for (const [idx, m] of perRegion) {
      let w = 0, sLat = 0, sLng = 0;
      for (const v of m.values()) { w += v[0]; sLat += v[1]; sLng += v[2]; }
      total += w;
      rows.push([regions[idx].id, regions[idx].props.iso_3166_2, regions[idx].name, w, w ? sLat / w : 0, w ? sLng / w : 0]);
    }
    if (!regionDump[slug]) regionDump[slug] = {};
    regionDump[slug][c.cc] = rows
      .map(([id, iso, name, w, lat, lng]) => [id, iso, name, +(w / total).toFixed(4), +lat.toFixed(2), +lng.toFixed(2)])
      .sort((a, b) => b[3] - a[3]);
  };

  /** The country's locations as weighted points, coarsened until there are few enough (`max`) to optimise over. */
  const hedgePoints = (cellsMap, max = 6000): WeightedPoint[] => {
    if (!cellsMap) return [];
    let entries = [...cellsMap.entries()].map(([k, [n, sLat, sLng]]) => ({ row: Math.floor(k / FINE_COLS), col: k % FINE_COLS, n, sLat, sLng }));
    for (const factor of [2, 5, 10, 20, 40]) {
      if (entries.length <= max) break;
      const merged = new Map();
      for (const e of entries) {
        const key = Math.floor(e.row / factor) * FINE_COLS + Math.floor(e.col / factor);
        const m = merged.get(key);
        if (m) { m.n += e.n; m.sLat += e.sLat; m.sLng += e.sLng; } else merged.set(key, { ...e });
      }
      entries = [...merged.values()];
    }
    return entries.map((e) => ({ lat: e.sLat / e.n, lng: e.sLng / e.n, w: e.n }));
  };

  /** The region a pin is in or next to; for a pin offshore or across a border, the country's nearest region. */
  const pinRegion = (c, pin: Pin): { name: string; inside: boolean } => {
    const idx = locate(pin.lng, pin.lat);
    if (idx >= 0 && regions[idx].cc === c.cc) return { name: regions[idx].name, inside: regions[idx].fi.contains(pin.lng, pin.lat) };
    let best = -1, bestD = Infinity;
    for (const r of c.regions) {
      const m = fineByRegion.get(r.index);
      if (!m) continue;
      for (const [n, sLat, sLng] of m.values()) {
        const d = haversineKm(pin.lat, pin.lng, sLat / n, sLng / n);
        if (d < bestD) { bestD = d; best = r.index; }
      }
    }
    return { name: best >= 0 ? regions[best].name : names[c.cc], inside: false };
  };

  const COMPASS8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  /**
   * Puts a team's pins in a fixed order, the western pin first (the northern one when the country
   * splits north-south), and names each by its side of the other: "W" and "E", "N" and "S", "NW" and "SE".
   * With the country code that gives every pin a name of its own, such as US-W and US-E. When all
   * of a country's locations are in one spot both pins land on it, and they are named A and B.
   */
  const orderTeam = (pins: Pin[], shares: number[]) => {
    const [a, b] = pins;
    let dLng = b.lng - a.lng;
    if (dLng > 180) dLng -= 360; else if (dLng < -180) dLng += 360;
    const dx = dLng * Math.cos(((a.lat + b.lat) / 2) * RAD), dy = b.lat - a.lat;
    if (Math.hypot(dx, dy) < 1e-3) return { pins: [a, b], share: shares[0], dirs: ['A', 'B'] };
    const swap = Math.abs(dx) >= Math.abs(dy) ? dx < 0 : dy > 0;
    const east = swap ? -dx : dx, north = swap ? -dy : dy;
    const sector = Math.round(((Math.atan2(east, north) / RAD + 360) % 360) / 45) % 8;
    return { pins: swap ? [b, a] : [a, b], share: swap ? shares[1] : shares[0], dirs: [COMPASS8[(sector + 4) % 8], COMPASS8[sector]] };
  };

  /**
   * The 0.25 degree cells with locations, delta-encoded, and each cell's weight, log-quantised:
   * weight = exp(-q / 20) relative to the heaviest cell (steps of 5%).
   */
  const coarseOf = (k: number) => Math.floor(Math.floor(k / FINE_COLS) / 5) * GRID_COLS + Math.floor((k % FINE_COLS) / 5);
  const encodeCells = (fineMap) => {
    const byCell = new Map();
    for (const [k, [w]] of fineMap) {
      if (!(w > 0)) continue;
      const cell = coarseOf(k);
      byCell.set(cell, (byCell.get(cell) || 0) + w);
    }
    const cells = [...byCell.keys()].sort((a, b) => a - b);
    let max = 0;
    for (const w of byCell.values()) if (w > max) max = w;
    return {
      cells: cells.map((cell, i) => (i === 0 ? cell : cell - cells[i - 1])),
      w: cells.map((cell) => Math.round(-20 * Math.log(byCell.get(cell) / max))),
    };
  };

  const round4 = (x: number) => Math.round(x * 1e4) / 1e4;

  /**
   * What to remember a pin by: the town at or next to it, and the major cities around it. A city
   * counts as major when a web map (Natural Earth's label levels, standing in for GeoGuessr's
   * guess map) labels it one zoom level in from the view that shows the locations the pin covers,
   * and never at a zoom level further out than 5.
   */
  const pinPlaces = (cc: string, pin: Pin, share: WeightedPoint[]): { t: PlaceRef | null; c: PlaceRef[] } => {
    const zoom = Math.min(10, Math.max(5, fitZoom(share, pin) + 1));
    const t = townFor(townIndex, pin, cc);
    return { t, c: citiesFor(cityIndex, pin, zoom, t) };
  };
  /** The points each pin is closer to. */
  const splitByPin = (points: WeightedPoint[], pins: Pin[]): WeightedPoint[][] => {
    const out: WeightedPoint[][] = pins.map(() => []);
    for (const p of points) {
      let best = 0, bestD = Infinity;
      pins.forEach((pin, i) => { const d = haversineKm(p.lat, p.lng, pin.lat, pin.lng); if (d < bestD) { bestD = d; best = i; } });
      out[best].push(p);
    }
    return out.map((list, i) => (list.length ? list : points.length ? points : [{ ...pins[i], w: 1 }]));
  };

  /** Solo and team hedges for one country, as written to the hedge files. */
  const hedgeRecord = (c, fineMap, scaleKm: number, n: number) => {
    const points = hedgePoints(fineMap);
    const solo = bestSoloHedge(points, { scaleKm });
    const team = bestTeamHedge(points, { scaleKm });
    const ordered = orderTeam(team.pins, team.shares);
    const soloAt = pinRegion(c, solo.pins[0]);
    const teamAt = ordered.pins.map((pin) => pinRegion(c, pin));
    const soloPlaces = pinPlaces(c.cc, solo.pins[0], points.length ? points : [{ ...solo.pins[0], w: 1 }]);
    const halves = splitByPin(points, ordered.pins);
    const teamPlaces = ordered.pins.map((pin, i) => pinPlaces(c.cc, pin, halves[i]));
    process.stdout.write(`\r  hedges: ${c.cc} (${points.length} weighted points)      `);
    return {
      solo,
      record: {
        n,
        one: {
          p: [round4(solo.pins[0].lat), round4(solo.pins[0].lng)], e: Math.round(solo.expected), m: solo.miss.map(Math.round),
          r: soloAt.name, near: soloAt.inside ? 0 : 1,
          t: soloPlaces.t, c: soloPlaces.c,
        },
        two: {
          p: ordered.pins.map((pin) => [round4(pin.lat), round4(pin.lng)]),
          e: Math.round(team.expected),
          s: +ordered.share.toFixed(3),
          m: team.miss.map(Math.round),
          d: ordered.dirs,
          r: teamAt.map((t) => t.name),
          near: teamAt.map((t) => (t.inside ? 0 : 1)),
          t: teamPlaces.map((x) => x.t),
          c: teamPlaces.map((x) => x.c),
        },
        ...encodeCells(fineMap),
      },
    };
  };

  // ---- Region guide: notes on telling regions apart, with the provinces each note covers ----
  const guide = loadGuide(GUIDE_DIR);
  const guideGroups = new Map<string, { def: GuideCountry; groups: number[][] }>();
  for (const def of guide) {
    const c = byCountry.get(def.cc);
    if (!c) throw new Error(`Region guide: Natural Earth has no regions for ${def.cc}`);
    const groups = resolveGroups(def, c.regions.map((r) => ({ index: r.index, iso: r.props.iso_3166_2 || '', name: r.name, area: r.area, used: r.points > 0 })));
    guideGroups.set(def.cc, { def, groups });
  }
  console.log(`Region guide: ${guide.length} countries, ${guide.reduce((s, d) => s + d.groups.length, 0)} region groups`);

  // ---- Provinces: the best pins for any set of first-level regions ----------------------------
  /**
   * Natural Earth's own grouping of a country's regions (its region field: US census regions,
   * French regions, Russian federal districts, ...), so the app can select several provinces at
   * once. A country gets it only when two or more groups are named and few provinces lack one.
   */
  const PARENT_FIXES: Record<string, string> = { 'Ðông B?c': 'Đông Bắc' };
  const parentOf = (r): string => {
    const name = String(r.area || '').trim();
    return PARENT_FIXES[name] ?? name;
  };

  // Province pins run on worker threads: there are thousands, each independent of the others.
  const pool = new HedgePool(Math.max(1, Math.min(4, os.cpus().length)));
  const PROVINCE_SOLO_POINTS = 1500, PROVINCE_TEAM_POINTS = 600;
  const provinceRecords = {}; // map slug -> cc -> Promise<record>

  /**
   * One country's provinces on one map: every first-level region with locations, its share of the
   * country's locations, its own best pins (where to click once you know the province) and what the
   * country's pins score there, and how the country's 0.25 degree cells, in the hedge file's order,
   * split between provinces. `a` gives the province holding most of each cell's locations, run-length
   * encoded as [province, cells, ...]; `x` gives the other provinces' parts of split cells as
   * [cell, province, thousandths, ...].
   */
  const provinceRecord = async (c, perRegion: Map<number, Map<number, number[]>>, scaleKm: number, country: CountryPins) => {
    const provs = [];
    for (const r of c.regions) {
      const fine = perRegion.get(r.index);
      if (!fine) continue;
      let w = 0;
      for (const v of fine.values()) if (v[0] > 0) w += v[0];
      if (w > 0) provs.push({ r, fine, w });
    }
    const total = provs.reduce((acc, x) => acc + x.w, 0);
    const byCell = new Map<number, Map<number, number>>();
    provs.forEach((x, pi) => {
      for (const [k, v] of x.fine) {
        if (!(v[0] > 0)) continue;
        const cell = coarseOf(k);
        let m = byCell.get(cell);
        if (!m) byCell.set(cell, m = new Map());
        m.set(pi, (m.get(pi) || 0) + v[0]);
      }
    });
    const cells = [...byCell.keys()].sort((p, q) => p - q);
    const a: number[] = [], x: number[] = [];
    let last = -1, run = 0;
    cells.forEach((cell, ci) => {
      const m = byCell.get(cell);
      let best = -1, bestW = -1, sum = 0;
      for (const [pi, w] of m) { sum += w; if (w > bestW) { bestW = w; best = pi; } }
      if (best === last) run++;
      else { if (run) a.push(last, run); last = best; run = 1; }
      for (const [pi, w] of m) if (pi !== best) x.push(ci, pi, Math.max(1, Math.round((1000 * w) / sum)));
    });
    if (run) a.push(last, run);

    const named = provs.map((v) => parentOf(v.r));
    const parents = [...new Set(named.filter(Boolean))].sort((p, q) => p.localeCompare(q));
    const useParents = parents.length >= 2 && parents.length < provs.length && named.filter((n) => !n).length <= provs.length / 4;

    const answers = await Promise.all(provs.map((v) => pool.run({
      points: hedgePoints(v.fine, PROVINCE_SOLO_POINTS), teamPoints: hedgePoints(v.fine, PROVINCE_TEAM_POINTS), allPoints: hedgePoints(v.fine), country, scaleKm,
    })));
    process.stdout.write(`\r  provinces: ${c.cc} (${provs.length})      `);
    return {
      n: cells.length,
      p: provs.map((v, i) => {
        const { solo, team, there } = answers[i];
        const ordered = orderTeam(team.pins, team.shares);
        return [
          v.r.id, +(v.w / total).toFixed(5),
          [round4(solo.pins[0].lat), round4(solo.pins[0].lng)], Math.round(solo.expected),
          ordered.pins.map((pin) => [round4(pin.lat), round4(pin.lng)]), Math.round(team.expected), +ordered.share.toFixed(3), ordered.dirs,
          useParents ? parents.indexOf(named[i]) : -1,
          Math.round(there.solo), Math.round(there.team),
        ];
      }),
      ...(useParents ? { g: parents } : {}),
      a,
      x,
    };
  };
  /** Queues a country's provinces; `record` is its hedge record, whose pins each province is compared with. */
  const addProvinces = (slug: string, c, perRegion: Map<number, Map<number, number[]>>, scaleKm: number, record: { one: { p: number[] }; two: { p: number[][] } }) => {
    if (!provinceRecords[slug]) provinceRecords[slug] = {};
    const pin = ([lat, lng]: number[]): Pin => ({ lat, lng });
    provinceRecords[slug][c.cc] = provinceRecord(c, perRegion, scaleKm, { solo: pin(record.one.p), team: [pin(record.two.p[0]), pin(record.two.p[1])] });
  };

  /**
   * Writes a map's provinces and reports what knowing the province is worth: the expected round
   * score once you know the province (sum over provinces of share * the province's best score)
   * against the country hedge, weighted by how often each country comes up (`sh`).
   */
  const writeProvinces = async (slug: string, fileName: string, scaleKm: number, countryRecords: Record<string, { one: { e: number }; two: { e: number }; sh?: number }>) => {
    const pending = provinceRecords[slug] ?? {};
    const recs = {};
    for (const cc of Object.keys(pending).sort()) recs[cc] = await pending[cc];
    process.stdout.write('\n');
    fs.writeFileSync(path.join(OUT, fileName), JSON.stringify({
      meta: {
        generated,
        map: slug,
        scoreScaleKm: scaleKm,
        fields: 'countries: per country: n: its number of 0.25 degree cells, as in the hedge file; p: provinces with locations, each [Natural Earth region id (as in regions.topo.json), share of the country\'s locations, best solo pin [lat, lng], its expected score, best team pins [[lat, lng], [lat, lng]] (western or northern first), their expected score, share of locations closer to the first pin, each pin\'s side of the other, index into g or -1, expected score of the country\'s solo pin there, of the country\'s team pins there] (scores over all the province\'s locations); g: Natural Earth\'s groups of provinces (its region field), when it has them; a: the province holding most of each cell\'s locations, in the hedge file\'s cell order, run-length encoded as [province, number of cells, ...]; x: the other provinces\' parts of split cells, as [cell, province, thousandths of the cell\'s locations, ...]',
      },
      countries: recs,
    }));
    let soloGain = 0, teamGain = 0, perfect = 0, weight = 0, count = 0, keptSolo = 0, keptTeam = 0;
    const rows = [];
    for (const [cc, r] of Object.entries(recs) as [string, { p: [string, number, number[], number, number[][], number, number, string[], number, number, number][] }][]) {
      // Provinces where the country's own pins are as good as any: the optimiser found nothing better.
      keptSolo += r.p.filter((v) => v[3] <= v[9]).length;
      keptTeam += r.p.filter((v) => v[5] <= v[10]).length;
      const base = countryRecords[cc];
      if (!base) continue;
      const sh = base.sh ?? 0;
      const k1 = r.p.reduce((acc, v) => acc + v[1] * v[3], 0), k2 = r.p.reduce((acc, v) => acc + v[1] * v[5], 0);
      soloGain += sh * (k1 - base.one.e);
      teamGain += sh * (k2 - base.two.e);
      perfect += sh * (5000 - base.one.e);
      weight += sh;
      count += r.p.length;
      rows.push({ cc, sh, b1: base.one.e, k1, b2: base.two.e, k2 });
    }
    rows.sort((p, q) => q.sh * (q.k1 - q.b1) - p.sh * (p.k1 - p.b1));
    const per = (v: number) => (weight ? v / weight : 0);
    console.log(`  provinces on ${slug}: ${count.toLocaleString()} in ${rows.length} countries; knowing the province adds ${per(soloGain).toFixed(0)} solo, ${per(teamGain).toFixed(0)} team points per round across the map (knowing the exact spot: ${per(perfect).toFixed(0)}); the country's pins are as good as any in ${keptSolo} provinces solo, ${keptTeam} in a team; top: ${rows.slice(0, 10).map((r) => `${r.cc} ${Math.round(r.b1)}->${Math.round(r.k1)} (${(100 * r.sh).toFixed(1)}%)`).join(', ')}`);
    return fileName;
  };

  for (const c of [...byCountry.values()].sort((a, b) => a.cc.localeCompare(b.cc))) {
    // A code can gather several Natural Earth units (Cyprus and Northern Cyprus, say): the largest names it.
    names[c.cc] = NAME_OVERRIDES[c.cc] || [...c.nameArea.entries()].sort((a, b) => b[1] - a[1])[0][0];
  }
  for (const c of [...byCountry.values()].sort((a, b) => a.cc.localeCompare(b.cc))) {
    if (c.cells.size === 0) continue;
    const cells = [...c.cells].sort((a, b) => a - b);
    const centers = cells.map(cellCenter);
    const weights = cells.map(cellAreaKm2);
    const coveredArea = weights.reduce((a, b) => a + b, 0);

    // Best single guess (the solo duel hedge): the spot that maximises the expected score over
    // where the country's locations fall. This is what "knowing the country and nothing else" is
    // worth. The team hedge is the best pair of spots when the better of two guesses counts.
    const perRegion = new Map(c.regions.filter((r) => fineByRegion.has(r.index)).map((r) => [r.index, fineByRegion.get(r.index)]));
    dumpRegions('world', c, perRegion);
    const { solo, record } = hedgeRecord(c, mergeFine(perRegion.values()), SCORE_SCALE_KM, c.points);
    addProvinces('world', c, perRegion, SCORE_SCALE_KM, record);
    hedgesOut[c.cc] = record;
    const guess = [solo.pins[0].lat, solo.pins[0].lng];
    const distanceOf = new Map();
    for (let j = 0; j < cells.length; j++) distanceOf.set(cells[j], haversineKm(guess[0], guess[1], centers[j][0], centers[j][1]));
    const sortedAll = [...distanceOf.values()].sort((a, b) => a - b);

    countriesOut[c.cc] = {
      cells: cells.length,
      area: Math.round(c.areaKm2),
      cov: +Math.min(1, coveredArea / Math.max(1, c.areaKm2)).toFixed(3),
      guess: [+guess[0].toFixed(2), +guess[1].toFixed(2)],
      base: Math.round(solo.expected),
      d: quantiles(sortedAll, QUANT).map(Math.round),
    };

    for (const r of c.regions) {
      if (r.cells.size === 0) continue;
      const ds = [...r.cells].map((cell) => distanceOf.get(cell)).sort((a, b) => a - b);
      const covered = [...r.cells].reduce((a, cell) => a + cellAreaKm2(cell), 0);
      regionsOut[r.id] = [
        r.cells.size,
        Math.round(100 * Math.min(1, covered / Math.max(1, r.areaKm2))),
        ...quantiles(ds, QUANT).map(Math.round),
      ];
    }
  }
  process.stdout.write('\n');

  // ---- Hedges for maps whose distribution is published (data/maps/*.json) -------------------
  // A map maker publishes how many of the map's locations fall in each country and subdivision,
  // not the locations. Each subdivision's count is spread over its Street View, with a cell of
  // the fine grid weighted by (coverage count)^alpha: alpha = 1 follows the density of coverage,
  // alpha = 0 spreads evenly over the covered ground. Alpha is fitted, per map, as the value under
  // which the subdivisions' coverage best predicts their published counts (multinomial likelihood).
  const mapIndex = [];
  const mapFiles = fs.existsSync(MAPS_DIR) ? fs.readdirSync(MAPS_DIR).filter((f) => f.endsWith('.json')).sort() : [];
  if (mapFiles.length) {
    // In the map pickers, maps come in their `order` (1 = the default), then by name.
    const defs = mapFiles.map((file) => JSON.parse(fs.readFileSync(path.join(MAPS_DIR, file), 'utf8')))
      .sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.name.localeCompare(b.name));
    // A country on a map that the coverage source lacks (Georgia and Kosovo, at the time of
    // writing) gets its locations spread evenly over its land: the published subdivision counts
    // still place them, only the roads inside each subdivision are unknown.
    const noCoverage = new Set();
    for (const def of defs) {
      for (const cc of Object.keys(def.countries)) {
        const c = byCountry.get(cc);
        if (c && !c.regions.some((r) => fineByRegion.has(r.index))) noCoverage.add(cc);
      }
    }
    for (const cc of noCoverage) {
      for (const r of byCountry.get(cc).regions) {
        const m = new Map();
        const row0 = Math.max(0, Math.floor((r.fi.minY + 90) / FINE_DEG)), row1 = Math.min(FINE_ROWS - 1, Math.floor((r.fi.maxY + 90) / FINE_DEG));
        const col0 = Math.max(0, Math.floor((r.fi.minX + 180) / FINE_DEG)), col1 = Math.min(FINE_COLS - 1, Math.floor((r.fi.maxX + 180) / FINE_DEG));
        for (let row = row0; row <= row1; row++) {
          const lat = -90 + (row + 0.5) * FINE_DEG;
          for (let col = col0; col <= col1; col++) {
            const lng = -180 + (col + 0.5) * FINE_DEG;
            if (r.fi.contains(lng, lat)) m.set(row * FINE_COLS + col, [1, lat, lng]);
          }
        }
        if (m.size === 0) {
          const lat = (r.fi.minY + r.fi.maxY) / 2, lng = (r.fi.minX + r.fi.maxX) / 2;
          m.set(Math.floor((lat + 90) / FINE_DEG) * FINE_COLS + Math.floor((lng + 180) / FINE_DEG), [1, lat, lng]);
        }
        fineByRegion.set(r.index, m);
      }
    }

    const ALPHAS = Array.from({ length: 21 }, (_, i) => i / 20);
    const regionPow = new Map(); // region index -> sum over its fine cells of count^alpha, per alpha
    for (const [idx, m] of fineByRegion) {
      const acc = new Float64Array(ALPHAS.length);
      for (const [n] of m.values()) {
        const ln = Math.log(n);
        for (let a = 0; a < ALPHAS.length; a++) acc[a] += Math.exp(ALPHAS[a] * ln);
      }
      regionPow.set(idx, acc);
    }

    for (const def of defs) {
      const scaleKm = def.maxErrorDistanceM / 10000;
      const subs = new Map(Object.entries(def.subdivisions || {}).map(([k, v]) => [k, Number(v)]));
      const available = new Set(subs.keys());
      const counted = Object.values(def.countries).reduce((a: number, b) => a + Number(b), 0) as number;
      console.log(`Map ${def.name}: ${counted.toLocaleString()} locations in ${Object.keys(def.countries).length} countries, scale ${scaleKm.toFixed(1)} km`);

      // Regions and codes that match join into groups: a region can hold several codes and a code
      // can span several regions.
      const parent = new Map();
      const find = (x) => { while (parent.get(x) !== x) x = parent.get(x); return x; };
      const join = (a, b) => {
        if (!parent.has(a)) parent.set(a, a);
        if (!parent.has(b)) parent.set(b, b);
        const ra = find(a), rb = find(b);
        if (ra !== rb) parent.set(ra, rb);
      };
      for (const r of regions) {
        if (!regionPow.has(r.index) || !(Number(def.countries[r.cc]) > 0)) continue;
        for (const code of subdivisionCodesFor(r.props, available)) join(`r${r.index}`, `s${code}`);
      }
      const groups = new Map();
      for (const key of parent.keys()) {
        const root = find(key);
        let g = groups.get(root);
        if (!g) groups.set(root, g = { regions: [], mass: 0 });
        if (key[0] === 'r') g.regions.push(Number(key.slice(1))); else g.mass += subs.get(key.slice(1));
      }

      // Fit alpha on countries with two or more groups.
      const perCountry = new Map();
      for (const g of groups.values()) {
        const ccs = new Set(g.regions.map((i) => regions[i].cc));
        if (ccs.size !== 1) continue;
        const cc = [...ccs][0];
        if (!perCountry.has(cc)) perCountry.set(cc, []);
        perCountry.get(cc).push(g);
      }
      const loglik = ALPHAS.map((_, a) => {
        let ll = 0, n = 0;
        for (const list of perCountry.values()) {
          if (list.length < 2) continue;
          const w = list.map((g) => g.regions.reduce((s, i) => s + regionPow.get(i)[a], 0));
          const total = w.reduce((s, x) => s + x, 0);
          list.forEach((g, j) => { ll += g.mass * Math.log(w[j] / total); n += g.mass; });
        }
        return ll / Math.max(1, n);
      });
      const ai = loglik.indexOf(Math.max(...loglik));
      const alpha = ALPHAS[ai];
      console.log(`  fitted alpha = ${alpha} (log-likelihood per location: ${[0, 4, 10, 20].map((a) => `alpha ${ALPHAS[a]}: ${loglik[a].toFixed(4)}`).join(', ')})`);

      const mass = new Map();
      for (const g of groups.values()) {
        const total = g.regions.reduce((s, i) => s + regionPow.get(i)[ai], 0);
        for (const i of g.regions) mass.set(i, (mass.get(i) || 0) + (g.mass * regionPow.get(i)[ai]) / total);
      }

      const out = {};
      const missing = {};
      let matched = 0;
      for (const [cc, raw] of Object.entries(def.countries).sort((a, b) => a[0].localeCompare(b[0]))) {
        const count = Number(raw);
        const c = byCountry.get(cc);
        const rs = c ? c.regions.filter((r) => regionPow.has(r.index)) : [];
        if (!rs.length) { missing[cc] = count; continue; }
        // Scale to the published country count; counts no region matched go to the regions no code matched.
        const local = new Map(rs.map((r) => [r.index, mass.get(r.index) || 0]));
        const assigned = [...local.values()].reduce((a, b) => a + b, 0);
        const free = rs.filter((r) => !mass.has(r.index));
        matched += Math.min(assigned, count);
        if (count > assigned && free.length) {
          const w = free.reduce((s, r) => s + regionPow.get(r.index)[ai], 0);
          for (const r of free) local.set(r.index, ((count - assigned) * regionPow.get(r.index)[ai]) / w);
        } else {
          for (const [i, m] of local) local.set(i, (m * count) / assigned);
        }
        const perRegion = new Map<number, Map<number, number[]>>();
        for (const r of rs) {
          const m = local.get(r.index);
          if (!(m > 0)) continue;
          const k = m / regionPow.get(r.index)[ai];
          const fine = new Map<number, number[]>();
          for (const [cell, [n, sLat, sLng]] of fineByRegion.get(r.index)) {
            const w = k * Math.pow(n, alpha), lat = sLat / n, lng = sLng / n;
            fine.set(cell, [w, w * lat, w * lng]);
          }
          perRegion.set(r.index, fine);
        }
        dumpRegions(def.slug, c, perRegion);
        const fineMap = mergeFine(perRegion.values());
        const { record } = hedgeRecord(c, fineMap, scaleKm, count);
        addProvinces(def.slug, c, perRegion, scaleKm, record);
        out[cc] = { ...record, sh: +(count / counted).toFixed(5), ...(noCoverage.has(cc) ? { area: 1 } : {}) };
      }
      process.stdout.write('\n');

      const fileName = `hedges-${def.slug}.json`;
      fs.writeFileSync(path.join(OUT, fileName), JSON.stringify({
        meta: {
          generated,
          scoreScaleKm: scaleKm,
          cellDeg: CELL_DEG,
          gridCols: GRID_COLS,
          map: {
            slug: def.slug, id: def.id, name: def.name, creator: def.creator, url: def.url, locations: def.locations,
            counted, updated: def.updated, retrieved: def.retrieved, sources: def.sources,
          },
          alpha,
          matchedShare: +(matched / counted).toFixed(4),
          missing,
          spreadOverLand: [...noCoverage].filter((cc) => cc in out).sort(),
          fields: HEDGE_FIELDS + '; sh: share of the map\'s locations in the country; area: 1 when the coverage source has no data for the country and its locations are spread evenly over its land',
          method: `Each country gets its published location count, split between its subdivisions by their published counts (${(100 * matched / counted).toFixed(1)}% of locations matched to a subdivision) and spread over each subdivision's Street View with cell weight (coverage count)^${alpha}. Pins maximise the expected round score 5000 * exp(-d / ${scaleKm.toFixed(1)} km), the map's scoring (team: the better of the two guesses counts).`,
        },
        countries: out,
      }));
      const provinceFile = await writeProvinces(def.slug, `provinces-${def.slug}.json`, scaleKm, out);
      mapIndex.push({
        slug: def.slug, name: def.name, file: fileName, creator: def.creator, url: def.url, locations: def.locations,
        scoreScaleKm: +scaleKm.toFixed(1), countries: Object.keys(out).length, provinces: provinceFile,
      });
      console.log(`  ${(100 * matched / counted).toFixed(1)}% of locations matched to subdivisions; spread over land (no coverage data): ${[...noCoverage].join(', ') || 'none'}; not placed: ${Object.keys(missing).join(', ') || 'none'}; wrote ${fileName}`);
      const us = out['US'];
      if (us) console.log(`  US: solo ${us.one.p} (${us.one.r}, ${us.one.e}); team ${us.two.d[0]} ${us.two.p[0]} (${us.two.r[0]}), ${us.two.d[1]} ${us.two.p[1]} (${us.two.r[1]}), ${us.two.e}`);
    }
  }

  // ---- Simplified topology for the app ----------------------------------------------------
  console.log('Building topology ...');
  const collection = {
    type: 'FeatureCollection',
    features: regions.map((r) => ({ type: 'Feature', id: r.id, properties: { n: r.name, c: r.cc }, geometry: r.geometry })),
  };
  // presimplify returns a new, de-quantised topology whose arc points carry a weight.
  const weighted = presimplify(topology({ regions: collection }, 1e6));

  // Never simplify the outline of small regions: micro-states and island territories matter in
  // GeoGuessr and would otherwise collapse to nothing.
  const SMALL_KM2 = 2500;
  const protect = (arcs) => {
    for (const a of arcs) {
      if (Array.isArray(a)) protect(a);
      else for (const point of weighted.arcs[a < 0 ? ~a : a]) point[2] = Infinity;
    }
  };
  weighted.objects.regions.geometries.forEach((g, i) => {
    if (regions[i].areaKm2 < SMALL_KM2 && g.arcs) protect(g.arcs);
  });

  // Borders between two regions decide which region a location belongs to; coastlines only
  // matter for looks. So shared borders are given extra weight and survive simplification longer.
  const arcUse = new Map();
  const countArcs = (arcs, owner) => {
    for (const a of arcs) {
      if (Array.isArray(a)) countArcs(a, owner);
      else {
        const key = a < 0 ? ~a : a;
        let owners = arcUse.get(key);
        if (!owners) arcUse.set(key, owners = new Set());
        owners.add(owner);
      }
    }
  };
  weighted.objects.regions.geometries.forEach((g, i) => { if (g.arcs) countArcs(g.arcs, i); });
  // Keep a fraction of the points on each kind of line (largest Visvalingam weights first), then
  // rescale the border weights so that a single threshold applies to both.
  const BORDER_DETAIL = Number(opt('--border-detail', '0.3'));
  const COAST_DETAIL = Number(opt('--coast-detail', '0.12'));
  const borderWeights = [], coastWeights = [];
  for (const [key, owners] of arcUse) {
    const target = owners.size >= 2 ? borderWeights : coastWeights;
    for (const point of weighted.arcs[key]) if (Number.isFinite(point[2])) target.push(point[2]);
  }
  const cut = (weights, keep) => {
    if (weights.length === 0 || keep >= 1) return 0;
    weights.sort((a, b) => b - a);
    return Math.max(weights[Math.min(weights.length - 1, Math.floor(keep * weights.length))], 1e-12);
  };

  // Islands are single closed arcs. Simplified like any coast, a small one (Manhattan, say)
  // collapses to a sliver and its locations snap to whatever is nearest. Keep their shape.
  const ISLAND_MIN_KM2 = Number(opt('--island-min', '12'));
  let islands = 0;
  for (const [key, owners] of arcUse) {
    if (owners.size !== 1) continue;
    const arc = weighted.arcs[key];
    const n = arc.length;
    if (n < 4 || arc[0][0] !== arc[n - 1][0] || arc[0][1] !== arc[n - 1][1]) continue;
    if (ringAreaKm2(arc) < ISLAND_MIN_KM2) continue;
    islands++;
    const keep = Math.min(n - 2, Math.max(6, Math.ceil(n * 0.3)));
    const order = arc.map((point, i) => i).filter((i) => i > 0 && i < n - 1).sort((a, b) => arc[b][2] - arc[a][2]);
    for (let k = 0; k < keep; k++) arc[order[k]][2] = Infinity;
  }
  const borderCut = cut(borderWeights, BORDER_DETAIL), coastCut = cut(coastWeights, COAST_DETAIL);
  const minWeight = coastCut;
  for (const [key, owners] of arcUse) {
    if (owners.size < 2) continue;
    for (const point of weighted.arcs[key]) {
      if (Number.isFinite(point[2])) point[2] = borderCut > 0 ? point[2] * (coastCut / borderCut) : Infinity;
    }
  }
  console.log(`  ${islands.toLocaleString()} islands of ${ISLAND_MIN_KM2} km2 or more kept in shape`);
  console.log(`  simplifiable points: ${borderWeights.length.toLocaleString()} on shared borders (keeping ${Math.round(BORDER_DETAIL * 100)}%), ${coastWeights.length.toLocaleString()} on coasts (keeping ${Math.round(COAST_DETAIL * 100)}%)`);
  const simplified = simplify(weighted, minWeight);
  const simple = feature(simplified, simplified.objects.regions);

  // Drop specks (tiny islets) but always keep the largest ring of every region.
  const MIN_RING_KM2 = ISLAND_MIN_KM2;
  for (const f of simple.features) {
    const g = f.geometry;
    if (!g) continue;
    const polys = polygonsOf(g).filter((poly) => poly.length > 0 && poly[0].length >= 4).map((poly) => ({ poly, area: ringAreaKm2(poly[0]) }));
    if (polys.length === 0) { f.geometry = null; continue; }
    const largest = polys.reduce((a, b) => (b.area > a.area ? b : a));
    const kept = polys.filter((p) => p === largest || p.area >= MIN_RING_KM2)
      .map((p) => p.poly.filter((ring, i) => i === 0 || (ring.length >= 4 && ringAreaKm2(ring) >= MIN_RING_KM2)));
    f.geometry = kept.length === 1 ? { type: 'Polygon', coordinates: kept[0] } : { type: 'MultiPolygon', coordinates: kept };
  }
  const finalTopology = topology({ regions: simple }, 1e5);
  delete finalTopology.bbox;

  // ---- Write -----------------------------------------------------------------------------
  fs.mkdirSync(OUT, { recursive: true });
  const topoJson = JSON.stringify(finalTopology);
  fs.writeFileSync(path.join(OUT, 'regions.topo.json'), topoJson);
  fs.writeFileSync(path.join(OUT, 'coverage-grid.bin'), grid);

  const coverage = {
    meta: {
      generated,
      newestCapture: newest,
      points: totalPoints,
      territories,
      cellDeg: CELL_DEG,
      scoreScaleKm: SCORE_SCALE_KM,
      sources: [
        { name: 'coverage date maps (emily)', url: 'https://geo.emily.bz/coverage-dates' },
        { name: 'Natural Earth 1:10m admin-1', url: 'https://www.naturalearthdata.com/' },
      ],
      fields: {
        countries: 'cells: covered grid cells; area: km2; cov: share of area in a covered cell; guess: [lat, lng] of the best single guess; base: expected score of that guess; d: distance from the guess to covered cells in km [min, q25, median, q75, max]',
        regions: '[cells, coverage percent of area, then the same five distance quantiles measured from the country guess]',
      },
    },
    grid: { cols: GRID_COLS, rows: GRID_ROWS, cellDeg: CELL_DEG, west: -180, south: -90, file: 'coverage-grid.bin' },
    names,
    countries: countriesOut,
    regions: regionsOut,
  };
  fs.writeFileSync(path.join(OUT, 'coverage.json'), JSON.stringify(coverage));

  const hedges = {
    meta: {
      generated,
      scoreScaleKm: SCORE_SCALE_KM,
      cellDeg: CELL_DEG,
      gridCols: GRID_COLS,
      map: { slug: 'world', name: 'World', locations: totalPoints },
      fields: HEDGE_FIELDS,
      method: 'Pins maximise the expected round score 5000 * exp(-d / scoreScaleKm) over the country\'s Street View locations, weighted by how much coverage each spot has (team: the better of the two guesses counts).',
    },
    countries: hedgesOut,
  };
  fs.writeFileSync(path.join(OUT, 'hedges.json'), JSON.stringify(hedges));
  // World has no published distribution: weigh countries by their Street View locations.
  const placedPoints = [...byCountry.values()].reduce((acc, c) => acc + c.points, 0);
  const worldShares = Object.fromEntries(Object.entries(hedgesOut).map(([cc, r]: [string, { one: { e: number }; two: { e: number } }]) => [cc, { ...r, sh: byCountry.get(cc).points / placedPoints }]));
  const worldProvinceFile = await writeProvinces('world', 'provinces.json', SCORE_SCALE_KM, worldShares);
  mapIndex.push({
    slug: 'world', name: 'World', file: 'hedges.json', creator: null, url: 'https://www.geoguessr.com/maps/world',
    locations: totalPoints, scoreScaleKm: +SCORE_SCALE_KM.toFixed(1), countries: Object.keys(hedgesOut).length,
    provinces: worldProvinceFile,
  });
  // The guide itself: each group's text and the Natural Earth regions (ids in regions.topo.json) it covers.
  fs.writeFileSync(path.join(OUT, 'region-guide.json'), JSON.stringify({
    meta: {
      generated,
      sources: 'Clues summarised in our own words from the Plonk It country guides (https://www.plonkit.net), with general geography; locations per region from the hedge maps',
      fields: 'countries: per country: plonkit: Plonk It guide slugs; how: how to tell the regions apart; groups: id, name, look (landscape, vegetation, climate), clues (signs, poles, language, ...), regions (Natural Earth region ids, as in regions.topo.json)',
    },
    countries: Object.fromEntries(guide.map((def) => [def.cc, {
      plonkit: def.plonkit,
      how: def.how,
      groups: def.groups.map((grp, gi) => ({
        id: grp.id, name: grp.name, look: grp.look, clues: grp.clues,
        regions: guideGroups.get(def.cc).groups[gi].map((i) => regions[i].id),
      })),
    }])),
  }));
  fs.writeFileSync(path.join(OUT, 'hedge-maps.json'), JSON.stringify({ generated, maps: mapIndex }, null, 1));

  // City names for the maps' labels: Natural Earth's populated places with the web-map zoom level
  // each is labelled from, most prominent first (the order labels are placed in).
  const labelled = majorCities.filter((p) => labelledAt(p.minZoom, 8)).sort((a, b) => a.minZoom - b.minZoom || b.pop - a.pop);
  fs.writeFileSync(path.join(OUT, 'places.json'), JSON.stringify({
    meta: {
      generated,
      source: 'Natural Earth 1:10m populated places (public domain), https://www.naturalearthdata.com/',
      fields: 'places: [name, country (ISO 3166-1 alpha-2, or empty), lat, lng, zoom level from which the city is labelled on a web map]',
    },
    places: labelled.map((p) => [p.name, p.cc, Math.round(p.lat * 1000) / 1000, Math.round(p.lng * 1000) / 1000, p.minZoom]),
  }));

  const dumpFile = opt('--dump-regions', null);
  if (dumpFile) fs.writeFileSync(path.resolve(dumpFile), JSON.stringify(regionDump));

  // ---- Report ----------------------------------------------------------------------------
  const covered = Object.entries(countriesOut).sort((a, b) => b[1].cells - a[1].cells);
  console.log(`\nCountries/territories with coverage: ${covered.length}; regions with coverage: ${Object.keys(regionsOut).length}`);
  console.log(`Points placed by nearest-region fallback: ~${nearAssigned.toLocaleString()} distinct spots`);
  console.log('Top 25 by footprint:');
  for (const [cc, c] of covered.slice(0, 25)) {
    console.log(`  ${cc}  ${names[cc].padEnd(28)} cells=${String(c.cells).padStart(6)}  cov=${(c.cov * 100).toFixed(0).padStart(3)}%  base=${String(c.base).padStart(4)}  guess=${c.guess.join(',')}  d50=${c.d[2]}km`);
  }
  const size = (f) => `${(fs.statSync(path.join(OUT, f)).size / 1024).toFixed(0)} KB`;
  console.log(`\nWrote regions.topo.json (${size('regions.topo.json')}, ${finalTopology.arcs.length} arcs), coverage.json (${size('coverage.json')}), coverage-grid.bin (${size('coverage-grid.bin')}), hedges.json (${size('hedges.json')}), provinces.json (${size('provinces.json')})`);
  await pool.close();
  console.timeEnd('total');
}

/** A country's solo pin and team pins. */
interface CountryPins { solo: Pin; team: [Pin, Pin] }
/**
 * A hedge job for a worker thread: the best solo pin and the best pair of pins for a province, found
 * on its locations merged into at most so many points (`points` for the solo pin, `teamPoints` for
 * the pair), then scored over all of them (`allPoints`) next to the country's own pins.
 */
interface HedgeTask { points: WeightedPoint[]; teamPoints: WeightedPoint[]; allPoints: WeightedPoint[]; country: CountryPins; scaleKm: number }
/** The province's pins (the country's, if they score better there) and what the country's pins score there. */
interface HedgeAnswer { solo: HedgeResult; team: HedgeResult; there: { solo: number; team: number } }

/** Runs hedge jobs on worker threads, each running this same file (see the bottom). */
class HedgePool {
  private readonly workers: Worker[] = [];
  private readonly idle: Worker[] = [];
  private readonly queue: { task: HedgeTask; resolve: (answer: HedgeAnswer) => void; reject: (err: unknown) => void }[] = [];
  private readonly running = new Map<Worker, { resolve: (answer: HedgeAnswer) => void; reject: (err: unknown) => void }>();

  constructor(size: number) {
    for (let i = 0; i < size; i++) {
      const worker = new Worker(new URL(import.meta.url));
      worker.on('message', (answer: HedgeAnswer) => {
        const job = this.running.get(worker);
        this.running.delete(worker);
        this.idle.push(worker);
        job?.resolve(answer);
        this.next();
      });
      worker.on('error', (err) => {
        const job = this.running.get(worker);
        this.running.delete(worker);
        if (job) job.reject(err); else throw err;
      });
      this.workers.push(worker);
      this.idle.push(worker);
    }
  }

  run(task: HedgeTask): Promise<HedgeAnswer> {
    return new Promise((resolve, reject) => {
      this.queue.push({ task, resolve, reject });
      this.next();
    });
  }

  private next() {
    while (this.idle.length && this.queue.length) {
      const worker = this.idle.pop()!, job = this.queue.shift()!;
      this.running.set(worker, job);
      worker.postMessage(job.task);
    }
  }

  close(): Promise<number[]> {
    return Promise.all(this.workers.map((w) => w.terminate()));
  }
}

if (isMainThread) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
} else {
  parentPort!.on('message', (task: HedgeTask) => {
    parentPort!.postMessage(provinceHedges(task));
  });
}

/**
 * A province's best pins. The optimiser works on merged points, so its pins are scored again over
 * all the province's locations, as are the country's own pins; whichever does better there is kept,
 * so knowing the province never looks worse than the country hedge.
 */
function provinceHedges(task: HedgeTask): HedgeAnswer {
  const { scaleKm, allPoints, country } = task;
  const score = (pins: Pin[]) => expectedScore(allPoints, pins, scaleKm);
  const there = { solo: score([country.solo]), team: score(country.team) };
  const solo = bestSoloHedge(task.points, { scaleKm });
  const team = bestTeamHedge(task.teamPoints, { scaleKm });
  const soloE = score(solo.pins);
  const bestSolo = there.solo > soloE ? { ...solo, pins: [country.solo], expected: there.solo } : { ...solo, expected: soloE };
  const teamE = score(team.pins);
  const pair = there.team > teamE ? { pins: country.team, expected: there.team } : { pins: team.pins, expected: teamE };
  // Each pin's share: the locations closer to it than to the other.
  let first = 0, total = 0;
  for (const p of allPoints) {
    total += p.w;
    if (haversineKm(p.lat, p.lng, pair.pins[0].lat, pair.pins[0].lng) <= haversineKm(p.lat, p.lng, pair.pins[1].lat, pair.pins[1].lng)) first += p.w;
  }
  const share = total > 0 ? first / total : 0.5;
  return { solo: bestSolo, team: { ...team, pins: pair.pins, expected: pair.expected, shares: [share, 1 - share] }, there };
}
