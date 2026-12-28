/**
 * The site's own address database: where US businesses and warehouses stand, by the address offices' own points.
 * Built by scripts/address-db (Overture Maps: National Address Database, county offices, business listings) and served
 * with the site as small files, so an address is found while it is typed, without asking any other server.
 *
 * One file holds the addresses whose house number and first letter of the street's name share a hash: once "24208 S" is
 * typed, everything that can still follow is already in the browser. A file is about 10 KB.
 *
 * Nothing is guessed: an answer goes through the same strict checks as every other one, and what the database does not
 * have is looked for in the live services as before.
 */
import { parseStreet, parseUsAddress, sameStreet, STATE_CODES, type ParsedAddress } from './addressMatch';
import { DB_VERSION } from './addrDbVersion';
import type { P } from './precise';

export const BUCKETS = 4096;
const BASE = `/adb/${DB_VERSION}/`;

/** Which file: the builder uses this very function. */
export function bucketOf(number: string, core: string): number {
  let h = 0x811c9dc5;
  for (const c of `${number}|${core[0]}`) { h ^= c.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h % BUCKETS;
}
export const fileOf = (bucket: number) => `${bucket.toString(16).padStart(3, '0')}.bin`;

export interface Rec {
  number: string; street: string; zip: string; city: string; state: string; lat: number; lon: number;
  /** every town name mail uses in this ZIP */
  towns: string[];
  /** the point comes from the address office; otherwise from a business listing, which may stand a little off */
  official: boolean;
}

interface Zip { zip: string; state: string; lat: number; lon: number; cities: string[] }

/** Coordinates are kept from the middle of the ZIP, in steps of 0.00002 degree (2 m). */
export const STEP = 5e4;

// ---- inside the files (gzip) ----

export function packZips(z: Zip[]): string {
  return z.map((x) => [x.zip, x.state, x.lat.toFixed(3), x.lon.toFixed(3), x.cities.join(';')].join('\t')).join('\n');
}
export function readZips(s: string): Zip[] {
  return s.split('\n').filter(Boolean).map((l) => {
    const [zip, state, lat, lon, cities] = l.split('\t');
    if (!/^\d{5}$/.test(zip) || !/^[A-Z]{2}$/.test(state) || !Number.isFinite(+lat) || !Number.isFinite(+lon)) throw new Error('zips');
    return { zip, state, lat: +lat, lon: +lon, cities: (cities ?? '').split(';') };
  });
}

/** Rows: number, street, index of the ZIP, index of the city in it, steps north and east, official or not. */
export type Row = [string, string, number, number, number, number, boolean];
const zig = (v: number) => (v < 0 ? -v * 2 - 1 : v * 2);
const zag = (v: number) => (v % 2 ? -(v + 1) / 2 : v / 2);

/** By number, then ZIP, then street: the order inside a file. */
export const sortRows = (rows: Row[]): Row[] => [...rows].sort((a, b) => a[0].length - b[0].length || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[2] - b[2] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)));

/**
 * A line of text (how many rows, how many bytes of text follow), the numbers and the streets, then the columns of numbers
 * byte by byte: ZIP (2 bytes, counted from the row before when that has the same house number), city and kind (1),
 * north (3), east (3). Alike bytes stand together, so the file packs well.
 */
