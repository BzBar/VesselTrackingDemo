import { Check, ChevronDown, ChevronRight, Crosshair } from 'lucide-react';
import { useState } from 'react';
import { focusLocation } from '../../stores/map.ts';
import { selectAsset } from '../../stores/selection.ts';
import { acknowledgeAlert, acknowledgeAllAlerts, useAlerts } from '../alerts/store.ts';
import { SeverityTag } from '../alerts/SeverityTag.tsx';

// Spatial alert feed of the last 3 hours, collapsible.
export function AlertFeed({ canHandleAlerts }: { canHandleAlerts: boolean }) {
  const alerts = useAlerts((s) => s.alerts);
  const [alertsExpanded, setAlertsExpanded] = useState(true);
  const threeHoursAgoMs = Date.now() - 3 * 60 * 60 * 1000;
  const recentAlerts = alerts.filter((a) => new Date(a.timestamp).getTime() >= threeHoursAgoMs);
  const unackCount = recentAlerts.filter((a) => !a.acknowledged).length;

  return (
    <div
      className={`border-t border-slate-200 dark:border-slate-800 flex flex-col bg-slate-50 dark:bg-[#0B1120] shrink-0 ${
        alertsExpanded ? 'h-56' : 'h-auto'
      }`}
    >
      <div className="px-3.5 py-2 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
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
          <span>Spatial Alert Feed · Last 3h ({recentAlerts.length})</span>
        </button>
        {canHandleAlerts && alertsExpanded && unackCount > 0 && (
          <button
            type="button"
            onClick={acknowledgeAllAlerts}
            className="text-[11px] font-medium text-sky-600 dark:text-cyan-400 hover:underline shrink-0"
          >
            Acknowledge All
          </button>
        )}
      </div>
      {alertsExpanded && (
        <div className="flex-1 overflow-y-auto ops-scroll divide-y divide-slate-200/70 dark:divide-slate-800/70">
          {recentAlerts.length === 0 ? (
            <div className="p-4 text-center text-xs text-slate-500 dark:text-slate-400">
              No spatial alerts in the last 3 hours. Breach or entry events will appear here
              automatically.
            </div>
          ) : (
            recentAlerts.map((alert) => (
              <div
                key={alert.id}
                className={`px-3.5 py-2.5 text-xs ${alert.acknowledged ? 'opacity-55' : ''}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <SeverityTag severity={alert.severity} />
                  <span className="font-mono text-[10px] tabular-nums text-slate-500 dark:text-slate-400">
                    {new Date(alert.timestamp).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })}
                  </span>
                </div>
                <div className="mt-1 font-medium text-slate-900 dark:text-slate-100 truncate">
                  {alert.assetName} · {alert.ruleName}
                </div>
                <div className="text-[11px] text-slate-600 dark:text-slate-400">{alert.reason}</div>
                <div className="mt-1.5 flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      selectAsset(alert.assetId);
                      focusLocation(alert.lat, alert.lon, 10);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-600 dark:text-cyan-400 hover:underline"
                  >
                    <Crosshair className="w-3 h-3" />
                    Focus Target
                  </button>
                  {canHandleAlerts && !alert.acknowledged && (
                    <button
                      type="button"
                      onClick={() => acknowledgeAlert(alert.id)}
                      className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                    >
                      <Check className="w-3 h-3" />
                      Acknowledge
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
