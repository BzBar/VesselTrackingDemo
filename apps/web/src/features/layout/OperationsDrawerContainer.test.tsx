// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { useTracks } from '../../stores/tracks.ts';
import { useGeofences } from '../geofences/store.ts';
import { simulationTick } from '../tracks/simulation.ts';
import { OperationsDrawerContainer } from './OperationsDrawerContainer.tsx';
import { resetClientState } from './session.ts';

afterEach(() => {
  cleanup();
  resetClientState();
});

// Positive control: a live-track consumer, like the map.
function LiveProbe() {
  return <span>{useTracks((s) => s.assets[0].lat)}</span>;
}

describe('live track tick', () => {
  it('re-renders live consumers but not the operations drawer', () => {
    useGeofences.setState({ geofences: [] }); // no alerts: a new alert rightly re-renders the feed
    const commits = { drawer: 0, live: 0 };
    render(
      <>
        <Profiler id="drawer" onRender={() => commits.drawer++}>
          <OperationsDrawerContainer tab="operations" canHandleAlerts />
        </Profiler>
        <Profiler id="live" onRender={() => commits.live++}>
          <LiveProbe />
        </Profiler>
      </>,
    );
    const before = { ...commits };
    const presence = new Map();
    for (let i = 0; i < 3; i++) act(() => simulationTick(presence));
    expect(commits.live).toBe(before.live + 3);
    expect(commits.drawer).toBe(before.drawer);
  });
});
