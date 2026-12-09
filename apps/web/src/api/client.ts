import { QueryClient } from '@tanstack/react-query';
import createClient, { type Middleware } from 'openapi-fetch';
import i18n from '../i18n/index.ts';
import { apiUrl } from '../utils/api.ts';
import type { paths } from './schema';

// Typed client for the FastAPI /api/v1 contract (schema.d.ts: `make gen-client`).
// The session lives in an HttpOnly cookie: no token is ever held in JS.
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
export const ME_KEY = ['auth', 'me'] as const;

export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

// Signed out: keep the observed `me` entry (set to null, Root shows the login page) and drop
// every other cached server answer. clear() would orphan Root's observer of `me`.
export function signOut(): void {
  queryClient.setQueryData(ME_KEY, null);
  queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== ME_KEY[0] });
}

const csrfCookie = (): string | undefined =>
  document.cookie.match(/(?:^|;\s*)vtc_csrf=([^;]+)/)?.[1];

// Double-submit CSRF (auth.py): mirror the readable vtc_csrf cookie into X-CSRF-Token.
const csrf: Middleware = {
  async onRequest({ request }) {
    if (SAFE_METHODS.has(request.method)) return request;
    let token = csrfCookie();
    if (!token) {
      const res = await fetch(apiUrl('/api/v1/auth/csrf'), { credentials: 'include' });
      token = ((await res.json()) as { csrf_token: string }).csrf_token;
    }
    request.headers.set('X-CSRF-Token', token);
    return request;
  },
  // Session gone (expired, logged out elsewhere, user disabled): back to the login page.
  onResponse({ response }) {
    if (response.status === 401) signOut();
    return response;
  },
};

export const api = createClient<paths>({
  baseUrl: apiUrl('') || window.location.origin,
  credentials: 'include',
  fetch: (request) => fetch(request), // late-bound global: tests stub it
});
api.use(csrf);

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfter: string | null = null,
  ) {
    super(message);
  }
}

// openapi-fetch result -> data, or ApiError with the server's {error: {message}} text.
export async function call<T>(
  pending: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  const { data, error, response } = await pending;
  if (response.ok) return data as T;
  const message =
    (error as { error?: { message?: string } } | undefined)?.error?.message ??
    i18n.t('errors.failedStatus', { status: response.status });
  throw new ApiError(response.status, message, response.headers.get('Retry-After'));
}

// Any failure -> text for the UI. 409/422 (and upstream 502/504) carry the server's field-level
// message; the generic codes get a sentence. Non-API errors (e.g. a bad .shp) keep their message.
export function readableError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 403) return i18n.t('errors.forbidden');
    if (err.status === 404) return i18n.t('errors.notFound');
    if (err.status === 413) return i18n.t('errors.tooLarge');
    if (err.status === 429)
      return err.retryAfter
        ? i18n.t('errors.tooManyIn', { seconds: err.retryAfter })
        : i18n.t('errors.tooManyLater');
    if (err.status === 500) return i18n.t('errors.server');
    return err.message; // server's field-level text (English; API messages are not localised)
  }
  if (err instanceof TypeError) return i18n.t('errors.unreachable');
  return err instanceof Error ? err.message : i18n.t('errors.failed');
}
