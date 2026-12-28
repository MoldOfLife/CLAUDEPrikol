import type { RasterLayerSpecification, RasterSourceSpecification } from 'maplibre-gl';

/**
 * Satellite imagery.
 *
 * Why the old view had seams: it used only USGS The National Map. That service mixes different
 * imagery products by zoom (Blue Marble, Landsat, NAIP), and where it has nothing (ocean, outside the
 * coverage) it answers with an empty transparent tile or an HTML error page. The map background then
 * showed through as pale rectangles, and the ocean changed colour from tile to tile.
 *
 * Now, without a key, the imagery is built in three layers, each sharper than the one below:
 *  1. base: EOX Sentinel-2 cloudless 2016 (CC BY 4.0): one seamless, colour-balanced mosaic of the whole
 *     world, ocean included. Only for looking from far away: 10 m per pixel;
 *  2. middle: USGS orthoimagery (US public domain) faded in from zoom 12 over US land, 2.4 m per pixel at most.
 *     Its tiles are ready-made, so it is there at once while the next layer loads;
 *  3. close up, from zoom 14: NAIP air photos of the whole US, flown in 2021-2023, 0.3-0.6 m per pixel (single trailers
 *     at a dock can be told apart). USDA photos served by the US Forest Service, public domain, no key.
 *     The same photos on USGS's own server took 20 s and more per picture, here 1-5 s (December 2026).
 *     Where a layer has nothing (open sea), its picture is transparent and the one below shows.
 * With VITE_MAPTILER_KEY: MapTiler Satellite alone (one worldwide mosaic, sharpest).
 * Tiles always come straight from the provider (MapTiler forbids proxies and server-side caches).
 */
const KEY = String(import.meta.env.VITE_MAPTILER_KEY ?? '').trim();
/** MapTiler keys are short alphanumeric strings; anything else is ignored rather than put into a URL. */
export const MAPTILER_KEY = /^[A-Za-z0-9]{10,64}$/.test(KEY) ? KEY : '';

const NEW_TAB = 'target="_blank" rel="noopener noreferrer"';

/** Natural colours; the same settings for every layer so they blend; tiles fade in instead of popping. */
const TONE = { 'raster-saturation': 0, 'raster-contrast': 0, 'raster-fade-duration': 300, 'raster-resampling': 'linear' } as const;

/** NAIP air photos, drawn for exactly the piece asked: 512 px over a 512 px tile, so zoom 18 is the full 0.3 m per pixel. */
export const NAIP_URL = 'https://imagery.geoplatform.gov/iipp/rest/services/NAIP/NAIP_plus/ImageServer/exportImage'
  + '?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=512,512&format=jpgpng&transparent=true&f=image';
/** From this zoom the air photos are loaded, a zoom later they cover the layer below completely. */
export const NAIP_FROM = 14;

export interface SatLayer { source: RasterSourceSpecification; layer: Omit<RasterLayerSpecification, 'source'> }

export function satelliteLayers(key = MAPTILER_KEY): SatLayer[] {
  if (key) {
    return [{
      source: {
        type: 'raster',
        url: `https://api.maptiler.com/tiles/satellite-v2/tiles.json?key=${encodeURIComponent(key)}`,
        tileSize: 512,
        attribution: `<a href="https://www.maptiler.com/copyright/" ${NEW_TAB}>&copy; MapTiler</a> <a href="https://www.openstreetmap.org/copyright" ${NEW_TAB}>&copy; OpenStreetMap contributors</a>`,
      },
      layer: { id: 'sat', type: 'raster', paint: { ...TONE } },
    }];
  }
  return [
    {
      source: {
        type: 'raster',
        tiles: ['https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg'],
        tileSize: 256,
        maxzoom: 15,
        attribution: `<a href="https://s2maps.eu" ${NEW_TAB}>Sentinel-2 cloudless</a> by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2016)`,
      },
      layer: { id: 'sat', type: 'raster', paint: { ...TONE } },
    },
    {
      source: {
        type: 'raster',
        tiles: ['https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}'],
        tileSize: 256,
        minzoom: 12,
        maxzoom: 16,
        // lower 48, Alaska and Hawaii: no requests at all for the open ocean
        bounds: [-179.9, 18.5, -66.5, 71.5],
        attribution: `Imagery: <a href="https://www.usgs.gov/programs/national-geospatial-program/national-map" ${NEW_TAB}>USGS The National Map</a>`,
      },
      layer: {
        id: 'sat-hi', type: 'raster', minzoom: 12,
        paint: { ...TONE, 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 12, 0, 13.2, 1] },
      },
    },
    {
      source: {
        type: 'raster',
        tiles: [NAIP_URL],
        tileSize: 512,
        minzoom: NAIP_FROM,
        maxzoom: 18,
        bounds: [-179.9, 17.6, -65.1, 71.5],
        attribution: `Air photos: <a href="https://imagery.geoplatform.gov/iipp/rest/services/NAIP/NAIP_plus/ImageServer" ${NEW_TAB}>USDA NAIP 2021&ndash;2023</a>, US Forest Service`,
      },
      layer: {
        id: 'sat-naip', type: 'raster', minzoom: NAIP_FROM,
        // some states are photographed very bright: a little less light and more contrast keeps roofs and yards apart
        paint: { ...TONE, 'raster-contrast': 0.12, 'raster-brightness-max': 0.93, 'raster-saturation': 0.08, 'raster-opacity': ['interpolate', ['linear'], ['zoom'], NAIP_FROM, 0, NAIP_FROM + 0.6, 1] },
      },
    },
  ];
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
