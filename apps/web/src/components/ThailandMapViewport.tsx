import {useEffect, useRef, useState} from 'react';
import L from 'leaflet';
import {
  Bookmark,
  Check,
  ChevronDown,
  Circle,
  CloudRain,
  Layers,
  Lock,
  Minus,
  MousePointer,
  Pause,
  Pentagon,
  Play,
  Plus,
  RotateCcw,
  Ruler,
  Waves,
  Wind,
} from 'lucide-react';
import {THAILAND_BOUNDS} from '../data/thailandFleetSeed.ts';
import type {
  AreaUnit,
  BasemapId,
  CoordFormat,
  DistanceUnit,
  ExtentBookmark,
  GeofenceGeometry,
  GeofenceZone,
  GisOverlayLayer,
  ManagedApiSource,
  MapToolMode,
  MapViewportSnapshot,
  MeasureSubMode,
  MetOceanStation,
  OffshoreFacility,
  TrackAsset,
  WeatherLayerState,
  WindGridPayload,
} from '../types/tracking.ts';
import {
  computeBearingDeg,
  computePolygonAreaSqKm,
  formatCoordinate,
  haversineDistanceKm,
  haversineDistanceNm,
  sampleWindAt,
} from '../utils/spatialMath.ts';
import {WindParticleCanvas} from './WindParticleCanvas.tsx';

interface ThailandMapViewportProps {
  assets: TrackAsset[];
  facilities: OffshoreFacility[];
  geofences: GeofenceZone[];
  gisLayers: GisOverlayLayer[];
  metoceanStations: MetOceanStation[];
  radarTileUrls: string[];
  windGrid: WindGridPayload | null;
  selectedAssetId: string | null;
  followAssetId: string | null;
  alertingAssetIds: Set<string>;
  basemapId: BasemapId;
  showSeamarks: boolean;
  thailandLocked: boolean;
  windVisible: boolean;
  windAltitudeMode: '10m' | '80m';
  weatherLayers: WeatherLayerState;
  radarAvailable: boolean;
  metoceanWeatherApis: ManagedApiSource[];
  isDark: boolean;
  simRunning: boolean;
  simSpeed: number;
  toolMode: MapToolMode;
  flyToTarget: {lat: number; lon: number; zoom?: number; nonce: number} | null;
  extentBookmarks: ExtentBookmark[];
  onViewportChange?: (view: MapViewportSnapshot) => void;
  onSelectAsset: (assetId: string) => void;
  onSelectGeofence: (zoneId: string) => void;
  onToolModeChange: (mode: MapToolMode) => void;
  onGeometryDrawn: (geometry: GeofenceGeometry) => void;
  onToggleSeamarks: () => void;
  onToggleGisLayer: (layerId: string) => void;
  onToggleWeatherLayer: (layer: 'wind' | 'wave' | 'swell' | 'radar') => void;
  onSetWindAltitude: (alt: '10m' | '80m') => void;
  onToggleManagedApi: (id: string) => void;
  onToggleSimRunning: () => void;
  onCycleSimSpeed: () => void;
  isAdminAuthenticated: boolean;
  onRequireAdmin: () => void;
}

const BASEMAP_URLS: Record<Exclude<BasemapId, 'auto_theme'>, {url: string; attr: string}> = {
  carto_dark: {
    url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
    attr: '&copy; OpenStreetMap &copy; CARTO',
  },
  carto_voyager: {
    url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
    attr: '&copy; OpenStreetMap &copy; CARTO',
  },
  osm_standard: {
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attr: '&copy; OpenStreetMap contributors',
  },
  esri_ocean: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Ocean/World_Ocean_Base/MapServer/tile/{z}/{y}/{x}',
    attr: '&copy; Esri, GEBCO, NOAA',
  },
};

function createArcGisMapServerLayer(
  serviceUrl: string,
  isTiled: boolean,
  opacity: number,
): L.TileLayer {
  const cleanUrl = serviceUrl.replace(/\/+$/, '');
  if (isTiled) {
    return L.tileLayer(`${cleanUrl}/tile/{z}/{y}/{x}`, {
      opacity,
      crossOrigin: 'anonymous',
    });
  }

  const DynamicLayer = L.TileLayer.extend({
    getTileUrl(coords: L.Coords) {
      const map = (this as unknown as {_map: L.Map})._map;
      const tileSize = this.getTileSize();
      const nwPoint = coords.scaleBy(tileSize);
      const sePoint = nwPoint.add(tileSize);
      const nw = map.unproject(nwPoint, coords.z);
      const se = map.unproject(sePoint, coords.z);
      const bbox = `${nw.lng},${se.lat},${se.lng},${nw.lat}`;
      return `${cleanUrl}/export?bbox=${bbox}&bboxSR=4326&imageSR=4326&size=${tileSize.x},${tileSize.y}&format=png32&transparent=true&f=image`;
    },
  });

  return new (DynamicLayer as unknown as new (
    url: string,
    opts: L.TileLayerOptions,
  ) => L.TileLayer)('', {opacity, crossOrigin: 'anonymous'});
}

function buildAssetSvg(
  asset: TrackAsset,
  isSelected: boolean,
  isAlerting: boolean,
  isDark: boolean,
): string {
  const isHeli = asset.domain === 'helicopter';
  const ring = isAlerting
    ? `<circle cx="18" cy="18" r="16" fill="none" stroke="#EF4444" stroke-width="2" stroke-dasharray="3 2" />`
    : isSelected
      ? `<circle cx="18" cy="18" r="15" fill="none" stroke="${isDark ? '#22D3EE' : '#0284C7'}" stroke-width="2" />`
      : '';

  if (isHeli) {
    const fill = isAlerting
      ? '#EF4444'
      : isDark
        ? '#34D399'
        : '#059669';
    const stroke = isDark ? '#090E1A' : '#FFFFFF';
    const rotorStroke = isAlerting
      ? '#FCA5A5'
      : isDark
        ? '#A7F3D0'
        : '#047857';
    return `
      <svg width="36" height="36" viewBox="0 0 36 36" xmlns="http://www.w3.org/2000/svg">
        ${ring}
        <g data-heading-group="1" transform="rotate(${Math.round(asset.headingDeg)} 18 18)">
          <!-- Landing skids -->
          <line x1="12.5" y1="11" x2="12.5" y2="20" stroke="${fill}" stroke-width="1.2" stroke-linecap="round" />
          <line x1="23.5" y1="11" x2="23.5" y2="20" stroke="${fill}" stroke-width="1.2" stroke-linecap="round" />
          <line x1="12.5" y1="14" x2="15" y2="14" stroke="${fill}" stroke-width="1" />
          <line x1="21" y1="14" x2="23.5" y2="14" stroke="${fill}" stroke-width="1" />
          <!-- Helicopter pod fuselage + tail boom + horizontal stabilizer -->
          <path d="M18 8 C20.4 8 21.5 11.2 21.5 15 C21.5 17.8 20.1 19.6 19.1 20.4 L19.1 26.5 L21.8 27.6 L21.8 28.9 L18 28 L14.2 28.9 L14.2 27.6 L16.9 26.5 L16.9 20.4 C15.9 19.6 14.5 17.8 14.5 15 C14.5 11.2 15.6 8 18 8 Z" fill="${fill}" stroke="${stroke}" stroke-width="1.1" stroke-linejoin="round" />
          <!-- Cockpit glass -->
          <path d="M16.2 10.6 C17 9.7 19 9.7 19.8 10.6 L20.1 12.6 L15.9 12.6 Z" fill="${stroke}" opacity="0.7" />
        </g>
        <!-- Continuous spinning 4-blade main rotor centered on rotor hub (18, 15) -->
        <g class="heli-rotor-spin">
          <circle cx="18" cy="15" r="9.5" fill="none" stroke="${rotorStroke}" stroke-width="0.6" opacity="0.3" />
          <line x1="8" y1="15" x2="28" y2="15" stroke="${rotorStroke}" stroke-width="1.6" stroke-linecap="round" />
          <line x1="18" y1="5" x2="18" y2="25" stroke="${rotorStroke}" stroke-width="1.6" stroke-linecap="round" />
          <circle cx="18" cy="15" r="2" fill="${stroke}" stroke="${fill}" stroke-width="1.1" />
        </g>
      </svg>
    `;
  }

  const vesselFill = isAlerting
    ? '#EF4444'
    : asset.assetType === 'Tanker'
      ? '#F59E0B'
      : asset.assetType === 'Patrol'
        ? '#A855F7'
        : isDark
          ? '#22D3EE'
          : '#0284C7';
  const stroke = isDark ? '#090E1A' : '#FFFFFF';

  return `
    <svg width="36" height="36" viewBox="0 0 36 36" xmlns="http://www.w3.org/2000/svg">
      ${ring}
      <g data-heading-group="1" transform="rotate(${Math.round(asset.headingDeg)} 18 18)">
        <path d="M18 6 L24 25 L18 22 L12 25 Z" fill="${vesselFill}" stroke="${stroke}" stroke-width="1.4" stroke-linejoin="round" />
      </g>
    </svg>
  `;
}

