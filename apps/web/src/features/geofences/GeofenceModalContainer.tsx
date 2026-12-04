import { GeofenceRuleModal } from '../../components/GeofenceRuleModal.tsx';
import { closeGeofenceModal, setActiveTab, useUi } from '../../stores/ui.ts';
import type { GeofenceZone } from '../../types/tracking.ts';
import { useRoster } from '../tracks/assets.ts';
import { saveGeofence } from './store.ts';

const save = (zone: GeofenceZone) => {
  saveGeofence(zone);
  closeGeofenceModal();
  setActiveTab('geofences');
};

export function GeofenceModalContainer() {
  const draftGeometry = useUi((s) => s.draftGeometry);
  const editingZone = useUi((s) => s.editingZone);
  const assets = useRoster();
  if (!draftGeometry) return null;
  return (
    <GeofenceRuleModal
      initialGeometry={draftGeometry}
      initialZone={editingZone}
      assets={assets}
      onSave={save}
      onCancel={closeGeofenceModal}
    />
  );
}
