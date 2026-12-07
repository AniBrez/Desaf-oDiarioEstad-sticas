/**
 * Hedge practice: a short game. Each round names a country; the player places one pin (solo duels)
 * or two (a team of two) and is scored on the expected round score of those pins over where the
 * map's locations fall in the country, against the best possible hedge. In province mode the round
 * also names the province (drawn as often as the map's locations are in it), and the pins are
 * scored over its locations against its own best pins. In clue mode the round gives one of the
 * region guide's clues instead: the player names the note it comes from, and the pins are scored
 * over the provinces that note covers.
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Card, DataTable, Empty, Flag, Place, Segmented, StatTile, type Column } from '../components/ui';
import { useApp } from '../data/store';
import { ExportButtons, Tiles } from '../export/ExportKit';
import { countryName, type Geo } from '../geo/geo';
import { coverNote, townLine, type CountryHedge, type HedgePin, type Hedges } from '../geo/hedges';
import { usePlaces } from '../geo/places';
import { useProvinces, type ProvinceData } from '../geo/provinces';
import { groupColor, useRegionGuide, type CountryGuide, type RegionGuide } from '../geo/regions';
import { WorldMap, type MapLabels, type MapMarker, type MapOverlay } from '../map/WorldMap';
import { compass } from '../stats/hedge';
import { isAbort, runHedge } from '../stats/hedgeJobs';
import { bestOf, cellScores, distanceKm, drawCountry, drawLocation, expectedFor, pairPins, type CellSet } from '../stats/practice';
import { describer, drawProvince, fromSolo, fromTeam, mentions, provinceTarget, provincesOf, selectionCells, selectionPoints, type Describe } from '../stats/provinces';
import { fmtInt, fmtKm, fmtPct, fmtSigned } from '../util/format';
import { href, navigate, useRoute } from '../util/hooks';
import { BANDS, MapPicker, PIN_1, PIN_2, PinLine, ScoreFormula, emphasisLabels, focusBox, pinName, useHedgeMap } from './DuelsView';

type Mode = 'solo' | 'team';
type Draw = 'map' | 'even';
type Hint = 'none' | 'coverage' | 'density';
/** What each round tells the player: the country, the country and its province, or a clue to the region. */
type Know = 'country' | 'province' | 'clue';

const YOU = '--series-7';
const LOCATION = '--critical';
const ROUND_CHOICES = ['5', '10', '20'] as const;

interface Saved {
  mode: Mode;
  rounds: number;
  draw: Draw;
  hint: Hint;
  /** City names on the map, as on GeoGuessr's. */
  labels: boolean;
  /** Chosen countries, per map. */
  picks: Record<string, string[]>;
  know: Know;
}
const STORE_KEY = 'desafio-diario:practice';
const DEFAULTS: Saved = { mode: 'team', rounds: 10, draw: 'map', hint: 'coverage', labels: true, picks: {}, know: 'country' };

function loadSaved(): Saved {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const saved: Saved = { ...DEFAULTS, ...JSON.parse(raw) };
      // The middle mode used to name a region group; it names the province now.
      if ((saved.know as string) === 'region') saved.know = 'province';
      if (!['country', 'province', 'clue'].includes(saved.know)) saved.know = 'country';
      return saved;
    }
  } catch { /* storage blocked: start from the defaults */ }
  return DEFAULTS;
}
function storeSaved(s: Saved): void {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(s)); } catch { /* a convenience only */ }
}

interface Result {
  expected: number;
  best: number;
  score: number;
  bestScore: number;
  /** Distance from each of the player's pins to the best pin it stands in for. */
  offsets: number[];
  pairing: number[];
  /** The best pins in words, for the summary: "US-W 21 km NE of Morgan; US-E 8 km W of West Frankfort". */
  bestText: string;
}
interface Round {
  cc: string;
  /** The province the round is in (province mode), as an index into the country's provinces. */
  province: number | null;
  /** The region guide note the clue is from (clue mode), as an index into the country's notes. */
  group: number | null;
  /** The clue shown instead of the region's name (clue mode). */
  clue: string | null;
  /** The note the player named (clue mode). */
  guess: number | null;
  location: HedgePin;
  pins: HedgePin[];
  result: Result | null;
}
interface Game {
  id: number;
  slug: string;
  mode: Mode;
  know: Know;
  total: number;
  options: { cc: string; weight: number }[];
  rounds: Round[];
  finished: boolean;
}

/** Countries ordered by how often they come up (on World, by how much Street View they have). */
function byFrequency(hedges: Hedges): CountryHedge[] {
  return [...hedges.countries.values()].sort((a, b) => (b.share ?? b.locations) - (a.share ?? a.locations) || a.cc.localeCompare(b.cc));
}

const bestPinsOf = (h: CountryHedge, mode: Mode): HedgePin[] => (mode === 'team' ? h.team.pins.map((p) => p.pin) : [h.solo.pin]);

/** What the province and clue modes need: the map's provinces, the region guide, and what names pins. */
interface Extra {
  provinces: ProvinceData;
  guide: RegionGuide | null;
  /** Natural Earth region id -> index in geo.regions. */
  regionIndex: Map<string, number>;
  describe: (cc: string) => Describe;
}

/** The provinces a guide note covers, as indices into the country's provinces. */
function noteProvinces(extra: Extra, cc: string, group: number): number[] {
  const cp = extra.provinces.countries.get(cc);
  const note = extra.guide?.countries.get(cc)?.groups[group];
  return cp && note ? provincesOf(cp, note.regions) : [];
}

