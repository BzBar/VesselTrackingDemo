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
import { setLiveMapView, toggleSeamarks } from '../../stores/map.ts';
import { selectAsset, toggleFollow, useSelection } from '../../stores/selection.ts';
import { applyTracks, trackStore } from '../../stores/tracks.ts';
import { setToolMode, useUi } from '../../stores/ui.ts';
import { countLayers, createTestMap, renderOnMap } from '../../test/leafletMap.tsx';
import type { MetOceanStation } from '../../types/tracking.ts';
import { startForecast } from '../../stores/forecast.ts';
import { ForecastBar } from '../controls/ForecastBar.tsx';
import { DrawTool } from '../tools/draw.tsx';
import { FollowTool } from '../tools/follow.ts';
import { DEFAULT_MEASURE_OPTIONS, MeasureTool } from '../tools/measure.tsx';
import { FacilitiesLayer } from './facilities.ts';
import {
  setGeofenceMaster,
  showAllGeofences,
  toggleGeofence,
} from '../../stores/geofenceVisibility.ts';
import { GeofencesLayer } from './geofences.ts';
import { GisOverlaysLayer } from './gisOverlays.tsx';
import { SeamarksLayer } from './seamarks.ts';
import { TracksLayer } from './tracks.ts';
import { TrailsLayer } from './trails.ts';
import { buoyLabel, MetoceanLayer, RadarLayer, WaveLayer, WindLayer } from './weather.tsx';

let map: L.Map;

beforeEach(() => {
  resetClientState();
  applyTracks(INITIAL_FLEET.slice(0, 3), [], [], true);
  map = createTestMap();
  // jsdom has no canvas; the wind canvas only needs getContext to not throw.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
});

