// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { SECTOR_PRESETS } from '../data/thailandFleetSeed.ts';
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
import {
  captureExtentBookmark,
  deleteExtentBookmark,
  EXTENT_BOOKMARKS_STORAGE_KEY,
  loadExtentBookmarks,
  renameExtentBookmark,
  resetExtentBookmarks,
  resetMap,
  setLiveMapView,
  useMapStore,
} from './map.ts';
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

describe('map store bookmarks', () => {
  it('captures the current view, renames, deletes and persists to localStorage', () => {
    resetExtentBookmarks();
    setLiveMapView({ lat: 9.123456, lon: 101.98765, zoom: 7.26 });
    captureExtentBookmark('  Rig  ');
    const added = useMapStore.getState().extentBookmarks.at(-1)!;
    expect(added).toMatchObject({ label: 'Rig', center: [9.1235, 101.9877], zoom: 7.3 });
    captureExtentBookmark('   ');
    renameExtentBookmark(added.id, ' ');
    renameExtentBookmark(added.id, 'Rig 2');
    expect(useMapStore.getState().extentBookmarks).toHaveLength(SECTOR_PRESETS.length + 1);
    expect(loadExtentBookmarks().at(-1)?.label).toBe('Rig 2');
    deleteExtentBookmark(added.id);
    expect(loadExtentBookmarks()).toEqual(SECTOR_PRESETS);
  });

  it('drops malformed stored bookmarks and falls back to presets', () => {
    const good = { id: 'x', label: 'X', center: [1, 2], zoom: 5 };
    window.localStorage.setItem(
      EXTENT_BOOKMARKS_STORAGE_KEY,
      JSON.stringify([good, { id: 'bad' }]),
    );
    expect(loadExtentBookmarks()).toEqual([good]);
    window.localStorage.setItem(EXTENT_BOOKMARKS_STORAGE_KEY, JSON.stringify([{ id: 'bad' }]));
    expect(loadExtentBookmarks()).toEqual(SECTOR_PRESETS);
    window.localStorage.setItem(EXTENT_BOOKMARKS_STORAGE_KEY, '{nope');
    expect(loadExtentBookmarks()).toEqual(SECTOR_PRESETS);
  });
});