/** The round's province (province mode) or note (clue mode), by name; null in country mode. */
function partNameOf(geo: Geo, extra: Extra | null, round: Pick<Round, 'cc' | 'province' | 'group'>): string | null {
  if (!extra) return null;
  if (round.province !== null) {
    const p = extra.provinces.countries.get(round.cc)?.provinces[round.province];
    const idx = p ? extra.regionIndex.get(p.id) : undefined;
    return idx !== undefined ? geo.regions[idx].name : p?.id ?? null;
  }
  if (round.group !== null) return extra.guide?.countries.get(round.cc)?.groups[round.group]?.name ?? null;
  return null;
}

/** A pool entry drawn by weight. */
function drawWeighted<T extends { w: number }>(pool: T[], random: () => number = Math.random): T | null {
  const total = pool.reduce((s, x) => s + x.w, 0);
  if (!(total > 0)) return null;
  let u = random() * total;
  for (const x of pool) {
    u -= x.w;
    if (u < 0) return x;
  }
  return pool[pool.length - 1];
}

/** The best pins for the provinces of a clue's note, worked out in the background when the round starts; null until then. */
function useNoteTarget(hedges: Hedges, extra: Extra | null, round: Round, whole: CountryHedge): CountryHedge | null {
  const [state, setState] = useState<{ key: string; target: CountryHedge } | null>(null);
  const ks = useMemo(() => (extra && round.group !== null ? noteProvinces(extra, round.cc, round.group) : []), [extra, round.cc, round.group]);
  const cp = extra?.provinces.countries.get(round.cc) ?? null;
  const key = cp && ks.length ? `practice:${hedges.map.slug}:${round.cc}:${ks.join(',')}` : null;
  useEffect(() => {
    if (!key || !cp || !extra) return;
    const set = selectionCells(whole, cp, new Set(ks));
    if (!set) return;
    const share = ks.reduce((s, k) => s + cp.provinces[k].share, 0);
    const points = selectionPoints(hedges, set);
    const abort = new AbortController();
    Promise.all((['solo', 'team'] as const).map((kind) => runHedge({ kind, points, scaleKm: hedges.scoreScaleKm }, { key: `${key}:${kind}`, signal: abort.signal })))
      .then(([solo, team]) => {
        const describe = extra.describe(round.cc);
        setState({
          key,
          target: {
            ...whole, cells: set.cells, weights: set.weights, share: whole.share !== null ? whole.share * share : null,
            solo: fromSolo(hedges, set, solo, describe, whole), team: fromTeam(hedges, set, team, 'Pin', describe, whole),
          },
        });
      })
      .catch((err: unknown) => { if (!isAbort(err)) setState({ key, target: whole }); });
    return () => abort.abort();
    // ks, cp and whole follow from the key.
  }, [key, hedges, extra]);
  return state && state.key === key ? state.target : null;
}