afterEach(() => {
  cleanup();
  map.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// Weather data is server state: seed the query cache instead of fetching.
function withQueries(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(['weather', 'radar'], 'https://radar.test/{z}/{x}/{y}.png');
  client.setQueryData(['weather', 'marine'], [
    { id: 's1', name: 'Buoy', kind: 'buoy', lat: 9, lon: 101, sourceAlias: 'x' },
  ] as MetOceanStation[]);
  client.setQueryData(['weather', 'wind'], null);
  client.setQueryData(['weather', 'waves'], null);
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
    ['trails', () => withQueries(<TrailsLayer />), () => {}],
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

  it('geofences: hidden ones are not drawn, the store keeps them all', () => {
    useGeofences.setState({ geofences: INITIAL_GEOFENCES });
    const before = countLayers(map);
    renderOnMap(map, <GeofencesLayer canEdit />);
    const all = countLayers(map) - before;
    expect(all).toBeGreaterThan(1);
    act(() => toggleGeofence(INITIAL_GEOFENCES[0].id));
    expect(countLayers(map) - before).toBeLessThan(all);
    act(() => setGeofenceMaster(false));
    expect(countLayers(map) - before).toBe(1); // only the empty layer group
    act(() => showAllGeofences());
    expect(countLayers(map) - before).toBe(all);
    expect(useGeofences.getState().geofences).toHaveLength(INITIAL_GEOFENCES.length);
  });

  it('radar: removed above the RainViewer zoom limit, back below it', () => {
    toggleWeatherLayer('radar');
    act(() => setLiveMapView({ lat: 9, lon: 101, zoom: 8 }));
    const before = countLayers(map);
    renderOnMap(map, withQueries(<RadarLayer />));
    expect(countLayers(map)).toBe(before);
    act(() => setLiveMapView({ lat: 9, lon: 101, zoom: 7 }));
    expect(countLayers(map)).toBeGreaterThan(before);
  });

  it('buoy label: name and wave height, a dash without one', () => {
    const st = { name: 'Gulf 1', waveHeightM: 1.234 } as MetOceanStation;
    expect(buoyLabel(st)).toBe('Gulf 1 : 1.2 m');
    expect(buoyLabel({ ...st, waveHeightM: undefined })).toBe('Gulf 1 : –');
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

  it('wave particles: own canvas, removed on unmount', () => {
    const view = renderOnMap(map, withQueries(<WaveLayer />));
    expect(view.container.querySelector('canvas')).not.toBeNull();
    view.unmount();
    expect(document.querySelector('canvas')).toBeNull();
  });
});

describe('forecast bar', () => {
  const T0 = Date.UTC(2026, 11, 9, 16) / 1000; // 23:00 in Bangkok
  const forecast = {
    source: 'open-meteo',
    fetchedAt: 'x',
    lat: 13.1,
    lon: 100.9,
    hours: [T0, T0 + 3600, T0 + 4 * 3600].map((t) => ({
      t,
      windKts: 12,
      gustKts: 18,
      windDirDeg: 45,
      tempC: 30,
      precipMm: 0,
      waveHeightM: null,
      wavePeriodS: null,
      waveDirDeg: null,
      weatherCode: 63,
      feelsC: 34,
      isDay: false,
    })),
  };

  it('picks a point on a map click, shows Bangkok hours, closes with its button', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    client.setQueryData(['weather', 'forecast', '13.1', '100.9'], forecast);
    const before = countLayers(map);
    const view = renderOnMap(
      map,
      <QueryClientProvider client={client}>
        <ForecastBar />
      </QueryClientProvider>,
    );
    expect(view.queryByRole('region')).toBeNull();
    act(() => startForecast());
    clickMap(13.1, 100.9);
    expect(await view.findByRole('region', { name: 'Point forecast' })).toBeTruthy();
    // Every 3 hours: 23:00 is dropped, 00:00 and 03:00 stay.
    expect(view.queryByRole('columnheader', { name: '23' })).toBeNull();
    expect(view.getByRole('columnheader', { name: '00' })).toBeTruthy();
    expect(view.getByRole('columnheader', { name: '03' })).toBeTruthy();
    expect(view.getAllByText('Thursday 10').length).toBeGreaterThan(0);
    expect(view.getAllByRole('img', { name: 'Rain' }).length).toBe(2); // weather icon per column
    expect(view.getAllByLabelText('no data').length).toBe(6); // 3 wave rows x 2 columns
    expect(countLayers(map)).toBeGreaterThan(before); // the point marker
    act(() => view.getByRole('button', { name: 'Close forecast' }).click());
    expect(view.queryByRole('region')).toBeNull();
    expect(countLayers(map)).toBe(before);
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
    // The rotor layer has its own canvas: keep its calls out of the track layer's counts.
    const rotorCtx = new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, {
      get: (t, k: string) => (t[k] ??= vi.fn()),
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
    ) {
      const rotors = this.parentElement?.classList.contains('leaflet-rotors-pane');
      return (rotors ? rotorCtx : ctx) as unknown as CanvasRenderingContext2D;
    } as never);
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

  it('trails: a dot per trail point from zoom 10 (below it only the selected), removed on unmount', () => {
    const [asset] = trackStore.getState().assets;
    const c = map.getCenter();
    act(() => applyTracks([{ ...asset, lat: asset.lat + 0.01 }], [], []));
    act(() =>
      applyTracks([{ ...trackStore.getState().assets[1], lat: c.lat, lon: c.lng }], [], []),
    );
    const view = renderOnMap(map, withQueries(<TrailsLayer />));
    const dots = () => {
      ctx.arc.mockClear();
      flush();
      return ctx.arc.mock.calls.length;
    };
    const [one, two] = trackStore.getState().assets;
    const points = one.trail.length + two.trail.length;
    expect(dots()).toBe(0); // zoom 7
    act(() => selectAsset(asset.id));
    expect(dots()).toBe(trackStore.getState().assets.find((a) => a.id === asset.id)!.trail.length);
    act(() => map.setZoom(11, { animate: false }));
    expect(dots()).toBe(points);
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
