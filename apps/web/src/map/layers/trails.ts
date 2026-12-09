import { useEffect } from 'react';
import { useTrackFilter } from '../../features/fleets/api.ts';
import { presence } from '../../features/tracks/activity.ts';
import { subscribeLiveAssets } from '../../features/tracks/assets.ts';
import { loadTrails } from '../../features/tracks/trailSeed.ts';
import { useVesselTypeLookup } from '../../features/vesselTypes/api.ts';
import { useSelection } from '../../stores/selection.ts';
import { useUi } from '../../stores/ui.ts';
import type { TrackAsset } from '../../types/tracking.ts';
import { useMap } from '../context.ts';
import { CanvasLayer } from './canvasLayer.ts';
import { showDetail, trackStyle } from './trackCanvas.ts';

const OFFSCREEN = 256; // px
const SEED_DELAY_MS = 800;

// A dot per 10 s behind each vessel (5 minutes), in its type colour: fainter with age, a bit bigger
// for the selected one. Same zoom rule, filter and ghosts as the labels (trackCanvas).
export function TrailsLayer() {
  const map = useMap();
  const selectedAssetId = useSelection((s) => s.selectedAssetId);
  const isDark = useUi((s) => s.isDark);
  const types = useVesselTypeLookup();
  const filter = useTrackFilter();
  useEffect(() => {
    let assets: TrackAsset[] = [];
    const layer = new CanvasLayer('trails', 410, (ctx, m, size) => {
      const zoom = m.getZoom();
      const now = Date.now();
      for (const asset of assets) {
        const selected = asset.id === selectedAssetId;
        if (!asset.trail.length || !showDetail(zoom, selected)) continue;
        const shown = presence(asset, filter, now);
        if (!shown) continue;
        const head = m.latLngToContainerPoint([asset.lat, asset.lon]);
        // Trails are short: skip tracks far off-screen.
        if (Math.max(-head.x, -head.y, head.x - size.x, head.y - size.y) > OFFSCREEN) continue;
        ctx.fillStyle = trackStyle(asset, selected, false, isDark, types).fill;
        const n = asset.trail.length;
        asset.trail.forEach((pt, i) => {
          const age = (n - 1 - i) / Math.max(n - 1, 1); // 0 newest .. 1 oldest
          const p = m.latLngToContainerPoint(pt);
          ctx.globalAlpha = (selected ? 1 : 0.8) * (1 - 0.6 * age) * (shown === 'ghost' ? 0.5 : 1);
          ctx.beginPath();
          ctx.arc(p.x, p.y, selected ? 2.6 : 2, 0, Math.PI * 2);
          ctx.fill();
        });
      }
      ctx.globalAlpha = 1;
    }).addTo(map);
    const unsubscribe = subscribeLiveAssets((next) => {
      assets = next;
      layer.redraw();
    });
    return () => {
      unsubscribe();
      layer.remove();
    };
  }, [map, selectedAssetId, isDark, types, filter]);

  // Seed the dots of the vessels in view, once each, so they show at once instead of after 5 min.
  useEffect(() => {
    const asked = new Set<string>();
    let assets: TrackAsset[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const seed = () => {
      timer = undefined;
      const selected = useSelection.getState().selectedAssetId;
      const bounds = map.getBounds().pad(0.1);
      const zoom = map.getZoom();
      const ids = assets
        .filter(
          (a) =>
            !asked.has(a.id) &&
            showDetail(zoom, a.id === selected) &&
            bounds.contains([a.lat, a.lon]),
        )
        .map((a) => a.id);
      ids.forEach((id) => asked.add(id));
      if (ids.length)
        void loadTrails(ids).then((ok) => ok || ids.forEach((id) => asked.delete(id)));
    };
    const schedule = () => {
      timer ??= setTimeout(seed, SEED_DELAY_MS);
    };
    const unsubscribe = subscribeLiveAssets((next) => {
      assets = next;
      const live = new Set(next.map((a) => a.id));
      for (const id of asked) if (!live.has(id)) asked.delete(id); // a returning track is seeded again
      schedule();
    });
    const unselect = useSelection.subscribe(schedule);
    map.on('moveend', schedule);
    return () => {
      clearTimeout(timer);
      unsubscribe();
      unselect();
      map.off('moveend', schedule);
    };
  }, [map]);
  return null;
}
