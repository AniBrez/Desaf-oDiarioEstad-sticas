/**
 * Provinces: split a country into its first-level regions (states, provinces, counties), pick the
 * ones you cannot rule out, and get the best pins for exactly those, solo or as a team, worked out
 * in the background as you click. The region guide's notes (summarised in our own words from Plonk
 * It's country guides, which are credited and linked) sit alongside as reading material, each able
 * to select the provinces it covers.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TooltipRow } from '../charts/TimeChart';
import { Card, DataTable, Empty, Place, ScaleLegend, Segmented, StatTile, niceClassScale, pdfScale, type Column } from '../components/ui';
import { useApp } from '../data/store';
import { ExportButtons, ExportMenu, Tiles } from '../export/ExportKit';
import type { PdfLegendItem } from '../export/pdf';
import { countryName } from '../geo/geo';
import { cellCentre, citiesLine, coverNote, formatLatLng, regionLabel, townLine, type CountryHedge, type Hedges } from '../geo/hedges';
import { mercatorY } from '../geo/mercator';
import { usePlaces } from '../geo/places';
import { useProvinces, type CountryProvinces } from '../geo/provinces';
import { groupColor, plonkitUrl, useRegionGuide, type CountryGuide } from '../geo/regions';
import { WorldMap, type MapLabels, type MapMarker, type MapTarget, type WorldMapHandle } from '../map/WorldMap';
import type { HedgeResult } from '../stats/hedge';
import { cachedHedge, isAbort, runHedge } from '../stats/hedgeJobs';
import { distanceKm, expectedFor, type CellSet } from '../stats/practice';
import { describer, fromSolo, fromTeam, provincesOf, selectionCells, selectionKey, selectionPoints, selectionShare, soloPins, teamPins } from '../stats/provinces';
import { fmtInt, fmtOne, fmtPct, fmtSigned } from '../util/format';
import { href, navigate, useRoute } from '../util/hooks';
import { MapPicker, PIN_1, PIN_2, PinLine, emphasisLabels, focusBox, pinName, useHedgeMap } from './DuelsView';

type Mode = 'solo' | 'team';
type Paint = 'regions' | 'coverage';
type Sort = 'share' | 'gain' | 'name';

const SEQ_VARS = ['--seq-1', '--seq-2', '--seq-3', '--seq-4', '--seq-5', '--seq-6', '--seq-7'];
/** Map classes in a country: in the hedge (solo), closer to the first or the second team pin, left out. */
const IN_HEDGE = '--seq-2';
const SIDE_A = '--pin-a-area';
const SIDE_B = '--pin-b-area';
const LEFT_OUT = '--duel-coverage';
/** The country hedge's pins, drawn for comparison once you have picked provinces. */
const COUNTRY_PIN = '--muted';

interface CountryRow {
  cc: string;
  name: string;
  hedge: CountryHedge;
  cp: CountryProvinces;
  guide: CountryGuide | null;
  share: number | null;
  /** What knowing the province every time adds over the country hedge, per round in the country. */
  soloGain: number;
  teamGain: number;
}

interface ProvinceRow {
  k: number;
  id: string;
  /** Index in geo.regions, or -1 when the map's regions lack it. */
  idx: number;
  name: string;
  parent: number;
  share: number;
  /** The province's locations, for scoring pins over them. */
  set: CellSet | null;
  /** Expected score of the province's own best pins ... */
  own: { solo: number; team: number };
  /** ... and of the country hedge's pins over the province's locations. */
  country: { solo: number; team: number };
}

type PinSet = { solo: CountryHedge['solo'] | null; team: CountryHedge['team'] | null; soloStale: boolean; teamStale: boolean };

const pct = (share: number) => fmtPct(share, share < 0.01 ? 2 : share < 0.1 ? 1 : 0);
const fold = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

// Picked provinces are kept per country, by Natural Earth region id, so they survive a reload and a change of map.
const SAVED = 'regions.provinces.v1';
function savedSelection(cc: string): string[] | null {
  try {
    const all = JSON.parse(localStorage.getItem(SAVED) ?? '{}');
    const ids = all && typeof all === 'object' ? all[cc] : null;
    return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : null;
  } catch {
    return null;
  }
}
function saveSelection(cc: string, ids: string[]): void {
  try {
    const parsed = JSON.parse(localStorage.getItem(SAVED) ?? '{}');
    const all: Record<string, string[]> = parsed && typeof parsed === 'object' ? parsed : {};
    if (ids.length) all[cc] = ids; else delete all[cc];
    localStorage.setItem(SAVED, JSON.stringify(all));
  } catch { /* storage blocked: the selection lasts for the visit */ }
}

