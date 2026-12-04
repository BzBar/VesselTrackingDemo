import {
  Circle,
  Lock,
  Minus,
  MousePointer,
  Pause,
  Pentagon,
  Play,
  Plus,
  RotateCcw,
  Ruler,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { cycleSimSpeed, toggleSimRunning, useTracks } from '../../stores/tracks.ts';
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

// Right-side dock: map tools, simulation playback and zoom.
export function ToolDock({
  toolMode,
  canEditGeofences,
  onSelectTool,
}: {
  toolMode: MapToolMode;
  canEditGeofences: boolean;
  onSelectTool: (mode: MapToolMode) => void;
}) {
  const map = useMap();
  const { simRunning, simSpeed } = useTracks(
    useShallow((s) => ({ simRunning: s.simRunning, simSpeed: s.simSpeed })),
  );
  const drawTitle = (shape: string) =>
    canEditGeofences ? `Draw ${shape} Geofence` : 'Your role cannot draw geofences';
  const lockedIcon = (icon: ReactNode) =>
    canEditGeofences ? icon : <Lock className="w-3 h-3 opacity-70 shrink-0" />;

  const tools: Array<[MapToolMode, string, string, ReactNode, string]> = [
    [
      'pan',
      'Inspect',
      'Inspect & Pan',
      <MousePointer className="w-3.5 h-3.5 shrink-0" />,
      TOOL_ACTIVE,
    ],
    [
      'measure',
      'Measure',
      'Measure Distance (NM), Area & Position',
      <Ruler className="w-3.5 h-3.5 shrink-0" />,
      'bg-amber-500 text-slate-950',
    ],
    [
      'draw_polygon',
      'Polygon',
      drawTitle('Polygon'),
      lockedIcon(<Pentagon className="w-3.5 h-3.5 shrink-0" />),
      TOOL_ACTIVE,
    ],
    [
      'draw_circle',
      'Circle',
      drawTitle('Circle'),
      lockedIcon(<Circle className="w-3.5 h-3.5 shrink-0" />),
      TOOL_ACTIVE,
    ],
  ];

  return (
    <>
      <div className={DOCK_CLASS}>
        {tools.map(([mode, label, title, icon, activeClass]) => (
          <button
            key={mode}
            type="button"
            onClick={() => onSelectTool(mode)}
            title={title}
            className={`${TOOL_CLASS} ${toolMode === mode ? activeClass : TOOL_IDLE}`}
          >
            {icon}
            <span>{label}</span>
          </button>
        ))}
      </div>

      <div className={DOCK_CLASS}>
        <button
          type="button"
          onClick={toggleSimRunning}
          title={simRunning ? 'Pause Simulation' : 'Resume Simulation'}
          className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
        >
          {simRunning ? (
            <Pause className="w-3.5 h-3.5 text-amber-500 shrink-0" />
          ) : (
            <Play className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
          )}
          <span>{simRunning ? 'Pause' : 'Resume'}</span>
        </button>
        <button
          type="button"
          onClick={cycleSimSpeed}
          title="Cycle simulation speed"
          className="px-2.5 py-1 text-xs font-mono tabular-nums font-medium rounded text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 text-center"
        >
          {simSpeed}x
        </button>
      </div>

      <div className="flex flex-col bg-white/95 dark:bg-[#0F172A]/95 border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden shadow-sm">
        <button
          type="button"
          onClick={() => map.zoomIn()}
          aria-label="Zoom in"
          className={`${ZOOM_CLASS} border-b border-slate-200 dark:border-slate-800`}
        >
          <Plus className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => map.zoomOut()}
          aria-label="Zoom out"
          className={`${ZOOM_CLASS} border-b border-slate-200 dark:border-slate-800`}
        >
          <Minus className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => map.flyTo([9.15, 101.25], 7, { duration: 0.6 })}
          aria-label="Reset Gulf of Thailand view"
          title="Reset to Gulf of Thailand"
          className={ZOOM_CLASS}
        >
          <RotateCcw className="w-4 h-4" />
        </button>
      </div>
    </>
  );
}
