import { describe, expect, it } from 'vitest';
// @ts-ignore plain JS modules
import { authConfig, callback, login, logout, me, seal, sessionEmail, unseal } from '../../../api/_lib/auth.mjs';
// @ts-ignore plain JS modules
import { LIMITS, MAX_BODY, makeGate } from '../../../api/ai.mjs';

const ORIGIN = 'https://hos.example.com';
const ENV = {
  GOOGLE_CLIENT_ID: 'cid.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'test-secret',
  AUTH_SECRET: 'x'.repeat(40),
  AUTH_ORIGIN: ORIGIN,
  ALLOWED_EMAILS: 'Disp1@Example.com, disp2@example.com',
};
const cfg = authConfig(ENV);
const NOW = 1_800_000_000_000;

function mkRes() {
  return {
    statusCode: 0, body: '', headers: {} as Record<string, any>,
    setHeader(k: string, v: any) { this.headers[k.toLowerCase()] = v; },
    end(b?: string) { this.body = b ?? ''; },
    json() { return JSON.parse(this.body); },
  };
}
const cookiesOf = (res: ReturnType<typeof mkRes>): string[] => [].concat(res.headers['set-cookie'] ?? []);
const pair = (c: string) => c.split(';')[0];
const idToken = (claims: object) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
const goodClaims = { iss: 'https://accounts.google.com', aud: ENV.GOOGLE_CLIENT_ID, exp: NOW / 1000 + 600, email: 'disp1@example.com', email_verified: true };

async function signInWith(claims: object, state?: string) {
  const res = mkRes();
  login({ method: 'GET', headers: {} }, res, cfg, NOW);
  const loc = new URL(res.headers.location);
  const stateCookie = pair(cookiesOf(res)[0]);
  const sent: any[] = [];
  const fetchImpl = async (url: string, init: any) => { sent.push({ url, body: String(init.body) }); return { ok: true, json: async () => ({ id_token: idToken(claims) }) }; };
  const back = mkRes();
  const st = state ?? loc.searchParams.get('state');
  await callback({ method: 'GET', url: `/api/auth/callback?code=abc&state=${st}`, headers: { cookie: stateCookie } }, back, cfg, fetchImpl, NOW);
  return { loc, back, sent };
}

describe('sign-in settings', () => {
  it('needs every value, a long secret and at least one e-mail', () => {
    expect(cfg.ready).toBe(true);
    expect([...cfg.allowed]).toEqual(['disp1@example.com', 'disp2@example.com']);
    expect(authConfig({ ...ENV, AUTH_SECRET: 'short' }).ready).toBe(false);
    expect(authConfig({ ...ENV, ALLOWED_EMAILS: '' }).ready).toBe(false);
    expect(authConfig({ ...ENV, AUTH_ORIGIN: 'https://x.com/path' }).ready).toBe(false);
    expect(authConfig({}).ready).toBe(false);
  });
  it('signed values cannot be changed or reused after they expire', () => {
    const t = seal({ e: 'a@b.c', x: NOW + 1000 }, cfg.secret);
    expect(unseal(t, cfg.secret, NOW)?.e).toBe('a@b.c');
    expect(unseal(t, cfg.secret, NOW + 2000)).toBeNull();
    expect(unseal(t, 'y'.repeat(40), NOW)).toBeNull();
    const [data, mac] = t.split('.');
    const forged = Buffer.from(JSON.stringify({ e: 'evil@x.com', x: NOW + 1000 })).toString('base64url');
    expect(unseal(`${forged}.${mac}`, cfg.secret, NOW)).toBeNull();
    expect(unseal(`${data}.${mac}.x`, cfg.secret, NOW)).toBeNull();
  });
});

