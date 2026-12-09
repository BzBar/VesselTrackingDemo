import { GeofenceRuleModal } from '../../components/GeofenceRuleModal.tsx';
import { readableError } from '../../api/client.ts';
import { closeGeofenceModal, setActiveTab, useUi } from '../../stores/ui.ts';
import { useQuery } from '@tanstack/react-query';
import { fleetsQuery } from '../fleets/api.ts';
import { vesselTypesQuery } from '../vesselTypes/api.ts';
import { useSaveGeofence } from './api.ts';

// Saves through the API; stays open with the server's message when it rejects the rule.
export function GeofenceModalContainer() {
  const draftGeometry = useUi((s) => s.draftGeometry);
  const editingZone = useUi((s) => s.editingZone);
  const fleets = useQuery(fleetsQuery).data ?? [];
  const vesselTypes = useQuery(vesselTypesQuery).data ?? [];
  const save = useSaveGeofence();
  if (!draftGeometry) return null;
  const close = () => {
    save.reset();
    closeGeofenceModal();
  };
  return (
    <GeofenceRuleModal
      initialGeometry={draftGeometry}
      initialZone={editingZone}
      fleets={fleets}
      vesselTypes={vesselTypes}
      saving={save.isPending}
      error={save.error ? readableError(save.error) : null}
      onSave={(zone) =>
        save.mutate(
          { zone, isNew: !editingZone },
          {
            onSuccess: () => {
              close();
              setActiveTab('geofences');
            },
          },
        )
      }
      onCancel={close}
    />
  );
}
