import { can, type Me } from '../../api/auth.ts';
import { useUi } from '../../stores/ui.ts';
import type { WorkspaceTab } from '../../types/tracking.ts';

// Nav tabs: [id, desktop label, mobile label, permission needed (SPEC §5.7)].
export const TABS: Array<[WorkspaceTab, string, string, string | null]> = [
  ['operations', 'Live Operations', 'Operations', null],
  ['geofences', 'Geofences & Rules', 'Geofences', 'geofences:manage'],
  ['gis', 'GIS & Basemaps', 'GIS / .shp', 'gis:manage'],
  ['adapters', 'API Adapters', 'APIs', 'data_sources:manage'],
  ['users', 'Users', 'Users', 'users:manage'],
];

export function tabAllowed(me: Me, tab: WorkspaceTab): boolean {
  const permission = TABS.find(([id]) => id === tab)?.[3];
  return !permission || can(me, permission);
}

// The chosen tab, or Live Operations when the user may not open it.
export function useActiveTab(me: Me): WorkspaceTab {
  const activeTab = useUi((s) => s.activeTab);
  return tabAllowed(me, activeTab) ? activeTab : 'operations';
}
