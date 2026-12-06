import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TooltipRow } from '../charts/TimeChart';
import { Card, DataTable, Dot, Empty, Place, ScaleLegend, Segmented, StatTile, niceClassScale, pdfScale, type Column } from '../components/ui';
import { useApp } from '../data/store';
import { ExportButtons, ExportMenu, Tiles } from '../export/ExportKit';
import type { PdfLegendItem } from '../export/pdf';
import { countryName } from '../geo/geo';
import {
  cellCentre, citiesLine, coverNote, decimalLatLng, formatLatLng, landmarks, loadHedgeMaps, loadHedges, mapsLink, regionLabel, sideName, townLine,
  type CountryHedge, type HedgeMapInfo, type HedgePin, type Hedges, type PinPlaces, type TeamPin,
} from '../geo/hedges';
import { mercatorX, mercatorY } from '../geo/mercator';
import { usePlaces } from '../geo/places';
import { WorldMap, type MapLabel, type MapLabels, type MapMarker, type MapTarget, type WorldMapHandle } from '../map/WorldMap';
import { roundScore } from '../stats/hedge';
import { distanceKm } from '../stats/practice';
import { fmtInt, fmtKm, fmtOne, fmtPct, fmtSigned } from '../util/format';
import { href, navigate, useRoute } from '../util/hooks';

type Mode = 'solo' | 'team';
type Shade = 'coverage' | 'score' | 'gain';

/** Team pins keep their colour across countries: blue is the western (or northern) pin, orange the other. */
export const PIN_1 = '--series-1';
export const PIN_2 = '--series-2';
const SEQ_VARS = ['--seq-1', '--seq-2', '--seq-3', '--seq-4', '--seq-5', '--seq-6', '--seq-7'];
/** Score bands around a pin, for the selected country. */
export const BANDS = [
  { min: 4500, label: '4,500+', colorVar: '--seq-7' },
  { min: 4000, label: '4,000–4,500', colorVar: '--seq-5' },
  { min: 3000, label: '3,000–4,000', colorVar: '--seq-4' },
  { min: 2000, label: '2,000–3,000', colorVar: '--seq-3' },
  { min: 0, label: 'under 2,000', colorVar: '--seq-2' },
];

/** Where the map should look for a country: the middle 96% of its locations. */
export function focusBox(hedges: Hedges, h: CountryHedge): [number, number, number, number] {
  const xs = h.cells.map((c) => mercatorX(cellCentre(hedges, c).lng)).sort((a, b) => a - b);
  const ys = h.cells.map((c) => mercatorY(cellCentre(hedges, c).lat)).sort((a, b) => a - b);
  const q = (arr: number[], p: number) => arr[Math.min(arr.length - 1, Math.floor(p * arr.length))];
  const pad = 0.004;
  return [q(xs, 0.02) - pad, q(ys, 0.02) - pad, q(xs, 0.98) + pad, q(ys, 0.98) + pad];
}

/** "1,850 km" */
const scaleText = (km: number) => `${fmtInt(km)} km`;

/** The score formula of a map, as HTML. */
export function ScoreFormula({ scaleKm }: { scaleKm: number }) {
  return <span className="formula">5000 × e<sup>−d / {scaleText(scaleKm)}</sup></span>;
}

/** "Supersonic (slashP)" / "World" */
export const mapTitle = (m: HedgeMapInfo) => (m.creator ? `${m.name} (by ${m.creator})` : m.name);

/** Where a pin is, in words: its town on one line and the major cities around it on the next. */
export function PinPlacesText({ places, cc }: { places: PinPlaces; cc: string }) {
  const town = townLine(places, cc), cities = citiesLine(places, cc);
  return (
    <>
      {town && <div className="pin-town">{town}</div>}
      {cities && <div className="pin-cities">{cities}</div>}
    </>
  );
}

/** Map labels in bold for the places pins are remembered by. */
export function emphasisLabels(list: PinPlaces[]): MapLabel[] {
  const seen = new Set<string>();
  const out: MapLabel[] = [];
  for (const places of list) {
    for (const p of landmarks(places)) {
      const key = `${p.name}|${p.lat}|${p.lng}`;
      if (!seen.has(key)) { seen.add(key); out.push({ name: p.name, lat: p.lat, lng: p.lng }); }
    }
  }
  return out;
}

export function PinLine({ label, colorVar, pin, title, note, places, cc }: {
  label: string; colorVar: string; pin: HedgePin; title?: string; note?: string; places?: PinPlaces; cc?: string;
}) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(decimalLatLng(pin));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard blocked: the coordinates are on screen anyway */ }
  };
  return (
    <div className="pin-line">
      <span className="pin-badge" style={{ background: `var(${colorVar})` }} aria-hidden="true">{label}</span>
      <div style={{ minWidth: 0 }}>
        {title && <div className="pin-title">{title}</div>}
        {places && cc && <PinPlacesText places={places} cc={cc} />}
        <div className="num" style={{ fontWeight: title ? 500 : 650 }}>{formatLatLng(pin)}</div>
        {note && <div className="muted" style={{ fontSize: 13 }}>{note}</div>}
      </div>
      <span className="row" style={{ gap: 4, marginLeft: 'auto' }}>
        <button type="button" className="btn quiet small" onClick={copy}>{copied ? 'Copied ✓' : 'Copy'}</button>
        <a className="btn quiet small" href={mapsLink(pin)} target="_blank" rel="noreferrer">Google Maps ↗</a>
      </span>
    </div>
  );
}

