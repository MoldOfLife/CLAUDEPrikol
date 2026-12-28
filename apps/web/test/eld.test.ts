import { describe, expect, it } from 'vitest';
import type { AiEldDriver } from '../src/import/ai';
import { combine, fromAi, readCopied } from '../src/import/eldRead';
import { dropShapes } from '../src/import/ocr';
import { looksLikeEld, mergeEld, parseDuration, readEld, sameDriver, textWords, type EldDriver, type Word } from '../src/import/eld';

/** Words of a made-up screenshot: [text, x, y, height]; the width follows the letters. */
const pic = (...list: [string, number, number, number?][]): Word[] => list.flatMap(([text, x, y, h = 20]) => {
  let at = x;
  return text.split(' ').map((w) => { const width = w.length * h * 0.55; const r = { text: w, x: at, y, w: width, h }; at += width + h * 0.3; return r; });
});
const hours = (d?: EldDriver) => d && [d.drive, d.shift, d.cycle];
const D = 6 * 60 + 24, S = 8 * 60 + 10, C = 41 * 60 + 5;

describe('a length of time as an ELD writes it', () => {
  it('reads clocks and units', () => {
    const ok: [string, number][] = [['6:24', D], ['06:24', D], ['6:24:59', D], ['6h 24m', D], ['6h24m', D], ['6 hr 24 min', D], ['6h', 360], ['24m', 24], ['0m', 0], ['41h 5m', C], ['1d 2h', 1560], ['70:00', 4200]];
    for (const [t, m] of ok) expect([t, parseDuration(t)]).toEqual([t, m]);
  });
  it('a passed limit is zero hours, not a negative or a positive number', () => {
    expect(parseDuration('-0:35')).toBe(0);
    expect(parseDuration('-1h 5m')).toBe(0);
  });
  it('anything else is not a time', () => { for (const t of ['', '6:75', '3:45 PM', 'abc', '12', '6.5', 'Drive']) expect(parseDuration(t)).toBeNull(); });
});

