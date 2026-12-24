import type { RasterSourceSpecification } from 'maplibre-gl';

/**
 * Satellite imagery source.
 * - With VITE_MAPTILER_KEY: MapTiler Satellite (sharp, worldwide). The key is public (it is sent by the
 *   browser), so it must be a separate key restricted to your domain in the MapTiler dashboard.
 * - Without a key: USGS The National Map orthoimagery: US public domain, no key, USA only, up to zoom 16.
 * Tiles are always loaded straight from the provider (MapTiler forbids proxies and server-side caches).
 */
const KEY = String(import.meta.env.VITE_MAPTILER_KEY ?? '').trim();
/** MapTiler keys are short alphanumeric strings; anything else is ignored rather than put into a URL. */
export const MAPTILER_KEY = /^[A-Za-z0-9]{10,64}$/.test(KEY) ? KEY : '';

export function satelliteSource(key = MAPTILER_KEY): RasterSourceSpecification {
  if (key) {
    return {
      type: 'raster',
      url: `https://api.maptiler.com/tiles/satellite-v2/tiles.json?key=${encodeURIComponent(key)}`,
      tileSize: 512,
      attribution: '<a href="https://www.maptiler.com/copyright/" target="_blank" rel="noopener noreferrer">&copy; MapTiler</a> <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">&copy; OpenStreetMap contributors</a>',
    };
  }
  return {
    type: 'raster',
    tiles: ['https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}'],
    tileSize: 256,
    maxzoom: 16,
    bounds: [-180, 15, -60, 72],
    attribution: 'Imagery: <a href="https://www.usgs.gov/programs/national-geospatial-program/national-map" target="_blank" rel="noopener noreferrer">USGS The National Map</a>',
  };
}

export type MapLayer = 'scheme' | 'satellite';

/** WebGL is required by the map; old or locked-down browsers may not have it. */
export function hasWebGL(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}
