declare module 'shpjs' {
  export interface ShpGeoJson {
    type: 'FeatureCollection';
    fileName?: string;
    features: Array<{
      type: 'Feature';
      properties: Record<string, unknown> | null;
      geometry: {
        type: string;
        coordinates: unknown;
      } | null;
    }>;
  }

  function shp(buffer: ArrayBuffer): Promise<ShpGeoJson | ShpGeoJson[]>;
  // Named exports only: the ESM build does not hang them on the default export.
  export function parseShp(
    buffer: ArrayBuffer,
    prj?: string,
  ): Array<{
    type: string;
    coordinates: unknown;
  }>;
  export function parseDbf(buffer: ArrayBuffer): Array<Record<string, unknown>>;
  export function combine(
    data: [Array<{ type: string; coordinates: unknown }>, Array<Record<string, unknown>>],
  ): ShpGeoJson;

  export default shp;
}
