import { Bookmark, Check } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMapStore } from '../../stores/map.ts';
import type { ExtentBookmark } from '../../types/tracking.ts';
import { useMap } from '../context.ts';
import { RailPopover } from '../controls/rail.tsx';

export const extentSummary = (b: ExtentBookmark) =>
  `${b.center[0].toFixed(2)}°, ${b.center[1].toFixed(2)}° · Z${b.zoom}`;

// Predefined extents dropdown: flies the map to a saved centre and zoom.
export function BookmarksMenu() {
  const { t } = useTranslation('map');
  const map = useMap();
  const extentBookmarks = useMapStore((s) => s.extentBookmarks);
  const [activeId, setActiveId] = useState<string | null>('gulf_offshore');

  return (
    <RailPopover
      label={t('extents.title')}
      icon={<Bookmark aria-hidden className="w-4 h-4" />}
      widthClass="w-64"
    >
      {(close) => (
        <>
          <div className="px-3 py-1.5 border-b border-slate-200/80 dark:border-white/10 flex items-center justify-between">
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
            <div className="divide-y divide-slate-100 dark:divide-white/10/70">
              {extentBookmarks.map((preset) => {
                const isActive = activeId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-current={isActive || undefined}
                    onClick={() => {
                      setActiveId(preset.id);
                      close();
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
        </>
      )}
    </RailPopover>
  );
}
