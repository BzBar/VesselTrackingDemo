import { useEffect, useState } from 'react';
import { apiUrl } from './api.ts';

// Runtime config from the API (SPEC §5.10): the build stays profile-free, the server decides.
export type Profile = 'local' | 'development' | 'enterprise_test' | 'production';
export interface RuntimeConfig {
  profile: Profile | null;
  authMode: 'session' | 'none'; // none: local profile, no login, no user management
  features: Record<string, boolean>;
  version: string | null;
}

const PROFILES: readonly string[] = ['local', 'development', 'enterprise_test', 'production'];
// Unknown profile = no badge: never claim DEV/TEST (or hide it) on a guess.
const FALLBACK: RuntimeConfig = { profile: null, authMode: 'session', features: {}, version: null };

export async function loadRuntimeConfig(fetchFn: typeof fetch = fetch): Promise<RuntimeConfig> {
  try {
    const res = await fetchFn(apiUrl('/api/v1/config/public'));
    if (!res.ok) return FALLBACK;
    const body = (await res.json()) as Partial<RuntimeConfig>;
    return typeof body.profile === 'string' && PROFILES.includes(body.profile)
      ? {
          profile: body.profile,
          authMode: body.authMode === 'none' ? 'none' : 'session',
          features: body.features ?? {},
          version: body.version ?? null,
        }
      : FALLBACK;
  } catch {
    return FALLBACK; // API down: no badge rather than a guess
  }
}

export const profileBadge = (profile: Profile | null): string | null =>
  profile === 'development' ? 'DEV' : profile === 'enterprise_test' ? 'TEST' : null;

export function useRuntimeConfig(): RuntimeConfig {
  const [config, setConfig] = useState(FALLBACK);
  useEffect(() => {
    void loadRuntimeConfig().then(setConfig);
  }, []);
  return config;
}
