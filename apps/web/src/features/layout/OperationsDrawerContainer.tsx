import { can, type Me } from '../../api/auth.ts';
import type { WorkspaceTab } from '../../types/tracking.ts';
import { GeofencesTab } from '../geofences/GeofencesTab.tsx';
import { GisTab } from '../gis/GisTab.tsx';
import { OperationsTab } from '../operations/OperationsTab.tsx';
import { SourcesTab } from '../sources/SourcesTab.tsx';

// The drawer frame. Each tab subscribes to its own state, so this frame never re-renders on a
// track update; permissions (SPEC §5.7) gate buttons, the API stays the authority.
export function OperationsDrawerContainer({ tab, me }: { tab: WorkspaceTab; me: Me }) {
  return (
    <aside className="w-full md:w-[360px] shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] flex flex-col h-full overflow-hidden">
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
  );
}
