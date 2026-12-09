import type L from 'leaflet';
import type { VesselSymbol, VesselTypeLookup } from '../../features/vesselTypes/api.ts';
import { ROTATES, SYMBOL_PATHS } from '../../features/vesselTypes/symbols.ts';
import type { TrackAsset } from '../../types/tracking.ts';
import { NO_FILTER, presence, type TrackFilter } from '../../features/tracks/activity.ts';

// Track icons drawn on a canvas (T-305): the old 36 px SVG shapes, pre-rendered once per style
// into sprites and rotated by heading at draw time.

const RED = '#EF4444';

export interface TrackStyle {
  fill: string;
  stroke: string;
  rotor: string;
  symbol: VesselSymbol; // hull outline: the vessel type's, else the ship
  ring: string | null; // alert (dashed) or selection ring colour
  ghost: boolean; // old report: outline only, no fill
}

export function trackStyle(
  asset: TrackAsset,
  selected: boolean,
  alerting: boolean,
  isDark: boolean,
  types?: VesselTypeLookup,
  ghost = false,
): TrackStyle {
  const accent = isDark ? '#22D3EE' : '#0284C7';
  const heli = asset.domain === 'helicopter';
  // Vessels with a known type code (0 = unknown) take the type's colour and symbol.
  const type = !heli && asset.vesselType ? types?.[asset.vesselType] : undefined;
  const fill = alerting
    ? RED
    : type
      ? type.colour
      : heli
        ? isDark
          ? '#34D399'
          : '#059669'
        : asset.assetType === 'Tanker'
          ? '#F59E0B'
          : asset.assetType === 'Patrol'
            ? '#A855F7'
            : accent;
  return {
    fill,
    stroke: isDark ? '#090E1A' : '#FFFFFF',
    symbol: type?.symbol ?? 'ship',
    rotor: alerting ? '#FCA5A5' : isDark ? '#A7F3D0' : '#047857',
    ring: alerting ? RED : selected ? accent : null,
    ghost,
  };
}

const ICON = 36;
const sprites = new Map<string, HTMLCanvasElement>();

const line = (ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number) => {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
};

