import { haversine, reversePlace, type Place } from './geo';
import { cityState } from './PlaceInput';

/**
 * "Where is the truck?" for the broker message: the nearest city or town, as brokers write it ("Kingman, AZ"),
 * never raw coordinates or a street address. Only when no town is within COUNTY_MILES: the county.
 *
 * The towns are a file on our own site (/places.txt, US Census data, built by scripts/build-places.mjs),
 * so the search runs on the device and the point goes nowhere. The county needs one request to our server.
 */
export interface Town { name: string; st: string; lat: number; lon: number; /** miles, from the land area */ r: number; cdp: boolean }

/** Past this many miles from the nearest town's edge, the county says more. */
export const COUNTY_MILES = 40;
/** An unincorporated community (CDP) is named only if no real city is this many miles closer. */
const CDP_PENALTY = 5;

export function parseTowns(text: string): Town[] {
  const out: Town[] = [];
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const [name, st, lat, lon, r, c] = line.split('\t');
    const t = { name, st, lat: Number(lat), lon: Number(lon), r: Number(r), cdp: c === 'c' };
    if (name && /^[A-Z]{2}$/.test(st) && Number.isFinite(t.lat) && Number.isFinite(t.lon) && Number.isFinite(t.r)) out.push(t);
  }
  return out;
}

/**
 * Nearest town by distance to its edge (a town is roughly a circle of its land area), so a truck inside a big city
 * gets that city and not a small suburb whose centre happens to be closer.
 */
export function nearestTown(lat: number, lon: number, towns: Town[]): { town: Town; miles: number } | null {
  let best: Town | null = null, bestScore = Infinity, bestMiles = 0, bestRatio = Infinity;
  for (const t of towns) {
    if (Math.abs(t.lat - lat) > 3) continue; // ~200 miles: cheap pre-filter
    const d = haversine([lat, lon], [t.lat, t.lon]);
    const miles = Math.max(0, d - t.r);
    const score = miles + (t.cdp ? CDP_PENALTY : 0);
    const ratio = d / Math.max(t.r, 0.1); // inside two towns (an enclave): the one whose centre is nearer for its size
    if (score < bestScore || (score === bestScore && ratio < bestRatio)) { best = t; bestScore = score; bestMiles = miles; bestRatio = ratio; }
  }
  return best ? { town: best, miles: bestMiles } : null;
}

let towns: Promise<Town[]> | null = null;
export function loadTowns(): Promise<Town[]> {
  towns ??= fetch('/places.txt')
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error('places'))))
    .then(parseTowns)
    .catch(() => { towns = null; return []; }); // try again next time
  return towns;
}

/** The middle of a town by its name, for searching its official addresses. */
export async function townCenter(city: string, state: string): Promise<Town | null> {
  const key = (s: string) => s.toLowerCase().replace(/\bn\b/, 'north').replace(/\bs\b/, 'south').replace(/\be\b/, 'east').replace(/\bw\b/, 'west').replace(/\bsaint\b/, 'st').replace(/\bfort\b/, 'ft').replace(/\bmount\b/, 'mt').replace(/[^a-z]/g, '');
  const want = key(city);
  return want ? (await loadTowns()).find((t) => t.st === state && key(t.name) === want) ?? null : null;
}

/** "Nye County, NV" from our server (US Census), or null. The point goes in the body, rounded there to ~1 km. */
export async function countyAt(lat: number, lon: number, signal?: AbortSignal): Promise<string | null> {
  try {
    const r = await fetch('/api/census', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lat, lon }), signal,
    });
    if (!r.ok) return null;
    const j = await r.json();
    return typeof j?.county === 'string' && /^[A-Za-z .'-]+, [A-Z]{2}$/.test(j.county) ? j.county : null;
  } catch {
    return null;
  }
}

/** A place the dispatcher picked as a city ("Dallas, TX"): kept as typed. Coordinates, addresses, truck stops: not. */
function typedCity(p: Place): string | null {
  if (p.coords || p.number || p.street || p.precision !== 'area' || /\d/.test(p.label)) return null;
  const cs = cityState(p);
  return /^[^,]+, [A-Z]{2}$/.test(cs) ? cs : null;
}

/** The truck's location for the broker message. */
export async function truckLocation(p: Place, signal?: AbortSignal, county = countyAt): Promise<string> {
  const typed = typedCity(p);
  if (typed) return typed;
  const near = nearestTown(p.lat, p.lon, await loadTowns());
  const town = near ? `${near.town.name}, ${near.town.st}` : '';
  if (near && near.miles <= COUNTY_MILES) return town;
  return (await county(p.lat, p.lon, signal)) ?? town ?? '';
}

/** The nearest town as a place name for a bare point, from the site's own list: no request, nothing leaves the browser. */
export async function townPlace(lat: number, lon: number): Promise<Place | null> {
  const n = nearestTown(lat, lon, await loadTowns());
  return n ? { label: `${n.town.name}, ${n.town.st}`, sub: '', lat, lon } : null;
}

/** How long a point on the map waits for the name of its street before it gets the name of the nearest town. */
const NAME_MS = 600;
/** What stands at a point (null: outside the US). A slow name service does not hold the point. */
export async function placeAt(lat: number, lon: number): Promise<Place | null> {
  const name = reversePlace(lat, lon);
  const late = Symbol('late');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const first = await Promise.race([name, new Promise<typeof late>((r) => { timer = setTimeout(() => r(late), NAME_MS); })]);
  clearTimeout(timer);
  return first === late ? (await townPlace(lat, lon)) ?? name : first;
}
