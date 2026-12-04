import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { getLiveAsset, trackStore, useTracks } from '../../stores/tracks.ts';
import type { ManagedApiSource, TrackAsset } from '../../types/tracking.ts';
import { useSources } from '../sources/store.ts';

export const externalAssets = (managedApis: ManagedApiSource[]): TrackAsset[] =>
  managedApis.filter((m) => m.enabled).flatMap((m) => m.tracks);

function useCombined(simAssets: TrackAsset[]): TrackAsset[] {
  const managedApis = useSources((s) => s.managedApis);
  return useMemo(() => [...simAssets, ...externalAssets(managedApis)], [simAssets, managedApis]);
}

// Live positions outside React: calls `fn` now and on every tick or feed change. For map layers.
export function subscribeLiveAssets(fn: (assets: TrackAsset[]) => void): () => void {
  const run = () =>
    fn([...trackStore.getState().assets, ...externalAssets(useSources.getState().managedApis)]);
  const offTracks = trackStore.subscribe((s, prev) => s.assets !== prev.assets && run());
  const offSources = useSources.subscribe((s, prev) => s.managedApis !== prev.managedApis && run());
  run();
  return () => {
    offTracks();
    offSources();
  };
}

// Asset list without live positions: stable across ticks. For drawers, lists and pickers.
export const useRoster = () => useCombined(useTracks((s) => s.roster));

// One asset with its live position (inspector). Re-renders on ticks only while one is selected.
export function useLiveAsset(id: string | null): TrackAsset | null {
  const sim = useTracks((s) => (id ? s.assets.find((a) => a.id === id) : undefined));
  const ext = useSources(
    useShallow((s) => (id ? externalAssets(s.managedApis).filter((a) => a.id === id) : [])),
  );
  return sim ?? ext[0] ?? null;
}

// Position now, for one-off reads (fly-to on click) without subscribing to ticks.
export const livePosition = (asset: TrackAsset): [number, number] => {
  const live = getLiveAsset(asset.id) ?? asset;
  return [live.lat, live.lon];
};
