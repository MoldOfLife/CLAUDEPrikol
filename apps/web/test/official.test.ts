import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compareAddress, parseStreet, parseUsAddress, sameStreet } from '../src/addressMatch';
import { findAccess, findSite, pickAccess, pickEntry, resolvePrecise } from '../src/entry';
import { officialPlaces, pickOfficial, type OfficialPoint } from '../src/official';
import { ambiguous, meters, mergeSame, order, rate } from '../src/precise';
import { clearCaches, dropOldCaches } from '../src/routeCache';
import { searchLive, resetNominatimQueue, type Place } from '../src/geo';
import { routeLink, takeLinkRoute } from '../src/share';
// @ts-ignore plain JS module
import handler, { askLocal, askNad, boxAround, lookup, NAD, servicesAt, spotOf, validQuery } from '../../../api/points.mjs';
// @ts-ignore plain JS module
import { SOURCES } from '../../../api/_lib/address-sources.mjs';

class MemStorage {
  m = new Map<string, string>();
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, String(v)); }
  removeItem(k: string) { this.m.delete(k); }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  get length() { return this.m.size; }
}
let calls: { url: string; body: any }[] = [];
const json = (j: unknown, status = 200) => new Response(JSON.stringify(j), { status, headers: { 'content-type': 'application/json' } });
function net(h: (url: string, init?: RequestInit) => Promise<Response> | Response) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body });
    return h(String(url), init);
  }));
}
beforeEach(() => { vi.stubGlobal('localStorage', new MemStorage()); clearCaches(); calls = []; });
afterEach(() => { vi.unstubAllGlobals(); });

describe('the same street, written differently (each once made a right address "not exact")', () => {
  it.each([
    ['Bay Lake Trail', 'Baylake Trl'],
    ['N 5600 W', 'North 5600 West'],
    ['N 5600 W', '5600 West'],
    ['12th Street Ext', '12th St Extension'],
    ['Park Place Dr', 'Park Pl Drive'],
    ['W Mohave St', 'West Mohave Street'],
    ['County Road 27', 'County Rd 27'],
  ])('%s = %s', (a, b) => expect(sameStreet(a, b)).toBe(true));
  it.each([
    ['N 5600 W', '5600 South'], // two streets that cross in a Utah grid
    ['N 5600 W', '4800 West'],
    ['Court St', 'Ct St N 5th'],
    ['Bay Lake Trl', 'Bayamon St'],
    ['12th St', '12th St Ext'],
  ])('%s is not %s', (a, b) => expect(sameStreet(a, b)).toBe(false));
  it('a plain numbered street keeps its direction in front', () => {
    expect(parseStreet('N 5th St')).toEqual({ dir: 'n', core: '5th', type: 'st' });
    expect(parseStreet('N 5600 W')).toEqual({ dir: 'n', core: '5600 w', type: undefined });
  });
});

// answers of the live services, 28.12.2026
const cand = (number: string, street: string, city: string, state: string, zip: string) => ({ number, street, city, state, zip });
const census = (line: string, city: string, state: string, zip: string, lat: number, lon: number) => {
  const p = parseUsAddress(line);
  return { label: line, sub: `${city}, ${state} ${zip}`, lat, lon, precision: 'range' as const, src: ['census'], number: p.number, street: p.street, cand: cand(p.number!, p.street!, city, state, zip) };
};

