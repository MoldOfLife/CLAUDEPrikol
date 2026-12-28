/**
 * After an address is picked, where it really is and where a truck turns in:
 *  - the official address point (src/official.ts) and the building with that number in OpenStreetMap;
 *  - the driveway, or else the nearest spot, on the address's OWN street. The nearest road of any kind is wrong for a
 *    warehouse: around its middle that is an unnamed yard lane, often reached from the other side of the block.
 * Loaded only when the first street address is picked (not part of the first page load).
 */
import { compareAddress, sameNameOtherType, sameStreet, type ParsedAddress } from './addressMatch';
import { officialPoints, pickOfficial, type OfficialPoint } from './official';
import { meters, PRECISION_RANK, type P } from './precise';
import { memGet, memPut, shared, storeGet, storePut } from './routeCache';
import { cleanText } from './safe';
import { SITE_M, tileSite } from './tileSite';
import { nominatimTurn } from './geo';

const num = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
/** Saved answers are checked like fresh ones before use. */
function okBuilding(b: any): BuildingHit | null {
  if (!b || !num(b.lat, -90, 90) || !num(b.lon, -180, 180) || (b.precision !== 'building' && b.precision !== 'point')) return null;
  const ring = Array.isArray(b.footprint) && b.footprint.length <= MAX_RING && b.footprint.every((c: any) => Array.isArray(c) && num(c[0], -180, 180) && num(c[1], -90, 90)) ? b.footprint : undefined;
  return { lat: b.lat, lon: b.lon, precision: b.precision, footprint: ring };
}
function okAccess(a: any): Access | null {
  return a && num(a.lat, -90, 90) && num(a.lon, -180, 180) ? { lat: a.lat, lon: a.lon, road: cleanText(a.road, 80) } : null;
}


// ---- building lookup in OpenStreetMap ----

const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
/** The public server gives each address a few turns at a time ("429"): the next one is free about two seconds later. */
export const OVERPASS_RETRY_MS = 2200;
const NUM_RE = /^\d{1,6}[A-Z]?(-\d{1,5})?$/;

