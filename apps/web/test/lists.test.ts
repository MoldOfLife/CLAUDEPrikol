import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-ignore plain JS modules
import { authConfig, seal } from '../../../api/_lib/auth.mjs';
// @ts-ignore plain JS modules
import { applyOps, checkOps, diffOps, match, mergeRuns, needsAi, openText, subjectSpans, textOf, toChars, toRuns, viewFor, WEEK_MS } from '../../../api/_lib/listcore.mjs';
// @ts-ignore plain JS modules
import { memoryStore, redisStore, sealer, storeEnv } from '../../../api/_lib/liststore.mjs';
// @ts-ignore plain JS modules
import { makeLists, personOf } from '../../../api/lists.mjs';
// @ts-ignore plain JS modules
import { cleanSubjects } from '../../../api/_lib/gemini.mjs';
// @ts-ignore plain JS modules
import { SUBJECT_BOOK } from '../../../api/_lib/subjectbook.mjs';

type R = { s: string; f?: string; by: string; w?: string; o?: string };
const no = () => false;
const line = (id: string, r: R[], t = 'p') => ({ id, t, r, at: 1 });
const SUBJ = 'Load 70000001 // Order S100001 // Truck 400001 Doe, John Paul // Load Status Update';

describe('who wrote what', () => {
  it('Augustin adds to the line of Danu: both names stay', () => {
    const a: R[] = [{ s: 'Следить за лоудом 1', by: 'danu' }];
    const b: R[] = [...a, { s: ' и за лоудом 2', by: 'augustin' }];
    expect(mergeRuns(a, a, b, 'augustin', no)).toEqual(b);
    // the page cannot write in another name
    expect(mergeRuns(a, a, [...a, { s: ' x', by: 'olga' }], 'augustin', no)[1].by).toBe('augustin');
  });
  it('two people change one line at the same moment: nothing is lost', () => {
    const base: R[] = [{ s: 'позвонить водителю', by: 'danu' }];
    const cur = mergeRuns(base, base, [{ s: 'срочно ', by: 'olga' }, ...base], 'olga', no);
    const both = mergeRuns(cur, base, [...base, { s: ' в 06:30', by: 'ion' }], 'ion', no);
    expect(both).toEqual([{ s: 'срочно ', by: 'olga' }, { s: 'позвонить водителю', by: 'danu' }, { s: ' в 06:30', by: 'ion' }]);
  });
  it('a line cut in two and Undo keep the writer', () => {
    const l = [line('aaaaaa', [{ s: 'раз два', by: 'danu' }])];
    const cut = [line('aaaaaa', [{ s: 'раз', by: 'danu' }]), line('bbbbbb', [{ s: ' два', by: 'danu' }])];
    const r = applyOps(l, diffOps(l, cut), 'ion', 5);
    expect(r.blocks.map((b: any) => b.r[0].by)).toEqual(['danu', 'danu']);
    const gone = applyOps(r.blocks, diffOps(r.blocks, r.blocks.slice(0, 1)), 'ion', 6, { gone: r.gone });
    const back = applyOps(gone.blocks, diffOps(gone.blocks, r.blocks), 'ion', 7, { gone: gone.gone });
    expect(back.blocks[1].r).toEqual([{ s: ' два', by: 'danu' }]);
  });
  it('random edits of three people at once end the same for everyone and lose no new letter', () => {
    let seed = 7; const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    for (let k = 0; k < 300; k++) {
      const base: R[] = [{ s: 'abcdefghij'.slice(0, 1 + rnd(10)), by: 'danu' }];
      let cur = base;
      ['olga', 'ion', 'timur'].forEach((me, n) => {
        const mark = 'XYZ'[n], c = toChars(base), at = rnd(c.length + 1);
        if (rnd(2) && c.length > 1) c.splice(rnd(c.length), 1);
        c.splice(Math.min(at, c.length), 0, { c: mark, f: '', by: me, w: '', o: '' });
        cur = mergeRuns(cur, base, toRuns(c), me, no);
      });
      for (const [m, me] of [['X', 'olga'], ['Y', 'ion'], ['Z', 'timur']]) expect(cur.some((r: R) => r.by === me && r.s.includes(m))).toBe(true);
      expect([...textOf(cur)].filter((c) => c >= 'a').join('')).toBe([...textOf(cur)].filter((c) => c >= 'a').sort().join(''));
    }
  });
  it('an emoji is never cut in half', () => {
    const m = mergeRuns([{ s: '😀', by: 'danu' }], [{ s: '😀', by: 'danu' }], [{ s: '😃', by: 'ion' }], 'ion', no);
    for (const r of m) expect(r.s.isWellFormed?.() ?? true).toBe(true);
    expect(match('abc', 'abXc')).toEqual([0, 1, -1, 2]);
  });
});

