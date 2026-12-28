import { describe, expect, it } from 'vitest';
import { computeEta } from '@hos/engine';
import { computeTeamEta, isPretrip, numField } from '../src/team';
import { checkAppointments } from '../src/apptCheck';
import { restPicks, timeAtMile } from '../src/alongRoute';
import { planLines } from '../src/tripFacts';
import type { RouteStop } from '../src/share';

const T0 = Date.UTC(2026, 11, 28, 12, 0);
const base = { startMs: T0, speedMph: 50, pretripMin: 15, everyDriveMin: 180, stopMin: 15 };

describe('team drivers: only the necessary stops', () => {
  it('1000 miles at 50 mph: 20 h of driving, the pre-trip and six stops of 15 min, counted by hand', () => {
    const r = computeTeamEta({ ...base, milesRemaining: 1000 });
    expect(r.drivingMin).toBeCloseTo(1200, 6);
    expect(r.stopMin).toBeCloseTo(15 + 6 * 15, 6);
    expect(r.totalMin).toBeCloseTo(1305, 6);
    expect(r.etaMs).toBeCloseTo(T0 + 1305 * 60_000, 0);
    expect(r.segments.filter((s) => s.type === 'stop').map((s) => Math.round(s.milesFromStart))).toEqual([0, 150, 300, 450, 600, 750, 900]);
  });
  it('coast to coast there is no 10 h reset and no 34 h restart; one driver needs both kinds of rest', () => {
    const r = computeTeamEta({ ...base, milesRemaining: 6000 });
    expect(r.restMin).toBe(0);
    expect(r.needsRest).toBe(false);
    expect(r.segments.every((s) => s.type === 'drive' || s.type === 'stop')).toBe(true);
    const solo = computeEta({ startMs: T0, milesRemaining: 6000, speedMph: 50, mode: 'normal', clocks: { driveMin: 660, shiftMin: 840, cycleMin: 4200 } });
    expect(solo.needsReset && solo.needsRestart).toBe(true);
    expect(r.etaMs).toBeLessThan(solo.etaMs);
  });
  it('the pre-trip comes first, moves everything after it and is left out when the truck is rolling', () => {
    const r = computeTeamEta({ ...base, milesRemaining: 300 }), rolling = computeTeamEta({ ...base, milesRemaining: 300, pretripMin: 0 });
    expect(isPretrip(r.segments[0])).toBe(true);
    expect(r.segments.filter(isPretrip)).toHaveLength(1);
    expect(rolling.segments.some(isPretrip)).toBe(false);
    expect(r.etaMs - rolling.etaMs).toBe(15 * 60_000);
    expect(r.segments[1].startMs).toBe(r.segments[0].endMs);
    // the plan has no holes: every piece starts where the one before it ends
    for (let i = 1; i < r.segments.length; i++) expect(r.segments[i].startMs).toBeCloseTo(r.segments[i - 1].endMs, 0);
    expect(computeTeamEta({ ...base, milesRemaining: 0 }).etaMs).toBe(T0);
  });
  it('loading on the way still counts and pairs with its appointment', () => {
    const placed = [
      { id: 'pu', kind: 'pickup', dwellMin: 120, place: { label: 'Dallas', sub: 'Texas', lat: 32.78, lon: -96.8 }, info: { appt: { date: { y: 2026, mo: 12, d: 28 }, from: { h: 20, mi: 0 }, to: null, fcfs: false, text: '' } } },
      { id: 'del', kind: 'delivery', dwellMin: 0, place: { label: 'Kingman', sub: 'Arizona', lat: 35.19, lon: -114.05 } },
    ] as RouteStop[];
    const r = computeTeamEta({ ...base, milesRemaining: 500, work: [{ atMile: 100, minutes: 120, kind: 'pickup' }] });
    expect(r.workMin).toBe(120);
    expect(r.arrivals).toHaveLength(2);
    expect(r.arrivals[0].arriveMs).toBeCloseTo(T0 + (15 + 120) * 60_000, 0);
    expect(checkAppointments(placed, r.arrivals)[0]).toMatchObject({ final: false, lateMin: 0 });
  });
  it('the map, the truck stops and the AI read the same plan', () => {
    const r = computeTeamEta({ ...base, milesRemaining: 1000 });
    expect(timeAtMile(r.segments, 0, r.etaMs)).toBe(T0 + 15 * 60_000);
    expect(restPicks([], r.segments, r.etaMs).rest).toBeNull();
    const lines = planLines(r, 'America/Chicago');
    expect(lines[0]).toContain('Pre-trip inspection');
    expect(lines.filter((l) => l.includes('Pre-trip'))).toHaveLength(1);
    expect(lines.join('\n')).not.toMatch(/10-hour rest|34-hour restart/);
  });
});

describe('numbers typed for the stops', () => {
  it('a comma is a point, empty is the usual value, nonsense never reaches the calculation', () => {
    expect(numField('2,5', 3, 0.5, 24)).toBe(2.5);
    expect(numField(' 4 ', 3, 0.5, 24)).toBe(4);
    expect(numField('', 3, 0.5, 24)).toBe(3);
    expect(numField('0', 15, 0, 240)).toBe(0);
    for (const bad of ['-1', '0', 'abc', '1:30', '25', 'Infinity']) expect(numField(bad, 3, 0.5, 24)).toBeNull();
  });
});