export function PracticeView() {
  const { geo, geoError } = useApp();
  const route = useRoute();
  const { maps, map, hedges, error } = useHedgeMap(route.params.get('map'));
  const { provinces } = useProvinces(hedges);
  const guide = useRegionGuide();
  // City names for naming pins, whether or not the map shows them.
  const places = usePlaces();
  const extra = useMemo<Extra | null>(() => {
    if (!provinces || !geo) return null;
    const regionIndex = new Map(geo.regions.map((r) => [r.id, r.idx]));
    return { provinces, guide, regionIndex, describe: (cc: string) => describer(geo, cc, places) };
  }, [provinces, guide, geo, places]);
  const [saved, setSaved] = useState<Saved>(loadSaved);
  const [game, setGame] = useState<Game | null>(null);
  const update = (patch: Partial<Saved>) => setSaved((s) => { const next = { ...s, ...patch }; storeSaved(next); return next; });

  // "Practise Brazil" on the Duels page arrives with ?countries=BR (and the Provinces page's with &know=province).
  const preset = route.params.get('countries');
  const presetKnow = route.params.get('know');
  useEffect(() => {
    if (!preset || !hedges) return;
    const list = preset.split(',').filter((cc) => hedges.countries.has(cc));
    const know: Know | null = presetKnow === 'region' ? 'province' : presetKnow === 'province' || presetKnow === 'clue' || presetKnow === 'country' ? presetKnow : null;
    // A link with countries opens the settings for them, even over a game in progress.
    setGame(null);
    if (list.length || know) {
      setSaved((s) => {
        const next = { ...s, ...(list.length ? { picks: { ...s.picks, [hedges.map.slug]: list } } : {}), ...(know ? { know } : {}) };
        storeSaved(next);
        return next;
      });
    }
    navigate('practice', { map: hedges.map.slug });
  }, [preset, presetKnow, hedges]);

  if (error || geoError) return <Card><Empty title="The practice data could not be loaded">{error ?? geoError}</Empty></Card>;
  if (!geo || !maps || !map || !hedges) return <Card><Empty title="Loading map data…" /></Card>;

  const picks = (saved.picks[hedges.map.slug] ?? byFrequency(hedges).slice(0, 10).map((h) => h.cc)).filter((cc) => hedges.countries.has(cc));
  const hasShares = hedges.map.slug !== 'world';
  const withProvinces = new Set(extra ? [...extra.provinces.countries.keys()].filter((cc) => hedges.countries.has(cc)) : []);
  const guided = new Set([...withProvinces].filter((cc) => extra?.guide?.countries.has(cc)));
  const know: Know = saved.know === 'province' && withProvinces.size > 0 ? 'province' : saved.know === 'clue' && guided.size > 0 ? 'clue' : 'country';
  const only = know === 'province' ? withProvinces : know === 'clue' ? guided : null;
  const playable = only ? picks.filter((cc) => only.has(cc)) : picks;

  const newRound = (options: Game['options'], previous: string | null, kind: Know): Round => {
    const cc = drawCountry(options, previous);
    const country = hedges.countries.get(cc)!;
    const cp = extra?.provinces.countries.get(cc);
    const base = { cc, province: null, group: null, clue: null, guess: null, pins: [], result: null };
    if (kind === 'province' && cp) {
      const p = drawProvince(cp);
      const set = p ? selectionCells(country, cp, new Set([p.k])) : null;
      if (p && set) return { ...base, province: p.k, location: drawLocation(hedges, set) };
    }
    const notes = kind === 'clue' && cp && extra ? extra.guide?.countries.get(cc)?.groups ?? [] : [];
    if (cp && notes.length) {
      // A note comes up as often as the map's locations are in its provinces.
      const pick = drawWeighted(notes.map((g, k) => {
        const ks = provincesOf(cp, g.regions);
        return { k, ks, w: ks.reduce((s, i) => s + cp.provinces[i].share, 0) };
      }));
      const set = pick ? selectionCells(country, cp, new Set(pick.ks)) : null;
      if (pick && set) {
        const g = notes[pick.k];
        const clues = [...g.look, ...g.clues];
        // A clue that names a province gives the answer away: use the others when there are any.
        const names = cp.provinces.map((p) => extra?.regionIndex.get(p.id)).filter((i): i is number => i !== undefined).map((i) => geo.regions[i].name);
        const fair = clues.filter((c) => !names.some((n) => mentions(c, n)));
        const pool = fair.length ? fair : clues;
        return { ...base, group: pick.k, clue: pool[Math.floor(Math.random() * pool.length)] ?? g.name, location: drawLocation(hedges, set) };
      }
    }
    return { ...base, location: drawLocation(hedges, country) };
  };
  const start = () => {
    const options = playable.map((cc) => ({ cc, weight: saved.draw === 'map' && hasShares ? hedges.countries.get(cc)!.share ?? 0 : 1 })).filter((o) => o.weight > 0);
    if (!options.length) return;
    setGame({ id: Date.now(), slug: hedges.map.slug, mode: saved.mode, know, total: saved.rounds, options, rounds: [newRound(options, null, know)], finished: false });
    window.scrollTo(0, 0);
  };

  if (game && game.slug === hedges.map.slug) {
    if (game.finished) {
      return <Summary game={game} hedges={hedges} geo={geo} extra={extra} onAgain={start} onSettings={() => setGame(null)} />;
    }
    return (
      <Play
        key={game.id}
        game={game}
        hedges={hedges}
        geo={geo}
        extra={extra}
        hint={saved.hint}
        onHint={(hint) => update({ hint })}
        cityNames={saved.labels}
        onCityNames={(labels) => update({ labels })}
        onChange={setGame}
        newRound={newRound}
      />
    );
  }

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12, alignItems: 'flex-end' }}>
        <div>
          <h2 className="page-title">Hedge practice</h2>
          <p className="page-lede" style={{ marginBottom: 0 }}>
            A short game for duels. Each round names a country: place the pin you would hedge with if you could not narrow it down any further
            (two pins in team mode, one per teammate). You score the points that pin would earn on average over the country's locations,
            against the best hedge possible. The other modes add what the landscape tells you: the round names the province (or gives a clue
            to the region) and you hedge within it.
          </p>
        </div>
        <MapPicker maps={maps} map={map} onChange={(slug) => navigate('practice', { map: slug })} />
      </div>

      <Card title={`Practise on ${hedges.map.name}`} subtitle={<>Rounds are scored like the map: <ScoreFormula scaleKm={hedges.scoreScaleKm} /> for a guess <em>d</em> away.</>}>
        <div className="row" style={{ gap: '10px 18px' }}>
          <div className="filter">
            <span className="filter-label">Duel type</span>
            <Segmented<Mode> label="Duel type" value={saved.mode} onChange={(mode) => update({ mode })} options={[{ value: 'solo', label: 'Solo (1 pin)' }, { value: 'team', label: 'Team of two (2 pins)' }]} />
          </div>
          <div className="filter">
            <span className="filter-label">Rounds</span>
            <Segmented<string> label="Rounds" value={String(saved.rounds)} onChange={(v) => update({ rounds: Number(v) })} options={ROUND_CHOICES.map((r) => ({ value: r, label: r }))} />
          </div>
          {withProvinces.size > 0 && (
            <div className="filter">
              <span className="filter-label">Each round tells you</span>
              <Segmented<Know>
                label="What each round tells you"
                value={know}
                onChange={(k) => update({ know: k })}
                options={[
                  { value: 'country', label: 'The country' },
                  { value: 'province', label: 'Country and province' },
                  ...(guided.size > 0 ? [{ value: 'clue' as const, label: 'A clue to the region' }] : []),
                ]}
              />
            </div>
          )}
          {hasShares && (
            <div className="filter">
              <span className="filter-label">Countries come up</span>
              <Segmented<Draw> label="How often countries come up" value={saved.draw} onChange={(draw) => update({ draw })} options={[{ value: 'map', label: `As often as on ${hedges.map.name}` }, { value: 'even', label: 'Evenly' }]} />
            </div>
          )}
        </div>
        <CountryPicker hedges={hedges} geo={geo} picks={only ? playable : picks} only={only} onChange={(list) => update({ picks: { ...saved.picks, [hedges.map.slug]: list } })} />
        <div className="practice-actions">
          <button type="button" className="btn primary" disabled={playable.length === 0} onClick={start}>Start: {saved.rounds} rounds</button>
          <span className="muted">
            {playable.length === 0
              ? (know === 'clue' ? 'Pick at least one country with region notes.' : 'Pick at least one country.')
              : `${fmtInt(playable.length)} ${playable.length === 1 ? 'country' : 'countries'}, ${saved.mode === 'team' ? 'two pins per round' : 'one pin per round'}${know === 'province' ? ', province named' : know === 'clue' ? ', a clue to the region' : ''}.`}
          </span>
        </div>
      </Card>

      <Card title="How the scoring works">
        <p className="note">
          The <strong>hedge score</strong> is what your pin is worth on average: the expected round score over every place on {hedges.map.name} that the country's
          locations can be, weighted by how likely each one is. It takes the luck out: a good hedge scores well even when the round lands in a corner.
          It is compared with the best hedge (the pins on the <a href={href('duels', { map: hedges.map.slug })}>Duels page</a>); the difference is roughly the
          damage a perfect hedger would gain on you per round. Each round also draws one real-looking location, to show what a single round could have scored.
        </p>
        <p className="note">
          In team mode you place both teammates' pins and the better of the two counts each round, as in team duels. The best pins are named by country and
          side (US-W and US-E): pin 1 is always the western one, or the northern one when the country splits north–south.
        </p>
        {withProvinces.size > 0 && (
          <p className="note">
            "Country and province" names the province as well (a state, province or county, drawn as often as the map's locations are in it), so you practise
            where to click once you have narrowed it down; the best pins are that province's own, as on the <a href={href('regions', { map: hedges.map.slug })}>Provinces page</a>.
            {guided.size > 0 && <> "A clue to the region" gives one of the region notes' clues instead ({fmtInt(guided.size)} countries have notes): name the region it
            points to, then hedge for its provinces.</>}
          </p>
        )}
      </Card>
    </>
  );
}

