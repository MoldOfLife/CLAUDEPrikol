import { describe, expect, it } from 'vitest';
import { MAP_MARKERS, validMarkers } from '../src/mapMarkers';
import { satelliteLayers } from '../src/satellite';
// @ts-ignore plain JS module
import { CONNECT_HOSTS, IMG_HOSTS } from '../../../security/headers.mjs';

describe('satellite imagery', () => {
  it('without a key: one seamless world mosaic under the USGS detail (no gaps where USGS has nothing)', () => {
    const [base, detail] = satelliteLayers('');
    expect(base.source.tiles?.[0]).toMatch(/^https:\/\/tiles\.maps\.eox\.at\/.*s2cloudless_3857/);
    expect(base.source.bounds).toBeUndefined(); // whole world, ocean included
    expect(base.source.attribution).toContain('Sentinel-2 cloudless');
    expect(detail.source.tiles?.[0]).toMatch(/^https:\/\/basemap\.nationalmap\.gov\//);
    expect(detail.source.minzoom).toBe(12); // USGS mixes other products below that: not used there
    expect(detail.source.attribution).toContain('USGS');
    expect(detail.layer.paint?.['raster-opacity']).toBeDefined(); // faded in, no hard switch while zooming
  });
  it('with a key uses MapTiler alone with the required attribution', () => {
    const l = satelliteLayers('AbC123def456');
    expect(l).toHaveLength(1);
    expect(l[0].source.url).toBe('https://api.maptiler.com/tiles/satellite-v2/tiles.json?key=AbC123def456');
    expect(l[0].source.attribution).toContain('&copy; MapTiler');
    expect(l[0].source.attribution).toContain('OpenStreetMap contributors');
  });
  it('every imagery host is allowed by the CSP (and nothing is loaded from elsewhere)', () => {
    for (const { source } of [...satelliteLayers(''), ...satelliteLayers('AbC123def456')]) {
      const origin = new URL(source.url ?? source.tiles![0]).origin;
      expect(CONNECT_HOSTS).toContain(origin);
      expect(IMG_HOSTS).toContain(origin);
    }
  });
});

describe('marker config', () => {
  it('the shipped marker is clearly an example', () => {
    expect(MAP_MARKERS.every((m) => m.example)).toBe(true);
    expect(MAP_MARKERS[0].title).toMatch(/EXAMPLE/);
  });
  it('drops broken or out-of-area markers', () => {
    const out = validMarkers([
      { title: 'ok', lat: 36, lon: -115 },
      { title: '', lat: 36, lon: -115 },
      { title: 'x', lat: Number.NaN, lon: -115 },
      { title: 'paris', lat: 48.8, lon: 2.3 },
    ]);
    expect(out.map((m) => m.title)).toEqual(['ok']);
  });
});
