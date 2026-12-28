/**
 * /api/lists: the after-hours team's shared lists (what is left for the next shift).
 *
 * Gate: POST only → our own page only → JSON only → signed in with an allowed e-mail → limits → size → known action.
 * Everybody signed in reads and edits every list, unless the one who started it chose the people: for the rest such a
 * list does not exist. Hidden text is cut out HERE, before the answer: it never reaches
 * the browser of someone who may not see it. E-mails stay on the server: the page only gets short ids of people.
 * Nothing from a list is written to logs.
 *
 * Actions: "index" (lists of the week), "get", "save" (changes, see listcore), "pin" (on top for everybody who sees the
 * list), "del" (only by the one who started it), "subjects" (the AI marks e-mail subjects).
 * One person may be the admin of the site (LISTS_ADMIN, an id from TEAM_NAMES): reads hidden text and all lists, but
 * cannot open them to others. The page tells everybody that there is an admin (`adm`), never who it is.
 * Settings: LISTS_ADMIN; TEAM_NAMES="sveat=mail, olga=mail, …"; the database (see liststore); GEMINI_API_KEY for "subjects".
 */
import { createHash } from 'node:crypto';
import { authConfig, sameOrigin, sendJson, sessionEmail } from './_lib/auth.mjs';
import { readJson } from './_lib/body.mjs';
import { clientKey, makeLimiter } from './census.mjs';
import { geminiSubjects, GeminiError } from './_lib/gemini.mjs';
import { applyOps, checkOps, byHand, checkWho, MAX_BLOCKS, needsAi, okId, openText, seesList, textOf, viewFor, WEEK_MS } from './_lib/listcore.mjs';
import { memoryStore, redisStore, storeEnv } from './_lib/liststore.mjs';

export const TEAM = ['sveat', 'olga', 'damian', 'danu', 'augustin', 'ion', 'boris', 'timur'];
export const MAX_BODY = 600_000;
const MAX_LIST = 400_000;
export const LIMITS = { perUserMinute: 240, perIpMinute: 900, aiUserMinute: 10, aiUserDay: 150 };

const hash = (/** @type {string} */ s) => createHash('sha256').update(s).digest('base64url').slice(0, 12);
const short = (/** @type {string} */ email) => `x:${email.split('@')[0].replace(/[^\w.+-]/g, '').slice(0, 30)}`;

/**
 * Who is who: TEAM_NAMES="sveat=a@b.com, olga=c@d.com". Someone not in it is shown by the start of the e-mail.
 * Two allowed e-mails may begin the same (ann@one.com, ann@two.com): each then gets an ending of its own,
 * otherwise they would be one person here and read each other's private lists.
 */
export function personOf(/** @type {string} */ email, names = '', allowed = /** @type {Iterable<string>} */ ([])) {
  for (const p of names.split(/[,;\n]+/)) {
    const [id, mail] = p.split('=').map((x) => x.trim().toLowerCase());
    if (mail === email && TEAM.includes(id)) return id;
  }
  const id = short(email);
  return [...allowed].some((e) => e !== email && short(e) === id) ? `${id}:${hash(email).slice(0, 6)}` : id;
}

