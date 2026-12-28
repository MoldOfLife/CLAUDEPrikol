/**
 * The site's address database, step 3 of 3: rows.tsv -> apps/web/public/adb/<version>/*.bin and towns.bin, zips.bin (gzip, see apps/web/src/addrDb.ts).
 *   node --max-old-space-size=12000 scripts/address-db/pack.mjs <folder with rows.tsv> <version, like 2612>
 * rows.tsv: number, shown street, first letter of the name, ZIP, state, city, lon, lat, official (1/0)
 */
import { createReadStream, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
registerHooks({ resolve(s, c, next) { try { return next(s, c); } catch (e) { if (s.startsWith('.') && !/\.\w+$/.test(s)) return next(`${s}.ts`, c); throw e; } } });
const { BUCKETS, bucketOf, fileOf, packRows, packTowns, packZips, readRows, readTowns, readZips, STEP, townKey } = await import('../../apps/web/src/addrDb.ts');

const dir = process.argv[2], version = process.argv[3];
if (!/^\d{4}[a-z]?$/.test(version ?? '')) throw new Error('usage: pack.mjs <folder with rows.tsv> <version of the data, like 2612>');
const all = fileURLToPath(new URL('../../apps/web/public/adb/', import.meta.url)), out = join(all, version);
const FULL = { N: 'North', S: 'South', E: 'East', W: 'West', FT: 'Fort', MT: 'Mount' };
const town = (s) => {
  const w = String(s).replace(/[^\w\s'-]/g, ' ').split(/\s+/).filter(Boolean);
  if (w.length > 1 && /^(county|unincorporated)$/i.test(w[w.length - 1])) return ''; // a county is not a town
  if (w.length > 2 && /^(city|town|village|township)$/i.test(w[0]) && /^of$/i.test(w[1])) w.splice(0, 2);
  return w.map((x, i) => (i === 0 && w.length > 1 && FULL[x.toUpperCase()]) || x.toLowerCase().replace(/(^|-)([a-z])/g, (_, a, b) => a + b.toUpperCase()).replace(/^Mc([a-z])/, (_, a) => `Mc${a.toUpperCase()}`)).join(' ');
};

const rows = Array.from({ length: BUCKETS }, () => []), zips = new Map(), names = new Map();
let n = 0;
for await (const l of createInterface({ input: createReadStream(join(dir, 'rows.tsv')) })) {
  const [num, street, first, zip, st, city, lon, lat, off] = l.split('\t');
  if (!/^\d{5}$/.test(zip) || !/^[A-Z]{2}$/.test(st) || !lat) continue;
  let z = zips.get(zip);
  if (!z) zips.set(zip, z = { zip, st: new Map(), la: [], lo: [], cities: new Map() });
  let t = names.get(city); if (t === undefined) names.set(city, t = town(city ?? ''));
  z.st.set(st, (z.st.get(st) ?? 0) + 1); z.la.push(+lat); z.lo.push(+lon); if (t) z.cities.set(t, (z.cities.get(t) ?? 0) + 1);
  rows[bucketOf(num, first)].push([num, street, zip, t, +lat, +lon, off === '1']); n++;
}
const top = (m) => [...m].sort((a, b) => b[1] - a[1]);
const mid = (a) => a.sort((x, y) => x - y)[a.length >> 1];
const table = [...zips.values()].sort((a, b) => (a.zip < b.zip ? -1 : 1)).map((z) => {
  const all = [...z.cities.values()].reduce((a, b) => a + b, 0);
  return { zip: z.zip, state: top(z.st)[0][0], lat: +mid(z.la).toFixed(3), lon: +mid(z.lo).toFixed(3), cities: top(z.cities).filter(([, k], i) => i === 0 || (i < 6 && k > 2 && k > all * 0.01)).map(([c]) => c) };
}).filter((z) => z.cities.length);
readZips(packZips(table));
const at = new Map(table.map((z, i) => [z.zip, i]));

// browsers keep the files for a year: other data is always another folder, never the same names
rmSync(all, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
writeFileSync(new URL('../../apps/web/src/addrDbVersion.ts', import.meta.url), `/** Which address database goes with this page (written by scripts/address-db/pack.mjs). */\nexport const DB_VERSION = '${version}';\n`);
let bytes = 0, max = 0, kept = 0;
const cmp = (a, b) => a[0].length - b[0].length || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : a[1] < b[1] ? -1 : 1);
rows.forEach((list, i) => {
  const packed = list.filter((r) => at.has(r[2])).sort(cmp).map(([num, street, zip, city, lat, lon, off]) => {
    const k = at.get(zip), z = table[k];
    return [num, street, k, Math.max(0, z.cities.indexOf(city)), Math.round((lat - z.lat) * STEP), Math.round((lon - z.lon) * STEP), off];
  });
  const raw = packRows(packed), back = readRows(raw, table); // read back by the site's own code: a file it cannot read must not get out
  if (back.length !== packed.length || back.some((r, k) => r.number !== packed[k][0] || r.street !== packed[k][1] || Math.abs(r.lat - (table[packed[k][2]].lat + packed[k][4] / STEP)) > 1e-9)) throw new Error(`file ${i} does not read back`);
  const b = gzipSync(raw, { level: 9 });
  writeFileSync(join(out, fileOf(i)), b);
  bytes += b.length; max = Math.max(max, b.length); kept += packed.length;
});
const zb = gzipSync(packZips(table), { level: 9 });
writeFileSync(join(out, 'zips.bin'), zb);

// towns: every one with a known population, and small places only when mail or the Census knows them by that name
const known = new Set(table.flatMap((z) => z.cities.map((c) => `${townKey(c)}|${z.state}`)));
for (const l of readFileSync(new URL('../../apps/web/public/places.txt', import.meta.url), 'utf8').split('\n')) { const [name, st] = l.split('\t'); if (st) known.add(`${townKey(name)}|${st}`); }
const towns = readFileSync(join(dir, 'towns.tsv'), 'utf8').split('\n').filter(Boolean).map((l) => l.split('\t')).filter(([name, st, , , pop]) => /^[\w][\w .'’()/-]*$/u.test(name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')) && (+pop > 0 || known.has(`${townKey(name)}|${st}`)))
  .map(([name, state, lat, lon, pop]) => ({ name, state, lat: +lat, lon: +lon, people: +pop }));
const tb = gzipSync(packTowns(towns), { level: 9 });
if (readTowns(packTowns(towns)).length !== towns.length) throw new Error('towns do not read back');
writeFileSync(join(out, 'towns.bin'), tb);
console.log(`${towns.length} towns (${tb.length >> 10} KB)`);
console.log(`${kept} of ${n} addresses, ${table.length} ZIPs (${zb.length >> 10} KB), ${(bytes / 1e6).toFixed(1)} MB in ${BUCKETS} files, ${(bytes / BUCKETS / 1024).toFixed(1)} KB each, largest ${max >> 10} KB, ${(bytes / kept).toFixed(1)} bytes per address`);
