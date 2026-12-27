/**
 * /api/census?a=<US street address>: server-side lookup in the US Census geocoder (public-domain data).
 * Replaces the old JSONP call, which ran a script from a third-party host inside the page.
 * POST /api/census {lat, lon}: the county at a point, for the broker message when the truck is far from any town.
 * The point travels in the body (never in a URL, so it is not in request logs) and is rounded to ~1 km first.
 *
 * Safety: fixed upstream host (no SSRF), strict input check, per-IP rate limit, timeout,
 * only the needed fields go back, generic error messages, nothing about the user is logged.
 * Runs as a Vercel function and, for local use, as Vite middleware (see apps/web/vite.config.ts).
 */

const UPSTREAM = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress';
const ADDRESS_RE = /^\d[0-9A-Za-z .,#'&/-]{4,199}$/;

/** @param {unknown} a */
export function validAddress(a) {
  if (typeof a !== 'string') return null;
  const s = a.replace(/\s+/g, ' ').trim();
  return ADDRESS_RE.test(s) ? s : null;
}

/** Fixed-window limiter in memory (per server instance). */
export function makeLimiter(max = 30, windowMs = 60_000) {
  /** @type {Map<string, {n: number, t: number}>} */
  const hits = new Map();
  return (/** @type {string} */ key, now = Date.now()) => {
    if (hits.size > 5000) for (const [k, v] of hits) if (now - v.t > windowMs) hits.delete(k);
    const h = hits.get(key);
    if (!h || now - h.t > windowMs) { hits.set(key, { n: 1, t: now }); return true; }
    h.n += 1;
    return h.n <= max;
  };
}

/**
 * @param {string} address already validated
 * @param {typeof fetch} fetchImpl
 */
export async function censusLookup(address, fetchImpl = fetch) {
  const url = `${UPSTREAM}?address=${encodeURIComponent(address)}&benchmark=Public_AR_Current&format=json`;
  const r = await fetchImpl(url, { signal: AbortSignal.timeout(6000), headers: { accept: 'application/json' }, redirect: 'error' });
  if (!r.ok) throw new Error('upstream');
  const j = await r.json();
  const list = Array.isArray(j?.result?.addressMatches) ? j.result.addressMatches : [];
  return list.slice(0, 3).flatMap((/** @type {any} */ m) => {
    const x = Number(m?.coordinates?.x), y = Number(m?.coordinates?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(y) > 90 || Math.abs(x) > 180) return [];
    const c = m.addressComponents ?? {};
    const str = (/** @type {unknown} */ v, n = 120) => String(v ?? '').slice(0, n);
    return [{ address: str(m.matchedAddress, 200), city: str(c.city), state: str(c.state, 2), zip: str(c.zip, 10), lat: y, lon: x }];
  });
}

const COUNTY_UPSTREAM = 'https://geocoding.geo.census.gov/geocoder/geographies/coordinates';
/** State FIPS code -> postal code. */
const FIPS = {
  '01': 'AL', '02': 'AK', '04': 'AZ', '05': 'AR', '06': 'CA', '08': 'CO', '09': 'CT', '10': 'DE', '11': 'DC', '12': 'FL', '13': 'GA', '15': 'HI',
  '16': 'ID', '17': 'IL', '18': 'IN', '19': 'IA', '20': 'KS', '21': 'KY', '22': 'LA', '23': 'ME', '24': 'MD', '25': 'MA', '26': 'MI', '27': 'MN',
  '28': 'MS', '29': 'MO', '30': 'MT', '31': 'NE', '32': 'NV', '33': 'NH', '34': 'NJ', '35': 'NM', '36': 'NY', '37': 'NC', '38': 'ND', '39': 'OH',
  '40': 'OK', '41': 'OR', '42': 'PA', '44': 'RI', '45': 'SC', '46': 'SD', '47': 'TN', '48': 'TX', '49': 'UT', '50': 'VT', '51': 'VA', '53': 'WA',
  '54': 'WV', '55': 'WI', '56': 'WY',
};

/** A US point, rounded to 2 decimals (~1 km): plenty to tell the county, no more than that leaves the server. */
export function validPoint(/** @type {unknown} */ lat, /** @type {unknown} */ lon) {
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < 17 || lat > 72 || lon < -180 || lon > -64) return null;
  return { lat: Math.round(lat * 100) / 100, lon: Math.round(lon * 100) / 100 };
}