describe('answers put together', () => {
  it('777 N 5600 W: the building is exact although OpenStreetMap calls the street "5600 West"', () => {
    const want = parseUsAddress('777 N 5600 W, Salt Lake City, UT 84116');
    const [p] = order(mergeSame(rate(want, [
      census('777 N 5600 W', 'Salt Lake City', 'UT', '84116', 40.7859, -112.0251),
      { label: '777 North 5600 West', sub: '', lat: 40.785989, lon: -112.029071, precision: 'building' as const, src: ['osm'], number: '777', street: 'North 5600 West', cand: cand('777', 'North 5600 West', 'Salt Lake City', 'UT', '84116') },
    ])));
    expect(p).toMatchObject({ exact: true, issues: [], precision: 'building', lat: 40.785989 });
    expect(p.onStreet).toEqual({ lat: 40.7859, lon: -112.0251 }); // the way back to the street is kept
  });
  it('a county point without a ZIP is the same address, not a second one to choose from', () => {
    const want = parseUsAddress('3033 Losee Rd, North Las Vegas, NV 89030');
    const list = order(mergeSame(rate(want, [
      census('3033 Losee Rd', 'North Las Vegas', 'NV', '89030', 36.21463, -115.129494),
      ...officialPlaces([{ number: '3033', street: 'LOSEE RD', city: 'NORTH LAS VEGAS', state: 'NV', zip: '', lat: 36.2146, lon: -115.1301 }]),
    ])));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ exact: true, precision: 'point', lat: 36.2146, label: '3033 Losee Rd' });
    expect(ambiguous(list)).toBe(false);
  });
  it('the neighbour with another number a few meters away never becomes "exact"', () => {
    const want = parseUsAddress('100 Main St, Reno, NV 89501');
    const list = rate(want, [
      census('100 Main St', 'Reno', 'NV', '89501', 39.5, -119.8),
      { label: '102 Main St', sub: '', lat: 39.50001, lon: -119.80001, precision: 'building' as const, src: ['osm'], number: '102', street: 'Main St', cand: cand('102', 'Main St', 'Reno', 'NV', '89501') },
    ]);
    for (const p of mergeSame(list)) if (p.number === '102') expect(p.exact).toBe(false);
  });
});

describe('the official point of an address', () => {
  const pt = (lat: number, lon: number, o: Partial<OfficialPoint> = {}): OfficialPoint => ({ number: '4000', street: 'PREMIER Parkway', city: 'St Peters', state: 'MO', zip: '63376', lat, lon, ...o });
  const want = parseUsAddress('4000 Premier Pkwy, St Peters, MO 63376');
  it('another street with the same number is left out', () => {
    expect(pickOfficial([pt(38.8, -90.57, { street: 'SALT RIVER Road' })], want, { lat: 38.8, lon: -90.57 })).toBeNull();
  });
  it('many suites: the one in their middle, never an empty spot between them', () => {
    const list = [pt(38.8000, -90.5700), pt(38.8004, -90.5700), pt(38.8010, -90.5700)];
    expect(pickOfficial(list, want, { lat: 38.8, lon: -90.57 })?.lat).toBe(38.8004);
  });
  it('"Property Access" is the way in, not the building', () => {
    const r = pickOfficial([pt(38.8106, -90.57426, { entry: true }), pt(38.8090, -90.5717)], want, { lat: 38.809, lon: -90.5717 });
    expect(r).toMatchObject({ lat: 38.809, entry: { lat: 38.8106, lon: -90.57426 } });
  });
});

