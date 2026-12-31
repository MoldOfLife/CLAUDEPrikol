import { formatInTz, TIMEZONES } from '@hos/engine';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { initialLang, LOCALE } from '../i18n';
import { Icon, type IconName } from '../icons';
import { ListError } from '../lists/sync';
import { TEXTS as LIST_TEXTS } from '../lists/texts';
import { go } from '../page';
import { etaFor, loadSaved, orderHint } from '../saved';
import { SHIFT_TZ } from '../shifts';
import { trip } from '../trip';
import { Box, byLoad, doneStore, RED_MIN, shiftStart, sinceOf, startText, summary, takeMailResult, waitsNow, type BoxError, type Entry, type Group, type Line, type Thread } from './box';
import { MAIL_TEXTS } from './texts';
import { addToList } from './toList';
import './mail.css';

const ICONS: Record<string, IconName> = { bad: 'warn', gone: 'close', track: 'pin', rate: 'doc', pay: 'coin', claim: 'warn', pod: 'check', appt: 'clock', late: 'clock', ask: 'ask' };
/** What a letter is matters more than that somebody waits; for the others the question comes first. */
const STRONG = new Set(['bad', 'gone', 'claim', 'track', 'rate']);
const API_PAGE = 'https://console.cloud.google.com/apis/library/gmail.googleapis.com';
type Tab = 'all' | 'wait' | 'load';

/** Kept while the site is open: from the calculator and the lists people come back to the same letters at once. */
const mailbox = new Box();
let lastOpen = '';
/** On a phone an open letter is a step of its own, so that "back" closes the letter and not the mail. */
const OPEN = '#mail-open';
const narrow = () => window.matchMedia('(max-width:860px)').matches;
/** Only a letter somebody really has before their eyes may become read. */
const looking = () => document.visibilityState === 'visible' && (!narrow() || window.location.hash === OPEN);

