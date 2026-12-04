import { Check, ChevronDown, Layers } from 'lucide-react';
import { BasemapPicker } from '../../features/gis/BasemapsSection.tsx';
import { toggleGisLayer, useLayers } from '../../stores/layers.ts';
import { toggleSeamarks, useMapStore } from '../../stores/map.ts';
import { MENU_BUTTON_ACTIVE, useDropdown } from './useDropdown.ts';

const ROW_ON = 'bg-sky-50/70 dark:bg-cyan-950/30 text-slate-900 dark:text-slate-100';
const ROW_OFF = 'text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/80';
const ROW_CLASS =
  'w-full px-3 py-2 text-left flex items-center justify-between gap-2 transition-colors';

function Checkbox({ checked }: { checked: boolean }) {
  return (
    <span
      className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
        checked
          ? 'bg-sky-600 dark:bg-cyan-500 border-sky-600 dark:border-cyan-500 text-white dark:text-slate-950'
          : 'border-slate-300 dark:border-slate-700'
      }`}
    >
      {checked && <Check className="w-3 h-3" />}
    </span>
  );
}

// GIS & chart layers dropdown: seamarks plus imported shapefile / ArcGIS layers.
export function LayerMenu() {
  const showSeamarks = useMapStore((s) => s.showSeamarks);
  const gisLayers = useLayers((s) => s.gisLayers);
  const { open, setOpen, ref } = useDropdown();

  return (
    <div
      ref={ref}
      className="relative flex items-center bg-white/95 dark:bg-[#0F172A]/95 border border-slate-200 dark:border-slate-800 rounded-md p-0.5 shadow-sm"
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
        title="Toggle GIS & Chart Layers"
        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
          open
            ? MENU_BUTTON_ACTIVE
            : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-sky-600 dark:hover:text-cyan-400'
        }`}
      >
        <Layers className="w-3.5 h-3.5" />
        <span>Layer</span>
        <ChevronDown className={`w-3 h-3 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute left-0 top-full mt-1.5 w-68 max-h-80 overflow-y-auto ops-scroll bg-white/95 dark:bg-[#0F172A]/95 backdrop-blur-sm border border-slate-200 dark:border-slate-800 rounded-md shadow-lg py-1 z-[500]"
        >
          {/* Every user picks a basemap here; the GIS tab (gis:manage) manages the list. */}
          <div className="px-3 py-2 border-b border-slate-200/80 dark:border-slate-800">
            <BasemapPicker />
          </div>
          <div className="px-3 py-1.5 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              GIS Map Layers
            </span>
            <span className="text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
              {(showSeamarks ? 1 : 0) + gisLayers.filter((l) => l.visible).length}/
              {1 + gisLayers.length}
            </span>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={showSeamarks}
              onClick={toggleSeamarks}
              className={`${ROW_CLASS} ${showSeamarks ? ROW_ON : ROW_OFF}`}
            >
              <div className="min-w-0">
                <div className="text-xs font-medium truncate">OpenSeaMap Seamarks</div>
                <div className="text-[10px] text-slate-500 dark:text-slate-400">
                  Nautical buoys, beacons &amp; fairways
                </div>
              </div>
              <Checkbox checked={showSeamarks} />
            </button>

            {gisLayers.map((layer) => (
              <button
                key={layer.id}
                type="button"
                role="menuitemcheckbox"
                aria-checked={layer.visible}
                onClick={() => toggleGisLayer(layer.id)}
                className={`${ROW_CLASS} ${layer.visible ? ROW_ON : ROW_OFF}`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-2.5 h-2.5 rounded-xs shrink-0"
                    style={{ backgroundColor: layer.color }}
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-medium truncate">{layer.name}</div>
                    <div className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400 truncate">
                      {layer.crsLabel} ·{' '}
                      {layer.kind === 'shapefile'
                        ? `${layer.featureCount} features`
                        : 'ArcGIS Service'}
                    </div>
                  </div>
                </div>
                <Checkbox checked={layer.visible} />
              </button>
            ))}
          </div>

          {gisLayers.length === 0 && (
            <div className="px-3 py-2 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400">
              Import .shp or ArcGIS layers in GIS &amp; Basemaps to toggle them here.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
