import L from 'leaflet';
import { ArrowUp, Clock, X } from 'lucide-react';
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useForecast } from '../../features/weather/api.ts';
import {
  bangkokHour,
  colorFor,
  formatDay,
  formatDayLong,
  groupByDay,
  isNight,
  sampleEvery3h,
  sparkPath,
  weatherKind,
  type ForecastHour,
} from '../../features/weather/forecast.ts';
import { readableError } from '../../api/client.ts';
import { closeForecast, movePoint, useForecastPoint } from '../../stores/forecast.ts';
import { useUi } from '../../stores/ui.ts';
import { formatCoordinate } from '../../utils/spatialMath.ts';
import { useMap } from '../context.ts';
import {
  clampRect,
  loadRect,
  moveRect,
  resizeRect,
  saveRect,
  type Edge,
  type Rect,
} from './panelRect.ts';
import { WeatherIcon } from './WeatherIcon.tsx';

// Resize grips on the edges and corners; the edge strips stop short of the corners.
const GRIPS: Array<[Edge, string]> = [
  ['n', 'top-0 inset-x-3 h-1.5 cursor-ns-resize'],
  ['s', 'bottom-0 inset-x-3 h-1.5 cursor-ns-resize'],
  ['w', 'left-0 inset-y-3 w-1.5 cursor-ew-resize'],
  ['e', 'right-0 inset-y-3 w-1.5 cursor-ew-resize'],
  ['nw', 'top-0 left-0 size-3 cursor-nwse-resize'],
  ['se', 'bottom-0 right-0 size-3 cursor-nwse-resize'],
  ['ne', 'top-0 right-0 size-3 cursor-nesw-resize'],
  ['sw', 'bottom-0 left-0 size-3 cursor-nesw-resize'],
];

const NIGHT = 'linear-gradient(rgba(99, 102, 241, 0.16), rgba(99, 102, 241, 0.16))';
const NOW = 'border-l border-dashed border-rose-500';

const LABEL =
  'sticky left-0 z-10 bg-white dark:bg-slate-900 px-2 text-left font-medium whitespace-nowrap text-slate-500 dark:text-slate-400';

const night = (h: ForecastHour) => (isNight(h) ? { backgroundImage: NIGHT } : undefined);
const cell = (i: number, index: number) => `px-0.5 ${i === index ? NOW : ''}`;

const Dash = ({ label }: { label: string }) => <span aria-label={label}>–</span>;

const Arrow = ({ deg }: { deg: number | null }) =>
  deg === null ? null : (
    <ArrowUp
      aria-label={`${deg}°`}
      role="img"
      className="w-4 h-4 mx-auto text-slate-500 dark:text-slate-300"
      style={{ transform: `rotate(${(deg + 180) % 360}deg)` }}
    />
  );

function Row({
  hours,
  label,
  unit,
  icon,
  children,
}: {
  hours: ForecastHour[];
  label: string;
  unit?: string;
  icon?: ReactNode;
  children: (h: ForecastHour, i: number) => ReactNode;
}) {
  return (
    <tr>
      <th scope="row" className={`${LABEL} text-[11px]`}>
        <span className="inline-flex items-center gap-1.5">
          {label}
          {unit && <span className="font-normal text-[10px] opacity-70">{unit}</span>}
          {icon}
        </span>
      </th>
      {hours.map((h, i) => (
        <Fragment key={h.t}>{children(h, i)}</Fragment>
      ))}
    </tr>
  );
}

const num = (v: number | null, digits: number) => (v === null ? null : v.toFixed(digits));

