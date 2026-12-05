import { useEffect } from 'react';
import { LogOut, Moon, Sun } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { type Me, useLogout } from '../../api/auth.ts';
import { setActiveTab, toggleDark, useUi } from '../../stores/ui.ts';
import { profileBadge, useRuntimeConfig } from '../../utils/runtimeConfig.ts';
import { LanguageSwitcher } from './LanguageSwitcher.tsx';
import { TABS, tabAllowed, useActiveTab } from './tabs.ts';

const ICON_BUTTON =
  'p-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090E1A] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0';

export function TopBar({ me }: { me: Me }) {
  const { t } = useTranslation();
  const isDark = useUi((s) => s.isDark);
  const tab = useActiveTab(me);
  const logout = useLogout();
  const runtimeConfig = useRuntimeConfig();
  const badge = profileBadge(runtimeConfig.profile);
  const tabs = TABS.filter(([tabId]) => tabAllowed(me, tabId));

  // Sync Tailwind dark class on <html>
  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
  }, [isDark]);

  return (
    <>
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="h-12 shrink-0 px-5 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] flex items-center justify-between gap-8">
        {/* Zone 1: Single text element wordmark */}
        <span className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0 font-[var(--font-display)]">
          {t('appName')}
          {badge && (
            <span
              title={t('profileTitle', {
                profile: runtimeConfig.profile,
                version: runtimeConfig.version,
              })}
              className="ml-2 px-1.5 py-0.5 rounded text-[10px] font-semibold tracking-wider align-middle bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300"
            >
              {badge}
            </span>
          )}
        </span>

        {/* Zone 2: concise single-line nav tabs */}
        <nav
          aria-label={t('mainNav')}
          className="hidden md:flex items-center gap-6 text-xs font-medium"
        >
          {tabs.map(([tabId]) => (
            <button
              key={tabId}
              type="button"
              aria-current={tab === tabId ? 'page' : undefined}
              onClick={() => setActiveTab(tabId)}
              className={`py-3.5 border-b-2 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                tab === tabId
                  ? 'border-sky-600 dark:border-cyan-400 text-slate-900 dark:text-slate-100'
                  : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <span>{t(`tabs.${tabId}`)}</span>
            </button>
          ))}
        </nav>

        {/* Zone 3: Moon / Sun theme toggle at top-right of app */}
        <div className="flex items-center gap-2 shrink-0">
          <span className="hidden md:inline text-xs text-slate-600 dark:text-slate-400 truncate max-w-[180px]">
            {me.display_name || me.email}
          </span>
          <LanguageSwitcher signedIn className={`${ICON_BUTTON} py-1.5 text-xs`} />
          <button
            type="button"
            onClick={() => logout.mutate()}
            aria-label={t('signOut')}
            title={t('signOut')}
            className={ICON_BUTTON}
          >
            <LogOut className="w-4 h-4" />
          </button>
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
        </div>
      </header>

      {/* Mobile Tab Switcher */}
      <nav
        aria-label={t('mainNav')}
        className="flex md:hidden border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] px-2 overflow-x-auto"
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