describe('hidden text', () => {
  const secret: R = { s: 'тайна', by: 'danu', w: 'olga', o: 'danu' };
  const list = [line('aaaaaa', [{ s: 'видно ', by: 'danu' }, secret, { s: ' всем', by: 'danu' }]), line('bbbbbb', [secret])];
  it('is not in the answer for others, not even as an empty line', () => {
    expect(JSON.stringify(viewFor(list, 'ion'))).not.toMatch(/тайна|olga/);
    expect(viewFor(list, 'ion')).toHaveLength(1);
    expect(viewFor(list, 'olga')).toHaveLength(2);
  });
  it('stays when someone who does not see it edits or deletes the line', () => {
    const v = viewFor(list, 'ion');
    const edited = [line('aaaaaa', [{ s: 'видно теперь всем', by: 'danu' }])];
    expect(textOf(applyOps(list, diffOps(v, edited), 'ion', 2).blocks[0].r)).toContain('тайна');
    const gone = applyOps(list, diffOps(v, []), 'ion', 2).blocks;
    expect(gone[0].r).toEqual([secret]);
    expect(gone[1].r).toEqual([secret]);
  });
  it('is opened only by its writer or the one who hid it', () => {
    const open = [list[0], line('bbbbbb', [{ s: 'тайна', by: 'danu' }])];
    expect(applyOps(list, diffOps(list, open), 'olga', 2).blocks[1].r[0].w).toBe('olga');
    expect(applyOps(list, diffOps(list, open), 'danu', 2).blocks[1].r[0].w).toBeUndefined();
  });
  it('a request cannot reach it by guessing', () => {
    const ops = checkOps([{ k: 'set', id: 'cccccc', after: null, t: 'p', base: null, runs: [{ s: 'тайна', by: 'danu', w: 'olga', o: 'danu' }] }], ['olga', 'danu', 'ion'], 'ion');
    const r = applyOps(list, ops, 'ion', 2).blocks[0].r[0];
    expect([r.by, r.o]).toEqual(['ion', 'ion']); // his own text, no sign that it matched something
  });
  it('never goes to the AI', () => {
    expect(openText(list[0])).toBe('видно  всем');
  });
});

