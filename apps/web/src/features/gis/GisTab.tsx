import { setBasemap, toggleSeamarks, toggleThailandLock, useMapStore } from '../../stores/map.ts';
import { useShallow } from 'zustand/react/shallow';
import type { BasemapId } from '../../types/tracking.ts';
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
  const { basemapId, showSeamarks, thailandLocked } = useMapStore(
    useShallow((s) => ({
      basemapId: s.basemapId,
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
        <select
          value={basemapId}
          onChange={(e) => setBasemap(e.target.value as BasemapId)}
          className="w-full px-3 py-2 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100"
        >
          <option value="auto_theme">Free Default · Auto (Carto Dark / Voyager)</option>
          <option value="carto_dark">CartoDB Dark Matter (Free)</option>
          <option value="carto_voyager">CartoDB Voyager Chart (Free)</option>
          <option value="osm_standard">OpenStreetMap Standard (Free)</option>
          <option value="esri_ocean">Esri World Ocean Base (ArcGIS Tile)</option>
        </select>

        <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
          <input type="checkbox" checked={showSeamarks} onChange={toggleSeamarks} />
          <span>Overlay OpenSeaMap Nautical Seamarks</span>
        </label>

        <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
          <input type="checkbox" checked={thailandLocked} onChange={toggleThailandLock} />
          <span>Lock map navigation to Thailand EEZ bounds</span>
        </label>
      </div>
      <BookmarksSection canShare={canShareBookmarks} />
      <LayerImport />
      <OverlayList canPromote={canPromote} />
    </div>
  );
}