/** "US-W · Utah" */
export const pinName = (p: TeamPin) => `${p.id}${p.region ? ` · ${regionLabel(p.region, p.near)}` : ''}`;

/** The maps with hedges, and the one the page shows (from the address, else the first). */
export function useHedgeMap(param: string | null): { maps: HedgeMapInfo[] | null; map: HedgeMapInfo | null; hedges: Hedges | null; error: string | null } {
  const [maps, setMaps] = useState<HedgeMapInfo[] | null>(null);
  const [loaded, setLoaded] = useState<Hedges | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    loadHedgeMaps().then((m) => { if (!cancelled) setMaps(m); }).catch((err: unknown) => { if (!cancelled) setError(err instanceof Error ? err.message : 'The list of maps could not be loaded.'); });
    return () => { cancelled = true; };
  }, []);
  const map = maps ? maps.find((m) => m.slug === param) ?? maps[0] : null;
  useEffect(() => {
    if (!map) return;
    let cancelled = false;
    loadHedges(map).then((h) => { if (!cancelled) setLoaded(h); }).catch((err: unknown) => { if (!cancelled) setError(err instanceof Error ? err.message : 'The hedge data could not be loaded.'); });
    return () => { cancelled = true; };
  }, [map]);
  return { maps, map, hedges: loaded && map && loaded.map.slug === map.slug ? loaded : null, error };
}

export function MapPicker({ maps, map, onChange }: { maps: HedgeMapInfo[]; map: HedgeMapInfo; onChange: (slug: string) => void }) {
  return (
    <div className="filter">
      <span className="filter-label">Map</span>
      <Segmented<string> label="Map" value={map.slug} onChange={onChange} options={maps.map((m) => ({ value: m.slug, label: m.name }))} />
    </div>
  );
}