/** The work mail of the one who is signed in: what came in, who waits, what exactly is asked. */
export function Mail() {
  const lang = initialLang(), t = MAIL_TEXTS[lang], locale = LOCALE[lang];
  const [, draw] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [tab, setTab] = useState<Tab>('all');
  const [openId, setOpenId] = useState(lastOpen);
  const [shown, setShown] = useState(window.location.hash === OPEN); // on a phone the letter covers the list
  const [thread, setThread] = useState<Thread | null>(null);
  const [err, setErr] = useState('');
  const [done, setDone] = useState(doneStore.get);
  const [ask, setAsk] = useState(false); // disconnect?
  const [back] = useState(takeMailResult); // how the way to Google ended
  const live = useRef({ openId, thread, stale: false });
  live.current.openId = openId; live.current.thread = thread;

  const load = useCallback(async (id: string) => {
    setErr('');
    try { const x = await mailbox.open(id); if (live.current.openId === id) setThread(x); } catch (e) { if (live.current.openId === id) setErr((e as BoxError).code); }
  }, []);
  useEffect(() => {
    // the letter on the screen has got an answer: it is read again, but only when somebody is looking
    const again = () => { live.current.stale = false; void load(live.current.openId); };
    mailbox.start(() => { setNow(Date.now()); draw((n) => n + 1); }, (ids) => {
      const id = live.current.openId, l = mailbox.lines.get(id);
      if (!ids.includes(id) || !l || l.t === live.current.thread?.line.t) return;
      if (looking()) again(); else live.current.stale = true;
    });
    const seen = () => { if (looking() && live.current.stale) again(); };
    const step = () => setShown(window.location.hash === OPEN);
    if (looking() && mailbox.lines.has(live.current.openId)) again();
    document.addEventListener('visibilitychange', seen);
    window.addEventListener('hashchange', step);
    const id = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => { mailbox.stop(); window.clearInterval(id); document.removeEventListener('visibilitychange', seen); window.removeEventListener('hashchange', step); };
  }, [load]);

  // ---- words for times ----
  const time = useMemo(() => {
    const make = (timeZone: string) => {
      const day = new Intl.DateTimeFormat('sv', { timeZone, dateStyle: 'short' }), hm = new Intl.DateTimeFormat(locale, { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }), date = new Intl.DateTimeFormat(locale, { timeZone, day: 'numeric', month: 'short' });
      return { day: (ms: number) => day.format(ms), hm: (ms: number) => hm.format(ms), date: (ms: number) => date.format(ms) };
    };
    return { here: make(SHIFT_TZ), letter: make('UTC') };
  }, [locale]);
  const near = (ms: number, short = false) => {
    const f = time.here, d = f.day(ms);
    if (d === f.day(now)) return short ? f.hm(ms) : `${t.today} ${f.hm(ms)}`;
    return d === f.day(now - 86_400_000) ? (short ? `${t.yesterday}` : `${t.yesterday} ${f.hm(ms)}`) : short ? f.date(ms) : `${f.date(ms)}, ${f.hm(ms)}`;
  };
  // the clock of a letter whose zone nobody knows is shown as it was written
  const when = (e: { t: number; wall: number | null }) => (e.wall === null ? near(e.t) : `${time.letter.date(e.wall)}, ${time.letter.hm(e.wall)} (${t.asWritten})`);
  const dated = (e: { t: number; wall: number | null }) => (e.wall === null ? `${time.here.date(e.t)}, ${time.here.hm(e.t)}` : when(e));
  const minutes = (l: Line) => Math.max(0, Math.floor((now - l.wait) / 60_000));
  const span = (m: number) => (m < 60 ? `${m} ${t.min}` : `${Math.floor(m / 60)} ${t.h}${m % 60 && m < 600 ? ` ${m % 60} ${t.min}` : ''}`);
  const wants = (l: Line) => { const k = [...new Set(l.asks.flat())].slice(0, 3).map((x) => t.about[x]).filter(Boolean); return k.length ? k.join(', ') : t.answer; };

  const st = mailbox.state;
  if (st.s !== 'on') return <Gate lang={lang} code={st.s === 'error' ? st.code : ''} why={st.s === 'off' ? st.why || back : ''} off={st.s === 'off'} />;

  const lines = [...mailbox.lines.values()].sort((a, b) => b.t - a.t);
  const waits = (l: Line) => waitsNow(l, done);
  const from = sinceOf(st.me, now), onShift = shiftStart(st.me, now) !== null, sum = summary(lines, from, waits);
  const saved = loadSaved(), groups = byLoad(lines);
  const etaOf = (nums: Record<string, string[]>) => etaFor(saved, [...(nums.load ?? []), ...(nums.order ?? [])]);
  const tz = TIMEZONES.find((z) => z.id === (() => { try { return localStorage.getItem('tz'); } catch { return null; } })()) ?? TIMEZONES[0];
  const cur = mailbox.lines.get(openId) ?? (thread?.line.id === openId ? thread.line : null);

  const choose = (id: string) => {
    setOpenId(id); lastOpen = id; setShown(true); if (id !== openId) setThread(null); live.current.openId = id; void load(id);
    if (narrow() && window.location.hash !== OPEN) window.location.hash = OPEN;
  };
  const close = () => { if (window.location.hash === OPEN) window.history.back(); else setShown(false); };
  const mark = (l: Line, on: boolean) => { const d = { ...done }; if (on) d[l.id] = l.t; else delete d[l.id]; doneStore.set(d); setDone(d); };

  const row = (l: Line, i: number) => {
    const w = waits(l), m = minutes(l), kind = t.kind[l.kind], title = l.kind === 'bad' || l.kind === 'gone' ? kind : w ? `${t.asks}: ${wants(l)}` : kind ?? '', no = l.nums.load?.[0] ?? l.nums.order?.[0];
    return (
      <button key={l.id} className={`mlRow${l.unread ? '' : ' seen'}${l.id === openId ? ' on' : ''}${mailbox.fresh.has(l.id) ? ' in' : ''}`} style={{ '--i': Math.min(i, 12) } as CSSProperties} aria-current={l.id === openId || undefined} onClick={() => choose(l.id)}>
        <Icon name={w && !STRONG.has(l.kind) ? 'ask' : ICONS[l.kind] ?? 'mail'} className={`k-${w && !STRONG.has(l.kind) ? 'ask' : l.kind}`} />
        <strong>{title || l.sub || l.snip}{title && no && <span className="num"> · {no}</span>}</strong>
        <time className="num">{near(l.t, true)}</time>
        <em>{title ? l.sub : l.snip}</em>
        <em className="who">{l.mine ? t.you : l.from}</em>
        {w && <span className={`mlRing num${m >= RED_MIN ? ' late' : ''}`} style={{ '--p': Math.min(100, (m / RED_MIN) * 100) } as CSSProperties} title={t.waits(span(m))} aria-label={t.waits(span(m))}>{m < 60 ? m : `${Math.floor(m / 60)}${t.h}`}</span>}
      </button>
    );
  };
  const list = tab === 'wait' ? lines.filter(waits).sort((a, b) => a.wait - b.wait) : lines;

  return (
    <div className="mail">
      <header className="mlTop">
        <button className="liHome" onClick={() => go('home')} title={t.menu} aria-label={t.menu}><img src="/logo.png" alt="" width="70" height="48" /></button>
        <h1>{t.title}</h1>
        <span className={`mlLive${st.trouble ? ' warn' : ''}`} role="status"><i /><span>{st.trouble ? t.err[st.trouble] ?? t.err.net : t.live}</span></span>
        <button className="chipBtn" onClick={() => go('calc')}>{t.calc}</button>
        <button className="chipBtn" onClick={() => go('list')}>{t.lists}</button>
      </header>
      <aside className="mlLeft" aria-label={t.title}>
        <p className="mlSum"><span>{onShift ? t.since(startText(from)) : t.last12}</span><span><b className="num">{sum.came}</b> {t.letters(sum.came)}</span><span className={sum.wait ? 'hot' : ''}><b className="num">{sum.wait}</b> {t.wait(sum.wait)}</span><span className={sum.bad ? 'hot' : ''}><b className="num">{sum.bad}</b> {t.down(sum.bad)}</span></p>
        <div className="mlTabs" role="group">
          {(['all', 'wait', 'load'] as const).map((k) => <button key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>{k === 'all' ? t.all : k === 'load' ? t.loads : `${t.waiting} ${sum.wait || ''}`}</button>)}
        </div>
        <div className="mlList">
          {tab === 'load' ? groups.map((g, i) => <GroupHead key={g.key || '-'} g={g} eta={etaOf(g.nums)} iana={tz.iana} locale={locale} none={t.noLoad} label={t.eta}>{g.lines.map((l, j) => row(l, i + j))}</GroupHead>) : list.map(row)}
          {!list.length && <p className="mlNone muted">{tab === 'wait' ? t.none : t.empty}</p>}
          {tab !== 'wait' && st.next && <button className="mlMore" disabled={st.busy} onClick={() => void mailbox.more()}>{t.more}</button>}
          {ask ? <div className="mlAsk" role="alertdialog" aria-label={t.off}><p>{t.offAsk}</p><button className="yes" onClick={() => { setAsk(false); void mailbox.disconnect(); }}>{t.yes}</button><button autoFocus onClick={() => setAsk(false)}>{t.no}</button></div>
            : <button className="mlOff" onClick={() => setAsk(true)}>{t.off}</button>}
        </div>
      </aside>
      <main className={`mlOne${shown && cur ? ' open' : ''}`}>
        {cur ? <Letter key={openId} t={t} line={cur} data={thread} err={err} mail={st.mail} waiting={waits(cur)} dismissed={cur.wait > 0 && !waits(cur)} waited={span(minutes(cur))} late={minutes(cur) >= RED_MIN}
          group={groups.find((g) => g.key && g.lines.some((l) => l.id === cur.id)) ?? null} eta={etaOf} iana={tz.iana} locale={locale} wants={wants(cur)} when={when} dated={dated} near={near}
          listErr={(c) => t.listErr + (LIST_TEXTS[lang].status[c as 'net'] ?? '')} onBack={close} onDone={(on) => mark(cur, on)} />
          : <p className="mlPick muted">{t.pick}</p>}
      </main>
    </div>
  );
}