/** "Nordland, Troms and Finnmark", or "12 provinces". */
function selectionName(rows: ProvinceRow[], selected: ReadonlySet<number>): string {
  const names = rows.filter((r) => selected.has(r.k)).sort((a, b) => b.share - a.share).map((r) => r.name);
  if (names.length > 3) return `${names.length} provinces`;
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

export function RegionsView() {
  const { geo, geoError } = useApp();
  const route = useRoute();
  const { maps, map, hedges, error } = useHedgeMap(route.params.get('map'));
  const { provinces, error: provinceError } = useProvinces(hedges);
  const guide = useRegionGuide();
  const places = usePlaces();
  const [mode, setMode] = useState<Mode>('team');
  const [paint, setPaint] = useState<Paint>('regions');
  const mapHandle = useRef<WorldMapHandle | null>(null);
  const mapCardRef = useRef<HTMLDivElement | null>(null);
  const cc = route.params.get('country');
  const linked = route.params.get('provinces');

  const go = useCallback((slug: string | null, country: string | null) => {
    const params: Record<string, string> = {};
    if (slug) params.map = slug;
    if (country) params.country = country;
    navigate('regions', params);
  }, []);
  const select = useCallback((country: string | null) => go(map?.slug ?? null, country), [go, map]);

  const rows = useMemo<CountryRow[]>(() => {
    if (!hedges || !provinces || !geo) return [];
    const out: CountryRow[] = [];
    for (const [code, cp] of provinces.countries) {
      const hedge = hedges.countries.get(code);
      if (!hedge) continue;
      out.push({
        cc: code, name: countryName(code, geo.countries.get(code)?.name), hedge, cp, guide: guide?.countries.get(code) ?? null, share: hedge.share,
        soloGain: Math.max(0, cp.known.solo - hedge.solo.expected), teamGain: Math.max(0, cp.known.team - hedge.team.expected),
      });
    }
    return out;
  }, [hedges, provinces, geo, guide]);
  const row = cc ? rows.find((r) => r.cc === cc) ?? null : null;
  const hasShares = !!hedges && hedges.map.slug !== 'world';

  const summary = useMemo(() => {
    if (!hedges || rows.length === 0) return null;
    const weight = (r: CountryRow) => (hasShares ? r.share ?? 0 : 1);
    const wSum = rows.reduce((s, r) => s + weight(r), 0) || 1;
    const solo = rows.reduce((s, r) => s + weight(r) * r.soloGain, 0) / wSum;
    const team = rows.reduce((s, r) => s + weight(r) * r.teamGain, 0) / wSum;
    const perfect = rows.reduce((s, r) => s + weight(r) * (5000 - r.hedge.solo.expected), 0) / wSum;
    const count = rows.reduce((s, r) => s + r.cp.provinces.length, 0);
    const top = [...rows].sort((a, b) => weight(b) * b.soloGain - weight(a) * a.soloGain)[0];
    return { solo, team, perfect, count, top };
  }, [rows, hedges, hasShares]);

  // ---- The provinces you picked ---------------------------------------------------------------
  const [chosen, setChosen] = useState<{ cc: string | null; ids: string[] }>({ cc: null, ids: [] });
  useEffect(() => {
    if (!cc) return;
    setChosen({ cc, ids: linked ? linked.split(',').filter(Boolean) : savedSelection(cc) ?? [] });
  }, [cc, linked]);
  const ids = useMemo(() => (chosen.cc === cc ? chosen.ids : []), [chosen, cc]);
  const selected = useMemo<ReadonlySet<number>>(() => new Set(row ? provincesOf(row.cp, ids) : []), [row, ids]);
  const setIds = useCallback((next: string[]) => {
    if (!cc) return;
    setChosen({ cc, ids: next });
    saveSelection(cc, next);
  }, [cc]);
  const toggle = useCallback((k: number) => {
    if (!row) return;
    const id = row.cp.provinces[k].id;
    setIds(selected.has(k) ? ids.filter((x) => x !== id) : [...ids, id]);
  }, [row, selected, ids, setIds]);
  const setMany = useCallback((ks: number[], on: boolean) => {
    if (!row) return;
    const these = new Set(ks.map((k) => row.cp.provinces[k].id));
    setIds(on ? [...new Set([...ids, ...these])] : ids.filter((x) => !these.has(x)));
  }, [row, ids, setIds]);
  const only = useCallback((ks: number[]) => {
    if (!row) return;
    setIds(ks.map((k) => row.cp.provinces[k].id));
    mapCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [row, setIds]);

  const total = row ? row.cp.provinces.length : 0;
  const count = selected.size;
  const whole = count === 0 || count === total;
  const single = row && count === 1 ? row.cp.provinces[[...selected][0]] : null;
  const share = row ? (count ? selectionShare(row.cp, selected) : 1) : 0;
  const set = useMemo(() => (row && !whole ? selectionCells(row.hedge, row.cp, selected) : null), [row, whole, selected]);

  // ---- Best pins for the selection: worked out in the background, solo first -----------------------
  const key = row && hedges && set && !single ? selectionKey(hedges.map.slug, row.cc, selected) : null;
  const [results, setResults] = useState<{ solo: { key: string; r: HedgeResult } | null; team: { key: string; r: HedgeResult } | null }>({ solo: null, team: null });
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    if (!key || !set || !hedges) return;
    const known = { solo: cachedHedge(`${key}:solo`), team: cachedHedge(`${key}:team`) };
    if (known.solo && known.team) {
      setResults({ solo: { key, r: known.solo }, team: { key, r: known.team } });
      return;
    }
    const abort = new AbortController();
    const points = selectionPoints(hedges, set);
    // Wait a moment, so that clicking several provinces in a row starts one job, not one per click.
    const timer = setTimeout(() => {
      for (const kind of ['solo', 'team'] as const) {
        runHedge({ kind, points, scaleKm: hedges.scoreScaleKm }, { key: `${key}:${kind}`, signal: abort.signal })
          .then((r) => { setFailure(null); setResults((prev) => ({ ...prev, [kind]: { key, r } })); })
          .catch((err: unknown) => { if (!isAbort(err)) setFailure(err instanceof Error ? err.message : 'The pins could not be worked out.'); });
      }
    }, 120);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [key, set, hedges]);

  const describe = useMemo(() => (geo && row ? describer(geo, row.cc, places) : null), [geo, row, places]);
  const pins = useMemo<PinSet | null>(() => {
    if (!row || !hedges || !describe) return null;
    if (whole) return { solo: row.hedge.solo, team: row.hedge.team, soloStale: false, teamStale: false };
    if (!set) return null;
    if (single) {
      return {
        solo: soloPins(hedges, set, single.solo.pin, single.solo.expected, describe),
        team: teamPins(hedges, set, single.team.pins, single.team.expected, 'Pin', describe, { share: single.team.share, dirs: single.team.dirs }),
        soloStale: false, teamStale: false,
      };
    }
    // While a new selection is being worked out, the last pins in this country stay up, marked as out of date.
    const here = `${hedges.map.slug}:${row.cc}:`;
    const s = results.solo && results.solo.key.startsWith(here) ? results.solo : null;
    const t = results.team && results.team.key.startsWith(here) ? results.team : null;
    return {
      solo: s ? fromSolo(hedges, set, s.r, describe, row.hedge) : null, soloStale: !s || s.key !== key,
      team: t ? fromTeam(hedges, set, t.r, 'Pin', describe, row.hedge) : null, teamStale: !t || t.key !== key,
    };
  }, [row, hedges, describe, whole, set, single, results, key]);

  /**
   * The country hedge's pins scored over the selection, to compare: for one province on the same
   * footing as its own pins (over all its locations, from the build), else over the selection's cells.
   */
  const versus = useMemo(() => (single?.there ?? (set && row && hedges ? {
    solo: expectedFor(hedges, set, [row.hedge.solo.pin]),
    team: expectedFor(hedges, set, row.hedge.team.pins.map((p) => p.pin)),
  } : null)), [single, set, row, hedges]);

  // ---- The country's provinces --------------------------------------------------------------------
  const regionIndex = useMemo(() => (geo ? new Map(geo.regions.map((r) => [r.id, r.idx])) : null), [geo]);
  const provinceRows = useMemo<ProvinceRow[]>(() => {
    if (!row || !hedges || !geo || !regionIndex) return [];
    return row.cp.provinces.map((p) => {
      const idx = regionIndex.get(p.id) ?? -1;
      const pset = selectionCells(row.hedge, row.cp, new Set([p.k]));
      return {
        k: p.k, id: p.id, idx, name: idx >= 0 ? geo.regions[idx].name : p.id, parent: p.parent, share: p.share, set: pset,
        own: { solo: p.solo.expected, team: p.team.expected },
        country: p.there ?? (pset
          ? { solo: expectedFor(hedges, pset, [row.hedge.solo.pin]), team: expectedFor(hedges, pset, row.hedge.team.pins.map((x) => x.pin)) }
          : { solo: p.solo.expected, team: p.team.expected }),
      };
    });
  }, [row, hedges, geo, regionIndex]);
  const provinceAt = useMemo(() => new Map(provinceRows.filter((p) => p.idx >= 0).map((p) => [p.idx, p])), [provinceRows]);

  /** In a team, the pin covering most of each painted province's locations. */
  const sides = useMemo(() => {
    const out = new Map<number, 0 | 1>();
    const team = pins?.team;
    if (mode !== 'team' || !team || !hedges) return out;
    const [a, b] = [team.pins[0].pin, team.pins[1].pin];
    for (const p of provinceRows) {
      if (!p.set || (!whole && !selected.has(p.k))) continue;
      let wa = 0, wb = 0;
      p.set.cells.forEach((c, i) => {
        const at = cellCentre(hedges, c);
        if (distanceKm(at, a) <= distanceKm(at, b)) wa += p.set!.weights[i]; else wb += p.set!.weights[i];
      });
      out.set(p.k, wa >= wb ? 0 : 1);
    }
    return out;
  }, [mode, pins, hedges, provinceRows, whole, selected]);

  // ---- Map layers -------------------------------------------------------------------------------------
  const painted = useMemo(() => {
    if (!geo || !hedges) return null;
    const classes = new Int8Array(geo.regions.length).fill(-1);
    if (row) {
      for (const p of provinceRows) {
        if (p.idx < 0) continue;
        const inHedge = whole || selected.has(p.k);
        classes[p.idx] = !inHedge ? 3 : mode === 'team' && sides.has(p.k) ? 1 + sides.get(p.k)! : 0;
      }
      return { classes, colorVars: [IN_HEDGE, SIDE_A, SIDE_B, LEFT_OUT], scale: null };
    }
    const value = (r: CountryRow) => (mode === 'team' ? r.teamGain : r.soloGain);
    const values = rows.map(value).sort((a, b) => a - b);
    if (values.length === 0) return { classes, colorVars: [], scale: null };
    const scale = niceClassScale(values[0], values[values.length - 1], [100, 200, 250, 500], [0, 5000], 4);
    const byCc = new Map(rows.map((r) => [r.cc, scale.classOf(value(r))]));
    for (const r of geo.regions) { const c = byCc.get(r.cc); if (c !== undefined && r.cells > 0) classes[r.idx] = c; }
    return { classes, colorVars: scale.colors.map((c) => SEQ_VARS[c]), scale };
  }, [geo, hedges, row, provinceRows, whole, selected, mode, sides, rows]);

  const markers = useMemo<MapMarker[]>(() => {
    if (!row || !pins) return [];
    const out: MapMarker[] = [];
    if (!whole) {
      const theirs = mode === 'team' ? row.hedge.team.pins.map((p) => p.pin) : [row.hedge.solo.pin];
      theirs.forEach((p, i) => out.push({ key: `country:${i}`, cc: row.cc, ...p, colorVar: COUNTRY_PIN, hollow: true }));
    }
    if (mode === 'solo' && pins.solo) out.push({ key: 'solo', cc: row.cc, ...pins.solo.pin, colorVar: PIN_1 });
    if (mode === 'team' && pins.team) pins.team.pins.forEach((p, i) => out.push({ key: `team:${i}`, cc: row.cc, ...p.pin, colorVar: i === 0 ? PIN_1 : PIN_2, label: p.dir }));
    return out;
  }, [row, pins, whole, mode]);

  const labels = useMemo<MapLabels>(() => {
    const list = !pins ? [] : mode === 'team' ? (pins.team ? pins.team.pins.map((p) => p.places) : []) : (pins.solo ? [pins.solo.places] : []);
    return { places, emphasis: row ? emphasisLabels(list) : [] };
  }, [places, row, pins, mode]);

  const focus = useMemo(() => (hedges && row
    ? { key: `${hedges.map.slug}:${row.cc}`, bbox: focusBox(hedges, row.hedge) }
    : { key: 'world', bbox: [0, mercatorY(81.5), 1, mercatorY(-57.5)] as [number, number, number, number] }), [hedges, row]);

  const tooltip = useCallback((target: MapTarget) => {
    if (!geo || !hedges) return null;
    const name = countryName(target.cc, geo.countries.get(target.cc)?.name);
    if (!row || target.cc !== row.cc) {
      const r = rows.find((x) => x.cc === target.cc);
      if (!r) return <><div className="tooltip-title"><Place cc={target.cc} name={name} /></div><div className="secondary">Not on {hedges.map.name}.</div></>;
      return (
        <>
          <div className="tooltip-title"><Place cc={target.cc} name={name} /></div>
          <div className="tooltip-big">{fmtSigned(mode === 'team' ? r.teamGain : r.soloGain)}</div>
          <div className="tooltip-sub">points per round from knowing the province ({mode === 'team' ? 'team of two' : 'solo'})</div>
          <TooltipRow label="Provinces with locations" value={fmtInt(r.cp.provinces.length)} />
          <TooltipRow label="Solo: country hedge → province known" value={`${fmtInt(r.hedge.solo.expected)} → ${fmtInt(r.cp.known.solo)}`} />
          <TooltipRow label="Team: country hedge → province known" value={`${fmtInt(r.hedge.team.expected)} → ${fmtInt(r.cp.known.team)}`} />
          {r.share !== null && <TooltipRow label={`Share of ${hedges.map.name} rounds`} value={pct(r.share)} />}
          <div className="tooltip-sub" style={{ margin: '6px 0 0' }}>Click to pick its provinces.</div>
        </>
      );
    }
    const p = provinceAt.get(target.regionIdx);
    const regionName = geo.regions[target.regionIdx]?.name ?? name;
    if (!p) return <><div className="tooltip-title">{regionName}</div><div className="secondary">No locations on {hedges.map.name}.</div></>;
    const on = selected.has(p.k);
    const gain = (m: Mode) => Math.max(0, p.own[m] - p.country[m]);
    return (
      <>
        <div className="tooltip-title">{p.name}</div>
        {p.parent >= 0 && <div className="tooltip-sub">{row.cp.parents[p.parent]}</div>}
        <TooltipRow label={`Share of ${row.name}'s locations`} value={pct(p.share)} />
        <TooltipRow label="Its own solo pin" value={`${fmtInt(p.own.solo)} (+${fmtInt(gain('solo'))} vs the country hedge)`} />
        <TooltipRow label="Its own team pins" value={`${fmtInt(p.own.team)} (+${fmtInt(gain('team'))})`} />
        <div className="tooltip-sub" style={{ margin: '6px 0 0' }}>
          {target.marker ? 'A pin.' : `${on ? 'Picked' : 'Not picked'}: click to ${on ? 'take it out' : 'add it'}.`}
        </div>
      </>
    );
  }, [geo, hedges, rows, row, mode, provinceAt, selected]);

  const onPick = useCallback((t: MapTarget) => {
    if (row && t.cc === row.cc) {
      const p = provinceAt.get(t.regionIdx);
      if (p) toggle(p.k);
      return;
    }
    if (rows.some((r) => r.cc === t.cc)) select(t.cc);
  }, [row, provinceAt, rows, select, toggle]);

  // ---- Tables -------------------------------------------------------------------------------------------
  const columns: Column<CountryRow>[] = [
    { key: 'name', header: 'Country', sort: (r) => r.name, csv: (r) => r.name, render: (r) => <Place cc={r.cc} name={r.name} /> },
    { key: 'provinces', header: 'Provinces', align: 'right', sort: (r) => r.cp.provinces.length, render: (r) => fmtInt(r.cp.provinces.length) },
    ...(hasShares ? [{ key: 'share', header: 'Share of rounds', csvHeader: 'Share of the map\'s rounds (%)', align: 'right' as const, sort: (r: CountryRow) => r.share ?? 0, csv: (r: CountryRow) => +(100 * (r.share ?? 0)).toFixed(3), render: (r: CountryRow) => pct(r.share ?? 0) }] : []),
    { key: 'solo0', header: 'Solo: country only', csvHeader: 'Solo expected, country only', align: 'right', sort: (r) => Math.round(r.hedge.solo.expected), render: (r) => fmtInt(r.hedge.solo.expected) },
    { key: 'solo1', header: 'Province known', csvHeader: 'Solo expected, province known', align: 'right', sort: (r) => Math.round(r.cp.known.solo), render: (r) => fmtInt(r.cp.known.solo) },
    { key: 'soloGain', header: 'Solo gain', align: 'right', sort: (r) => Math.round(r.soloGain), render: (r) => <strong>{fmtSigned(Math.round(r.soloGain))}</strong> },
    { key: 'team0', header: 'Team: country only', csvHeader: 'Team expected, country only', align: 'right', sort: (r) => Math.round(r.hedge.team.expected), render: (r) => fmtInt(r.hedge.team.expected) },
    { key: 'team1', header: 'Province known', csvHeader: 'Team expected, province known', align: 'right', sort: (r) => Math.round(r.cp.known.team), render: (r) => fmtInt(r.cp.known.team) },
    { key: 'teamGain', header: 'Team gain', align: 'right', sort: (r) => Math.round(r.teamGain), render: (r) => <strong>{fmtSigned(Math.round(r.teamGain))}</strong> },
    ...(hasShares ? [{
      key: 'worth', header: 'Per round of the map', csvHeader: 'Solo points per round of the map', title: 'Share of rounds × solo gain: what knowing this country\'s provinces adds to every round of the map, on average',
      align: 'right' as const, sort: (r: CountryRow) => +((r.share ?? 0) * r.soloGain).toFixed(2), render: (r: CountryRow) => fmtSigned((r.share ?? 0) * r.soloGain, fmtOne),
    }] : []),
    { key: 'guide', header: 'Notes', title: 'Whether the region guide has notes on telling this country\'s regions apart', sort: (r) => (r.guide ? 1 : 0), csv: (r) => (r.guide ? 'yes' : ''), render: (r) => (r.guide ? '✓' : '') },
  ];

  const pinCsv = () => {
    if (!row || !pins) return [];
    const label = whole ? `${row.name} (whole country)` : selectionName(provinceRows, selected);
    const out: (string | number)[][] = [];
    if (pins.solo) out.push([label, 'Solo', '', pins.solo.pin.lat, pins.solo.pin.lng, regionLabel(pins.solo.region, pins.solo.near), townLine(pins.solo.places, row.cc), citiesLine(pins.solo.places, row.cc), Math.round(pins.solo.expected)]);
    if (pins.team) {
      for (const p of pins.team.pins) out.push([label, 'Team', p.dir, p.pin.lat, p.pin.lng, regionLabel(p.region, p.near), townLine(p.places, row.cc), citiesLine(p.places, row.cc), Math.round(pins.team.expected)]);
    }
    return out;
  };

  // ---- Render ---------------------------------------------------------------------------------------
  const loadError = error ?? provinceError ?? geoError;
  if (loadError) return <Card><Empty title="The provinces could not be loaded">{loadError}</Empty></Card>;
  if (!geo || !maps || !map || !hedges || !provinces || !painted) return <Card><Empty title="Loading the provinces…" /></Card>;

  const mapLabel = hedges.map.name;
  const name = row ? row.name : null;
  const options = [...rows].sort((a, b) => a.name.localeCompare(b.name));
  const missing = cc && !row ? countryName(cc, geo.countries.get(cc)?.name) : null;
  const label = row ? (whole ? null : selectionName(provinceRows, selected)) : null;
  const legendItems: PdfLegendItem[] = row
    ? [
      ...(mode === 'team' && pins?.team
        ? [{ label: `Closer to pin ${pins.team.pins[0].dir}`, color: `var(${SIDE_A})`, kind: 'box' as const }, { label: `Closer to pin ${pins.team.pins[1].dir}`, color: `var(${SIDE_B})`, kind: 'box' as const }]
        : [{ label: whole ? 'Hedged for' : 'Picked', color: `var(${IN_HEDGE})`, kind: 'box' as const }]),
      ...(!whole ? [{ label: 'Left out', color: `var(${LEFT_OUT})`, kind: 'box' as const }, { label: 'The country hedge\'s pins', color: `var(${COUNTRY_PIN})`, kind: 'dot' as const }] : []),
    ]
    : [];
  const shadeTitle = `Points per round from knowing the province (${mode === 'team' ? 'team' : 'solo'})`;
  const shown = mode === 'team' ? pins?.team : pins?.solo;

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12, alignItems: 'flex-end' }}>
        <div>
          <h2 className="page-title">Provinces: hedge on what you can see</h2>
          <p className="page-lede" style={{ marginBottom: 0 }}>
            Knowing the country is rarely the end of it: the landscape, the vegetation and a few signs usually rule out much of it.
            Open a country, pick the provinces you cannot rule out, and the best pins for exactly those are worked out as you click, for solo and team duels.
          </p>
        </div>
        <div className="row" style={{ gap: 10, alignItems: 'flex-end' }}>
          <MapPicker maps={maps} map={map} onChange={(slug) => go(slug, row?.cc ?? null)} />
          <ExportMenu />
        </div>
      </div>

      {row ? (
        <Tiles title={`${row.name} on ${mapLabel}`}>
          <StatTile label="Provinces picked" value={`${fmtInt(count)} of ${fmtInt(total)}`} note={count ? `${pct(share)} of ${row.name}'s locations` : 'none yet: the pins are the country hedge'} />
          <StatTile
            label="Solo pin expects"
            value={pins?.solo && !pins.soloStale ? fmtInt(pins.solo.expected) : '…'}
            note={pins?.solo && !pins.soloStale ? (whole ? 'the country hedge' : `${fmtSigned(Math.round(pins.solo.expected - (versus?.solo ?? 0)))} vs the country hedge there`) : 'working it out'}
          />
          <StatTile
            label="Team pins expect"
            value={pins?.team && !pins.teamStale ? fmtInt(pins.team.expected) : '…'}
            note={pins?.team && !pins.teamStale ? (whole ? 'the country\'s team pins' : `${fmtSigned(Math.round(pins.team.expected - (versus?.team ?? 0)))} vs the country's team pins there`) : 'working it out'}
          />
          <StatTile
            label="Knowing the province"
            value={fmtInt(mode === 'team' ? row.cp.known.team : row.cp.known.solo)}
            note={`${fmtSigned(Math.round(mode === 'team' ? row.teamGain : row.soloGain))} per round in ${row.name}, ${mode === 'team' ? 'two pins' : 'solo'}`}
          />
        </Tiles>
      ) : summary && (
        <Tiles title="Summary">
          <StatTile label="Provinces" value={fmtInt(summary.count)} note={`with locations, in ${fmtInt(rows.length)} countries on ${mapLabel}`} />
          <StatTile label="Knowing the province adds" value={fmtSigned(Math.round(summary.solo))} note={hasShares ? 'points per round on the map, solo' : 'points per round, solo (average over the countries)'} />
          <StatTile label="In team duels" value={fmtSigned(Math.round(summary.team))} note={hasShares ? 'points per round on the map, two pins' : 'points per round, two pins (average)'} />
          <StatTile label="Of what is possible" value={fmtPct(summary.solo / summary.perfect, 0)} note={`knowing the exact spot would add ${fmtSigned(Math.round(summary.perfect))}`} />
          {summary.top && <StatTile label="Most worth learning" value={summary.top.name} note={hasShares ? `${fmtSigned((summary.top.share ?? 0) * summary.top.soloGain, fmtOne)} points per round of the map` : `${fmtSigned(Math.round(summary.top.soloGain))} points per round there`} />}
        </Tiles>
      )}

      <div ref={mapCardRef} style={{ scrollMarginTop: 12 }}>
        <Card
          title={name ? `${name}: pick the provinces it could be` : `What knowing the province is worth on ${mapLabel}`}
          subtitle={row
            ? 'Click provinces on the map (or tick them in the list below) to keep them in; the pins follow, worked out for exactly what you have picked.'
            : 'Shaded by how much knowing the province adds per round in each country. Click a country to pick its provinces.'}
          actions={(
            <ExportButtons
              item={{
                title: name ? `${name} provinces (${mapLabel})` : `Value of knowing the province (${mapLabel})`,
                pdf: () => {
                  const canvas = mapHandle.current?.toCanvas({ scale: 2 });
                  if (!canvas) return null;
                  return {
                    title: name ? `${name}: where to hedge on ${mapLabel}${label ? ` if it is ${label}` : ''}` : `What knowing the province adds per round on ${mapLabel}`,
                    subtitle: row && shown
                      ? (mode === 'team' && pins?.team
                        ? `Team: ${pins.team.pins.map((p) => `${p.dir} ${formatLatLng(p.pin)}`).join(', ')}; expected ${fmtInt(pins.team.expected)}.`
                        : pins?.solo ? `Solo: ${formatLatLng(pins.solo.pin)}; expected ${fmtInt(pins.solo.expected)}.` : '')
                      : 'Expected points per round gained by knowing the province, against the country hedge.',
                    context: `Provinces · ${mapLabel}`,
                    legend: legendItems,
                    scale: painted.scale ? pdfScale(painted.scale, (v) => fmtSigned(v), shadeTitle) : undefined,
                    graphic: { kind: 'canvas', canvas },
                  };
                },
                csv: () => (row
                  ? [{ name: `pins ${map.slug} ${row.cc}`, columns: ['Hedging for', 'Duel', 'Pin', 'Lat', 'Lng', 'Region', 'From its town', 'From major cities', 'Expected'], rows: pinCsv() }]
                  : [{ name: `province value ${map.slug}`, columns: ['Country', 'Code', 'Provinces', 'Solo, country only', 'Solo, province known', 'Team, country only', 'Team, province known'], rows: rows.map((r) => [r.name, r.cc, r.cp.provinces.length, Math.round(r.hedge.solo.expected), Math.round(r.cp.known.solo), Math.round(r.hedge.team.expected), Math.round(r.cp.known.team)]) }]),
              }}
            />
          )}
        >
          <div className="row" style={{ marginBottom: 12, gap: '10px 18px' }}>
            <Segmented<Mode> label="Duel type" value={mode} onChange={setMode} options={[{ value: 'solo', label: 'Solo (1 pin)' }, { value: 'team', label: 'Team of two (2 pins)' }]} />
            <div className="filter">
              <label htmlFor="region-country">Country</label>
              <select id="region-country" className="select" value={row?.cc ?? ''} onChange={(e) => select(e.target.value || null)}>
                <option value="">All countries</option>
                {options.map((o) => <option key={o.cc} value={o.cc}>{o.name}</option>)}
              </select>
            </div>
            {row && (
              <div className="filter">
                <span className="filter-label">Colour</span>
                <Segmented<Paint> label="Colour the provinces" value={paint} onChange={setPaint} options={[{ value: 'regions', label: 'Whole provinces' }, { value: 'coverage', label: 'Street View only' }]} />
              </div>
            )}
          </div>
          {missing && <p className="message" style={{ marginBottom: 12 }}>{missing} is not on {mapLabel}.</p>}
          <WorldMap
            handle={mapHandle}
            geo={geo}
            level={row ? 'region' : 'country'}
            classes={painted.classes}
            colorVars={painted.colorVars}
            paint={row ? paint : 'coverage'}
            markers={markers}
            highlight={row?.cc ?? null}
            focus={focus}
            labels={labels}
            smallCountryMarkers={!row}
            tooltip={tooltip}
            onPick={onPick}
            ariaLabel={row ? `Map of ${name}'s provinces: click one to pick it or take it out` : `Map of how much knowing the province is worth in each country on ${mapLabel}`}
          />
          {painted.scale && <ScaleLegend scale={painted.scale} format={(v) => fmtSigned(v)} title={shadeTitle} />}
          {row && (
            <div className="scale-legend">
              {mode === 'team' && pins?.team
                ? pins.team.pins.map((p, i) => <span key={p.id} className="swatch"><span className="pin-badge small" style={{ background: `var(${i === 0 ? PIN_1 : PIN_2})` }}>{p.dir}</span>{p.id}</span>)
                : <span className="swatch"><span className="pin-badge small" style={{ background: `var(${PIN_1})` }} />{whole ? 'The country hedge' : 'Best pin'}</span>}
              {legendItems.map((item) => (
                <span key={item.label} className="swatch">
                  {item.kind === 'dot' ? <span className="ring" style={{ borderColor: item.color }} /> : <i style={{ background: item.color }} />}
                  {item.label}
                </span>
              ))}
            </div>
          )}
          {row && pins && (
            <SelectionPanel
              row={row} hedges={hedges} pins={pins} whole={whole} label={label} share={share} versus={versus} failure={failure}
              onClear={count ? () => setIds([]) : null}
            />
          )}
          <details className="explain">
            <summary>How this works</summary>
            <p>
              A round scores 5000 × e<sup>−d / L</sup> for a guess <em>d</em> away (L = {fmtInt(hedges.scoreScaleKm)} km on {mapLabel}). Knowing only the country, the best
              you can do is the country hedge from the Duels page: the pin with the highest expected score over where the country's locations fall,
              V<sub>0</sub> = max<sub>p</sub> E[s]. Once you have ruled part of the country out, the expected score depends only on the provinces left, S, so the
              best pin is the one for those alone: V<sub>S</sub> = max<sub>p</sub> E[s | X ∈ S]. The page works it out for whatever you pick, and a team's two pins split
              the provinces left between them (a team keeps its better guess).
            </p>
            <p>
              Knowing the province every time is worth V<sub>P</sub> = Σ<sub>k</sub> π<sub>k</sub> max<sub>p</sub> E[s | province k], where π<sub>k</sub> is province k's
              share of the country's locations: never less than V<sub>0</sub>, and a ceiling on what reading the landscape can add. Each province's own pins and the
              country values come from the 0.05° location data; pins for a set you pick are optimised in your browser from 0.25° cells (merged into blocks of
              up to a few degrees for large sets), which moves them by a few kilometres at most.
            </p>
            <p>
              Provinces are Natural Earth's first-level regions (states, provinces, counties, …). Where it groups them (US census regions, French régions,
              Russian federal districts, …) the list offers the groups too. Their shares follow where {mapLabel}'s locations fall, as on the Duels page.
            </p>
          </details>
        </Card>
      </div>

      {row && (
        <ProvinceList
          row={row} rows={provinceRows} selected={selected} mode={mode} mapLabel={mapLabel}
          onToggle={toggle} onSet={setMany} onOnly={(ks) => setIds(ks.map((k) => row.cp.provinces[k].id))}
        />
      )}

      {row && row.guide && <GuideNotes row={row} guide={row.guide} rows={provinceRows} selected={selected} mapLabel={mapLabel} onOnly={only} onAdd={(ks) => setMany(ks, true)} />}

      <Card title={`Which countries are worth learning on ${mapLabel}`} subtitle={hasShares ? 'Sorted by what knowing the country\'s provinces adds to every round of the map, on average. Click a row to pick its provinces.' : 'Click a row to pick its provinces.'}>
        <DataTable
          key={map.slug}
          rows={rows}
          columns={columns}
          rowKey={(r) => r.cc}
          initialSort={hasShares ? { key: 'worth', dir: 'desc' } : { key: 'soloGain', dir: 'desc' }}
          onRowClick={(r) => { select(r.cc); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
          selectedKey={row?.cc ?? null}
          capped
          caption={`What knowing the province is worth in each country on ${mapLabel}`}
          exportTitle={`Value of knowing the province by country (${mapLabel})`}
        />
        <p className="note" style={{ marginTop: 10 }}>
          Gains are expected points per round in that country: the score with the province known minus the country hedge (solo: one pin; team: two pins).
          {hasShares ? ` The last numeric column weighs them by how often the country comes up on ${mapLabel}.` : ' On World every country counts the same, as GeoGuessr does not publish how often each comes up.'}
          {' '}Knowing the province is a ceiling: where provinces are small (Great Britain's counties, Slovenia's municipalities) it comes close to knowing the exact spot, which no landscape tells you.
        </p>
      </Card>
    </>
  );
}

