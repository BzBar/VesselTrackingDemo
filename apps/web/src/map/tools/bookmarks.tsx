import { Bookmark, Check, ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMapStore } from '../../stores/map.ts';
import type { ExtentBookmark } from '../../types/tracking.ts';
import { useMap } from '../context.ts';
import { MENU_BUTTON_ACTIVE, useDropdown } from '../controls/useDropdown.ts';

export const extentSummary = (b: ExtentBookmark) =>
  `${b.center[0].toFixed(2)}°, ${b.center[1].toFixed(2)}° · Z${b.zoom}`;

// Predefined extents dropdown: flies the map to a saved centre and zoom.
export function BookmarksMenu() {
  const { t } = useTranslation('map');
  const map = useMap();
  const extentBookmarks = useMapStore((s) => s.extentBookmarks);
  const { open, setOpen, ref } = useDropdown();
  const [activeId, setActiveId] = useState<string | null>('gulf_offshore');

  return (
    <div
      ref={ref}
      className="relative flex items-center bg-white/95 dark:bg-[#0F172A]/95 border border-slate-200 dark:border-slate-800 rounded-md p-0.5 shadow-sm"
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={t('extents.title')}
        title={t('extents.title')}
        className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
          open
            ? MENU_BUTTON_ACTIVE
            : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-sky-600 dark:hover:text-cyan-400'
        }`}
      >
        <Bookmark aria-hidden className="w-3.5 h-3.5" />
        <ChevronDown
          aria-hidden
          className={`w-3 h-3 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <div className="absolute left-0 top-full mt-1.5 w-64 max-h-72 overflow-y-auto ops-scroll bg-white/95 dark:bg-[#0F172A]/95 backdrop-blur-sm border border-slate-200 dark:border-slate-800 rounded-md shadow-lg py-1 z-[500]">
          <div className="px-3 py-1.5 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
              {t('extents.heading')}
            </span>
            <span className="text-[10px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
              {extentBookmarks.length}
            </span>
          </div>
          {extentBookmarks.length === 0 ? (
            <div className="px-3 py-3 text-xs text-slate-600 dark:text-slate-400">
              {t('extents.empty')}
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {extentBookmarks.map((preset) => {
                const isActive = activeId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-current={isActive || undefined}
                    onClick={() => {
                      setActiveId(preset.id);
                      setOpen(false);
                      map.flyTo(preset.center, preset.zoom, { duration: 0.6 });
                    }}
                    className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 transition-colors ${
                      isActive
                        ? 'bg-sky-50 dark:bg-cyan-950/40 text-sky-700 dark:text-cyan-300'
                        : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/80'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium truncate">{preset.label}</div>
                      <div className="text-[10px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
                        {extentSummary(preset)}
                      </div>
                    </div>
                    {isActive && (
                      <Check
                        aria-hidden
                        className="w-3.5 h-3.5 shrink-0 text-sky-600 dark:text-cyan-400"
                      />
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
