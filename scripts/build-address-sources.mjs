#!/usr/bin/env node
/**
 * Builds api/_lib/address-sources.mjs: official county and city address services (ArcGIS REST) for the states
 * that the federal National Address Database does not cover, or covers only partly.
 *
 * Sources (nothing here needs a key):
 *   - OpenAddresses, sources/us (which public service holds a county's addresses, and in which fields)
 *   - US Census county shapes from the npm package us-atlas (only to know which county to ask)
 *   - apps/web/public/places.txt for the area of city services
 *   - scripts/address-sources.checked.json: what really answered when the list was last checked
 *
 *   git clone --depth 1 https://github.com/openaddresses/openaddresses /tmp/oa
 *   npm i --prefix /tmp/atlas us-atlas topojson-client
 *   node scripts/build-address-sources.mjs /tmp/oa /tmp/atlas
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [OA, ATLAS] = process.argv.slice(2);
if (!OA || !ATLAS) { console.error('usage: build-address-sources.mjs <openaddresses folder> <folder with us-atlas>'); process.exit(1); }
const root = fileURLToPath(new URL('..', import.meta.url));
const need = createRequire(join(ATLAS, 'x.js'));
const { feature } = need('topojson-client');
const topo = JSON.parse(readFileSync(join(ATLAS, 'node_modules/us-atlas/counties-10m.json'), 'utf8'));
const checked = JSON.parse(readFileSync(join(root, 'scripts/address-sources.checked.json'), 'utf8'));

/** Not in the National Address Database, or only some of their counties are. */
const STATES = ['ca', 'fl', 'ga', 'hi', 'la', 'mi', 'ms', 'nh', 'nv', 'pa', 'sc', 'sd', 'wy'];
/** Their terms do not allow use by a company ("Not for commercial use or resale"): scripts/build-address-credits.mjs checks the rest. */
const NOT_FOR_US = new Set(['pa/bucks']);
/** Services that moved since OpenAddresses last looked. */
const OVERRIDE = {
  'nv/clark': { url: 'https://maps.clarkcountynv.gov/arcgis/rest/services/GISMO/Address/MapServer/2', kind: 'i', num: 'strno', street: ['strdir', 'strname', 'strtype'], city: 'City', zip: '' },
};

const boxes = {};
for (const f of feature(topo, topo.objects.counties).features) {
  const b = [180, 90, -180, -90];
  const walk = (c) => { if (typeof c[0] === 'number') { b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]); b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]); } else c.forEach(walk); };
  if (f.geometry) walk(f.geometry.coordinates);
  boxes[f.id] = b;
}
const FIPS = { ca: '06', fl: '12', ga: '13', hi: '15', la: '22', mi: '26', ms: '28', nh: '33', nv: '32', pa: '42', sc: '45', sd: '46', wy: '56' };
const stateBox = (st) => Object.entries(boxes).filter(([id]) => id.startsWith(FIPS[st])).reduce((a, [, b]) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])], [180, 90, -180, -90]);

const key = (s) => s.toLowerCase().replace(/[^a-z]/g, '');
const towns = new Map(readFileSync(join(root, 'apps/web/public/places.txt'), 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).map((l) => {
  const [name, st, lat, lon, r] = l.split('\t');
  return [`${st.toLowerCase()}|${key(name)}`, { lat: +lat, lon: +lon, r: +r }];
}));
function areaOf(st, file, cov) {
  const geo = String(cov?.['US Census']?.geoid ?? '');
  if (/^\d{5}$/.test(geo) && boxes[geo]) return boxes[geo];
  if (/^statewide|^semcog/.test(file)) return stateBox(st);
  const t = towns.get(`${st}|${key(file.replace(/^city_of_/, '').replace(/\d+$/, ''))}`);
  if (!t) return null;
  const dy = (t.r * 1.8 + 3) / 69, dx = dy / Math.cos((t.lat * Math.PI) / 180);
  return [t.lon - dx, t.lat - dy, t.lon + dx, t.lat + dy];
}

