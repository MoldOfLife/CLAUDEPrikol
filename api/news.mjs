/**
 * /api/news: the feed "Что нового" as it was edited on the site.
 * The first text of a post lives in the code (apps/web/src/news/posts.ts). Here is only what was changed, added or
 * deleted since; the page lays it over the posts of the code and asks again every few seconds, so an edit reaches everybody.
 *
 * Gate: the door (see _lib/door.mjs) → limits → size → known action. Everybody signed in reads. Only the admin of the
 * site (LISTS_ADMIN) writes: this is checked HERE, the page merely does not show the buttons to the others.
 * A page learns whether it may edit, never who else may. Nothing from a post is written to logs.
 *
 * POST actions: "feed" (with the `rev` the page already has: only what is new), "save", "del", "reset" (a deleted post
 * of the code is back as it was), "pic" (a picture for a post, already made small by the page). GET ?pic=id: the picture.
 */
import { randomBytes } from 'node:crypto';
import { sendJson } from './_lib/auth.mjs';
import { readJson } from './_lib/body.mjs';
import { door, TEAM } from './_lib/door.mjs';
import { storeEnv } from './_lib/liststore.mjs';
import { memoryNews, redisNews } from './_lib/newsstore.mjs';
import { clientKey, makeLimiter } from './census.mjs';

export const MAX_TITLE = 120, MAX_TEXT = 2000, MAX_PICS = 4, MAX_POSTS = 200, MAX_PIC = 450_000;
const MAX_BODY = 700_000;
export const LIMITS = { perUserMinute: 300, perIpMinute: 1500 };

/** A post of the code: its day and a number, or its day and time. One written on the site: day, time and six letters of its own. */
const CODE = /^\d{4}-\d\d-\d\d\.(\d|t\d{6})$/, OWN = /^\d{4}-\d\d-\d\d\.t\d{6}[a-z0-9]{6}$/, FRESH = /^new\.([a-z0-9]{6})$/;
const PIC = /^[\w-]{16}$/, NAME = /^[a-z0-9]{1,12}$/;

const clock = new Intl.DateTimeFormat('sv', { timeZone: 'Europe/Chisinau', dateStyle: 'short', timeStyle: 'medium' });
/** 2026-12-29.t154207: the day and the time in Moldova, where the team works. Compared as text, a later one is larger. */
export const stamp = (/** @type {number} */ now) => clock.format(now).replace(' ', '.t').replace(/:/g, '');

/** What may be kept of a post, or null. Text only: the page never treats it as markup. */
export function cleanPost(/** @type {any} */ p) {
  if (typeof p?.t !== 'string' || typeof p.x !== 'string' || (p.p !== undefined && !Array.isArray(p.p))) return null;
  // eslint-disable-next-line no-control-regex
  const plain = (/** @type {string} */ s) => s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f\u2028\u2029]+/g, ' ');
  const t = plain(p.t).replace(/\s+/g, ' ').trim(), x = plain(p.x).replace(/ +\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const pics = p.p ?? [], size = (/** @type {unknown} */ n) => Number.isInteger(n) && Number(n) > 0 && Number(n) <= 4000;
  if (!t || t.length > MAX_TITLE || x.length > MAX_TEXT || pics.length > MAX_PICS) return null;
  if (!pics.every((/** @type {any} */ q) => (typeof q === 'string' ? NAME.test(q) : PIC.test(q?.id) && size(q.w) && size(q.h)))) return null;
  if (new Set(pics.map((/** @type {any} */ q) => q.id ?? q)).size !== pics.length) return null;
  return { t, x, ...(pics.length ? { p: pics.map((/** @type {any} */ q) => (typeof q === 'string' ? q : { id: q.id, w: q.w, h: q.h })) } : {}) };
}

/** By the first bytes, not by what the request says. */
export const pictureType = (/** @type {Buffer} */ b) => (b.length < 64 ? null
  : b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp'
    : b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? 'image/jpeg' : null);

const uploaded = (/** @type {any} */ post) => (post?.p ?? []).flatMap((/** @type {any} */ q) => (typeof q === 'string' ? [] : [q.id]));

