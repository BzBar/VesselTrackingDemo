import type { TrackAsset } from '../../types/tracking.ts';

export const ACTIVE_MS = 15 * 60_000; // "Active vessels (15 min)"
export const GONE_MS = 30 * 60_000; // older than this is not drawn at all

export interface TrackFilter {
  mmsis: Set<string> | null; // selected fleets' vessels; null = no fleet chosen = everything
  activeOnly: boolean;
}
export const NO_FILTER: TrackFilter = { mmsis: null, activeOnly: false };

// How a track shows under the filter: normally, as a ghost (outline only) or not at all (null).
// Flagged old data is always a ghost; with the filter off only age past 30 min hides a track.
export function presence(
  a: Pick<TrackAsset, 'domain' | 'identifier' | 'ts' | 'oldData'>,
  f: TrackFilter,
  now: number,
): 'normal' | 'ghost' | null {
  if (f.mmsis && !(a.domain === 'vessel' && f.mmsis.has(a.identifier))) return null;
  const age = a.ts === undefined ? 0 : now - a.ts;
  if (age > GONE_MS) return null;
  return a.oldData || (f.activeOnly && age > ACTIVE_MS) ? 'ghost' : 'normal';
}
