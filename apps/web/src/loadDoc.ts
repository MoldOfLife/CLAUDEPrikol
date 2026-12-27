import { useSyncExternalStore } from 'react';
import type { AiPart } from './import/ai';

/**
 * The rate confirmation of the current trip, for questions about the load after the ETA is calculated.
 * Kept in memory only (never saved; gone on reload, Next Load or when the order is deleted) and sent to Gemini
 * only when a question is asked.
 */
export interface LoadDoc { parts: AiPart[]; name: string }

let cur: LoadDoc | null = null;
const subs = new Set<() => void>();
export const loadDoc = {
  get: () => cur,
  set: (d: LoadDoc | null) => { cur = d; subs.forEach((f) => f()); },
};
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const useLoadDoc = () => useSyncExternalStore(subscribe, loadDoc.get, loadDoc.get);
