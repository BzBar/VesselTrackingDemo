import { queryOptions, useMutation, useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { api, call, queryClient } from '../../api/client.ts';
import type { components } from '../../api/schema';
import { useFleetFilter } from '../../stores/fleetFilter.ts';
import type { TrackFilter } from '../tracks/activity.ts';

export type Fleet = components['schemas']['FleetOut'];
export type FleetBody = components['schemas']['FleetBody'];
export const FLEETS_KEY = ['fleets'];

export const fleetsQuery = queryOptions({
  queryKey: FLEETS_KEY,
  queryFn: async () => (await call(api.GET('/api/v1/fleets'))).items,
  staleTime: 60_000,
  refetchOnWindowFocus: true,
});

// The filter the map and the list apply. The MMSI Set is rebuilt only when the choice or the
// fleets change (the track layer looks vessels up per frame). A chosen fleet that was deleted is
// ignored; none left means no fleet filter.
export function useTrackFilter(): TrackFilter {
  const fleets = useQuery(fleetsQuery).data;
  const { fleetIds, activeOnly } = useFleetFilter();
  return useMemo(() => {
    const chosen = (fleets ?? []).filter((f) => fleetIds.includes(f.id));
    return {
      mmsis: chosen.length ? new Set(chosen.flatMap((f) => f.mmsis)) : null,
      activeOnly,
    };
  }, [fleets, fleetIds, activeOnly]);
}

const refresh = () => queryClient.invalidateQueries({ queryKey: FLEETS_KEY });
const path = (fleet_id: string) => ({ params: { path: { fleet_id } } });

export const useAddFleet = () =>
  useMutation({
    mutationFn: (body: FleetBody) => call(api.POST('/api/v1/fleets', { body })),
    onSettled: refresh,
  });
export const useUpdateFleet = () =>
  useMutation({
    mutationFn: ({ id, ...body }: FleetBody & { id: string }) =>
      call(api.PUT('/api/v1/fleets/{fleet_id}', { ...path(id), body })),
    onSettled: refresh,
  });
export const useDeleteFleet = () =>
  useMutation({
    mutationFn: (id: string) => call(api.DELETE('/api/v1/fleets/{fleet_id}', path(id))),
    onSettled: refresh,
  });
