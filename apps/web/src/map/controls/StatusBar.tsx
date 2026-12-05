import type L from 'leaflet';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useWindGrid } from '../../features/weather/api.ts';
import { useLayers } from '../../stores/layers.ts';
import type { CoordFormat } from '../../types/tracking.ts';
import { formatCoordinate, sampleWindAt } from '../../utils/spatialMath.ts';
import { useMap } from '../context.ts';

const SEP = (
  <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
    |
  </span>
);

// Bottom-left strip: cursor position and wind under the cursor. Owns the mousemove state,
// so moving the mouse re-renders only this strip.
export function StatusBar({ coordFormat }: { coordFormat: CoordFormat }) {
  const { t } = useTranslation('map');
  const map = useMap();
  const windGrid = useWindGrid();
  const { wind, windAltitude } = useLayers((s) => s.weather);
  const [cursor, setCursor] = useState({ lat: 9.15, lon: 101.25 });

  useEffect(() => {
    const onMove = (e: L.LeafletMouseEvent) => setCursor({ lat: e.latlng.lat, lon: e.latlng.lng });
    map.on('mousemove', onMove);
    return () => {
      map.off('mousemove', onMove);
    };
  }, [map]);

  const cursorWind = sampleWindAt(windGrid, cursor.lat, cursor.lon, windAltitude);

  return (
    <div className="absolute bottom-3 left-3 z-[450] flex flex-wrap items-center gap-3 bg-white/95 dark:bg-[#0F172A]/95 border border-slate-200 dark:border-slate-800 rounded-md px-3 py-1.5 text-xs shadow-sm">
      <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
        {formatCoordinate(cursor.lat, cursor.lon, coordFormat)}
      </span>
      {SEP}
      <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
        {t('status.wind', {
          altitude: windAltitude,
          value: cursorWind
            ? `${cursorWind.speedKts.toFixed(1)} kts @ ${String(cursorWind.dirDeg).padStart(3, '0')}°`
            : '--',
        })}
      </span>
      {SEP}
      <span className="text-slate-600 dark:text-slate-400">
        {windGrid?.source === 'open-meteo-live' ? t('status.live') : t('status.model')}
      </span>
      {wind && (
        <>
          {SEP}
          <div
            aria-label={t('status.legend')}
            role="img"
            className="flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300"
          >
            <span className="inline-block w-2.5 h-1.5 rounded-xs bg-sky-400" />
            <span>&lt;8</span>
            <span className="inline-block w-2.5 h-1.5 rounded-xs bg-emerald-400 ml-1" />
            <span>8–14</span>
            <span className="inline-block w-2.5 h-1.5 rounded-xs bg-amber-400 ml-1" />
            <span>14–20</span>
            <span className="inline-block w-2.5 h-1.5 rounded-xs bg-rose-400 ml-1" />
            <span>{t('status.legendTop')}</span>
          </div>
        </>
      )}
    </div>
  );
}