describe('Google sign-in flow', () => {
  it('sends the user to Google with PKCE, a state and only openid + email', async () => {
    const { loc } = await signInWith(goodClaims);
    expect(loc.origin + loc.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(loc.searchParams.get('scope')).toBe('openid email');
    expect(loc.searchParams.get('code_challenge_method')).toBe('S256');
    expect(loc.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/api/auth/callback`);
    expect(loc.searchParams.get('state')!.length).toBeGreaterThan(20);
  });
  it('allowed e-mail: session cookie is HttpOnly, Secure, SameSite, host-only', async () => {
    const { back, sent } = await signInWith(goodClaims);
    expect(back.headers.location).toBe('/?auth=ok');
    const session = cookiesOf(back).find((c) => c.startsWith('__Host-hos_s='))!;
    expect(session).toMatch(/HttpOnly/); expect(session).toMatch(/Secure/); expect(session).toMatch(/SameSite=Lax/); expect(session).toMatch(/Path=\//);
    expect(session).not.toMatch(/Domain=/);
    expect(sent[0].url).toBe('https://oauth2.googleapis.com/token');
    expect(sent[0].body).toContain('code_verifier=');
    expect(sessionEmail({ headers: { cookie: pair(session) } }, cfg, NOW)).toBe('disp1@example.com');
  });
  it('an e-mail not on the list gets no session', async () => {
    const { back } = await signInWith({ ...goodClaims, email: 'stranger@gmail.com' });
    expect(back.headers.location).toBe('/?auth=denied');
    expect(cookiesOf(back).some((c) => c.startsWith('__Host-hos_s=') && !c.includes('Max-Age=0'))).toBe(false);
  });
  it.each([
    ['unverified e-mail', { ...goodClaims, email_verified: false }],
    ['token for another app', { ...goodClaims, aud: 'other' }],
    ['wrong issuer', { ...goodClaims, iss: 'https://evil.example' }],
    ['expired token', { ...goodClaims, exp: NOW / 1000 - 1 }],
  ])('%s is refused', async (_n, claims) => {
    const { back } = await signInWith(claims);
    expect(back.headers.location).toBe('/?auth=error');
  });
  it('a different state (login from another site) is refused before asking Google', async () => {
    const { back, sent } = await signInWith(goodClaims, 'forged');
    expect(back.headers.location).toBe('/?auth=error');
    expect(sent).toHaveLength(0);
  });
  it('removing an e-mail from the list locks that person out at once', () => {
    const cookie = `__Host-hos_s=${seal({ e: 'disp2@example.com', x: NOW + 1e9 }, cfg.secret)}`;
    expect(sessionEmail({ headers: { cookie } }, cfg, NOW)).toBe('disp2@example.com');
    expect(sessionEmail({ headers: { cookie } }, authConfig({ ...ENV, ALLOWED_EMAILS: 'disp1@example.com' }), NOW)).toBeNull();
  });
  it('without settings the sign-in is off and says so', () => {
    const res = mkRes();
    me({ method: 'GET', headers: {} }, res, authConfig({}), NOW);
    expect(res.json()).toEqual({ configured: false, email: null });
  });
  it('sign-out only from our own page', () => {
    const bad = mkRes();
    logout({ method: 'POST', headers: { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' } }, bad, cfg);
    expect(bad.statusCode).toBe(403);
    const ok = mkRes();
    logout({ method: 'POST', headers: { 'sec-fetch-site': 'same-origin', origin: ORIGIN } }, ok, cfg);
    expect(ok.statusCode).toBe(200);
    expect(cookiesOf(ok)[0]).toMatch(/Max-Age=0/);
  });
  it('wipes the mailbox key the removed mail page may have left, and nothing else', () => {
    const ask = (cookie: string) => { const r = mkRes(); me({ method: 'GET', headers: { cookie } }, r, cfg, NOW); return ([] as string[]).concat(r.headers['set-cookie'] ?? r.headers['Set-Cookie'] ?? []); };
    const name = cfg.origin.startsWith('https') ? '__Host-hos_m' : 'hos_m';
    expect(ask(`a=1; ${name}=sealed`)).toEqual([expect.stringMatching(new RegExp(`^${name}=; .*Max-Age=0`))]);
    expect(ask('a=1')).toEqual([]);
  });
});

describe('/api/ai gate', () => {
  const session = `__Host-hos_s=${seal({ e: 'disp1@example.com', x: NOW + 1e9 }, cfg.secret)}`;
  const own = { 'sec-fetch-site': 'same-origin', origin: ORIGIN, 'content-type': 'application/json' };
  const call = async (gate: any, body: unknown, headers: Record<string, string> = {}, now = NOW) => {
    const res = mkRes();
    await gate({ method: 'POST', headers: { ...own, cookie: session, ...headers }, body, socket: { remoteAddress: '10.0.0.1' } }, res, now);
    return res;
  };

  it('is shut when sign-in is not set up', async () => {
    const res = await call(makeGate({}), { task: 'status' });
    expect(res.statusCode).toBe(503);
  });
  it('refuses other sites, missing headers, wrong type and people who are not signed in', async () => {
    const gate = makeGate(ENV);
    expect((await call(gate, { task: 'status' }, { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' })).statusCode).toBe(403);
    const bare = mkRes();
    await gate({ method: 'POST', headers: { 'content-type': 'application/json', cookie: session }, body: { task: 'status' }, socket: {} }, bare, NOW);
    expect(bare.statusCode).toBe(403);
    expect((await call(gate, { task: 'status' }, { 'content-type': 'text/plain' })).statusCode).toBe(415);
    expect((await call(gate, { task: 'status' }, { cookie: '' })).statusCode).toBe(401);
    expect((await call(gate, { task: 'status' }, { cookie: session.replace(/.$/, 'A') })).statusCode).toBe(401);
    const get = mkRes();
    await gate({ method: 'GET', headers: own }, get, NOW);
    expect(get.statusCode).toBe(405);
  });
  it('status tells whether AI is connected and how many requests are left today', async () => {
    const res = await call(makeGate(ENV), { task: 'status' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ready: false, leftToday: LIMITS.perUserDay });
  });
  it('unknown tasks and too big bodies are refused', async () => {
    const gate = makeGate(ENV);
    expect((await call(gate, { task: 'rm -rf' })).statusCode).toBe(400);
    const big = mkRes();
    await gate({ method: 'POST', headers: { ...own, cookie: session, 'content-length': String(MAX_BODY + 1) }, socket: {}, [Symbol.asyncIterator]: async function* () { yield Buffer.alloc(0); } }, big, NOW);
    expect(big.statusCode).toBe(413);
  });
  it('per-IP limit: the 21st request in a minute waits', async () => {
    const gate = makeGate(ENV);
    for (let i = 0; i < LIMITS.perIpMinute; i++) expect((await call(gate, { task: 'status' })).statusCode).toBe(200);
    const res = await call(gate, { task: 'status' });
    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBe('60');
    expect((await call(gate, { task: 'status' }, {}, NOW + 61_000)).statusCode).toBe(200);
  });
});
