/**
 * Buildings, house numbers, streets and driveways around a spot, read from the same OpenStreetMap vector tiles the map
 * is drawn with (OpenFreeMap, zoom 14: about half a meter per unit). They come from a CDN in 50-100 ms and stay in the
 * browser, where the public Overpass servers needed 5-15 s or did not answer at all (December 2026).
 *
 * The answer has the shape of an Overpass answer (`OsmEl`), so the same strict rules pick the building and the entry.
 */
import type { OsmEl } from './entry';
import { shared } from './routeCache';

const TILEJSON = 'https://tiles.openfreemap.org/planet';
const TILE_RE = /^https:\/\/tiles\.openfreemap\.org\/[\w./-]*\{z\}\/\{x\}\/\{y\}\.pbf$/;
const Z = 14, N = 2 ** Z;

// ---- a reader for vector tiles (Mapbox Vector Tile 2.1), only what is needed here ----

type Pt = [number, number];
export interface Feature { type: number; props: Record<string, string | number | boolean>; lines: Pt[][] }
export interface Layer { extent: number; features: Feature[] }

const utf8 = new TextDecoder();
class Reader {
  p = 0;
  constructor(readonly b: Uint8Array, readonly end = b.length) {}
  varint(): number {
    let v = 0, mul = 1;
    for (let i = 0; i < 10; i++) {
      if (this.p >= this.end) throw new Error('tile');
      const x = this.b[this.p++];
      v += (x & 127) * mul;
      if (x < 128) return v;
      mul *= 128;
    }
    throw new Error('tile');
  }
  sub(): Reader {
    const n = this.varint();
    if (this.p + n > this.end) throw new Error('tile');
    const r = new Reader(this.b, this.p + n); r.p = this.p;
    this.p += n;
    return r;
  }
  text(): string { const r = this.sub(); return utf8.decode(r.b.subarray(r.p, r.end)); }
  skip(wire: number) {
    if (wire === 0) this.varint(); else if (wire === 1) this.p += 8; else if (wire === 2) this.sub(); else if (wire === 5) this.p += 4; else throw new Error('tile');
  }
}
const zig = (n: number) => (n % 2 ? -(n + 1) / 2 : n / 2);

function readValue(r: Reader): string | number | boolean {
  let v: string | number | boolean = '';
  while (r.p < r.end) {
    const k = r.varint(), f = k >> 3, w = k & 7;
    if (f === 1) v = r.text();
    else if (f === 4 || f === 5) v = r.varint();
    else if (f === 6) v = zig(r.varint());
    else if (f === 7) v = r.varint() > 0;
    else r.skip(w);
  }
  return v;
}

function readGeometry(r: Reader): Pt[][] {
  const out: Pt[][] = [];
  let line: Pt[] = [], x = 0, y = 0;
  while (r.p < r.end) {
    const c = r.varint(), cmd = c & 7;
    let n = c >> 3;
    if (cmd === 7) { if (line.length) line.push([line[0][0], line[0][1]]); continue; }
    for (; n > 0; n--) {
      x += zig(r.varint()); y += zig(r.varint());
      if (cmd === 1) { line = []; out.push(line); }
      line.push([x, y]);
    }
  }
  return out;
}

/** The asked layers of a tile. Throws on a broken tile. */
export function readTile(b: Uint8Array, want: Set<string>): Map<string, Layer> {
  const out = new Map<string, Layer>();
  const r = new Reader(b);
  while (r.p < r.end) {
    const k = r.varint();
    if (k !== 26) { r.skip(k & 7); continue; }
    const l = r.sub();
    let name = '', extent = 4096;
    const feats: Reader[] = [], keys: string[] = [], vals: (string | number | boolean)[] = [];
    while (l.p < l.end) {
      const t = l.varint(), f = t >> 3;
      if (f === 1) name = l.text(); else if (f === 2) feats.push(l.sub()); else if (f === 3) keys.push(l.text()); else if (f === 4) vals.push(readValue(l.sub())); else if (f === 5) extent = l.varint(); else l.skip(t & 7);
    }
    if (!want.has(name)) continue;
    out.set(name, {
      extent, features: feats.map((q) => {
        const props: Feature['props'] = {};
        let type = 0, lines: Pt[][] = [];
        while (q.p < q.end) {
          const t = q.varint(), f = t >> 3;
          if (f === 2) { const g = q.sub(); while (g.p < g.end) { const a = g.varint(), v = g.varint(); if (keys[a] !== undefined) props[keys[a]] = vals[v]; } }
          else if (f === 3) type = q.varint();
          else if (f === 4) lines = readGeometry(q.sub());
          else q.skip(t & 7);
        }
        return { type, props, lines };
      }),
    });
  }
  return out;
}

