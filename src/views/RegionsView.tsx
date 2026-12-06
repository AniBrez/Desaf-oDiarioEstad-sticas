/**
 * Region guide: for each country, the groups of regions you can tell apart from the landscape
 * (confirmed by signs, road numbers and phone codes), what gives each one away, and the best pins
 * once you know the group, alone or as a team. The guide text is summarised in our own words from
 * Plonk It's country guides, which are credited and linked.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TooltipRow } from '../charts/TimeChart';
import { Card, DataTable, Empty, Place, ScaleLegend, Segmented, StatTile, niceClassScale, pdfScale, type Column } from '../components/ui';
import { useApp } from '../data/store';
import { ExportButtons, ExportMenu, Tiles } from '../export/ExportKit';
import type { PdfLegendItem } from '../export/pdf';
import { countryName } from '../geo/geo';
import { coverNote, formatLatLng, regionLabel, townLine, citiesLine, type CountryHedge, type HedgePin, type Hedges } from '../geo/hedges';
import { mercatorX, mercatorY } from '../geo/mercator';
import { usePlaces } from '../geo/places';
import { groupColor, groupTag, plonkitUrl, useRegionHedges, type CountryGuide, type CountryRegionHedges, type GuideGroup } from '../geo/regions';
import { WorldMap, type MapLabels, type MapMarker, type MapTarget, type WorldMapHandle } from '../map/WorldMap';
import { expectedOver, groupsName, groupsShare, hedgeForCells, narrowCells, nearbyCities, type Describe } from '../stats/regions';
import { fmtInt, fmtOne, fmtPct, fmtSigned } from '../util/format';
import { href, navigate, useRoute } from '../util/hooks';
import { MapPicker, PIN_1, PIN_2, PinLine, emphasisLabels, focusBox, pinName, useHedgeMap } from './DuelsView';

type Mode = 'solo' | 'team';
type Paint = 'regions' | 'coverage';

const SEQ_VARS = ['--seq-1', '--seq-2', '--seq-3', '--seq-4', '--seq-5', '--seq-6', '--seq-7'];
/** Regions of groups left out of the current guess. */
const RULED_OUT = '--duel-coverage';

interface Row {
  cc: string;
  name: string;
  guide: CountryGuide;
  rh: CountryRegionHedges;
  hedge: CountryHedge;
  share: number | null;
  soloGain: number;
  teamGain: number;
}

type PinSet = { solo: CountryHedge['solo']; team: CountryHedge['team'] };

/** What each group's own pins gain over the country's pins in that group (scored on the same grid). */
interface GroupGain { solo: number; team: number }

const shortId = (id: string) => (id.length <= 2 ? id : id.slice(0, 2));
const pct = (share: number) => fmtPct(share, share < 0.01 ? 2 : share < 0.1 ? 1 : 0);