function SelectionPanel({ row, hedges, pins, whole, label, share, versus, failure, onClear }: {
  row: CountryRow; hedges: Hedges; pins: PinSet; whole: boolean; label: string | null; share: number;
  versus: { solo: number; team: number } | null; failure: string | null; onClear: (() => void) | null;
}) {
  const cc = row.cc;
  const practise = href('practice', { map: hedges.map.slug, countries: cc, know: 'province' });
  const vs = (expected: number, against: number | undefined, what: string) => (against === undefined ? '' : ` (${fmtSigned(Math.round(expected - against))} vs the country's ${what} here)`);
  return (
    <div className="duel-detail">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h3 className="card-title" style={{ fontSize: 15 }}>
          {whole ? `Nothing ruled out: ${row.name}'s country hedge` : `If it is ${label}`}
          {!whole && <span className="muted" style={{ fontWeight: 500 }}> · {pct(share)} of {row.name}'s locations</span>}
        </h3>
        <span className="row" style={{ gap: 6 }}>
          {onClear && <button type="button" className="btn small quiet" onClick={onClear}>Clear the picks</button>}
          <a className="btn small" href={practise}>Practise {row.name}'s provinces</a>
          <a className="btn small quiet" href={href('duels', { map: hedges.map.slug, country: cc })}>On the Duels page</a>
        </span>
      </div>
      {failure && <p className="message error" style={{ marginTop: 10 }}>{failure}</p>}
      <div className="grid two" style={{ marginTop: 10 }}>
        <div className={`stack${pins.soloStale ? ' updating' : ''}`} style={{ gap: 8 }} aria-busy={pins.soloStale}>
          <h4 className="detail-head">Solo: one pin{pins.soloStale && <span className="working"> · working it out…</span>}</h4>
          {pins.solo ? (
            <>
              <PinLine label="" colorVar={PIN_1} pin={pins.solo.pin} title={pins.solo.region ? regionLabel(pins.solo.region, pins.solo.near) : undefined} places={pins.solo.places} cc={cc} />
              <dl className="kv">
                <dt>Expected score</dt><dd>{fmtInt(pins.solo.expected)}{!whole && !pins.soloStale && <span className="muted">{vs(pins.solo.expected, versus?.solo, 'hedge')}</span>}</dd>
                <dt>Typical miss</dt><dd>{fmtInt(pins.solo.miss[0])} km</dd>
              </dl>
            </>
          ) : <p className="muted">Working out the best pin…</p>}
        </div>
        <div className={`stack${pins.teamStale ? ' updating' : ''}`} style={{ gap: 8 }} aria-busy={pins.teamStale}>
          <h4 className="detail-head">Team: two pins{pins.teamStale && <span className="working"> · working it out…</span>}</h4>
          {pins.team ? (
            <>
              {pins.team.pins.map((p, i) => (
                <PinLine key={p.id} label={p.dir} colorVar={i === 0 ? PIN_1 : PIN_2} pin={p.pin} title={pinName(p)} note={coverNote(pins.team!, i as 0 | 1)} places={p.places} cc={cc} />
              ))}
              <dl className="kv">
                <dt>Expected team score</dt><dd>{fmtInt(pins.team.expected)}{!whole && !pins.teamStale && <span className="muted">{vs(pins.team.expected, versus?.team, 'team pins')}</span>}</dd>
                <dt>Typical miss</dt><dd>{fmtInt(pins.team.miss[0])} km</dd>
              </dl>
            </>
          ) : <p className="muted">Working out the best pair of pins…</p>}
        </div>
      </div>
      {whole && (
        <p className="note" style={{ marginTop: 10 }}>
          Pick the provinces you cannot rule out to see where to click then. Knowing the province every time would be worth {fmtSigned(Math.round(row.soloGain))} points
          per round solo and {fmtSigned(Math.round(row.teamGain))} in a team in {row.name}.
        </p>
      )}
    </div>
  );
}

/** A checkbox that can show "some of these". */
function TriCheckbox({ checked, mixed, onChange, label }: { checked: boolean; mixed: boolean; onChange: (on: boolean) => void; label: string }) {
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = mixed; }, [mixed]);
  return <input ref={ref} type="checkbox" checked={checked} aria-label={label} onChange={(e) => onChange(e.target.checked)} />;
}

