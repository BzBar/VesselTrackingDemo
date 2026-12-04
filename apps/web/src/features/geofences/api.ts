import { queryOptions, useMutation } from '@tanstack/react-query';
import { api, call } from '../../api/client.ts';
import { optimistic } from '../../api/optimistic.ts';
import type { GeofenceZone } from '../../types/tracking.ts';

export const GEOFENCES_KEY = ['geofences'];

export const geofencesQuery = queryOptions({
  queryKey: GEOFENCES_KEY,
  // shortcut: first 200 geofences only (API page max), page when an org has more.
  queryFn: async () =>
    (await call(api.GET('/api/v1/geofences', { params: { query: { limit: 200 } } })))
      .items as GeofenceZone[],
});

const path = (id: string) => ({ params: { path: { geofence_id: id } } });
const body = ({ id: _id, ...zone }: GeofenceZone) => zone;

export const createGeofence = (zone: GeofenceZone) =>
  call(api.POST('/api/v1/geofences', { body: body(zone) }));

// Server ids are UUIDs; anything else is a client draft that must not be edited or deleted.
export const isStored = (zone: GeofenceZone) => /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(zone.id);

// isNew: POST, and the zone appears only once the server answers: a temporary id would key the
// alert engine's presence state (`${rule.id}::${asset.id}`) twice and fire duplicate alerts.
// Edits are optimistic.
export const useSaveGeofence = () =>
  useMutation({
    mutationFn: ({ zone, isNew }: { zone: GeofenceZone; isNew: boolean }) =>
      isNew
        ? createGeofence(zone)
        : call(api.PUT('/api/v1/geofences/{geofence_id}', { ...path(zone.id), body: body(zone) })),
    ...optimistic<GeofenceZone, { zone: GeofenceZone; isNew: boolean }>(
      GEOFENCES_KEY,
      (gs, { zone, isNew }) => (isNew ? gs : gs.map((g) => (g.id === zone.id ? zone : g))),
    ),
  });

export const useDeleteGeofence = () =>
  useMutation({
    mutationFn: (id: string) => call(api.DELETE('/api/v1/geofences/{geofence_id}', path(id))),
    ...optimistic<GeofenceZone, string>(GEOFENCES_KEY, (gs, id) => gs.filter((g) => g.id !== id)),
  });
