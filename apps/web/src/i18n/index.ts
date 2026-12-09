import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import enAdmin from './en/admin.json';
import enCommon from './en/common.json';
import enMap from './en/map.json';
import enOps from './en/ops.json';

// UI text is English only. Domain codes (MMSI, ICAO24, callsigns) and feed data (vessel names,
// including Thai ones) are never translated.
export const resources = {
  en: { common: enCommon, map: enMap, ops: enOps, admin: enAdmin },
} as const;

void i18n.use(initReactI18next).init({
  resources,
  lng: 'en',
  ns: ['common', 'map', 'ops', 'admin'],
  defaultNS: 'common',
  interpolation: { escapeValue: false }, // React escapes
  initAsync: false,
});

export const intlLocale = (): string => 'en';
export const formatNumber = (n: number, options?: Intl.NumberFormatOptions): string =>
  new Intl.NumberFormat(intlLocale(), options).format(n);
// Every time shown is Bangkok time (the operators' clock), whatever the browser's zone.
export const DISPLAY_ZONE = 'Asia/Bangkok';
export const REPORT_TIME: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'medium' };
export const formatTime = (
  value: string | number | Date,
  options?: Intl.DateTimeFormatOptions,
): string =>
  new Date(value).toLocaleTimeString(intlLocale(), { timeZone: DISPLAY_ZONE, ...options });
export const formatDateTime = (
  value: string | number | Date,
  options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' },
): string => new Date(value).toLocaleString(intlLocale(), { timeZone: DISPLAY_ZONE, ...options });

export default i18n;