describe('e-mail subjects', () => {
  const cut = (s: string, f?: string[]) => subjectSpans(s, f).map(([a, b]: number[]) => s.slice(a, b));
  it('the usual one is found at once, without the words around it', () => {
    expect(cut(`следить за ${SUBJ} до 9 утра`)).toEqual([SUBJ]);
    expect(cut(`${SUBJ} и ${SUBJ.replace('70000001', '70000002')}`)).toHaveLength(2);
    expect(needsAi(`следить за ${SUBJ} до 9 утра`)).toBe(false);
  });
  it('others go to the AI, plain notes do not', () => {
    expect(needsAi('Load 70000001 // Order S100001 // Delivery appointment проверить')).toBe(false); // Russian ends it
    expect(needsAi('PO 88121 - Dallas - POD needed')).toBe(true);
    expect(needsAi('Highway Identity Alert - 61250080 проверить')).toBe(true); // no Load and no Order in it
    expect(needsAi('позвонить водителю в 06:30')).toBe(false);
    expect(needsAi('телефон 3125550172 звонить ночью')).toBe(false);
    const s = 'Load 70000001 // Order S100001 // POD needed проверить';
    expect(cut(s)).toEqual(['Load 70000001 // Order S100001 // POD needed']);
    expect(cut(s, [])).toHaveLength(1); // the AI overlooked it: the rule still marks it
    expect(cut(s, ['Load 70000001 // Order S100001 // POD needed'])).toHaveLength(1);
  });
  const BREAK = 'Order P100001 // Truck 401 // Roe Poe, Richard // Trailer W10001 (Loaded) // Flat tire // Springfield, IL';
  it('a breakdown goes to the city and the state; own words behind a dash or in Russian stay out', () => {
    for (const own of ['', ' - ждём сервис', ' -waiting for service', ' ждём сервис', ' driver at TA', ' - спросить // потом ещё раз']) {
      expect(cut(`Следить: ${BREAK}${own}`)).toEqual([BREAK]);
      expect(needsAi(`Следить: ${BREAK}${own}`)).toBe(false);
    }
    expect(cut(`${BREAK} - ок, ${SUBJ} и ещё`)).toEqual([BREAK, SUBJ]);
    expect(cut('Load 70000001 // Order 5 - partial // Truck 9 // Load Status Update')).toHaveLength(1);
    expect(cut('Order P100001 // Truck 401 // Roe, Al // POD needed - call broker')).toEqual(['Order P100001 // Truck 401 // Roe, Al // POD needed']);
  });
  it('the AI cannot stop before the last part, it may only shorten that', () => {
    expect(cut(BREAK, ['Order P100001 // Truck 401 // Roe Poe, Richard // Trailer W10001 (Loaded)'])).toEqual([BREAK]);
    const long = 'Order P100001 // Truck 401 // POD needed please call the broker back';
    expect(needsAi(long)).toBe(true);
    expect(cut(long)).toEqual([long]);
    expect(cut(long, ['Order P100001 // Truck 401 // POD needed'])).toEqual(['Order P100001 // Truck 401 // POD needed']);
    expect(cut(long, ['Order P100001 // Truck 401'])).toEqual([long]);
  });
  it('what is marked by hand wins, also after somebody else has changed the line', () => {
    const text = `${BREAK} call`, end = BREAK.indexOf(' // Flat');
    const runs = [{ s: text.slice(0, end), f: 'm', by: 'danu' }, { s: text.slice(end), by: 'danu' }];
    const by = (r: R[]) => subjectSpans(textOf(r), [BREAK], r).map(([a, b]: number[]) => textOf(r).slice(a, b));
    expect(by(runs)).toEqual([text.slice(0, end)]);
    const plain = [{ s: text, by: 'danu' }];
    const ion = mergeRuns(plain, plain, [{ s: 'Срочно: ', by: 'ion' }, ...plain], 'ion', () => true);
    expect(by(mergeRuns(ion, plain, runs, 'olga', () => true))).toEqual([text.slice(0, end)]);
    expect(by([{ s: text, f: 'n', by: 'danu' }])).toEqual([]);
  });
  it('every subject of the book is found whole, whatever stands around it', () => {
    const all = Object.values(SUBJECT_BOOK).flat();
    expect(all.length).toBeGreaterThan(30);
    for (const s of all) for (const t of [s, `Следить: ${s} - ждём ответ`, `ответить на ${s} до 9 утра`, `${s} - call the broker`, `Re: ${s}`]) {
      expect(cut(t)).toEqual([s]);
      expect(needsAi(t)).toBe(false);
    }
  });
  it("a broker's subject begins with his words, our own thread with its numbers", () => {
    const l = 'Load #70000003 // Order #S100003', ours = 'Load 70000003 // Order S100003 // Truck 400003 Poe, Ann';
    expect(cut(`Status Update Request // ${l} и CANCELLED LOAD - ${l}`)).toEqual([`Status Update Request // ${l}`, `CANCELLED LOAD - ${l}`]);
    expect(cut(`call the broker about Status Update Request // ${l}`)).toEqual([`Status Update Request // ${l}`]);
    expect(cut(`Echo Global Logistics - Status Update Request // ${l}`)).toEqual([`Echo Global Logistics - Status Update Request // ${l}`]);
    expect(cut(`ответить на status update request // ${l}`)).toEqual([`status update request // ${l}`]);
    for (const own of ['Срочно', 'Check', 'Urgent']) expect(cut(`${own} - ${ours} // Load Status Update`)).toEqual([`${ours} // Load Status Update`]);
    expect(cut(`${ours} // Detention Request call the broker back`)).toEqual([`${ours} // Detention Request`]);
    expect(cut(`${l} call the broker back in the morning`)).toEqual([l]);
  });
  it('a doubtful beginning: the short one until the AI says more', () => {
    const l = 'Load #70000003 // Order #S100003';
    expect(needsAi(`TQL - ${l}`)).toBe(true);
    expect(cut(`TQL - ${l}`)).toEqual([l]);
    expect(cut(`TQL - ${l}`, [`TQL - ${l}`])).toEqual([`TQL - ${l}`]);
    expect(cut(`Call Broker - ${l}`, [l])).toEqual([l]);
  });
  it('plain notes with a number stay plain', () => {
    for (const s of ['Load 70000003 - rate confirmation нужен', 'Truck 400003 is at the shop, load 70000003 late', 'позвонить по Load 70000003 в 6 утра', 'Project44 // спросить', 'Rate Con for Load 70000003 is wrong - ask']) expect(cut(s)).toEqual([]);
  });
  it('the AI answer counts only if it stands in the note letter for letter', () => {
    expect(cleanSubjects({ found: [{ note: 0, subject: 'PO 88121 - Dallas' }, { note: 0, subject: 'PO 99999 - Dallas' }, { note: 7, subject: 'PO 88121 - Dallas' }] }, ['x PO 88121 - Dallas y'])).toEqual([['PO 88121 - Dallas']]);
  });
});

