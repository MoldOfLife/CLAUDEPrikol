import { byHand, diffOps, needsAi, openText, textOf, type Block } from './core';
import type { Editor } from './editor';

/** Talking to /api/lists. The server knows who is signed in; what I may not see never arrives here. */
export type Code = 'signin' | 'auth-off' | 'store-off' | 'gone' | 'size' | 'rate' | 'net';
export class ListError extends Error { constructor(readonly code: Code) { super(code); } }
export interface ListInfo { id: string; at: number; by: string; w: string[]; pin: boolean; people: string[]; title: string; left: number; tasks: number }
/** `w`: the people the list is for; empty = everybody. */
export interface ListData { id: string; at: number; by: string; w: string[]; rev: number; blocks: Block[] }
export interface Answer { me: string; team: string[]; local: boolean; /** the site has an admin who also sees hidden text */ adm: boolean; lists?: ListInfo[]; list?: ListData; same?: boolean }

const PERSON = 'lists.person'; // only on the dev server of this computer, where there is no sign-in
export const localPerson = { get: () => { try { return sessionStorage.getItem(PERSON) ?? ''; } catch { return ''; } }, set: (v: string) => { try { sessionStorage.setItem(PERSON, v); } catch { /* ignore */ } } };

export async function call(body: object, keepalive = false): Promise<Answer> {
  let r: Response;
  try {
    r = await fetch('/api/lists', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', keepalive, body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', ...(localPerson.get() ? { 'x-local-person': localPerson.get() } : {}) },
      ...(keepalive ? {} : { signal: AbortSignal.timeout(30_000) }),
    });
  } catch { throw new ListError('net'); }
  if (r.ok) return await r.json() as Answer;
  const code = await r.json().then((j) => j?.error, () => '');
  throw new ListError(r.status === 401 ? 'signin' : ['auth-off', 'store-off', 'gone', 'size', 'rate'].includes(code) ? code : 'net');
}

export type Status = 'loading' | 'saving' | 'saved' | Code;
const SAVE_MS = 500, POLL_MS = 8000, IDLE_MS = 60_000, AI_MS = 2500;

/** One open list: sends what I change, takes in what others change. */
export class ListSync {
  private srv: Block[] = [];
  private rev = 0;
  private busy = false;
  private dead = false;
  private tries = 0;
  private saveT = 0;
  private pollT = 0;
  private aiT = 0;
  private aiFor = new Set<string>();
  private few = false; // the list is for chosen people only: such text does not go to the AI
  private to: string[] | null = null; // the people for the list, still to be sent
  private active = Date.now();
  private wake = () => { this.active = Date.now(); if (document.visibilityState === 'visible') this.poll(0); };
  private leave = () => { const ops = this.ops(); if ((ops.length || (this.to && !this.fresh)) && !this.dead) void call(this.body(ops), true).catch(() => undefined); };

  constructor(readonly id: string, private fresh: boolean, private ed: Editor, private h: { status: (s: Status) => void; list: (l: ListData) => void }) {}

  async start() {
    if (this.fresh) { this.ed.load([]); this.h.status('saved'); } else {
      this.h.status('loading');
      try {
        const { list } = await call({ a: 'get', id: this.id });
        if (this.dead || !list) return;
        this.srv = list.blocks; this.rev = list.rev; this.few = list.w.length > 0;
        this.ed.load(list.blocks);
        this.h.list(list); this.h.status('saved');
      } catch (e) { if (!this.dead) { this.h.status((e as ListError).code); if ((e as ListError).code === 'net') this.pollT = window.setTimeout(() => void this.start(), 5000); } return; }
    }
    if (this.dead) return;
    document.addEventListener('visibilitychange', this.wake);
    window.addEventListener('pagehide', this.leave);
    this.poll(POLL_MS);
  }
  stop() {
    this.leave();
    this.dead = true;
    [this.saveT, this.pollT, this.aiT].forEach((t) => window.clearTimeout(t));
    document.removeEventListener('visibilitychange', this.wake);
    window.removeEventListener('pagehide', this.leave);
  }