function buildAssetPopupElement(asset: TrackAsset): HTMLElement {
  const isHeli = asset.domain === 'helicopter';
  const root = document.createElement('div');
  root.className = 'min-w-[210px] space-y-1.5 text-xs';

  const header = document.createElement('div');
  header.className = 'font-semibold text-sm leading-tight';
  header.textContent = `${asset.callsign} · ${asset.name}`;
  root.appendChild(header);

  const sub = document.createElement('div');
  sub.className = 'text-[11px] opacity-75';
  sub.textContent = `${isHeli ? 'Helicopter' : 'Vessel'} · ${asset.assetType} · ${asset.fleetGroup}`;
  root.appendChild(sub);

  const rows: Array<[string, string]> = [
    ['Speed', `${asset.speedKts.toFixed(1)} kts`],
    ['Heading', `${String(Math.round(asset.headingDeg)).padStart(3, '0')}°T`],
    isHeli
      ? ['Altitude', `${asset.altitudeFt.toLocaleString()} ft`]
      : ['MMSI', asset.identifier],
    ['Destination', asset.destination],
    ['Status', asset.navStatus],
    ['Position', formatCoordinate(asset.lat, asset.lon, 'dd')],
  ];

  const grid = document.createElement('div');
  grid.className = 'pt-1.5 border-t border-slate-200 dark:border-slate-700 space-y-1';
  for (const [label, value] of rows) {
    const row = document.createElement('div');
    row.className = 'flex items-center justify-between gap-3 text-[11px]';
    const k = document.createElement('span');
    k.className = 'opacity-65';
    k.textContent = label;
    const v = document.createElement('span');
    v.className = 'font-mono tabular-nums text-right';
    v.textContent = value;
    row.appendChild(k);
    row.appendChild(v);
    grid.appendChild(row);
  }
  root.appendChild(grid);

  return root;
}

function buildMetoceanPopupElement(station: MetOceanStation): HTMLElement {
  const root = document.createElement('div');
  root.className = 'min-w-[200px] space-y-1.5 text-xs';

  const header = document.createElement('div');
  header.className = 'font-semibold text-sm leading-tight';
  header.textContent = station.name;
  root.appendChild(header);

  const sub = document.createElement('div');
  sub.className = 'text-[11px] opacity-75';
  sub.textContent = `${station.kind === 'radar_station' ? 'Weather Radar Station' : 'MetOcean Buoy'} · ${station.sourceAlias}`;
  root.appendChild(sub);

  const rows: Array<[string, string]> = [];
  if (station.waveHeightM !== undefined) {
    rows.push(['Wave Height (Hm0)', `${station.waveHeightM.toFixed(2)} m`]);
  }
  if (station.wavePeriodS !== undefined) {
    rows.push(['Wave Period (Tp)', `${station.wavePeriodS.toFixed(1)} s`]);
  }
  if (station.seaTempC !== undefined) {
    rows.push(['Sea Temp (SST)', `${station.seaTempC.toFixed(1)} °C`]);
  }
  if (station.radarDbz !== undefined) {
    rows.push(['Reflectivity', `${station.radarDbz} dBZ`]);
  }
  rows.push(['Position', formatCoordinate(station.lat, station.lon, 'dd')]);

  const grid = document.createElement('div');
  grid.className = 'pt-1.5 border-t border-slate-200 dark:border-slate-700 space-y-1';
  for (const [label, value] of rows) {
    const row = document.createElement('div');
    row.className = 'flex items-center justify-between gap-3 text-[11px]';
    const k = document.createElement('span');
    k.className = 'opacity-65';
    k.textContent = label;
    const v = document.createElement('span');
    v.className = 'font-mono tabular-nums text-right';
    v.textContent = value;
    row.appendChild(k);
    row.appendChild(v);
    grid.appendChild(row);
  }
  root.appendChild(grid);

  return root;
}

