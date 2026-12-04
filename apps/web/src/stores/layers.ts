import { create } from 'zustand';
import type { GisOverlayLayer, WeatherLayerState } from '../types/tracking.ts';

type WeatherToggle = 'wind' | 'wave' | 'swell' | 'radar';

interface LayersState {
  weather: WeatherLayerState;
  gisLayers: GisOverlayLayer[];
}

const initial = (): LayersState => ({
  weather: { wind: true, windAltitude: '10m', wave: false, swell: false, radar: false },
  gisLayers: [],
});

export const useLayers = create<LayersState>()(initial);
export const resetLayers = () => useLayers.setState(initial(), true);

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
