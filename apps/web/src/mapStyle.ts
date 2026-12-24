/**
 * Calm navigation look for the OpenFreeMap "liberty" vector style.
 *
 * The stock style is bright (saturated orange motorways, yellow arterials, strong green woods, deep-blue
 * water, black labels) and draws every shop and workshop as an icon. Here it is rebuilt as a light,
 * muted road map: neutral land, soft parks and water, white streets with thin grey edges, pale-yellow
 * arterials and warm highways, quiet grey labels, no business icons, flat buildings and house numbers
 * at street level. Only colours, widths, zoom ranges and which layers exist change: the data is the same.
 */
import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';

/** Below this zoom our own city / state labels are shown, above it the map's own. */
export const LABELS_FROM = 6.2;

export const C = {
  land: '#f4f2ee',
  residential: '#efede8',
  park: '#d3e8cc',
  wood: '#d8eacf',
  grass: '#dcecd3',
  sand: '#f3eedd',
  ice: '#eef3f4',
  water: '#a8d0ef',
  waterLine: '#9cc6ea',
  waterText: '#4b7aa6',
  hospital: '#f6e4e2',
  school: '#efeee4',
  cemetery: '#dde8d5',
  pitch: '#dfeccf',
  airport: '#eceae6',
  runway: '#e2e0db',
  building: '#e6e3de',
  buildingEdge: '#d9d5cf',
  street: '#ffffff',
  streetEdge: '#dedbd5',
  service: '#fbfbfa',
  serviceEdge: '#e5e2dd',
  arterial: '#fdf6dc',
  arterialEdge: '#e8dbab',
  highway: '#f8dc90',
  highwayEdge: '#e2bd66',
  rail: '#c9c7c3',
  path: '#f9f8f6',
  boundary: 'rgba(120,128,140,.55)',
  text: '#5f6368',
  textStrong: '#3c4043',
  roadText: '#6b6f74',
  halo: 'rgba(255,255,255,.92)',
} as const;

/** Layers that only add clutter for a truck dispatcher. */
const DROP = new Set([
  'natural_earth', // low-zoom shaded relief raster: heavy and noisy
  'poi_r1', 'poi_r7', 'poi_r20', // every shop, workshop, car repair, café ...
  'poi_transit', // bus and subway stops
  'building-3d', // extruded buildings: costly to draw, a top-down map does not need them
  'road_area_pattern', // patterned pedestrian squares
  'tunnel_transit_rail', 'tunnel_transit_rail_hatching', 'tunnel_major_rail_hatching',
  'road_transit_rail_hatching', 'bridge_transit_rail_hatching',
  'label_state', 'label_country_1', 'label_country_2', 'label_country_3', // our own US state labels instead
  'landcover_wetland', // wetland pattern
]);

type Kind = 'motorway' | 'arterial' | 'minor' | 'service' | 'path' | 'rail' | null;
function roadKind(id: string): Kind {
  if (/rail/.test(id)) return 'rail';
  if (/path_pedestrian/.test(id)) return 'path';
  if (/service_track/.test(id)) return 'service';
  if (/motorway/.test(id)) return 'motorway';
  if (/trunk_primary|secondary_tertiary|_link/.test(id)) return 'arterial';
  if (/minor|street/.test(id)) return 'minor';
  return null;
}

const ROAD_FILL: Record<Exclude<Kind, null>, [string, string]> = {
  motorway: [C.highway, C.highwayEdge],
  arterial: [C.arterial, C.arterialEdge],
  minor: [C.street, C.streetEdge],
  service: [C.service, C.serviceEdge],
  path: [C.path, C.serviceEdge],
  rail: [C.rail, C.rail],
};

/** Zoom from which each kind of road appears (fewer lines on the overview = calmer and faster). */
const ROAD_MINZOOM: Partial<Record<Exclude<Kind, null>, number>> = { minor: 11, service: 13.5, path: 15, rail: 10 };

const FILL: Record<string, string> = {
  park: C.park,
  landuse_residential: C.residential,
  landcover_wood: C.wood,
  landcover_grass: C.grass,
  landcover_ice: C.ice,
  landcover_sand: C.sand,
  landuse_pitch: C.pitch,
  landuse_track: C.pitch,
  landuse_cemetery: C.cemetery,
  landuse_hospital: C.hospital,
  landuse_school: C.school,
  water: C.water,
  aeroway_fill: C.airport,
};

