import { beforeEach, describe, expect, it, vi } from 'vitest';
import { byLoad, shiftStart, summary, waitsNow, type Line } from '../src/mail/box';
import { addToList } from '../src/mail/toList';
import { etaFor, orderHint, orderKey, type SavedEta } from '../src/saved';
import { shiftsOf, moldovaNow } from '../src/shifts';

const call = vi.hoisted(() => vi.fn());
vi.mock('../src/lists/sync', () => ({ call }));

const NOW = Date.UTC(2026, 11, 31, 2, 30); // 04:30 in Moldova
const line = (id: string, o: Partial<Line> = {}): Line => ({ id, t: NOW, sub: '', from: '', mine: false, us: false, snip: '', unread: false, kind: 'mail', nums: {}, way: null, wait: 0, asks: [], ask: '', n: 1, added: 0, came: [NOW], ...o });

describe('the shift', () => {
  it('counts from the start of my own shift, null when I am not in the schedule now', () => {
    const c = moldovaNow(NOW), s = shiftsOf(c.day).find((x) => x.from * 60 <= c.min && c.min < x.to * 60);
    const other = ['nobody'].find((x) => x !== s?.who)!;
    expect(shiftStart(other, NOW)).toBeNull();
    if (s) expect(moldovaNow(shiftStart(s.who, NOW)!)).toEqual({ day: c.day, min: s.from * 60 });
  });
  it('the summary: what came in since then, who waits, breakdowns', () => {
    const from = NOW - 3_600_000;
    const l = [line('a', { came: [from - 1, from, NOW], wait: NOW, kind: 'ask' }), line('b', { kind: 'bad' }), line('c', { kind: 'bad', t: from - 1, came: [from - 1] })];
    expect(summary(l, from, (x) => x.wait > 0)).toEqual({ came: 3, wait: 1, bad: 1 });
  });
  it('"no answer needed" lasts until the next letter', () => {
    expect(waitsNow(line('a', { wait: 1 }), {})).toBe(true);
    expect(waitsNow(line('a', { wait: 1 }), { a: NOW })).toBe(false);
    expect(waitsNow(line('a', { wait: 1, t: NOW + 1 }), { a: NOW })).toBe(true);
  });
});

describe('letters by load', () => {
  it('one letter names the load, one the order, one both: they stand together', () => {
    const g = byLoad([
      line('a', { t: 5, nums: { load: ['70000001'] } }), line('b', { t: 9, nums: { order: ['S100001'] }, way: ['Reno, NV', 'Denver, CO'] }), line('c', { t: 1, nums: { load: ['70000001'], order: ['S100001'], truck: ['4001'] } }),
      line('d', { t: 20 }), line('e', { t: 7, nums: { load: ['70000002'] } }),
    ]);
    expect(g.map((x) => [x.key, x.lines.map((l) => l.id)])).toEqual([['70000001', ['b', 'a', 'c']], ['70000002', ['e']], ['', ['d']]]);
    expect(g[0]).toMatchObject({ way: ['Reno, NV', 'Denver, CO'], nums: { load: ['70000001'], order: ['S100001'], truck: ['4001'] } });
  });
  it('a letter with a table of loads does not glue them together', () => {
    const g = byLoad([line('t', { t: 9, nums: { load: ['1000001', '1000002'] } }), line('a', { t: 5, nums: { load: ['1000001'] } }), line('b', { t: 4, nums: { load: ['1000002'] } })]);
    expect(g.map((x) => x.lines.map((l) => l.id))).toEqual([['t', 'a'], ['b']]);
  });
  it('the ETA of a load: the last one saved under any of its numbers', () => {
    const s = (order: string, savedAtMs: number) => ({ order, savedAtMs }) as SavedEta;
    expect(['Load #70000008', '70000008', ' load 70000008 '].map(orderKey)).toEqual(['70000008', '70000008', '70000008']);
    const list = [s('Load 70000008', 1), s('s100008', 5), s('7000000', 9)];
    expect(etaFor(list, ['70000008', 'S100008'])?.savedAtMs).toBe(5);
    expect(etaFor(list, ['70000009'])).toBeNull(); expect(etaFor(list, [])).toBeNull();
  });
  it('the number of a load is offered only for a route entered after it was chosen', () => {
    const at = (label: string) => [{ id: '1', text: label, place: { label, lat: 1, lon: 2 } }] as any;
    orderHint.set('70000008', at('Reno, NV'));
    expect(orderHint.get(at('Reno, NV'))).toBe(''); expect(orderHint.get(at('Joliet, IL'))).toBe('70000008');
    orderHint.clear(); expect(orderHint.get(at('Joliet, IL'))).toBe('');
  });
});

describe('a letter into the list', () => {
  const lists = (l: object[], list: object | null = null) => call.mockImplementation(async (b: any) => (b.a === 'index' ? { me: 'me', lists: l } : b.a === 'get' ? { list } : {}));
  const saved = () => call.mock.calls.map((c) => c[0]).find((b) => b.a === 'save');
  beforeEach(() => { call.mockReset(); });
  it('goes to the end of my newest list for everybody, its subject marked by hand', async () => {
    lists([{ id: 'private1', by: 'me', w: 'ann', at: NOW }, { id: 'theirs01', by: 'ann', w: '', at: NOW }, { id: 'mine0001', by: 'me', w: '', at: NOW - 1000 }],
      { id: 'mine0001', blocks: [{ id: 'aaaaaaaa', t: 'ck', r: [{ s: 'Load 1', by: 'me' }], at: 1 }, { id: 'bbbbbbbb', t: 'p', r: [], at: 1 }] });
    expect(await addToList('Load 70000019', 'Priya, wants: ETA', NOW)).toBe('done');
    expect(saved()).toMatchObject({ id: 'mine0001', fresh: false, ops: [{ k: 'set', after: 'aaaaaaaa', t: 'ck', runs: [{ s: 'Load 70000019', f: 'm', by: 'me' }, { s: ' — Priya, wants: ETA', f: 'n', by: 'me' }] }] });
  });
  it('without a list of this shift a new one begins; the same letter is not added twice', async () => {
    lists([{ id: 'mine0001', by: 'me', w: '', at: NOW - 20 * 3_600_000 }]);
    expect(await addToList('Load 70000019', '', NOW)).toBe('done'); expect(saved()).toMatchObject({ fresh: true }); expect(saved().ops).toHaveLength(1);
    call.mockReset(); lists([{ id: 'mine0001', by: 'me', w: '', at: NOW }], { id: 'mine0001', blocks: [{ id: 'aaaaaaaa', t: 'ck', r: [{ s: 'load 70000019 // x', by: 'me' }], at: 1 }] });
    expect(await addToList('Load 70000019', '', NOW)).toBe('has'); expect(saved()).toBeUndefined();
  });
});
