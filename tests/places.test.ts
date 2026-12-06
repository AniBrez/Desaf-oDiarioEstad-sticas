import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  citiesFor, compassFrom, distanceKm, fileFromTgz, fitZoom, labelledAt, PlaceIndex, readCities, readTowns, townFor, type Place,
} from '../scripts/places';

const place = (name: string, cc: string, lat: number, lng: number, pop = 0, minZoom = Infinity): Place => ({ name, cc, lat, lng, pop, minZoom });

/** Encodes towns the way all-the-cities' cities.pbf does (see readTowns). */
function encodeTowns(towns: Place[]): Uint8Array {
  const out: number[] = [];
  const varint = (n: number, to: number[]) => {
    while (n >= 128) { to.push((n % 128) + 128); n = Math.floor(n / 128); }
    to.push(n);
  };
  const svarint = (n: number, to: number[]) => varint(n < 0 ? -2 * n - 1 : 2 * n, to);
  let lastLng = 0, lastLat = 0;
  for (const t of towns) {
    const msg: number[] = [];
    varint((1 << 3) | 0, msg); varint(12345, msg);
    for (const [tag, text] of [[2, t.name], [3, t.cc], [7, 'PPL']] as const) {
      const bytes = new TextEncoder().encode(text);
      varint((tag << 3) | 2, msg); varint(bytes.length, msg); msg.push(...bytes);
    }
    varint((9 << 3) | 0, msg); varint(t.pop, msg);
    const lng = Math.round(t.lng * 1e5), lat = Math.round(t.lat * 1e5);
    varint((10 << 3) | 0, msg); svarint(lng - lastLng, msg);
    varint((11 << 3) | 0, msg); svarint(lat - lastLat, msg);
    lastLng = lng; lastLat = lat;
    varint(msg.length, out);
    out.push(...msg);
  }
  return new Uint8Array(out);
}

/** A gzipped tarball with the given files, as npm packs them. */
function tgz(files: Record<string, string>): Uint8Array {
  const blocks: Buffer[] = [];
  for (const [name, text] of Object.entries(files)) {
    const body = Buffer.from(text);
    const header = Buffer.alloc(512);
    header.write(name, 0, 'utf8');
    header.write('0000644\0', 100);
    header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124);
    header.write('ustar\0', 257);
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(blocks));
}

describe('place data readers', () => {
  it('decode towns from protocol buffers, with delta-coded coordinates', () => {
    const towns = [place('Morgan', 'US', 41.03606, -111.67688, 3687), place('São Paulo', 'BR', -23.5475, -46.63611, 10021295), place('Minsk', 'BY', 53.9, 27.56667, 1742124)];
    const read = readTowns(encodeTowns(towns));
    expect(read.map((t) => [t.name, t.cc, t.pop])).toEqual(towns.map((t) => [t.name, t.cc, t.pop]));
    read.forEach((t, i) => {
      expect(t.lat).toBeCloseTo(towns[i].lat, 5);
      expect(t.lng).toBeCloseTo(towns[i].lng, 5);
    });
  });

  it('read one file out of an npm tarball', () => {
    const archive = tgz({ 'package/package.json': '{}', 'package/cities.pbf': 'towns' });
    expect(fileFromTgz(archive, 'package/cities.pbf').toString()).toBe('towns');
    expect(() => fileFromTgz(archive, 'package/missing')).toThrow(/not in the archive/);
  });

  it('read Natural Earth places, tidying names and codes', () => {
    const cities = readCities({ features: [
      { properties: { name: 'Salt Lake  City', iso_a2: 'US', latitude: 40.777, longitude: -111.932, pop_max: 1098400, min_zoom: 4 } },
      { properties: { name: 'Pristina', iso_a2: '-99', latitude: 42.67, longitude: 21.17, pop_max: 465186, min_zoom: 3.7 } },
      { properties: { name: 'Nowhere', iso_a2: 'XX', latitude: 'n/a', longitude: 0, pop_max: 0, min_zoom: 9 } },
    ] });
    expect(cities.map((c) => [c.name, c.cc, c.minZoom])).toEqual([['Salt Lake City', 'US', 4], ['Pristina', '', 3.7]]);
  });
});

