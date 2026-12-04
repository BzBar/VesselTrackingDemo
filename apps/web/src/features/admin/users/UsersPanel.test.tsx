// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { queryClient } from '../../../api/client.ts';
import { clearCookies, fakeApi, ME } from '../../../test/fakeApi.ts';
import { UsersPanel } from './UsersPanel.tsx';

const user = (id: string, email: string) => ({
  id,
  email,
  display_name: email.split('@')[0],
  status: 'active',
  auth_provider: 'local',
  roles: ['system_admin'],
  created_at: '',
  last_login_at: null,
});
const OTHER = '00000000-0000-0000-0000-000000000002';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearCookies();
  queryClient.clear();
});

async function renderPanel() {
  const calls = fakeApi({
    'GET /api/v1/users': {
      body: {
        items: [user(ME.id, 'me@vtc.test'), user(OTHER, 'other@vtc.test')],
        total: 2,
        limit: 200,
        offset: 0,
      },
    },
    'GET /api/v1/auth/csrf': { body: { csrf_token: 't' } },
    [`PATCH /api/v1/users/${OTHER}`]: { body: user(OTHER, 'other@vtc.test') },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <UsersPanel currentUserId={ME.id} />
    </QueryClientProvider>,
  );
  const row = (email: string) => within(screen.getByText(email).parentElement!);
  await screen.findByText('me@vtc.test');
  return { calls, row };
}

describe('UsersPanel', () => {
  it('cannot disable yourself or drop your own system_admin', async () => {
    const { row } = await renderPanel();
    const own = row('me@vtc.test');
    expect((own.getByRole('button', { name: /disable/i }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((own.getByLabelText('system_admin') as HTMLInputElement).disabled).toBe(true);
    expect((own.getByRole('button', { name: /erase/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('asks before disabling another user', async () => {
    const { calls, row } = await renderPanel();
    const confirm = vi
      .spyOn(window, 'confirm')
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const disable = row('other@vtc.test').getByRole('button', { name: /disable/i });
    fireEvent.click(disable);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(calls.some((r) => r.method === 'PATCH')).toBe(false);
    fireEvent.click(disable);
    await vi.waitFor(() => expect(calls.some((r) => r.method === 'PATCH')).toBe(true));
  });
});
