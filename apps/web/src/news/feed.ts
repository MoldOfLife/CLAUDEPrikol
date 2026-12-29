/**
 * The feed as it is now. The page shows at once the posts of the code with the edits it knew last time, then keeps
 * asking /api/news: an edit reaches everybody within seconds, without a reload. No answer = nothing changes on the screen.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { askHeaders } from '../localPerson';
import { merge, type Post, type Saved } from './posts';

export type Code = 'signin' | 'reader' | 'rate' | 'full' | 'size' | 'pic' | 'net';
export class NewsError extends Error { constructor(readonly code: Code) { super(code); } }

export interface Feed {
  rev: string; saved: Record<string, Saved>; posts: Post[];
  /** may this person edit; the server checks it again with every change */
  edit: boolean;
  /** why nobody can edit now: the site has no editor, or its database does not answer (this one is said only to the editor) */
  off?: 'nobody' | 'store';
  /** only on the dev server of this computer, where there is no sign-in */
  local?: { me: string; team: string[] };
}

const KEPT = 'news.feed';
function kept(): Feed {
  try {
    const k = JSON.parse(localStorage.getItem(KEPT) ?? '');
    if (typeof k.rev === 'string' && k.saved && typeof k.saved === 'object') return { rev: k.rev, saved: k.saved, posts: merge(k.saved), edit: false };
  } catch { /* the first visit, or the browser keeps nothing */ }
  return { rev: '', saved: {}, posts: merge({}), edit: false };
}

let feed = kept();
const subs = new Set<() => void>();
export const nowFeed = () => feed;
const sub = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

// ---- questions to the server; an answer to an older question never covers a newer one ----
let asked = 0, taken = 0, writing = 0;
interface Answer { edit: boolean; adm?: boolean; me?: string; team?: string[]; same?: true; rev?: string; posts?: Record<string, Saved>; id?: string }

export async function ask(body: object): Promise<Answer> {
  const n = ++asked;
  let r: Response;
  try {
    r = await fetch('/api/news', { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: askHeaders(), body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
  } catch { throw new NewsError('net'); }
  if (!r.ok) {
    const j = await r.json().catch(() => null), code = j?.error;
    if (j?.edit === true && feed.off !== 'store') tell({ ...feed, off: 'store' });
    throw new NewsError(r.status === 401 ? 'signin' : ['reader', 'rate', 'full', 'size', 'pic'].includes(code) ? code : 'net');
  }
  const a = await r.json().catch(() => { throw new NewsError('net'); }) as Answer;
  if (n > taken && typeof a.edit === 'boolean') { taken = n; take(a); }
  return a;
}

function tell(now: Feed) { feed = now; subs.forEach((f) => f()); }
function take(a: Answer) {
  const local = a.me && a.team ? { me: a.me, team: a.team } : undefined, off = a.adm === false ? 'nobody' : undefined;
  if (a.posts && typeof a.rev === 'string') {
    try { localStorage.setItem(KEPT, JSON.stringify({ rev: a.rev, saved: a.posts })); } catch { /* only slower next time */ }
    tell({ rev: a.rev, saved: a.posts, posts: merge(a.posts), edit: a.edit, off, local });
  } else if (feed.edit !== a.edit || feed.off !== off || feed.local?.me !== local?.me) tell({ ...feed, edit: a.edit, off, local });
}

/** A change made here: meanwhile the page does not ask, or the old text would flash up again. */
export async function change(body: object): Promise<Answer> {
  writing++;
  try { return await ask(body); } finally { writing--; }
}

/**
 * How long to wait before the next question: 2 seconds while the feed is being read, longer when nobody touches the page.
 * The free database takes 500 000 commands a month: eight pages left open day and night still ask only 350 000 times.
 */
export const pause = (open: boolean, idle: number) => (idle > 900_000 ? 60_000 : idle > 180_000 ? (open ? 10_000 : 15_000) : open ? 2000 : 3000);

/** The feed, kept up to date while the start screen is on. A page nobody sees asks nothing; it asks at once when it is seen again. */
export function useFeed(open: boolean): Feed {
  const now = useSyncExternalStore(sub, nowFeed);
  const wide = useRef(open);
  wide.current = open;
  const wake = useRef<() => void>(() => undefined);
  useEffect(() => {
    let id = 0, tries = 0, dead = false, busy = false, active = Date.now();
    const seen = () => document.visibilityState === 'visible';
    const plan = (ms: number) => { window.clearTimeout(id); if (!dead) id = window.setTimeout(() => void look(), ms); };
    const look = async () => {
      if (busy || !seen()) return;
      busy = true;
      try { if (!writing) await ask({ a: 'feed', rev: feed.rev }); tries = 0; } catch (e) {
        tries = (e as NewsError).code === 'signin' ? 99 : tries + 1; // signed out: only a reload helps
      } finally { busy = false; }
      if (tries < 99) plan(Math.max(pause(wide.current, Date.now() - active), Math.min(60_000, tries && 2500 * 2 ** tries)));
    };
    const touch = () => { const was = Date.now() - active; active = Date.now(); if (was > 180_000) plan(0); };
    const back = () => { if (seen()) { active = Date.now(); plan(0); } };
    wake.current = () => { active = Date.now(); plan(0); };
    plan(0);
    document.addEventListener('visibilitychange', back);
    window.addEventListener('online', back);
    for (const t of ['pointermove', 'pointerdown', 'keydown'] as const) window.addEventListener(t, touch, { passive: true });
    return () => {
      dead = true; window.clearTimeout(id);
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('online', back);
      for (const t of ['pointermove', 'pointerdown', 'keydown'] as const) window.removeEventListener(t, touch);
    };
  }, []);
  useEffect(() => { if (open) wake.current(); }, [open]);
  return now;
}

// ---- posts being written: they outlive a closed feed and a reloaded page, in this tab only ----
/** `n`: the six letters a new post is known by until the server has given it a day and a time. */
export interface Draft extends Saved { n?: string }
const DRAFTS = 'news.drafts';
export const drafts = new Map<string, Draft>((() => { try { return Object.entries(JSON.parse(sessionStorage.getItem(DRAFTS) ?? '{}')) as [string, Draft][]; } catch { return []; } })());
export function keepDraft(id: string, d: Draft | null) {
  if (d) drafts.set(id, d); else drafts.delete(id);
  try { sessionStorage.setItem(DRAFTS, JSON.stringify(Object.fromEntries(drafts))); } catch { /* it stays in the memory of the page */ }
}
