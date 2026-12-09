// @vitest-environment jsdom
import L from 'leaflet';
import { describe, expect, it } from 'vitest';
import { plainText } from './plainText.ts';

describe('plainText', () => {
  it('keeps markup in a Leaflet tooltip as text', () => {
    const div = document.createElement('div');
    document.body.appendChild(div);
    const map = L.map(div).setView([9, 101], 7);
    const name = '<img src=x onerror="window.pwned=1">';
    const layer = L.circleMarker([9, 101]).bindTooltip(plainText(name)).addTo(map);
    layer.openTooltip();
    expect(document.querySelector('.leaflet-tooltip img')).toBeNull();
    expect(document.querySelector('.leaflet-tooltip')?.textContent).toBe(name);
  });
});
