/**
 * The shared list, as plain data: the same rules on the server and in the page (no I/O, imports only the book of subjects).
 *
 * A list is lines ("blocks"); a line is pieces of text ("runs"). Every piece knows who wrote it, so when Augustin adds
 * to Danu's line both names stay. A piece may be hidden: `w` = who else may see it, `o` = who hid it.
 * Several people edit at once: a change is sent as "it was this, now it is that" and is put into the newest text
 * letter by letter (see mergeRuns), so nobody overwrites anybody.
 *
 * @typedef {{ s: string, f?: string, by: string, w?: string, o?: string }} Run  f: letters of FLAGS; w: ids with commas
 * @typedef {{ id: string, t: string, d?: boolean, r: Run[], at: number, m?: string[], mh?: string }} Block
 * @typedef {{ c: string, f: string, by: string, w: string, o: string }} Ch
 * @typedef {{ k: 'set', id: string, after: string|null, t: string, bt?: string, d?: boolean, bd?: boolean, base: Run[]|null, runs: Run[] }
 *   | { k: 'del', id: string, base: Run[] }} Op
 */

import { SUBJECT_BOOK } from './subjectbook.mjs';

export const TYPES = ['p', 'h1', 'h2', 'li', 'ck', 'qt'];
/** b bold, i italic, s struck, h marker, c red; set by hand: m = this is an e-mail subject, n = this is not one */
export const FLAGS = 'bishcmn';
export const WEEK_MS = 7 * 86_400_000;
export const MAX_LINE = 4000;
export const MAX_BLOCKS = 600;
const GONE_MAX = 60;

export const textOf = (/** @type {Run[]} */ runs) => runs.map((r) => r.s).join('');
const flags = (/** @type {unknown} */ f) => (typeof f === 'string' ? [...FLAGS].filter((x) => f.includes(x)).join('') : '');
const low = (/** @type {string} */ c) => c >= '\udc00' && c <= '\udfff';

/** @returns {Ch[]} */
export function toChars(/** @type {Run[]} */ runs) {
  const out = [];
  for (const r of runs) for (let i = 0; i < r.s.length; i++) out.push({ c: r.s[i], f: r.f ?? '', by: r.by, w: r.w ?? '', o: r.o ?? '' });
  return out;
}

/** Letters back into the fewest pieces; the two halves of an emoji never part. @returns {Run[]} */
export function toRuns(/** @type {Ch[]} */ chars) {
  /** @type {Run[]} */
  const out = [];
  /** @type {Ch|null} */
  let p = null;
  for (const x of chars) {
    const half = p !== null && low(x.c) && !low(p.c) && p.c >= '\ud800' && p.c <= '\udbff';
    if (p && (half || (x.f === p.f && x.by === p.by && x.w === p.w && x.o === p.o))) out[out.length - 1].s += x.c;
    else {
      out.push({ s: x.c, ...(x.f ? { f: x.f } : {}), by: x.by, ...(x.w ? { w: x.w, o: x.o } : {}) });
      p = x;
      continue;
    }
    p = { ...p, c: x.c };
  }
  return out;
}

/** A hidden piece is seen by its writer, by the one who hid it and by the people it is for; `all` = by the admin of the site too. */
export const sees = (/** @type {{ by: string, w?: string, o?: string }} */ x, /** @type {string} */ me, all = false) =>
  all || !x.w || x.o === me || x.by === me || x.w.split(',').includes(me);
/** Only its writer and the one who hid it say who sees it. */
export const mayHide = (/** @type {{ by: string, w?: string, o?: string }} */ x, /** @type {string} */ me) => !x.w || x.o === me || x.by === me;

/** A whole list may be for some people only (`w`): then only they and the one who started it know that it exists. */
export const seesList = (/** @type {{ by: string, w?: string }} */ l, /** @type {string} */ me, all = false) => all || !l.w || l.by === me || l.w.split(',').includes(me);
/** People for a list as they came from the page. '' = everybody; null = not a proper request. Never wider than asked. */
export function checkWho(/** @type {unknown} */ v, /** @type {string[]} */ team, /** @type {string} */ me) {
  if (!Array.isArray(v) || v.length > team.length || v.some((x) => !team.includes(x))) return null;
  return v.length ? [...new Set(v)].filter((x) => x !== me).sort().join(',') || me : '';
}