describe('a request made to keep the server busy', () => {
  it('comparing has one limit for the whole request; past it only the same start and end are matched', () => {
    const room = { n: 20 };
    expect(match('xabcdy', 'xdabcy', room)).toEqual([0, -1, 1, 2, 3, 5]);
    expect(room.n).toBe(4);
    expect(match('xabcdy', 'xdabcy', room)).toEqual([0, -1, -1, -1, -1, 5]);
  });
  it('what others hid stays even when the limit is reached', () => {
    const cur: R[] = [{ s: 'abcd', by: 'ion' }, { s: 'тайна', by: 'olga', w: 'danu', o: 'olga' }, { s: 'efgh', by: 'ion' }];
    const r = mergeRuns(cur, [{ s: 'abcdefgh', by: 'ion' }], [{ s: 'hgfedcba', by: 'boris' }], 'boris', no, false, { n: 0 });
    expect(r.filter((x: R) => x.w)).toEqual([cur[1]]);
    expect(textOf(r.filter((x: R) => !x.w))).toBe('hgfedcba');
  });
});

describe('/api/lists', () => {
  const ORIGIN = 'https://hos.example.com', NOW = 1_800_000_000_000;
  const ENV: Record<string, string> = {
    GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's', AUTH_SECRET: 'x'.repeat(40), AUTH_ORIGIN: ORIGIN, GEMINI_API_KEY: 'k',
    ALLOWED_EMAILS: 'a@example.com,b@example.com,c@example.com', TEAM_NAMES: 'danu=a@example.com, Olga = B@example.com',
  };
  const hdr = (mail: string) => ({ 'sec-fetch-site': 'same-origin', origin: ORIGIN, 'content-type': 'application/json', cookie: `__Host-hos_s=${seal({ e: mail, x: NOW + 1e10 }, authConfig(ENV).secret)}` });
  const call = async (h: any, body: any, headers: any, now = NOW, method = 'POST') => {
    const res = { statusCode: 0, body: '', setHeader() {}, end(b?: string) { this.body = b ?? ''; } };
    await h({ method, headers, body, socket: {} }, res, now);
    return { status: res.statusCode, ...JSON.parse(res.body || '{}') };
  };
  const set = (id: string, runs: R[]) => ({ k: 'set', id, after: null, t: 'p', base: null, runs });

  it('the door: method, origin, sign-in, settings', async () => {
    const h = makeLists(ENV, fetch, memoryStore());
    expect((await call(h, {}, hdr('a@example.com'), NOW, 'GET')).status).toBe(405);
    expect((await call(h, { a: 'index' }, { ...hdr('a@example.com'), 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await call(h, { a: 'index' }, { ...hdr('a@example.com'), cookie: '' })).status).toBe(401);
    expect((await call(h, { a: 'index' }, hdr('z@example.com'))).status).toBe(401);
    expect((await call(makeLists(ENV), { a: 'index' }, hdr('a@example.com'))).error).toBe('store-off');
    // on Vercel nobody can say who they are by a header
    expect((await call(makeLists({ LISTS_LOCAL: '1', ...ENV }, fetch, memoryStore()), { a: 'index' }, { ...hdr('a@example.com'), cookie: '', 'x-local-person': 'olga' })).status).toBe(401);
    expect((await call(makeLists({}, fetch, memoryStore()), { a: 'index' }, { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' })).status).toBe(503);
    expect(personOf('c@example.com', ENV.TEAM_NAMES)).toBe('x:c');
  });
  it('two allowed e-mails that begin the same are two people: no way into the private list of the other', async () => {
    const env = { ...ENV, ALLOWED_EMAILS: 'ann@one.example,ann@two.example,a@example.com' }, h = makeLists(env, fetch, memoryStore());
    const [one, two] = ['ann@one.example', 'ann@two.example'].map(hdr), id = 'list001';
    const r = await call(h, { a: 'save', id, fresh: true, w: ['danu'], ops: [set('aaaaaa', [{ s: 'тайна', by: 'x' }])] }, one);
    expect(r.me).toMatch(/^x:ann:[\w-]{6}$/);
    for (const a of ['get', 'del', 'pin']) expect((await call(h, { a, id }, two)).status).toBe(404);
    expect((await call(h, { a: 'index' }, two)).lists).toEqual([]);
    expect((await call(h, { a: 'get', id }, one)).list.blocks[0].r).toEqual([{ s: 'тайна', by: r.me }]);
  });
  it('too much in one request: refused by what arrived, not only by what the header says', async () => {
    const h = makeLists(ENV, fetch, memoryStore()), big = { a: 'index', pad: 'x'.repeat(700_000) };
    expect((await call(h, big, hdr('a@example.com'))).status).toBe(413);
    expect((await call(h, { a: 'index' }, { ...hdr('a@example.com'), 'content-length': '700000' })).status).toBe(413);
  });
  it('without a sign-in: never on Vercel, and never the real database', async () => {
    const local = { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
    const env = { LISTS_LOCAL: '1', AUTH_SECRET: 'x'.repeat(40), KV_REST_API_URL: 'https://db.example.com', KV_REST_API_TOKEN: 't' };
    const asked: string[] = [], spy = (async (u: string) => { asked.push(u); return new Response('{"result":[]}'); }) as any;
    expect((await call(makeLists(env, spy), { a: 'index' }, local)).lists).toEqual([]);
    expect(asked).toEqual([]);
    expect((await call(makeLists({ ...env, VERCEL: '1' }, spy), { a: 'index' }, local)).status).toBe(503);
  });
  it('Danu writes, Olga sees the hidden line, the third one does not; no e-mail leaves the server', async () => {
    const h = makeLists(ENV, fetch, memoryStore());
    const r = await call(h, { a: 'save', id: 'list001', fresh: true, ops: [set('aaaaaa', [{ s: 'всем', by: 'danu' }]), { ...set('bbbbbb', [{ s: 'ей', by: 'danu', w: 'olga' }]), after: 'aaaaaa' }] }, hdr('a@example.com'));
    expect([r.status, r.me, r.list.by, r.list.blocks.length]).toEqual([200, 'danu', 'danu', 2]);
    expect((await call(h, { a: 'get', id: 'list001' }, hdr('b@example.com'))).list.blocks).toHaveLength(2);
    const third = await call(h, { a: 'get', id: 'list001' }, hdr('c@example.com'));
    expect(third.list.blocks.map((b: any) => b.r[0].s)).toEqual(['всем']);
    expect(JSON.stringify(third)).not.toMatch(/example\.com|"ей"/);
    expect((await call(h, { a: 'get', id: 'list001', rev: 1 }, hdr('b@example.com'))).same).toBe(true);
    expect((await call(h, { a: 'index' }, hdr('c@example.com'))).lists[0]).toMatchObject({ title: 'всем', people: ['danu'] });
  });
  it('a list for chosen people: for the rest it does not exist, in no answer', async () => {
    const h = makeLists(ENV, (() => { throw new Error('nothing may go to the AI'); }) as any, memoryStore());
    const [a, b, c] = ['a', 'b', 'c'].map((x) => hdr(`${x}@example.com`)), id = 'list001';
    const r = await call(h, { a: 'save', id, fresh: true, w: ['olga'], ops: [set('aaaaaa', [{ s: 'PO 88121 - Dallas - POD needed', by: 'danu' }])] }, a);
    expect([r.status, r.list.by, r.list.w]).toEqual([200, 'danu', ['olga']]);
    expect((await call(h, { a: 'index' }, b)).lists[0]).toMatchObject({ by: 'danu', w: ['olga'] });
    expect((await call(h, { a: 'get', id }, b)).list.w).toEqual(['olga']);
    expect((await call(h, { a: 'index' }, c)).lists).toEqual([]);
    for (const body of [{ a: 'get', id }, { a: 'get', id, rev: 1 }, { a: 'save', id, ops: [] }, { a: 'save', id, fresh: true, w: [], ops: [set('bbbbbb', [{ s: 'x', by: 'ion' }])] }, { a: 'subjects', id, blocks: ['aaaaaa'] }]) {
      const x = await call(h, body, c);
      expect([x.status, x.error, Object.keys(x).length]).toEqual([404, 'gone', 2]);
    }
    // Olga writes in it, but does not choose the people; the text is not for the AI
    expect((await call(h, { a: 'save', id, ops: [set('cccccc', [{ s: 'вижу', by: 'olga' }])] }, b)).list).toMatchObject({ by: 'danu', w: ['olga'] });
    expect((await call(h, { a: 'save', id, w: [], ops: [] }, b)).error).toBe('owner');
    expect((await call(h, { a: 'subjects', id, blocks: ['aaaaaa'] }, a)).status).toBe(200);
    // its author opens it for everybody and closes it again
    expect((await call(h, { a: 'save', id, w: [], ops: [] }, a)).list.w).toEqual([]);
    expect((await call(h, { a: 'get', id }, c)).list.blocks).toHaveLength(2);
    await call(h, { a: 'save', id, w: ['ion'], ops: [] }, a);
    expect((await call(h, { a: 'get', id }, b)).status).toBe(404);
    // a strange request never makes it wider than asked
    for (const w of [['nobody'], 'olga', [1], ['x:c'], null]) expect((await call(h, { a: 'save', id, w, ops: [] }, a)).error).toBe('input');
    expect((await call(h, { a: 'save', id, w: ['danu'], ops: [] }, a)).list.w).toEqual(['danu']);
    expect((await call(h, { a: 'get', id }, b)).status).toBe(404);
  });
  it('the admin reads hidden text and every list, opens nothing to others, and nobody is told who it is', async () => {
    const h = makeLists({ ...ENV, TEAM_NAMES: `${ENV.TEAM_NAMES}, boris=c@example.com`, LISTS_ADMIN: 'boris' }, fetch, memoryStore());
    const [a, b, c] = ['a', 'b', 'c'].map((x) => hdr(`${x}@example.com`)), id = 'list001', two = 'list002';
    const secret = { s: 'тайна', by: 'danu', w: 'olga', o: 'danu' }, runs = [{ s: 'всем ', by: 'danu' }, secret, { s: ' конец', by: 'danu' }];
    await call(h, { a: 'save', id, fresh: true, ops: [set('aaaaaa', runs)] }, a);
    await call(h, { a: 'save', id: two, fresh: true, w: ['olga'], ops: [set('bbbbbb', [{ s: 'для Оли', by: 'danu' }])] }, a);
    const r = await call(h, { a: 'get', id }, c);
    expect(r.list.blocks[0].r).toEqual(runs); // from whom and for whom
    expect((await call(h, { a: 'index' }, c)).lists).toHaveLength(2);
    // he writes next to it: his letters stand where he put them, the hidden piece stays hidden
    const next = [runs[0], secret, { s: '! конец', by: 'danu' }];
    const w = await call(h, { a: 'save', id, ops: [{ ...set('aaaaaa', next), base: runs }] }, c);
    expect(w.list.blocks[0].r).toEqual([runs[0], secret, { s: '!', by: 'boris' }, { s: ' конец', by: 'danu' }]);
    // he can open neither the text nor the list
    const base = w.list.blocks[0].r, open = base.map((x: R) => (x.w ? { s: x.s, by: x.by } : x));
    expect((await call(h, { a: 'save', id, ops: [{ ...set('aaaaaa', open), base }] }, c)).list.blocks[0].r[1]).toEqual(secret);
    expect((await call(h, { a: 'save', id: two, w: [], ops: [] }, c)).error).toBe('owner');
    // everybody knows that there is an admin, nobody hears who
    const seen = await call(h, { a: 'get', id }, b);
    expect([seen.adm, Object.keys(seen).sort().join()]).toEqual([true, 'adm,list,local,me,status,team']);
    expect((await call(makeLists(ENV, fetch, memoryStore()), { a: 'index' }, a)).adm).toBe(false);
    // without the setting the same person sees nothing of it
    const plain = makeLists({ ...ENV, TEAM_NAMES: `${ENV.TEAM_NAMES}, boris=c@example.com`, LISTS_ADMIN: 'x:c' }, fetch, memoryStore());
    await call(plain, { a: 'save', id, fresh: true, ops: [set('aaaaaa', runs)] }, a);
    expect(JSON.stringify(await call(plain, { a: 'get', id }, c))).not.toMatch(/тайна/);
  });
  it('pin: on top for everybody; delete: only by the one who started it', async () => {
    const h = makeLists(ENV, fetch, memoryStore());
    const [a, b, c] = ['a', 'b', 'c'].map((x) => hdr(`${x}@example.com`)), top = async (who: any) => (await call(h, { a: 'index' }, who, NOW + 5000)).lists.map((l: any) => [l.id, l.pin]);
    await call(h, { a: 'save', id: 'list001', fresh: true, ops: [set('aaaaaa', [{ s: 'x', by: 'danu' }])] }, a);
    await call(h, { a: 'save', id: 'list002', fresh: true, w: ['olga'], ops: [set('aaaaaa', [{ s: 'y', by: 'danu' }])] }, a, NOW + 1000);
    expect((await call(h, { a: 'pin', id: 'list001', on: true }, b)).status).toBe(200);
    expect(await top(a)).toEqual([['list001', true], ['list002', false]]);
    await call(h, { a: 'pin', id: 'list001', on: false }, a);
    expect(await top(b)).toEqual([['list002', false], ['list001', false]]);
    expect((await call(h, { a: 'pin', id: 'list002', on: true }, c)).error).toBe('gone'); // it does not exist for him
    expect((await call(h, { a: 'del', id: 'list002' }, c)).error).toBe('gone');
    expect((await call(h, { a: 'del', id: 'list002' }, b)).error).toBe('owner');
    expect((await call(h, { a: 'del', id: 'list002' }, a)).status).toBe(200);
    expect(await top(a)).toEqual([['list001', false]]);
    expect((await call(h, { a: 'save', id: 'list002', ops: [set('bbbbbb', [{ s: 'z', by: 'olga' }])] }, b)).error).toBe('gone'); // late letters do not bring it back
  });
  it('a week later the list is gone', async () => {
    const h = makeLists(ENV, fetch, memoryStore());
    await call(h, { a: 'save', id: 'list001', fresh: true, ops: [set('aaaaaa', [{ s: 'x', by: 'danu' }])] }, hdr('a@example.com'));
    expect((await call(h, { a: 'index' }, hdr('a@example.com'), NOW + WEEK_MS - 1)).lists).toHaveLength(1);
    expect((await call(h, { a: 'index' }, hdr('a@example.com'), NOW + WEEK_MS + 1)).lists).toHaveLength(0);
    expect((await call(h, { a: 'save', id: 'list001', ops: [] }, hdr('a@example.com'), NOW + WEEK_MS + 1)).status).toBe(404);
  });
  it('saves at the same moment both count', async () => {
    const h = makeLists(ENV, fetch, memoryStore());
    await call(h, { a: 'save', id: 'list001', fresh: true, ops: [set('aaaaaa', [{ s: 'x', by: 'danu' }])] }, hdr('a@example.com'));
    await Promise.all(['bbbbbb', 'cccccc', 'dddddd'].map((id, i) => call(h, { a: 'save', id: 'list001', ops: [set(id, [{ s: id, by: 'danu' }])] }, hdr(['a', 'b', 'c'][i] + '@example.com'))));
    expect((await call(h, { a: 'get', id: 'list001' }, hdr('a@example.com'))).list.blocks).toHaveLength(4);
  });
  it('the AI gets only open lines it is needed for, and its marks reach everyone', async () => {
    const sent: string[] = [];
    const ai = (async (_u: string, init: any) => { sent.push(init.body); return new Response(JSON.stringify({ steps: [{ type: 'model_output', content: [{ type: 'text', text: JSON.stringify({ found: [{ note: 0, subject: 'PO 88121 - Dallas - POD' }] }) }] }] })); }) as any;
    const h = makeLists(ENV, ai, memoryStore());
    const ops = [set('aaaaaa', [{ s: 'смотри PO 88121 - Dallas - POD до утра', by: 'danu' }]), set('bbbbbb', [{ s: 'тайный PO 77777 - X', by: 'danu', w: 'olga' }]), set('cccccc', [{ s: SUBJ, by: 'danu' }])];
    await call(h, { a: 'save', id: 'list001', fresh: true, ops }, hdr('a@example.com'));
    const r = await call(h, { a: 'subjects', id: 'list001', blocks: ['aaaaaa', 'bbbbbb', 'cccccc'] }, hdr('a@example.com'));
    expect(r.list.blocks.find((b: any) => b.id === 'aaaaaa').m).toEqual(['PO 88121 - Dallas - POD']);
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toMatch(/77777|70000001/);
    await call(h, { a: 'subjects', id: 'list001', blocks: ['aaaaaa'] }, hdr('b@example.com'));
    expect(sent).toHaveLength(1); // the same line is not asked twice
  });
  it('the database holds nothing readable', async () => {
    const seen: string[] = [];
    const f = (async (_u: string, init: any) => { seen.push(init.body); return new Response(JSON.stringify({ result: 1 })); }) as any;
    const st = redisStore({ url: 'https://db.example.com', token: 't' }, 'x'.repeat(40), f);
    expect(await st.put({ id: 'list001', rev: 1, blocks: [line('aaaaaa', [{ s: SUBJ, by: 'danu' }])] }, 0, 5)).toBe(true);
    expect(seen[0]).not.toMatch(/70000001|Doe|danu/);
    const box = sealer('x'.repeat(40)), l = box.lock('list001', { a: 1 });
    expect([box.open('list001', l), box.open('list002', l), sealer('y'.repeat(40)).open('list001', l)]).toEqual([{ a: 1 }, null, null]);
    expect(storeEnv({ KV_REST_API_URL: 'http://x.com', KV_REST_API_TOKEN: 't' })).toBeNull();
  });
});

describe('styles', () => {
  // the menu loads all pages at once, so a name used twice spoils the other page (it did: .grip, the sheet of the phone calculator)
  it('the list and the menu do not restyle the calculator', () => {
    const names = (css: string) => new Set([...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{/g)].flatMap((m) => m[1].split(',')).flatMap((x) => /^\s*\.([\w-]+)/.exec(x)?.[1] ?? []));
    const read = (f: string) => names(readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')), calc = read('styles.css');
    expect(calc.has('grip')).toBe(true);
    for (const f of ['lists/lists.css', 'home.css']) expect([...read(f)].filter((x) => calc.has(x))).toEqual([]);
  });
});
