/**
 * Official address points (National Address Database, county GIS) through our own /api/points.
 * The server gets the house number and an area; street, city and ZIP are checked here, by the same strict rules
 * as every other answer.
 */
import { compareAddress, parseUsAddress, type ParsedAddress } from './addressMatch';
import { meters, type P } from './precise';
import { memGet, memPut, shared } from './routeCache';
import { cleanText } from './safe';

export interface OfficialPoint { number: string; street: string; city: string; state: string; zip: string; lat: number; lon: number; /** the point marks the way onto the property, not the building */ entry?: boolean }

const TTL = 24 * 3_600_000;
const num = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;

function clean(x: any): OfficialPoint | null {
  if (!x || !num(x.lat, 17, 72) || !num(x.lon, -180, -64)) return null;
  const number = cleanText(x.number, 12), street = cleanText(x.street, 80);
  if (!number || !street) return null;
  return { number, street, city: cleanText(x.city, 60), state: cleanText(x.state, 2), zip: cleanText(x.zip, 10), lat: x.lat, lon: x.lon, ...(x.entry === true ? { entry: true } : {}) };
}

/** Every official point with this house number within `m` meters each way. Empty when there is no server or no answer. */
export async function officialPoints(at: { lat: number; lon: number }, number: string, m: number, st?: string, signal?: AbortSignal): Promise<OfficialPoint[]> {
  const body = { n: number, lat: +at.lat.toFixed(5), lon: +at.lon.toFixed(5), m: Math.round(m), ...(st ? { st } : {}) };
  const key = `o|${JSON.stringify(body)}`;
  const hit = memGet<OfficialPoint[]>(key);
  if (hit) return hit;
  return shared(key, async (sig) => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 9500);
    sig.addEventListener('abort', () => ac.abort(), { once: true });
    try {
      const r = await fetch('/api/points', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ac.signal });
      if (!r.ok) return [];
      const j = await r.json() as { points?: unknown[] };
      const list = (Array.isArray(j?.points) ? j.points : []).slice(0, 60).map(clean).filter((x): x is OfficialPoint => !!x);
      memPut(key, list, TTL);
      return list;
    } catch (e) {
      if (sig.aborted) throw e;
      return [];
    } finally { clearTimeout(timer); }
  }, signal).catch(() => []);
}

/**
 * The one point of this address near a place that is already known to be right: number and street must match.
 * A property often has many points (one per suite or dock): the one in their middle, or the nearest group when
 * the same number exists twice around here.
 */
export function pickOfficial(list: OfficialPoint[], want: ParsedAddress, near: { lat: number; lon: number }): { lat: number; lon: number; entry?: { lat: number; lon: number } } | null {
  const own = list.filter((x) => compareAddress({ number: want.number, street: want.street }, { number: x.number, street: x.street }).length === 0);
  const pts = own.filter((x) => !x.entry), gates = own.filter((x) => x.entry);
  const nearest = <T extends { lat: number; lon: number }>(a: T[], to: { lat: number; lon: number }) => a.reduce<T | null>((b, x) => (!b || meters(x, to) < meters(b, to) ? x : b), null);
  const first = nearest(pts, near);
  if (!first) { const g = nearest(gates, near); return g ? { lat: g.lat, lon: g.lon, entry: { lat: g.lat, lon: g.lon } } : null; }
  const group = pts.filter((x) => meters(x, first) < 250);
  const mid = { lat: group.reduce((a, x) => a + x.lat, 0) / group.length, lon: group.reduce((a, x) => a + x.lon, 0) / group.length };
  const best = nearest(group, mid)!;
  const gate = nearest(gates.filter((x) => meters(x, best) < 600), best);
  return { lat: best.lat, lon: best.lon, ...(gate ? { entry: { lat: gate.lat, lon: gate.lon } } : {}) };
}

/** Official points as answers for the suggestion list. */
export function officialPlaces(list: OfficialPoint[]): P[] {
  return list.map((x) => {
    const line = `${x.number} ${tidyWords(x.street)}`;
    const p = parseUsAddress(line);
    return {
      label: line, sub: [tidyWords(x.city), [x.state, x.zip].filter(Boolean).join(' ')].filter(Boolean).join(', '),
      lat: x.lat, lon: x.lon, exact: false, precision: 'point' as const, src: ['official'],
      number: p.number ?? x.number, street: p.street ?? x.street,
      cand: { number: x.number, street: x.street, city: x.city || undefined, state: x.state || undefined, zip: x.zip || undefined },
    };
  });
}

/** "NORTH LAS VEGAS" / "West Mohave Street" -> as people write it */
function tidyWords(s: string): string {
  return s.split(/\s+/).filter(Boolean).map((w) => (/^(N|S|E|W|NE|NW|SE|SW|US|SR|FM|CR)$/i.test(w) ? w.toUpperCase() : /^\d/.test(w) ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase())).join(' ');
}
