import { useQuery } from '@tanstack/react-query';
import L from 'leaflet';
import { useEffect, useMemo, useState } from 'react';
import { alertsQuery } from '../../features/alerts/api.ts';
import { useTrackFilter } from '../../features/fleets/api.ts';
import { NO_FILTER, type TrackFilter } from '../../features/tracks/activity.ts';
import { sourceInfo, subscribeLiveAssets } from '../../features/tracks/assets.ts';
import i18n, { formatDateTime, formatNumber, REPORT_TIME } from '../../i18n/index.ts';
import { useVesselTypeLookup, type VesselTypeLookup } from '../../features/vesselTypes/api.ts';
import { selectAsset, useSelection } from '../../stores/selection.ts';
import { useUi } from '../../stores/ui.ts';
import type { TrackAsset } from '../../types/tracking.ts';
import { formatCoordinate } from '../../utils/spatialMath.ts';
import { useMap } from '../context.ts';
import { popupRows } from '../popup.ts';
import { CanvasLayer } from './canvasLayer.ts';
import { createRotorLoop } from './rotorLoop.ts';
import { buildHitGrid, drawRotors, drawTracks, hitTest } from './trackCanvas.ts';

// Popup built with textContent: names and destinations come from external feeds.
function buildAssetPopup(asset: TrackAsset, types: VesselTypeLookup): HTMLElement {
  const t = i18n.getFixedT(null, 'map');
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
    isHeli ? t('inspector.helicopter') : t('inspector.vessel'),
    asset.assetType,
    asset.fleetGroup,
    asset.stale ? t('inspector.stale') : null,
  ]
    .filter(Boolean)
    .join(' · ');
  root.appendChild(sub);

  const source = sourceInfo(asset.sourceAdapter);
  const type = asset.vesselType ? types[asset.vesselType] : undefined;

  root.appendChild(
    popupRows([
      ...(type ? [[t('popup.vesselType'), type.name] as [string, string]] : []),
      [t('popup.speed'), `${asset.speedKts.toFixed(1)} kts`],
      [t('popup.heading'), `${String(Math.round(asset.headingDeg)).padStart(3, '0')}°T`],
      isHeli
        ? [t('popup.altitude'), `${formatNumber(asset.altitudeFt)} ft`]
        : ['MMSI', asset.identifier],
      [t('inspector.destination'), asset.destination],
      [t('inspector.status'), asset.navStatus],
      [t('popup.position'), formatCoordinate(asset.lat, asset.lon, 'dd')],
      [t('inspector.lastReport'), asset.ts ? formatDateTime(asset.ts, REPORT_TIME) : '—'],
      [
        t('popup.source'),
        source.attribution ? `${source.label} (${source.attribution})` : source.label,
      ],
    ]),
  );
  return root;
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

// Tracks are drawn on one canvas (T-305): store updates, selection and theme changes only request
// a redraw, coalesced to one per animation frame. Hover and click hit-test the last drawn frame.
export function TracksLayer() {
  const map = useMap();
  const selectedAssetId = useSelection((s) => s.selectedAssetId);
  const alerting = useAlertingAssetIds();
  const isDark = useUi((s) => s.isDark);
  const types = useVesselTypeLookup();
  const filter = useTrackFilter();
  const [view] = useState(() => ({
    types: [] as VesselTypeLookup,
    assets: [] as TrackAsset[],
    selected: null as string | null,
    alerting: new Set<string>(),
    isDark: false,
    filter: NO_FILTER as TrackFilter,
    grid: buildHitGrid([]),
  }));
  const [{ layer, rotors, loop }] = useState(() => {
    const rotorLayer = new CanvasLayer('rotors', 625, (ctx, m, size, dpr) => {
      // No helicopters on screen: the loop sleeps until the next draw finds one.
      loop.setActive(drawRotors(ctx, m, size, dpr, view, loop.angle()) > 0);
    });
    const loop = createRotorLoop(rotorLayer.redraw);
    const trackLayer = new CanvasLayer('tracks', 620, (ctx, m, size, dpr) => {
      view.grid = drawTracks(ctx, m, size, dpr, view);
      rotorLayer.draw(); // same frame; only the spin ticks redraw it alone
    });
    return { layer: trackLayer, rotors: rotorLayer, loop };
  });

  useEffect(() => {
    layer.addTo(map);
    rotors.addTo(map);
    const container = map.getContainer();
    const popup = L.popup({ maxWidth: 270, offset: [0, -10] });
    let popupId: string | null = null;
    const hit = (e: MouseEvent) => {
      const p = map.mouseEventToContainerPoint(e);
      return hitTest(view.grid, p.x, p.y);
    };
    const onMove = (e: MouseEvent) => container.classList.toggle('track-hover', hit(e) !== null);
    // Capture phase: the track is drawn on top, so geofences, markers and map tools below it
    // must not get this click (as with the old DOM markers).
    const onClick = (e: MouseEvent) => {
      if ((map.dragging as unknown as { moved(): boolean }).moved()) return;
      const id = hit(e);
      const asset = id && view.assets.find((a) => a.id === id);
      if (!asset) return;
      e.stopImmediatePropagation();
      selectAsset(asset.id);
      popupId = asset.id;
      popup
        .setLatLng([asset.lat, asset.lon])
        .setContent(buildAssetPopup(asset, view.types))
        .openOn(map);
    };
    container.addEventListener('mousemove', onMove);
    container.addEventListener('click', onClick, true);
    const unsubscribe = subscribeLiveAssets((assets) => {
      view.assets = assets;
      layer.redraw();
      const open = popup.isOpen() && assets.find((a) => a.id === popupId);
      if (open) popup.setLatLng([open.lat, open.lon]).setContent(buildAssetPopup(open, view.types));
    });
    const ageing = setInterval(() => layer.redraw(), 30_000); // ghost/gone follow the clock
    return () => {
      clearInterval(ageing);
      unsubscribe();
      container.removeEventListener('mousemove', onMove);
      container.removeEventListener('click', onClick, true);
      container.classList.remove('track-hover');
      popup.remove();
      loop.dispose();
      rotors.remove();
      layer.remove();
    };
  }, [map, layer, rotors, loop, view]);

  useEffect(() => {
    Object.assign(view, { selected: selectedAssetId, alerting, isDark, types, filter });
    layer.redraw();
  }, [layer, view, selectedAssetId, alerting, isDark, types, filter]);
  return null;
}
