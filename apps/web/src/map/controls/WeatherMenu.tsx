import { ChevronDown, CloudRain, Waves, Wind } from 'lucide-react';
import type { ReactNode } from 'react';
import { useRadarTileUrl } from '../../features/weather/api.ts';
import { toggleManagedApi, useSources } from '../../features/sources/store.ts';
import { setWindAltitude, toggleWeatherLayer, useLayers } from '../../stores/layers.ts';
import { MENU_BUTTON_ACTIVE, useDropdown } from './useDropdown.ts';

const ROW_CLASS =
  'w-full px-3 py-2 text-left flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors';
const TITLE_CLASS = 'text-xs font-medium text-slate-900 dark:text-slate-100 truncate';
const PILL_CLASS = 'px-2 py-0.5 text-[10px] font-mono font-semibold rounded border shrink-0';
const PILL_ON =
  'bg-sky-600 dark:bg-cyan-500 border-sky-600 dark:border-cyan-500 text-white dark:text-slate-950';
const PILL_OFF = 'border-slate-300 dark:border-slate-700 text-slate-500 dark:text-slate-400';

const OnOff = ({ on }: { on: boolean }) => (
  <span className={`${PILL_CLASS} ${on ? PILL_ON : PILL_OFF}`}>{on ? 'ON' : 'OFF'}</span>
);

function ToggleRow(props: {
  icon: ReactNode;
  title: string;
  detail: string;
  on: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" onClick={props.onClick} className={ROW_CLASS}>
      <div className="flex items-center gap-2 min-w-0">
        {props.icon}
        <div className="min-w-0">
          <div className={TITLE_CLASS}>{props.title}</div>
          <div className="text-[10px] text-slate-500 dark:text-slate-400">{props.detail}</div>
        </div>
      </div>
      <OnOff on={props.on} />
    </button>
  );
}

// Weather & MetOcean dropdown: wind (10m/80m), wave, swell, radar and custom metocean feeds.
export function WeatherMenu() {
  const weather = useLayers((s) => s.weather);
  const managedApis = useSources((s) => s.managedApis);
  const radarAvailable = Boolean(useRadarTileUrl());
  const metoceanApis = managedApis.filter((m) => m.domain === 'metocean');
  const { open, setOpen, ref } = useDropdown();
  const activeCount =
    (weather.wind ? 1 : 0) +
    (weather.wave ? 1 : 0) +
    (weather.swell ? 1 : 0) +
    (weather.radar ? 1 : 0) +
    metoceanApis.filter((m) => m.enabled).length;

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
        title="Toggle Weather & MetOcean Data Layers"
        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
          open
            ? MENU_BUTTON_ACTIVE
            : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-sky-600 dark:hover:text-cyan-400'
        }`}
      >
        <Wind className="w-3.5 h-3.5" />
        <span>Weather</span>
        <span className="font-mono tabular-nums text-[10px] opacity-80">{activeCount}</span>
        <ChevronDown className={`w-3 h-3 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full mt-1.5 w-72 max-h-96 overflow-y-auto ops-scroll bg-white/95 dark:bg-[#0F172A]/95 backdrop-blur-sm border border-slate-200 dark:border-slate-800 rounded-md shadow-lg py-1 z-[500]"
        >
          <div className="px-3 py-1.5 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Weather Data Layers
            </span>
            <span className="text-[10px] text-slate-400 dark:text-slate-500">Toggle On/Off</span>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
            <div className="px-3 py-2 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => toggleWeatherLayer('wind')}
                  className="flex items-center gap-2 text-left min-w-0 flex-1"
                >
                  <Wind className="w-3.5 h-3.5 text-sky-600 dark:text-cyan-400 shrink-0" />
                  <div className="min-w-0">
                    <div className={TITLE_CLASS}>Wind Flow ({weather.windAltitude})</div>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400">
                      Open-Meteo particle streamlines
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => toggleWeatherLayer('wind')}
                  className={`${PILL_CLASS} transition-colors ${weather.wind ? PILL_ON : PILL_OFF}`}
                >
                  {weather.wind ? 'ON' : 'OFF'}
                </button>
              </div>
              <div className="flex items-center gap-1 pl-5">
                {(['10m', '80m'] as const).map((alt) => (
                  <button
                    key={alt}
                    type="button"
                    onClick={() => setWindAltitude(alt)}
                    className={`px-2 py-0.5 text-[10px] font-mono rounded border transition-colors ${
                      weather.wind && weather.windAltitude === alt
                        ? 'bg-sky-100 dark:bg-cyan-950/50 border-sky-500 dark:border-cyan-500 text-sky-700 dark:text-cyan-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {alt === '10m' ? '10m Surface' : '80m Heli'}
                  </button>
                ))}
              </div>
            </div>

            <ToggleRow
              icon={<Waves className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400 shrink-0" />}
              title="Wave 1 · Significant Wave (Hm0)"
              detail="Open-Meteo Marine height & period"
              on={weather.wave}
              onClick={() => toggleWeatherLayer('wave')}
            />
            <ToggleRow
              icon={<Waves className="w-3.5 h-3.5 text-indigo-500 dark:text-indigo-400 shrink-0" />}
              title="Wave 2 · Swell & Sea Temp"
              detail="Swell height, wind wave & SST (°C)"
              on={weather.swell}
              onClick={() => toggleWeatherLayer('swell')}
            />
            <ToggleRow
              icon={<CloudRain className="w-3.5 h-3.5 text-amber-500 shrink-0" />}
              title="Weather Radar Mosaic"
              detail={
                radarAvailable
                  ? 'RainViewer live precipitation tiles'
                  : 'RainViewer precipitation overlay'
              }
              on={weather.radar}
              onClick={() => toggleWeatherLayer('radar')}
            />

            {metoceanApis.length > 0 && (
              <>
                <div className="px-3 py-1 bg-slate-50 dark:bg-[#090E1A] text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Custom MetOcean APIs
                </div>
                {metoceanApis.map((api) => (
                  <button
                    key={api.id}
                    type="button"
                    onClick={() => toggleManagedApi(api.id)}
                    className={ROW_CLASS}
                  >
                    <div className="min-w-0">
                      <div className={TITLE_CLASS}>{api.alias}</div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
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
