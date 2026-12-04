import { useEffect } from 'react';
import { can, type Me } from './api/auth.ts';
import { UsersPanel } from './features/admin/users/UsersPanel.tsx';
import { GeofenceModalContainer } from './features/geofences/GeofenceModalContainer.tsx';
import { OperationsDrawerContainer } from './features/layout/OperationsDrawerContainer.tsx';
import { resetClientState } from './features/layout/session.ts';
import { useActiveTab } from './features/layout/tabs.ts';
import { TopBar } from './features/layout/TopBar.tsx';
import { MapContainer } from './features/map/MapContainer.tsx';
import { InspectorContainer } from './features/tracks/InspectorContainer.tsx';
import { useSimulation } from './features/tracks/simulation.ts';

// Composition only: state lives in src/stores and src/features/*/store.ts, server state in
// TanStack Query. App subscribes to the active tab only, so a track tick never re-renders it.
export default function App({ me }: { me: Me }) {
  useSimulation();
  useEffect(() => resetClientState, []);
  const tab = useActiveTab(me);

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-slate-50 dark:bg-[#090E1A] text-slate-900 dark:text-slate-100">
      <TopBar me={me} />

      {/* Main Split Console */}
      <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
        {tab === 'users' ? (
          <UsersPanel currentUserId={me.id} />
        ) : (
          <OperationsDrawerContainer tab={tab} canHandleAlerts={can(me, 'alerts:handle')} />
        )}
        <MapContainer canEditGeofences={can(me, 'geofences:manage')} />
        <InspectorContainer />
      </div>

      {/* Geofence Rule Configuration Modal */}
      <GeofenceModalContainer />
    </div>
  );
}
