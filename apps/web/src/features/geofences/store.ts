import { create } from 'zustand';
import { INITIAL_GEOFENCES } from '../../data/thailandFleetSeed.ts';
import type { GeofenceZone } from '../../types/tracking.ts';

export const useGeofences = create<{ geofences: GeofenceZone[] }>()(() => ({
  geofences: INITIAL_GEOFENCES,
}));
export const resetGeofences = () => useGeofences.setState({ geofences: INITIAL_GEOFENCES }, true);

const update = (fn: (g: GeofenceZone[]) => GeofenceZone[]) =>
  useGeofences.setState((s) => ({ geofences: fn(s.geofences) }));

// Replace in place when editing, otherwise add as newest.
export const saveGeofence = (zone: GeofenceZone) =>
  update((gs) =>
    gs.some((g) => g.id === zone.id) ? gs.map((g) => (g.id === zone.id ? zone : g)) : [zone, ...gs],
  );
export const addGeofences = (zones: GeofenceZone[]) => update((gs) => [...zones, ...gs]);
export const toggleGeofence = (id: string) =>
  update((gs) => gs.map((g) => (g.id === id ? { ...g, enabled: !g.enabled } : g)));
export const deleteGeofence = (id: string) => update((gs) => gs.filter((g) => g.id !== id));
