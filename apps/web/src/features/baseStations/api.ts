import { queryOptions } from '@tanstack/react-query';
import { api, call } from '../../api/client.ts';
import type { components } from '../../api/schema';

export type BaseStation = components['schemas']['Station'];

// The worker polls the source; the web just re-reads its latest list.
export const baseStationsQuery = queryOptions({
  queryKey: ['base-stations'],
  queryFn: async () => (await call(api.GET('/api/v1/base-stations'))).stations,
  refetchInterval: 30_000,
});
