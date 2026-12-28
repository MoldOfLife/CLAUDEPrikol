/**
 * Property-level address resolution.
 *
 *  1. parse the request (number, street, city, state, ZIP)
 *  2. every geocoder answer is checked against it: a different house number, street, ZIP, city
 *     or state is reported, never silently accepted
 *  3. each answer carries how precise its point really is (building outline, address point,
 *     house-number range on the street, street only, area)
 *  4. answers for the same address from different sources are merged, the most precise point wins
 *  5. after a pick, the official address point (src/official.ts) and the real building with that number are looked up,
 *     and the place where a truck turns in from the address's own street is found on the road network (src/entry.ts)
 *
 * Nothing is invented: when a step finds no data, the place keeps the lower precision and says so.
 */
import { compareAddress, parseUsAddress, sameStreet, streetKey, type Candidate, type Mismatch, type ParsedAddress } from './addressMatch';

/** How exactly the point marks the property, best first. `near`: from a business listing, usually within 100 m. */
export type Precision = 'building' | 'point' | 'range' | 'near' | 'street' | 'area';

export interface PreciseFields {
  precision?: Precision;
  /** what in the answer contradicts the request */
  issues?: Mismatch[];
  /** number + street of the address, for checks and for arriving on the right road */
  street?: string;
  number?: string;
  /** where the truck reaches the address's street on the road network */
  access?: { lat: number; lon: number; road: string };
  /** a spot on the address's own street by its number (Census range): the way back to that street from a big property */
  onStreet?: { lat: number; lon: number };
  /** building outline, [lon, lat] ring */
  footprint?: [number, number][];
  /** answer parts used for the check (not stored) */
  cand?: Candidate;
  /** the address is still being typed and this is one it may become: no contradiction, not confirmed either (not stored) */
  begun?: boolean;
  /** which services gave this answer (not stored) */
  src?: string[];
}

export interface P extends PreciseFields { label: string; sub: string; lat: number; lon: number; exact?: boolean; coords?: boolean }

export const PRECISION_RANK: Record<Precision, number> = { building: 5, point: 4, range: 3, near: 2.5, street: 1, area: 0 };
/** Census address ranges are current official data; OSM's own ranges are older copies of them. The same for points of the address offices. */
const rank = (p: P) => PRECISION_RANK[p.precision ?? 'area']
  + (p.precision === 'range' && p.src?.includes('census') ? 0.5 : 0) + (p.precision === 'point' && p.src?.includes('official') ? 0.5 : 0);

const M_PER_DEG = 111_320;
export function meters(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const x = (b.lon - a.lon) * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180);
  return Math.hypot(x, b.lat - a.lat) * M_PER_DEG;
}

/** Check every answer against the request and mark the verified ones as exact. */
export function rate<T extends P>(want: ParsedAddress, list: T[]): T[] {
  return list.map((p) => {
    if (!want.number) return p;
    const issues = p.cand ? compareAddress(want, p.cand) : ['number' as Mismatch];
    const located = p.precision === 'building' || p.precision === 'point' || p.precision === 'range' || p.precision === 'near';
    return { ...p, issues, exact: issues.length === 0 && located };
  });
}

/** Same address from several services: one entry, with the most precise point. */
export function mergeSame<T extends P>(list: T[]): T[] {
  const out: T[] = [];
  const key = (p: P) => (p.number && p.street ? `${p.number}|${streetKey(p.street)}` : '');
  // county points often come without a ZIP: that is no contradiction
  const zipOk = (a: P, b: P) => !a.cand?.zip || !b.cand?.zip || a.cand.zip.slice(0, 5) === b.cand.zip.slice(0, 5);
  for (const p of list) {
    const k = key(p);
    const i = out.findIndex((o) => {
      if (k && key(o) === k && zipOk(o, p) && sameStreet(o.street!, p.street!)) return meters(o, p) < 1500; // same number, street and ZIP: one property (a campus can be big)
      return meters(o, p) < (k || key(o) ? 25 : 150);
    });
    if (i < 0) { out.push(p); continue; }
    const o = out[i];
    const best = rank(p) > rank(o) ? p : o;
    const words = o.src?.includes('census') ? o : p.src?.includes('census') ? p : o; // USPS-style text
    // one of them is the address asked for, word for word, and both mark the same property: so is the better point,
    // even if its own text is written a little differently
    const sure = !!best.exact || (!!(o.exact || p.exact) && !!o.number && o.number === p.number && meters(o, p) < 400 && PRECISION_RANK[best.precision ?? 'area'] >= PRECISION_RANK.range);
    const issues = best.issues && o.issues && p.issues ? (o.issues.length <= p.issues.length ? o.issues : p.issues) : best.issues;
    const range = [o, p].find((x) => x.precision === 'range' && x.src?.includes('census')) ?? [o, p].find((x) => x.precision === 'range');
    const onStreet = o.onStreet ?? p.onStreet ?? (range && range !== best ? { lat: range.lat, lon: range.lon } : undefined);
    out[i] = {
      ...best,
      ...(onStreet ? { onStreet } : {}),
      label: words.label, sub: words.sub,
      issues: sure ? [] : issues,
      exact: sure,
      src: [...new Set([...(o.src ?? []), ...(p.src ?? [])])],
    };
  }
  return out;
}

/**
 * Order: verified addresses (most precise first, then the ones more services agree on),
 * then answers that contradict the request (fewest contradictions first), then everything else.
 */
export function order<T extends P>(list: T[]): T[] {
  const group = (p: P) => (p.exact ? 0 : p.issues?.length ? 1 : 2);
  return list
    .map((p, i) => ({ p, i }))
    .sort((a, b) => group(a.p) - group(b.p)
      || (group(a.p) === 0 ? rank(b.p) - rank(a.p) || (b.p.src?.length ?? 0) - (a.p.src?.length ?? 0) : 0)
      || (group(a.p) === 1 ? (a.p.issues!.length - b.p.issues!.length) : 0)
      || a.i - b.i)
    .map((x) => x.p);
}

/** Several verified places in different ZIPs / towns (same address in another town): the user must choose. */
export function ambiguous(list: P[]): boolean {
  const ex = list.filter((p) => p.exact);
  const zip = (p: P) => p.cand?.zip?.slice(0, 5);
  const other = (a: P, b: P) => (zip(a) && zip(b) ? zip(a) !== zip(b) : (a.cand?.city ?? '').toLowerCase() !== (b.cand?.city ?? '').toLowerCase() && meters(a, b) > 1500);
  return ex.length > 1 && ex.some((p) => other(p, ex[0]) || meters(p, ex[0]) > 5000);
}

export const parseRequest = parseUsAddress;
