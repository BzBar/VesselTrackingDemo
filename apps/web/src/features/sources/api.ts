import { queryOptions, useMutation } from '@tanstack/react-query';
import { api, call, queryClient, readableError } from '../../api/client.ts';
import i18n from '../../i18n/index.ts';
import { optimistic } from '../../api/optimistic.ts';
import type { components } from '../../api/schema';
import type {
  ApiAdapterDomain,
  AssetDomain,
  FreeLiveApiPreset,
  ManagedApiSource,
  MetOceanStation,
  SourceLogin,
  TrackAsset,
} from '../../types/tracking.ts';
import { sessionGuard } from '../layout/session.ts';
import { simsBody, type SimsSettings } from './sims.ts';
import { upsertManagedSource } from './store.ts';

export const SOURCES_KEY = ['sources'];
const sampleKey = (id: string) => ['sourceSample', id]; // not under SOURCES_KEY: a list refetch must not re-test

type NormalizedTrack = components['schemas']['NormalizedTrack'];
type SourceOut = components['schemas']['SourceOut'];
type SourceIn = components['schemas']['SourceIn'];
interface FeedResult {
  adapterType: string;
  tracks: NormalizedTrack[];
  warning?: string; // e.g. aisstream: no messages, key not verified
  metoceanStations?: Array<Omit<MetOceanStation, 'sourceAlias'>>;
  radarTileUrl?: string;
}

function mapNormalizedTracksToAssets(
  tracks: NormalizedTrack[],
  domain: AssetDomain,
  alias: string,
  sourceId: string,
): TrackAsset[] {
  return tracks.map((t, idx) => ({
    id: `${sourceId}-${t.identifier}-${idx}`,
    domain,
    identifier: t.identifier,
    callsign: t.callsign ?? t.identifier,
    name: t.name || t.callsign || t.identifier,
    assetType: domain === 'vessel' ? 'PSV' : 'AW139',
    fleetGroup: domain === 'vessel' ? 'Third-Party Transit' : 'U-Tapao Aviation Ops',
    lat: t.lat,
    lon: t.lon,
    speedKts: Math.max(0, t.speed_kts ?? 0),
    headingDeg: t.heading_deg ?? 0,
    altitudeFt: domain === 'vessel' ? 0 : Math.max(0, t.altitude_ft ?? 0),
    navStatus: `Live API (${alias})`,
    destination: t.destination || 'THAILAND',
    etaLabel: 'LIVE',
    operator: alias,
    sourceAdapter: alias,
    trail: [[t.lat, t.lon]],
    waypoints: [[t.lat, t.lon]],
    waypointIndex: 0,
    baseSpeedKts: Math.max(0, t.speed_kts ?? 0),
  }));
}

const mapStations = (result: FeedResult, idPrefix: string, alias: string): MetOceanStation[] =>
  (result.metoceanStations ?? []).map((s, idx) => ({
    ...s,
    id: `${idPrefix}-${s.id}-${idx}`,
    sourceAlias: alias,
  }));

const addedMessage = (
  alias: string,
  tracks: number,
  stations: number,
  radar: boolean,
  metocean: boolean,
) =>
  metocean
    ? i18n.t(radar ? 'admin:sources.addedRadar' : 'admin:sources.addedStations', {
        alias,
        count: stations,
      })
    : i18n.t('admin:sources.addedTracks', { alias, count: tracks });

const kindOf = (kind?: string): SourceIn['adapter_kind'] =>
  kind === 'opensky' ||
  kind === 'adsb_v2' ||
  kind === 'aisstream' ||
  kind === 'sims_json' ||
  kind === 'base_station_health'
    ? kind
    : 'custom_json';
const path = (id: string) => ({ params: { path: { source_id: id } } });
const domainOf = (d: string): AssetDomain => (d === 'vessel' ? 'vessel' : 'helicopter');

export const sourcesQuery = queryOptions({
  queryKey: SOURCES_KEY,
  // shortcut: first 200 sources only (API page max).
  queryFn: async () =>
    (await call(api.GET('/api/v1/sources', { params: { query: { limit: 200 } } }))).items,
});

