import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import face from '../home.jpg';
import { Icon } from '../icons';
import { useEscape } from '../keys';
import { usePresence } from '../motion';
import { dayOf, dayText, latest, levelOf, loadSeen, NEWS, picOf, PICS, POSTS, saveSeen, tidy, unread, type Pic } from './posts';
import './news.css';

/**
 * The feed (#news) and its pictures (#news/2) have their own addresses, so "back" on a phone closes the picture, then the
 * feed, and does not leave the site. `leave` goes one level up: back in the history when there is a step to go back to,
 * otherwise (the page was opened at this very address) the address is only changed.
 */
function useLevels(): [string, () => void] {
  const [hash, setHash] = useState(() => window.location.hash);
  const at = useRef(hash), steps = useRef(0);
  useEffect(() => {
    const f = () => {
      const now = window.location.hash;
      steps.current = Math.max(0, steps.current + Math.sign(levelOf(now) - levelOf(at.current)));
      at.current = now; setHash(now);
    };
    window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);
  const leave = () => {
    if (steps.current) { window.history.back(); return; }
    const up = levelOf(at.current) > 1 ? NEWS : '';
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search + up);
    at.current = up; setHash(up);
  };
  return [hash, leave];
}

/** The banner in the corner of the start screen and the feed of updates behind it. In Russian in every language, like that screen. */
export function News() {
  const [hash, leave] = useLevels();
  const [seen, setSeen] = useState(loadSeen);
  const { shown, leaving } = usePresence(levelOf(hash) ? true : null, 220);
  const ban = useRef<HTMLAnchorElement>(null);
  const count = unread(seen);
  // read as soon as the feed is opened; the marks of the new posts stay until it is closed
  useEffect(() => {
    if (!shown) return;
    saveSeen(latest());
    return () => setSeen(latest());
  }, [shown]);
  const top = POSTS[0];
  return (
    <>
      <a ref={ban} className="nwBan" href={NEWS} lang="ru" aria-label={`Что нового: ${top.title}${count ? `. Непрочитанных: ${count}` : ''}`}>
        <span className="nwPhoto"><img src={PICS[0].src} alt="" decoding="async" draggable={false} /></span>
        <span className="nwText"><strong>Что нового</strong><span className="nwLast"><b>{tidy(top.title)}</b><Icon name="chevron" /></span></span>
        {count > 0 && <span className="nwNew">{count}</span>}
      </a>
      {shown && <Feed fresh={count} pic={picOf(hash)} leaving={leaving} leave={leave} back={ban} />}
    </>
  );
}

function Feed({ fresh, pic, leaving, leave, back }: { fresh: number; pic: Pic | null; leaving: boolean; leave: () => void; back: { current: HTMLElement | null } }) {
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
  return createPortal(
    <div className={`overlay nwOver${leaving ? ' closing' : ''}`} onClick={leave}>
      <section className="nwFeed" ref={box} role="dialog" aria-modal="true" aria-labelledby="h-news" tabIndex={-1} lang="ru" onClick={(e) => e.stopPropagation()}>
        <header className="nwTop">
          <h2 id="h-news">Что нового</h2>
          <button className="iconBtn" onClick={leave} aria-label="Закрыть" title="Закрыть"><Icon name="close" /></button>
        </header>
        <div className="nwList">
          {POSTS.map((p, i) => (
            <article className="nwPost" key={p.id} style={{ '--i': i } as CSSProperties}>
              <img className="nwFace" src={face} alt="" width={44} height={44} />
              <div className="nwBody">
                <p className="nwWho"><b>HOS ETA</b><time dateTime={dayOf(p)}>{dayText(dayOf(p))}</time>{i < fresh && <span className="nwDot">новое</span>}</p>
                <h3>{tidy(p.title)}</h3>
                <p>{tidy(p.text)}</p>
                {p.pics && <div className={p.pics.length > 1 ? 'nwPics two' : 'nwPics'}>
                  {p.pics.map((x) => <a key={x.src} href={`${NEWS}/${PICS.indexOf(x)}`} title="Увеличить"><img src={x.src} alt={x.alt} width={x.w} height={x.h} loading="lazy" decoding="async" /></a>)}
                </div>}
                {p.pics?.some((x) => x.by) && <small className="nwBy">{p.pics.map((x) => x.by).filter(Boolean).join('. ')}</small>}
              </div>
            </article>
          ))}
          <p className="nwEnd">Это все обновления</p>
        </div>
      </section>
      {big.shown && <Big pic={big.shown} leaving={big.leaving} leave={leave} behind={box} />}
    </div>,
    document.body,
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
    <button ref={me} className={`overlay nwBig${leaving ? ' closing' : ''}`} aria-label={`${pic.alt}. Закрыть картинку`} onClick={(e) => { e.stopPropagation(); leave(); }}>
      <img src={pic.src} alt="" width={pic.w} height={pic.h} />
    </button>
  );
}