// ---- fetching: every tile once, all of them at the same time ----

type LL = { lat: number; lon: number };
type Tile = Map<string, Layer>;
const LAYERS = new Set(['building', 'housenumber', 'transportation', 'transportation_name']);

const lonX = (lon: number) => ((lon + 180) / 360) * N;
const latY = (lat: number) => ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * N;
const xLon = (x: number) => (x / N) * 360 - 180;
const yLat = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / N))) * 180) / Math.PI;

function timed(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  signal?.addEventListener('abort', () => ac.abort(), { once: true });
  ac.signal.addEventListener('abort', () => clearTimeout(t), { once: true });
  return ac.signal;
}

let template: Promise<string> | null = null;
/** The address of the current tiles. Asked for early (when an address field gets the focus), so a pick does not wait for it. */
export function tileTemplate(): Promise<string> {
  template ??= (async () => {
    const r = await fetch(TILEJSON, { signal: timed(undefined, 6000) });
    const u = r.ok ? ((await r.json()) as { tiles?: unknown[] }).tiles?.[0] : null;
    if (typeof u !== 'string' || !TILE_RE.test(u)) throw new Error('tiles');
    return u;
  })().catch((e) => { template = null; throw e; });
  return template;
}

const tiles = new Map<string, Tile>();
const TILES_MAX = 60;
/** Forget everything (tests). */
export function clearTiles() { tiles.clear(); template = null; }

async function tileAt(x: number, y: number, signal?: AbortSignal): Promise<Tile> {
  const k = `${x}/${y}`;
  const hit = tiles.get(k);
  if (hit) { tiles.delete(k); tiles.set(k, hit); return hit; }
  return shared(`t|${k}`, async (sig) => {
    const url = (await tileTemplate()).replace('{z}', String(Z)).replace('{x}', String(x)).replace('{y}', String(y));
    const r = await fetch(url, { signal: timed(sig, 6000) });
    if (r.status === 404 || r.status === 204) return new Map(); // open sea
    if (!r.ok) throw new Error(`tile ${r.status}`);
    const t = readTile(new Uint8Array(await r.arrayBuffer()), LAYERS);
    tiles.set(k, t);
    if (tiles.size > TILES_MAX) tiles.delete(tiles.keys().next().value!);
    return t;
  }, signal);
}

/** A site is looked at this far around its point. */
export const SITE_M = 350;
/** Tiles around a spot into the browser ahead of time (the first suggestion is probably the one that is picked). */
export function warmTiles(p: LL, m = SITE_M): void {
  for (const [x, y] of around(p, m)) void tileAt(x, y).catch(() => {});
}

function around(p: LL, m: number): Pt[] {
  const d = m / (40_075_017 * Math.cos((p.lat * Math.PI) / 180) / N);
  const cx = lonX(p.lon), cy = latY(p.lat), out: Pt[] = [];
  for (let x = Math.floor(cx - d); x <= Math.floor(cx + d); x++) for (let y = Math.floor(cy - d); y <= Math.floor(cy + d); y++) out.push([x, y]);
  return out;
}

// ---- from tiles to the elements the rules in entry.ts understand ----

const area2 = (r: Pt[]) => { let a = 0; for (let i = 1; i < r.length; i++) a += r[i - 1][0] * r[i][1] - r[i][0] * r[i - 1][1]; return a; };