describe('ELD screenshot: clocks next to their names', () => {
  it('Samsara: a header row and one driver below it; break and tomorrow are not taken', () => {
    const [d, ...rest] = readEld(pic(
      ['Driver', 0, 0], ['Duty status', 200, 0], ['Time until break', 400, 0], ['Drive remaining', 640, 0], ['Shift remaining', 880, 0], ['Cycle remaining', 1120, 0], ['Cycle tomorrow', 1360, 0],
      ['Roe Richard', 0, 50], ['Driving', 200, 50], ['4:02', 400, 50], ['6:24', 640, 50], ['8:10', 880, 50], ['41:05', 1120, 50], ['52:40', 1360, 50],
    ));
    expect(rest).toEqual([]);
    expect(hours(d)).toEqual([D, S, C]);
    expect(d.status).toBe('drive');
  });
  it('dials: the time above its name', () => {
    const [d] = readEld(pic(['3:15', 60, 40, 36], ['6:24', 260, 40, 36], ['8:10', 460, 40, 36], ['41:05', 660, 40, 36], ['BREAK', 65, 90], ['DRIVE', 265, 90], ['SHIFT', 465, 90], ['CYCLE', 665, 90]));
    expect(hours(d)).toEqual([D, S, C]);
    expect(d.status).toBeNull();
  });
  it('dials: the name above the time, units', () => {
    const [d] = readEld(pic(['Break', 65, 0], ['Drive', 265, 0], ['Shift', 465, 0], ['Cycle', 665, 0], ['3h 15m', 45, 40, 30], ['6h 24m', 245, 40, 30], ['8h 10m', 445, 40, 30], ['41h 5m', 645, 40, 30]));
    expect(hours(d)).toEqual([D, S, C]);
  });
  it('a list: the time at the right end of the row', () => {
    const [d] = readEld(pic(['Sleeper Berth', 0, 0], ['7h 12m', 180, 0], ['Break', 0, 40], ['8:00', 300, 40], ['Drive', 0, 80], ['6:24', 300, 80], ['Shift', 0, 120], ['8:10', 300, 120], ['Cycle', 0, 160], ['41:05', 300, 160]));
    expect(hours(d)).toEqual([D, S, C]);
    expect(d).toMatchObject({ status: 'sleeper', rest: 432 });
  });
  it('a list: the time before its name', () => {
    const [d] = readEld(pic(['6:24 Drive', 0, 0], ['8:10 Shift', 0, 40], ['41:05 Cycle', 0, 80]));
    expect(hours(d)).toEqual([D, S, C]);
  });
  it('one under another: name, time, name, time', () => {
    const [d] = readEld(pic(['Drive remaining', 0, 0], ['6:24', 0, 30], ['Shift remaining', 0, 70], ['8:10', 0, 100], ['Cycle remaining', 0, 140], ['41:05', 0, 170]));
    expect(hours(d)).toEqual([D, S, C]);
  });
  it('a wide list with a letter read wrong ("Drlve"); "Driver" is not "Drive"', () => {
    const [d] = readEld(pic(['Driver', 0, 0], ['1h 0m', 700, 0], ['Drlve', 0, 40], ['6:24', 700, 40], ['Shift', 0, 80], ['8:10', 700, 80], ['Cyc1e', 0, 120], ['41:05', 700, 120]));
    expect(hours(d)).toEqual([D, S, C]);
  });
  it('small capitals under dials, two letters read as one ("DWVE", "SHWT")', () => {
    const [d] = readEld(pic(['6:24', 0, 0], ['8:10', 200, 0], ['41:05', 400, 0], ['DWVE', 0, 30, 12], ['SHWT', 200, 30, 12], ['CYCLE', 400, 30, 12]));
    expect(hours(d)).toEqual([D, S, C]);
  });
  it('the time in status at the far end of its row', () => {
    const [d] = readEld(pic(['Off Duty', 0, 0], ['2h 41m', 700, 0], ['Drive', 0, 40], ['9:36', 700, 40], ['Shift', 0, 80], ['11:19', 700, 80]));
    expect(d).toMatchObject({ status: 'off', rest: 161, drive: 576, shift: 679 });
  });
  it('"Driving" names the clock only when nothing says "Drive"', () => {
    const [d] = readEld(pic(['Driving', 0, 0], ['6:24', 200, 0], ['Shift', 0, 40], ['8:10', 200, 40], ['Cycle', 0, 80], ['41:05', 200, 80]));
    expect(hours(d)).toEqual([D, S, C]);
  });
  it('the time of day is not a length of time', () => {
    const [d] = readEld(pic(['Updated 3:45 PM CST', 0, 0], ['Drive', 0, 40], ['6:24', 200, 40], ['Cycle', 0, 80], ['41:05', 200, 80]));
    expect(hours(d)).toEqual([D, null, C]);
  });
  it('used hours and hours over the legal limit are not taken for what is left', () => {
    const [d] = readEld(pic(['Drive used', 0, 0], ['4:36', 200, 0], ['Drive', 0, 40], ['6:24', 200, 40], ['Shift', 0, 80], ['15:10', 200, 80], ['Cycle', 0, 120], ['41:05', 200, 120]));
    expect(hours(d)).toEqual([D, null, C]);
  });
  it('the legend of the log graph lists every status: none of them is the current one', () => {
    const [d] = readEld(pic(['Off Duty', 0, 200], ['Sleeper Berth', 0, 230], ['Driving', 0, 260], ['On Duty', 0, 290], ['Drive', 0, 0], ['6:24', 200, 0], ['Cycle', 0, 40], ['41:05', 200, 40]));
    expect(d.status).toBeNull();
  });
  it('several drivers: every row with its name, status and time in it', () => {
    const list = readEld(pic(
      ['Name', 0, 0], ['Status', 220, 0], ['Time in status', 420, 0], ['Drive remaining', 640, 0], ['Shift remaining', 880, 0], ['Cycle remaining', 1120, 0],
      ['Roe Richard', 0, 50], ['Driving', 220, 50], ['1h 5m', 420, 50], ['6h 24m', 640, 50], ['8h 10m', 880, 50], ['41h 5m', 1120, 50],
      ['Doe Jane', 0, 90], ['Sleeper Berth', 220, 90], ['7h 12m', 420, 90], ['0h 0m', 640, 90], ['0h 30m', 880, 90], ['12h 0m', 1120, 90],
    ));
    expect(list).toEqual([
      { name: 'Roe Richard', status: 'drive', rest: null, drive: D, shift: S, cycle: C },
      { name: 'Doe Jane', status: 'sleeper', rest: 432, drive: 0, shift: 30, cycle: 720 },
    ]);
  });
  it('no clock names (only the numbers were captured): nothing is guessed', () => {
    expect(readEld(pic(['6:24', 0, 0], ['8:10', 200, 0], ['41:05', 400, 0]))).toEqual([]);
    expect(readEld(pic(['Rate confirmation', 0, 0], ['Pickup 08:00', 0, 40]))).toEqual([]);
    expect(readEld([])).toEqual([]);
  });
});

describe('ELD text and mixed documents', () => {
  it('text copied from the page: a table with tabs, or plain lines', () => {
    expect(hours(readEld(textWords('Drive remaining\tShift remaining\tCycle remaining\n6:24\t8:10\t41:05'))[0])).toEqual([D, S, C]);
    expect(hours(readEld(textWords('Drive 6:24, Shift 8:10, Cycle 41:05'))[0])).toEqual([D, S, C]);
    expect(hours(readEld(textWords('Drive\n6h 24m\nShift\n8h 10m\nCycle\n41h 5m'))[0])).toEqual([D, S, C]);
  });
  it('an ELD picture is told from a rate confirmation', () => {
    expect(looksLikeEld('BREAK DRIVE SHIFT CYCLE 3:15 6:24 8:10 41:05')).toBe(true);
    expect(looksLikeEld('Driver must check in. Pickup 08:00 Delivery 14:00 Rate $2,450')).toBe(false);
  });
});

