// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type { GeofenceGeometry, GeofenceZone, GisOverlayLayer } from '../types/tracking.ts';
import {
  addGisLayer,
  removeGisLayer,
  resetLayers,
  restoreWeatherLayers,
  setGisLayerOpacity,
  setWindAltitude,
  toggleGisLayer,
  toggleWeatherLayer,
  useLayers,
} from './layers.ts';
import {
  clearFleets,
  resetFleetFilter,
  restoreFleetFilter,
  setActiveOnly,
  toggleFleet,
  useFleetFilter,
} from './fleetFilter.ts';
import {
  hideAllGeofences,
  isGeofenceDrawn,
  resetGeofenceVisibility,
  restoreGeofenceVisibility,
  setGeofenceMaster,
  showAllGeofences,
  toggleGeofence,
  useGeofenceVisibility,
} from './geofenceVisibility.ts';
import { resetMap } from './map.ts';
import {
  clearSelection,
  resetSelection,
  selectAsset,
  toggleFollow,
  useSelection,
} from './selection.ts';
import {
  closeGeofenceModal,
  editGeofence,
  geometryDrawn,
  resetUi,
  selectTool,
  setToolMode,
  useUi,
} from './ui.ts';

const CIRCLE: GeofenceGeometry = { kind: 'circle', center: [10, 100], radiusNm: 5 };

afterEach(() => {
  window.localStorage.clear();
  [
    resetUi,
    resetSelection,
    resetLayers,
    resetMap,
    resetFleetFilter,
    resetGeofenceVisibility,
  ].forEach((reset) => reset());
});

describe('ui store', () => {
  it('opens the rule modal for a drawn shape and returns the map to pan', () => {
    setToolMode('draw_polygon');
    geometryDrawn(CIRCLE);
    expect(useUi.getState()).toMatchObject({
      toolMode: 'pan',
      draftGeometry: CIRCLE,
      editingZone: null,
    });
    closeGeofenceModal();
    expect(useUi.getState().draftGeometry).toBeNull();
  });

  it('edits an existing zone with its geometry', () => {
    const zone = { id: 'z1', geometry: CIRCLE } as unknown as GeofenceZone;
    editGeofence(zone);
    expect(useUi.getState()).toMatchObject({ editingZone: zone, draftGeometry: CIRCLE });
  });
});

describe('selection store', () => {
  it('follows, unfollows and clears both on close', () => {
    selectAsset('a');
    toggleFollow('a');
    expect(useSelection.getState()).toEqual({ selectedAssetId: 'a', followAssetId: 'a' });
    toggleFollow('a');
    expect(useSelection.getState().followAssetId).toBeNull();
    toggleFollow('a');
    clearSelection();
    expect(useSelection.getState()).toEqual({ selectedAssetId: null, followAssetId: null });
  });
});

describe('layers store', () => {
  it('toggles weather layers; picking an altitude turns wind on', () => {
    toggleWeatherLayer('wind');
    toggleWeatherLayer('radar');
    expect(useLayers.getState().weather).toMatchObject({ wind: false, radar: true });
    setWindAltitude('80m');
    expect(useLayers.getState().weather).toMatchObject({ wind: true, windAltitude: '80m' });
  });

  it('keeps the weather toggles per user and ignores bad storage', () => {
    restoreWeatherLayers('u1');
    toggleWeatherLayer('waves');
    toggleWeatherLayer('radar');
    expect(JSON.parse(localStorage.getItem('vtc_weather_u1') ?? '{}')).toMatchObject({
      waves: true,
      radar: true,
    });
    resetLayers(); // sign-out: the stored choice survives the reset
    expect(useLayers.getState().weather.waves).toBe(false);
    restoreWeatherLayers('u1');
    expect(useLayers.getState().weather).toMatchObject({ waves: true, radar: true, wind: true });
    localStorage.setItem('vtc_weather_u2', '{"waves":"yes","windAltitude":"9m","bogus":true}');
    resetLayers();
    restoreWeatherLayers('u2');
    expect(useLayers.getState().weather).toMatchObject({ waves: false, windAltitude: '10m' });
    resetLayers();
  });

  it('adds newest GIS layer first, toggles, sets opacity and removes', () => {
    const layer = (id: string) => ({ id, visible: true, opacity: 0.9 }) as GisOverlayLayer;
    addGisLayer(layer('a'));
    addGisLayer(layer('b'));
    toggleGisLayer('a');
    setGisLayerOpacity('a', 0.3);
    removeGisLayer('b');
    expect(useLayers.getState().gisLayers).toEqual([{ id: 'a', visible: false, opacity: 0.3 }]);
  });
});

