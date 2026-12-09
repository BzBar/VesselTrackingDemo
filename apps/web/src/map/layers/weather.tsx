import L from 'leaflet';
import { useEffect, useMemo } from 'react';
import { WindParticleCanvas } from '../../components/WindParticleCanvas.tsx';
import {
  useActiveMetoceanStations,
  useActiveRadarTileUrls,
  radarSupportedAt,
  useRadarTileUrl,
  useWaveGrid,
  useWindGrid,
} from '../../features/weather/api.ts';
import { waveColor, waveGridAsFlow, WAVE_FLOW_PER_M } from '../../features/weather/forecast.ts';
import i18n from '../../i18n/index.ts';
import { useLayers } from '../../stores/layers.ts';
import { useMapStore } from '../../stores/map.ts';
import { useUi } from '../../stores/ui.ts';
import type { MetOceanStation } from '../../types/tracking.ts';
import { formatCoordinate } from '../../utils/spatialMath.ts';
import { useMap } from '../context.ts';
import { popupRows } from '../popup.ts';

// Popup built with textContent: station names and aliases come from feeds.
function metoceanPopup(station: MetOceanStation): HTMLElement {
  const t = i18n.getFixedT(null, 'map');
  const root = document.createElement('div');
  root.className = 'min-w-[200px] space-y-1.5 text-xs';

  const header = document.createElement('div');
  header.className = 'font-semibold text-sm leading-tight';
  header.textContent = station.name;
  root.appendChild(header);

  const sub = document.createElement('div');
  sub.className = 'text-[11px] opacity-75';
  sub.textContent = `${station.kind === 'radar_station' ? t('popup.radarStation') : t('popup.buoy')} · ${station.sourceAlias}`;
  root.appendChild(sub);

  const rows: Array<[string, string]> = [];
  if (station.waveHeightM !== undefined) {
    rows.push([t('popup.waveHeight'), `${station.waveHeightM.toFixed(2)} m`]);
  }
  if (station.wavePeriodS !== undefined) {
    rows.push([t('popup.wavePeriod'), `${station.wavePeriodS.toFixed(1)} s`]);
  }
  if (station.seaTempC !== undefined) {
    rows.push([t('popup.seaTemp'), `${station.seaTempC.toFixed(1)} °C`]);
  }
  if (station.radarDbz !== undefined) {
    rows.push([t('popup.reflectivity'), `${station.radarDbz} dBZ`]);
  }
  rows.push([t('popup.position'), formatCoordinate(station.lat, station.lon, 'dd')]);
  root.appendChild(popupRows(rows));
  return root;
}

const HALO = 'shadow-[0_0_0_1px_#fff]';
const BUOY_LABEL_ZOOM = 8; // same zoom as the vessel labels

export const buoyLabel = (st: Pick<MetOceanStation, 'name' | 'waveHeightM'>) =>
  `${st.name} : ${st.waveHeightM === undefined ? '–' : `${st.waveHeightM.toFixed(1)} m`}`;

// A float with a lattice tower and a top mark: flat orange, dark outline, thin white halo.
const BUOY_SVG =
  '<svg width="16" height="24" viewBox="0 0 16 24" style="filter:drop-shadow(0 0 1px #fff) drop-shadow(0 0 1px #fff)" aria-hidden="true">' +
  '<g stroke="#7c2d12" stroke-width="1" stroke-linejoin="round" fill="none">' +
  '<path d="M5.5 16 8 5 10.5 16M6.2 12.5h3.6M5.8 14.3h4.4M6.7 10.2h2.6M7.4 7.8h1.2"/>' +
  '<path d="M8 5V3.5"/><path d="M8 0.8 10.2 3.8H5.8Z" fill="#ef4444"/>' +
  '<path d="M2.5 16h11l1.5 3.5c-1 2-3 3-7 3s-6-1-7-3Z" fill="#f97316"/>' +
  '<path d="M2 19.2h12" stroke="#fff"/></g></svg>';

function stationIcon(st: MetOceanStation): string {
  if (st.kind === 'radar_station') {
    return `<div class="w-4 h-4 rounded-full border-2 border-amber-400 bg-amber-500/25 flex items-center justify-center ${HALO}"><div class="w-1.5 h-1.5 rounded-full bg-amber-300"></div></div>`;
  }
  if (st.kind === 'metocean') {
    return `<div class="w-3.5 h-3.5 rounded-full border-2 border-indigo-400 bg-indigo-500/30 ${HALO}"></div>`;
  }
  const label = document.createElement('span'); // textContent: names come from feeds
  label.className = 'buoy-label';
  label.textContent = buoyLabel(st);
  return `${BUOY_SVG}${label.outerHTML}`;
}

export function RadarLayer() {
  const map = useMap();
  const radarTileUrls = useActiveRadarTileUrls(useRadarTileUrl());
  const supported = useMapStore((s) => radarSupportedAt(s.liveMapView.zoom));
  useEffect(() => {
    if (!supported) return; // hidden, not upscaled
    const group = L.layerGroup().addTo(map);
    for (const url of radarTileUrls) {
      L.tileLayer(url, { opacity: 0.65, zIndex: 350, crossOrigin: 'anonymous' }).addTo(group);
    }
    return () => {
      group.remove();
    };
  }, [map, radarTileUrls, supported]);
  return null;
}

export function MetoceanLayer() {
  const map = useMap();
  const stations = useActiveMetoceanStations();
  useEffect(() => {
    const box = map.getContainer();
    const labels = () => box.classList.toggle('buoy-labels', map.getZoom() >= BUOY_LABEL_ZOOM);
    labels();
    map.on('zoomend', labels);
    const group = L.layerGroup().addTo(map);
    for (const st of stations) {
      const buoy = st.kind === 'buoy';
      const icon = L.divIcon({
        html: stationIcon(st),
        className: buoy ? 'buoy-icon' : '',
        iconSize: buoy ? [16, 24] : [16, 16],
        iconAnchor: buoy ? [8, 20] : [8, 8],
      });
      L.marker([st.lat, st.lon], { icon, zIndexOffset: 350, title: st.name }) // accessible name
        .bindPopup(() => metoceanPopup(st), { maxWidth: 260, offset: [0, buoy ? -16 : -8] })
        .addTo(group);
    }
    return () => {
      map.off('zoomend', labels);
      box.classList.remove('buoy-labels');
      group.remove();
    };
  }, [map, stations]);
  return null;
}

export function WindLayer() {
  const map = useMap();
  const windGrid = useWindGrid();
  const { wind, windAltitude } = useLayers((s) => s.weather);
  const isDark = useUi((s) => s.isDark);
  return (
    <WindParticleCanvas
      map={map}
      windGrid={windGrid}
      visible={wind}
      altitudeMode={windAltitude}
      isDark={isDark}
    />
  );
}

const waveFlowColor = (flow: number, isDark: boolean) => waveColor(flow / WAVE_FLOW_PER_M, isDark);

// Wave particles: the wind particle canvas over the marine grid, coloured by wave height.
export function WaveLayer() {
  const map = useMap();
  const visible = useLayers((s) => s.weather.waves);
  const grid = useWaveGrid(visible);
  const flow = useMemo(() => (grid ? waveGridAsFlow(grid) : null), [grid]);
  const isDark = useUi((s) => s.isDark);
  return (
    <WindParticleCanvas
      map={map}
      windGrid={flow}
      visible={visible}
      altitudeMode="10m"
      isDark={isDark}
      colorFor={waveFlowColor}
    />
  );
}
