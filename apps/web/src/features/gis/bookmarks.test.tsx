// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { queryClient } from '../../api/client.ts';
import { useMapStore } from '../../stores/map.ts';
import { clearCookies, fakeApi, VIEWER } from '../../test/fakeApi.ts';
import { ServerSync } from '../layout/ServerSync.tsx';
import { resetClientState } from '../layout/session.ts';
import { LEGACY_BOOKMARKS_KEY, legacyBookmarks } from './bookmarks.ts';

const SERVER = { id: 'b1', label: 'Gulf Offshore', center: [9.15, 101.25], zoom: 7, shared: true };
const page = (items: unknown[]) => ({ items, total: items.length, limit: 200, offset: 0 });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  clearCookies();
  queryClient.clear();
  window.localStorage.clear();
  resetClientState();
});

describe('legacy localStorage bookmarks', () => {
  it('keeps only well-formed entries', () => {
    const good = { id: 'x', label: 'X', center: [1, 2], zoom: 5 };
    expect(legacyBookmarks(JSON.stringify([good, { id: 'bad' }, null]))).toEqual([good]);
    expect(legacyBookmarks('{nope')).toEqual([]);
  });

  it('are imported once as personal bookmarks, then the key is removed', async () => {
    const rig = { id: 'ext-1', label: 'Rig', center: [9.5, 101.5], zoom: 8.6 };
    window.localStorage.setItem(
      LEGACY_BOOKMARKS_KEY,
      JSON.stringify([{ ...SERVER, id: 'gulf_offshore' }, rig]), // the preset is already shared
    );
    const items: unknown[] = [SERVER];
    const calls = fakeApi({
      'GET /api/v1/auth/csrf': { body: { csrf_token: 't' } },
      'GET /api/v1/bookmarks': () => ({ body: page(items) }),
      'POST /api/v1/bookmarks': () => {
        items.push({ id: 'b2', label: 'Rig', center: [9.5, 101.5], zoom: 9, shared: false });
        return { status: 201, body: items.at(-1) };
      },
    });
    const ui = (
      <QueryClientProvider client={queryClient}>
        <ServerSync me={VIEWER} />
      </QueryClientProvider>
    );
    const view = render(ui);
    await waitFor(() => expect(window.localStorage.getItem(LEGACY_BOOKMARKS_KEY)).toBeNull());
    await waitFor(() => expect(useMapStore.getState().extentBookmarks).toHaveLength(2));
    view.rerender(ui);
    await queryClient.refetchQueries();
    const posts = calls.filter((r) => r.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(await posts[0].json()).toEqual({
      label: 'Rig',
      center: [9.5, 101.5],
      zoom: 9,
      shared: false,
    });
  });
});