// Test sample of an enabled source, once per session: the Manage APIs track count only (the map
// shows the worker's live tracks over /api/v1/ws). Each test is an audited upstream call.
export const sampleQuery = (s: SourceOut) =>
  queryOptions({
    queryKey: sampleKey(s.id),
    queryFn: async () =>
      mapNormalizedTracksToAssets(
        (await call(api.POST('/api/v1/sources/{source_id}/test', path(s.id)))).sample,
        domainOf(s.domain),
        s.alias,
        s.id,
      ),
    staleTime: Infinity,
  });

export const toManaged = (s: SourceOut, tracks: TrackAsset[] = []): ManagedApiSource => ({
  id: s.id,
  alias: s.alias,
  domain: domainOf(s.domain),
  endpointUrl: s.endpoint_url ?? '',
  adapterKind:
    s.adapter_kind === 'opensky' ||
    s.adapter_kind === 'adsb_v2' ||
    s.adapter_kind === 'aisstream' ||
    s.adapter_kind === 'sims_json' ||
    s.adapter_kind === 'base_station_health'
      ? s.adapter_kind
      : 'custom',
  enabled: s.enabled,
  tracks: s.enabled ? tracks : [],
  lastSyncedAt: s.last_ok_at ?? '',
  hasSecret: s.has_secret,
  attribution: s.attribution ?? undefined,
  ...(s.adapter_kind === 'sims_json' || s.adapter_kind === 'base_station_health'
    ? {
        login: {
          mode: (s.config.auth_mode as SourceLogin['mode'] | undefined) ?? 'none',
          connected: s.oauth_connected,
          needsReconnect: Boolean(s.last_error?.includes('needs_reconnect')),
        },
      }
    : {}),
});

// Ad-hoc test before saving: the API tests stored sources only (gap G5: the token never comes
// back to the browser), so this stores a disabled source, tests it and deletes it again.
export async function testApiSource(
  endpointUrl: string,
  authToken: string,
  domain: ApiAdapterDomain,
  adapterKind?: string,
  sims?: SimsSettings,
): Promise<FeedResult> {
  const url = endpointUrl.trim();
  if (domain === 'metocean') {
    throw new Error(i18n.t('admin:sources.metoceanCustom'));
  }
  if (sims?.authMode === 'oauth2_browser') {
    throw new Error(i18n.t('admin:sources.sims.testAfterConnect')); // needs the stored source + Connect
  }
  const source = await call(
    api.POST('/api/v1/sources', {
      body: {
        alias: `ui-test-${crypto.randomUUID()}`,
        adapter_kind: kindOf(adapterKind),
        domain,
        endpoint_url: url || null, // aisstream: fixed host, no URL
        enabled: false,
        priority: 0,
        ...(authToken.trim() ? { secret: authToken.trim() } : {}),
        ...(sims ? simsBody(sims) : {}),
      },
    }),
  );
  try {
    const result = await call(api.POST('/api/v1/sources/{source_id}/test', path(source.id)));
    return {
      adapterType: result.adapterType,
      tracks: result.sample,
      ...(result.warning ? { warning: result.warning } : {}),
    };
  } finally {
    await api.DELETE('/api/v1/sources/{source_id}', path(source.id)).catch(() => undefined);
  }
}

const signedOut = () => i18n.t('admin:sources.signedOut');
const toggleSource = (id: string) => call(api.POST('/api/v1/sources/{source_id}/toggle', path(id)));

