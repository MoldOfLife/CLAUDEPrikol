import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { initialLang, LOCALE } from '../i18n';
import { Icon, type IconName } from '../icons';
import { localPerson } from '../localPerson';
import { go } from '../page';
import { nameOf, SHIFT_TZ, type Who } from '../shifts';
import { newId, type BlockType } from './core';
import { Editor, type Eye, type Sel } from './editor';
import { call, ListSync, type Code, type ListError, type ListInfo, type Status } from './sync';
import { TEXTS } from './texts';
import './lists.css';

const VEGAS = 'America/Los_Angeles'; // Las Vegas keeps Pacific time
const LOOKS: { f: string; icon: IconName }[] = [{ f: 'b', icon: 'bold' }, { f: 'i', icon: 'italic' }, { f: 's', icon: 'strike' }, { f: 'h', icon: 'marker' }, { f: 'c', icon: 'redText' }];
const TYPES: { t: BlockType; icon: IconName }[] = [{ t: 'h1', icon: 'h1' }, { t: 'h2', icon: 'h2' }, { t: 'li', icon: 'bullets' }, { t: 'ck', icon: 'tasks' }, { t: 'qt', icon: 'quote' }];
const keep = (e: MouseEvent) => e.preventDefault(); // a button does not take the selection away from the text

