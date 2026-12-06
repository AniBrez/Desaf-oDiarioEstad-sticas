/**
 * Saves what is public about a GeoGuessr map, for the duel hedges of that map:
 *
 *   - its scoring size (maxErrorDistance), location count and creator, from GeoGuessr's public
 *     map endpoint, https://www.geoguessr.com/api/maps/<id>;
 *   - how many of its locations fall in each country and each subdivision, as published by the
 *     map maker slashP for their maps (https://slashp.github.io/geoguessr-maps.html, data at
 *     https://raw.githubusercontent.com/slashpeekbot/slashpeekbot.github.io/main/maps/maps.json).
 *
 * GeoGuessr does not publish a community map's locations, only these counts.
 *
 * Writes data/maps/<slug>.json, which build-geodata turns into public/data/hedges-<slug>.json.
 *
 *   npm run fetch:map -- <mapId> <slug>
 *   npm run fetch:map -- 67101e71077612dd6ac8de79 supersonic
 */
import fs from 'node:fs';
import path from 'node:path';

const DIRECTORY_DATA = 'https://raw.githubusercontent.com/slashpeekbot/slashpeekbot.github.io/main/maps/maps.json';
const DIRECTORY_PAGE = 'https://slashp.github.io/geoguessr-maps.html';
const UA = 'Mozilla/5.0 (compatible; desafio-diario map fetch)';

interface DirectoryEntry {
  mapName: string;
  mapId: string;
  locationCount: number;
  countryDistribution?: { code: string; count: number }[];
  subdivisionDistribution?: { code: string; count: number }[];
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json() as Promise<T>;
}

async function main() {
  const [id, slug, orderArg] = process.argv.slice(2);
  if (!id || !slug || !/^[a-z0-9-]+$/.test(slug) || (orderArg !== undefined && !/^[1-9][0-9]*$/.test(orderArg))) {
    console.error('Usage: npm run fetch:map -- <mapId> <slug> [order]   (slug: lower-case letters, digits and dashes;'
      + ' order: the map\'s place in the map pickers, 1 = the default)');
    process.exit(1);
  }
  const file = path.join(process.cwd(), 'data', 'maps', `${slug}.json`);
  // A re-fetch keeps the map's place in the pickers unless a new one is given.
  const previous = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  const order: number | undefined = orderArg ? Number(orderArg) : previous?.order;
  const map = await getJson<{
    id: string; name: string; maxErrorDistance: number; updatedAt?: string;
    creator?: { nick?: string }; mapSize?: { coordinateCount?: number };
  }>(`https://www.geoguessr.com/api/maps/${encodeURIComponent(id)}`);
  if (!Number.isFinite(map.maxErrorDistance) || map.maxErrorDistance <= 0) throw new Error('The map has no maxErrorDistance.');

  const directory = await getJson<DirectoryEntry[]>(DIRECTORY_DATA);
  const entry = directory.find((m) => m.mapId === id);
  if (!entry?.countryDistribution?.length) throw new Error(`No published distribution for ${map.name} (${id}) in ${DIRECTORY_PAGE}.`);

  const toRecord = (list: { code: string; count: number }[] = []) =>
    Object.fromEntries(list.filter((x) => x.count > 0).sort((a, b) => a.code.localeCompare(b.code)).map((x) => [x.code, x.count]));

  const today = new Date().toISOString().slice(0, 10);
  const out = {
    slug,
    ...(order ? { order } : {}),
    id: map.id,
    name: map.name,
    creator: map.creator?.nick ?? null,
    url: `https://www.geoguessr.com/maps/${map.id}`,
    locations: map.mapSize?.coordinateCount ?? entry.locationCount,
    maxErrorDistanceM: map.maxErrorDistance,
    updated: map.updatedAt?.slice(0, 10) ?? null,
    retrieved: today,
    sources: [
      { name: 'GeoGuessr map page', url: `https://www.geoguessr.com/maps/${map.id}` },
      { name: 'Location counts by country and subdivision (slashP map directory)', url: DIRECTORY_PAGE },
    ],
    countries: toRecord(entry.countryDistribution),
    subdivisions: toRecord(entry.subdivisionDistribution),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(out, null, 1)}\n`);
  const counted = Object.values(out.countries).reduce((a, b) => a + b, 0);
  console.log(`${map.name}: ${out.locations.toLocaleString('en-US')} locations (${counted.toLocaleString('en-US')} counted in ${Object.keys(out.countries).length} countries, ${Object.keys(out.subdivisions).length} subdivisions), scoring scale ${(map.maxErrorDistance / 10000).toFixed(1)} km`);
  console.log(`Wrote ${path.relative(process.cwd(), file)}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