describe('where the truck turns in', () => {
  // a warehouse north of Nandina Ave: its middle is 150 m from the street, yard lanes run all around it
  const LAT = 33.8683, LON = -117.2371;
  const way = (id: number, tags: Record<string, string>, pts: [number, number][]) => ({ type: 'way' as const, id, tags, geometry: pts.map(([lat, lon]) => ({ lat, lon })) });
  const nandina = way(1, { highway: 'secondary', name: 'Nandina Avenue' }, [[LAT - 0.00135, LON - 0.004], [LAT - 0.00135, LON - 0.0008], [LAT - 0.00135, LON + 0.0012], [LAT - 0.00135, LON + 0.004]]);
  const lane = way(2, { highway: 'service' }, [[LAT + 0.0009, LON - 0.002], [LAT + 0.0009, LON + 0.002]]);
  const drive = way(3, { highway: 'service' }, [[LAT - 0.00135, LON + 0.0012], [LAT - 0.0006, LON + 0.0012], [LAT + 0.0009, LON + 0.0012]]);
  const at = { lat: LAT, lon: LON };
  it('the driveway from the address’s own street, not the nearest yard lane', () => {
    const e = pickEntry([lane, nandina, drive], 'Nandina Ave', at)!;
    expect(e).toEqual({ lat: LAT - 0.00135, lon: LON + 0.0012, road: 'Nandina Avenue' });
  });
  it('no driveway on the map: the spot of the street nearest to the property', () => {
    const e = pickEntry([lane, nandina], 'Nandina Ave', at)!;
    expect(e.road).toBe('Nandina Avenue');
    expect(e.lon).toBeCloseTo(LON, 6);
    expect(e.lat).toBeCloseTo(LAT - 0.00135, 6);
  });
  it('a driveway to the neighbour across the street does not count', () => {
    const across = way(4, { highway: 'service' }, [[LAT - 0.00135, LON - 0.0008], [LAT - 0.003, LON - 0.0008]]);
    expect(pickEntry([nandina, across], 'Nandina Ave', at)!.lon).toBeCloseTo(LON, 6);
  });
  it('a divided road: neither the neighbour\u2019s driveway across it nor a gap in the median, even when they come nearer to the property', () => {
    const line = (id: number, d: number) => way(id, { highway: 'secondary', name: 'Losee Road' }, [[LAT - 0.00135 - d, LON - 0.004], [LAT - 0.00135 - d, LON + 0.004]]);
    const road = [line(10, 0), line(11, 0.00015)];
    const theirs = way(12, { highway: 'service' }, [[LAT - 0.0015, LON - 0.0012], [LAT - 0.0018, LON - 0.0011], [LAT - 0.0018, LON]]);
    const gap = way(13, { highway: 'service' }, [[LAT - 0.0015, LON + 0.0005], [LAT - 0.00135, LON + 0.0005]]);
    const e = pickEntry([...road, theirs, gap], 'Losee Rd', at)!;
    expect(e.lon).toBeCloseTo(LON, 6);
    expect(e.lat).toBeCloseTo(LAT - 0.00135, 6);
    expect(pickEntry([...road, theirs, gap, drive], 'Losee Rd', at)!.lon).toBeCloseTo(LON + 0.0012, 6);
    // one line over both sides of the street leads to the property as well
    const both = way(14, { highway: 'service' }, [[LAT - 0.002, LON - 0.0009], [LAT - 0.0015, LON - 0.0009], [LAT - 0.00135, LON - 0.0009], [LAT - 0.0008, LON - 0.0009]]);
    expect(pickEntry([...road, theirs, gap, both], 'Losee Rd', at)!.lon).toBeCloseTo(LON - 0.0009, 6);
  });
  it('a street that turns around the property: a driveway from its other leg counts', () => {
    const bend = way(15, { highway: 'residential', name: 'Losee Road' }, [[LAT - 0.00135, LON - 0.004], [LAT - 0.00135, LON + 0.0015], [LAT + 0.003, LON + 0.0015]]);
    const side = way(16, { highway: 'service' }, [[LAT - 0.0003, LON + 0.0015], [LAT - 0.0003, LON + 0.0006]]);
    expect(pickEntry([bend, side], 'Losee Rd', at)).toMatchObject({ lat: LAT - 0.0003, lon: LON + 0.0015 });
  });
  it('a gate signed for trucks wins over a nearer one; closed to trucks never', () => {
    const cars = way(5, { highway: 'service' }, [[LAT - 0.00135, LON - 0.0008], [LAT, LON - 0.0008]]);
    const trucks = { ...drive, tags: { highway: 'service', hgv: 'designated' } };
    expect(pickEntry([nandina, cars, trucks], 'Nandina Ave', at)!.lon).toBeCloseTo(LON + 0.0012, 6);
    expect(pickEntry([nandina, cars, { ...drive, tags: { highway: 'service', hgv: 'no' } }], 'Nandina Ave', at)!.lon).toBeCloseTo(LON - 0.0008, 6);
  });
  it('the road changes its kind at a crossing: the piece in front of the property, not the next corner', () => {
    const road = way(6, { highway: 'secondary', name: 'San Michele Road' }, [[LAT - 0.002, LON + 0.0034], [LAT - 0.002, LON + 0.01]]);
    const ave = [way(7, { highway: 'secondary', name: 'San Michele Avenue' }, [[LAT - 0.002, LON + 0.0034], [LAT - 0.002, LON + 0.0015]]),
      way(8, { highway: 'secondary', name: 'San Michele Avenue' }, [[LAT - 0.002, LON + 0.0015], [LAT - 0.002, LON - 0.004]])];
    const e = pickEntry([lane, road, ...ave], 'San Michele Rd', at)!;
    expect(e.road).toBe('San Michele Avenue');
    expect(e.lon).toBeCloseTo(LON, 6);
    // another road of that name that does not touch the street is somewhere else
    const apart = way(9, { highway: 'residential', name: 'San Michele Court' }, [[LAT - 0.0005, LON - 0.001], [LAT - 0.0005, LON + 0.001]]);
    expect(pickEntry([road, apart], 'San Michele Rd', at)!.road).toBe('San Michele Road');
    // the street itself is about as near: it stays
    const own = way(10, { highway: 'secondary', name: 'San Michele Road' }, [[LAT - 0.0022, LON - 0.004], [LAT - 0.0022, LON + 0.0034], [LAT - 0.002, LON + 0.0034]]);
    expect(pickEntry([own, ...ave], 'San Michele Rd', at)!.road).toBe('San Michele Road');
    // the router's list of nearest roads is read the same way (live answer for this warehouse, 28.12.2026)
    const wp = (name: string, distance: number, lat: number, lon: number) => ({ name, distance, location: [lon, lat] as [number, number] });
    const wps = [wp('', 60, 33.8726, -117.2381), wp('Cardinal Avenue', 200, 33.87368, -117.23914), wp('San Michele Avenue', 221, 33.87007, -117.23817), wp('San Michele Avenue', 368, 33.87007, -117.235), wp('San Michele Road', 381, 33.87007, -117.23482)];
    expect(pickAccess(wps, 'San Michele Rd')).toMatchObject({ road: 'San Michele Avenue', lon: -117.23817 });
    expect(compareAddress(parseUsAddress('24208 San Michele Rd'), { number: '24208', street: 'San Michele Avenue' })).toEqual(['street']);
  });
  it('the street is not in the data: nothing is made up', () => {
    expect(pickEntry([lane, drive], 'Nandina Ave', at)).toBeNull();
  });
  it('the road also goes by a number', () => {
    expect(pickEntry([way(9, { highway: 'primary', ref: 'US 95', name: 'Veterans Memorial Highway' }, [[LAT, LON - 0.01], [LAT, LON + 0.01]])], 'US Hwy 95', at)?.road).toBe('Veterans Memorial Highway');
  });

  it('from the middle of a warehouse the router knows only yard lanes: the street is found from the number’s spot on it', async () => {
    resetNominatimQueue();
    net((url) => (url.includes('nominatim') ? json([]) : url.includes(`${LON.toFixed(6)},${LAT.toFixed(6)}`)
      ? json({ code: 'Ok', waypoints: [{ name: '', distance: 60, location: [LON, LAT + 0.0009] }] })
      : json({ code: 'Ok', waypoints: [{ name: 'Nandina Avenue', distance: 4, location: [LON + 0.001, LAT - 0.00135] }] })));
    const a = await findAccess({ lat: LAT, lon: LON, onStreet: { lat: LAT - 0.0013, lon: LON + 0.001 } }, 'Nandina Ave');
    expect(a).toEqual({ lat: LAT - 0.00135, lon: LON + 0.001, road: 'Nandina Avenue' });
  });

  it('or from the line of the street on the map; a street of that name elsewhere is not used', async () => {
    resetNominatimQueue();
    const lines = (name: string, lat: number) => ({ category: 'highway', name, geojson: { type: 'LineString', coordinates: [[LON - 0.003, lat], [LON + 0.003, lat]] } });
    net((url) => (url.includes('nominatim') ? json([lines('East Nandina Loop', LAT + 0.0001), lines('Nandina Avenue', LAT - 0.00135)])
      : json({ code: 'Ok', waypoints: [{ name: '', distance: 60, location: [LON, LAT + 0.0009] }] })));
    const a = (await findAccess(at, 'Nandina Ave'))!;
    expect(a.road).toBe('Nandina Avenue');
    expect(a.lat).toBeCloseTo(LAT - 0.00135, 6);
    expect(a.lon).toBeCloseTo(LON, 6);
    const q = new URL(calls.find((c) => c.url.includes('nominatim'))!.url).searchParams;
    expect(q.get('bounded')).toBe('1');
    expect(new URL(calls[0].url).searchParams.get('number')).toBe('100');
  });
  it('a busy map server ("429") is asked once more after its pause', async () => {
    let n = 0;
    net((url) => {
      if (!url.includes('overpass-api.de')) return new Response('', { status: 504 });
      n += 1;
      return n === 1 ? new Response('', { status: 429 }) : json({ elements: [nandina, drive] });
    });
    const s = await findSite({ label: '', sub: '', ...at, precision: 'building' }, parseUsAddress('24300 Nandina Ave'));
    expect(n).toBe(2);
    expect(s?.entry?.road).toBe('Nandina Avenue');
  }, 10_000);

  it('a number range 400 m off: official point, its building and the turn-in come together', async () => {
    const P = { label: '4255 Anson Blvd', sub: 'Whitestown, IN 46075', lat: LAT, lon: LON + 0.004, number: '4255', street: 'Nandina Ave', precision: 'range' as const, exact: true, issues: [], src: ['census'], cand: { zip: '46075', state: 'IN' } };
    const roof = way(20, { building: 'warehouse' }, [[LAT - 0.0008, LON - 0.0008], [LAT - 0.0008, LON + 0.0008], [LAT + 0.0008, LON + 0.0008], [LAT + 0.0008, LON - 0.0008], [LAT - 0.0008, LON - 0.0008]]);
    net((url) => {
      if (url === '/api/points') return json({ points: [{ number: '4255', street: 'NANDINA Avenue', city: '', state: 'IN', zip: '', lat: LAT + 0.0002, lon: LON, src: 'nad' }] });
      if (url.includes('nearest')) return json({ code: 'Ok', waypoints: [{ name: '', distance: 10, location: [LON + 0.004, LAT + 0.0001] }] });
      if (url.includes('nominatim')) return json([]);
      return json({ elements: [roof, nandina, lane, drive] });
    });
    let last: any;
    await resolvePrecise(P, undefined, (b) => { last = b; });
    expect(last.precision).toBe('building');
    expect(last.footprint).toHaveLength(5);
    expect(meters(last, at)).toBeLessThan(5);
    expect(last.access.road).toBe('Nandina Avenue');
    expect(last.exact).toBe(true);
    expect(calls.find((c) => c.url === '/api/points')!.body).toEqual({ n: '4255', lat: expect.any(Number), lon: expect.any(Number), m: 1000, st: 'IN' }); // no address text goes out
  });
  it('a point already on the property stays: the office point at its gate does not pull it away', async () => {
    resetNominatimQueue();
    const P = { label: 'y', sub: '', lat: LAT, lon: LON, number: '4750', street: 'Nandina Ave', precision: 'point' as const, exact: true, issues: [], src: ['osm'], cand: { zip: '92551', state: 'CA' } };
    net((url) => {
      if (url === '/api/points') return json({ points: [{ number: '4750', street: 'Nandina Avenue', city: '', state: 'CA', zip: '92551', lat: LAT - 0.0012, lon: LON + 0.001, src: 'nad' }] });
      if (url.includes('nearest')) return json({ code: 'Ok', waypoints: [{ name: 'Nandina Avenue', distance: 150, location: [LON, LAT - 0.00135] }] });
      return new Response('', { status: 504 });
    });
    let last: any;
    await resolvePrecise(P, undefined, (b) => { last = b; });
    expect(last).toMatchObject({ lat: LAT, lon: LON, access: { road: 'Nandina Avenue' } });
  });
  it('nothing answers: the address stays as it was found', async () => {
    net(() => { throw new TypeError('offline'); });
    const P = { label: 'x', sub: '', lat: LAT, lon: LON, number: '1', street: 'Nandina Ave', precision: 'range' as const, exact: true };
    const seen: any[] = [];
    await resolvePrecise(P, undefined, (b) => seen.push(b));
    expect(seen).toEqual([]);
    expect(await findSite(P, parseUsAddress('1 Nandina Ave'))).toMatchObject({ building: null, entry: null });
  });
});