export function packRows(list: Row[]): Uint8Array {
  const rows = sortRows(list), from = new Map(rows.map((r, i) => [r, i && rows[i - 1][0] === r[0] ? rows[i - 1][2] : 0]));
  const text = new TextEncoder().encode(`${rows.map((r) => r[0]).join(',')}\n${rows.map((r) => r[1]).join('|')}`);
  const n = rows.length, head = new TextEncoder().encode(`${n} ${text.length}\n`);
  const out = new Uint8Array(head.length + text.length + n * 9);
  out.set(head); out.set(text, head.length);
  let at = head.length + text.length;
  const col = (bytes: number, of: (r: Row) => number) => {
    rows.forEach((r, i) => { const v = of(r); if (!(v >= 0 && v < 256 ** bytes)) throw new Error(`does not fit: ${r.join(' ')}`); for (let k = 0; k < bytes; k++) out[at + k * n + i] = Math.floor(v / 256 ** k) & 255; });
    at += bytes * n;
  };
  col(2, (r) => r[2] - from.get(r)!); col(1, (r) => r[3] * 2 + (r[6] ? 0 : 1)); col(3, (r) => zig(r[4])); col(3, (r) => zig(r[5]));
  return out;
}
export function readRows(b: Uint8Array, zips: Zip[]): Rec[] {
  const nl = b.indexOf(10), head = /^(\d+) (\d+)$/.exec(new TextDecoder().decode(b.subarray(0, Math.max(0, Math.min(nl, 30)))));
  if (!head) throw new Error('rows');
  const n = +head[1], size = +head[2];
  if (b.length !== nl + 1 + size + n * 9) throw new Error('rows');
  const [a, c] = new TextDecoder().decode(b.subarray(nl + 1, nl + 1 + size)).split('\n');
  const num = a.split(','), st = (c ?? '').split('|');
  if (n && (num.length !== n || st.length !== n)) throw new Error('rows');
  const p = nl + 1 + size;
  const v3 = (o: number, i: number) => zag(b[o + i] + b[o + n + i] * 256 + b[o + 2 * n + i] * 65536);
  let z = 0;
  return Array.from({ length: n }, (_, i) => {
    z = b[p + i] + b[p + n + i] * 256 + (i && num[i] === num[i - 1] ? z : 0);
    const zip = zips[z], k = b[p + 2 * n + i];
    if (!zip) throw new Error('rows');
    return { number: num[i], street: st[i], zip: zip.zip, city: zip.cities[k >> 1] ?? zip.cities[0], state: zip.state, towns: zip.cities, lat: zip.lat + v3(p + 3 * n, i) / STEP, lon: zip.lon + v3(p + 6 * n, i) / STEP, official: !(k & 1) };
  });
}

export interface Town { name: string; state: string; lat: number; lon: number; /** 0: not known */ people: number }
/** The biggest first. */
export function packTowns(t: Town[]): string {
  return t.map((x) => [x.name, x.state, x.lat.toFixed(4), x.lon.toFixed(4), x.people || ''].join('\t')).join('\n');
}
export function readTowns(s: string): Town[] {
  return s.split('\n').filter(Boolean).map((l) => {
    const [name, state, lat, lon, people] = l.split('\t');
    if (!name || !/^[A-Z]{2}$/.test(state) || !Number.isFinite(+lat) || !Number.isFinite(+lon) || !lat || !lon) throw new Error('towns');
    return { name, state, lat: +lat, lon: +lon, people: +(people || 0) };
  });
}

async function unpack(url: string): Promise<Response> {
  const r = await fetch(url);
  if (!r.ok || !r.body) throw new Error(`adb ${r.status}`);
  return new Response(r.body.pipeThrough(new DecompressionStream('gzip')));
}

let zips: Promise<Zip[]> | null = null;
let broken = false;
/** The list of ZIPs: asked for once, ahead of time (an address field gets the focus). */
export function loadZips(): Promise<Zip[]> {
  zips ??= unpack(`${BASE}zips.bin`).then((r) => r.text()).then(readZips).catch((e) => { zips = null; broken = true; setTimeout(() => { broken = false; }, 60_000); throw e; });
  return zips;
}

let towns: Promise<(Town & { key: string })[]> | null = null;
export function loadTowns() {
  towns ??= unpack(`${BASE}towns.bin`).then((r) => r.text()).then((s) => readTowns(s).map((t) => ({ ...t, key: townKey(t.name) }))).catch((e) => { setTimeout(() => { towns = null; }, 60_000); throw e; });
  return towns;
}

const files = new Map<number, Promise<Rec[]>>();
const FILES_MAX = 40;
function load(bucket: number): Promise<Rec[]> {
  let f = files.get(bucket);
  if (f) { files.delete(bucket); files.set(bucket, f); return f; }
  // not cancelled when the text changes: the next letter needs the same file
  f = Promise.all([unpack(BASE + fileOf(bucket)).then((r) => r.arrayBuffer()), loadZips()]).then(([b, z]) => readRows(new Uint8Array(b), z));
  f.catch(() => { files.delete(bucket); });
  files.set(bucket, f);
  if (files.size > FILES_MAX) files.delete(files.keys().next().value!);
  return f;
}
/** Forget everything (tests). */
export function clearDb() { files.clear(); zips = null; towns = null; broken = false; }

// ---- searching ----