/** One line on where a map's pins come from. */
export function MapSource({ hedges }: { hedges: Hedges }) {
  const m = hedges.map;
  if (m.slug === 'world') {
    return (
      <>Every Street View location ({fmtCompactMillions(m.locations)} from the public coverage dataset), scored like GeoGuessr's World map: <ScoreFormula scaleKm={hedges.scoreScaleKm} />.</>
    );
  }
  return (
    <>
      <a href={m.url ?? undefined} target="_blank" rel="noreferrer">{m.name}</a>{m.creator ? ` by ${m.creator}` : ''}: {fmtInt(m.locations)} locations in {fmtInt(hedges.countries.size)} countries,
      scored <ScoreFormula scaleKm={hedges.scoreScaleKm} /> (the map's own scale). Pins follow the map's published location counts by country and region.
    </>
  );
}

const fmtCompactMillions = (n: number) => (n >= 1e6 ? `${fmtOne(n / 1e6)} million` : fmtInt(n));

export function DuelsView() {
  const { geo, geoError } = useApp();
  const route = useRoute();
  const { maps, map, hedges, error } = useHedgeMap(route.params.get('map'));
  const [mode, setMode] = useState<Mode>('team');
  const [shade, setShade] = useState<Shade>('coverage');
  const mapHandle = useRef<WorldMapHandle | null>(null);
  const selectedCc = route.params.get('country');

  useEffect(() => { if (mode === 'solo' && shade === 'gain') setShade('score'); }, [mode, shade]);

  const go = useCallback((slug: string | null, cc: string | null) => {
    const params: Record<string, string> = {};
    if (slug) params.map = slug;
    if (cc) params.country = cc;
    navigate('duels', params);
  }, []);
  const select = useCallback((cc: string | null) => go(map?.slug ?? null, cc), [go, map]);
  const selected = selectedCc && hedges ? hedges.countries.get(selectedCc) ?? null : null;
  const hasShares = !!hedges && hedges.map.slug !== 'world';

  // ---- Map layers ---------------------------------------------------------------------------
  const valueOf = useCallback((h: CountryHedge): number => (
    shade === 'gain' ? h.team.expected - h.solo.expected : mode === 'team' ? h.team.expected : h.solo.expected
  ), [shade, mode]);

  const painted = useMemo(() => {
    if (!geo || !hedges) return null;
    const classes = new Int8Array(geo.regions.length).fill(-1);
    if (shade === 'coverage') {
      for (const r of geo.regions) if (r.cells > 0 && hedges.countries.has(r.cc)) classes[r.idx] = 0;
      return { classes, colorVars: ['--duel-coverage'], scale: null };
    }
    const values = [...hedges.countries.values()].map(valueOf).sort((a, b) => a - b);
    const lo = values[Math.floor(values.length * 0.03)], hi = values[Math.floor(values.length * 0.97)];
    const scale = shade === 'gain'
      ? niceClassScale(lo, hi, [50, 100, 150, 200], [0, 2500], 4)
      : niceClassScale(lo, hi, [250, 500, 750, 1000], [0, 5000], 4);
    for (const r of geo.regions) {
      const h = hedges.countries.get(r.cc);
      if (h && r.cells > 0) classes[r.idx] = scale.classOf(valueOf(h));
    }
    return { classes, colorVars: scale.colors.map((c) => SEQ_VARS[c]), scale };
  }, [geo, hedges, shade, valueOf]);

  const markers = useMemo<MapMarker[]>(() => {
    if (!hedges) return [];
    const out: MapMarker[] = [];
    for (const h of hedges.countries.values()) {
      if (mode === 'solo') out.push({ key: `${h.cc}:solo`, cc: h.cc, ...h.solo.pin, colorVar: PIN_1 });
      else {
        const [p1, p2] = h.team.pins;
        out.push({ key: `${h.cc}:1`, cc: h.cc, ...p1.pin, colorVar: PIN_1, label: p1.dir });
        out.push({ key: `${h.cc}:2`, cc: h.cc, ...p2.pin, colorVar: PIN_2, label: p2.dir });
      }
    }
    return out;
  }, [hedges, mode]);

  const overlay = useMemo(() => {
    if (!hedges || !selected) return null;
    if (mode === 'team') {
      const [a, b] = selected.team.pins;
      return {
        cells: selected.cells,
        classes: selected.cells.map((c) => { const p = cellCentre(hedges, c); return distanceKm(p, a.pin) <= distanceKm(p, b.pin) ? 0 : 1; }),
        colorVars: ['--pin-a-area', '--pin-b-area'],
      };
    }
    return {
      cells: selected.cells,
      classes: selected.cells.map((c) => {
        const s = roundScore(distanceKm(cellCentre(hedges, c), selected.solo.pin), hedges.scoreScaleKm);
        return BANDS.findIndex((band) => s >= band.min);
      }),
      colorVars: BANDS.map((b) => b.colorVar),
    };
  }, [hedges, selected, mode]);

  const places = usePlaces();
  const labels = useMemo<MapLabels>(() => ({
    places,
    emphasis: selected ? emphasisLabels(mode === 'team' ? selected.team.pins.map((p) => p.places) : [selected.solo.places]) : [],
  }), [places, selected, mode]);

  const focus = useMemo(() => (hedges && selected ? { key: `${hedges.map.slug}:${selected.cc}`, bbox: focusBox(hedges, selected) } : { key: 'world', bbox: [0, mercatorY(81.5), 1, mercatorY(-57.5)] as [number, number, number, number] }), [hedges, selected]);

  // ---- Tooltip ------------------------------------------------------------------------------
  const tooltip = useCallback((target: MapTarget) => {
    if (!hedges) return null;
    const h = hedges.countries.get(target.cc);
    const name = countryName(target.cc, geo?.countries.get(target.cc)?.name);
    if (!h) {
      return <><div className="tooltip-title"><Place cc={target.cc} name={name} /></div><div className="secondary">{hedges.map.slug === 'world' ? 'No Street View here, so it never comes up.' : `Not on ${hedges.map.name}.`}</div></>;
    }
    const share = h.share !== null ? <TooltipRow label={`Share of ${hedges.map.name} rounds`} value={fmtPct(h.share, h.share < 0.01 ? 2 : 1)} /> : null;
    if (mode === 'solo') {
      return (
        <>
          <div className="tooltip-title"><Place cc={target.cc} name={name} /></div>
          <div className="tooltip-sub">Solo hedge {formatLatLng(h.solo.pin)}{h.solo.region ? ` (${regionLabel(h.solo.region, h.solo.near)})` : ''}</div>
          {h.solo.places.town && <div className="tooltip-sub">{townLine(h.solo.places, h.cc)}</div>}
          <div className="tooltip-big">{fmtInt(h.solo.expected)}</div>
          <div className="tooltip-sub">expected round score when guessing there</div>
          <TooltipRow label="Typical miss" value={fmtKm(h.solo.miss[0])} />
          <TooltipRow label="9 rounds in 10 within" value={fmtKm(h.solo.miss[1])} />
          {share}
          <div className="tooltip-sub" style={{ margin: '6px 0 0' }}>Click for the details and to see how the score drops across the country.</div>
        </>
      );
    }
    const [p1, p2] = h.team.pins;
    const which = target.marker?.endsWith(':1') ? p1 : target.marker?.endsWith(':2') ? p2 : null;
    return (
      <>
        <div className="tooltip-title"><Place cc={target.cc} name={name} /></div>
        {which && <div className="tooltip-sub">{pinName(which)}: {formatLatLng(which.pin)}</div>}
        {which && which.places.town && <div className="tooltip-sub">{townLine(which.places, h.cc)}</div>}
        <div className="tooltip-big">{fmtInt(h.team.expected)}</div>
        <div className="tooltip-sub">expected team score with both pins · {fmtSigned(h.team.expected - h.solo.expected)} vs one pin</div>
        {h.team.together ? <TooltipRow label={`${p1.id} and ${p2.id}`} value="same spot" /> : (
          <>
            <TooltipRow color={`var(${PIN_1})`} label={`${p1.id} covers (${sideName(p1.dir)})`} value={fmtPct(p1.share)} />
            <TooltipRow color={`var(${PIN_2})`} label={`${p2.id} covers (${sideName(p2.dir)})`} value={fmtPct(p2.share)} />
          </>
        )}
        <TooltipRow label="Typical miss" value={`${fmtKm(h.team.miss[0])} (solo ${fmtKm(h.solo.miss[0])})`} />
        {share}
      </>
    );
  }, [hedges, mode, geo]);

  // ---- Table ----------------------------------------------------------------------------------
  const rows = useMemo(() => (hedges ? [...hedges.countries.values()] : []), [hedges]);
  const columns: Column<CountryHedge>[] = [
    { key: 'name', header: 'Country', sort: (h) => countryName(h.cc), csv: (h) => countryName(h.cc), render: (h) => <Place cc={h.cc} /> },
    { key: 'code', header: 'Code', csv: (h) => h.cc, render: (h) => <span className="muted">{h.cc}</span> },
    ...(hasShares ? [{ key: 'share', header: 'Share of rounds', csvHeader: 'Share of the map\'s rounds (%)', align: 'right' as const, sort: (h: CountryHedge) => h.share ?? 0, csv: (h: CountryHedge) => +(100 * (h.share ?? 0)).toFixed(3), render: (h: CountryHedge) => fmtPct(h.share ?? 0, (h.share ?? 0) < 0.01 ? 2 : 1) }] : []),
    { key: 'solo', header: 'Solo pin', csv: false, render: (h) => <span><span className="num">{formatLatLng(h.solo.pin)}</span>{h.solo.region && <span className="muted"> · {regionLabel(h.solo.region, h.solo.near)}</span>}{h.solo.places.town && <span className="cell-town">{townLine(h.solo.places, h.cc)}</span>}</span> },
    { key: 'soloLat', header: 'Solo lat', csv: (h) => h.solo.pin.lat, render: () => null },
    { key: 'soloLng', header: 'Solo lng', csv: (h) => h.solo.pin.lng, render: () => null },
    { key: 'soloRegion', header: 'Solo pin region', csv: (h) => regionLabel(h.solo.region, h.solo.near), render: () => null },
    { key: 'soloTown', header: 'Solo pin from its town', csv: (h) => townLine(h.solo.places, h.cc), render: () => null },
    { key: 'soloCities', header: 'Solo pin from major cities', csv: (h) => citiesLine(h.solo.places, h.cc), render: () => null },
    { key: 'soloE', header: 'Solo expected', align: 'right', sort: (h) => h.solo.expected, render: (h) => fmtInt(h.solo.expected) },
    { key: 'soloMiss', header: 'Solo typical miss', csvHeader: 'Solo median miss (km)', align: 'right', sort: (h) => h.solo.miss[0], render: (h) => fmtKm(h.solo.miss[0]) },
    { key: 'soloMiss90', header: 'Solo 90% miss (km)', csv: (h) => h.solo.miss[1], render: () => null },
    { key: 'p1', header: 'Team pin 1 (west/north)', csv: false, render: (h) => <TeamPinCell pin={h.team.pins[0]} colorVar={PIN_1} cc={h.cc} /> },
    { key: 'p2', header: 'Team pin 2', csv: false, render: (h) => <TeamPinCell pin={h.team.pins[1]} colorVar={PIN_2} cc={h.cc} /> },
    { key: 'p1Id', header: 'Pin 1 name', csv: (h) => h.team.pins[0].id, render: () => null },
    { key: 'p1Region', header: 'Pin 1 region', csv: (h) => regionLabel(h.team.pins[0].region, h.team.pins[0].near), render: () => null },
    { key: 'p1Town', header: 'Pin 1 from its town', csv: (h) => townLine(h.team.pins[0].places, h.cc), render: () => null },
    { key: 'p1Cities', header: 'Pin 1 from major cities', csv: (h) => citiesLine(h.team.pins[0].places, h.cc), render: () => null },
    { key: 'p1Lat', header: 'Pin 1 lat', csv: (h) => h.team.pins[0].pin.lat, render: () => null },
    { key: 'p1Lng', header: 'Pin 1 lng', csv: (h) => h.team.pins[0].pin.lng, render: () => null },
    { key: 'p2Id', header: 'Pin 2 name', csv: (h) => h.team.pins[1].id, render: () => null },
    { key: 'p2Region', header: 'Pin 2 region', csv: (h) => regionLabel(h.team.pins[1].region, h.team.pins[1].near), render: () => null },
    { key: 'p2Town', header: 'Pin 2 from its town', csv: (h) => townLine(h.team.pins[1].places, h.cc), render: () => null },
    { key: 'p2Cities', header: 'Pin 2 from major cities', csv: (h) => citiesLine(h.team.pins[1].places, h.cc), render: () => null },
    { key: 'p2Lat', header: 'Pin 2 lat', csv: (h) => h.team.pins[1].pin.lat, render: () => null },
    { key: 'p2Lng', header: 'Pin 2 lng', csv: (h) => h.team.pins[1].pin.lng, render: () => null },
    { key: 'p1Share', header: 'Pin 1 covers', csvHeader: 'Pin 1 share of locations (%)', align: 'right', sort: (h) => h.team.pins[0].share, csv: (h) => +(100 * h.team.pins[0].share).toFixed(1), render: (h) => fmtPct(h.team.pins[0].share) },
    { key: 'teamE', header: 'Team expected', align: 'right', sort: (h) => h.team.expected, render: (h) => fmtInt(h.team.expected) },
    { key: 'gain', header: 'Gain from 2nd pin', align: 'right', sort: (h) => h.team.expected - h.solo.expected, render: (h) => fmtSigned(h.team.expected - h.solo.expected) },
    { key: 'teamMiss', header: 'Team median miss (km)', csv: (h) => h.team.miss[0], render: () => null },
    { key: 'locations', header: hasShares ? 'Locations on the map' : 'Street View locations', csv: (h) => h.locations, render: () => null },
    { key: 'spread', header: 'Spread over land (no coverage data)', csv: (h) => (h.spreadOverLand ? 'yes' : ''), render: () => null },
  ];
  const csvOnly = new Set([
    'soloLat', 'soloLng', 'soloRegion', 'soloTown', 'soloCities', 'soloMiss90', 'p1Id', 'p1Region', 'p1Town', 'p1Cities', 'p1Lat', 'p1Lng',
    'p2Id', 'p2Region', 'p2Town', 'p2Cities', 'p2Lat', 'p2Lng', 'teamMiss', 'locations', 'spread',
  ]);
  // Columns with no cells on screen exist only for the CSV.
  const shownColumns = columns.filter((c) => !csvOnly.has(c.key));

  // ---- Summary -----------------------------------------------------------------------------------
  const summary = useMemo(() => {
    if (!hedges) return null;
    const list = [...hedges.countries.values()];
    const total = list.reduce((s, h) => s + h.locations, 0);
    // On a map with a published distribution, averages are over its rounds (common countries count more).
    const weightOf = (h: CountryHedge) => (h.share ?? 1);
    const weightSum = list.reduce((s, h) => s + weightOf(h), 0);
    const mean = (f: (h: CountryHedge) => number) => list.reduce((s, h) => s + weightOf(h) * f(h), 0) / weightSum;
    const big = list.filter((h) => (h.share !== null ? h.share >= 0.005 : h.locations >= 1000));
    const biggestGain = [...big].sort((a, b) => (b.team.expected - b.solo.expected) - (a.team.expected - a.solo.expected))[0];
    const hardest = [...big].sort((a, b) => a.solo.expected - b.solo.expected)[0];
    return { count: list.length, total, soloMean: mean((h) => h.solo.expected), teamMean: mean((h) => h.team.expected), biggestGain, hardest };
  }, [hedges]);

  if (error || geoError) return <Card><Empty title="The duel data could not be loaded">{error ?? geoError}</Empty></Card>;
  if (!geo || !maps || !map || !hedges || !painted || !summary) return <Card><Empty title="Loading map data…" /></Card>;

  const legendItems: PdfLegendItem[] = mode === 'team'
    ? [{ label: 'Pin 1: the western (or northern) teammate', color: `var(${PIN_1})`, kind: 'dot' }, { label: 'Pin 2: the other teammate', color: `var(${PIN_2})`, kind: 'dot' }]
    : [{ label: 'Solo hedge pin', color: `var(${PIN_1})`, kind: 'dot' }];
  if (selected && mode === 'team') legendItems.push({ label: `Locations closer to ${selected.team.pins[0].id}`, color: 'var(--pin-a-area)', kind: 'box' }, { label: `Locations closer to ${selected.team.pins[1].id}`, color: 'var(--pin-b-area)', kind: 'box' });
  if (selected && mode === 'solo') for (const b of BANDS) legendItems.push({ label: `Score from the pin: ${b.label}`, color: `var(${b.colorVar})`, kind: 'box' });
  if (shade === 'coverage') legendItems.push({ label: hasShares ? `Countries on ${hedges.map.name}` : 'Street View coverage', color: 'var(--duel-coverage)', kind: 'box' });
  const shadeTitle = shade === 'gain' ? 'Points gained by a second pin' : mode === 'team' ? 'Expected team score' : 'Expected score at the pin';
  const name = selected ? countryName(selected.cc, geo.countries.get(selected.cc)?.name) : null;
  const options = [...hedges.countries.values()].map((h) => ({ cc: h.cc, name: countryName(h.cc, geo.countries.get(h.cc)?.name) })).sort((a, b) => a.name.localeCompare(b.name));
  const mapLabel = hedges.map.name;
  const contextLine = `Duels · ${mapLabel} · scoring: 5000 × e^(−distance / ${scaleText(hedges.scoreScaleKm)})`;
  const [p1, p2] = selected ? selected.team.pins : [null, null];
  const spreadNames = [...hedges.countries.values()].filter((h) => h.spreadOverLand).map((h) => countryName(h.cc, geo.countries.get(h.cc)?.name));

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12, alignItems: 'flex-end' }}>
        <div>
          <h2 className="page-title">Duels: where to hedge</h2>
          <p className="page-lede" style={{ marginBottom: 0 }}>
            You know the country but not the region: where do you click? Each pin is the spot with the highest expected score over
            where the map's locations fall in that country. In team duels the team keeps its better guess, so two teammates should split the country.
          </p>
        </div>
        <div className="row" style={{ gap: 10, alignItems: 'flex-end' }}>
          <MapPicker maps={maps} map={map} onChange={(slug) => go(slug, selected?.cc ?? null)} />
          <ExportMenu />
        </div>
      </div>
      <p className="note map-source"><MapSource hedges={hedges} /> <a href={href('practice', { map: map.slug })}>Practise hedging on {mapLabel} →</a></p>

      <Tiles title="Summary">
        <StatTile label={hasShares ? `Countries on ${mapLabel}` : 'Countries and territories'} value={fmtInt(summary.count)} note={hasShares ? `${fmtInt(hedges.map.locations)} locations` : `${fmtInt(summary.total)} Street View locations`} />
        <StatTile label="Average solo hedge" value={fmtInt(summary.soloMean)} note={hasShares ? 'expected points per round, over the map\'s rounds' : 'expected points per round, per country'} />
        <StatTile label="Average team hedge" value={fmtInt(summary.teamMean)} note={`${fmtSigned(summary.teamMean - summary.soloMean)} from the second pin`} />
        {summary.biggestGain && <StatTile label="Most to gain from splitting" value={countryName(summary.biggestGain.cc)} note={`${fmtSigned(summary.biggestGain.team.expected - summary.biggestGain.solo.expected)} points per round`} />}
        {summary.hardest && <StatTile label="Hardest to hedge" value={countryName(summary.hardest.cc)} note={`${fmtInt(summary.hardest.solo.expected)} expected with one pin`} />}
      </Tiles>

      <Card
        title={name ? `${name}: ${mode === 'team' ? 'team hedge' : 'solo hedge'}` : mode === 'team' ? `Team duel hedges on ${mapLabel} (two pins)` : `Solo duel hedges on ${mapLabel} (one pin)`}
        subtitle={selected
          ? (mode === 'team'
            ? 'Coloured by which teammate is closer for each part of the country.'
            : 'Coloured by the score you would get from the pin if the location were there.')
          : 'Hover a pin or a country for the numbers; click one to zoom in.'}
        actions={(
          <ExportButtons
            item={{
              title: name ? `${name} ${mode} hedge map (${mapLabel})` : `${mode === 'team' ? 'Team' : 'Solo'} duel hedge map (${mapLabel})`,
              pdf: () => {
                const canvas = mapHandle.current?.toCanvas({ scale: 2 });
                if (!canvas) return null;
                return {
                  title: name ? `${name}: where to hedge on ${mapLabel} (${mode === 'team' ? 'team duels, two pins' : 'solo duels, one pin'})` : mode === 'team' ? `Team duels on ${mapLabel}: where two teammates should hedge` : `Duels on ${mapLabel}: where to hedge in each country`,
                  subtitle: selected && p1 && p2
                    ? (mode === 'team'
                      ? `${pinName(p1)} ${formatLatLng(p1.pin)}${p1.places.town ? `, ${townLine(p1.places, selected.cc)}` : ''}, covers ${fmtPct(p1.share)} of locations; ${pinName(p2)} ${formatLatLng(p2.pin)}${p2.places.town ? `, ${townLine(p2.places, selected.cc)}` : ''}, the rest. Expected team score ${fmtInt(selected.team.expected)} (one pin: ${fmtInt(selected.solo.expected)}).`
                      : `Pin ${formatLatLng(selected.solo.pin)}${selected.solo.region ? ` (${regionLabel(selected.solo.region, selected.solo.near)})` : ''}${selected.solo.places.town ? `, ${townLine(selected.solo.places, selected.cc)}` : ''}. Expected score ${fmtInt(selected.solo.expected)}; typical miss ${fmtKm(selected.solo.miss[0])}.`)
                    : `Each pin maximises the expected round score over where ${mapLabel}'s locations fall in the country.`,
                  context: contextLine,
                  legend: legendItems,
                  scale: painted.scale ? pdfScale(painted.scale, shade === 'gain' ? (v) => fmtSigned(v) : fmtInt, shadeTitle) : undefined,
                  graphic: { kind: 'canvas', canvas },
                };
              },
              csv: () => [{
                name: `hedges ${map.slug}`,
                columns: ['Country', 'Code', 'Solo lat', 'Solo lng', 'Solo pin from its town', 'Solo expected', 'Pin 1 name', 'Pin 1 lat', 'Pin 1 lng', 'Pin 1 from its town', 'Pin 2 name', 'Pin 2 lat', 'Pin 2 lng', 'Pin 2 from its town', 'Pin 1 share (%)', 'Team expected'],
                rows: [...hedges.countries.values()].filter((h) => !selected || h.cc === selected.cc).map((h) => [
                  countryName(h.cc), h.cc, h.solo.pin.lat, h.solo.pin.lng, townLine(h.solo.places, h.cc), h.solo.expected,
                  h.team.pins[0].id, h.team.pins[0].pin.lat, h.team.pins[0].pin.lng, townLine(h.team.pins[0].places, h.cc),
                  h.team.pins[1].id, h.team.pins[1].pin.lat, h.team.pins[1].pin.lng, townLine(h.team.pins[1].places, h.cc),
                  +(100 * h.team.pins[0].share).toFixed(1), h.team.expected,
                ]),
              }],
            }}
          />
        )}
      >
        <div className="row" style={{ marginBottom: 12, gap: '10px 18px' }}>
          <Segmented<Mode> label="Duel type" value={mode} onChange={setMode} options={[{ value: 'solo', label: 'Solo (1 pin)' }, { value: 'team', label: 'Team of two (2 pins)' }]} />
          <div className="filter">
            <span className="filter-label">Shade</span>
            <Segmented<Shade>
              label="Shade countries by"
              value={shade}
              onChange={setShade}
              options={[
                { value: 'coverage', label: hasShares ? 'On the map' : 'Coverage only' },
                { value: 'score', label: 'Expected score' },
                ...(mode === 'team' ? [{ value: 'gain' as const, label: 'Gain from 2nd pin' }] : []),
              ]}
            />
          </div>
          <div className="filter">
            <label htmlFor="duel-country">Country</label>
            <select id="duel-country" className="select" value={selected?.cc ?? ''} onChange={(e) => select(e.target.value || null)}>
              <option value="">Whole world</option>
              {options.map((o) => <option key={o.cc} value={o.cc}>{o.name}</option>)}
            </select>
          </div>
        </div>
        <WorldMap
          handle={mapHandle}
          geo={geo}
          level="country"
          classes={painted.classes}
          colorVars={painted.colorVars}
          markers={markers}
          overlay={overlay}
          highlight={selected?.cc ?? null}
          focus={focus}
          labels={labels}
          smallCountryMarkers={false}
          tooltip={tooltip}
          onPick={(t) => { if (hedges.countries.has(t.cc)) select(t.cc); }}
          ariaLabel={mode === 'team' ? `Map of the best pair of hedge pins in every country on ${mapLabel}` : `Map of the best hedge pin in every country on ${mapLabel}`}
        />
        <div className="scale-legend">
          {mode === 'team'
            ? <><span className="swatch"><span className="pin-badge small" style={{ background: `var(${PIN_1})` }}>W</span>Pin 1: the western (or northern) one</span><span className="swatch"><span className="pin-badge small" style={{ background: `var(${PIN_2})` }}>E</span>Pin 2: the other</span></>
            : <span className="swatch"><span className="pin-badge small" style={{ background: `var(${PIN_1})` }} />Hedge pin</span>}
          {selected && mode === 'team' && p1 && p2 && <><span className="swatch"><i style={{ background: 'var(--pin-a-area)' }} />closer to {p1.id}</span><span className="swatch"><i style={{ background: 'var(--pin-b-area)' }} />closer to {p2.id}</span></>}
          {selected && mode === 'solo' && <><span>Score from the pin:</span>{BANDS.map((b) => <span className="swatch" key={b.label}><i style={{ background: `var(${b.colorVar})` }} />{b.label}</span>)}</>}
          {shade === 'coverage' && <span className="swatch"><i style={{ background: 'var(--duel-coverage)' }} />{hasShares ? `Countries on ${mapLabel}` : 'Street View coverage'}</span>}
        </div>
        {painted.scale && <ScaleLegend scale={painted.scale} format={shade === 'gain' ? (v) => fmtSigned(v) : fmtInt} title={shadeTitle} />}
        {selected && p1 && p2 && (
          <div className="duel-detail">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h3 className="card-title" style={{ fontSize: 15 }}><Place cc={selected.cc} name={name ?? selected.cc} /></h3>
              <span className="row" style={{ gap: 6 }}>
                <a className="btn small" href={href('practice', { map: map.slug, countries: selected.cc })}>Practise {name}</a>
                <button type="button" className="btn small" onClick={() => select(null)}>Back to the world</button>
              </span>
            </div>
            <div className="grid two" style={{ marginTop: 10 }}>
              <div className="stack" style={{ gap: 8 }}>
                <h4 className="detail-head">Solo duels: one pin</h4>
                <PinLine label="" colorVar={PIN_1} pin={selected.solo.pin} title={selected.solo.region ? regionLabel(selected.solo.region, selected.solo.near) : undefined} places={selected.solo.places} cc={selected.cc} />
                <dl className="kv">
                  <dt>Expected score</dt><dd>{fmtInt(selected.solo.expected)}</dd>
                  <dt>Typical miss</dt><dd>{fmtKm(selected.solo.miss[0])}</dd>
                  <dt>9 rounds in 10 within</dt><dd>{fmtKm(selected.solo.miss[1])}</dd>
                  <dt>Farthest location</dt><dd>{fmtKm(selected.solo.miss[2])}</dd>
                  {selected.share !== null && <><dt>Share of {mapLabel} rounds</dt><dd>{fmtPct(selected.share, selected.share < 0.01 ? 2 : 1)}</dd></>}
                </dl>
              </div>
              <div className="stack" style={{ gap: 8 }}>
                <h4 className="detail-head">Team duels: two pins</h4>
                {[p1, p2].map((p, i) => (
                  <PinLine
                    key={p.id}
                    label={p.dir}
                    colorVar={i === 0 ? PIN_1 : PIN_2}
                    pin={p.pin}
                    title={pinName(p)}
                    note={coverNote(selected.team, i as 0 | 1)}
                    places={p.places}
                    cc={selected.cc}
                  />
                ))}
                <dl className="kv">
                  <dt>Expected team score</dt><dd>{fmtInt(selected.team.expected)} <span className="muted">({fmtSigned(selected.team.expected - selected.solo.expected)} vs one pin)</span></dd>
                  <dt>Typical miss</dt><dd>{fmtKm(selected.team.miss[0])}</dd>
                  <dt>9 rounds in 10 within</dt><dd>{fmtKm(selected.team.miss[1])}</dd>
                </dl>
                {selected.team.together ? (
                  <p className="callout"><strong>Call it:</strong> both of you guess the same spot. All of {name}'s {mapLabel} locations are in one place.</p>
                ) : (
                  <p className="callout">
                    <strong>Call it:</strong> “I’m {p1.id}, you’re {p2.id}.” Agree once that one of you always takes the blue pin (the western one, or the northern one
                    when a country splits north–south) and the other the orange one, and you never need to discuss it mid-round.
                  </p>
                )}
              </div>
            </div>
            <p className="note" style={{ marginTop: 10 }}>
              Pins can land in the sea or across a border: that is fine, GeoGuessr scores any click by its distance.{' '}
              {selected.spreadOverLand
                ? `The coverage dataset has no data for ${name}, so its ${fmtInt(selected.locations)} ${mapLabel} locations are spread evenly over the land of each region, by the map's own counts per region.`
                : hasShares ? `Based on ${mapLabel}'s ${fmtInt(selected.locations)} locations in ${name}, placed by its published counts per region.` : `Based on ${fmtInt(selected.locations)} Street View locations.`}
            </p>
          </div>
        )}
        <details className="explain">
          <summary>How the pins are worked out</summary>
          <p>
            A duel round scores <ScoreFormula scaleKm={hedges.scoreScaleKm} /> for a guess <em>d</em> away, where the scale is a tenth of the map's size
            ({hasShares ? `${mapLabel}'s, from its GeoGuessr page` : 'the World map\'s'}); damage follows the difference in score. For every country, the pin is the
            spot that maximises the average of that score over where the map's locations fall in the country. That is a "centre" of the locations that is barely
            pulled by far-off outliers: a 3,000 km miss and a 6,000 km miss both score little, so it is not worth sacrificing the bulk of the country to hedge towards them.
          </p>
          <p>
            In team duels a team's round score is its best guess, so the two pins maximise the average of the <em>better</em> of the two scores. The result splits
            the country in two, one teammate covering each part. The optimiser starts from many candidate spots, refines each pair, and keeps the best; pins are
            free to sit in the sea when that scores better. Each pin is named by the country and its side of the other (US-W and US-E, BR-NE and BR-SW), and
            pin 1 is always the western one (northern when the split runs north–south), so a team can agree once who takes which.
          </p>
          <p>
            Each pin also says where it is from a town and from the major cities around it, the way you would find it on GeoGuessr's map: the town is the place
            with at least 1,000 people (GeoNames) within 30 km of the pin that best balances size against distance; the cities are the nearest three that the map
            labels one zoom level in from the view of the pin's part of the country (Natural Earth's label levels). Distances and directions run from the place to the
            pin, so "56 km NE of Salt Lake City" means: find Salt Lake City, go 56 km north-east.
          </p>
          {hasShares ? (
            <p>
              Where the locations fall: GeoGuessr does not publish a community map's locations, but {hedges.map.creator ?? 'the map maker'} publishes how many
              of {mapLabel}'s locations are in each country and each region ({fmtPct(hedges.matchedShare ?? 0, 1)} of them matched to the regions used here).
              Within a region they are spread evenly over the ground that Street View covers: tested against the published counts, that predicts them better
              than following the density of roads, which would favour cities{hedges.alpha !== null && hedges.alpha > 0 ? ` (fitted weight: coverage density to the power ${hedges.alpha})` : ''}.
              Street View comes from the public coverage dataset{spreadNames.length ? `; it has no data for ${spreadNames.join(' or ')}, where the locations are spread over each region's land` : ''}.
            </p>
          ) : (
            <p>
              Assumptions: within a country, locations follow Street View coverage, weighted by how much of it each spot has (the public coverage dataset, {fmtInt(summary.total)} locations);
              you know the country for certain; the scoring is the World map's.
            </p>
          )}
        </details>
      </Card>

      <Card title={`Every country on ${mapLabel}`} subtitle="Click a row to show it on the map. Sort by any column.">
        <DataTable
          key={map.slug}
          rows={rows}
          columns={shownColumns}
          rowKey={(h) => h.cc}
          initialSort={hasShares ? { key: 'share', dir: 'desc' } : { key: 'name', dir: 'asc' }}
          onRowClick={(h) => { select(h.cc); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
          selectedKey={selected?.cc ?? null}
          capped
          caption={`Hedge pins for every country on ${mapLabel}`}
        />
        <div className="table-toolbar" style={{ marginTop: 8 }}>
          <ExportButtons item={{
            title: `Hedge pins by country (${mapLabel})`,
            csv: () => [{
              name: `hedge pins by country ${map.slug}`,
              columns: columns.filter((c) => c.csv !== false).map((c) => c.csvHeader ?? (typeof c.header === 'string' ? c.header : c.key)),
              rows: rows.map((h) => columns.filter((c) => c.csv !== false).map((c) => (c.csv ? c.csv(h) : c.sort ? c.sort(h) : null))),
            }],
          }} />
        </div>
      </Card>
    </>
  );
}

function TeamPinCell({ pin, colorVar, cc }: { pin: TeamPin; colorVar: string; cc: string }) {
  return (
    <span className="place">
      <Dot color={`var(${colorVar})`} />
      <span>
        <strong>{pin.id}</strong><span className="muted"> · {regionLabel(pin.region, pin.near)}</span>
        {pin.places.town && <span className="cell-town">{townLine(pin.places, cc)}</span>}
      </span>
    </span>
  );
}
