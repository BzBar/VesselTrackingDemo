import { afterEach, describe, expect, it } from 'vitest';
import type { ManagedApiSource } from '../../types/tracking.ts';
import {
  addManagedSource,
  removeManagedApi,
  resetSources,
  toggleManagedApi,
  upsertManagedSource,
  useSources,
} from './store.ts';

const source = (over: Partial<ManagedApiSource> = {}) =>
  ({
    id: 's1',
    alias: 'A',
    enabled: true,
    tracks: [],
    lastSyncedAt: 't0',
    ...over,
  }) as ManagedApiSource;
const apis = () => useSources.getState().managedApis;

afterEach(resetSources);

describe('sources store', () => {
  it('re-adding a preset refreshes data and re-enables it, keeping its alias', () => {
    addManagedSource(source());
    toggleManagedApi('s1');
    upsertManagedSource(source({ alias: 'B', lastSyncedAt: 't1' }));
    expect(apis()).toEqual([source({ lastSyncedAt: 't1' })]);
  });

  it('adds newest first and removes', () => {
    upsertManagedSource(source());
    addManagedSource(source({ id: 's2' }));
    removeManagedApi('s1');
    expect(apis().map((m) => m.id)).toEqual(['s2']);
  });
});
