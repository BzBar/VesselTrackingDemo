import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { can, type Me } from '../../api/auth.ts';
import type { WorkspaceTab } from '../../types/tracking.ts';
import { TAB_ICON } from './tabs.ts';
import { GeofencesTab } from '../geofences/GeofencesTab.tsx';
import { GisTab } from '../gis/GisTab.tsx';
import { OperationsTab } from '../operations/OperationsTab.tsx';
import { SourcesTab } from '../sources/SourcesTab.tsx';

// The drawer frame. Each tab subscribes to its own state, so this frame never re-renders on a
// track update; permissions (SPEC §5.7) gate buttons, the API stays the authority.
export function OperationsDrawerContainer({ tab, me }: { tab: WorkspaceTab; me: Me }) {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useState(false);
  const Icon = TAB_ICON[tab];
  const Toggle = collapsed ? ChevronRight : ChevronLeft;
  const label = collapsed ? t('panel.expand') : t('panel.collapse');

  // "[" toggles the panel, except while typing and on narrow screens (no handle there).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.key !== '[' || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      if (el?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'))
        return;
      if (!(window.matchMedia?.('(min-width: 768px)').matches ?? true)) return;
      setCollapsed((v) => !v);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div
      className={`relative shrink-0 w-full ${collapsed ? 'md:w-0' : 'md:w-[360px]'} h-full md:transition-[width] md:duration-200 md:ease-[var(--ease-ui)]`}
    >
      <button
        type="button"
        onClick={() => setCollapsed((v) => !v)}
        aria-expanded={!collapsed}
        aria-keyshortcuts="["
        aria-label={label}
        className="group hidden md:flex absolute top-1/2 left-full ml-1.5 z-[460] -translate-y-1/2 w-5 h-14 items-center justify-center rounded-full border border-slate-200 dark:border-white/15 bg-white/95 dark:bg-dark-panel/95 text-slate-500 dark:text-slate-400 shadow-md backdrop-blur transition-all duration-150 hover:w-6 hover:bg-sky-600 hover:border-sky-600 hover:text-white dark:hover:bg-cyan-500 dark:hover:border-cyan-500 dark:hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 focus-visible:bg-sky-600 focus-visible:text-white dark:focus-visible:bg-cyan-500 dark:focus-visible:text-slate-950"
      >
        <Toggle aria-hidden className="w-3.5 h-3.5" />
        <span
          aria-hidden
          className="pointer-events-none absolute left-full top-1/2 -translate-y-1/2 ml-2 z-[520] whitespace-nowrap rounded-md bg-slate-900 dark:bg-slate-100 px-2 py-1 text-[11px] font-medium text-white dark:text-slate-900 shadow-lg opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100"
        >
          {label}
          <kbd className="ml-1.5 rounded bg-white/15 dark:bg-slate-900/10 px-1 font-mono text-[10px]">
            [
          </kbd>
        </span>
      </button>
      <aside
        inert={collapsed}
        className={`w-full md:w-[360px] md:transition-[transform,visibility] md:duration-200 md:ease-[var(--ease-ui)] ${collapsed ? 'md:-translate-x-full md:invisible' : ''} border-r border-slate-200 dark:border-white/10 bg-white dark:bg-dark-panel flex flex-col h-full overflow-hidden`}
      >
        {tab !== 'operations' && (
          <h2 className="shrink-0 flex items-center gap-2 px-4 h-11 border-b border-slate-200 dark:border-white/10 text-sm font-semibold font-[var(--font-display)] text-slate-900 dark:text-slate-100">
            <Icon aria-hidden className="w-4 h-4 text-sky-600 dark:text-cyan-400" />
            {t(`tabs.${tab}`)}
          </h2>
        )}
        {tab === 'operations' && (
          <OperationsTab
            canViewAlerts={can(me, 'alerts:view')}
            canHandleAlerts={can(me, 'alerts:handle')}
          />
        )}
        {tab === 'geofences' && <GeofencesTab canManage={can(me, 'geofences:manage')} />}
        {tab === 'gis' && (
          <GisTab
            canShareBookmarks={can(me, 'bookmarks:shared')}
            canPromote={can(me, 'geofences:manage')}
          />
        )}
        {tab === 'adapters' && <SourcesTab />}
      </aside>
    </div>
  );
}
