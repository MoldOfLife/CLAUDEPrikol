/**
 * The whole site for the team list only (SITE_PRIVATE=1).
 *
 * Runs before anything is served: on Vercel from /middleware.ts, on the local servers from vite.config.ts.
 * Without a valid sign-in cookie for an e-mail on ALLOWED_EMAILS only the sign-in page, its two small
 * files, the icons and the sign-in steps themselves are reachable. Pages go to /signin.html, everything
 * else (scripts, data, /api) gets 401.
 * Fails closed: SITE_PRIVATE=1 with the sign-in settings missing shuts the site (503) instead of opening it.
 */
import { authConfig, sessionEmail } from './auth.mjs';

const OPEN = new Set(['/signin.html', '/signin.css', '/signin.js', '/manifest.webmanifest', '/icon-32.png', '/icon-64.png', '/icon-180.png', '/icon-192.png', '/icon-512.png', '/favicon.ico']);
const OPEN_PREFIX = ['/api/auth/'];

export const sitePrivate = (env = process.env) => String(env.SITE_PRIVATE ?? '').trim() === '1';

/**
 * @param {{ url: string, method?: string, headers: Record<string, string|undefined> }} req url: path + query
 * @returns {{ pass: true } | { pass: false, status: number, location?: string }}
 */
export function siteGate(req, env = process.env, now = Date.now()) {
  if (!sitePrivate(env)) return { pass: true };
  const u = new URL(req.url, 'http://x');
  const path = u.pathname;
  if (OPEN.has(path) || OPEN_PREFIX.some((p) => path.startsWith(p))) return { pass: true };
  const cfg = authConfig(env);
  if (!cfg.ready) return { pass: false, status: 503 };
  if (sessionEmail({ headers: req.headers }, cfg, now)) return { pass: true };
  const method = (req.method ?? 'GET').toUpperCase();
  const page = method === 'GET' && (String(req.headers.accept ?? '').includes('text/html') || req.headers['sec-fetch-mode'] === 'navigate');
  if (!page) return { pass: false, status: 401 };
  // the sign-in result left by /api/auth/callback goes on to the sign-in page
  const why = u.searchParams.get('auth');
  const q = why === 'denied' || why === 'error' || why === 'off' ? `?auth=${why}` : '';
  return { pass: false, status: 302, location: `/signin.html${q}` };
}

/**
 * The same rule for the functions that have no sign-in of their own (/api/route, /api/census): a second lock,
 * so that a private site stays private even if a request ever gets past the middleware.
 */
export const mayCall = (/** @type {any} */ req, env = process.env, now = Date.now()) => !sitePrivate(env) || !!sessionEmail(req, authConfig(env), now);

/** Node (req, res) form for the local servers. Returns true when the request may go on. */
export function nodeGate(/** @type {any} */ req, /** @type {any} */ res, env = process.env) {
  const g = siteGate({ url: req.url ?? '/', method: req.method, headers: req.headers ?? {} }, env);
  if (g.pass) return true;
  res.statusCode = g.status;
  res.setHeader('Cache-Control', 'no-store');
  if (g.location) res.setHeader('Location', g.location);
  else res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.end(g.location ? '' : g.status === 503 ? 'Sign-in is not set up' : 'Sign in first');
  return false;
}
