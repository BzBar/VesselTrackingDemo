import { toggleSeamarks, toggleThailandLock, useMapStore } from '../../stores/map.ts';
import { useShallow } from 'zustand/react/shallow';
import { BasemapAdmin, BasemapPicker } from './BasemapsSection.tsx';
import { BookmarksSection } from './BookmarksSection.tsx';
import { LayerImport } from './LayerImport.tsx';
import { OverlayList } from './OverlayList.tsx';

// GIS & Basemaps. Only the bookmark section reads the live map view (follow mode pans per tick).
export function GisTab({
  canShareBookmarks,
  canPromote,
}: {
  canShareBookmarks: boolean;
  canPromote: boolean;
}) {
  const { showSeamarks, thailandLocked } = useMapStore(
    useShallow((s) => ({
      showSeamarks: s.showSeamarks,
      thailandLocked: s.thailandLocked,
    })),
  );

  return (
    <div className="flex-1 overflow-y-auto ops-scroll divide-y divide-slate-200 dark:divide-slate-800">
      <div className="p-4 space-y-3">
        <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 font-[var(--font-display)]">
          Basemap &amp; Thailand Boundary
        </h3>
        <BasemapPicker />

        <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
          <input type="checkbox" checked={showSeamarks} onChange={toggleSeamarks} />
          <span>Overlay OpenSeaMap Nautical Seamarks</span>
        </label>

        <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
          <input type="checkbox" checked={thailandLocked} onChange={toggleThailandLock} />
          <span>Lock map navigation to Thailand EEZ bounds</span>
        </label>
      </div>
      <div className="p-4 space-y-3">
        <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 font-[var(--font-display)]">
          Basemaps (all users)
        </h3>
        <BasemapAdmin />
      </div>
      <BookmarksSection canShare={canShareBookmarks} />
      <LayerImport />
      <OverlayList canPromote={canPromote} />
    </div>
  );
}