describe('naming a pin', () => {
  const pin = { lat: 41.17, lng: -111.48 };

  it('measure distances and compass points the short way round', () => {
    expect(distanceKm(0, 179.5, 0, -179.5)).toBeCloseTo(111.2, 0);
    expect(compassFrom({ lat: 0, lng: 179.5 }, { lat: 0, lng: -179.5 })).toBe('E');
    expect(compassFrom({ lat: 40, lng: -112 }, { lat: 41, lng: -111 })).toBe('NE');
    expect(compassFrom({ lat: 41, lng: -111 }, { lat: 40, lng: -111 })).toBe('S');
  });

  it('name it after a sizeable town nearby rather than the nearest hamlet', () => {
    const towns = new PlaceIndex([
      place('Hamlet', 'US', 41.18, -111.49, 1200),
      place('Bigtown', 'US', 41.3, -111.4, 90000),
      place('Faraway City', 'US', 41.17, -111.0, 500000),
    ]);
    const t = townFor(towns, pin, 'US')!;
    expect(t[0]).toBe('Bigtown');
    expect(t[4]).toBe(Math.round(distanceKm(41.3, -111.4, pin.lat, pin.lng)));
    expect(t[5]).toBe(compassFrom({ lat: 41.3, lng: -111.4 }, pin));
  });

  it('prefer a town in the pin\'s own country, and fall back to the nearest within 300 km', () => {
    const border = new PlaceIndex([place('Over There', 'CA', 41.18, -111.48, 50000), place('Home', 'US', 41.25, -111.48, 2000)]);
    expect(townFor(border, pin, 'US')![0]).toBe('Home');
    expect(townFor(border, pin, 'CA')![0]).toBe('Over There');
    const sparse = new PlaceIndex([place('Outpost', 'US', 42.5, -111.48, 1500)]);
    expect(townFor(sparse, pin, 'US')![0]).toBe('Outpost');
    expect(townFor(new PlaceIndex([place('Too far', 'US', 45, -111.48, 1500)]), pin, 'US')).toBeNull();
  });

  it('list up to three major cities: labelled at the zoom, nearest first, none twice', () => {
    const cities = new PlaceIndex([
      place('Salt Lake City', 'US', 40.777, -111.932, 0, 4),
      place('Ogden', 'US', 41.232, -111.968, 0, 6.1),
      place('Morgan', 'US', 41.04, -111.68, 0, 5),
      place('Boise', 'US', 43.609, -116.227, 0, 4.7),
      place('Cheyenne', 'US', 41.14, -104.82, 0, 5.1),
      place('Kansas City', 'US', 39.1, -94.6, 0, 5.1),
      place('Kansas City', 'US', 39.11, -94.63, 0, 7),
    ]);
    const town: Parameters<typeof citiesFor>[3] = ['Morgan', 'US', 41.036, -111.677, 21, 'NE'];
    // Zoom 5: Ogden (6.1) is too small; the town's own name is left out.
    expect(citiesFor(cities, pin, 5, town).map((c) => c[0])).toEqual(['Salt Lake City', 'Boise', 'Cheyenne']);
    // Zoom 6 brings in Ogden, nearer than Salt Lake City.
    expect(citiesFor(cities, pin, 6, town).map((c) => c[0])).toEqual(['Ogden', 'Salt Lake City', 'Boise']);
    // Far from everything: the nearest is kept even beyond 600 km, and a name comes once.
    const lonely = { lat: 37, lng: -100 };
    const far = citiesFor(cities, lonely, 7, null).map((c) => c[0]);
    expect(far[0]).toBe('Kansas City');
    expect(far.filter((n) => n === 'Kansas City')).toHaveLength(1);
  });

  it('count a place from the nearest whole zoom level', () => {
    expect(labelledAt(5.1, 5)).toBe(true);
    expect(labelledAt(4.7, 5)).toBe(true);
    expect(labelledAt(5.6, 5)).toBe(false);
    expect(labelledAt(6, 5)).toBe(false);
  });

  it('work out the zoom that shows a spread of locations on a large guess map', () => {
    // 10 degrees of longitude by 6 of latitude around 40 N. At zoom z the world is 256 * 2^z pixels wide, so the
    // 10 degrees fit 1000 pixels up to zoom 7.1, and the 6 degrees of latitude fit 700 pixels up to zoom 6.97.
    const points = [];
    for (let i = 0; i <= 20; i++) for (let j = 0; j <= 12; j++) points.push({ lat: 37 + j * 0.5, lng: -105 + i * 0.5, w: 1 });
    expect(fitZoom(points, { lat: 40, lng: -100 })).toBe(6);
    // A country across the date line is measured the short way round.
    const fiji = [{ lat: -17, lng: 179, w: 1 }, { lat: -17, lng: -179.5, w: 1 }, { lat: -16.5, lng: 179.5, w: 1 }];
    expect(fitZoom(fiji, { lat: -17, lng: 179.8 })).toBeGreaterThanOrEqual(8);
    expect(fitZoom([], { lat: 0, lng: 0 })).toBe(10);
  });
});
