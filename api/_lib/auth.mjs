/**
 * Sign-in with a Google account, only for e-mails on the allowed list (ALLOWED_EMAILS).
 *
 * OAuth 2.0 authorization code flow with PKCE, done on the server: the page loads no Google script
 * (the CSP stays the same), the client secret never reaches the browser.
 * After sign-in the browser holds one cookie: HttpOnly, SameSite=Lax, signed with AUTH_SECRET (HMAC-SHA256),
 * 30 days. Every request checks the e-mail against ALLOWED_EMAILS again, so removing an address from the list
 * locks that person out at once; changing AUTH_SECRET signs everyone out.
 *
 * The same steps connect the person's own work mail (login?for=mail): Google then gives a key to that one mailbox.
 * It is encrypted and kept only in a second HttpOnly cookie of that browser, never in a database (see mail.mjs).
 *
 * Files in api/_lib are not routes (Vercel skips names starting with "_").
 * Nothing about the user (e-mail, IP, tokens) is written to logs.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { sealer } from './liststore.mjs';

const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_ISS = ['accounts.google.com', 'https://accounts.google.com'];
export const SESSION_DAYS = 30;
const STATE_MIN = 10;
/** Google has no narrower permission that lets a message be marked as read; this one also covers sending, which the site never does. */
export const MAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.modify';
/** Google itself ends a key nobody has used for six months. */
const MAIL_DAYS = 180;

/** Settings from the server environment (never VITE_*: none of this reaches the page). */
export function authConfig(env = process.env) {
  const secret = String(env.AUTH_SECRET ?? '');
  const allowed = new Set(String(env.ALLOWED_EMAILS ?? '').split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)));
  const cfg = {
    clientId: String(env.GOOGLE_CLIENT_ID ?? ''),
    clientSecret: String(env.GOOGLE_CLIENT_SECRET ?? ''),
    secret,
    allowed,
    /** the site's own address, e.g. https://hos-eta.vercel.app (Google sends the user back here) */
    origin: String(env.AUTH_ORIGIN ?? '').replace(/\/+$/, ''),
  };
  const ready = !!(cfg.clientId && cfg.clientSecret && secret.length >= 32 && allowed.size && /^https?:\/\/[^/]+$/.test(cfg.origin));
  return { ...cfg, ready };
}

// ---- small helpers ----
const b64u = (/** @type {Buffer|string} */ b) => Buffer.from(b).toString('base64url');
const sign = (/** @type {string} */ data, /** @type {string} */ secret) => createHmac('sha256', secret).update(data).digest('base64url');
function same(/** @type {string} */ a, /** @type {string} */ b) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** "payload.signature"; the payload is JSON, readable but not changeable without the secret. */
export function seal(/** @type {object} */ obj, /** @type {string} */ secret) {
  const data = b64u(JSON.stringify(obj));
  return `${data}.${sign(data, secret)}`;
}
/** @returns {any|null} */
export function unseal(/** @type {string|undefined} */ token, /** @type {string} */ secret, now = Date.now()) {
  if (!token || !secret || token.length > 2000) return null;
  const [data, mac, extra] = token.split('.');
  if (!data || !mac || extra !== undefined || !same(mac, sign(data, secret))) return null;
  try {
    const obj = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    return obj && typeof obj.x === 'number' && obj.x > now ? obj : null;
  } catch { return null; }
}

