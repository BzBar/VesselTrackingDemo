import type { VesselSymbol } from './api.ts';

// Map symbols: outlines on the 36 px icon grid, bow up (the track canvas rotates ships by heading).
export const SYMBOL_PATHS: Record<VesselSymbol, string> = {
  ship: 'M18 7 C21.5 10 21.5 14 21.5 18 L21.5 29 L14.5 29 L14.5 18 C14.5 14 14.5 10 18 7 Z',
  barge: 'M14.5 7 L21.5 7 L21.5 29 L14.5 29 Z',
  rig: 'M13 7 L23 7 L29 13 L29 23 L23 29 L13 29 L7 23 L7 13 Z',
  tanker: 'M18 6 C22.5 9 22.5 13 22.5 18 L22.5 30 L13.5 30 L13.5 18 C13.5 13 13.5 9 18 6 Z',
  fso: 'M18 3 C27 6 27 30 18 33 C9 30 9 6 18 3 Z',
};
export const SYMBOLS = Object.keys(SYMBOL_PATHS) as VesselSymbol[];
// Rigs and FSOs are moored: drawn upright, not turned to a heading.
export const ROTATES: ReadonlySet<VesselSymbol> = new Set(['ship', 'barge', 'tanker']);

// "31-32, 52" -> [[31, 32], [52, 52]]; a string is the reason it is not valid. Overlaps between
// rules are the server's call (409).
export function parseRanges(text: string): number[][] | string {
  const out: number[][] = [];
  for (const part of text.split(',')) {
    const m = /^\s*(\d{1,2})\s*(?:-\s*(\d{1,2}))?\s*$/.exec(part);
    if (!m) return `Bad range "${part.trim()}": use e.g. 31-32, 52`;
    const lo = Number(m[1]);
    const hi = m[2] === undefined ? lo : Number(m[2]);
    if (lo > hi) return `Range "${part.trim()}" must run low to high`;
    out.push([lo, hi]);
  }
  return out;
}

export const formatRanges = (ranges: number[][]) =>
  ranges.map(([lo, hi]) => (lo === hi ? `${lo}` : `${lo}-${hi}`)).join(', ');
