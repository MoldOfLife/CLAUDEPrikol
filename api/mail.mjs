/**
 * /api/mail: the work mail of the one who is signed in, on the site.
 *
 * Gate: the door (see _lib/door.mjs) → limits → size → known action. The mailbox is always the one of the person signed in:
 * its key comes from their own browser (an encrypted HttpOnly cookie, see auth.mjs) and opens only together with their session.
 * There is no way to ask for somebody else's mail, not for the admin of the site either.
 * A letter is read, taken apart (mailread.mjs) and forgotten: nothing of it is stored, logged or sent to an AI.
 * The site changes one thing in the mailbox: what was opened here is marked as read there. It never sends or deletes.
 *
 * Actions: "box" (the newest threads; `page` = the ones before), "news" (what has changed since `h`), "open" (one thread,
 * `read` = mark it as read), "off" (disconnect: the key is given back to Google).
 */
import { authConfig, mailKey, noMail, sendJson, sessionEmail } from './_lib/auth.mjs';
import { readJson } from './_lib/body.mjs';
import { door } from './_lib/door.mjs';
import { gmailFor, MailError, pool } from './_lib/gmail.mjs';
import { cleanSubject, decodeEntities, htmlLines, numbersIn, peopleFrom, personFrom, readChain, textLines, WAIT_MAX } from './_lib/mailread.mjs';
import { clientKey, makeLimiter } from './census.mjs';

export const LIMITS = { perUserMinute: 90, perIpMinute: 400 };
const PAGE = 30, AT_ONCE = 10, MAX_CHAIN = 60, MAX_ENTRY = 12_000;
const HEADERS = ['From', 'To', 'Cc', 'Subject', 'Date', 'List-Unsubscribe', 'Auto-Submitted', 'Precedence'];
const META = `format=metadata&${HEADERS.map((h) => `metadataHeaders=${h}`).join('&')}&fields=id,messages(id,labelIds,snippet,internalDate,payload/headers)`;
const SKIP = ['DRAFT', 'TRASH', 'SPAM', 'CHAT'];

const okId = (/** @type {unknown} */ v) => typeof v === 'string' && /^[0-9a-f]{8,24}$/i.test(v);
const bytes = (/** @type {string} */ d) => Buffer.from(d, 'base64url');
const quiet = (/** @type {string} */ s) => decodeEntities(s).replace(/\s+/g, ' ').trim();

/** Gmail gives UTF-8 for text; a letter that is not falls back to the set it names. */
function decode(/** @type {Buffer} */ b, /** @type {string} */ type) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { /* another set */ }
  const set = /charset="?([\w-]+)/i.exec(type)?.[1] ?? 'windows-1252';
  try { return new TextDecoder(/^utf-?8$/i.test(set) ? 'windows-1252' : set).decode(b); } catch { return b.toString('latin1'); }
}
const head = (/** @type {any} */ part, /** @type {string} */ name) => String(part?.headers?.find((/** @type {any} */ h) => String(h.name).toLowerCase() === name)?.value ?? '');

/** The text of a message and the names of its files. A long text may come apart from the letter: then it is fetched. */
async function bodyOf(/** @type {any} */ m, /** @type {(path: string) => Promise<any>} */ ask) {
  /** @type {any[]} */
  const html = [], text = [], files = [];
  const walk = (/** @type {any} */ p, /** @type {number} */ deep) => {
    if (!p || deep > 12) return;
    const type = String(p.mimeType ?? '').toLowerCase(), name = quiet(String(p.filename ?? ''));
    if (name) {
      // pictures of a signature are not files somebody sent
      const inline = /^inline/i.test(head(p, 'content-disposition')) || !!head(p, 'content-id');
      if (!(type.startsWith('image/') && (inline || Number(p.body?.size) < 12_000)) && files.length < 20) files.push({ n: name.slice(0, 120), s: Number(p.body?.size) || 0 });
    } else if (type === 'text/html') html.push(p); else if (type === 'text/plain') text.push(p);
    for (const x of (p.parts ?? []).slice(0, 60)) walk(x, deep + 1);
  };
  walk(m.payload, 0);
  const read = async (/** @type {any[]} */ parts) => {
    let out = '';
    for (const p of parts.slice(0, 6)) {
      let d = p.body?.data;
      if (!d && p.body?.attachmentId && Number(p.body.size) < 1_500_000) d = (await ask(`/messages/${m.id}/attachments/${encodeURIComponent(p.body.attachmentId)}`).catch(() => null))?.data;
      if (d) out += `${out ? '\n' : ''}${decode(bytes(d), head(p, 'content-type'))}`;
    }
    return out;
  };
  const h = html.length ? htmlLines(await read(html)) : [];
  return { lines: h.length ? h : textLines(await read(text)), files };
}

