/**
 * /api/ai: the only door to the AI service (Google Gemini). The page never sees the key.
 *
 * Gate, in this order (each refusal is cheap and spends nothing at Google):
 *   POST only → our own page only (Sec-Fetch-Site / Origin) → JSON only → signed in with an allowed e-mail
 *   → per-IP and per-person limits → body size → known task.
 * Limits live in memory (per server instance); the hard ceiling is the quota set in Google Cloud.
 * Nothing from the request (document, text, e-mail, IP) is written to logs or kept.
 *
 * Tasks: "status" (is AI connected, how many requests are left today), "read" (a rate confirmation → fields),
 * "ask" (a question about the document → answer with quotes), "letter" (facts → a short message to the broker)
 * and "load" (a question about the load: the ETA calculation plus, if attached, the rate confirmation).
 */
import { authConfig, sameOrigin, sendJson, sessionEmail } from './_lib/auth.mjs';
import { clientKey, makeLimiter } from './census.mjs';
import { checkFacts, checkParts, checkQuestion, checkTrip, geminiAsk, geminiLetter, geminiLoad, geminiRead, GeminiError, LANGS } from './_lib/gemini.mjs';

/** Vercel functions accept at most 4.5 MB per request; documents are shrunk in the page before sending. */
export const MAX_BODY = 4_000_000;
export const LIMITS = { perIpMinute: 20, perUserMinute: 6, perUserDay: 60 };
const TASKS = new Set(['status', 'read', 'ask', 'letter', 'load']);

function counter(/** @type {number} */ max, /** @type {number} */ windowMs) {
  const hit = makeLimiter(max, windowMs);
  /** @type {Map<string, {n: number, t: number}>} */
  const used = new Map();
  return {
    hit: (/** @type {string} */ key, now = Date.now()) => {
      const ok = hit(key, now);
      const u = used.get(key);
      if (!u || now - u.t > windowMs) used.set(key, { n: 1, t: now }); else u.n += 1;
      if (used.size > 5000) for (const [k, v] of used) if (now - v.t > windowMs) used.delete(k);
      return ok;
    },
    left: (/** @type {string} */ key, now = Date.now()) => {
      const u = used.get(key);
      return !u || now - u.t > windowMs ? max : Math.max(0, max - u.n);
    },
  };
}

export function makeGate(env = process.env, fetchImpl = fetch) {
  const ipMinute = counter(LIMITS.perIpMinute, 60_000);
  const userMinute = counter(LIMITS.perUserMinute, 60_000);
  const userDay = counter(LIMITS.perUserDay, 86_400_000);

  async function readBody(/** @type {any} */ req) {
    const declared = Number(req.headers?.['content-length'] ?? 0);
    if (declared > MAX_BODY) throw new Error('big');
    if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body; // Vercel parsed it
    let size = 0;
    const chunks = [];
    for await (const c of req) {
      size += c.length;
      if (size > MAX_BODY) throw new Error('big');
      chunks.push(c);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
  }

  return async function handler(/** @type {any} */ req, /** @type {any} */ res, now = Date.now()) {
    const cfg = authConfig(env);
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return sendJson(res, 405, { error: 'method' }); }
    if (!cfg.ready) return sendJson(res, 503, { error: 'auth-off' }); // no sign-in set up: the door stays shut
    // a page on another site cannot call this (a browser always sends one of these two headers on POST)
    if (!sameOrigin(req, cfg.origin) || (!req.headers?.['sec-fetch-site'] && !req.headers?.origin)) {
      return sendJson(res, 403, { error: 'origin' });
    }
    if (!String(req.headers?.['content-type'] ?? '').startsWith('application/json')) return sendJson(res, 415, { error: 'type' });
    const email = sessionEmail(req, cfg, now);
    if (!email) return sendJson(res, 401, { error: 'signin' });
    if (!ipMinute.hit(clientKey(req), now)) { res.setHeader('Retry-After', '60'); return sendJson(res, 429, { error: 'rate' }); }

    let body;
    try { body = await readBody(req); } catch (e) {
      return sendJson(res, e instanceof Error && e.message === 'big' ? 413 : 400, { error: e instanceof Error && e.message === 'big' ? 'size' : 'input' });
    }
    const task = typeof body?.task === 'string' ? body.task : '';
    if (!TASKS.has(task)) return sendJson(res, 400, { error: 'task' });

    if (task === 'status') {
      // does not count against the limits
      return sendJson(res, 200, { ready: !!env.GEMINI_API_KEY, leftToday: userDay.left(email, now) });
    }

    // the input is checked before anything is counted: a broken request costs no daily use
    // "load": the document is optional, but if one is sent it must be a proper one
    const noDoc = task === 'load' && (body?.parts === undefined || body?.parts === null);
    const parts = task === 'letter' || noDoc ? null : checkParts(body?.parts);
    const question = task === 'ask' || task === 'load' ? checkQuestion(body?.question) : null;
    const lang = typeof body?.lang === 'string' && Object.hasOwn(LANGS, body.lang) ? body.lang : 'en';
    const facts = task === 'letter' ? checkFacts(body?.facts) : null;
    const tripData = task === 'load' ? checkTrip(body?.trip) : null;
    const bad = task === 'letter' ? !facts
      : task === 'load' ? !tripData || !question || (!noDoc && !parts)
      : !parts || (task === 'ask' && !question);
    if (bad) return sendJson(res, 400, { error: 'input' });

    // every task that reaches Google goes through these two counters first
    if (!userMinute.hit(email, now)) { res.setHeader('Retry-After', '60'); return sendJson(res, 429, { error: 'rate' }); }
    if (!userDay.hit(email, now)) return sendJson(res, 429, { error: 'day' });
    if (!env.GEMINI_API_KEY) return sendJson(res, 503, { error: 'ai-off' });

    // the page hung up (the order was deleted, the window closed): the reading at Google stops too
    const gone = new AbortController();
    res.on?.('close', () => { if (!res.writableEnded) gone.abort(); });
    const o = { key: env.GEMINI_API_KEY, model: env.GEMINI_MODEL || undefined, fetchImpl, signal: gone.signal };
    try {
      const leftToday = () => userDay.left(email, now);
      if (task === 'ask') return sendJson(res, 200, { answer: await geminiAsk(parts, question, lang, o), leftToday: leftToday() });
      if (task === 'letter') return sendJson(res, 200, { letter: await geminiLetter(facts, o), leftToday: leftToday() });
      if (task === 'load') return sendJson(res, 200, { answer: await geminiLoad(tripData, parts, question, lang, o), leftToday: leftToday() });
      return sendJson(res, 200, { reading: await geminiRead(parts, o), leftToday: leftToday() });
    } catch (e) {
      const code = e instanceof GeminiError ? e.code : 'upstream';
      if (code === 'gone') return res.end?.();
      console.warn(`[ai] ${task} failed: ${code}`); // no document, no question, no e-mail, no IP
      return sendJson(res, code === 'busy' ? 429 : 502, { error: code });
    }
  };
}

export default makeGate();
