// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import i18n, { formatDateTime, formatNumber, formatTime, resources } from './index.ts';

describe('English only', () => {
  it('ships English resources and no other language', () => {
    expect(Object.keys(resources)).toEqual(['en']);
    expect(i18n.language).toBe('en');
    expect(i18n.t('signOut')).toBe('Sign out');
  });
});

describe('Intl formatting', () => {
  const jan15 = Date.UTC(2026, 0, 15, 13, 5);
  const utc = { dateStyle: 'medium', timeZone: 'UTC' } as const;

  it('shows times in Bangkok whatever the browser zone (18:49:28Z is 01:49:28 the next day)', () => {
    const report = Date.UTC(2026, 11, 9, 18, 49, 28);
    expect(
      formatDateTime(report, { dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23' }),
    ).toBe('12/10/26, 01:49:28');
    expect(formatTime(report, { hour12: false })).toBe('01:49:28');
  });

  it('uses English', () => {
    expect(formatDateTime(jan15, utc)).toBe('Jan 15, 2026');
    expect(formatNumber(12345.6)).toBe('12,345.6');
  });
});
