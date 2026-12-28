#!/usr/bin/env node
/**
 * Writes apps/web/public/address-credits.txt: who publishes the address points behind api/points.mjs and on what terms.
 * Many counties ask to be named; the map's credits link to this list. The terms are the ones noted in OpenAddresses.
 * Stops with an error when a service in the list does not allow use by a company: take it out of the list then
 * (NOT_FOR_US in build-address-sources.mjs).
 *
 *   node scripts/build-address-credits.mjs
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SOURCES } from '../api/_lib/address-sources.mjs';

const RAW = 'https://raw.githubusercontent.com/openaddresses/openaddresses/master/sources/us/';
const CLOSED = /not (?:for|to be used for) (?:any )?commercial|non-?commercial|no commercial|personal use only|not for resale/i;
const plain = (s) => String(s ?? '').normalize('NFKD').replace(/[^\x20-\x7e]/g, ' ').replace(/\s+/g, ' ').trim();
const title = (id) => {
  const [st, name] = id.split('/');
  return `${name.replace(/_/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase()).replace(/ Of /g, ' of ')}, ${st.toUpperCase()}`;
};

const ids = [...new Set(SOURCES.map((r) => r[7].replace(/\.\d+$/, '')))].sort();
const lines = new Map();
const closed = [], unread = [];
const queue = [...ids];
await Promise.all(Array.from({ length: 16 }, async () => {
  while (queue.length) {
    const id = queue.pop();
    try {
      const r = await fetch(`${RAW}${id}.json`, { signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new Error(String(r.status));
      const notes = ((await r.json()).layers?.addresses ?? []).map((l) => l.license).filter(Boolean).map((l) => (typeof l === 'string' ? { text: l } : l));
      if (notes.some((l) => CLOSED.test(l.text ?? ''))) closed.push(id);
      const l = notes.find((x) => x['attribution name']) ?? notes[0] ?? {};
      const text = plain(l.text);
      const url = /^https:\/\/\S+$/.test(l.url ?? '') ? l.url : '';
      lines.set(id, [title(id), plain(l['attribution name']), text.length > 160 ? `${text.slice(0, 157)}...` : text, url].filter(Boolean).join(' | '));
    } catch { unread.push(id); }
  }
}));
if (closed.length || unread.length) {
  if (closed.length) console.error('not for use by a company:', closed.join(' '));
  if (unread.length) console.error('terms could not be read:', unread.join(' '));
  process.exit(1);
}
writeFileSync(fileURLToPath(new URL('../apps/web/public/address-credits.txt', import.meta.url)), `HOS ETA: where the address points come from

National Address Database, US Department of Transportation (public domain): https://www.transportation.gov/gis/national-address-database
Buildings, streets and house numbers: (c) OpenStreetMap contributors, ODbL: https://www.openstreetmap.org/copyright
Address ranges: US Census Bureau (public domain)
List of county and city services: OpenAddresses, https://openaddresses.io

County and city address services (place | publisher to be named | terms | link to the terms).
The points are shown as they are given, without any warranty of the publishers.

${ids.map((id) => lines.get(id)).join('\n')}
`);
console.log(`${ids.length} services credited`);