/**
 * "Nye County, NV", or null when the point is in no US county.
 * @param {{lat: number, lon: number}} pt already validated
 * @param {typeof fetch} fetchImpl
 */
export async function countyLookup(pt, fetchImpl = fetch) {
  const url = `${COUNTY_UPSTREAM}?x=${pt.lon}&y=${pt.lat}&benchmark=Public_AR_Current&vintage=Current_Current&layers=Counties&format=json`;
  const r = await fetchImpl(url, { signal: AbortSignal.timeout(6000), headers: { accept: 'application/json' }, redirect: 'error' });
  if (!r.ok) throw new Error('upstream');
  const j = await r.json();
  const c = j?.result?.geographies?.Counties?.[0];
  const st = FIPS[String(c?.STATE ?? '')];
  const name = String(c?.NAME ?? '').replace(/[^A-Za-z .'-]/g, '').trim().slice(0, 60);
  return st && name ? `${name}, ${st}` : null;
}

const limit = makeLimiter();

/**
 * Client address for the rate limit. Forwarding headers can be typed by anyone, so they are trusted only
 * on Vercel, whose edge sets x-real-ip itself; on a local server the socket address is used.
 */
export function clientKey(/** @type {any} */ req, onVercel = !!process.env.VERCEL) {
  if (onVercel) {
    const real = String(req.headers?.['x-real-ip'] ?? '').trim();
    if (real) return real;
  }
  return req.socket?.remoteAddress || 'unknown';
}

function send(/** @type {any} */ res, /** @type {number} */ status, /** @type {unknown} */ body, cache = 'no-store') {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', cache);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(body));
}

/** Node / Vercel handler: (req, res). */
export default async function handler(/** @type {any} */ req, /** @type {any} */ res) {
  if (req.method !== 'GET' && req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return send(res, 405, { error: 'method' }); }
  // browsers mark requests from other websites: this endpoint is only for our own page
  if (req.headers?.['sec-fetch-site'] === 'cross-site') return send(res, 403, { error: 'origin' });
  if (!limit(clientKey(req))) { res.setHeader('Retry-After', '60'); return send(res, 429, { error: 'rate' }); }
  if (req.method === 'POST') return county(req, res);
  const q = new URL(req.url ?? '', 'http://x').searchParams.get('a');
  const address = validAddress(q);
  if (!address) return send(res, 400, { error: 'input' });
  try {
    const matches = await censusLookup(address);
    return send(res, 200, { matches }, 'public, max-age=86400');
  } catch {
    console.warn('[census] upstream failed'); // no address, no IP in the log
    return send(res, 502, { error: 'upstream' });
  }
}

async function readSmallJson(/** @type {any} */ req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body; // Vercel parsed it
  let raw = '';
  for await (const c of req) { raw += c; if (raw.length > 200) throw new Error('big'); }
  return JSON.parse(raw || 'null');
}

async function county(/** @type {any} */ req, /** @type {any} */ res) {
  // a browser on another site always sends one of these on POST; a plain form cannot send JSON
  if (!req.headers?.['sec-fetch-site'] && !req.headers?.origin) return send(res, 403, { error: 'origin' });
  if (!String(req.headers?.['content-type'] ?? '').startsWith('application/json')) return send(res, 415, { error: 'type' });
  let body;
  try { body = await readSmallJson(req); } catch { return send(res, 400, { error: 'input' }); }
  const pt = validPoint(body?.lat, body?.lon);
  if (!pt) return send(res, 400, { error: 'input' });
  try {
    return send(res, 200, { county: await countyLookup(pt) });
  } catch {
    console.warn('[census] county lookup failed'); // no point, no IP in the log
    return send(res, 502, { error: 'upstream' });
  }
}