export function ThailandMapViewport({
  assets,
  facilities,
  geofences,
  gisLayers,
  metoceanStations,
  radarTileUrls,
  windGrid,
  selectedAssetId,
  followAssetId,
  alertingAssetIds,
  basemapId,
  showSeamarks,
  thailandLocked,
  windVisible,
  windAltitudeMode,
  weatherLayers,
  radarAvailable,
  metoceanWeatherApis,
  isDark,
  simRunning,
  simSpeed,
  toolMode,
  flyToTarget,
  extentBookmarks,
  onViewportChange,
  onSelectAsset,
  onSelectGeofence,
  onToolModeChange,
  onGeometryDrawn,
  onToggleSeamarks,
  onToggleGisLayer,
  onToggleWeatherLayer,
  onSetWindAltitude,
  onToggleManagedApi,
  onToggleSimRunning,
  onCycleSimSpeed,
  isAdminAuthenticated,
  onRequireAdmin,
}: ThailandMapViewportProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const [mapInstance, setMapInstance] = useState<L.Map | null>(null);

  const baseLayerRef = useRef<L.TileLayer | null>(null);
  const seamarkLayerRef = useRef<L.TileLayer | null>(null);
  const radarGroupRef = useRef<L.LayerGroup | null>(null);
  const metoceanGroupRef = useRef<L.LayerGroup | null>(null);
  const facilityGroupRef = useRef<L.LayerGroup | null>(null);
  const gisGroupRef = useRef<L.LayerGroup | null>(null);
  const geofenceGroupRef = useRef<L.LayerGroup | null>(null);
  const trailGroupRef = useRef<L.LayerGroup | null>(null);
  const assetMarkersRef = useRef<Map<string, L.Marker>>(new Map());
  const assetMarkerVisualKeyRef = useRef<Map<string, string>>(new Map());
  const assetsByIdRef = useRef<Map<string, TrackAsset>>(new Map());
  const drawGroupRef = useRef<L.LayerGroup | null>(null);
  const bookmarkMenuRef = useRef<HTMLDivElement | null>(null);
  const layerMenuRef = useRef<HTMLDivElement | null>(null);
  const weatherMenuRef = useRef<HTMLDivElement | null>(null);
  const onViewportChangeRef = useRef(onViewportChange);
  onViewportChangeRef.current = onViewportChange;

  const [bookmarkOpen, setBookmarkOpen] = useState(false);
  const [layerOpen, setLayerOpen] = useState(false);
  const [weatherOpen, setWeatherOpen] = useState(false);
  const [activeBookmarkId, setActiveBookmarkId] = useState<string | null>(
    'gulf_offshore',
  );

  const [cursorCoords, setCursorCoords] = useState<{lat: number; lon: number}>({
    lat: 9.15,
    lon: 101.25,
  });

  // Measure & Drawing local points + Measure options
  const [measureSubMode, setMeasureSubMode] = useState<MeasureSubMode>('distance');
  const [distanceUnit, setDistanceUnit] = useState<DistanceUnit>('nm');
  const [areaUnit, setAreaUnit] = useState<AreaUnit>('sqkm');
  const [coordFormat, setCoordFormat] = useState<CoordFormat>('dd');
  const [measurePts, setMeasurePts] = useState<Array<[number, number]>>([]);
  const [measurePositionPt, setMeasurePositionPt] = useState<[number, number] | null>(null);
  const [drawPolyPts, setDrawPolyPts] = useState<Array<[number, number]>>([]);
  const [circleCenter, setCircleCenter] = useState<[number, number] | null>(null);
  const [circleHoverRadiusNm, setCircleHoverRadiusNm] = useState<number>(0);

  // Close toolbar dropdowns on outside click or Escape
  useEffect(() => {
    if (!bookmarkOpen && !layerOpen && !weatherOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (bookmarkOpen && !bookmarkMenuRef.current?.contains(target)) {
        setBookmarkOpen(false);
      }
      if (layerOpen && !layerMenuRef.current?.contains(target)) {
        setLayerOpen(false);
      }
      if (weatherOpen && !weatherMenuRef.current?.contains(target)) {
        setWeatherOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setBookmarkOpen(false);
        setLayerOpen(false);
        setWeatherOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [bookmarkOpen, layerOpen, weatherOpen]);

  // Initialize Leaflet map
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: [9.15, 101.25],
      zoom: 7,
      minZoom: 5,
      maxZoom: 16,
      zoomControl: false,
      attributionControl: true,
      maxBounds: THAILAND_BOUNDS,
      maxBoundsViscosity: 0.88,
    });

    radarGroupRef.current = L.layerGroup().addTo(map);
    facilityGroupRef.current = L.layerGroup().addTo(map);
    gisGroupRef.current = L.layerGroup().addTo(map);
    metoceanGroupRef.current = L.layerGroup().addTo(map);
    geofenceGroupRef.current = L.layerGroup().addTo(map);
    trailGroupRef.current = L.layerGroup().addTo(map);
    drawGroupRef.current = L.layerGroup().addTo(map);

    map.on('mousemove', (e: L.LeafletMouseEvent) => {
      setCursorCoords({lat: e.latlng.lat, lon: e.latlng.lng});
    });

    const emitViewport = () => {
      const c = map.getCenter();
      onViewportChangeRef.current?.({
        lat: c.lat,
        lon: c.lng,
        zoom: map.getZoom(),
      });
    };
    map.on('moveend', emitViewport);
    map.on('zoomend', emitViewport);
    emitViewport();

    mapRef.current = map;
    setMapInstance(map);

    return () => {
      map.remove();
      mapRef.current = null;
      setMapInstance(null);
    };
  }, []);

  // Thailand Bounds Lock sync
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (thailandLocked) {
      map.setMaxBounds(THAILAND_BOUNDS);
      map.setMinZoom(5);
    } else {
      map.setMaxBounds(undefined as unknown as L.LatLngBoundsExpression);
      map.setMinZoom(3);
    }
  }, [thailandLocked]);

  // Basemap + OpenSeaMap Seamarks sync
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const resolvedId: Exclude<BasemapId, 'auto_theme'> =
      basemapId === 'auto_theme'
        ? isDark
          ? 'carto_dark'
          : 'carto_voyager'
        : basemapId;

    const cfg = BASEMAP_URLS[resolvedId];
    if (baseLayerRef.current) {
      map.removeLayer(baseLayerRef.current);
    }
    baseLayerRef.current = L.tileLayer(cfg.url, {
      attribution: cfg.attr,
      maxZoom: 18,
    }).addTo(map);
    baseLayerRef.current.bringToBack();
  }, [basemapId, isDark]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (showSeamarks) {
      if (!seamarkLayerRef.current) {
        seamarkLayerRef.current = L.tileLayer(
          'https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png',
          {
            attribution: '&copy; OpenSeaMap',
            opacity: 0.85,
            zIndex: 300,
          },
        );
      }
      seamarkLayerRef.current.addTo(map);
    } else if (seamarkLayerRef.current) {
      map.removeLayer(seamarkLayerRef.current);
    }
  }, [showSeamarks]);

  // Fly-to requests from sidebar/alerts
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !flyToTarget) return;
    map.flyTo([flyToTarget.lat, flyToTarget.lon], flyToTarget.zoom ?? 9, {
      duration: 0.7,
    });
  }, [flyToTarget]);

  // Follow asset mode
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !followAssetId) return;
    const asset = assets.find((a) => a.id === followAssetId);
    if (asset) {
      map.panTo([asset.lat, asset.lon], {animate: true, duration: 0.4});
    }
  }, [assets, followAssetId]);

  // Render offshore facilities
  useEffect(() => {
    const group = facilityGroupRef.current;
    if (!group) return;
    group.clearLayers();

    for (const fac of facilities) {
      const iconHtml =
        fac.kind === 'platform'
          ? `<div class="w-3 h-3 rotate-45 border border-amber-400 bg-amber-500/30"></div>`
          : fac.kind === 'helibase'
            ? `<div class="w-4 h-4 rounded-full border border-emerald-500 bg-emerald-500/20 text-[9px] font-bold flex items-center justify-center text-emerald-500">H</div>`
            : `<div class="w-3 h-3 rounded-sm border border-sky-400 bg-sky-500/25"></div>`;

      const marker = L.marker([fac.lat, fac.lon], {
        icon: L.divIcon({
          html: iconHtml,
          className: '',
          iconSize: [16, 16],
          iconAnchor: [8, 8],
        }),
      });
      marker.bindTooltip(`${fac.name} · ${fac.operator}`, {
        direction: 'top',
        offset: [0, -8],
      });
      marker.addTo(group);
    }
  }, [facilities]);

  // Render GIS Overlays (Shapefiles + ArcGIS Enterprise)
  useEffect(() => {
    const group = gisGroupRef.current;
    if (!group) return;
    group.clearLayers();

    for (const layer of gisLayers) {
      if (!layer.visible) continue;

      if (layer.kind === 'arcgis_mapserver' && layer.serviceUrl) {
        const arcLayer = createArcGisMapServerLayer(
          layer.serviceUrl,
          Boolean(layer.arcgisMeta?.isTiled),
          layer.opacity,
        );
        arcLayer.addTo(group);
      } else if (layer.geojson) {
        const geoLayer = L.geoJSON(
          layer.geojson as unknown as GeoJSON.GeoJsonObject,
          {
            style: () => ({
              color: layer.color,
              weight: 2,
              opacity: layer.opacity,
              fillColor: layer.color,
              fillOpacity: layer.opacity * 0.2,
            }),
            pointToLayer: (_feat, latlng) =>
              L.circleMarker(latlng, {
                radius: 5,
                color: layer.color,
                fillColor: layer.color,
                fillOpacity: layer.opacity,
                weight: 1.5,
              }),
            onEachFeature: (feature, leafletLayer) => {
              const props = feature.properties as Record<string, unknown> | null;
              const wrapper = document.createElement('div');
              wrapper.className = 'min-w-[180px] space-y-1';
              const titleEl = document.createElement('div');
              titleEl.className = 'font-semibold mb-1';
              titleEl.textContent = layer.name;
              wrapper.appendChild(titleEl);

              if (props && Object.keys(props).length > 0) {
                Object.entries(props)
                  .slice(0, 6)
                  .forEach(([k, v]) => {
                    const row = document.createElement('div');
                    row.className = 'flex justify-between gap-3';
                    const keyEl = document.createElement('span');
                    keyEl.className = 'opacity-65';
                    keyEl.textContent = k;
                    const valEl = document.createElement('span');
                    valEl.className = 'font-mono';
                    valEl.textContent = String(v);
                    row.appendChild(keyEl);
                    row.appendChild(valEl);
                    wrapper.appendChild(row);
                  });
              } else {
                const emptyEl = document.createElement('div');
                emptyEl.textContent = 'No attribute table';
                wrapper.appendChild(emptyEl);
              }
              leafletLayer.bindPopup(wrapper);
            },
          },
        );
        geoLayer.addTo(group);
      }
    }
  }, [gisLayers]);

  // Render Geofence Zones
  useEffect(() => {
    const group = geofenceGroupRef.current;
    if (!group) return;
    group.clearLayers();

    for (const gf of geofences) {
      const style: L.PathOptions = {
        color: gf.color,
        weight: gf.enabled ? 2 : 1,
        opacity: gf.enabled ? 0.9 : 0.35,
        dashArray: gf.enabled ? (gf.ruleType === 'exclusion_breach' ? undefined : '6 4') : '2 4',
        fillColor: gf.color,
        fillOpacity: gf.enabled ? 0.12 : 0.04,
      };

      const layer =
        gf.geometry.kind === 'circle'
          ? L.circle(gf.geometry.center, {
              ...style,
              radius: gf.geometry.radiusNm * 1852,
            })
          : L.polygon(gf.geometry.rings, style);

      layer.bindTooltip(
        `${gf.name} (${gf.ruleType.replace('_', ' ')})`,
        {sticky: true},
      );
      layer.on('click', (e) => {
        if (toolMode === 'pan') {
          L.DomEvent.stopPropagation(e);
          if (!isAdminAuthenticated) {
            onRequireAdmin();
            return;
          }
          onSelectGeofence(gf.id);
        }
      });
      layer.addTo(group);
    }
  }, [geofences, toolMode, isAdminAuthenticated, onRequireAdmin, onSelectGeofence]);

  // Render Weather Radar Tile Overlays + MetOcean Station Markers
  useEffect(() => {
    const radarGroup = radarGroupRef.current;
    if (radarGroup) {
      radarGroup.clearLayers();
      for (const tileUrl of radarTileUrls) {
        L.tileLayer(tileUrl, {
          opacity: 0.65,
          zIndex: 350,
          crossOrigin: 'anonymous',
        }).addTo(radarGroup);
      }
    }
  }, [radarTileUrls]);

  useEffect(() => {
    const group = metoceanGroupRef.current;
    if (!group) return;
    group.clearLayers();

    for (const st of metoceanStations) {
      const isRadar = st.kind === 'radar_station';
      const isSwell = st.kind === 'metocean';
      const iconHtml = isRadar
        ? `<div class="w-4 h-4 rounded-full border-2 border-amber-400 bg-amber-500/25 flex items-center justify-center"><div class="w-1.5 h-1.5 rounded-full bg-amber-300"></div></div>`
        : isSwell
          ? `<div class="w-3.5 h-3.5 rounded-full border-2 border-indigo-400 bg-indigo-500/30"></div>`
          : `<div class="w-3.5 h-3.5 rounded-full border-2 border-cyan-400 bg-cyan-500/30"></div>`;

      const marker = L.marker([st.lat, st.lon], {
        icon: L.divIcon({
          html: iconHtml,
          className: '',
          iconSize: [16, 16],
          iconAnchor: [8, 8],
        }),
        zIndexOffset: 350,
      });
      marker.bindPopup(() => buildMetoceanPopupElement(st), {
        maxWidth: 260,
        offset: [0, -8],
      });
      marker.addTo(group);
    }
  }, [metoceanStations]);

  // Render Trails & Fleet Assets (preserve spinning rotor DOM across 1s position ticks)
  useEffect(() => {
    const map = mapRef.current;
    const trailGroup = trailGroupRef.current;
    if (!map || !trailGroup) return;

    trailGroup.clearLayers();
    assetsByIdRef.current = new Map(assets.map((a) => [a.id, a]));
    const activeIds = new Set(assets.map((a) => a.id));

    // Clean removed assets
    for (const [id, marker] of assetMarkersRef.current.entries()) {
      if (!activeIds.has(id)) {
        map.removeLayer(marker);
        assetMarkersRef.current.delete(id);
        assetMarkerVisualKeyRef.current.delete(id);
      }
    }

    for (const asset of assets) {
      const isSelected = asset.id === selectedAssetId;
      const isAlerting = alertingAssetIds.has(asset.id);

      if (asset.trail.length > 0) {
        const trailColor =
          asset.domain === 'helicopter'
            ? isDark
              ? '#34D399'
              : '#059669'
            : isDark
              ? '#22D3EE'
              : '#0284C7';
        const total = asset.trail.length;
        asset.trail.forEach((pt, idx) => {
          const ratio = (idx + 1) / total;
          L.circleMarker(pt, {
            radius: isSelected ? 2.8 : 2.1,
            stroke: false,
            fillColor: trailColor,
            fillOpacity: isSelected ? 0.3 + ratio * 0.65 : 0.2 + ratio * 0.55,
            interactive: false,
          }).addTo(trailGroup);
        });
      }

      const visualKey = `${asset.domain}-${asset.assetType}-${isSelected ? 1 : 0}-${isAlerting ? 1 : 0}-${isDark ? 1 : 0}`;
      const existing = assetMarkersRef.current.get(asset.id);
      if (existing) {
        existing.setLatLng([asset.lat, asset.lon]);
        if (assetMarkerVisualKeyRef.current.get(asset.id) !== visualKey) {
          const icon = L.divIcon({
            html: buildAssetSvg(asset, isSelected, isAlerting, isDark),
            className: 'bg-transparent border-0',
            iconSize: [36, 36],
            iconAnchor: [18, 18],
          });
          existing.setIcon(icon);
          assetMarkerVisualKeyRef.current.set(asset.id, visualKey);
        } else {
          const el = existing.getElement();
          const headingGroup = el?.querySelector('[data-heading-group]');
          if (headingGroup) {
            headingGroup.setAttribute(
              'transform',
              `rotate(${Math.round(asset.headingDeg)} 18 18)`,
            );
          }
        }
        const popup = existing.getPopup();
        if (popup && popup.isOpen()) {
          popup.setContent(buildAssetPopupElement(asset));
        }
      } else {
        const icon = L.divIcon({
          html: buildAssetSvg(asset, isSelected, isAlerting, isDark),
          className: 'bg-transparent border-0',
          iconSize: [36, 36],
          iconAnchor: [18, 18],
        });
        const marker = L.marker([asset.lat, asset.lon], {
          icon,
          zIndexOffset: asset.domain === 'helicopter' ? 600 : 400,
        }).addTo(map);
        marker.bindPopup(
          () =>
            buildAssetPopupElement(
              assetsByIdRef.current.get(asset.id) ?? asset,
            ),
          {
            maxWidth: 270,
            offset: [0, -10],
          },
        );
        marker.on('click', () => {
          onSelectAsset(asset.id);
        });
        assetMarkersRef.current.set(asset.id, marker);
        assetMarkerVisualKeyRef.current.set(asset.id, visualKey);
      }
    }
  }, [assets, selectedAssetId, alertingAssetIds, isDark, onSelectAsset]);

  // Interactive Map Tools (Measure Distance/Area/Position / Draw Polygon / Draw Circle)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const container = map.getContainer();
    container.style.cursor = toolMode === 'pan' ? '' : 'crosshair';

    const handleClick = (e: L.LeafletMouseEvent) => {
      const pt: [number, number] = [e.latlng.lat, e.latlng.lng];
      if (toolMode === 'measure') {
        if (measureSubMode === 'position') {
          setMeasurePositionPt(pt);
        } else {
          setMeasurePts((prev) => [...prev, pt]);
        }
      } else if (toolMode === 'draw_polygon') {
        setDrawPolyPts((prev) => [...prev, pt]);
      } else if (toolMode === 'draw_circle') {
        if (!circleCenter) {
          setCircleCenter(pt);
          setCircleHoverRadiusNm(0.5);
        } else {
          const radiusNm = Math.max(
            0.5,
            Number(
              haversineDistanceNm(
                circleCenter[0],
                circleCenter[1],
                pt[0],
                pt[1],
              ).toFixed(1),
            ),
          );
          setCircleCenter(null);
          setCircleHoverRadiusNm(0);
          onGeometryDrawn({
            kind: 'circle',
            center: circleCenter,
            radiusNm,
          });
        }
      }
    };

    const handleMouseMove = (e: L.LeafletMouseEvent) => {
      if (toolMode === 'draw_circle' && circleCenter) {
        const r = haversineDistanceNm(
          circleCenter[0],
          circleCenter[1],
          e.latlng.lat,
          e.latlng.lng,
        );
        setCircleHoverRadiusNm(Math.max(0.5, Number(r.toFixed(1))));
      }
    };

    map.on('click', handleClick);
    map.on('mousemove', handleMouseMove);
    return () => {
      map.off('click', handleClick);
      map.off('mousemove', handleMouseMove);
    };
  }, [toolMode, measureSubMode, circleCenter, onGeometryDrawn]);

  // Render active Measure / Draw previews
  useEffect(() => {
    const group = drawGroupRef.current;
    if (!group) return;
    group.clearLayers();

    if (toolMode === 'measure') {
      if (measureSubMode === 'position' && measurePositionPt) {
        L.circleMarker(measurePositionPt, {
          radius: 7,
          color: '#F59E0B',
          fillColor: '#F59E0B',
          fillOpacity: 0.2,
          weight: 2,
        }).addTo(group);
        L.circleMarker(measurePositionPt, {
          radius: 2.5,
          color: '#FFFFFF',
          fillColor: '#F59E0B',
          fillOpacity: 1,
          weight: 1.5,
        }).addTo(group);
      } else if (measureSubMode === 'area' && measurePts.length > 0) {
        if (measurePts.length >= 3) {
          L.polygon(measurePts, {
            color: '#F59E0B',
            weight: 2,
            fillColor: '#F59E0B',
            fillOpacity: 0.18,
            dashArray: '5 4',
          }).addTo(group);
        } else {
          L.polyline(measurePts, {
            color: '#F59E0B',
            weight: 2.5,
            dashArray: '5 5',
          }).addTo(group);
        }
        measurePts.forEach((pt, idx) => {
          L.circleMarker(pt, {
            radius: 4,
            color: '#F59E0B',
            fillColor: '#FFFFFF',
            fillOpacity: 1,
            weight: 2,
          })
            .bindTooltip(`V${idx + 1}`, {permanent: false})
            .addTo(group);
        });
      } else if (measureSubMode === 'distance' && measurePts.length > 0) {
        L.polyline(measurePts, {
          color: '#F59E0B',
          weight: 2.5,
          dashArray: '5 5',
        }).addTo(group);
        measurePts.forEach((pt, idx) => {
          L.circleMarker(pt, {
            radius: 4,
            color: '#F59E0B',
            fillColor: '#FFFFFF',
            fillOpacity: 1,
            weight: 2,
          })
            .bindTooltip(`WP ${idx + 1}`, {permanent: false})
            .addTo(group);
        });
      }
    }

    if (toolMode === 'draw_polygon' && drawPolyPts.length > 0) {
      if (drawPolyPts.length >= 3) {
        L.polygon(drawPolyPts, {
          color: '#06B6D4',
          weight: 2,
          fillColor: '#06B6D4',
          fillOpacity: 0.16,
          dashArray: '4 4',
        }).addTo(group);
      } else {
        L.polyline(drawPolyPts, {
          color: '#06B6D4',
          weight: 2,
          dashArray: '4 4',
        }).addTo(group);
      }
      drawPolyPts.forEach((pt) => {
        L.circleMarker(pt, {
          radius: 4,
          color: '#06B6D4',
          fillColor: '#FFFFFF',
          fillOpacity: 1,
          weight: 2,
        }).addTo(group);
      });
    }

    if (toolMode === 'draw_circle' && circleCenter) {
      L.circle(circleCenter, {
        radius: Math.max(0.5, circleHoverRadiusNm) * 1852,
        color: '#06B6D4',
        weight: 2,
        fillColor: '#06B6D4',
        fillOpacity: 0.16,
        dashArray: '4 4',
      }).addTo(group);
      L.circleMarker(circleCenter, {
        radius: 4,
        color: '#06B6D4',
        fillColor: '#FFFFFF',
        fillOpacity: 1,
        weight: 2,
      }).addTo(group);
    }
  }, [
    toolMode,
    measureSubMode,
    measurePts,
    measurePositionPt,
    drawPolyPts,
    circleCenter,
    circleHoverRadiusNm,
  ]);

  // Clear temporary tool vertices when returning to pan
  const selectTool = (mode: MapToolMode) => {
    if ((mode === 'draw_polygon' || mode === 'draw_circle') && !isAdminAuthenticated) {
      onRequireAdmin();
      return;
    }
    setMeasurePts([]);
    setMeasurePositionPt(null);
    setDrawPolyPts([]);
    setCircleCenter(null);
    setCircleHoverRadiusNm(0);
    onToolModeChange(mode);
  };

  const finishPolygon = () => {
    if (drawPolyPts.length < 3) return;
    const closed = [...drawPolyPts, drawPolyPts[0]];
    setDrawPolyPts([]);
    onGeometryDrawn({kind: 'polygon', rings: [closed]});
  };

  // Compute Measure metrics (Distance, Area, Perimeter)
  let measureNm = 0;
  let measureKm = 0;
  let lastBearing: number | null = null;
  for (let i = 1; i < measurePts.length; i++) {
    measureNm += haversineDistanceNm(
      measurePts[i - 1][0],
      measurePts[i - 1][1],
      measurePts[i][0],
      measurePts[i][1],
    );
    measureKm += haversineDistanceKm(
      measurePts[i - 1][0],
      measurePts[i - 1][1],
      measurePts[i][0],
      measurePts[i][1],
    );
    lastBearing = computeBearingDeg(
      measurePts[i - 1][0],
      measurePts[i - 1][1],
      measurePts[i][0],
      measurePts[i][1],
    );
  }

  const areaSqKm =
    measureSubMode === 'area' && measurePts.length >= 3
      ? computePolygonAreaSqKm(measurePts)
      : 0;
  const perimeterNm =
    measureSubMode === 'area' && measurePts.length >= 3
      ? measureNm +
        haversineDistanceNm(
          measurePts[measurePts.length - 1][0],
          measurePts[measurePts.length - 1][1],
          measurePts[0][0],
          measurePts[0][1],
        )
      : measureNm;

  const formattedDistance =
    distanceUnit === 'nm'
      ? `${measureNm.toFixed(2)} NM`
      : distanceUnit === 'km'
        ? `${measureKm.toFixed(2)} km`
        : `${Math.round(measureKm * 1000).toLocaleString()} m`;

  const formattedArea =
    areaUnit === 'sqkm'
      ? `${areaSqKm.toFixed(2)} sq.km`
      : areaUnit === 'sqnm'
        ? `${(areaSqKm / 3.429904).toFixed(2)} sq.NM`
        : `${Math.round(areaSqKm * 1_000_000).toLocaleString()} sq.m`;

  const cursorWind = sampleWindAt(
    windGrid,
    cursorCoords.lat,
    cursorCoords.lon,
    windAltitudeMode,
  );

  return (
    <div className="relative flex-1 h-full overflow-hidden bg-slate-100 dark:bg-[#070B14]">
      <div ref={containerRef} className="w-full h-full" />

      <WindParticleCanvas
        map={mapInstance}
        windGrid={windGrid}
        visible={windVisible}
        altitudeMode={windAltitudeMode}
        isDark={isDark}
      />

      {/* Top-Left Map Bar: Bookmark Extents + GIS Layers Dropdown */}
      <div className="absolute top-3 left-3 z-[450] flex items-center gap-2">
        {/* Predefined Extent Bookmarks Dropdown */}
        <div
          ref={bookmarkMenuRef}
          className="relative flex items-center bg-white/95 dark:bg-[#0F172A]/95 border border-slate-200 dark:border-slate-800 rounded-md p-0.5 shadow-sm"
        >
          <button
            type="button"
            onClick={() => {
              setBookmarkOpen((v) => !v);
              setLayerOpen(false);
              setWeatherOpen(false);
            }}
            aria-expanded={bookmarkOpen}
            aria-haspopup="menu"
            title="Predefined Map Extents"
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              bookmarkOpen
                ? 'bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950'
                : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-sky-600 dark:hover:text-cyan-400'
            }`}
          >
            <Bookmark className="w-3.5 h-3.5" />
            <ChevronDown
              className={`w-3 h-3 transition-transform ${
                bookmarkOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {bookmarkOpen && (
            <div
              role="menu"
              className="absolute left-0 top-full mt-1.5 w-64 max-h-72 overflow-y-auto ops-scroll bg-white/95 dark:bg-[#0F172A]/95 backdrop-blur-sm border border-slate-200 dark:border-slate-800 rounded-md shadow-lg py-1 z-[500]"
            >
              <div className="px-3 py-1.5 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Predefined Extents
                </span>
                <span className="text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
                  {extentBookmarks.length}
                </span>
              </div>
              {extentBookmarks.length === 0 ? (
                <div className="px-3 py-3 text-xs text-slate-500 dark:text-slate-400">
                  No extents saved. Add presets in GIS &amp; Basemaps.
                </div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {extentBookmarks.map((preset) => {
                    const isActive = activeBookmarkId === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setActiveBookmarkId(preset.id);
                          setBookmarkOpen(false);
                          mapRef.current?.flyTo(preset.center, preset.zoom, {
                            duration: 0.6,
                          });
                        }}
                        className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 transition-colors ${
                          isActive
                            ? 'bg-sky-50 dark:bg-cyan-950/40 text-sky-700 dark:text-cyan-300'
                            : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/80'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-medium truncate">
                            {preset.label}
                          </div>
                          <div className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            {preset.center[0].toFixed(2)}°,{' '}
                            {preset.center[1].toFixed(2)}° · Z{preset.zoom}
                          </div>
                        </div>
                        {isActive && (
                          <Check className="w-3.5 h-3.5 shrink-0 text-sky-600 dark:text-cyan-400" />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* GIS Layers Dropdown (same pattern as Bookmark) */}
        <div
          ref={layerMenuRef}
          className="relative flex items-center bg-white/95 dark:bg-[#0F172A]/95 border border-slate-200 dark:border-slate-800 rounded-md p-0.5 shadow-sm"
        >
          <button
            type="button"
            onClick={() => {
              setLayerOpen((v) => !v);
              setBookmarkOpen(false);
              setWeatherOpen(false);
            }}
            aria-expanded={layerOpen}
            aria-haspopup="menu"
            title="Toggle GIS & Chart Layers"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              layerOpen
                ? 'bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950'
                : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-sky-600 dark:hover:text-cyan-400'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>Layer</span>
            <ChevronDown
              className={`w-3 h-3 transition-transform ${
                layerOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {layerOpen && (
            <div
              role="menu"
              className="absolute left-0 top-full mt-1.5 w-68 max-h-80 overflow-y-auto ops-scroll bg-white/95 dark:bg-[#0F172A]/95 backdrop-blur-sm border border-slate-200 dark:border-slate-800 rounded-md shadow-lg py-1 z-[500]"
            >
              <div className="px-3 py-1.5 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  GIS Map Layers
                </span>
                <span className="text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
                  {(showSeamarks ? 1 : 0) + gisLayers.filter((l) => l.visible).length}/{1 + gisLayers.length}
                </span>
              </div>

              <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={showSeamarks}
                  onClick={onToggleSeamarks}
                  className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 transition-colors ${
                    showSeamarks
                      ? 'bg-sky-50/70 dark:bg-cyan-950/30 text-slate-900 dark:text-slate-100'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/80'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium truncate">
                      OpenSeaMap Seamarks
                    </div>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400">
                      Nautical buoys, beacons &amp; fairways
                    </div>
                  </div>
                  <span
                    className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                      showSeamarks
                        ? 'bg-sky-600 dark:bg-cyan-500 border-sky-600 dark:border-cyan-500 text-white dark:text-slate-950'
                        : 'border-slate-300 dark:border-slate-700'
                    }`}
                  >
                    {showSeamarks && <Check className="w-3 h-3" />}
                  </span>
                </button>

                {gisLayers.map((layer) => (
                  <button
                    key={layer.id}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={layer.visible}
                    onClick={() => onToggleGisLayer(layer.id)}
                    className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 transition-colors ${
                      layer.visible
                        ? 'bg-sky-50/70 dark:bg-cyan-950/30 text-slate-900 dark:text-slate-100'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/80'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-xs shrink-0"
                        style={{backgroundColor: layer.color}}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-medium truncate">
                          {layer.name}
                        </div>
                        <div className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400 truncate">
                          {layer.crsLabel} ·{' '}
                          {layer.kind === 'shapefile'
                            ? `${layer.featureCount} features`
                            : 'ArcGIS Service'}
                        </div>
                      </div>
                    </div>
                    <span
                      className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                        layer.visible
                          ? 'bg-sky-600 dark:bg-cyan-500 border-sky-600 dark:border-cyan-500 text-white dark:text-slate-950'
                          : 'border-slate-300 dark:border-slate-700'
                      }`}
                    >
                      {layer.visible && <Check className="w-3 h-3" />}
                    </span>
                  </button>
                ))}
              </div>

              {gisLayers.length === 0 && (
                <div className="px-3 py-2 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400">
                  Import .shp or ArcGIS layers in GIS &amp; Basemaps to toggle them here.
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Top-Right & Right-Side Vertical Tool Dock: Weather Data Dropdown + Vertical Tools + Playback + Zoom */}
      <div className="absolute top-3 right-3 z-[450] flex flex-col items-end gap-2">
        {/* Weather Data Dropdown */}
        <div
          ref={weatherMenuRef}
          className="relative flex items-center bg-white/95 dark:bg-[#0F172A]/95 border border-slate-200 dark:border-slate-800 rounded-md p-0.5 shadow-sm"
        >
          <button
            type="button"
            onClick={() => {
              setWeatherOpen((v) => !v);
              setBookmarkOpen(false);
              setLayerOpen(false);
            }}
            aria-expanded={weatherOpen}
            aria-haspopup="menu"
            title="Toggle Weather & MetOcean Data Layers"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              weatherOpen
                ? 'bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950'
                : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-sky-600 dark:hover:text-cyan-400'
            }`}
          >
            <Wind className="w-3.5 h-3.5" />
            <span>Weather</span>
            <span className="font-mono tabular-nums text-[10px] opacity-80">
              {(weatherLayers.wind ? 1 : 0) +
                (weatherLayers.wave ? 1 : 0) +
                (weatherLayers.swell ? 1 : 0) +
                (weatherLayers.radar ? 1 : 0) +
                metoceanWeatherApis.filter((m) => m.enabled).length}
            </span>
            <ChevronDown
              className={`w-3 h-3 transition-transform ${
                weatherOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {weatherOpen && (
            <div
              role="menu"
              className="absolute right-0 top-full mt-1.5 w-72 max-h-96 overflow-y-auto ops-scroll bg-white/95 dark:bg-[#0F172A]/95 backdrop-blur-sm border border-slate-200 dark:border-slate-800 rounded-md shadow-lg py-1 z-[500]"
            >
              <div className="px-3 py-1.5 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Weather Data Layers
                </span>
                <span className="text-[10px] text-slate-400 dark:text-slate-500">
                  Toggle On/Off
                </span>
              </div>

              <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {/* 1. Wind Flow (10m / 80m) */}
                <div className="px-3 py-2 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onToggleWeatherLayer('wind')}
                      className="flex items-center gap-2 text-left min-w-0 flex-1"
                    >
                      <Wind className="w-3.5 h-3.5 text-sky-600 dark:text-cyan-400 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                          Wind Flow ({weatherLayers.windAltitude})
                        </div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400">
                          Open-Meteo particle streamlines
                        </div>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleWeatherLayer('wind')}
                      className={`px-2 py-0.5 text-[10px] font-mono font-semibold rounded border transition-colors shrink-0 ${
                        weatherLayers.wind
                          ? 'bg-sky-600 dark:bg-cyan-500 border-sky-600 dark:border-cyan-500 text-white dark:text-slate-950'
                          : 'border-slate-300 dark:border-slate-700 text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {weatherLayers.wind ? 'ON' : 'OFF'}
                    </button>
                  </div>
                  <div className="flex items-center gap-1 pl-5">
                    {(['10m', '80m'] as const).map((alt) => (
                      <button
                        key={alt}
                        type="button"
                        onClick={() => onSetWindAltitude(alt)}
                        className={`px-2 py-0.5 text-[10px] font-mono rounded border transition-colors ${
                          weatherLayers.wind && weatherLayers.windAltitude === alt
                            ? 'bg-sky-100 dark:bg-cyan-950/50 border-sky-500 dark:border-cyan-500 text-sky-700 dark:text-cyan-300'
                            : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                        }`}
                      >
                        {alt === '10m' ? '10m Surface' : '80m Heli'}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 2. Wave 1 · Significant Wave (Hm0) */}
                <button
                  type="button"
                  onClick={() => onToggleWeatherLayer('wave')}
                  className="w-full px-3 py-2 text-left flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Waves className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                        Wave 1 · Significant Wave (Hm0)
                      </div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">
                        Open-Meteo Marine height &amp; period
                      </div>
                    </div>
                  </div>
                  <span
                    className={`px-2 py-0.5 text-[10px] font-mono font-semibold rounded border shrink-0 ${
                      weatherLayers.wave
                        ? 'bg-sky-600 dark:bg-cyan-500 border-sky-600 dark:border-cyan-500 text-white dark:text-slate-950'
                        : 'border-slate-300 dark:border-slate-700 text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {weatherLayers.wave ? 'ON' : 'OFF'}
                  </span>
                </button>

                {/* 3. Wave 2 · Swell & Sea Surface Temp */}
                <button
                  type="button"
                  onClick={() => onToggleWeatherLayer('swell')}
                  className="w-full px-3 py-2 text-left flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Waves className="w-3.5 h-3.5 text-indigo-500 dark:text-indigo-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                        Wave 2 · Swell &amp; Sea Temp
                      </div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">
                        Swell height, wind wave &amp; SST (°C)
                      </div>
                    </div>
                  </div>
                  <span
                    className={`px-2 py-0.5 text-[10px] font-mono font-semibold rounded border shrink-0 ${
                      weatherLayers.swell
                        ? 'bg-sky-600 dark:bg-cyan-500 border-sky-600 dark:border-cyan-500 text-white dark:text-slate-950'
                        : 'border-slate-300 dark:border-slate-700 text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {weatherLayers.swell ? 'ON' : 'OFF'}
                  </span>
                </button>

                {/* 4. Weather Radar Mosaic */}
                <button
                  type="button"
                  onClick={() => onToggleWeatherLayer('radar')}
                  className="w-full px-3 py-2 text-left flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <CloudRain className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                        Weather Radar Mosaic
                      </div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">
                        {radarAvailable
                          ? 'RainViewer live precipitation tiles'
                          : 'RainViewer precipitation overlay'}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`px-2 py-0.5 text-[10px] font-mono font-semibold rounded border shrink-0 ${
                      weatherLayers.radar
                        ? 'bg-sky-600 dark:bg-cyan-500 border-sky-600 dark:border-cyan-500 text-white dark:text-slate-950'
                        : 'border-slate-300 dark:border-slate-700 text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {weatherLayers.radar ? 'ON' : 'OFF'}
                  </span>
                </button>

                {/* Custom Added MetOcean / Radar API Feeds */}
                {metoceanWeatherApis.length > 0 && (
                  <>
                    <div className="px-3 py-1 bg-slate-50 dark:bg-[#090E1A] text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Custom MetOcean APIs
                    </div>
                    {metoceanWeatherApis.map((api) => (
                      <button
                        key={api.id}
                        type="button"
                        onClick={() => onToggleManagedApi(api.id)}
                        className="w-full px-3 py-2 text-left flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                            {api.alias}
                          </div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                            {api.adapterKind.replace('_', ' ')}
                          </div>
                        </div>
                        <span
                          className={`px-2 py-0.5 text-[10px] font-mono font-semibold rounded border shrink-0 ${
                            api.enabled
                              ? 'bg-sky-600 dark:bg-cyan-500 border-sky-600 dark:border-cyan-500 text-white dark:text-slate-950'
                              : 'border-slate-300 dark:border-slate-700 text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {api.enabled ? 'ON' : 'OFF'}
                        </span>
                      </button>
                    ))}
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Vertical Map & Drawing Tools (Right Side) */}
        <div className="flex flex-col items-stretch bg-white/95 dark:bg-[#0F172A]/95 border border-slate-200 dark:border-slate-800 rounded-md p-0.5 shadow-sm">
          <button
            type="button"
            onClick={() => selectTool('pan')}
            title="Inspect & Pan"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              toolMode === 'pan'
                ? 'bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950'
                : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <MousePointer className="w-3.5 h-3.5 shrink-0" />
            <span>Inspect</span>
          </button>
          <button
            type="button"
            onClick={() => selectTool('measure')}
            title="Measure Distance (NM), Area & Position"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              toolMode === 'measure'
                ? 'bg-amber-500 text-slate-950'
                : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Ruler className="w-3.5 h-3.5 shrink-0" />
            <span>Measure</span>
          </button>
          <button
            type="button"
            onClick={() => selectTool('draw_polygon')}
            title={
              isAdminAuthenticated
                ? 'Draw Polygon Geofence'
                : 'Admin login required to draw geofences'
            }
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              toolMode === 'draw_polygon'
                ? 'bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950'
                : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {isAdminAuthenticated ? (
              <Pentagon className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <Lock className="w-3 h-3 opacity-70 shrink-0" />
            )}
            <span>Polygon</span>
          </button>
          <button
            type="button"
            onClick={() => selectTool('draw_circle')}
            title={
              isAdminAuthenticated
                ? 'Draw Circle Geofence'
                : 'Admin login required to draw geofences'
            }
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              toolMode === 'draw_circle'
                ? 'bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950'
                : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {isAdminAuthenticated ? (
              <Circle className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <Lock className="w-3 h-3 opacity-70 shrink-0" />
            )}
            <span>Circle</span>
          </button>
        </div>

        {/* Vertical Simulation Playback Controls (Right Side) */}
        <div className="flex flex-col items-stretch bg-white/95 dark:bg-[#0F172A]/95 border border-slate-200 dark:border-slate-800 rounded-md p-0.5 shadow-sm">
          <button
            type="button"
            onClick={onToggleSimRunning}
            title={simRunning ? 'Pause Simulation' : 'Resume Simulation'}
            className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            {simRunning ? (
              <Pause className="w-3.5 h-3.5 text-amber-500 shrink-0" />
            ) : (
              <Play className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
            )}
            <span>{simRunning ? 'Pause' : 'Resume'}</span>
          </button>
          <button
            type="button"
            onClick={onCycleSimSpeed}
            title="Cycle simulation speed"
            className="px-2.5 py-1 text-xs font-mono tabular-nums font-medium rounded text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 text-center"
          >
            {simSpeed}x
          </button>
        </div>

        {/* Vertical Zoom Controls (Right Side) */}
        <div className="flex flex-col bg-white/95 dark:bg-[#0F172A]/95 border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden shadow-sm">
          <button
            type="button"
            onClick={() => mapRef.current?.zoomIn()}
            aria-label="Zoom in"
            className="p-2 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 border-b border-slate-200 dark:border-slate-800 transition-colors"
          >
            <Plus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => mapRef.current?.zoomOut()}
            aria-label="Zoom out"
            className="p-2 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 border-b border-slate-200 dark:border-slate-800 transition-colors"
          >
            <Minus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() =>
              mapRef.current?.flyTo([9.15, 101.25], 7, {duration: 0.6})
            }
            aria-label="Reset Gulf of Thailand view"
            title="Reset to Gulf of Thailand"
            className="p-2 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Measure Interactive Bar (Bottom Map Center) */}
      {toolMode === 'measure' && (
        <div className="absolute bottom-12 left-1/2 -translate-x-1/2 z-[460] bg-white/95 dark:bg-[#0F172A]/95 border border-slate-200 dark:border-slate-800 rounded-md px-3 py-2 shadow-md flex flex-wrap items-center justify-center gap-2.5 text-xs max-w-[calc(100%-24px)]">
          {/* Measure Mode Selector */}
          <div className="flex items-center bg-slate-100 dark:bg-[#090E1A] p-0.5 rounded border border-slate-200 dark:border-slate-800">
            {(
              [
                ['distance', 'Distance'],
                ['area', 'Area'],
                ['position', 'Position'],
              ] as Array<[MeasureSubMode, string]>
            ).map(([sub, label]) => (
              <button
                key={sub}
                type="button"
                onClick={() => {
                  setMeasureSubMode(sub);
                  setMeasurePts([]);
                  setMeasurePositionPt(null);
                }}
                className={`px-2 py-1 text-[11px] font-medium rounded transition-colors ${
                  measureSubMode === sub
                    ? 'bg-amber-500 text-slate-950'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Contextual Unit / Coordinate Format Selector */}
          {measureSubMode === 'distance' && (
            <select
              value={distanceUnit}
              onChange={(e) => setDistanceUnit(e.target.value as DistanceUnit)}
              aria-label="Distance unit"
              className="px-2 py-1 text-[11px] font-mono rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090E1A] text-slate-800 dark:text-slate-200"
            >
              <option value="nm">Nautical Mile (NM)</option>
              <option value="km">Kilometers (km)</option>
              <option value="m">Meters (m)</option>
            </select>
          )}
          {measureSubMode === 'area' && (
            <select
              value={areaUnit}
              onChange={(e) => setAreaUnit(e.target.value as AreaUnit)}
              aria-label="Area unit"
              className="px-2 py-1 text-[11px] font-mono rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090E1A] text-slate-800 dark:text-slate-200"
            >
              <option value="sqkm">sq.km</option>
              <option value="sqnm">sq.NM</option>
              <option value="sqm">sq.m</option>
            </select>
          )}
          {measureSubMode === 'position' && (
            <select
              value={coordFormat}
              onChange={(e) => setCoordFormat(e.target.value as CoordFormat)}
              aria-label="Coordinate format"
              className="px-2 py-1 text-[11px] font-mono rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090E1A] text-slate-800 dark:text-slate-200"
            >
              <option value="dd">Decimal Degrees (DD)</option>
              <option value="dm">Degree Minute (DM)</option>
              <option value="dms">Deg Min Sec (DMS)</option>
            </select>
          )}

          {/* Live Measurement Readout */}
          {measureSubMode === 'distance' &&
            (measurePts.length < 2 ? (
              <span className="text-slate-500 dark:text-slate-400 whitespace-nowrap">
                Click 2+ points on the map.
              </span>
            ) : (
              <span className="font-mono tabular-nums text-amber-600 dark:text-amber-400 whitespace-nowrap">
                {formattedDistance} · Bearing{' '}
                {String(Math.round(lastBearing ?? 0)).padStart(3, '0')}°T
              </span>
            ))}

          {measureSubMode === 'area' &&
            (measurePts.length < 3 ? (
              <span className="text-slate-500 dark:text-slate-400 whitespace-nowrap">
                Click {3 - measurePts.length}+ corners to measure polygon area.
              </span>
            ) : (
              <span className="font-mono tabular-nums text-amber-600 dark:text-amber-400 whitespace-nowrap">
                Area {formattedArea} · Perimeter {perimeterNm.toFixed(2)} NM
              </span>
            ))}

          {measureSubMode === 'position' &&
            (!measurePositionPt ? (
              <span className="text-slate-500 dark:text-slate-400 whitespace-nowrap">
                Click anywhere on the map to pin coordinates.
              </span>
            ) : (
              <span className="font-mono tabular-nums text-amber-600 dark:text-amber-400 whitespace-nowrap">
                {formatCoordinate(
                  measurePositionPt[0],
                  measurePositionPt[1],
                  coordFormat,
                )}
              </span>
            ))}

          {measureSubMode !== 'position' && measurePts.length > 0 && (
            <button
              type="button"
              onClick={() => setMeasurePts((pts) => pts.slice(0, -1))}
              className="px-2 py-1 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700"
            >
              Undo
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setMeasurePts([]);
              setMeasurePositionPt(null);
            }}
            className="px-2 py-1 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700"
          >
            Clear
          </button>
          <button
            type="button"
            onClick={() => selectTool('pan')}
            className="px-2 py-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
          >
            Done
          </button>
        </div>
      )}

      {/* Active Geofence Drawing Banner */}
      {(toolMode === 'draw_polygon' || toolMode === 'draw_circle') && (
        <div className="absolute top-16 left-3 z-[450] bg-white/95 dark:bg-[#0F172A]/95 border border-slate-200 dark:border-slate-800 rounded-md px-3 py-2 shadow-sm flex flex-wrap items-center gap-2.5 text-xs max-w-[calc(100%-130px)]">
          {toolMode === 'draw_polygon' && (
            <>
              <span className="font-medium text-slate-900 dark:text-slate-100">
                Draw Polygon ({drawPolyPts.length} vertices):
              </span>
              <span className="text-slate-500 dark:text-slate-400">
                Click at least 3 corners on the Thailand map.
              </span>
              <button
                type="button"
                disabled={drawPolyPts.length < 3}
                onClick={finishPolygon}
                className="px-2.5 py-1 rounded bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 font-medium disabled:opacity-40"
              >
                Finish Polygon
              </button>
              <button
                type="button"
                onClick={() => selectTool('pan')}
                className="px-2 py-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
              >
                Cancel
              </button>
            </>
          )}

          {toolMode === 'draw_circle' && (
            <>
              <span className="font-medium text-slate-900 dark:text-slate-100">
                Draw Circle:
              </span>
              <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                {circleCenter
                  ? `Click outer edge (${circleHoverRadiusNm.toFixed(1)} NM radius)`
                  : 'Click center point on the map'}
              </span>
              <button
                type="button"
                onClick={() => selectTool('pan')}
                className="px-2 py-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
              >
                Cancel
              </button>
            </>
          )}
        </div>
      )}

      {/* Bottom-Left Cursor Coordinate & Live Wind Strip */}
      <div className="absolute bottom-3 left-3 z-[450] flex flex-wrap items-center gap-3 bg-white/95 dark:bg-[#0F172A]/95 border border-slate-200 dark:border-slate-800 rounded-md px-3 py-1.5 text-xs shadow-sm">
        <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
          {formatCoordinate(cursorCoords.lat, cursorCoords.lon, coordFormat)}
        </span>
        <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
          |
        </span>
        <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
          Wind {windAltitudeMode}:{' '}
          {cursorWind
            ? `${cursorWind.speedKts.toFixed(1)} kts @ ${String(cursorWind.dirDeg).padStart(3, '0')}°`
            : '--'}
        </span>
        <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
          |
        </span>
        <span className="text-slate-500 dark:text-slate-400">
          {windGrid?.source === 'open-meteo-live'
            ? 'Open-Meteo Live'
            : 'Monsoon Model'}
        </span>
        {windVisible && (
          <>
            <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
              |
            </span>
            <div className="flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
              <span className="inline-block w-2.5 h-1.5 rounded-xs bg-sky-400" />
              <span>&lt;8</span>
              <span className="inline-block w-2.5 h-1.5 rounded-xs bg-emerald-400 ml-1" />
              <span>8–14</span>
              <span className="inline-block w-2.5 h-1.5 rounded-xs bg-amber-400 ml-1" />
              <span>14–20</span>
              <span className="inline-block w-2.5 h-1.5 rounded-xs bg-rose-400 ml-1" />
              <span>20+ kt</span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
