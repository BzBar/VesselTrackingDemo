import { Map as MapIcon, Plug, Radar, ShieldAlert, Users, type LucideIcon } from 'lucide-react';
import { can, type Me } from '../../api/auth.ts';
import { useUi } from '../../stores/ui.ts';
import type { WorkspaceTab } from '../../types/tracking.ts';

// Nav tabs: [id, permission needed (SPEC §5.7)]. Labels: common.json tabs.<id> / tabs.<id>Short.
export const TABS: Array<[WorkspaceTab, string | null]> = [
  ['operations', null],
  ['geofences', 'geofences:manage'],
  ['gis', 'gis:manage'],
  ['adapters', 'data_sources:manage'],
  ['users', 'users:manage'],
];

export const TAB_ICON: Record<WorkspaceTab, LucideIcon> = {
  operations: Radar,
  geofences: ShieldAlert,
  gis: MapIcon,
  adapters: Plug,
  users: Users,
};

export function tabAllowed(me: Me, tab: WorkspaceTab): boolean {
  const permission = TABS.find(([id]) => id === tab)?.[1];
  return !permission || can(me, permission);
}

// The chosen tab, or Live Operations when the user may not open it.
export function useActiveTab(me: Me): WorkspaceTab {
  const activeTab = useUi((s) => s.activeTab);
  return tabAllowed(me, activeTab) ? activeTab : 'operations';
}
