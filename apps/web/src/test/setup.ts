import i18n from '../i18n/index.ts';

// Tests assert English text whatever the machine's language; i18n.test.ts covers detection.
await i18n.changeLanguage('en');
