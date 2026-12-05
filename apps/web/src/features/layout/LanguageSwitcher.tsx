import { useTranslation } from 'react-i18next';
import { useSaveLocale } from '../../api/auth.ts';
import { applyLocale, LOCALES, type Locale } from '../../i18n/index.ts';

// Switches at once and remembers it on this browser; signed in, it is also saved per user.
// A failed save keeps the switch (local choice) and shows the reason in the tooltip.
export function LanguageSwitcher({
  signedIn,
  className,
}: {
  signedIn: boolean;
  className: string;
}) {
  const { t, i18n } = useTranslation();
  const save = useSaveLocale();
  return (
    <select
      value={i18n.language}
      onChange={(e) => {
        const locale = e.target.value as Locale;
        applyLocale(locale);
        if (signedIn) save.mutate(locale);
      }}
      aria-label={t('language')}
      title={save.isError ? t('languageNotSaved') : t('language')}
      className={className}
    >
      {LOCALES.map((l) => (
        <option key={l} value={l} lang={l}>
          {t(`languages.${l}`)}
        </option>
      ))}
    </select>
  );
}
