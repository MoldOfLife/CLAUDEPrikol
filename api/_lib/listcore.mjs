/**
 * The shared list, as plain data: the same rules on the server and in the page (no imports, no I/O).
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

/** For every letter of `b` its place in `a`, or -1: the same start, the same end, the longest common part between. */
export function match(/** @type {string} */ a, /** @type {string} */ b) {
  /** @type {number[]} */
  const m = new Array(b.length).fill(-1);
  let s = 0, e = 0;
  const top = Math.min(a.length, b.length);
  while (s < top && a[s] === b[s]) { m[s] = s; s++; }
  while (e < top - s && a[a.length - 1 - e] === b[b.length - 1 - e]) { e++; m[b.length - e] = a.length - e; }
  const n = a.length - s - e, k = b.length - s - e;
  if (n < 1 || k < 1 || n * k > 4_000_000) return m;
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
export function mergeRuns(cur, base, next, me, known, all = false) {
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
  match(str(B), vis.map((i) => C[i].c).join('')).forEach((b, v) => { if (b >= 0) inCur[b] = vis[v]; });
  /** @type {Map<number, Ch>} */
  const kept = new Map();
  /** @type {Map<number, Ch[]>} */
  const added = new Map();
  let at = -1;
  match(str(B), str(N)).forEach((b, i) => {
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
  /** @type {Run[]} */
  const out2 = [];
  for (const op of ops) {
    const i = out.findIndex((b) => b.id === op.id);
    const cur = out[i];
    if (cur) for (const r of cur.r) if (sees(r, me, all)) out2.push(r);
    if (op.k === 'del') {
      if (!cur) continue;
      const r = mergeRuns(cur.r, op.base, [], me, known, all);
      if (r.length) out[i] = { ...cur, r, at: now }; else out.splice(i, 1);
      continue;
    }
    if (!cur) {
      if (op.base && sameRuns(op.base, op.runs)) continue; // someone removed the line; I only changed its look
      const b = { id: op.id, t: op.t, ...(op.d ? { d: true } : {}), r: mergeRuns([], [], op.runs, me, known, all), at: now };
      const a = op.after ? out.findIndex((x) => x.id === op.after) : -1;
      if (op.after && a < 0) out.push(b); else out.splice(a + 1, 0, b);
      continue;
    }
    const t = op.bt === undefined || op.t !== op.bt ? op.t : cur.t;
    const d = op.bd === undefined || op.d !== op.bd ? !!op.d : !!cur.d;
    const { d: _d, ...rest } = cur;
    out[i] = { ...rest, t, ...(d && t === 'ck' ? { d: true } : {}), r: mergeRuns(cur.r, op.base ?? [], op.runs, me, known, all), at: now };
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
// The team pastes them as parts with // between:
//   Load 70000001 // Order S100001 // Truck 400001 Doe, John Paul // Load Status Update
//   Order P100001 // Truck 401 // Roe, Richard // Trailer W10001 (Loaded) // Flat tire // Springfield, IL
// Their own words after it usually stand behind a dash; a breakdown usually ends with the city and the state.

const START = /\b(?:load|order|truck|trailer|shipment|po|pro|bol)\s*#?\s*[a-z]{0,4}-?\d[\w-]*\s*\/\//gi;
const DASH = /\s[-\u2013\u2014]/g;
const TOWN = /[^,/]{2,40},\s*([A-Z]{2})\b(?:\s+\d{5}(?:-\d{4})?\b)?/g;
const STATES = new Set(('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY '
  + 'AB BC MB NB NL NS ON PE QC SK').split(' '));
const HINT = /\/\/|\b(?:load|order|truck|trailer|re|fwd?|pro|po|bol|shipment|pickup|delivery|update)\b/i;
const town = (/** @type {string} */ s) => [...s.matchAll(TOWN)].find((m) => STATES.has(m[1]));

/**
 * Subjects with // : from `a` to `b`, the last part begins at `last`. Not `sure` = nothing says where the subject ends
 * and the last part is long, so it may hold the dispatcher's own words.
 */
export function chains(/** @type {string} */ text) {
  const from = [...text.matchAll(START)].map((m) => m.index).filter((i) => !/\/\/\s*$/.test(text.slice(0, i)));
  return from.flatMap((a, n) => {
    let s = text.slice(a, from[n + 1] ?? text.length), sure = false;
    const cut = (/** @type {number} */ i) => { s = s.slice(0, i); sure = true; };
    const lsu = /\bLoad Status Update\b/i.exec(s);
    if (lsu) cut(lsu.index + lsu[0].length);
    const own = s.search(/[\u0400-\u04ff]/); // Russian is never in a subject
    if (own >= 0) cut(own);
    for (const m of s.matchAll(DASH)) {
      const before = s.slice(0, m.index), t = town(before.slice(before.lastIndexOf('//') + 2));
      // a dash with more parts after it belongs to the subject, unless the city and the state are already there
      if (!s.includes('//', m.index) || t) { cut(m.index); break; }
    }
    const end = s.lastIndexOf('//') + 2, t = town(s.slice(end));
    if (t) cut(end + t.index + t[0].length);
    s = s.replace(/(?:[\s,;:]|\/\/)+$/, '');
    const last = s.lastIndexOf('//') + 2;
    if (last < 2) return [];
    return [{ a, b: a + s.length, last: a + last, sure: sure || s.slice(last).trim().split(/\s+/).length <= 3 }];
  });
}

/** Did somebody say by hand where the subjects of this line are? Then nobody guesses any more. */
export const byHand = (/** @type {Block} */ b) => b.r.some((r) => /[mn]/.test(r.f ?? ''));

/** Is there something in the line that may be a subject the rules do not know? Then the AI looks at it. */
export function needsAi(/** @type {string} */ text) {
  let rest = '', at = 0;
  for (const c of chains(text)) if (c.sure) { rest += `${text.slice(at, c.a)} `; at = c.b; }
  rest += text.slice(at);
  return rest.trim().length >= 12 && /\d{4,}/.test(rest) && HINT.test(rest);
}
/** The part of a line everybody may see: hidden text never goes to the AI. */
export const openText = (/** @type {Block} */ b) => toRuns(toChars(b.r.filter((r) => !r.w)).map((x) => ({ ...x, f: '', by: '' }))).map((r) => r.s).join('');

/**
 * Places of the subjects in the text: what people marked by hand, then the rules, then what the AI found elsewhere.
 * Inside a subject with // the AI may only say where the last part ends: it tends to stop too early.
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
  for (const c of chains(text)) add(c.a, (c.sure ? undefined : ai.find(([x, y]) => x < c.last && y > c.last && y <= c.b))?.[1] ?? c.b, c.b);
  for (const [a, b] of ai) add(a, b);
  return out.sort((a, b) => a[0] - b[0]);
}
