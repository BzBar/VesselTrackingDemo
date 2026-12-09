import L from 'leaflet';
import { useEffect } from 'react';
import { THAILAND_FACILITIES } from '../../data/thailandFleetSeed.ts';
import type { OffshoreFacility } from '../../types/tracking.ts';
import { plainText } from '../../utils/plainText.ts';
import { useMap } from '../context.ts';

const ICON_HTML: Record<OffshoreFacility['kind'], string> = {
  platform: `<div class="w-3 h-3 rotate-45 border border-amber-400 bg-amber-500/30"></div>`,
  helibase: `<div class="w-4 h-4 rounded-full border border-emerald-500 bg-emerald-500/20 text-[9px] font-bold flex items-center justify-center text-emerald-500">H</div>`,
  port: `<div class="w-3 h-3 rounded-sm border border-sky-400 bg-sky-500/25"></div>`,
};

export function FacilitiesLayer() {
  const map = useMap();
  useEffect(() => {
    const group = L.layerGroup().addTo(map);
    for (const fac of THAILAND_FACILITIES) {
      const icon = L.divIcon({
        html: ICON_HTML[fac.kind],
        className: '',
        iconSize: [16, 16],
        iconAnchor: [8, 8],
      });
      // title (a DOM property, not HTML) names the keyboard-focusable marker for screen readers.
      L.marker([fac.lat, fac.lon], { icon, title: `${fac.name} · ${fac.operator}` })
        // Names are data: render as plain text, never HTML (XSS).
        .bindTooltip(plainText(`${fac.name} · ${fac.operator}`), {
          direction: 'top',
          offset: [0, -8],
        })
        .addTo(group);
    }
    return () => {
      group.remove();
    };
  }, [map]);
  return null;
}
