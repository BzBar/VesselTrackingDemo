import { create } from 'zustand';
import type { GeofenceZone } from '../../types/tracking.ts';

// Read model of the server geofences (fed by ServerSync) for the map and the alert engine.
export const useGeofences = create<{ geofences: GeofenceZone[] }>()(() => ({ geofences: [] }));
export const resetGeofences = () => useGeofences.setState({ geofences: [] }, true);
