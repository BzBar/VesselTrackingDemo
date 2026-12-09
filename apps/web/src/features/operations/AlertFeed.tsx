import { useQuery } from '@tanstack/react-query';
import { Check, CheckCheck, ChevronDown, ChevronRight, Crosshair } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { readableError } from '../../api/client.ts';
import { formatTime } from '../../i18n/index.ts';
import { focusLocation } from '../../stores/map.ts';
import { selectAsset } from '../../stores/selection.ts';
import { useTracks } from '../../stores/tracks.ts';
import { alertsQuery, useAlertAction, type Alert } from '../alerts/api.ts';
import { SeverityTag } from '../alerts/SeverityTag.tsx';

// Label: ops.json alertStatus.<status>.
const STATUS: Record<Alert['status'], string> = {
  open: 'bg-rose-100 text-rose-800 dark:bg-rose-500/15 dark:text-rose-300',
  acknowledged: 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300',
  resolved: 'bg-slate-200 text-slate-700 dark:bg-slate-700/60 dark:text-slate-300',
};
const LINK =
  'inline-flex items-center gap-1 text-[11px] text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white disabled:opacity-50';

// Server geofence alerts (GET /alerts, live alert.* events), newest first, collapsible.
// Acknowledge / resolve only with alerts:handle; the API checks it again.
export function AlertFeed({ canHandleAlerts }: { canHandleAlerts: boolean }) {
  const { t } = useTranslation('ops');
  const alerts = useQuery(alertsQuery).data ?? [];
  const roster = useTracks((s) => s.roster);
  const action = useAlertAction();
  const [alertsExpanded, setAlertsExpanded] = useState(true);
  const openCount = alerts.filter((a) => a.status === 'open').length;
  const trackName = (id: string | null) =>
    roster.find((a) => a.id === id)?.name ?? id ?? t('unknownTrack');

  return (
    <div
      className={`border-t border-slate-200 dark:border-white/10 flex flex-col bg-slate-50 dark:bg-dark-inset shrink-0 ${
        alertsExpanded ? 'h-56' : 'h-auto'
      }`}
    >
      <div className="px-3.5 py-2.5 border-b border-slate-200 dark:border-white/10 flex items-center gap-2">
        <button
          type="button"
          onClick={() => setAlertsExpanded((v) => !v)}
          aria-expanded={alertsExpanded}
          className="flex items-center gap-1.5 text-left text-xs font-semibold text-slate-900 dark:text-slate-100 font-[var(--font-display)] hover:text-sky-600 dark:hover:text-cyan-400 transition-colors"
        >
          {alertsExpanded ? (
            <ChevronDown className="w-3.5 h-3.5 shrink-0 text-slate-500" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 shrink-0 text-slate-500" />
          )}
          <span>{t('alertFeed', { count: openCount })}</span>
        </button>
        {openCount > 0 && (
          <span
            aria-hidden
            className="ml-auto min-w-5 px-1.5 rounded-full bg-rose-600 text-white text-[10px] font-semibold text-center tabular-nums"
          >
            {openCount}
          </span>
        )}
        {/* Screen readers hear new open alerts; the canvas map shows them only visually. */}
        <span role="status" className="sr-only">
          {t('openAlerts', { count: openCount })}
        </span>
      </div>
      {action.isError && (
        <div role="alert" className="px-3.5 py-1.5 text-[11px] text-rose-600 dark:text-rose-400">
          {readableError(action.error)}
        </div>
      )}
      {alertsExpanded && (
        <ul className="flex-1 overflow-y-auto ops-scroll divide-y divide-slate-200/70 dark:divide-white/10/70">
          {alerts.length === 0 ? (
            <li className="p-4 text-center text-xs text-slate-600 dark:text-slate-400">
              {t('noAlerts')}
            </li>
          ) : (
            alerts.map((alert) => {
              const badge = STATUS[alert.status];
              const busy = action.isPending && action.variables?.id === alert.id;
              return (
                <li
                  key={alert.id}
                  className={`px-3.5 py-2.5 text-xs ${alert.status === 'open' ? '' : 'opacity-75'}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                      <SeverityTag severity={alert.severity} />
                      <span className={`px-2 py-px rounded-full text-[10px] font-medium ${badge}`}>
                        {t(`alertStatus.${alert.status}`)}
                      </span>
                    </span>
                    <span className="font-mono text-[10px] tabular-nums text-slate-600 dark:text-slate-400">
                      {formatTime(alert.opened_at, {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </span>
                  </div>
                  <div className="mt-1 font-medium text-slate-900 dark:text-slate-100 truncate">
                    {trackName(alert.track_id)} · {alert.geofence_name ?? t('deletedZone')}
                  </div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400">
                    {alert.reason}
                  </div>
                  <div className="mt-1.5 flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        if (alert.track_id) selectAsset(alert.track_id);
                        focusLocation(alert.lat, alert.lon, 10);
                      }}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-600 dark:text-cyan-400 hover:underline"
                    >
                      <Crosshair aria-hidden className="w-3 h-3" />
                      {t('focusTarget')}
                    </button>
                    {canHandleAlerts && alert.status === 'open' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => action.mutate({ id: alert.id, action: 'ack' })}
                        className={LINK}
                      >
                        <Check aria-hidden className="w-3 h-3" />
                        {t('acknowledge')}
                      </button>
                    )}
                    {canHandleAlerts && alert.status !== 'resolved' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => action.mutate({ id: alert.id, action: 'resolve' })}
                        className={LINK}
                      >
                        <CheckCheck aria-hidden className="w-3 h-3" />
                        {t('resolve')}
                      </button>
                    )}
                  </div>
                </li>
              );
            })
          )}
        </ul>
      )}
    </div>
  );
}