export function makeNews(/** @type {any} */ env = process.env, fetchImpl = fetch, store = /** @type {any} */ (null)) {
  const ipMinute = makeLimiter(LIMITS.perIpMinute, 60_000), userMinute = makeLimiter(LIMITS.perUserMinute, 60_000);
  let kept = store;
  const db = (/** @type {string} */ secret, /** @type {boolean} */ local) => {
    if (kept) return kept;
    const at = storeEnv(env);
    if (local) kept = memoryNews(); else if (at && secret.length >= 32) kept = redisNews(at, secret, fetchImpl);
    return kept;
  };

  return async function handler(/** @type {any} */ req, /** @type {any} */ res, now = Date.now()) {
    const get = req.method === 'GET';
    const at = door(req, res, env, now, get ? 'GET' : 'POST');
    if (!at) return;
    const { me, local, adm, all: edit } = at;
    if (!ipMinute(clientKey(req), now) || !userMinute(me, now)) { res.setHeader('Retry-After', '60'); return sendJson(res, 429, { error: 'rate' }); }
    const s = db(at.secret, local);
    if (!s) return sendJson(res, 503, { error: 'store-off', edit });

    let a = 'pic';
    try {
      if (get) {
        const id = new URL(req.url, 'http://x').searchParams.get('pic') ?? '';
        const bytes = PIC.test(id) ? await s.pic(id) : null, type = bytes && pictureType(bytes);
        if (!type) return sendJson(res, 404, { error: 'gone' });
        res.statusCode = 200;
        res.setHeader('Content-Type', type);
        res.setHeader('Content-Length', bytes.length);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, max-age=31536000, immutable'); // another picture has another id
        return res.end(bytes);
      }

      let body;
      try { body = await readJson(req, MAX_BODY); } catch (e) {
        const big = e instanceof Error && e.message === 'big';
        return sendJson(res, big ? 413 : 400, { error: big ? 'size' : 'input' });
      }
      a = body?.a;
      const who = { edit, adm, ...(local ? { me, team: TEAM } : {}) };
      if (a === 'feed') {
        if (typeof body.rev === 'string' && body.rev === await s.rev()) return sendJson(res, 200, { ...who, same: true });
        return sendJson(res, 200, { ...who, ...await s.all() });
      }
      if (!['save', 'del', 'reset', 'pic'].includes(a)) return sendJson(res, 400, { error: 'action' });
      if (!edit) return sendJson(res, 403, { error: 'reader' });

      if (a === 'pic') {
        const bytes = typeof body.d === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(body.d) ? Buffer.from(body.d, 'base64') : null;
        if (!bytes || !pictureType(bytes)) return sendJson(res, 400, { error: 'pic' });
        if (bytes.length > MAX_PIC) return sendJson(res, 413, { error: 'size' });
        const id = randomBytes(12).toString('base64url');
        await s.addPic(id, bytes);
        return sendJson(res, 200, { id });
      }

      const asked = String(body.id ?? ''), fresh = FRESH.exec(asked)?.[1], own = !!fresh || OWN.test(asked);
      if (!own && !CODE.test(asked)) return sendJson(res, 400, { error: 'input' });
      const { posts } = await s.all();
      // the answer to the first try may have been lost on the way: the same new post is not written twice
      const id = fresh ? Object.keys(posts).find((k) => OWN.test(k) && k.endsWith(fresh)) ?? stamp(now) + fresh : asked;
      const was = uploaded(posts[id]);
      if (a === 'save') {
        const post = cleanPost(body.post);
        if (!post) return sendJson(res, 400, { error: 'input' });
        const pics = uploaded(post);
        if (!posts[id] && Object.values(posts).filter((p) => !p.gone).length >= MAX_POSTS) return sendJson(res, 413, { error: 'full' });
        if (!await s.has(pics.filter((/** @type {string} */ p) => !was.includes(p)))) return sendJson(res, 400, { error: 'pic' });
        return sendJson(res, 200, { ...who, id, ...await s.set(id, post, pics, was.filter((/** @type {string} */ p) => !pics.includes(p))) });
      }
      // a post of the code can only be hidden: it comes with every version of the site
      return sendJson(res, 200, { ...who, id, ...await s.set(id, a === 'del' && !own ? { gone: 1 } : null, [], was) });
    } catch {
      console.warn(`[news] ${['feed', 'save', 'del', 'reset', 'pic'].includes(a) ? a : '?'} failed: store`); // no text, no names
      return sendJson(res, 502, { error: 'store', edit }); // the editor is told why nothing can be changed
    }
  };
}

export default makeNews();
