import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { COUNTY_MILES, nearestTown, parseTowns, truckLocation } from '../src/nearCity';
import { cityState } from '../src/PlaceInput';
import type { Place } from '../src/geo';
// @ts-ignore plain JS module
import { cityName } from '../../../scripts/build-places.mjs';
// @ts-ignore plain JS module
import censusHandler, { countyLookup, validPoint } from '../../../api/census.mjs';

const towns = parseTowns(readFileSync(new URL('../public/places.txt', import.meta.url), 'utf8'));
const near = (lat: number, lon: number) => { const n = nearestTown(lat, lon, towns)!; return `${n.town.name}, ${n.town.st}`; };
const point = (lat: number, lon: number, extra: Partial<Place> = {}): Place => ({ label: `${lat}, ${lon}`, sub: '', lat, lon, ...extra });

describe('the towns file', () => {
  it('has the US towns, with clean names', () => {
    expect(towns.length).toBeGreaterThan(10_000);
    for (const t of towns) expect(t.name).not.toMatch(/\b(city|town|village|CDP|\(balance\))$/);
    expect(towns.some((t) => t.name === 'Nashville' && t.st === 'TN')).toBe(true);
    expect(towns.some((t) => t.name === 'Boise' && t.st === 'ID')).toBe(true);
  });

  it('turns official Census names into the names people use', () => {
    expect(cityName('Kingman city')).toBe('Kingman');
    expect(cityName('Nashville-Davidson metropolitan government (balance)')).toBe('Nashville');
    expect(cityName('Louisville/Jefferson County metro government (balance)')).toBe('Louisville');
    expect(cityName('Augusta-Richmond County consolidated government (balance)')).toBe('Augusta');
    expect(cityName('San Buenaventura (Ventura) city')).toBe('Ventura');
    expect(cityName('Winston-Salem city')).toBe('Winston-Salem');
    expect(cityName('Boise City city', 'ID')).toBe('Boise');
    expect(cityName('Boise City city', 'OK')).toBe('Boise City');
  });
});

describe('nearest town to the truck', () => {
  it('a truck stop on the edge of town gets the town', () => {
    expect(near(35.188, -114.053)).toBe('Kingman, AZ'); // I-40 exit at Kingman
    expect(near(35.196, -101.79)).toBe('Amarillo, TX');
  });

  it('inside a big city: the city, not a suburb whose centre is closer', () => {
    expect(near(32.7767, -96.797)).toBe('Dallas, TX');
    expect(near(36.1716, -115.1391)).toBe('Las Vegas, NV'); // downtown
  });

  it('prefers a real city over a nearby unincorporated community', () => {
    expect(near(36.115, -115.173)).toBe('Las Vegas, NV'); // the Strip lies in Paradise CDP
  });

  it('far from every town: the county, asked once', async () => {
    const county = vi.fn(async () => 'Nye County, NV');
    const p = point(38.5, -116.5);
    expect(nearestTown(p.lat, p.lon, towns)!.miles).toBeGreaterThan(COUNTY_MILES);
    globalThis.fetch = vi.fn(async () => new Response(readFileSync(new URL('../public/places.txt', import.meta.url), 'utf8'))) as typeof fetch;
    expect(await truckLocation(p, undefined, county)).toBe('Nye County, NV');
    expect(county).toHaveBeenCalledTimes(1);
    // no county answer: the nearest town after all
    expect(await truckLocation(p, undefined, async () => null)).toMatch(/^[A-Za-z .'-]+, NV$/);
  });

  it('coordinates or an address never end up in the message', async () => {
    const county = vi.fn(async () => null);
    const coords = point(35.188, -114.053, { label: "Love's Travel Stop (35.1880, -114.0530)", sub: '' });
    expect(await truckLocation(coords, undefined, county)).toBe('Kingman, AZ');
    const address = point(32.7767, -96.797, { label: '1500 Marilla St', sub: 'Dallas, TX 75201', number: '1500', street: 'Marilla St', precision: 'range' });
    expect(await truckLocation(address, undefined, county)).toBe('Dallas, TX');
    expect(county).not.toHaveBeenCalled();
  });

  it('a city picked as a city stays as typed', async () => {
    const p = point(32.7767, -96.797, { label: 'Dallas', sub: 'Texas, United States', precision: 'area' });
    expect(await truckLocation(p, undefined, async () => null)).toBe('Dallas, TX');
  });
});

describe('city and state of an address', () => {
  it('takes the town from the details, not the street', () => {
    expect(cityState(point(0, 0, { label: '123 W Main St', sub: 'Dallas, TX 75208' }))).toBe('Dallas, TX');
    expect(cityState(point(0, 0, { label: '2100 Main St', sub: 'Kingman, Arizona, 86401' }))).toBe('Kingman, AZ');
    expect(cityState(point(0, 0, { label: "Love's Travel Stop", sub: '3300 E Andy Devine Ave, Kingman, Arizona, 86401' }))).toBe('Kingman, AZ');
    expect(cityState(point(0, 0, { label: 'Dallas', sub: 'Texas, United States' }))).toBe('Dallas, TX');
    expect(cityState(point(0, 0, { label: 'Atlanta, GA', sub: '' }))).toBe('Atlanta, GA');
  });
});

describe('county lookup on the server', () => {
  it('rounds the point to ~1 km and accepts only the USA', () => {
    expect(validPoint(38.51234, -116.49876)).toEqual({ lat: 38.51, lon: -116.5 });
    expect(validPoint(51.5, -0.12)).toBeNull();
    expect(validPoint('38.5', -116.5)).toBeNull();
  });

  it('reads the Census answer', async () => {
    const fake = vi.fn(async (url: string) => {
      expect(url).toContain('x=-116.5&y=38.51');
      return new Response(JSON.stringify({ result: { geographies: { Counties: [{ NAME: 'Nye County', STATE: '32' }] } } }));
    });
    expect(await countyLookup({ lat: 38.51, lon: -116.5 }, fake as unknown as typeof fetch)).toBe('Nye County, NV');
    const none = async () => new Response(JSON.stringify({ result: { geographies: {} } }));
    expect(await countyLookup({ lat: 25, lon: -70 }, none as unknown as typeof fetch)).toBeNull();
  });

  it('refuses other sites and anything that is not JSON', async () => {
    const run = async (headers: Record<string, string>, body = '{"lat":38.5,"lon":-116.5}') => {
      const req: any = { method: 'POST', headers, url: '/api/census', socket: { remoteAddress: '10.0.0.9' }, async *[Symbol.asyncIterator]() { yield Buffer.from(body); } };
      const res: any = { statusCode: 0, headers: {} as Record<string, string>, setHeader(k: string, v: string) { this.headers[k] = v; }, end(b: string) { this.body = b; } };
      await censusHandler(req, res);
      return res.statusCode;
    };
    expect(await run({ 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' })).toBe(403);
    expect(await run({ 'content-type': 'application/json' })).toBe(403);
    expect(await run({ 'sec-fetch-site': 'same-origin', 'content-type': 'text/plain' })).toBe(415);
    expect(await run({ 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, '{"lat":51.5,"lon":-0.1}')).toBe(400);
  });
});
