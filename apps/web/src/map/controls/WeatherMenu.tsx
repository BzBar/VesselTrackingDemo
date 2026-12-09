import { ChevronDown, CloudRain, MapPin, Waves, Wind } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { radarSupportedAt, useRadarTileUrl } from '../../features/weather/api.ts';
import { toggleManagedApi, useSources } from '../../features/sources/store.ts';
import { useForecastPoint } from '../../stores/forecast.ts';
import { useMapStore } from '../../stores/map.ts';
import { toggleForecastPick } from '../../stores/ui.ts';
import { setWindAltitude, toggleWeatherLayer, useLayers } from '../../stores/layers.ts';
import { RAIL_WIDTH_REM } from './rail.tsx';
import { MENU_BUTTON_ACTIVE, useDropdown } from './useDropdown.ts';

const ROW_CLASS =
  'w-full px-3 py-2 text-left flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors';
const TITLE_CLASS = 'text-xs font-medium text-slate-900 dark:text-slate-100 truncate';
const PILL_CLASS = 'px-2 py-0.5 text-[10px] font-mono font-semibold rounded border shrink-0';
const PILL_ON =
  'bg-sky-600 dark:bg-cyan-500 border-sky-600 dark:border-cyan-500 text-white dark:text-slate-950';
const PILL_OFF = 'border-slate-300 dark:border-white/10 text-slate-600 dark:text-slate-400';

// Visual only: the row button carries aria-pressed, so the pill is hidden from screen readers.
const OnOff = ({ on }: { on: boolean }) => {
  const { t } = useTranslation('map');
  return (
    <span aria-hidden className={`${PILL_CLASS} ${on ? PILL_ON : PILL_OFF}`}>
      {on ? t('weather.on') : t('weather.off')}
    </span>
  );
};

function ToggleRow(props: {
  icon: ReactNode;
  title: string;
  detail: string;
  on: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" aria-pressed={props.on} onClick={props.onClick} className={ROW_CLASS}>
      <div className="flex items-center gap-2 min-w-0">
        {props.icon}
        <div className="min-w-0">
          <div className={TITLE_CLASS}>{props.title}</div>
          <div className="text-[10px] text-slate-600 dark:text-slate-400">{props.detail}</div>
        </div>
      </div>
      <OnOff on={props.on} />
    </button>
  );
}

