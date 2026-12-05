import L from 'leaflet';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { geometryDrawn } from '../../stores/ui.ts';
import type { GeofenceGeometry } from '../../types/tracking.ts';
import { haversineDistanceNm } from '../../utils/spatialMath.ts';
import { useMap } from '../context.ts';

type Pt = [number, number];

export const circleRadiusNm = (center: Pt, edge: Pt) =>
  Math.max(0.5, Number(haversineDistanceNm(center[0], center[1], edge[0], edge[1]).toFixed(1)));

export const closePolygon = (pts: Pt[]): GeofenceGeometry | null =>
  pts.length < 3 ? null : { kind: 'polygon', rings: [[...pts, pts[0]]] };

const CYAN = '#06B6D4';
const SHAPE = { color: CYAN, weight: 2, fillColor: CYAN, fillOpacity: 0.16, dashArray: '4 4' };
const vertex = (pt: Pt) =>
  L.circleMarker(pt, { radius: 4, color: CYAN, fillColor: '#FFFFFF', fillOpacity: 1, weight: 2 });

const CANCEL_CLASS =
  'px-2 py-1 rounded text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100';

// Mounted only while drawing a geofence; a finished shape opens the rule modal (geometryDrawn).
export function DrawTool({
  mode,
  onCancel,
}: {
  mode: 'draw_polygon' | 'draw_circle';
  onCancel: () => void;
}) {
  const { t } = useTranslation('map');
  const map = useMap();
  const [polyPts, setPolyPts] = useState<Pt[]>([]);
  const [center, setCenter] = useState<Pt | null>(null);
  const [hoverRadiusNm, setHoverRadiusNm] = useState(0);
  const [group] = useState(() => L.layerGroup());

  useEffect(() => {
    group.addTo(map);
    return () => {
      group.remove();
    };
  }, [map, group]);

  useEffect(() => {
    const onClick = (e: L.LeafletMouseEvent) => {
      const pt: Pt = [e.latlng.lat, e.latlng.lng];
      if (mode === 'draw_polygon') {
        setPolyPts((prev) => [...prev, pt]);
      } else if (!center) {
        setCenter(pt);
        setHoverRadiusNm(0.5);
      } else {
        setCenter(null);
        setHoverRadiusNm(0);
        geometryDrawn({ kind: 'circle', center, radiusNm: circleRadiusNm(center, pt) });
      }
    };
    const onMouseMove = (e: L.LeafletMouseEvent) => {
      if (center) setHoverRadiusNm(circleRadiusNm(center, [e.latlng.lat, e.latlng.lng]));
    };
    map.on('click', onClick);
    map.on('mousemove', onMouseMove);
    return () => {
      map.off('click', onClick);
      map.off('mousemove', onMouseMove);
    };
  }, [map, mode, center]);

  useEffect(() => {
    group.clearLayers();
    if (mode === 'draw_polygon' && polyPts.length > 0) {
      (polyPts.length >= 3 ? L.polygon(polyPts, SHAPE) : L.polyline(polyPts, SHAPE)).addTo(group);
      polyPts.forEach((pt) => vertex(pt).addTo(group));
    }
    if (mode === 'draw_circle' && center) {
      L.circle(center, { ...SHAPE, radius: Math.max(0.5, hoverRadiusNm) * 1852 }).addTo(group);
      vertex(center).addTo(group);
    }
  }, [group, mode, polyPts, center, hoverRadiusNm]);

  const finishPolygon = () => {
    const geometry = closePolygon(polyPts);
    if (!geometry) return;
    setPolyPts([]);
    geometryDrawn(geometry);
  };

  return (
    <div
      role="region"
      aria-label={t('draw.label')}
      className="absolute top-16 left-3 z-[450] bg-white/95 dark:bg-[#0F172A]/95 border border-slate-200 dark:border-slate-800 rounded-md px-3 py-2 shadow-sm flex flex-wrap items-center gap-2.5 text-xs max-w-[calc(100%-130px)]"
    >
      {mode === 'draw_polygon' ? (
        <>
          <span className="font-medium text-slate-900 dark:text-slate-100">
            {t('draw.polygon', { count: polyPts.length })}
          </span>
          <span className="text-slate-600 dark:text-slate-400">{t('draw.polygonHint')}</span>
          <button
            type="button"
            disabled={polyPts.length < 3}
            onClick={finishPolygon}
            className="px-2.5 py-1 rounded bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 font-medium disabled:opacity-40"
          >
            {t('draw.finish')}
          </button>
        </>
      ) : (
        <>
          <span className="font-medium text-slate-900 dark:text-slate-100">{t('draw.circle')}</span>
          <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
            {center
              ? t('draw.circleEdge', { radius: hoverRadiusNm.toFixed(1) })
              : t('draw.circleCenter')}
          </span>
        </>
      )}
      <button type="button" onClick={onCancel} className={CANCEL_CLASS}>
        {t('draw.cancel')}
      </button>
    </div>
  );
}
