import L from 'leaflet';
import { useEffect } from 'react';
import { WindParticleCanvas } from '../../components/WindParticleCanvas.tsx';
import {
  useActiveMetoceanStations,
  useActiveRadarTileUrls,
  useRadarTileUrl,
  useWindGrid,
} from '../../features/weather/api.ts';
import i18n from '../../i18n/index.ts';
import { useLayers } from '../../stores/layers.ts';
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

function stationIcon(st: MetOceanStation): string {
  if (st.kind === 'radar_station') {
    return `<div class="w-4 h-4 rounded-full border-2 border-amber-400 bg-amber-500/25 flex items-center justify-center"><div class="w-1.5 h-1.5 rounded-full bg-amber-300"></div></div>`;
  }
  return st.kind === 'metocean'
    ? `<div class="w-3.5 h-3.5 rounded-full border-2 border-indigo-400 bg-indigo-500/30"></div>`
    : `<div class="w-3.5 h-3.5 rounded-full border-2 border-cyan-400 bg-cyan-500/30"></div>`;
}

export function RadarLayer() {
  const map = useMap();
  const radarTileUrls = useActiveRadarTileUrls(useRadarTileUrl());
  useEffect(() => {
    const group = L.layerGroup().addTo(map);
    for (const url of radarTileUrls) {
      L.tileLayer(url, { opacity: 0.65, zIndex: 350, crossOrigin: 'anonymous' }).addTo(group);
    }
    return () => {
      group.remove();
    };
  }, [map, radarTileUrls]);
  return null;
}

export function MetoceanLayer() {
  const map = useMap();
  const stations = useActiveMetoceanStations();
  useEffect(() => {
    const group = L.layerGroup().addTo(map);
    for (const st of stations) {
      const icon = L.divIcon({
        html: stationIcon(st),
        className: '',
        iconSize: [16, 16],
        iconAnchor: [8, 8],
      });
      L.marker([st.lat, st.lon], { icon, zIndexOffset: 350, title: st.name }) // accessible name
        .bindPopup(() => metoceanPopup(st), { maxWidth: 260, offset: [0, -8] })
        .addTo(group);
    }
    return () => {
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
