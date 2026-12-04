import shp, { combine, parseDbf, parseShp } from 'shpjs';
import type { GeoJsonFeatureCollection, GeofenceZone } from '../types/tracking.ts';

export interface ParsedShapefileResult {
  layerName: string;
  geojson: GeoJsonFeatureCollection;
  featureCount: number;
  polygonCount: number;
  crsLabel: string;
  thailandWarning?: string;
}

const NON_WGS84_TOKENS = [
  'UTM',
  'TRANSVERSE_MERCATOR',
  'MERCATOR',
  'INDIAN_1975',
  'INDIAN 1975',
  'PROJECTION[',
  'UNIT["METER"',
  'UNIT["METRE"',
];

function extractCoordPairs(coords: unknown, acc: Array<[number, number]>): void {
  if (!Array.isArray(coords) || coords.length === 0) return;
  if (typeof coords[0] === 'number' && typeof coords[1] === 'number') {
    acc.push([coords[0], coords[1]]);
    return;
  }
  for (const child of coords) {
    extractCoordPairs(child, acc);
  }
}

function validateWgs84GeoJson(
  fc: GeoJsonFeatureCollection,
  prjText?: string,
): { thailandWarning?: string } {
  if (prjText) {
    const upper = prjText.toUpperCase();
    const isProjected =
      upper.includes('PROJCS[') || NON_WGS84_TOKENS.some((token) => upper.includes(token));
    if (isProjected) {
      throw new Error(
        'Rejected non-WGS84 Shapefile (.prj indicates a projected CRS such as UTM or Indian 1975). Please reproject to WGS84 (EPSG:4326) first.',
      );
    }
  }

  const allCoords: Array<[number, number]> = [];
  for (const feat of fc.features) {
    if (feat.geometry) {
      extractCoordPairs(feat.geometry.coordinates, allCoords);
    }
  }

  if (allCoords.length === 0) {
    throw new Error('Shapefile contains no valid geometries.');
  }

  let anyInThailand = false;
  for (const [lon, lat] of allCoords) {
    if (
      !Number.isFinite(lon) ||
      !Number.isFinite(lat) ||
      lon < -180 ||
      lon > 180 ||
      lat < -90 ||
      lat > 90
    ) {
      throw new Error(
        `Coordinates out of WGS84 degree range (${lon.toFixed(2)}, ${lat.toFixed(2)}). Projected coordinates (meters) are not supported—please export in WGS84 (EPSG:4326).`,
      );
    }
    if (lat >= 3 && lat <= 22 && lon >= 94 && lon <= 108) {
      anyInThailand = true;
    }
  }

  return {
    thailandWarning: anyInThailand
      ? undefined
      : 'WGS84 validated, though geometries fall outside Thailand maritime bounds (3°N–22°N, 94°E–108°E).',
  };
}

export async function parseShapefileUpload(
  files: FileList | File[],
): Promise<ParsedShapefileResult> {
  const fileArray = Array.from(files);
  if (fileArray.length === 0) {
    throw new Error('No file selected.');
  }

  const zipFile = fileArray.find((f) => f.name.toLowerCase().endsWith('.zip'));
  const shpFile = fileArray.find((f) => f.name.toLowerCase().endsWith('.shp'));
  const dbfFile = fileArray.find((f) => f.name.toLowerCase().endsWith('.dbf'));
  const prjFile = fileArray.find((f) => f.name.toLowerCase().endsWith('.prj'));

  let prjText: string | undefined;
  if (prjFile) {
    prjText = await prjFile.text();
  }

  let rawCollection: GeoJsonFeatureCollection;
  let baseName: string;

  if (zipFile) {
    baseName = zipFile.name.replace(/\.zip$/i, '');
    const buf = await zipFile.arrayBuffer();
    const parsed = await shp(buf);
    if (Array.isArray(parsed)) {
      const mergedFeatures = parsed.flatMap((layer) => layer.features ?? []);
      rawCollection = { type: 'FeatureCollection', features: mergedFeatures };
    } else {
      rawCollection = parsed as GeoJsonFeatureCollection;
    }
  } else if (shpFile) {
    baseName = shpFile.name.replace(/\.shp$/i, '');
    const shpBuf = await shpFile.arrayBuffer();
    const geometries = parseShp(shpBuf, prjText);
    if (dbfFile) {
      const dbfBuf = await dbfFile.arrayBuffer();
      const props = parseDbf(dbfBuf);
      rawCollection = combine([geometries, props]) as GeoJsonFeatureCollection;
    } else {
      rawCollection = {
        type: 'FeatureCollection',
        features: geometries.map((geometry, idx) => ({
          type: 'Feature',
          properties: { FID: idx + 1, SOURCE: shpFile.name },
          geometry,
        })),
      };
    }
  } else {
    throw new Error(
      'Please upload a .shp file (optionally paired with .dbf/.prj) or a .zip Shapefile archive.',
    );
  }

  const { thailandWarning } = validateWgs84GeoJson(rawCollection, prjText);

  const polygonCount = rawCollection.features.filter(
    (f) => f.geometry?.type === 'Polygon' || f.geometry?.type === 'MultiPolygon',
  ).length;

  return {
    layerName: baseName,
    geojson: rawCollection,
    featureCount: rawCollection.features.length,
    polygonCount,
    crsLabel: 'WGS84 (EPSG:4326)',
    thailandWarning,
  };
}