describe('selectTool', () => {
  it('needs geofence rights to draw and remounts the tool on every pick', () => {
    selectTool('draw_polygon', false);
    expect(useUi.getState()).toMatchObject({ toolMode: 'pan', toolSession: 0 });
    selectTool('draw_circle', true);
    selectTool('measure', false);
    expect(useUi.getState()).toMatchObject({ toolMode: 'measure', toolSession: 2 });
  });
});

describe('fleet filter store', () => {
  it('starts with no fleet and Active on, toggles several fleets, clears them', () => {
    expect(useFleetFilter.getState()).toMatchObject({ fleetIds: [], activeOnly: true });
    toggleFleet('a');
    toggleFleet('b');
    toggleFleet('a');
    expect(useFleetFilter.getState().fleetIds).toEqual(['b']);
    clearFleets();
    expect(useFleetFilter.getState().fleetIds).toEqual([]);
  });

  it('keeps the choice per user across sign-out and ignores bad storage', () => {
    restoreFleetFilter('u1');
    toggleFleet('f1');
    setActiveOnly(false);
    expect(JSON.parse(localStorage.getItem('vtc_fleet_filter_u1') ?? '{}')).toEqual({
      fleetIds: ['f1'],
      activeOnly: false,
    });
    resetFleetFilter(); // sign-out: the stored choice survives the reset
    expect(useFleetFilter.getState()).toMatchObject({ fleetIds: [], activeOnly: true });
    restoreFleetFilter('u1');
    expect(useFleetFilter.getState()).toMatchObject({ fleetIds: ['f1'], activeOnly: false });
    localStorage.setItem('vtc_fleet_filter_u2', '{"fleetIds":[1,"x"],"activeOnly":"no"}');
    resetFleetFilter();
    restoreFleetFilter('u2');
    expect(useFleetFilter.getState()).toMatchObject({ fleetIds: ['x'], activeOnly: true });
    resetFleetFilter();
    restoreFleetFilter('u3'); // another user starts from the defaults
    expect(useFleetFilter.getState()).toMatchObject({ fleetIds: [], activeOnly: true });
  });
});

describe('geofence visibility store', () => {
  it('master switch and per-geofence ids decide what is drawn', () => {
    const drawn = (id: string) => isGeofenceDrawn(useGeofenceVisibility.getState(), id);
    expect(drawn('a')).toBe(true);
    toggleGeofence('a');
    expect([drawn('a'), drawn('b')]).toEqual([false, true]);
    setGeofenceMaster(false);
    expect(drawn('b')).toBe(false);
    showAllGeofences();
    expect([drawn('a'), drawn('b')]).toEqual([true, true]);
    hideAllGeofences(['a', 'b']);
    expect([drawn('a'), drawn('b')]).toEqual([false, false]);
  });

  it('is kept per user, survives sign-out and ignores bad storage', () => {
    restoreGeofenceVisibility('u1');
    toggleGeofence('a');
    setGeofenceMaster(false);
    resetGeofenceVisibility(); // sign-out: the stored choice survives the reset
    expect(useGeofenceVisibility.getState()).toEqual({ master: true, hiddenIds: [] });
    restoreGeofenceVisibility('u1');
    expect(useGeofenceVisibility.getState()).toEqual({ master: false, hiddenIds: ['a'] });
    resetGeofenceVisibility();
    restoreGeofenceVisibility('u2'); // another user starts from the defaults
    expect(useGeofenceVisibility.getState()).toEqual({ master: true, hiddenIds: [] });
    window.localStorage.setItem(
      'vtc_geofence_visibility_u3',
      JSON.stringify({ master: 'no', hiddenIds: ['x', 7] }),
    );
    restoreGeofenceVisibility('u3');
    expect(useGeofenceVisibility.getState()).toEqual({ master: true, hiddenIds: ['x'] });
  });
});
