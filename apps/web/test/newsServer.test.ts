import { describe, expect, it } from 'vitest';
// @ts-ignore plain JS modules
import { authConfig, seal } from '../../../api/_lib/auth.mjs';
// @ts-ignore plain JS modules
import { adminOf, markOf } from '../../../api/_lib/door.mjs';
// @ts-ignore plain JS modules
import { memoryNews, redisNews } from '../../../api/_lib/newsstore.mjs';
// @ts-ignore plain JS modules
import { cleanPost, makeNews, MAX_PIC, MAX_POSTS, MAX_TEXT, MAX_TITLE, pictureType, stamp } from '../../../api/news.mjs';

const ORIGIN = 'https://app.example.com', NOW = Date.parse('2026-12-30T10:15:20Z');
const ENV = {
  GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'cs', AUTH_SECRET: 's'.repeat(40), AUTH_ORIGIN: ORIGIN,
  ALLOWED_EMAILS: 'boss@example.com, b@example.com, bossy@example.com', TEAM_NAMES: 'boris=boss@example.com, olga=b@example.com', LISTS_ADMIN: 'boris',
};
const hdr = (mail: string) => ({ 'sec-fetch-site': 'same-origin', origin: ORIGIN, 'content-type': 'application/json', cookie: `__Host-hos_s=${seal({ e: mail, x: NOW + 1e10 }, authConfig(ENV).secret)}` });
const BOSS = hdr('boss@example.com'), OLGA = hdr('b@example.com');
async function call(h: any, body: any, headers: any, now = NOW, method = 'POST', url = '/api/news') {
  const out: any = { status: 0, head: {}, body: null };
  const text = body === undefined ? '' : JSON.stringify(body);
  const req = { method, url, headers: { ...headers, 'content-length': String(Buffer.byteLength(text)) }, async* [Symbol.asyncIterator]() { yield Buffer.from(text); } };
  const res = { set statusCode(v: number) { out.status = v; }, setHeader: (k: string, v: any) => { out.head[k] = v; }, end: (b?: any) => { out.body = b; } };
  await h(req, res, now);
  return typeof out.body === 'string' && out.body.startsWith('{') ? { ...out, ...JSON.parse(out.body), status: out.status } : out;
}
const post = (t: string, x = 'текст', p?: any) => ({ t, x, ...(p ? { p } : {}) });
const webp = (n = 200) => { const b = Buffer.alloc(n, 7); b.write('RIFF', 0, 'latin1'); b.write('WEBPVP8 ', 8, 'latin1'); return b; };

/** Upstash as its documentation describes it: one command or /multi-exec, the answer is {result} or a list of them. */
function fakeRedis() {
  const hash = new Map<string, Map<string, string>>(), keys = new Map<string, { v: string; until: number }>(), sent: string[] = [];
  let now = 0;
  const live = (k: string) => { const e = keys.get(k); if (e && e.until <= now) keys.delete(k); return keys.get(k); };
  const run = (c: any[]): any => {
    const [cmd, k, ...a] = c.map(String), h = hash.get(k) ?? new Map<string, string>();
    if (cmd === 'HGET') return h.get(a[0]) ?? null;
    if (cmd === 'HGETALL') return [...h].flat();
    if (cmd === 'HSET') { hash.set(k, h.set(a[0], a[1])); return 1; }
    if (cmd === 'HDEL') return Number(h.delete(a[0]));
    if (cmd === 'SET') { keys.set(k, { v: a[0], until: a[1] === 'PX' ? now + Number(a[2]) : Infinity }); return 'OK'; }
    if (cmd === 'GET') return live(k)?.v ?? null;
    if (cmd === 'EXISTS') return [k, ...a].filter((x) => live(x)).length;
    if (cmd === 'PERSIST') { const e = live(k); if (e) e.until = Infinity; return e ? 1 : 0; }
    if (cmd === 'PEXPIRE') { const e = live(k); if (e) e.until = now + Number(a[0]); return e ? 1 : 0; }
    throw new Error(`the test database does not know ${cmd}`);
  };
  const f = (async (url: string, init: any) => {
    expect(init.headers.authorization).toBe('Bearer t');
    sent.push(init.body);
    const body = JSON.parse(init.body);
    return new Response(JSON.stringify(url.endsWith('/multi-exec') ? body.map((c: any) => ({ result: run(c) })) : { result: run(body) }));
  }) as any;
  return { f, sent, at: (t: number) => { now = t; }, keys };
}
const DB = { KV_REST_API_URL: 'https://db.example.com', KV_REST_API_TOKEN: 't' };

