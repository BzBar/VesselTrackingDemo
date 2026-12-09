import type L from 'leaflet';
import { createContext, useContext } from 'react';

// MapViewport renders its layers and tools only once the L.Map exists.
export const MapContext = createContext<L.Map | null>(null);

export function useMap(): L.Map {
  const map = useContext(MapContext);
  if (!map) throw new Error('useMap must be used inside MapViewport');
  return map;
}