/** The list as `me` may see it: no trace of the rest, not even that it exists. @returns {Block[]} */
export function viewFor(/** @type {Block[]} */ blocks, /** @type {string} */ me, all = false) {
  return blocks.flatMap((b) => {
    const r = b.r.filter((x) => sees(x, me, all));
    if (b.r.length && !r.length) return [];
    if (r.length === b.r.length) return [b];
    const text = textOf(r);
    return [{ ...b, r: toRuns(toChars(r)), ...(b.m ? { m: b.m.filter((x) => text.includes(x)) } : {}) }];
  });
}

/** How much comparing one request may ask for: far more than people type, far less than would keep the server busy. */
const MATCH_ROOM = 40_000_000;
/** For every letter of `b` its place in `a`, or -1: the same start, the same end, the longest common part between (while there is `room` for it). */
export function match(/** @type {string} */ a, /** @type {string} */ b, room = { n: MATCH_ROOM }) {
  /** @type {number[]} */
  const m = new Array(b.length).fill(-1);
  let s = 0, e = 0;
  const top = Math.min(a.length, b.length);
  while (s < top && a[s] === b[s]) { m[s] = s; s++; }
  while (e < top - s && a[a.length - 1 - e] === b[b.length - 1 - e]) { e++; m[b.length - e] = a.length - e; }
  const n = a.length - s - e, k = b.length - s - e;
  if (n < 1 || k < 1 || n * k > Math.min(4_000_000, room.n)) return m;
  room.n -= n * k;
  const w = k + 1, t = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = k - 1; j >= 0; j--) t[i * w + j] = a[s + i] === b[s + j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
  for (let i = 0, j = 0; i < n && j < k;) {
    if (a[s + i] === b[s + j]) { m[s + j] = s + i; i++; j++; } else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) i++; else j++;
  }
  return m;
}

/**
 * The change base → next of one person, put into `cur` (which others may have changed since).
 * What `me` cannot see stays where it is. New letters are `me`'s, unless `known` says the piece was only moved here.
 * @param {Run[]} cur @param {Run[]} base @param {Run[]} next @param {string} me @param {(r: Run) => boolean} known
 */
export function mergeRuns(cur, base, next, me, known, all = false, room = { n: MATCH_ROOM }) {
  const C = toChars(cur), B = toChars(base), N = [];
  for (const r of next) {
    const w = r.w ?? '';
    const moved = known(r);
    const by = moved ? r.by : me;
    // a hidden piece keeps the one who hid it only if it was there before; otherwise the hiding is mine
    const o = w ? (moved || C.some((x) => x.w === w && x.o === r.o && sees(x, me, all)) ? r.o ?? me : me) : '';
    for (let i = 0; i < r.s.length; i++) N.push({ c: r.s[i], f: flags(r.f), by, w, o });
  }
  const vis = C.flatMap((x, i) => (sees(x, me, all) ? [i] : []));
  const str = (/** @type {Ch[]} */ l) => l.map((x) => x.c).join('');
  const inCur = new Array(B.length).fill(-1);
  match(str(B), vis.map((i) => C[i].c).join(''), room).forEach((b, v) => { if (b >= 0) inCur[b] = vis[v]; });
  /** @type {Map<number, Ch>} */
  const kept = new Map();
  /** @type {Map<number, Ch[]>} */
  const added = new Map();
  let at = -1;
  match(str(B), str(N), room).forEach((b, i) => {
    if (b >= 0) {
      if (inCur[b] < 0) return;
      at = inCur[b];
      const x = { ...C[at] }, was = B[b], now = N[i];
      if (now.f !== was.f) x.f = now.f;
      if (now.w !== was.w && mayHide(x, me)) { x.w = now.w; x.o = now.w ? me : ''; }
      kept.set(at, x);
    } else {
      const l = added.get(at);
      if (l) l.push(N[i]); else added.set(at, [N[i]]);
    }
  });
  const mine = new Set(inCur.filter((i) => i >= 0));
  /** @type {Ch[]} */
  const out = [...(added.get(-1) ?? [])];
  C.forEach((x, i) => {
    const k = kept.get(i);
    if (k) out.push(k); else if (!mine.has(i)) out.push(x); // not mine to delete: hidden from me, or written meanwhile
    out.push(...(added.get(i) ?? []));
  });
  return toRuns(out);
}