function sprite(heli: boolean, s: TrackStyle, dpr: number): HTMLCanvasElement {
  const key = `${heli}|${s.symbol}|${s.fill}|${s.stroke}|${s.ring}|${s.ghost}|${dpr}`;
  const cached = sprites.get(key);
  if (cached) return cached;
  const c = document.createElement('canvas');
  c.width = c.height = Math.ceil(ICON * dpr);
  sprites.set(key, c);
  const ctx = c.getContext('2d');
  if (!ctx) return c;
  ctx.scale(dpr, dpr);
  ctx.lineJoin = ctx.lineCap = 'round';
  if (s.ring) {
    ctx.beginPath();
    ctx.arc(18, 18, s.ring === RED ? 16 : 15, 0, Math.PI * 2);
    ctx.setLineDash(s.ring === RED ? [3, 2] : []);
    ctx.lineWidth = 2;
    ctx.strokeStyle = s.ring;
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.fillStyle = s.fill;
  ctx.strokeStyle = s.stroke;
  if (!heli) {
    const hull = new Path2D(SYMBOL_PATHS[s.symbol]);
    if (s.ghost)
      ctx.strokeStyle = s.fill; // outline only: the type colour as the line
    else ctx.fill(hull);
    ctx.lineWidth = s.ghost ? 1.8 : 1.4;
    ctx.stroke(hull);
    return c;
  }
  ctx.strokeStyle = s.fill;
  ctx.lineWidth = 1.2;
  line(ctx, 12.5, 11, 12.5, 20);
  line(ctx, 23.5, 11, 23.5, 20);
  ctx.lineWidth = 1;
  line(ctx, 12.5, 14, 15, 14);
  line(ctx, 21, 14, 23.5, 14);
  const body = new Path2D(
    'M18 8 C20.4 8 21.5 11.2 21.5 15 C21.5 17.8 20.1 19.6 19.1 20.4 L19.1 26.5 L21.8 27.6 L21.8 28.9 L18 28 L14.2 28.9 L14.2 27.6 L16.9 26.5 L16.9 20.4 C15.9 19.6 14.5 17.8 14.5 15 C14.5 11.2 15.6 8 18 8 Z',
  );
  if (s.ghost) {
    ctx.lineWidth = 1.6;
    ctx.stroke(body);
  } else {
    ctx.fill(body);
    ctx.strokeStyle = s.stroke;
    ctx.lineWidth = 1.1;
    ctx.stroke(body);
  }
  if (!s.ghost) {
    ctx.globalAlpha = 0.7;
    ctx.fillStyle = s.stroke;
    ctx.fill(new Path2D('M16.2 10.6 C17 9.7 19 9.7 19.8 10.6 L20.1 12.6 L15.9 12.6 Z'));
    ctx.globalAlpha = 1;
  }
  return c;
}

export interface HitPoint {
  id: string;
  x: number;
  y: number;
}
export type HitGrid = Map<string, HitPoint[]>;

// Rotation-invariant: the hull reaches 12 px from the icon centre at any heading.
const HIT_RADIUS = 14;
const CELL = 32; // >= HIT_RADIUS, so the 3x3 cells around a point cover every candidate

const cellKey = (cx: number, cy: number) => `${cx},${cy}`;

export function buildHitGrid(points: HitPoint[]): HitGrid {
  const grid: HitGrid = new Map();
  for (const p of points) {
    const key = cellKey(Math.floor(p.x / CELL), Math.floor(p.y / CELL));
    const cell = grid.get(key);
    if (cell) cell.push(p);
    else grid.set(key, [p]);
  }
  return grid;
}

// Id of the icon whose centre is nearest to (x, y) within the hit radius, or null.
export function hitTest(grid: HitGrid, x: number, y: number): string | null {
  const cx = Math.floor(x / CELL);
  const cy = Math.floor(y / CELL);
  let best: string | null = null;
  let bestD = HIT_RADIUS * HIT_RADIUS;
  for (let dx = -1; dx <= 1; dx++)
    for (let dy = -1; dy <= 1; dy++)
      for (const p of grid.get(cellKey(cx + dx, cy + dy)) ?? []) {
        const d = (p.x - x) ** 2 + (p.y - y) ** 2;
        if (d <= bestD) {
          bestD = d;
          best = p.id;
        }
      }
  return best;
}

export interface TrackView {
  assets: TrackAsset[];
  selected: string | null;
  alerting: Set<string>;
  isDark: boolean;
  types?: VesselTypeLookup;
  filter?: TrackFilter; // fleets and the Active vessels checkbox (default: show everything)
}

const MARGIN = ICON;
export const DETAIL_ZOOM = 8; // labels and dots for every vessel from here; below, the selected one

export const showDetail = (zoom: number, selected: boolean) => selected || zoom >= DETAIL_ZOOM;

export const labelText = (a: Pick<TrackAsset, 'name' | 'speedKts'>) =>
  `${a.name} / ${Number.isFinite(a.speedKts) ? `${a.speedKts.toFixed(1)} kts` : '–'}`;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

// Grid declutter: place() takes a label box unless it overlaps one taken before.
export function declutter() {
  const CELL_PX = 64;
  const cells = new Map<string, Box[]>();
  return (b: Box): boolean => {
    const keys: string[] = [];
    for (let cx = Math.floor(b.x / CELL_PX); cx <= Math.floor((b.x + b.w) / CELL_PX); cx++)
      for (let cy = Math.floor(b.y / CELL_PX); cy <= Math.floor((b.y + b.h) / CELL_PX); cy++)
        keys.push(`${cx},${cy}`);
    for (const k of keys)
      for (const o of cells.get(k) ?? [])
        if (b.x < o.x + o.w && o.x < b.x + b.w && b.y < o.y + o.h && o.y < b.y + b.h) return false;
    for (const k of keys) cells.set(k, [...(cells.get(k) ?? []), b]);
    return true;
  };
}

const LABEL_FONT = '600 11px system-ui, sans-serif';
const widths = new Map<string, number>();

interface Placed {
  asset: TrackAsset;
  x: number;
  y: number;
  fill: string;
  ghost: boolean;
}

function drawLabels(ctx: CanvasRenderingContext2D, items: Placed[], view: TrackView, dpr: number) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.font = LABEL_FONT;
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 3;
  ctx.strokeStyle = view.isDark ? '#090E1A' : '#FFFFFF';
  if (widths.size > 2000) widths.clear();
  const place = declutter();
  // The selected vessel claims its spot first.
  for (const it of [...items].sort(
    (p, q) => +(q.asset.id === view.selected) - +(p.asset.id === view.selected),
  )) {
    const text = labelText(it.asset);
    let w = widths.get(text);
    if (w === undefined) widths.set(text, (w = ctx.measureText(text).width));
    const box = { x: it.x + 14, y: it.y - 7, w, h: 14 };
    if (!place(box)) continue;
    ctx.globalAlpha = it.ghost ? 0.55 : 1;
    ctx.strokeText(text, box.x, it.y);
    ctx.fillStyle = it.fill;
    ctx.fillText(text, box.x, it.y);
  }
  ctx.globalAlpha = 1;
}

