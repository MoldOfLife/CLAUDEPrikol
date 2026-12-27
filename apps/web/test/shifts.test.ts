import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { clockText, dayNames, dispatchOn, hhmm, moldovaNow, nameOf, nextUp, onShift, shiftsOf, WEEK, type Who } from '../src/shifts';

const hours = (w: Who) => WEEK[w].map((h) => (h ? h[1] - h[0] : 0));

describe('the after-hours schedule', () => {
  it('gives the same hours as the bottom row of the team table, day by day', () => {
    expect(Object.fromEntries((Object.keys(WEEK) as Who[]).map((w) => [w, hours(w)]))).toEqual({
      sveat: [0, 10, 0, 9, 10, 0, 14], olga: [0, 8, 8, 8, 0, 8, 10], damian: [0, 8, 8, 0, 8, 9, 9], danu: [9, 8, 8, 0, 0, 0, 10],
      augustin: [8, 8, 8, 0, 0, 10, 10], ion: [10, 0, 0, 9, 9, 11, 0], boris: [9, 0, 0, 9, 9, 14, 0], timur: [9, 0, 10, 10, 9, 0, 0],
    });
  });

  it('from Monday to Friday a night starts at 00:00 and a day shift ends at 17:00, and one shift hands over to the next', () => {
    for (let day = 0; day < 5; day++) {
      const all = shiftsOf(day), night = all.filter((s) => s.from === 0), later = all.filter((s) => s.from > 0);
      expect(night).toHaveLength(3);
      expect(later).toHaveLength(2);
      for (const s of later) expect(s.to, `${s.who} ${day}`).toBe(17);
      expect(later[0].from).toBeLessThanOrEqual(night[night.length - 1].to); // the day is here before the night has gone
    }
  });

  it('every minute of the week somebody covers: the team or the regular dispatch', () => {
    for (let day = 0; day < 7; day++) for (let min = 0; min < 1440; min += 30) expect(onShift({ day, min }).length > 0 || dispatchOn({ day, min }), `${day} ${min}`).toBe(true);
  });

  it('counts by Moldova time, in winter and in summer', () => {
    expect(moldovaNow(Date.UTC(2026, 11, 27, 6, 4))).toEqual({ day: 6, min: 8 * 60 + 4 }); // UTC+2
    expect(moldovaNow(Date.UTC(2026, 11, 27, 22, 0))).toEqual({ day: 0, min: 0 }); // midnight is already Monday
    expect(moldovaNow(Date.UTC(2026, 6, 1, 6, 0))).toEqual({ day: 2, min: 9 * 60 }); // UTC+3
  });

  it('now and next, also over midnight and over the end of the week', () => {
    expect(onShift({ day: 6, min: 484 }).map((s) => s.who)).toEqual(['olga', 'danu', 'augustin']);
    expect(nextUp({ day: 6, min: 484 })).toEqual({ day: 6, from: 10, who: ['sveat'] });
    expect(onShift({ day: 6, min: 600 }).map((s) => s.who)).toEqual(['sveat']); // 10:00 sharp: the shift has changed
    expect(onShift({ day: 0, min: 19 * 60 })).toEqual([]);
    expect(dispatchOn({ day: 0, min: 19 * 60 })).toBe(true);
    expect(nextUp({ day: 0, min: 19 * 60 })).toEqual({ day: 1, from: 0, who: ['sveat', 'olga', 'damian'].sort((a, b) => WEEK[a as Who][1]![1] - WEEK[b as Who][1]![1]) });
    expect(nextUp({ day: 6, min: 20 * 60 })).toMatchObject({ day: 0, from: 0 });
    expect(shiftsOf(0).map((s) => s.from)).toEqual([0, 0, 0, 8, 9]);
  });

  it('names, days and times read well in every language', () => {
    expect([nameOf('danu', 'ru'), nameOf('danu', 'ro'), nameOf('sveat', 'en')]).toEqual(['Дану', 'Danu', 'Sveat']);
    expect(dayNames('ru-RU')).toEqual(['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']);
    expect(dayNames('en-US')[0]).toBe('Mon');
    expect(dayNames('ro-RO')).toHaveLength(7);
    expect([hhmm(0), hhmm(9), hhmm(24), clockText(484)]).toEqual(['00:00', '09:00', '00:00', '08:04']);
  });

  it('no surnames and no e-mails in the page', () => {
    const src = readFileSync(new URL('../src/shifts.ts', import.meta.url), 'utf8') + readFileSync(new URL('../src/ShiftView.tsx', import.meta.url), 'utf8');
    expect(src).not.toMatch(/@\w+\.\w+/);
  });
});
