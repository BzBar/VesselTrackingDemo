import { create } from 'zustand';

// Left-panel filters (DL-12): chosen fleet ids (none = every vessel) and the "Active vessels
// (15 min)" checkbox (on by default). Kept per user on this browser, like the weather toggles.
interface FleetFilterState {
  fleetIds: string[];
  activeOnly: boolean;
}

const initial = (): FleetFilterState => ({ fleetIds: [], activeOnly: true });

export const useFleetFilter = create<FleetFilterState>()(initial);
export const resetFleetFilter = () => {
  owner = null; // before the reset: sign-out must not write defaults over the user's choice
  useFleetFilter.setState(initial(), true);
};

const KEY = (userId: string) => `vtc_fleet_filter_${userId}`;
let owner: string | null = null;

// Storage is untrusted: keep only values of the right type.
export function restoreFleetFilter(userId: string) {
  owner = userId;
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(KEY(userId)) ?? 'null');
    if (typeof saved !== 'object' || saved === null) return;
    const { fleetIds, activeOnly } = saved as Record<string, unknown>;
    useFleetFilter.setState({
      fleetIds: Array.isArray(fleetIds) ? fleetIds.filter((i) => typeof i === 'string') : [],
      activeOnly: typeof activeOnly === 'boolean' ? activeOnly : true,
    });
  } catch {
    // unreadable storage or bad JSON: keep the defaults
  }
}

useFleetFilter.subscribe((s, prev) => {
  if (!owner || (s.fleetIds === prev.fleetIds && s.activeOnly === prev.activeOnly)) return;
  try {
    window.localStorage.setItem(KEY(owner), JSON.stringify(s));
  } catch {
    // storage blocked: the filter still works for this page
  }
});

export const toggleFleet = (id: string) =>
  useFleetFilter.setState((s) => ({
    fleetIds: s.fleetIds.includes(id) ? s.fleetIds.filter((i) => i !== id) : [...s.fleetIds, id],
  }));
export const clearFleets = () => useFleetFilter.setState({ fleetIds: [] });
export const setActiveOnly = (activeOnly: boolean) => useFleetFilter.setState({ activeOnly });
