import { closeForecast } from '../../stores/forecast.ts';
import { resetFleetFilter } from '../../stores/fleetFilter.ts';
import { resetGeofenceVisibility } from '../../stores/geofenceVisibility.ts';
import { resetLayers } from '../../stores/layers.ts';
import { resetMap } from '../../stores/map.ts';
import { resetSelection } from '../../stores/selection.ts';
import { resetTracks } from '../../stores/tracks.ts';
import { resetUi } from '../../stores/ui.ts';
import { resetGeofences } from '../geofences/store.ts';
import { resetSources } from '../sources/store.ts';

let epoch = 0;

// Call before an await; the returned check is false once the session was reset (signed out),
// so a late reply from user A never writes into user B's stores.
export function sessionGuard(): () => boolean {
  const started = epoch;
  return () => started === epoch;
}

// Client state lived in App before the stores: sign-out (App unmount) must not leak it to the
// next user on this browser. Server state (geofences, layers, bookmarks, sources) refetches.
export function resetClientState() {
  epoch++;
  [
    resetUi,
    resetMap,
    resetSelection,
    closeForecast,
    resetLayers,
    resetFleetFilter,
    resetGeofenceVisibility,
    resetTracks,
    resetGeofences,
    resetSources,
  ].forEach((reset) => reset());
}
