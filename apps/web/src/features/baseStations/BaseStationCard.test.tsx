// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { queryClient } from '../../api/client.ts';
import { clearCookies, fakeApi } from '../../test/fakeApi.ts';
import { BaseStationCard } from './BaseStationCard.tsx';

const st = (id: string, name: string, status: string, ageMins: number) => ({
  id,
  name,
  status,
  ageMins,
  lastUpdate: '2026-12-09T22:05:59+00:00',
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  clearCookies();
  queryClient.clear();
});

const renderCard = () =>
  render(
    <QueryClientProvider client={queryClient}>
      <BaseStationCard />
    </QueryClientProvider>,
  );

describe('BaseStationCard', () => {
  it('lists dots and names, summarises and shows the Bangkok time in the tooltip', async () => {
    fakeApi({
      'GET /api/v1/base-stations': {
        body: {
          stations: [
            st('1', 'MAWC', 'green', 1),
            st('2', 'MGWJ', 'yellow', 277),
            st('3', 'X', 'red', 3),
          ],
          updatedAt: '2026-12-09T22:06:00+00:00',
        },
      },
    });
    renderCard();
    expect(await screen.findByText('MAWC')).toBeTruthy();
    expect(screen.getByText('1 ok · 1 late · 1 bad')).toBeTruthy();
    expect(screen.getAllByRole('img').map((e) => e.getAttribute('aria-label'))).toEqual([
      'OK',
      'Late',
      'Bad',
    ]);
    const tip = screen.getByText('MGWJ').closest('li')?.getAttribute('title');
    expect(tip).toContain('10 Dec 2026, 05:05:59'); // 22:05:59 UTC is 05:05:59 in Bangkok
    expect(tip).toContain('277 min ago');
  });

  it('shows the empty state without a source', async () => {
    fakeApi({ 'GET /api/v1/base-stations': { body: { stations: [], updatedAt: null } } });
    renderCard();
    expect(await screen.findByText('No base station source configured')).toBeTruthy();
  });
});
