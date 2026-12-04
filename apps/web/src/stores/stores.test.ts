// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type { GeofenceGeometry, GeofenceZone, GisOverlayLayer } from '../types/tracking.ts';
import {
  addGisLayer,
  removeGisLayer,
  resetLayers,
  setGisLayerOpacity,
  setWindAltitude,
  toggleGisLayer,
  toggleWeatherLayer,
  useLayers,
} from './layers.ts';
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
  [resetUi, resetSelection, resetLayers, resetMap].forEach((reset) => reset());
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