function msgOf(/** @type {any} */ m) {
  const p = m.payload, auto = !!head(p, 'list-unsubscribe') || /^auto-(?:generated|notified)/i.test(head(p, 'auto-submitted')) || /^(?:bulk|list|junk)$/i.test(head(p, 'precedence').trim());
  return {
    id: String(m.id), t: Number(m.internalDate) || 0, date: head(p, 'date'), from: personFrom(quiet(head(p, 'from'))), to: peopleFrom(`${head(p, 'to')},${head(p, 'cc')}`),
    subject: quiet(head(p, 'subject')), snip: quiet(String(m.snippet ?? '')), lines: /** @type {any} */ (null), files: /** @type {any[]} */ ([]), unread: !!m.labelIds?.includes('UNREAD'), auto,
  };
}
const kept = (/** @type {any} */ th) => (th?.messages ?? []).filter((/** @type {any} */ m) => !m.labelIds?.some((/** @type {string} */ l) => SKIP.includes(l))).sort((/** @type {any} */ a, /** @type {any} */ b) => Number(a.internalDate) - Number(b.internalDate));

export function makeMail(/** @type {any} */ env = process.env, fetchImpl = fetch) {
  const ipMinute = makeLimiter(LIMITS.perIpMinute, 60_000), userMinute = makeLimiter(LIMITS.perUserMinute, 60_000);
  const google = gmailFor(fetchImpl);

  return async function handler(/** @type {any} */ req, /** @type {any} */ res, now = Date.now()) {
    const at = door(req, res, env, now);
    if (!at) return;
    const cfg = authConfig(env), mine = at.local ? null : sessionEmail(req, cfg, now);
    if (!mine) return sendJson(res, 503, { error: 'auth-off' }); // a server of this computer: no Google sign-in, so no mail
    if (!ipMinute(clientKey(req), now) || !userMinute(at.me, now)) { res.setHeader('Retry-After', '60'); return sendJson(res, 429, { error: 'rate' }); }
    let body;
    try { body = await readJson(req, 4000); } catch { return sendJson(res, 400, { error: 'input' }); }
    const a = body?.a;
    if (!['box', 'news', 'open', 'off'].includes(a)) return sendJson(res, 400, { error: 'action' });
    const key = mailKey(req, cfg, mine);
    if (!key) return sendJson(res, 200, { on: false });
    if (a === 'off') { await google.forget(key); return sendJson(res, 200, { on: false }, [noMail(cfg)]); }

    const ask = google.box(cfg, key), team = cfg.allowed;
    const ours = (/** @type {string} */ e) => team.has(e);

    /** One line of the list. The text of the newest letter is read too when somebody may be waiting for an answer. */
    const line = (/** @type {any[]} */ msgs, /** @type {any} */ r) => {
      const last = msgs[msgs.length - 1], x = r.asks[r.asks.length - 1];
      return {
        id: '', t: last.t, sub: r.subject, from: last.from.n || last.from.a, mine: last.from.a === mine, us: ours(last.from.a), snip: (r.chain.findLast((/** @type {any} */ e) => e.real === last.id)?.text || last.snip).replace(/\s+/g, ' ').slice(0, 140),
        unread: msgs.some((m) => m.unread), kind: r.kind, nums: r.nums, way: r.way, wait: r.wait, asks: r.asks.map((/** @type {any} */ q) => q.k), ask: x?.s.slice(0, 200) ?? '',
        n: r.chain.length, added: r.added?.n ?? 0, came: msgs.filter((m) => m.from.a !== mine).map((m) => m.t),
      };
    };
    const digest = async (/** @type {string} */ id) => {
      let th;
      try { th = await ask(`/threads/${id}?${META}`); } catch (e) { if (e instanceof MailError && e.code === 'gone') return { id, gone: true }; throw e; }
      const list = kept(th), msgs = list.map(msgOf), last = msgs[msgs.length - 1];
      if (!last || msgs.every((/** @type {any} */ m) => m.from.a === mine)) return { id, gone: true }; // only what I sent myself
      const inner = last.to.every((/** @type {any} */ p) => ours(p.a)), known = Object.keys(numbersIn(cleanSubject(last.subject))).length > 0;
      // Gmail counts what is asked of it (6,000 units a minute per person): the text only where an answer may still be open
      if (now - last.t < WAIT_MAX && last.from.a !== mine && (!ours(last.from.a) || inner) && (!last.auto || known)) {
        const got = await ask(`/messages/${last.id}?format=full&fields=id,payload`).catch((/** @type {any} */ e) => { if (e?.code === 'gone') return null; throw e; });
        if (got) last.lines = (await bodyOf(got, ask)).lines;
      }
      return { ...line(msgs, readChain(msgs, mine, team, now)), id };
    };

    try {
      if (a === 'box') {
        const page = typeof body.page === 'string' && /^\w{1,40}$/.test(body.page) ? `&pageToken=${body.page}` : '';
        const l = await ask(`/threads?maxResults=${PAGE}${page}`), list = (l.threads ?? []).filter((/** @type {any} */ x) => okId(x.id));
        // the place in the history the list belongs to: what comes later is asked for with "news"
        const h = list.reduce((/** @type {bigint} */ m, /** @type {any} */ x) => { const v = /^\d+$/.test(x.historyId ?? '') ? BigInt(x.historyId) : 0n; return v > m ? v : m; }, 0n) || BigInt((await ask('/profile')).historyId ?? 0);
        const threads = await pool(list, AT_ONCE, (x) => digest(x.id));
        return sendJson(res, 200, { on: true, me: at.me, mail: mine, h: String(h), threads: threads.filter((x) => !x.gone), next: l.nextPageToken ?? null });
      }
      if (a === 'news') {
        if (!/^\d{1,20}$/.test(body.h ?? '')) return sendJson(res, 400, { error: 'input' });
        const ids = new Set();
        let page = '', h = body.h;
        for (let i = 0; i < 4; i++) {
          let l;
          try { l = await ask(`/history?startHistoryId=${body.h}&maxResults=500${page}`); } catch (e) {
            if (e instanceof MailError && e.code === 'gone') return sendJson(res, 200, { on: true, again: true }); // too long ago for Gmail
            throw e;
          }
          h = String(l.historyId ?? h);
          for (const x of l.history ?? []) {
            for (const y of [...(x.messagesAdded ?? []), ...(x.messagesDeleted ?? []), ...(x.labelsAdded ?? []), ...(x.labelsRemoved ?? [])]) {
              const labels = y.message?.labelIds ?? [];
              if (okId(y.message?.threadId) && !(x.messagesAdded && labels.includes('DRAFT'))) ids.add(y.message.threadId);
            }
          }
          if (!l.nextPageToken) break;
          page = `&pageToken=${encodeURIComponent(l.nextPageToken)}`;
          if (i === 3 || ids.size > 40) return sendJson(res, 200, { on: true, again: true });
        }
        if (!ids.size) return sendJson(res, 200, { on: true, h });
        const threads = await pool([...ids], AT_ONCE, digest);
        return sendJson(res, 200, { on: true, h, threads: threads.filter((x) => !x.gone), gone: threads.filter((x) => x.gone).map((x) => x.id) });
      }

      // ---- open ----
      if (!okId(body.id)) return sendJson(res, 400, { error: 'input' });
      const read = body.read === true ? ask(`/threads/${body.id}/modify`, { removeLabelIds: ['UNREAD'] }).then(() => true, () => false) : null;
      const list = kept(await ask(`/threads/${body.id}?format=full`)).slice(-MAX_CHAIN);
      if (!list.length) return sendJson(res, 404, { error: 'gone' });
      const msgs = await pool(list, 6, async (m) => ({ ...msgOf(m), ...await bodyOf(m, ask) }));
      const r = readChain(msgs, mine, team, now), done = read ? await read : false;
      if (done) for (const m of msgs) m.unread = false;
      const cut = (/** @type {string} */ s) => (s.length > MAX_ENTRY ? `${s.slice(0, MAX_ENTRY)}…` : s);
      return sendJson(res, 200, {
        on: true, line: { ...line(msgs, r), id: body.id }, added: r.added,
        asks: r.asks.map((/** @type {any} */ x) => ({ s: x.s, k: x.k, n: x.n || x.a, t: x.t, wall: x.wall })),
        chain: r.chain.slice(-MAX_CHAIN * 2).map((/** @type {any} */ e) => ({ n: e.n || e.a, a: e.a, t: e.t, wall: e.wall, us: e.us, me: e.me, text: cut(e.text), foot: cut(e.foot), quoted: !e.real, asks: e.asks.map((/** @type {any} */ x) => x.s), ...(e.files ? { files: e.files } : {}) })),
      });
    } catch (e) {
      const code = e instanceof MailError ? e.code : 'net';
      console.warn(`[mail] ${a} failed: ${code}`); // no names, no text, no addresses
      // the key is of no use any more: the page offers to connect again
      if (code === 'again') return sendJson(res, 200, { on: false, why: 'again' }, [noMail(cfg)]);
      return sendJson(res, code === 'rate' ? 429 : code === 'gone' ? 404 : code === 'net' ? 502 : 503, { error: code });
    }
  };
}

export default makeMail();
