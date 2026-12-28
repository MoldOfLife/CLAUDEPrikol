/**
 * POST /api/points {n, lat, lon, m, st}: official address points with this house number around a spot.
 *
 * Why: the Census geocoder and OpenStreetMap often know only the number range of a street, so the pin lands
 * "somewhere along the road", up to several hundred meters from the property. The points here are measured by the
 * offices that give out the addresses (911, county GIS):
 *   1. National Address Database (US DOT, public domain), most states, refreshed every quarter;
 *   2. county and city services for the states missing there (api/_lib/address-sources.mjs): Nevada, Florida,
 *      Georgia, California, Pennsylvania, Michigan …
 * All of them are free and need no key.
 *
 * The page checks street, city and ZIP itself (src/addressMatch.ts): only the house number and an area go to
 * those services, never the full address and never anything about the user.
 *
 * Safety as in census.mjs: hosts only from the fixed list, strict input, no redirects, time and size limits,
 * per-IP limit, only address fields asked for and returned, nothing about the request in the logs.
 */
import { readJson } from './_lib/body.mjs';
import { mayCall } from './_lib/gate.mjs';
import { SOURCES } from './_lib/address-sources.mjs';
import { clientKey, makeLimiter } from './census.mjs';

export const NAD = 'https://services.arcgis.com/xOi1kZaI0eWDREZv/ArcGIS/rest/services/Address_Points_from_National_Address_Database_view/FeatureServer/0';
/** The federal service searches by area only: a big one takes it longer than anybody waits. */
export const NAD_MAX_M = 1500;
/** States with nothing in the federal database (September 2026): it is not asked there. */
const NOT_IN_NAD = new Set(['NV', 'MI', 'MS', 'NH', 'HI']);
const NAD_MS = 8000, LOCAL_MS = 5000;
const MAX_BYTES = 3_000_000;
const MAX_POINTS = 60;
/** An area can touch the boxes of several counties and their cities; the smallest boxes come first. */
const MAX_SERVICES = 7;

/** @param {any} b */
export function validQuery(b) {
  if (!b || typeof b !== 'object') return null;
  const n = typeof b.n === 'string' ? /^(\d{1,6})(?:[A-Z]|-\d{1,5})?$/i.exec(b.n.trim())?.[1] : undefined;
  if (!n) return null;
  const { lat, lon } = b;
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < 17 || lat > 72 || lon < -180 || lon > -64) return null;
  const m = typeof b.m === 'number' && Number.isFinite(b.m) ? Math.min(20_000, Math.max(100, b.m)) : 600;
  const st = typeof b.st === 'string' && /^[A-Z]{2}$/.test(b.st) ? b.st : undefined;
  return { n: String(Number(n)), lat, lon, m: Math.round(m), st };
}

/** west, south, east, north of a square `m` meters each way around the spot */
export function boxAround(/** @type {{lat: number, lon: number, m: number}} */ q) {
  const dy = q.m / 111_320, dx = dy / Math.cos((q.lat * Math.PI) / 180);
  return [q.lon - dx, q.lat - dy, q.lon + dx, q.lat + dy].map((v) => +v.toFixed(6));
}

/** Services whose area holds the spot, smallest area first (a city's own service before its county's). */
export function servicesAt(/** @type {number} */ lat, /** @type {number} */ lon, list = SOURCES) {
  const size = (/** @type {number[]} */ b) => (b[2] - b[0]) * (b[3] - b[1]);
  return list.filter(([b]) => lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3])
    .sort((a, b) => size(a[0]) - size(b[0])).slice(0, MAX_SERVICES);
}

