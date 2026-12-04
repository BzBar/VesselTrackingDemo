import { create } from 'zustand';
import type { SpatialAlertEvent } from '../../types/tracking.ts';

const WINDOW_MS = 3 * 60 * 60 * 1000;
const MAX_ALERTS = 60;

export const useAlerts = create<{ alerts: SpatialAlertEvent[] }>()(() => ({ alerts: [] }));
export const resetAlerts = () => useAlerts.setState({ alerts: [] }, true);

// Newest first, last 3 hours, at most 60. Unchanged list keeps its reference (no re-render).
export function recordAlerts(triggered: SpatialAlertEvent[], nowMs: number) {
  const fresh = (a: SpatialAlertEvent) => new Date(a.timestamp).getTime() >= nowMs - WINDOW_MS;
  useAlerts.setState((s) => {
    const next = [...triggered, ...s.alerts].filter(fresh).slice(0, MAX_ALERTS);
    return triggered.length === 0 && next.length === s.alerts.length ? s : { alerts: next };
  });
}

export const acknowledgeAlert = (id: string) =>
  useAlerts.setState((s) => ({
    alerts: s.alerts.map((a) => (a.id === id ? { ...a, acknowledged: true } : a)),
  }));
export const acknowledgeAllAlerts = () =>
  useAlerts.setState((s) => ({ alerts: s.alerts.map((a) => ({ ...a, acknowledged: true })) }));
