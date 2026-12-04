import { create } from 'zustand';
import type {
  GeofenceGeometry,
  GeofenceZone,
  MapToolMode,
  WorkspaceTab,
} from '../types/tracking.ts';

interface UiState {
  isDark: boolean;
  activeTab: WorkspaceTab;
  toolMode: MapToolMode;
  // Geofence rule modal: open while draftGeometry is set; editingZone set when editing.
  draftGeometry: GeofenceGeometry | null;
  editingZone: GeofenceZone | null;
  // Bumped on every tool pick: remounts the active tool, which clears its points.
  toolSession: number;
}

const initial = (): UiState => ({
  isDark: true,
  activeTab: 'operations',
  toolMode: 'pan',
  draftGeometry: null,
  editingZone: null,
  toolSession: 0,
});

export const useUi = create<UiState>()(initial);
export const resetUi = () => useUi.setState(initial(), true);

export const toggleDark = () => useUi.setState((s) => ({ isDark: !s.isDark }));
export const setActiveTab = (activeTab: WorkspaceTab) => useUi.setState({ activeTab });
export const setToolMode = (toolMode: MapToolMode) => useUi.setState({ toolMode });
// Every tool pick (map dock, drawer) goes through here. Drawing needs geofence rights: a UI hint,
// the API enforces it.
export function selectTool(mode: MapToolMode, canEditGeofences: boolean) {
  if ((mode === 'draw_polygon' || mode === 'draw_circle') && !canEditGeofences) return;
  useUi.setState((s) => ({ toolMode: mode, toolSession: s.toolSession + 1 }));
}
export const editGeofence = (zone: GeofenceZone) =>
  useUi.setState({ editingZone: zone, draftGeometry: zone.geometry });
// A freshly drawn shape opens the modal for a new zone and returns the map to pan.
export const geometryDrawn = (geometry: GeofenceGeometry) =>
  useUi.setState({ toolMode: 'pan', editingZone: null, draftGeometry: geometry });
export const closeGeofenceModal = () => useUi.setState({ draftGeometry: null, editingZone: null });
