/**
 * Driver hours from an ELD screenshot (Samsara, Motive and others): what stands next to the words
 * Drive, Shift and Cycle, the duty status, and how long it lasts. Pure code: words with their places in,
 * minutes out. The same rules read the text the AI copied from the picture, so a time is never
 * recalculated by the AI itself.
 */
export type EldStatus = 'sleeper' | 'off' | 'drive';
export type EldKey = 'drive' | 'shift' | 'cycle';
export const ELD_KEYS: EldKey[] = ['drive', 'shift', 'cycle'];
/** No clock can show more than this (minutes): 11 h, 14 h, 70 h. */
export const ELD_MAX: Record<EldKey, number> = { drive: 660, shift: 840, cycle: 4200 };
/** One driver on the picture. null: not on the picture. `rest`: minutes in the sleeper / off duty so far. */
export interface EldDriver { name: string; status: EldStatus | null; rest: number | null; drive: number | null; shift: number | null; cycle: number | null }
/** A word (or a piece of text) and its box; any unit, as long as it is the same one across and down. */
export interface Word { text: string; x: number; y: number; w: number; h: number }

const none = (): EldDriver => ({ name: '', status: null, rest: null, drive: null, shift: null, cycle: null });

// a clock face ("6:24", "06:24:10", not "6:24 PM") or units ("6h 24m", "1d 2h", "45 min"); a minus means the limit is already passed
const CLOCK = String.raw`-?\d{1,3}\s?:\s?[0-5]\d(?::[0-5]\d)?(?![\d:])(?!\s*[ap]\.?\s?m\b)`;
const UNITS = String.raw`-?(?:\d{1,2}\s*d(?:ays?)?\s*)?\d{1,3}\s*h(?:(?:ou)?rs?|our)?(?![a-z])\.?(?:\s*\d{1,2}\s*m(?:in(?:ute)?s?)?(?![a-z]))?|-?\d{1,2}\s*m(?:in(?:ute)?s?)?(?![a-z])`;
const TIME = new RegExp(String.raw`(?<![\d:.,/#-])(?:${CLOCK}|${UNITS})`, 'gi');

/** "6:24", "6h 24m", "24m", "-0:10" (= 0) → minutes; null when it is not a length of time. */
export function parseDuration(text: string): number | null {
  const s = text.trim().toLowerCase();
  if (!s) return null;
  const c = /^(-?)(\d{1,3})\s?:\s?([0-5]\d)(?::[0-5]\d)?$/.exec(s);
  if (c) return c[1] ? 0 : Number(c[2]) * 60 + Number(c[3]);
  const u = /^(-?)(?:(\d{1,2})\s*d(?:ays?)?)?\s*(?:(\d{1,3})\s*h(?:(?:ou)?rs?|our)?\.?)?\s*(?:(\d{1,2})\s*m(?:in(?:ute)?s?)?\.?)?$/.exec(s);
  if (!u || (u[2] === undefined && u[3] === undefined && u[4] === undefined)) return null;
  return u[1] ? 0 : Number(u[2] ?? 0) * 1440 + Number(u[3] ?? 0) * 60 + Number(u[4] ?? 0);
}

type LabelKind = EldKey | 'break' | 'rest' | 'other';
/** In this order: "Cycle tomorrow" is not the cycle, "Time until break" is not the drive. */
const LABELS: [LabelKind, RegExp][] = [
  ['other', /cycle\s+(?:left\s+|remaining\s+)?tomorrow|(?:drive|driving|driven|shift|cycle|on[- ]?duty)\s+(?:time\s+|hours\s+)?(?:used|today|total|started)|(?:hours|time)\s+(?:used|worked|driven)|recap|violations?/gi],
  ['break', /(?:time\s+)?(?:until|til|till|to)\s+(?:next\s+)?break|(?:rest\s+)?break(?:\s+(?:in|due|left|remaining))?/gi],
  ['rest', /(?:time\s+)?in\s+(?:current\s+|duty\s+)*status|status\s+(?:time|duration)/gi],
  ['cycle', /cycle(?:\s+(?:time|hours))?(?:\s+(?:left|remaining|available))?/gi],
  ['shift', /(?:shift|(?:on[- ]?)?duty\s+window)(?:\s+(?:time|hours))?(?:\s+(?:left|remaining|available))?/gi],
  ['drive', /drive(?!r)(?:\s+(?:time|hours))?(?:\s+(?:left|remaining|available))?|driving\s+(?:time\s+|hours\s+)?(?:left|remaining|available)/gi],
];
const STATUSES: [EldStatus, RegExp][] = [
  ['sleeper', /\bsleeper(?:\s+berth)?\b|\bs\/?b\b/gi], ['off', /\boff[- ]?duty\b/gi],
  ['drive', /\bdriving\b(?!\s+(?:time|hours|left|remaining|available))|\bon[- ]?duty\b(?!\s+window)/gi],
];

