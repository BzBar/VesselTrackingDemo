import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ThailandMapViewport } from '../../components/ThailandMapViewport.tsx';
import { THAILAND_FACILITIES } from '../../data/thailandFleetSeed.ts';
import * as layers from '../../stores/layers.ts';
import * as map from '../../stores/map.ts';
import { selectAsset, useSelection } from '../../stores/selection.ts';
import { cycleSimSpeed, toggleSimRunning, useTracks } from '../../stores/tracks.ts';
import { editGeofence, geometryDrawn, setToolMode, useUi } from '../../stores/ui.ts';
import { useAlerts } from '../alerts/store.ts';
import { useGeofences } from '../geofences/store.ts';
import { toggleManagedApi, useSources } from '../sources/store.ts';
import { useLiveAssets } from '../tracks/assets.ts';
import {
  useActiveMetoceanStations,
  useActiveRadarTileUrls,
  useRadarTileUrl,
  useWindGrid,
} from '../weather/api.ts';

const selectGeofence = (zoneId: string) => {
  const found = useGeofences.getState().geofences.find((g) => g.id === zoneId);
  if (found) editGeofence(found);
};

// The map is the one live-track consumer that re-renders on every tick.
export function MapContainer({ canEditGeofences }: { canEditGeofences: boolean }) {
  const assets = useLiveAssets();
  const geofences = useGeofences((s) => s.geofences);
  const { gisLayers, weather } = layers.useLayers();
  const alerts = useAlerts((s) => s.alerts);
  const managedApis = useSources((s) => s.managedApis);
  const { selectedAssetId, followAssetId } = useSelection();
  const { isDark, toolMode } = useUi(
    useShallow((s) => ({ isDark: s.isDark, toolMode: s.toolMode })),
  );
  const { basemapId, showSeamarks, thailandLocked, flyToTarget, extentBookmarks } =
    map.useMapStore();
  const { simRunning, simSpeed } = useTracks(
    useShallow((s) => ({ simRunning: s.simRunning, simSpeed: s.simSpeed })),
  );
  const windGrid = useWindGrid();
  const liveRadarTileUrl = useRadarTileUrl();
  const metoceanStations = useActiveMetoceanStations();
  const radarTileUrls = useActiveRadarTileUrls(liveRadarTileUrl);

  const alertingAssetIds = useMemo(
    () => new Set(alerts.filter((a) => !a.acknowledged).map((a) => a.assetId)),
    [alerts],
  );
  const metoceanWeatherApis = useMemo(
    () => managedApis.filter((m) => m.domain === 'metocean'),
    [managedApis],
  );

  return (
    <ThailandMapViewport
      assets={assets}
      facilities={THAILAND_FACILITIES}
      geofences={geofences}
      gisLayers={gisLayers}
      metoceanStations={metoceanStations}
      radarTileUrls={radarTileUrls}
      windGrid={windGrid}
      selectedAssetId={selectedAssetId}
      followAssetId={followAssetId}
      alertingAssetIds={alertingAssetIds}
      basemapId={basemapId}
      showSeamarks={showSeamarks}
      thailandLocked={thailandLocked}
      windVisible={weather.wind}
      windAltitudeMode={weather.windAltitude}
      weatherLayers={weather}
      radarAvailable={Boolean(liveRadarTileUrl)}
      metoceanWeatherApis={metoceanWeatherApis}
      isDark={isDark}
      simRunning={simRunning}
      simSpeed={simSpeed}
      toolMode={toolMode}
      flyToTarget={flyToTarget}
      extentBookmarks={extentBookmarks}
      onViewportChange={map.setLiveMapView}
      onSelectAsset={selectAsset}
      onSelectGeofence={selectGeofence}
      onToolModeChange={setToolMode}
      onGeometryDrawn={geometryDrawn}
      onToggleSeamarks={map.toggleSeamarks}
      onToggleGisLayer={layers.toggleGisLayer}
      onToggleWeatherLayer={layers.toggleWeatherLayer}
      onSetWindAltitude={layers.setWindAltitude}
      onToggleManagedApi={toggleManagedApi}
      onToggleSimRunning={toggleSimRunning}
      onCycleSimSpeed={cycleSimSpeed}
      canEditGeofences={canEditGeofences}
    />
  );
}