function ProvinceList({ row, rows, selected, mode, mapLabel, onToggle, onSet, onOnly }: {
  row: CountryRow; rows: ProvinceRow[]; selected: ReadonlySet<number>; mode: Mode; mapLabel: string;
  onToggle: (k: number) => void; onSet: (ks: number[], on: boolean) => void; onOnly: (ks: number[]) => void;
}) {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>('share');
  const parents = row.cp.parents;
  const gainOf = (p: ProvinceRow) => Math.max(0, p.own[mode] - p.country[mode]);
  const q = fold(query.trim());
  const visible = rows
    .filter((p) => !q || fold(p.name).includes(q) || (p.parent >= 0 && fold(parents[p.parent]).includes(q)))
    .sort((a, b) => (sort === 'name' ? a.name.localeCompare(b.name) : sort === 'gain' ? gainOf(b) - gainOf(a) : b.share - a.share));
  const groups: { name: string | null; list: ProvinceRow[] }[] = parents.length
    ? [...parents.map((name, i) => ({ name, list: visible.filter((p) => p.parent === i) })), { name: 'Other', list: visible.filter((p) => p.parent < 0) }].filter((g) => g.list.length)
    : [{ name: null, list: visible }];
  const all = rows.map((p) => p.k);
  const pickedShare = rows.reduce((s, p) => s + (selected.has(p.k) ? p.share : 0), 0);
  const csvRows = () => [...rows].sort((a, b) => b.share - a.share).map((p) => [
    p.name, p.id, p.parent >= 0 ? parents[p.parent] : '', +(100 * p.share).toFixed(3), selected.has(p.k) ? 'yes' : '',
    Math.round(p.own.solo), Math.round(p.country.solo), Math.round(p.own.team), Math.round(p.country.team),
  ]);
  return (
    <Card
      title={`${row.name}'s provinces`}
      subtitle={`Tick the ones it could be. The gain is what each province's own best ${mode === 'team' ? 'pair of pins' : 'pin'} adds over the country hedge there: the provinces far from the country hedge are the ones worth telling apart.`}
      actions={(
        <ExportButtons
          item={{
            title: `${row.name} provinces (${mapLabel})`,
            csv: () => [{ name: `provinces ${row.cc} ${mapLabel}`, columns: ['Province', 'Region id', 'Group', 'Share of the country\'s locations (%)', 'Picked', 'Solo: own pin', 'Solo: country hedge there', 'Team: own pins', 'Team: country pins there'], rows: csvRows() }],
          }}
        />
      )}
    >
      <div className="prov-tools">
        <input className="input" type="search" placeholder={`Find a province${parents.length ? ' or group' : ''}`} value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Find a province" />
        <span className="row" style={{ gap: 6 }}>
          <button type="button" className="btn small" onClick={() => onOnly(all)}>All</button>
          <button type="button" className="btn small" onClick={() => onOnly([])}>None</button>
          <button type="button" className="btn small" onClick={() => onOnly(all.filter((k) => !selected.has(k)))}>Invert</button>
          {q && visible.length > 0 && <button type="button" className="btn small quiet" onClick={() => onSet(visible.map((p) => p.k), true)}>Pick the {fmtInt(visible.length)} found</button>}
        </span>
        <Segmented<Sort> label="Sort the provinces" value={sort} onChange={setSort} options={[{ value: 'share', label: 'By share' }, { value: 'gain', label: 'By gain' }, { value: 'name', label: 'By name' }]} />
        <span className="muted" style={{ fontSize: 13 }}>{fmtInt(selected.size)} of {fmtInt(rows.length)} picked · {pct(pickedShare)} of the locations</span>
      </div>
      <div className="prov-list" role="group" aria-label={`${row.name}'s provinces`}>
        <div className="prov-row prov-labels" aria-hidden="true">
          <span />
          <span>Province</span>
          <span className="prov-num">Share</span>
          <span className="prov-num">Gain</span>
        </div>
        {groups.map((g) => {
          const ks = g.list.map((p) => p.k);
          const on = ks.filter((k) => selected.has(k)).length;
          return (
            <div key={g.name ?? 'all'} className="prov-group">
              {g.name !== null && (
                <label className="prov-row prov-group-head">
                  <TriCheckbox checked={on > 0 && on === ks.length} mixed={on > 0 && on < ks.length} onChange={(v) => onSet(ks, v)} label={`Pick all of ${g.name}`} />
                  <span className="prov-name">{g.name}</span>
                  <span className="prov-num">{pct(g.list.reduce((s, p) => s + p.share, 0))}</span>
                  <span className="prov-num muted">{fmtInt(ks.length)}</span>
                </label>
              )}
              {g.list.map((p) => (
                <label key={p.k} className={`prov-row${selected.has(p.k) ? ' on' : ''}`}>
                  <input type="checkbox" checked={selected.has(p.k)} onChange={() => onToggle(p.k)} />
                  <span className="prov-name">{p.name}</span>
                  <span className="prov-num">{pct(p.share)}</span>
                  <span className="prov-num">{fmtSigned(Math.round(gainOf(p)))}</span>
                </label>
              ))}
            </div>
          );
        })}
        {visible.length === 0 && <p className="muted" style={{ padding: '8px 10px' }}>No province matches “{query}”.</p>}
      </div>
      <p className="note" style={{ marginTop: 10 }}>
        {fmtInt(rows.length)} provinces of {row.name} have locations on {mapLabel}{parents.length ? '; the group rows pick or drop a whole group' : ''}.
        Your picks are kept on this device for each country.
      </p>
    </Card>
  );
}

