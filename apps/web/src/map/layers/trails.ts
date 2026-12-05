import { useEffect } from 'react';
import { subscribeLiveAssets } from '../../features/tracks/assets.ts';
import { useSelection } from '../../stores/selection.ts';
import { useUi } from '../../stores/ui.ts';
import type { TrackAsset } from '../../types/tracking.ts';
import { useMap } from '../context.ts';
import { CanvasLayer } from './canvasLayer.ts';

const OFFSCREEN = 256; // px

// Trail of each track as one canvas path; redrawn at most once per animation frame.
export function TrailsLayer() {
  const map = useMap();
  const selectedAssetId = useSelection((s) => s.selectedAssetId);
  const isDark = useUi((s) => s.isDark);
  useEffect(() => {
    let assets: TrackAsset[] = [];
    const layer = new CanvasLayer('trails', 410, (ctx, m, size) => {
      ctx.lineJoin = ctx.lineCap = 'round';
      for (const asset of assets) {
        if (asset.trail.length < 2) continue;
        const head = m.latLngToContainerPoint([asset.lat, asset.lon]);
        // Trails are short: skip tracks far off-screen.
        if (Math.max(-head.x, -head.y, head.x - size.x, head.y - size.y) > OFFSCREEN) continue;
        const selected = asset.id === selectedAssetId;
        const isHeli = asset.domain === 'helicopter';
        ctx.beginPath();
        for (const pt of asset.trail) {
          const p = m.latLngToContainerPoint(pt);
          ctx.lineTo(p.x, p.y);
        }
        ctx.strokeStyle = isHeli
          ? isDark
            ? '#34D399'
            : '#059669'
          : isDark
            ? '#22D3EE'
            : '#0284C7';
        ctx.globalAlpha = selected ? 0.85 : 0.45;
        ctx.lineWidth = selected ? 2.8 : 1.6;
        ctx.stroke();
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
  }, [map, selectedAssetId, isDark]);
  return null;
}
