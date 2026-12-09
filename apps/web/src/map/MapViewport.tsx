import L from 'leaflet';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { THAILAND_BOUNDS } from '../data/thailandFleetSeed.ts';
import { LiveFeed } from '../features/tracks/live.ts';
import { useForecastPoint } from '../stores/forecast.ts';
import { setLiveMapView, useMapStore } from '../stores/map.ts';
import { selectTool as pickTool, useUi } from '../stores/ui.ts';
import type { MapToolMode } from '../types/tracking.ts';
import { MapContext } from './context.ts';
import { ForecastBar } from './controls/ForecastBar.tsx';
import { VesselLegend } from './controls/VesselLegend.tsx';
import { StatusBar } from './controls/StatusBar.tsx';
import { ToolDock } from './controls/ToolDock.tsx';
import { WeatherMenu } from './controls/WeatherMenu.tsx';
import { BasemapLayer } from './layers/basemap.ts';
import { FacilitiesLayer } from './layers/facilities.ts';
import { GeofencesLayer } from './layers/geofences.ts';
import { GisOverlaysLayer } from './layers/gisOverlays.tsx';
import { SeamarksLayer } from './layers/seamarks.ts';
import { TracksLayer } from './layers/tracks.ts';
import { TrailsLayer } from './layers/trails.ts';
import { MetoceanLayer, RadarLayer, WaveLayer, WindLayer } from './layers/weather.tsx';
import { DrawTool } from './tools/draw.tsx';
import { FollowTool } from './tools/follow.ts';
import { DEFAULT_MEASURE_OPTIONS, MeasureTool } from './tools/measure.tsx';

// Owns the L.Map; layers and tools are children that add and remove their own Leaflet objects.
// Map-wide settings (bounds lock, fly-to, cursor, viewport snapshot) live here.
export function MapViewport({ canEditGeofences }: { canEditGeofences: boolean }) {
  const { t } = useTranslation('map');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [map, setMap] = useState<L.Map | null>(null);
  const toolMode = useUi((s) => s.toolMode);
  const thailandLocked = useMapStore((s) => s.thailandLocked);
  const flyToTarget = useMapStore((s) => s.flyToTarget);
  const pickMode = useForecastPoint((s) => s.pickMode);
  const toolSession = useUi((s) => s.toolSession);
  const [measureOptions, setMeasureOptions] = useState(DEFAULT_MEASURE_OPTIONS);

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

  // The drawer collapses and the window resizes: keep Leaflet's size in step with its container.
  useEffect(() => {
    if (!map || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(map.getContainer());
    return () => ro.disconnect();
  }, [map]);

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
    if (map) map.getContainer().style.cursor = toolMode === 'pan' && !pickMode ? '' : 'crosshair';
  }, [map, toolMode, pickMode]);

  const selectTool = (mode: MapToolMode) => pickTool(mode, canEditGeofences);
  const toPan = () => selectTool('pan');
  const startMeasure = (subMode: 'distance' | 'area') => {
    setMeasureOptions((o) => ({ ...o, subMode }));
    selectTool('measure');
  };

  return (
    <div className="relative flex-1 h-full overflow-hidden bg-slate-100 dark:bg-dark-map">
      {/* Tracks are drawn on a canvas: the keyboard and screen-reader route to them is the
          Live Operations roster (opens the inspector) and the alert feed's live region. */}
      <div ref={containerRef} role="region" aria-label={t('map.label')} className="w-full h-full" />
      {map && (
        <MapContext.Provider value={map}>
          <LiveFeed />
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
          <WaveLayer />
          <WindLayer />

          <div className="absolute top-3 right-3 z-[450] flex flex-col items-end gap-2">
            <WeatherMenu />
            <ToolDock
              toolMode={toolMode}
              canEditGeofences={canEditGeofences}
              measureSub={measureOptions.subMode}
              onMeasure={startMeasure}
              onSelectTool={selectTool}
            />
          </div>

          {/* The bottom-centre slot: one tool popup or the point forecast (which floats on its own). */}
          <div className="absolute bottom-14 inset-x-24 z-[470] flex justify-center pointer-events-none">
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
          </div>
          <ForecastBar />
          <VesselLegend />
          <StatusBar coordFormat={measureOptions.coordFormat} />
        </MapContext.Provider>
      )}
    </div>
  );
}