function GuideNotes({ row, guide, rows, selected, mapLabel, onOnly, onAdd }: {
  row: CountryRow; guide: CountryGuide; rows: ProvinceRow[]; selected: ReadonlySet<number>; mapLabel: string;
  onOnly: (ks: number[]) => void; onAdd: (ks: number[]) => void;
}) {
  return (
    <Card
      title={`${row.name}: how to tell the regions apart`}
      subtitle={(
        <>
          Notes to read before you pick, summarised from{' '}
          {guide.plonkit.map((slug, i) => (
            <span key={slug}>{i > 0 && (i === guide.plonkit.length - 1 ? ' and ' : ', ')}<a href={plonkitUrl(slug)} target="_blank" rel="noreferrer">Plonk It's {slug.replace(/-/g, ' ')} guide ↗</a></span>
          ))}
          , which has the photos. Each note covers some provinces; the buttons pick them for you.
        </>
      )}
    >
      <p className="guide-how">{guide.how}</p>
      <div className="group-grid">
        {guide.groups.map((group, k) => {
          const ks = provincesOf(row.cp, group.regions);
          const covered = rows.filter((p) => ks.includes(p.k)).sort((a, b) => b.share - a.share);
          const share = covered.reduce((s, p) => s + p.share, 0);
          const allIn = ks.length > 0 && ks.every((x) => selected.has(x));
          return (
            <article key={group.id} className="group-card" style={{ borderTopColor: `var(${groupColor(k)})` }}>
              <header className="group-head">
                <div style={{ minWidth: 0 }}>
                  <h3 className="group-name">{group.name}</h3>
                  <div className="muted" style={{ fontSize: 13 }}>{ks.length ? `${pct(share)} of ${row.name}'s ${mapLabel} locations, in ${fmtInt(ks.length)} province${ks.length === 1 ? '' : 's'}` : `No locations on ${mapLabel}`}</div>
                </div>
              </header>
              <h4 className="detail-head">What it looks like</h4>
              <ul className="guide-list">{group.look.map((t) => <li key={t}>{t}</li>)}</ul>
              {group.clues.length > 0 && (
                <>
                  <h4 className="detail-head">Confirm it with</h4>
                  <ul className="guide-list">{group.clues.map((t) => <li key={t}>{t}</li>)}</ul>
                </>
              )}
              {covered.length > 0 && (
                <>
                  <h4 className="detail-head">Provinces</h4>
                  <p className="group-provinces">{covered.map((p) => p.name).join(', ')}</p>
                  <div className="row" style={{ gap: 6, marginTop: 4 }}>
                    <button type="button" className="btn small" onClick={() => onOnly(ks)}>Pick only these</button>
                    <button type="button" className="btn small quiet" disabled={allIn} onClick={() => onAdd(ks)}>{allIn ? 'All picked' : 'Add them'}</button>
                  </div>
                </>
              )}
            </article>
          );
        })}
      </div>
    </Card>
  );
}
