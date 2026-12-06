/**
 * A zoomable world map drawn on canvas. Regions are filled by colour class; the caller decides
 * what the classes mean. Geometry is converted to Path2D once per geodata and reused, so panning
 * and zooming only change the canvas transform.
 */
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { mesh } from 'topojson-client';
import type { GeometryCollection, GeometryObject } from 'topojson-specification';
import type { Geo } from '../geo/geo';
import { inverseMercatorX, inverseMercatorY, mercatorX, mercatorY, WORLD_VIEW } from '../geo/mercator';
import { readCssVars, useThemeVersion, useWidth } from '../util/hooks';

export interface MapTarget {
  kind: 'region' | 'country';
  regionIdx: number;
  cc: string;
  /** Key of the marker under the pointer, if any. */
  marker?: string;
}

/** A pin drawn at a fixed screen size. */
export interface MapMarker {
  key: string;
  lat: number;
  lng: number;
  cc: string;
  /** CSS custom property name for the fill, e.g. '--series-1'. */
  colorVar: string;
  /** One or two characters drawn inside the pin when zoomed in. */
  label?: string;
  /** Drawn as a ring with a dot in the middle (a location rather than a guess). */
  hollow?: boolean;
}

/** Grid cells (indices into the coverage grid) coloured by class, drawn over the regions. */
export interface MapOverlay {
  cells: ArrayLike<number>;
  classes: ArrayLike<number>;
  colorVars: string[];
}

/** A place name drawn on the map. */
export interface MapLabel {
  name: string;
  lat: number;
  lng: number;
  /** The web-map zoom level from which the place is labelled (Natural Earth's min_zoom). */
  zoom?: number;
  /** ISO 3166-1 alpha-2 of the place's country, when known. */
  cc?: string;
}

export interface MapLabels {
  /**
   * City names shown the way a web map one zoom level further in would show them, so zooming in
   * brings in smaller places; most prominent first, as that is the order they claim space.
   */
  places?: readonly MapLabel[] | null;
  /** Always shown when in view, in bold, ahead of the rest: the places a pin is remembered by. */
  emphasis?: readonly MapLabel[];
}

export interface WorldMapHandle {
  /** The current view drawn on a new canvas, `scale` times the on-screen size, optionally in light colours. */
  toCanvas(options?: { scale?: number; light?: boolean }): HTMLCanvasElement | null;
}

export interface WorldMapProps {
  geo: Geo;
  /** What a hover or click selects. */
  level: 'region' | 'country';
  /** Colour class per region: an index into `colorVars`, or -1 for plain land. */
  classes: Int8Array;
  /** CSS custom property names, one per class. */
  colorVars: string[];
  /** Locations to mark with dots. */
  points?: { lat: number; lng: number }[];
  /**
   * 'coverage' colours a region only where Street View exists (0.25 degree cells), so a huge
   * region with one covered road does not read as a huge coloured area. 'regions' fills them whole.
   */
  paint?: 'coverage' | 'regions';
  tooltip: (target: MapTarget) => ReactNode;
  onPick?: (target: MapTarget) => void;
  ariaLabel: string;
  markers?: MapMarker[];
  overlay?: MapOverlay | null;
  /** A country to keep outlined. */
  highlight?: string | null;
  /** When `key` changes the view moves to fit `bbox` ([minX, minY, maxX, maxY] in normalised Mercator). */
  focus?: { key: string; bbox: [number, number, number, number] } | null;
  /** Draw a dot for countries too small to see. Default true. */
  smallCountryMarkers?: boolean;
  handle?: Ref<WorldMapHandle>;
  /**
   * Called with the spot under a click or tap (not a drag). With it set the map is for placing
   * pins: the cursor is a crosshair, and Enter places a pin at the middle of the view.
   */
  onTapPoint?: (p: { lat: number; lng: number }) => void;
  /** Place names to draw under the markers. */
  labels?: MapLabels | null;
}

type Props = { n: string; c: string };

interface MapGeometry {
  regionPaths: Path2D[];
  /** Every region in one path: the plain land underneath the colours. */
  land: Path2D;
  countryBorders: Path2D;
  regionBorders: Path2D;
  coverage: Path2D | null;
  outlines: Map<string, Path2D>;
  /** Countries with coverage, with their centre and size, for the small-country markers. */
  countries: { cc: string; x: number; y: number; size: number; region: number }[];
}

const geometryCache = new WeakMap<Geo, MapGeometry>();

