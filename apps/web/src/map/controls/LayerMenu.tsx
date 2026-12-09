import { Check, Layers, Map as MapIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { BasemapPicker } from '../../features/gis/BasemapsSection.tsx';
import { useGeofences } from '../../features/geofences/store.ts';
import {
  hideAllGeofences,
  isGeofenceDrawn,
  setGeofenceMaster,
  showAllGeofences,
  toggleGeofence,
  useGeofenceVisibility,
} from '../../stores/geofenceVisibility.ts';
import { toggleGisLayer, useLayers } from '../../stores/layers.ts';
import { toggleSeamarks, useMapStore } from '../../stores/map.ts';
import { RailPopover } from './rail.tsx';

const ROW_ON = 'bg-sky-50/70 dark:bg-cyan-950/30 text-slate-900 dark:text-slate-100';
const ROW_OFF = 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/80';
const ROW_CLASS =
  'w-full px-3 py-2 text-left flex items-center justify-between gap-2 transition-colors';

function Checkbox({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
        checked
          ? 'bg-sky-600 dark:bg-cyan-500 border-sky-600 dark:border-cyan-500 text-white dark:text-slate-950'
          : 'border-slate-300 dark:border-white/10'
      }`}
    >
      {checked && <Check className="w-3 h-3" />}
    </span>
  );
}

// Every user picks a basemap here; the GIS tab (gis:manage) manages the list.
export function BasemapMenu() {
  const { t } = useTranslation('map');
  return (
    <RailPopover
      label={t('layers.basemap')}
      icon={<MapIcon aria-hidden className="w-4 h-4" />}
      widthClass="w-68"
    >
      {() => (
        <div className="px-3 py-2">
          <BasemapPicker />
        </div>
      )}
    </RailPopover>
  );
}

// Map-only switch per geofence (alerts are unaffected): master, one checkbox each, show/hide all.
function GeofenceSection() {
  const { t } = useTranslation('map');
  const geofences = useGeofences((s) => s.geofences);
  const visibility = useGeofenceVisibility();
  const LINK =
    'text-[11px] font-medium text-sky-700 dark:text-cyan-400 hover:underline focus-visible:outline-2 focus-visible:outline-sky-500 rounded';
  return (
    <div className="border-t border-slate-200/80 dark:border-white/10">
      <div className="px-3 py-1.5 flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
          {t('layers.geofences')}
        </span>
        <span className="flex items-center gap-2">
          <button type="button" className={LINK} onClick={showAllGeofences}>
            {t('layers.showAll')}
          </button>
          <button
            type="button"
            className={LINK}
            onClick={() => hideAllGeofences(geofences.map((g) => g.id))}
          >
            {t('layers.hideAll')}
          </button>
        </span>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={visibility.master}
        onClick={() => setGeofenceMaster(!visibility.master)}
        className={`${ROW_CLASS} ${visibility.master ? ROW_ON : ROW_OFF}`}
      >
        <div className="min-w-0">
          <div className="text-xs font-medium">{t('layers.geofencesSwitch')}</div>
          <div className="text-[10px] text-slate-600 dark:text-slate-400">
            {t('layers.geofencesHint')}
          </div>
        </div>
        <Checkbox checked={visibility.master} />
      </button>
      {geofences.map((gf) => {
        const drawn = isGeofenceDrawn(visibility, gf.id);
        return (
          <button
            key={gf.id}
            type="button"
            role="checkbox"
            aria-checked={drawn}
            onClick={() => toggleGeofence(gf.id)}
            className={`${ROW_CLASS} ${drawn ? ROW_ON : ROW_OFF} ${visibility.master ? '' : 'opacity-60'}`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <span
                aria-hidden
                className="w-2.5 h-2.5 rounded-xs shrink-0"
                style={{ backgroundColor: gf.color }}
              />
              <span className="text-xs font-medium truncate">{gf.name}</span>
            </div>
            <Checkbox checked={drawn} />
          </button>
        );
      })}
      {geofences.length === 0 && (
        <div className="px-3 py-2 text-[11px] text-slate-600 dark:text-slate-400">
          {t('layers.geofencesNone')}
        </div>
      )}
    </div>
  );
}

// GIS & chart layers: seamarks plus imported shapefile / ArcGIS layers.
export function LayerMenu() {
  const { t } = useTranslation('map');
  const showSeamarks = useMapStore((s) => s.showSeamarks);
  const gisLayers = useLayers((s) => s.gisLayers);

  return (
    <RailPopover
      label={t('layers.button')}
      icon={<Layers aria-hidden className="w-4 h-4" />}
      widthClass="w-68"
    >
      {() => (
        <>
          <div className="px-3 py-1.5 border-b border-slate-200/80 dark:border-white/10 flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
              {t('layers.title')}
            </span>
            <span className="text-[10px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
              {(showSeamarks ? 1 : 0) + gisLayers.filter((l) => l.visible).length}/
              {1 + gisLayers.length}
            </span>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-white/10/70">
            <button
              type="button"
              aria-pressed={showSeamarks}
              onClick={toggleSeamarks}
              className={`${ROW_CLASS} ${showSeamarks ? ROW_ON : ROW_OFF}`}
            >
              <div className="min-w-0">
                <div className="text-xs font-medium truncate">{t('layers.seamarks')}</div>
                <div className="text-[10px] text-slate-600 dark:text-slate-400">
                  {t('layers.seamarksDetail')}
                </div>
              </div>
              <Checkbox checked={showSeamarks} />
            </button>

            {gisLayers.map((layer) => (
              <button
                key={layer.id}
                type="button"
                aria-pressed={layer.visible}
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
                    <div className="text-[10px] font-mono tabular-nums text-slate-600 dark:text-slate-400 truncate">
                      {layer.crsLabel} ·{' '}
                      {layer.kind === 'shapefile'
                        ? t('layers.features', { count: layer.featureCount })
                        : t('layers.arcgis')}
                    </div>
                  </div>
                </div>
                <Checkbox checked={layer.visible} />
              </button>
            ))}
          </div>

          {gisLayers.length === 0 && (
            <div className="px-3 py-2 border-t border-slate-100 dark:border-white/10 text-[11px] text-slate-600 dark:text-slate-400">
              {t('layers.empty')}
            </div>
          )}

          <GeofenceSection />
        </>
      )}
    </RailPopover>
  );
}
