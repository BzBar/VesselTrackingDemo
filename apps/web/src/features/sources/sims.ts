import type { components } from '../../api/schema';

type SourceIn = components['schemas']['SourceIn'];

// Form state of a sims_json source (DL-05). Secrets are not here: the client secret goes through
// the write-only `secret` field of the form.
export interface SimsSettings {
  pollIntervalS: string;
  timeMode: 'wallclock_utc' | 'as_is' | 'wallclock_tz';
  timeZone: string; // IANA, used with wallclock_tz
  authMode: 'none' | 'oauth2_client_credentials' | 'oauth2_browser';
  authorizeUrl: string;
  tokenUrl: string;
  discoveryUrl: string;
  clientId: string;
  scope: string;
}

export const DEFAULT_SIMS: SimsSettings = {
  pollIntervalS: '3',
  timeMode: 'wallclock_utc',
  timeZone: 'Asia/Bangkok',
  authMode: 'none',
  authorizeUrl: '',
  tokenUrl: '',
  discoveryUrl: '',
  clientId: '',
  scope: '',
};

// poll_interval_s + config of the stored source (only the fields the chosen login needs).
export function simsBody(s: SimsSettings): Pick<SourceIn, 'poll_interval_s' | 'config'> {
  const login = s.authMode !== 'none';
  const config: Record<string, string> = {
    time_mode: s.timeMode === 'wallclock_tz' ? `wallclock_tz:${s.timeZone.trim()}` : s.timeMode,
    auth_mode: s.authMode,
  };
  const optional: Array<[string, string, boolean]> = [
    ['client_id', s.clientId, login],
    ['scope', s.scope, login],
    ['token_url', s.tokenUrl, login],
    ['oidc_discovery_url', s.discoveryUrl, login],
    ['authorize_url', s.authorizeUrl, s.authMode === 'oauth2_browser'],
  ];
  for (const [key, value, used] of optional) {
    if (used && value.trim()) config[key] = value.trim();
  }
  const interval = Number.parseInt(s.pollIntervalS, 10);
  return { poll_interval_s: Number.isFinite(interval) ? interval : null, config };
}

export const oauthStartUrl = (id: string) => `/api/v1/sources/${id}/oauth/start`;
export const oauthCallbackUrl = () => `${window.location.origin}/api/v1/sources/oauth/callback`;
