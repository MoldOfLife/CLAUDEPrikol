import { describe, expect, it } from 'vitest';
import { MAP_MARKERS, validMarkers } from '../src/mapMarkers';
import { satelliteSource } from '../src/satellite';
// @ts-ignore plain JS module
import { CONNECT_HOSTS, IMG_HOSTS } from '../../../security/headers.mjs';

describe('satellite source', () => {
  it('without a key uses the public-domain USGS imagery, straight from USGS', () => {
    const s = satelliteSource('');
    expect(s.tiles?.[0]).toMatch(/^https:\/\/basemap\.nationalmap\.gov\//);
    expect(s.attribution).toContain('USGS');
    expect(s.maxzoom).toBe(16);
  });
  it('with a key uses MapTiler with the required attribution', () => {
    const s = satelliteSource('AbC123def456');
    expect(s.url).toBe('https://api.maptiler.com/tiles/satellite-v2/tiles.json?key=AbC123def456');
    expect(s.attribution).toContain('&copy; MapTiler');
    expect(s.attribution).toContain('OpenStreetMap contributors');
  });
  it('every map host is allowed by the CSP (and nothing is loaded from elsewhere)', () => {
    for (const src of [satelliteSource(''), satelliteSource('AbC123def456')]) {
      const origin = new URL(src.url ?? src.tiles![0]).origin;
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
