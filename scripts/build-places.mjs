#!/usr/bin/env node
/**
 * Builds apps/web/public/places.txt: US cities and towns for "the truck is near <city>, <ST>" in the broker message.
 * Source: US Census Bureau (public domain)
 *   - 2024 Gazetteer, places: name, internal point, land area
 *   - Vintage 2024 population estimates for incorporated places (sub-est2024.csv)
 *
 *   node scripts/build-places.mjs
 *
 * Kept: incorporated places (city, town, village, borough…) with at least MIN_POP people, and big
 * unincorporated communities (Census "CDP") with at least CDP_MIN_SQMI of land, such as The Woodlands, TX.
 * One line per place: name \t ST \t lat \t lon \t radius in miles \t c (CDP) or empty.
 */
import { writeFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const GAZ = 'https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2024_Gazetteer/2024_Gaz_place_national.zip';
const POP = 'https://www2.census.gov/programs-surveys/popest/datasets/2020-2024/cities/totals/sub-est2024.csv';
const OUT = fileURLToPath(new URL('../apps/web/public/places.txt', import.meta.url));
const MIN_POP = 500;
const CDP_MIN_SQMI = 10;
const STATES = new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' '));

async function get(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return Buffer.from(await r.arrayBuffer());
}

/** The one file inside a zip, read through the central directory (no extra library). */
function unzipOne(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error('not a zip');
  const cd = buf.readUInt32LE(end + 16);
  if (buf.readUInt32LE(cd) !== 0x02014b50) throw new Error('bad zip directory');
  const method = buf.readUInt16LE(cd + 10), size = buf.readUInt32LE(cd + 20), local = buf.readUInt32LE(cd + 42);
  const data = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
  const raw = buf.subarray(data, data + size);
  return method === 8 ? inflateRawSync(raw) : raw;
}

/** Official names that nobody uses in a message. */
const RENAME = { 'Boise City|ID': 'Boise', 'Urban Honolulu|HI': 'Honolulu' };

const clean = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f\t]/g, ' ').replace(/\s+/g, ' ').trim();

/** "Kingman city" -> "Kingman", "Nashville-Davidson metropolitan government (balance)" -> "Nashville". */
export function cityName(full, st = '') {
  let s = clean(full).replace(/\s*\(balance\)$/i, '');
  s = s.replace(/\s+(city and borough|city and county|consolidated government|metropolitan government|metro government|unified government|urban county|city|town|village|borough|municipality|CDP|plantation|corporation|comunidad|zona urbana)$/i, '');
  s = s.replace(/\s+metro township$/i, '');
  const known = /\(([^)]+)\)$/.exec(s); // "San Buenaventura (Ventura)": the name people use is in brackets
  if (known) s = known[1];
  s = s.split('/')[0].split(',')[0].trim(); // "Louisville/Jefferson County", "Lynchburg, Moore County"
  s = s.replace(/^(Village|Town|City) of /i, '');
  s = s.replace(/-(Davidson|Fayette|Deer Lodge County|Clarke County|Richmond County|Jefferson County)$/i, '').replace(/-[A-Z][a-z]+ County$/, '');
  return RENAME[`${s}|${st}`] ?? s;
}

function csvRow(line) {
  const out = []; let cur = ''; let q = false;
  for (const ch of line) {
    if (ch === '"') q = !q;
    else if (ch === ',' && !q) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [gazZip, popCsv] = await Promise.all([get(GAZ), get(POP)]);

  // population of incorporated places (SUMLEV 162), by 7-digit place GEOID
  const pop = new Map();
  const popLines = popCsv.toString('latin1').split(/\r?\n/);
  const ph = csvRow(popLines[0]);
  const col = (n) => { const i = ph.indexOf(n); if (i < 0) throw new Error(`population column ${n} is missing: the file changed`); return i; };
  const [cSum, cSt, cPl, cPop] = [col('SUMLEV'), col('STATE'), col('PLACE'), col('POPESTIMATE2024')];
  for (const line of popLines.slice(1)) {
    const r = csvRow(line);
    if (r[cSum] === '162') pop.set(r[cSt] + r[cPl], Number(r[cPop]) || 0);
  }

  const gaz = unzipOne(gazZip).toString('utf8').split(/\r?\n/);
  const gh = gaz[0].split('\t').map((x) => x.trim());
  const g = (n) => { const i = gh.indexOf(n); if (i < 0) throw new Error(`gazetteer column ${n} is missing: the file changed`); return i; };
  const [gSt, gId, gName, gLsad, gLand, gLat, gLon] = [g('USPS'), g('GEOID'), g('NAME'), g('LSAD'), g('ALAND_SQMI'), g('INTPTLAT'), g('INTPTLONG')];

  const out = [];
  let cdps = 0;
  for (const line of gaz.slice(1)) {
    const r = line.split('\t').map((x) => x.trim());
    if (r.length < gh.length) continue;
    const st = r[gSt], lat = Number(r[gLat]), lon = Number(r[gLon]), land = Number(r[gLand]);
    if (!STATES.has(st) || !Number.isFinite(lat) || !Number.isFinite(lon) || !(land >= 0)) continue;
    if (lat < 17 || lat > 72 || lon < -180 || lon > -64) continue;
    const cdp = r[gLsad] === '57';
    if (cdp ? land < CDP_MIN_SQMI : (pop.get(r[gId]) ?? 0) < MIN_POP) continue;
    const name = cityName(r[gName], st);
    if (!name || name.length > 60) continue;
    if (cdp) cdps += 1;
    const radius = Math.sqrt(land / Math.PI);
    out.push([name, st, lat.toFixed(3), lon.toFixed(3), radius.toFixed(1), cdp ? 'c' : ''].join('\t'));
  }
  if (out.length < 5000) throw new Error(`only ${out.length} places: the data looks wrong`);
  out.sort();
  writeFileSync(OUT, `# US Census Bureau 2024 Gazetteer + Vintage 2024 estimates (public domain). name\tST\tlat\tlon\tradius_mi\tCDP\n${out.join('\n')}\n`);
  console.log(`places.txt: ${out.length} places (${cdps} CDPs)`);
}
