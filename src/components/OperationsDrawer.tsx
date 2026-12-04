import {useRef, useState} from 'react';
import {
  AlertTriangle,
  Bookmark,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  CloudRain,
  Crosshair,
  Edit3,
  Eye,
  EyeOff,
  FileText,
  FileUp,
  Globe,
  Info,
  LogOut,
  Pentagon,
  Plus,
  Power,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Ship,
  Trash2,
  X,
} from 'lucide-react';
import {
  API_ADAPTER_CATALOG,
  FREE_LIVE_API_PRESETS,
} from '../data/thailandFleetSeed.ts';
import {AdminGatePanel} from './AdminGatePanel.tsx';
import {HelicopterIcon} from './HelicopterIcon.tsx';
import type {
  AlertSeverity,
  ApiAdapterDomain,
  BasemapId,
  ExtentBookmark,
  FleetGroup,
  FreeLiveApiPreset,
  GeofenceZone,
  GisOverlayLayer,
  ManagedApiSource,
  MapToolMode,
  MapViewportSnapshot,
  SpatialAlertEvent,
  TrackAsset,
  WorkspaceTab,
} from '../types/tracking.ts';
import {getGeometryCenter} from '../utils/spatialMath.ts';

interface OperationsDrawerProps {
  activeTab: WorkspaceTab;
  assets: TrackAsset[];
  alerts: SpatialAlertEvent[];
  geofences: GeofenceZone[];
  gisLayers: GisOverlayLayer[];
  selectedAssetId: string | null;
  basemapId: BasemapId;
  showSeamarks: boolean;
  thailandLocked: boolean;
  managedApis: ManagedApiSource[];
  onSelectAsset: (assetId: string) => void;
  onFocusLocation: (lat: number, lon: number, zoom?: number) => void;
  onAcknowledgeAlert: (alertId: string) => void;
  onAcknowledgeAllAlerts: () => void;
  onStartDrawTool: (mode: MapToolMode) => void;
  onToggleGeofence: (zoneId: string) => void;
  onEditGeofence: (zone: GeofenceZone) => void;
  onDeleteGeofence: (zoneId: string) => void;
  onBasemapChange: (id: BasemapId) => void;
  onToggleSeamarks: () => void;
  onToggleThailandLock: () => void;
  onUploadShapefile: (files: FileList | File[]) => Promise<void>;
  onLoadSampleShapefile: () => Promise<void>;
  onPromoteLayerToGeofence: (layerId: string) => void;
  onToggleGisLayer: (layerId: string) => void;
  onOpacityGisLayer: (layerId: string, opacity: number) => void;
  onRemoveGisLayer: (layerId: string) => void;
  onAddArcGisLayer: (url: string) => Promise<void>;
  onTestApiSource: (
    endpointUrl: string,
    authToken: string,
    adapterType?: string,
  ) => Promise<unknown>;
  onAddManagedApi: (input: {
    alias: string;
    domain: ApiAdapterDomain;
    endpointUrl: string;
    authToken: string;
    adapterKind?: ManagedApiSource['adapterKind'];
  }) => Promise<string>;
  onAddFreePresetToMap: (preset: FreeLiveApiPreset) => Promise<string>;
  onToggleManagedApi: (id: string) => void;
  onRemoveManagedApi: (id: string) => void;
  extentBookmarks: ExtentBookmark[];
  liveMapView: MapViewportSnapshot;
  onCaptureExtentBookmark: (label: string) => void;
  onRenameExtentBookmark: (id: string, label: string) => void;
  onDeleteExtentBookmark: (id: string) => void;
  onResetExtentBookmarks: () => void;
  isAdminAuthenticated: boolean;
  adminMode: 'unclaimed' | 'claimed' | 'env';
  onSubmitAdminPasscode: (passcode: string, isInitialClaim: boolean) => Promise<void>;
  onLockAdmin: () => void;
  onReturnToOperations: () => void;
}

const FLEET_GROUPS: Array<'ALL' | FleetGroup> = [
  'ALL',
  'PTTEP Offshore Supply',
  'Chevron Gulf Logistics',
  'Songkhla Heli Wing',
  'U-Tapao Aviation Ops',
  'Third-Party Transit',
  'Royal Thai Navy',
];

function SeverityTag({severity}: {severity: AlertSeverity}) {
  if (severity === 'critical') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-rose-600 dark:text-rose-400">
        <ShieldAlert className="w-3.5 h-3.5" />
        Critical
      </span>
    );
  }
  if (severity === 'warning') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-600 dark:text-amber-400">
        <AlertTriangle className="w-3.5 h-3.5" />
        Warning
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-600 dark:text-cyan-400">
      <Info className="w-3.5 h-3.5" />
      Info
    </span>
  );
}