describe('/api/news: who may do what', () => {
  it('everybody signed in reads, one person writes, and nobody is told who it is', async () => {
    const h = makeNews(ENV, fetch, memoryNews());
    expect(await call(h, { a: 'feed' }, OLGA)).toMatchObject({ status: 200, edit: false, posts: {} });
    expect((await call(h, { a: 'feed' }, BOSS)).edit).toBe(true);
    const own = await call(h, { a: 'save', id: 'new.abc123', post: post('Привет') }, BOSS);
    const real = await call(h, { a: 'pic', d: webp().toString('base64') }, BOSS);
    const all: any[] = [{ a: 'save', id: 'new.zzz999', post: post('x') }, { a: 'save', id: '2026-12-29.2', post: post('x') }, { a: 'save', id: own.id, post: post('x') }, { a: 'del', id: own.id }, { a: 'del', id: '2026-12-29.2' }, { a: 'reset', id: own.id }, { a: 'pic', d: webp().toString('base64') }];
    // an address that begins the same is somebody else; so is a reader who calls himself the boss
    for (const who of [OLGA, hdr('bossy@example.com'), { ...OLGA, 'x-local-person': 'boris' }]) for (const a of all) expect([a.a, (await call(h, a, who)).status]).toEqual([a.a, 403]);
    const seen = await call(h, { a: 'feed' }, OLGA);
    expect(seen.posts).toEqual({ [own.id]: { t: 'Привет', x: 'текст' } });
    expect(JSON.stringify(seen)).not.toMatch(/boris|boss|@/);
    expect((await call(h, undefined, OLGA, NOW, 'GET', `/api/news?pic=${real.id}`)).status).toBe(200);
  });
  it('the door: signed in, from our own page, by the right method', async () => {
    const h = makeNews(ENV, fetch, memoryNews()), save = { a: 'save', id: 'new.abc123', post: post('x') };
    expect((await call(h, save, { ...BOSS, cookie: '' })).status).toBe(401);
    expect((await call(h, save, hdr('gone@example.com'))).status).toBe(401);
    expect((await call(h, save, { ...BOSS, origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await call(h, save, { cookie: BOSS.cookie, 'content-type': 'application/json' })).status).toBe(403);
    expect((await call(h, save, { ...BOSS, 'content-type': 'text/plain' })).status).toBe(415);
    expect((await call(h, save, BOSS, NOW, 'PUT')).status).toBe(405);
    expect((await call(h, undefined, { 'sec-fetch-site': 'same-origin' }, NOW, 'GET', '/api/news?pic=aaaaaaaaaaaaaaaa')).status).toBe(401);
    expect((await call(h, undefined, { ...BOSS, 'sec-fetch-site': 'cross-site' }, NOW, 'GET', '/api/news?pic=aaaaaaaaaaaaaaaa')).status).toBe(403);
    expect((await call(makeNews({}, fetch, memoryNews()), save, BOSS)).status).toBe(503);
    expect((await call(makeNews(ENV), { a: 'feed' }, BOSS)).error).toBe('store-off');
  });
  it('a site without an admin says so, and nobody writes', async () => {
    for (const LISTS_ADMIN of ['', undefined, 'x:boss', 'ion', 'gone@example.com']) {
      const h = makeNews({ ...ENV, LISTS_ADMIN }, fetch, memoryNews()), seen = await call(h, { a: 'feed' }, BOSS);
      expect([LISTS_ADMIN, seen.edit, seen.adm, (await call(h, { a: 'save', id: 'new.abc123', post: post('x') }, BOSS)).status]).toEqual([LISTS_ADMIN, false, false, 403]);
    }
  });
  it('LISTS_ADMIN is a name or a whole e-mail; an e-mail works for somebody without a name too', async () => {
    for (const more of [{ LISTS_ADMIN: ' Boris ' }, { LISTS_ADMIN: 'Boss@Example.com' }, { LISTS_ADMIN: 'boss@example.com', TEAM_NAMES: '' }]) {
      const h = makeNews({ ...ENV, ...more }, fetch, memoryNews());
      expect([more, ...await Promise.all([BOSS, OLGA, hdr('bossy@example.com')].map(async (w) => (await call(h, { a: 'feed' }, w)).edit))]).toEqual([more, true, false, false]);
    }
  });
  it('without LISTS_ADMIN the admin is known by a mark of the e-mail, made with a key of the site', () => {
    const G = 'g'.repeat(35), M = 'm'.repeat(39), env = { TEAM_NAMES: ENV.TEAM_NAMES, GOOGLE_CLIENT_SECRET: G, GEMINI_API_KEY: M }, all = authConfig(ENV).allowed;
    const marks = { GOOGLE_CLIENT_SECRET: markOf(G, 'boss@example.com'), GEMINI_API_KEY: markOf(M, 'boss@example.com') };
    expect(adminOf(env, all, marks)).toBe('boris');
    expect(adminOf({ ...env, TEAM_NAMES: '' }, all, marks)).toBe('x:boss');
    expect(adminOf({ ...env, GOOGLE_CLIENT_SECRET: 'n'.repeat(35) }, all, marks)).toBe('boris'); // one key was replaced
    expect(adminOf({ ...env, GEMINI_API_KEY: undefined }, all, marks)).toBe('boris');
    expect(adminOf({ ...env, LISTS_ADMIN: 'olga' }, all, marks)).toBe('olga'); // the setting goes first
    // no key, both keys other ones, somebody who may not sign in, the marks of the real site with made-up keys
    for (const [e, a, m] of [[{ TEAM_NAMES: ENV.TEAM_NAMES }, all, marks], [{ ...env, GOOGLE_CLIENT_SECRET: M, GEMINI_API_KEY: G }, all, marks], [env, ['b@example.com'], marks], [env, all, undefined]] as const) expect(adminOf(e, a, m)).toBe('');
    expect(new Set(['boss@example.com', 'b@example.com'].flatMap((e) => [markOf(G, e), markOf(M, e)])).size).toBe(4);
  });
  it('when the database does not answer, only the editor is told that it is about editing', async () => {
    const dead = (async () => { throw new Error('net'); }) as any;
    for (const [env, f, status, error] of [[{ ...ENV, ...DB }, dead, 502, 'store'], [ENV, fetch, 503, 'store-off']] as const) {
      const h = makeNews(env, f);
      for (const [who, edit] of [[BOSS, true], [OLGA, false]] as const) expect(await call(h, { a: 'feed' }, who)).toMatchObject({ status, error, edit });
    }
  });
  it('the page says who it is only on the dev server of this computer', async () => {
    const me = { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', 'x-local-person': 'boris' }, env = { LISTS_LOCAL: '1', LISTS_ADMIN: 'boris' };
    expect(await call(makeNews(env), { a: 'feed' }, me)).toMatchObject({ edit: true, me: 'boris' });
    expect((await call(makeNews({ ...env, VERCEL: '1' }), { a: 'feed' }, me)).status).toBe(503);
    expect((await call(makeNews({ ...ENV, ...env }, fetch, memoryNews()), { a: 'feed' }, me)).status).toBe(401);
  });
});

describe('/api/news: the posts', () => {
  it('a change is seen by the next question, and only then the posts are sent again', async () => {
    const h = makeNews(ENV, fetch, memoryNews());
    const one = await call(h, { a: 'feed' }, OLGA);
    const saved = await call(h, { a: 'save', id: '2026-12-29.2', post: post('Новый заголовок', 'Раз\r\nдва', ['lights']) }, BOSS);
    const two = await call(h, { a: 'feed', rev: one.rev }, OLGA);
    expect(two.posts).toEqual({ '2026-12-29.2': { t: 'Новый заголовок', x: 'Раз\nдва', p: ['lights'] } });
    expect(two.rev).toBe(saved.rev);
    const three = await call(h, { a: 'feed', rev: two.rev }, OLGA);
    expect([three.same, three.posts]).toEqual([true, undefined]);
  });
  it('a new post gets the day and the time of Moldova; the same one sent twice stays one', async () => {
    expect([stamp(NOW), stamp(Date.parse('2026-07-01T21:05:09Z'))]).toEqual(['2026-12-30.t121520', '2026-07-02.t000509']);
    const h = makeNews(ENV, fetch, memoryNews());
    const a = await call(h, { a: 'save', id: 'new.abc123', post: post('Раз') }, BOSS);
    const b = await call(h, { a: 'save', id: 'new.abc123', post: post('Раз, два') }, BOSS, NOW + 5000);
    expect([a.id, b.id, Object.keys(b.posts)]).toEqual(['2026-12-30.t121520abc123', a.id, [a.id]]);
    expect(b.posts[a.id].t).toBe('Раз, два');
  });
  it('a deleted post of the code is only hidden and comes back; one of the site is gone and can be written again', async () => {
    const h = makeNews(ENV, fetch, memoryNews()), id = '2026-12-28.1';
    expect((await call(h, { a: 'del', id }, BOSS)).posts).toEqual({ [id]: { gone: 1 } });
    expect((await call(h, { a: 'reset', id }, BOSS)).posts).toEqual({});
    const own = await call(h, { a: 'save', id: 'new.abc123', post: post('Раз') }, BOSS);
    expect((await call(h, { a: 'del', id: own.id }, BOSS)).posts).toEqual({});
    expect((await call(h, { a: 'save', id: own.id, post: own.posts[own.id] }, BOSS)).posts).toEqual(own.posts);
  });
  it('takes only what a post may be', () => {
    expect(cleanPost({ t: '  Два \n слова\u0000 ', x: 'а  \n\n\n\nб\u2028в <b>г</b>' })).toEqual({ t: 'Два слова', x: 'а\n\nб в <b>г</b>' });
    const pic = { id: 'a'.repeat(16), w: 10, h: 10 };
    expect(cleanPost({ t: 'а', x: '', p: ['lights', { ...pic, src: 'https://evil.example/x.png' }] })).toEqual({ t: 'а', x: '', p: ['lights', pic] });
    const bad = [null, {}, { t: 'а' }, { t: '', x: 'б' }, { t: ' \n ', x: 'б' }, { t: 'а'.repeat(MAX_TITLE + 1), x: '' }, { t: 'а', x: 'б'.repeat(MAX_TEXT + 1) }, { t: 'а', x: '', p: 'lights' }, { t: 'а', x: '', p: ['../../x'] }, { t: 'а', x: '', p: ['a', 'a'] }, { t: 'а', x: '', p: ['a', 'b', 'c', 'd', 'e'] }, { t: 'а', x: '', p: [{ ...pic, id: 'short' }] }, { t: 'а', x: '', p: [{ ...pic, w: 1e9 }] }, { t: 'а', x: '', p: [{ ...pic, h: '10' }] }, { t: 'а', x: '', p: [null] }];
    for (const b of bad) expect([b, cleanPost(b)]).toEqual([b, null]);
  });
  it('refuses ids of a strange form and too many posts', async () => {
    const h = makeNews(ENV, fetch, memoryNews());
    for (const id of ['', 'rev', '__proto__', 'new.', 'new.ABC123', '2026-12-29', '2026-12-29.2/../x', { a: 1 }, null]) for (const a of ['save', 'del', 'reset']) expect([id, (await call(h, { a, id, post: post('x') }, BOSS)).status]).toEqual([id, 400]);
    const full = memoryNews();
    for (let i = 0; i < MAX_POSTS; i++) await full.set(`2026-12-29.t000000${String(i).padStart(6, '0')}`, post('x'), [], []);
    const g = makeNews(ENV, fetch, full);
    expect((await call(g, { a: 'save', id: 'new.abc123', post: post('x') }, BOSS)).error).toBe('full');
    expect((await call(g, { a: 'save', id: '2026-12-29.t000000000000', post: post('y') }, BOSS)).status).toBe(200); // the old ones can still be edited
  });
});

describe('/api/news: pictures', () => {
  it('only webp and jpeg by their first bytes, not too heavy; served as what they are', async () => {
    const h = makeNews(ENV, fetch, memoryNews()), up = (b: Buffer | string) => call(h, { a: 'pic', d: typeof b === 'string' ? b : b.toString('base64') }, BOSS);
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">${' '.repeat(80)}</svg>`), html = Buffer.from(`<html>${' '.repeat(80)}</html>`);
    for (const b of [svg, html, Buffer.alloc(0), Buffer.from('RIFF'), 'не base64', '']) expect((await up(b)).error).toBe('pic');
    expect((await up(webp(MAX_PIC + 1))).error).toBe('size');
    const { id } = await up(webp(MAX_PIC));
    const got = await call(h, undefined, OLGA, NOW, 'GET', `/api/news?pic=${id}`);
    expect([got.status, got.head['Content-Type'], got.head['X-Content-Type-Options'], got.body.length]).toEqual([200, 'image/webp', 'nosniff', MAX_PIC]);
    expect(got.head['Cache-Control']).toMatch(/^private/);
    for (const q of ['', '?pic=', '?pic=../../x', `?pic=${'b'.repeat(16)}`]) expect((await call(h, undefined, OLGA, NOW, 'GET', `/api/news${q}`)).status).toBe(404);
    expect(pictureType(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(80)]))).toBe('image/jpeg');
  });
  it('a post cannot point to a picture that is not there', async () => {
    const h = makeNews(ENV, fetch, memoryNews());
    expect((await call(h, { a: 'save', id: 'new.abc123', post: post('x', '', [{ id: 'c'.repeat(16), w: 1, h: 1 }]) }, BOSS)).error).toBe('pic');
  });
});

describe('the database of the posts', () => {
  it('holds nothing readable, keeps the pictures of the posts and lets the others go after a week', async () => {
    const r = fakeRedis(), h = makeNews({ ...ENV, ...DB }, r.f), week = 7 * 86_400_000;
    r.at(NOW);
    const up = async () => (await call(h, { a: 'pic', d: webp().toString('base64') }, BOSS)).id as string;
    const [one, two, three] = [await up(), await up(), await up()], pic = (id: string) => ({ id, w: 10, h: 10 });
    const own = await call(h, { a: 'save', id: 'new.abc123', post: post('Тайный заголовок', 'Тайный текст', [pic(one), pic(two)]) }, BOSS);
    expect(own.posts[own.id].p).toEqual([pic(one), pic(two)]);
    expect(r.sent.join('\n')).not.toMatch(/Тайный|RIFF|WEBP/);
    await call(h, { a: 'save', id: own.id, post: post('Т', '', [pic(two)]) }, BOSS);
    const alive = async () => { const out = []; for (const id of [one, two, three]) out.push((await call(h, undefined, OLGA, NOW, 'GET', `/api/news?pic=${id}`)).status === 200); return out; };
    expect(await alive()).toEqual([true, true, true]);
    r.at(NOW + week + 1);
    expect(await alive()).toEqual([false, true, false]); // taken out of the post; in it; never put into one
    await call(h, { a: 'del', id: own.id }, BOSS);
    expect(await alive()).toEqual([false, true, false]);
    // brought back in time: it stays
    await call(h, { a: 'save', id: own.id, post: post('Т', '', [pic(two)]) }, BOSS);
    r.at(NOW + 9 * week);
    expect(await alive()).toEqual([false, true, false]);
    // another secret reads nothing, and a sealed post cannot be put in the place of another one
    expect(await redisNews({ url: DB.KV_REST_API_URL, token: 't' }, 'z'.repeat(40), r.f).all()).toMatchObject({ posts: {} });
  });
  it('asks the database one small question while nothing changes', async () => {
    const r = fakeRedis(), h = makeNews({ ...ENV, ...DB }, r.f);
    const { rev } = await call(h, { a: 'save', id: 'new.abc123', post: post('x') }, BOSS);
    r.sent.length = 0;
    for (let i = 0; i < 3; i++) expect((await call(h, { a: 'feed', rev }, OLGA)).same).toBe(true);
    expect(r.sent).toEqual(Array(3).fill('["HGET","news:v1","rev"]'));
  });
  it('a database that fails is a plain error, not half an answer', async () => {
    for (const f of [async () => new Response('no', { status: 500 }), async () => new Response('{"error":"ERR"}'), async () => { throw new Error('net'); }, async (u: string) => new Response(u.endsWith('/multi-exec') ? '[{"result":1},{"error":"ERR"},{"result":[]}]' : '{"result":[]}')]) {
      const h = makeNews({ ...ENV, ...DB }, f as any);
      expect((await call(h, { a: 'save', id: 'new.abc123', post: post('x') }, BOSS)).status).toBe(502);
    }
  });
});
