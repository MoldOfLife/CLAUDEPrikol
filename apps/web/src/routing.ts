/**
 * Routes for the page: one shape (`Route`) whatever the source.
 * First our own /api/route (HERE truck → Valhalla truck → OSRM), and if that function is not there
 * (old static hosting, offline dev) the OSRM demo straight from the browser, as before.
 */
import { getRoutes, TRUCK_MPH, type Approach, type Place, type Route } from './geo';
import { cleanText } from './safe';

export type RouteSource = 'here' | 'valhalla' | 'osrm';
export interface RouteWarning { code: string; title: string; critical: boolean }

/** Truck size and weight in US units (what dispatchers know). */
export interface TruckSpec { heightIn: number; widthIn: number; lengthFt: number; weightLb: number; axles: number; hazmat: boolean }
export const DEFAULT_TRUCK: TruckSpec = { heightIn: 162, widthIn: 102, lengthFt: 72, weightLb: 80_000, axles: 5, hazmat: false };

export interface RouteResult { routes: Route[]; source: RouteSource; truck: boolean }

/** Google polyline, 6 digits. */
export function decodePoly6(s: string): [number, number][] {
  const out: [number, number][] = [];
  let i = 0, lat = 0, lon = 0;
  const next = () => {
    let r = 0, sh = 0, b: number;
    do { b = s.charCodeAt(i++) - 63; r |= (b & 0x1f) << sh; sh += 5; } while (b >= 0x20 && i <= s.length);
    return r & 1 ? ~(r >> 1) : r >> 1;
  };
  while (i < s.length) { lat += next(); lon += next(); out.push([lat / 1e6, lon / 1e6]); }
  return out;
}

const SIDES = new Set(['left', 'right']);
function cleanApproach(a: any): Approach | undefined {
  if (!a || typeof a !== 'object') return undefined;
  const o: Approach = {};
  for (const k of ['highway', 'exit', 'toward', 'road'] as const) { const v = cleanText(a[k], 80); if (v) o[k] = v; }
  if (SIDES.has(a.side)) o.side = a.side;
  return Object.keys(o).length ? o : undefined;
}

/** Turns the server answer into routes; anything malformed is dropped. */
export function parseRouteAnswer(j: any): RouteResult {
  const source: RouteSource = j?.source === 'here' || j?.source === 'valhalla' ? j.source : 'osrm';
  const routes = (Array.isArray(j?.routes) ? j.routes : []).slice(0, 3).flatMap((r: any): Route[] => {
    const coords = typeof r?.poly === 'string' ? decodePoly6(r.poly) : [];
    const miles = Number(r?.miles);
    if (coords.length < 2 || !(miles > 0) || !coords.every(([a, b]) => Number.isFinite(a) && Number.isFinite(b))) return [];
    return [{
      coords, miles,
      truckMin: (miles / TRUCK_MPH) * 60,
      via: cleanText(r.via, 80),
      legMiles: Array.isArray(r.legMiles) ? r.legMiles.map(Number).filter((x: number) => Number.isFinite(x) && x >= 0) : [miles],
      approach: cleanApproach(r.approach),
      source,
      warnings: (Array.isArray(r.warnings) ? r.warnings : []).slice(0, 10).map((w: any) => ({
        code: cleanText(w?.code, 60), title: cleanText(w?.title, 200), critical: w?.critical === true,
      })),
    }];
  });
  return { routes, source, truck: source !== 'osrm' && j?.truck === true };
}

export class RouteError extends Error {
  constructor(readonly kind: 'offline' | 'notfound' | 'failed') { super(kind); }
}

export async function fetchRoutes(points: Place[], truck: TruckSpec, signal?: AbortSignal): Promise<RouteResult> {
  // the truck goes to the entry found on the address's own street, not to the middle of the building
  const pts = points.map((p) => p.access ?? p).map((p) => [+p.lat.toFixed(6), +p.lon.toFixed(6)]);
  if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new RouteError('offline');
  let r: Response | null = null;
  try {
    r = await fetch('/api/route', {
      method: 'POST', signal, headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ points: pts, truck, alternatives: pts.length === 2 }),
    });
  } catch (e) {
    if (signal?.aborted) throw e;
  }
  if (r?.ok) {
    const res = parseRouteAnswer(await r.json());
    if (!res.routes.length) throw new RouteError('notfound');
    return res;
  }
  if (r && r.status === 400) throw new RouteError('notfound');
  // no function here (404 / 405 on a plain static server) or it failed: the public demo, car profile
  try {
    const routes = await getRoutes(points, signal);
    return { routes: routes.map((x) => ({ ...x, source: 'osrm' as const, warnings: [] })), source: 'osrm', truck: false };
  } catch (e) {
    if (signal?.aborted) throw e;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new RouteError('offline');
    throw new RouteError(/not found/.test(String((e as Error).message)) ? 'notfound' : 'failed');
  }
}
