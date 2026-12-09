import 'i18next';
import type { resources } from './index.ts';

// Typed keys: t('typo') fails tsc. English is the source of truth for the key set.
declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'common';
    resources: (typeof resources)['en'];
  }
}