interface Mark<K> { kind: K; x: number; y: number; w: number; h: number; row: number }
interface Time extends Mark<'time'> { min: number }
interface Phrase { text: string; words: Word[]; at: number[]; row: number; x: number; y: number; w: number; h: number }

const cx = (b: { x: number; w: number }) => b.x + b.w / 2;
const cy = (b: { y: number; h: number }) => b.y + b.h / 2;

/** One letter read wrong in the name of a clock ("Drlve", "Cyc1e") is put right; "driver" is another word. */
function fixName(text: string): string {
  const w = text.toLowerCase();
  // "ri" and "if" run together in small capitals: "DWVE", "SHWT"
  const i = w.length === 4 ? w.indexOf('w') : -1;
  if (i > 0) return ELD_KEYS.find((k) => k.slice(0, i) === w.slice(0, i) && k.slice(i + 2) === w.slice(i + 1)) ?? text;
  if (w.length !== 5) return text;
  return ELD_KEYS.find((k) => k !== w && [...k].filter((c, i) => c !== w[i]).length === 1) ?? text;
}

/** Words → rows → phrases: words close together on one row ("Drive remaining", "6h 24m"). */
function phrases(words: Word[]): Phrase[] {
  const rows: Word[][] = [];
  for (const w of words.filter((x) => x.text.trim()).map((x) => ({ ...x, text: fixName(x.text.trim()) })).sort((a, b) => cy(a) - cy(b) || a.x - b.x)) {
    const row = rows.find((r) => Math.abs(cy(r[0]) - cy(w)) < Math.min(r[0].h, w.h) * 0.6);
    if (row) row.push(w); else rows.push([w]);
  }
  const out: Phrase[] = [];
  rows.forEach((r, row) => {
    r.sort((a, b) => a.x - b.x);
    let cur: Word[] = [];
    const end = () => {
      if (!cur.length) return;
      let text = '';
      const at: number[] = [];
      for (const w of cur) { if (text) text += ' '; at.push(text.length); text += w.text.trim(); }
      const x = cur[0].x, y = Math.min(...cur.map((w) => w.y));
      out.push({ text, words: cur, at, row, x, y, w: Math.max(...cur.map((w) => w.x + w.w)) - x, h: Math.max(...cur.map((w) => w.y + w.h)) - y });
      cur = [];
    };
    for (const w of r) {
      const p = cur[cur.length - 1];
      if (p && w.x - (p.x + p.w) > Math.max(p.h, w.h) * 0.9) end();
      cur.push(w);
    }
    end();
  });
  return out;
}

/** Every match of `re` in the phrase that does not lie on a piece already taken. */
function marks<K>(p: Phrase, re: RegExp, kind: K, taken: [number, number][]): (Mark<K> & { text: string })[] {
  const out: (Mark<K> & { text: string })[] = [];
  for (const m of p.text.matchAll(re)) {
    const a = m.index, b = a + m[0].trimEnd().length;
    if (!m[0].trim() || taken.some(([c, d]) => a < d && b > c)) continue;
    taken.push([a, b]);
    const ws = p.words.filter((w, i) => p.at[i] < b && p.at[i] + w.text.trim().length > a);
    const x = Math.min(...ws.map((w) => w.x)), y = Math.min(...ws.map((w) => w.y));
    out.push({ kind, text: m[0].trim(), row: p.row, x, y, w: Math.max(...ws.map((w) => w.x + w.w)) - x, h: Math.max(...ws.map((w) => w.y + w.h)) - y });
    // several marks inside one word ("Drive:6:24"): keep their order
    if (ws.length === 1) { const k = ws[0].w / Math.max(1, ws[0].text.trim().length), o = p.at[p.words.indexOf(ws[0])]; Object.assign(out[out.length - 1], { x: ws[0].x + (a - o) * k, w: (b - a) * k }); }
  }
  return out;
}

