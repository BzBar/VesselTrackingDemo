export type AssetDomain = 'vessel' | 'helicopter';

export type AssetType =
  'PSV' | 'AHTS' | 'Crew Boat' | 'Tanker' | 'Patrol' | 'S-92A' | 'S-76D' | 'AW139';

export type FleetGroup =
  | 'PTTEP Offshore Supply'
  | 'Chevron Gulf Logistics'
  | 'Songkhla Heli Wing'
  | 'U-Tapao Aviation Ops'
  | 'Third-Party Transit'
  | 'Royal Thai Navy';

export interface TrackAsset {
  id: string;
  domain: AssetDomain;
  identifier: string; // MMSI for vessels, ICAO24 hex for helicopters
  callsign: string;
  name: string;
  // Reference data the live feed does not carry (yet): set for the seed fleet only.
  assetType?: AssetType;
  fleetGroup?: FleetGroup;
  lat: number;
  lon: number;
  speedKts: number;
  headingDeg: number;
  altitudeFt: number; // 0 for vessels
  navStatus: string;
  destination: string;
  vesselType?: number; // AIS ship type code (vessels, when a source sends it)
  etaLabel?: string;
  operator?: string;
  sourceAdapter: string; // live tracks: the data source id
  ts?: number; // report time, epoch ms (live tracks)
  stale?: boolean; // no report for a while (server flag)
  oldData?: boolean; // the source flags the report as old (SIMS isOldData): drawn as a ghost
  trail: Array<[number, number]>; // [lat, lon], oldest first: one dot per minute of report time
  trailTs?: number; // report time of the newest trail point, epoch ms
  // Seed fleet route for the worker simulator (scripts/gen-fixtures.ts -> seed_fleet.json).
  waypoints?: Array<[number, number]>;
  waypointIndex?: number;
  baseSpeedKts?: number;
}

export interface OffshoreFacility {
  id: string;
  name: string;
  kind: 'platform' | 'helibase' | 'port';
  lat: number;
  lon: number;
  operator: string;
}

export type GeofenceGeometry =
  | {
      kind: 'polygon';
      rings: Array<Array<[number, number]>>; // [lat, lon] pairs
    }
  | {
      kind: 'circle';
      center: [number, number]; // [lat, lon]
      radiusNm: number;
    };

export type GeofenceRuleType = 'exclusion_breach' | 'entry_exit' | 'speed_limit' | 'loiter_limit';

export type GeofenceTargetMode = 'all' | 'by_type' | 'by_group' | 'by_asset_list';

export type AlertSeverity = 'critical' | 'warning' | 'info';

export interface GeofenceStyle {
  fill: boolean;
  fillOpacity: number; // 0-0.6
  weight: number; // 1-6
  dash: 'solid' | 'dashed' | 'dotted';
}

export interface GeofenceZone {
  id: string;
  name: string;
  description: string;
  geometry: GeofenceGeometry;
  source: 'preset' | 'drawn' | 'shapefile';
  ruleType: GeofenceRuleType;
  targetMode: GeofenceTargetMode;
  targetValues: string[];
  maxSpeedKts?: number;
  maxLoiterMinutes?: number;
  severity: AlertSeverity;
  enabled: boolean;
  color: string;
  style: GeofenceStyle;
}

export interface WindGridPoint {
  lat: number;
  lon: number;
  speed10mKts: number;
  dir10mDeg: number;
  gust10mKts: number;
  speed80mKts: number;
  dir80mDeg: number;
}

export interface WindGridPayload {
  source: 'open-meteo-live' | 'fallback-monsoon';
  fetchedAt: string;
  bounds: { latMin: number; latMax: number; lonMin: number; lonMax: number };
  cols: number;
  rows: number;
  points: WindGridPoint[];
}

export interface GeoJsonFeatureCollection {
  type: 'FeatureCollection';
  features: Array<{
    type: 'Feature';
    properties: Record<string, unknown> | null;
    geometry: {
      type: string;
      coordinates: unknown;
    } | null;
  }>;
}

