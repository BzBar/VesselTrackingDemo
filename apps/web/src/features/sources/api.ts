import { api, call } from '../../api/client.ts';
import type { components } from '../../api/schema';
import type {
  ApiAdapterDomain,
  AssetDomain,
  FreeLiveApiPreset,
  ManagedApiSource,
  MetOceanStation,
  TrackAsset,
} from '../../types/tracking.ts';
import { sessionGuard } from '../layout/session.ts';
import { addManagedSource, upsertManagedSource } from './store.ts';

const DEMO_AIS_PATH = '/api/v1/feeds/demo-ais';

type NormalizedTrack = components['schemas']['NormalizedTrack'];
interface FeedResult {
  adapterType: string;
  tracks: NormalizedTrack[];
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
    ? `Added "${alias}" to Manage APIs (${stations} station(s)${radar ? ' + live radar tiles' : ''}).`
    : `Added "${alias}" to Manage APIs (${tracks} track(s) overlaid).`;

// The API tests stored sources only (gap G5: the token never comes back to the browser), so an
// ad-hoc test stores a disabled source, tests it and deletes it again.
export async function testApiSource(
  endpointUrl: string,
  authToken: string,
  domain: ApiAdapterDomain,
  adapterKind?: string,
): Promise<FeedResult> {
  const url = endpointUrl.trim();
  if (url === DEMO_AIS_PATH || url.startsWith(`${DEMO_AIS_PATH}?`)) {
    const demo = await call(api.GET('/api/v1/feeds/demo-ais'));
    return { adapterType: demo.adapterType, tracks: demo.sample };
  }
  if (domain === 'metocean') {
    throw new Error('Custom MetOcean endpoints are not supported yet. Use the MetOcean presets.');
  }
  const source = await call(
    api.POST('/api/v1/sources', {
      body: {
        alias: `ui-test-${crypto.randomUUID()}`,
        adapter_kind:
          adapterKind === 'opensky' || adapterKind === 'adsb_v2' ? adapterKind : 'custom_json',
        domain,
        endpoint_url: url,
        enabled: false,
        priority: 0,
        ...(authToken.trim() ? { secret: authToken.trim() } : {}),
      },
    }),
  );
  const path = { params: { path: { source_id: source.id } } };
  try {
    const result = await call(api.POST('/api/v1/sources/{source_id}/test', path));
    return { adapterType: result.adapterType, tracks: result.sample };
  } finally {
    await api.DELETE('/api/v1/sources/{source_id}', path).catch(() => undefined);
  }
}

export async function addManagedApi(input: {
  alias: string;
  domain: ApiAdapterDomain;
  endpointUrl: string;
  authToken: string;
  adapterKind?: ManagedApiSource['adapterKind'];
}): Promise<string> {
  const cleanAlias = input.alias.trim();
  if (!cleanAlias) {
    throw new Error('Please enter an Alias before adding this API.');
  }
  const current = sessionGuard();
  const result = await testApiSource(
    input.endpointUrl,
    input.authToken,
    input.domain,
    input.adapterKind,
  );
  const sourceId = `api-${Date.now()}`;
  const isMetocean =
    input.domain === 'metocean' ||
    result.adapterType === 'metocean_marine' ||
    result.adapterType === 'weather_radar' ||
    Boolean(result.radarTileUrl) ||
    Boolean(result.metoceanStations?.length);

  const mappedTracks = isMetocean
    ? []
    : mapNormalizedTracksToAssets(
        result.tracks ?? [],
        input.domain === 'vessel' ? 'vessel' : 'helicopter',
        cleanAlias,
        sourceId,
      );
  const mappedStations = mapStations(result, sourceId, cleanAlias);

  const detectedKind: ManagedApiSource['adapterKind'] =
    result.adapterType === 'opensky' ||
    result.adapterType === 'adsb_v2' ||
    result.adapterType === 'ais_demo' ||
    result.adapterType === 'metocean_marine' ||
    result.adapterType === 'weather_radar'
      ? result.adapterType
      : input.adapterKind || 'custom';

  if (!current()) return 'Signed out: source not added.';
  addManagedSource({
    id: sourceId,
    alias: cleanAlias,
    domain: isMetocean ? 'metocean' : input.domain,
    endpointUrl: input.endpointUrl.trim(),
    adapterKind: detectedKind,
    enabled: true,
    tracks: mappedTracks,
    metoceanStations: mappedStations,
    radarTileUrl: result.radarTileUrl,
    lastSyncedAt: new Date().toISOString(),
  });
  return addedMessage(
    cleanAlias,
    mappedTracks.length,
    mappedStations.length,
    Boolean(result.radarTileUrl),
    isMetocean,
  );
}

export async function addFreePresetToMap(preset: FreeLiveApiPreset): Promise<string> {
  const current = sessionGuard();
  // MetOcean presets map to the built-in weather proxies (the source test has no MetOcean parser).
  const result: FeedResult =
    preset.adapterKind === 'metocean_marine'
      ? {
          adapterType: preset.adapterKind,
          tracks: [],
          metoceanStations: (await call(api.GET('/api/v1/weather/marine')))
            .stations as MetOceanStation[],
        }
      : preset.adapterKind === 'weather_radar'
        ? {
            adapterType: preset.adapterKind,
            tracks: [],
            radarTileUrl: (await call(api.GET('/api/v1/weather/radar'))).tileUrl ?? undefined,
          }
        : await testApiSource(preset.endpointUrl, '', preset.domain, preset.adapterKind);
  const isMetocean = preset.domain === 'metocean';
  const mappedTracks = isMetocean
    ? []
    : mapNormalizedTracksToAssets(
        result.tracks ?? [],
        preset.domain === 'vessel' ? 'vessel' : 'helicopter',
        preset.defaultAlias,
        preset.id,
      );
  const mappedStations = mapStations(result, preset.id, preset.defaultAlias);

  if (!current()) return 'Signed out: source not added.';
  upsertManagedSource({
    id: preset.id,
    alias: preset.defaultAlias,
    domain: preset.domain,
    endpointUrl: preset.endpointUrl,
    adapterKind: preset.adapterKind,
    enabled: true,
    tracks: mappedTracks,
    metoceanStations: mappedStations,
    radarTileUrl: result.radarTileUrl,
    lastSyncedAt: new Date().toISOString(),
  });
  return addedMessage(
    preset.defaultAlias,
    mappedTracks.length,
    mappedStations.length,
    Boolean(result.radarTileUrl),
    isMetocean,
  );
}