/** The answer as JSON, but never more than MAX_BYTES of it. */
async function json(/** @type {Response} */ r) {
  if (!r.ok) throw new Error(`upstream ${r.status}`);
  if (Number(r.headers.get('content-length') ?? 0) > MAX_BYTES) throw new Error('big');
  if (!r.body) return r.json();
  const chunks = [];
  let size = 0;
  for await (const c of /** @type {any} */ (r.body)) {
    size += c.length;
    if (size > MAX_BYTES) throw new Error('big');
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

class ServiceError extends Error {}

async function query(url, where, box, outFields, ms, fetchImpl) {
  const q = new URLSearchParams({
    f: 'json', where, geometry: box.join(','), geometryType: 'esriGeometryEnvelope', inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects', outFields: outFields.join(','), outSR: '4326', returnGeometry: 'true', geometryPrecision: '6',
  });
  const j = await json(await fetchImpl(`${url}/query?${q}`, { signal: AbortSignal.timeout(ms), headers: { accept: 'application/json' }, redirect: 'error' }));
  if (j?.error) throw new ServiceError('service'); // ArcGIS answers 200 with an error inside
  return Array.isArray(j?.features) ? j.features : [];
}

/** A point, or the middle of a parcel (area centroid of its first ring). */
export function spotOf(/** @type {any} */ g) {
  if (Number.isFinite(g?.x) && Number.isFinite(g?.y)) return { lat: g.y, lon: g.x };
  const ring = g?.rings?.[0];
  if (!Array.isArray(ring) || ring.length < 4) return null;
  const [ox, oy] = ring[0];
  let A = 0, x = 0, y = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const x0 = ring[i][0] - ox, y0 = ring[i][1] - oy, x1 = ring[i + 1][0] - ox, y1 = ring[i + 1][1] - oy;
    const f = x0 * y1 - x1 * y0;
    A += f; x += (x0 + x1) * f; y += (y0 + y1) * f;
  }
  if (!(Math.abs(A) > 1e-16)) return { lat: oy, lon: ox };
  return { lat: oy + y / (3 * A), lon: ox + x / (3 * A) };
}

const text = (/** @type {unknown} */ v, n = 80) => String(v ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const zip5 = (/** @type {unknown} */ v) => /^\d{5}/.exec(text(v, 10))?.[0] ?? '';
const town = (/** @type {unknown} */ v) => { const s = text(v, 60); return /^(not stated|unincorporated|unknown|none|null|n\/?a)$/i.test(s) ? '' : s; };

/** @typedef {{ number: string, street: string, city: string, state: string, zip: string, lat: number, lon: number, src: string, entry?: true }} Point */

/** @returns {Promise<Point[]>} */
export async function askNad(q, fetchImpl = fetch) {
  const fs = await query(NAD, `Add_Number=${q.n}`, boxAround(q), ['AddNo_Full', 'StNam_Full', 'Post_City', 'Inc_Muni', 'State', 'Zip_Code', 'Placement'], NAD_MS, fetchImpl);
  return fs.flatMap((f) => {
    const p = spotOf(f.geometry), a = f.attributes ?? {};
    const street = text(a.StNam_Full);
    if (!p || !street) return [];
    return [{
      number: text(a.AddNo_Full, 12).replace(/\s/g, '').toUpperCase() || q.n, street, city: town(a.Post_City) || town(a.Inc_Muni), state: text(a.State, 2), zip: zip5(a.Zip_Code), ...p, src: 'nad',
      ...(/property access/i.test(text(a.Placement)) ? { entry: /** @type {const} */ (true) } : {}),
    }];
  });
}

/** What a layer really looks like, once per server instance: field names change, and some types are not known in advance. */
const learned = new Map();
async function learn(row, fetchImpl) {
  const [, url, kind, num, street, city, zip] = row;
  const j = await json(await fetchImpl(`${url}?f=json`, { signal: AbortSignal.timeout(LOCAL_MS), headers: { accept: 'application/json' }, redirect: 'error' }));
  if (j?.error || !Array.isArray(j?.fields)) throw new ServiceError('service');
  const by = new Map(j.fields.map((/** @type {any} */ f) => [String(f.name).toLowerCase(), f]));
  const real = (/** @type {string} */ n) => by.get(n.toLowerCase())?.name ?? '';
  const nf = by.get(num.toLowerCase());
  const st = street.map(real).filter(Boolean);
  if (!nf || (kind !== 'a' && !st.length)) throw new ServiceError('fields');
  const isNum = /Integer|Double|Single/.test(String(nf.type));
  if (kind === 'a' && isNum) throw new ServiceError('fields');
  return [row[0], url, kind === 'a' ? 'a' : isNum ? 'i' : 's', nf.name, st, real(city), real(zip), row[7]];
}

/** The number is digits only (validQuery) and the field names come from our own list or the layer itself: nothing typed reaches SQL. */
const whereOf = (kind, field, n) => (kind === 'i' ? `${field}=${n}` : kind === 's' ? `${field}='${n}'` : `${field} LIKE '${n} %'`);

/** @returns {Promise<Point[]>} */
export async function askLocal(row, q, fetchImpl = fetch) {
  let r = learned.get(row[1]) ?? row;
  if (r[2] === '?') { r = await learn(row, fetchImpl); learned.set(row[1], r); }
  const run = (/** @type {any[]} */ x) => query(x[1], whereOf(x[2], x[3], q.n), boxAround(q), [...new Set([x[3], ...x[4], x[5], x[6]].filter(Boolean))], LOCAL_MS, fetchImpl);
  let fs;
  try { fs = await run(r); } catch (e) {
    if (!(e instanceof ServiceError) || learned.has(row[1])) throw e;
    r = await learn(row, fetchImpl); learned.set(row[1], r); // the layer changed since the list was built: look once, ask again
    fs = await run(r);
  }
  return fs.flatMap((f) => {
    const p = spotOf(f.geometry);
    if (!p) return [];
    const a = new Map(Object.entries(f.attributes ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    const get = (/** @type {string} */ k) => (k ? a.get(k.toLowerCase()) : '');
    const full = (r[4].length ? r[4].map(get).map((v) => text(v, 60)).filter(Boolean).join(' ') : text(get(r[3]), 120)).replace(new RegExp(`^${q.n}\\s+`), '');
    if (!full) return [];
    return [{ number: q.n, street: full.slice(0, 80), city: town(get(r[5])), state: row[7].slice(0, 2).toUpperCase(), zip: zip5(get(r[6])), ...p, src: row[7] }];
  });
}

/** Once one service has given the address, how much longer the others may still add to it. */
const PATIENCE_MS = 600;
/** A service that did not answer is left alone for a while: waiting for it again and again would hold every search there. */
const REST_MS = 10 * 60_000;
/** @type {Map<string, number>} */
const resting = new Map();

/** Everything the official services know, at the same time; one that is down or slow does not hold the others. */
export async function lookup(q, fetchImpl = fetch) {
  const now = Date.now();
  const rows = servicesAt(q.lat, q.lon).filter((row) => !((resting.get(row[1]) ?? 0) > now));
  const jobs = rows.map((row) => askLocal(row, q, fetchImpl).catch((e) => {
    if (!(e instanceof ServiceError)) resting.set(row[1], Date.now() + REST_MS); // no connection or no answer in time
    throw e;
  }));
  if (q.m <= NAD_MAX_M && !(q.st && NOT_IN_NAD.has(q.st))) jobs.unshift(askNad(q, fetchImpl));
  /** @type {PromiseSettledResult<Point[]>[]} */
  const got = [];
  await new Promise((/** @type {(v?: unknown) => void} */ done) => {
    if (!jobs.length) { done(); return; }
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    const end = () => { clearTimeout(timer); done(); };
    const add = (/** @type {PromiseSettledResult<Point[]>} */ g) => {
      got.push(g);
      if (got.length === jobs.length) end();
      else if (!timer && g.status === 'fulfilled' && g.value.length) timer = setTimeout(end, PATIENCE_MS);
    };
    for (const j of jobs) j.then((value) => add({ status: 'fulfilled', value }), (reason) => add({ status: 'rejected', reason }));
  });
  const seen = new Set();
  const points = got.flatMap((g) => (g.status === 'fulfilled' ? g.value : []))
    .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180)
    .map((p) => ({ ...p, lat: +p.lat.toFixed(6), lon: +p.lon.toFixed(6) }))
    .filter((p) => { const k = `${p.number}|${p.street.toLowerCase()}|${p.lat.toFixed(5)}|${p.lon.toFixed(5)}`; if (seen.has(k)) return false; seen.add(k); return true; });
  return { points: points.slice(0, MAX_POINTS), asked: jobs.length, failed: got.filter((g) => g.status === 'rejected').length };
}

const limit = makeLimiter(60);

function send(/** @type {any} */ res, /** @type {number} */ status, /** @type {unknown} */ body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(body));
}

/** Node / Vercel handler: (req, res). */
export default async function handler(/** @type {any} */ req, /** @type {any} */ res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return send(res, 405, { error: 'method' }); }
  const site = req.headers?.['sec-fetch-site'];
  if (site === 'cross-site' || (!site && !req.headers?.origin)) return send(res, 403, { error: 'origin' });
  if (!mayCall(req)) return send(res, 401, { error: 'signin' });
  if (!String(req.headers?.['content-type'] ?? '').startsWith('application/json')) return send(res, 415, { error: 'type' });
  if (!limit(clientKey(req))) { res.setHeader('Retry-After', '60'); return send(res, 429, { error: 'rate' }); }
  let body;
  try { body = await readJson(req, 300); } catch { return send(res, 400, { error: 'input' }); }
  const q = validQuery(body);
  if (!q) return send(res, 400, { error: 'input' });
  const r = await lookup(q);
  if (r.failed && r.failed === r.asked) { console.warn('[points] no service answered'); return send(res, 502, { error: 'upstream' }); }
  return send(res, 200, { points: r.points });
}