function GroupHead({ g, eta, iana, locale, none, label, children }: { g: Group; eta: ReturnType<typeof etaFor>; iana: string; locale: string; none: string; label: string; children: React.ReactNode }) {
  const way = eta?.way ?? g.way;
  return <section><h2 className="mlGrp"><b className="num">{g.key || none}</b>{way && <span>{way[0]} → {way[1]}</span>}{eta && <span className="num mlGrpEta">{label} {formatInTz(eta.etaMs, iana, locale)}</span>}</h2>{children}</section>;
}

interface LetterProps {
  t: (typeof MAIL_TEXTS)['en']; line: Line; data: Thread | null; err: string; mail: string; waiting: boolean; dismissed: boolean; waited: string; late: boolean; group: Group | null;
  eta: (nums: Record<string, string[]>) => ReturnType<typeof etaFor>; iana: string; locale: string; wants: string; when: (e: { t: number; wall: number | null }) => string; dated: LetterProps['when']; near: (ms: number) => string;
  listErr: (code: string) => string; onBack: () => void; onDone: (on: boolean) => void;
}
/** One chain: what is wanted on top, the load beside it, then every message by its date, the newest first. */
function Letter({ t, line, data, err, mail, waiting, dismissed, waited, late, group, eta, iana, locale, wants, when, dated, near, listErr, onBack, onDone }: LetterProps) {
  const [toList, setToList] = useState<'' | 'busy' | 'done' | 'has' | { code: string }>('');
  const nums = group?.nums ?? line.nums, calc = eta(nums), way = calc?.way ?? line.way ?? group?.way, no = nums.load?.[0] ?? nums.order?.[0];
  const ids = [nums.load && `Load ${nums.load.join(', ')}`, nums.order && `Order ${nums.order.join(', ')}`, nums.truck && `Truck ${nums.truck.join(', ')}`, nums.trailer && `Trailer ${nums.trailer.join(', ')}`].filter(Boolean).join(' · ');
  const gmail = `https://mail.google.com/mail/?authuser=${encodeURIComponent(mail)}#all/${line.id}`;
  const chain = data ? [...data.chain].reverse() : [], last = data?.chain[data.chain.length - 1];
  const count = () => { if (no) orderHint.set(no, trip.get().stops); go('calc'); };
  const asked = (data?.asks ?? []).reduce<{ n: string; t: number; wall: number | null; k: string[]; s: string[] }[]>((a, x) => {
    const g = a.find((y) => y.n === x.n && y.t === x.t);
    if (g) { g.s.push(x.s); g.k.push(...x.k.filter((k) => !g.k.includes(k))); } else a.push({ n: x.n, t: x.t, wall: x.wall, k: [...x.k], s: [x.s] });
    return a;
  }, []).reverse();
  const add = async () => {
    setToList('busy');
    const x = data?.asks[data.asks.length - 1];
    try { setToList(await addToList(line.sub || line.snip, x ? t.note(wants, x.n, dated(x)) : '')); } catch (e) { setToList({ code: e instanceof ListError ? e.code : 'net' }); }
  };
  return (
    <>
      <div className="mlRead">
        <button className="mlBack" onClick={onBack}><Icon name="back" />{t.back}</button>
        <h2>{line.sub || line.snip}</h2>
        {data && !err && data.line.unread && <p className="mlWarn">{t.unread}</p>}
        {err && <p className="mlWarn" role="alert">{t.err[err] ?? t.err.net}</p>}
        {!data && !err && <div className="mlWait" aria-hidden="true"><i /><i /><i /></div>}
        {data && <section className={`mlWant${waiting ? late ? ' late' : ' yes' : ''}`} aria-label={t.askTitle}>
          <h3>{t.askTitle}{waiting && <span className="num">{t.waits(waited)}</span>}</h3>
          {asked.length ? <ul>{asked.map((x) => <li key={x.s[0]}>{x.k.length > 0 && <b>{x.k.map((k) => t.about[k]).join(', ')}</b>}{x.s.map((q) => <q key={q}>{q}</q>)}<small className="num">{t.from(x.n, when(x))}</small></li>)}</ul> : <p>{t.askNone}</p>}
          {last && <p className="mlLast"><span>{t.lastFrom}:</span> <b>{last.me ? t.you : last.n}</b>, <span className="num">{when(last)}</span></p>}
        </section>}
        {data?.added && <p className="mlAdded"><Icon name="team" />{t.added(near(data.added.t), data.added.n)}</p>}
        {ids && <section className="mlLoad">
          <span className="ids num">{ids}</span>
          {way && <span className="way">{way[0]} → {way[1]}</span>}
          <span className="eta">{calc ? <><b className="num">{formatInTz(calc.etaMs, iana, locale)}</b><small className="num">{t.eta}, {t.saved(near(calc.savedAtMs))}</small></> : <><small>{t.noEta}</small><button onClick={count}><Icon name="route" />{t.count}</button></>}</span>
        </section>}
        {data && <section className="mlChain" aria-label={t.chain(chain.length)}>
          <h3>{t.chain(chain.length)}</h3>
          {chain.map((e, i) => <Message key={`${e.t}-${i}`} e={e} t={t} when={when(e)} open={i === 0 || e.asks.some((s) => data.asks.some((x) => x.s === s))} gmail={gmail} />)}
        </section>}
      </div>
      <div className="mlAct">
        <button className="main" disabled={toList === 'busy' || !data} onClick={() => (toList === 'done' || toList === 'has' ? go('list') : void add())}><Icon name={toList === 'done' || toList === 'has' ? 'check' : 'tasks'} />{toList === 'done' ? t.listDone : toList === 'has' ? t.listHas : t.toList}{(toList === 'done' || toList === 'has') && <small>{t.listOpen}</small>}</button>
        {(waiting || dismissed) && <button onClick={() => onDone(waiting)}><Icon name={waiting ? 'check' : 'undo'} />{waiting ? t.done : t.undone}</button>}
        <a href={gmail} target="_blank" rel="noopener noreferrer"><Icon name="out" />{t.gmail}</a>
        {typeof toList === 'object' && <p className="mlWarn" role="alert">{listErr(toList.code)}</p>}
      </div>
    </>
  );
}