function linesToPath(lines: number[][][]): Path2D {
  const path = new Path2D();
  for (const line of lines) {
    for (let i = 0; i < line.length; i++) {
      const x = mercatorX(line[i][0]), y = mercatorY(line[i][1]);
      if (i === 0) path.moveTo(x, y); else path.lineTo(x, y);
    }
  }
  return path;
}

function getGeometry(geo: Geo): MapGeometry {
  let g = geometryCache.get(geo);
  if (g) return g;
  const regionPaths = geo.regions.map((region) => {
    const path = new Path2D();
    for (const poly of region.polygons) {
      for (const ring of poly) {
        path.moveTo(ring[0], ring[1]);
        for (let i = 2; i < ring.length; i += 2) path.lineTo(ring[i], ring[i + 1]);
        path.closePath();
      }
    }
    return path;
  });
  const land = new Path2D();
  for (const path of regionPaths) land.addPath(path);
  const object = geo.topology.objects.regions as GeometryCollection<Props>;
  const cc = (o: GeometryObject) => (o.properties as Props).c;
  const countryBorders = linesToPath(mesh(geo.topology, object, (a, b) => a === b || cc(a) !== cc(b)).coordinates);
  const regionBorders = linesToPath(mesh(geo.topology, object, (a, b) => a !== b && cc(a) === cc(b)).coordinates);
  const countries = [...geo.countries.values()].filter((c) => c.cells > 0 && c.regions.length > 0 && Number.isFinite(c.bbox[0])).map((c) => {
    const largest = c.regions.reduce((best, i) => {
      const b = geo.regions[i].bbox, bb = geo.regions[best].bbox;
      return (b[2] - b[0]) * (b[3] - b[1]) > (bb[2] - bb[0]) * (bb[3] - bb[1]) ? i : best;
    }, c.regions[0]);
    return {
      cc: c.cc,
      x: (c.bbox[0] + c.bbox[2]) / 2,
      y: (c.bbox[1] + c.bbox[3]) / 2,
      size: Math.max(c.bbox[2] - c.bbox[0], c.bbox[3] - c.bbox[1]),
      region: largest,
    };
  });
  g = { regionPaths, land, countryBorders, regionBorders, coverage: null, outlines: new Map(), countries };
  geometryCache.set(geo, g);
  return g;
}

/** Cells are drawn a hair larger than they are so neighbours leave no seams between them. */
const PAD = 0.00002;

function coveragePath(geo: Geo, g: MapGeometry): Path2D {
  if (g.coverage) return g.coverage;
  const path = new Path2D();
  const { cols, rows, cellDeg, bits } = geo.grid;
  const has = (cell: number) => (bits[cell >> 3] & (1 << (cell & 7))) !== 0;
  for (let row = 0; row < rows; row++) {
    const south = -90 + row * cellDeg;
    if (south + cellDeg < WORLD_VIEW.south || south > WORLD_VIEW.north) continue;
    const y0 = mercatorY(south + cellDeg), y1 = mercatorY(south);
    for (let col = 0; col < cols; col++) {
      if (!has(row * cols + col)) continue;
      let end = col;
      while (end + 1 < cols && has(row * cols + end + 1)) end++;
      path.rect(col / cols - PAD, y0 - PAD, (end - col + 1) / cols + 2 * PAD, y1 - y0 + 2 * PAD);
      col = end;
    }
  }
  g.coverage = path;
  return path;
}

function outlineOf(geo: Geo, g: MapGeometry, cc: string): Path2D {
  let path = g.outlines.get(cc);
  if (!path) {
    const object = geo.topology.objects.regions as GeometryCollection<Props>;
    const inside = (o: GeometryObject) => (o.properties as Props).c === cc;
    path = linesToPath(mesh(geo.topology, object, (a, b) => (a === b ? inside(a) : inside(a) !== inside(b))).coordinates);
    g.outlines.set(cc, path);
  }
  return path;
}

const CHROME_VARS = ['--map-water', '--map-land', '--map-line', '--map-line-soft', '--map-point', '--map-point-ring', '--ink'] as const;
const ASPECT = WORLD_VIEW.bottom - WORLD_VIEW.top;
const MAX_ZOOM = 48;
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

interface View { k: number; cx: number; cy: number }
const HOME: View = { k: 1, cx: 0.5, cy: (WORLD_VIEW.top + WORLD_VIEW.bottom) / 2 };