// Weather & MetOcean dropdown: wind (10m/80m), wave, swell, radar and custom metocean feeds.
export function WeatherMenu() {
  const { t } = useTranslation('map');
  const weather = useLayers((s) => s.weather);
  const managedApis = useSources((s) => s.managedApis);
  const pickMode = useForecastPoint((s) => s.pickMode);
  const radarAvailable = Boolean(useRadarTileUrl());
  const radarInRange = useMapStore((s) => radarSupportedAt(s.liveMapView.zoom));
  const metoceanApis = managedApis.filter((m) => m.domain === 'metocean');
  const { open, setOpen, ref } = useDropdown();
  const activeCount =
    (weather.wind ? 1 : 0) +
    (weather.waves ? 1 : 0) +
    (weather.wave ? 1 : 0) +
    (weather.swell ? 1 : 0) +
    (weather.radar ? 1 : 0) +
    metoceanApis.filter((m) => m.enabled).length;

  return (
    <div ref={ref} className="relative flex items-center glass rounded-xl p-0.5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={t('weather.toggle')}
        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
          open
            ? MENU_BUTTON_ACTIVE
            : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-sky-600 dark:hover:text-cyan-400'
        }`}
      >
        <Wind aria-hidden className="w-3.5 h-3.5" />
        <span>{t('weather.button')}</span>
        <span className="font-mono tabular-nums text-[10px]">
          <span className="sr-only">{t('weather.activeCount')} </span>
          {activeCount}
        </span>
        <ChevronDown
          aria-hidden
          className={`w-3 h-3 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <div
          style={{ right: `${RAIL_WIDTH_REM + 0.5}rem` }}
          className="absolute top-full mt-1.5 w-72 max-h-96 overflow-y-auto ops-scroll glass rounded-xl py-1 z-[500]"
        >
          <div className="px-3 py-1.5 border-b border-slate-200/80 dark:border-white/10 flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
              {t('weather.title')}
            </span>
            <span className="text-[10px] text-slate-600 dark:text-slate-400">
              {t('weather.toggleHint')}
            </span>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-white/10/70">
            <div className="px-3 py-2 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  aria-pressed={weather.wind}
                  onClick={() => toggleWeatherLayer('wind')}
                  className="flex items-center justify-between gap-2 text-left min-w-0 flex-1"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Wind
                      aria-hidden
                      className="w-3.5 h-3.5 text-sky-600 dark:text-cyan-400 shrink-0"
                    />
                    <span className="min-w-0">
                      <span className={`block ${TITLE_CLASS}`}>
                        {t('weather.wind', { altitude: weather.windAltitude })}
                      </span>
                      <span className="block text-[10px] text-slate-600 dark:text-slate-400">
                        {t('weather.windDetail')}
                      </span>
                    </span>
                  </span>
                  <OnOff on={weather.wind} />
                </button>
              </div>
              <div
                role="group"
                aria-label={t('weather.altitude')}
                className="flex items-center gap-1 pl-5"
              >
                {(['10m', '80m'] as const).map((alt) => (
                  <button
                    key={alt}
                    type="button"
                    aria-pressed={weather.windAltitude === alt}
                    onClick={() => setWindAltitude(alt)}
                    className={`px-2 py-0.5 text-[10px] font-mono rounded border transition-colors ${
                      weather.wind && weather.windAltitude === alt
                        ? 'bg-sky-100 dark:bg-cyan-950/50 border-sky-500 dark:border-cyan-500 text-sky-700 dark:text-cyan-300'
                        : 'border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {alt === '10m' ? t('weather.surface') : t('weather.heli')}
                  </button>
                ))}
              </div>
            </div>

            <ToggleRow
              icon={
                <Waves
                  aria-hidden
                  className="w-3.5 h-3.5 text-teal-500 dark:text-teal-400 shrink-0"
                />
              }
              title={t('weather.waves')}
              detail={t('weather.wavesDetail')}
              on={weather.waves}
              onClick={() => toggleWeatherLayer('waves')}
            />
            <ToggleRow
              icon={
                <Waves
                  aria-hidden
                  className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400 shrink-0"
                />
              }
              title={t('weather.wave')}
              detail={t('weather.waveDetail')}
              on={weather.wave}
              onClick={() => toggleWeatherLayer('wave')}
            />
            <ToggleRow
              icon={
                <Waves
                  aria-hidden
                  className="w-3.5 h-3.5 text-indigo-500 dark:text-indigo-400 shrink-0"
                />
              }
              title={t('weather.swell')}
              detail={t('weather.swellDetail')}
              on={weather.swell}
              onClick={() => toggleWeatherLayer('swell')}
            />
            <ToggleRow
              icon={
                <MapPin
                  aria-hidden
                  className="w-3.5 h-3.5 text-sky-600 dark:text-cyan-400 shrink-0"
                />
              }
              title={t('weather.pointForecast')}
              detail={t('weather.pointForecastDetail')}
              on={pickMode}
              onClick={toggleForecastPick}
            />
            <ToggleRow
              icon={<CloudRain aria-hidden className="w-3.5 h-3.5 text-amber-500 shrink-0" />}
              title={t('weather.radar')}
              detail={
                !radarInRange
                  ? t('weather.radarZoom')
                  : radarAvailable
                    ? t('weather.radarLive')
                    : t('weather.radarDetail')
              }
              on={weather.radar}
              onClick={() => toggleWeatherLayer('radar')}
            />

            {metoceanApis.length > 0 && (
              <>
                <div className="px-3 py-1 bg-slate-50 dark:bg-dark-canvas text-[10px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                  {t('weather.custom')}
                </div>
                {metoceanApis.map((api) => (
                  <button
                    key={api.id}
                    type="button"
                    aria-pressed={api.enabled}
                    onClick={() => toggleManagedApi(api.id)}
                    className={ROW_CLASS}
                  >
                    <div className="min-w-0">
                      <div className={TITLE_CLASS}>{api.alias}</div>
                      <div className="text-[10px] text-slate-600 dark:text-slate-400 truncate">
                        {api.adapterKind.replace('_', ' ')}
                      </div>
                    </div>
                    <OnOff on={api.enabled} />
                  </button>
                ))}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
