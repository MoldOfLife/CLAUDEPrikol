import { formatHHMM, parseHHMM } from '@hos/engine';

/** Limits of "already resting", in minutes: a sleeper reset is 10 h, off duty counts up to a 34 h restart. */
export const REST_MAX = { sleeper: 600, off: 34 * 60 } as const;
export type RestKind = keyof typeof REST_MAX;
/** The slider's step. The thumb itself moves freely; the value it stands for keeps this step. */
export const REST_STEP = 15;

export const clampRest = (kind: RestKind, min: number) => (Number.isFinite(min) ? Math.min(REST_MAX[kind], Math.max(0, Math.round(min))) : 0);
export const snapRest = (kind: RestKind, min: number) => clampRest(kind, Math.round(min / REST_STEP) * REST_STEP);
/** "5" or "5:14" (as in the other hour fields); null when it is not hours or is over the limit. */
export function parseRest(kind: RestKind, text: string): number | null {
  const m = parseHHMM(text);
  return m === null || m > REST_MAX[kind] ? null : m;
}
export const fmtRest = (min: number) => formatHHMM(min);
