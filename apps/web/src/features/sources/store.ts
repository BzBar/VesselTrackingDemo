import { create } from 'zustand';
import type { ManagedApiSource } from '../../types/tracking.ts';

export const useSources = create<{ managedApis: ManagedApiSource[] }>()(() => ({
  managedApis: [],
}));
export const resetSources = () => useSources.setState({ managedApis: [] }, true);

const update = (fn: (m: ManagedApiSource[]) => ManagedApiSource[]) =>
  useSources.setState((s) => ({ managedApis: fn(s.managedApis) }));

export const addManagedSource = (source: ManagedApiSource) => update((m) => [source, ...m]);
// Re-adding a preset refreshes the existing entry instead of duplicating it.
export const upsertManagedSource = (source: ManagedApiSource) =>
  update((ms) =>
    ms.some((m) => m.id === source.id)
      ? ms.map((m) => {
          if (m.id !== source.id) return m;
          const { enabled, tracks, metoceanStations, radarTileUrl, lastSyncedAt } = source;
          return { ...m, enabled, tracks, metoceanStations, radarTileUrl, lastSyncedAt };
        })
      : [source, ...ms],
  );
export const toggleManagedApi = (id: string) =>
  update((ms) => ms.map((m) => (m.id === id ? { ...m, enabled: !m.enabled } : m)));
export const removeManagedApi = (id: string) => update((ms) => ms.filter((m) => m.id !== id));
