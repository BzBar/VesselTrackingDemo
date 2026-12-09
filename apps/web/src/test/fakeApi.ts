import { vi } from 'vitest';
import type { Alert } from '../features/alerts/api.ts';

// Fake same-origin API for component tests: routes "METHOD /path" to a JSON reply.
export type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };
export type Routes = Record<string, Reply | ((req: Request) => Reply)>;

export function fakeApi(routes: Routes) {
  const calls: Request[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const req =
      input instanceof Request
        ? input.clone()
        : new Request(new URL(String(input), location.origin), init);
    calls.push(req);
    const key = `${req.method} ${new URL(req.url).pathname}`;
    const route = routes[key];
    const reply = typeof route === 'function' ? route(req) : route;
    if (!reply)
      return new Response(JSON.stringify({ error: { message: `no route ${key}` } }), {
        status: 404,
      });
    const status = reply.status ?? 200;
    return new Response(status === 204 ? null : JSON.stringify(reply.body ?? {}), {
      status,
      headers: { 'Content-Type': 'application/json', ...reply.headers },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return calls;
}

export const ME = {
  id: '00000000-0000-0000-0000-000000000001',
  email: 'ops@vtc.test',
  display_name: 'Ops',
  locale: null,
};
export const VIEWER = {
  ...ME,
  roles: ['viewer'],
  permissions: ['alerts:view', 'bookmarks:personal', 'map:view'],
};
export const SYSTEM_ADMIN = {
  ...ME,
  roles: ['system_admin'],
  permissions: [
    'alerts:handle',
    'alerts:view',
    'audit:view',
    'bookmarks:personal',
    'bookmarks:shared',
    'data_sources:manage',
    'geofences:manage',
    'gis:manage',
    'map:view',
    'users:manage',
  ],
};

export function clearCookies() {
  for (const c of document.cookie.split(';')) {
    const name = c.split('=')[0].trim();
    if (name) document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  }
}

export const alertOut = (id: string, over: Partial<Alert> = {}): Alert => ({
  id,
  geofence_id: null,
  geofence_name: 'Gulf block',
  asset_id: null,
  track_id: 'vessel:567000001',
  rule_type: 'entry_exit',
  severity: 'warning',
  reason: 'Entered zone',
  lat: 10.5,
  lon: 101.5,
  opened_at: '2026-12-05T00:00:00Z',
  status: 'open',
  ...over,
});