// Add = create the real (disabled) source, test it, enable it when the test passes. The token is
// sent once and never shown again. A failed test leaves the source saved but disabled.
export async function addManagedApi(input: {
  alias: string;
  domain: ApiAdapterDomain;
  endpointUrl: string;
  authToken: string;
  adapterKind?: ManagedApiSource['adapterKind'];
  sims?: SimsSettings;
}): Promise<string> {
  const alias = input.alias.trim();
  if (!alias) {
    throw new Error(i18n.t('admin:sources.aliasRequired'));
  }
  const url = input.endpointUrl.trim();
  if (input.domain === 'metocean') {
    throw new Error(i18n.t('admin:sources.metoceanCustom'));
  }
  const current = sessionGuard();
  const source = await call(
    api.POST('/api/v1/sources', {
      body: {
        alias,
        adapter_kind: kindOf(input.adapterKind),
        domain: input.domain,
        endpoint_url: url || null, // aisstream: fixed host, no URL
        enabled: false,
        priority: 0,
        ...(input.authToken.trim() ? { secret: input.authToken.trim() } : {}),
        ...(input.sims ? simsBody(input.sims) : {}),
      },
    }),
  );
  if (!current()) return signedOut();
  void queryClient.invalidateQueries({ queryKey: SOURCES_KEY });
  if (input.sims?.authMode === 'oauth2_browser') {
    // No token yet: the user presses Connect in the list, then enables the source.
    return i18n.t('admin:sources.sims.savedConnect', { alias });
  }
  let tracks: TrackAsset[];
  try {
    tracks = await queryClient.fetchQuery(sampleQuery(source));
  } catch (err) {
    throw new Error(i18n.t('admin:sources.savedDisabled', { alias, reason: readableError(err) }), {
      cause: err,
    });
  }
  if (!current()) return signedOut();
  await toggleSource(source.id);
  if (!current()) return signedOut();
  void queryClient.invalidateQueries({ queryKey: SOURCES_KEY });
  return addedMessage(alias, tracks.length, 0, false, false);
}

export async function addFreePresetToMap(
  preset: FreeLiveApiPreset,
  managedApis: ManagedApiSource[],
): Promise<string> {
  if (preset.domain !== 'metocean') {
    const existing = managedApis.find((m) => !m.local && m.alias === preset.defaultAlias);
    if (!existing) {
      const { domain, endpointUrl, adapterKind } = preset;
      return addManagedApi({
        alias: preset.defaultAlias,
        domain,
        endpointUrl,
        adapterKind,
        authToken: '',
      });
    }
    // Re-adding refreshes the sample and re-enables the stored source.
    const current = sessionGuard();
    await queryClient.refetchQueries({ queryKey: sampleKey(existing.id) });
    if (!existing.enabled && current()) await toggleSource(existing.id);
    if (current()) void queryClient.invalidateQueries({ queryKey: SOURCES_KEY });
    return i18n.t('admin:sources.refreshed', { alias: existing.alias });
  }
  // MetOcean presets map to the built-in weather proxies; the API stores track sources only.
  const current = sessionGuard();
  const result: FeedResult =
    preset.adapterKind === 'metocean_marine'
      ? {
          adapterType: preset.adapterKind,
          tracks: [],
          metoceanStations: (await call(api.GET('/api/v1/weather/marine')))
            .stations as MetOceanStation[],
        }
      : {
          adapterType: preset.adapterKind,
          tracks: [],
          radarTileUrl: (await call(api.GET('/api/v1/weather/radar'))).tileUrl ?? undefined,
        };
  const mappedStations = mapStations(result, preset.id, preset.defaultAlias);

  if (!current()) return signedOut();
  upsertManagedSource({
    id: preset.id,
    alias: preset.defaultAlias,
    domain: preset.domain,
    endpointUrl: preset.endpointUrl,
    adapterKind: preset.adapterKind,
    enabled: true,
    tracks: [],
    metoceanStations: mappedStations,
    radarTileUrl: result.radarTileUrl,
    lastSyncedAt: new Date().toISOString(),
    local: true,
  });
  return addedMessage(
    preset.defaultAlias,
    0,
    mappedStations.length,
    Boolean(result.radarTileUrl),
    true,
  );
}

export const useToggleSource = () =>
  useMutation({
    mutationFn: toggleSource,
    ...optimistic<SourceOut, string>(SOURCES_KEY, (ss, id) =>
      ss.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s)),
    ),
  });

export const useDeleteSource = () =>
  useMutation({
    mutationFn: (id: string) => call(api.DELETE('/api/v1/sources/{source_id}', path(id))),
    ...optimistic<SourceOut, string>(SOURCES_KEY, (ss, id) => ss.filter((s) => s.id !== id)),
  });
