import { useQuery } from '@tanstack/react-query';
import L from 'leaflet';
import { useEffect, useMemo, useState } from 'react';
import { alertsQuery } from '../../features/alerts/api.ts';
import { sourceInfo, subscribeLiveAssets } from '../../features/tracks/assets.ts';
import { selectAsset, useSelection } from '../../stores/selection.ts';
import { useUi } from '../../stores/ui.ts';
import type { TrackAsset } from '../../types/tracking.ts';
import { formatCoordinate } from '../../utils/spatialMath.ts';
import { useMap } from '../context.ts';
import { popupRows } from '../popup.ts';

function buildAssetSvg(
  asset: TrackAsset,
  isSelected: boolean,
  isAlerting: boolean,
  isDark: boolean,
): string {
  const ring = isAlerting
    ? `<circle cx="18" cy="18" r="16" fill="none" stroke="#EF4444" stroke-width="2" stroke-dasharray="3 2" />`
    : isSelected
      ? `<circle cx="18" cy="18" r="15" fill="none" stroke="${isDark ? '#22D3EE' : '#0284C7'}" stroke-width="2" />`
      : '';
  const stroke = isDark ? '#090E1A' : '#FFFFFF';
  const heading = `rotate(${Math.round(asset.headingDeg)} 18 18)`;

  if (asset.domain === 'helicopter') {
    const fill = isAlerting ? '#EF4444' : isDark ? '#34D399' : '#059669';
    const rotorStroke = isAlerting ? '#FCA5A5' : isDark ? '#A7F3D0' : '#047857';
    return `
      <svg width="36" height="36" viewBox="0 0 36 36" xmlns="http://www.w3.org/2000/svg">
        ${ring}
        <g data-heading-group="1" transform="${heading}">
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
  return `
    <svg width="36" height="36" viewBox="0 0 36 36" xmlns="http://www.w3.org/2000/svg">
      ${ring}
      <g data-heading-group="1" transform="${heading}">
        <path d="M18 6 L24 25 L18 22 L12 25 Z" fill="${vesselFill}" stroke="${stroke}" stroke-width="1.4" stroke-linejoin="round" />
      </g>
    </svg>
  `;
}

// Popup built with textContent: names and destinations come from external feeds.
function buildAssetPopup(asset: TrackAsset): HTMLElement {
  const isHeli = asset.domain === 'helicopter';
  const root = document.createElement('div');
  root.className = 'min-w-[210px] space-y-1.5 text-xs';

  const header = document.createElement('div');
  header.className = 'font-semibold text-sm leading-tight';
  header.textContent = `${asset.callsign} · ${asset.name}`;
  root.appendChild(header);

  const sub = document.createElement('div');
  sub.className = 'text-[11px] opacity-75';
  sub.textContent = [
    isHeli ? 'Helicopter' : 'Vessel',
    asset.assetType,
    asset.fleetGroup,
    asset.stale ? 'STALE' : null,
  ]
    .filter(Boolean)
    .join(' · ');
  root.appendChild(sub);

  const source = sourceInfo(asset.sourceAdapter);

  root.appendChild(
    popupRows([
      ['Speed', `${asset.speedKts.toFixed(1)} kts`],
      ['Heading', `${String(Math.round(asset.headingDeg)).padStart(3, '0')}°T`],
      isHeli ? ['Altitude', `${asset.altitudeFt.toLocaleString()} ft`] : ['MMSI', asset.identifier],
      ['Destination', asset.destination],
      ['Status', asset.navStatus],
      ['Position', formatCoordinate(asset.lat, asset.lon, 'dd')],
      ['Last report', asset.ts ? new Date(asset.ts).toLocaleTimeString() : '—'],
      ['Source', source.attribution ? `${source.label} (${source.attribution})` : source.label],
    ]),
  );
  return root;
}

const assetIcon = (asset: TrackAsset, selected: boolean, alerting: boolean, isDark: boolean) =>
  L.divIcon({
    html: buildAssetSvg(asset, selected, alerting, isDark),
    className: 'bg-transparent border-0',
    iconSize: [36, 36],
    iconAnchor: [18, 18],
  });

const STALE_OPACITY = 0.4; // no report for a while: the position is a guess

interface MarkerEntry {
  marker: L.Marker;
  visualKey: string;
  asset: TrackAsset;
}

// Open alerts ring their track. Reads the cached list only: ServerSync loads it (alerts:view).
export function useAlertingAssetIds(): Set<string> {
  const alerts = useQuery({ ...alertsQuery, enabled: false }).data;
  return useMemo(
    () =>
      new Set(
        (alerts ?? []).flatMap((a) => (a.status === 'open' && a.track_id ? [a.track_id] : [])),
      ),
    [alerts],
  );
}

// Asset markers move imperatively on each update (no React render). Markers are kept across
// updates so the helicopter rotor animation and open popups survive.
export function TracksLayer() {
  const map = useMap();
  const selectedAssetId = useSelection((s) => s.selectedAssetId);
  const alerting = useAlertingAssetIds();
  const isDark = useUi((s) => s.isDark);
  const [group] = useState(() => L.layerGroup());
  const [markers] = useState(() => new Map<string, MarkerEntry>());

  useEffect(() => {
    group.addTo(map);
    return () => {
      group.clearLayers().remove();
      markers.clear();
    };
  }, [map, group, markers]);

  useEffect(
    () =>
      subscribeLiveAssets((assets) => {
        const activeIds = new Set(assets.map((a) => a.id));
        for (const [id, entry] of markers) {
          if (activeIds.has(id)) continue;
          group.removeLayer(entry.marker);
          markers.delete(id);
        }
        for (const asset of assets) {
          const selected = asset.id === selectedAssetId;
          const isAlerting = alerting.has(asset.id);
          const visualKey = `${asset.domain}-${asset.assetType}-${selected ? 1 : 0}-${isAlerting ? 1 : 0}-${isDark ? 1 : 0}`;
          const entry = markers.get(asset.id);
          if (!entry) {
            const marker = L.marker([asset.lat, asset.lon], {
              icon: assetIcon(asset, selected, isAlerting, isDark),
              zIndexOffset: asset.domain === 'helicopter' ? 600 : 400,
              opacity: asset.stale ? STALE_OPACITY : 1,
            }).addTo(group);
            const created: MarkerEntry = { marker, visualKey, asset };
            marker.bindPopup(() => buildAssetPopup(created.asset), {
              maxWidth: 270,
              offset: [0, -10],
            });
            marker.on('click', () => selectAsset(asset.id));
            markers.set(asset.id, created);
            continue;
          }
          entry.asset = asset;
          entry.marker
            .setLatLng([asset.lat, asset.lon])
            .setOpacity(asset.stale ? STALE_OPACITY : 1);
          if (entry.visualKey !== visualKey) {
            entry.marker.setIcon(assetIcon(asset, selected, isAlerting, isDark));
            entry.visualKey = visualKey;
          } else {
            entry.marker
              .getElement()
              ?.querySelector('[data-heading-group]')
              ?.setAttribute('transform', `rotate(${Math.round(asset.headingDeg)} 18 18)`);
          }
          const popup = entry.marker.getPopup();
          if (popup?.isOpen()) popup.setContent(buildAssetPopup(asset));
        }
      }),
    [group, markers, selectedAssetId, alerting, isDark],
  );
  return null;
}