describe('an address nobody confirmed at first is looked for again', () => {
  it('asks the address office around the town and still shows what differs from the request', async () => {
    resetNominatimQueue();
    vi.stubGlobal('navigator', { onLine: true });
    net((url) => {
      if (url === '/places.txt') return new Response('West Columbia\tSC\t33.991\t-81.064\t1.6\t');
      if (url === '/api/points') return json({ points: [
        { number: '4400', street: '12TH ST EXTENSION', city: 'WEST COLUMBIA', state: 'SC', zip: '29172', lat: 33.911, lon: -81.058, src: 'sc/lexington' },
        { number: '4400', street: 'PLATT SPRINGS RD', city: 'WEST COLUMBIA', state: 'SC', zip: '29170', lat: 33.95, lon: -81.14, src: 'sc/lexington' },
      ] });
      if (url.startsWith('/api/census')) return json({ matches: [] });
      if (url.includes('photon')) return json({ features: [] });
      return json([]);
    });
    let list: Place[] = [];
    await searchLive('4400 12th Street Ext, West Columbia, SC 29172', undefined, (l) => { list = l; });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ exact: true, precision: 'point', lat: 33.911, label: '4400 12th St Extension' });
    const asked = calls.find((c) => c.url === '/api/points')!.body;
    expect(asked.m).toBeGreaterThan(5000);
  }, 10_000);
});

