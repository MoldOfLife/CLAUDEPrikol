/**
 * Two drivers in one truck: one drives while the other rests in the sleeper, so the truck needs no 10-hour resets
 * and no 34-hour restarts. Only the necessary stops are counted: the pre-trip inspection and a short stop every
 * few hours of driving (the drivers swap at one of those). The drivers' own hours are not looked at.
 *
 * The HOS engine stays as it is: it gets clocks that never run out, and the pre-trip is put in front of its plan.
 */
import { computeEta, NORMAL_STOPS, type EtaResult, type Segment, type TrafficZone, type WorkStop } from '@hos/engine';

export type Crew = 'solo' | 'team';

export const TEAM_DEFAULTS = { pretripMin: 15, everyDriveMin: NORMAL_STOPS.everyDriveMin, stopMin: NORMAL_STOPS.durationMin } as const;

/** Marks the pre-trip inspection among the other stops of the plan. */
export const PRETRIP = 'pretrip';
export const isPretrip = (s: { note?: string }) => s.note === PRETRIP;

export interface TeamInput {
  startMs: number;
  milesRemaining: number;
  speedMph: number;
  /** 0 = the truck is already rolling */
  pretripMin: number;
  everyDriveMin: number;
  stopMin: number;
  work?: WorkStop[];
  traffic?: TrafficZone[];
}

export function computeTeamEta(p: TeamInput): EtaResult {
  const pre = p.milesRemaining > 0 ? Math.max(0, p.pretripMin) : 0;
  const r = computeEta({
    startMs: p.startMs + pre * 60_000, milesRemaining: p.milesRemaining, speedMph: p.speedMph, mode: 'normal',
    clocks: { driveMin: Infinity, shiftMin: Infinity, cycleMin: Infinity },
    stops: { everyDriveMin: p.everyDriveMin, durationMin: p.stopMin },
    work: p.work, traffic: p.traffic,
  });
  if (!pre) return r;
  const first: Segment = {
    type: 'stop', startMs: p.startMs, endMs: p.startMs + pre * 60_000, minutes: pre, miles: 0, milesFromStart: 0, milesToGo: p.milesRemaining, note: PRETRIP,
  };
  return { ...r, totalMin: r.totalMin + pre, stopMin: r.stopMin + pre, segments: [first, ...r.segments] };
}

/** A number typed in a field ("2.5" or "2,5"). Empty: the usual value. null: not a number, or out of range. */
export function numField(text: string, usual: number, min: number, max: number): number | null {
  if (!text.trim()) return usual;
  const n = Number(text.trim().replace(',', '.'));
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}
