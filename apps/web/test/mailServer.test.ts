import { beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-ignore plain JS modules
import { authConfig, callback, login, logout, MAIL_SCOPE, seal } from '../../../api/_lib/auth.mjs';
// @ts-ignore plain JS modules
import { LIMITS, makeMail } from '../../../api/mail.mjs';
import { fakeGmail, fillNight } from './fixtures/fakeGmail.mjs';

const ORIGIN = 'https://hos.example.com', ME = 'night@ourcarrier.example', NOW = Date.UTC(2026, 11, 31, 8, 30);
const ENV = { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'test-secret', AUTH_SECRET: 'x'.repeat(40), AUTH_ORIGIN: ORIGIN, ALLOWED_EMAILS: `${ME}, day@ourcarrier.example`, TEAM_NAMES: `danu=${ME}` };
const cfg = authConfig(ENV);
const session = (e: string) => `__Host-hos_s=${seal({ e, x: NOW + 1e9 }, cfg.secret)}`;
const own = { 'sec-fetch-site': 'same-origin', origin: ORIGIN, 'content-type': 'application/json' };

function mkRes() {
  return { statusCode: 0, body: '', headers: {} as Record<string, any>, setHeader(k: string, v: any) { this.headers[k.toLowerCase()] = v; }, end(b?: string) { this.body = b ?? ''; }, json() { return JSON.parse(this.body); } };
}
const cookies = (res: any): string[] => [].concat(res.headers['set-cookie'] ?? []);

let g: ReturnType<typeof fakeGmail>, T: Record<string, string>, mail: any, key: string;
/** Google's page and back again; the cookies are those of the browser. */
async function connect(who = ME, query = 'code=abc') {
  const out = mkRes(), back = mkRes();
  login({ method: 'GET', url: '/api/auth/login?for=mail', headers: { cookie: session(who) } }, out, cfg, NOW);
  const to = new URL(out.headers.location), state = cookies(out)[0].split(';')[0];
  await callback({ method: 'GET', url: `/api/auth/callback?${query}&state=${to.searchParams.get('state')}`, headers: { cookie: `${session(who)}; ${state}` } }, back, cfg, g.fetch, NOW);
  return { to, back, key: cookies(back).find((c) => c.startsWith('__Host-hos_m='))?.split(';')[0] ?? '' };
}
async function ask(body: unknown, { cookie = `${session(ME)}; ${key}`, headers = {}, now = NOW }: any = {}) {
  const res = mkRes();
  await mail({ method: 'POST', headers: { ...own, cookie, ...headers }, body, socket: { remoteAddress: '10.0.0.1' } }, res, now);
  return { status: res.statusCode, j: res.json(), res };
}

beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  g = fakeGmail({ mail: ME, now: () => NOW }); T = fillNight(g, NOW); mail = makeMail(ENV, g.fetch);
  key = (await connect()).key; g.calls.length = 0;
});