describe('links and saved answers', () => {
  it('a shared link keeps the turn-in, old links still open', () => {
    const loc = { origin: 'https://x', pathname: '/', search: '', hash: '' };
    vi.stubGlobal('location', loc);
    vi.stubGlobal('history', { replaceState: () => {} });
    const place = { label: 'A', sub: 'B', lat: 36.2, lon: -115.1, access: { lat: 36.2005, lon: -115.1005, road: 'Losee Road' } };
    const url = routeLink({ start: place, stops: [{ id: 'a', place, kind: 'pickup', dwellMin: 60 }] });
    loc.hash = url.slice(url.indexOf('#'));
    const r = takeLinkRoute()!;
    expect(r.start?.access).toEqual(place.access);
    expect(r.stops[0]).toMatchObject({ kind: 'pickup', dwellMin: 60, place: { access: place.access } });
    loc.hash = `#r=${btoa(JSON.stringify({ s: [36.2, -115.1, 'A', 'B'], p: [[36.3, -115.2, 'C', 'D', 0, 30]] })).replace(/=+$/, '')}`;
    const old = takeLinkRoute()!;
    expect(old.stops[0].place?.access).toBeUndefined();
    expect(old.stops[0].dwellMin).toBe(30);
  });
  it('answers saved by the old version are wiped', () => {
    localStorage.setItem('hos.cache.v1.access', '{}');
    localStorage.setItem('hos.cache.v2.access', '{}');
    localStorage.setItem('route.v2', '{}');
    dropOldCaches();
    expect(localStorage.getItem('hos.cache.v1.access')).toBeNull();
    expect(localStorage.getItem('hos.cache.v2.access')).toBe('{}');
    expect(localStorage.getItem('route.v2')).toBe('{}');
  });
});