function cellsPath(geo: Geo, cells: number[]): Path2D {
  const path = new Path2D();
  const { cols, cellDeg } = geo.grid;
  for (const cell of cells) {
    const row = Math.floor(cell / cols), col = cell % cols;
    const south = -90 + row * cellDeg;
    const y0 = mercatorY(south + cellDeg), y1 = mercatorY(south);
    path.rect(col / cols - PAD, y0 - PAD, 1 / cols + 2 * PAD, y1 - y0 + 2 * PAD);
  }
  return path;
}

const markerRadius = (k: number): number => (k >= 2.5 ? 9 : 6);

interface PreparedLabel { name: string; x: number; y: number; zoom: number }
type Box = [number, number, number, number];
const LABEL_FONT = '500 11px system-ui, -apple-system, "Segoe UI", sans-serif';
const EMPHASIS_FONT = '700 12px system-ui, -apple-system, "Segoe UI", sans-serif';
const textWidths = new Map<string, number>();
const overlaps = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/**
 * Draws place names in screen space: emphasised ones first (each tries four sides of its dot, then
 * the same sides clear of a marker on top of it), then the rest by prominence, each to the right or
 * left of its dot, skipping any whose dot or name would overlap one already placed or a marker in
 * `avoid` (boxes `markerReach` pixels around each marker).
 */
function drawLabels(
  ctx: CanvasRenderingContext2D, emphasis: PreparedLabel[], places: PreparedLabel[],
  s: number, ox: number, oy: number, w: number, h: number,
  colors: { ink: string; soft: string; halo: string }, avoid: Box[], markerReach: number,
) {
  // A web map at the same scale would be at zoom log2(s / 256); show what one level further in shows.
  const zoom = Math.log2(s / 256) + 1;
  const placed: Box[] = [];
  const free = (b: Box, others: Box[]) => b[0] >= 2 && b[1] >= 2 && b[2] <= w - 2 && b[3] <= h - 2
    && !placed.some((p) => overlaps(p, b)) && !others.some((p) => overlaps(p, b));
  const widthOf = (font: string, text: string) => {
    const key = `${font}|${text}`;
    let tw = textWidths.get(key);
    if (tw === undefined) { ctx.font = font; tw = ctx.measureText(text).width; textWidths.set(key, tw); }
    return tw;
  };
  const toDraw: { name: string; px: number; py: number; tx: number; ty: number; bold: boolean }[] = [];
  const place = (l: PreparedLabel, bold: boolean) => {
    const px = l.x * s + ox, py = l.y * s + oy;
    if (px < -40 || py < -20 || px > w + 40 || py > h + 20) return;
    const dot: Box = [px - 3, py - 3, px + 3, py + 3];
    // A plain dot on top of a name or dot already placed (the same city in bold, say) is left out.
    if (!bold && placed.some((p) => overlaps(p, dot))) return;
    const font = bold ? EMPHASIS_FONT : LABEL_FONT;
    const tw = widthOf(font, l.name), th = bold ? 14 : 13;
    const sides: [number, number][] = [];
    for (const gap of bold ? [6, markerReach + 6, 2 * markerReach + 6] : [5]) {
      sides.push([px + gap, py - th / 2], [px - gap - tw, py - th / 2]);
      if (bold) sides.push([px - tw / 2, py - gap - th], [px - tw / 2, py + gap]);
    }
    for (const [tx, ty] of sides) {
      const box: Box = [tx - 2, ty - 1, tx + tw + 2, ty + th + 1];
      if (free(box, avoid)) {
        placed.push(box, dot);
        toDraw.push({ name: l.name, px, py, tx, ty: ty + th / 2, bold });
        return;
      }
    }
    if (bold) {
      // A name a pin is remembered by is drawn even when crowded: clear of a marker on its dot, if not of everything.
      const [tx, ty] = sides[4];
      placed.push([tx - 2, ty - 1, tx + tw + 2, ty + th + 1], dot);
      toDraw.push({ name: l.name, px, py, tx, ty: ty + th / 2, bold });
    }
  };
  for (const l of emphasis) place(l, true);
  // Dots of the places named in bold keep plain labels away too.
  for (const l of places) if (Math.round(l.zoom) <= zoom) place(l, false);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  for (const pass of [false, true]) {
    for (const d of toDraw) {
      if (d.bold !== pass) continue;
      ctx.beginPath();
      ctx.arc(d.px, d.py, d.bold ? 3 : 2.2, 0, 2 * Math.PI);
      ctx.fillStyle = d.bold ? colors.ink : colors.soft;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = colors.halo;
      ctx.stroke();
      ctx.font = d.bold ? EMPHASIS_FONT : LABEL_FONT;
      ctx.lineWidth = 3;
      ctx.strokeText(d.name, d.tx, d.ty);
      ctx.fillStyle = d.bold ? colors.ink : colors.soft;
      ctx.fillText(d.name, d.tx, d.ty);
    }
  }
}

