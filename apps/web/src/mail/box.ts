/** Talking to /api/mail. The letters are only in the memory of this page: nothing of them is stored in the browser. */
import { clockText, moldovaNow, shiftsOf } from '../shifts';

export interface Line {
  id: string; t: number; sub: string; from: string; mine: boolean; us: boolean; snip: string; unread: boolean; kind: string; nums: Record<string, string[]>; way: [string, string] | null;
  /** since when somebody waits for an answer, 0 = nobody */ wait: number; asks: string[][]; ask: string; n: number; added: number; /** when each letter came in */ came: number[];
}
export interface Entry { n: string; a: string; t: number; wall: number | null; us: boolean; me: boolean; text: string; foot: string; quoted: boolean; asks: string[]; files?: { n: string; s: number }[] }
export interface Thread { line: Line; added: { t: number; n: number } | null; asks: { s: string; k: string[]; n: string; t: number; wall: number | null }[]; chain: Entry[] }
interface Answer { on: boolean; why?: string; me?: string; mail?: string; h?: string; threads?: Line[]; gone?: string[]; next?: string | null; again?: boolean }

export class BoxError extends Error { constructor(readonly code: string) { super(code); } }
async function ask<T>(body: object): Promise<T> {
  let r: Response;
  try {
    r = await fetch('/api/mail', { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
  } catch { throw new BoxError('net'); }
  if (r.ok) return await r.json() as T;
  const code = await r.json().then((j) => String(j?.error ?? ''), () => '');
  throw new BoxError(r.status === 401 ? 'signin' : ['auth-off', 'api-off', 'blocked', 'rate', 'gone'].includes(code) ? code : 'net');
}

export const RED_MIN = 30;
const HOUR = 3_600_000;

/** The start of my shift today, or null when I am not in the schedule now. */
export function shiftStart(me: string, now: number): number | null {
  const c = moldovaNow(now), s = shiftsOf(c.day).find((x) => x.who === me && x.from * 60 <= c.min && c.min < x.to * 60);
  return s ? Math.floor(now / 60_000) * 60_000 - (c.min - s.from * 60) * 60_000 : null;
}
export const startText = (from: number) => clockText(moldovaNow(from).min);
export const sinceOf = (me: string, now: number) => shiftStart(me, now) ?? now - 12 * HOUR;

/** What of this shift: letters that came in, threads that wait, breakdowns. */
export function summary(lines: Line[], from: number, waits: (l: Line) => boolean) {
  return { came: lines.reduce((n, l) => n + l.came.filter((t) => t >= from).length, 0), wait: lines.filter(waits).length, bad: lines.filter((l) => l.kind === 'bad' && l.t >= from).length };
}

export interface Group { key: string; nums: Record<string, string[]>; way: [string, string] | null; lines: Line[] }
/** The letters of one load together: some name the load, some only the order, one of them names both. */
export function byLoad(lines: Line[]): Group[] {
  const up = new Map<string, string>();
  const root = (x: string): string => { const p = up.get(x) ?? x; if (p === x) return x; const r = root(p); up.set(x, r); return r; };
  const ids = (l: Line) => [...(l.nums.load ?? []).map((x) => `l${x}`), ...(l.nums.order ?? []).map((x) => `o${x}`)];
  // a letter with a whole table of loads says nothing about which belong together
  for (const l of lines) { const a = ids(l); if ((l.nums.load?.length ?? 0) <= 1) for (const x of a.slice(1)) up.set(root(x), root(a[0])); }
  const out = new Map<string, Group>();
  for (const l of [...lines].sort((a, b) => b.t - a.t)) {
    const a = ids(l), k = a.length ? root(a[0]) : '';
    const g = out.get(k) ?? { key: '', nums: {}, way: null, lines: [] };
    g.lines.push(l); g.way ??= l.way;
    if (k) for (const [n, v] of Object.entries(l.nums)) g.nums[n] = [...new Set([...(g.nums[n] ?? []), ...v])];
    out.set(k, g);
  }
  for (const [k, g] of out) if (k) g.key = g.nums.load?.[0] ?? g.nums.order?.[0] ?? '';
  // what has no load stands last
  return [...out.entries()].sort((a, b) => Number(!a[0]) - Number(!b[0])).map(([, g]) => g);
}

// ---- "no answer needed": only the thread and the time, in this browser ----
const DONE = 'mail.done';
export const doneStore = {
  get(): Record<string, number> { try { const j = JSON.parse(localStorage.getItem(DONE) ?? '{}'); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch { return {}; } },
  set(v: Record<string, number>) { try { localStorage.setItem(DONE, JSON.stringify(Object.fromEntries(Object.entries(v).sort((a, b) => b[1] - a[1]).slice(0, 200)))); } catch { /* ignore */ } },
};
/** Waits, unless somebody said that no answer is needed; a newer letter waits again. */
export const waitsNow = (l: Line, done: Record<string, number>) => l.wait > 0 && !(done[l.id] >= l.t);

export type State = { s: 'loading' } | { s: 'off'; why: string } | { s: 'error'; code: string } | { s: 'on'; me: string; mail: string; next: string | null; trouble: string; busy: boolean };
const POLL_MS = 20_000, HIDDEN_MS = 60_000, MAX_PAGES = 6;
/** Two pages at once are as much as Gmail gives one person in a minute; the ones after them take their time. */
const PAGE_MS = 35_000;

/** The mailbox while its page is open: the list at once, then only what has changed. */
export class Box {
  lines = new Map<string, Line>();
  fresh = new Set<string>(); // came in while the page was open
  state: State = { s: 'loading' };
  private h = '';
  private timer = 0;
  private dead = false;
  private busy = false;
  private tries = 0;
  private filling = 0;
  constructor(private tell: () => void = () => undefined, private changed: (ids: string[]) => void = () => undefined) {}

  /** Coming back from the calculator or the lists: the letters are still here, only the news are asked for. */
  start(tell: () => void, changed: (ids: string[]) => void) {
    this.tell = tell; this.changed = changed; this.dead = false;
    document.addEventListener('visibilitychange', this.wake);
    if (this.state.s === 'on') { this.fresh.clear(); this.later(0); this.fill(PAGE_MS); } else { this.state = { s: 'loading' }; void this.load(); }
  }
  stop() { this.dead = true; window.clearTimeout(this.filling); window.clearTimeout(this.timer); document.removeEventListener('visibilitychange', this.wake); }
  private wake = () => { if (document.visibilityState === 'visible' && this.state.s === 'on') this.later(0); };
  private set(s: State) { if (this.dead) return; this.state = s; this.tell(); }
  private later(ms = document.visibilityState === 'visible' ? POLL_MS : HIDDEN_MS) { window.clearTimeout(this.timer); if (!this.dead) this.timer = window.setTimeout(() => void this.news(), ms); }

  private failed(e: unknown, again: () => void) {
    const code = (e as BoxError).code ?? 'net';
    if (this.dead) return;
    if (this.state.s === 'on') this.set({ ...this.state, trouble: code, busy: false }); else this.set({ s: 'error', code });
    // these do not pass by themselves
    if (code !== 'auth-off' && code !== 'signin') { window.clearTimeout(this.timer); this.timer = window.setTimeout(again, Math.min(60_000, 4000 * 2 ** this.tries++)); }
  }

  async load() {
    try {
      const a = await ask<Answer>({ a: 'box' });
      if (this.dead) return;
      if (!a.on) { this.set({ s: 'off', why: a.why ?? '' }); return; }
      this.lines = new Map((a.threads ?? []).map((l) => [l.id, l])); this.h = a.h ?? ''; this.tries = 0;
      this.set({ s: 'on', me: a.me ?? '', mail: a.mail ?? '', next: a.next ?? null, trouble: '', busy: false });
      this.later();
      // the summary of the shift needs all of its letters
      this.pages = 1; this.fill(0);
    } catch (e) { this.failed(e, () => void this.load()); }
  }
  private pages = 1;
  private fill(ms: number) {
    window.clearTimeout(this.filling);
    this.filling = window.setTimeout(() => {
      if (this.dead || this.state.s !== 'on' || !this.state.next || this.pages >= MAX_PAGES || this.oldest() <= sinceOf(this.state.me, Date.now())) return;
      this.pages++;
      void this.more().then(() => this.fill(PAGE_MS));
    }, ms);
  }
  private oldest() { return Math.min(...[...this.lines.values()].map((l) => l.t)); }
  private next() { return this.state.s === 'on' ? this.state.next : null; }

  /** The threads before the ones on the page. */
  async more(): Promise<boolean> {
    const page = this.next();
    if (!page || this.state.s !== 'on' || this.state.busy) return false;
    this.set({ ...this.state, busy: true });
    try {
      const a = await ask<Answer>({ a: 'box', page });
      if (this.dead || this.state.s !== 'on') return false;
      for (const l of a.threads ?? []) if (!this.lines.has(l.id)) this.lines.set(l.id, l);
      this.set({ ...this.state, next: a.next ?? null, busy: false, trouble: '' });
      return true;
    } catch (e) { if (this.state.s === 'on') this.set({ ...this.state, busy: false, trouble: (e as BoxError).code }); return false; }
  }

  private async news() {
    if (this.busy) { this.later(1000); return; }
    this.busy = true;
    try {
      const a = await ask<Answer>({ a: 'news', h: this.h });
      if (this.dead) return;
      if (!a.on) { this.set({ s: 'off', why: a.why ?? '' }); return; }
      this.tries = 0;
      if (a.again) { void this.load(); return; }
      this.h = a.h ?? this.h;
      const ids = [...(a.threads ?? []).map((l) => l.id), ...(a.gone ?? [])];
      for (const l of a.threads ?? []) { const was = this.lines.get(l.id); if (!l.mine && l.t > (was?.t ?? 0)) this.fresh.add(l.id); this.lines.set(l.id, l); }
      for (const id of a.gone ?? []) this.lines.delete(id);
      if (this.state.s === 'on' && (ids.length || this.state.trouble)) this.set({ ...this.state, trouble: '' });
      if (ids.length) this.changed(ids);
      this.later();
    } catch (e) { this.failed(e, () => void this.news()); } finally { this.busy = false; }
  }

  /** One thread, whole. Opened by a person: it becomes read in Gmail as well. */
  async open(id: string): Promise<Thread> {
    const t = await ask<Thread & Answer>({ a: 'open', id, read: true });
    if (!t.on) { this.set({ s: 'off', why: t.why ?? '' }); throw new BoxError('gone'); }
    this.lines.set(id, t.line); this.fresh.delete(id);
    if (!this.dead) this.tell();
    return t;
  }
  async disconnect() { await ask({ a: 'off' }); window.clearTimeout(this.timer); this.lines.clear(); this.set({ s: 'off', why: '' }); }
}

/** "?mail=refused" left by the way back from Google: read once, then removed from the address bar. */
export function takeMailResult(): string {
  const u = new URL(window.location.href), v = u.searchParams.get('mail');
  if (!v) return '';
  u.searchParams.delete('mail');
  window.history.replaceState(window.history.state, '', u.pathname + u.search + u.hash);
  return ['signin', 'other', 'refused', 'error', 'denied'].includes(v) ? (v === 'denied' ? 'other' : v) : '';
}
