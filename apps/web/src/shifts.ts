import type { Lang } from './i18n';

/**
 * The weekly schedule of the after-hours team, from the team's table "AH_shift_updated_November 25".
 * Everything is Moldova time, one row per day from 00:00 to 24:00. To change a shift, change the numbers here.
 * The hours are the table's; the clock follows the team's rule: a night starts at 00:00, a day shift from Monday to
 * Friday always ends at 17:00 (the table has 10-18 on Tuesday and 9-18 on Friday). Saturday and Sunday are as in the table.
 * First names only: no surnames, no e-mails.
 */
export const SHIFT_TZ = 'Europe/Chisinau';
type Hours = readonly [from: number, to: number];

/** Monday … Sunday; null = a day off. */
export const WEEK = {
  sveat: [null, [0, 10], null, [0, 9], [0, 10], null, [10, 24]],
  olga: [null, [0, 8], [0, 8], [9, 17], null, [0, 8], [0, 10]],
  damian: [null, [0, 8], [0, 8], null, [0, 8], [15, 24], [15, 24]],
  danu: [[0, 9], null, null, [0, 9], [0, 9], [10, 24], null],
  augustin: [[9, 17], [9, 17], [9, 17], null, null, [0, 10], [0, 10]],
  ion: [[0, 10], null, null, [8, 17], [8, 17], [0, 11], null],
  boris: [[0, 9], [9, 17], [9, 17], null, null, null, [0, 10]],
  timur: [[8, 17], null, [0, 10], [0, 10], [8, 17], null, null],
} satisfies Record<string, readonly (Hours | null)[]>;
export type Who = keyof typeof WEEK;

/** The regular dispatch covers the evenings of the working days. */
export const DISPATCH: readonly (Hours | null)[] = [[15, 24], [15, 24], [15, 24], [15, 24], [15, 24], null, null];

const NAMES: Record<Who, [latin: string, ru: string]> = {
  sveat: ['Sveat', 'Свят'], olga: ['Olga', 'Оля'], damian: ['Damian', 'Дамиан'], danu: ['Danu', 'Дану'],
  augustin: ['Augustin', 'Августин'], ion: ['Ion', 'Ион'], boris: ['Boris', 'Борис'], timur: ['Timur', 'Тимур'],
};
export const nameOf = (who: Who, lang: Lang) => NAMES[who][lang === 'ru' ? 1 : 0];

export interface Shift { who: Who; from: number; to: number }
export interface Clock { day: number; min: number }

/** The day (0 = Monday) and the minute of the day in Moldova, whatever the zone of this computer. */
export function moldovaNow(ms: number): Clock {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: SHIFT_TZ, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(ms);
  const get = (type: string) => p.find((x) => x.type === type)?.value ?? '';
  return { day: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(get('weekday')), min: Number(get('hour')) * 60 + Number(get('minute')) };
}

/** The shifts of a day, the earliest first. */
export function shiftsOf(day: number): Shift[] {
  return (Object.keys(WEEK) as Who[]).flatMap((who) => { const h = WEEK[who][day]; return h ? [{ who, from: h[0], to: h[1] }] : []; })
    .sort((a, b) => a.from - b.from || a.to - b.to);
}

const covers = (h: { from: number; to: number }, min: number) => h.from * 60 <= min && min < h.to * 60;
export const onShift = (now: Clock): Shift[] => shiftsOf(now.day).filter((s) => covers(s, now.min)).sort((a, b) => a.to - b.to);
export function dispatchOn(now: Clock): boolean { const h = DISPATCH[now.day]; return !!h && covers({ from: h[0], to: h[1] }, now.min); }

/** Who comes next: the nearest start after now, maybe on another day. */
export function nextUp(now: Clock): { day: number; from: number; who: Who[] } | null {
  for (let d = 0; d <= 7; d++) {
    const day = (now.day + d) % 7;
    const later = shiftsOf(day).filter((s) => d > 0 || s.from * 60 > now.min);
    if (later.length) return { day, from: later[0].from, who: later.filter((s) => s.from === later[0].from).map((s) => s.who) };
  }
  return null;
}

/** 24 is midnight: "00:00". */
export const hhmm = (h: number) => `${String(h % 24).padStart(2, '0')}:00`;
export const clockText = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** Short day names in the language of the page: "Пн", "Lun", "Mon". */
export function dayNames(locale: string): string[] {
  const f = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  return [0, 1, 2, 3, 4, 5, 6].map((i) => { const s = f.format(Date.UTC(2024, 0, 1 + i)).replace('.', ''); return s[0].toUpperCase() + s.slice(1); }); // Jan 1, 2024 is a Monday
}
