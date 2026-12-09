import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { type BaseStation, baseStationsQuery } from './api.ts';

const DOT: Record<BaseStation['status'], string> = {
  green: 'bg-emerald-500',
  yellow: 'bg-amber-400',
  red: 'bg-rose-500',
};

const bangkok = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Bangkok',
  dateStyle: 'medium',
  timeStyle: 'medium',
  hour12: false,
});

// Base Station Health: coloured dot + name per station, summary in the header.
export function BaseStationCard() {
  const { t } = useTranslation('ops');
  const stations = useQuery(baseStationsQuery).data ?? [];
  const count = (s: BaseStation['status']) => stations.filter((x) => x.status === s).length;
  return (
    <section
      aria-label={t('baseStations.title')}
      className="mx-3 mt-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-white/[0.03] p-2.5"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-[11px] font-semibold text-slate-900 dark:text-slate-100">
          {t('baseStations.title')}
        </h3>
        {stations.length > 0 && (
          <span className="text-[10px] text-slate-600 dark:text-slate-400 tabular-nums">
            {t('baseStations.summary', {
              ok: count('green'),
              late: count('yellow'),
              bad: count('red'),
            })}
          </span>
        )}
      </div>
      {stations.length === 0 ? (
        <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-400">
          {t('baseStations.empty')}
        </p>
      ) : (
        <ul className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-1 max-h-32 overflow-y-auto ops-scroll">
          {stations.map((s) => (
            <li
              key={s.id}
              title={t('baseStations.tip', {
                when: bangkok.format(new Date(s.lastUpdate)),
                age: s.ageMins,
              })}
              className="flex items-center gap-1.5 min-w-0 text-[11px] text-slate-800 dark:text-slate-200"
            >
              <span
                role="img"
                aria-label={t(`baseStations.status.${s.status}`)}
                className={`w-2 h-2 rounded-full shrink-0 ${DOT[s.status]}`}
              />
              <span className="truncate">{s.name}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
