import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseStreet } from '../src/addressMatch';
import { BUCKETS, bucketOf, clearDb, fileOf, packRows, packTowns, packZips, readRows, readTowns, readZips, searchDb, searchTowns, STEP, type Row } from '../src/addrDb';
import { DB_VERSION } from '../src/addrDbVersion';
import { resetNominatimQueue, searchLive, type Place } from '../src/geo';
import { clearCaches } from '../src/routeCache';

// made-up addresses
const ZIPS = [
  { zip: '92551', state: 'CA', lat: 33.88, lon: -117.23, cities: ['Moreno Valley', 'Perris'] },
  { zip: '30301', state: 'GA', lat: 33.75, lon: -84.39, cities: ['Atlanta'] },
  { zip: '30302', state: 'GA', lat: 33.76, lon: -84.4, cities: ['Atlanta'] },
];
const TOWNS = [
  { name: 'New York', state: 'NY', lat: 40.7127, lon: -74.006, people: 8467513 },
  { name: 'Dallas', state: 'TX', lat: 32.7763, lon: -96.7969, people: 1288457 },
  { name: 'Washington', state: 'DC', lat: 38.895, lon: -77.0365, people: 689545 },
  { name: 'North Las Vegas', state: 'NV', lat: 36.2005, lon: -115.1215, people: 245949 },
  { name: 'Dalton', state: 'GA', lat: 34.7698, lon: -84.9702, people: 34417 },
  { name: 'Dallas', state: 'GA', lat: 33.9237, lon: -84.8408, people: 13237 },
  { name: 'Dallas', state: 'PA', lat: 41.352, lon: -75.9641, people: 9099 },
  { name: 'Dallas', state: 'PA', lat: 41.3362, lon: -75.9633, people: 2500 },
  { name: 'Coeur d’Alene', state: 'ID', lat: 47.6777, lon: -116.7805, people: 54628 },
  { name: 'Amazonia', state: 'MO', lat: 39.8872, lon: -94.8936, people: 275 },
  { name: 'Hebron', state: 'VA', lat: 38.1418, lon: -79.1553, people: 0 },
  { name: 'Hebron', state: 'VA', lat: 37.1443, lon: -77.8053, people: 0 },
];
type A = [string, string, number, number, number, number, boolean];
const ADDR: A[] = [
  ['24208', 'San Michele Rd', 0, 0, 33.87207, -117.23817, true],
  ['24208', 'San Marino Ave', 1, 0, 33.7501, -84.3902, true],
  ['24208', 'Sandy Creek Ln', 0, 1, 33.86, -117.24, false],
  ['100', 'N Main St', 1, 0, 33.751, -84.391, true],
  ['100', 'N Main St', 2, 0, 33.761, -84.401, true],
  ['77', 'Mill Way', 0, 0, 33.881, -117.231, false],
];
const DIR = `/adb/${DB_VERSION}/`;
const files = new Map<string, Buffer>();
{
  files.set(`${DIR}towns.bin`, gzipSync(packTowns(TOWNS)));
  files.set(`${DIR}zips.bin`, gzipSync(packZips(ZIPS)));
  const by = new Map<number, Row[]>();
  for (const [n, st, z, c, la, lo, off] of ADDR) {
    const b = bucketOf(n, parseStreet(st).core);
    by.set(b, [...(by.get(b) ?? []), [n, st, z, c, Math.round((la - ZIPS[z].lat) * STEP), Math.round((lo - ZIPS[z].lon) * STEP), off]]);
  }
  for (const [b, rows] of by) files.set(`${DIR}${fileOf(b)}`, gzipSync(packRows(rows)));
}

let calls: string[] = [];
const net = (other: (u: string) => Response | Promise<Response> = () => new Response('', { status: 504 })) => vi.stubGlobal('fetch', async (u: any) => {
  const url = String(u); calls.push(url);
  if (url.startsWith('/adb/')) { const f = files.get(url); return f ? new Response(new Uint8Array(f)) : new Response('', { status: 404 }); }
  return other(url);
});
beforeEach(() => { clearDb(); clearCaches(); resetNominatimQueue(); calls = []; vi.stubGlobal('navigator', { onLine: true }); net(); });
afterEach(() => { vi.unstubAllGlobals(); });
const texts = (l: { label: string; sub: string }[]) => l.map((x) => `${x.label}, ${x.sub}`);

