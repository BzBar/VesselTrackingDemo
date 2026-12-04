import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {LogOut, Moon, Sun} from 'lucide-react';
import {can, type Me, useLogout} from './api/auth.ts';
import {api, call} from './api/client.ts';
import type {components} from './api/schema';
import {AssetInspectorPanel} from './components/AssetInspectorPanel.tsx';
import {GeofenceRuleModal} from './components/GeofenceRuleModal.tsx';
import {OperationsDrawer} from './components/OperationsDrawer.tsx';
import {UsersPanel} from './components/UsersPanel.tsx';
import {ThailandMapViewport} from './components/ThailandMapViewport.tsx';
import {
  INITIAL_FLEET,
  INITIAL_GEOFENCES,
  SECTOR_PRESETS,
  THAILAND_FACILITIES,
} from './data/thailandFleetSeed.ts';
import type {
  ApiAdapterDomain,
  AssetDomain,
  BasemapId,
  ExtentBookmark,
  FreeLiveApiPreset,
  GeoJsonFeatureCollection,
  GeofenceGeometry,
  GeofenceZone,
  GisOverlayLayer,
  ManagedApiSource,
  MapToolMode,
  MapViewportSnapshot,
  MetOceanStation,
  SpatialAlertEvent,
  TrackAsset,
  WeatherLayerState,
  WindGridPayload,
  WorkspaceTab,
} from './types/tracking.ts';
import {profileBadge, useRuntimeConfig} from './utils/runtimeConfig.ts';
import {evaluateGeofences, type ZonePresenceState} from './utils/geofenceEngine.ts';
import {
  buildSampleGulfCorridorShpFile,
  convertShapefilePolygonsToGeofences,
  parseShapefileUpload,
} from './utils/shapefileParser.ts';
import {
  computeBearingDeg,
  getGeometryCenter,
  haversineDistanceNm,
  movePointAlongBearing,
} from './utils/spatialMath.ts';

const LAYER_COLORS = ['#06B6D4', '#F59E0B', '#10B981', '#8B5CF6', '#EC4899'];
const EXTENT_BOOKMARKS_STORAGE_KEY = 'vessel_tracking_extent_bookmarks_v1';
const DEMO_AIS_PATH = '/api/v1/feeds/demo-ais';
// Nav tabs: [id, desktop label, mobile label, permission needed (SPEC §5.7)].
const TABS: Array<[WorkspaceTab, string, string, string | null]> = [
  ['operations', 'Live Operations', 'Operations', null],
  ['geofences', 'Geofences & Rules', 'Geofences', 'geofences:manage'],
  ['gis', 'GIS & Basemaps', 'GIS / .shp', 'gis:manage'],
  ['adapters', 'API Adapters', 'APIs', 'data_sources:manage'],
  ['users', 'Users', 'Users', 'users:manage'],
];

type NormalizedTrack = components['schemas']['NormalizedTrack'];
interface FeedResult {
  adapterType: string;
  tracks: NormalizedTrack[];
  metoceanStations?: Array<Omit<MetOceanStation, 'sourceAlias'>>;
  radarTileUrl?: string;
}

