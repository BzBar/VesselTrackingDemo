import L from 'leaflet';
import { useEffect } from 'react';
import { useGeofences } from '../../features/geofences/store.ts';
import { geofencePathOptions } from '../../features/geofences/style.ts';
import { isGeofenceDrawn, useGeofenceVisibility } from '../../stores/geofenceVisibility.ts';
import { editGeofence, useUi } from '../../stores/ui.ts';
import { plainText } from '../../utils/plainText.ts';
import { useMap } from '../context.ts';

// In pan mode a click opens the rule editor (if allowed); in tool modes it falls through to the tool.
export function GeofencesLayer({ canEdit }: { canEdit: boolean }) {
  const map = useMap();
  const geofences = useGeofences((s) => s.geofences);
  const visibility = useGeofenceVisibility();
  const toolMode = useUi((s) => s.toolMode);
  useEffect(() => {
    const group = L.layerGroup().addTo(map);
    for (const gf of geofences) {
      if (!isGeofenceDrawn(visibility, gf.id)) continue;
      const style = geofencePathOptions(gf);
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
  }, [map, geofences, visibility, toolMode, canEdit]);
  return null;
}
