import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { api, call } from '../../api/client.ts';
import { useLayers } from '../../stores/layers.ts';
import type { Forecast, WaveGrid } from './forecast.ts';
import type { MetOceanStation, WindGridPayload } from '../../types/tracking.ts';
import { useSources } from '../sources/store.ts';

// Server state. A failed refetch keeps the last good data (TanStack Query keeps `data`).
export const useWindGrid = () =>
  useQuery({
    queryKey: ['weather', 'wind'],
    queryFn: async () => (await call(api.GET('/api/v1/weather/wind'))) as WindGridPayload,
    refetchInterval: 10 * 60 * 1000,
  }).data ?? null;

export const useWaveGrid = (enabled: boolean) =>
  useQuery({
    queryKey: ['weather', 'waves'],
    queryFn: async (): Promise<WaveGrid> => call(api.GET('/api/v1/weather/waves')),
    refetchInterval: 10 * 60 * 1000,
    enabled,
  }).data ?? null;

// One cell is 0.1 degree (the server rounds the same way), so a nearby click reuses the answer.
export const useForecast = (point: { lat: number; lon: number } | null) =>
  useQuery({
    queryKey: ['weather', 'forecast', point?.lat.toFixed(1), point?.lon.toFixed(1)],
    queryFn: async (): Promise<Forecast> =>
      call(
        api.GET('/api/v1/weather/forecast', {
          params: { query: { lat: point?.lat ?? 0, lon: point?.lon ?? 0 } },
        }),
      ),
    enabled: point !== null,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

const NO_STATIONS: MetOceanStation[] = [];
const useMarineStations = () =>
  useQuery({
    queryKey: ['weather', 'marine'],
    queryFn: async () =>
      (await call(api.GET('/api/v1/weather/marine'))).stations as MetOceanStation[],
    refetchInterval: 5 * 60 * 1000,
  }).data ?? NO_STATIONS;

// RainViewer's weather-maps.json has no zoom field. Above this the tile host answers every tile with
// a "Zoom Level Not Supported" image (checked: z7 is real data, z8 and up is the placeholder).
export const RADAR_MAX_ZOOM = 7;
export const radarSupportedAt = (zoom: number) => Math.round(zoom) <= RADAR_MAX_ZOOM; // Leaflet rounds the tile zoom

export const useRadarTileUrl = () =>
  useQuery({
    queryKey: ['weather', 'radar'],
    queryFn: async () => (await call(api.GET('/api/v1/weather/radar'))).tileUrl ?? null,
    refetchInterval: 5 * 60 * 1000,
  }).data ?? null;

// Stations shown on the map: enabled custom sources plus the wave/swell layers.
export function useActiveMetoceanStations(): MetOceanStation[] {
  const managedApis = useSources((s) => s.managedApis);
  const marineStations = useMarineStations();
  const wave = useLayers((s) => s.weather.wave);
  const swell = useLayers((s) => s.weather.swell);
  return useMemo(() => {
    const customStations = managedApis
      .filter((m) => m.enabled)
      .flatMap((m) => m.metoceanStations ?? []);
    const waveStations = wave
      ? marineStations.map((s) => ({
          ...s,
          id: `${s.id}-wave`,
          kind: 'buoy' as const,
          summary: `Wave 1 (Hm0): ${s.waveHeightM ?? '--'}m @ ${s.waveDirDeg ?? '--'}° · ${s.wavePeriodS ?? '--'}s`,
          sourceAlias: 'Wave 1 · Significant Wave',
        }))
      : [];
    const swellStations = swell
      ? marineStations.map((s) => ({
          ...s,
          id: `${s.id}-swell`,
          name: `${s.name} (Swell)`,
          lat: s.lat - 0.14,
          lon: s.lon + 0.14,
          kind: 'metocean' as const,
          summary: `Wave 2 (Swell): ${s.swellHeightM ?? '--'}m · WindWave ${s.windWaveHeightM ?? '--'}m · SST ${s.seaTempC ?? '--'}°C`,
          sourceAlias: 'Wave 2 · Swell & SST',
        }))
      : [];
    return [...customStations, ...waveStations, ...swellStations];
  }, [managedApis, marineStations, wave, swell]);
}

export function useActiveRadarTileUrls(liveRadarTileUrl: string | null): string[] {
  const managedApis = useSources((s) => s.managedApis);
  const radar = useLayers((s) => s.weather.radar);
  return useMemo(() => {
    const customUrls = managedApis
      .filter((m) => m.enabled && Boolean(m.radarTileUrl))
      .map((m) => m.radarTileUrl as string);
    if (radar && liveRadarTileUrl && !customUrls.includes(liveRadarTileUrl)) {
      return [...customUrls, liveRadarTileUrl];
    }
    return customUrls;
  }, [managedApis, radar, liveRadarTileUrl]);
}
