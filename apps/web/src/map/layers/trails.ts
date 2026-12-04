import L from 'leaflet';
import { useEffect } from 'react';
import { subscribeLiveAssets } from '../../features/tracks/assets.ts';
import { useSelection } from '../../stores/selection.ts';
import { useUi } from '../../stores/ui.ts';
import { useMap } from '../context.ts';

// Fading dots of the last trail points, redrawn imperatively on each tick (no React render).
export function TrailsLayer() {
  const map = useMap();
  const selectedAssetId = useSelection((s) => s.selectedAssetId);
  const isDark = useUi((s) => s.isDark);
  useEffect(() => {
    const group = L.layerGroup().addTo(map);
    const unsubscribe = subscribeLiveAssets((assets) => {
      group.clearLayers();
      for (const asset of assets) {
        const selected = asset.id === selectedAssetId;
        const isHeli = asset.domain === 'helicopter';
        const color = isHeli ? (isDark ? '#34D399' : '#059669') : isDark ? '#22D3EE' : '#0284C7';
        const total = asset.trail.length;
        asset.trail.forEach((pt, idx) => {
          const ratio = (idx + 1) / total;
          L.circleMarker(pt, {
            radius: selected ? 2.8 : 2.1,
            stroke: false,
            fillColor: color,
            fillOpacity: selected ? 0.3 + ratio * 0.65 : 0.2 + ratio * 0.55,
            interactive: false,
          }).addTo(group);
        });
      }
    });
    return () => {
      unsubscribe();
      group.remove();
    };
  }, [map, selectedAssetId, isDark]);
  return null;
}