export function WorldMap({
  geo, level, classes, colorVars, points, paint = 'coverage', tooltip, onPick, ariaLabel,
  markers, overlay, highlight, focus, smallCountryMarkers = true, handle, onTapPoint, labels,
}: WorldMapProps) {
  const [containerRef, width] = useWidth<HTMLDivElement>();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const layerRef = useRef<HTMLCanvasElement | null>(null);
  const view = useRef<View>({ ...HOME });
  const frame = useRef(0);
  const [hover, setHover] = useState<{ target: MapTarget; x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const hintTimer = useRef(0);
  const showHint = useCallback((text: string) => {
    setHint(text);
    window.clearTimeout(hintTimer.current);
    hintTimer.current = window.setTimeout(() => setHint(null), 1600);
  }, []);
  const themeVersion = useThemeVersion();
  const geometry = useMemo(() => getGeometry(geo), [geo]);
  const height = Math.round(Math.max(240, Math.min(640, width * ASPECT)));

  // One combined path per colour class: a handful of fills per frame instead of thousands.
  const batches = useMemo(() => {
    const byClass = new Map<number, Path2D>();
    for (let i = 0; i < geo.regions.length; i++) {
      const c = classes[i] ?? -1;
      let path = byClass.get(c);
      if (!path) byClass.set(c, path = new Path2D());
      path.addPath(geometry.regionPaths[i]);
    }
    return byClass;
  }, [geo, geometry, classes]);

  const overlayBatches = useMemo(() => {
    if (!overlay) return null;
    const byClass = new Map<number, number[]>();
    for (let i = 0; i < overlay.cells.length; i++) {
      const c = overlay.classes[i];
      let list = byClass.get(c);
      if (!list) byClass.set(c, list = []);
      list.push(overlay.cells[i]);
    }
    return [...byClass.entries()].map(([c, cells]) => ({ c, path: cellsPath(geo, cells) }));
  }, [geo, overlay]);

  const preparedLabels = useMemo(() => {
    if (!labels) return null;
    const prepare = (list: readonly MapLabel[] | null | undefined) => (list ?? []).map((l) => ({ name: l.name, x: mercatorX(l.lng), y: mercatorY(l.lat), zoom: l.zoom ?? 0 }));
    return { emphasis: prepare(labels.emphasis), places: prepare(labels.places) };
  }, [labels]);

  const scale = useCallback(() => Math.min(width, height / ASPECT) * view.current.k, [width, height]);

  const clampView = useCallback(() => {
    const v = view.current;
    v.k = Math.max(1, Math.min(MAX_ZOOM, v.k));
    const s = Math.min(width, height / ASPECT) * v.k;
    const hw = width / (2 * s), hh = height / (2 * s);
    v.cx = 2 * hw >= 1 ? 0.5 : Math.max(hw, Math.min(1 - hw, v.cx));
    v.cy = 2 * hh >= ASPECT ? HOME.cy : Math.max(WORLD_VIEW.top + hh, Math.min(WORLD_VIEW.bottom - hh, v.cy));
  }, [width, height]);

  /** Paints the map with the given view onto any canvas (the screen, or an export). */
  const render = useCallback((canvas: HTMLCanvasElement, layerCanvas: HTMLCanvasElement, w: number, h: number, dpr: number, v: View, varsFrom: Element, active: MapTarget | null) => {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const chrome = readCssVars(varsFrom, CHROME_VARS);
    const palette = readCssVars(varsFrom, [...colorVars, ...(overlay?.colorVars ?? []), ...(markers ?? []).map((m) => m.colorVar), '--surface', '--ink-2']);
    const s = Math.min(w, h / ASPECT) * v.k;
    const ox = w / 2 - v.cx * s, oy = h / 2 - v.cy * s;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = chrome['--map-water'];
    ctx.fillRect(0, 0, w, h);

    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * ox, dpr * oy);
    ctx.fillStyle = chrome['--map-land'];
    ctx.fill(geometry.land, 'evenodd');
    if (paint === 'coverage') {
      // Colours go on a separate layer that is then cut down to the covered cells.
      if (layerCanvas.width !== canvas.width || layerCanvas.height !== canvas.height) {
        layerCanvas.width = canvas.width;
        layerCanvas.height = canvas.height;
      }
      const lc = layerCanvas.getContext('2d')!;
      lc.setTransform(1, 0, 0, 1, 0, 0);
      lc.globalCompositeOperation = 'source-over';
      lc.clearRect(0, 0, layerCanvas.width, layerCanvas.height);
      lc.setTransform(dpr * s, 0, 0, dpr * s, dpr * ox, dpr * oy);
      for (const [c, path] of batches) {
        if (c < 0) continue;
        lc.fillStyle = palette[colorVars[c]] || chrome['--map-land'];
        lc.fill(path, 'evenodd');
      }
      lc.globalCompositeOperation = 'destination-in';
      lc.fillStyle = '#000';
      lc.fill(coveragePath(geo, geometry));
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(layerCanvas, 0, 0);
      ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * ox, dpr * oy);
    } else {
      for (const [c, path] of batches) {
        if (c < 0) continue;
        ctx.fillStyle = palette[colorVars[c]] || chrome['--map-land'];
        ctx.fill(path, 'evenodd');
      }
    }
    if (overlay && overlayBatches) {
      for (const { c, path } of overlayBatches) {
        ctx.fillStyle = palette[overlay.colorVars[c]] || chrome['--map-land'];
        ctx.fill(path);
      }
    }
    if (level === 'region' && v.k >= 2.2) {
      ctx.lineWidth = 0.6 / s;
      ctx.strokeStyle = chrome['--map-line-soft'];
      ctx.stroke(geometry.regionBorders);
    }
    ctx.lineWidth = 0.75 / s;
    ctx.strokeStyle = chrome['--map-line'];
    ctx.stroke(geometry.countryBorders);

    ctx.lineJoin = 'round';
    if (highlight) {
      ctx.lineWidth = 2 / s;
      ctx.strokeStyle = chrome['--ink'];
      ctx.stroke(outlineOf(geo, geometry, highlight));
    }
    if (active && !(highlight && active.kind === 'country' && active.cc === highlight)) {
      ctx.lineWidth = 2 / s;
      ctx.strokeStyle = chrome['--ink'];
      ctx.stroke(active.kind === 'country' ? outlineOf(geo, geometry, active.cc) : geometry.regionPaths[active.regionIdx]);
    }

    // Screen-space layers: dots and markers keep their size whatever the zoom.
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (smallCountryMarkers) {
      const markerBelow = Math.min(7, s * 0.005);
      for (const c of geometry.countries) {
        if (c.size * s >= markerBelow) continue;
        const cls = classes[c.region] ?? -1;
        const px = c.x * s + ox, py = c.y * s + oy;
        if (px < -6 || py < -6 || px > w + 6 || py > h + 6) continue;
        ctx.beginPath();
        ctx.arc(px, py, 3.5, 0, 2 * Math.PI);
        ctx.fillStyle = cls >= 0 ? palette[colorVars[cls]] || chrome['--map-land'] : chrome['--map-land'];
        ctx.fill();
        ctx.lineWidth = active && active.cc === c.cc ? 2 : 1;
        ctx.strokeStyle = active && active.cc === c.cc ? chrome['--ink'] : chrome['--map-line'];
        ctx.stroke();
      }
    }
    if (points && points.length > 0) {
      // Dots stay small on small maps, or a few thousand of them would hide everything else.
      const r = v.k >= 6 ? 3.2 : v.k >= 2.5 ? 2.6 : Math.max(0.9, Math.min(2, s / 520));
      ctx.fillStyle = chrome['--map-point'];
      ctx.strokeStyle = chrome['--map-point-ring'];
      ctx.lineWidth = 0.75;
      for (const p of points) {
        const px = mercatorX(p.lng) * s + ox, py = mercatorY(p.lat) * s + oy;
        if (px < -4 || py < -4 || px > w + 4 || py > h + 4) continue;
        ctx.beginPath();
        ctx.arc(px, py, r, 0, 2 * Math.PI);
        ctx.fill();
        if (v.k >= 2.5) ctx.stroke();
      }
    }
    if (preparedLabels) {
      const r = markerRadius(v.k) + 3;
      const avoid: Box[] = (markers ?? []).map((m) => {
        const px = mercatorX(m.lng) * s + ox, py = mercatorY(m.lat) * s + oy;
        return [px - r, py - r, px + r, py + r];
      });
      drawLabels(ctx, preparedLabels.emphasis, preparedLabels.places, s, ox, oy, w, h,
        { ink: chrome['--ink'], soft: palette['--ink-2'] || chrome['--ink'], halo: palette['--surface'] || '#fff' }, avoid, r);
    }
    if (markers && markers.length > 0) {
      const r = markerRadius(v.k);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `700 ${Math.round(r * 1.15)}px system-ui, -apple-system, "Segoe UI", sans-serif`;
      // The hovered pin and the selected country's pins go on top.
      const order = [...markers].sort((a, b) => Number(a.cc === highlight || a.key === active?.marker) - Number(b.cc === highlight || b.key === active?.marker));
      for (const m of order) {
        const px = mercatorX(m.lng) * s + ox, py = mercatorY(m.lat) * s + oy;
        if (px < -r || py < -r || px > w + r || py > h + r) continue;
        const big = m.key === active?.marker || m.cc === highlight;
        // With a country selected, the other countries' pins step back.
        const faded = !!highlight && m.cc !== highlight && m.key !== active?.marker;
        const rr = big ? r + 2 : faded ? Math.min(r, 5) : r;
        ctx.globalAlpha = faded ? 0.4 : 1;
        if (m.hollow) {
          ctx.beginPath();
          ctx.arc(px, py, rr, 0, 2 * Math.PI);
          ctx.lineWidth = 5;
          ctx.strokeStyle = palette['--surface'] || '#fff';
          ctx.stroke();
          ctx.lineWidth = 3;
          ctx.strokeStyle = palette[m.colorVar] || chrome['--ink'];
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(px, py, 2.5, 0, 2 * Math.PI);
          ctx.fillStyle = palette[m.colorVar] || chrome['--ink'];
          ctx.fill();
          continue;
        }
        ctx.beginPath();
        ctx.arc(px, py, rr, 0, 2 * Math.PI);
        ctx.fillStyle = palette[m.colorVar] || chrome['--ink'];
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = big ? chrome['--ink'] : palette['--surface'] || '#fff';
        ctx.stroke();
        if (m.label && rr >= 9) {
          ctx.fillStyle = '#ffffff';
          ctx.fillText(m.label, px, py + 0.5);
        }
      }
      ctx.globalAlpha = 1;
    }
  }, [colorVars, overlay, overlayBatches, markers, geometry, paint, batches, geo, level, highlight, smallCountryMarkers, classes, points, preparedLabels]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current, container = containerRef.current;
    if (!canvas || !container || width === 0) return;
    const layer = (layerRef.current ??= document.createElement('canvas'));
    render(canvas, layer, width, height, Math.min(window.devicePixelRatio || 1, 2.5), view.current, container, hover?.target ?? null);
  }, [render, width, height, containerRef, hover]);

  useImperativeHandle(handle, () => ({
    toCanvas({ scale: factor = 2, light = true } = {}) {
      const container = containerRef.current;
      if (!container || width === 0) return null;
      // Colours come from a temporary element in the light theme, whatever the page shows.
      const scope = document.createElement('div');
      scope.className = light ? 'light-scope map' : 'map';
      scope.style.cssText = 'position:absolute;left:-9999px;top:0;width:1px;height:1px';
      (light ? document.body : container).appendChild(scope);
      try {
        const canvas = document.createElement('canvas');
        render(canvas, document.createElement('canvas'), width, height, factor, view.current, scope, null);
        return canvas;
      } finally {
        scope.remove();
      }
    },
  }), [render, width, height, containerRef]);

  const schedule = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(draw);
  }, [draw]);

  useEffect(() => {
    clampView();
    draw();
    return () => cancelAnimationFrame(frame.current);
  }, [draw, clampView, themeVersion]);

  const focusKey = focus?.key ?? null;
  useEffect(() => {
    if (!focus || width === 0) return;
    const [x0, y0, x1, y1] = focus.bbox;
    const base = Math.min(width, height / ASPECT);
    const k = 0.8 * Math.min(width / Math.max(1e-6, (x1 - x0) * base), height / Math.max(1e-6, (y1 - y0) * base));
    view.current = { k: Math.max(1, Math.min(MAX_ZOOM, k)), cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
    clampView();
    schedule();
    // Only when the focus itself changes, not on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusKey, width === 0]);

  // ---- Hit testing ------------------------------------------------------------------------
  const targetAt = useCallback((px: number, py: number): MapTarget | null => {
    const v = view.current;
    const s = scale();
    const ox = width / 2 - v.cx * s, oy = height / 2 - v.cy * s;
    if (markers && markers.length > 0) {
      const reach = (markerRadius(v.k) + 5) ** 2;
      let best: MapMarker | null = null, bestD = reach;
      for (const m of markers) {
        const dx = mercatorX(m.lng) * s + ox - px, dy = mercatorY(m.lat) * s + oy - py;
        const d = dx * dx + dy * dy;
        if (d <= bestD) { bestD = d; best = m; }
      }
      if (best) return { kind: level, regionIdx: geo.countries.get(best.cc)?.regions[0] ?? -1, cc: best.cc, marker: best.key };
    }
    if (smallCountryMarkers) {
      const markerBelow = Math.min(7, s * 0.005);
      for (const c of geometry.countries) {
        if (c.size * s >= markerBelow) continue;
        const dx = c.x * s + ox - px, dy = c.y * s + oy - py;
        if (dx * dx + dy * dy <= 81) return { kind: level, regionIdx: c.region, cc: c.cc };
      }
    }
    const idx = geo.regionAt((px - ox) / s, (py - oy) / s);
    return idx >= 0 ? { kind: level, regionIdx: idx, cc: geo.regions[idx].cc } : null;
  }, [geo, geometry, level, scale, width, height, markers, smallCountryMarkers]);

  /** The spot under a point of the canvas. */
  const pointAt = useCallback((px: number, py: number) => {
    const v = view.current;
    const s = scale();
    const x = v.cx + (px - width / 2) / s, y = v.cy + (py - height / 2) / s;
    const lng = ((((inverseMercatorX(x) + 180) % 360) + 360) % 360) - 180;
    return { lat: inverseMercatorY(y), lng };
  }, [scale, width, height]);

  const zoomAt = useCallback((factor: number, px = width / 2, py = height / 2) => {
    const v = view.current;
    const before = scale();
    const wx = v.cx + (px - width / 2) / before, wy = v.cy + (py - height / 2) / before;
    v.k = Math.max(1, Math.min(MAX_ZOOM, v.k * factor));
    const after = scale();
    v.cx = wx - (px - width / 2) / after;
    v.cy = wy - (py - height / 2) / after;
    clampView();
    schedule();
  }, [width, height, scale, clampView, schedule]);

  // ---- Wheel: zoom only with Ctrl/Cmd (or a trackpad pinch), so the page still scrolls -------
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) {
        showHint(`Hold ${isMac ? '⌘' : 'Ctrl'} and scroll to zoom`);
        return;
      }
      event.preventDefault();
      const box = el.getBoundingClientRect();
      zoomAt(Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.0035)), event.clientX - box.left, event.clientY - box.top);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => { el.removeEventListener('wheel', onWheel); window.clearTimeout(hintTimer.current); };
  }, [containerRef, zoomAt, showHint]);

  // ---- Pointer: drag to pan, two fingers to pinch, hover/tap for the tooltip -----------------
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ moved: boolean; pinch: number | null }>({ moved: false, pinch: null });

  const local = (event: React.PointerEvent) => {
    const box = containerRef.current!.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const p = local(event);
    pointers.current.set(event.pointerId, p);
    gesture.current.moved = false;
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      gesture.current.pinch = Math.hypot(a.x - b.x, a.y - b.y);
    }
    if (event.pointerType !== 'touch' || pointers.current.size === 2) {
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragging(true);
    }
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const p = local(event);
    const prev = pointers.current.get(event.pointerId);
    if (prev && (event.pointerType !== 'touch' || pointers.current.size === 2)) {
      const v = view.current;
      const s = scale();
      if (pointers.current.size === 2) {
        pointers.current.set(event.pointerId, p);
        const [a, b] = [...pointers.current.values()];
        const distance = Math.hypot(a.x - b.x, a.y - b.y);
        if (gesture.current.pinch) zoomAt(distance / gesture.current.pinch, (a.x + b.x) / 2, (a.y + b.y) / 2);
        gesture.current.pinch = distance;
        gesture.current.moved = true;
        return;
      }
      const dx = p.x - prev.x, dy = p.y - prev.y;
      if (Math.abs(dx) + Math.abs(dy) > 0) {
        if (Math.hypot(dx, dy) > 2) gesture.current.moved = true;
        v.cx -= dx / s;
        v.cy -= dy / s;
        clampView();
        pointers.current.set(event.pointerId, p);
        if (hover) setHover(null);
        schedule();
      }
      return;
    }
    if (prev) {
      // One finger is left to the page for scrolling; say how to move the map instead.
      if (Math.abs(p.x - prev.x) > 14 && Math.abs(p.x - prev.x) > Math.abs(p.y - prev.y)) {
        gesture.current.moved = true;
        showHint('Use two fingers to move the map');
      }
      return;
    }
    const target = targetAt(p.x, p.y);
    setHover((h) => {
      if (!target) return h ? null : h;
      if (h && h.target.regionIdx === target.regionIdx && h.target.kind === target.kind && h.target.marker === target.marker && Math.abs(h.x - p.x) < 2 && Math.abs(h.y - p.y) < 2) return h;
      return { target, x: p.x, y: p.y };
    });
  };

  const onPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const p = local(event);
    const wasTap = pointers.current.has(event.pointerId) && !gesture.current.moved && pointers.current.size === 1;
    pointers.current.delete(event.pointerId);
    if (pointers.current.size < 2) gesture.current.pinch = null;
    if (pointers.current.size === 0) setDragging(false);
    if (wasTap && onTapPoint) {
      onTapPoint(pointAt(p.x, p.y));
      return;
    }
    if (wasTap) {
      const target = targetAt(p.x, p.y);
      setHover(target ? { target, x: p.x, y: p.y } : null);
      if (target && onPick) onPick(target);
    }
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    const v = view.current;
    const step = 60 / scale();
    switch (event.key) {
      case '+': case '=': zoomAt(1.6); break;
      case '-': case '_': zoomAt(1 / 1.6); break;
      case '0': view.current = { ...HOME }; clampView(); schedule(); break;
      case 'ArrowLeft': v.cx -= step; clampView(); schedule(); break;
      case 'ArrowRight': v.cx += step; clampView(); schedule(); break;
      case 'ArrowUp': v.cy -= step; clampView(); schedule(); break;
      case 'ArrowDown': v.cy += step; clampView(); schedule(); break;
      case 'Enter': case ' ':
        if (!onTapPoint) return;
        onTapPoint(pointAt(width / 2, height / 2));
        break;
      default: return;
    }
    event.preventDefault();
  };

  const content = hover ? tooltip(hover.target) : null;
  const flipX = hover ? hover.x > width - 290 : false;
  const flipY = hover ? hover.y > height - 220 : false;

  return (
    <div
      ref={containerRef}
      className={`map${dragging ? ' dragging' : ''}${onTapPoint ? ' placing' : ''}`}
      style={{ height: width ? height : 320 }}
      tabIndex={0}
      role="application"
      aria-label={onTapPoint
        ? `${ariaLabel}. Click or tap to place a pin. With the keyboard: arrow keys move the map, plus and minus zoom, Enter places a pin at the centre.`
        : `${ariaLabel}. Drag to pan, use plus and minus to zoom, arrow keys to move. The same data is available as a table.`}
      onKeyDown={onKeyDown}
      onPointerLeave={() => { if (!dragging) setHover(null); }}
    >
      <canvas
        ref={canvasRef}
        style={{ height }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={(e) => { const box = containerRef.current!.getBoundingClientRect(); zoomAt(2, e.clientX - box.left, e.clientY - box.top); }}
      />
      <div className="map-controls">
        <button type="button" aria-label="Zoom in" onClick={() => zoomAt(1.8)}>+</button>
        <button type="button" aria-label="Zoom out" onClick={() => zoomAt(1 / 1.8)}>−</button>
        <button type="button" aria-label="Show the whole world" onClick={() => { view.current = { ...HOME }; clampView(); schedule(); }}>⤢</button>
      </div>
      <div className={`map-hint${hint ? ' show' : ''}`} aria-hidden="true">{hint ?? '\u00a0'}</div>
      {hover && content && (
        <div
          className="tooltip"
          style={{
            left: flipX ? undefined : hover.x + 14,
            right: flipX ? width - hover.x + 14 : undefined,
            top: flipY ? undefined : hover.y + 14,
            bottom: flipY ? height - hover.y + 14 : undefined,
          }}
        >
          {content}
        </div>
      )}
    </div>
  );
}

/** Latitude/longitude under a point of the default (un-zoomed) view; exported for tests. */
export function unprojectHome(px: number, py: number, width: number, height: number): [number, number] {
  const s = Math.min(width, height / ASPECT);
  return [inverseMercatorY(HOME.cy + (py - height / 2) / s), inverseMercatorX(HOME.cx + (px - width / 2) / s)];
}
