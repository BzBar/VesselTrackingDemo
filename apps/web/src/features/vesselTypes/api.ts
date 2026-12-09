import { queryOptions, useMutation, useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { api, call, queryClient } from '../../api/client.ts';
import type { components } from '../../api/schema';

export type VesselType = components['schemas']['VesselTypeOut'];
export type VesselTypeBody = components['schemas']['VesselTypeBody'];
export type VesselSymbol = VesselType['symbol'];
export const VESSEL_TYPES_KEY = ['vessel-types'];

export const vesselTypesQuery = queryOptions({
  queryKey: VESSEL_TYPES_KEY,
  queryFn: async () => (await call(api.GET('/api/v1/vessel-types'))).items,
  staleTime: 60_000,
  refetchOnWindowFocus: true,
});

// AIS code 0-99 -> its rule. A code no rule holds takes the "Unknown" rule's style.
export type VesselTypeLookup = Array<VesselType | undefined>;
export function buildLookup(rules: VesselType[]): VesselTypeLookup {
  const unknown = rules.find((r) => r.name.trim().toLowerCase() === 'unknown');
  const table: VesselTypeLookup = new Array(100).fill(unknown);
  for (const rule of rules) for (const [lo, hi] of rule.ranges) table.fill(rule, lo, hi + 1);
  return table;
}

// Rebuilt only when the rules change (the track layer looks vessels up per frame).
export function useVesselTypeLookup(): VesselTypeLookup {
  const list = useQuery(vesselTypesQuery).data;
  return useMemo(() => buildLookup(list ?? []), [list]);
}

const refresh = () => queryClient.invalidateQueries({ queryKey: VESSEL_TYPES_KEY });
const path = (rule_id: string) => ({ params: { path: { rule_id } } });

export const useAddVesselType = () =>
  useMutation({
    mutationFn: (body: VesselTypeBody) => call(api.POST('/api/v1/vessel-types', { body })),
    onSettled: refresh,
  });
export const useUpdateVesselType = () =>
  useMutation({
    mutationFn: ({ id, ...body }: VesselTypeBody & { id: string }) =>
      call(api.PUT('/api/v1/vessel-types/{rule_id}', { ...path(id), body })),
    onSettled: refresh,
  });
export const useDeleteVesselType = () =>
  useMutation({
    mutationFn: (id: string) => call(api.DELETE('/api/v1/vessel-types/{rule_id}', path(id))),
    onSettled: refresh,
  });
export const useResetVesselTypes = () =>
  useMutation({
    mutationFn: () => call(api.POST('/api/v1/vessel-types/reset')),
    onSettled: refresh,
  });
