import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseUsAddress } from '../src/addressMatch';
import { findSite, insideRing } from '../src/entry';
import { clearCaches } from '../src/routeCache';
import { clearTiles, readTile, tileSite } from '../src/tileSite';

// ---- a small writer of vector tiles, the opposite of the reader ----
const vint = (n: number): number[] => { const o: number[] = []; let v = n; while (v > 127) { o.push((v % 128) | 128); v = Math.floor(v / 128); } o.push(v); return o; };
const field = (f: number, b: number[]) => [...vint(f * 8 + 2), ...vint(b.length), ...b];
const str = (s: string) => [...new TextEncoder().encode(s)];
const zz = (n: number) => (n < 0 ? -n * 2 - 1 : n * 2);
type F = { type: 1 | 2 | 3; props: Record<string, string | number>; lines: [number, number][][] };
function layer(name: string, feats: F[], extent = 4096): number[] {
  const keys: string[] = [], vals: (string | number)[] = [];
  const at = <T,>(a: T[], v: T) => { const i = a.indexOf(v); return i < 0 ? a.push(v) - 1 : i; };
  const fs = feats.map((f) => {
    const tags = Object.entries(f.props).flatMap(([k, v]) => [...vint(at(keys, k)), ...vint(at(vals, v))]);
    let x = 0, y = 0;
    const g = f.lines.flatMap((l) => {
      const pts = f.type === 3 ? l.slice(0, -1) : l;
      const d = pts.flatMap(([px, py]) => { const o = [...vint(zz(px - x)), ...vint(zz(py - y))]; x = px; y = py; return [o]; });
      return [...vint(9), ...d[0], ...(d.length > 1 ? [...vint((d.length - 1) * 8 + 2), ...d.slice(1).flat()] : []), ...(f.type === 3 ? vint(15) : [])];
    });
    return field(2, [...field(2, tags), ...vint(24), f.type, ...field(4, g)]);
  });
  return field(3, [...vint(120), 2, ...field(1, str(name)), ...fs.flat(), ...keys.flatMap((k) => field(3, str(k))),
    ...vals.flatMap((v) => field(4, typeof v === 'string' ? field(1, str(v)) : [...vint(40), ...vint(v)])), ...vint(40), ...vint(extent)]);
}
const tile = (...l: number[][]) => new Uint8Array(l.flat());

// tile 14/2856/6551 and its neighbour to the east
const N = 2 ** 14, X = 2856, Y = 6551;
const at = (x: number, y: number) => ({ lon: ((X + x / 4096) / N) * 360 - 180, lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * (Y + y / 4096)) / N))) * 180) / Math.PI });
const box = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];

let calls: string[] = [];
function net(of: (x: number, y: number) => Uint8Array | null, tilejson = true) {
  vi.stubGlobal('fetch', async (u: any) => {
    const url = String(u); calls.push(url);
    if (url === 'https://tiles.openfreemap.org/planet') return tilejson ? new Response(JSON.stringify({ tiles: ['https://tiles.openfreemap.org/planet/20261220_080001_pt/{z}/{x}/{y}.pbf'] })) : new Response('', { status: 503 });
    const m = /\/14\/(\d+)\/(\d+)\.pbf$/.exec(url);
    if (m) { const b = of(+m[1], +m[2]); return b ? new Response(b as any) : new Response('', { status: 404 }); }
    return new Response('', { status: 504 });
  });
}
class Mem { m = new Map<string, string>(); getItem(k: string) { return this.m.get(k) ?? null; } setItem(k: string, v: string) { this.m.set(k, v); } removeItem(k: string) { this.m.delete(k); } key(i: number) { return [...this.m.keys()][i] ?? null; } get length() { return this.m.size; } }
beforeEach(() => { vi.stubGlobal('localStorage', new Mem()); clearCaches(); clearTiles(); calls = []; });
afterEach(() => { vi.unstubAllGlobals(); });

const roads = layer('transportation_name', [
  { type: 2, props: { name: 'San Michele Road', class: 'minor' }, lines: [[[0, 2600], [4096, 2600]]] },
  { type: 2, props: { name: 'Cardinal Avenue', class: 'minor' }, lines: [[[0, 1500], [4096, 1500]]] },
  { type: 2, props: { ref: '95', network: 'us-highway', class: 'primary' }, lines: [[[100, 0], [100, 4096]]] },
]);
const lanes = layer('transportation', [
  { type: 2, props: { class: 'service' }, lines: [[[2100, 2600], [2100, 2300]]] }, // the driveway; the street has no point of its own there
  { type: 2, props: { class: 'service', service: 'parking_aisle' }, lines: [[[2000, 2600], [2000, 2300]]] },
  { type: 2, props: { class: 'minor' }, lines: [[[0, 2600], [4096, 2600]]] },
]);