  /** The list is deleted: what is not sent yet must not go after it. */
  drop() { this.dead = true; this.stop(); }

  /** An untouched new list is not sent: it appears for others with its first letter. */
  private ops() {
    const b = this.ed.blocks;
    if (!this.srv.length && b.every((x) => !textOf(x.r))) return [];
    return diffOps(this.srv, b);
  }
  /** The people go in one request with the text: there is no moment when others could see it. */
  private body(ops: ReturnType<typeof diffOps>) { return { a: 'save', id: this.id, fresh: this.fresh, ops, ...(this.to ? { w: this.to } : {}) }; }
  /** For whom the list is; nobody named = for everybody. An untouched new list remembers it until its first letter. */
  share(w: string[]) { this.to = w; if (!this.fresh || this.busy) this.changed(); }
  changed() {
    this.active = Date.now();
    this.h.status('saving');
    window.clearTimeout(this.saveT);
    this.saveT = window.setTimeout(() => void this.save(), SAVE_MS);
  }
  private async save() {
    if (this.dead) return;
    if (this.busy) { this.changed(); return; }
    const ops = this.ops(), sent = this.ed.blocks, to = this.to;
    if (!ops.length && (!to || this.fresh)) { this.h.status('saved'); return; }
    this.busy = true;
    try {
      const { list } = await call(this.body(ops));
      if (this.to === to) this.to = null;
      this.fresh = false; this.tries = 0;
      ops.forEach((o) => this.aiFor.add(o.id));
      if (list) this.take(list, sent);
      this.askAi(AI_MS);
    } catch (e) {
      const c = (e as ListError).code;
      if (this.dead) return;
      this.h.status(c);
      // the text stays on the page and is sent again; only a deleted or a too long list is not
      if (c !== 'gone' && c !== 'size') { window.clearTimeout(this.saveT); this.saveT = window.setTimeout(() => void this.save(), Math.min(30_000, 2000 * 2 ** this.tries++)); }
    } finally { this.busy = false; }
  }
  private take(list: ListData, sent: Block[]) {
    if (this.dead || list.rev < this.rev) return;
    this.srv = list.blocks; this.rev = list.rev; this.few = list.w.length > 0;
    this.ed.receive(list.blocks, sent);
    this.h.list(this.to ? { ...list, w: this.to } : list);
    this.h.status(this.ops().length || this.to ? 'saving' : 'saved');
  }
  private poll(ms: number) {
    window.clearTimeout(this.pollT);
    this.pollT = window.setTimeout(async () => {
      if (this.dead) return;
      if (document.visibilityState === 'visible' && !this.busy && !this.fresh) {
        this.busy = true;
        const sent = this.srv;
        try {
          const a = await call({ a: 'get', id: this.id, rev: this.rev });
          if (a.list) this.take(a.list, sent);
        } catch (e) { if (!this.dead && (e as ListError).code === 'gone') { this.h.status('gone'); return; } } finally { this.busy = false; }
      }
      // often while someone works here, once a minute when nobody touches anything
      if (!this.dead) this.poll(Date.now() - this.active < 180_000 ? POLL_MS : IDLE_MS);
    }, ms);
  }
  touch() { if (Date.now() - this.active > 60_000) this.wake(); else this.active = Date.now(); }

  /** Lines I changed that may hold an e-mail subject of an unusual form; the server sends only their open text. */
  private askAi(ms: number, again = true) {
    window.clearTimeout(this.aiT);
    this.aiT = window.setTimeout(async () => {
      const ids = this.srv.filter((b) => this.aiFor.has(b.id) && !b.m && !byHand(b) && needsAi(openText(b))).map((b) => b.id).slice(0, 12);
      this.aiFor.clear();
      if (!ids.length || this.dead || this.few) return;
      const sent = this.srv;
      try {
        const { list } = await call({ a: 'subjects', id: this.id, blocks: ids });
        if (list && !this.busy) this.take(list, sent); else if (list) this.poll(500);
      } catch { if (again && !this.dead) { ids.forEach((i) => this.aiFor.add(i)); this.askAi(20_000, false); } }
    }, ms);
  }
}
