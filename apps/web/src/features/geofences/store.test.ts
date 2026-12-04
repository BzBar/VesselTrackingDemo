import { afterEach, describe, expect, it } from 'vitest';
import { INITIAL_GEOFENCES } from '../../data/thailandFleetSeed.ts';
import type { GeofenceZone } from '../../types/tracking.ts';
import {
  deleteGeofence,
  resetGeofences,
  saveGeofence,
  toggleGeofence,
  useGeofences,
} from './store.ts';

const first = INITIAL_GEOFENCES[0];
const zones = () => useGeofences.getState().geofences;

afterEach(resetGeofences);

describe('geofences store', () => {
  it('adds a new zone first and replaces an edited zone in place', () => {
    saveGeofence({ ...first, id: 'new' } as GeofenceZone);
    saveGeofence({ ...first, name: 'Renamed' });
    expect(zones()[0].id).toBe('new');
    expect(zones().find((z) => z.id === first.id)?.name).toBe('Renamed');
    expect(zones()).toHaveLength(INITIAL_GEOFENCES.length + 1);
  });

  it('toggles and deletes', () => {
    toggleGeofence(first.id);
    expect(zones().find((z) => z.id === first.id)?.enabled).toBe(!first.enabled);
    deleteGeofence(first.id);
    expect(zones().some((z) => z.id === first.id)).toBe(false);
  });
});
