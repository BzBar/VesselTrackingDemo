import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import enAdmin from './en/admin.json';
import enCommon from './en/common.json';
import enMap from './en/map.json';
import enOps from './en/ops.json';
import thAdmin from './th/admin.json';
import thCommon from './th/common.json';
import thMap from './th/map.json';
import thOps from './th/ops.json';

// UI text, TH/EN (FR-11). Domain codes (MMSI, ICAO24, callsigns) and feed data are never
// translated. English is the fallback for a key missing in Thai.
export const LOCALES = ['th', 'en'] as const;
export type Locale = (typeof LOCALES)[number];
export const resources = {
  en: { common: enCommon, map: enMap, ops: enOps, admin: enAdmin },
  th: { common: thCommon, map: thMap, ops: thOps, admin: thAdmin },
} as const;

const STORAGE_KEY = 'vtc.locale';
const isLocale = (value: unknown): value is Locale => LOCALES.includes(value as Locale);

function stored(): string | null {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    return null; // storage blocked (privacy mode): fall through to the browser language
  }
}

// Start-up language: localStorage, then the browser languages, then Thai (Thai-first users).
// The signed-in user's server preference (users.locale) wins once /me loads: see applyLocale.
export function detectLocale(): Locale {
  const saved = stored();
  if (isLocale(saved)) return saved;
  const browser = (globalThis.navigator?.languages ?? []).map((l) => l.slice(0, 2).toLowerCase());
  return browser.find(isLocale) ?? 'th';
}

// Switch the UI language and remember it on this browser (also before sign-in).
export function applyLocale(locale: string | null | undefined): void {
  if (!isLocale(locale)) return;
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, locale);
  } catch {
    // storage blocked: the language still switches for this page
  }
  if (i18n.language !== locale) void i18n.changeLanguage(locale);
}

i18n.on('languageChanged', (lng) => {
  if (typeof document !== 'undefined') document.documentElement.lang = lng;
});

void i18n.use(initReactI18next).init({
  resources,
  lng: detectLocale(),
  fallbackLng: 'en',
  ns: ['common', 'map', 'ops', 'admin'],
  defaultNS: 'common',
  interpolation: { escapeValue: false }, // React escapes
  initAsync: false,
});

// Intl with the active language. Thai uses the Gregorian calendar (-u-ca-gregory): feeds, logs
// and other systems report Gregorian years; SPEC FR-11 asks for TH/EN text, not a calendar.
export const intlLocale = (): string => (i18n.language === 'th' ? 'th-TH-u-ca-gregory' : 'en');
export const formatNumber = (n: number, options?: Intl.NumberFormatOptions): string =>
  new Intl.NumberFormat(intlLocale(), options).format(n);
export const formatTime = (
  value: string | number | Date,
  options?: Intl.DateTimeFormatOptions,
): string => new Date(value).toLocaleTimeString(intlLocale(), options);
export const formatDateTime = (
  value: string | number | Date,
  options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' },
): string => new Date(value).toLocaleString(intlLocale(), options);

export default i18n;
