import { useEffect, useRef, useState } from 'react';
import { useI18n } from './i18n';
import { Icon } from './icons';
import { loadAccount } from './account';
import { canRetry, AiError, aiLoad, aiStatus, LOAD_PRESETS, type AiCode, type AiQuote, type LoadPreset } from './import/ai';
import { useLoadDoc } from './loadDoc';
import { localDates } from './localDates';
import type { TripFacts } from './tripFacts';

type Asked = { id: number; q: string; s: 'busy' } | { id: number; q: string; s: 'error'; code: AiCode; ask: string }
  | { id: number; q: string; s: 'done'; found: boolean; answer: string; sources: ('trip' | 'document')[]; quotes: AiQuote[] };

/**
 * Under the ETA: ask Gemini anything about this load. It sees the calculation (stops, appointments, arrivals,
 * the HOS plan) and the rate con if one was uploaded for this trip. Shown only when signed in and AI is on.
 */
export function LoadAsk({ getFacts, onCopied }: { getFacts: (signal: AbortSignal) => Promise<TripFacts>; onCopied: () => void }) {
  const { t, lang, locale } = useI18n();
  const doc = useLoadDoc();
  const [left, setLeft] = useState<number | null>(null);
  const [asked, setAsked] = useState<Asked[]>([]);
  const [text, setText] = useState('');
  const n = useRef(0);
  const abort = useRef(new AbortController());

  useEffect(() => {
    const c = new AbortController();
    void (async () => {
      const acc = await loadAccount(c.signal);
      if (c.signal.aborted || !acc.email) return;
      const st = await aiStatus(c.signal);
      if (!c.signal.aborted && st?.ready) setLeft(st.leftToday);
    })();
    return () => { c.abort(); abort.current.abort(); };
  }, []);

  if (left === null) return null;
  const busy = asked.some((a) => a.s === 'busy');

  async function ask(question: string, label: string) {
    const id = ++n.current;
    const signal = abort.current.signal;
    const put = (a: Asked) => setAsked((list) => list.map((x) => (x.id === id ? a : x)));
    setAsked((list) => [{ id, q: label, s: 'busy' as const }, ...list].slice(0, 8));
    try {
      const facts = await getFacts(signal);
      if (signal.aborted) return;
      const { answer, leftToday } = await aiLoad(facts, doc?.parts ?? null, question, lang, signal);
      if (signal.aborted) return;
      setLeft(leftToday);
      put({ id, q: label, s: 'done', ...answer, answer: localDates(answer.answer, locale) });
    } catch (e) {
      if (!signal.aborted) put({ id, q: label, s: 'error', code: e instanceof AiError ? e.code : 'fail', ask: question });
    }
  }
  const msg: Record<AiCode, string> = {
    signin: t.aiErrSignin, off: t.aiErrOff, rate: t.aiErrRate, day: t.aiErrDay, busy: t.aiErrBusy, size: t.aiErrSize, fail: t.loadErrFail,
  };
  const presets = (Object.keys(LOAD_PRESETS) as LoadPreset[]).filter((k) => k !== 'pay' || doc);
  const copy = (s: string) => { void navigator.clipboard?.writeText(s).then(onCopied, () => window.prompt(t.copy, s)); };

  return (
    <section className="impAsk loadAsk" aria-labelledby="h-load-ask">
      <h3 className="impSub" id="h-load-ask">✦ {t.loadAskTitle}</h3>
      <p className={`loadDoc${doc ? ' on' : ''}`}>
        <Icon name={doc ? 'check' : 'info'} />
        <span>{doc ? t.loadDocOn(doc.name) : t.loadDocOff}</span>
      </p>
      <div className="chips">
        {presets.map((k) => (
          <button type="button" key={k} disabled={busy || left <= 0} onClick={() => void ask(LOAD_PRESETS[k], t.loadPreset[k])}>{t.loadPreset[k]}</button>
        ))}
      </div>
      <form className="impAskRow" onSubmit={(e) => { e.preventDefault(); const q = text.trim(); if (q.length >= 2) { void ask(q, q); setText(''); } }}>
        <input value={text} maxLength={300} placeholder={t.loadAskPh} aria-label={t.loadAskTitle} autoComplete="off" onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="primary" disabled={busy || text.trim().length < 2 || left <= 0}>{t.askBtn}</button>
      </form>
      <p className="hint">{t.loadAskNote(!!doc, left)}</p>
      {asked.map((a) => (
        <div key={a.id} className={`impAnswer${a.s === 'done' && !a.found ? ' none' : ''}`} role={a.s === 'busy' ? 'status' : undefined} aria-live="polite">
          <b>{a.q}</b>
          {a.s === 'busy' && <span className="impAiBusy"><span>{t.loadAskBusy}</span><progress /></span>}
          {a.s === 'error' && <span className="warnLine">{msg[a.code]}</span>}
          {a.s === 'error' && canRetry(a.code) && (
            <button type="button" className="linkBtn" disabled={busy} onClick={() => { setAsked((l) => l.filter((x) => x.id !== a.id)); void ask(a.ask, a.q); }}><Icon name="retry" />{t.retry}</button>
          )}
          {a.s === 'done' && !a.found && <span>{t.loadNotFound}</span>}
          {a.s === 'done' && a.found && (
            <>
              <span className="impAnsText loadAnsText">{a.answer}</span>
              {a.quotes.map((x, i) => (
                <blockquote key={i}><span>“{x.text}”{x.page > 0 && <em> · {t.askPage(x.page)}</em>}</span></blockquote>
              ))}
              <div className="loadAnsFoot">
                {a.sources.map((s) => <span key={s} className="loadSrc">{s === 'trip' ? t.loadFromTrip : t.loadFromDoc}</span>)}
                <button type="button" className="linkBtn" onClick={() => copy(a.answer)}><Icon name="copy" />{t.copy}</button>
              </div>
            </>
          )}
        </div>
      ))}
    </section>
  );
}
