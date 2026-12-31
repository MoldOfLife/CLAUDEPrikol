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
        .map((x) => ({ ...x, order: cleanText(x.order, 80), drive: cleanText(x.drive, 8), shift: cleanText(x.shift, 8), cycle: cleanText(x.cycle, 8) }))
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