describe('two readings of one picture', () => {
  const d = (x: Partial<EldDriver>): EldDriver => ({ name: '', status: null, rest: null, drive: null, shift: null, cycle: null, ...x });
  it('same: agreed; different: both are offered, the AI first; one reading alone is not "agreed"', () => {
    const r = mergeEld(d({ drive: D, shift: S, cycle: C, status: 'drive' }), d({ drive: D, shift: S + 60 }));
    expect(r.drive).toEqual({ min: D, agreed: true });
    expect(r.shift).toEqual({ min: S, agreed: false, options: [S, S + 60] });
    expect(r.cycle).toEqual({ min: C, agreed: false });
    expect(r.rest).toBeNull();
    // time in the status matters only for a driver who rests
    expect(mergeEld(d({ status: 'drive', drive: D }), d({ rest: 65, drive: D })).rest).toBeNull();
    expect(mergeEld(null, d({ status: 'off', drive: 0 }))).toMatchObject({ status: 'off', drive: { min: 0, agreed: false } });
  });
  it('several drivers are matched by name, never by position', () => {
    const list = [d({ name: 'Doe, Jane', drive: 1 }), d({ name: 'ROE RICHARD', drive: 2 })];
    expect(sameDriver(d({ name: 'Roe Richard' }), list, false)?.drive).toBe(2);
    expect(sameDriver(d({ name: 'Poe Ann' }), list, false)).toBeNull();
    expect(sameDriver(d({}), [list[0]], true)?.drive).toBe(1);
  });
});

describe('the AI answer and the reading here, together', () => {
  const a = (o: Partial<AiEldDriver>): AiEldDriver => ({ name: '', status: 'unknown', statusTime: '', drive: '', shift: '', cycle: '', ...o });
  it('times become minutes by our own rules; an impossible one is dropped', () => {
    expect(fromAi([a({ status: 'sleeper', statusTime: '7h 12m', drive: '3h 48m', shift: '5:09', cycle: '99:00' })])).toEqual([{ name: '', status: 'sleeper', rest: 432, drive: 228, shift: 309, cycle: null }]);
    expect(fromAi([a({ status: 'on_duty', statusTime: '1h', drive: '6:24' })])[0]).toMatchObject({ status: 'drive', rest: null });
    expect(fromAi([a({ name: 'Nobody' })])).toEqual([]);
  });
  it('without the AI the reading here is enough, marked as one reading', () => {
    const dev = readEld(pic(['Drive', 0, 0], ['6:24', 100, 0], ['Cycle', 0, 40], ['41:05', 100, 40]));
    expect(combine([], dev)[0].result).toMatchObject({ drive: { min: D, agreed: false }, shift: null, cycle: { min: C, agreed: false } });
    expect(combine(fromAi([a({ drive: '6:24', cycle: '41:05' })]), dev)[0].result).toMatchObject({ drive: { min: D, agreed: true }, cycle: { min: C, agreed: true } });
  });
  it('copied text: hours, or an honest "nothing found"', () => {
    expect(readCopied('Drive 5:15\nShift 7:00\nCycle 33:10').drivers[0].result.drive?.min).toBe(315);
    expect(() => readCopied('Call the broker at 5:15')).toThrow('none');
  });
});

describe('the picture before it is read', () => {
  const img = (W: number, H: number, at: (x: number, y: number) => number) => { const data = new Uint8ClampedArray(W * H * 4); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data.fill(at(x, y), (y * W + x) * 4, (y * W + x) * 4 + 4); return { data, width: W, height: H }; };
  const px = (g: { data: ArrayLike<number>; width: number }, x: number, y: number) => g.data[(y * g.width + x) * 4];
  it('a dial ring goes, the number inside stays', () => {
    const g = img(200, 200, (x, y) => { const r = Math.hypot(x - 100, y - 100); return (r > 80 && r < 90) || (x > 90 && x < 96 && y > 90 && y < 110) ? 20 : 255; });
    dropShapes(g, 100);
    expect(px(g, 185, 100)).toBe(255);
    expect(px(g, 93, 100)).toBe(20);
  });
  it('white letters on a filled badge become dark letters on white', () => {
    const g = img(200, 100, (x, y) => (x >= 20 && x < 160 && y >= 30 && y < 70 ? (x > 80 && x < 86 && y > 40 && y < 60 ? 255 : 90) : 255));
    dropShapes(g, 100);
    expect([px(g, 40, 50), px(g, 83, 50), px(g, 10, 10)]).toEqual([255, 0, 255]);
  });
});
