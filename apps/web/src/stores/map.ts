import { create } from 'zustand';
import { SECTOR_PRESETS } from '../data/thailandFleetSeed.ts';
import type { BasemapId, ExtentBookmark, MapViewportSnapshot } from '../types/tracking.ts';

export const EXTENT_BOOKMARKS_STORAGE_KEY = 'vessel_tracking_extent_bookmarks_v1';

export interface FlyToTarget {
  lat: number;
  lon: number;
  zoom?: number;
  nonce: number;
}

interface MapState {
  basemapId: BasemapId;
  showSeamarks: boolean;
  thailandLocked: boolean;
  liveMapView: MapViewportSnapshot;
  flyToTarget: FlyToTarget | null;
  extentBookmarks: ExtentBookmark[];
}

// localStorage is untrusted input: keep only well-formed bookmarks, fall back to the presets.
export function loadExtentBookmarks(): ExtentBookmark[] {
  try {
    const raw = window.localStorage.getItem(EXTENT_BOOKMARKS_STORAGE_KEY);
    if (!raw) return SECTOR_PRESETS;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return SECTOR_PRESETS;
    const valid = parsed.filter((item): item is ExtentBookmark => {
      if (!item || typeof item !== 'object') return false;
      const obj = item as Partial<ExtentBookmark>;
      return (
        typeof obj.id === 'string' &&
        obj.id.length > 0 &&
        typeof obj.label === 'string' &&
        obj.label.trim().length > 0 &&
        Array.isArray(obj.center) &&
        obj.center.length === 2 &&
        typeof obj.center[0] === 'number' &&
        Number.isFinite(obj.center[0]) &&
        typeof obj.center[1] === 'number' &&
        Number.isFinite(obj.center[1]) &&
        typeof obj.zoom === 'number' &&
        Number.isFinite(obj.zoom)
      );
    });
    return valid.length > 0 || parsed.length === 0 ? valid : SECTOR_PRESETS;
  } catch {
    return SECTOR_PRESETS;
  }
}

const initial = (): MapState => ({
  basemapId: 'auto_theme',
  showSeamarks: true,
  thailandLocked: true,
  liveMapView: { lat: 9.15, lon: 101.25, zoom: 7 },
  flyToTarget: null,
  extentBookmarks: loadExtentBookmarks(),
});

export const useMapStore = create<MapState>()(initial);
export const resetMap = () => useMapStore.setState(initial(), true);

useMapStore.subscribe((s, prev) => {
  if (s.extentBookmarks === prev.extentBookmarks) return;
  try {
    window.localStorage.setItem(EXTENT_BOOKMARKS_STORAGE_KEY, JSON.stringify(s.extentBookmarks));
  } catch {
    // Ignore storage quota errors
  }
});

export const setBasemap = (basemapId: BasemapId) => useMapStore.setState({ basemapId });
export const toggleSeamarks = () =>
  useMapStore.setState((s) => ({ showSeamarks: !s.showSeamarks }));
export const toggleThailandLock = () =>
  useMapStore.setState((s) => ({ thailandLocked: !s.thailandLocked }));
export const setLiveMapView = (liveMapView: MapViewportSnapshot) =>
  useMapStore.setState({ liveMapView });
export const focusLocation = (lat: number, lon: number, zoom?: number) =>
  useMapStore.setState({ flyToTarget: { lat, lon, zoom, nonce: Date.now() } });

const updateBookmarks = (fn: (b: ExtentBookmark[]) => ExtentBookmark[]) =>
  useMapStore.setState((s) => ({ extentBookmarks: fn(s.extentBookmarks) }));

export function captureExtentBookmark(label: string) {
  const cleanLabel = label.trim();
  if (!cleanLabel) return;
  const { lat, lon, zoom } = useMapStore.getState().liveMapView;
  const bookmark: ExtentBookmark = {
    id: `ext-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    label: cleanLabel,
    center: [Number(lat.toFixed(4)), Number(lon.toFixed(4))],
    zoom: Number(zoom.toFixed(1)),
  };
  updateBookmarks((b) => [...b, bookmark]);
}
export function renameExtentBookmark(id: string, label: string) {
  const cleanLabel = label.trim();
  if (!cleanLabel) return;
  updateBookmarks((b) => b.map((ext) => (ext.id === id ? { ...ext, label: cleanLabel } : ext)));
}
export const deleteExtentBookmark = (id: string) =>
  updateBookmarks((b) => b.filter((ext) => ext.id !== id));
export const resetExtentBookmarks = () => updateBookmarks(() => SECTOR_PRESETS);