const sameRuns = (/** @type {Run[]} */ a, /** @type {Run[]} */ b) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** What turns `from` into `to`, line by line. @returns {Op[]} */
export function diffOps(/** @type {Block[]} */ from, /** @type {Block[]} */ to) {
  const old = new Map(from.map((b) => [b.id, b])), here = new Set(to.map((b) => b.id));
  /** @type {Op[]} */
  const ops = [];
  to.forEach((b, i) => {
    const a = old.get(b.id);
    if (a === b || (a && a.t === b.t && !!a.d === !!b.d && sameRuns(a.r, b.r))) return;
    ops.push({ k: 'set', id: b.id, after: i ? to[i - 1].id : null, t: b.t, d: !!b.d, ...(a ? { bt: a.t, bd: !!a.d } : {}), base: a ? a.r : null, runs: b.r });
  });
  for (const a of from) if (!here.has(a.id)) ops.push({ k: 'del', id: a.id, base: a.r });
  return ops;
}

/**
 * Put one person's changes into the list. `gone` remembers pieces taken out lately, so that a line cut in two,
 * moved or brought back with Undo still belongs to the one who wrote it.
 * @param {Block[]} blocks @param {Op[]} ops @param {string} me @param {number} now @param {{ gone?: Run[], trust?: boolean, all?: boolean }} [o]
 * @returns {{ blocks: Block[], gone: Run[] }}
 */
export function applyOps(blocks, ops, me, now, { gone = [], trust = false, all = false } = {}) {
  const pool = [...blocks.flatMap((b) => b.r), ...gone].filter((r) => sees(r, me, all));
  const known = (/** @type {Run} */ r) => trust || pool.some((p) => p.by === r.by && (p.w ?? '') === (r.w ?? '') && (p.o ?? '') === (r.o ?? '') && p.s.includes(r.s));
  let out = [...blocks];
  const room = { n: MATCH_ROOM };
  /** @type {Run[]} */
  const out2 = [];
  for (const op of ops) {
    const i = out.findIndex((b) => b.id === op.id);
    const cur = out[i];
    if (cur) for (const r of cur.r) if (sees(r, me, all)) out2.push(r);
    if (op.k === 'del') {
      if (!cur) continue;
      const r = mergeRuns(cur.r, op.base, [], me, known, all, room);
      if (r.length) out[i] = { ...cur, r, at: now }; else out.splice(i, 1);
      continue;
    }
    if (!cur) {
      if (op.base && sameRuns(op.base, op.runs)) continue; // someone removed the line; I only changed its look
      const b = { id: op.id, t: op.t, ...(op.d ? { d: true } : {}), r: mergeRuns([], [], op.runs, me, known, all, room), at: now };
      const a = op.after ? out.findIndex((x) => x.id === op.after) : -1;
      if (op.after && a < 0) out.push(b); else out.splice(a + 1, 0, b);
      continue;
    }
    const t = op.bt === undefined || op.t !== op.bt ? op.t : cur.t;
    const d = op.bd === undefined || op.d !== op.bd ? !!op.d : !!cur.d;
    const { d: _d, ...rest } = cur;
    out[i] = { ...rest, t, ...(d && t === 'ck' ? { d: true } : {}), r: mergeRuns(cur.r, op.base ?? [], op.runs, me, known, all, room), at: now };
  }
  return { blocks: out, gone: [...out2, ...gone].filter((r, i, l) => r.s.length < 1000 && l.indexOf(r) === i).slice(0, GONE_MAX) };
}

