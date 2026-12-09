import { create } from 'zustand';

interface SelectionState {
  selectedAssetId: string | null;
  followAssetId: string | null;
}

const initial = (): SelectionState => ({ selectedAssetId: null, followAssetId: null });

export const useSelection = create<SelectionState>()(initial);
export const resetSelection = () => useSelection.setState(initial(), true);

export const selectAsset = (selectedAssetId: string) => useSelection.setState({ selectedAssetId });
export const toggleFollow = (id: string) =>
  useSelection.setState((s) => ({ followAssetId: s.followAssetId === id ? null : id }));
// Closing the inspector also stops following.
export const clearSelection = () => resetSelection();