describe('the map tiles instead of the slow building servers', () => {
  it('reads layers, names, numbers and geometry; a broken tile is an error, not a wrong answer', () => {
    const t = readTile(tile(roads, layer('water', [])), new Set(['transportation_name']));
    expect([...t.keys()]).toEqual(['transportation_name']);
    const f = t.get('transportation_name')!.features;
    expect(f[0]).toMatchObject({ type: 2, props: { name: 'San Michele Road', class: 'minor' }, lines: [[[0, 2600], [4096, 2600]]] });
    expect(() => readTile(tile(roads).slice(0, 40), new Set(['transportation_name']))).toThrow();
  });

  it('the building with the number and the driveway from its street, with one small file and no other server', async () => {
    net((x, y) => (x === X && y === Y ? tile(roads, lanes, layer('building', [{ type: 3, props: { render_height: 5 }, lines: [box(1700, 1900, 2500, 2300), box(3000, 1900, 3400, 2300)] }]), layer('housenumber', [{ type: 1, props: { housenumber: '24208' }, lines: [[[2000, 2000]]] }])) : null));
    const s = (await findSite({ label: '', sub: '', ...at(2050, 2250), precision: 'point' }, parseUsAddress('24208 San Michele Rd')))!;
    expect(s.building?.precision).toBe('building');
    expect(s.building!.lat).toBeCloseTo(at(2100, 2100).lat, 5);
    expect(s.building!.lon).toBeCloseTo(at(2100, 2100).lon, 5);
    expect(s.entry).toMatchObject({ road: 'San Michele Road' });
    expect(s.entry!.lon).toBeCloseTo(at(2100, 2600).lon, 5);
    expect(calls.every((u) => u.startsWith('https://tiles.openfreemap.org/'))).toBe(true);
  });

  it('the same number on another street is not this address', async () => {
    // it stands right at Cardinal Avenue, far from San Michele Road
    net(() => tile(roads, lanes, layer('building', [{ type: 3, props: {}, lines: [box(1900, 1520, 2200, 1700)] }]), layer('housenumber', [{ type: 1, props: { housenumber: '24208' }, lines: [[[2000, 1560]]] }])));
    const s = (await findSite({ label: '', sub: '', ...at(2000, 1750), precision: 'range' }, parseUsAddress('24208 San Michele Rd')))!;
    expect(s.building).toBeNull();
  });

  it('a warehouse cut by the edge of a tile, or standing on the corner of four, is one building', async () => {
    const cut = (dx: number, dy: number) => { // a slanted building around the corner point (4096, 4096), as each of the four tiles has it: a bit more than its own part
      const P: [number, number][] = [[3700, 3900], [4500, 3800], [4560, 4300], [3760, 4400]];
      const ring = [...P, P[0]].map(([x, y]) => [x - dx, y - dy] as [number, number]);
      return tile(layer('building', [{ type: 3, props: {}, lines: [ring] }]));
    };
    net((x, y) => (x >= X && x <= X + 1 && y >= Y && y <= Y + 1 ? cut((x - X) * 4096, (y - Y) * 4096) : null));
    const c = at(4130, 4100);
    const t = await tileSite(c, 300);
    const b = t.els.filter((e) => e.tags?.building);
    expect(b).toHaveLength(1);
    const ring = b[0].geometry!.map((g) => [g.lon, g.lat] as [number, number]);
    for (const [x, y] of [[3740, 3930], [4470, 3840], [4520, 4270], [3790, 4370], [4096, 4096]]) { const q = at(x, y); expect(insideRing(q, ring)).toBe(true); }
    const out = at(4600, 4096); expect(insideRing(out, ring)).toBe(false);
  });

  it('an office point at the gate of a big site: its building, and the way in where the point stands', async () => {
    // the building with the number is 280 m away from the point; no driveway is in the data
    net((x, y) => (x === X && y === Y ? tile(roads, layer('building', [{ type: 3, props: {}, lines: [box(1500, 1950, 1900, 2250)] }, { type: 3, props: {}, lines: [box(2180, 2420, 2230, 2450)] }]), layer('housenumber', [{ type: 1, props: { housenumber: '24208' }, lines: [[[1700, 2100]]] }])) : null));
    const want = parseUsAddress('24208 San Michele Rd');
    const s = (await findSite({ label: '', sub: '', ...at(1980, 2560), precision: 'point' }, want))!;
    expect(s.building?.precision).toBe('building');
    expect(s.building!.lon).toBeCloseTo(at(1700, 2100).lon, 5);
    expect(s.entry!.lon).toBeCloseTo(at(1980, 2600).lon, 5);
    // a point that stands in another building means that one
    const t = (await findSite({ label: '', sub: '', ...at(2200, 2435), precision: 'point' }, want))!;
    expect(t.building).toBeNull();
    expect(t.under!.lon).toBeCloseTo(at(2205, 2435).lon, 5);
  });

  it('a highway goes by its number', async () => {
    net((x, y) => (x === X && y === Y ? tile(roads) : null));
    const s = (await findSite({ label: '', sub: '', ...at(300, 2000), precision: 'point' }, parseUsAddress('500 US Hwy 95')))!;
    expect(s.entry).toMatchObject({ road: 'US 95' });
  });

  it('every tile is asked for once', async () => {
    net((x, y) => (x === X && y === Y ? tile(roads, lanes) : null));
    await Promise.all([tileSite(at(2000, 2000), 200), tileSite(at(2100, 2000), 200)]);
    await tileSite(at(2000, 2100), 200);
    expect(calls).toHaveLength(2); // the list of tiles and one tile
  });

  it('a strange tile address is refused', async () => {
    vi.stubGlobal('fetch', async (u: any) => { calls.push(String(u)); return new Response(JSON.stringify({ tiles: ['https://evil.example/{z}/{x}/{y}.pbf'] })); });
    await expect(tileSite(at(2000, 2000), 100)).rejects.toThrow();
    expect(calls).toEqual(['https://tiles.openfreemap.org/planet']);
  });
});
