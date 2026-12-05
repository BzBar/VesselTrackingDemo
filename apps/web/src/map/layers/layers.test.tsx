// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup } from '@testing-library/react';
import L from 'leaflet';
import { Profiler, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  INITIAL_FLEET,
  INITIAL_GEOFENCES,
  THAILAND_FACILITIES,
} from '../../data/thailandFleetSeed.ts';
import { useGeofences } from '../../features/geofences/store.ts';
import { resetClientState } from '../../features/layout/session.ts';
import { addGisLayer, toggleWeatherLayer } from '../../stores/layers.ts';
import { toggleSeamarks } from '../../stores/map.ts';
import { selectAsset } from '../../stores/selection.ts';
import { applyTracks, trackStore } from '../../stores/tracks.ts';
import { setToolMode, useUi } from '../../stores/ui.ts';
import { countLayers, createTestMap, renderOnMap } from '../../test/leafletMap.tsx';
import type { MetOceanStation } from '../../types/tracking.ts';
import { DrawTool } from '../tools/draw.tsx';
import { DEFAULT_MEASURE_OPTIONS, MeasureTool } from '../tools/measure.tsx';
import { FacilitiesLayer } from './facilities.ts';
import { GeofencesLayer } from './geofences.ts';
import { GisOverlaysLayer } from './gisOverlays.tsx';
import { SeamarksLayer } from './seamarks.ts';
import { TracksLayer } from './tracks.ts';
import { TrailsLayer } from './trails.ts';
import { MetoceanLayer, RadarLayer, WindLayer } from './weather.tsx';

let map: L.Map;

beforeEach(() => {
  resetClientState();
  applyTracks(INITIAL_FLEET.slice(0, 3), [], [], true);
  map = createTestMap();
  // jsdom has no canvas; the wind canvas only needs getContext to not throw.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  map.remove();
  vi.restoreAllMocks();
});

// Weather data is server state: seed the query cache instead of fetching.
function withQueries(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(['weather', 'radar'], 'https://radar.test/{z}/{x}/{y}.png');
  client.setQueryData(['weather', 'marine'], [
    { id: 's1', name: 'Buoy', kind: 'buoy', lat: 9, lon: 101, sourceAlias: 'x' },
  ] as MetOceanStation[]);
  client.setQueryData(['weather', 'wind'], null);
  return <QueryClientProvider client={client}>{ui}</QueryClientProvider>;
}

const clickMap = (lat: number, lng: number) =>
  act(() => {
    map.fire('click', { latlng: L.latLng(lat, lng) });
  });

describe('map layers add their Leaflet objects and remove them on unmount', () => {
  const cases: Array<[string, () => ReactNode, () => void]> = [
    ['seamarks', () => <SeamarksLayer />, () => {}],
    ['facilities', () => <FacilitiesLayer />, () => {}],
    [
      'geofences',
      () => <GeofencesLayer canEdit />,
      () => useGeofences.setState({ geofences: INITIAL_GEOFENCES }),
    ],
    ['tracks', () => withQueries(<TracksLayer />), () => {}],
    ['trails', () => <TrailsLayer />, () => {}],
    [
      'gisOverlays',
      () => <GisOverlaysLayer />,
      () =>
        addGisLayer({
          id: 'g1',
          name: 'Blocks',
          kind: 'arcgis_mapserver',
          visible: true,
          opacity: 0.7,
          color: '#f00',
          crsLabel: 'WGS84',
          featureCount: 0,
          serviceUrl: 'https://gis.test/MapServer',
          arcgisMeta: { serviceName: 'b', capabilities: 'Map', isTiled: true },
        }),
    ],
    ['radar', () => withQueries(<RadarLayer />), () => toggleWeatherLayer('radar')],
    ['metocean', () => withQueries(<MetoceanLayer />), () => toggleWeatherLayer('wave')],
  ];

  it.each(cases)('%s', (_name, ui, arrange) => {
    arrange();
    const before = countLayers(map);
    const view = renderOnMap(map, ui());
    expect(countLayers(map)).toBeGreaterThan(before);
    view.unmount();
    expect(countLayers(map)).toBe(before);
  });

  it('facilities: one marker per facility', () => {
    renderOnMap(map, <FacilitiesLayer />);
    let markers = 0;
    map.eachLayer((l) => {
      if (l instanceof L.Marker) markers++;
    });
    expect(markers).toBe(THAILAND_FACILITIES.length);
  });

  it('seamarks: toggling off removes the tile layer', () => {
    renderOnMap(map, <SeamarksLayer />);
    const on = countLayers(map);
    act(() => toggleSeamarks());
    expect(countLayers(map)).toBe(on - 1);
  });

  it('wind: removes its canvas on unmount', () => {
    const view = renderOnMap(map, withQueries(<WindLayer />));
    expect(view.container.querySelector('canvas')).not.toBeNull();
    view.unmount();
    expect(document.querySelector('canvas')).toBeNull();
  });
});

