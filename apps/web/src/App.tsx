import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Lock, Moon, Sun} from 'lucide-react';
import {AssetInspectorPanel} from './components/AssetInspectorPanel.tsx';
import {GeofenceRuleModal} from './components/GeofenceRuleModal.tsx';
import {OperationsDrawer} from './components/OperationsDrawer.tsx';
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
  NormalizedExternalTrack,
  SpatialAlertEvent,
  TrackAsset,
  WeatherLayerState,
  WindGridPayload,
  WorkspaceTab,
} from './types/tracking.ts';
import {apiUrl} from './utils/api.ts';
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
  tracks: NormalizedExternalTrack[],
  domain: AssetDomain,
  alias: string,
  sourceId: string,
): TrackAsset[] {
  return tracks.map((t, idx) => ({
    id: `${sourceId}-${t.id}-${idx}`,
    domain,
    identifier: t.identifier,
    callsign: t.callsign,
    name: t.name || t.callsign,
    assetType: domain === 'vessel' ? 'PSV' : 'AW139',
    fleetGroup:
      domain === 'vessel' ? 'Third-Party Transit' : 'U-Tapao Aviation Ops',
    lat: t.lat,
    lon: t.lon,
    speedKts: Math.max(0, t.speedKts),
    headingDeg: Number.isFinite(t.headingDeg) ? t.headingDeg : 0,
    altitudeFt: domain === 'vessel' ? 0 : Math.max(0, t.altitudeFt),
    navStatus: `Live API (${alias})`,
    destination: t.destination || 'THAILAND',
    etaLabel: 'LIVE',
    operator: t.operator || alias,
    sourceAdapter: alias,
    trail: [[t.lat, t.lon]],
    waypoints: [[t.lat, t.lon]],
    waypointIndex: 0,
    baseSpeedKts: Math.max(0, t.speedKts),
  }));
}

