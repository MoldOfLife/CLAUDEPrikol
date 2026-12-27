import { describe, expect, it } from 'vitest';
import type { Arrival } from '@hos/engine';
import { checkAppointments, worstLate } from '../src/apptCheck';
import type { RouteStop } from '../src/share';
import type { Appt } from '../src/apptTime';
import { verdictOf } from '../src/ResultView';

const appt = (d: number, from: [number, number], to: [number, number] | null): Appt =>
  ({ date: { y: 2026, mo: 12, d }, from: { h: from[0], mi: from[1] }, to: to ? { h: to[0], mi: to[1] } : null, fcfs: false, text: '' });
const stop = (id: string, kind: RouteStop['kind'], label: string, sub: string, lat: number, lon: number, a?: Appt): RouteStop =>
  ({ id, kind, dwellMin: 60, place: { label, sub, lat, lon }, info: a ? { appt: a } : undefined });
const arr = (arriveMs: number, final = false): Arrival => ({ atMile: 0, arriveMs, departMs: final ? null : arriveMs + 3600_000, kind: 'delivery', final });
const utc = (d: number, h: number, mi = 0) => Date.UTC(2026, 11, d, h, mi);

// Dallas (CST, UTC-6): window Dec 28 08:00–12:00 = 14:00–18:00 UTC. Atlanta (EST, UTC-5): Dec 29 09:00 = 14:00 UTC.
const placed = [
  stop('pu', 'pickup', 'Dallas', 'Texas', 32.78, -96.8, appt(28, [8, 0], [12, 0])),
  stop('via', 'via', 'Shreveport', 'Louisiana', 32.5, -93.75),
  stop('del', 'delivery', 'Atlanta', 'Georgia', 33.75, -84.39, appt(29, [9, 0], null)),
];

describe('do we make every appointment', () => {
  it('checks each stop with an appointment, not only the last', () => {
    const c = checkAppointments(placed, [arr(utc(28, 15)), arr(utc(29, 16, 10), true)]);
    expect(c.map((x) => [x.stop.id, x.lateMin, x.spareMin])).toEqual([['pu', 0, 180], ['del', 130, 0]]);
    expect(worstLate(c)).toBe(130);
  });

  it('a late pickup makes the whole answer "late", even when the delivery is fine', () => {
    const c = checkAppointments(placed, [arr(utc(28, 19)), arr(utc(29, 12), true)]);
    expect(c.map((x) => x.lateMin)).toEqual([60, 0]);
    const r = { etaMs: utc(29, 12), segments: [] } as unknown as Parameters<typeof verdictOf>[0];
    expect(verdictOf(r, false, null, c)).toMatchObject({ lateMin: 60, bad: true });
  });

  it('early before the window opens: on time, and says how long it waits', () => {
    const [pu] = checkAppointments(placed, [arr(utc(28, 9)), arr(utc(29, 12), true)]);
    expect(pu).toMatchObject({ lateMin: 0, earlyMin: 300, spareMin: 540 });
  });

  it('no date or no time in the document: the stop is not checked (nothing is guessed)', () => {
    const noDate = [{ ...placed[0], info: { appt: { ...appt(28, [8, 0], null), date: null } } }, placed[2]];
    const c = checkAppointments(noDate, [arr(utc(28, 9)), arr(utc(29, 12), true)]);
    expect(c.map((x) => x.stop.id)).toEqual(['del']);
  });

  it('miles typed by hand (no arrivals on the way): only the final stop', () => {
    const c = checkAppointments(placed, [arr(utc(29, 13), true)]);
    expect(c.map((x) => [x.stop.id, x.spareMin])).toEqual([['del', 60]]);
  });
});