const low = (s: string) => s.toLowerCase().replace(/[.,'’#]/g, '').replace(/\s+/g, ' ').trim();
const DIR_WORDS: Record<string, string> = { north: 'n', south: 's', east: 'e', west: 'w', saint: 'st', fort: 'ft', mount: 'mt' };
export const townKey = (s: string) => low(s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')).replace(/-/g, ' ').split(' ').map((w) => DIR_WORDS[w] ?? w).join(' ');

export interface DbAnswer {
  list: P[];
  /** the address asked for, word for word (number, street and town or ZIP), once, by the address office: no other service is needed */
  sure: boolean;
}

/**
 * What the database knows for a (perhaps unfinished) address line. `[]` when it cannot tell yet or has nothing.
 */
export async function searchDb(q: string, max = 7): Promise<DbAnswer> {
  const none: DbAnswer = { list: [], sure: false };
  if (broken || typeof DecompressionStream === 'undefined') return none;
  const want = parseUsAddress(q);
  if (!want.number || !want.street) return none;
  const number = want.number;
  const asked = parseStreet(want.street);
  if (!asked.core || !/[a-z0-9]/.test(asked.core[0])) return none;
  // a file that cannot be read is no reason to stop: the live services answer then
  const all = (await load(bucketOf(number, asked.core)).catch(() => [])).filter((r) => r.number === number);
  if (!all.length) return none;

  const whole = all.filter((r) => sameStreet(want.street!, r.street));
  const there = whole.filter((r) => inPlace(r, want));
  if (there.length) {
    const list = there.map((r) => place(r, want.city));
    const located = !!want.zip || (!!want.city && !!want.state);
    // the database does not hold every house: "Main St" without N or S, or without its St, may still be another street
    const b = parseStreet(there[0].street), said = (asked.dir ?? '') === (b.dir ?? '') && (asked.type ?? '') === (b.type ?? '');
    return { list: list.slice(0, max), sure: located && said && there.length === 1 && there[0].official };
  }
  const line = q.includes(',') ? '' : low(q).replace(/^\S+\s*/, '');
  if ((want.zip || (want.city && want.state)) && (whole.length || !line)) {
    // the street is there with this number, only the town or the ZIP is another one: shown, the difference is marked
    const state = whole.filter((r) => !want.state || r.state === want.state);
    return { list: state.slice(0, max).map((r) => place(r, want.city)), sure: false };
  }
  // still typing: "24208 san mich", "24208 san michele rd, mor"
  const typed = typedStreet(q, want);
  const fits = (any: boolean) => all.filter((r) => (starts(r, typed.street) && (!typed.rest || startsPlace(r, typed.rest, any))) || (line && inOneLine(r, line, any)));
  const own = fits(false), list = own.length ? own : fits(true); // first by the town of the address itself, then by other names mail uses there
  return { list: list.slice(0, max).map((r) => ({ ...place(r, typed.rest), begun: true })), sure: false };
}

/** The asked town, when mail uses that name in the ZIP of this address. */
const asWritten = (r: Rec, city: string): string | undefined => { const k = townKey(city); return townKey(r.city) === k ? r.city : r.towns.find((t) => townKey(t) === k); };

function inPlace(r: Rec, want: ParsedAddress): boolean {
  if (want.state && r.state !== want.state) return false;
  if (want.zip) return r.zip === want.zip;
  if (want.city) return !!asWritten(r, want.city);
  return !!want.state;
}

/** "24208 San Mich, Mor" and "24208 San Michele Rd Mor" -> the street and what of the town is written */
function typedStreet(q: string, want: ParsedAddress): { street: string; rest: string } {
  const i = q.indexOf(',');
  if (i >= 0) return { street: low(q.slice(0, i)).replace(/^\S+\s*/, ''), rest: low(q.slice(i + 1)) };
  if (want.city) return { street: low(want.street!), rest: low(want.city) };
  return { street: low(q).replace(/^\S+\s*/, ''), rest: '' };
}
/** The name begins as typed, with or without the direction, written short or long. */
function starts(r: Rec, typed: string): boolean {
  if (!typed) return true;
  const full = low(r.street), a = parseStreet(typed), b = parseStreet(r.street);
  if (full.startsWith(typed)) return true;
  if (a.dir && b.dir && a.dir !== b.dir) return false;
  const rest = a.type && a.type === b.type ? a.core === b.core : `${b.core} ${b.type ?? ''}`.startsWith(a.type ? `${a.core} ${a.type}` : a.core);
  return !!a.core && rest;
}
/** "san michele moreno valley ca": no commas and no Rd, so only the database can tell where the street ends. */
function inOneLine(r: Rec, line: string, any: boolean): boolean {
  const b = parseStreet(r.street), words = line.split(' ');
  for (let i = 1; i < words.length; i++) {
    const a = parseStreet(words.slice(0, i).join(' '));
    if (a.core === b.core && (!a.dir || !b.dir || a.dir === b.dir) && (!a.type || !b.type || a.type === b.type) && startsPlace(r, words.slice(i).join(' '), any)) return true;
  }
  return false;
}
function startsPlace(r: Rec, rest: string, any: boolean): boolean {
  const k = townKey(rest);
  return (any ? r.towns : [r.city]).some((t) => `${townKey(t)} ${r.state.toLowerCase()} ${r.zip}`.startsWith(k)) || r.zip.startsWith(rest) || STATE_CODES[r.state]?.toLowerCase().startsWith(rest);
}

const place = (r: Rec, asked?: string): P => {
  const city = (asked && asWritten(r, asked)) || r.city;
  return {
    label: `${r.number} ${r.street}`, sub: `${city}, ${r.state} ${r.zip}`,
    lat: r.lat, lon: r.lon, exact: false, precision: r.official ? 'point' : 'near', src: [r.official ? 'official' : 'listing'],
    number: r.number, street: r.street,
    cand: { number: r.number, street: r.street, city, state: r.state, zip: r.zip },
  };
};

export interface TownAnswer {
  /** the towns with exactly this name, and big ones beginning so */
  first: P[];
  /** small towns that only begin like the text: a business may be meant */
  rest: P[];
  /** name and state are written and only one town is meant */
  sure: boolean;
}
const BIG = 20_000;

/** "dal", "Dallas", "dallas tx", "Dallas, Texas" -> towns, the biggest first. */
export async function searchTowns(q: string, max = 6): Promise<TownAnswer> {
  const none: TownAnswer = { first: [], rest: [], sure: false };
  if (typeof DecompressionStream === 'undefined' || /\d/.test(q)) return none;
  const all = await loadTowns().catch(() => []);
  const text = townKey(q.replace(/,/g, ' '));
  if (text.length < 2) return none;
  // the last word or two may be the state; "Washington" and "New York" are towns too
  const asked = q.trim().replace(/[,\s]+$/, ''), cut = parseUsAddress(asked);
  const state = cut.state && cut.city ? cut.state : undefined, name = state ? townKey(cut.city!) : '';
  const here = state ? all.filter((t) => t.state === state && t.key === name) : [];
  // the state begun but not finished: "dallas, t"
  const comma = q.lastIndexOf(','), half = comma > 0 ? low(q.slice(comma + 1)) : '', before = comma > 0 ? townKey(q.slice(0, comma)) : '';
  const byState = (t: Town) => !half || t.state.toLowerCase().startsWith(half) || STATE_CODES[t.state].toLowerCase().startsWith(half);
  const same = here.length ? [] : all.filter((t) => t.key === (before || text) && byState(t));
  const begin = here.length || before ? [] : all.filter((t) => t.key.startsWith(text) && t.key !== text);
  const far = (a: Town, b: Town) => Math.hypot(a.lat - b.lat, (a.lon - b.lon) * 0.8) > 0.15;
  // a borough and its township of the same name: one line
  const first = [...here, ...same, ...begin.filter((t) => t.people >= BIG)].filter((t, i, l) => !l.slice(0, i).some((o) => o.key === t.key && o.state === t.state && !far(o, t)));
  // two villages of one name in a state: the bigger one is meant only when it is really a town and the other is not
  const sure = here.length > 0 && here.slice(1).every((t) => !far(t, here[0]) || (here[0].people >= 1000 && t.people < here[0].people / 10));
  const as = (t: Town): P => ({ label: t.name, sub: STATE_CODES[t.state], lat: t.lat, lon: t.lon, exact: false, precision: 'area', src: ['towns'], cand: { city: t.name, state: t.state } });
  return { first: (sure ? here.slice(0, 1) : first.slice(0, max)).map(as), rest: begin.filter((t) => t.people < BIG).slice(0, max).map(as), sure };
}
