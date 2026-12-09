import {
  Circle,
  Lock,
  Minus,
  MousePointer,
  Pentagon,
  Plus,
  RotateCcw,
  Ruler,
  Square,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { MapToolMode, MeasureSubMode } from '../../types/tracking.ts';
import { useMap } from '../context.ts';
import { BookmarksMenu } from '../tools/bookmarks.tsx';
import { BasemapMenu, LayerMenu } from './LayerMenu.tsx';
import { RailButton } from './rail.tsx';

const ICON = 'w-4 h-4';
const AMBER = 'bg-amber-500 text-slate-950';
const Divider = () => (
  <div role="separator" className="mx-1.5 my-0.5 h-px bg-slate-200 dark:bg-white/10" />
);

// Right-edge tool rail under the Weather widget, icon-only (the name is the tooltip), in groups:
// inspect, measure, draw geofence, map layer, navigation.
export function ToolDock({
  toolMode,
  canEditGeofences,
  measureSub,
  onMeasure,
  onSelectTool,
}: {
  toolMode: MapToolMode;
  canEditGeofences: boolean;
  measureSub: MeasureSubMode;
  onMeasure: (sub: 'distance' | 'area') => void;
  onSelectTool: (mode: MapToolMode) => void;
}) {
  const { t } = useTranslation('map');
  const map = useMap();
  const drawIcon = (icon: React.ReactNode) =>
    canEditGeofences ? icon : <Lock aria-hidden className={`${ICON} opacity-70`} />;
  const drawLabel = (mode: 'draw_polygon' | 'draw_circle') =>
    canEditGeofences ? t(`tools.title.${mode}`) : t('tools.noDraw');

  return (
    <div
      role="toolbar"
      aria-label={t('tools.label')}
      className="glass rounded-xl p-0.5 flex flex-col items-center"
    >
      <RailButton
        label={t('tools.title.pan')}
        icon={<MousePointer aria-hidden className={ICON} />}
        pressed={toolMode === 'pan'}
        onClick={() => onSelectTool('pan')}
      />
      <Divider />
      <RailButton
        label={t('tools.title.measure_distance')}
        icon={<Ruler aria-hidden className={ICON} />}
        pressed={toolMode === 'measure' && measureSub === 'distance'}
        activeClass={AMBER}
        onClick={() => onMeasure('distance')}
      />
      <RailButton
        label={t('tools.title.measure_area')}
        icon={<Square aria-hidden className={ICON} />}
        pressed={toolMode === 'measure' && measureSub === 'area'}
        activeClass={AMBER}
        onClick={() => onMeasure('area')}
      />
      <Divider />
      <RailButton
        label={drawLabel('draw_polygon')}
        icon={drawIcon(<Pentagon aria-hidden className={ICON} />)}
        pressed={toolMode === 'draw_polygon'}
        onClick={() => onSelectTool('draw_polygon')}
      />
      <RailButton
        label={drawLabel('draw_circle')}
        icon={drawIcon(<Circle aria-hidden className={ICON} />)}
        pressed={toolMode === 'draw_circle'}
        onClick={() => onSelectTool('draw_circle')}
      />
      <Divider />
      <LayerMenu />
      <BasemapMenu />
      <Divider />
      <RailButton
        label={t('tools.zoomIn')}
        icon={<Plus aria-hidden className={ICON} />}
        onClick={() => map.zoomIn()}
      />
      <RailButton
        label={t('tools.zoomOut')}
        icon={<Minus aria-hidden className={ICON} />}
        onClick={() => map.zoomOut()}
      />
      <RailButton
        label={t('tools.reset')}
        icon={<RotateCcw aria-hidden className={ICON} />}
        onClick={() => map.flyTo([9.15, 101.25], 7, { duration: 0.6 })}
      />
      <BookmarksMenu />
    </div>
  );
}
