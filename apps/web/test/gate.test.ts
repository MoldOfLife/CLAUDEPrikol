import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-ignore plain JS modules
import { authConfig, seal } from '../../../api/_lib/auth.mjs';
// @ts-ignore plain JS modules
import { siteGate } from '../../../api/_lib/gate.mjs';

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
