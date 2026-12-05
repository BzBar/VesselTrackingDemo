// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup } from '@testing-library/react';
import L from 'leaflet';
import type { ReactNode } from 'react';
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
import { selectAsset, toggleFollow, useSelection } from '../../stores/selection.ts';
import { applyTracks, trackStore } from '../../stores/tracks.ts';
import { setToolMode, useUi } from '../../stores/ui.ts';
import { countLayers, createTestMap, renderOnMap } from '../../test/leafletMap.tsx';
import type { MetOceanStation } from '../../types/tracking.ts';
import { DrawTool } from '../tools/draw.tsx';
import { FollowTool } from '../tools/follow.ts';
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

describe('tracks layer (canvas)', () => {
  // A 2D context whose methods are spies; rAF frames run only when the test flushes them.
  let ctx: Record<string, ReturnType<typeof vi.fn>>;
  let frames: FrameRequestCallback[];
  const flush = () => act(() => frames.splice(0).forEach((f) => f(0)));
  const draws = () => ctx.clearRect.mock.calls.length;

  beforeEach(() => {
    ctx = new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, {
      get: (t, k: string) => (t[k] ??= vi.fn()),
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      ctx as unknown as CanvasRenderingContext2D,
    );
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => frames.splice(0));
    vi.stubGlobal('Path2D', vi.fn());
    // jsdom maps have no size: put one track on the map centre, i.e. container point (0, 0).
    const [first] = trackStore.getState().assets;
    const c = map.getCenter();
    applyTracks(
      [{ ...first, lat: c.lat, lon: c.lng, name: '<img src=x onerror=alert(1)>' }],
      [],
      [],
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  const at = (type: string, x: number, y: number) =>
    act(() => {
      map
        .getContainer()
        .dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, bubbles: true }));
    });

  it('batches many store updates into one draw per frame, and skips frames with no change', () => {
    renderOnMap(map, withQueries(<TracksLayer />));
    flush();
    const before = draws();
    const [asset] = trackStore.getState().assets;
    act(() => {
      applyTracks([{ ...asset, headingDeg: 10 }], [], []);
      applyTracks([{ ...asset, headingDeg: 20 }], [], []);
      applyTracks([{ ...asset, headingDeg: 30 }], [], []);
    });
    expect(frames).toHaveLength(1);
    flush();
    expect(draws()).toBe(before + 1);
    flush();
    expect(draws()).toBe(before + 1);
  });

  it('click on a track selects it and opens a text-only popup; the map click does not fire', () => {
    renderOnMap(map, withQueries(<TracksLayer />));
    flush();
    const mapClick = vi.fn();
    map.on('click', mapClick);
    const id = trackStore.getState().assets[0].id;
    at('click', 3, 2);
    expect(useSelection.getState().selectedAssetId).toBe(id);
    const popup = document.querySelector('.leaflet-popup-content')!;
    expect(popup.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(popup.querySelector('img')).toBeNull();
    expect(mapClick).not.toHaveBeenCalled();
    at('click', 300, 300);
    expect(mapClick).toHaveBeenCalledTimes(1);
  });

  it('shows a pointer cursor only while hovering a track', () => {
    renderOnMap(map, withQueries(<TracksLayer />));
    flush();
    const container = map.getContainer();
    at('mousemove', 2, 2);
    expect(container.classList.contains('track-hover')).toBe(true);
    at('mousemove', 300, 300);
    expect(container.classList.contains('track-hover')).toBe(false);
  });

  it('redraws when the selection changes', () => {
    renderOnMap(map, withQueries(<TracksLayer />));
    flush();
    const before = draws();
    act(() => selectAsset(trackStore.getState().assets[1].id));
    flush();
    expect(draws()).toBe(before + 1);
  });

  it('unmount removes canvas, listeners and popup and stops drawing', () => {
    const moves = map.listens('move');
    const view = renderOnMap(map, withQueries(<TracksLayer />));
    flush();
    at('click', 0, 0);
    expect(document.querySelector('.leaflet-popup')).not.toBeNull();
    view.unmount();
    expect(map.listens('move')).toBe(moves);
    expect(map.getContainer().querySelector('canvas')).toBeNull();
    expect(document.querySelector('.leaflet-popup')).toBeNull();
    act(() => selectAsset(trackStore.getState().assets[2].id));
    at('click', 0, 0);
    expect(useSelection.getState().selectedAssetId).toBe(trackStore.getState().assets[2].id);
    const before = draws();
    act(() => applyTracks([trackStore.getState().assets[0]], [], []));
    flush();
    expect(draws()).toBe(before);
  });

  it('trails: one path per track, batched per frame, removed on unmount', () => {
    const [asset] = trackStore.getState().assets;
    act(() => applyTracks([{ ...asset, lat: asset.lat + 0.01 }], [], []));
    const view = renderOnMap(map, <TrailsLayer />);
    flush();
    const strokes = ctx.stroke.mock.calls.length;
    expect(strokes).toBeGreaterThan(0);
    expect(strokes).toBeLessThanOrEqual(trackStore.getState().assets.length);
    view.unmount();
    expect(map.getContainer().querySelector('canvas')).toBeNull();
  });
});

describe('follow tool', () => {
  it('pans to the followed track on each update and stops after unmount', () => {
    const panTo = vi.spyOn(map, 'panTo');
    const [asset] = trackStore.getState().assets;
    act(() => toggleFollow(asset.id));
    const view = renderOnMap(map, <FollowTool />);
    expect(panTo).toHaveBeenLastCalledWith([asset.lat, asset.lon], expect.anything());
    act(() => applyTracks([{ ...asset, lat: asset.lat + 0.1 }], [], []));
    expect(panTo).toHaveBeenLastCalledWith([asset.lat + 0.1, asset.lon], expect.anything());
    const calls = panTo.mock.calls.length;
    view.unmount();
    act(() => applyTracks([{ ...asset, lat: asset.lat + 0.2 }], [], []));
    expect(panTo).toHaveBeenCalledTimes(calls);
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
