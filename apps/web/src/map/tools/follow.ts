import { useEffect } from 'react';
import { subscribeLiveAssets } from '../../features/tracks/assets.ts';
import { useSelection } from '../../stores/selection.ts';
import type { TrackAsset } from '../../types/tracking.ts';
import { useMap } from '../context.ts';

export function followTarget(assets: TrackAsset[], id: string): [number, number] | null {
  const asset = assets.find((a) => a.id === id);
  return asset ? [asset.lat, asset.lon] : null;
}

// Pans to the followed asset now and on every tick, without re-rendering React.
export function FollowTool() {
  const map = useMap();
  const followAssetId = useSelection((s) => s.followAssetId);
  useEffect(() => {
    if (!followAssetId) return;
    return subscribeLiveAssets((assets) => {
      const target = followTarget(assets, followAssetId);
      if (target) map.panTo(target, { animate: true, duration: 0.4 });
    });
  }, [map, followAssetId]);
  return null;
}
