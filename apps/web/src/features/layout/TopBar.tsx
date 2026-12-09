import { useEffect, useState } from 'react';
import { Anchor, LogOut, Moon, Settings, Sun } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { can, type Me, useLogout } from '../../api/auth.ts';
import { useTracks } from '../../stores/tracks.ts';
import { setActiveTab, toggleDark, useUi } from '../../stores/ui.ts';
import { profileBadge, useRuntimeConfig } from '../../utils/runtimeConfig.ts';
import { ConfigModal } from '../vesselTypes/ConfigModal.tsx';
import { TAB_ICON, TABS, tabAllowed, useActiveTab } from './tabs.ts';

const PILL: Record<'connecting' | 'live' | 'offline', [string, string]> = {
  live: ['bg-emerald-500', 'text-emerald-700 dark:text-emerald-300'],
  connecting: ['bg-amber-500', 'text-amber-700 dark:text-amber-300'],
  offline: ['bg-rose-500', 'text-rose-700 dark:text-rose-300'],
};

// WebSocket state + number of tracks; the state is also spoken (role=status) for screen readers.
function LinkPill() {
  const { t } = useTranslation();
  const link = useTracks((s) => s.link);
  const count = useTracks((s) => s.roster.length);
  const [dot, text] = PILL[link];
  return (
    <span
      role="status"
      className="hidden sm:inline-flex items-center gap-2 h-8 px-3 rounded-full border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-white/5 text-xs font-medium"
    >
      <span aria-hidden className="relative flex w-2 h-2">
        {link === 'live' && (
          <span className={`absolute inset-0 rounded-full ${dot} opacity-60 animate-ping`} />
        )}
        <span className={`relative w-2 h-2 rounded-full ${dot}`} />
      </span>
      <span className={text}>{t(`link.${link}`)}</span>
      {link === 'live' && (
        <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
          {t('link.tracks', { count })}
        </span>
      )}
    </span>
  );
}

const ICON_BUTTON =
  'h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-white/10 shrink-0';

export function TopBar({ me }: { me: Me }) {
  const { t } = useTranslation();
  const isDark = useUi((s) => s.isDark);
  const tab = useActiveTab(me);
  const logout = useLogout();
  const [configOpen, setConfigOpen] = useState(false);
  const runtimeConfig = useRuntimeConfig();
  const badge = profileBadge(runtimeConfig.profile);
  const noLogin = runtimeConfig.authMode === 'none';
  const tabs = TABS.filter(([tabId]) => tabAllowed(me, tabId) && !(noLogin && tabId === 'users'));

  // Sync Tailwind dark class on <html>
  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
  }, [isDark]);

  return (
    <>
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="h-14 shrink-0 px-4 border-b border-slate-200 dark:border-white/10 bg-white dark:bg-dark-panel flex items-center justify-between gap-6">
        {/* Zone 1: Single text element wordmark */}
        <span className="inline-flex items-center gap-2.5 text-[15px] font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0 font-[var(--font-display)]">
          <span
            aria-hidden
            className="w-8 h-8 rounded-lg bg-gradient-to-br from-sky-500 to-cyan-400 text-white flex items-center justify-center shadow-sm"
          >
            <Anchor className="w-4 h-4" />
          </span>
          <span>{t('appName')}</span>
          {badge && (
            <span
              title={t('profileTitle', {
                profile: runtimeConfig.profile,
                version: runtimeConfig.version,
              })}
              className="px-1.5 py-0.5 rounded text-[10px] font-semibold tracking-wider align-middle bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300"
            >
              {badge}
            </span>
          )}
        </span>

        {/* Zone 2: concise single-line nav tabs */}
        <nav
          aria-label={t('mainNav')}
          className="hidden md:flex items-center gap-1 text-[13px] font-medium h-full"
        >
          {tabs.map(([tabId]) => {
            const Icon = TAB_ICON[tabId];
            return (
              <button
                key={tabId}
                type="button"
                aria-current={tab === tabId ? 'page' : undefined}
                onClick={() => setActiveTab(tabId)}
                className={`relative h-full px-3 inline-flex items-center gap-2 whitespace-nowrap shrink-0 after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-full ${
                  tab === tabId
                    ? 'text-slate-900 dark:text-white after:bg-sky-600 dark:after:bg-cyan-400'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 after:bg-transparent'
                }`}
              >
                <Icon aria-hidden className="w-4 h-4" />
                <span>{t(`tabs.${tabId}`)}</span>
              </button>
            );
          })}
        </nav>

        {/* Zone 3: connection status, user, then theme / sign-out grouped */}
        <div className="flex items-center gap-3 shrink-0">
          <LinkPill />
          <span className="hidden lg:inline text-xs text-slate-600 dark:text-slate-400 truncate max-w-[160px]">
            {me.display_name || me.email}
          </span>
          <div className="flex items-center gap-0.5 p-0.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-white/5">
            {can(me, 'gis:manage') && (
              <button
                type="button"
                onClick={() => setConfigOpen(true)}
                aria-label={t('config')}
                title={t('config')}
                className={ICON_BUTTON}
              >
                <Settings aria-hidden className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={toggleDark}
              aria-label={isDark ? t('theme.toLight') : t('theme.toDark')}
              title={isDark ? t('theme.toLight') : t('theme.toDark')}
              className={ICON_BUTTON}
            >
              {isDark ? (
                <Sun className="w-4 h-4 text-amber-400" />
              ) : (
                <Moon className="w-4 h-4 text-sky-600" />
              )}
            </button>
            {!noLogin && (
              <button
                type="button"
                onClick={() => logout.mutate()}
                aria-label={t('signOut')}
                title={t('signOut')}
                className={ICON_BUTTON}
              >
                <LogOut className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </header>
      {configOpen && <ConfigModal onClose={() => setConfigOpen(false)} />}

      {/* Mobile Tab Switcher */}
      <nav
        aria-label={t('mainNav')}
        className="flex md:hidden border-b border-slate-200 dark:border-white/10 bg-white dark:bg-dark-panel px-2 overflow-x-auto"
      >
        {tabs.map(([tabId]) => (
          <button
            key={tabId}
            type="button"
            aria-current={tab === tabId ? 'page' : undefined}
            onClick={() => setActiveTab(tabId)}
            className={`px-3 py-2 text-xs font-medium border-b-2 inline-flex items-center gap-1 whitespace-nowrap shrink-0 ${
              tab === tabId
                ? 'border-sky-600 dark:border-cyan-400 text-slate-900 dark:text-slate-100'
                : 'border-transparent text-slate-500 dark:text-slate-400'
            }`}
          >
            <span>{t(`tabs.${tabId}Short`)}</span>
          </button>
        ))}
      </nav>
    </>
  );
}