describe('tracks layer', () => {
  const markerOf = (id: string) => {
    const asset = trackStore.getState().assets.find((a) => a.id === id)!;
    let found: L.Marker | undefined;
    map.eachLayer((l) => {
      if (l instanceof L.Marker && l.getLatLng().equals([asset.lat, asset.lon])) found = l;
    });
    return found;
  };

  it('moves markers on an update without re-rendering React, keeping the same marker', () => {
    let renders = 0;
    renderOnMap(
      map,
      withQueries(
        <Profiler id="tracks" onRender={() => renders++}>
          <TracksLayer />
        </Profiler>,
      ),
    );
    const [asset] = trackStore.getState().assets;
    const id = asset.id;
    const marker = markerOf(id);
    expect(marker).toBeDefined();
    const rendersBefore = renders;
    act(() => applyTracks([{ ...asset, lat: asset.lat + 0.01 }], [], []));
    expect(renders).toBe(rendersBefore);
    expect(markerOf(id)).toBe(marker);
  });

  it('keeps markers when the selection changes', () => {
    renderOnMap(map, withQueries(<TracksLayer />));
    const id = trackStore.getState().assets[0].id;
    const marker = markerOf(id);
    act(() => selectAsset(id));
    expect(markerOf(id)).toBe(marker);
  });

  it('dims stale tracks', () => {
    renderOnMap(map, withQueries(<TracksLayer />));
    const id = trackStore.getState().assets[0].id;
    expect(markerOf(id)?.options.opacity).toBe(1);
    act(() => applyTracks([], [id], []));
    expect(markerOf(id)?.options.opacity).toBe(0.4);
  });
});

describe('map tools clean up their preview and listeners', () => {
  it('measure', () => {
    const clicksBefore = map.listens('click');
    const view = renderOnMap(
      map,
      <MeasureTool
        options={DEFAULT_MEASURE_OPTIONS}
        onOptionsChange={() => {}}
        onDone={() => {}}
      />,
    );
    const before = countLayers(map);
    clickMap(9, 101);
    clickMap(10, 101);
    expect(countLayers(map)).toBeGreaterThan(before);
    expect(view.getByText(/NM · Bearing 000°T/)).toBeTruthy();
    view.unmount();
    expect(countLayers(map)).toBe(0);
    expect(map.listens('click')).toBe(clicksBefore);
  });

  it('draw circle emits the geometry and cleans up', () => {
    act(() => setToolMode('draw_circle'));
    const view = renderOnMap(map, <DrawTool mode="draw_circle" onCancel={() => {}} />);
    clickMap(9, 101);
    expect(countLayers(map)).toBeGreaterThan(0);
    clickMap(10, 101);
    expect(useUi.getState().draftGeometry).toEqual({
      kind: 'circle',
      center: [9, 101],
      radiusNm: 60,
    });
    view.unmount();
    expect(countLayers(map)).toBe(0);
    expect(map.listens('click')).toBe(false);
  });
});
