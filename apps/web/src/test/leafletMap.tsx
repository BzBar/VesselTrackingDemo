import { render } from '@testing-library/react';
import L from 'leaflet';
import type { ReactNode } from 'react';
import { MapContext } from '../map/context.ts';

// A real L.Map on a detached-size jsdom div (Leaflet picks its SVG renderer in jsdom).
export function createTestMap(): L.Map {
  const div = document.createElement('div');
  document.body.appendChild(div);
  return L.map(div, { center: [9.15, 101.25], zoom: 7 });
}

export const renderOnMap = (map: L.Map, ui: ReactNode) =>
  render(<MapContext.Provider value={map}>{ui}</MapContext.Provider>);

// Layers on the map, minus the shared vector renderer Leaflet adds on demand.
export function countLayers(map: L.Map): number {
  let n = 0;
  map.eachLayer((l) => {
    if (!(l instanceof L.Renderer)) n++;
  });
  return n;
}