export function readCookies(/** @type {any} */ req) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const part of String(req.headers?.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

const secureSite = (/** @type {string} */ origin) => origin.startsWith('https://');
/** __Host- names on HTTPS: the browser then only accepts them from this exact host, over HTTPS, for the whole site. */
export const cookieNames = (/** @type {string} */ origin) => (secureSite(origin)
  ? { session: '__Host-hos_s', state: '__Host-hos_o', mail: '__Host-hos_m' }
  : { session: 'hos_s', state: 'hos_o', mail: 'hos_m' });

function cookie(/** @type {string} */ name, /** @type {string} */ value, /** @type {number} */ maxAgeSec, /** @type {string} */ origin) {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secureSite(origin) ? '; Secure' : ''}`;
}

/** Signed-in e-mail from the request, or null. The allowed list is checked on every call. */
export function sessionEmail(/** @type {any} */ req, cfg = authConfig(), now = Date.now()) {
  if (!cfg.ready) return null;
  const s = unseal(readCookies(req)[cookieNames(cfg.origin).session], cfg.secret, now);
  const email = typeof s?.e === 'string' ? s.e : null;
  return email && cfg.allowed.has(email) ? email : null;
}

// The key to a mailbox opens only together with the e-mail of the person signed in: in another person's session it is nothing.
const mailBox = (/** @type {string} */ email) => `mail:${email}`;
const mailCookie = (/** @type {string} */ value, /** @type {any} */ cfg) => cookie(cookieNames(cfg.origin).mail, value, value ? MAIL_DAYS * 86_400 : 0, cfg.origin);
export const noMail = (/** @type {any} */ cfg) => mailCookie('', cfg);
/** The key to the mailbox of the one who asks, or null: not connected in this browser. */
export function mailKey(/** @type {any} */ req, /** @type {any} */ cfg, /** @type {string} */ email) {
  const v = readCookies(req)[cookieNames(cfg.origin).mail];
  const key = v && v.length < 4000 ? sealer(cfg.secret).open(mailBox(email), v)?.r : null;
  return typeof key === 'string' && key ? key : null;
}

/** Requests that change something must come from our own page (on top of SameSite=Lax). */
export function sameOrigin(/** @type {any} */ req, /** @type {string} */ origin) {
  const site = req.headers?.['sec-fetch-site'];
  if (site && site !== 'same-origin') return false;
  const o = req.headers?.origin;
  return !o || o === origin;
}

function redirect(/** @type {any} */ res, /** @type {string} */ to, /** @type {string[]} */ cookies = []) {
  res.statusCode = 302;
  if (cookies.length) res.setHeader('Set-Cookie', cookies);
  res.setHeader('Location', to);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.end();
}
export function sendJson(/** @type {any} */ res, /** @type {number} */ status, /** @type {unknown} */ body, /** @type {string[]} */ cookies = []) {
  res.statusCode = status;
  if (cookies.length) res.setHeader('Set-Cookie', cookies);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(body));
}

// ---- the four steps ----

/** GET /api/auth/login: off to Google's account chooser. With ?for=mail the one who is signed in connects their work mail. */
export function login(/** @type {any} */ req, /** @type {any} */ res, cfg = authConfig(), now = Date.now()) {
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return sendJson(res, 405, { error: 'method' }); }
  if (!cfg.ready) return redirect(res, '/?auth=off');
  const mail = new URL(req.url ?? '/', 'http://x').searchParams.get('for') === 'mail', email = mail ? sessionEmail(req, cfg, now) : null;
  if (mail && !email) return redirect(res, '/?mail=signin#mail');
  const state = b64u(randomBytes(24));
  const verifier = b64u(randomBytes(32));
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const q = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: `${cfg.origin}/api/auth/callback`,
    response_type: 'code',
    scope: email ? `openid email ${MAIL_SCOPE}` : 'openid email',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    // for the mail: a key that lives on after this hour (Google gives it only together with the question to the person)
    ...(email ? { prompt: 'consent', access_type: 'offline', login_hint: email } : { prompt: 'select_account', access_type: 'online' }),
  });
  const st = seal({ s: state, v: verifier, ...(email ? { m: 1 } : {}), x: now + STATE_MIN * 60_000 }, cfg.secret);
  return redirect(res, `${GOOGLE_AUTH}?${q}`, [cookie(cookieNames(cfg.origin).state, st, STATE_MIN * 60, cfg.origin)]);
}

/** Reads the ID token that Google's token endpoint returned (straight from Google over TLS, so the issuer is known). */
export function idClaims(/** @type {unknown} */ idToken) {
  if (typeof idToken !== 'string') return null;
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;
  try { return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { return null; }
}

/** GET /api/auth/callback: Google sends the user back with a one-time code. */
export async function callback(/** @type {any} */ req, /** @type {any} */ res, cfg = authConfig(), fetchImpl = fetch, now = Date.now()) {
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return sendJson(res, 405, { error: 'method' }); }
  if (!cfg.ready) return redirect(res, '/?auth=off');
  const names = cookieNames(cfg.origin);
  const clearState = cookie(names.state, '', 0, cfg.origin);
  const url = new URL(req.url ?? '', 'http://x');
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state') ?? '';
  const saved = unseal(readCookies(req)[names.state], cfg.secret, now), mail = saved?.m === 1;
  const fail = (/** @type {string} */ why) => {
    console.warn(`[auth] ${mail ? 'mail' : 'sign-in'} refused: ${why}`); // so that the owner can see attempts; never the e-mail or the address
    return redirect(res, mail ? `/?mail=${why}#mail` : `/?auth=${why}`, [clearState]);
  };
  // the same browser that started the sign-in, within 10 minutes (stops login CSRF)
  if (!saved || typeof saved.s !== 'string' || !same(saved.s, state)) return fail('error');
  if (!code) return fail(mail && url.searchParams.get('error') === 'access_denied' ? 'refused' : 'error');
  let claims, got;
  try {
    const r = await fetchImpl(GOOGLE_TOKEN, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({
        code, client_id: cfg.clientId, client_secret: cfg.clientSecret, redirect_uri: `${cfg.origin}/api/auth/callback`,
        grant_type: 'authorization_code', code_verifier: String(saved.v),
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return fail('error');
    got = await r.json();
    claims = idClaims(got?.id_token);
  } catch {
    console.warn('[auth] token exchange failed'); // no code, no e-mail in the log
    return fail('error');
  }
  const email = typeof claims?.email === 'string' ? claims.email.toLowerCase() : '';
  const ok = claims
    && GOOGLE_ISS.includes(claims.iss)
    && claims.aud === cfg.clientId
    && typeof claims.exp === 'number' && claims.exp * 1000 > now
    && (claims.email_verified === true || claims.email_verified === 'true')
    && email;
  if (!ok) return fail('error');
  if (!cfg.allowed.has(email)) return fail('denied');
  if (mail) {
    if (email !== sessionEmail(req, cfg, now)) return fail('other'); // only the mailbox of the one who is signed in
    if (!String(got.scope ?? '').split(' ').includes(MAIL_SCOPE) || typeof got.refresh_token !== 'string') return fail('refused');
    return redirect(res, '/#mail', [clearState, mailCookie(sealer(cfg.secret).lock(mailBox(email), { r: got.refresh_token }), cfg)]);
  }
  const session = seal({ e: email, x: now + SESSION_DAYS * 86_400_000 }, cfg.secret);
  return redirect(res, '/?auth=ok', [clearState, cookie(names.session, session, SESSION_DAYS * 86_400, cfg.origin)]);
}

/** GET /api/auth/me: who is signed in (only to that person's own page). */
export function me(/** @type {any} */ req, /** @type {any} */ res, cfg = authConfig(), now = Date.now()) {
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return sendJson(res, 405, { error: 'method' }); }
  if (req.headers?.['sec-fetch-site'] === 'cross-site') return sendJson(res, 403, { error: 'origin' });
  if (!cfg.ready) return sendJson(res, 200, { configured: false, email: null });
  return sendJson(res, 200, { configured: true, email: sessionEmail(req, cfg, now) });
}

/** POST /api/auth/logout */
export function logout(/** @type {any} */ req, /** @type {any} */ res, cfg = authConfig()) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return sendJson(res, 405, { error: 'method' }); }
  if (!sameOrigin(req, cfg.origin)) return sendJson(res, 403, { error: 'origin' });
  return sendJson(res, 200, { ok: true }, [cookie(cookieNames(cfg.origin).session, '', 0, cfg.origin), noMail(cfg)]);
}

/** One entry for the local servers: /api/auth/<step>. */
export function authRoute(/** @type {any} */ req, /** @type {any} */ res) {
  const step = new URL(req.url ?? '', 'http://x').pathname.replace(/^\/api\/auth\/?/, '');
  if (step === 'login') return login(req, res);
  if (step === 'callback') return callback(req, res);
  if (step === 'me') return me(req, res);
  if (step === 'logout') return logout(req, res);
  return sendJson(res, 404, { error: 'not found' });
}