const size = (n: number) => (n > 1_000_000 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
function Message({ e, t, when, open, gmail }: { e: Entry; t: (typeof MAIL_TEXTS)['en']; when: string; open: boolean; gmail: string }) {
  const [on, setOn] = useState(open), [foot, setFoot] = useState(false);
  return (
    <article className={`mlMsg${on ? ' on' : ''}${e.us ? ' us' : ''}`}>
      <button className="mlWho" aria-expanded={on} onClick={() => setOn(!on)}>
        <b>{e.me ? t.you : e.n}</b>{e.us && !e.me && <span className="tag">{t.team}</span>}<time className="num">{when}</time>
        {!on && <em>{e.text.replace(/\s+/g, ' ').slice(0, 160)}</em>}
        {on && e.quoted && <em>{t.quoted}</em>}
      </button>
      {on && <div className="mlText">
        <p>{e.text}</p>
        {e.files && <p className="mlFiles">{e.files.map((f, i) => <a key={i} href={gmail} target="_blank" rel="noopener noreferrer" title={t.gmail}><Icon name="doc" /><span>{f.n}</span><small className="num">{size(f.s)}</small></a>)}</p>}
        {e.foot && (foot ? <p className="mlFoot">{e.foot}</p> : <button className="mlSig" onClick={() => setFoot(true)}>{t.sig}</button>)}
      </div>}
    </article>
  );
}

/** Before the mailbox is open: connect it, or what is in the way. */
function Gate({ lang, code, why, off }: { lang: keyof typeof MAIL_TEXTS; code: string; why: string; off: boolean }) {
  const t = MAIL_TEXTS[lang];
  return (
    <div className="mlGate">
      <button className="liHome" onClick={() => go('home')} title={t.menu} aria-label={t.menu}><img src="/logo.png" alt="" width="87" height="60" /></button>
      {!off && !code && <div className="mlWait" role="status" aria-label={t.title}><i /><i /><i /></div>}
      {code && <><h1>{t.title}</h1><p role="alert">{t.err[code] ?? t.err.net}</p>{code === 'api-off' && <a className="mlGo" href={API_PAGE} target="_blank" rel="noopener noreferrer"><Icon name="out" />{t.apiLink}</a>}</>}
      {off && <>
        <h1>{t.conTitle}</h1>
        <p>{t.conText}</p>
        {why && t.why[why] && <p className="mlWarn" role="alert">{t.why[why]}</p>}
        <ul>{t.facts.map((x) => <li key={x}><Icon name="check" />{x}</li>)}</ul>
        <a className="mlGo" href="/api/auth/login?for=mail"><Icon name="mail" />{why === 'again' ? t.again : t.connect}</a>
        <p className="mlSmall">{t.scope}</p>
      </>}
    </div>
  );
}
