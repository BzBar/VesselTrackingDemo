import L from 'leaflet';
import { useEffect, useState } from 'react';
import type { AreaUnit, CoordFormat, DistanceUnit, MeasureSubMode } from '../../types/tracking.ts';
import {
  computeBearingDeg,
  computePolygonAreaSqKm,
  formatCoordinate,
  haversineDistanceKm,
  haversineDistanceNm,
} from '../../utils/spatialMath.ts';
import { useMap } from '../context.ts';

type Pt = [number, number];

// Kept by MapViewport, so units survive tool switches; coordFormat also drives the status bar.
export interface MeasureOptions {
  subMode: MeasureSubMode;
  distanceUnit: DistanceUnit;
  areaUnit: AreaUnit;
  coordFormat: CoordFormat;
}

export const DEFAULT_MEASURE_OPTIONS: MeasureOptions = {
  subMode: 'distance',
  distanceUnit: 'nm',
  areaUnit: 'sqkm',
  coordFormat: 'dd',
};

export function measureMetrics(pts: Pt[], subMode: MeasureSubMode) {
  let nm = 0;
  let km = 0;
  let bearing: number | null = null;
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1], pts[i]];
    nm += haversineDistanceNm(a[0], a[1], b[0], b[1]);
    km += haversineDistanceKm(a[0], a[1], b[0], b[1]);
    bearing = computeBearingDeg(a[0], a[1], b[0], b[1]);
  }
  const isArea = subMode === 'area' && pts.length >= 3;
  const [first, last] = [pts[0], pts[pts.length - 1]];
  return {
    nm,
    km,
    bearing,
    areaSqKm: isArea ? computePolygonAreaSqKm(pts) : 0,
    perimeterNm: isArea ? nm + haversineDistanceNm(last[0], last[1], first[0], first[1]) : nm,
  };
}

export const formatDistance = (nm: number, km: number, unit: DistanceUnit) =>
  unit === 'nm'
    ? `${nm.toFixed(2)} NM`
    : unit === 'km'
      ? `${km.toFixed(2)} km`
      : `${Math.round(km * 1000).toLocaleString()} m`;

export const formatArea = (sqKm: number, unit: AreaUnit) =>
  unit === 'sqkm'
    ? `${sqKm.toFixed(2)} sq.km`
    : unit === 'sqnm'
      ? `${(sqKm / 3.429904).toFixed(2)} sq.NM`
      : `${Math.round(sqKm * 1_000_000).toLocaleString()} sq.m`;

export const formatBearing = (deg: number | null) =>
  `${String(Math.round(deg ?? 0)).padStart(3, '0')}°T`;

const AMBER = '#F59E0B';
const vertex = (pt: Pt, label: string) =>
  L.circleMarker(pt, {
    radius: 4,
    color: AMBER,
    fillColor: '#FFFFFF',
    fillOpacity: 1,
    weight: 2,
  }).bindTooltip(label, { permanent: false });

function drawPreview(group: L.LayerGroup, subMode: MeasureSubMode, pts: Pt[], pos: Pt | null) {
  if (subMode === 'position') {
    if (!pos) return;
    const ring = { radius: 7, color: AMBER, fillColor: AMBER, fillOpacity: 0.2, weight: 2 };
    L.circleMarker(pos, ring).addTo(group);
    L.circleMarker(pos, {
      radius: 2.5,
      color: '#FFFFFF',
      fillColor: AMBER,
      fillOpacity: 1,
      weight: 1.5,
    }).addTo(group);
    return;
  }
  if (pts.length === 0) return;
  (subMode === 'area' && pts.length >= 3
    ? L.polygon(pts, {
        color: AMBER,
        weight: 2,
        fillColor: AMBER,
        fillOpacity: 0.18,
        dashArray: '5 4',
      })
    : L.polyline(pts, { color: AMBER, weight: 2.5, dashArray: '5 5' })
  ).addTo(group);
  pts.forEach((pt, i) => vertex(pt, subMode === 'area' ? `V${i + 1}` : `WP ${i + 1}`).addTo(group));
}

const SELECT_CLASS =
  'px-2 py-1 text-[11px] font-mono rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090E1A] text-slate-800 dark:text-slate-200';
const BUTTON_CLASS =
  'px-2 py-1 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700';
const HINT_CLASS = 'text-slate-500 dark:text-slate-400 whitespace-nowrap';
const VALUE_CLASS = 'font-mono tabular-nums text-amber-600 dark:text-amber-400 whitespace-nowrap';

const SUB_MODES: Array<[MeasureSubMode, string]> = [
  ['distance', 'Distance'],
  ['area', 'Area'],
  ['position', 'Position'],
];

