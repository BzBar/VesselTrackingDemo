import { describe, expect, it } from 'vitest';
import { ACTIVE_MS, GONE_MS, NO_FILTER, presence } from './activity.ts';

const NOW = 1_000_000_000_000;
const v = (ageMs: number, oldData = false) => ({
  domain: 'vessel' as const,
  identifier: '242424242',
  ts: NOW - ageMs,
  oldData,
});
const active = { mmsis: null, activeOnly: true };

describe('presence (Active vessels filter)', () => {
  it('on: <= 15 min normal, 15-30 min ghost, > 30 min gone', () => {
    expect(presence(v(ACTIVE_MS), active, NOW)).toBe('normal');
    expect(presence(v(ACTIVE_MS + 1), active, NOW)).toBe('ghost');
    expect(presence(v(GONE_MS), active, NOW)).toBe('ghost');
    expect(presence(v(GONE_MS + 1), active, NOW)).toBeNull();
  });

  it('off: everything up to 30 min is normal', () => {
    expect(presence(v(ACTIVE_MS + 1), NO_FILTER, NOW)).toBe('normal');
    expect(presence(v(GONE_MS), NO_FILTER, NOW)).toBe('normal');
    expect(presence(v(GONE_MS + 1), NO_FILTER, NOW)).toBeNull();
  });

  it('flagged old data is always a ghost, a track without a time is normal', () => {
    expect(presence(v(1000, true), NO_FILTER, NOW)).toBe('ghost');
    expect(presence(v(1000, true), active, NOW)).toBe('ghost');
    expect(presence({ ...v(0), ts: undefined }, active, NOW)).toBe('normal');
  });

  it('fleets: only listed MMSIs show; several fleets are a union; none selected shows all', () => {
    const one = { mmsis: new Set(['242424242']), activeOnly: false };
    expect(presence(v(0), one, NOW)).toBe('normal');
    expect(presence({ ...v(0), identifier: '111222333' }, one, NOW)).toBeNull();
    expect(presence({ ...v(0), domain: 'helicopter' as never }, one, NOW)).toBeNull();
    expect(presence({ ...v(0), identifier: '111222333' }, NO_FILTER, NOW)).toBe('normal');
  });
});