type Side = 'right' | 'left' | 'below' | 'above';
/** How far `t` is from the label on that side (in letter heights); null: not on that side. */
function distance(l: Mark<unknown>, t: Time, side: Side): number | null {
  const h = Math.max(l.h, t.h, 1e-9);
  if (side === 'right' || side === 'left') {
    if (l.row !== t.row && Math.abs(cy(l) - cy(t)) > h * 0.6) return null;
    const gap = side === 'right' ? t.x - (l.x + l.w) : l.x - (t.x + t.w);
    return gap > -h * 0.5 && gap < h * 60 ? Math.max(0, gap) / h : null;
  }
  const over = Math.min(l.x + l.w, t.x + t.w) - Math.max(l.x, t.x);
  if (over <= 0 && Math.abs(cx(l) - cx(t)) > Math.max(l.w, t.w) * 0.6) return null;
  const gap = side === 'below' ? t.y - (l.y + l.h) : l.y - (t.y + t.h);
  return gap > -h * 0.3 && gap < h * 8 ? Math.max(0, gap) / h + Math.abs(cx(l) - cx(t)) / h * 0.15 : null;
}
const fits = (kind: LabelKind, min: number) => (kind === 'drive' || kind === 'shift' || kind === 'cycle' ? min <= ELD_MAX[kind] : true);

/** One side for the whole picture: every label with its nearest free time there, the closest pairs first. */
function pair(labels: Mark<LabelKind>[], times: Time[], side: Side): Map<Mark<LabelKind>, Time> {
  const all = labels.flatMap((l) => times.flatMap((t) => {
    const d = distance(l, t, side);
    // a time behind another label belongs to that label
    const hidden = d !== null && labels.some((o) => { if (o === l) return false; const e = distance(o, t, side); return e !== null && e < d - 0.01; });
    return d === null || hidden || !fits(l.kind, t.min) ? [] : [{ l, t, d }];
  })).sort((a, b) => a.d - b.d);
  const got = new Map<Mark<LabelKind>, Time>(), used = new Set<Time>();
  for (const { l, t } of all) if (!got.has(l) && !used.has(t)) { got.set(l, t); used.add(t); }
  return got;
}

/** All the drivers on the picture: usually one; several when a table of drivers was captured. */
export function readEld(words: Word[]): EldDriver[] {
  const ph = phrases(words);
  const labels: Mark<LabelKind>[] = [], times: Time[] = [];
  const said: (Mark<EldStatus> & { text: string })[] = [];
  for (const p of ph) {
    const taken: [number, number][] = [];
    for (const [k, re] of LABELS) labels.push(...marks(p, re, k, taken));
    for (const [k, re] of STATUSES) said.push(...marks(p, re, k, taken));
    for (const m of marks(p, TIME, 'time' as const, taken)) { const min = parseDuration(m.text); if (min !== null) times.push({ ...m, min }); }
  }
  // "Driving" is the status, but some ELDs also call the clock so: it counts as the clock only when nothing says "Drive"
  if (!labels.some((l) => l.kind === 'drive') && labels.some((l) => l.kind === 'shift' || l.kind === 'cycle')) {
    for (const s of said.filter((x) => /^driving$/i.test(x.text))) labels.push({ ...s, kind: 'drive' });
  }
  const core = labels.filter((l) => l.kind === 'drive' || l.kind === 'shift' || l.kind === 'cycle');
  if (!core.length || !times.length) return [];

  const table = tableRows(ph, labels, times, said);
  if (table.length > 1) return table;

  let best: Map<Mark<LabelKind>, Time> | null = null, score = -1;
  for (const side of ['right', 'below', 'above', 'left'] as Side[]) {
    const got = pair(labels, times, side);
    const keys = new Set([...got.keys()].map((l) => l.kind).filter((k) => (ELD_KEYS as string[]).includes(k)));
    const far = [...got].reduce((n, [l, t]) => n + (distance(l, t, side) ?? 0), 0) / Math.max(1, got.size);
    const s = keys.size * 100 + got.size * 10 - Math.min(9, far);
    if (keys.size && s > score) { best = got; score = s; }
  }
  if (!best) return [];
  const d = table[0] ?? none();
  const used = new Set<Time>();
  for (const [l, t] of best) {
    used.add(t);
    if (l.kind === 'rest') d.rest ??= t.min;
    else if (l.kind === 'drive' || l.kind === 'shift' || l.kind === 'cycle') d[l.kind] ??= t.min;
  }
  const kinds = new Set(said.filter((s) => !labels.some((l) => l.x === s.x && l.y === s.y)).map((s) => s.kind));
  // a legend with all the statuses (the log graph) says nothing about the current one
  d.status = kinds.size === 1 ? [...kinds][0] : null;
  if (d.rest === null && (d.status === 'sleeper' || d.status === 'off')) {
    const free = times.filter((t) => !used.has(t));
    const near = said.flatMap((s) => free.flatMap((t) => (['right', 'below'] as Side[]).flatMap((side) => { const n = distance(s, t, side); return n !== null && n < (side === 'right' ? 60 : 6) ? [{ t, n }] : []; }))).sort((a, b) => a.n - b.n)[0];
    if (near) d.rest = near.t.min;
  }
  if (d.status === 'drive') d.rest = null;
  return d.drive === null && d.shift === null && d.cycle === null ? [] : [d];
}

