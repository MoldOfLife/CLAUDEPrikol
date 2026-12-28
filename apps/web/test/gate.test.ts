import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-ignore plain JS modules
import { authConfig, seal } from '../../../api/_lib/auth.mjs';
// @ts-ignore plain JS modules
import { siteGate } from '../../../api/_lib/gate.mjs';
import { gate as vercelGate } from '../../../middleware';
// @ts-ignore plain JS modules
import census from '../../../api/census.mjs';
// @ts-ignore plain JS modules
import route from '../../../api/route.mjs';

const ENV = {
  SITE_PRIVATE: '1', GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 's', AUTH_SECRET: 'x'.repeat(40),
  AUTH_ORIGIN: 'https://hos.example.com', ALLOWED_EMAILS: 'disp1@example.com',
};
const NOW = 1_800_000_000_000;
const ok = `__Host-hos_s=${seal({ e: 'disp1@example.com', x: NOW + 1e9 }, authConfig(ENV).secret)}`;
const page = { accept: 'text/html,application/xhtml+xml', 'sec-fetch-mode': 'navigate' };
const gate = (url: string, headers: Record<string, string> = {}, env: Record<string, string> = ENV, method = 'GET') => siteGate({ url, method, headers }, env, NOW);

describe('team-only site (SITE_PRIVATE=1)', () => {
  it('open to everyone when SITE_PRIVATE is not 1 (as before)', () => {
    expect(gate('/', page, { ...ENV, SITE_PRIVATE: '' })).toEqual({ pass: true });
  });
  it('a stranger opening the site is sent to the sign-in page', () => {
    expect(gate('/', page)).toEqual({ pass: false, status: 302, location: '/signin.html' });
    expect(gate('/?share=abc', page)).toMatchObject({ status: 302, location: '/signin.html' });
  });
  it('scripts, data, document reader files and every /api need sign-in too', () => {
    for (const u of ['/assets/index-abc.js', '/stops.json', '/ocr/eng.traineddata.gz', '/api/route', '/api/census?a=1', '/api/ai', '/sw.js']) {
      expect(gate(u, { accept: '*/*' })).toEqual({ pass: false, status: 401 });
    }
    expect(gate('/api/ai', {}, ENV, 'POST')).toEqual({ pass: false, status: 401 });
  });
  it('the sign-in page, its files, icons and the sign-in steps stay open', () => {
    for (const u of ['/signin.html', '/signin.css', '/signin.js', '/icon-64.png', '/manifest.webmanifest', '/api/auth/login', '/api/auth/callback?code=x', '/api/auth/me']) {
      expect(gate(u, page).pass).toBe(true);
    }
  });
  it('a signed-in e-mail from the list sees everything', () => {
    expect(gate('/', { ...page, cookie: ok }).pass).toBe(true);
    expect(gate('/api/route', { cookie: ok }, ENV, 'POST').pass).toBe(true);
  });
  it('removed from the list, forged or old cookie: shut out', () => {
    expect(gate('/', { ...page, cookie: ok }, { ...ENV, ALLOWED_EMAILS: 'other@example.com' }).pass).toBe(false);
    expect(gate('/', { ...page, cookie: ok.replace(/.$/, 'A') }).pass).toBe(false);
    expect(siteGate({ url: '/', headers: { ...page, cookie: ok } }, ENV, NOW + 2e9).pass).toBe(false);
  });
  it('a refused sign-in shows why on the sign-in page', () => {
    expect(gate('/?auth=denied', page)).toMatchObject({ location: '/signin.html?auth=denied' });
    expect(gate('/?auth=<x>', page)).toMatchObject({ location: '/signin.html' });
  });
  it('fails closed: private site without sign-in settings shuts instead of opening', () => {
    expect(gate('/', page, { SITE_PRIVATE: '1' })).toEqual({ pass: false, status: 503 });
  });
  it('the sign-in page loads nothing from other sites and has no inline script or style', () => {
    const html = readFileSync(new URL('../public/signin.html', import.meta.url), 'utf8');
    expect(html).not.toMatch(/<script>|\sstyle=|\son[a-z]+=|https?:\/\//i);
    expect(readFileSync(new URL('../public/signin.js', import.meta.url), 'utf8')).toMatch(/textContent/);
  });
});

/** The same cases through the Vercel middleware (self-contained copy of the rules, Web Crypto). */
describe('Vercel middleware gives the same answers as the local gate', () => {
  const asVercel = async (url: string, headers: Record<string, string>, env: Record<string, string>, method = 'GET', now = NOW) => {
    const r = await vercelGate(new Request(`https://hos.example.com${url}`, { method, headers }), env, now);
    if (r.headers.get('x-middleware-next') === '1') return { pass: true };
    const loc = r.headers.get('location');
    return loc ? { pass: false, status: r.status, location: loc } : { pass: false, status: r.status };
  };
  const cases: [string, Record<string, string>, Record<string, string>, string?, number?][] = [
    ['/', page, { ...ENV, SITE_PRIVATE: '' }],
    ['/', page, ENV],
    ['/?share=abc', page, ENV],
    ['/assets/index-abc.js', { accept: '*/*' }, ENV],
    ['/api/route', {}, ENV, 'POST'],
    ['/api/ai', {}, ENV, 'POST'],
    ['/signin.html', page, ENV],
    ['/signin.js', {}, ENV],
    ['/icon-64.png', {}, ENV],
    ['/api/auth/login', page, ENV],
    ['/api/auth/callback?code=x', page, ENV],
    ['/', { ...page, cookie: ok }, ENV],
    ['/api/route', { cookie: ok }, ENV, 'POST'],
    ['/', { ...page, cookie: ok }, { ...ENV, ALLOWED_EMAILS: 'other@example.com' }],
    ['/', { ...page, cookie: ok.replace(/.$/, 'A') }, ENV],
    ['/', { ...page, cookie: ok }, ENV, 'GET', NOW + 2e9],
    ['/', { ...page, cookie: 'theme=dark; ' + ok + '; x=1' }, ENV],
    ['/?auth=denied', page, ENV],
    ['/?auth=<x>', page, ENV],
    ['/', page, { SITE_PRIVATE: '1' }],
  ];
  it.each(cases)('%s', async (url, headers, env, method = 'GET', now = NOW) => {
    const local = siteGate({ url, method, headers }, env, now);
    expect(await asVercel(url, headers, env, method, now)).toEqual(local);
  });
  it('the middleware file imports nothing (nothing can fail to load on Vercel)', () => {
    const src = readFileSync(new URL('../../../middleware.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/^\s*import\s/m);
    expect(src).not.toMatch(/require\(/);
  });
});

describe('a private site: route and address search check the sign-in themselves too (if the middleware is ever passed by)', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  const call = async (h: any, method: string, url: string, cookie: string, body?: unknown) => {
    const res = { statusCode: 0, setHeader() {}, end() {} };
    await h({ method, url, headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', cookie }, body, socket: { remoteAddress: '10.1.1.1' } }, res);
    return res.statusCode;
  };
  it('401 without a sign-in and nothing is asked outside; with it, as before', async () => {
    for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
    const out = vi.fn(async () => new Response('{"result":{"addressMatches":[]}}'));
    vi.stubGlobal('fetch', out);
    const mine = `__Host-hos_s=${seal({ e: 'disp1@example.com', x: Date.now() + 1e6 }, ENV.AUTH_SECRET)}`;
    const old = `__Host-hos_s=${seal({ e: 'disp1@example.com', x: Date.now() - 1 }, ENV.AUTH_SECRET)}`;
    const trip = { points: [[36, -96], [37, -97]] };
    for (const c of ['', old, mine.slice(0, -2) + 'zz']) {
      expect(await call(route, 'POST', '/api/route', c, trip)).toBe(401);
      expect(await call(census, 'GET', '/api/census?a=1 Main St', c)).toBe(401);
      expect(await call(census, 'POST', '/api/census', c, { lat: 36, lon: -96 })).toBe(401);
    }
    expect(out).not.toHaveBeenCalled();
    expect(await call(census, 'GET', '/api/census?a=1 Main St', mine)).toBe(200);
    vi.stubEnv('SITE_PRIVATE', '');
    expect(await call(census, 'GET', '/api/census?a=1 Main St', '')).toBe(200);
  });
});
