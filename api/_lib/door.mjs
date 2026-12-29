/**
 * The door of what belongs to the team (/api/lists, /api/news):
 * the right method → our own page only → JSON only → signed in with an allowed e-mail. And who is who behind it.
 * E-mails stay here: everything after the door, and the page, only gets short ids of people.
 *
 * One person is the admin of the site: reads hidden text and all lists and edits the posts of the feed "Что нового".
 * Nobody is told who it is.
 */
import { createHash, createHmac } from 'node:crypto';
import { authConfig, sameOrigin, sendJson, sessionEmail } from './auth.mjs';

export const TEAM = ['sveat', 'olga', 'damian', 'danu', 'augustin', 'ion', 'boris', 'timur'];

const hash = (/** @type {string} */ s) => createHash('sha256').update(s).digest('base64url').slice(0, 6);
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
  return [...allowed].some((e) => e !== email && short(e) === id) ? `${id}:${hash(email)}` : id;
}

/**
 * The admin is found without any setting: it is the allowed e-mail that gives one of these marks with a key of the site itself.
 * Without the keys a mark says nothing, not even to someone who tries the e-mails of the whole team. Two keys, so that the
 * site does not lose its admin when one of them is replaced.
 */
const MARKS = { GOOGLE_CLIENT_SECRET: 'UGOTE_zVvuTrxK0GbtDxldx0Jt3drxzJKB4kO56ar0w', GEMINI_API_KEY: 'kfap3NH-_2YKLpLr3s1S8lKjnnUN_SZ22TWzDuAWFqM' };
export const markOf = (/** @type {string} */ key, /** @type {string} */ email) => createHmac('sha256', key).update(`hos-eta admin ${email}`).digest('base64url');

/** The id of the admin, '' = the site has none. LISTS_ADMIN (an id from TEAM_NAMES or a whole e-mail) goes before the marks. */
export function adminOf(/** @type {any} */ env, /** @type {Iterable<string>} */ allowed, /** @type {Record<string, string>} */ marks = MARKS) {
  const all = [...allowed], id = (/** @type {string} */ e) => personOf(e, String(env.TEAM_NAMES ?? ''), all);
  const set = String(env.LISTS_ADMIN ?? '').trim().toLowerCase();
  if (all.includes(set)) return id(set);
  if (TEAM.includes(set) && (!all.length || all.some((e) => id(e) === set))) return set;
  for (const [name, mark] of Object.entries(marks)) {
    const key = String(env[name] ?? ''), who = key.length >= 20 ? all.find((e) => markOf(key, e) === mark) : undefined;
    if (who) return id(who);
  }
  return '';
}

/**
 * `adm`: the site has an admin; `all`: it is the one who asks.
 * @returns {{ secret: string, local: boolean, me: string, adm: boolean, all: boolean } | null} null = shut, the answer is already sent
 */
export function door(/** @type {any} */ req, /** @type {any} */ res, /** @type {any} */ env, now = Date.now(), method = 'POST') {
  const cfg = authConfig(env);
  // only the dev server on this computer sets LISTS_LOCAL (vite.config.ts): there is no sign-in there, the page says who it is
  const local = env.LISTS_LOCAL === '1' && !env.VERCEL && !cfg.ready;
  const shut = (/** @type {number} */ status, /** @type {string} */ error) => { sendJson(res, status, { error }); return null; };
  if (req.method !== method) { res.setHeader('Allow', method); return shut(405, 'method'); }
  if (!local && !cfg.ready) return shut(503, 'auth-off');
  const site = req.headers?.['sec-fetch-site'], post = method === 'POST';
  if (local ? site !== 'same-origin' : (!sameOrigin(req, cfg.origin) || (post && !site && !req.headers?.origin))) return shut(403, 'origin');
  if (post && !String(req.headers?.['content-type'] ?? '').startsWith('application/json')) return shut(415, 'type');
  const email = local ? null : sessionEmail(req, cfg, now);
  if (!local && !email) return shut(401, 'signin');
  const asked = String(req.headers?.['x-local-person'] ?? '');
  const me = email ? personOf(email, String(env.TEAM_NAMES ?? ''), cfg.allowed) : TEAM.includes(asked) ? asked : TEAM[3];
  const admin = adminOf(env, cfg.allowed);
  return { secret: cfg.secret, local, me, adm: !!admin, all: !!admin && me === admin };
}
