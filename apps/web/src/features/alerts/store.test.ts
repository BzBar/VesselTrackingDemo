import { afterEach, describe, expect, it } from 'vitest';
import type { SpatialAlertEvent } from '../../types/tracking.ts';
import {
  acknowledgeAlert,
  acknowledgeAllAlerts,
  recordAlerts,
  resetAlerts,
  useAlerts,
} from './store.ts';

const NOW = Date.parse('2026-01-01T12:00:00Z');
const alert = (id: string, minutesAgo = 0) =>
  ({
    id,
    acknowledged: false,
    timestamp: new Date(NOW - minutesAgo * 60_000).toISOString(),
  }) as SpatialAlertEvent;
const ids = () => useAlerts.getState().alerts.map((a) => a.id);

afterEach(resetAlerts);

describe('alerts store', () => {
  it('puts new alerts first and drops those older than 3 hours', () => {
    recordAlerts([alert('old', 200), alert('a', 10)], NOW);
    recordAlerts([alert('b')], NOW);
    expect(ids()).toEqual(['b', 'a']);
  });

  it('keeps at most 60 alerts', () => {
    recordAlerts(
      Array.from({ length: 70 }, (_, i) => alert(`x${i}`)),
      NOW,
    );
    expect(ids()).toHaveLength(60);
  });

  it('keeps the same list reference when a tick changes nothing', () => {
    recordAlerts([alert('a')], NOW);
    const before = useAlerts.getState().alerts;
    recordAlerts([], NOW);
    expect(useAlerts.getState().alerts).toBe(before);
    recordAlerts([], NOW + 4 * 60 * 60 * 1000);
    expect(ids()).toEqual([]);
  });

  it('acknowledges one or all', () => {
    recordAlerts([alert('a'), alert('b')], NOW);
    acknowledgeAlert('a');
    expect(useAlerts.getState().alerts.map((a) => a.acknowledged)).toEqual([true, false]);
    acknowledgeAllAlerts();
    expect(useAlerts.getState().alerts.every((a) => a.acknowledged)).toBe(true);
  });
});