describe('connecting the mailbox', () => {
  it('asks Google for the mail of the one who is signed in, with a key that lasts', async () => {
    const { to, back } = await connect();
    expect(to.searchParams.get('scope')).toBe(`openid email ${MAIL_SCOPE}`);
    expect(to.searchParams.get('access_type')).toBe('offline'); expect(to.searchParams.get('login_hint')).toBe(ME);
    expect(to.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/api/auth/callback`);
    expect(back.headers.location).toBe('/#mail');
    const c = cookies(back).find((x) => x.startsWith('__Host-hos_m='))!;
    expect(c).toMatch(/HttpOnly/); expect(c).toMatch(/Secure/); expect(c).toMatch(/SameSite=Lax/);
    // what is in the cookie cannot be read by the one who holds it
    expect(Buffer.from(c.split(';')[0].split('=').slice(1).join('='), 'base64').toString('latin1')).not.toContain('refresh-1');
    expect(cookies(back).some((x) => x.startsWith('__Host-hos_s='))).toBe(false); // the sign-in stays as it is
  });
  it('without a sign-in there is nothing to connect', () => {
    const r = mkRes();
    login({ method: 'GET', url: '/api/auth/login?for=mail', headers: {} }, r, cfg, NOW);
    expect(r.headers.location).toBe('/?mail=signin#mail');
  });
  it('another mailbox than one\'s own, a refusal and a permission left out are told apart', async () => {
    g.state.email = 'day@ourcarrier.example';
    expect((await connect()).back.headers.location).toBe('/?mail=other#mail');
    g.state.email = ME;
    expect((await connect(ME, 'error=access_denied')).back.headers.location).toBe('/?mail=refused#mail');
    g.state.scope = 'openid email';
    const r = await connect();
    expect(r.back.headers.location).toBe('/?mail=refused#mail'); expect(r.key).toBe('');
  });
  it('signing out forgets the mailbox too', () => {
    const r = mkRes();
    logout({ method: 'POST', headers: own }, r, cfg);
    expect(cookies(r).map((c) => c.split('=')[0])).toEqual(['__Host-hos_s', '__Host-hos_m']);
    expect(cookies(r).every((c) => c.includes('Max-Age=0'))).toBe(true);
  });
});

describe('the gate', () => {
  it('only the person themselves, only from our page', async () => {
    expect((await ask({ a: 'box' }, { cookie: key })).status).toBe(401);
    expect((await ask({ a: 'box' }, { headers: { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' } })).status).toBe(403);
    expect((await ask({ a: 'box' }, { headers: { 'content-type': 'text/plain' } })).status).toBe(415);
    expect((await ask({ a: 'send' })).status).toBe(400);
    expect((await ask({ a: 'open', id: '../profile' })).status).toBe(400);
    expect(g.calls).toEqual([]);
  });
  it('the key of one person opens nothing in the session of another', async () => {
    expect((await ask({ a: 'box' }, { cookie: `${session('day@ourcarrier.example')}; ${key}` })).j).toEqual({ on: false });
    expect((await ask({ a: 'box' }, { cookie: `${session(ME)}; ${key.slice(0, -8)}AAAAAAAA` })).j).toEqual({ on: false });
    expect((await ask({ a: 'box' }, { cookie: session(ME) })).j).toEqual({ on: false });
    expect(g.calls).toEqual([]);
  });
  it('too many questions wait', async () => {
    for (let i = 0; i < LIMITS.perUserMinute; i++) await ask({ a: 'x' });
    expect((await ask({ a: 'box' })).status).toBe(429);
  });
  it('a server without the sign-in has no mail', async () => {
    const res = mkRes();
    await makeMail({ LISTS_LOCAL: '1' }, g.fetch)({ method: 'POST', headers: own, body: { a: 'box' }, socket: {} }, res, NOW);
    expect([res.statusCode, res.json()]).toEqual([503, { error: 'auth-off' }]);
  });
});

describe('the mailbox', () => {
  it('every thread that has come in, the newest first, with who waits and for how long', async () => {
    const { j } = await ask({ a: 'box' });
    expect(j).toMatchObject({ on: true, me: 'danu', mail: ME, next: null });
    expect(j.threads.map((x: any) => x.id)).toEqual(['eta', 'track', 'chain', 'rate', 'flat', 'answered', 'pod', 'pay', 'parking'].map((k) => T[k]));
    const by = (k: string) => j.threads.find((x: any) => x.id === T[k]);
    const min = (k: string) => (by(k).wait ? Math.round((NOW - by(k).wait) / 60_000) : 0);
    expect(['eta', 'track', 'chain', 'rate', 'flat', 'answered', 'pod', 'pay', 'parking'].map(min)).toEqual([3, 12, 38, 71, 96, 0, 0, 0, 0]);
    expect(by('eta')).toMatchObject({ kind: 'ask', nums: { load: ['70000008'], order: ['S100008'], truck: ['400008'] }, unread: true, n: 3 });
    expect(by('chain')).toMatchObject({ way: ['Macon, GA', 'Mobile, AL'], added: 4, n: 5 });
    expect(by('flat').kind).toBe('bad'); expect(by('track').kind).toBe('track'); expect(by('rate').kind).toBe('rate');
  });
  it('asks Gmail for little: once per thread and once per letter that may need an answer', async () => {
    await ask({ a: 'box' });
    const n = (re: RegExp) => g.calls.filter((c) => re.test(c.path)).length;
    expect([n(/^\/threads$/), n(/^\/threads\/\w+$/), n(/^\/messages/), n(/token/)]).toEqual([1, 9, 8, 1]);
    g.calls.length = 0;
    await ask({ a: 'news', h: String(g.state.h) });
    expect(g.calls.map((c) => c.path)).toEqual(['/history']); // the key of the hour is remembered
  });
  it('news: a new letter, read in Gmail, my own draft', async () => {
    const { j } = await ask({ a: 'box' });
    expect((await ask({ a: 'news', h: j.h })).j).toEqual({ on: true, h: j.h });
    const id = g.add({ from: 'Dana <dana@northfield.example>', subject: 'Any update? Load 70000099', text: 'Any update?' });
    g.label(T.track, false);
    g.add({ from: ME, subject: 'x', text: 'draft', labels: ['DRAFT'] });
    const n = (await ask({ a: 'news', h: j.h })).j;
    expect(n.threads.map((x: any) => [x.id, x.unread]).sort()).toEqual([[id, true], [T.track, false]].sort());
    expect(Number(n.h)).toBeGreaterThan(Number(j.h));
    expect((await ask({ a: 'news', h: '5' })).j).toEqual({ on: true, again: true });
  });
  it('a thread put into the bin goes away', async () => {
    const { j } = await ask({ a: 'box' });
    const m = g.threads.get(T.pay)!.messages[0];
    g.label(T.pay, true); m.labelIds = ['TRASH'];
    expect((await ask({ a: 'news', h: j.h })).j.gone).toEqual([T.pay]);
  });
  it('older threads come page by page', async () => {
    for (let i = 0; i < 40; i++) g.add({ t: NOW - (1000 + i) * 60_000, from: 'a@b.example', subject: `n${i}`, text: 'x' });
    const a = (await ask({ a: 'box' })).j, b = (await ask({ a: 'box', page: a.next })).j;
    expect([a.threads.length, b.threads.length, b.next]).toEqual([30, 19, null]);
  });
});

describe('one thread', () => {
  it('the chain by dates, what is asked, since when I am in it; opened here = read in Gmail', async () => {
    const { j } = await ask({ a: 'open', id: T.chain, read: true });
    expect(j.chain.map((e: any) => [e.n, e.quoted])).toEqual([['Day Desk', true], ['Priya Nolan', true], ['Day Desk', true], ['Carl Webb', true], ['Priya Nolan', false]]);
    expect(j.added.n).toBe(4);
    expect(j.asks.map((x: any) => [x.n, x.s])).toEqual([['Carl Webb', 'Please make sure the carrier knows.'], ['Priya Nolan', 'Can you confirm he will make it, and send his trailer number for the gate?']]);
    expect(j.chain.at(-1).foot).toContain('555-0142'); expect(j.chain.at(-1).text).not.toContain('confidential');
    expect(j.line.unread).toBe(false);
    expect(g.threads.get(T.chain)!.messages[0].labelIds).toEqual(['INBOX']);
  });
  it('only looking does not mark it; a mark that failed is not claimed', async () => {
    expect((await ask({ a: 'open', id: T.track })).j.line.unread).toBe(true);
    expect(g.calls.some((c) => c.method === 'POST' && c.path.includes('modify'))).toBe(false);
    const real = g.fetch;
    const m = makeMail(ENV, async (u: any, i: any) => (String(u).includes('/modify') ? new Response('{"error":{"code":403}}', { status: 403 }) : real(u, i)));
    const res = mkRes();
    await m({ method: 'POST', headers: { ...own, cookie: `${session(ME)}; ${key}` }, body: { a: 'open', id: T.track, read: true }, socket: {} }, res, NOW);
    expect(res.json().line.unread).toBe(true);
  });
  it('the site never sends, deletes or changes anything else', async () => {
    await ask({ a: 'box' }); for (const id of Object.values(T)) await ask({ a: 'open', id, read: true });
    expect([...new Set(g.calls.filter((c) => c.method !== 'GET').map((c) => c.path.replace(/\/threads\/\w+/, '/threads/*')))]).toEqual(['/token', '/threads/*/modify']);
  });
  it('files by name, HTML only as text', async () => {
    const id = g.add({ from: 'a@b.example', subject: 'x', html: '<p>Hi <b onclick="x()">there</b><script>alert(1)</script><img src=x onerror=alert(1)></p>', files: [['POD.pdf', 'application/pdf', 5000]] });
    const { j } = await ask({ a: 'open', id });
    expect(j.chain[0]).toMatchObject({ text: 'Hi there', files: [{ n: 'POD.pdf', s: 5000 }] });
  });
});

describe('when Google says no', () => {
  const fails = (status: number, error: object, times = 99) => { g.state.fail = { status, body: { error }, times }; };
  it('says in one word what is missing', async () => {
    fails(403, { code: 403, status: 'PERMISSION_DENIED', errors: [{ reason: 'accessNotConfigured' }], details: [{ reason: 'SERVICE_DISABLED' }] });
    expect(await ask({ a: 'box' })).toMatchObject({ status: 503, j: { error: 'api-off' } });
    fails(403, { code: 403, status: 'PERMISSION_DENIED', errors: [{ reason: 'domainPolicy' }] });
    expect(await ask({ a: 'box' })).toMatchObject({ status: 503, j: { error: 'blocked' } });
  });
  it('too many at once: a short pause, then all of them', async () => {
    fails(429, { code: 429 }, 3);
    expect((await ask({ a: 'box' })).j.threads).toHaveLength(9);
  });
  it('access taken back or a new password: the dead key is thrown away, connect again', async () => {
    g.state.dead = true;
    const r = await ask({ a: 'box' });
    expect(r.j).toEqual({ on: false, why: 'again' }); expect(cookies(r.res)[0]).toMatch(/^__Host-hos_m=;.*Max-Age=0/);
  });
  it('disconnect: the key is given back to Google', async () => {
    const r = await ask({ a: 'off' });
    expect(r.j).toEqual({ on: false }); expect(g.state.revoked).toEqual(['refresh-1']); expect(cookies(r.res)[0]).toMatch(/Max-Age=0/);
  });
  it('nothing of a letter or a person gets into the logs', async () => {
    fails(500, { code: 500 });
    await ask({ a: 'open', id: T.chain });
    const said = JSON.stringify((console.warn as any).mock.calls);
    expect(said).toContain('[mail] open failed: net'); expect(said).not.toMatch(/priya|example|70000019/i);
  });
});
