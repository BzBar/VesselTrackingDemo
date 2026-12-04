import type { QueryKey } from '@tanstack/react-query';
import { sessionGuard } from '../features/layout/session.ts';
import { queryClient } from './client.ts';

interface Snapshot<T> {
  previous: T[] | undefined;
  current: () => boolean;
}

// useMutation callbacks for a cached list: apply the change now, roll back on error, refetch when
// done. A reply that lands after sign-out never writes into the next user's cache.
export function optimistic<T, V>(queryKey: QueryKey, apply: (items: T[], vars: V) => T[]) {
  return {
    onMutate: async (vars: V): Promise<Snapshot<T>> => {
      const current = sessionGuard();
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<T[]>(queryKey);
      if (previous && current()) queryClient.setQueryData(queryKey, apply(previous, vars));
      return { previous, current };
    },
    onError: (_err: unknown, _vars: V, snap: Snapshot<T> | undefined) => {
      if (snap?.previous && snap.current()) queryClient.setQueryData(queryKey, snap.previous);
    },
    onSettled: (_data: unknown, _err: unknown, _vars: V, snap: Snapshot<T> | undefined) => {
      if (snap?.current()) void queryClient.invalidateQueries({ queryKey });
    },
  };
}
