// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearCookies, fakeApi } from '../test/fakeApi.ts';
import { api, ApiError, call, ME_KEY, queryClient } from './client.ts';

afterEach(() => {
  vi.unstubAllGlobals();
  clearCookies();
  queryClient.clear();
});

describe('api client', () => {
  it('sends the vtc_csrf cookie as X-CSRF-Token on POST', async () => {
    document.cookie = 'vtc_csrf=tok-from-cookie; path=/';
    const calls = fakeApi({ 'POST /api/v1/auth/logout': { status: 204 } });
    await call(api.POST('/api/v1/auth/logout'));
    expect(calls.map((r) => r.url.replace(location.origin, ''))).toEqual(['/api/v1/auth/logout']);
    expect(calls[0].headers.get('X-CSRF-Token')).toBe('tok-from-cookie');
  });

  it('fetches a CSRF token first when the cookie is missing', async () => {
    const calls = fakeApi({
      'GET /api/v1/auth/csrf': { body: { csrf_token: 'fresh' } },
      'POST /api/v1/auth/logout': { status: 204 },
    });
    await call(api.POST('/api/v1/auth/logout'));
    expect(calls.map((r) => new URL(r.url).pathname)).toEqual([
      '/api/v1/auth/csrf',
      '/api/v1/auth/logout',
    ]);
    expect(calls[1].headers.get('X-CSRF-Token')).toBe('fresh');
  });

  it('sends no CSRF header on GET', async () => {
    document.cookie = 'vtc_csrf=tok; path=/';
    const calls = fakeApi({ 'GET /api/v1/weather/wind': { body: {} } });
    await call(api.GET('/api/v1/weather/wind'));
    expect(calls[0].headers.get('X-CSRF-Token')).toBeNull();
  });

  it('turns any 401 into signed-out and raises the server message', async () => {
    queryClient.setQueryData(ME_KEY, { id: 'x' });
    fakeApi({
      'GET /api/v1/weather/wind': {
        status: 401,
        body: { error: { message: 'Not authenticated' } },
      },
    });
    const err = await call(api.GET('/api/v1/weather/wind')).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).message).toBe('Not authenticated');
    expect(queryClient.getQueryData(ME_KEY)).toBeNull();
  });
});