export default function App() {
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

  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [adminMode, setAdminMode] = useState<'unclaimed' | 'claimed' | 'env'>('unclaimed');
  const isAdminAuthenticated = Boolean(adminToken);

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

  // Check Admin configuration status on mount
  useEffect(() => {
    let active = true;
    fetch(apiUrl('/api/admin/status'))
      .then((res) => res.json())
      .then((data: {mode?: 'unclaimed' | 'claimed' | 'env'}) => {
        if (active && data.mode) {
          setAdminMode(data.mode);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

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
        const res = await fetch(apiUrl('/api/weather/thailand-wind'));
        if (!res.ok) return;
        const data = (await res.json()) as WindGridPayload;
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
        const [marineRes, radarRes] = await Promise.all([
          fetch(apiUrl('/api/weather/thailand-marine')),
          fetch(apiUrl('/api/weather/thailand-radar')),
        ]);
        if (marineRes.ok) {
          const mData = (await marineRes.json()) as {stations?: MetOceanStation[]};
          if (active && Array.isArray(mData.stations)) {
            setMarineStations(mData.stations);
          }
        }
        if (radarRes.ok) {
          const rData = (await radarRes.json()) as {tileUrl?: string | null};
          if (active) {
            setLiveRadarTileUrl(rData.tileUrl ?? null);
          }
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

  const handleSubmitAdminPasscode = useCallback(
    async (passcode: string, isInitialClaim: boolean) => {
      const endpoint = isInitialClaim ? '/api/admin/claim' : '/api/admin/login';
      const res = await fetch(apiUrl(endpoint), {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({passcode}),
      });
      const data = (await res.json()) as {
        ok: boolean;
        token?: string;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.token) {
        throw new Error(data.error || 'Admin verification failed.');
      }
      setAdminToken(data.token);
      if (isInitialClaim) {
        setAdminMode('claimed');
      }
    },
    [],
  );

  const handleLockAdmin = useCallback(async () => {
    if (adminToken) {
      fetch(apiUrl('/api/admin/logout'), {
        method: 'POST',
        headers: {Authorization: `Bearer ${adminToken}`},
      }).catch(() => {});
    }
    setAdminToken(null);
    setToolMode('pan');
    setDraftGeometry(null);
    setEditingZone(null);
  }, [adminToken]);

  const handleAddArcGisLayer = useCallback(
    async (serviceUrl: string) => {
      if (!adminToken) {
        throw new Error('Admin authentication required.');
      }
      const res = await fetch(
        apiUrl(`/api/arcgis/probe?url=${encodeURIComponent(serviceUrl)}`),
        {
          headers: {Authorization: `Bearer ${adminToken}`},
        },
      );
      const meta = (await res.json()) as {
        ok: boolean;
        error?: string;
        serviceName?: string;
        capabilities?: string;
        tileInfo?: boolean;
      };
      if (res.status === 401) {
        setAdminToken(null);
        throw new Error('Admin session expired. Please unlock again.');
      }
      if (!res.ok || !meta.ok) {
        throw new Error(meta.error || 'ArcGIS probe failed');
      }

      const isFeatureLayer = /FeatureServer\/\d+$/i.test(serviceUrl);
      const color = LAYER_COLORS[gisLayers.length % LAYER_COLORS.length];

      if (isFeatureLayer) {
        const featRes = await fetch(
          apiUrl(`/api/arcgis/feature?url=${encodeURIComponent(serviceUrl)}`),
          {
            headers: {Authorization: `Bearer ${adminToken}`},
          },
        );
        const featData = (await featRes.json()) as {
          ok: boolean;
          error?: string;
          geojson?: GeoJsonFeatureCollection;
        };
        if (!featRes.ok || !featData.ok || !featData.geojson) {
          throw new Error(featData.error || 'FeatureServer query failed');
        }
        setGisLayers((prev) => [
          {
            id: `arcgis-${Date.now()}`,
            name: meta.serviceName || 'ArcGIS Feature Layer',
            kind: 'arcgis_featureserver',
            visible: true,
            opacity: 0.85,
            color,
            crsLabel: 'WGS84 (outSR=4326)',
            featureCount: featData.geojson?.features?.length ?? 0,
            geojson: featData.geojson,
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
    [adminToken, gisLayers.length],
  );

  const handleTestApiSource = useCallback(
    async (endpointUrl: string, authToken: string, adapterType?: string) => {
      if (!adminToken) {
        throw new Error('Admin authentication required.');
      }
      const trimmedUrl = endpointUrl.trim();
      const isLocalDemoAis =
        trimmedUrl === '/api/feeds/demo-ais' ||
        trimmedUrl.startsWith('/api/feeds/demo-ais?');

      const res = isLocalDemoAis
        ? await fetch(apiUrl('/api/feeds/demo-ais'), {
            headers: {
              Authorization: `Bearer ${adminToken}`,
            },
          })
        : await fetch(apiUrl('/api/feeds/test'), {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${adminToken}`,
            },
            body: JSON.stringify({
              adapterType: adapterType || 'custom',
              endpointUrl: trimmedUrl,
              authToken,
            }),
          });

      if (res.status === 401) {
        setAdminToken(null);
        throw new Error('Admin session expired. Please unlock again.');
      }

      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        adapterType?: string;
        count?: number;
        tracks?: NormalizedExternalTrack[];
        metoceanStations?: Array<Omit<MetOceanStation, 'sourceAlias'>>;
        radarTileUrl?: string;
        sample?: unknown;
      };

      if (!res.ok || json.ok === false) {
        throw new Error(json.error || 'Endpoint test failed.');
      }
      return json;
    },
    [adminToken],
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
        input.adapterKind || (input.domain === 'metocean' ? 'metocean_marine' : 'custom'),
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
      const result = await handleTestApiSource(
        preset.endpointUrl,
        '',
        preset.adapterKind,
      );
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
          {(
            [
              ['operations', 'Live Operations', false],
              ['geofences', 'Geofences & Rules', true],
              ['gis', 'GIS & Basemaps', true],
              ['adapters', 'API Adapters', true],
            ] as Array<[WorkspaceTab, string, boolean]>
          ).map(([tabId, label, adminOnly]) => (
            <button
              key={tabId}
              type="button"
              onClick={() => setActiveTab(tabId)}
              className={`py-3.5 border-b-2 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === tabId
                  ? 'border-sky-600 dark:border-cyan-400 text-slate-900 dark:text-slate-100'
                  : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {adminOnly && !isAdminAuthenticated && (
                <Lock className="w-3 h-3 opacity-70" />
              )}
              <span>{label}</span>
            </button>
          ))}
        </nav>

        {/* Zone 3: Moon / Sun theme toggle at top-right of app */}
        <div className="flex items-center shrink-0">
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
        {(
          [
            ['operations', 'Operations', false],
            ['geofences', 'Geofences', true],
            ['gis', 'GIS / .shp', true],
            ['adapters', 'APIs', true],
          ] as Array<[WorkspaceTab, string, boolean]>
        ).map(([tabId, label, adminOnly]) => (
          <button
            key={tabId}
            type="button"
            onClick={() => setActiveTab(tabId)}
            className={`px-3 py-2 text-xs font-medium border-b-2 inline-flex items-center gap-1 whitespace-nowrap shrink-0 ${
              activeTab === tabId
                ? 'border-sky-600 dark:border-cyan-400 text-slate-900 dark:text-slate-100'
                : 'border-transparent text-slate-500 dark:text-slate-400'
            }`}
          >
            {adminOnly && !isAdminAuthenticated && (
              <Lock className="w-3 h-3 opacity-70" />
            )}
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* Main Split Console */}
      <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
        <OperationsDrawer
          activeTab={activeTab}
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
          isAdminAuthenticated={isAdminAuthenticated}
          adminMode={adminMode}
          onSubmitAdminPasscode={handleSubmitAdminPasscode}
          onLockAdmin={handleLockAdmin}
          onReturnToOperations={() => setActiveTab('operations')}
        />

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
          isAdminAuthenticated={isAdminAuthenticated}
          onRequireAdmin={() => setActiveTab('geofences')}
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