describe('the address database', () => {
  it('what is packed is read back to the meter', () => {
    const z = readZips(packZips(ZIPS));
    expect(z).toEqual(ZIPS);
    const r = readRows(packRows([['24208', 'San Michele Rd', 0, 1, -396, -409, true], ['24208', 'B St', 2, 0, 0, 0, true], ['24208', 'C St', 2, 0, 0, 0, true], ['5', 'A St', 1, 0, 1, 2, false]]), z);
    expect(r.map((x) => [x.number, x.street, x.zip])).toEqual([['5', 'A St', '30301'], ['24208', 'San Michele Rd', '92551'], ['24208', 'B St', '30302'], ['24208', 'C St', '30302']]);
    expect(r[1]).toMatchObject({ number: '24208', street: 'San Michele Rd', zip: '92551', city: 'Perris', state: 'CA', official: true });
    expect(r[1].lat).toBeCloseTo(33.87208, 6);
    expect(r[0]).toMatchObject({ official: false, state: 'GA' });
    const b = packRows([['5', 'A St', 1, 0, 1, 2, false]]);
    for (const bad of [b.slice(0, -1), new TextEncoder().encode('<!doctype html>\n<p>sign in</p>'), new Uint8Array()]) expect(() => readRows(bad, z)).toThrow();
    expect(() => packRows([['5', 'A St', 70_000, 0, 1, 2, false]])).toThrow();
    expect(readRows(packRows([]), z)).toEqual([]);
  });

  it('a whole address: one answer, sure, however it is written', async () => {
    for (const q of ['24208 San Michele Rd, Moreno Valley, CA 92551', '24208 san michele road 92551', '24208 San Michele Rd, Moreno Valley, California']) {
      const a = await searchDb(q);
      expect(texts(a.list)).toEqual(['24208 San Michele Rd, Moreno Valley, CA 92551']);
      expect(a.sure).toBe(true);
      expect(a.list[0]).toMatchObject({ precision: 'point', src: ['official'] });
    }
  });

  it('answers while the address is being typed, from one small file', async () => {
    expect(texts((await searchDb('24208 s')).list)).toHaveLength(3);
    expect(texts((await searchDb('24208 san mi')).list)).toEqual(['24208 San Michele Rd, Moreno Valley, CA 92551']);
    expect(texts((await searchDb('24208 San')).list)).toHaveLength(3);
    expect(texts((await searchDb('24208 San, Mor')).list)).toEqual(['24208 San Michele Rd, Moreno Valley, CA 92551']);
    for (const q of ['24208 san michele rd mor', '24208 San Michele Road, Moreno Valley', '24208 san michele moreno valley ca', '24208 San Michele Moreno Valley CA 92551', '24208 san michele rd, 925', '24208 san michele rd, cal']) expect([q, texts((await searchDb(q)).list)]).toEqual([q, ['24208 San Michele Rd, Moreno Valley, CA 92551']]);
    expect((await searchDb('24208 San, Mor')).sure).toBe(false);
    expect(calls).toHaveLength(2); // the ZIPs and one file
  });

  it('nothing is guessed: another number, a wrong ZIP, the same address twice, a listing', async () => {
    expect((await searchDb('24210 San Michele Rd, Moreno Valley, CA 92551')).list).toEqual([]);
    const wrong = await searchDb('24208 San Michele Rd, Moreno Valley, CA 90001');
    expect(wrong.sure).toBe(false); // shown with the difference marked by the caller
    expect(wrong.list).toHaveLength(1);
    const two = await searchDb('100 N Main St, Atlanta, GA');
    expect(two.list).toHaveLength(2);
    expect(two.sure).toBe(false);
    // mail uses two names in this ZIP: both are right, the one that was typed is shown
    expect(texts((await searchDb('24208 San Michele Rd, Perris, CA 92551')).list)).toEqual(['24208 San Michele Rd, Perris, CA 92551']);
    expect(texts((await searchDb('24208 San Michele Rd, Perris, CA')).list)).toEqual(['24208 San Michele Rd, Perris, CA 92551']);
    for (const q of ['100 Main St, Atlanta, GA 30301', '100 N Main, Atlanta, GA 30301']) { // N or S? St or Ave? the live services are asked as well
      const a = await searchDb(q);
      expect([a.list.length, a.sure]).toEqual([1, false]);
    }
    expect((await searchDb('100 N Main St, Atlanta, GA 30301')).sure).toBe(true);
    expect((await searchDb('77 Mill Way, Moreno Valley, CA 92551')).sure).toBe(false); // a listing's point: the live services are asked too
    expect((await searchDb('Moreno Valley, CA')).list).toEqual([]);
  });

  it('the search stops at a sure answer: no other server hears of the address', async () => {
    const seen: [Place[], boolean][] = [];
    await searchLive('24208 San Michele Rd, Moreno Valley, CA 92551', undefined, (l, d) => seen.push([l, d]), 140);
    expect(seen).toHaveLength(1);
    expect(seen[0][1]).toBe(true);
    expect(seen[0][0][0]).toMatchObject({ exact: true, issues: [] });
    expect(seen[0][0][0].lat).toBeCloseTo(33.87207, 4);
    expect(calls.every((u) => u.startsWith('/adb/'))).toBe(true);
  });

  it('an address still being typed is offered without a warning, before answers that differ', async () => {
    net((u) => (u.includes('photon') ? new Response(JSON.stringify({ features: [{ geometry: { coordinates: [-90, 40] }, properties: { housenumber: '24208', street: 'Sanders Road', city: 'Peoria', state: 'Illinois', countrycode: 'US' } }, { geometry: { coordinates: [-117.2382, 33.8721] }, properties: { housenumber: '24208', street: 'San Michele Road', city: 'Moreno Valley', state: 'California', postcode: '92551', countrycode: 'US' } }] })) : new Response('[]')));
    let list: Place[] = [];
    await searchLive('24208 san mi', undefined, (l) => { list = l; });
    expect(list.map((p) => [p.label, !!p.begun, !!p.issues?.length, !!p.exact])).toEqual([['24208 San Michele Rd', true, false, false], ['24208 Sanders Road', false, true, false]]);
  }, 10_000);

  it('a wrong ZIP is said, never hidden, and the live services are asked', async () => {
    let list: Place[] = [];
    await searchLive('24208 San Michele Rd, Moreno Valley, CA 90001', undefined, (l) => { list = l; });
    expect(list[0]).toMatchObject({ exact: false, issues: ['zip'] });
    expect(calls.some((u) => u.includes('nominatim'))).toBe(true);
  }, 10_000);

  it('no database: the search works as before', async () => {
    const kept = files.get(`${DIR}zips.bin`)!; files.delete(`${DIR}zips.bin`);
    try {
      net((u) => (u.includes('photon') ? new Response(JSON.stringify({ features: [{ geometry: { coordinates: [-117.23817, 33.87207] }, properties: { housenumber: '24208', street: 'San Michele Road', city: 'Moreno Valley', state: 'California', postcode: '92551', countrycode: 'US' } }] })) : new Response('[]')));
      let list: Place[] = [];
      await searchLive('24208 San Michele Rd, Moreno Valley, CA 92551', undefined, (l) => { list = l; });
      expect(list[0]).toMatchObject({ exact: true });
    } finally { files.set(`${DIR}zips.bin`, kept); }
  }, 10_000);

  it('towns: by name, by name and state, by the first letters', async () => {
    expect(readTowns(packTowns(TOWNS))).toEqual(TOWNS);
    const names = async (q: string) => { const a = await searchTowns(q); return [a.first.map((p) => `${p.label}, ${p.cand!.state}`), a.rest.map((p) => p.label), a.sure]; };
    for (const q of ['Dallas, TX', 'dallas tx', 'Dallas, Texas', 'DALLAS TX']) expect(await names(q)).toEqual([['Dallas, TX'], [], true]);
    expect(await names('Dallas, PA')).toEqual([['Dallas, PA'], [], true]); // the borough and its township: one place
    expect(await names('Dallas')).toEqual([['Dallas, TX', 'Dallas, GA', 'Dallas, PA'], [], false]);
    expect(await names('dal')).toEqual([['Dallas, TX', 'Dalton, GA'], ['Dallas', 'Dallas', 'Dallas'], false]);
    expect(await names('dallas, g')).toEqual([['Dallas, GA'], [], false]);
    expect(await names('N Las Vegas, NV')).toEqual([['North Las Vegas, NV'], [], true]);
    expect((await names('New York'))[0]).toEqual(['New York, NY']);
    expect((await names('Washington DC'))[0]).toEqual(['Washington, DC']);
    expect((await names("Coeur d'Alene, ID"))[2]).toBe(true);
    expect((await names('Hebron, VA'))[2]).toBe(false); // two far villages of one name: the user chooses
    expect(await names('Amazon')).toEqual([[], ['Amazonia'], false]); // perhaps the business is meant
    expect((await names('Nowhere, TX'))[0]).toEqual([]);
  });

  it('a town with its state needs no other server; a business name still does', async () => {
    const seen: [Place[], boolean][] = [];
    await searchLive('Dallas, TX', undefined, (l, d) => seen.push([l, d]), 140);
    expect(seen).toHaveLength(1);
    expect(seen[0][0][0]).toMatchObject({ label: 'Dallas', sub: 'Texas', lat: 32.7763 });
    expect(calls.every((u) => u.startsWith('/adb/'))).toBe(true);
    net((u) => (u.includes('photon') ? new Response(JSON.stringify({ features: [{ geometry: { coordinates: [-76.5, 39.2] }, properties: { name: 'Amazon', type: 'house', city: 'Baltimore', state: 'Maryland', countrycode: 'US' } }] })) : new Response('[]')));
    let list: Place[] = [];
    await searchLive('Amazon', undefined, (l) => { list = l; });
    expect(list.map((p) => p.label)).toEqual(['Amazon', 'Amazonia']);
  });

  it('letters typed quickly do not ask the live services each time', async () => {
    const q = '24208 San Michele Road, Moreno';
    for (let i = 7; i <= q.length; i++) { const ac = new AbortController(); void searchLive(q.slice(0, i), ac.signal, () => {}, 140); await new Promise((r) => setTimeout(r, 5)); ac.abort(); }
    expect(calls.filter((u) => !u.startsWith('/adb/'))).toEqual([]);
  });

  it('the files on the site fit this code: every one is there, and its addresses are found where the search looks', async () => {
    const dir = fileURLToPath(new URL(`../public/adb/${DB_VERSION}/`, import.meta.url));
    expect(readdirSync(dir)).toHaveLength(BUCKETS + 2);
    const zips = readZips(gunzipSync(readFileSync(`${dir}zips.bin`)).toString());
    expect(zips.length).toBeGreaterThan(30_000);
    expect(readTowns(gunzipSync(readFileSync(`${dir}towns.bin`)).toString()).length).toBeGreaterThan(30_000);
    vi.stubGlobal('fetch', async (u: any) => new Response(new Uint8Array(readFileSync(dir + String(u).split('/').pop()))));
    for (const bucket of [7, 1234, 4000]) {
      const rows = readRows(new Uint8Array(gunzipSync(readFileSync(dir + fileOf(bucket)))), zips);
      expect(rows.length).toBeGreaterThan(500);
      const lost = rows.filter((r) => bucketOf(r.number, parseStreet(r.street).core) !== bucket).map((r) => `${r.number} ${r.street}`);
      expect(lost).toEqual([]); // after a change in addressMatch.ts the files have to be built again (scripts/address-db)
      for (const r of rows.filter((_, i) => i % 150 === 0)) {
        const a = await searchDb(`${r.number} ${r.street}, ${r.city}, ${r.state} ${r.zip}`);
        expect([r, a.list.some((p) => p.cand!.zip === r.zip && p.number === r.number)]).toEqual([r, true]);
      }
    }
  });

  it('a cancelled search stays silent', async () => {
    const ac = new AbortController();
    const seen: unknown[] = [];
    const p = searchLive('24208 San Marino Ave, Atlanta, GA 30301', ac.signal, () => seen.push(1), 140);
    ac.abort(); await p;
    expect(seen).toEqual([]);
  });
});
