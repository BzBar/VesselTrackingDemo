import { describe, expect, it, vi } from 'vitest';
import { loadRuntimeConfig, profileBadge } from './runtimeConfig.ts';

const respond = (body: unknown, status = 200) =>
  vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));

describe('loadRuntimeConfig', () => {
  it('returns the config served by /api/v1/config/public', async () => {
    const body = {
      profile: 'enterprise_test',
      authMode: 'session',
      features: { simulator: true },
      version: 'abc1234',
    };
    const fetchFn = respond(body);
    expect(await loadRuntimeConfig(fetchFn)).toEqual(body);
    expect(fetchFn).toHaveBeenCalledWith('/api/v1/config/public');
  });

  it('falls back when the endpoint is unreachable', async () => {
    const fetchFn = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await loadRuntimeConfig(fetchFn)).toEqual({
      profile: null,
      authMode: 'session',
      features: {},
      version: null,
    });
  });

  it('falls back on a non-2xx response', async () => {
    expect((await loadRuntimeConfig(respond({ error: 'nope' }, 404))).profile).toBeNull();
  });

  it('reports authMode none from the local profile', async () => {
    const fetchFn = respond({ profile: 'local', authMode: 'none', features: {}, version: '1' });
    expect(await loadRuntimeConfig(fetchFn)).toMatchObject({ profile: 'local', authMode: 'none' });
  });

  it('falls back on an unknown profile', async () => {
    const fetchFn = respond({ profile: 'staging', features: {}, version: '1' });
    expect((await loadRuntimeConfig(fetchFn)).profile).toBeNull();
  });
});

describe('profileBadge', () => {
  it('labels non-production profiles and hides production or unknown', () => {
    expect(profileBadge('development')).toBe('DEV');
    expect(profileBadge('enterprise_test')).toBe('TEST');
    expect(profileBadge('production')).toBeNull();
    expect(profileBadge(null)).toBeNull();
  });
});
