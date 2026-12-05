import type { FullConfig } from '@playwright/test';
import { target } from './global-setup.ts';
import { apiSession, credentials, ROLE_USERS, runPrefix, type Api } from './support.ts';

type Page<T> = { items: T[] };
type Named = { id: string; name: string };
type Bookmark = { id: string; label: string };

// Removes what this run made, also after a failed test: zones (their alerts resolved first, the
// API never deletes alerts), shapefile layers, bookmarks, the role users (erased: users are never
// deleted) and the simulator source.
export default async function globalTeardown(config: FullConfig): Promise<void> {
  if (!process.env.E2E_RUN) return; // setup failed before creating anything
  const prefix = runPrefix();
  const mine = <T extends { name?: string; label?: string }>(p: Page<T>) =>
    p.items.filter((x) => (x.name ?? x.label ?? '').startsWith(prefix));

  for (const env of Object.keys(ROLE_USERS)) {
    if (!process.env[`E2E_${env}_PASSWORD`]) continue;
    const { email, password } = credentials(env);
    const user = await apiSession(...target(config), email, password);
    for (const b of mine(await user.call<Page<Bookmark>>('GET', '/api/v1/bookmarks?limit=200')))
      await user.call('DELETE', `/api/v1/bookmarks/${b.id}`);
    await user.dispose();
  }

  const admin = credentials('ADMIN');
  const api: Api = await apiSession(...target(config), admin.email, admin.password);
  try {
    for (const zone of mine(await api.call<Page<Named>>('GET', '/api/v1/geofences?limit=200'))) {
      const alerts = await api.call<Page<{ id: string; status: string }>>(
        'GET',
        `/api/v1/alerts?geofence_id=${zone.id}&limit=200`,
      );
      for (const a of alerts.items.filter((a) => a.status !== 'resolved'))
        await api.call('POST', `/api/v1/alerts/${a.id}/resolve`);
      await api.call('DELETE', `/api/v1/geofences/${zone.id}`);
    }
    for (const layer of mine(await api.call<Page<Named>>('GET', '/api/v1/gis/layers?limit=200')))
      await api.call('DELETE', `/api/v1/gis/layers/${layer.id}`);
    for (const id of (process.env.E2E_USER_IDS ?? '').split(',').filter(Boolean))
      await api.call('POST', `/api/v1/users/${id}/erase`);
    if (process.env.E2E_SOURCE_ID)
      await api.call('DELETE', `/api/v1/sources/${process.env.E2E_SOURCE_ID}`);
  } finally {
    await api.dispose();
  }
}