/** The part of a closed ring on one side of a line (x or y = c). */
function cut(ring: Pt[], axis: 0 | 1, c: number, keepLess: boolean): Pt[] {
  const inside = (p: Pt) => (keepLess ? p[axis] <= c : p[axis] >= c);
  const out: Pt[] = [];
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1], b = ring[i], ia = inside(a), ib = inside(b);
    if (ia !== ib) {
      const t = (c - a[axis]) / (b[axis] - a[axis]), o = axis === 0 ? 1 : 0;
      const q: Pt = [0, 0]; q[axis] = c; q[o] = a[o] + (b[o] - a[o]) * t;
      out.push(q);
    }
    if (ib) out.push(b);
  }
  if (out.length) out.push(out[0]);
  return out;
}

/** Two halves of one building, cut by the edge between two tiles, put together again. Null when they do not fit. */
function join(a: Pt[], b: Pt[], axis: 0 | 1, c: number): Pt[] | null {
  const o = axis === 0 ? 1 : 0;
  const on = (q: Pt) => Math.abs(q[axis] - c) < 0.01;
  const open = (closed: Pt[]): Pt[] | null => {
    // a point in the middle of the cut (left there by an earlier join at a corner of four tiles) says nothing
    const u = closed.slice(0, -1), k = u.length;
    const r = u.filter((q, i) => !(on(q) && on(u[(i + k - 1) % k]) && on(u[(i + 1) % k])));
    const n = r.length;
    if (n < 3) return null;
    r.push(r[0]);
    let at = -1;
    for (let i = 0; i < n; i++) if (on(r[i]) && on(r[i + 1])) { if (at >= 0) return null; at = i; }
    return at < 0 ? null : [...r.slice(at + 1, n), ...r.slice(0, at + 1)];
  };
  const p = open(a), q = open(b);
  if (!p || !q) return null;
  const near = (u: Pt, v: Pt) => Math.abs(u[o] - v[o]) <= 3;
  if (near(p[p.length - 1], q[0]) && near(q[q.length - 1], p[0])) return [...p, ...q.slice(1, -1), p[0]];
  q.reverse();
  return near(p[p.length - 1], q[0]) && near(q[q.length - 1], p[0]) ? [...p, ...q.slice(1, -1), p[0]] : null;
}

/** "95" on a US highway -> "US 95"; a state road also goes by "Hwy 6". */
function refOf(p: Feature['props']): string {
  const ref = String(p.ref ?? '').trim(), net = String(p.network ?? '');
  if (!ref) return '';
  if (/^us-interstate/.test(net)) return `I ${ref}`;
  if (/^us-highway/.test(net)) return `US ${ref};Hwy ${ref}`;
  if (/^us-state/.test(net)) return `SR ${ref};Hwy ${ref}`;
  return /^\d/.test(ref) ? `Hwy ${ref}` : ref;
}

const NOT_FOR_TRUCKS = /^(parking_aisle|drive-through|emergency_access)$/;

export interface TileSite { els: OsmEl[]; /** house numbers without their streets: checked by the caller */ numbers: (LL & { number: string })[] }

