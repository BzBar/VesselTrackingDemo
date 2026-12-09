import { create } from 'zustand';
import type { ExtentBookmark, MapViewportSnapshot } from '../types/tracking.ts';

export interface FlyToTarget {
  lat: number;
  lon: number;
  zoom?: number;
  nonce: number;
}

interface MapState {
  basemapId: string | null; // the user's pick from /basemaps; null = the theme's default
  showSeamarks: boolean;
  thailandLocked: boolean;
  liveMapView: MapViewportSnapshot;
  flyToTarget: FlyToTarget | null;
  extentBookmarks: ExtentBookmark[]; // server bookmarks (fed by ServerSync)
}

const initial = (): MapState => ({
  basemapId: null,
  showSeamarks: true,
  thailandLocked: true,
  liveMapView: { lat: 9.15, lon: 101.25, zoom: 7 },
  flyToTarget: null,
  extentBookmarks: [],
});

export const useMapStore = create<MapState>()(initial);
export const resetMap = () => useMapStore.setState(initial(), true);

export const setBasemap = (basemapId: string | null) => useMapStore.setState({ basemapId });
export const toggleSeamarks = () =>
  useMapStore.setState((s) => ({ showSeamarks: !s.showSeamarks }));
export const toggleThailandLock = () =>
  useMapStore.setState((s) => ({ thailandLocked: !s.thailandLocked }));
export const setLiveMapView = (liveMapView: MapViewportSnapshot) =>
  useMapStore.setState({ liveMapView });
export const focusLocation = (lat: number, lon: number, zoom?: number) =>
  useMapStore.setState({ flyToTarget: { lat, lon, zoom, nonce: Date.now() } });