function CountryPicker({ hedges, geo, picks, only, onChange }: { hedges: Hedges; geo: Geo; picks: string[]; only: ReadonlySet<string> | null; onChange: (list: string[]) => void }) {
  const [query, setQuery] = useState('');
  const hasShares = hedges.map.slug !== 'world';
  const list = useMemo(() => byFrequency(hedges).filter((h) => !only || only.has(h.cc)).map((h) => ({ cc: h.cc, name: countryName(h.cc, geo.countries.get(h.cc)?.name), share: h.share })), [hedges, geo, only]);
  const sorted = useMemo(() => (hasShares ? list : [...list].sort((a, b) => a.name.localeCompare(b.name))), [list, hasShares]);
  const q = query.trim().toLowerCase();
  const shown = q ? sorted.filter((c) => c.name.toLowerCase().includes(q) || c.cc.toLowerCase() === q) : sorted;
  const chosen = new Set(picks);
  const top = (n: number) => list.slice(0, n).map((c) => c.cc);
  const toggle = (cc: string) => onChange(chosen.has(cc) ? picks.filter((x) => x !== cc) : [...picks, cc]);
  return (
    <fieldset className="country-picker">
      <legend>Countries to practise <span className="muted">({fmtInt(picks.length)} of {fmtInt(list.length)})</span></legend>
      <div className="row" style={{ gap: 6 }}>
        <input className="input" type="search" placeholder="Find a country" aria-label="Find a country" value={query} onChange={(e) => setQuery(e.target.value)} />
        <button type="button" className="btn small" onClick={() => onChange(top(10))}>{hasShares ? '10 most common' : '10 with most coverage'}</button>
        <button type="button" className="btn small" onClick={() => onChange(top(25))}>{hasShares ? '25 most common' : '25 with most coverage'}</button>
        <button type="button" className="btn small" onClick={() => onChange(list.map((c) => c.cc))}>All</button>
        <button type="button" className="btn small" onClick={() => onChange([])}>None</button>
        {q && shown.length > 0 && <button type="button" className="btn small" onClick={() => onChange([...new Set([...picks, ...shown.map((c) => c.cc)])])}>Add the {fmtInt(shown.length)} shown</button>}
      </div>
      <div className="chips country-chips">
        {shown.map((c) => (
          <button key={c.cc} type="button" className="chip" aria-pressed={chosen.has(c.cc)} onClick={() => toggle(c.cc)}>
            <Flag cc={c.cc} />
            {c.name}
            {c.share !== null && <span className="chip-note">{fmtPct(c.share, c.share < 0.01 ? 2 : 1)}</span>}
          </button>
        ))}
        {shown.length === 0 && <span className="muted">No country matches “{query}”.</span>}
      </div>
      {hasShares && <p className="note" style={{ marginTop: 6 }}>Percentages: share of {hedges.map.name}'s rounds in each country.</p>}
    </fieldset>
  );
}

function Play({ game, hedges, geo, extra, hint, onHint, cityNames, onCityNames, onChange, newRound }: {
  game: Game;
  hedges: Hedges;
  geo: Geo;
  extra: Extra | null;
  hint: Hint;
  onHint: (h: Hint) => void;
  cityNames: boolean;
  onCityNames: (on: boolean) => void;
  onChange: (g: Game) => void;
  newRound: (options: Game['options'], previous: string | null, know: Know) => Round;
}) {
  const [active, setActive] = useState(0);
  const nextRef = useRef<HTMLButtonElement | null>(null);
  const index = game.rounds.length - 1;
  const round = game.rounds[index];
  const whole = hedges.countries.get(round.cc)!;
  const cp = extra?.provinces.countries.get(round.cc) ?? null;
  // In province mode the round is scored over its province, against the province's own best pins ...
  const provinceHedge = useMemo(() => {
    const p = cp && round.province !== null ? cp.provinces[round.province] : null;
    return p && cp && extra ? provinceTarget(whole, hedges, cp, p, 'Pin', extra.describe(round.cc)) : null;
  }, [cp, round.province, round.cc, whole, hedges, extra]);
  // ... and in clue mode over the provinces of the clue's note, with pins worked out as the round starts.
  const noteHedge = useNoteTarget(hedges, extra, round, whole);
  const target: CountryHedge | null = round.group !== null ? noteHedge : provinceHedge ?? whole;
  const partName = partNameOf(geo, extra, round);
  const countryGuide: CountryGuide | null = round.group !== null ? extra?.guide?.countries.get(round.cc) ?? null : null;
  const clueMode = game.know === 'clue' && round.clue !== null;
  const name = countryName(round.cc, geo.countries.get(round.cc)?.name);
  const need = game.mode === 'team' ? 2 : 1;
  const result = round.result;
  const best = target ? bestPinsOf(target, game.mode) : [];
  const partIds = cp && round.province !== null ? [cp.provinces[round.province]?.id] : extra && round.group !== null && cp ? noteProvinces(extra, round.cc, round.group).map((k) => cp.provinces[k].id) : [];
  const provincesLink = href('regions', { map: hedges.map.slug, country: round.cc, ...(partIds.length ? { provinces: partIds.filter(Boolean).join(',') } : {}) });
  const done = game.rounds.filter((r) => r.result);
  const soFar = done.reduce((s, r) => s + r.result!.expected, 0);
  const soFarBest = done.reduce((s, r) => s + r.result!.best, 0);

  useEffect(() => { if (result) nextRef.current?.focus(); }, [result]);

  const setRound = (r: Round) => onChange({ ...game, rounds: [...game.rounds.slice(0, index), r] });
  const place = (p: HedgePin) => {
    if (result) return;
    const pins = [...round.pins];
    const at = Math.min(active, pins.length);
    pins[at] = p;
    setRound({ ...round, pins });
    if (need === 2 && pins.length < 2) setActive(1);
  };
  const lockIn = () => {
    if (!target || round.pins.length < need || (clueMode && round.guess === null)) return;
    const pairing = pairPins(round.pins, best);
    const cc = round.cc;
    setRound({
      ...round,
      result: {
        expected: expectedFor(hedges, target, round.pins),
        best: expectedFor(hedges, target, best),
        score: bestOf(round.location, round.pins, hedges.scoreScaleKm),
        bestScore: bestOf(round.location, best, hedges.scoreScaleKm),
        offsets: round.pins.map((p, i) => distanceKm(p, best[pairing[i]])),
        pairing,
        bestText: game.mode === 'team'
          ? target.team.pins.map((p) => `${p.id} ${townLine(p.places, cc) || p.region}`).join('; ')
          : townLine(target.solo.places, cc) || target.solo.region,
      },
    });
  };
  const next = () => {
    setActive(0);
    if (game.rounds.length >= game.total) onChange({ ...game, finished: true });
    else onChange({ ...game, rounds: [...game.rounds, newRound(game.options, round.cc, game.know)] });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const quit = () => onChange({ ...game, rounds: done, finished: true });

  const plain = useMemo(() => new Int8Array(geo.regions.length).fill(-1), [geo]);
  const overlay = useMemo<MapOverlay | null>(() => {
    if (result && target) {
      return {
        cells: target.cells,
        classes: cellScores(hedges, target, round.pins).map((s) => BANDS.findIndex((band) => s >= band.min)),
        colorVars: BANDS.map((b) => b.colorVar),
      };
    }
    if (hint === 'none') return null;
    // Clue mode: the whole country, coloured by note, so the clue can be matched to a region.
    if (clueMode && countryGuide && cp && hint === 'coverage') {
      const noteOf = new Int32Array(cp.provinces.length).fill(-1);
      countryGuide.groups.forEach((g, k) => { for (const i of provincesOf(cp, g.regions)) noteOf[i] = k; });
      const other = countryGuide.groups.length;
      return { cells: whole.cells, classes: [...cp.major].map((k) => (k >= 0 && noteOf[k] >= 0 ? noteOf[k] : other)), colorVars: [...countryGuide.groups.map((_, k) => groupColor(k)), '--duel-coverage'] };
    }
    // Before the answer, clue mode shows the whole country: the note's provinces alone would give it away.
    const shown: CellSet = clueMode || !target ? whole : target;
    if (hint === 'coverage') return { cells: shown.cells, classes: shown.cells.map(() => 0), colorVars: ['--duel-coverage'] };
    // Density: four classes by the weight of each cell (quartiles of the cells).
    const sorted = [...shown.weights].sort((a, b) => a - b);
    const cut = [0.25, 0.5, 0.75].map((q) => sorted[Math.floor(q * (sorted.length - 1))]);
    return {
      cells: shown.cells,
      classes: [...shown.weights].map((w) => (w > cut[2] ? 3 : w > cut[1] ? 2 : w > cut[0] ? 1 : 0)),
      colorVars: ['--seq-2', '--seq-3', '--seq-5', '--seq-7'],
    };
  }, [result, hint, hedges, target, round.pins, clueMode, countryGuide, cp, whole]);

  const markers = useMemo<MapMarker[]>(() => {
    const out: MapMarker[] = round.pins.map((p, i) => ({ key: `you:${i}`, cc: round.cc, ...p, colorVar: YOU, label: need === 2 ? String(i + 1) : undefined }));
    if (result && target) {
      if (game.mode === 'team') target.team.pins.forEach((p, i) => out.unshift({ key: `best:${i}`, cc: round.cc, ...p.pin, colorVar: i === 0 ? PIN_1 : PIN_2, label: p.dir }));
      else out.unshift({ key: 'best:0', cc: round.cc, ...target.solo.pin, colorVar: PIN_1 });
      out.push({ key: 'location', cc: round.cc, ...round.location, colorVar: LOCATION, hollow: true });
    }
    return out;
  }, [round, result, game.mode, target, need]);

  // Clue mode keeps the whole country in view: zooming to the note's provinces would give the answer away.
  const focus = useMemo(() => ({ key: `${game.id}:${index}`, bbox: focusBox(hedges, clueMode || !target ? whole : target) }), [game.id, index, hedges, target, whole, clueMode]);
  // City names as on GeoGuessr's map; once the round is scored, the places the best pins are remembered by in bold.
  const places = usePlaces(cityNames);
  const labels = useMemo<MapLabels | null>(() => {
    const emphasis = result && target ? emphasisLabels(game.mode === 'team' ? target.team.pins.map((p) => p.places) : [target.solo.places]) : [];
    return places || emphasis.length ? { places, emphasis } : null;
  }, [places, result, game.mode, target]);
  const instruction = result
    ? null
    : need === 2
      ? round.pins.length < 2 ? `Click the map to place pin ${round.pins.length + 1} of 2.` : `Both pins are down: click to move pin ${active + 1}, or lock in.`
      : round.pins.length === 0 ? `Click the map where you would guess, knowing only the ${round.province !== null ? 'province' : clueMode ? 'clue' : 'country'}.` : 'Click again to move it, or lock in.';

  return (
    <>
      <div className="practice-bar">
        <div>
          <div className="muted">Round {fmtInt(index + 1)} of {fmtInt(game.total)} · {hedges.map.name} · {game.mode === 'team' ? 'team of two' : 'solo'}</div>
          <h2 className="page-title" style={{ margin: 0 }}>
            <Place cc={round.cc} name={name} />
            {partName && (!clueMode || result) && <span className="practice-region"> · {partName}</span>}
          </h2>
        </div>
        <div className="row">
          {done.length > 0 && <span className="practice-score">Hedge score {fmtInt(soFar)} of {fmtInt(soFarBest)} ({fmtPct(Math.min(1, soFar / soFarBest), 1)})</span>}
          <button type="button" className="btn quiet small" onClick={quit}>End game</button>
        </div>
      </div>

      <Card
        title={result ? 'How your hedge did' : need === 2 ? 'Place both teammates\' pins' : 'Place your hedge'}
        subtitle={result ? 'Shaded by the score your pins would get if the location were there.' : instruction}
        actions={!result && need === 2 ? (
          <div className="filter">
            <span className="filter-label">Next click moves</span>
            <Segmented<string> label="Next click moves" value={String(active)} onChange={(v) => setActive(Number(v))} options={[{ value: '0', label: 'Pin 1' }, { value: '1', label: 'Pin 2' }]} />
          </div>
        ) : undefined}
      >
        {clueMode && countryGuide && (
          <div className="clue-box">
            <div><span className="filter-label">Clue</span> <q>{round.clue}</q></div>
            <div className="chips" role="group" aria-label="Which region does the clue point to?">
              {countryGuide.groups.map((g, k) => {
                const right = result && k === round.group;
                const wrong = result && k === round.guess && k !== round.group;
                return (
                  <button key={g.id} type="button" className={`chip${right ? ' right' : wrong ? ' wrong' : ''}`} aria-pressed={round.guess === k} disabled={!!result} onClick={() => setRound({ ...round, guess: k })}>
                    <span className="pin-badge small" style={{ background: `var(${groupColor(k)})` }} aria-hidden="true" />
                    {g.name}{right ? ' ✓' : wrong ? ' ✗' : ''}
                  </button>
                );
              })}
            </div>
            {!result && <div className="muted" style={{ fontSize: 13 }}>Name the region the clue points to, then place your {need === 2 ? 'pins' : 'pin'} for it.</div>}
          </div>
        )}
        <WorldMap
          geo={geo}
          level="country"
          classes={plain}
          colorVars={[]}
          paint="regions"
          markers={markers}
          overlay={overlay}
          highlight={round.cc}
          focus={focus}
          smallCountryMarkers={false}
          tooltip={() => null}
          labels={labels}
          onTapPoint={result ? undefined : place}
          ariaLabel={`Map of ${name} for placing ${need === 2 ? 'two hedge pins' : 'a hedge pin'}`}
        />
        <div className="scale-legend">
          <span className="swatch"><span className="pin-badge small" style={{ background: `var(${YOU})` }}>{need === 2 ? '1' : ''}</span>Your {need === 2 ? 'pins' : 'pin'}</span>
          {result && target && (game.mode === 'team'
            ? <><span className="swatch"><span className="pin-badge small" style={{ background: `var(${PIN_1})` }} />{target.team.pins[0].id}</span><span className="swatch"><span className="pin-badge small" style={{ background: `var(${PIN_2})` }} />{target.team.pins[1].id}</span></>
            : <span className="swatch"><span className="pin-badge small" style={{ background: `var(${PIN_1})` }} />Best hedge</span>)}
          {result && <span className="swatch"><span className="ring" style={{ borderColor: `var(${LOCATION})` }} />This round's location</span>}
          {result && BANDS.map((b) => <span className="swatch" key={b.label}><i style={{ background: `var(${b.colorVar})` }} />{b.label}</span>)}
          {!result && hint === 'coverage' && !(clueMode && countryGuide) && <span className="swatch"><i style={{ background: 'var(--duel-coverage)' }} />Where locations can be{partName && !clueMode ? ` in ${partName}` : ''}</span>}
          {!result && hint === 'coverage' && clueMode && countryGuide && <span>Coloured by region, as in the chips above.</span>}
          {!result && hint === 'density' && <span className="swatch"><i style={{ background: 'var(--seq-7)' }} />More locations<i style={{ background: 'var(--seq-2)', marginLeft: 8 }} />fewer</span>}
        </div>

        {!result ? (
          <div className="practice-actions">
            <button type="button" className="btn primary" disabled={!target || round.pins.length < need || (clueMode && round.guess === null)} onClick={lockIn}>{target ? 'Lock in' : 'Working out the best pins…'}</button>
            {round.pins.length > 0 && <button type="button" className="btn" onClick={() => { setRound({ ...round, pins: [] }); setActive(0); }}>Clear</button>}
            <div className="filter" style={{ marginLeft: 'auto' }}>
              <span className="filter-label">Help</span>
              <Segmented<Hint> label="How much of the country to show" value={hint} onChange={onHint} options={[{ value: 'none', label: 'Outline only' }, { value: 'coverage', label: 'Coverage' }, { value: 'density', label: 'Density' }]} />
            </div>
            <div className="filter">
              <span className="filter-label">City names</span>
              <Segmented<string> label="City names on the map" value={cityNames ? 'on' : 'off'} onChange={(v) => onCityNames(v === 'on')} options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]} />
            </div>
          </div>
        ) : target && (
          <RoundResult
            game={game}
            round={round}
            result={result}
            country={target}
            name={name}
            partName={partName}
            provincesLink={provincesLink}
            hedges={hedges}
            nextRef={nextRef}
            onNext={next}
            last={game.rounds.length >= game.total}
          />
        )}
      </Card>
    </>
  );
}

function RoundResult({ game, round, result, country, name, partName, provincesLink, hedges, nextRef, onNext, last }: {
  game: Game;
  round: Round;
  result: Result;
  country: CountryHedge;
  name: string;
  partName: string | null;
  provincesLink: string;
  hedges: Hedges;
  nextRef: RefObject<HTMLButtonElement | null>;
  onNext: () => void;
  last: boolean;
}) {
  const kept = Math.min(1, result.expected / result.best);
  const nearest = round.pins.reduce((d, p) => Math.min(d, distanceKm(p, round.location)), Infinity);
  return (
    <div className="practice-result">
      <div className="tiles" style={{ marginTop: 14 }}>
        <StatTile label="Your hedge" value={fmtInt(result.expected)} note={`expected points over the ${round.province !== null ? 'province\'s' : round.group !== null ? 'region\'s' : 'country\'s'} locations`} meter={kept} />
        <StatTile label="Best hedge" value={fmtInt(result.best)} note={game.mode === 'team' ? `${country.team.pins[0].id} and ${country.team.pins[1].id}` : townLine(country.solo.places, country.cc) || country.solo.region || 'one pin'} />
        <StatTile label="You kept" value={fmtPct(kept, 1)} note={result.expected >= result.best - 0.5 ? 'as good as the best hedge' : `${fmtSigned(Math.round(result.expected - result.best))} points per round on average`} />
        <StatTile label="This round's location" value={fmtInt(result.score)} note={`${fmtKm(nearest)} from your ${game.mode === 'team' ? 'nearer pin' : 'pin'}; best ${game.mode === 'team' ? 'pins' : 'pin'}: ${fmtInt(result.bestScore)}`} />
      </div>
      <div className="stack" style={{ gap: 8 }}>
        {game.mode === 'team'
          ? country.team.pins.map((p, i) => {
            const mine = result.pairing.indexOf(i);
            return (
              <PinLine
                key={p.id}
                label={p.dir}
                colorVar={i === 0 ? PIN_1 : PIN_2}
                pin={p.pin}
                title={pinName(p)}
                note={`${mine >= 0 ? `Your pin ${mine + 1} was ${fmtKm(result.offsets[mine])} away${result.offsets[mine] > 1 ? `, to the ${compass(p.pin, round.pins[mine])}` : ''}. ` : ''}${coverNote(country.team, i as 0 | 1)}.`}
                places={p.places}
                cc={country.cc}
              />
            );
          })
          : (
            <PinLine
              label=""
              colorVar={PIN_1}
              pin={country.solo.pin}
              title={`Best hedge${country.solo.region ? `: ${country.solo.near ? 'near ' : ''}${country.solo.region}` : ''}`}
              note={`Your pin was ${fmtKm(result.offsets[0])} away${result.offsets[0] > 1 ? `, to the ${compass(country.solo.pin, round.pins[0])}` : ''}.`}
              places={country.solo.places}
              cc={country.cc}
            />
          )}
      </div>
      <div className="practice-actions">
        <button ref={nextRef} type="button" className="btn primary" onClick={onNext}>{last ? 'See the results' : 'Next round'}</button>
        {partName
          ? <a className="btn quiet" href={provincesLink}>{partName} on the Provinces page</a>
          : <a className="btn quiet" href={href('duels', { map: hedges.map.slug, country: round.cc })}>{name} on the Duels page</a>}
      </div>
    </div>
  );
}

function Summary({ game, hedges, geo, extra, onAgain, onSettings }: { game: Game; hedges: Hedges; geo: Geo; extra: Extra | null; onAgain: () => void; onSettings: () => void }) {
  const rounds = game.rounds.filter((r) => r.result);
  const total = rounds.reduce((s, r) => s + r.result!.expected, 0);
  const best = rounds.reduce((s, r) => s + r.result!.best, 0);
  const located = rounds.reduce((s, r) => s + r.result!.score, 0);
  const locatedBest = rounds.reduce((s, r) => s + r.result!.bestScore, 0);
  const rows = rounds.map((r, i) => ({ i: i + 1, r, res: r.result! }));
  type Row = (typeof rows)[number];
  const worst = [...rows].sort((a, b) => (a.res.expected - a.res.best) - (b.res.expected - b.res.best))[0];
  const nameOf = (cc: string) => countryName(cc, geo.countries.get(cc)?.name);
  /** "Norway · Troms" in province mode, "Norway · North (Nordland, Troms, Finnmark)" in clue mode. */
  const placeOf = (r: Round) => { const g = partNameOf(geo, extra, r); return g ? `${nameOf(r.cc)} · ${g}` : nameOf(r.cc); };
  const clueRounds = rounds.filter((r) => r.clue !== null && r.guess !== null);
  const named = clueRounds.filter((r) => r.guess === r.group).length;
  const offBy = (res: Result) => res.offsets.reduce((a, b) => a + b, 0) / res.offsets.length;
  /** The best pins in words: "US-W 21 km NE of Morgan; US-E 8 km W of West Frankfort". */
  const bestPinsText = (r: Round) => r.result?.bestText ?? '';

  const columns: Column<Row>[] = [
    { key: 'round', header: 'Round', align: 'right', sort: (x) => x.i, render: (x) => x.i },
    { key: 'country', header: game.know === 'country' ? 'Country' : game.know === 'province' ? 'Country and province' : 'Country and region', sort: (x) => placeOf(x.r), csv: (x) => placeOf(x.r), render: (x) => <Place cc={x.r.cc} name={placeOf(x.r)} /> },
    ...(game.know === 'clue' ? [{ key: 'named', header: 'Region named', csv: (x: Row) => (x.r.guess === x.r.group ? 'right' : 'wrong'), sort: (x: Row) => Number(x.r.guess === x.r.group), render: (x: Row) => (x.r.guess === x.r.group ? '✓' : `✗ ${x.r.guess !== null ? extra?.guide?.countries.get(x.r.cc)?.groups[x.r.guess]?.name ?? '' : ''}`) }] : []),
    { key: 'code', header: 'Code', csv: (x) => x.r.cc, render: () => null },
    { key: 'yours', header: 'Your hedge', align: 'right', sort: (x) => Math.round(x.res.expected), render: (x) => fmtInt(x.res.expected) },
    { key: 'best', header: 'Best hedge', align: 'right', sort: (x) => Math.round(x.res.best), render: (x) => fmtInt(x.res.best) },
    { key: 'kept', header: 'Kept', align: 'right', sort: (x) => Math.min(1, x.res.expected / x.res.best), csv: (x) => +(100 * Math.min(1, x.res.expected / x.res.best)).toFixed(2), csvHeader: 'Kept (%)', render: (x) => fmtPct(Math.min(1, x.res.expected / x.res.best), 1) },
    { key: 'off', header: game.mode === 'team' ? 'Pins off by (avg)' : 'Pin off by', csvHeader: 'Distance to the best pin (km, average)', align: 'right', sort: (x) => Math.round(offBy(x.res)), render: (x) => fmtKm(offBy(x.res)) },
    { key: 'score', header: 'Location score', align: 'right', sort: (x) => Math.round(x.res.score), render: (x) => fmtInt(x.res.score) },
    { key: 'bestScore', header: 'Best pins there', csvHeader: 'Best pins\' score at the location', align: 'right', sort: (x) => Math.round(x.res.bestScore), render: (x) => fmtInt(x.res.bestScore) },
    { key: 'bestPins', header: game.mode === 'team' ? 'Best pins' : 'Best pin', csvHeader: game.mode === 'team' ? 'Best pins (from their towns)' : 'Best pin (from its town)', csv: (x) => bestPinsText(x.r), render: (x) => <span className="cell-town">{bestPinsText(x.r)}</span> },
    { key: 'pins', header: 'Your pins', csv: (x) => x.r.pins.map((p) => `${p.lat.toFixed(4)} ${p.lng.toFixed(4)}`).join('; '), render: () => null },
    { key: 'location', header: 'Location', csv: (x) => `${x.r.location.lat.toFixed(4)} ${x.r.location.lng.toFixed(4)}`, render: () => null },
  ];
  const shown = columns.filter((c) => c.key !== 'code' && c.key !== 'pins' && c.key !== 'location');

  return (
    <>
      <div className="practice-bar">
        <div>
          <div className="muted">{hedges.map.name} · {game.mode === 'team' ? 'team of two' : 'solo'}{game.know === 'province' ? ' · province named' : game.know === 'clue' ? ' · clues' : ''} · {fmtInt(rounds.length)} {rounds.length === 1 ? 'round' : 'rounds'}</div>
          <h2 className="page-title" style={{ margin: 0 }}>Practice results</h2>
        </div>
        <div className="row">
          <button type="button" className="btn primary" onClick={onAgain}>Play again</button>
          <button type="button" className="btn" onClick={onSettings}>Change countries or settings</button>
        </div>
      </div>
      {rounds.length === 0 ? (
        <Card><Empty title="No rounds played">Lock in at least one round to see results.</Empty></Card>
      ) : (
        <>
          <Tiles title="Practice summary">
            <StatTile label="Hedge score" value={fmtInt(total)} note={`of ${fmtInt(best)} with the best hedges`} meter={Math.min(1, total / best)} />
            <StatTile label="You kept" value={fmtPct(Math.min(1, total / best), 1)} note={`${fmtSigned(Math.round((total - best) / rounds.length))} points per round on average`} />
            <StatTile label="Location points" value={fmtInt(located)} note={`best pins: ${fmtInt(locatedBest)} (one drawn location per round)`} />
            {clueRounds.length > 0 && <StatTile label="Regions named right" value={`${fmtInt(named)} of ${fmtInt(clueRounds.length)}`} note="from the clue alone" meter={named / clueRounds.length} />}
            {worst && <StatTile label="Most to learn" value={placeOf(worst.r)} note={`${fmtSigned(Math.round(worst.res.expected - worst.res.best))} against the best hedge`} />}
          </Tiles>
          <Card
            title="Round by round"
            subtitle="Your hedge: expected points over the country's locations. Location score: what the one drawn location gave."
            actions={<ExportButtons item={{
              title: `Hedge practice on ${hedges.map.name}`,
              csv: () => [{
                name: `hedge practice ${hedges.map.slug}`,
                columns: columns.filter((c) => c.csv !== false).map((c) => c.csvHeader ?? (typeof c.header === 'string' ? c.header : c.key)),
                rows: rows.map((x) => columns.filter((c) => c.csv !== false).map((c) => (c.csv ? c.csv(x) : c.sort ? c.sort(x) : null))),
              }],
            }} />}
          >
            <DataTable rows={rows} columns={shown} rowKey={(x) => String(x.i)} initialSort={{ key: 'round', dir: 'asc' }} caption="Practice rounds" />
          </Card>
          <p className="note" style={{ marginTop: 12 }}>
            The best pins for every country are on the <a href={href('duels', { map: hedges.map.slug })}>Duels page</a>, where they can be copied or opened in Google Maps.
          </p>
        </>
      )}
    </>
  );
}
