// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryClient } from '../../api/client.ts';
import { setLiveMapView } from '../../stores/map.ts';
import { toggleFollow } from '../../stores/selection.ts';
import { trackStore, useTracks } from '../../stores/tracks.ts';
import { fakeApi, SYSTEM_ADMIN } from '../../test/fakeApi.ts';
import type { WorkspaceTab } from '../../types/tracking.ts';
import { GEOFENCES_KEY } from '../geofences/api.ts';
import { useGeofences } from '../geofences/store.ts';
import { BOOKMARKS_KEY } from '../gis/bookmarks.ts';
import { simulationTick } from '../tracks/simulation.ts';
import { OperationsDrawerContainer } from './OperationsDrawerContainer.tsx';
import { resetClientState } from './session.ts';

beforeEach(() => {
  fakeApi({});
  queryClient.setQueryData(GEOFENCES_KEY, []);
  queryClient.setQueryData(BOOKMARKS_KEY, []);
  useGeofences.setState({ geofences: [] }); // no alerts: a new alert rightly re-renders the feed
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  queryClient.clear();
  resetClientState();
});

// Positive control: a live-track consumer, like the map.
function LiveProbe() {
  return <span>{useTracks((s) => s.assets[0].lat)}</span>;
}

function renderDrawer(tab: WorkspaceTab) {
  const commits = { drawer: 0, live: 0 };
  render(
    <QueryClientProvider client={queryClient}>
      <Profiler id="drawer" onRender={() => commits.drawer++}>
        <OperationsDrawerContainer tab={tab} me={SYSTEM_ADMIN} />
      </Profiler>
      <Profiler id="live" onRender={() => commits.live++}>
        <LiveProbe />
      </Profiler>
    </QueryClientProvider>,
  );
  return commits;
}

// What follow mode does per tick: the map pans to the asset, moveend writes the live view.
function followTicks(n: number) {
  const presence = new Map();
  for (let i = 0; i < n; i++) {
    act(() => {
      simulationTick(presence);
      const { lat, lon } = trackStore.getState().assets[0];
      setLiveMapView({ lat, lon, zoom: 9 });
    });
  }
}

describe('live track tick', () => {
  it.each<WorkspaceTab>(['operations', 'geofences', 'adapters'])(
    're-renders live consumers but not the %s drawer, also in follow mode',
    (tab) => {
      const commits = renderDrawer(tab);
      act(() => toggleFollow(trackStore.getState().assets[0].id));
      const before = { ...commits };
      followTicks(3);
      expect(commits.live).toBe(before.live + 3);
      expect(commits.drawer).toBe(before.drawer);
    },
  );

  it('gis tab: only the current-view line follows the map', () => {
    renderDrawer('gis');
    act(() => toggleFollow(trackStore.getState().assets[0].id));
    followTicks(1);
    const { lat } = trackStore.getState().assets[0];
    expect(screen.getByText(new RegExp(`Current View: ${lat.toFixed(4)}°`))).toBeTruthy();
  });
});