/** Everything within `m` meters (whole tiles). Rejects when a tile cannot be read. */
export async function tileSite(p: LL, m: number, signal?: AbortSignal): Promise<TileSite> {
  const list = around(p, m);
  const got = await Promise.all(list.map(([x, y]) => tileAt(x, y, signal)));
  const els: OsmEl[] = [], numbers: TileSite['numbers'] = [], halves: Pt[][] = [];
  let id = 1;
  // all coordinates in units of the first tile's extent, counted from the first tile: buildings can be joined across tiles
  const [x0, y0] = list[0], E = 4096;
  const ll = (q: Pt): LL => ({ lat: yLat(y0 + q[1] / E), lon: xLon(x0 + q[0] / E) });
  const inTile = new Map<string, { rings: Pt[][] }>();
  got.forEach((t, i) => {
    const [tx, ty] = list[i], dx = (tx - x0) * E, dy = (ty - y0) * E;
    const to = (l: Layer) => { const k = E / l.extent; return (q: Pt): Pt => [q[0] * k + dx, q[1] * k + dy]; };
    const line = (l: Layer, f: Feature, tags: Record<string, string>) => {
      const g = to(l);
      for (const s of f.lines) if (s.length > 1) els.push({ type: 'way', id: id++, tags, geometry: s.map((q) => ll(g(q))) });
    };
    const names = t.get('transportation_name'), roads = t.get('transportation'), nums = t.get('housenumber'), blds = t.get('building');
    for (const f of names?.features ?? []) {
      const name = String(f.props.name ?? ''), ref = refOf(f.props);
      if (f.type === 2 && (name || ref) && !/^(path|track|rail|ferry|aerialway|transit)/.test(String(f.props.class))) {
        // a private road with a name is a street too ("Commerce Way" inside a park)
        line(names!, f, { highway: String(f.props.class === 'service' ? 'unclassified' : f.props.class), ...(name ? { name } : {}), ...(ref ? { ref } : {}) });
      }
    }
    for (const f of roads?.features ?? []) {
      if (f.type !== 2 || f.props.class !== 'service' || NOT_FOR_TRUCKS.test(String(f.props.service ?? '')) || f.props.access === 'no' || f.props.brunnel === 'tunnel') continue;
      line(roads!, f, { highway: 'service', ...(f.props.service ? { service: String(f.props.service) } : {}) });
    }
    if (nums) { const g = to(nums); for (const f of nums.features) if (f.lines[0]?.[0]) numbers.push({ ...ll(g(f.lines[0][0])), number: String(f.props.housenumber ?? '').toUpperCase().replace(/\s/g, '') }); }
    if (blds) {
      const g = to(blds), rings: Pt[][] = [];
      for (const f of blds.features) {
        if (f.type !== 3 || f.props.hide_3d === true) continue;
        for (const r of f.lines) if (r.length > 3 && area2(r) > 0) rings.push(r.map(g)); // outer rings only
      }
      inTile.set(`${tx}/${ty}`, { rings });
    }
  });
  const whole: Pt[][] = [];
  for (const [k, { rings }] of inTile) {
    const [tx, ty] = k.split('/').map(Number), L = (tx - x0) * E, T = (ty - y0) * E, R = L + E, B = T + E;
    for (const r of rings) {
      const xs = r.map((q) => q[0]), ys = r.map((q) => q[1]);
      const a = Math.min(...xs), b = Math.max(...xs), c = Math.min(...ys), d = Math.max(...ys);
      if (a >= L && b <= R && c >= T && d <= B) { whole.push(r); continue; }
      let q = r; // tiles overlap a little: keep only what lies in this one
      if (a < L) q = cut(q, 0, L, false);
      if (b > R && q.length) q = cut(q, 0, R, true);
      if (c < T && q.length) q = cut(q, 1, T, false);
      if (d > B && q.length) q = cut(q, 1, B, true);
      if (q.length > 3 && Math.abs(area2(q)) > 8) halves.push(q);
    }
  }
  // halves meet at the edges between the tiles; a building on a corner has up to four parts, so until nothing fits any more
  for (let again = true; again;) {
    again = false;
    for (let i = 0; i < halves.length; i++) {
      for (let j = i + 1; j < halves.length; j++) {
        const one = fit(halves[i], halves[j], E);
        if (one) { halves[i] = one; halves.splice(j, 1); j = i; again = true; }
      }
    }
  }
  for (const r of [...whole, ...halves]) els.push({ type: 'way', id: id++, tags: { building: 'yes' }, geometry: close(r).map(ll) });
  return { els, numbers };
}
/** The two joined, when they touch at an edge between tiles. */
function fit(a: Pt[], b: Pt[], E: number): Pt[] | null {
  for (const axis of [0, 1] as const) {
    const u = a.map((q) => q[axis]), v = b.map((q) => q[axis]);
    const c = Math.max(...u) === Math.min(...v) ? Math.max(...u) : Math.max(...v) === Math.min(...u) ? Math.min(...u) : null;
    const one = c !== null && c % E === 0 ? join(a, b, axis, c) : null;
    if (one) return one;
  }
  return null;
}
const close = (r: Pt[]): Pt[] => { const a = r[0], z = r[r.length - 1]; return a[0] === z[0] && a[1] === z[1] ? r : [...r, a]; };
