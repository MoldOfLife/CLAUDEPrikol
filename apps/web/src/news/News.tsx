import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import face from '../home.jpg';
import { Icon } from '../icons';
import { useEscape } from '../keys';
import { localPerson } from '../localPerson';
import { usePresence } from '../motion';
import type { Desk } from './Edit';
import { drafts, keepDraft, nowFeed, useFeed, type Draft, type Feed as FeedNow } from './feed';
import { dayOf, dayText, levelOf, loadSeen, NEWS, picOf, saveSeen, tidy, toSaved, unread, type Pic, type Post } from './posts';
import './news.css';

type Form = typeof import('./Edit').default;
let form: Form | null = null;
/** The form is loaded only for the one who may edit, before the feed is opened. Until it is here there are no pencils. */
function useForm(edit: boolean): { Edit: Form | null; lost: boolean } {
  const [lost, setLost] = useState<boolean | null>(null);
  useEffect(() => { if (edit && !form) void import('./Edit').then((m) => { form = m.default; setLost(false); }, () => setLost(true)); }, [edit]);
  return { Edit: edit ? form : null, lost: edit && !!lost };
}
/** Why there are no pencils. Said only when something is wrong with the site, never to a reader. */
const OFF = {
  nobody: 'Править посты пока некому: на сайте не назначен редактор.',
  store: 'База сайта не отвечает. Посты видны, но изменить их сейчас нельзя.',
  form: 'Форма правки не загрузилась. Обновите страницу.',
};

/**
 * The feed (#news) and its pictures (#news/lights) have their own addresses, so "back" on a phone closes the picture, then
 * the feed, and does not leave the site. `leave` goes one level up: back in the history when there is a step to go back to,
 * otherwise (the page was opened at this very address) the address is only changed.
 */
function useLevels(): [string, () => void] {
  const [hash, setHash] = useState(() => window.location.hash);
  const at = useRef(hash), steps = useRef(0);
  const level = (h: string) => levelOf(h, nowFeed().posts);
  useEffect(() => {
    const f = () => {
      const now = window.location.hash;
      steps.current = Math.max(0, steps.current + Math.sign(level(now) - level(at.current)));
      at.current = now; setHash(now);
    };
    window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);
  const leave = () => {
    if (steps.current) { window.history.back(); return; }
    const up = level(at.current) > 1 ? NEWS : '';
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search + up);
    at.current = up; setHash(up);
  };
  return [hash, leave];
}

/** The banner in the corner of the start screen and the feed of updates behind it. In Russian in every language, like that screen. */
export function News() {
  const [hash, leave] = useLevels();
  const open = hash === NEWS || hash.startsWith(`${NEWS}/`);
  const feed = useFeed(open), { posts } = feed, { Edit, lost } = useForm(feed.edit);
  const [seen, setSeen] = useState(loadSeen);
  const { shown, leaving } = usePresence(open ? true : null, 220);
  const ban = useRef<HTMLAnchorElement>(null);
  const top = posts.at(0), pic = posts.find((p) => p.pics)?.pics?.[0], count = unread(seen, posts);
  // read as soon as the feed is open, also what comes while it is; the marks of the new posts stay until it is closed
  const newest = useRef('');
  if (top && top.id > newest.current) newest.current = top.id;
  const read = newest.current;
  useEffect(() => { if (shown && read > loadSeen()) saveSeen(read); }, [shown, read]);
  useEffect(() => { if (shown) return () => setSeen((s) => (newest.current > s ? newest.current : s)); }, [shown]);
  return (
    <>
      <a ref={ban} className="nwBan" href={NEWS} lang="ru" aria-label={`Что нового${top ? `: ${top.title}` : ''}${count ? `. Непрочитанных: ${count}` : ''}`}>
        <span className="nwPhoto">{pic && <img src={pic.src} alt="" decoding="async" draggable={false} />}</span>
        <span className="nwText"><strong>Что нового</strong><span className="nwLast"><b>{top && tidy(top.title)}</b><Icon name="chevron" /></span></span>
        {count > 0 && <span className="nwNew">{count}</span>}
      </a>
      {shown && <Feed feed={feed} Edit={Edit} off={feed.off ?? (lost ? 'form' : undefined)} seen={seen} pic={picOf(hash, posts)} leaving={leaving} leave={leave} back={ban} />}
    </>
  );
}

