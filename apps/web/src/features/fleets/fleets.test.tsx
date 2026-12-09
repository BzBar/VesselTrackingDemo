// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ME_KEY, queryClient } from '../../api/client.ts';
import { applyTracks } from '../../stores/tracks.ts';
import { useFleetFilter } from '../../stores/fleetFilter.ts';
import { clearCookies, fakeApi, SYSTEM_ADMIN } from '../../test/fakeApi.ts';
import type { TrackAsset } from '../../types/tracking.ts';
import { ALERTS_KEY } from '../alerts/api.ts';
import { resetClientState } from '../layout/session.ts';
import { OperationsTab } from '../operations/OperationsTab.tsx';
import { ConfigModal } from '../vesselTypes/ConfigModal.tsx';

const alpha = { id: 'f1', name: 'Alpha', mmsis: ['242424242'] };
const beta = { id: 'f2', name: 'Beta', mmsis: ['242424243', '999999999'] };
const NOW = Date.now();
const vessel = (mmsi: string, name: string, ageMin = 1, oldData = false): TrackAsset => ({
  id: `vessel:${mmsi}`,
  domain: 'vessel',
  identifier: mmsi,
  callsign: mmsi,
  name,
  lat: 10,
  lon: 100,
  speedKts: 5,
  headingDeg: 0,
  altitudeFt: 0,
  navStatus: '',
  destination: '',
  sourceAdapter: 's',
  ts: NOW - ageMin * 60_000,
  oldData,
  trail: [],
});

beforeEach(() => {
  queryClient.setQueryData(ME_KEY, SYSTEM_ADMIN);
  queryClient.setQueryData(ALERTS_KEY, []);
  applyTracks(
    [
      vessel('242424242', 'ALPHA ONE'),
      vessel('242424243', 'BETA ONE'),
      vessel('242424244', 'LONER'),
      vessel('242424245', 'GHOSTLY', 20),
      vessel('242424246', 'FLAGGED', 1, true),
      vessel('242424247', 'GONE', 40),
    ],
    [],
    [],
    true,
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  clearCookies();
  queryClient.clear();
  resetClientState();
});

const wrap = (ui: React.ReactNode) =>
  render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);

describe('left panel filters', () => {
  beforeEach(() => {
    fakeApi({
      'GET /api/v1/fleets': { body: { items: [alpha, beta] } },
      'GET /api/v1/base-stations': { body: { stations: [], updatedAt: null } },
    });
  });
  const names = () => screen.queryAllByRole('button', { name: /kn ·/ }).map((b) => b.textContent);
  const has = (n: string) => screen.queryByText(n) !== null;

  it('Active on: 40-min vessel gone, 20-min and flagged vessels listed; off: 20-min normal', async () => {
    wrap(<OperationsTab canViewAlerts={false} canHandleAlerts={false} />);
    expect(has('ALPHA ONE') && has('GHOSTLY') && has('FLAGGED')).toBe(true);
    expect(has('GONE')).toBe(false);
    expect(screen.getByText('GHOSTLY').closest('button')!.className).toContain('opacity-55');
    expect(screen.getByText('ALPHA ONE').closest('button')!.className).not.toContain('opacity-55');
    fireEvent.click(screen.getByLabelText('Active vessels (15 min)'));
    expect(screen.getByText('GHOSTLY').closest('button')!.className).not.toContain('opacity-55');
    expect(screen.getByText('FLAGGED').closest('button')!.className).toContain('opacity-55');
    expect(names().length).toBe(5);
  });

  it('shows only the chosen fleets (a union), none chosen shows all, and the choice is stored', async () => {
    wrap(<OperationsTab canViewAlerts={false} canHandleAlerts={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Filter by fleet' }));
    const group = await screen.findByRole('group', { name: 'Filter by fleet' });
    fireEvent.click(await within(group).findByLabelText(/Alpha/));
    expect(has('ALPHA ONE')).toBe(true);
    expect(has('BETA ONE') || has('LONER')).toBe(false);
    fireEvent.click(within(group).getByLabelText(/Beta/));
    expect(has('ALPHA ONE') && has('BETA ONE')).toBe(true);
    expect(has('LONER')).toBe(false);
    expect(useFleetFilter.getState().fleetIds).toEqual(['f1', 'f2']);
    fireEvent.click(within(group).getByText('Show all fleets'));
    expect(has('LONER')).toBe(true);
  });
});

describe('ConfigModal fleets section', () => {
  it('lists fleets with live names and "not seen yet", adds one, shows server 409', async () => {
    const calls = fakeApi({
      'GET /api/v1/auth/csrf': { body: { csrf_token: 't' } },
      'GET /api/v1/vessel-types': { body: { items: [] } },
      'GET /api/v1/fleets': { body: { items: [beta] } },
      'POST /api/v1/fleets': { status: 409, body: { error: { message: 'A fleet with this name already exists' } } },
    }); // prettier-ignore
    wrap(<ConfigModal onClose={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'Fleets' }));
    expect(await screen.findByText('BETA ONE')).toBeTruthy(); // live name of 242424243
    expect(screen.getByText('1 not seen yet')).toBeTruthy(); // 999999999
    expect(screen.getByText('2 AIS IDs')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Fleet name (new fleet)'), {
      target: { value: 'Gamma' },
    });
    const text = screen.getByLabelText('AIS IDs (new fleet)');
    fireEvent.change(text, { target: { value: '12345' } });
    expect(screen.getByText(/Not a 9-digit MMSI: 12345/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add fleet' }));
    expect(calls.some((r) => r.method === 'POST')).toBe(false); // invalid: nothing sent
    fireEvent.change(text, { target: { value: '242424242, 242424244\n242424242' } });
    expect(screen.getAllByText('2 AIS IDs')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Add fleet' }));
    await waitFor(() => expect(calls.some((r) => r.method === 'POST')).toBe(true));
    expect(await calls.find((r) => r.method === 'POST')!.json()).toEqual({
      name: 'Gamma',
      mmsis: ['242424242', '242424244'],
    });
    expect((await screen.findByRole('alert')).textContent).toContain('already exists');
  });
});
