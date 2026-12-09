import { queryOptions, useMutation } from '@tanstack/react-query';
import { api, call, queryClient } from '../../api/client.ts';
import { optimistic } from '../../api/optimistic.ts';
import type { components } from '../../api/schema';

export type Alert = components['schemas']['AlertOut'];
type Action = 'ack' | 'resolve';

export const ALERTS_KEY = ['alerts'];
const LIMIT = 100;
const RANK: Record<Alert['status'], number> = { open: 0, acknowledged: 1, resolved: 2 };
const SEVERITIES = new Set(['critical', 'warning', 'info']);
const TARGET: Record<Action, Alert['status']> = { ack: 'acknowledged', resolve: 'resolved' };

// Newest first. Live alert.new / alert.updated events (features/tracks/live.ts) merge into it;
// live.ts refetches after each (re)connect, the interval catches events a socket dropped.
export const alertsQuery = queryOptions({
  queryKey: ALERTS_KEY,
  queryFn: async () => {
    const items = (await call(api.GET('/api/v1/alerts', { params: { query: { limit: LIMIT } } })))
      .items;
    // A reply read before a live update must not undo it: keep the further-along status.
    const cached = new Map(queryClient.getQueryData<Alert[]>(ALERTS_KEY)?.map((a) => [a.id, a]));
    return items.map((a) => {
      const c = cached.get(a.id);
      return c && RANK[c.status] > RANK[a.status] ? c : a;
    });
  },
  refetchInterval: 60_000,
});

// The lifecycle only moves forward (open -> acknowledged -> resolved): a late event never undoes.
export function mergeAlert(list: Alert[], alert: Alert): Alert[] {
  const old = list.find((a) => a.id === alert.id);
  if (old && RANK[old.status] > RANK[alert.status]) return list;
  return [alert, ...list.filter((a) => a.id !== alert.id)]
    .sort((a, b) => Date.parse(b.opened_at) - Date.parse(a.opened_at))
    .slice(0, LIMIT);
}

// Socket payloads are untrusted: anything malformed is dropped.
const isAlert = (v: unknown): v is Alert => {
  const a = v as Partial<Alert> | null;
  return (
    typeof a?.id === 'string' &&
    typeof a.status === 'string' &&
    a.status in RANK &&
    typeof a.severity === 'string' &&
    SEVERITIES.has(a.severity) &&
    typeof a.reason === 'string' &&
    !Number.isNaN(Date.parse(String(a.opened_at))) &&
    Number.isFinite(a.lat) &&
    Number.isFinite(a.lon)
  );
};

// Before the list has loaded there is nothing to merge into: the GET brings the alert anyway.
export function applyAlertEvent(raw: unknown) {
  if (!isAlert(raw)) return;
  queryClient.setQueryData<Alert[]>(ALERTS_KEY, (list) => list && mergeAlert(list, raw));
}

export const useAlertAction = () =>
  useMutation({
    mutationFn: ({ id, action }: { id: string; action: Action }) => {
      const path = { params: { path: { alert_id: id } } };
      return call(
        action === 'ack'
          ? api.POST('/api/v1/alerts/{alert_id}/ack', path)
          : api.POST('/api/v1/alerts/{alert_id}/resolve', path),
      );
    },
    ...optimistic<Alert, { id: string; action: Action }>(ALERTS_KEY, (list, v) =>
      list.map((a) => (a.id === v.id ? { ...a, status: TARGET[v.action] } : a)),
    ),
  });
