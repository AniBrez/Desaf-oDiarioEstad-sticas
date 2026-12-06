/**
 * City names for the maps' labels (public/data/places.json, from Natural Earth's populated
 * places), each with the web-map zoom level it is labelled from, most prominent first.
 */
import { useEffect, useState } from 'react';
import type { MapLabel } from '../map/WorldMap';

interface PlacesFile {
  places: [name: string, cc: string, lat: number, lng: number, zoom: number][];
}

let pending: Promise<MapLabel[]> | null = null;

export function loadPlaces(): Promise<MapLabel[]> {
  if (!pending) {
    pending = fetch(`${import.meta.env.BASE_URL}data/places.json`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`Could not load the city names (${res.status})`))))
      .then((file: PlacesFile) => file.places.map(([name, cc, lat, lng, zoom]) => ({ name, cc, lat, lng, zoom })));
    pending.catch(() => { pending = null; });
  }
  return pending;
}

/** The city names, once loaded (and only while `enabled`); null until then or if they fail to load. */
export function usePlaces(enabled = true): MapLabel[] | null {
  const [places, setPlaces] = useState<MapLabel[] | null>(null);
  useEffect(() => {
    if (!enabled || places) return;
    let cancelled = false;
    // Labels are an extra: without them the maps still work.
    loadPlaces().then((p) => { if (!cancelled) setPlaces(p); }).catch(() => {});
    return () => { cancelled = true; };
  }, [enabled, places]);
  return enabled ? places : null;
}
