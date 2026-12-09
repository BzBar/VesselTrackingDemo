import { create } from 'zustand';

export interface ForecastPoint {
  lat: number;
  lon: number;
}

// Point forecast: on only through the Weather widget's toggle (pickMode); while on, every map
// click moves the point and the panel shows at the bottom centre. Off clears both.
export const useForecastPoint = create<{ point: ForecastPoint | null; pickMode: boolean }>()(
  () => ({ point: null, pickMode: false }),
);
export const startForecast = () => useForecastPoint.setState({ pickMode: true });
export const movePoint = (point: ForecastPoint) => useForecastPoint.setState({ point });
export const closeForecast = () => useForecastPoint.setState({ point: null, pickMode: false });