// Point forecast: a floating glass card, bottom centre by default (the slot the tool popups share;
// never shown together). Drag it by the header, resize it from any edge, double-click the header to
// reset; place and size are kept in localStorage and stay inside the map. Shown only while the Weather widget's toggle is on; every map click moves the point. 5 days
// hourly in Asia/Bangkok, one colour-scaled row per field; scrolls sideways, one hour per snap.
export function ForecastBar() {
  const { t } = useTranslation('map');
  const map = useMap();
  const { point, pickMode } = useForecastPoint();
  const toolMode = useUi((s) => s.toolMode);
  const query = useForecast(point);
  const hours = useMemo(
    () => (query.data ? sampleEvery3h(query.data.hours) : undefined),
    [query.data],
  );
  const barRef = useRef<HTMLElement | null>(null);
  const [rect, setRect] = useState<Rect | null>(loadRect);
  // The 3-hour column holding now: the dashed "now" line and the scroll target.
  const index = useMemo(() => {
    const now = Date.now() / 1000;
    return Math.max(0, hours?.findIndex((h) => h.t + 3 * 3600 > now) ?? 0);
  }, [hours]);

  useEffect(() => {
    if (!pickMode || toolMode !== 'pan') return;
    const onClick = (e: L.LeafletMouseEvent) => movePoint({ lat: e.latlng.lat, lon: e.latlng.lng });
    map.on('click', onClick);
    return () => {
      map.off('click', onClick);
    };
  }, [map, pickMode, toolMode]);

  useEffect(() => {
    if (!point) return;
    const marker = L.circleMarker([point.lat, point.lon], {
      radius: 6,
      weight: 2,
      color: '#0ea5e9',
      fillOpacity: 0.3,
      interactive: false,
    }).addTo(map);
    return () => {
      marker.remove();
    };
  }, [map, point]);

  useEffect(() => {
    barRef.current
      ?.querySelector('[data-current="true"]')
      ?.scrollIntoView?.({ inline: 'start', block: 'nearest' });
  }, [index, hours]);

  // A smaller window or a collapsing drawer must not strand the panel outside the map.
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const box = map.getContainer();
    const ro = new ResizeObserver(() => {
      if (box.clientWidth > 0)
        setRect((r) => r && clampRect(r, { w: box.clientWidth, h: box.clientHeight }));
    });
    ro.observe(box);
    return () => ro.disconnect();
  }, [map]);

  if (!pickMode) return null;

  // Pointer drag on the header (move) or a grip (resize): the first move turns the CSS default
  // into explicit px; the result is saved when the pointer is released.
  const begin = (e: PointerEvent, edge: Edge | 'move') => {
    const bar = barRef.current;
    if (!bar || e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    const box = map.getContainer();
    const origin = box.getBoundingClientRect();
    const b = bar.getBoundingClientRect();
    const start = { x: b.left - origin.left, y: b.top - origin.top, w: b.width, h: b.height };
    const view = { w: box.clientWidth, h: box.clientHeight };
    let last: Rect | null = null;
    const onMove = (m: globalThis.PointerEvent) => {
      const dx = m.clientX - e.clientX;
      const dy = m.clientY - e.clientY;
      last =
        edge === 'move' ? moveRect(start, dx, dy, view) : resizeRect(start, edge, dx, dy, view);
      setRect(last);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (last) saveRect(last);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };
  const reset = () => {
    setRect(null);
    saveRect(null);
  };
  const days = hours ? groupByDay(hours) : [];
  const current = hours?.[index];

  return (
    <section
      ref={barRef}
      aria-label={t('forecast.title')}
      onKeyDown={(e) => {
        if (e.key === 'Escape') closeForecast();
      }}
      style={
        rect
          ? { left: rect.x, top: rect.y, width: rect.w, height: rect.h }
          : { width: 'min(960px, calc(100% - 12rem))' }
      }
      className={`absolute z-[470] flex flex-col max-h-full glass rounded-2xl overflow-hidden text-xs text-slate-900 dark:text-slate-100 ${rect ? '' : 'bottom-14 inset-x-0 mx-auto'}`}
    >
      {GRIPS.map(([edge, place]) => (
        <div
          key={edge}
          aria-hidden
          data-grip={edge}
          onPointerDown={(e) => begin(e, edge)}
          className={`absolute z-20 touch-none ${place}`}
        />
      ))}
      <header
        title={t('forecast.dragHint')}
        onPointerDown={(e) => begin(e, 'move')}
        onDoubleClick={(e) => {
          if (!(e.target as HTMLElement).closest('button')) reset();
        }}
        className="shrink-0 flex items-center justify-between gap-3 px-4 py-2 border-b border-slate-200/80 dark:border-white/10 cursor-grab active:cursor-grabbing select-none touch-none"
      >
        <div className="min-w-0">
          <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
            {t('forecast.title')}
          </h2>
          <p className="font-mono tabular-nums truncate">
            {point ? formatCoordinate(point.lat, point.lon, 'dd') : t('forecast.pick')}
          </p>
        </div>
        <p className="hidden sm:block ml-auto text-[10px] text-right text-slate-500 dark:text-slate-400">
          <span
            aria-live="polite"
            className="block font-mono tabular-nums text-[11px] text-slate-900 dark:text-slate-100"
          >
            {current && `${formatDay(current.t)} ${bangkokHour(current.t)}:00`}
          </span>
          {t('forecast.zone')}
          {query.data && ` · ${t('forecast.source', { source: query.data.source })}`}
        </p>
        <button
          type="button"
          onClick={closeForecast}
          aria-label={t('forecast.close')}
          className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 focus-visible:outline-2 focus-visible:outline-sky-500"
        >
          <X aria-hidden className="w-4 h-4" />
        </button>
      </header>

      {point && query.isPending && (
        <p role="status" className="px-3 py-4 text-slate-600 dark:text-slate-400">
          {t('forecast.loading')}
        </p>
      )}
      {query.isError && (
        <p role="alert" className="px-3 py-4 text-rose-700 dark:text-rose-300">
          {t('forecast.error')} <span className="opacity-70">{readableError(query.error)}</span>
        </p>
      )}

      {hours && (
        <div
          tabIndex={0}
          role="group"
          aria-label={t('forecast.table')}
          className="min-h-0 flex-1 overflow-auto snap-x snap-proximity scroll-pl-32 ops-scroll focus-visible:outline-2 focus-visible:outline-sky-500"
        >
          <table className="border-separate border-spacing-0 text-center tabular-nums">
            <thead>
              <tr>
                <th className={LABEL} scope="col">
                  <span className="sr-only">{t('forecast.field')}</span>
                </th>
                {days.map((d) => (
                  <th
                    key={d.key}
                    colSpan={d.hours.length}
                    scope="colgroup"
                    className="px-2 py-1 text-left font-semibold border-l border-slate-200 dark:border-white/10 whitespace-nowrap"
                  >
                    {formatDayLong(d.start)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <Row
                hours={hours}
                label={t('forecast.rows.hours')}
                icon={<Clock aria-hidden className="w-3 h-3" />}
              >
                {(h, i) => (
                  <th
                    scope="col"
                    data-current={i === index}
                    className={`${cell(i, index)} snap-start min-w-12 py-1 text-sm font-normal text-slate-600 dark:text-slate-300`}
                    style={night(h)}
                  >
                    {bangkokHour(h.t)}
                  </th>
                )}
              </Row>
              <Row hours={hours} label={t('forecast.rows.weather')}>
                {(h, i) => {
                  const kind = weatherKind(h.weatherCode);
                  return (
                    <td className={cell(i, index)} style={night(h)}>
                      {kind ? (
                        <WeatherIcon
                          kind={kind}
                          night={isNight(h)}
                          label={t(`forecast.weather.${kind}`)}
                        />
                      ) : (
                        <Dash label={t('forecast.none')} />
                      )}
                    </td>
                  );
                }}
              </Row>
              <Row hours={hours} label={t('forecast.rows.temp')} unit="°C">
                {(h, i) => (
                  <td className={`${cell(i, index)} py-1 text-sm font-medium`} style={night(h)}>
                    {num(h.tempC, 0) ?? <Dash label={t('forecast.none')} />}
                    {num(h.tempC, 0) !== null && '°'}
                  </td>
                )}
              </Row>
              <Row hours={hours} label={t('forecast.rows.feels')} unit="°C">
                {(h, i) => {
                  const spark = sparkPath(
                    hours.map((x) => x.feelsC),
                    i,
                  );
                  return (
                    <td
                      className={`${cell(i, index)} relative py-1 text-slate-500 dark:text-slate-400`}
                      style={night(h)}
                    >
                      {spark && (
                        <svg
                          aria-hidden
                          viewBox="0 0 2 1"
                          preserveAspectRatio="none"
                          className="absolute inset-0 w-full h-full"
                        >
                          <path d={spark} fill="rgba(217, 70, 239, 0.14)" />
                        </svg>
                      )}
                      <span className="relative">
                        {num(h.feelsC, 0) !== null ? (
                          `${num(h.feelsC, 0)}°`
                        ) : (
                          <Dash label={t('forecast.none')} />
                        )}
                      </span>
                    </td>
                  );
                }}
              </Row>
              <Row hours={hours} label={t('forecast.rows.rain')} unit="mm">
                {(h, i) => (
                  <td
                    className={`${cell(i, index)} h-5 text-[11px] text-sky-600 dark:text-sky-300`}
                    style={night(h)}
                  >
                    {h.precipMm !== null && h.precipMm > 0 && h.precipMm.toFixed(1)}
                  </td>
                )}
              </Row>
              <Row hours={hours} label={t('forecast.rows.wind')} unit="kt">
                {(h, i) => (
                  <td
                    className={`${cell(i, index)} py-1 text-sm font-medium text-slate-900`}
                    style={{ backgroundColor: colorFor('wind', h.windKts, 0.8) ?? undefined }}
                  >
                    {num(h.windKts, 0) ?? <Dash label={t('forecast.none')} />}
                  </td>
                )}
              </Row>
              <Row hours={hours} label={t('forecast.rows.gust')} unit="kt">
                {(h, i) => (
                  <td
                    className={`${cell(i, index)} text-[11px] text-slate-900`}
                    style={{ backgroundColor: colorFor('wind', h.gustKts, 0.8) ?? undefined }}
                  >
                    {num(h.gustKts, 0) ?? <Dash label={t('forecast.none')} />}
                  </td>
                )}
              </Row>
              <Row hours={hours} label={t('forecast.rows.windDir')}>
                {(h, i) => (
                  <td className={`${cell(i, index)} py-1`} style={night(h)}>
                    <Arrow deg={h.windDirDeg} />
                  </td>
                )}
              </Row>
              <Row hours={hours} label={t('forecast.rows.waveHeight')} unit="m">
                {(h, i) => (
                  <td
                    className={`${cell(i, index)} py-1 text-sm`}
                    style={{
                      backgroundColor: colorFor('wave', h.waveHeightM) ?? undefined,
                      backgroundImage: isNight(h) ? NIGHT : undefined,
                    }}
                  >
                    {num(h.waveHeightM, 1) ?? <Dash label={t('forecast.none')} />}
                  </td>
                )}
              </Row>
              <Row hours={hours} label={t('forecast.rows.wavePeriod')} unit="s">
                {(h, i) => (
                  <td className={`${cell(i, index)} py-1`} style={night(h)}>
                    {num(h.wavePeriodS, 0) ?? <Dash label={t('forecast.none')} />}
                  </td>
                )}
              </Row>
              <Row hours={hours} label={t('forecast.rows.waveDir')}>
                {(h, i) => (
                  <td className={`${cell(i, index)} py-1`} style={night(h)}>
                    {h.waveDirDeg === null ? (
                      <Dash label={t('forecast.none')} />
                    ) : (
                      <Arrow deg={h.waveDirDeg} />
                    )}
                  </td>
                )}
              </Row>
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
