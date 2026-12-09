import { getLiveAsset, trackStore, useTracks } from '../../stores/tracks.ts';
import type { TrackAsset } from '../../types/tracking.ts';
import { useSources } from '../sources/store.ts';

// Live positions outside React: calls `fn` now and on every server update. For map layers.
export function subscribeLiveAssets(fn: (assets: TrackAsset[]) => void): () => void {
  fn(trackStore.getState().assets);
  return trackStore.subscribe((s, prev) => s.assets !== prev.assets && fn(s.assets));
}

// Asset list without live positions: stable across position updates. For drawers and pickers.
export const useRoster = () => useTracks((s) => s.roster);

// One asset with its live position (inspector). Re-renders per update only while one is selected.
export const useLiveAsset = (id: string | null): TrackAsset | null =>
  useTracks((s) => (id ? s.assets.find((a) => a.id === id) : undefined)) ?? null;

// Position now, for one-off reads (fly-to on click) without subscribing to updates.
export const livePosition = (asset: TrackAsset): [number, number] => {
  const live = getLiveAsset(asset.id) ?? asset;
  return [live.lat, live.lon];
};

// Source alias and provider credit when this user can see the sources list (data_sources:manage);
// otherwise the bare source id.
export function sourceInfo(sourceId: string): { label: string; attribution?: string } {
  const source = useSources.getState().managedApis.find((m) => m.id === sourceId);
  return {
    label: source?.alias ?? (sourceId || 'unknown'),
    attribution: source?.attribution?.text,
  };
}
