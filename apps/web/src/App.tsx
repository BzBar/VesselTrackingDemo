import { useEffect } from 'react';
import { can, type Me } from './api/auth.ts';
import { UsersPanel } from './features/admin/users/UsersPanel.tsx';
import { GeofenceModalContainer } from './features/geofences/GeofenceModalContainer.tsx';
import { OperationsDrawerContainer } from './features/layout/OperationsDrawerContainer.tsx';
import { ServerSync } from './features/layout/ServerSync.tsx';
import { resetClientState } from './features/layout/session.ts';
import { useActiveTab } from './features/layout/tabs.ts';
import { TopBar } from './features/layout/TopBar.tsx';
import { MapViewport } from './map/MapViewport.tsx';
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
      <ServerSync me={me} />
      <TopBar me={me} />

      {/* Main Split Console */}
      <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
        {tab === 'users' ? (
          <UsersPanel currentUserId={me.id} />
        ) : (
          <OperationsDrawerContainer tab={tab} me={me} />
        )}
        <MapViewport canEditGeofences={can(me, 'geofences:manage')} />
        <InspectorContainer />
      </div>

      {/* Geofence Rule Configuration Modal */}
      <GeofenceModalContainer />
    </div>
  );
}