/** What the night leaves for the next shift: the lists of the week, the text over the whole screen, who sees what. */
export function Lists() {
  const lang = initialLang(), t = TEXTS[lang], locale = LOCALE[lang];
  const [who, setWho] = useState<{ me: string; team: string[]; local: boolean; adm: boolean } | null>(null);
  const [lists, setLists] = useState<ListInfo[] | null>(null);
  const [err, setErr] = useState<Code | null>(null);
  const [open, setOpen] = useState<{ id: string; fresh: boolean; at: number } | null>(null);
  const [status, setStatus] = useState<Status>('saved');
  const [vegas, setVegas] = useState(false);
  const [sel, setSel] = useState<Sel | null>(null);
  const [names, setNames] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [aud, setAud] = useState<{ by: string; w: string[] } | null>(null); // for whom the open list is
  const [pick, setPick] = useState<string[] | null>(null); // the same while it is being chosen; null = everybody
  const [ask, setAsk] = useState(''); // the list that is about to be deleted
  const [eye, setEye] = useState<Eye | null>(null);
  const [tip, setTip] = useState<{ x: number; y: number; n: number } | null>(null);

  const name = useCallback((id: string) => (id.startsWith('x:') ? id.slice(2) : nameOf(id as Who, lang)), [lang]);
  const zone = vegas ? VEGAS : SHIFT_TZ;
  const long = useMemo(() => new Intl.DateTimeFormat(locale, { timeZone: zone, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }), [locale, zone]);
  const brief = useMemo(() => new Intl.DateTimeFormat(locale, { timeZone: zone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }), [locale, zone]);
  const hour = useMemo(() => new Intl.DateTimeFormat(locale, { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }), [locale, zone]);
  const place = vegas ? t.zone.lv : t.zone.md;

  // ---- the lists of the week ----
  const first = useRef(true);
  const refresh = useCallback(async () => {
    try {
      const a = await call({ a: 'index' });
      setWho((w) => (w && w.me === a.me && w.adm === a.adm ? w : { me: a.me, team: a.team, local: a.local, adm: a.adm }));
      setLists(a.lists ?? []); setErr(null);
      if (first.current) { first.current = false; const l = a.lists?.reduce((x, y) => (y.at > x.at ? y : x), a.lists[0]); /* the newest, not the pinned one */ if (l) setOpen({ id: l.id, fresh: false, at: l.at }); }
    } catch (e) { setErr((e as ListError).code); }
  }, []);
  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, 60_000);
    return () => window.clearInterval(id);
  }, [refresh]);

  // ---- the open list ----
  const box = useRef<HTMLDivElement>(null);
  const ed = useRef<Editor | null>(null);
  const sync = useRef<ListSync | null>(null);
  const live = useRef({ name, hour });
  live.current = { name, hour };
  const me = who?.me;
  useEffect(() => {
    if (!open || !me || !box.current) return;
    setSel(null); setNote(''); setAud(open.fresh ? { by: me, w: [] } : null); setPick(null);
    let t1 = 0, was = '', chosen = '';
    const e = new Editor(box.current, me, {
      change: () => { s.changed(); window.clearTimeout(t1); t1 = window.setTimeout(() => void refresh(), 2500); },
      sel: (x) => {
        setSel(x); s.touch();
        const now = JSON.stringify([x?.text, x?.hidden]);
        if (now !== chosen) { chosen = now; setNames(x?.hidden ?? []); setNote(''); } // the names stay while someone else types
      },
      grip: t.grip, eye: setEye,
      copy: (text, r) => {
        void navigator.clipboard.writeText(text).then(() => setTip({ x: r.left + r.width / 2, y: r.top, n: Date.now() }), () => window.prompt(t.copyTip, text));
      },
      name: (id) => live.current.name(id), when: (ms) => live.current.hour.format(ms),
    });
    const s = new ListSync(open.id, open.fresh, e, {
      status: (x) => { setStatus(x); if (x === 'gone') { e.lock(); void refresh(); } },
      list: (l) => { const now = `${l.by}|${l.w}`; if (now !== was) { if (was || open.fresh) void refresh(); was = now; setAud({ by: l.by, w: l.w }); setPick(l.w.length ? l.w : null); } },
    });
    ed.current = e; sync.current = s;
    void s.start().then(() => { if (open.fresh) box.current?.focus(); });
    return () => { window.clearTimeout(t1); window.setTimeout(() => void refresh(), 900); s.stop(); e.destroy(); ed.current = null; };
  }, [open, me, refresh, t]);
  useEffect(() => { ed.current?.draw(); }, [hour, name]);
  useEffect(() => { if (!tip) return; const id = window.setTimeout(() => setTip(null), 1300); return () => window.clearTimeout(id); }, [tip]);

  const others = (who?.team ?? []).filter((p) => p !== me);
  const inList = others.filter((p) => !aud?.w.length || aud.w.includes(p) || p === aud.by); // text can only be left for those who open the list
  const myList = !!aud && aud.by === me;
  const withMe = (ids: string[]) => [...new Set(ids)].map((p) => (p === me ? t.self(name(p)) : name(p))).join(', ');
  const share = (w: string[]) => { if (!aud) return; setAud({ ...aud, w }); setPick(w.length ? w : null); sync.current?.share(w); window.setTimeout(() => void refresh(), 1500); };
  const dirty = !!pick && [...pick].sort().join() !== [...(aud?.w ?? [])].sort().join();
  const sayList = !aud ? '' : `${aud.w.length ? t.listFor(withMe([aud.by, ...aud.w])) : pick ? t.listPick : t.listAll}${myList ? '' : `. ${t.listBy(name(aud.by))}`}`;
  const hide = (list: string[]) => {
    ed.current?.hide(list);
    setNote('');
  };
  const locked = !!sel?.hidden && !sel.mayChange;
  const say = note || (!sel?.text ? t.select : locked ? t.notMine(name(sel.owner)) : sel.hidden ? t.sees(withMe(sel.hidden)) : t.chosen(sel.text.length > 60 ? `${sel.text.slice(0, 60)}…` : sel.text));
  const pinIt = async (l: ListInfo) => {
    setLists((x) => x && x.map((y) => (y.id === l.id ? { ...y, pin: !l.pin } : y)).sort((p, q) => Number(q.pin) - Number(p.pin) || q.at - p.at));
    try { await call({ a: 'pin', id: l.id, on: !l.pin }); } catch (e) { setErr((e as ListError).code); return; }
    void refresh();
  };
  const remove = async (l: ListInfo) => {
    try { await call({ a: 'del', id: l.id }); } catch (e) { if ((e as ListError).code !== 'gone') { setErr((e as ListError).code); return; } }
    setAsk('');
    const rest = (lists ?? []).filter((x) => x.id !== l.id);
    setLists(rest);
    if (open?.id === l.id) { sync.current?.drop(); const n = rest[0]; setOpen(n ? { id: n.id, fresh: false, at: n.at } : null); }
    void refresh();
  };
  const flip = () => setVegas((v) => !v);

  return (
    <div className="lists">
      <header className="liTop">
        <button className="liHome" onClick={() => go('home')} title={t.menu} aria-label={t.menu}><img src="/logo.png" alt="" width="70" height="48" /></button>
        <h1>{t.title}</h1>
        <span className={`liStatus${['saved', 'saving', 'loading'].includes(status) ? '' : ' warn'}`} role="status">{open && t.status[status]}</span>
        {who && (who.local
          ? <label className="liMe">{t.me}: <select value={who.me} onChange={(e) => { localPerson.set(e.target.value); void refresh(); }}>{who.team.map((p) => <option key={p} value={p}>{name(p)}</option>)}</select></label>
          : <span className="liMe">{t.me}: <b>{name(who.me)}</b></span>)}
        <button className="chipBtn" onClick={() => go('calc')}>{t.calc}<Icon name="chevron" /></button>
      </header>

      <aside className="liWeek" aria-label={t.title}>
        <button className="liNew" onClick={() => setOpen({ id: newId(), fresh: true, at: Date.now() })}><Icon name="plus" />{t.fresh}</button>
        {err && <p className="liErr" role="alert">{t.status[err]}</p>}
        {lists && !lists.length && !err && !open?.fresh && <p className="muted">{t.empty}</p>}
        <ul>
          {open?.fresh && !lists?.some((l) => l.id === open.id) && <li className="on"><div className="liItem"><b>{t.fresh}</b></div></li>}
          {lists?.map((l) => (
            <li key={l.id} className={l.id === open?.id ? 'on' : ''}>
              {ask === l.id ? <div className="liAsk" role="alertdialog" aria-label={t.del}>
                <p>{t.delAsk(l.title || t.untitled)}</p>
                <button className="liYes" onClick={() => void remove(l)}>{t.yes}</button><button autoFocus onClick={() => setAsk('')}>{t.no}</button>
              </div> : <>
              <button className="liItem" aria-current={l.id === open?.id || undefined} onClick={() => { if (l.id !== open?.id) setOpen({ id: l.id, fresh: false, at: l.at }); }}>
                <b>{l.title || t.untitled}</b>{l.w.length > 0 && <span className="liFor"><Icon name="lock" />{withMe([l.by, ...l.w])}</span>}<span>{l.people.map(name).join(', ')}{l.tasks > 0 && ` · ${t.tasks(l.left, l.tasks)}`}</span>
              </button>
              <button className="liDate num" onClick={flip} title={t.zoneTip}>{brief.format(l.at)}</button>
              <span className={`liActs${l.pin ? ' set' : ''}`}>
                <button onClick={() => void pinIt(l)} aria-pressed={l.pin} title={l.pin ? t.unpin : t.pin} aria-label={l.pin ? t.unpin : t.pin}><Icon name="pushpin" /></button>
                {l.by === me && <button className="liDel" onClick={() => setAsk(l.id)} title={t.del} aria-label={t.del}><Icon name="trash" /></button>}
              </span>
              </>}
            </li>
          ))}
        </ul>
      </aside>

      <main className="liDoc">
        {open ? <>
          <div className="liBar">
            <div className="liTools" role="toolbar" aria-label={t.tools}>
              {TYPES.map((x) => <button key={x.t} onMouseDown={keep} onClick={() => ed.current?.type(x.t)} aria-pressed={sel?.type === x.t} title={t[x.t as 'h1']} aria-label={t[x.t as 'h1']}><Icon name={x.icon} /></button>)}
              <i />
              {LOOKS.map((x) => <button key={x.f} className={`look-${x.f}`} onMouseDown={keep} onClick={() => ed.current?.flag(x.f)} aria-pressed={!!sel?.flags.includes(x.f)} title={t[x.f as 'b']} aria-label={t[x.f as 'b']}><Icon name={x.icon} /></button>)}
              <i />
              <button onMouseDown={keep} onClick={() => ed.current?.subject()} aria-pressed={!!sel?.subj} title={t.subj} aria-label={t.subj}><Icon name="mail" /></button>
              <i />
              <button onMouseDown={keep} onClick={() => ed.current?.undo()} title={t.undo} aria-label={t.undo}><Icon name="undo" /></button>
              <button onMouseDown={keep} onClick={() => ed.current?.redo()} title={t.redo} aria-label={t.redo}><Icon name="redo" /></button>
            </div>
            <button className="liWhen num" onClick={flip} title={t.zoneTip}><b>{long.format(open.at)}</b><span>{place}</span></button>
          </div>
          <div className="liPaper" onMouseDown={(e) => { if (e.target === e.currentTarget && ed.current) { e.preventDefault(); const b = ed.current.blocks.length - 1; box.current?.focus(); ed.current.place({ i: b, o: 1e9 }); } }}>
            <div ref={box} className="liText" contentEditable suppressContentEditableWarning role="textbox" aria-multiline="true" aria-label={t.hint} data-hint={t.hint} spellCheck={false} />
          </div>
        </> : <p className="liPick muted">{lists ? t.pick : ''}</p>}
      </main>

      <aside className="liSide" aria-label={t.whoList} onMouseDown={(e) => { if (!(e.target as Element).closest('select')) e.preventDefault(); }}>
        {open && aud && <section className="liBox">
          <h2><Icon name="team" />{t.whoList}</h2>
          <p className="liSay" aria-live="polite">{sayList}</p>
          {myList && <div className="liSeg" role="group" aria-label={t.whoList}>
            <button aria-pressed={!pick} onClick={() => { if (aud.w.length) share([]); else setPick(null); }}>{t.everyone}</button>
            <button aria-pressed={!!pick} onClick={() => setPick((p) => p ?? aud.w)}>{t.some}</button>
          </div>}
          {myList && pick && <div className="liPeople">
            {others.map((p) => <button key={p} className={`by-${p}`} aria-pressed={pick.includes(p)} onClick={() => setPick(pick.includes(p) ? pick.filter((x) => x !== p) : [...pick, p])}>{name(p)}</button>)}
          </div>}
          {myList && dirty && pick.length > 0 && <button className="liOnly" onClick={() => share(pick)}>{t.send}</button>}
        </section>}
        <section className="liBox">
        <h2><Icon name="lock" />{t.who}</h2>
        <p className="liSay" aria-live="polite">{say}</p>
        {sel?.text && <>
        <div className="liPeople">
          {inList.map((p) => <button key={p} className={`by-${p}`} onMouseDown={keep} disabled={locked} aria-pressed={names.includes(p)} onClick={() => { setNote(''); setNames((n) => (n.includes(p) ? n.filter((x) => x !== p) : [...n, p])); }}>{name(p)}</button>)}
        </div>
        <button className="liOnly" onMouseDown={keep} disabled={locked} onClick={() => (!names.length ? setNote(t.needNames) : hide(names))}>{t.only}</button>
        <button className="liAll" onMouseDown={keep} disabled={locked} onClick={() => hide([])}>{t.all}</button>
        </>}
        </section>
        {who?.adm && <p className="liAdm"><Icon name="info" />{t.adm}</p>}
      </aside>
      {tip && <Tip key={tip.n} x={tip.x} y={tip.y}>{t.copied}</Tip>}
      {eye && <Tip key={`${eye.x},${eye.y}`} x={eye.x} y={eye.y} eye>{t.from}: <b>{withMe([eye.from])}</b><br />{t.to}: <b>{withMe(eye.to)}</b></Tip>}
    </div>
  );
}

function Tip({ x, y, eye, children }: { x: number; y: number; eye?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.style.setProperty('left', `${x}px`); ref.current?.style.setProperty('top', `${y}px`); }, [x, y]);
  return <div ref={ref} className={`liTip${eye ? ' eyeTip' : ''}`} role="status">{children}</div>;
}
