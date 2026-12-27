import type { Arrival } from '@hos/engine';
import { apptTimes, type Where } from './apptTime';
import type { RouteStop } from './share';

/**
 * "Do we make it?" for every stop with an appointment, from the HOS calculation's arrival times.
 * No AI, nothing leaves the device. The appointment must have a date and a time; otherwise the stop is skipped
 * (nothing is guessed).
 */
export interface ApptCheck {
  stop: RouteStop;
  final: boolean;
  arriveMs: number;
  /** the window opens / the last on-time moment (end of the window, or the appointment itself) */
  fromMs: number;
  toMs: number;
  /** minutes after the last on-time moment (0 = on time) */
  lateMin: number;
  /** minutes before the last on-time moment (0 when late) */
  spareMin: number;
  /** minutes before the window opens (the truck waits) */
  earlyMin: number;
  /** the stop's time zone (IANA) */
  tz: string;
}

const whereOfStop = (s: RouteStop): Where => ({ text: s.place ? `${s.place.label}, ${s.place.sub}` : s.draft?.text ?? '', lat: s.place?.lat ?? null, lon: s.place?.lon ?? null });
const minutes = (ms: number) => Math.round(ms / 60000);

/**
 * Pairs the placed stops with the engine's arrivals: one arrival per pickup / delivery on the way (stops "on the way"
 * have none), then the final one. With hand-typed miles there are no stops on the way: only the final stop is checked.
 */
export function checkAppointments(placed: RouteStop[], arrivals: Arrival[]): ApptCheck[] {
  const last = placed[placed.length - 1];
  const mid = placed.slice(0, -1).filter((s) => s.kind !== 'via');
  const fin = arrivals.find((a) => a.final);
  const pairs: [RouteStop, Arrival][] = [];
  const onTheWay = arrivals.filter((a) => !a.final);
  if (onTheWay.length === mid.length) mid.forEach((s, i) => pairs.push([s, onTheWay[i]]));
  if (last && fin) pairs.push([last, fin]);
  return pairs.flatMap(([stop, a]) => {
    if (!stop.info?.appt) return [];
    const { fromMs, toMs, tz } = apptTimes(stop.info.appt, whereOfStop(stop));
    if (fromMs === null || toMs === null) return [];
    return [{
      stop, final: a.final, arriveMs: a.arriveMs, fromMs, toMs, tz,
      lateMin: Math.max(0, minutes(a.arriveMs - toMs)),
      spareMin: Math.max(0, minutes(toMs - a.arriveMs)),
      earlyMin: Math.max(0, minutes(fromMs - a.arriveMs)),
    }];
  });
}

/** The worst lateness over all checked stops, or null when no stop has a full appointment. */
export const worstLate = (checks: ApptCheck[]): number | null => (checks.length ? Math.max(...checks.map((c) => c.lateMin)) : null);
