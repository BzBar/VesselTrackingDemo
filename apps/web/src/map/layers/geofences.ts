import L from 'leaflet';
import { useEffect } from 'react';
import { useGeofences } from '../../features/geofences/store.ts';
import { editGeofence, useUi } from '../../stores/ui.ts';
import { plainText } from '../../utils/plainText.ts';
import { useMap } from '../context.ts';

// In pan mode a click opens the rule editor (if allowed); in tool modes it falls through to the tool.
export function GeofencesLayer({ canEdit }: { canEdit: boolean }) {
  const map = useMap();
  const geofences = useGeofences((s) => s.geofences);
  const toolMode = useUi((s) => s.toolMode);
  useEffect(() => {
    const group = L.layerGroup().addTo(map);
    for (const gf of geofences) {
      const style: L.PathOptions = {
        color: gf.color,
        weight: gf.enabled ? 2 : 1,
        opacity: gf.enabled ? 0.9 : 0.35,
        dashArray: gf.enabled ? (gf.ruleType === 'exclusion_breach' ? undefined : '6 4') : '2 4',
        fillColor: gf.color,
        fillOpacity: gf.enabled ? 0.12 : 0.04,
      };
      const layer =
        gf.geometry.kind === 'circle'
          ? L.circle(gf.geometry.center, { ...style, radius: gf.geometry.radiusNm * 1852 })
          : L.polygon(gf.geometry.rings, style);
      layer.bindTooltip(plainText(`${gf.name} (${gf.ruleType.replace('_', ' ')})`), {
        sticky: true,
      });
      layer.on('click', (e) => {
        if (toolMode !== 'pan') return;
        L.DomEvent.stopPropagation(e);
        if (canEdit) editGeofence(gf);
      });
      layer.addTo(group);
    }
    return () => {
      group.remove();
    };
  }, [map, geofences, toolMode, canEdit]);
  return null;
}
