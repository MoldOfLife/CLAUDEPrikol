/**
 * Property-level address resolution.
 *
 *  1. parse the request (number, street, city, state, ZIP)
 *  2. every geocoder answer is checked against it: a different house number, street, ZIP, city
 *     or state is reported, never silently accepted
 *  3. each answer carries how precise its point really is (building outline, address point,
 *     house-number range on the street, street only, area)
 *  4. answers for the same address from different sources are merged, the most precise point wins
 *  5. after a pick, the real building with that number is looked up in OpenStreetMap,
 *     and the place where a truck reaches the address's own street is found on the road network
 *
 * Nothing is invented: when a step finds no data, the place keeps the lower precision and says so.
 */
import { compareAddress, parseStreet, parseUsAddress, sameStreet, type Candidate, type Mismatch, type ParsedAddress } from './addressMatch';

/** How exactly the point marks the property, best first. */
export type Precision = 'building' | 'point' | 'range' | 'street' | 'area';

export interface PreciseFields {
  precision?: Precision;
  /** what in the answer contradicts the request */
  issues?: Mismatch[];
  /** number + street of the address, for checks and for arriving on the right road */
  street?: string;
  number?: string;
  /** where the truck reaches the address's street on the road network */
  access?: { lat: number; lon: number; road: string };
  /** building outline, [lon, lat] ring */
  footprint?: [number, number][];
  /** answer parts used for the check (not stored) */
  cand?: Candidate;
  /** which services gave this answer (not stored) */
  src?: string[];
}

interface P extends PreciseFields { label: string; sub: string; lat: number; lon: number; exact?: boolean; coords?: boolean }

export const PRECISION_RANK: Record<Precision, number> = { building: 5, point: 4, range: 3, street: 1, area: 0 };
/** Census address ranges are current official data; OSM's own ranges are older copies of them. */
const rank = (p: P) => PRECISION_RANK[p.precision ?? 'area'] + (p.precision === 'range' && p.src?.includes('census') ? 0.5 : 0);

const M_PER_DEG = 111_320;
export function meters(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const x = (b.lon - a.lon) * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180);
  return Math.hypot(x, b.lat - a.lat) * M_PER_DEG;
}

/** Check every answer against the request and mark the verified ones as exact. */
export function rate<T extends P>(want: ParsedAddress, list: T[]): T[] {
  return list.map((p) => {
    if (!want.number) return p;
    const issues = p.cand ? compareAddress(want, p.cand) : ['number' as Mismatch];
    const located = p.precision === 'building' || p.precision === 'point' || p.precision === 'range';
    return { ...p, issues, exact: issues.length === 0 && located };
  });
}

/** Same address from several services: one entry, with the most precise point. */
export function mergeSame<T extends P>(list: T[]): T[] {
  const out: T[] = [];
  const key = (p: P) => (p.number && p.street ? `${p.number}|${parseStreet(p.street).core}|${p.cand?.zip ?? ''}` : '');
  for (const p of list) {
    const k = key(p);
    const i = out.findIndex((o) => {
      if (k && key(o) === k) return meters(o, p) < 1500; // same number, street and ZIP: one property (a campus can be big)
      return meters(o, p) < (k || key(o) ? 25 : 150);
    });
    if (i < 0) { out.push(p); continue; }
    const o = out[i];
    const best = rank(p) > rank(o) ? p : o;
    const words = o.src?.includes('census') ? o : p.src?.includes('census') ? p : o; // USPS-style text
    out[i] = {
      ...best,
      label: words.label, sub: words.sub,
      issues: best.issues && o.issues && p.issues ? (o.issues.length <= p.issues.length ? o.issues : p.issues) : best.issues,
      exact: !!(o.exact || p.exact) && !!best.exact,
      src: [...new Set([...(o.src ?? []), ...(p.src ?? [])])],
    };
  }
  return out;
}

/**
 * Order: verified addresses (most precise first, then the ones more services agree on),
 * then answers that contradict the request (fewest contradictions first), then everything else.
 */
