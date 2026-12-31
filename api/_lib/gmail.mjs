/**
 * Gmail over its REST API, for one person at a time: https://developers.google.com/workspace/gmail/api/reference/rest
 * The key of the person (a refresh token) comes with each request from their own browser, so nothing has to be stored here.
 * What it is exchanged for lives an hour and stays in the memory of this function only.
 * An error is one short word: the page says in plain words what is missing. Nothing from a mail goes to the logs.
 *
 *   again    Google does not take the key any more (access was taken back, or the password has changed): connect once more
 *   api-off  the Gmail API is not switched on in the Google Cloud project
 *   blocked  the administrator of the work mail does not let this app in
 *   rate / gone / net
 */
import { createHash } from 'node:crypto';

const TOKEN = 'https://oauth2.googleapis.com/token', REVOKE = 'https://oauth2.googleapis.com/revoke';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';

export class MailError extends Error { constructor(/** @type {string} */ code) { super(code); this.code = code; } }

/** What Google answered, in one word. */
export function reasonOf(/** @type {number} */ status, /** @type {any} */ j) {
  const e = j?.error, why = [e?.status, ...(e?.errors ?? []).map((/** @type {any} */ x) => x.reason), ...(e?.details ?? []).map((/** @type {any} */ x) => x.reason)].join(' ');
  if (status === 429 || /rateLimitExceeded|RESOURCE_EXHAUSTED|RATE_LIMIT/i.test(why)) return 'rate';
  if (status === 404) return 'gone';
  if (/accessNotConfigured|SERVICE_DISABLED/i.test(why)) return 'api-off';
  if (/insufficient|SCOPE/i.test(why)) return 'again';
  return status === 403 ? 'blocked' : 'net';
}

const wait = (/** @type {number} */ ms) => new Promise((r) => { setTimeout(r, ms); });

export function gmailFor(/** @type {typeof fetch} */ fetchImpl = fetch) {
  /** @type {Map<string, { token: string, until: number }>} */
  const tokens = new Map();
  const nameOf = (/** @type {string} */ key) => createHash('sha256').update(key).digest('base64url');

  async function token(/** @type {any} */ cfg, /** @type {string} */ key) {
    const id = nameOf(key), now = Date.now(), kept = tokens.get(id);
    if (kept && kept.until > now) return kept.token;
    let r, j;
    try {
      r = await fetchImpl(TOKEN, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(8000),
        body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, refresh_token: key, grant_type: 'refresh_token' }),
      });
      j = await r.json();
    } catch { throw new MailError('net'); }
    if (j?.error === 'invalid_grant') throw new MailError('again');
    if (/admin_policy|access_denied|org_internal/.test(String(j?.error))) throw new MailError('blocked');
    if (!r.ok || typeof j?.access_token !== 'string') throw new MailError('net');
    if (tokens.size > 60) for (const [k, v] of tokens) if (v.until <= now || tokens.size > 60) tokens.delete(k);
    tokens.set(id, { token: j.access_token, until: now + Math.max(60, Number(j.expires_in) || 3600) * 1000 - 120_000 });
    return j.access_token;
  }

  return {
    /** One person's mailbox. */
    box(/** @type {any} */ cfg, /** @type {string} */ key) {
      return async function ask(/** @type {string} */ path, /** @type {object|null} */ body = null) {
        for (let i = 0; ; i++) {
          let r;
          const t = await token(cfg, key);
          try {
            r = await fetchImpl(API + path, {
              method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${t}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
              ...(body ? { body: JSON.stringify(body) } : {}), redirect: 'error', signal: AbortSignal.timeout(12_000),
            });
          } catch { if (i < 1) continue; throw new MailError('net'); }
          if (r.ok) return r.json();
          if (r.status === 401) { tokens.delete(nameOf(key)); if (i < 1) continue; throw new MailError('again'); }
          const why = reasonOf(r.status, await r.json().catch(() => null));
          // several questions at once may be too many for a moment: a short pause is enough
          if ((why === 'rate' || (why === 'net' && r.status >= 500)) && i < 3) { await wait(250 * 2 ** i + Math.random() * 200); continue; }
          throw new MailError(why);
        }
      };
    },
    /** The key is given back to Google: after this nobody can use it. */
    async forget(/** @type {string} */ key) {
      tokens.delete(nameOf(key));
      await fetchImpl(REVOKE, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: key }), redirect: 'error', signal: AbortSignal.timeout(8000) }).catch(() => undefined);
    },
  };
}

/** `fn` over the list, `n` at a time, the answers in the order of the list. */
export async function pool(/** @type {any[]} */ list, /** @type {number} */ n, /** @type {(x: any) => Promise<any>} */ fn) {
  const out = new Array(list.length);
  let at = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (at < list.length) { const i = at++; out[i] = await fn(list[i]); } }));
  return out;
}
