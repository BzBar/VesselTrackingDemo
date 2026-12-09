import { useTranslation } from 'react-i18next';
import type { SimsSettings } from './sims.ts';

const FIELD =
  'w-full px-3 py-1.5 text-xs rounded-md border border-slate-300 dark:border-white/10 bg-white dark:bg-dark-canvas text-slate-900 dark:text-slate-100';

function Text({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <input
      type="text"
      aria-label={label}
      placeholder={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={`${FIELD} font-mono`}
    />
  );
}

// Poll interval, time mode and login of a sims_json source (DL-05).
export function SimsFields({
  value,
  onChange,
}: {
  value: SimsSettings;
  onChange: (next: SimsSettings) => void;
}) {
  const { t } = useTranslation('admin');
  const set = <K extends keyof SimsSettings>(key: K, v: SimsSettings[K]) =>
    onChange({ ...value, [key]: v });
  const login = value.authMode !== 'none';
  const browser = value.authMode === 'oauth2_browser';
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <input
          type="number"
          min={1}
          aria-label={t('sources.sims.interval')}
          placeholder={t('sources.sims.interval')}
          value={value.pollIntervalS}
          onChange={(e) => set('pollIntervalS', e.target.value)}
          className={FIELD}
        />
        <select
          aria-label={t('sources.sims.timeMode')}
          value={value.timeMode}
          onChange={(e) => set('timeMode', e.target.value as SimsSettings['timeMode'])}
          className={FIELD}
        >
          <option value="wallclock_utc">{t('sources.sims.time.wallclock_utc')}</option>
          <option value="as_is">{t('sources.sims.time.as_is')}</option>
          <option value="wallclock_tz">{t('sources.sims.time.wallclock_tz')}</option>
        </select>
      </div>
      {value.timeMode === 'wallclock_tz' && (
        <Text
          label={t('sources.sims.timeZone')}
          value={value.timeZone}
          onChange={(v) => set('timeZone', v)}
        />
      )}
      <select
        aria-label={t('sources.sims.authMode')}
        value={value.authMode}
        onChange={(e) => set('authMode', e.target.value as SimsSettings['authMode'])}
        className={FIELD}
      >
        <option value="none">{t('sources.sims.auth.none')}</option>
        <option value="oauth2_client_credentials">
          {t('sources.sims.auth.oauth2_client_credentials')}
        </option>
        <option value="oauth2_browser">{t('sources.sims.auth.oauth2_browser')}</option>
      </select>
      {login && (
        <>
          <Text
            label={t('sources.sims.clientId')}
            value={value.clientId}
            onChange={(v) => set('clientId', v)}
          />
          <Text
            label={t('sources.sims.scope')}
            value={value.scope}
            onChange={(v) => set('scope', v)}
          />
          {browser && (
            <Text
              label={t('sources.sims.authorizeUrl')}
              value={value.authorizeUrl}
              onChange={(v) => set('authorizeUrl', v)}
            />
          )}
          <Text
            label={t('sources.sims.tokenUrl')}
            value={value.tokenUrl}
            onChange={(v) => set('tokenUrl', v)}
          />
          <Text
            label={t('sources.sims.discoveryUrl')}
            value={value.discoveryUrl}
            onChange={(v) => set('discoveryUrl', v)}
          />
          <p className="text-[11px] text-slate-600 dark:text-slate-400">
            {t('sources.sims.loginHint')}
          </p>
        </>
      )}
    </div>
  );
}
