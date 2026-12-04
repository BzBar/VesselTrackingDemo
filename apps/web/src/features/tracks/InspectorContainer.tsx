import { AssetInspectorPanel } from '../../components/AssetInspectorPanel.tsx';
import { focusLocation } from '../../stores/map.ts';
import { clearSelection, toggleFollow, useSelection } from '../../stores/selection.ts';
import { useWindGrid } from '../weather/api.ts';
import { useLiveAsset } from './assets.ts';

// Shows live data, so it re-renders on ticks while an asset is selected.
export function InspectorContainer() {
  const { selectedAssetId, followAssetId } = useSelection();
  const asset = useLiveAsset(selectedAssetId);
  const windGrid = useWindGrid();
  if (!asset) return null;
  return (
    <AssetInspectorPanel
      asset={asset}
      windGrid={windGrid}
      followAssetId={followAssetId}
      onToggleFollow={toggleFollow}
      onCenterAsset={(a) => focusLocation(a.lat, a.lon, 10)}
      onClose={clearSelection}
    />
  );
}