/** A table: the clock names in one row, the drivers below it, one per row. */
function tableRows(ph: Phrase[], labels: Mark<LabelKind>[], times: Time[], said: Mark<EldStatus>[]): EldDriver[] {
  const head = labels.filter((l) => labels.filter((o) => Math.abs(cy(o) - cy(l)) < Math.max(o.h, l.h) * 1.2).length >= 2);
  if (head.length < 2) return [];
  const bottom = Math.max(...head.map((l) => l.y + l.h));
  const rows = [...new Set(times.filter((t) => t.y > bottom - t.h * 0.3).map((t) => t.row))];
  const out: EldDriver[] = [];
  for (const row of rows) {
    const d = none();
    let n = 0;
    for (const t of times.filter((x) => x.row === row)) {
      const l = head.map((o) => ({ o, d: Math.abs(cx(o) - cx(t)) })).sort((a, b) => a.d - b.d)[0];
      if (!l || l.d > Math.max(l.o.w, t.w)) continue;
      if (l.o.kind === 'rest') d.rest ??= t.min;
      else if ((l.o.kind === 'drive' || l.o.kind === 'shift' || l.o.kind === 'cycle') && fits(l.o.kind, t.min)) { if (d[l.o.kind] === null) { d[l.o.kind] = t.min; n++; } }
    }
    if (n < 2) continue;
    const st = said.filter((s) => s.row === row);
    d.status = st.length ? st[0].kind : null;
    if (d.status === 'drive') d.rest = null;
    const first = ph.filter((p) => p.row === row).sort((a, b) => a.x - b.x)[0];
    d.name = first && !times.some((t) => t.row === row && t.x < first.x + first.w) && !st.some((s) => s.x < first.x + first.w) ? first.text.slice(0, 60) : '';
    out.push(d);
  }
  return out;
}

/** Text copied from the ELD page: lines are rows; tabs (or wide gaps) are the columns of a table. */
export function textWords(text: string): Word[] {
  return text.slice(0, 20_000).split(/\r?\n/).slice(0, 400).flatMap((line, row) => {
    const cells = line.split(/\t| {3,}/);
    return cells.flatMap((cell, col) => {
      let at = 0;
      return cell.split(/\s+/).filter(Boolean).map((w) => { const x = (cells.length > 1 ? col * 60 : 0) + at; at += w.length + 0.5; return { text: w, x, y: row * 1.6, w: w.length, h: 1 }; });
    });
  });
}

/** A whole document that is really an ELD screenshot: two of the three clock names and at least two lengths of time. */
export function looksLikeEld(text: string): boolean {
  const names = [/\bdrive\b(?!r)/i, /\bshift\b/i, /\bcycle\b/i].filter((r) => r.test(text)).length;
  return names >= 2 && (text.match(TIME) ?? []).length >= 2;
}

// ---- two readings of the same picture ----

export interface EldValue { min: number; /** both readings saw the same */ agreed: boolean; /** they differ: the AI's first */ options?: number[] }
export interface EldResult { status: EldStatus | null; rest: EldValue | null; drive: EldValue | null; shift: EldValue | null; cycle: EldValue | null }

function mergeValue(ai: number | null | undefined, dev: number | null | undefined): EldValue | null {
  const a = ai ?? null, b = dev ?? null;
  if (a === null || b === null) { const one = a ?? b; return one === null ? null : { min: one, agreed: false }; }
  return a === b ? { min: a, agreed: true } : { min: a, agreed: false, options: [a, b] };
}
export function mergeEld(ai: EldDriver | null, dev: EldDriver | null): EldResult {
  const status = ai?.status ?? dev?.status ?? null;
  return {
    status, rest: status === 'sleeper' || status === 'off' ? mergeValue(ai?.rest, dev?.rest) : null,
    drive: mergeValue(ai?.drive, dev?.drive), shift: mergeValue(ai?.shift, dev?.shift), cycle: mergeValue(ai?.cycle, dev?.cycle),
  };
}
const plain = (s: string) => s.toLowerCase().replace(/[^a-z]+/g, '');
/** The same driver in the other reading: by the name; with one driver on each side, that one. */
export function sameDriver(d: EldDriver, list: EldDriver[], alone: boolean): EldDriver | null {
  if (alone) return list.length === 1 ? list[0] : null;
  return list.find((x) => x.name && plain(x.name) === plain(d.name)) ?? null;
}