export interface OsmEl {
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

/**
 * One Overpass query. The first mirror gets a head start; if it has not answered by then,
 * the second one is asked too and the first good answer wins (at most two requests).
 */
export async function overpass(query: string, signal?: AbortSignal, headStartMs = 2500, eachMs = 8000): Promise<OsmEl[]> {
  const ac = new AbortController();
  signal?.addEventListener('abort', () => ac.abort(), { once: true });
  const ask = async (url: string): Promise<OsmEl[]> => {
    const send = () => fetch(url, { method: 'POST', body: new URLSearchParams({ data: query }), signal: timeoutSignal(ac.signal, eachMs) });
    let r = await send();
    if (r.status === 429) {
      await new Promise((ok) => setTimeout(ok, OVERPASS_RETRY_MS));
      if (ac.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      r = await send();
    }
    if (!r.ok) throw new Error(`overpass ${r.status}`);
    const j = await r.json() as { elements?: OsmEl[] };
    if (!Array.isArray(j.elements)) throw new Error('overpass answer');
    return j.elements.slice(0, 900);
  };
  return new Promise<OsmEl[]>((resolve) => {
    let left = OVERPASS.length, done = false;
    let second: ReturnType<typeof setTimeout> | undefined;
    const finish = (v: OsmEl[]) => { if (done) return; done = true; clearTimeout(second); ac.abort(); resolve(v); };
    const start = (url: string) => ask(url).then(finish, () => { if (--left === 0) finish([]); else startNext(); });
    let next = 1;
    const startNext = () => { if (next < OVERPASS.length && !done) start(OVERPASS[next++]); };
    start(OVERPASS[0]);
    second = setTimeout(startNext, headStartMs);
    signal?.addEventListener('abort', () => finish([]), { once: true });
  });
}

const DAY = 24 * 3_600_000;

// ---- the address's own street and its driveways ----

type LL = { lat: number; lon: number };
export interface Access { lat: number; lon: number; road: string }

/** Every name and number a road goes by in OpenStreetMap ("Thornton Road", "GA 6"). */
const roadNames = (t: Record<string, string> = {}) =>
  [t.name, t.alt_name, t.official_name, t.old_name, t.short_name, t.name_1, t.ref].filter(Boolean).flatMap((x) => x.split(';')).map((x) => x.trim()).filter(Boolean);

/** The spot of a line nearest to `to` (flat math: a few hundred meters). */
function footOn(line: LL[], to: LL): LL & { d: number } {
  const kx = Math.cos((to.lat * Math.PI) / 180);
  let best = { ...line[0], d: meters(line[0], to) };
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    const bx = (b.lon - a.lon) * kx, by = b.lat - a.lat, px = (to.lon - a.lon) * kx, py = to.lat - a.lat;
    const len = bx * bx + by * by;
    const f = len > 0 ? Math.max(0, Math.min(1, (px * bx + py * by) / len)) : 0;
    const p = { lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f };
    const d = meters(p, to);
    if (d < best.d) best = { ...p, d };
  }
  return best;
}

/** Farther than this from the property, a road with the right name is another part of town. */
const OWN_STREET_M = 900;
/** A driveway counts for a property when it leaves the street at most this far from the spot opposite the property. */
const DRIVEWAY_M = 200;

/**
 * One road may change its kind on the way: "San Michele Road" is "San Michele Avenue" west of a crossing, right in front of
 * a warehouse with the address "San Michele Rd". Such a continuation is used only when it is nearer to the property by
 * more than this; the page always names the road the truck turns in from.
 */
const CONTINUES_M = 100;
/** Two roads meet here: in the map's tiles a crossing is no common point, only a common place (half a meter per unit). */
const TOUCH_M = 4;
/** The street's own pieces and those of the same name but another kind that join them end to end. */
function withContinuation(own: OsmEl[], ways: OsmEl[], street: string): OsmEl[] {
  const all = [...own];
  const rest = new Set(ways.filter((w) => !own.includes(w) && roadNames(w.tags).some((n) => sameNameOtherType(street, n))));
  for (let grew = rest.size > 0; grew;) {
    grew = false;
    for (const w of rest) {
      const g = w.geometry!;
      if (!all.some((o) => footOn(o.geometry!, g[0]).d < TOUCH_M || footOn(o.geometry!, g[g.length - 1]).d < TOUCH_M || g.some((p) => meters(p, o.geometry![0]) < TOUCH_M))) continue;
      rest.delete(w); all.push(w); grew = true;
    }
  }
  return all;
}

/** Do two short lines cross? (flat math) */
function cross(a: LL, b: LL, c: LL, d: LL): boolean {
  const side = (p: LL, q: LL, r: LL) => (q.lon - p.lon) * (r.lat - p.lat) - (q.lat - p.lat) * (r.lon - p.lon);
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}
/** The street runs between the two spots: what lies there belongs to the neighbour across the road. */
function acrossStreet(own: OsmEl[], q: LL, at: LL): boolean {
  const nearest = (p: LL) => own.map((w) => footOn(w.geometry!, p)).reduce((a, b) => (b.d < a.d ? b : a));
  const a = nearest(at), b = nearest(q);
  if (a.d < SIDE_M) return false; // the property's point is on the street itself: its side is not known
  const k = Math.cos((at.lat * Math.PI) / 180) ** 2;
  const facing = (at.lon - a.lon) * (q.lon - b.lon) * k + (at.lat - a.lat) * (q.lat - b.lat);
  return facing < 0 && own.some((w) => w.geometry!.some((p, i, g) => i > 0 && cross(g[i - 1], p, q, at)));
}
const SIDE_M = 8;
/** Does this driveway leave the street on the property's side? (Not one across the road, nor a gap in the median.) */
function onOwnSide(own: OsmEl[], g: LL[], at: LL): boolean {
  return g.some((q) => own.every((o) => footOn(o.geometry!, q).d > TOUCH_M) && !acrossStreet(own, q, at));
}

/**
 * Where the truck turns in: the driveway from the address's own street that leads toward the property
 * (one signed for trucks first), else the spot on that street nearest to it. Null when the street is not in the data.
 */
export function pickEntry(els: OsmEl[], street: string, at: LL, gate?: LL): Access | null {
  const ways = els.filter((e) => e.type === 'way' && e.tags?.highway && (e.geometry?.length ?? 0) > 1);
  let own = ways.filter((e) => roadNames(e.tags).some((n) => sameStreet(street, n)));
  if (!own.length) return null;
  const to = gate ?? at;
  const whole = withContinuation(own, ways, street);
  const far = (list: OsmEl[]) => Math.min(...list.map((w) => footOn(w.geometry!, to).d));
  if (whole.length > own.length && far(own) - far(whole) > CONTINUES_M) own = whole;
  let foot: (LL & { d: number; road: string }) | null = null;
  const nameOf = (w: OsmEl) => w.tags!.name ?? w.tags!.ref?.split(';')[0] ?? '';
  for (const w of own) {
    const f = footOn(w.geometry!, to);
    if (!foot || f.d < foot.d) foot = { ...f, road: nameOf(w) };
  }
  if (!foot || foot.d > OWN_STREET_M) return null;
  let best: { p: LL; road: string; score: number } | null = null;
  for (const w of ways) {
    const t = w.tags!;
    if (t.highway !== 'service' || t.access === 'no' || t.hgv === 'no' || /^(parking_aisle|drive-through|emergency_access)$/.test(t.service ?? '')) continue;
    const g = w.geometry!;
    let side: boolean | undefined;
    for (const p of g) {
      if (meters(p, foot) > DRIVEWAY_M) continue;
      const from = own.find((o) => footOn(o.geometry!, p).d < TOUCH_M);
      if (!from || !(side ??= onOwnSide(own, g, at))) continue;
      const road = nameOf(from);
      const out = meters(p, to);
      if (!g.some((x) => meters(x, to) < out - 5)) continue; // leads away from the property
      const score = out - (/^(designated|yes)$/.test(t.hgv ?? '') || /truck|delivery|receiving|shipping/i.test(t.name ?? '') ? 400 : 0);
      if (!best || score < best.score) best = { p, road, score };
    }
  }
  return best ? { lat: best.p.lat, lon: best.p.lon, road: best.road } : { lat: foot.lat, lon: foot.lon, road: foot.road };
}

export interface Site { building: BuildingHit | null; entry: Access | null; /** the building that stands on the asked spot, whatever its tags */ under: BuildingHit | null }

/** How far around the property the tiles are read: whole tiles, so nearly always one or two of them. */

/** The building with this number, the building on this spot, the address's street and its driveways. */
export async function findSite(p: P, want: ParsedAddress, signal?: AbortSignal, gate?: LL): Promise<Site | null> {
  if (!want.number || !want.street || !NUM_RE.test(want.number)) return null;
  const key = `${want.number}|${want.street}|${want.zip ?? ''}|${p.lat.toFixed(6)},${p.lon.toFixed(6)}|${p.precision ?? ''}${gate ? '|g' : ''}`;
  const hit = memGet<Site>(`b|${key}`) ?? storeGet<any>('buildings', key, DAY);
  if (hit) return { building: okBuilding(hit.building), entry: okAccess(hit.entry), under: okBuilding(hit.under) };
  return shared(`b|${key}`, async (sig) => {
    // a point of a big warehouse is often at its gate or on its parking lot, 200-300 m from the middle of the roof
    const R = p.precision === 'building' ? 150 : 350;
    let els: OsmEl[] = [], site: Site | null = null;
    try { // the map's own tiles: fast, always there
      for (const m of [SITE_M, OWN_STREET_M]) { // a second look only when the street is not among the nearest ones
        const t = await tileSite(p, m, sig);
        els = [...t.els, ...numbered(t.numbers, t.els, want, p, R)];
        site = siteFrom(els, p, want, gate);
        if (site.entry) break;
      }
    } catch (e) { // else the public Overpass servers: the same data, but slow
      if (sig.aborted) throw e;
      els = await askOverpass(p, want, R, sig);
      site = siteFrom(els, p, want, gate);
    }
    // OpenStreetMap data (ODbL) may be kept; an empty answer may just be a server hiccup: not kept
    if (site && els.length) { memPut(`b|${key}`, site, DAY); storePut('buildings', key, site, DAY, 200, 500_000); }
    return site;
  }, signal);
}

function siteFrom(els: OsmEl[], p: P, want: ParsedAddress, gate?: LL): Site {
  const around = els.filter((e) => e.type === 'way' && e.tags?.building).map((e) => ({ e, ring: ringOf(e) })).find((x) => x.ring && insideRing(p, x.ring));
  const c = around ? centerOf(around.e) : null;
  const under: BuildingHit | null = around?.ring && c ? { ...c, precision: 'building', footprint: around.ring } : null;
  // a point that stands in a building means this one, unless the building with the number is right there as well
  const tagged = pickBuilding(els, want, p);
  const building = tagged && under && p.precision === 'point' && meters(tagged, p) > 150 && !(tagged.footprint && insideRing(p, tagged.footprint)) ? null : tagged;
  // for a point of the address office the building it stands in is the property; for a number range it may be a neighbour's
  const target = building ?? (p.precision === 'point' ? under : null) ?? p;
  // a point right at the street and away from its building was put there to mark the way in
  const inside = !!building?.footprint && insideRing(p, building.footprint);
  const mark = gate ?? (building && !inside && p.precision === 'point' && streetGap(els, want.street!, p) < AT_GATE_M ? p : undefined);
  return { building, entry: pickEntry(els, want.street!, target, mark), under };
}
const AT_GATE_M = 50;
/** How far a spot is from the address's own street. */
const streetGap = (els: OsmEl[], street: string, p: LL) => Math.min(Infinity, ...els
  .filter((e) => e.type === 'way' && e.tags?.highway && (e.geometry?.length ?? 0) > 1 && roadNames(e.tags).some((n) => sameStreet(street, n)))
  .map((e) => footOn(e.geometry!, p).d));

/**
 * The tiles tell a house number without its street. It is taken for the asked address only within `R` meters of the
 * known spot and only when the asked street is about as near to it as any other named street.
 */
function numbered(list: { lat: number; lon: number; number: string }[], els: OsmEl[], want: ParsedAddress, p: LL, R: number): OsmEl[] {
  const n = want.number!.toUpperCase().replace(/\s/g, '');
  const near = list.filter((x) => x.number === n && meters(x, p) < R);
  if (!near.length) return [];
  const streets = els.filter((e) => e.tags?.highway && e.tags.highway !== 'service').map((e) => ({ g: e.geometry!, own: roadNames(e.tags).some((x) => sameStreet(want.street!, x) || sameNameOtherType(want.street!, x)) }));
  return near.filter((x) => {
    let own = Infinity, other = Infinity;
    for (const s of streets) { const d = footOn(s.g, x).d; if (s.own) own = Math.min(own, d); else other = Math.min(other, d); }
    return own < OWN_STREET_M && own <= other * 1.5 + 30;
  }).map((x, i) => ({ type: 'node' as const, id: -1 - i, lat: x.lat, lon: x.lon, tags: { 'addr:housenumber': want.number!, 'addr:street': want.street! } }));
}

async function askOverpass(p: P, want: ParsedAddress, R: number, sig: AbortSignal): Promise<OsmEl[]> {
  const at = `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;
  const q = `[out:json][timeout:12];nwr["addr:housenumber"="${want.number}"](around:${R},${at})->.a;`
    + '.a out tags geom 40;way(around.a:25)["building"];out tags geom 60;'
    + `way(around:170,${at})["building"];out tags geom 120;`
    + `way(around:700,${at})["highway"~"^(trunk|primary|secondary|tertiary|unclassified|residential|living_street|road|motorway|trunk_link|primary_link|secondary_link|tertiary_link)$"][~"^(name|ref|alt_name)$"~"."];out tags geom 220;`
    + `way(around:320,${at})["highway"="service"]["service"!~"^(parking_aisle|drive-through|emergency_access)$"];out tags geom 200;`;
  const all = await overpass(q, sig);
  const seen = new Set<string>();
  return all.filter((e) => { const k = `${e.type}${e.id}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

/**
 * A driveway signed for trucks or named so ("Truck Entrance"): the tiles do not tell this, only the public Overpass servers
 * do. Asked after everything is already on the page; when they are slow or down, nothing is lost.
 */
export async function signedGate(p: P, want: ParsedAddress, signal?: AbortSignal): Promise<Access | null> {
  const at = `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;
  const key = `s|${want.street}|${at}`;
  const hit = memGet<{ a: Access | null }>(key);
  if (hit) return hit.a;
  return shared(key, async (sig) => {
    const q = `[out:json][timeout:6];way(around:350,${at})["highway"="service"]["hgv"~"^(designated|yes)$"];out tags geom 30;`
      + `way(around:350,${at})["highway"="service"]["name"~"truck|delivery|receiving|shipping",i];out tags geom 30;`;
    const signs = await overpass(q, sig, 1500, 6000);
    if (!signs.length) { memPut(key, { a: null }, 600_000); return null; } // none, or the servers are down: not asked again for a while
    const t = await tileSite(p, SITE_M, sig);
    const streets = t.els.filter((e) => e.tags?.highway && e.tags.highway !== 'service');
    const plain = pickEntry(streets, want.street!, p);
    const a = pickEntry([...streets, ...signs], want.street!, p);
    const found = a && plain && meters(a, plain) > 1 ? a : null;
    memPut(key, { a: found }, DAY);
    return found;
  }, signal).catch(() => { if (!signal?.aborted) memPut(key, { a: null }, 600_000); return null; });
}

// ---- a first quick entry from the router's own road network ----

/**
 * How many of the nearest roads to ask for. Eight were all nameless yard lanes around a warehouse, and the truck was
 * sent to one of them; among a hundred the address's own street is nearly always there (checked on real warehouses).
 */
export const NEAREST_ROADS = 100;

interface Waypoint { name?: string; distance: number; location: [number, number] }

/** The nearest road point on the address's own street (not a side street that happens to be closer). */
export function pickAccess(wps: Waypoint[], street: string | undefined): Access | null {
  const ok = wps.filter((w) => Array.isArray(w.location) && w.distance < 1500);
  const w = ownOf(ok, street) ?? ok[0];
  if (!w) return null;
  return { lon: w.location[0], lat: w.location[1], road: w.name ?? '' };
}
function ownOf(wps: Waypoint[], street: string | undefined): Waypoint | undefined {
  if (!street) return undefined;
  const own = wps.filter((w) => w.name && sameStreet(street, w.name));
  if (!own.length) return undefined;
  const at = (w: Waypoint) => ({ lat: w.location[1], lon: w.location[0] });
  // the same road under another kind of name (see CONTINUES_M): one of its pieces must come up to the street itself
  // (the router gives the nearest spot of every piece, not its end, so the two are some meters apart)
  const other = wps.filter((w) => w.name && sameNameOtherType(street, w.name));
  const near = other[0];
  return near && own[0].distance - near.distance > CONTINUES_M && other.some((o) => o.name === near.name && own.some((w) => meters(at(o), at(w)) < 60)) ? near : own[0];
}

async function nearestRoads(p: LL, signal?: AbortSignal): Promise<Waypoint[] | null> {
  const r = await fetch(`https://router.project-osrm.org/nearest/v1/driving/${p.lon.toFixed(6)},${p.lat.toFixed(6)}?number=${NEAREST_ROADS}`, { signal: timeoutSignal(signal, 5000) });
  if (!r.ok) return null;
  const j = await r.json() as { code?: string; waypoints?: Waypoint[] };
  return j.code === 'Ok' && Array.isArray(j.waypoints) ? j.waypoints : null;
}

/** The nearest spot of the address's own street, from the line of that street in OpenStreetMap (Nominatim, only around the property). */
export async function streetNear(p: LL, street: string, signal?: AbortSignal): Promise<Access | null> {
  await nominatimTurn(signal);
  const dy = OWN_STREET_M / 111_320, dx = dy / Math.cos((p.lat * Math.PI) / 180);
  const q = new URLSearchParams({
    q: street, format: 'jsonv2', countrycodes: 'us', bounded: '1', limit: '40', dedupe: '0', polygon_geojson: '1', layer: 'address',
    viewbox: [p.lon - dx, p.lat + dy, p.lon + dx, p.lat - dy].map((v) => v.toFixed(5)).join(','),
  });
  const r = await fetch(`https://nominatim.openstreetmap.org/search?${q}`, { signal: timeoutSignal(signal, 5000) });
  if (!r.ok) return null;
  const j = await r.json() as any[];
  let best: (LL & { d: number; road: string }) | null = null;
  for (const x of Array.isArray(j) ? j.slice(0, 40) : []) {
    const road = String(x?.name || String(x?.display_name ?? '').split(',')[0]);
    if (x?.category !== 'highway' || !sameStreet(street, road)) continue;
    const g = x.geojson;
    const lines: unknown[] = g?.type === 'LineString' ? [g.coordinates] : g?.type === 'MultiLineString' ? g.coordinates : [];
    for (const l of lines) {
      const pts = (Array.isArray(l) ? l : []).filter((c: any) => Array.isArray(c) && num(c[0], -180, 180) && num(c[1], -90, 90)).map((c: any) => ({ lat: c[1], lon: c[0] }));
      if (pts.length < 2) continue;
      const f = footOn(pts, p);
      if (!best || f.d < best.d) best = { ...f, road };
    }
  }
  return best && best.d <= OWN_STREET_M ? { lat: best.lat, lon: best.lon, road: cleanText(best.road, 80) } : null;
}

/**
 * The spot of the address's own street nearest to the property: from the router's nearest roads, else from the line of
 * the street on the map, else from `onStreet` (a spot known to lie on that street by its number).
 * Any other road only when the street is nowhere to be found.
 */
export async function findAccess(p: LL & { onStreet?: LL }, street: string | undefined, signal?: AbortSignal): Promise<Access | null> {
  const key = `${p.lat.toFixed(6)},${p.lon.toFixed(6)}|${street ?? ''}`;
  const hit = memGet<{ a: Access | null }>(`a|${key}`) ?? storeGet<{ a: unknown }>('access', key, DAY);
  if (hit) return okAccess(hit.a);
  return shared(`a|${key}`, async (sig) => {
    try {
      const wps = await nearestRoads(p, sig);
      if (!wps) return null;
      let a = pickAccess(wps, street);
      if (street && !ownOf(wps, street)) {
        const near = await streetNear(p, street, sig).catch((e) => { if (sig.aborted) throw e; return null; });
        if (near) a = near;
        else if (p.onStreet && meters(p, p.onStreet) < OWN_STREET_M) {
          const w = ownOf(await nearestRoads(p.onStreet, sig).catch(() => null) ?? [], street);
          if (w) a = { lon: w.location[0], lat: w.location[1], road: w.name ?? '' };
        }
      }
      memPut(`a|${key}`, { a }, DAY);
      storePut('access', key, { a }, DAY, 300, 200_000);
      return a;
    } catch (e) {
      if (sig.aborted) throw e;
      return null;
    }
  }, signal).catch(() => null);
}

/** A property this far from the first point means the quick entry must be looked up again from there. */
export const MOVED_M = 25;
/**
 * Once the entry is known, how much longer the building may hold that first answer (so both come as one update);
 * a later building is still applied in the background.
 */
export const BUILDING_WAIT_MS = 300;

const sameAccess = (a?: Access | null, b?: Access | null) =>
  (!a && !b) || (!!a && !!b && Math.abs(a.lat - b.lat) < 1e-6 && Math.abs(a.lon - b.lon) < 1e-6);

/** Official and OpenStreetMap answers this close speak of the same property. */
const SAME_SITE_M = 450;

/**
 * After a pick: the official point, the building with that number and the turn-in from the address's street.
 * `onUpdate` is called with each better version of the place: soon, when the address office answers, and when a gate signed
 * for trucks is found. The promise ends when the place is settled; a correction may still come after it.
 * Updates stop when `signal` aborts (the address was changed).
 */
export async function resolvePrecise<T extends P>(p: T, signal: AbortSignal | undefined, onUpdate: (better: T) => void,
  /** called once the entry is settled (even with nothing new), before a slow building may still come */
  onEntry?: () => void): Promise<void> {
  if (p.coords || !p.number || !p.street) return;
  const want: ParsedAddress = { number: p.number, street: p.street, zip: p.cand?.zip, city: p.cand?.city, state: p.cand?.state };
  const quick = findAccess(p, p.street, signal);
  const site = findSite(p, want, signal).catch(() => null);
  const points = askOffice(p) ? officialPoints(p, want.number!, p.precision === 'point' || p.precision === 'building' ? 700 : 1000, want.state, signal) : Promise.resolve([]);
  const early = await Promise.race([
    site.then((s) => ({ s })),
    quick.then(() => new Promise<null>((r) => setTimeout(() => r(null), BUILDING_WAIT_MS))),
  ]);

  let shown: T = p;
  const emit = (q: T) => {
    if (signal?.aborted) return;
    if (q.lat === shown.lat && q.lon === shown.lon && sameAccess(q.access, shown.access) && q.precision === shown.precision) return;
    shown = q;
    onUpdate(q);
  };
  /** the best known place with its entry: from the street's own geometry, else from the router's nearest roads */
  const show = async (s: Located | null) => {
    const q: T = s?.at ? { ...p, ...s.at, exact: !p.issues?.length } : p;
    const a = s?.entry ?? (meters(q, p) > MOVED_M ? await findAccess({ lat: q.lat, lon: q.lon, onStreet: p.onStreet ?? (p.precision === 'range' ? p : undefined) }, p.street, signal) : await quick);
    emit(a ? { ...q, access: a } : { ...q, access: shown.access });
  };

  if (early) await show(await locate(p, want, early.s, [], signal));
  else { const a0 = await quick; emit(a0 ? { ...p, access: a0 } : p); }
  onEntry?.();
  // the address office may know better, or put the address somewhere else: applied when it answers
  const later = async () => {
    const [s, pts] = await Promise.all([site, points]);
    if (signal?.aborted) return;
    if (!early || pts.length) await show(await locate(p, want, s, pts, signal).catch(() => null));
    if (signal?.aborted || !shown.access?.road) return;
    void signedGate(shown, want, signal).then((g) => { if (g && !signal?.aborted) emit({ ...shown, access: g }); });
  };
  // the building and its entry are on the page: what may still come only confirms them, nobody has to wait for it
  if (early && shown.precision === 'building' && shown.access?.road) void later().catch(() => {});
  else await later();
}

interface Located { at?: { lat: number; lon: number; precision: 'building' | 'point'; footprint?: [number, number][] }; entry: Access | null }

// a building with this very number, near its place on the street: nothing left to ask the address office
const isKnown = (p: P) => p.precision === 'building' && !!p.footprint && (!p.onStreet || meters(p, p.onStreet) < SAME_SITE_M);
const isOffice = (p: P) => !!p.src?.includes('official') && p.precision === 'point';
const askOffice = (p: P) => !isKnown(p) && !isOffice(p);

/** What OpenStreetMap and the address office (`points`, empty until it answers) know, put together. */
async function locate(p: P, want: ParsedAddress, site: Site | null, points: OfficialPoint[], signal?: AbortSignal): Promise<Located | null> {
  const known = isKnown(p), fromList = isOffice(p);
  const off = pickOfficial(points, want, p.onStreet ?? p);
  const bld = known ? null : site?.building ?? null;
  const tagged = bld?.precision === 'building' ? bld : null;

  // the numbered building, unless the address office puts the address somewhere else
  if (tagged && (!off || meters(tagged, off) < SAME_SITE_M)) {
    return { at: tagged, entry: (off?.entry && await entryAgain(p, want, tagged, off.entry, signal)) || site!.entry };
  }
  if (known) return { entry: site?.entry ?? null };
  if (off) {
    // a mapped point with this very number, usually on the roof, beats an office point at the gate of the same property
    if (p.precision === 'building' && meters(p, off) < SAME_SITE_M) return { entry: site?.entry ?? null };
    if (p.precision === 'point' && p.exact && meters(p, off) < SAME_SITE_M) {
      return { at: site?.under ?? undefined, entry: (off.entry && await entryAgain(p, want, p, off.entry, signal)) || (site?.entry ?? null) };
    }
    // the streets around the first point are not enough when the property is elsewhere: look around the property itself
    const there = await findSite({ ...p, lat: off.lat, lon: off.lon, precision: 'point' }, want, signal, off.entry).catch(() => null);
    const b = there?.building?.precision === 'building' && meters(there.building, off) < SAME_SITE_M ? there.building : there?.under;
    return { at: b ?? { lat: off.lat, lon: off.lon, precision: 'point' }, entry: there?.entry ?? null };
  }
  if (fromList) return { at: site?.building?.precision === 'building' ? site.building : site?.under ?? undefined, entry: site?.entry ?? null };
  if (bld && PRECISION_RANK.point > PRECISION_RANK[p.precision ?? 'area']) return { at: bld, entry: site!.entry };
  return site?.entry ? { entry: site.entry } : null;
}

const entryAgain = async (p: P, want: ParsedAddress, at: LL, gate: LL, signal?: AbortSignal) =>
  (await findSite({ ...p, lat: at.lat, lon: at.lon, precision: 'building' }, want, signal, gate).catch(() => null))?.entry ?? null;

function timeoutSignal(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  signal?.addEventListener('abort', () => ac.abort(), { once: true });
  ac.signal.addEventListener('abort', () => clearTimeout(t), { once: true });
  return ac.signal;
}