export interface GisOverlayLayer {
  id: string;
  name: string;
  kind: 'shapefile' | 'arcgis_mapserver' | 'arcgis_featureserver';
  visible: boolean;
  opacity: number;
  color: string;
  crsLabel: string;
  featureCount: number;
  stored?: boolean; // features live in the API (map:view reads them); else ArcGIS proxy (gis:manage)
  geojson?: GeoJsonFeatureCollection;
  serviceUrl?: string;
  arcgisMeta?: {
    serviceName: string;
    capabilities: string;
    isTiled: boolean;
  };
}

export type WorkspaceTab = 'operations' | 'geofences' | 'gis' | 'adapters' | 'users';

export type MapToolMode = 'pan' | 'measure' | 'draw_polygon' | 'draw_circle';

export type ApiAdapterDomain = AssetDomain | 'metocean';

export type CoordFormat = 'dd' | 'dm' | 'dms';
export type MeasureSubMode = 'distance' | 'area' | 'position';
export type DistanceUnit = 'nm' | 'km' | 'm';
export type AreaUnit = 'sqkm' | 'sqnm' | 'sqm';

export interface ApiAdapterProfile {
  id: string;
  name: string;
  domain: ApiAdapterDomain;
  protocol: string;
  authScheme: string;
  defaultEndpoint: string;
  description: string;
  mappedFields: string[];
  samplePayload: Record<string, unknown>;
}

export interface MetOceanStation {
  id: string;
  name: string;
  kind: 'buoy' | 'radar_station' | 'metocean';
  lat: number;
  lon: number;
  waveHeightM?: number;
  waveDirDeg?: number;
  wavePeriodS?: number;
  windWaveHeightM?: number;
  swellHeightM?: number;
  seaTempC?: number;
  windKts?: number;
  windDirDeg?: number;
  radarDbz?: number;
  summary: string;
  sourceAlias: string;
}

export interface WeatherLayerState {
  wind: boolean;
  windAltitude: '10m' | '80m';
  waves: boolean; // wave particles (the grid layer); wave/swell below are the buoy markers
  wave: boolean;
  swell: boolean;
  radar: boolean;
}

export interface SourceLogin {
  mode: 'none' | 'oauth2_client_credentials' | 'oauth2_browser';
  connected: boolean; // a refresh token is stored (browser login)
  needsReconnect: boolean; // the worker's last refresh was rejected
}

export interface ManagedApiSource {
  id: string;
  alias: string;
  domain: ApiAdapterDomain;
  endpointUrl: string;
  adapterKind:
    | 'opensky'
    | 'adsb_v2'
    | 'aisstream'
    | 'sims_json'
    | 'base_station_health'
    | 'metocean_marine'
    | 'weather_radar'
    | 'custom';
  enabled: boolean;
  tracks: TrackAsset[];
  metoceanStations?: MetOceanStation[];
  radarTileUrl?: string;
  lastSyncedAt: string;
  local?: boolean; // MetOcean presets: this browser only, the API stores track sources only
  hasSecret?: boolean; // write-only token stored server-side; its value never comes back
  login?: SourceLogin; // sims_json: OAuth state, never a token
  attribution?: { text: string; url: string }; // free public feeds must credit the provider
}

export interface FreeLiveApiPreset {
  id: string;
  defaultAlias: string;
  name: string;
  domain: ApiAdapterDomain;
  adapterKind: 'opensky' | 'adsb_v2' | 'metocean_marine' | 'weather_radar';
  endpointUrl: string;
  description: string;
}

export interface ExtentBookmark {
  id: string;
  label: string;
  center: [number, number];
  zoom: number;
  shared?: boolean; // organisation-wide (bookmarks:shared), else personal
}

export interface MapViewportSnapshot {
  lat: number;
  lon: number;
  zoom: number;
}