export function order<T extends P>(list: T[]): T[] {
  const group = (p: P) => (p.exact ? 0 : p.issues?.length ? 1 : 2);
  return list
    .map((p, i) => ({ p, i }))
    .sort((a, b) => group(a.p) - group(b.p)
      || (group(a.p) === 0 ? rank(b.p) - rank(a.p) || (b.p.src?.length ?? 0) - (a.p.src?.length ?? 0) : 0)
      || (group(a.p) === 1 ? (a.p.issues!.length - b.p.issues!.length) : 0)
      || a.i - b.i)
    .map((x) => x.p);
}

/** Several verified places in different ZIPs / towns (same address in another town): the user must choose. */
export function ambiguous(list: P[]): boolean {
  const ex = list.filter((p) => p.exact);
  const where = (p: P) => p.cand?.zip?.slice(0, 5) || (p.cand?.city ?? '').toLowerCase();
  return ex.length > 1 && ex.some((p) => where(p) !== where(ex[0]) || meters(p, ex[0]) > 5000);
}

export const parseRequest = parseUsAddress;

// ---- building lookup in OpenStreetMap ----

const OVERPASS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
];
const NUM_RE = /^\d{1,6}[A-Z]?(-\d{1,5})?$/;

interface OsmEl {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number; lon?: number;
  tags?: Record<string, string>;
  geometry?: { lat: number; lon: number }[];
  bounds?: { minlat: number; minlon: number; maxlat: number; maxlon: number };
}

const MAX_RING = 400;
function ringOf(e: OsmEl): [number, number][] | undefined {
  const g = e.geometry;
  if (e.type !== 'way' || !g || g.length < 4 || g.length > MAX_RING) return undefined;
  const a = g[0], z = g[g.length - 1];
  if (a.lat !== z.lat || a.lon !== z.lon) return undefined; // not closed: no area
  return g.map((p) => [p.lon, p.lat]);
}
function centerOf(e: OsmEl): { lat: number; lon: number } | null {
  if (typeof e.lat === 'number' && typeof e.lon === 'number') return { lat: e.lat, lon: e.lon };
  const ring = ringOf(e);
  if (ring) { // area centroid, so the pin lands on the roof, not on a corner
    // relative to the first corner: raw degrees lose the precision a building needs
    const [ox, oy] = ring[0];
    let A = 0, x = 0, y = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      const x0 = ring[i][0] - ox, y0 = ring[i][1] - oy, x1 = ring[i + 1][0] - ox, y1 = ring[i + 1][1] - oy;
      const f = x0 * y1 - x1 * y0;
      A += f; x += (x0 + x1) * f; y += (y0 + y1) * f;
    }
    if (Math.abs(A) > 1e-16) return { lon: ox + x / (3 * A), lat: oy + y / (3 * A) };
  }
  if (e.bounds) return { lat: (e.bounds.minlat + e.bounds.maxlat) / 2, lon: (e.bounds.minlon + e.bounds.maxlon) / 2 };
  return null;
}
export function insideRing(pt: { lat: number; lon: number }, ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > pt.lat) !== (yj > pt.lat) && pt.lon < ((xj - xi) * (pt.lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export interface BuildingHit { lat: number; lon: number; precision: 'building' | 'point'; footprint?: [number, number][] }

/**
 * From an Overpass answer: the object that carries exactly this house number on this street
 * (ZIP / city not contradicting), nearest to where the geocoder put it; then its building outline.
 */
export function pickBuilding(els: OsmEl[], want: ParsedAddress, near: { lat: number; lon: number }): BuildingHit | null {
  const addr = els.filter((e) => {
    const t = e.tags ?? {};
    if (!t['addr:housenumber'] || !t['addr:street']) return false;
    return compareAddress(want, {
      number: t['addr:housenumber'], street: t['addr:street'], city: t['addr:city'], state: t['addr:state'], zip: t['addr:postcode'],
    }).length === 0;
  });
  const located = addr.map((e) => ({ e, c: centerOf(e) })).filter((x): x is { e: OsmEl; c: { lat: number; lon: number } } => !!x.c)
    .sort((a, b) => meters(a.c, near) - meters(b.c, near));
  const hit = located[0];
  if (!hit) return null;
  const own = ringOf(hit.e);
  if (own && hit.e.tags?.building) return { ...hit.c, precision: 'building', footprint: own };
  // an address point (or a parcel): the building that contains it
  const bld = els.filter((e) => e.type === 'way' && e.tags?.building && !e.tags['addr:housenumber'])
    .map((e) => ({ e, ring: ringOf(e) })).find((x) => x.ring && insideRing(hit.c, x.ring));
  if (bld?.ring) {
    const c = centerOf(bld.e) ?? hit.c;
    return { ...c, precision: 'building', footprint: bld.ring };
  }
  return { ...hit.c, precision: 'point' };
}

async function overpass(query: string, signal?: AbortSignal): Promise<OsmEl[]> {
  for (const url of OVERPASS) {
    if (signal?.aborted) break;
    try {
      const r = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: query }), signal: timeoutSignal(signal, 9000) });
      if (!r.ok) continue;
      const j = await r.json() as { elements?: OsmEl[] };
      if (Array.isArray(j.elements)) return j.elements.slice(0, 300);
    } catch { /* next mirror */ }
  }
  return [];
}