/** Six letters that a new post is known by until it has its day and time from the server. */
const letters = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (n) => 'abcdefghijklmnopqrstuvwxyz234567'[n % 32]).join('');
const NONE: Draft = { t: '', x: '' };

function Feed({ feed, Edit, off, seen, pic, leaving, leave, back }: { feed: FeedNow; Edit: Form | null; off?: keyof typeof OFF; seen: string; pic: Pic | null; leaving: boolean; leave: () => void; back: { current: HTMLElement | null } }) {
  const { posts, local } = feed;
  const box = useRef<HTMLElement>(null);
  const big = usePresence(pic, 180);
  useEscape(leave);
  // what lies behind can neither be tabbed into nor read out: the page behind the feed, the feed behind a picture
  useEffect(() => {
    const root = document.getElementById('root'), from = back.current;
    if (root) root.inert = true;
    box.current?.focus({ preventScroll: true });
    return () => { if (root) root.inert = false; from?.focus({ preventScroll: true }); };
  }, [back]);

  // ---- for the one who edits ----
  const before = (id: string, n?: string): Draft => { const p = posts.find((x) => x.id === id); return p ? toSaved(p) : { ...NONE, ...(n ? { n } : {}) }; };
  // what was begun and not saved is open again; a form that was only looked at is not
  const [forms, setForms] = useState(() => [...drafts].filter(([id, d]) => (id === 'new' || posts.some((p) => p.id === id)) && JSON.stringify(d) !== JSON.stringify(before(id, d.n))).map(([id]) => id));
  const [note, setNote] = useState<{ text: string; undo?: () => Promise<unknown> | void } | null>(null);
  const { shown: said, leaving: unsaid } = usePresence(note);
  useEffect(() => { if (!note) return; const id = window.setTimeout(() => setNote(null), note.undo ? 10_000 : 2800); return () => window.clearTimeout(id); }, [note]);
  const write = (id: string, d: Draft) => { keepDraft(id, d); setForms((f) => (f.includes(id) ? f : [...f, id])); setNote(null); };
  const place = (id: string, instead: ReactNode) => {
    const d = drafts.get(id);
    if (!Edit || !d || !forms.includes(id)) return instead;
    const desk: Desk = {
      close: () => {
        keepDraft(id, null); setForms((f) => f.filter((x) => x !== id));
        window.requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`[data-pen="${id}"]`)?.focus({ preventScroll: true }));
      },
      reopen: (x) => write(id, x),
      say: (text, undo) => setNote({ text, undo }),
    };
    return <Edit key={id} id={id} was={before(id, d.n)} start={d} desk={desk} />;
  };
  const undo = async () => {
    const f = note?.undo;
    setNote(null);
    try { await f?.(); } catch { setNote({ text: 'Не получилось: нет связи', undo: f }); }
  };

  return createPortal(
    <div className={`overlay nwOver${leaving ? ' closing' : ''}`} onClick={leave}>
      <section className="nwFeed" ref={box} role="dialog" aria-modal="true" aria-labelledby="h-news" tabIndex={-1} lang="ru" onClick={(e) => e.stopPropagation()}>
        <header className="nwTop">
          <h2 id="h-news">Что нового</h2>
          {local && <label className="nwMe">я: <select value={local.me} onChange={(e) => { localPerson.set(e.target.value); window.location.reload(); }}>{local.team.map((x) => <option key={x}>{x}</option>)}</select></label>}
          <button className="iconBtn" onClick={leave} aria-label="Закрыть" title="Закрыть"><Icon name="close" /></button>
        </header>
        <div className="nwList">
          {off && <p className="nwOff" role="status">{OFF[off]}</p>}
          {Edit && (forms.includes('new') && drafts.has('new')
            ? <article className="nwPost" key="new"><Face /><div className="nwBody"><p className="nwWho"><b>HOS ETA</b>новый пост</p>{place('new', null)}</div></article>
            : <button className="nwWrite" data-pen="new" onClick={() => write('new', { ...NONE, n: letters() })}><Face /><span>Новый пост</span><Icon name="plus" /></button>)}
          {posts.map((p, i) => <PostCard key={p.id} p={p} i={i} fresh={p.id > seen} pen={Edit && !forms.includes(p.id) ? () => write(p.id, toSaved(p)) : undefined} place={(x) => place(p.id, x)} />)}
          <p className="nwEnd">{posts.length ? 'Это все обновления' : 'Пока ничего нового'}</p>
        </div>
        {said && <div className={unsaid ? 'nwNote leaving' : 'nwNote'} role="status"><span>{said.text}</span>{said.undo && <button onClick={() => void undo()}>Вернуть</button>}</div>}
      </section>
      {big.shown && <Big pic={big.shown} leaving={big.leaving} leave={leave} behind={box} />}
    </div>,
    document.body,
  );
}

