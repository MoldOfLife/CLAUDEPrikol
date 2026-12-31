import type { Mode } from '@hos/engine';
import { cleanText } from './safe';

export interface SavedEta {
  id: string;
  order: string;
  savedAtMs: number;
  etaMs: number;
  resumeAtMs: number | null;
  needsRest: boolean;
  needsRestart: boolean;
  mode: Mode;
  speedMph: number;
  miles: number;
  drive: string;
  shift: string;
  cycle: string;
  totalMin: number;
  drivingMin: number;
  /** two drivers took turns: no long rests were counted */
  team?: boolean;
  /** the towns at both ends of the route, for the mail page */
  way?: [string, string];
}

const KEY = 'hos-eta.saved.v1';

// Storage is isolated here so it can be swapped for Capacitor Preferences / AsyncStorage.
export function loadSaved(): SavedEta[] {
  try {
    const raw = localStorage.getItem(KEY);
    const list = raw ? JSON.parse(raw) : [];
    // only well-formed entries; text fields are plain text of limited length (React shows them as text)
    return Array.isArray(list)
      ? list.slice(0, 500).filter((x) => x && typeof x === 'object' && typeof x.id === 'string' && Number.isFinite(x.etaMs) && Number.isFinite(x.savedAtMs))
        .map(({ way, ...x }) => ({ ...x, ...(Array.isArray(way) && way.length === 2 ? { way: [cleanText(way[0], 60), cleanText(way[1], 60)] } : {}), order: cleanText(x.order, 80), drive: cleanText(x.drive, 8), shift: cleanText(x.shift, 8), cycle: cleanText(x.cycle, 8) }))
      : [];
  } catch {
    return [];
  }
}

export function persistSaved(list: SavedEta[]) {
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* ignore */ }
}

export const newId = () =>
  (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`);

export const sameOrder = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase();

// ---- which saved order the trip on the screen is (survives a reload, like the route itself) ----

const TRIP_KEY = 'trip.order';
export interface TripOrder { order: string; route: string }
/** The addresses of the stops, to see that the route is still that order's. */
export const addressesOf = (stops: { place: { label: string; sub: string } | null }[]) => stops.map((s) => (s.place ? `${s.place.label}|${s.place.sub}` : '')).join('\n');
export const tripOrder = {
  get(): TripOrder | null {
    try {
      const j = JSON.parse(localStorage.getItem(TRIP_KEY) ?? 'null');
      return j && typeof j.order === 'string' && typeof j.route === 'string' ? { order: j.order, route: j.route } : null;
    } catch { return null; }
  },
  set(v: TripOrder | null) {
    try { if (v) localStorage.setItem(TRIP_KEY, JSON.stringify(v)); else localStorage.removeItem(TRIP_KEY); } catch { /* ignore */ }
  },
};

/** The number of an order as people type it: "Load #70000008", "70000008" and "s100008" without the words and signs. */
export const orderKey = (s: string) => s.toUpperCase().replace(/\b(?:LOAD|ORDER|SHIPMENT|TRIP|NUMBER|NO|PRO|PO)\b/g, '').replace(/[^\dA-Z]/g, '');
/** The last ETA saved for one of these numbers. */
export const etaFor = (list: SavedEta[], numbers: string[]) => {
  const keys = new Set(numbers.map(orderKey).filter(Boolean));
  return list.reduce<SavedEta | null>((best, x) => (keys.has(orderKey(x.order)) && (!best || x.savedAtMs > best.savedAtMs) ? x : best), null);
};

/**
 * The load the mail page sent somebody to calculate: its number is offered when the ETA is saved. Only for a route entered
 * after that: what was on the screen before belongs to another load. An hour later nobody remembers which load it was.
 */
let hint: (TripOrder & { at: number }) | null = null;
export const orderHint = {
  set: (order: string, stops: Parameters<typeof addressesOf>[0]) => { hint = { order, route: addressesOf(stops), at: Date.now() }; },
  get: (stops: Parameters<typeof addressesOf>[0]) => (hint && hint.route !== addressesOf(stops) && Date.now() - hint.at < 3_600_000 ? hint.order : ''),
  clear: () => { hint = null; },
};