/**
 * Extracts polygon geometries from a WGS84 GeoJSON FeatureCollection into GeofenceZones.
 */
export function convertShapefilePolygonsToGeofences(
  layerName: string,
  fc: GeoJsonFeatureCollection,
  color: string,
): GeofenceZone[] {
  const zones: GeofenceZone[] = [];

  fc.features.forEach((feat, index) => {
    if (!feat.geometry) return;
    const labelProp =
      feat.properties?.NAME ||
      feat.properties?.name ||
      feat.properties?.ZONE ||
      feat.properties?.Zone_Name ||
      `${layerName} #${index + 1}`;

    const toLatLonRing = (ring: number[][]): Array<[number, number]> =>
      ring.map(([lon, lat]) => [lat, lon]);

    if (feat.geometry.type === 'Polygon') {
      const coords = feat.geometry.coordinates as number[][][];
      if (coords.length > 0 && coords[0].length >= 3) {
        zones.push({
          id: `shp-gf-${Date.now()}-${index}`,
          name: String(labelProp),
          description: `Promoted from WGS84 shapefile "${layerName}"`,
          geometry: {
            kind: 'polygon',
            rings: coords.map(toLatLonRing),
          },
          source: 'shapefile',
          ruleType: 'entry_exit',
          targetMode: 'all',
          targetValues: [],
          severity: 'warning',
          enabled: true,
          color,
        });
      }
    } else if (feat.geometry.type === 'MultiPolygon') {
      const polys = feat.geometry.coordinates as number[][][][];
      polys.forEach((poly, pIdx) => {
        if (poly.length > 0 && poly[0].length >= 3) {
          zones.push({
            id: `shp-gf-${Date.now()}-${index}-${pIdx}`,
            name: `${String(labelProp)} (${pIdx + 1})`,
            description: `Promoted from WGS84 shapefile "${layerName}"`,
            geometry: {
              kind: 'polygon',
              rings: poly.map(toLatLonRing),
            },
            source: 'shapefile',
            ruleType: 'entry_exit',
            targetMode: 'all',
            targetValues: [],
            severity: 'warning',
            enabled: true,
            color,
          });
        }
      });
    }
  });

  return zones;
}

/**
 * Generates a real valid ESRI binary .shp (Polygon type 5) in WGS84
 * covering a Gulf of Thailand Subsea Pipeline Corridor so operators can test
 * native .shp binary parsing immediately without needing an external file.
 */
export function buildSampleGulfCorridorShpFile(): File {
  // Two WGS84 polygon zones in the Gulf of Thailand (lon, lat)
  const poly1: Array<[number, number]> = [
    [101.02, 8.95],
    [101.36, 8.95],
    [101.42, 9.24],
    [101.08, 9.24],
    [101.02, 8.95],
  ];
  const poly2: Array<[number, number]> = [
    [101.85, 7.82],
    [102.22, 7.82],
    [102.25, 8.15],
    [101.88, 8.15],
    [101.85, 7.82],
  ];
  const polygons = [poly1, poly2];

  // Calculate record sizes (in 16-bit words)
  // Polygon record content: 4 (shapeType) + 32 (bbox) + 4 (numParts) + 4 (numPoints) + 4*1 (parts) + 16*N (points)
  const recordByteLengths = polygons.map((pts) => 48 + pts.length * 16);
  const totalBytes = 100 + recordByteLengths.reduce((sum, len) => sum + 8 + len, 0);

  const buffer = new ArrayBuffer(totalBytes);
  const view = new DataView(buffer);

  // Main file header (100 bytes)
  view.setInt32(0, 9994, false); // Big-endian file code
  view.setInt32(24, totalBytes / 2, false); // File length in 16-bit words
  view.setInt32(28, 1000, true); // Little-endian version
  view.setInt32(32, 5, true); // Shape type 5 = Polygon
  view.setFloat64(36, 101.02, true); // Xmin
  view.setFloat64(44, 7.82, true); // Ymin
  view.setFloat64(52, 102.25, true); // Xmax
  view.setFloat64(60, 9.24, true); // Ymax

  let offset = 100;
  polygons.forEach((pts, idx) => {
    const contentBytes = recordByteLengths[idx];
    // Record header (big-endian)
    view.setInt32(offset, idx + 1, false);
    view.setInt32(offset + 4, contentBytes / 2, false);
    offset += 8;

    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const [x, y] of pts) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }

    // Record content (little-endian)
    view.setInt32(offset, 5, true); // Polygon
    view.setFloat64(offset + 4, minX, true);
    view.setFloat64(offset + 12, minY, true);
    view.setFloat64(offset + 20, maxX, true);
    view.setFloat64(offset + 28, maxY, true);
    view.setInt32(offset + 36, 1, true); // NumParts = 1
    view.setInt32(offset + 40, pts.length, true); // NumPoints
    view.setInt32(offset + 44, 0, true); // Parts[0] = 0

    let ptOffset = offset + 48;
    for (const [x, y] of pts) {
      view.setFloat64(ptOffset, x, true);
      view.setFloat64(ptOffset + 8, y, true);
      ptOffset += 16;
    }
    offset += contentBytes;
  });

  return new File([buffer], 'gulf_thailand_pipeline_wgs84.shp', {
    type: 'application/octet-stream',
  });
}
