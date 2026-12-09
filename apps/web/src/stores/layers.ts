import { create } from 'zustand';
import type { GisOverlayLayer, WeatherLayerState } from '../types/tracking.ts';

type WeatherToggle = 'wind' | 'waves' | 'wave' | 'swell' | 'radar';

interface LayersState {
  weather: WeatherLayerState;
  gisLayers: GisOverlayLayer[];
}

const initial = (): LayersState => ({
  weather: {
    wind: true,
    windAltitude: '10m',
    waves: false,
    wave: false,
    swell: false,
    radar: false,
  },
  gisLayers: [],
});

export const useLayers = create<LayersState>()(initial);
export const resetLayers = () => {
  owner = null; // before the reset: sign-out must not write defaults over the user's choice
  useLayers.setState(initial(), true);
};

// The weather toggles are kept per user on this browser (nothing sensitive).
const WEATHER_KEY = (userId: string) => `vtc_weather_${userId}`;
let owner: string | null = null;

// Storage is untrusted: keep only known keys of the right type.
export function restoreWeatherLayers(userId: string) {
  owner = userId;
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(WEATHER_KEY(userId)) ?? 'null');
    if (typeof saved !== 'object' || saved === null) return;
    const base = initial().weather;
    const next = { ...base };
    for (const [k, v] of Object.entries(saved)) {
      if (!(k in base) || typeof v !== typeof base[k as keyof typeof base]) continue;
      if (k === 'windAltitude' && v !== '10m' && v !== '80m') continue;
      Object.assign(next, { [k]: v });
    }
    useLayers.setState({ weather: next });
  } catch {
    // unreadable storage or bad JSON: keep the defaults
  }
}

useLayers.subscribe((s, prev) => {
  if (!owner || s.weather === prev.weather) return;
  try {
    window.localStorage.setItem(WEATHER_KEY(owner), JSON.stringify(s.weather));
  } catch {
    // storage blocked: the toggles still work for this page
  }
});

export const toggleWeatherLayer = (layer: WeatherToggle) =>
  useLayers.setState((s) => ({ weather: { ...s.weather, [layer]: !s.weather[layer] } }));
// Picking an altitude also turns wind on.
export const setWindAltitude = (windAltitude: WeatherLayerState['windAltitude']) =>
  useLayers.setState((s) => ({ weather: { ...s.weather, wind: true, windAltitude } }));

const updateGis = (fn: (layers: GisOverlayLayer[]) => GisOverlayLayer[]) =>
  useLayers.setState((s) => ({ gisLayers: fn(s.gisLayers) }));
export const addGisLayer = (layer: GisOverlayLayer) => updateGis((ls) => [layer, ...ls]);
export const toggleGisLayer = (id: string) =>
  updateGis((ls) => ls.map((l) => (l.id === id ? { ...l, visible: !l.visible } : l)));
export const setGisLayerOpacity = (id: string, opacity: number) =>
  updateGis((ls) => ls.map((l) => (l.id === id ? { ...l, opacity } : l)));
export const removeGisLayer = (id: string) => updateGis((ls) => ls.filter((l) => l.id !== id));
