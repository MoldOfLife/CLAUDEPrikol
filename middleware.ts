/**
 * Vercel Routing Middleware: runs before every page, file and /api function.
 * With SITE_PRIVATE=1 only people signed in with an e-mail on ALLOWED_EMAILS get through.
 *
 * Deliberately self-contained: no imports at all (no packages, no project files), only Web APIs
 * (URL, Request, Response, TextEncoder, crypto.subtle), so nothing can fail to load on Vercel.
 * The same rules live in api/_lib/gate.mjs for the local servers; test/gate.test.ts runs one table
 * of cases against both so they cannot drift apart.
 * Cookie format matches api/_lib/auth.mjs: base64url(JSON {e, x}) + "." + base64url(HMAC-SHA256).
 */

export const config = { runtime: 'nodejs' };

type Env = Record<string, string | undefined>;

const OPEN = new Set(['/signin.html', '/signin.css', '/signin.js', '/manifest.webmanifest', '/icon.svg', '/icon-32.png', '/icon-64.png', '/icon-180.png', '/icon-192.png', '/icon-512.png', '/favicon.ico']);
const OPEN_PREFIX = ['/api/auth/'];
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function settings(env: Env) {
  const secret = String(env.AUTH_SECRET ?? '');
  const origin = String(env.AUTH_ORIGIN ?? '').replace(/\/+$/, '');
  const allowed = new Set(String(env.ALLOWED_EMAILS ?? '').split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter((e) => EMAIL_RE.test(e)));
  const ready = !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && secret.length >= 32 && allowed.size && /^https?:\/\/[^/]+$/.test(origin));
  return { secret, origin, allowed, ready };
}

function cookie(header: string | null, name: string): string | undefined {
  for (const part of String(header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

const b64url = (bytes: Uint8Array): string => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
function fromB64url(s: string): string {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return new TextDecoder().decode(Uint8Array.from(b, (c) => c.charCodeAt(0)));
}
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** E-mail from a valid, unexpired session cookie that is still on the list; otherwise null. */
async function signedInEmail(token: string | undefined, s: ReturnType<typeof settings>, now: number): Promise<string | null> {
  if (!token || token.length > 2000) return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(s.secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = b64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(parts[0]))));
  if (!sameText(mac, parts[1])) return null;
  try {
    const obj = JSON.parse(fromB64url(parts[0]));
    const email = typeof obj?.e === 'string' ? obj.e : '';
    return typeof obj?.x === 'number' && obj.x > now && s.allowed.has(email) ? email : null;
  } catch {
    return null;
  }
}

const pass = () => new Response(null, { headers: { 'x-middleware-next': '1' } }); // what @vercel/functions next() returns
const text = (status: number, body: string) => new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

export async function gate(request: Request, env: Env = process.env, now = Date.now()): Promise<Response> {
  if (String(env.SITE_PRIVATE ?? '').trim() !== '1') return pass();
  const u = new URL(request.url);
  if (OPEN.has(u.pathname) || OPEN_PREFIX.some((p) => u.pathname.startsWith(p))) return pass();
  const s = settings(env);
  if (!s.ready) return text(503, 'Sign-in is not set up'); // fails closed: never opens by mistake
  const name = s.origin.startsWith('https://') ? '__Host-hos_s' : 'hos_s';
  if (await signedInEmail(cookie(request.headers.get('cookie'), name), s, now)) return pass();
  const page = request.method.toUpperCase() === 'GET'
    && (String(request.headers.get('accept') ?? '').includes('text/html') || request.headers.get('sec-fetch-mode') === 'navigate');
  if (!page) return text(401, 'Sign in first');
  const why = u.searchParams.get('auth');
  const q = why === 'denied' || why === 'error' || why === 'off' ? `?auth=${why}` : '';
  return new Response(null, { status: 302, headers: { Location: `/signin.html${q}`, 'Cache-Control': 'no-store' } });
}

export default function middleware(request: Request): Promise<Response> {
  return gate(request);
}
