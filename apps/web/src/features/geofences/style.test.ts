import { describe, expect, it } from 'vitest';
import type { GeofenceZone } from '../../types/tracking.ts';
import { DEFAULT_GEOFENCE_STYLE, geofencePathOptions } from './style.ts';

const zone = (over: Partial<GeofenceZone>) =>
  ({ color: '#EF4444', enabled: true, style: DEFAULT_GEOFENCE_STYLE, ...over }) as GeofenceZone;

describe('geofencePathOptions', () => {
  it('maps the default style to a solid filled outline', () => {
    expect(geofencePathOptions(zone({}))).toMatchObject({
      color: '#EF4444',
      weight: 2,
      dashArray: undefined,
      fill: true,
      fillOpacity: 0.15,
    });
  });

  it('maps no fill, weight 3 and dashes', () => {
    const o = geofencePathOptions(
      zone({ style: { fill: false, fillOpacity: 0.3, weight: 3, dash: 'dashed' } }),
    );
    expect(o).toMatchObject({ fill: false, weight: 3, dashArray: '12 9' });
  });

  it('maps dotted to round short dashes', () => {
    const o = geofencePathOptions(
      zone({ style: { ...DEFAULT_GEOFENCE_STYLE, weight: 4, dash: 'dotted' } }),
    );
    expect(o).toMatchObject({ dashArray: '1 10', lineCap: 'round' });
  });

  it('dims a disabled zone but keeps its style', () => {
    const o = geofencePathOptions(zone({ enabled: false }));
    expect(o).toMatchObject({ opacity: 0.35, weight: 2, fill: true });
    expect(o.fillOpacity).toBeCloseTo(0.05);
  });
});
