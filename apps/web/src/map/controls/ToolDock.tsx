import { Circle, Lock, Minus, MousePointer, Pentagon, Plus, RotateCcw, Ruler } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { MapToolMode } from '../../types/tracking.ts';
import { useMap } from '../context.ts';

const DOCK_CLASS =
  'flex flex-col items-stretch bg-white/95 dark:bg-[#0F172A]/95 border border-slate-200 dark:border-slate-800 rounded-md p-0.5 shadow-sm';
const TOOL_CLASS =
  'inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0';
const TOOL_IDLE = 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800';
const TOOL_ACTIVE = 'bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950';
const ZOOM_CLASS =
  'p-2 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors';

// Right-side dock: map tools and zoom.
export function ToolDock({
  toolMode,
  canEditGeofences,
  onSelectTool,
}: {
  toolMode: MapToolMode;
  canEditGeofences: boolean;
  onSelectTool: (mode: MapToolMode) => void;
}) {
  const { t } = useTranslation('map');
  const map = useMap();
  const drawTitle = (mode: MapToolMode) =>
    canEditGeofences ? t(`tools.title.${mode}`) : t('tools.noDraw');
  const lockedIcon = (icon: ReactNode) =>
    canEditGeofences ? icon : <Lock aria-hidden className="w-3 h-3 opacity-70 shrink-0" />;

  // [mode, title, icon, active class]; label: map.json tools.<mode>.
  const tools: Array<[MapToolMode, string, ReactNode, string]> = [
    [
      'pan',
      t('tools.title.pan'),
      <MousePointer aria-hidden className="w-3.5 h-3.5 shrink-0" />,
      TOOL_ACTIVE,
    ],
    [
      'measure',
      t('tools.title.measure'),
      <Ruler aria-hidden className="w-3.5 h-3.5 shrink-0" />,
      'bg-amber-500 text-slate-950',
    ],
    [
      'draw_polygon',
      drawTitle('draw_polygon'),
      lockedIcon(<Pentagon aria-hidden className="w-3.5 h-3.5 shrink-0" />),
      TOOL_ACTIVE,
    ],
    [
      'draw_circle',
      drawTitle('draw_circle'),
      lockedIcon(<Circle aria-hidden className="w-3.5 h-3.5 shrink-0" />),
      TOOL_ACTIVE,
    ],
  ];

  return (
    <>
      <div role="toolbar" aria-label={t('tools.label')} className={DOCK_CLASS}>
        {tools.map(([mode, title, icon, activeClass]) => (
          <button
            key={mode}
            type="button"
            aria-pressed={toolMode === mode}
            onClick={() => onSelectTool(mode)}
            title={title}
            className={`${TOOL_CLASS} ${toolMode === mode ? activeClass : TOOL_IDLE}`}
          >
            {icon}
            <span>{t(`tools.${mode}`)}</span>
          </button>
        ))}
      </div>

      <div className="flex flex-col bg-white/95 dark:bg-[#0F172A]/95 border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden shadow-sm">
        <button
          type="button"
          onClick={() => map.zoomIn()}
          aria-label={t('tools.zoomIn')}
          title={t('tools.zoomIn')}
          className={`${ZOOM_CLASS} border-b border-slate-200 dark:border-slate-800`}
        >
          <Plus aria-hidden className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => map.zoomOut()}
          aria-label={t('tools.zoomOut')}
          title={t('tools.zoomOut')}
          className={`${ZOOM_CLASS} border-b border-slate-200 dark:border-slate-800`}
        >
          <Minus aria-hidden className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => map.flyTo([9.15, 101.25], 7, { duration: 0.6 })}
          aria-label={t('tools.reset')}
          title={t('tools.reset')}
          className={ZOOM_CLASS}
        >
          <RotateCcw aria-hidden className="w-4 h-4" />
        </button>
      </div>
    </>
  );
}