const F = (x) => (typeof x === 'string' && /^[A-Za-z_][\w.]*$/.test(x) ? x : null);
/** The house number is the part that is not a prefix, a suffix or a fraction ("AddNum_Pre", "Add_Number", "AddNum_Suf"). */
const numberField = (list) => { const p = list.filter(F); return p.find((x) => !/pre|suf|frac|half|ext/i.test(x)) ?? p[0] ?? null; };
function fields(c) {
  const N = c?.number, S = c?.street;
  let full = false, num = null;
  if (F(N)) num = N; else if (Array.isArray(N)) num = numberField(N);
  else if (N && F(N.field) && ['prefixed_number', 'regexp'].includes(N.function)) { num = N.field; full = true; }
  if (!num) return null;
  let street = [];
  if (F(S)) street = [S]; else if (Array.isArray(S)) street = S.filter(F);
  else if (S && F(S.field) && ['postfixed_street', 'regexp'].includes(S.function)) street = full && S.field === num ? [] : [S.field];
  else if (S && Array.isArray(S.fields) && ['join', 'format'].includes(S.function)) street = S.fields.filter(F);
  else return null;
  if (!full && !street.length) return null;
  return { full, num, street, city: F(c.city) ?? '', zip: F(c.postcode) ?? '' };
}

const set = (s) => new Set(s.split(' '));
const kinds = { i: set(checked.i), s: set(checked.s), a: set(checked.a) }, dead = set(checked.dead);
const rows = [];
const seen = new Set();
for (const st of STATES) {
  for (const f of readdirSync(join(OA, 'sources/us', st)).filter((x) => x.endsWith('.json')).sort()) {
    const file = f.slice(0, -5);
    if (NOT_FOR_US.has(`${st}/${file}`)) continue;
    let j;
    try { j = JSON.parse(readFileSync(join(OA, 'sources/us', st, f), 'utf8')); } catch { continue; }
    (j.layers?.addresses ?? []).forEach((l, i) => {
      const id = `${st}/${file}${i ? `.${i}` : ''}`;
      const o = OVERRIDE[id];
      if (!o && (l.protocol !== 'ESRI' || l.skip || dead.has(id))) return;
      const m = o ?? fields(l.conform);
      const box = areaOf(st, file, j.coverage);
      if (!m || !box) return;
      const url = String(o?.url ?? l.data).trim().replace(/^http:/, 'https:').replace(/\/+$/, '');
      if (!/^https:\/\/[a-z0-9.-]+\/[\w./() -]+\/(Map|Feature)Server\/\d+$/i.test(url) || seen.has(url)) return;
      seen.add(url);
      const kind = o?.kind ?? ['i', 's', 'a'].find((k) => kinds[k].has(id)) ?? (m.full ? 'a' : '?');
      const pad = [-0.02, -0.02, 0.02, 0.02];
      rows.push([box.map((v, k) => +(v + pad[k]).toFixed(2)), url, kind, m.num, m.street, m.city, m.zip, id]);
    });
  }
}
const out = join(root, 'api/_lib/address-sources.mjs');
writeFileSync(out, `/**
 * Built by scripts/build-address-sources.mjs from OpenAddresses (openaddresses.io): do not edit by hand.
 * Official county / city address services. Each row: [west, south, east, north], layer, how the house number is stored
 * (i number, s text, a start of the full address, ? found out at run time), its field, street fields, city field, ZIP field, id.
 * Only address fields are ever asked for: never owners, values or anything else those layers may hold.
 * @type {[number[], string, string, string, string[], string, string, string][]}
 */
export const SOURCES = [
${rows.map((r) => `  ${JSON.stringify(r)},`).join('\n')}
];
`);
const n = (k) => rows.filter((r) => r[2] === k).length;
console.log(`${rows.length} services (${n('i') + n('s') + n('a')} with a known number field, ${n('?')} to try), ${existsSync(out) ? readFileSync(out).length >> 10 : 0} KB`);