function restyle(l: LayerSpecification): LayerSpecification | null {
  if (DROP.has(l.id)) return null;
  const id = l.id;

  if (l.type === 'background') return { ...l, paint: { 'background-color': C.land } };

  if (l.type === 'fill' && id in FILL) {
    const soft = id === 'landuse_residential' ? 0.7 : id.startsWith('landcover') || id === 'park' ? 0.85 : 1;
    return { ...l, paint: { 'fill-color': FILL[id], 'fill-opacity': soft, 'fill-antialias': id === 'water' } };
  }
  if (id === 'park_outline') return null; // a second outline around every park is noise
  if (id === 'building' && l.type === 'fill') {
    return { ...l, minzoom: 14, paint: { 'fill-color': C.building, 'fill-outline-color': C.buildingEdge, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 14, 0, 15, 1] } };
  }
  if (id.startsWith('waterway') && l.type === 'line') return { ...l, paint: { ...l.paint, 'line-color': C.waterLine } };
  if (id.startsWith('aeroway_') && l.type === 'line') return { ...l, paint: { ...l.paint, 'line-color': C.runway } };

  if (l.type === 'line' && l['source-layer'] === 'transportation') {
    const kind = roadKind(id);
    if (!kind) return l;
    const casing = id.endsWith('_casing');
    const [fill, edge] = ROAD_FILL[kind];
    const paint: Record<string, unknown> = { ...l.paint, 'line-color': casing ? edge : fill };
    if (kind === 'rail') paint['line-width'] = ['interpolate', ['exponential', 1.4], ['zoom'], 10, 0.6, 16, 1.6];
    if (id.startsWith('tunnel_')) paint['line-opacity'] = 0.6;
    if (kind === 'path') delete paint['line-dasharray'];
    const minzoom = Math.max(l.minzoom ?? 0, ROAD_MINZOOM[kind] ?? 0);
    return { ...l, minzoom, paint } as LayerSpecification;
  }

  if (id === 'boundary_3' && l.type === 'line') {
    // state lines from the map's own data (no extra download), solid and visible from the first zoom
    const { minzoom: _m, ...rest } = l;
    return { ...rest, paint: { 'line-color': C.boundary, 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 0.7, 7, 1.2, 11, 1.8] } };
  }
  if (id === 'boundary_2' && l.type === 'line') return { ...l, paint: { ...l.paint, 'line-color': 'rgba(110,116,126,.7)' } };

  if (l.type === 'symbol') {
    const halo = { 'text-halo-color': C.halo, 'text-halo-width': 1.4, 'text-halo-blur': 0.4 };
    if (id === 'label_city' || id === 'label_city_capital') {
      return { ...l, minzoom: LABELS_FROM, paint: { ...l.paint, 'text-color': C.textStrong, ...halo } };
    }
    if (id === 'label_town' || id === 'label_village' || id === 'label_other') {
      const minzoom = id === 'label_town' ? Math.max(l.minzoom ?? 0, 8) : id === 'label_village' ? 10.5 : 12;
      return { ...l, minzoom, paint: { ...l.paint, 'text-color': id === 'label_town' ? C.textStrong : C.text, ...halo } };
    }
    if (id.startsWith('highway-name')) {
      return { ...l, paint: { ...l.paint, 'text-color': C.roadText, ...halo }, layout: { ...l.layout, 'text-font': ['Noto Sans Regular'] } };
    }
    if (id.startsWith('water_name') || id === 'waterway_line_label') {
      return { ...l, paint: { ...l.paint, 'text-color': C.waterText, ...halo } };
    }
    if (id === 'airport') return { ...l, minzoom: 9, paint: { ...l.paint, 'text-color': C.text, ...halo } };
    if (id === 'road_one_way_arrow' || id === 'road_one_way_arrow_opposite') return { ...l, minzoom: 16.5, paint: { ...l.paint, 'icon-opacity': 0.45 } };
    return l; // highway shields stay as they are: they are the main navigation signs
  }
  return l;
}

/** House numbers at street level, like a navigation map. */
function houseNumbers(source: string): LayerSpecification {
  return {
    id: 'housenumber', type: 'symbol', source, 'source-layer': 'housenumber', minzoom: 17,
    layout: { 'text-field': ['get', 'housenumber'], 'text-font': ['Noto Sans Regular'], 'text-size': 10.5, 'text-padding': 3 },
    paint: { 'text-color': '#8a8d91', 'text-halo-color': C.halo, 'text-halo-width': 1 },
  };
}

export function tweakStyle(_prev: StyleSpecification | undefined, next: StyleSpecification): StyleSpecification {
  const layers: LayerSpecification[] = [];
  for (const l of next.layers) {
    const r = restyle(l);
    if (r) layers.push(r);
  }
  const vector = Object.entries(next.sources).find(([, s]) => s.type === 'vector')?.[0];
  if (vector) {
    const at = layers.findIndex((l) => l.id.startsWith('highway-name'));
    layers.splice(at < 0 ? layers.length : at, 0, houseNumbers(vector));
  }
  return { ...next, projection: { type: 'mercator' }, layers };
}
