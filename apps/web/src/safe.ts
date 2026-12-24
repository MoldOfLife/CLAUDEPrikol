/**
 * Safe HTML for the few places that build markup as a string (map markers and tooltips).
 * Every value put into an `html` template is escaped, unless it is itself SafeHtml.
 * Text from outside (geocoders, OpenStreetMap, share links, storage) can therefore never become markup.
 */
export class SafeHtml {
  constructor(readonly value: string) {}
  toString() { return this.value; }
}

const ENT: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };
export const esc = (v: unknown): string => String(v ?? '').replace(/[&<>"'`]/g, (c) => ENT[c]);

export function html(strings: TemplateStringsArray, ...vals: unknown[]): SafeHtml {
  let out = strings[0];
  vals.forEach((v, i) => {
    const part = Array.isArray(v) ? v.map((x) => (x instanceof SafeHtml ? x.value : esc(x))).join('') : v instanceof SafeHtml ? v.value : esc(v);
    out += part + strings[i + 1];
  });
  return new SafeHtml(out);
}

/** Only for fixed markup written in this code base (icons), never for data. */
export const trusted = (s: string) => new SafeHtml(s);

/** Plain text from outside: no control characters, limited length. */
export function cleanText(v: unknown, max: number): string {
  return String(v ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

export const finiteIn = (v: unknown, lo: number, hi: number): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null;

/** A number forced into [lo, hi]; not a number at all -> fallback. */
export const clampNum = (v: unknown, lo: number, hi: number, fallback = lo): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;

export interface CleanPlace { label: string; sub: string; lat: number; lon: number; coords?: boolean; exact?: boolean }

/** A place read from a share link or local storage: anything malformed is dropped. */
export function cleanPlace(a: unknown): CleanPlace | null {
  if (!a || typeof a !== 'object') return null;
  const o = a as Record<string, unknown>;
  const lat = finiteIn(o.lat, -90, 90);
  const lon = finiteIn(o.lon, -180, 180);
  if (lat === null || lon === null) return null;
  const p: CleanPlace = { label: cleanText(o.label, 160) || `${lat.toFixed(4)}, ${lon.toFixed(4)}`, sub: cleanText(o.sub, 200), lat, lon };
  if (o.coords === true) p.coords = true;
  if (o.exact === true) p.exact = true;
  return p;
}