const ID = /^[a-z0-9]{6,24}$/;
export const okId = (/** @type {unknown} */ v) => typeof v === 'string' && ID.test(v);

/** Changes as they came from the page: every field checked, unknown people dropped. Null = not a proper request. */
export function checkOps(/** @type {unknown} */ v, /** @type {string[]} */ team, /** @type {string} */ me) {
  if (!Array.isArray(v) || v.length > MAX_BLOCKS * 2) return null;
  const who = (/** @type {unknown} */ x) => typeof x === 'string' && x.length <= 40 && /^[\w:.+-]+$/.test(x);
  /** @returns {Run[]|null} */
  const runs = (/** @type {unknown} */ l) => {
    if (!Array.isArray(l) || l.length > 800) return null;
    /** @type {Run[]} */
    const out = [];
    let n = 0;
    for (const r of l) {
      if (typeof r?.s !== 'string' || !who(r.by)) return null;
      // eslint-disable-next-line no-control-regex
      const s = r.s.replace(/[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, '');
      n += s.length;
      if (n > MAX_LINE) return null;
      const w = typeof r.w === 'string' ? [...new Set(r.w.split(','))].filter((x) => team.includes(x)).sort().join(',') : '';
      if (s) out.push({ s, ...(flags(r.f) ? { f: flags(r.f) } : {}), by: r.by, ...(w || r.w ? { w: w || me, o: who(r.o) ? r.o : me } : {}) });
    }
    return out;
  };
  /** @type {Op[]} */
  const out = [];
  for (const o of v) {
    if (!okId(o?.id)) return null;
    if (o.k === 'del') {
      const base = runs(o.base);
      if (!base) return null;
      out.push({ k: 'del', id: o.id, base });
    } else if (o.k === 'set') {
      const next = runs(o.runs), base = o.base === null ? null : runs(o.base);
      if (!next || (o.base !== null && !base) || !TYPES.includes(o.t) || !(o.after === null || okId(o.after))) return null;
      out.push({ k: 'set', id: o.id, after: o.after, t: o.t, d: o.d === true, ...(TYPES.includes(o.bt) ? { bt: o.bt, bd: o.bd === true } : {}), base, runs: next });
    } else return null;
  }
  return out;
}

// ---- e-mail subjects in a line ----
// The team pastes them. Its own threads are parts with // between and begin with the numbers (the mask):
//   Load 70000001 // Order S100001 // Truck 400001 Doe, John Paul // Load Status Update
//   Order P100001 // Truck 401 // Roe, Richard // Trailer W10001 (Loaded) // Flat tire // Springfield, IL
// What brokers send begins with what they want or with their name, the numbers come later:
//   MacroPoint Tracking Invite - Load #70000001 // Order #S100001
//   Echo Global Logistics - Load #70000001 - Rate Confirmation
// The dispatcher's own words after a subject usually stand behind a dash; a breakdown ends with the city and the state.
// All the known ones are in subjectbook.mjs. If in doubt, take less: a shorter piece still finds the e-mail, a longer one does not.

const NUM = /\b(?:load|order|truck|trailer|shipment|invoice|po|pro|bol)(?:\s*#\s*|\s+|(?=\d))[a-z]{0,4}-?\d[\w-]*/gi;
const DASH = /\s[-\u2013\u2014]/g;
const TOWN = /[^,/]{2,40},\s*([A-Z]{2})\b(?:\s+\d{5}(?:-\d{4})?\b)?/g;
const STATES = new Set(('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY '
  + 'AB BC MB NB NL NS ON PE QC SK').split(' '));
const HINT = /\/\/|\b(?:load|order|truck|trailer|re|fwd?|pro|po|bol|shipment|invoice|pickup|delivery|update)\b/i;
const town = (/** @type {string} */ s) => [...s.matchAll(TOWN)].find((m) => STATES.has(m[1]));

const COMPANY = "(?:[A-Z][\\w&.'-]*\\s+){1,5}(?:LLC|L\\.L\\.C|INC|Inc|CORP|Corp|LTD|Ltd)\\b\\.?";
const AT_COMPANY = new RegExp(`\\s[-\\u2013\\u2014]\\s+(${COMPANY})`, 'g');
/** A part behind a dash that still belongs to a broker's subject. */
const MORE = new RegExp(`^\\s+[-\\u2013\\u2014]\\s+(?:(?:(?:Revised|REVISED|Updated|UPDATED|Signed|SIGNED)\\s+)?(?:Rate Con(?:firmation)?|RATE CON(?:FIRMATION)?|Load Tender|LOAD TENDER|Booking Confirmation|BOOKING CONFIRMATION)\\b|${COMPANY})(?:\\s*\\([^()]*\\))?`);
/** Words a broker's subject begins with; before a dash nothing else counts, the dispatcher may have written it. */
const KIND = /\b(?:request|confirmation|rate con|tender|setup|coi|w-?9|invite|alert|needed|required|copy|notice|remittance|cancell?ed load|logistics|freight|brokerage|transportation)\b/i;
/** Before a colon these are a part of the subject, other words are not: "Watch: ...". */
const COLON = /\b(?:urgent|alert|notice|update|important|required|attention|reminder)\s*$/i;
const OWN = /^(?:call|ask|reply|answer|see|watch|find|send|wait|waiting|todo|note|check(?!\s+call)|follow(?!\s*-?up))\s+/i;

const BOOK = Object.values(SUBJECT_BOOK).flat(), OURS = /^(?:load|order|truck|invoice)\s*#?\s*\w*\d/i;
const longest = (/** @type {string[]} */ l) => [...new Set(l.map((x) => x.trim().toLowerCase()))].sort((x, y) => y.length - x.length);
/** How our own threads end (Detention Request, Loaded & Rolling) and how the others begin (Status Update Request). */
const ENDS = longest(BOOK.filter((x) => OURS.test(x) && !town(x)).map((x) => x.slice(x.lastIndexOf('//') + 2)));
const HEADS = longest(BOOK.filter((x) => !OURS.test(x)).map((x) => x.split(/\s+(?:-|\/\/)\s+/)[0]));

/**
 * The words of a broker before the first number: where they begin in `left` (its length = there are none).
 * `open` = something before them may belong to the subject too.
 */
function head(/** @type {string} */ left, /** @type {boolean} */ mask) {
  const none = { at: left.length, open: false }, sep = /(\/\/|(?:\s|^)[-\u2013\u2014])\s*$/.exec(left);
  if (!sep) return none;
  let to = sep.index, dash = sep[1] !== '//', at = left.length;
  if (dash && mask) return none; // our own thread begins with its numbers
  // after Russian words or Re: the subject begins for certain; after a comma or at the start of the line only perhaps
  let from = 0, clean = false;
  for (const m of left.slice(0, to).matchAll(/[\u0400-\u04ff]|(?:^|[^\w])(?:re|fwd?)\s*:|[,;!?"\u00ab\u00bb\u201c\u201d\n]|:/gi)) {
    if (m[0] === ':' && COLON.test(left.slice(from, m.index))) continue;
    from = m.index + m[0].length;
    clean = !/^[,;!?]$/.test(m[0]);
  }
  for (;;) { // part by part to the left
    const cut = Math.max(from, ...[...left.slice(from, to).matchAll(/\/\/|\s[-\u2013\u2014](?=\s)/g)].map((m) => from + m.index + m[0].length));
    const lead = /^[\s.:)/\u2013\u2014-]*/.exec(left.slice(cut, to))?.[0].length ?? 0, seg = left.slice(cut + lead, to).trimEnd();
    if (!seg) return { at, open: false };
    let x = 0;
    if (!(clean && cut === from)) { // the words written like a title, the dispatcher's own ones are before them
      const words = [...seg.matchAll(/\S+/g)];
      x = seg.length;
      for (let i = words.length - 1; i >= 0 && /^[A-Z0-9&/(#[][^\s\u0103\u00e2\u00ee\u0219\u021b\u015f\u0163]*$/.test(words[i][0]); i--) x = words[i].index;
      const known = HEADS.find((h) => seg.toLowerCase().endsWith(h) && !/\w/.test(seg[seg.length - h.length - 1] ?? ''));
      if (known) x = Math.min(x, seg.length - known.length);
      x += (/^[\s&/]*/.exec(seg.slice(x))?.[0].length ?? 0);
      x += (OWN.exec(seg.slice(x))?.[0].length ?? 0);
    }
    const part = seg.slice(x);
    if (!part || (dash && !KIND.test(part) && !HEADS.includes(part.toLowerCase()))) return { at, open: true };
    at = cut + lead + x;
    if (x > 0) return { at, open: true };
    if (cut === from) return { at, open: false };
    const s = /(\/\/|\s[-\u2013\u2014])\s*$/.exec(left.slice(0, cut));
    if (!s) return { at, open: false };
    to = s.index;
    dash = s[1] !== '//';
  }
}

/** From the first number to the end; `sure` = something says that the subject ends there. */
function rest(/** @type {string} */ s, /** @type {boolean} */ mask) {
  let sure = false;
  const cut = (/** @type {number} */ i) => { s = s.slice(0, i); sure = true; };
  const lsu = /\bLoad Status Update\b/i.exec(s);
  if (lsu) cut(lsu.index + lsu[0].length);
  const own = s.search(/[\u0400-\u04ff]/); // Russian is never in a subject
  if (own >= 0) cut(own);
  let more = false;
  for (const m of s.matchAll(DASH)) {
    const before = s.slice(0, m.index), t = town(before.slice(before.lastIndexOf('//') + 2)), last = !s.includes('//', m.index);
    let e = m.index;
    if (!mask && last) for (let q; (q = MORE.exec(s.slice(e)));) { e += q[0].length; more = true; }
    // a dash with more parts after it belongs to the subject, unless the city and the state are already there
    if (last || t) { cut(e); break; }
  }
  const trim = () => { s = s.replace(/(?:[\s,;:]|\/\/)+$/, ''); };
  trim();
  if (!more) {
    const at = s.lastIndexOf('//') + 2, end = at < 2 ? 0 : at + (/^\s*/.exec(s.slice(at))?.[0].length ?? 0), l = s.slice(end);
    const t = town(l), n = /^(?:load|order|shipment|invoice|po|pro|bol)(?:\s*#\s*|\s+|(?=\d))[a-z]{0,4}-?\d[\w-]*(?:\s*\([^()]*\))?/i.exec(l), c = new RegExp(`^${COMPANY}`).exec(l);
    const k = ENDS.find((x) => l.toLowerCase().startsWith(x) && /^(?:$|\s+[a-z]|[,.;:!](?:\s|$))/.test(l.slice(x.length)));
    if (n) cut(end + n[0].length); else if (c) cut(end + c[0].length); else if (t) cut(end + t.index + t[0].length); else if (k) cut(end + k.length);
    trim();
  }
  const last = s.lastIndexOf('//') + 2;
  return { s, last, more, sure: sure || s.slice(last).trim().split(/\s+/).length <= 3 };
}

/**
 * The subjects the rules know: from `a` to `b`, the last part begins at `last`. Not `sure` = nothing says where the subject
 * ends and the last part is long, so it may hold the dispatcher's own words; `open` = it may begin earlier.
 */
export function chains(/** @type {string} */ text) {
  const ids = [...text.matchAll(NUM)].map((m) => {
    const e = m.index + m[0].length;
    // the number is followed by //, a name may stand between: Truck 401 Roe, Al //
    return { i: m.index, e, firm: false, parts: /^(?:\s+[A-Z(][\w.,'()-]*){0,6}\s*\/\//.test(text.slice(e, e + 120)), in: /\/\/\s*$/.test(text.slice(0, m.index)) };
  });
  const firms = [...text.matchAll(AT_COMPANY)].map((m) => ({ i: m.index + m[0].length - m[1].length, e: m.index + m[0].length, firm: true, parts: false, in: false }));
  /** @type {{ a: number, b: number, last: number, sure: boolean, open: boolean }[]} */
  const out = [];
  let from = 0;
  for (const x of [...ids, ...firms].sort((p, q) => p.i - q.i)) {
    if (x.i < from) continue;
    const s = text.slice(x.i, ids.find((y) => y.i > x.i && y.parts && !y.in)?.i ?? text.length), mask = /^(?:load|order)\b[^/]*\/\/.*?\btruck\s*#?\s*\d/i.test(s);
    const h = head(text.slice(from, x.i), mask), a = from + h.at, r = x.firm ? { s: text.slice(x.i, x.e), last: 1, more: false, sure: true } : rest(s, mask);
    if (a === x.i && (x.firm || !(r.more || r.last >= 2))) continue;
    const b = x.i + r.s.length;
    out.push({ a, b, last: x.i + Math.max(r.last, 1), sure: r.sure, open: h.open });
    from = b;
  }
  return out;
}

/** Did somebody say by hand where the subjects of this line are? Then nobody guesses any more. */
export const byHand = (/** @type {Block} */ b) => b.r.some((r) => /[mn]/.test(r.f ?? ''));

/** Is there something in the line that may be a subject the rules do not know? Then the AI looks at it. */
export function needsAi(/** @type {string} */ text) {
  let rest = '', at = 0;
  for (const c of chains(text)) if (c.sure && !c.open) { rest += `${text.slice(at, c.a)} `; at = c.b; }
  rest += text.slice(at);
  return rest.trim().length >= 12 && /\d{4,}/.test(rest) && (HINT.test(rest) || KIND.test(rest));
}
/** The part of a line everybody may see: hidden text never goes to the AI. */
export const openText = (/** @type {Block} */ b) => toRuns(toChars(b.r.filter((r) => !r.w)).map((x) => ({ ...x, f: '', by: '' }))).map((r) => r.s).join('');

/**
 * Places of the subjects in the text: what people marked by hand, then the rules, then what the AI found elsewhere.
 * Inside a subject with // the AI may only say where the last part ends (it tends to stop too early) and where an open one begins.
 * @param {string} text @param {string[]} [found] @param {Run[]} [runs] @returns {[number, number][]}
 */
export function subjectSpans(text, found = [], runs = []) {
  /** @type {[number, number][]} */
  const out = [];
  /** @type {[number, number][]} */
  const taken = [];
  const hand = runs.flatMap((r) => new Array(r.s.length).fill(r.f?.includes('m') ? 'm' : r.f?.includes('n') ? 'n' : ''));
  for (let i = 0, e = 0; i < hand.length; i = e + 1) {
    for (e = i; hand[e] === 'm';) e++;
    if (e > i) { out.push([i, e]); taken.push([i, e]); }
  }
  const add = (/** @type {number} */ a, /** @type {number} */ b, till = b) => {
    if (b > a && !taken.some(([x, y]) => a < y && x < b) && !hand.slice(a, b).includes('n')) out.push([a, b]);
    taken.push([a, till]);
  };
  /** @type {[number, number][]} */
  const ai = [];
  for (const s of found) for (let i = text.indexOf(s); s && i >= 0; i = text.indexOf(s, i + s.length)) ai.push([i, i + s.length]);
  for (const c of chains(text)) {
    const from = c.open ? ai.find(([x, y]) => x < c.a && y > c.a && !taken.some(([, q]) => q > x && q <= c.a))?.[0] : undefined;
    add(from ?? c.a, (c.sure ? undefined : ai.find(([x, y]) => x < c.last && y > c.last && y <= c.b))?.[1] ?? c.b, c.b);
  }
  for (const [a, b] of ai) add(a, b);
  return out.sort((a, b) => a[0] - b[0]);
}