export function OperationsDrawer({
  activeTab,
  assets,
  alerts,
  geofences,
  gisLayers,
  selectedAssetId,
  basemapId,
  showSeamarks,
  thailandLocked,
  managedApis,
  onSelectAsset,
  onFocusLocation,
  onAcknowledgeAlert,
  onAcknowledgeAllAlerts,
  onStartDrawTool,
  onToggleGeofence,
  onEditGeofence,
  onDeleteGeofence,
  onBasemapChange,
  onToggleSeamarks,
  onToggleThailandLock,
  onUploadShapefile,
  onLoadSampleShapefile,
  onPromoteLayerToGeofence,
  onToggleGisLayer,
  onOpacityGisLayer,
  onRemoveGisLayer,
  onAddArcGisLayer,
  onTestApiSource,
  onAddManagedApi,
  onAddFreePresetToMap,
  onToggleManagedApi,
  onRemoveManagedApi,
  extentBookmarks,
  liveMapView,
  onCaptureExtentBookmark,
  onRenameExtentBookmark,
  onDeleteExtentBookmark,
  onResetExtentBookmarks,
  isAdminAuthenticated,
  adminMode,
  onSubmitAdminPasscode,
  onLockAdmin,
  onReturnToOperations,
}: OperationsDrawerProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [domainFilter, setDomainFilter] = useState<'all' | 'vessel' | 'helicopter'>('all');
  const [groupFilter, setGroupFilter] = useState<'ALL' | FleetGroup>('ALL');
  const [alertsExpanded, setAlertsExpanded] = useState(true);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [shpStatus, setShpStatus] = useState<{type: 'ok' | 'err'; msg: string} | null>(null);
  const [shpBusy, setShpBusy] = useState(false);

  const [arcgisUrl, setArcgisUrl] = useState(
    'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer',
  );
  const [arcgisBusy, setArcgisBusy] = useState(false);
  const [arcgisError, setArcgisError] = useState<string | null>(null);

  const [newExtentLabel, setNewExtentLabel] = useState('');
  const [editingExtentId, setEditingExtentId] = useState<string | null>(null);
  const [editingExtentLabel, setEditingExtentLabel] = useState('');
  const [extentFeedback, setExtentFeedback] = useState<string | null>(null);

  const [sourceAlias, setSourceAlias] = useState('');
  const [sourceDomain, setSourceDomain] = useState<ApiAdapterDomain>('vessel');
  const [sourceUrl, setSourceUrl] = useState('');
  const [sourceToken, setSourceToken] = useState('');
  const [sourcePreview, setSourcePreview] = useState<string | null>(null);
  const [sourceFeedback, setSourceFeedback] = useState<{
    type: 'ok' | 'err';
    msg: string;
  } | null>(null);
  const [sourceBusy, setSourceBusy] = useState<'test' | 'add' | null>(null);

  const [liveFreeExpanded, setLiveFreeExpanded] = useState(false);
  const [schemasExpanded, setSchemasExpanded] = useState(false);

  const [freePresetBusyId, setFreePresetBusyId] = useState<string | null>(null);
  const [freePresetStatus, setFreePresetStatus] = useState<{
    type: 'ok' | 'err';
    msg: string;
  } | null>(null);

  const [expandedSchemaId, setExpandedSchemaId] = useState<string | null>(null);

  const vesselsCount = assets.filter((a) => a.domain === 'vessel').length;
  const helisCount = assets.filter((a) => a.domain === 'helicopter').length;
  const threeHoursAgoMs = Date.now() - 3 * 60 * 60 * 1000;
  const recentAlerts = alerts.filter(
    (a) => new Date(a.timestamp).getTime() >= threeHoursAgoMs,
  );
  const unackCount = recentAlerts.filter((a) => !a.acknowledged).length;

  const filteredAssets = assets.filter((asset) => {
    if (domainFilter !== 'all' && asset.domain !== domainFilter) return false;
    if (groupFilter !== 'ALL' && asset.fleetGroup !== groupFilter) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      return (
        asset.name.toLowerCase().includes(q) ||
        asset.callsign.toLowerCase().includes(q) ||
        asset.identifier.toLowerCase().includes(q) ||
        asset.assetType.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const handleFilesSelected = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setShpBusy(true);
    setShpStatus(null);
    try {
      await onUploadShapefile(files);
      setShpStatus({type: 'ok', msg: 'WGS84 Shapefile layer imported onto Thailand map.'});
    } catch (err) {
      setShpStatus({
        type: 'err',
        msg: err instanceof Error ? err.message : 'Failed to parse Shapefile.',
      });
    } finally {
      setShpBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleArcGisSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!arcgisUrl.trim()) return;
    setArcgisBusy(true);
    setArcgisError(null);
    try {
      await onAddArcGisLayer(arcgisUrl.trim());
    } catch (err) {
      setArcgisError(
        err instanceof Error ? err.message : 'Unable to probe ArcGIS REST service.',
      );
    } finally {
      setArcgisBusy(false);
    }
  };

  const handleTestSource = async () => {
    if (!sourceUrl.trim()) {
      setSourceFeedback({type: 'err', msg: 'Please enter an endpoint URL to test.'});
      return;
    }
    setSourceBusy('test');
    setSourcePreview(null);
    setSourceFeedback(null);
    try {
      const result = await onTestApiSource(sourceUrl.trim(), sourceToken);
      setSourcePreview(JSON.stringify(result, null, 2).slice(0, 800));
      setSourceFeedback({
        type: 'ok',
        msg: 'Endpoint reachable. Enter an Alias and click Add to Manage APIs.',
      });
    } catch (err) {
      setSourceFeedback({
        type: 'err',
        msg: err instanceof Error ? err.message : 'Request failed.',
      });
    } finally {
      setSourceBusy(null);
    }
  };

  const handleAddSource = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sourceAlias.trim()) {
      setSourceFeedback({
        type: 'err',
        msg: 'Alias is required so this API can appear in Manage APIs.',
      });
      return;
    }
    if (!sourceUrl.trim()) {
      setSourceFeedback({type: 'err', msg: 'Endpoint URL is required.'});
      return;
    }
    setSourceBusy('add');
    setSourceFeedback(null);
    try {
      const msg = await onAddManagedApi({
        alias: sourceAlias.trim(),
        domain: sourceDomain,
        endpointUrl: sourceUrl.trim(),
        authToken: sourceToken,
      });
      setSourceFeedback({type: 'ok', msg});
      setSourceAlias('');
      setSourceUrl('');
      setSourceToken('');
      setSourcePreview(null);
    } catch (err) {
      setSourceFeedback({
        type: 'err',
        msg: err instanceof Error ? err.message : 'Failed to add API source.',
      });
    } finally {
      setSourceBusy(null);
    }
  };

  const handleAddFreePreset = async (preset: FreeLiveApiPreset) => {
    setFreePresetBusyId(preset.id);
    setFreePresetStatus(null);
    try {
      const msg = await onAddFreePresetToMap(preset);
      setFreePresetStatus({type: 'ok', msg});
    } catch (err) {
      setFreePresetStatus({
        type: 'err',
        msg: err instanceof Error ? err.message : 'Unable to fetch preset feed.',
      });
    } finally {
      setFreePresetBusyId(null);
    }
  };

  return (
    <aside className="w-full md:w-[360px] shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] flex flex-col h-full overflow-hidden">
      {/* TAB 1: LIVE OPERATIONS */}
      {activeTab === 'operations' && (
        <div className="flex-1 flex flex-col min-h-0">
          {/* Summary KPI Row */}
          <div className="grid grid-cols-2 border-b border-slate-200 dark:border-slate-800 divide-x divide-slate-200 dark:divide-slate-800">
            <div className="px-3 py-2.5">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Vessels
              </div>
              <div className="text-lg font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {vesselsCount}
              </div>
            </div>
            <div className="px-3 py-2.5">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Helicopters
              </div>
              <div className="text-lg font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {helisCount}
              </div>
            </div>
          </div>

          {/* Search & Filters */}
          <div className="p-3 border-b border-slate-200 dark:border-slate-800 space-y-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                placeholder="Filter by name, callsign, MMSI..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-8 pr-3 py-1.5 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090E1A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-sky-500 dark:focus:ring-cyan-500"
              />
            </div>

            <div className="flex items-center gap-2">
              <div className="flex items-center bg-slate-100 dark:bg-[#090E1A] p-0.5 rounded-md border border-slate-200 dark:border-slate-800">
                {(
                  [
                    ['all', 'All'],
                    ['vessel', 'Vessels'],
                    ['helicopter', 'Helis'],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setDomainFilter(val)}
                    className={`px-2 py-1 text-[11px] font-medium rounded transition-colors ${
                      domainFilter === val
                        ? 'bg-white dark:bg-[#1E293B] text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <select
                value={groupFilter}
                onChange={(e) =>
                  setGroupFilter(e.target.value as 'ALL' | FleetGroup)
                }
                aria-label="Filter by fleet group"
                className="flex-1 min-w-0 px-2 py-1 text-[11px] rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090E1A] text-slate-800 dark:text-slate-200 truncate"
              >
                {FLEET_GROUPS.map((g) => (
                  <option key={g} value={g}>
                    {g === 'ALL' ? 'All Fleet Groups' : g}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Fleet Roster (Symbol + Name) */}
          <div className="flex-1 overflow-y-auto ops-scroll divide-y divide-slate-100 dark:divide-slate-800/80">
            {filteredAssets.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                No vessels or helicopters match the active filter.
              </div>
            ) : (
              filteredAssets.map((asset) => {
                const selected = asset.id === selectedAssetId;
                return (
                  <button
                    key={asset.id}
                    type="button"
                    onClick={() => {
                      onSelectAsset(asset.id);
                      onFocusLocation(asset.lat, asset.lon, 9);
                    }}
                    className={`w-full text-left px-3.5 py-2.5 flex items-center gap-2.5 transition-colors ${
                      selected
                        ? 'bg-sky-50 dark:bg-cyan-500/10'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    {asset.domain === 'helicopter' ? (
                      <HelicopterIcon className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    ) : (
                      <Ship className="w-4 h-4 text-sky-600 dark:text-cyan-400 shrink-0" />
                    )}
                    <span className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                      {asset.name}
                    </span>
                  </button>
                );
              })
            )}
          </div>

          {/* Spatial Alert Feed (Collapsible, Last 3 Hours) */}
          <div
            className={`border-t border-slate-200 dark:border-slate-800 flex flex-col bg-slate-50 dark:bg-[#0B1120] shrink-0 ${
              alertsExpanded ? 'h-56' : 'h-auto'
            }`}
          >
            <div className="px-3.5 py-2 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setAlertsExpanded((v) => !v)}
                aria-expanded={alertsExpanded}
                className="flex items-center gap-1.5 text-left text-xs font-semibold text-slate-900 dark:text-slate-100 font-[var(--font-display)] hover:text-sky-600 dark:hover:text-cyan-400 transition-colors"
              >
                {alertsExpanded ? (
                  <ChevronDown className="w-3.5 h-3.5 shrink-0 text-slate-500" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 shrink-0 text-slate-500" />
                )}
                <span>
                  Spatial Alert Feed · Last 3h ({recentAlerts.length})
                </span>
              </button>
              {alertsExpanded && unackCount > 0 && (
                <button
                  type="button"
                  onClick={onAcknowledgeAllAlerts}
                  className="text-[11px] font-medium text-sky-600 dark:text-cyan-400 hover:underline shrink-0"
                >
                  Acknowledge All
                </button>
              )}
            </div>
            {alertsExpanded && (
              <div className="flex-1 overflow-y-auto ops-scroll divide-y divide-slate-200/70 dark:divide-slate-800/70">
                {recentAlerts.length === 0 ? (
                  <div className="p-4 text-center text-xs text-slate-500 dark:text-slate-400">
                    No spatial alerts in the last 3 hours. Breach or entry events will appear here automatically.
                  </div>
                ) : (
                  recentAlerts.map((alert) => (
                    <div
                      key={alert.id}
                      className={`px-3.5 py-2.5 text-xs ${
                        alert.acknowledged ? 'opacity-55' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <SeverityTag severity={alert.severity} />
                        <span className="font-mono text-[10px] tabular-nums text-slate-500 dark:text-slate-400">
                          {new Date(alert.timestamp).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          })}
                        </span>
                      </div>
                      <div className="mt-1 font-medium text-slate-900 dark:text-slate-100 truncate">
                        {alert.assetName} · {alert.ruleName}
                      </div>
                      <div className="text-[11px] text-slate-600 dark:text-slate-400">
                        {alert.reason}
                      </div>
                      <div className="mt-1.5 flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => {
                            onSelectAsset(alert.assetId);
                            onFocusLocation(alert.lat, alert.lon, 10);
                          }}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-600 dark:text-cyan-400 hover:underline"
                        >
                          <Crosshair className="w-3 h-3" />
                          Focus Target
                        </button>
                        {!alert.acknowledged && (
                          <button
                            type="button"
                            onClick={() => onAcknowledgeAlert(alert.id)}
                            className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                          >
                            <Check className="w-3 h-3" />
                            Acknowledge
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ADMIN SESSION STATUS OR LOCK GATE FOR PROTECTED TABS */}
      {activeTab !== 'operations' && !isAdminAuthenticated ? (
        <AdminGatePanel
          targetTab={activeTab}
          adminMode={adminMode}
          onSubmitPasscode={onSubmitAdminPasscode}
          onReturnToOperations={onReturnToOperations}
        />
      ) : (
        <>
          {activeTab !== 'operations' && isAdminAuthenticated && (
            <div className="px-3.5 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] flex items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
                <ShieldCheck className="w-3.5 h-3.5" />
                Admin Session Active
              </span>
              <button
                type="button"
                onClick={onLockAdmin}
                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <LogOut className="w-3 h-3" />
                Lock Admin
              </button>
            </div>
          )}

          {/* TAB 2: GEOFENCES & SPATIAL INTELLIGENCE */}
          {activeTab === 'geofences' && (
        <div className="flex-1 flex flex-col min-h-0">
          <div className="p-3.5 border-b border-slate-200 dark:border-slate-800 space-y-2.5">
            <div className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Define zoning alerts by fleet group, vessel/heli type, or specific asset list.
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onStartDrawTool('draw_polygon')}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 hover:bg-sky-700 dark:hover:bg-cyan-400 transition-colors whitespace-nowrap"
              >
                <Pentagon className="w-3.5 h-3.5" />
                New Geofence
              </button>
              <button
                type="button"
                onClick={() => onStartDrawTool('draw_circle')}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
              >
                <Circle className="w-3.5 h-3.5" />
                Draw Circle
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto ops-scroll divide-y divide-slate-200 dark:divide-slate-800">
            {geofences.map((gf) => {
              const center = getGeometryCenter(gf.geometry);
              const targetSummary =
                gf.targetMode === 'all'
                  ? 'All Assets'
                  : `${gf.targetMode.replace('by_', '').replace('_', ' ')}: ${gf.targetValues.join(', ')}`;

              return (
                <div key={gf.id} className="p-3.5 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className="w-2.5 h-2.5 rounded-xs shrink-0"
                          style={{backgroundColor: gf.color}}
                        />
                        <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {gf.name}
                        </h4>
                      </div>
                      <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                        <SeverityTag severity={gf.severity} />
                        <span aria-hidden="true">·</span>
                        <span>{gf.ruleType.replace('_', ' ')}</span>
                        <span aria-hidden="true">·</span>
                        <span>{gf.source}</span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => onToggleGeofence(gf.id)}
                      className={`px-2 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap ${
                        gf.enabled
                          ? 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400 bg-emerald-500/10'
                          : 'border-slate-300 dark:border-slate-700 text-slate-500'
                      }`}
                    >
                      {gf.enabled ? 'Active' : 'Paused'}
                    </button>
                  </div>

                  <p className="text-[11px] text-slate-600 dark:text-slate-400">
                    {gf.description}
                  </p>

                  <div className="text-[11px] font-mono text-slate-700 dark:text-slate-300 truncate">
                    Target: {targetSummary}
                    {gf.maxSpeedKts ? ` · Limit ${gf.maxSpeedKts} kt` : ''}
                    {gf.maxLoiterMinutes ? ` · Dwell ${gf.maxLoiterMinutes}m` : ''}
                  </div>

                  <div className="flex items-center gap-3 pt-1">
                    <button
                      type="button"
                      onClick={() => onFocusLocation(center[0], center[1], 9)}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-600 dark:text-cyan-400 hover:underline"
                    >
                      <Crosshair className="w-3 h-3" />
                      Locate
                    </button>
                    <button
                      type="button"
                      onClick={() => onEditGeofence(gf)}
                      className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                    >
                      <Edit3 className="w-3 h-3" />
                      Edit Rule
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteGeofence(gf.id)}
                      className="inline-flex items-center gap-1 text-[11px] text-rose-600 dark:text-rose-400 hover:underline ml-auto"
                    >
                      <Trash2 className="w-3 h-3" />
                      Delete
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 3: GIS, BASEMAPS, SHAPEFILE (.shp) & ARCGIS */}
      {activeTab === 'gis' && (
        <div className="flex-1 overflow-y-auto ops-scroll divide-y divide-slate-200 dark:divide-slate-800">
          {/* Basemap & Thailand Focus */}
          <div className="p-4 space-y-3">
            <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 font-[var(--font-display)]">
              Basemap &amp; Thailand Boundary
            </h3>
            <select
              value={basemapId}
              onChange={(e) => onBasemapChange(e.target.value as BasemapId)}
              className="w-full px-3 py-2 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100"
            >
              <option value="auto_theme">Free Default · Auto (Carto Dark / Voyager)</option>
              <option value="carto_dark">CartoDB Dark Matter (Free)</option>
              <option value="carto_voyager">CartoDB Voyager Chart (Free)</option>
              <option value="osm_standard">OpenStreetMap Standard (Free)</option>
              <option value="esri_ocean">Esri World Ocean Base (ArcGIS Tile)</option>
            </select>

            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={showSeamarks}
                onChange={onToggleSeamarks}
              />
              <span>Overlay OpenSeaMap Nautical Seamarks</span>
            </label>

            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={thailandLocked}
                onChange={onToggleThailandLock}
              />
              <span>Lock map navigation to Thailand EEZ bounds</span>
            </label>
          </div>

          {/* Predefined Extent Bookmarks Manager */}
          <div className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 font-[var(--font-display)]">
                Predefined Extent Bookmarks ({extentBookmarks.length})
              </h3>
              <button
                type="button"
                onClick={() => {
                  onResetExtentBookmarks();
                  setEditingExtentId(null);
                  setExtentFeedback('Restored default Thailand sector extents.');
                }}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400 hover:text-sky-600 dark:hover:text-cyan-400 transition-colors whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-3 h-3" />
                Restore Defaults
              </button>
            </div>

            <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              Current View: {liveMapView.lat.toFixed(4)}°, {liveMapView.lon.toFixed(4)}° · Z{liveMapView.zoom.toFixed(1)}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                const clean = newExtentLabel.trim();
                if (!clean) return;
                onCaptureExtentBookmark(clean);
                setNewExtentLabel('');
                setExtentFeedback(`Saved "${clean}" from current map view.`);
              }}
              className="flex items-center gap-2"
            >
              <input
                type="text"
                value={newExtentLabel}
                onChange={(e) => setNewExtentLabel(e.target.value)}
                placeholder="Extent name (e.g. Bongkot Rig)"
                className="flex-1 min-w-0 px-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
              />
              <button
                type="submit"
                disabled={!newExtentLabel.trim()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 hover:bg-sky-700 dark:hover:bg-cyan-400 disabled:opacity-45 transition-colors whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                Save View
              </button>
            </form>

            {extentFeedback && (
              <div className="px-2.5 py-1.5 rounded text-[11px] bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-2">
                <span>{extentFeedback}</span>
                <button
                  type="button"
                  onClick={() => setExtentFeedback(null)}
                  className="text-emerald-700 dark:text-emerald-300 hover:opacity-75"
                  aria-label="Dismiss bookmark notice"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            )}

            {extentBookmarks.length === 0 ? (
              <div className="p-3 rounded-md border border-dashed border-slate-300 dark:border-slate-700 text-center space-y-2">
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  No predefined extents saved. Pan the map and save the current view above, or restore defaults.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    onResetExtentBookmarks();
                    setExtentFeedback('Restored default Thailand sector extents.');
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <RotateCcw className="w-3 h-3" />
                  Restore Default Extents
                </button>
              </div>
            ) : (
              <div className="border border-slate-200 dark:border-slate-800 rounded-md divide-y divide-slate-200 dark:divide-slate-800 bg-white dark:bg-[#090E1A]">
                {extentBookmarks.map((ext) => {
                  const isEditing = editingExtentId === ext.id;
                  return (
                    <div key={ext.id} className="px-3 py-2 space-y-1.5">
                      {isEditing ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            const clean = editingExtentLabel.trim();
                            if (!clean) return;
                            onRenameExtentBookmark(ext.id, clean);
                            setEditingExtentId(null);
                            setExtentFeedback(`Renamed extent to "${clean}".`);
                          }}
                          className="flex items-center gap-1.5"
                        >
                          <input
                            type="text"
                            autoFocus
                            value={editingExtentLabel}
                            onChange={(e) => setEditingExtentLabel(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') {
                                setEditingExtentId(null);
                              }
                            }}
                            className="flex-1 min-w-0 px-2 py-1 text-xs rounded border border-sky-500 dark:border-cyan-500 bg-white dark:bg-[#0F172A] text-slate-900 dark:text-slate-100"
                          />
                          <button
                            type="submit"
                            disabled={!editingExtentLabel.trim()}
                            title="Save name"
                            className="p-1 rounded bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 disabled:opacity-45"
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingExtentId(null)}
                            title="Cancel rename"
                            className="p-1 rounded border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </form>
                      ) : (
                        <>
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <Bookmark className="w-3.5 h-3.5 text-sky-600 dark:text-cyan-400 shrink-0" />
                              <span className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                                {ext.label}
                              </span>
                            </div>
                            <span className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                              Z{ext.zoom}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                              {ext.center[0].toFixed(4)}°, {ext.center[1].toFixed(4)}°
                            </span>
                            <div className="flex items-center gap-2.5">
                              <button
                                type="button"
                                onClick={() =>
                                  onFocusLocation(
                                    ext.center[0],
                                    ext.center[1],
                                    ext.zoom,
                                  )
                                }
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-600 dark:text-cyan-400 hover:underline"
                              >
                                <Crosshair className="w-3 h-3" />
                                Focus
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingExtentId(ext.id);
                                  setEditingExtentLabel(ext.label);
                                }}
                                className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                              >
                                <Edit3 className="w-3 h-3" />
                                Rename
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  onDeleteExtentBookmark(ext.id);
                                  if (editingExtentId === ext.id) {
                                    setEditingExtentId(null);
                                  }
                                }}
                                className="inline-flex items-center gap-1 text-[11px] text-rose-600 dark:text-rose-400 hover:underline"
                              >
                                <Trash2 className="w-3 h-3" />
                                Delete
                              </button>
                            </div>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* WGS84 Shapefile Importer */}
          <div className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 font-[var(--font-display)]">
                Import Shapefile (.shp WGS84)
              </h3>
              <span className="text-[11px] font-mono text-slate-500">
                EPSG:4326 only
              </span>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".shp,.dbf,.prj,.zip"
              onChange={(e) => handleFilesSelected(e.target.files)}
              className="hidden"
            />

            <button
              type="button"
              disabled={shpBusy}
              onClick={() => fileInputRef.current?.click()}
              className="w-full py-4 px-3 border border-dashed border-slate-300 dark:border-slate-700 rounded-md hover:border-sky-500 dark:hover:border-cyan-500 bg-slate-50 dark:bg-[#090E1A] flex flex-col items-center justify-center gap-1.5 text-center transition-colors"
            >
              <FileUp className="w-4 h-4 text-sky-600 dark:text-cyan-400" />
              <span className="text-xs font-medium text-slate-800 dark:text-slate-200">
                {shpBusy ? 'Parsing WGS84 Shapefile...' : 'Select .shp (+ .dbf/.prj) or .zip'}
              </span>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Validates WGS84 coordinates and rejects projected CRS
              </span>
            </button>

            <button
              type="button"
              disabled={shpBusy}
              onClick={() => {
                setShpBusy(true);
                setShpStatus(null);
                onLoadSampleShapefile()
                  .then(() =>
                    setShpStatus({
                      type: 'ok',
                      msg: 'Loaded generated binary WGS84 Gulf Pipeline .shp layer.',
                    }),
                  )
                  .catch((err) =>
                    setShpStatus({
                      type: 'err',
                      msg: err instanceof Error ? err.message : 'Failed.',
                    }),
                  )
                  .finally(() => setShpBusy(false));
              }}
              className="w-full px-3 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            >
              Load Sample Gulf Corridor (.shp)
            </button>

            {shpStatus && (
              <div
                className={`p-2.5 rounded-md text-[11px] border ${
                  shpStatus.type === 'ok'
                    ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
                    : 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300'
                }`}
              >
                {shpStatus.msg}
              </div>
            )}
          </div>

          {/* ArcGIS Enterprise Connector */}
          <div className="p-4 space-y-3">
            <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 font-[var(--font-display)]">
              ArcGIS Enterprise Map / Feature Service
            </h3>
            <form onSubmit={handleArcGisSubmit} className="space-y-2">
              <input
                type="url"
                placeholder="https://.../arcgis/rest/services/.../MapServer"
                value={arcgisUrl}
                onChange={(e) => setArcgisUrl(e.target.value)}
                className="w-full px-3 py-1.5 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100"
              />
              <button
                type="submit"
                disabled={arcgisBusy}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 hover:opacity-90 disabled:opacity-50"
              >
                <Globe className="w-3.5 h-3.5" />
                {arcgisBusy ? 'Probing ArcGIS REST...' : 'Attach ArcGIS Service Layer'}
              </button>
            </form>
            {arcgisError && (
              <div className="p-2 rounded-md text-[11px] bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300">
                {arcgisError}
              </div>
            )}
          </div>

          {/* Active GIS Overlays Stack */}
          <div className="p-4 space-y-2.5">
            <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 font-[var(--font-display)]">
              Overlay Layers ({gisLayers.length})
            </h3>
            {gisLayers.length === 0 ? (
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                No Shapefiles or ArcGIS enterprise overlays attached yet.
              </p>
            ) : (
              <div className="space-y-2.5">
                {gisLayers.map((layer) => (
                  <div
                    key={layer.id}
                    className="p-2.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090E1A] space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0 flex items-center gap-2">
                        <span
                          className="w-2.5 h-2.5 rounded-xs shrink-0"
                          style={{backgroundColor: layer.color}}
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                            {layer.name}
                          </div>
                          <div className="text-[10px] font-mono text-slate-500">
                            {layer.kind.replace('_', ' ')} · {layer.crsLabel} ·{' '}
                            {layer.featureCount} features
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onToggleGisLayer(layer.id)}
                          className="p-1 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                        >
                          {layer.visible ? (
                            <Eye className="w-3.5 h-3.5" />
                          ) : (
                            <EyeOff className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveGisLayer(layer.id)}
                          className="p-1 text-rose-500 hover:text-rose-700"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="text-[10px] text-slate-500">Opacity</span>
                      <input
                        type="range"
                        min={0.1}
                        max={1}
                        step={0.05}
                        value={layer.opacity}
                        onChange={(e) =>
                          onOpacityGisLayer(layer.id, Number(e.target.value))
                        }
                        className="flex-1 h-1 accent-sky-600 dark:accent-cyan-500"
                      />
                    </div>

                    {layer.kind === 'shapefile' && layer.geojson && (
                      <button
                        type="button"
                        onClick={() => onPromoteLayerToGeofence(layer.id)}
                        className="w-full inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded border border-sky-500/40 text-sky-700 dark:text-cyan-400 hover:bg-sky-500/10 transition-colors"
                      >
                        <Plus className="w-3 h-3" />
                        Promote Polygons to Alert Geofences
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: STANDARD API ADAPTERS */}
      {activeTab === 'adapters' && (
        <div className="flex-1 overflow-y-auto ops-scroll divide-y divide-slate-200 dark:divide-slate-800">
          {/* Section 1: Test and Add API from source */}
          <section className="p-4 space-y-2.5">
            <div>
              <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 font-[var(--font-display)]">
                1. Test and Add API from source
              </h3>
              <p className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-400">
                Test an AIS, ADS-B, Weather Radar, or MetOcean JSON endpoint and assign an Alias to register it in Manage APIs.
              </p>
            </div>

            <form onSubmit={handleAddSource} className="space-y-2">
              <div className="grid grid-cols-5 gap-2">
                <input
                  type="text"
                  placeholder="Alias (required)"
                  value={sourceAlias}
                  onChange={(e) => setSourceAlias(e.target.value)}
                  className="col-span-3 px-3 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100"
                />
                <select
                  value={sourceDomain}
                  onChange={(e) => setSourceDomain(e.target.value as ApiAdapterDomain)}
                  aria-label="API source domain"
                  className="col-span-2 px-2 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100"
                >
                  <option value="vessel">Vessel AIS</option>
                  <option value="helicopter">Helicopter ADS-B</option>
                  <option value="metocean">MetOcean / Radar</option>
                </select>
              </div>

              <input
                type="text"
                placeholder="https://api.example.com/v1/tracks or weather-maps.json"
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
                className="w-full px-3 py-1.5 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100"
              />

              <input
                type="password"
                placeholder="Optional Bearer / API token"
                value={sourceToken}
                onChange={(e) => setSourceToken(e.target.value)}
                className="w-full px-3 py-1.5 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100"
              />

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={sourceBusy !== null}
                  onClick={handleTestSource}
                  className="px-3 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                >
                  {sourceBusy === 'test' ? 'Testing...' : 'Test Source'}
                </button>
                <button
                  type="submit"
                  disabled={sourceBusy !== null}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 hover:bg-sky-700 dark:hover:bg-cyan-400 disabled:opacity-50 whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {sourceBusy === 'add' ? 'Adding...' : 'Add to Manage APIs'}
                </button>
              </div>
            </form>

            {sourceFeedback && (
              <div
                className={`p-2 rounded-md text-[11px] border ${
                  sourceFeedback.type === 'ok'
                    ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
                    : 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300'
                }`}
              >
                {sourceFeedback.msg}
              </div>
            )}

            {sourcePreview && (
              <pre className="p-2.5 rounded-md bg-slate-100 dark:bg-[#090E1A] border border-slate-200 dark:border-slate-800 text-[10px] font-mono text-slate-800 dark:text-slate-200 overflow-x-auto max-h-40">
                {sourcePreview}
              </pre>
            )}
          </section>

          {/* Section 2: Manage APIs */}
          <section className="p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 font-[var(--font-display)]">
                2. Manage APIs ({managedApis.length})
              </h3>
              <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {managedApis.filter((m) => m.enabled).length} active
              </span>
            </div>

            {managedApis.length === 0 ? (
              <div className="p-3 rounded-md border border-dashed border-slate-300 dark:border-slate-700 text-[11px] text-slate-500 dark:text-slate-400">
                No API sources added to the map yet. Add a custom source above or expand Live Free APIs below.
              </div>
            ) : (
              <div className="space-y-2">
                {managedApis.map((api) => {
                  const stationCount = api.metoceanStations?.length ?? 0;
                  const summaryCount =
                    api.domain === 'metocean'
                      ? `${stationCount} stations${api.radarTileUrl ? ' + radar' : ''}`
                      : `${api.tracks.length} tracks`;
                  return (
                    <div
                      key={api.id}
                      className={`p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090E1A] space-y-2 ${
                        api.enabled ? '' : 'opacity-65'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            {api.domain === 'helicopter' ? (
                              <HelicopterIcon className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                            ) : api.domain === 'metocean' ? (
                              <CloudRain className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400 shrink-0" />
                            ) : (
                              <Ship className="w-3.5 h-3.5 text-sky-600 dark:text-cyan-400 shrink-0" />
                            )}
                            <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                              {api.alias}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                            {api.domain}
                            <span aria-hidden="true"> · </span>
                            {summaryCount}
                            <span aria-hidden="true"> · </span>
                            <span
                              className={
                                api.enabled
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-slate-500 dark:text-slate-400'
                              }
                            >
                              {api.enabled ? 'Enabled' : 'Disabled'}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate">
                        {api.endpointUrl}
                      </div>

                      <div className="flex items-center gap-2 pt-0.5">
                        <button
                          type="button"
                          onClick={() => onToggleManagedApi(api.id)}
                          className={`flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded border transition-colors ${
                            api.enabled
                              ? 'border-amber-500/40 text-amber-700 dark:text-amber-300 hover:bg-amber-500/10'
                              : 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10'
                          }`}
                        >
                          <Power className="w-3 h-3" />
                          {api.enabled ? 'Disable' : 'Enable'}
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveManagedApi(api.id)}
                          className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded border border-rose-500/40 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 transition-colors"
                        >
                          <Trash2 className="w-3 h-3" />
                          Remove
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Section 3: Live Free APIs list (Collapse/Expand, default collapsed) */}
          <section className="p-4 space-y-2.5">
            <button
              type="button"
              onClick={() => setLiveFreeExpanded((v) => !v)}
              aria-expanded={liveFreeExpanded}
              className="w-full flex items-center justify-between gap-2 text-left group"
            >
              <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 font-[var(--font-display)] group-hover:text-sky-600 dark:group-hover:text-cyan-400 transition-colors">
                3. Live Free APIs list ({FREE_LIVE_API_PRESETS.length})
              </span>
              {liveFreeExpanded ? (
                <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
              ) : (
                <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
              )}
            </button>

            {liveFreeExpanded && (
              <div className="space-y-2.5 pt-1">
                <p className="text-[11px] text-slate-600 dark:text-slate-400">
                  Keyless AIS, ADS-B, Weather Radar, and MetOcean endpoints ready to overlay onto the map.
                </p>

                {freePresetStatus && (
                  <div
                    className={`p-2 rounded-md text-[11px] border ${
                      freePresetStatus.type === 'ok'
                        ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
                        : 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300'
                    }`}
                  >
                    {freePresetStatus.msg}
                  </div>
                )}

                <div className="space-y-2">
                  {FREE_LIVE_API_PRESETS.map((preset) => {
                    const alreadyAdded = managedApis.some((m) => m.id === preset.id);
                    const isBusy = freePresetBusyId === preset.id;
                    const domainLabel =
                      preset.domain === 'vessel'
                        ? 'Vessel AIS'
                        : preset.domain === 'metocean'
                          ? 'Weather Radar / MetOcean'
                          : 'Aircraft / Heli ADS-B';
                    return (
                      <div
                        key={preset.id}
                        className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090E1A] space-y-2"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                            {preset.name}
                          </div>
                          <div className="mt-0.5 text-[10px] font-mono text-slate-500 dark:text-slate-400">
                            {domainLabel}
                            <span aria-hidden="true"> · </span>
                            Alias: {preset.defaultAlias}
                          </div>
                        </div>
                        <p className="text-[11px] text-slate-600 dark:text-slate-400">
                          {preset.description}
                        </p>
                        <button
                          type="button"
                          disabled={freePresetBusyId !== null}
                          onClick={() => handleAddFreePreset(preset)}
                          className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 hover:bg-sky-700 dark:hover:bg-cyan-400 disabled:opacity-50 transition-colors"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          {isBusy
                            ? 'Loading feed...'
                            : alreadyAdded
                              ? 'Refresh & Add into map'
                              : 'Add into map'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </section>

          {/* Section 4: Support Standard API Schemas docs (Collapse/Expand, default collapsed) */}
          <section className="p-4 space-y-2.5">
            <button
              type="button"
              onClick={() => setSchemasExpanded((v) => !v)}
              aria-expanded={schemasExpanded}
              className="w-full flex items-center justify-between gap-2 text-left group"
            >
              <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 font-[var(--font-display)] group-hover:text-sky-600 dark:group-hover:text-cyan-400 transition-colors">
                4. Support Standard API Schemas docs ({API_ADAPTER_CATALOG.length})
              </span>
              {schemasExpanded ? (
                <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
              ) : (
                <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
              )}
            </button>

            {schemasExpanded && (
              <div className="space-y-2.5 pt-1">
                <p className="text-[11px] text-slate-600 dark:text-slate-400">
                  Supported maritime AIS, aviation ADS-B, Weather Radar, and MetOcean JSON schemas normalized by the proxy adapter.
                </p>

                <div className="space-y-2.5">
                  {API_ADAPTER_CATALOG.map((adapter) => {
                    const isExpanded = expandedSchemaId === adapter.id;
                    return (
                      <div
                        key={adapter.id}
                        className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090E1A] space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                            {adapter.name}
                          </span>
                          <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 shrink-0">
                            {adapter.protocol}
                          </span>
                        </div>

                        <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                          {adapter.domain}
                          <span aria-hidden="true"> · </span>
                          Auth: {adapter.authScheme}
                        </div>

                        <p className="text-[11px] text-slate-600 dark:text-slate-400">
                          {adapter.description}
                        </p>

                        <div className="text-[10px] font-mono text-slate-500 truncate">
                          {adapter.defaultEndpoint}
                        </div>

                        <ul className="pt-1 space-y-0.5 text-[10px] font-mono text-slate-600 dark:text-slate-300">
                          {adapter.mappedFields.map((mapping) => (
                            <li key={mapping}>{mapping}</li>
                          ))}
                        </ul>

                        <button
                          type="button"
                          onClick={() =>
                            setExpandedSchemaId(isExpanded ? null : adapter.id)
                          }
                          className="inline-flex items-center gap-1 pt-1 text-[11px] font-medium text-sky-600 dark:text-cyan-400 hover:underline"
                        >
                          <FileText className="w-3 h-3" />
                          {isExpanded ? 'Hide Sample JSON Schema' : 'View Sample JSON Schema'}
                        </button>

                        {isExpanded && (
                          <pre className="p-2 rounded bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 text-[10px] font-mono text-slate-800 dark:text-slate-200 overflow-x-auto">
                            {JSON.stringify(adapter.samplePayload, null, 2)}
                          </pre>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </section>
        </div>
      )}
        </>
      )}
    </aside>
  );
}
