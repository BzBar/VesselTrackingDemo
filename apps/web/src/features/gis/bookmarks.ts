import { queryOptions, useMutation } from '@tanstack/react-query';
import { api, ApiError, call, queryClient } from '../../api/client.ts';
import { optimistic } from '../../api/optimistic.ts';
import { SECTOR_PRESETS } from '../../data/thailandFleetSeed.ts';
import type { ExtentBookmark } from '../../types/tracking.ts';
import { sessionGuard } from '../layout/session.ts';

// Where bookmarks lived before the API (T-303 imports them once, then removes the key).
export const LEGACY_BOOKMARKS_KEY = 'vessel_tracking_extent_bookmarks_v1';
export const BOOKMARKS_KEY = ['bookmarks'];

export const bookmarksQuery = queryOptions({
  queryKey: BOOKMARKS_KEY,
  // Own personal + shared. shortcut: first 200 only (API page max).
  queryFn: async () =>
    (await call(api.GET('/api/v1/bookmarks', { params: { query: { limit: 200 } } })))
      .items as ExtentBookmark[],
});

const body = (b: ExtentBookmark, shared = Boolean(b.shared)) => ({
  label: b.label.trim().slice(0, 200),
  center: b.center,
  zoom: Math.min(22, Math.max(0, Math.round(b.zoom))), // the API stores whole zoom levels
  shared,
});
const path = (id: string) => ({ params: { path: { bookmark_id: id } } });
const post = (b: ExtentBookmark, shared?: boolean) =>
  call(api.POST('/api/v1/bookmarks', { body: body(b, shared) }));

export const useCreateBookmark = () =>
  useMutation({
    mutationFn: (b: ExtentBookmark) => post(b),
    ...optimistic<ExtentBookmark, ExtentBookmark>(BOOKMARKS_KEY, (bs, b) => [...bs, b]),
  });

export const useRenameBookmark = () =>
  useMutation({
    mutationFn: (b: ExtentBookmark) =>
      call(api.PUT('/api/v1/bookmarks/{bookmark_id}', { ...path(b.id), body: body(b) })),
    ...optimistic<ExtentBookmark, ExtentBookmark>(BOOKMARKS_KEY, (bs, b) =>
      bs.map((x) => (x.id === b.id ? b : x)),
    ),
  });

export const useDeleteBookmark = () =>
  useMutation({
    mutationFn: (id: string) => call(api.DELETE('/api/v1/bookmarks/{bookmark_id}', path(id))),
    ...optimistic<ExtentBookmark, string>(BOOKMARKS_KEY, (bs, id) => bs.filter((b) => b.id !== id)),
  });

const same = (a: ExtentBookmark, b: ExtentBookmark) =>
  a.label.trim() === b.label &&
  a.center[0] === b.center[0] &&
  a.center[1] === b.center[1] &&
  Math.round(a.zoom) === b.zoom;

// Creates each bookmark not on the server yet (same label, centre and zoom) as personal.
// Content match, not ids: a rerun after a partial failure never duplicates.
async function createMissing(wanted: ExtentBookmark[], existing: ExtentBookmark[]) {
  const current = sessionGuard();
  for (const b of wanted.filter((w) => !existing.some((e) => same(w, e)))) {
    if (!current()) return false;
    try {
      await post(b, false);
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 422)) throw err; // skip what the API rejects
    }
  }
  if (current()) void queryClient.invalidateQueries({ queryKey: BOOKMARKS_KEY });
  return current();
}

export const useRestoreDefaultBookmarks = () =>
  useMutation({
    mutationFn: (existing: ExtentBookmark[]) => createMissing(SECTOR_PRESETS, existing),
  });

// localStorage is untrusted input: keep only well-formed bookmarks.
export function legacyBookmarks(raw: string): ExtentBookmark[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is ExtentBookmark => {
      const obj = (item ?? {}) as Partial<ExtentBookmark>;
      return (
        typeof obj.label === 'string' &&
        obj.label.trim().length > 0 &&
        Array.isArray(obj.center) &&
        obj.center.length === 2 &&
        obj.center.every((n) => typeof n === 'number' && Number.isFinite(n)) &&
        typeof obj.zoom === 'number' &&
        Number.isFinite(obj.zoom)
      );
    });
  } catch {
    return [];
  }
}

let importing = false;

// One-time move of this browser's pre-API bookmarks into the signed-in user's personal ones.
// The key is removed only after every bookmark is on the server; a failure retries next load.
export async function importLegacyBookmarks(existing: ExtentBookmark[]) {
  const raw = window.localStorage.getItem(LEGACY_BOOKMARKS_KEY);
  if (raw === null || importing) return;
  importing = true;
  try {
    if (await createMissing(legacyBookmarks(raw), existing)) {
      window.localStorage.removeItem(LEGACY_BOOKMARKS_KEY);
    }
  } finally {
    importing = false;
  }
}
