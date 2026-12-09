// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ME_KEY, queryClient } from '../../api/client.ts';
import { clearCookies, fakeApi, SYSTEM_ADMIN } from '../../test/fakeApi.ts';
import { resetClientState } from '../layout/session.ts';
import { buildLookup, type VesselType } from './api.ts';
import { ConfigModal } from './ConfigModal.tsx';
import { formatRanges, parseRanges } from './symbols.ts';

const cargo: VesselType = {
  id: 'c1',
  name: 'Cargo',
  ranges: [[70, 79]],
  colour: '#16a34a',
  symbol: 'barge',
};
const tug: VesselType = {
  id: 't1',
  name: 'Tug/Towing',
  ranges: [
    [31, 32],
    [52, 52],
  ],
  colour: '#c026d3',
  symbol: 'ship',
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  clearCookies();
  queryClient.clear();
  resetClientState();
});

function renderModal(extra: Parameters<typeof fakeApi>[0] = {}, onClose = () => undefined) {
  queryClient.setQueryData(ME_KEY, SYSTEM_ADMIN);
  const calls = fakeApi({
    'GET /api/v1/auth/csrf': { body: { csrf_token: 't' } },
    'GET /api/v1/vessel-types': { body: { items: [tug, cargo] } },
    'PUT /api/v1/vessel-types/c1': { body: cargo },
    'DELETE /api/v1/vessel-types/t1': { status: 204 },
    'POST /api/v1/vessel-types': { status: 201, body: cargo },
    'POST /api/v1/vessel-types/reset': { body: { items: [tug, cargo] } },
    ...extra,
  });
  render(
    <QueryClientProvider client={queryClient}>
      <ConfigModal onClose={onClose} />
    </QueryClientProvider>,
  );
  return calls;
}

describe('range text and lookup', () => {
  it('parses "31-32, 52" and refuses junk', () => {
    expect(parseRanges('31-32, 52')).toEqual([
      [31, 32],
      [52, 52],
    ]);
    expect(formatRanges([[31, 32], [52, 52]])).toBe('31-32, 52'); // prettier-ignore
    for (const bad of ['', 'x', '5-', '9-3', '100', '1-2-3'])
      expect(typeof parseRanges(bad)).toBe('string');
  });

  it('maps every code to its rule, unmatched codes to Unknown', () => {
    const unknown: VesselType = { ...cargo, id: 'u', name: 'Unknown', ranges: [[0, 19]] };
    const table = buildLookup([tug, cargo, unknown]);
    expect([table[32]?.name, table[52]?.name, table[79]?.name, table[5]?.name]).toEqual([
      'Tug/Towing', 'Tug/Towing', 'Cargo', 'Unknown',
    ]); // prettier-ignore
    expect(table[60]?.name).toBe('Unknown'); // no rule holds 60
    expect(buildLookup([cargo])[60]).toBeUndefined(); // no Unknown rule either
  });
});

describe('ConfigModal', () => {
  it('is a labelled dialog that Escape closes', async () => {
    const onClose = vi.fn();
    renderModal({}, onClose);
    expect(screen.getByRole('dialog', { name: 'Configuration' })).toBeTruthy();
    expect(await screen.findByLabelText('Code ranges - Cargo')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('saves a valid edit on blur, shows range errors inline and does not send them', async () => {
    const calls = renderModal();
    const ranges = await screen.findByLabelText('Code ranges - Cargo');
    fireEvent.change(ranges, { target: { value: '70-7x' } });
    fireEvent.blur(ranges);
    expect(screen.getByText(/Bad range "70-7x"/)).toBeTruthy();
    expect(calls.some((r) => r.method === 'PUT')).toBe(false);
    fireEvent.change(ranges, { target: { value: '70-79, 95' } });
    fireEvent.blur(ranges);
    await waitFor(() => expect(calls.some((r) => r.method === 'PUT')).toBe(true));
    expect(await calls.find((r) => r.method === 'PUT')!.json()).toEqual({
      name: 'Cargo',
      ranges: [[70, 79], [95, 95]], // prettier-ignore
      colour: '#16a34a',
      symbol: 'barge',
    });
  });

  it('deletes, adds and resets; an overlap refusal from the server is shown', async () => {
    const calls = renderModal();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Tug/Towing' }));
    await waitFor(() => expect(calls.some((r) => r.method === 'DELETE')).toBe(true));

    fireEvent.change(screen.getByLabelText('Name (new type)'), { target: { value: 'New' } });
    fireEvent.change(screen.getByLabelText('Code ranges (new type)'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add vessel type' }));
    await waitFor(() => expect(calls.some((r) => r.method === 'POST')).toBe(true));
    expect(await calls.find((r) => r.method === 'POST')!.json()).toMatchObject({
      name: 'New',
      ranges: [[5, 5]],
      symbol: 'ship',
    });

    vi.stubGlobal('confirm', () => true);
    fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }));
    await waitFor(() => expect(calls.some((r) => r.url.endsWith('/reset'))).toBe(true));
  });

  it('shows the 409 message naming the clashing rule', async () => {
    renderModal({
      'PUT /api/v1/vessel-types/c1': {
        status: 409,
        body: { error: { message: "Codes 31 overlap rule 'Tug/Towing' (31-32, 52)" } },
      },
    });
    const ranges = await screen.findByLabelText('Code ranges - Cargo');
    fireEvent.change(ranges, { target: { value: '31' } });
    fireEvent.blur(ranges);
    expect((await screen.findByRole('alert')).textContent).toContain('Tug/Towing');
  });
});
