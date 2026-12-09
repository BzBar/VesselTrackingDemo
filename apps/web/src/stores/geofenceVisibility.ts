import { create } from 'zustand';

// Which geofences the map draws (DL-16): a master switch plus the ids hidden one by one. Drawing
// only: alerts keep using every geofence. Kept per user on this browser, like the fleet filter.
interface GeofenceVisibilityState {
  master: boolean;
  hiddenIds: string[];
}

const initial = (): GeofenceVisibilityState => ({ master: true, hiddenIds: [] });

export const useGeofenceVisibility = create<GeofenceVisibilityState>()(initial);
export const resetGeofenceVisibility = () => {
  owner = null; // before the reset: sign-out must not write defaults over the user's choice
  useGeofenceVisibility.setState(initial(), true);
};

const KEY = (userId: string) => `vtc_geofence_visibility_${userId}`;
let owner: string | null = null;

// Storage is untrusted: keep only values of the right type.
export function restoreGeofenceVisibility(userId: string) {
  owner = userId;
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(KEY(userId)) ?? 'null');
    if (typeof saved !== 'object' || saved === null) return;
    const { master, hiddenIds } = saved as Record<string, unknown>;
    useGeofenceVisibility.setState({
      master: typeof master === 'boolean' ? master : true,
      hiddenIds: Array.isArray(hiddenIds) ? hiddenIds.filter((i) => typeof i === 'string') : [],
    });
  } catch {
    // unreadable storage or bad JSON: keep the defaults
  }
}

useGeofenceVisibility.subscribe((s, prev) => {
  if (!owner || (s.master === prev.master && s.hiddenIds === prev.hiddenIds)) return;
  try {
    window.localStorage.setItem(KEY(owner), JSON.stringify(s));
  } catch {
    // storage blocked: the choice still works for this page
  }
});

export const isGeofenceDrawn = (s: GeofenceVisibilityState, id: string) =>
  s.master && !s.hiddenIds.includes(id);
export const setGeofenceMaster = (master: boolean) => useGeofenceVisibility.setState({ master });
export const toggleGeofence = (id: string) =>
  useGeofenceVisibility.setState((s) => ({
    hiddenIds: s.hiddenIds.includes(id)
      ? s.hiddenIds.filter((i) => i !== id)
      : [...s.hiddenIds, id],
  }));
export const showAllGeofences = () =>
  useGeofenceVisibility.setState({ master: true, hiddenIds: [] });
export const hideAllGeofences = (ids: string[]) =>
  useGeofenceVisibility.setState({ hiddenIds: ids });
