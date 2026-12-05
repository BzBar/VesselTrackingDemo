import type { FullConfig } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { apiSession, credentials, ROLE_USERS, runPrefix } from './support.ts';

export function target(config: FullConfig): [string, boolean] {
  const { baseURL, ignoreHTTPSErrors } = config.projects[0].use;
  return [baseURL ?? '', ignoreHTTPSErrors ?? false];
}

// As the bootstrapped admin (vtc-admin): one user per other role with a random password, and a
// seed-fleet simulator source. Values reach the workers and teardown through process.env only.
export default async function globalSetup(config: FullConfig): Promise<void> {
  const admin = credentials('ADMIN');
  const api = await apiSession(...target(config), admin.email, admin.password);
  process.env.E2E_RUN = randomBytes(4).toString('hex');
  try {
    const source = await api.call<{ id: string }>('POST', '/api/v1/sources', {
      alias: `${runPrefix()} simulator`,
      adapter_kind: 'simulator',
      domain: 'vessel',
      config: { mode: 'seed' },
      enabled: true,
    });
    process.env.E2E_SOURCE_ID = source.id;
    const ids: string[] = [];
    for (const [env, role] of Object.entries(ROLE_USERS)) {
      const email = `${runPrefix()}-${role.replace('_', '-')}@vtc.test`;
      const password = randomBytes(24).toString('base64url');
      const user = await api.call<{ id: string }>('POST', '/api/v1/users', {
        email,
        display_name: `E2E ${role}`,
        password,
        roles: [role],
      });
      ids.push(user.id);
      process.env.E2E_USER_IDS = ids.join(',');
      process.env[`E2E_${env}_EMAIL`] = email;
      process.env[`E2E_${env}_PASSWORD`] = password;
    }
  } finally {
    await api.dispose();
  }
}
