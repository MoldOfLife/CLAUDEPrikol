/**
 * Street names as the site itself reads them (apps/web/src/addressMatch.ts), for the address database.
 * stdin: one raw street per line, perhaps with a suite ("W BUCKEYE RD STE 200"); stdout: raw, shown name, direction, key, first letter.
 */
import { registerHooks } from 'node:module';
import { createInterface } from 'node:readline';
registerHooks({ resolve(s, c, next) { try { return next(s, c); } catch (e) { if (s.startsWith('.') && !/\.\w+$/.test(s)) return next(`${s}.ts`, c); throw e; } } });
const { parseStreet, parseUsAddress, sameStreet } = await import('../../apps/web/src/addressMatch.ts');

const DIR = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W', NORTHEAST: 'NE', NORTHWEST: 'NW', SOUTHEAST: 'SE', SOUTHWEST: 'SW', N: 'N', S: 'S', E: 'E', W: 'W', NE: 'NE', NW: 'NW', SE: 'SE', SW: 'SW' };
const TYPE = { STREET: 'St', AVENUE: 'Ave', AV: 'Ave', BOULEVARD: 'Blvd', BL: 'Blvd', WY: 'Way', PKY: 'Pkwy', ROAD: 'Rd', DRIVE: 'Dr', LANE: 'Ln', COURT: 'Ct', PLACE: 'Pl', PARKWAY: 'Pkwy', HIGHWAY: 'Hwy', FREEWAY: 'Fwy', EXPRESSWAY: 'Expy', CIRCLE: 'Cir', TERRACE: 'Ter', TRAIL: 'Trl', SQUARE: 'Sq', PLAZA: 'Plz', TURNPIKE: 'Tpke', ALLEY: 'Aly', COVE: 'Cv', CROSSING: 'Xing', EXTENSION: 'Ext', BYPASS: 'Byp' };
const UP = /^(US|SR|FM|CR|RR|SH|I|N|S|E|W|NE|NW|SE|SW)$/;
function shown(s) {
  const w = s.replace(/[.,#|]/g, ' ').replace(/[^\w\s'&/-]/g, ' ').split(/\s+/).filter(Boolean);
  return w.map((x, i) => {
    const u = x.toUpperCase();
    if ((i === 0 || i === w.length - 1) && w.length > 1 && DIR[u]) return DIR[u];
    if (i > 0 && i >= w.length - 2 && TYPE[u]) return TYPE[u];
    if ((UP.test(u) && w.length > 1) || /^[A-Z]{2}-\d/.test(u)) return u;
    if (/^\d/.test(x)) return x.toLowerCase();
    return x.toLowerCase().replace(/(^|[-'/])([a-z])/g, (_, a, b) => a + (a === "'" ? b : b.toUpperCase())).replace(/^(Mc)([a-z])/, (_, a, b) => a + b.toUpperCase());
  }).join(' ');
}

let out = [];
for await (const raw of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (/^\d+\/\d|_/.test(raw)) continue; // "1/2 Main St" (a flat), "Main St_x000d_" (a broken export)
  const st = parseUsAddress(`1 ${raw.replace(/,.*$/, '')}, Town`).street;
  if (!st || st.length > 48) continue;
  const p = parseStreet(st), key = p.core.replace(/ /g, ''), show = shown(st);
  // a name the site would not take for the same street is no use
  if (!key || !/^[a-z0-9]/.test(p.core) || !/[a-z]/i.test(show) || !sameStreet(st, show) || parseStreet(show).core[0] !== p.core[0]) continue;
  out.push(`${raw}\t${show}\t${p.dir ?? ''}\t${key}\t${p.core[0]}`);
  if (out.length > 20000) { if (!process.stdout.write(`${out.join('\n')}\n`)) await new Promise((r) => process.stdout.once('drain', r)); out = []; }
}
if (out.length) process.stdout.write(`${out.join('\n')}\n`);