export function makeLists(/** @type {any} */ env = process.env, fetchImpl = fetch, store = /** @type {any} */ (null)) {
  const ipMinute = makeLimiter(LIMITS.perIpMinute, 60_000), userMinute = makeLimiter(LIMITS.perUserMinute, 60_000);
  const aiMinute = makeLimiter(LIMITS.aiUserMinute, 60_000), aiDay = makeLimiter(LIMITS.aiUserDay, 86_400_000);
  let kept = store;
  const db = (/** @type {string} */ secret, /** @type {boolean} */ local) => {
    if (kept) return kept;
    const at = storeEnv(env);
    // without a sign-in there is only the memory: the real lists are never opened to people nobody has checked
    if (local) kept = memoryStore(); else if (at && secret.length >= 32) kept = redisStore(at, secret, fetchImpl);
    return kept;
  };

  /** Out of date or not for me: the same answer, so nobody learns that the list is there. */
  const mine = (/** @type {any} */ l, /** @type {string} */ me, /** @type {number} */ now, /** @type {boolean} */ all) => l.at + WEEK_MS > now && seesList(l, me, all);

  return async function handler(/** @type {any} */ req, /** @type {any} */ res, now = Date.now()) {
    const cfg = authConfig(env);
    // only the dev server on this computer sets LISTS_LOCAL (vite.config.ts): there is no sign-in there, the page says who it is
    const local = env.LISTS_LOCAL === '1' && !env.VERCEL && !cfg.ready;
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return sendJson(res, 405, { error: 'method' }); }
    if (!local && !cfg.ready) return sendJson(res, 503, { error: 'auth-off' });
    if (local ? req.headers?.['sec-fetch-site'] !== 'same-origin' : (!sameOrigin(req, cfg.origin) || (!req.headers?.['sec-fetch-site'] && !req.headers?.origin))) {
      return sendJson(res, 403, { error: 'origin' });
    }
    if (!String(req.headers?.['content-type'] ?? '').startsWith('application/json')) return sendJson(res, 415, { error: 'type' });
    const email = local ? null : sessionEmail(req, cfg, now);
    if (!local && !email) return sendJson(res, 401, { error: 'signin' });
    const asked = String(req.headers?.['x-local-person'] ?? '');
    const me = email ? personOf(email, String(env.TEAM_NAMES ?? ''), cfg.allowed) : TEAM.includes(asked) ? asked : TEAM[3];
    if (!ipMinute(clientKey(req), now) || !userMinute(me, now)) { res.setHeader('Retry-After', '60'); return sendJson(res, 429, { error: 'rate' }); }
    const s = db(cfg.secret, local);
    if (!s) return sendJson(res, 503, { error: 'store-off' });

    let body;
    try { body = await readJson(req, MAX_BODY); } catch (e) {
      const big = e instanceof Error && e.message === 'big';
      return sendJson(res, big ? 413 : 400, { error: big ? 'size' : 'input' });
    }
    const a = body?.a;
    const admin = String(env.LISTS_ADMIN ?? '').trim().toLowerCase(), adm = TEAM.includes(admin), all = adm && me === admin;
    const who = { me, team: TEAM, local, adm };
    const shown = (/** @type {any} */ l) => ({ id: l.id, at: l.at, by: l.by, w: l.w ? l.w.split(',') : [], rev: l.rev, blocks: viewFor(l.blocks, me, all).map(({ mh: _mh, ...b }) => b) });

    try {
      if (a === 'index') {
        const lists = (await s.all(now)).filter((/** @type {any} */ l) => mine(l, me, now, all)).sort((/** @type {any} */ x, /** @type {any} */ y) => Number(!!y.pin) - Number(!!x.pin) || y.at - x.at);
        return sendJson(res, 200, {
          ...who,
          lists: lists.map((/** @type {any} */ l) => {
            const v = viewFor(l.blocks, me, all);
            const first = v.find((b) => textOf(b.r).trim());
            const people = [...new Set([l.by, ...v.flatMap((b) => b.r.map((r) => r.by))])];
            const tasks = v.filter((b) => b.t === 'ck' && b.r.length);
            return { id: l.id, at: l.at, by: l.by, w: l.w ? l.w.split(',') : [], pin: !!l.pin, people, title: first ? textOf(first.r).trim().slice(0, 90) : '', left: tasks.filter((b) => !b.d).length, tasks: tasks.length };
          }),
        });
      }
      if (!okId(body?.id)) return sendJson(res, 400, { error: 'input' });
      const id = body.id;

      if (a === 'get') {
        const l = await s.get(id);
        if (!l || !mine(l, me, now, all)) return sendJson(res, 404, { error: 'gone' });
        return sendJson(res, 200, body.rev === l.rev ? { ...who, same: true, rev: l.rev } : { ...who, list: shown(l) });
      }

      if (a === 'save') {
        const ops = checkOps(body.ops, TEAM, me);
        const to = body.w === undefined ? undefined : checkWho(body.w, TEAM, me);
        if (!ops || to === null) return sendJson(res, 400, { error: 'input' });
        for (let i = 0; i < 6; i++) {
          const l = await s.get(id);
          if (l ? !mine(l, me, now, all) : body.fresh !== true) return sendJson(res, 404, { error: 'gone' });
          const was = l ?? { id, at: now, by: me, rev: 0, blocks: [], gone: [] };
          if (to !== undefined && was.by !== me) return sendJson(res, 403, { error: 'owner' });
          const next = applyOps(was.blocks, ops, me, now, { gone: was.gone, all });
          // the marks of the AI belong to the text it read: a changed line is looked at again
          const blocks = next.blocks.map((b) => { if (!b.mh || b.mh === hash(openText(b))) return b; const { m: _m, mh: _mh, ...rest } = b; return rest; });
          const list = { ...was, ...(to === undefined ? {} : { w: to }), gone: next.gone, blocks, rev: was.rev + 1 };
          if (next.blocks.length > MAX_BLOCKS || JSON.stringify(list).length > MAX_LIST) return sendJson(res, 413, { error: 'size' });
          if (await s.put(list, was.rev, was.at + WEEK_MS)) return sendJson(res, 200, { ...who, list: shown(list) });
        }
        return sendJson(res, 409, { error: 'busy' });
      }

      if (a === 'pin' || a === 'del') {
        for (let i = 0; i < 6; i++) {
          const l = await s.get(id);
          if (!l || !mine(l, me, now, all)) return sendJson(res, 404, { error: 'gone' });
          if (a === 'del') {
            if (l.by !== me) return sendJson(res, 403, { error: 'owner' });
            await s.del(id);
            return sendJson(res, 200, who);
          }
          const { pin: _pin, ...rest } = l;
          if (await s.put({ ...rest, ...(body.on === true ? { pin: true } : {}), rev: l.rev + 1 }, l.rev, l.at + WEEK_MS)) return sendJson(res, 200, who);
        }
        return sendJson(res, 409, { error: 'busy' });
      }

      if (a === 'subjects') {
        const ids = Array.isArray(body.blocks) ? body.blocks.filter(okId).slice(0, 12) : [];
        const l = await s.get(id);
        if (!l || !mine(l, me, now, all)) return sendJson(res, 404, { error: 'gone' });
        if (l.w) return sendJson(res, 200, { ...who, list: shown(l) }); // for chosen people only: like hidden text, not for the AI
        const ask = l.blocks.flatMap((/** @type {any} */ b) => {
          const text = openText(b);
          return ids.includes(b.id) && !byHand(b) && needsAi(text) && b.mh !== hash(text) ? [{ id: b.id, text, h: hash(text) }] : [];
        });
        if (!ask.length) return sendJson(res, 200, { ...who, list: shown(l) });
        if (!env.GEMINI_API_KEY) return sendJson(res, 503, { error: 'ai-off' });
        if (!aiMinute(me, now) || !aiDay(me, now)) { res.setHeader('Retry-After', '60'); return sendJson(res, 429, { error: 'rate' }); }
        const found = await geminiSubjects(ask.map((/** @type {any} */ x) => x.text), { key: env.GEMINI_API_KEY, model: env.GEMINI_MODEL || undefined, fetchImpl });
        for (let i = 0; i < 6; i++) {
          const cur = await s.get(id);
          if (!cur || cur.w) return sendJson(res, 404, { error: 'gone' });
          const list = {
            ...cur, rev: cur.rev + 1,
            blocks: cur.blocks.map((/** @type {any} */ b) => {
              const n = ask.findIndex((/** @type {any} */ x) => x.id === b.id && x.h === hash(openText(b)));
              return n < 0 ? b : { ...b, m: [...new Set(found[n])], mh: ask[n].h };
            }),
          };
          if (await s.put(list, cur.rev, cur.at + WEEK_MS)) return sendJson(res, 200, { ...who, list: shown(list) });
        }
        return sendJson(res, 409, { error: 'busy' });
      }
      return sendJson(res, 400, { error: 'action' });
    } catch (e) {
      const code = e instanceof GeminiError ? e.code : 'store';
      console.warn(`[lists] ${['index', 'get', 'save', 'pin', 'del', 'subjects'].includes(a) ? a : '?'} failed: ${code}`); // no text, no names
      return sendJson(res, code === 'busy' ? 429 : 502, { error: code });
    }
  };
}

export default makeLists();
