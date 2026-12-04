import { useShallow } from 'zustand/react/shallow';
import { OperationsDrawer } from '../../components/OperationsDrawer.tsx';
import {
  removeGisLayer,
  setGisLayerOpacity,
  toggleGisLayer,
  useLayers,
} from '../../stores/layers.ts';
import * as map from '../../stores/map.ts';
import { selectAsset, useSelection } from '../../stores/selection.ts';
import { editGeofence, setToolMode } from '../../stores/ui.ts';
import type { WorkspaceTab } from '../../types/tracking.ts';
import { acknowledgeAlert, acknowledgeAllAlerts, useAlerts } from '../alerts/store.ts';
import { deleteGeofence, toggleGeofence, useGeofences } from '../geofences/store.ts';
import {
  addArcGisLayer,
  loadSampleShapefile,
  promoteLayerToGeofence,
  uploadShapefile,
} from '../gis/actions.ts';
import { addFreePresetToMap, addManagedApi, testApiSource } from '../sources/api.ts';
import { removeManagedApi, toggleManagedApi, useSources } from '../sources/store.ts';
import { useRoster } from '../tracks/assets.ts';

// Wires the drawer to the stores. Reads the roster, never live positions: a tick does not re-render it.
export function OperationsDrawerContainer({
  tab,
  canHandleAlerts,
}: {
  tab: WorkspaceTab;
  canHandleAlerts: boolean;
}) {
  const assets = useRoster();
  const alerts = useAlerts((s) => s.alerts);
  const geofences = useGeofences((s) => s.geofences);
  const gisLayers = useLayers((s) => s.gisLayers);
  const managedApis = useSources((s) => s.managedApis);
  const selectedAssetId = useSelection((s) => s.selectedAssetId);
  const { basemapId, showSeamarks, thailandLocked, extentBookmarks, liveMapView } = map.useMapStore(
    useShallow((s) => ({
      basemapId: s.basemapId,
      showSeamarks: s.showSeamarks,
      thailandLocked: s.thailandLocked,
      extentBookmarks: s.extentBookmarks,
      liveMapView: s.liveMapView,
    })),
  );

  return (
    <OperationsDrawer
      activeTab={tab}
      assets={assets}
      alerts={alerts}
      geofences={geofences}
      gisLayers={gisLayers}
      selectedAssetId={selectedAssetId}
      basemapId={basemapId}
      showSeamarks={showSeamarks}
      thailandLocked={thailandLocked}
      managedApis={managedApis}
      onSelectAsset={selectAsset}
      onFocusLocation={map.focusLocation}
      onAcknowledgeAlert={acknowledgeAlert}
      onAcknowledgeAllAlerts={acknowledgeAllAlerts}
      onStartDrawTool={setToolMode}
      onToggleGeofence={toggleGeofence}
      onEditGeofence={editGeofence}
      onDeleteGeofence={deleteGeofence}
      onBasemapChange={map.setBasemap}
      onToggleSeamarks={map.toggleSeamarks}
      onToggleThailandLock={map.toggleThailandLock}
      onUploadShapefile={uploadShapefile}
      onLoadSampleShapefile={loadSampleShapefile}
      onPromoteLayerToGeofence={promoteLayerToGeofence}
      onToggleGisLayer={toggleGisLayer}
      onOpacityGisLayer={setGisLayerOpacity}
      onRemoveGisLayer={removeGisLayer}
      onAddArcGisLayer={addArcGisLayer}
      onTestApiSource={testApiSource}
      onAddManagedApi={addManagedApi}
      onAddFreePresetToMap={addFreePresetToMap}
      onToggleManagedApi={toggleManagedApi}
      onRemoveManagedApi={removeManagedApi}
      extentBookmarks={extentBookmarks}
      liveMapView={liveMapView}
      onCaptureExtentBookmark={map.captureExtentBookmark}
      onRenameExtentBookmark={map.renameExtentBookmark}
      onDeleteExtentBookmark={map.deleteExtentBookmark}
      onResetExtentBookmarks={map.resetExtentBookmarks}
      canHandleAlerts={canHandleAlerts}
    />
  );
}
