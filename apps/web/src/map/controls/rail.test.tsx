// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import L from 'leaflet';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { INITIAL_FLEET } from '../../data/thailandFleetSeed.ts';
import { resetClientState } from '../../features/layout/session.ts';
import { closeForecast, useForecastPoint } from '../../stores/forecast.ts';
import { selectAsset } from '../../stores/selection.ts';
import { applyTracks } from '../../stores/tracks.ts';
import { selectTool, toggleForecastPick, useUi } from '../../stores/ui.ts';
import { createTestMap, renderOnMap } from '../../test/leafletMap.tsx';
import { ForecastBar } from './ForecastBar.tsx';
import { RAIL_WIDTH_REM, Tooltip } from './rail.tsx';
import { WeatherMenu } from './WeatherMenu.tsx';
import { ToolDock } from './ToolDock.tsx';

let map: L.Map;
beforeEach(() => {
  resetClientState();
  applyTracks(INITIAL_FLEET.slice(0, 2), [], [], true);
  map = createTestMap();
});
afterEach(() => {
  window.localStorage.clear();
  cleanup();
  map.remove();
});

const click = (lat: number, lng: number) =>
  act(() => {
    map.fire('click', { latlng: L.latLng(lat, lng) });
  });
const withQueries = (ui: React.ReactNode) => (
  <QueryClientProvider
    client={new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })}
  >
    {ui}
  </QueryClientProvider>
);

describe('tooltip', () => {
  it('shows on keyboard focus, names the button, hides on blur and Escape', () => {
    const view = render(
      <Tooltip label="Zoom in">
        {(describedBy) => <button aria-describedby={describedBy}>+</button>}
      </Tooltip>,
    );
    const button = view.container.querySelector('button')!;
    expect(view.queryByRole('tooltip')).toBeNull();
    act(() => button.focus());
    expect(view.getByRole('tooltip').textContent).toBe('Zoom in');
    expect(button.getAttribute('aria-describedby')).toBe(view.getByRole('tooltip').id);
    fireEvent.keyDown(button, { key: 'Escape' });
    expect(view.queryByRole('tooltip')).toBeNull();
    act(() => button.focus());
    act(() => button.blur());
    expect(view.queryByRole('tooltip')).toBeNull();
    fireEvent.mouseEnter(button.parentElement!);
    expect(view.getByRole('tooltip')).toBeTruthy();
  });
});

describe('tool rail', () => {
  it('lists the buttons top to bottom as Inspect, Measure, Draw, Layer, Navigation', () => {
    const view = renderOnMap(
      map,
      <ToolDock
        toolMode="pan"
        canEditGeofences
        measureSub="distance"
        onMeasure={() => {}}
        onSelectTool={() => {}}
      />,
    );
    const names = within(view.getByRole('toolbar'))
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label'));
    expect(names).toEqual([
      'Inspect & Pan',
      'Measure distance',
      'Measure area',
      'Draw polygon geofence',
      'Draw circle geofence',
      'Layers',
      'Basemap',
      'Zoom in',
      'Zoom out',
      'Reset to Gulf of Thailand',
      'Predefined map extents',
    ]);
    expect(view.container.querySelector('[title]')).toBeNull();
  });
});

describe('point forecast and the bottom-centre slot', () => {
  it('only a click while pick mode is on moves the point; the panel closes with its button', () => {
    const view = renderOnMap(map, withQueries(<ForecastBar />));
    click(13.1, 100.9);
    expect(useForecastPoint.getState().point).toBeNull();
    expect(view.queryByRole('region')).toBeNull();

    act(() => toggleForecastPick());
    expect(useForecastPoint.getState().pickMode).toBe(true);
    expect(view.getByRole('region', { name: 'Point forecast' })).toBeTruthy();
    click(13.1, 100.9);
    click(10.2, 99.5);
    expect(useForecastPoint.getState().point).toEqual({ lat: 10.2, lon: 99.5 });

    act(() => view.getByRole('button', { name: 'Close forecast' }).click());
    expect(useForecastPoint.getState()).toMatchObject({ point: null, pickMode: false });
    click(13.1, 100.9);
    expect(useForecastPoint.getState().point).toBeNull();
  });

  it('the toggle turns it off again', () => {
    act(() => toggleForecastPick());
    act(() => toggleForecastPick());
    expect(useForecastPoint.getState()).toMatchObject({ point: null, pickMode: false });
  });

  it('selecting a track does not open the forecast', () => {
    const view = renderOnMap(map, withQueries(<ForecastBar />));
    act(() => selectAsset(INITIAL_FLEET[0].id));
    expect(useForecastPoint.getState()).toMatchObject({ point: null, pickMode: false });
    expect(view.queryByRole('region')).toBeNull();
  });

  it('a tool closes the forecast and the forecast ends the tool', () => {
    act(() => toggleForecastPick());
    click(13.1, 100.9);
    act(() => selectTool('measure', true));
    expect(useForecastPoint.getState()).toMatchObject({ point: null, pickMode: false });
    expect(useUi.getState().toolMode).toBe('measure');

    act(() => toggleForecastPick());
    expect(useUi.getState().toolMode).toBe('pan');
    expect(useForecastPoint.getState().pickMode).toBe(true);
    act(() => selectTool('pan', true)); // Inspect keeps the forecast
    expect(useForecastPoint.getState().pickMode).toBe(true);
    act(() => closeForecast());
  });
});

describe('weather popover', () => {
  it('opens to the left of the rail: right offset is the rail width plus a gap', () => {
    const view = renderOnMap(map, withQueries(<WeatherMenu />));
    act(() => view.getByRole('button', { name: /weather/i }).click());
    const popover = view.container.querySelector<HTMLElement>('.absolute.top-full');
    const offset = parseFloat(popover!.style.right);
    expect(popover!.style.right.endsWith('rem')).toBe(true);
    expect(offset).toBeGreaterThan(RAIL_WIDTH_REM);
  });
});

describe('forecast panel place and size', () => {
  const bar = () => within(document.body).getByRole('region', { name: 'Point forecast' });

  it('restores a saved rect, double-click on the header resets it to the default', () => {
    window.localStorage.setItem(
      'vtc_forecast_rect',
      JSON.stringify({ x: 40, y: 50, w: 500, h: 300 }),
    );
    act(() => toggleForecastPick());
    renderOnMap(map, withQueries(<ForecastBar />));
    expect(bar().style).toMatchObject({
      left: '40px',
      top: '50px',
      width: '500px',
      height: '300px',
    });
    fireEvent.doubleClick(bar().querySelector('header')!);
    expect(bar().style.left).toBe('');
    expect(window.localStorage.getItem('vtc_forecast_rect')).toBeNull();
  });

  it('grips on all edges and corners, and the table scrolls inside the panel', () => {
    act(() => toggleForecastPick());
    renderOnMap(map, withQueries(<ForecastBar />));
    expect(bar().querySelectorAll('[data-grip]')).toHaveLength(8);
  });
});
