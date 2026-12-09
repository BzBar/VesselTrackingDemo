// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GeofenceZone } from '../types/tracking.ts';
import { GeofenceRuleModal } from './GeofenceRuleModal.tsx';

afterEach(cleanup);

const fleets = [
  { id: 'f1', name: 'Offshore supply' },
  { id: 'f2', name: 'Crew boats' },
];
const vesselTypes = [{ id: 't1', name: 'Tanker', colour: '#ff0000' }];

function open() {
  const onSave = vi.fn<(zone: GeofenceZone) => void>();
  render(
    <GeofenceRuleModal
      initialGeometry={{ kind: 'circle', center: [9, 101], radiusNm: 5 }}
      fleets={fleets}
      vesselTypes={vesselTypes}
      onSave={onSave}
      onCancel={() => {}}
    />,
  );
  return onSave;
}

describe('GeofenceRuleModal targets', () => {
  it('offers the four modes, defaulting to All assets', () => {
    const onSave = open();
    for (const name of ['All assets', 'Fleet', 'Vessel type', 'Specific vessels']) {
      expect(screen.getByRole('button', { name })).toBeTruthy();
    }
    expect(screen.getByRole('button', { name: 'All assets' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save Rule' }));
    expect(onSave.mock.calls[0][0]).toMatchObject({ targetMode: 'all', targetValues: [] });
  });

  it('saves the picked fleet ids', () => {
    const onSave = open();
    fireEvent.click(screen.getByRole('button', { name: 'Fleet' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Crew boats' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Rule' }));
    expect(onSave.mock.calls[0][0]).toMatchObject({ targetMode: 'by_group', targetValues: ['f2'] });
  });

  it('lists vessel types and saves their ids', () => {
    const onSave = open();
    fireEvent.click(screen.getByRole('button', { name: 'Vessel type' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Tanker' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Rule' }));
    expect(onSave.mock.calls[0][0]).toMatchObject({ targetMode: 'by_type', targetValues: ['t1'] });
  });

  it('parses the MMSI text and refuses a bad one or an empty pick', () => {
    const onSave = open();
    fireEvent.click(screen.getByRole('button', { name: 'Fleet' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Rule' }));
    expect(screen.getByRole('alert').textContent).toBe('Pick at least one target.');
    fireEvent.click(screen.getByRole('button', { name: 'Specific vessels' }));
    const box = screen.getByRole('textbox', { name: 'Specific vessels' });
    fireEvent.change(box, { target: { value: '12345' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Rule' }));
    expect(screen.getByRole('alert').textContent).toBe('Not a 9-digit MMSI: 12345');
    fireEvent.change(box, { target: { value: '242424242, 567000001\n242424242' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Rule' }));
    expect(onSave.mock.calls[0][0]).toMatchObject({
      targetMode: 'by_asset_list',
      targetValues: ['242424242', '567000001'],
    });
  });
});

describe('GeofenceRuleModal style', () => {
  it('saves the default style untouched', () => {
    const onSave = open();
    fireEvent.click(screen.getByRole('button', { name: 'Save Rule' }));
    expect(onSave.mock.calls[0][0].style).toEqual({
      fill: true,
      fillOpacity: 0.15,
      weight: 2,
      dash: 'solid',
    });
  });

  it('saves no fill, weight 3 and dashed', () => {
    const onSave = open();
    fireEvent.click(screen.getByRole('button', { name: 'No fill' }));
    expect(screen.queryByLabelText('Opacity')).toBeNull();
    fireEvent.change(screen.getByLabelText(/Outline/), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Dashed' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Rule' }));
    expect(onSave.mock.calls[0][0].style).toMatchObject({ fill: false, weight: 3, dash: 'dashed' });
  });

  it('changes the fill opacity while fill is on', () => {
    const onSave = open();
    fireEvent.change(screen.getByLabelText('Opacity'), { target: { value: '0.4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Rule' }));
    expect(onSave.mock.calls[0][0].style.fillOpacity).toBe(0.4);
  });
});
