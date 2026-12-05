// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { queryClient } from '../../api/client.ts';
import { geometryDrawn, useUi } from '../../stores/ui.ts';
import { clearCookies, fakeApi } from '../../test/fakeApi.ts';
import { resetClientState } from '../layout/session.ts';
import { GEOFENCES_KEY } from './api.ts';
import { GeofenceModalContainer } from './GeofenceModalContainer.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  clearCookies();
  queryClient.clear();
  resetClientState();
});

describe('GeofenceModalContainer', () => {
  it('keeps the form open with the server 422 message, then saves', async () => {
    let status = 422;
    const calls = fakeApi({
      'GET /api/v1/auth/csrf': { body: { csrf_token: 't' } },
      'GET /api/v1/geofences': { body: { items: [], total: 0, limit: 200, offset: 0 } },
      'POST /api/v1/geofences': () => ({
        status,
        body: {
          error: {
            code: 'validation_error',
            message: 'geometry: invalid polygon (Self-intersection)',
          },
        },
      }),
    });
    queryClient.setQueryData(GEOFENCES_KEY, []);
    geometryDrawn({ kind: 'circle', center: [9, 101], radiusNm: 5 });
    render(
      <QueryClientProvider client={queryClient}>
        <GeofenceModalContainer />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save Rule' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'geometry: invalid polygon (Self-intersection)',
    );
    expect(useUi.getState().draftGeometry).not.toBeNull();
    expect(queryClient.getQueryData(GEOFENCES_KEY)).toEqual([]); // optimistic insert rolled back

    status = 201;
    fireEvent.click(screen.getByRole('button', { name: 'Save Rule' }));
    await waitFor(() => expect(useUi.getState().draftGeometry).toBeNull());
    expect(useUi.getState().activeTab).toBe('geofences');
    const post = calls.filter((r) => r.method === 'POST').at(-1)!;
    const body = await post.json();
    expect(body).toMatchObject({ geometry: { kind: 'circle', radiusNm: 5 }, source: 'drawn' });
    expect(body).not.toHaveProperty('id');
  });

  it('is a keyboard dialog: focus inside, Tab wraps, Escape closes and returns focus', async () => {
    fakeApi({ 'GET /api/v1/geofences': { body: { items: [], total: 0, limit: 200, offset: 0 } } });
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    geometryDrawn({ kind: 'circle', center: [9, 101], radiusNm: 5 });
    render(
      <QueryClientProvider client={queryClient}>
        <GeofenceModalContainer />
      </QueryClientProvider>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Configure New Geofence Rule' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    const save = screen.getByRole('button', { name: 'Save Rule' });
    save.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(save);
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(useUi.getState().draftGeometry).toBeNull());
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});