function loadInitialExtentBookmarks(): ExtentBookmark[] {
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

function mapNormalizedTracksToAssets(
  tracks: NormalizedTrack[],
  domain: AssetDomain,
  alias: string,
  sourceId: string,
): TrackAsset[] {
  return tracks.map((t, idx) => ({
    id: `${sourceId}-${t.identifier}-${idx}`,
    domain,
    identifier: t.identifier,
    callsign: t.callsign ?? t.identifier,
    name: t.name || t.callsign || t.identifier,
    assetType: domain === 'vessel' ? 'PSV' : 'AW139',
    fleetGroup:
      domain === 'vessel' ? 'Third-Party Transit' : 'U-Tapao Aviation Ops',
    lat: t.lat,
    lon: t.lon,
    speedKts: Math.max(0, t.speed_kts ?? 0),
    headingDeg: t.heading_deg ?? 0,
    altitudeFt: domain === 'vessel' ? 0 : Math.max(0, t.altitude_ft ?? 0),
    navStatus: `Live API (${alias})`,
    destination: t.destination || 'THAILAND',
    etaLabel: 'LIVE',
    operator: alias,
    sourceAdapter: alias,
    trail: [[t.lat, t.lon]],
    waypoints: [[t.lat, t.lon]],
    waypointIndex: 0,
    baseSpeedKts: Math.max(0, t.speed_kts ?? 0),
  }));
}

export default function App({me}: {me: Me}) {
  const allowed = (tab: WorkspaceTab) => {
    const permission = TABS.find(([id]) => id === tab)?.[3];
    return !permission || can(me, permission);
  };
  const [isDark, setIsDark] = useState(true);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('operations');

  const [assets, setAssets] = useState<TrackAsset[]>(INITIAL_FLEET);
  const [managedApis, setManagedApis] = useState<ManagedApiSource[]>([]);
  const [geofences, setGeofences] = useState<GeofenceZone[]>(INITIAL_GEOFENCES);
  const [alerts, setAlerts] = useState<SpatialAlertEvent[]>([]);
  const [gisLayers, setGisLayers] = useState<GisOverlayLayer[]>([]);
  const [windGrid, setWindGrid] = useState<WindGridPayload | null>(null);

  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
  const [followAssetId, setFollowAssetId] = useState<string | null>(null);
  const [basemapId, setBasemapId] = useState<BasemapId>('auto_theme');
  const [showSeamarks, setShowSeamarks] = useState(true);
  const [thailandLocked, setThailandLocked] = useState(true);
  const [extentBookmarks, setExtentBookmarks] = useState<ExtentBookmark[]>(
    loadInitialExtentBookmarks,
  );
  const [liveMapView, setLiveMapView] = useState<MapViewportSnapshot>({
    lat: 9.15,
    lon: 101.25,
    zoom: 7,
  });

  const [windVisible, setWindVisible] = useState(true);
  const [windAltitudeMode, setWindAltitudeMode] = useState<'10m' | '80m'>('10m');
  const [showWaveLayer, setShowWaveLayer] = useState(false);
  const [showSwellLayer, setShowSwellLayer] = useState(false);
  const [showRadarLayer, setShowRadarLayer] = useState(false);
  const [marineStations, setMarineStations] = useState<MetOceanStation[]>([]);
  const [liveRadarTileUrl, setLiveRadarTileUrl] = useState<string | null>(null);

  const [simRunning, setSimRunning] = useState(true);
  const [simSpeed, setSimSpeed] = useState<number>(2);
  const [toolMode, setToolMode] = useState<MapToolMode>('pan');
  const [flyToTarget, setFlyToTarget] = useState<{
    lat: number;
    lon: number;
    zoom?: number;
    nonce: number;
  } | null>(null);

  const [draftGeometry, setDraftGeometry] = useState<GeofenceGeometry | null>(null);
  const [editingZone, setEditingZone] = useState<GeofenceZone | null>(null);

  const logout = useLogout();

  const presenceRef = useRef<Map<string, ZonePresenceState>>(new Map());

  useEffect(() => {
    try {
      window.localStorage.setItem(
        EXTENT_BOOKMARKS_STORAGE_KEY,
        JSON.stringify(extentBookmarks),
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [extentBookmarks]);

  // Sync Tailwind dark class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (isDark) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [isDark]);

  // Fetch live Open-Meteo Thailand wind vector grid
  useEffect(() => {
    let active = true;
    const loadWind = async () => {
      try {
        const data = (await call(api.GET('/api/v1/weather/wind'))) as WindGridPayload;
        if (active) setWindGrid(data);
      } catch {
        // Keep existing wind grid on transient failure
      }
    };
    loadWind();
    const timer = setInterval(loadWind, 10 * 60 * 1000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  // Fetch live Open-Meteo Marine wave/swell buoys & RainViewer radar
  useEffect(() => {
    let active = true;
    const loadMarineAndRadar = async () => {
      try {
        const [marine, radar] = await Promise.allSettled([
          call(api.GET('/api/v1/weather/marine')),
          call(api.GET('/api/v1/weather/radar')),
        ]);
        if (active && marine.status === 'fulfilled') {
          setMarineStations(marine.value.stations as MetOceanStation[]);
        }
        if (active && radar.status === 'fulfilled') {
          setLiveRadarTileUrl(radar.value.tileUrl ?? null);
        }
      } catch {
        // Keep existing marine/radar state on transient failure
      }
    };
    loadMarineAndRadar();
    const timer = setInterval(loadMarineAndRadar, 5 * 60 * 1000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  const externalApiAssets = useMemo(
    () => managedApis.filter((m) => m.enabled).flatMap((m) => m.tracks),
    [managedApis],
  );

  const weatherLayerState: WeatherLayerState = useMemo(
    () => ({
      wind: windVisible,
      windAltitude: windAltitudeMode,
      wave: showWaveLayer,
      swell: showSwellLayer,
      radar: showRadarLayer,
    }),
    [windVisible, windAltitudeMode, showWaveLayer, showSwellLayer, showRadarLayer],
  );

  const metoceanWeatherApis = useMemo(
    () => managedApis.filter((m) => m.domain === 'metocean'),
    [managedApis],
  );

  const activeMetoceanStations = useMemo(() => {
    const customStations = managedApis
      .filter((m) => m.enabled)
      .flatMap((m) => m.metoceanStations ?? []);
    const waveStations = showWaveLayer
      ? marineStations.map((s) => ({
          ...s,
          id: `${s.id}-wave`,
          kind: 'buoy' as const,
          summary: `Wave 1 (Hm0): ${s.waveHeightM ?? '--'}m @ ${s.waveDirDeg ?? '--'}° · ${s.wavePeriodS ?? '--'}s`,
          sourceAlias: 'Wave 1 · Significant Wave',
        }))
      : [];
    const swellStations = showSwellLayer
      ? marineStations.map((s) => ({
          ...s,
          id: `${s.id}-swell`,
          name: `${s.name} (Swell)`,
          lat: s.lat - 0.14,
          lon: s.lon + 0.14,
          kind: 'metocean' as const,
          summary: `Wave 2 (Swell): ${s.swellHeightM ?? '--'}m · WindWave ${s.windWaveHeightM ?? '--'}m · SST ${s.seaTempC ?? '--'}°C`,
          sourceAlias: 'Wave 2 · Swell & SST',
        }))
      : [];
    return [...customStations, ...waveStations, ...swellStations];
  }, [managedApis, marineStations, showWaveLayer, showSwellLayer]);

  const activeRadarTileUrls = useMemo(() => {
    const customUrls = managedApis
      .filter((m) => m.enabled && Boolean(m.radarTileUrl))
      .map((m) => m.radarTileUrl as string);
    if (showRadarLayer && liveRadarTileUrl && !customUrls.includes(liveRadarTileUrl)) {
      return [...customUrls, liveRadarTileUrl];
    }
    return customUrls;
  }, [managedApis, showRadarLayer, liveRadarTileUrl]);

  const combinedAssets = useMemo(
    () => [...assets, ...externalApiAssets],
    [assets, externalApiAssets],
  );

  // Simulation tick & spatial geofence evaluator
  useEffect(() => {
    if (!simRunning) return;

    const timer = setInterval(() => {
      const nowMs = Date.now();
      setAssets((prevAssets) => {
        const nextAssets = prevAssets.map((asset) => {
          const targetWp = asset.waypoints[asset.waypointIndex];
          if (!targetWp) return asset;

          const distToWpNm = haversineDistanceNm(
            asset.lat,
            asset.lon,
            targetWp[0],
            targetWp[1],
          );

          // Advance distance scaled for crisp visible motion on Gulf scale
          const stepSeconds = 12 * simSpeed;
          const stepNm = (asset.baseSpeedKts * stepSeconds) / 3600;

          let nextLat = asset.lat;
          let nextLon = asset.lon;
          let nextWpIndex = asset.waypointIndex;
          let heading = asset.headingDeg;

          if (distToWpNm <= stepNm) {
            nextLat = targetWp[0];
            nextLon = targetWp[1];
            nextWpIndex = (asset.waypointIndex + 1) % asset.waypoints.length;
            const upcoming = asset.waypoints[nextWpIndex];
            heading = computeBearingDeg(nextLat, nextLon, upcoming[0], upcoming[1]);
          } else {
            heading = computeBearingDeg(
              asset.lat,
              asset.lon,
              targetWp[0],
              targetWp[1],
            );
            [nextLat, nextLon] = movePointAlongBearing(
              asset.lat,
              asset.lon,
              heading,
              stepNm,
            );
          }

          const nextTrail = [...asset.trail, [nextLat, nextLon] as [number, number]].slice(
            -26,
          );

          return {
            ...asset,
            lat: nextLat,
            lon: nextLon,
            headingDeg: heading,
            waypointIndex: nextWpIndex,
            trail: nextTrail,
          };
        });

        const triggered = evaluateGeofences(
          [...nextAssets, ...externalApiAssets],
          geofences,
          presenceRef.current,
          nowMs,
          simSpeed,
        );

        const threeHoursAgo = nowMs - 3 * 60 * 60 * 1000;
        if (triggered.length > 0) {
          setAlerts((prevAlerts) =>
            [...triggered, ...prevAlerts]
              .filter((a) => new Date(a.timestamp).getTime() >= threeHoursAgo)
              .slice(0, 60),
          );
        } else {
          setAlerts((prevAlerts) => {
            const filtered = prevAlerts.filter(
              (a) => new Date(a.timestamp).getTime() >= threeHoursAgo,
            );
            return filtered.length === prevAlerts.length ? prevAlerts : filtered;
          });
        }

        return nextAssets;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [simRunning, simSpeed, geofences, externalApiAssets]);

  const alertingAssetIds = useMemo(() => {
    const set = new Set<string>();
    for (const alt of alerts) {
      if (!alt.acknowledged) set.add(alt.assetId);
    }
    return set;
  }, [alerts]);

  const selectedAsset = useMemo(
    () => combinedAssets.find((a) => a.id === selectedAssetId) ?? null,
    [combinedAssets, selectedAssetId],
  );

  const handleFocusLocation = useCallback(
    (lat: number, lon: number, zoom?: number) => {
      setFlyToTarget({lat, lon, zoom, nonce: Date.now()});
    },
    [],
  );

  const handleSelectGeofence = useCallback(
    (zoneId: string) => {
      const found = geofences.find((g) => g.id === zoneId);
      if (found) {
        setEditingZone(found);
        setDraftGeometry(found.geometry);
      }
    },
    [geofences],
  );

  const handleGeometryDrawn = useCallback((geometry: GeofenceGeometry) => {
    setToolMode('pan');
    setEditingZone(null);
    setDraftGeometry(geometry);
  }, []);

  const handleSaveGeofence = useCallback((zone: GeofenceZone) => {
    setGeofences((prev) => {
      const exists = prev.some((g) => g.id === zone.id);
      return exists ? prev.map((g) => (g.id === zone.id ? zone : g)) : [zone, ...prev];
    });
    setDraftGeometry(null);
    setEditingZone(null);
    setActiveTab('geofences');
  }, []);

  const handleUploadShapefile = useCallback(async (files: FileList | File[]) => {
    const parsed = await parseShapefileUpload(files);
    const color = LAYER_COLORS[gisLayers.length % LAYER_COLORS.length];
    const newLayer: GisOverlayLayer = {
      id: `shp-${Date.now()}`,
      name: parsed.layerName,
      kind: 'shapefile',
      visible: true,
      opacity: 0.9,
      color,
      crsLabel: parsed.crsLabel,
      featureCount: parsed.featureCount,
      geojson: parsed.geojson,
    };
    setGisLayers((prev) => [newLayer, ...prev]);

    // Zoom to first coordinate if inside Thailand
    const firstFeat = parsed.geojson.features[0];
    if (firstFeat?.geometry) {
      const coords = firstFeat.geometry.coordinates as unknown;
      const findFirstPair = (node: unknown): [number, number] | null => {
        if (!Array.isArray(node) || node.length === 0) return null;
        if (typeof node[0] === 'number' && typeof node[1] === 'number') {
          return [node[1], node[0]];
        }
        return findFirstPair(node[0]);
      };
      const pt = findFirstPair(coords);
      if (pt) {
        setFlyToTarget({lat: pt[0], lon: pt[1], zoom: 8, nonce: Date.now()});
      }
    }
  }, [gisLayers.length]);

  const handleLoadSampleShapefile = useCallback(async () => {
    const file = buildSampleGulfCorridorShpFile();
    await handleUploadShapefile([file]);
  }, [handleUploadShapefile]);

  const handlePromoteLayerToGeofence = useCallback(
    (layerId: string) => {
      const layer = gisLayers.find((l) => l.id === layerId);
      if (!layer?.geojson) return;
      const newZones = convertShapefilePolygonsToGeofences(
        layer.name,
        layer.geojson,
        layer.color,
      );
      if (newZones.length > 0) {
        setGeofences((prev) => [...newZones, ...prev]);
        setActiveTab('geofences');
        const center = getGeometryCenter(newZones[0].geometry);
        setFlyToTarget({lat: center[0], lon: center[1], zoom: 8, nonce: Date.now()});
      }
    },
    [gisLayers],
  );

  const handleAddArcGisLayer = useCallback(
    async (serviceUrl: string) => {
      const meta = await call(
        api.POST('/api/v1/gis/arcgis/probe', {body: {url: serviceUrl}}),
      );

      const isFeatureLayer = /FeatureServer\/\d+$/i.test(serviceUrl);
      const color = LAYER_COLORS[gisLayers.length % LAYER_COLORS.length];

      if (isFeatureLayer) {
        const featData = await call(
          api.GET('/api/v1/gis/arcgis/feature', {params: {query: {url: serviceUrl}}}),
        );
        const geojson = featData.geojson as GeoJsonFeatureCollection;
        setGisLayers((prev) => [
          {
            id: `arcgis-${Date.now()}`,
            name: meta.serviceName || 'ArcGIS Feature Layer',
            kind: 'arcgis_featureserver',
            visible: true,
            opacity: 0.85,
            color,
            crsLabel: 'WGS84 (outSR=4326)',
            featureCount: geojson.features.length,
            geojson,
            serviceUrl,
          },
          ...prev,
        ]);
        return;
      }

      setGisLayers((prev) => [
        {
          id: `arcgis-${Date.now()}`,
          name: meta.serviceName || 'ArcGIS MapServer',
          kind: 'arcgis_mapserver',
          visible: true,
          opacity: 0.8,
          color,
          crsLabel: 'ArcGIS REST',
          featureCount: 1,
          serviceUrl,
          arcgisMeta: {
            serviceName: meta.serviceName || 'ArcGIS MapServer',
            capabilities: meta.capabilities || 'Map',
            isTiled: Boolean(meta.tileInfo),
          },
        },
        ...prev,
      ]);
    },
    [gisLayers.length],
  );

  // The API tests stored sources only (gap G5: the token never comes back to the browser), so an
  // ad-hoc test stores a disabled source, tests it and deletes it again.
  const handleTestApiSource = useCallback(
    async (
      endpointUrl: string,
      authToken: string,
      domain: ApiAdapterDomain,
      adapterKind?: string,
    ): Promise<FeedResult> => {
      const url = endpointUrl.trim();
      if (url === DEMO_AIS_PATH || url.startsWith(`${DEMO_AIS_PATH}?`)) {
        const demo = await call(api.GET('/api/v1/feeds/demo-ais'));
        return {adapterType: demo.adapterType, tracks: demo.sample};
      }
      if (domain === 'metocean') {
        throw new Error('Custom MetOcean endpoints are not supported yet. Use the MetOcean presets.');
      }
      const source = await call(
        api.POST('/api/v1/sources', {
          body: {
            alias: `ui-test-${crypto.randomUUID()}`,
            adapter_kind:
              adapterKind === 'opensky' || adapterKind === 'adsb_v2' ? adapterKind : 'custom_json',
            domain,
            endpoint_url: url,
            enabled: false,
            priority: 0,
            ...(authToken.trim() ? {secret: authToken.trim()} : {}),
          },
        }),
      );
      const path = {params: {path: {source_id: source.id}}};
      try {
        const result = await call(api.POST('/api/v1/sources/{source_id}/test', path));
        return {adapterType: result.adapterType, tracks: result.sample};
      } finally {
        await api.DELETE('/api/v1/sources/{source_id}', path).catch(() => undefined);
      }
    },
    [],
  );

  const handleAddManagedApi = useCallback(
    async (input: {
      alias: string;
      domain: ApiAdapterDomain;
      endpointUrl: string;
      authToken: string;
      adapterKind?: ManagedApiSource['adapterKind'];
    }) => {
      const cleanAlias = input.alias.trim();
      if (!cleanAlias) {
        throw new Error('Please enter an Alias before adding this API.');
      }
      const result = await handleTestApiSource(
        input.endpointUrl,
        input.authToken,
        input.domain,
        input.adapterKind,
      );
      const sourceId = `api-${Date.now()}`;
      const isMetocean =
        input.domain === 'metocean' ||
        result.adapterType === 'metocean_marine' ||
        result.adapterType === 'weather_radar' ||
        Boolean(result.radarTileUrl) ||
        Boolean(result.metoceanStations?.length);

      const mappedTracks = isMetocean
        ? []
        : mapNormalizedTracksToAssets(
            result.tracks ?? [],
            input.domain === 'vessel' ? 'vessel' : 'helicopter',
            cleanAlias,
            sourceId,
          );

      const mappedStations: MetOceanStation[] = (
        result.metoceanStations ?? []
      ).map((s, idx) => ({
        ...s,
        id: `${sourceId}-${s.id}-${idx}`,
        sourceAlias: cleanAlias,
      }));

      const detectedKind: ManagedApiSource['adapterKind'] =
        result.adapterType === 'opensky' ||
        result.adapterType === 'adsb_v2' ||
        result.adapterType === 'ais_demo' ||
        result.adapterType === 'metocean_marine' ||
        result.adapterType === 'weather_radar'
          ? result.adapterType
          : input.adapterKind || 'custom';

      const newSource: ManagedApiSource = {
        id: sourceId,
        alias: cleanAlias,
        domain: isMetocean ? 'metocean' : input.domain,
        endpointUrl: input.endpointUrl.trim(),
        adapterKind: detectedKind,
        enabled: true,
        tracks: mappedTracks,
        metoceanStations: mappedStations,
        radarTileUrl: result.radarTileUrl,
        lastSyncedAt: new Date().toISOString(),
      };
      setManagedApis((prev) => [newSource, ...prev]);

      if (isMetocean) {
        return `Added "${cleanAlias}" to Manage APIs (${mappedStations.length} station(s)${result.radarTileUrl ? ' + live radar tiles' : ''}).`;
      }
      return `Added "${cleanAlias}" to Manage APIs (${mappedTracks.length} track(s) overlaid).`;
    },
    [handleTestApiSource],
  );

  const handleAddFreePresetToMap = useCallback(
    async (preset: FreeLiveApiPreset) => {
      // MetOcean presets map to the built-in weather proxies (the source test has no MetOcean parser).
      const result: FeedResult =
        preset.adapterKind === 'metocean_marine'
          ? {
              adapterType: preset.adapterKind,
              tracks: [],
              metoceanStations: (await call(api.GET('/api/v1/weather/marine')))
                .stations as MetOceanStation[],
            }
          : preset.adapterKind === 'weather_radar'
            ? {
                adapterType: preset.adapterKind,
                tracks: [],
                radarTileUrl:
                  (await call(api.GET('/api/v1/weather/radar'))).tileUrl ?? undefined,
              }
            : await handleTestApiSource(preset.endpointUrl, '', preset.domain, preset.adapterKind);
      const isMetocean = preset.domain === 'metocean';
      const mappedTracks = isMetocean
        ? []
        : mapNormalizedTracksToAssets(
            result.tracks ?? [],
            preset.domain === 'vessel' ? 'vessel' : 'helicopter',
            preset.defaultAlias,
            preset.id,
          );
      const mappedStations: MetOceanStation[] = (
        result.metoceanStations ?? []
      ).map((s, idx) => ({
        ...s,
        id: `${preset.id}-${s.id}-${idx}`,
        sourceAlias: preset.defaultAlias,
      }));
      const syncedAt = new Date().toISOString();

      setManagedApis((prev) => {
        const exists = prev.some((m) => m.id === preset.id);
        if (exists) {
          return prev.map((m) =>
            m.id === preset.id
              ? {
                  ...m,
                  enabled: true,
                  tracks: mappedTracks,
                  metoceanStations: mappedStations,
                  radarTileUrl: result.radarTileUrl,
                  lastSyncedAt: syncedAt,
                }
              : m,
          );
        }
        return [
          {
            id: preset.id,
            alias: preset.defaultAlias,
            domain: preset.domain,
            endpointUrl: preset.endpointUrl,
            adapterKind: preset.adapterKind,
            enabled: true,
            tracks: mappedTracks,
            metoceanStations: mappedStations,
            radarTileUrl: result.radarTileUrl,
            lastSyncedAt: syncedAt,
          },
          ...prev,
        ];
      });

      if (isMetocean) {
        return `Added "${preset.defaultAlias}" to Manage APIs (${mappedStations.length} station(s)${result.radarTileUrl ? ' + live radar tiles' : ''}).`;
      }
      return `Added "${preset.defaultAlias}" to Manage APIs (${mappedTracks.length} track(s) overlaid).`;
    },
    [handleTestApiSource],
  );

  const handleToggleManagedApi = useCallback((id: string) => {
    setManagedApis((prev) =>
      prev.map((m) => (m.id === id ? {...m, enabled: !m.enabled} : m)),
    );
  }, []);

  const handleRemoveManagedApi = useCallback((id: string) => {
    setManagedApis((prev) => prev.filter((m) => m.id !== id));
  }, []);

  const handleCaptureExtentBookmark = useCallback(
    (label: string) => {
      const cleanLabel = label.trim();
      if (!cleanLabel) return;
      const newBookmark: ExtentBookmark = {
        id: `ext-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        label: cleanLabel,
        center: [
          Number(liveMapView.lat.toFixed(4)),
          Number(liveMapView.lon.toFixed(4)),
        ],
        zoom: Number(liveMapView.zoom.toFixed(1)),
      };
      setExtentBookmarks((prev) => [...prev, newBookmark]);
    },
    [liveMapView],
  );

  const handleRenameExtentBookmark = useCallback((id: string, label: string) => {
    const cleanLabel = label.trim();
    if (!cleanLabel) return;
    setExtentBookmarks((prev) =>
      prev.map((ext) => (ext.id === id ? {...ext, label: cleanLabel} : ext)),
    );
  }, []);

  const handleDeleteExtentBookmark = useCallback((id: string) => {
    setExtentBookmarks((prev) => prev.filter((ext) => ext.id !== id));
  }, []);

  const handleResetExtentBookmarks = useCallback(() => {
    setExtentBookmarks(SECTOR_PRESETS);
  }, []);

  const tab = allowed(activeTab) ? activeTab : 'operations';
  const runtimeConfig = useRuntimeConfig();
  const badge = profileBadge(runtimeConfig.profile);

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-slate-50 dark:bg-[#090E1A] text-slate-900 dark:text-slate-100">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="h-12 shrink-0 px-5 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] flex items-center justify-between gap-8">
        {/* Zone 1: Single text element wordmark */}
        <span className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0 font-[var(--font-display)]">
          Vessel Tracking(Demo)
          {badge && (
            <span
              title={`Profile: ${runtimeConfig.profile} · ${runtimeConfig.version}`}
              className="ml-2 px-1.5 py-0.5 rounded text-[10px] font-semibold tracking-wider align-middle bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300"
            >
              {badge}
            </span>
          )}
        </span>

        {/* Zone 2: 4 concise single-line nav tabs */}
        <nav className="hidden md:flex items-center gap-6 text-xs font-medium">
          {TABS.filter(([tabId]) => allowed(tabId)).map(([tabId, label]) => (
            <button
              key={tabId}
              type="button"
              onClick={() => setActiveTab(tabId)}
              className={`py-3.5 border-b-2 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                tab === tabId
                  ? 'border-sky-600 dark:border-cyan-400 text-slate-900 dark:text-slate-100'
                  : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <span>{label}</span>
            </button>
          ))}
        </nav>

        {/* Zone 3: Moon / Sun theme toggle at top-right of app */}
        <div className="flex items-center gap-2 shrink-0">
          <span className="hidden md:inline text-xs text-slate-500 dark:text-slate-400 truncate max-w-[180px]">
            {me.display_name || me.email}
          </span>
          <button
            type="button"
            onClick={() => logout.mutate()}
            aria-label="Sign out"
            title="Sign out"
            className="p-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090E1A] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
          >
            <LogOut className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setIsDark((d) => !d)}
            aria-label={isDark ? 'Switch to Light Chart' : 'Switch to Dark Radar'}
            title={isDark ? 'Switch to Light Chart' : 'Switch to Dark Radar'}
            className="p-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090E1A] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
          >
            {isDark ? (
              <Sun className="w-4 h-4 text-amber-400" />
            ) : (
              <Moon className="w-4 h-4 text-sky-600" />
            )}
          </button>
        </div>
      </header>

      {/* Mobile Tab Switcher */}
      <div className="flex md:hidden border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] px-2 overflow-x-auto">
        {TABS.filter(([tabId]) => allowed(tabId)).map(([tabId, , label]) => (
          <button
            key={tabId}
            type="button"
            onClick={() => setActiveTab(tabId)}
            className={`px-3 py-2 text-xs font-medium border-b-2 inline-flex items-center gap-1 whitespace-nowrap shrink-0 ${
              tab === tabId
                ? 'border-sky-600 dark:border-cyan-400 text-slate-900 dark:text-slate-100'
                : 'border-transparent text-slate-500 dark:text-slate-400'
            }`}
          >
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* Main Split Console */}
      <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
        {tab === 'users' ? (
          <UsersPanel currentUserId={me.id} />
        ) : (
        <OperationsDrawer
          activeTab={tab}
          assets={combinedAssets}
          alerts={alerts}
          geofences={geofences}
          gisLayers={gisLayers}
          selectedAssetId={selectedAssetId}
          basemapId={basemapId}
          showSeamarks={showSeamarks}
          thailandLocked={thailandLocked}
          managedApis={managedApis}
          onSelectAsset={(id) => setSelectedAssetId(id)}
          onFocusLocation={handleFocusLocation}
          onAcknowledgeAlert={(id) =>
            setAlerts((prev) =>
              prev.map((a) => (a.id === id ? {...a, acknowledged: true} : a)),
            )
          }
          onAcknowledgeAllAlerts={() =>
            setAlerts((prev) => prev.map((a) => ({...a, acknowledged: true})))
          }
          onStartDrawTool={(mode) => setToolMode(mode)}
          onToggleGeofence={(id) =>
            setGeofences((prev) =>
              prev.map((g) => (g.id === id ? {...g, enabled: !g.enabled} : g)),
            )
          }
          onEditGeofence={(zone) => {
            setEditingZone(zone);
            setDraftGeometry(zone.geometry);
          }}
          onDeleteGeofence={(id) =>
            setGeofences((prev) => prev.filter((g) => g.id !== id))
          }
          onBasemapChange={setBasemapId}
          onToggleSeamarks={() => setShowSeamarks((v) => !v)}
          onToggleThailandLock={() => setThailandLocked((v) => !v)}
          onUploadShapefile={handleUploadShapefile}
          onLoadSampleShapefile={handleLoadSampleShapefile}
          onPromoteLayerToGeofence={handlePromoteLayerToGeofence}
          onToggleGisLayer={(id) =>
            setGisLayers((prev) =>
              prev.map((l) => (l.id === id ? {...l, visible: !l.visible} : l)),
            )
          }
          onOpacityGisLayer={(id, opacity) =>
            setGisLayers((prev) =>
              prev.map((l) => (l.id === id ? {...l, opacity} : l)),
            )
          }
          onRemoveGisLayer={(id) =>
            setGisLayers((prev) => prev.filter((l) => l.id !== id))
          }
          onAddArcGisLayer={handleAddArcGisLayer}
          onTestApiSource={handleTestApiSource}
          onAddManagedApi={handleAddManagedApi}
          onAddFreePresetToMap={handleAddFreePresetToMap}
          onToggleManagedApi={handleToggleManagedApi}
          onRemoveManagedApi={handleRemoveManagedApi}
          extentBookmarks={extentBookmarks}
          liveMapView={liveMapView}
          onCaptureExtentBookmark={handleCaptureExtentBookmark}
          onRenameExtentBookmark={handleRenameExtentBookmark}
          onDeleteExtentBookmark={handleDeleteExtentBookmark}
          onResetExtentBookmarks={handleResetExtentBookmarks}
          canHandleAlerts={can(me, 'alerts:handle')}
        />
        )}

        <ThailandMapViewport
          assets={combinedAssets}
          facilities={THAILAND_FACILITIES}
          geofences={geofences}
          gisLayers={gisLayers}
          metoceanStations={activeMetoceanStations}
          radarTileUrls={activeRadarTileUrls}
          windGrid={windGrid}
          selectedAssetId={selectedAssetId}
          followAssetId={followAssetId}
          alertingAssetIds={alertingAssetIds}
          basemapId={basemapId}
          showSeamarks={showSeamarks}
          thailandLocked={thailandLocked}
          windVisible={windVisible}
          windAltitudeMode={windAltitudeMode}
          weatherLayers={weatherLayerState}
          radarAvailable={Boolean(liveRadarTileUrl)}
          metoceanWeatherApis={metoceanWeatherApis}
          isDark={isDark}
          simRunning={simRunning}
          simSpeed={simSpeed}
          toolMode={toolMode}
          flyToTarget={flyToTarget}
          extentBookmarks={extentBookmarks}
          onViewportChange={setLiveMapView}
          onSelectAsset={(id) => setSelectedAssetId(id)}
          onSelectGeofence={handleSelectGeofence}
          onToolModeChange={setToolMode}
          onGeometryDrawn={handleGeometryDrawn}
          onToggleSeamarks={() => setShowSeamarks((v) => !v)}
          onToggleGisLayer={(id) =>
            setGisLayers((prev) =>
              prev.map((l) => (l.id === id ? {...l, visible: !l.visible} : l)),
            )
          }
          onToggleWeatherLayer={(layer) => {
            if (layer === 'wind') setWindVisible((v) => !v);
            else if (layer === 'wave') setShowWaveLayer((v) => !v);
            else if (layer === 'swell') setShowSwellLayer((v) => !v);
            else if (layer === 'radar') setShowRadarLayer((v) => !v);
          }}
          onSetWindAltitude={(alt) => {
            setWindVisible(true);
            setWindAltitudeMode(alt);
          }}
          onToggleManagedApi={handleToggleManagedApi}
          onToggleSimRunning={() => setSimRunning((v) => !v)}
          onCycleSimSpeed={() =>
            setSimSpeed((s) => (s === 1 ? 2 : s === 2 ? 5 : 1))
          }
          canEditGeofences={can(me, 'geofences:manage')}
        />

        {selectedAsset && (
          <AssetInspectorPanel
            asset={selectedAsset}
            windGrid={windGrid}
            followAssetId={followAssetId}
            onToggleFollow={(id) =>
              setFollowAssetId((curr) => (curr === id ? null : id))
            }
            onCenterAsset={(asset) =>
              handleFocusLocation(asset.lat, asset.lon, 10)
            }
            onClose={() => {
              setSelectedAssetId(null);
              setFollowAssetId(null);
            }}
          />
        )}
      </div>

      {/* Geofence Rule Configuration Modal */}
      {draftGeometry && (
        <GeofenceRuleModal
          initialGeometry={draftGeometry}
          initialZone={editingZone}
          assets={combinedAssets}
          onSave={handleSaveGeofence}
          onCancel={() => {
            setDraftGeometry(null);
            setEditingZone(null);
          }}
        />
      )}
    </div>
  );
}