describe('/api/points', () => {
  const Q = { n: '3033', lat: 36.2146, lon: -115.1295, m: 700, st: 'NV' };
  it('lets in only a house number and a US spot', () => {
    expect(validQuery(Q)).toEqual(Q);
    expect(validQuery({ ...Q, n: '12-14' })?.n).toBe('12');
    expect(validQuery({ ...Q, n: "1' OR 1=1" })).toBeNull();
    expect(validQuery({ ...Q, n: 3033 })).toBeNull();
    expect(validQuery({ ...Q, lat: 48.8, lon: 2.3 })).toBeNull();
    expect(validQuery({ ...Q, lat: '36' })).toBeNull();
    expect(validQuery({ ...Q, m: 1e9 })?.m).toBe(20_000);
    expect(validQuery({ ...Q, st: 'NV;' })?.st).toBeUndefined();
    expect(validQuery(null)).toBeNull();
  });
  it('the list: https only, sane areas, plain field names, no owner fields', () => {
    expect(SOURCES.length).toBeGreaterThan(400);
    const field = /^[A-Za-z_][\w.]*$/;
    for (const [box, url, kind, num, street, city, zip, id] of SOURCES) {
      expect(url, id).toMatch(/^https:\/\/[a-z0-9.-]+\/.*\/(Map|Feature)Server\/\d+$/i);
      expect(box[0] < box[2] && box[1] < box[3], id).toBe(true);
      expect(['i', 's', 'a', '?']).toContain(kind);
      for (const f of [num, ...street, city, zip].filter(Boolean)) { expect(f, id).toMatch(field); expect(f, id).not.toMatch(/owner|value|price|phone/i); }
    }
    expect(servicesAt(36.2146, -115.1295).map((r: any) => r[7])).toContain('nv/clark');
    expect(servicesAt(34.05, -118.24).map((r: any) => r[7])).toContain('ca/los_angeles');
  });
  it('every service is credited, none forbids use by a company', () => {
    const credits = readFileSync(new URL('../public/address-credits.txt', import.meta.url), 'utf8');
    const rows = credits.split('\n').filter((l) => /, (CA|FL|GA|HI|LA|MI|MS|NH|NV|PA|SC|SD|WY)( \||$)/.test(l));
    expect(rows).toHaveLength(new Set(SOURCES.map((r: any) => r[7].replace(/\.\d+$/, ''))).size);
    expect(credits).toContain('Clark, NV');
    expect(credits).not.toMatch(/not for commercial/i);
    expect(SOURCES.map((r: any) => r[7])).not.toContain('pa/bucks');
  });
  const clark = SOURCES.find((r: any) => r[7] === 'nv/clark');
  it('a parcel becomes its middle; only address fields are asked for and returned', async () => {
    let asked = '';
    const f = async (u: string) => { asked = u; return json({ features: [{ attributes: { STRNO: 3033, strdir: '  ', strname: 'LOSEE', strtype: 'RD  ', City: 'NORTH LAS VEGAS', owner: 'SOMEBODY' }, geometry: { rings: [[[-115.131, 36.214], [-115.129, 36.214], [-115.129, 36.215], [-115.131, 36.215], [-115.131, 36.214]]] } }] }); };
    const r = await askLocal(clark, Q, f);
    expect(r).toEqual([{ number: '3033', street: 'LOSEE RD', city: 'NORTH LAS VEGAS', state: 'NV', zip: '', lat: expect.closeTo(36.2145, 6), lon: expect.closeTo(-115.13, 6), src: 'nv/clark' }]);
    const p = new URL(asked).searchParams;
    expect(p.get('where')).toBe('strno=3033');
    expect(p.get('outFields')).toBe('strno,strdir,strname,strtype,City');
    expect(p.get('geometry')!.split(',').map(Number)).toEqual(boxAround(Q));
  });
  it('a layer whose fields changed is looked at once and asked again', async () => {
    const row = [[-116, 35, -114, 37], 'https://gis.example.gov/a/rest/services/x/MapServer/0', '?', 'num', ['dir', 'name'], 'city', 'zip', 'nv/example'];
    const urls: string[] = [];
    const f = async (u: string) => {
      urls.push(u);
      if (u.endsWith('?f=json')) return json({ fields: [{ name: 'NUM', type: 'esriFieldTypeString' }, { name: 'NAME', type: 'esriFieldTypeString' }] });
      return json({ features: [{ attributes: { NUM: '3033', NAME: '3033 Losee Rd' }, geometry: { x: -115.13, y: 36.2146 } }] });
    };
    expect((await askLocal(row, Q, f))[0]).toMatchObject({ street: 'Losee Rd', lat: 36.2146 });
    expect(new URL(urls[1]).searchParams.get('where')).toBe("NUM='3033'");
    expect(new URL(urls[1]).searchParams.get('outFields')).toBe('NUM,NAME');
    await askLocal(row, Q, f);
    expect(urls.filter((u) => u.endsWith('?f=json'))).toHaveLength(1);
  });
  it('the federal answer: gates are marked, "Not stated" is no city', async () => {
    const f = async (u: string) => { expect(u.startsWith(`${NAD}/query?`)).toBe(true); return json({ features: [{ attributes: { AddNo_Full: '4000', StNam_Full: 'PREMIER Parkway', Post_City: 'Not stated', Inc_Muni: 'Unincorporated', State: 'MO', Zip_Code: '63376', Placement: 'Property Access' }, geometry: { x: -90.57426, y: 38.8106 } }] }); };
    expect(await askNad({ n: '4000', lat: 38.809, lon: -90.5717, m: 700 }, f)).toEqual([{ number: '4000', street: 'PREMIER Parkway', city: '', state: 'MO', zip: '63376', lat: 38.8106, lon: -90.57426, src: 'nad', entry: true }]);
  });
  it('one service down does not hold the others; the federal one is skipped where it has nothing or the area is big', async () => {
    const hosts: string[] = [];
    const f = async (u: string) => { hosts.push(u); if (u.includes('clarkcountynv')) return json({ features: [{ attributes: { strno: 3033, strname: 'LOSEE', strtype: 'RD' }, geometry: { x: -115.13, y: 36.2146 } }] }); throw new Error('down'); };
    const r = await lookup(Q, f);
    expect(r.points).toHaveLength(1);
    expect(hosts.some((u) => u.startsWith(NAD))).toBe(false);
    hosts.length = 0;
    await lookup({ n: '1', lat: 39.9, lon: -86.3, m: 8000, st: 'IN' }, f);
    expect(hosts).toEqual([]);
  });
  it('a slow office does not hold an address another one has given, and one that is silent gets a rest', async () => {
    const at = { n: '3033', lat: 38.627, lon: -90.199, m: 700, st: 'NV' }; // NV: the federal service is not asked
    const near = servicesAt(36.2146, -115.1295);
    expect(near.length).toBeGreaterThan(1);
    const asked: string[] = [];
    const f = async (u: string, init: any) => {
      asked.push(new URL(u).host);
      if (u.includes('clarkcountynv')) return json({ features: [{ attributes: { strno: 3033, strname: 'LOSEE', strtype: 'RD' }, geometry: { x: -115.13, y: 36.2146 } }] });
      await new Promise((_, no) => init.signal.addEventListener('abort', () => no(new DOMException('', 'TimeoutError'))));
      throw new Error('never');
    };
    const t = Date.now();
    const r = await lookup({ ...at, lat: 36.2146, lon: -115.1295 }, f as any);
    expect(r.points).toHaveLength(1);
    expect(Date.now() - t).toBeLessThan(1500);
  });
  it('a huge or broken answer is refused', async () => {
    await expect(askNad(Q, async () => new Response('x', { headers: { 'content-length': '99999999' } }))).rejects.toThrow('big');
    await expect(askNad(Q, async () => json({ error: { code: 400 } }))).rejects.toThrow();
    expect(spotOf({ rings: [[[0, 0]]] })).toBeNull();
    expect(spotOf(null)).toBeNull();
  });
  const call = async (method: string, headers: Record<string, string>, body?: unknown, ip = '10.1.0.1') => {
    const res = { statusCode: 0, headers: {} as Record<string, string>, body: '', setHeader(k: string, v: string) { this.headers[k.toLowerCase()] = v; }, end(b: string) { this.body = b; } };
    await handler({ method, url: '/api/points', headers, body, socket: { remoteAddress: ip } }, res);
    return res;
  };
  it('only our own page, only JSON, limited per client', async () => {
    const ok = { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
    expect((await call('GET', ok)).statusCode).toBe(405);
    expect((await call('POST', { ...ok, 'sec-fetch-site': 'cross-site' }, Q)).statusCode).toBe(403);
    expect((await call('POST', { 'content-type': 'application/json' }, Q)).statusCode).toBe(403);
    expect((await call('POST', { 'sec-fetch-site': 'same-origin' }, Q)).statusCode).toBe(415);
    const bad = await call('POST', ok, { n: '<script>' });
    expect([bad.statusCode, bad.body]).toEqual([400, '{"error":"input"}']);
    let last = 0;
    for (let i = 0; i < 61; i++) last = (await call('POST', ok, { n: 'x' }, '10.1.0.9')).statusCode;
    expect(last).toBe(429);
  });
  it('a private site stays private', async () => {
    vi.stubEnv('SITE_PRIVATE', '1');
    try { expect((await call('POST', { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, Q)).statusCode).toBe(401); } finally { vi.unstubAllEnvs(); }
  });
});

it('compareAddress still refuses another house number', () => {
  expect(compareAddress(parseUsAddress('3033 Losee Rd'), { number: '3035', street: 'Losee Road' })).toEqual(['number']);
});
