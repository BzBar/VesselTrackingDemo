import { useEffect, useRef } from 'react';
import { advanceTracks, trackStore, useTracks } from '../../stores/tracks.ts';
import { evaluateGeofences, type ZonePresenceState } from '../../utils/geofenceEngine.ts';
import { recordAlerts } from '../alerts/store.ts';
import { useGeofences } from '../geofences/store.ts';
import { useSources } from '../sources/store.ts';
import { externalAssets } from './assets.ts';

// One simulated tick: move tracks, then evaluate geofences on sim + external assets.
export function simulationTick(presence: Map<string, ZonePresenceState>, nowMs = Date.now()) {
  advanceTracks();
  const { assets, simSpeed } = trackStore.getState();
  const triggered = evaluateGeofences(
    [...assets, ...externalAssets(useSources.getState().managedApis)],
    useGeofences.getState().geofences,
    presence,
    nowMs,
    simSpeed,
  );
  recordAlerts(triggered, nowMs);
}

// Runs the 1 s tick while playing. Writes to stores only, so the caller never re-renders on a tick.
export function useSimulation() {
  const simRunning = useTracks((s) => s.simRunning);
  const presence = useRef(new Map<string, ZonePresenceState>()); // survives pause/resume
  useEffect(() => {
    if (!simRunning) return;
    const timer = setInterval(() => simulationTick(presence.current), 1000);
    return () => clearInterval(timer);
  }, [simRunning]);
}