export function RegionsView() {
  const { geo, geoError } = useApp();
  const route = useRoute();
  const { maps, map, hedges, error } = useHedgeMap(route.params.get('map'));
  const { guide, regions, error: regionError } = useRegionHedges(hedges);
  const [mode, setMode] = useState<Mode>('team');
  const [paint, setPaint] = useState<Paint>('regions');
  const [picked, setPicked] = useState<ReadonlySet<number>>(() => new Set());
  const mapHandle = useRef<WorldMapHandle | null>(null);
  const mapCardRef = useRef<HTMLDivElement | null>(null);
  const cc = route.params.get('country');
  const places = usePlaces();

  const go = useCallback((slug: string | null, country: string | null) => {
    const params: Record<string, string> = {};
    if (slug) params.map = slug;
    if (country) params.country = country;
    navigate('regions', params);
  }, []);
  const select = useCallback((country: string | null) => go(map?.slug ?? null, country), [go, map]);
  useEffect(() => { setPicked(new Set()); }, [cc, map?.slug]);

  const rows = useMemo<Row[]>(() => {
    if (!hedges || !regions || !guide || !geo) return [];
    const out: Row[] = [];
    for (const [code, rh] of regions.countries) {
      const hedge = hedges.countries.get(code), g = guide.countries.get(code);
      if (!hedge || !g) continue;
      out.push({
        cc: code, name: countryName(code, geo.countries.get(code)?.name), guide: g, rh, hedge, share: hedge.share,
        soloGain: rh.known.solo - hedge.solo.expected, teamGain: rh.known.team - hedge.team.expected,
      });
    }
    return out;
  }, [hedges, regions, guide, geo]);
  const row = cc ? rows.find((r) => r.cc === cc) ?? null : null;
  const hasShares = !!hedges && hedges.map.slug !== 'world';

  const summary = useMemo(() => {
    if (!hedges || rows.length === 0) return null;
    const weight = (r: { share: number | null }) => (hasShares ? r.share ?? 0 : 1);
    const wSum = hasShares ? 1 : rows.length;
    const solo = rows.reduce((s, r) => s + weight(r) * r.soloGain, 0) / wSum;
    const team = rows.reduce((s, r) => s + weight(r) * r.teamGain, 0) / wSum;
    // What knowing the exact spot would add: over the whole map, or (World) over these countries.
    const all = hasShares ? [...hedges.countries.values()] : rows.map((r) => r.hedge);
    const perfect = all.reduce((s, h) => s + (hasShares ? h.share ?? 0 : 1) * (5000 - h.solo.expected), 0) / wSum;
    const covered = hasShares ? rows.reduce((s, r) => s + (r.share ?? 0), 0) : null;
    const top = [...rows].sort((a, b) => weight(b) * b.soloGain - weight(a) * a.soloGain)[0];
    return { solo, team, perfect, covered, top };
  }, [rows, hedges, hasShares]);

  // ---- Groups of the selected country -------------------------------------------------------
  const regionIndex = useMemo(() => (geo ? new Map(geo.regions.map((r) => [r.id, r.idx])) : null), [geo]);
  /** Region index -> group of the selected country. */
  const regionGroup = useMemo(() => {
    const out = new Map<number, number>();
    if (!row || !regionIndex) return out;
    row.guide.groups.forEach((g, k) => { for (const id of g.regions) { const idx = regionIndex.get(id); if (idx !== undefined) out.set(idx, k); } });
    return out;
  }, [row, regionIndex]);

  const groupGains = useMemo<GroupGain[]>(() => {
    if (!row || !hedges) return [];
    return row.rh.groups.map((g, k) => {
      const set = g.solo && g.team ? narrowCells(row.hedge, row.rh, new Set([k])) : null;
      if (!set || !g.solo || !g.team) return { solo: 0, team: 0 };
      return {
        solo: Math.max(0, expectedOver(hedges, set, [g.solo.pin]) - expectedOver(hedges, set, [row.hedge.solo.pin])),
        team: Math.max(0, expectedOver(hedges, set, g.team.pins.map((p) => p.pin)) - expectedOver(hedges, set, row.hedge.team.pins.map((p) => p.pin))),
      };
    });
  }, [row, hedges]);

  // The guess: one group's pins come with the data; a mix of groups is worked out here.
  const usable = row ? row.rh.groups.map((g, k) => (g.solo ? k : -1)).filter((k) => k >= 0) : [];
  const pickedUsable = [...picked].filter((k) => usable.includes(k)).sort((a, b) => a - b);
  const whole = pickedUsable.length === 0 || pickedUsable.length === usable.length;
  const single = !whole && pickedUsable.length === 1 ? pickedUsable[0] : null;
  const mixKey = row && hedges && !whole && single === null ? `${hedges.map.slug}:${row.cc}:${pickedUsable.join(',')}:${places ? 1 : 0}` : null;
  const [mix, setMix] = useState<{ key: string; pins: PinSet } | null>(null);
  useEffect(() => {
    if (!mixKey || !row || !hedges || !geo) return;
    let cancelled = false;
    const set = narrowCells(row.hedge, row.rh, new Set(pickedUsable));
    if (!set) return;
    const describe: Describe = (pin, covered) => {
      const idx = geo.locate(pin.lat, pin.lng, row.cc);
      const inside = idx >= 0 && geo.regionAt(mercatorX(pin.lng), mercatorY(pin.lat)) === idx;
      return { region: idx >= 0 ? geo.regions[idx].name : '', near: !inside, places: nearbyCities(pin, covered, places) };
    };
    const name = `${row.cc}-${pickedUsable.map((k) => row.guide.groups[k].id).join('+')}`;
    // Give the page a moment to show that it is working before the optimiser runs.
    const timer = setTimeout(() => {
      const pins = hedgeForCells(hedges, set, name, describe);
      if (!cancelled) setMix({ key: mixKey, pins });
    }, 30);
    return () => { cancelled = true; clearTimeout(timer); };
    // pickedUsable is derived from mixKey.
  }, [mixKey]);

  const guess = useMemo(() => {
    if (!row || !hedges) return null;
    if (whole) return { pins: { solo: row.hedge.solo, team: row.hedge.team } as PinSet, set: null, share: 1 };
    const set = narrowCells(row.hedge, row.rh, new Set(pickedUsable));
    const share = groupsShare(row.rh, new Set(pickedUsable));
    if (single !== null) {
      const g = row.rh.groups[single];
      return { pins: { solo: g.solo!, team: g.team! }, set, share };
    }
    return { pins: mix && mix.key === mixKey ? mix.pins : null, set, share };
    // pickedUsable changes with its joined form.
  }, [row, hedges, whole, single, mix, mixKey, pickedUsable.join(',')]);

  // ---- Map layers -------------------------------------------------------------------------------
  const painted = useMemo(() => {
    if (!geo || !hedges) return null;
    const classes = new Int8Array(geo.regions.length).fill(-1);
    if (row) {
      const vars = row.guide.groups.map((_, k) => groupColor(k));
      vars.push(RULED_OUT);
      for (const [idx, k] of regionGroup) classes[idx] = whole || picked.has(k) ? k : vars.length - 1;
      return { classes, colorVars: vars, scale: null };
    }
    const value = (r: Row) => (mode === 'team' ? r.teamGain : r.soloGain);
    const values = rows.map(value).sort((a, b) => a - b);
    if (values.length === 0) return { classes, colorVars: [], scale: null };
    const scale = niceClassScale(values[0], values[values.length - 1], [100, 200, 250, 500], [0, 5000], 4);
    const byCc = new Map(rows.map((r) => [r.cc, scale.classOf(value(r))]));
    for (const r of geo.regions) { const c = byCc.get(r.cc); if (c !== undefined && r.cells > 0) classes[r.idx] = c; }
    return { classes, colorVars: scale.colors.map((c) => SEQ_VARS[c]), scale };
  }, [geo, hedges, row, regionGroup, whole, picked, rows, mode]);

  const markers = useMemo<MapMarker[]>(() => {
    if (!row) return [];
    const out: MapMarker[] = [];
    if (whole && picked.size === 0) {
      row.rh.groups.forEach((g, k) => {
        if (!g.solo || !g.team) return;
        const id = shortId(row.guide.groups[k].id);
        if (mode === 'solo') out.push({ key: `g${k}`, cc: row.cc, ...g.solo.pin, colorVar: groupColor(k), label: id });
        else g.team.pins.forEach((p, i) => out.push({ key: `g${k}:${i}`, cc: row.cc, ...p.pin, colorVar: groupColor(k), label: id }));
      });
      return out;
    }
    const pins = guess?.pins;
    if (!pins) return out;
    if (mode === 'solo') out.push({ key: 'guess', cc: row.cc, ...pins.solo.pin, colorVar: PIN_1 });
    else pins.team.pins.forEach((p, i) => out.push({ key: `guess:${i}`, cc: row.cc, ...p.pin, colorVar: i === 0 ? PIN_1 : PIN_2, label: p.dir }));
    return out;
  }, [row, whole, picked, mode, guess]);

  const labels = useMemo<MapLabels>(() => {
    const pins = row && guess?.pins && !(whole && picked.size === 0) ? guess.pins : null;
    return { places, emphasis: pins ? emphasisLabels(mode === 'team' ? pins.team.pins.map((p) => p.places) : [pins.solo.places]) : [] };
  }, [places, row, guess, whole, picked, mode]);

  const focus = useMemo(() => (hedges && row
    ? { key: `${hedges.map.slug}:${row.cc}`, bbox: focusBox(hedges, row.hedge) }
    : { key: 'world', bbox: [0, mercatorY(81.5), 1, mercatorY(-57.5)] as [number, number, number, number] }), [hedges, row]);

  const toggle = useCallback((k: number) => setPicked((prev) => {
    const next = new Set(prev);
    if (next.has(k)) next.delete(k); else next.add(k);
    return next;
  }), []);
  const only = (k: number) => {
    setPicked(new Set([k]));
    mapCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const tooltip = useCallback((target: MapTarget) => {
    if (!geo || !hedges) return null;
    const name = countryName(target.cc, geo.countries.get(target.cc)?.name);
    const r = rows.find((x) => x.cc === target.cc);
    if (!row || target.cc !== row.cc) {
      if (!r) {
        return <><div className="tooltip-title"><Place cc={target.cc} name={name} /></div><div className="secondary">{hedges.countries.has(target.cc) ? 'No region guide for this country yet.' : `Not on ${hedges.map.name}.`}</div></>;
      }
      return (
        <>
          <div className="tooltip-title"><Place cc={target.cc} name={name} /></div>
          <div className="tooltip-big">{fmtSigned(mode === 'team' ? r.teamGain : r.soloGain)}</div>
          <div className="tooltip-sub">points per round from knowing the region ({mode === 'team' ? 'team of two' : 'solo'})</div>
          <TooltipRow label="Region groups" value={fmtInt(r.guide.groups.length)} />
          <TooltipRow label="Solo: country hedge → region known" value={`${fmtInt(r.hedge.solo.expected)} → ${fmtInt(r.rh.known.solo)}`} />
          <TooltipRow label="Team: country hedge → region known" value={`${fmtInt(r.hedge.team.expected)} → ${fmtInt(r.rh.known.team)}`} />
          {r.share !== null && <TooltipRow label={`Share of ${hedges.map.name} rounds`} value={pct(r.share)} />}
          <div className="tooltip-sub" style={{ margin: '6px 0 0' }}>{row ? 'Click to open its guide.' : 'Click for its region guide.'}</div>
        </>
      );
    }
    const k = regionGroup.get(target.regionIdx);
    const group = k !== undefined ? row.guide.groups[k] : null;
    const g = k !== undefined ? row.rh.groups[k] : null;
    const marker = target.marker;
    return (
      <>
        <div className="tooltip-title">{geo.regions[target.regionIdx]?.name ?? name}</div>
        {group && g ? (
          <>
            <div className="tooltip-sub"><span className="pin-badge small" style={{ background: `var(${groupColor(k!)})`, marginRight: 6 }} />{group.name}</div>
            <TooltipRow label="Share of the country's locations" value={pct(g.share)} />
            {g.solo && <TooltipRow label="Solo pin, region known" value={`${fmtInt(g.solo.expected)} (+${fmtInt(groupGains[k!]?.solo ?? 0)})`} />}
            {g.team && <TooltipRow label="Team pins, region known" value={`${fmtInt(g.team.expected)} (+${fmtInt(groupGains[k!]?.team ?? 0)})`} />}
            <div className="tooltip-sub" style={{ margin: '6px 0 0' }}>{marker ? 'A pin for this group.' : `Click to ${picked.has(k!) ? 'take it out of' : 'add it to'} your guess.`}</div>
          </>
        ) : <div className="secondary">Not in any group (no locations on {hedges.map.name}).</div>}
      </>
    );
  }, [geo, hedges, rows, row, regionGroup, mode, groupGains, picked]);

  const onPick = useCallback((t: MapTarget) => {
    if (row && t.cc === row.cc) {
      const k = regionGroup.get(t.regionIdx);
      if (k !== undefined && row.rh.groups[k].solo) toggle(k);
      return;
    }
    if (rows.some((r) => r.cc === t.cc)) select(t.cc);
  }, [row, regionGroup, rows, select, toggle]);

  // ---- Tables -----------------------------------------------------------------------------------
  const columns: Column<Row>[] = [
    { key: 'name', header: 'Country', sort: (r) => r.name, csv: (r) => r.name, render: (r) => <Place cc={r.cc} name={r.name} /> },
    { key: 'groups', header: 'Region groups', align: 'right', sort: (r) => r.guide.groups.length, render: (r) => fmtInt(r.guide.groups.length) },
    ...(hasShares ? [{ key: 'share', header: 'Share of rounds', csvHeader: 'Share of the map\'s rounds (%)', align: 'right' as const, sort: (r: Row) => r.share ?? 0, csv: (r: Row) => +(100 * (r.share ?? 0)).toFixed(3), render: (r: Row) => pct(r.share ?? 0) }] : []),
    { key: 'solo0', header: 'Solo: country only', csvHeader: 'Solo expected, country only', align: 'right', sort: (r) => Math.round(r.hedge.solo.expected), render: (r) => fmtInt(r.hedge.solo.expected) },
    { key: 'solo1', header: 'Region known', csvHeader: 'Solo expected, region known', align: 'right', sort: (r) => Math.round(r.rh.known.solo), render: (r) => fmtInt(r.rh.known.solo) },
    { key: 'soloGain', header: 'Solo gain', align: 'right', sort: (r) => Math.round(r.soloGain), render: (r) => <strong>{fmtSigned(Math.round(r.soloGain))}</strong> },
    { key: 'team0', header: 'Team: country only', csvHeader: 'Team expected, country only', align: 'right', sort: (r) => Math.round(r.hedge.team.expected), render: (r) => fmtInt(r.hedge.team.expected) },
    { key: 'team1', header: 'Region known', csvHeader: 'Team expected, region known', align: 'right', sort: (r) => Math.round(r.rh.known.team), render: (r) => fmtInt(r.rh.known.team) },
    { key: 'teamGain', header: 'Team gain', align: 'right', sort: (r) => Math.round(r.teamGain), render: (r) => <strong>{fmtSigned(Math.round(r.teamGain))}</strong> },
    ...(hasShares ? [{
      key: 'worth', header: 'Per round of the map', csvHeader: 'Solo points per round of the map', title: 'Share of rounds × solo gain: what learning this country\'s regions adds to every round of the map, on average',
      align: 'right' as const, sort: (r: Row) => +((r.share ?? 0) * r.soloGain).toFixed(2), render: (r: Row) => fmtSigned((r.share ?? 0) * r.soloGain, fmtOne),
    }] : []),
  ];

  const pinRows = () => {
    const out: (string | number)[][] = [];
    for (const r of rows) {
      r.guide.groups.forEach((group, k) => {
        const g = r.rh.groups[k];
        if (!g.solo || !g.team) return;
        const [a, b] = g.team.pins;
        out.push([
          r.name, r.cc, group.id, group.name, +(100 * g.share).toFixed(2),
          g.solo.pin.lat, g.solo.pin.lng, townLine(g.solo.places, r.cc), citiesLine(g.solo.places, r.cc), Math.round(g.solo.expected),
          a.id, a.pin.lat, a.pin.lng, townLine(a.places, r.cc), b.id, b.pin.lat, b.pin.lng, townLine(b.places, r.cc), Math.round(g.team.expected),
        ]);
      });
    }
    return out;
  };
  const pinColumns = ['Country', 'Code', 'Group', 'Group name', 'Share of the country\'s locations (%)', 'Solo lat', 'Solo lng', 'Solo pin from its town', 'Solo pin from major cities', 'Solo expected',
    'Team pin 1', 'Pin 1 lat', 'Pin 1 lng', 'Pin 1 from its town', 'Team pin 2', 'Pin 2 lat', 'Pin 2 lng', 'Pin 2 from its town', 'Team expected'];

  // ---- Render ---------------------------------------------------------------------------------
  const failure = error ?? regionError ?? geoError;
  if (failure) return <Card><Empty title="The region guide could not be loaded">{failure}</Empty></Card>;
  if (!geo || !maps || !map || !hedges || !regions || !guide || !painted) return <Card><Empty title="Loading the region guide…" /></Card>;

  const mapLabel = hedges.map.name;
  const name = row ? row.name : null;
  const options = [...rows].sort((a, b) => a.name.localeCompare(b.name));
  const missing = cc && !row ? countryName(cc, geo.countries.get(cc)?.name) : null;
  const legendItems: PdfLegendItem[] = row
    ? [...row.guide.groups.map((g, k) => ({ label: g.name, color: `var(${groupColor(k)})`, kind: 'box' as const })),
      ...(!whole ? [{ label: 'Ruled out', color: `var(${RULED_OUT})`, kind: 'box' as const }] : [])]
    : [];
  const shadeTitle = `Points per round from knowing the region (${mode === 'team' ? 'team' : 'solo'})`;

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12, alignItems: 'flex-end' }}>
        <div>
          <h2 className="page-title">Region guide: hedge on what you can see</h2>
          <p className="page-lede" style={{ marginBottom: 0 }}>
            Knowing the country is rarely the end of it: the landscape, the vegetation and a few road signs usually tell you which part of it you are in.
            For {fmtInt(rows.length)} countries this page splits the country into region groups you can tell apart, says what gives each one away,
            and gives the best pins once you know the group (or can only rule some out), for solo and team duels.
          </p>
        </div>
        <div className="row" style={{ gap: 10, alignItems: 'flex-end' }}>
          <MapPicker maps={maps} map={map} onChange={(slug) => go(slug, row?.cc ?? null)} />
          <ExportMenu />
        </div>
      </div>

      {summary && (
        <Tiles title="Summary">
          <StatTile label="Countries with a guide" value={fmtInt(rows.length)} note={summary.covered !== null ? `${fmtPct(summary.covered, 0)} of ${mapLabel}'s rounds` : `of ${fmtInt(hedges.countries.size)} with Street View`} />
          <StatTile label="Knowing the region adds" value={fmtSigned(Math.round(summary.solo))} note={hasShares ? 'points per round on the map, solo' : 'points per round, solo (average over these countries)'} />
          <StatTile label="In team duels" value={fmtSigned(Math.round(summary.team))} note={hasShares ? 'points per round on the map, two pins' : 'points per round, two pins (average)'} />
          <StatTile label="Of what is possible" value={fmtPct(summary.solo / summary.perfect, 0)} note={`knowing the exact spot would add ${fmtSigned(Math.round(summary.perfect))}${hasShares ? '' : ' in these countries'}`} />
          {summary.top && <StatTile label="Most worth learning" value={summary.top.name} note={hasShares ? `${fmtSigned((summary.top.share ?? 0) * summary.top.soloGain, fmtOne)} points per round of the map` : `${fmtSigned(Math.round(summary.top.soloGain))} points per round there`} />}
        </Tiles>
      )}

      <div ref={mapCardRef} style={{ scrollMarginTop: 12 }}>
        <Card
          title={name ? `${name}: region groups on ${mapLabel}` : `What knowing the region is worth on ${mapLabel}`}
          subtitle={row
            ? 'Click a region (or a chip below) to say it is still possible; the pins follow what you have not ruled out.'
            : 'Shaded by how much knowing the region adds per round in each country. Click a country for its guide.'}
          actions={(
            <ExportButtons
              item={{
                title: name ? `${name} region groups (${mapLabel})` : `Value of region knowledge (${mapLabel})`,
                pdf: () => {
                  const canvas = mapHandle.current?.toCanvas({ scale: 2 });
                  if (!canvas) return null;
                  return {
                    title: name ? `${name}: region groups and where to hedge on ${mapLabel}` : `What knowing the region adds per round on ${mapLabel}`,
                    subtitle: row && guess?.pins
                      ? (whole
                        ? `Each group's ${mode === 'team' ? 'pair of pins' : 'pin'} is marked with its letters.`
                        : `If it is ${groupsName(row.guide.groups, new Set(pickedUsable))}: ${mode === 'team' ? guess.pins.team.pins.map((p) => `${p.id} ${formatLatLng(p.pin)}`).join(', ') : formatLatLng(guess.pins.solo.pin)}; expected ${fmtInt(mode === 'team' ? guess.pins.team.expected : guess.pins.solo.expected)}.`)
                      : 'Expected points per round gained by knowing the region group, against the country hedge.',
                    context: `Region guide · ${mapLabel}`,
                    legend: legendItems,
                    scale: painted.scale ? pdfScale(painted.scale, (v) => fmtSigned(v), shadeTitle) : undefined,
                    graphic: { kind: 'canvas', canvas },
                  };
                },
                csv: () => [{ name: `region pins ${map.slug}${row ? ` ${row.cc}` : ''}`, columns: pinColumns, rows: row ? pinRows().filter((x) => x[1] === row.cc) : pinRows() }],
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
                <Segmented<Paint> label="Colour the regions" value={paint} onChange={setPaint} options={[{ value: 'regions', label: 'Whole regions' }, { value: 'coverage', label: 'Street View only' }]} />
              </div>
            )}
          </div>
          {missing && <p className="message" style={{ marginBottom: 12 }}>No region guide for {missing} on {mapLabel} yet. <a href={href('duels', { map: map.slug, country: cc! })}>Its country hedge is on the Duels page.</a></p>}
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
            ariaLabel={row ? `Map of ${name}'s region groups` : `Map of how much knowing the region is worth in each country on ${mapLabel}`}
          />
          {painted.scale && <ScaleLegend scale={painted.scale} format={(v) => fmtSigned(v)} title={shadeTitle} />}
          {row && (
            <GroupChips row={row} picked={picked} onToggle={toggle} onClear={() => setPicked(new Set())} mapLabel={mapLabel} />
          )}
          {row && guess && (
            <GuessPanel row={row} hedges={hedges} picked={pickedUsable} whole={whole} pins={guess.pins} set={guess.set} share={guess.share} mapLabel={mapLabel} />
          )}
          <details className="explain">
            <summary>How this works</summary>
            <p>
              A round scores 5000 × e<sup>−d / L</sup> for a guess <em>d</em> away (L = {fmtInt(hedges.scoreScaleKm)} km on {mapLabel}). Knowing only the country, the best
              you can do is the country hedge from the Duels page: the pin with the highest expected score over where the country's locations fall,
              V<sub>0</sub> = max<sub>p</sub> E[s]. Once you can tell which group of regions you are in, you click that group's own best pin, and on average
              you score V<sub>R</sub> = Σ<sub>k</sub> π<sub>k</sub> max<sub>p</sub> E[s | group k], where π<sub>k</sub> is the group's share of the country's
              locations. V<sub>R</sub> − V<sub>0</sub> is never negative: it is what reading the landscape is worth.
            </p>
            <p>
              If you can only rule some groups out, the expected score is still linear in where the location can be, so the best pin is the one for the
              mix of groups you have left: tick them above and the page works it out (single groups and whole countries are precomputed from finer data;
              mixes are optimised in your browser on a 0.25° grid). Team pins split the groups you have left between two teammates, and a team keeps its better guess.
            </p>
            <p>
              Groups are made of whole first-level regions (states, provinces, counties) so they can be drawn and counted. Each country's guide was written
              for this page in our own words from the regional clues in Plonk It's country guides (linked on each country), checked against general geography;
              the share of each group and the pins follow where {mapLabel}'s locations fall, as on the Duels page. The clues are rules of thumb, not certainties:
              when the landscape is ambiguous, keep the groups you cannot rule out.
            </p>
          </details>
        </Card>
      </div>

      {row && <CountryGuideCard row={row} hedges={hedges} mapLabel={mapLabel} gains={groupGains} onShow={only} />}

      <Card title={`Which countries are worth learning on ${mapLabel}`} subtitle={hasShares ? 'Sorted by what learning the country\'s regions adds to every round of the map, on average. Click a row for its guide.' : 'Click a row for its guide.'}>
        <DataTable
          key={map.slug}
          rows={rows}
          columns={columns}
          rowKey={(r) => r.cc}
          initialSort={hasShares ? { key: 'worth', dir: 'desc' } : { key: 'soloGain', dir: 'desc' }}
          onRowClick={(r) => { select(r.cc); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
          selectedKey={row?.cc ?? null}
          capped
          caption={`What knowing the region is worth in each country with a guide on ${mapLabel}`}
          exportTitle={`Value of region knowledge by country (${mapLabel})`}
        />
        <p className="note" style={{ marginTop: 10 }}>
          Gains are expected points per round in that country: the region-known score minus the country hedge (solo: one pin; team: two pins).
          {hasShares ? ` The last column weighs them by how often the country comes up on ${mapLabel}.` : ' On World every country counts the same, as GeoGuessr does not publish how often each comes up.'}
          {' '}Countries without a guide are small or have little regional variety: there, knowing even the exact spot would add little.
        </p>
      </Card>
    </>
  );
}

function GroupChips({ row, picked, onToggle, onClear, mapLabel }: { row: Row; picked: ReadonlySet<number>; onToggle: (k: number) => void; onClear: () => void; mapLabel: string }) {
  return (
    <div className="group-chips">
      <span className="filter-label">Still possible</span>
      <div className="chips">
        {row.guide.groups.map((g, k) => {
          const share = row.rh.groups[k]?.share ?? 0;
          const empty = !row.rh.groups[k]?.solo;
          return (
            <button key={g.id} type="button" className="chip" aria-pressed={picked.has(k)} disabled={empty} onClick={() => onToggle(k)} title={empty ? `No locations on ${mapLabel}` : undefined}>
              <span className="pin-badge small" style={{ background: `var(${groupColor(k)})` }} aria-hidden="true" />
              {g.name}
              <span className="chip-note">{empty ? 'none' : pct(share)}</span>
            </button>
          );
        })}
        {picked.size > 0 && <button type="button" className="btn quiet small" onClick={onClear}>Clear</button>}
      </div>
    </div>
  );
}

function GuessPanel({ row, hedges, picked, whole, pins, set, share, mapLabel }: {
  row: Row; hedges: Hedges; picked: number[]; whole: boolean; pins: PinSet | null;
  set: ReturnType<typeof narrowCells>; share: number; mapLabel: string;
}) {
  const cc = row.cc;
  const label = whole ? null : groupsName(row.guide.groups, new Set(picked));
  if (!pins) return <div className="duel-detail"><p className="muted">Working out the best pins for {label}…</p></div>;
  const countryPins = (m: Mode): HedgePin[] => (m === 'team' ? row.hedge.team.pins.map((p) => p.pin) : [row.hedge.solo.pin]);
  const ownPins = (m: Mode): HedgePin[] => (m === 'team' ? pins.team.pins.map((p) => p.pin) : [pins.solo.pin]);
  const gain = (m: Mode) => (set ? Math.max(0, expectedOver(hedges, set, ownPins(m)) - expectedOver(hedges, set, countryPins(m))) : 0);
  const practise = href('practice', { map: hedges.map.slug, countries: cc, know: 'region' });
  return (
    <div className="duel-detail">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h3 className="card-title" style={{ fontSize: 15 }}>
          {whole ? `Not sure of the region: ${row.name}'s country hedge` : `If it is ${label}`}
          {!whole && <span className="muted" style={{ fontWeight: 500 }}> · {pct(share)} of {row.name}'s locations</span>}
        </h3>
        <span className="row" style={{ gap: 6 }}>
          <a className="btn small" href={practise}>Practise {row.name}'s regions</a>
          <a className="btn small quiet" href={href('duels', { map: hedges.map.slug, country: cc })}>On the Duels page</a>
        </span>
      </div>
      <div className="grid two" style={{ marginTop: 10 }}>
        <div className="stack" style={{ gap: 8 }}>
          <h4 className="detail-head">Solo: one pin</h4>
          <PinLine label="" colorVar={PIN_1} pin={pins.solo.pin} title={pins.solo.region ? regionLabel(pins.solo.region, pins.solo.near) : undefined} places={pins.solo.places} cc={cc} />
          <dl className="kv">
            <dt>Expected score</dt><dd>{fmtInt(pins.solo.expected)}{!whole && <span className="muted"> ({fmtSigned(Math.round(gain('solo')))} vs the country hedge here)</span>}</dd>
          </dl>
        </div>
        <div className="stack" style={{ gap: 8 }}>
          <h4 className="detail-head">Team: two pins</h4>
          {pins.team.pins.map((p, i) => (
            <PinLine key={p.id} label={p.dir} colorVar={i === 0 ? PIN_1 : PIN_2} pin={p.pin} title={pinName(p)} note={coverNote(pins.team, i as 0 | 1)} places={p.places} cc={cc} />
          ))}
          <dl className="kv">
            <dt>Expected team score</dt><dd>{fmtInt(pins.team.expected)}{!whole && <span className="muted"> ({fmtSigned(Math.round(gain('team')))} vs the country pins here)</span>}</dd>
          </dl>
        </div>
      </div>
      {whole && (
        <p className="note" style={{ marginTop: 10 }}>
          Tick the groups you cannot rule out to see where to click then. Knowing the group every time is worth {fmtSigned(Math.round(row.soloGain))} points per round
          solo and {fmtSigned(Math.round(row.teamGain))} in a team in {row.name} on {mapLabel}.
        </p>
      )}
    </div>
  );
}

function CountryGuideCard({ row, hedges, mapLabel, gains, onShow }: { row: Row; hedges: Hedges; mapLabel: string; gains: GroupGain[]; onShow: (k: number) => void }) {
  const cc = row.cc;
  return (
    <Card
      title={`${row.name}: how to tell the regions apart`}
      subtitle={(
        <>
          Summarised from{' '}
          {row.guide.plonkit.map((slug, i) => (
            <span key={slug}>{i > 0 && (i === row.guide.plonkit.length - 1 ? ' and ' : ', ')}<a href={plonkitUrl(slug)} target="_blank" rel="noreferrer">Plonk It's {slug.replace(/-/g, ' ')} guide ↗</a></span>
          ))}
          , which has the photos.
        </>
      )}
    >
      <p className="guide-how">{row.guide.how}</p>
      <div className="group-grid">
        {row.guide.groups.map((group, k) => (
          <GroupCard key={group.id} cc={cc} k={k} group={group} row={row} hedges={hedges} mapLabel={mapLabel} gain={gains[k]} onShow={onShow} />
        ))}
      </div>
    </Card>
  );
}

function GroupCard({ cc, k, group, row, hedges, mapLabel, gain, onShow }: {
  cc: string; k: number; group: GuideGroup; row: Row; hedges: Hedges; mapLabel: string; gain: GroupGain | undefined; onShow: (k: number) => void;
}) {
  const g = row.rh.groups[k];
  const color = groupColor(k);
  return (
    <article className="group-card" style={{ borderTopColor: `var(${color})` }}>
      <header className="group-head">
        <span className="pin-badge" style={{ background: `var(${color})` }} aria-hidden="true">{shortId(group.id)}</span>
        <div style={{ minWidth: 0 }}>
          <h3 className="group-name">{group.name}</h3>
          <div className="muted" style={{ fontSize: 13 }}>{g.solo ? `${pct(g.share)} of ${row.name}'s ${mapLabel} locations · ${groupTag(cc, group)}` : `No locations on ${mapLabel}`}</div>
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
      {g.solo && g.team && (
        <>
          <h4 className="detail-head">Where to click once you know it</h4>
          <div className="stack" style={{ gap: 6 }}>
            <PinLine label={shortId(group.id)} colorVar={color} pin={g.solo.pin} title="Solo pin" places={g.solo.places} cc={cc}
              note={`${fmtInt(g.solo.expected)} expected${gain ? ` · ${fmtSigned(Math.round(gain.solo))} vs the country hedge here` : ''}`} />
            {g.team.pins.map((p, i) => (
              <PinLine key={p.id} label={p.dir} colorVar={color} pin={p.pin} title={pinName(p)} places={p.places} cc={cc} note={coverNote(g.team!, i as 0 | 1)} />
            ))}
          </div>
          <p className="group-score">
            Team of two: <strong>{fmtInt(g.team.expected)}</strong> expected{gain ? ` · ${fmtSigned(Math.round(gain.team))} vs the country's team pins here` : ''}.
            {!g.team.together && ` Pin 1 (${g.team.pins[0].id}) is the ${g.team.pins[0].dir.includes('W') ? 'western' : 'northern'} one.`}
          </p>
          <div className="row" style={{ gap: 6, marginTop: 10 }}>
            <button type="button" className="btn small" onClick={() => onShow(k)}>Show on the map</button>
            <a className="btn small quiet" href={href('practice', { map: hedges.map.slug, countries: cc, know: 'region' })}>Practise</a>
          </div>
        </>
      )}
    </article>
  );
}
