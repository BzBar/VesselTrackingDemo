import type L from 'leaflet';
import type { GeofenceStyle, GeofenceZone } from '../../types/tracking.ts';

// Same as the server default (vtc_domain GeofenceStyle).
export const DEFAULT_GEOFENCE_STYLE: GeofenceStyle = {
  fill: true,
  fillOpacity: 0.15,
  weight: 2,
  dash: 'solid',
};

// Stroke width relative multiples: dashes scale with the line so a thick line stays readable.
export const dashArray = (dash: GeofenceStyle['dash'], weight: number): string | undefined =>
  dash === 'dashed'
    ? `${weight * 4} ${weight * 3}`
    : dash === 'dotted'
      ? `1 ${weight * 2.5}`
      : undefined;

/** Leaflet options of a zone. A disabled zone is dimmed; the colour is the zone's own. */
export function geofencePathOptions(gf: GeofenceZone): L.PathOptions {
  const { fill, fillOpacity, weight, dash } = gf.style;
  return {
    color: gf.color,
    weight,
    opacity: gf.enabled ? 0.9 : 0.35,
    dashArray: dashArray(dash, weight),
    lineCap: dash === 'dotted' ? 'round' : undefined,
    fill,
    fillColor: gf.color,
    fillOpacity: gf.enabled ? fillOpacity : fillOpacity / 3,
  };
}