export async function findBuilding(p: P, want: ParsedAddress, signal?: AbortSignal): Promise<BuildingHit | null> {
  if (!want.number || !want.street || !NUM_RE.test(want.number)) return null;
  const R = p.precision === 'range' || p.precision === 'street' ? 350 : 150;
  const q = `[out:json][timeout:10];nwr["addr:housenumber"="${want.number}"](around:${R},${p.lat.toFixed(6)},${p.lon.toFixed(6)})->.a;`
    + '.a out tags geom 40;way(around.a:25)["building"];out tags geom 60;';
  return pickBuilding(await overpass(q, signal), want, p);
}

// ---- where the truck reaches the address ----

interface Waypoint { name?: string; distance: number; location: [number, number] }

/** The nearest road point on the address's own street (not a side street that happens to be closer). */
export function pickAccess(wps: Waypoint[], street: string | undefined): { lat: number; lon: number; road: string } | null {
  const ok = wps.filter((w) => Array.isArray(w.location) && w.distance < 1500);
  const own = street ? ok.find((w) => w.name && sameStreet(street, w.name)) : undefined;
  const w = own ?? ok[0];
  if (!w) return null;
  return { lon: w.location[0], lat: w.location[1], road: w.name ?? '' };
}

export async function findAccess(p: { lat: number; lon: number }, street: string | undefined, signal?: AbortSignal) {
  try {
    const r = await fetch(`https://router.project-osrm.org/nearest/v1/driving/${p.lon.toFixed(6)},${p.lat.toFixed(6)}?number=8`, { signal: timeoutSignal(signal, 6000) });
    if (!r.ok) return null;
    const j = await r.json() as { code?: string; waypoints?: Waypoint[] };
    return j.code === 'Ok' && Array.isArray(j.waypoints) ? pickAccess(j.waypoints, street) : null;
  } catch {
    return null;
  }
}

/**
 * After a pick: find the building with that number, then the entry point on its street.
 * Returns the improved place, or the same one when nothing better is known.
 */
export async function resolvePrecise<T extends P>(p: T, signal?: AbortSignal): Promise<T> {
  if (p.coords || !p.number || !p.street) {
    return p;
  }
  const want: ParsedAddress = { number: p.number, street: p.street, zip: p.cand?.zip, city: p.cand?.city, state: p.cand?.state };
  let out: T = p;
  if (p.precision !== 'building' || !p.footprint) {
    const b = await findBuilding(p, want, signal).catch(() => null);
    if (b && (b.precision === 'building' || PRECISION_RANK.point > PRECISION_RANK[p.precision ?? 'area'])) {
      out = { ...out, lat: b.lat, lon: b.lon, precision: b.precision, footprint: b.footprint, exact: !p.issues?.length };
    }
  }
  const access = await findAccess(out, p.street, signal);
  if (access) out = { ...out, access };
  return out;
}

function timeoutSignal(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  signal?.addEventListener('abort', () => ac.abort(), { once: true });
  ac.signal.addEventListener('abort', () => clearTimeout(t), { once: true });
  return ac.signal;
}
