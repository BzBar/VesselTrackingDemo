import L from 'leaflet';
import { useEffect, useRef, useState } from 'react';
import { THAILAND_BOUNDS } from '../data/thailandFleetSeed.ts';
import { setLiveMapView, useMapStore } from '../stores/map.ts';
import { setToolMode, useUi } from '../stores/ui.ts';
import type { MapToolMode } from '../types/tracking.ts';
import { MapContext } from './context.ts';
import { LayerMenu } from './controls/LayerMenu.tsx';
import { StatusBar } from './controls/StatusBar.tsx';
import { ToolDock } from './controls/ToolDock.tsx';
import { WeatherMenu } from './controls/WeatherMenu.tsx';
import { BasemapLayer } from './layers/basemap.ts';
import { FacilitiesLayer } from './layers/facilities.ts';
import { GeofencesLayer } from './layers/geofences.ts';
import { GisOverlaysLayer } from './layers/gisOverlays.ts';
import { SeamarksLayer } from './layers/seamarks.ts';
import { TracksLayer } from './layers/tracks.ts';
import { TrailsLayer } from './layers/trails.ts';
import { MetoceanLayer, RadarLayer, WindLayer } from './layers/weather.tsx';
import { BookmarksMenu } from './tools/bookmarks.tsx';
import { DrawTool } from './tools/draw.tsx';
import { FollowTool } from './tools/follow.ts';
import { DEFAULT_MEASURE_OPTIONS, MeasureTool } from './tools/measure.tsx';

// Owns the L.Map; layers and tools are children that add and remove their own Leaflet objects.
// Map-wide settings (bounds lock, fly-to, cursor, viewport snapshot) live here.
export function MapViewport({ canEditGeofences }: { canEditGeofences: boolean }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [map, setMap] = useState<L.Map | null>(null);
  const toolMode = useUi((s) => s.toolMode);
  const thailandLocked = useMapStore((s) => s.thailandLocked);
  const flyToTarget = useMapStore((s) => s.flyToTarget);
  const [measureOptions, setMeasureOptions] = useState(DEFAULT_MEASURE_OPTIONS);
  // Bumped on every tool pick: remounts the active tool, which clears its points.
  const [toolSession, setToolSession] = useState(0);

  useEffect(() => {
    if (!containerRef.current) return;
    const m = L.map(containerRef.current, {
      center: [9.15, 101.25],
      zoom: 7,
      minZoom: 5,
      maxZoom: 16,
      zoomControl: false,
      attributionControl: true,
      maxBounds: THAILAND_BOUNDS,
      maxBoundsViscosity: 0.88,
    });
    const emitViewport = () => {
      const c = m.getCenter();
      setLiveMapView({ lat: c.lat, lon: c.lng, zoom: m.getZoom() });
    };
    m.on('moveend zoomend', emitViewport);
    emitViewport();
    setMap(m);
    return () => {
      m.remove();
      setMap(null);
    };
  }, []);

  useEffect(() => {
    if (!map) return;
    if (thailandLocked) {
      map.setMaxBounds(THAILAND_BOUNDS);
      map.setMinZoom(5);
    } else {
      map.setMaxBounds(undefined as unknown as L.LatLngBoundsExpression);
      map.setMinZoom(3);
    }
  }, [map, thailandLocked]);

  useEffect(() => {
    if (!map || !flyToTarget) return;
    map.flyTo([flyToTarget.lat, flyToTarget.lon], flyToTarget.zoom ?? 9, { duration: 0.7 });
  }, [map, flyToTarget]);

  useEffect(() => {
    if (map) map.getContainer().style.cursor = toolMode === 'pan' ? '' : 'crosshair';
  }, [map, toolMode]);

  const selectTool = (mode: MapToolMode) => {
    if ((mode === 'draw_polygon' || mode === 'draw_circle') && !canEditGeofences) return;
    setToolSession((n) => n + 1);
    setToolMode(mode);
  };
  const toPan = () => selectTool('pan');

  return (
    <div className="relative flex-1 h-full overflow-hidden bg-slate-100 dark:bg-[#070B14]">
      <div ref={containerRef} className="w-full h-full" />
      {map && (
        <MapContext.Provider value={map}>
          <BasemapLayer />
          <SeamarksLayer />
          <RadarLayer />
          <FacilitiesLayer />
          <GisOverlaysLayer />
          <MetoceanLayer />
          <GeofencesLayer canEdit={canEditGeofences} />
          <TrailsLayer />
          <TracksLayer />
          <FollowTool />
          <WindLayer />

          <div className="absolute top-3 left-3 z-[450] flex items-center gap-2">
            <BookmarksMenu />
            <LayerMenu />
          </div>
          <div className="absolute top-3 right-3 z-[450] flex flex-col items-end gap-2">
            <WeatherMenu />
            <ToolDock
              toolMode={toolMode}
              canEditGeofences={canEditGeofences}
              onSelectTool={selectTool}
            />
          </div>

          {toolMode === 'measure' && (
            <MeasureTool
              key={toolSession}
              options={measureOptions}
              onOptionsChange={setMeasureOptions}
              onDone={toPan}
            />
          )}
          {(toolMode === 'draw_polygon' || toolMode === 'draw_circle') && (
            <DrawTool key={toolSession} mode={toolMode} onCancel={toPan} />
          )}
          <StatusBar coordFormat={measureOptions.coordFormat} />
        </MapContext.Provider>
      )}
    </div>
  );
}
