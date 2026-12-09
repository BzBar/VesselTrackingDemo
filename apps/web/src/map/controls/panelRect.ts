// Geometry of the floating forecast panel (DL-16): pure, so drag, resize and clamping are testable
// without a layout engine. Coordinates are px from the map viewport's top-left corner.
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Size {
  w: number;
  h: number;
}
export type Edge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export const MIN_SIZE: Size = { w: 360, h: 160 };
const MAX_W = 1400;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

// Keeps the panel fully inside the viewport and within min/max size (min wins on tiny viewports).
export function clampRect(r: Rect, view: Size): Rect {
  const w = clamp(r.w, MIN_SIZE.w, Math.max(MIN_SIZE.w, Math.min(MAX_W, view.w)));
  const h = clamp(r.h, MIN_SIZE.h, Math.max(MIN_SIZE.h, view.h));
  return {
    w,
    h,
    x: clamp(r.x, 0, Math.max(0, view.w - w)),
    y: clamp(r.y, 0, Math.max(0, view.h - h)),
  };
}

export const moveRect = (start: Rect, dx: number, dy: number, view: Size): Rect =>
  clampRect({ ...start, x: start.x + dx, y: start.y + dy }, view);

// One axis of a resize: dragging the far edge (e/s) grows from the origin; dragging the near
// edge (w/n) keeps the far edge fixed. Size stays within min/max and the viewport.
function resizeAxis(
  pos: number,
  size: number,
  d: number,
  near: boolean,
  far: boolean,
  min: number,
  max: number,
  view: number,
) {
  if (far) return { pos, size: clamp(size + d, min, Math.max(min, Math.min(max, view - pos))) };
  if (!near) return { pos, size };
  const edge = pos + size;
  const next = clamp(size - d, min, Math.max(min, Math.min(max, edge)));
  return { pos: edge - next, size: next };
}

export function resizeRect(start: Rect, edge: Edge, dx: number, dy: number, view: Size): Rect {
  const h = resizeAxis(
    start.x,
    start.w,
    dx,
    edge.includes('w'),
    edge.includes('e'),
    MIN_SIZE.w,
    MAX_W,
    view.w,
  );
  const v = resizeAxis(
    start.y,
    start.h,
    dy,
    edge.includes('n'),
    edge.includes('s'),
    MIN_SIZE.h,
    view.h,
    view.h,
  );
  return clampRect({ x: h.pos, y: v.pos, w: h.size, h: v.size }, view);
}

const KEY = 'vtc_forecast_rect';

// Storage is untrusted: a bad value means "no saved place" (the bottom-centre default).
export function loadRect(): Rect | null {
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? 'null');
    if (typeof v !== 'object' || v === null) return null;
    const { x, y, w, h } = v as Record<string, unknown>;
    return [x, y, w, h].every((n) => typeof n === 'number' && Number.isFinite(n))
      ? ({ x, y, w, h } as Rect)
      : null;
  } catch {
    return null;
  }
}

export function saveRect(r: Rect | null) {
  try {
    if (r) window.localStorage.setItem(KEY, JSON.stringify(r));
    else window.localStorage.removeItem(KEY);
  } catch {
    // storage blocked: the panel still moves for this page
  }
}