// Mounted only in measure mode; MapViewport remounts it to clear the points.
export function MeasureTool({
  options,
  onOptionsChange,
  onDone,
}: {
  options: MeasureOptions;
  onOptionsChange: (options: MeasureOptions) => void;
  onDone: () => void;
}) {
  const map = useMap();
  const { subMode, distanceUnit, areaUnit, coordFormat } = options;
  const [pts, setPts] = useState<Pt[]>([]);
  const [pos, setPos] = useState<Pt | null>(null);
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
      if (subMode === 'position') setPos(pt);
      else setPts((prev) => [...prev, pt]);
    };
    map.on('click', onClick);
    return () => {
      map.off('click', onClick);
    };
  }, [map, subMode]);

  useEffect(() => {
    group.clearLayers();
    drawPreview(group, subMode, pts, pos);
  }, [group, subMode, pts, pos]);

  const clear = () => {
    setPts([]);
    setPos(null);
  };
  const set = (patch: Partial<MeasureOptions>) => onOptionsChange({ ...options, ...patch });
  const m = measureMetrics(pts, subMode);

  return (
    <div className="absolute bottom-12 left-1/2 -translate-x-1/2 z-[460] bg-white/95 dark:bg-[#0F172A]/95 border border-slate-200 dark:border-slate-800 rounded-md px-3 py-2 shadow-md flex flex-wrap items-center justify-center gap-2.5 text-xs max-w-[calc(100%-24px)]">
      <div className="flex items-center bg-slate-100 dark:bg-[#090E1A] p-0.5 rounded border border-slate-200 dark:border-slate-800">
        {SUB_MODES.map(([sub, label]) => (
          <button
            key={sub}
            type="button"
            onClick={() => {
              set({ subMode: sub });
              clear();
            }}
            className={`px-2 py-1 text-[11px] font-medium rounded transition-colors ${
              subMode === sub
                ? 'bg-amber-500 text-slate-950'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {subMode === 'distance' && (
        <select
          value={distanceUnit}
          onChange={(e) => set({ distanceUnit: e.target.value as DistanceUnit })}
          aria-label="Distance unit"
          className={SELECT_CLASS}
        >
          <option value="nm">Nautical Mile (NM)</option>
          <option value="km">Kilometers (km)</option>
          <option value="m">Meters (m)</option>
        </select>
      )}
      {subMode === 'area' && (
        <select
          value={areaUnit}
          onChange={(e) => set({ areaUnit: e.target.value as AreaUnit })}
          aria-label="Area unit"
          className={SELECT_CLASS}
        >
          <option value="sqkm">sq.km</option>
          <option value="sqnm">sq.NM</option>
          <option value="sqm">sq.m</option>
        </select>
      )}
      {subMode === 'position' && (
        <select
          value={coordFormat}
          onChange={(e) => set({ coordFormat: e.target.value as CoordFormat })}
          aria-label="Coordinate format"
          className={SELECT_CLASS}
        >
          <option value="dd">Decimal Degrees (DD)</option>
          <option value="dm">Degree Minute (DM)</option>
          <option value="dms">Deg Min Sec (DMS)</option>
        </select>
      )}

      {subMode === 'distance' &&
        (pts.length < 2 ? (
          <span className={HINT_CLASS}>Click 2+ points on the map.</span>
        ) : (
          <span className={VALUE_CLASS}>
            {formatDistance(m.nm, m.km, distanceUnit)} · Bearing {formatBearing(m.bearing)}
          </span>
        ))}

      {subMode === 'area' &&
        (pts.length < 3 ? (
          <span className={HINT_CLASS}>
            Click {3 - pts.length}+ corners to measure polygon area.
          </span>
        ) : (
          <span className={VALUE_CLASS}>
            Area {formatArea(m.areaSqKm, areaUnit)} · Perimeter {m.perimeterNm.toFixed(2)} NM
          </span>
        ))}

      {subMode === 'position' &&
        (!pos ? (
          <span className={HINT_CLASS}>Click anywhere on the map to pin coordinates.</span>
        ) : (
          <span className={VALUE_CLASS}>{formatCoordinate(pos[0], pos[1], coordFormat)}</span>
        ))}

      {subMode !== 'position' && pts.length > 0 && (
        <button
          type="button"
          onClick={() => setPts((p) => p.slice(0, -1))}
          className={BUTTON_CLASS}
        >
          Undo
        </button>
      )}
      <button type="button" onClick={clear} className={BUTTON_CLASS}>
        Clear
      </button>
      <button
        type="button"
        onClick={onDone}
        className="px-2 py-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
      >
        Done
      </button>
    </div>
  );
}
