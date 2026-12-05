// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import i18n, { applyLocale, detectLocale, formatDateTime, formatNumber } from './index.ts';

afterEach(async () => {
  vi.unstubAllGlobals();
  localStorage.clear();
  await i18n.changeLanguage('en');
});

const browser = (languages: string[]) => vi.stubGlobal('navigator', { ...navigator, languages });

describe('detectLocale', () => {
  it('prefers the language saved on this browser', () => {
    browser(['en-US']);
    localStorage.setItem('vtc.locale', 'th');
    expect(detectLocale()).toBe('th');
  });

  it('ignores an unknown saved value and uses the browser language', () => {
    browser(['fr-FR', 'en-GB']);
    localStorage.setItem('vtc.locale', 'fr');
    expect(detectLocale()).toBe('en');
  });

  it('defaults to Thai when nothing matches', () => {
    browser(['de-DE']);
    expect(detectLocale()).toBe('th');
  });
});

describe('applyLocale', () => {
  it('switches the language, the html lang and remembers it', () => {
    applyLocale('th');
    expect(i18n.language).toBe('th');
    expect(document.documentElement.lang).toBe('th');
    expect(localStorage.getItem('vtc.locale')).toBe('th');
    expect(i18n.t('signOut')).toBe('ออกจากระบบ');
  });

  it('ignores a missing or unknown server value', () => {
    applyLocale(null);
    applyLocale('fr');
    expect(i18n.language).toBe('en');
    expect(localStorage.getItem('vtc.locale')).toBeNull();
  });
});

describe('Intl formatting', () => {
  const jan15 = Date.UTC(2026, 0, 15, 13, 5);
  const utc = { dateStyle: 'medium', timeZone: 'UTC' } as const;

  it('uses Thai month names with the Gregorian year in Thai', async () => {
    await i18n.changeLanguage('th');
    expect(formatDateTime(jan15, utc)).toBe('15 ม.ค. 2026');
  });

  it('uses English in English', () => {
    expect(formatDateTime(jan15, utc)).toBe('Jan 15, 2026');
    expect(formatNumber(12345.6)).toBe('12,345.6');
  });
});
