import L from 'leaflet';
import { useEffect } from 'react';
import { useMapStore } from '../../stores/map.ts';
import { useMap } from '../context.ts';

export function SeamarksLayer() {
  const map = useMap();
  const showSeamarks = useMapStore((s) => s.showSeamarks);
  useEffect(() => {
    if (!showSeamarks) return;
    const layer = L.tileLayer('https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenSeaMap',
      opacity: 0.85,
      zIndex: 300,
    }).addTo(map);
    return () => {
      layer.remove();
    };
  }, [map, showSeamarks]);
  return null;
}