const Face = () => <img className="nwFace" src={face} alt="" width={44} height={44} />;

function PostCard({ p, i, fresh, pen, place }: { p: Post; i: number; fresh: boolean; pen?: () => void; place: (instead: ReactNode) => ReactNode }) {
  // a post that changes before your eyes lights up for a moment
  const text = JSON.stringify([p.title, p.text, p.pics?.map((x) => x.id)]), was = useRef(text), [glow, setGlow] = useState(0);
  const [comes] = useState(i < 4); // only what comes now rises: not a post that has moved up because another one was deleted
  useEffect(() => { if (was.current !== text) { was.current = text; setGlow((n) => n + 1); } }, [text]);
  return (
    <article className={comes ? 'nwPost comes' : 'nwPost'} style={{ '--i': i } as CSSProperties}>
      {glow > 0 && <i className="nwGlow" key={glow} aria-hidden="true" />}
      <Face />
      <div className="nwBody">
        <p className="nwWho"><b>HOS ETA</b><time dateTime={dayOf(p)}>{dayText(dayOf(p))}</time>{fresh && <span className="nwDot">новое</span>}{pen && <button className="iconBtn nwPen" data-pen={p.id} onClick={pen} aria-label={`Править пост: ${p.title}`} title="Править пост"><Icon name="pencil" /></button>}</p>
        {place(<>
          <h3>{tidy(p.title)}</h3>
          {p.text && <p>{tidy(p.text)}</p>}
          {p.pics && <div className={`nwPics n${p.pics.length}`}>
            {p.pics.map((x) => <a key={x.id} href={`${NEWS}/${x.id}`} title="Увеличить"><img src={x.src} alt={x.alt} width={x.w} height={x.h} loading="lazy" decoding="async" /></a>)}
          </div>}
          {p.pics?.some((x) => x.by) && <small className="nwBy">{p.pics.map((x) => x.by).filter(Boolean).join('. ')}</small>}
        </>)}
      </div>
    </article>
  );
}

function Big({ pic, leaving, leave, behind }: { pic: Pic; leaving: boolean; leave: () => void; behind: { current: HTMLElement | null } }) {
  const me = useRef<HTMLButtonElement>(null);
  useEscape(leave);
  useEffect(() => {
    const from = document.activeElement as HTMLElement | null, feed = behind.current;
    me.current?.focus({ preventScroll: true });
    if (feed) feed.inert = true;
    return () => { if (feed) feed.inert = false; from?.focus({ preventScroll: true }); };
  }, [behind]);
  return (
    <button ref={me} className={`overlay nwBig${leaving ? ' closing' : ''}`} aria-label={`${pic.alt || 'Картинка'}. Закрыть картинку`} onClick={(e) => { e.stopPropagation(); leave(); }}>
      <img src={pic.src} alt="" width={pic.w} height={pic.h} />
    </button>
  );
}
