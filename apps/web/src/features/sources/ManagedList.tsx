import { CloudRain, LogIn, Power, Ship, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { HelicopterIcon } from '../../components/HelicopterIcon.tsx';
import { readableError } from '../../api/client.ts';
import { Notice } from '../layout/Notice.tsx';
import { oauthCallbackUrl, oauthStartUrl } from './sims.ts';
import { useDeleteSource, useToggleSource } from './api.ts';
import { removeManagedApi, toggleManagedApi, useSources } from './store.ts';

// Stored sources (optimistic toggle/remove, rolled back on error) plus this browser's local feeds.
export function ManagedList() {
  const { t } = useTranslation('admin');
  const managedApis = useSources((s) => s.managedApis);
  const toggle = useToggleSource();
  const remove = useDeleteSource();
  const failed = toggle.error ?? remove.error;
  const notice = failed ? { type: 'err' as const, msg: readableError(failed) } : null;

  return (
    <section className="p-4 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 font-[var(--font-display)]">
          {t('sources.manageTitle', { count: managedApis.length })}
        </h3>
        <span className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
          {t('sources.activeCount', { count: managedApis.filter((m) => m.enabled).length })}
        </span>
      </div>

      <Notice notice={notice} />
      {managedApis.length === 0 ? (
        <div className="p-3 rounded-md border border-dashed border-slate-300 dark:border-white/10 text-[11px] text-slate-600 dark:text-slate-400">
          {t('sources.manageEmpty')}
        </div>
      ) : (
        <div className="space-y-2">
          {managedApis.map((api) => {
            const stationCount = api.metoceanStations?.length ?? 0;
            const summaryCount =
              api.domain === 'metocean'
                ? t(api.radarTileUrl ? 'sources.stationsRadar' : 'sources.stations', {
                    count: stationCount,
                  })
                : t('sources.tracks', { count: api.tracks.length });
            return (
              <div
                key={api.id}
                className={`p-3 rounded-md border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-dark-canvas space-y-2 ${
                  api.enabled ? '' : 'opacity-80'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      {api.domain === 'helicopter' ? (
                        <HelicopterIcon className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      ) : api.domain === 'metocean' ? (
                        <CloudRain className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400 shrink-0" />
                      ) : (
                        <Ship className="w-3.5 h-3.5 text-sky-600 dark:text-cyan-400 shrink-0" />
                      )}
                      <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {api.alias}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-400 font-mono tabular-nums">
                      {api.domain}
                      <span aria-hidden="true"> · </span>
                      {summaryCount}
                      <span aria-hidden="true"> · </span>
                      <span
                        className={
                          api.enabled
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-slate-600 dark:text-slate-400'
                        }
                      >
                        {api.enabled ? t('sources.enabled') : t('sources.disabled')}
                      </span>
                      {api.hasSecret && (
                        <>
                          <span aria-hidden="true"> · </span>
                          {t('sources.tokenStored')}
                        </>
                      )}
                    </div>
                  </div>
                </div>

                <div className="text-[10px] font-mono text-slate-600 dark:text-slate-400 truncate">
                  {api.endpointUrl}
                </div>

                {api.login?.mode === 'oauth2_browser' && (
                  <div className="space-y-1.5">
                    <div
                      role="status"
                      className={`text-[11px] font-medium ${
                        api.login.connected && !api.login.needsReconnect
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-300'
                      }`}
                    >
                      {t(
                        !api.login.connected
                          ? 'sources.sims.notConnected'
                          : api.login.needsReconnect
                            ? 'sources.sims.needsReconnect'
                            : 'sources.sims.connected',
                      )}
                    </div>
                    <div className="text-[10px] text-slate-600 dark:text-slate-400">
                      {t('sources.sims.redirectUri')}{' '}
                      <span className="font-mono break-all">{oauthCallbackUrl()}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => window.location.assign(oauthStartUrl(api.id))}
                      className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded border border-sky-500/40 text-sky-700 dark:text-cyan-400 hover:bg-sky-500/10 transition-colors"
                    >
                      <LogIn aria-hidden className="w-3 h-3" />
                      {t(api.login.connected ? 'sources.sims.reconnect' : 'sources.sims.connect')}
                    </button>
                  </div>
                )}

                {api.attribution && (
                  <div className="text-[10px] text-slate-600 dark:text-slate-400">
                    {t('sources.data')}{' '}
                    <a
                      href={api.attribution.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline hover:text-sky-600 dark:hover:text-cyan-400"
                    >
                      {api.attribution.text}
                    </a>
                  </div>
                )}

                <div className="flex items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={() => (api.local ? toggleManagedApi(api.id) : toggle.mutate(api.id))}
                    className={`flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded border transition-colors ${
                      api.enabled
                        ? 'border-amber-500/40 text-amber-700 dark:text-amber-300 hover:bg-amber-500/10'
                        : 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10'
                    }`}
                  >
                    <Power aria-hidden className="w-3 h-3" />
                    {api.enabled ? t('users.disable') : t('users.enable')}
                  </button>
                  <button
                    type="button"
                    onClick={() => (api.local ? removeManagedApi(api.id) : remove.mutate(api.id))}
                    className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded border border-rose-500/40 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 transition-colors"
                  >
                    <Trash2 aria-hidden className="w-3 h-3" />
                    {t('sources.remove')}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