// Draws vessels, then helicopters on top, skipping off-screen ones, then the labels. Returns the
// hit grid. Helicopter rotors are drawn by drawRotors (animated on their own layer).
export function drawTracks(
  ctx: CanvasRenderingContext2D,
  map: L.Map,
  size: L.Point,
  dpr: number,
  view: TrackView,
): HitGrid {
  const points: HitPoint[] = [];
  const labels: Placed[] = [];
  const filter = view.filter ?? NO_FILTER;
  const now = Date.now();
  const zoom = map.getZoom();
  for (const heli of [false, true])
    for (const a of view.assets) {
      if ((a.domain === 'helicopter') !== heli) continue;
      const shown = presence(a, filter, now);
      if (!shown) continue;
      const p = map.latLngToContainerPoint([a.lat, a.lon]);
      if (p.x < -MARGIN || p.y < -MARGIN || p.x > size.x + MARGIN || p.y > size.y + MARGIN)
        continue;
      points.push({ id: a.id, x: p.x, y: p.y });
      const s = trackStyle(
        a,
        a.id === view.selected,
        view.alerting.has(a.id),
        view.isDark,
        view.types,
        shown === 'ghost',
      );
      // Moored symbols (rig, FSO) stay upright; helicopters always turn.
      const rad = heli || ROTATES.has(s.symbol) ? (a.headingDeg * Math.PI) / 180 : 0;
      const cos = Math.cos(rad) * dpr;
      const sin = Math.sin(rad) * dpr;
      ctx.setTransform(cos, sin, -sin, cos, p.x * dpr, p.y * dpr);
      ctx.drawImage(sprite(heli, s, dpr), -ICON / 2, -ICON / 2, ICON, ICON);
      if (showDetail(zoom, a.id === view.selected))
        labels.push({ asset: a, x: p.x, y: p.y, fill: s.fill, ghost: shown === 'ghost' });
    }
  if (labels.length) drawLabels(ctx, labels, view, dpr);
  return buildHitGrid(points);
}

// Rotors of the visible helicopters at `angle` (radians), on a layer of their own so a spinning
// rotor redraws only these. Returns how many helicopters are on screen.
export function drawRotors(
  ctx: CanvasRenderingContext2D,
  map: L.Map,
  size: L.Point,
  dpr: number,
  view: TrackView,
  angle: number,
): number {
  const filter = view.filter ?? NO_FILTER;
  const now = Date.now();
  let count = 0;
  ctx.lineCap = 'round';
  for (const a of view.assets) {
    if (a.domain !== 'helicopter' || !presence(a, filter, now)) continue;
    const p = map.latLngToContainerPoint([a.lat, a.lon]);
    if (p.x < -MARGIN || p.y < -MARGIN || p.x > size.x + MARGIN || p.y > size.y + MARGIN) continue;
    count++;
    const s = trackStyle(a, false, view.alerting.has(a.id), view.isDark, view.types);
    const rad = (a.headingDeg * Math.PI) / 180;
    const cos = Math.cos(rad) * dpr;
    const sin = Math.sin(rad) * dpr;
    ctx.setTransform(cos, sin, -sin, cos, p.x * dpr, p.y * dpr);
    ctx.translate(0, -3); // the rotor mast sits ahead of the icon centre
    ctx.rotate(angle);
    ctx.strokeStyle = s.rotor;
    ctx.lineWidth = 1.6;
    line(ctx, -10, 0, 10, 0);
    line(ctx, 0, -10, 0, 10);
    ctx.beginPath();
    ctx.arc(0, 0, 2, 0, Math.PI * 2);
    ctx.fillStyle = s.stroke;
    ctx.fill();
  }
  return count;
}
