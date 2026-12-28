/**
 * Rate confirmation import: read on this device, review, then fill the route only when asked.
 * The document, its text, the rate and contacts live in this component's memory and are dropped on close.
 */
import { useEffect, useRef, useState } from 'react';
import { useEscape } from './keys';
import { useI18n } from './i18n';
import { blankStop, doubtful, formFrom, routeFrom, type Field, type Form, type FormStop } from './import/fill';
import { newStopId, type RouteStop } from './share';
import type { LoadInfo } from './trip';
import { looksLikeEld } from './import/eld';
import { lowerForOcr, parseRateCon, type Spot } from './import/rateCon';
import { readFiles, readText, ReadError, release, type ReadCode, type ReadResult } from './import/read';
import { isTouch } from './RoutePanel';
import { Icon } from './icons';
import { canRetry, AiError, aiAsk, aiParts, aiRead, aiStatus, findQuote, formFromAi, mergeForms, PRESETS, type AiCode, type AiPart, type Preset } from './import/ai';
import { loadAccount } from './account';
import { useClosing } from './motion';
import type { LoadDoc } from './loadDoc';

export interface ImportInput { n: number; files?: File[]; text?: string; /** the user said it is a rate confirmation, not the driver's hours */ notEld?: boolean }

type Ai = { s: 'hidden' } | { s: 'signin' } | { s: 'ready'; left: number } | { s: 'busy' } | { s: 'done'; left: number } | { s: 'error'; code: AiCode; left?: number };
/** One question and its answer; quotes carry their place in the document when it was found there. */
type Asked = { id: number; q: string; s: 'busy' } | { id: number; q: string; s: 'error'; code: AiCode; ask: string }
  | { id: number; q: string; s: 'done'; found: boolean; answer: string; quotes: { text: string; page: number; spot: Spot | null }[] };
type Stage = { s: 'pick' } | { s: 'reading'; share: number; ocr: boolean } | { s: 'error'; code: ReadCode } | { s: 'review' };

export function Importer({ input, hasRoute, onFill, onEld, onClose }: {
  input: ImportInput; hasRoute: boolean; onFill: (r: { stops: RouteStop[]; load: LoadInfo; doc: LoadDoc | null }) => void; /** the picture turned out to be the driver's hours */ onEld: (file: File) => void; onClose: () => void;
}) {
  const { t, lang } = useI18n();
  const [stage, setStage] = useState<Stage>({ s: 'pick' });
  const [doc, setDoc] = useState<ReadResult | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [sel, setSel] = useState<Spot | null>(null);
  const [showDoc, setShowDoc] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const docRef = useRef<ReadResult | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  // the original files / text, kept only while this window is open, for the optional AI reading
  const srcRef = useRef<{ files?: File[]; text?: string } | null>(null);
  const aiAbort = useRef<AbortController | null>(null);
  const [ai, setAi] = useState<Ai>({ s: 'hidden' });
  const [aiLeft, setAiLeft] = useState(0);
  // what goes to the AI, made once per document (pictures are shrunk), and whether anything was sent
  const partsRef = useRef<AiPart[] | null>(null);
  const [sent, setSent] = useState(false);
  const [asked, setAsked] = useState<Asked[]>([]);
  const [askText, setAskText] = useState('');
  const askN = useRef(0);
  const askAbort = useRef<AbortController>(new AbortController());

  const drop = () => {
    aiAbort.current?.abort();
    askAbort.current.abort(); askAbort.current = new AbortController();
    partsRef.current = null; setSent(false); setAsked([]); setAskText('');
    release(docRef.current); docRef.current = null; srcRef.current = null; setDoc(null); setForm(null); setSel(null);
    setAi((a) => (a.s === 'hidden' || a.s === 'signin' ? a : { s: 'ready', left: aiLeft }));
  };

  async function run(files?: File[], text?: string) {
    abort.current?.abort();
    drop();
    const ac = new AbortController();
    abort.current = ac;
    setStage({ s: 'reading', share: 0, ocr: false });
    try {
      const r = text !== undefined ? readText(text)
        : await readFiles(files ?? [], (share, st) => { if (!ac.signal.aborted) setStage({ s: 'reading', share, ocr: st === 'ocr' || st === 'ocrLoad' }); }, ac.signal);
      if (ac.signal.aborted) { release(r); return; }
      docRef.current = r;
      srcRef.current = { files, text };
      setDoc(r);
      const rc = parseRateCon(r.lines);
      if (!input.notEld && r.ocr && files?.length === 1 && r.kinds[0] === 'image' && !rc.stops.length && looksLikeEld(r.lines.map((l) => l.text).join('\n'))) { onEld(files[0]); return; }
      setForm(formFrom(r.ocr ? lowerForOcr(rc, r.lines) : rc));
      setStage({ s: 'review' });
    } catch (e) {
      if (ac.signal.aborted) return;
      setStage({ s: 'error', code: e instanceof ReadError ? e.code : 'broken' });
    }
  }

  // a new paste / drop while open replaces the document
  useEffect(() => {
    if (input.files?.length || input.text !== undefined) void run(input.files, input.text);
    else { abort.current?.abort(); drop(); setStage({ s: 'pick' }); }
  }, [input.n]); // eslint-disable-line react-hooks/exhaustive-deps

  // closing: stop reading (here and at the AI), free pictures, forget everything; nothing late may fill the route
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      abort.current?.abort(); aiAbort.current?.abort(); askAbort.current.abort();
      release(docRef.current); docRef.current = null; srcRef.current = null; partsRef.current = null;
    };
  }, []);

  useEffect(() => { boxRef.current?.focus(); }, []);

  // is AI reading available for this person? (signed in + key on the server)
  useEffect(() => {
    const c = new AbortController();
    void (async () => {
      const acc = await loadAccount(c.signal);
      if (c.signal.aborted || !acc.configured) return;
      if (!acc.email) { setAi({ s: 'signin' }); return; }
      const st = await aiStatus(c.signal);
      if (!c.signal.aborted && st?.ready) { setAiLeft(st.leftToday); setAi({ s: 'ready', left: st.leftToday }); }
    })();
    return () => c.abort();
  }, []);

  async function readWithAi() {
    const d = docRef.current, src = srcRef.current;
    if (!d || !src || !form) return;
    aiAbort.current?.abort();
    const ac = new AbortController();
    aiAbort.current = ac;
    setAi({ s: 'busy' });
    try {
      partsRef.current ??= await aiParts(src, d);
      if (ac.signal.aborted) return;
      setSent(true);
      const { reading, leftToday } = await aiRead(partsRef.current, ac.signal);
      if (ac.signal.aborted) return;
      setForm((f) => (f ? mergeForms(formFromAi(reading), f) : f));
      setAiLeft(leftToday);
      setAi({ s: 'done', left: leftToday });
    } catch (e) {
      if (ac.signal.aborted) return;
      setAi({ s: 'error', code: e instanceof AiError ? e.code : 'fail', left: aiLeft });
    }
  }
  /** A question about the document: answered only from it, with quotes that are looked up in the document here. */
  async function ask(question: string, label: string) {
    const d = docRef.current, src = srcRef.current;
    if (!d || !src || question.trim().length < 2) return;
    const id = ++askN.current;
    const signal = askAbort.current.signal;
    const put = (a: Asked) => setAsked((list) => list.map((x) => (x.id === id ? a : x)));
    setAsked((list) => [{ id, q: label, s: 'busy' as const }, ...list].slice(0, 8));
    try {
      partsRef.current ??= await aiParts(src, d);
      if (signal.aborted) return;
      setSent(true);
      const { answer, leftToday } = await aiAsk(partsRef.current, question, lang, signal);
      if (signal.aborted) return;
      setAiLeft(leftToday);
      put({ id, q: label, s: 'done', found: answer.found, answer: answer.answer, quotes: answer.quotes.map((x) => ({ ...x, spot: findQuote(d.lines, x.text, x.page) })) });
    } catch (e) {
      if (!signal.aborted) put({ id, q: label, s: 'error', code: e instanceof AiError ? e.code : 'fail', ask: question });
    }
  }
  const asking = asked.some((a) => a.s === 'busy');
  // "Fill the route": with AI on, the document stays with the trip (in memory) for questions after the ETA
  const [filling, setFilling] = useState(false);
  async function fill() {
    if (!form) return;
    const r = routeFrom(form, newStopId);
    let kept: LoadDoc | null = null;
    const d = docRef.current, src = srcRef.current;
    if (d && src && ai.s !== 'hidden' && ai.s !== 'signin') {
      setFilling(true);
      try {
        partsRef.current ??= await aiParts(src, d);
        kept = { parts: partsRef.current, name: src.files?.map((f) => f.name).join(', ') || t.pastedText };
      } catch { /* too big for AI: the route is filled anyway */ }
      if (gone.current) return; // closed while the document was being prepared
      setFilling(false);
    }
    onFill({ ...r, doc: kept });
  }
  const showSpot = (spot: Spot) => { setSel(spot); setShowDoc(true); };

  const aiMsg: Record<AiCode, string> = {
    signin: t.aiErrSignin, off: t.aiErrOff, rate: t.aiErrRate, day: t.aiErrDay, busy: t.aiErrBusy, size: t.aiErrSize, fail: t.aiErrFail,
  };

  // the window fades out first; the document is dropped when it is gone
  const [closing, closeLater] = useClosing(() => { drop(); onClose(); });
  const close = () => { gone.current = true; abort.current?.abort(); aiAbort.current?.abort(); askAbort.current.abort(); closeLater(); };
  // a reading in progress: Esc cancels it first
  useEscape(() => {
    if (stage.s === 'reading') { abort.current?.abort(); setStage({ s: 'pick' }); }
    else if (ai.s === 'busy') { aiAbort.current?.abort(); setAi({ s: 'ready', left: aiLeft }); }
    else close();
  });

  const msg: Record<ReadCode, string> = {
    tooBig: t.importTooBig, tooManyPages: t.importTooMany, oldDoc: t.importOld, password: t.importLocked,
    empty: t.importEmpty, broken: t.importBroken, unknown: t.importType, canceled: t.importPasteHint,
  };

  const pickFiles = (list: FileList | null) => { if (list?.length) void run(Array.from(list)); };

  const set = (patch: Partial<Form>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const setStop = (key: number, patch: Partial<FormStop>) => setForm((f) => (f ? { ...f, stops: f.stops.map((s) => (s.key === key ? { ...s, ...patch } : s)) } : f));
  const edit = (fl: Field, value: string): Field => ({ ...fl, value, sure: true, options: undefined });

  const fieldRow = (label: string, fl: Field, onChange: (f: Field) => void, opts: { wide?: boolean; type?: string; id?: string } = {}) => (
    <label className={`impField${opts.wide ? ' wide' : ''}${fl.sure ? '' : ' doubt'}`}>
      <span className="impLabel">{label}{!fl.sure && <b className="impCheck" title={t.check}><i aria-hidden="true">!</i>{t.check}</b>}</span>
      <input
        type={opts.type ?? 'text'} value={fl.value} placeholder={t.notFound} id={opts.id}
        onFocus={() => setSel(fl.at ?? null)} onChange={(e) => onChange(edit(fl, e.target.value))}
        autoComplete="off" spellCheck={false}
      />
      {fl.options && fl.options.length > 1 && (
        <span className="impOpts" role="group" aria-label={t.otherOptions}>
          {fl.options.map((o) => <button type="button" key={o} className={o === fl.value ? 'on' : ''} onClick={() => onChange({ ...fl, value: o, sure: true, options: undefined })}>{o}</button>)}
        </span>
      )}
    </label>
  );

  const pages = doc?.pages.filter(Boolean) ?? [];
  const docView = (
    <div className="impDoc" aria-label={t.importTitle}>
      {pages.length ? doc!.pages.map((p, i) => p && (
        <div className="impPage" key={i}>
          <img src={p.url} alt={t.importPage(i + 1, doc!.pages.length)} />
          {sel && sel.page === i + 1 && <Mark spot={sel} />}
        </div>
      )) : (
        // text, DOCX: the text itself, the selected line marked
        <pre className="impText">{doc?.lines.map((l, i) => {
          const on = !!sel && sel.page === l.page && Math.abs(sel.y - l.y) < 1e-6 && l.x < 0;
          return <span key={i} className={on ? 'on' : undefined} ref={on ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}>{l.text}{'\n'}</span>;
        })}</pre>
      )}
    </div>
  );

  const nDoubt = form ? doubtful(form) : 0;

  return (
    <div className={`overlay imp${closing ? ' closing' : ''}`} onClick={close}>
      <div className={`dialog impDlg${stage.s === 'review' ? ' review' : ''}`} role="dialog" aria-modal="true" aria-labelledby="imp-title" tabIndex={-1} ref={boxRef} onClick={(e) => e.stopPropagation()}>
        <div className="impHead">
          <h2 id="imp-title">{t.importTitle}</h2>
          <button className="iconBtn" onClick={close} aria-label={t.close} title={t.close}>×</button>
        </div>
        {sent ? <p className="impLocal sent">{t.aiSent}</p> : <p className="impLocal"><Icon name="lock" />{t.importLocal}</p>}

        {stage.s === 'pick' && (
          <div className="impPick">
            <p>{t.importPasteHint}</p>
            <div className="impPickBtns">
              <button className="primary" onClick={() => fileRef.current?.click()}>{t.importChoose}</button>
              {isTouch() && <button className="ghost" onClick={() => camRef.current?.click()}>{t.camera}</button>}
            </div>
          </div>
        )}
        {stage.s === 'reading' && (
          <div className="impBusy" role="status" aria-live="polite">
            <p>{stage.ocr ? t.importOcr(Math.round(stage.share * 100)) : t.importReading}</p>
            <progress max={1} value={stage.ocr ? stage.share : undefined} />
            {stage.ocr && stage.share === 0 && <p className="hint">{t.ocrSlow}</p>}
            <button className="ghost" onClick={() => { abort.current?.abort(); setStage({ s: 'pick' }); }}>{t.cancel}</button>
          </div>
        )}
        {stage.s === 'error' && (
          <div className="impErr" role="alert">
            <p>{msg[stage.code]}</p>
            <button className="primary" onClick={() => fileRef.current?.click()}>{t.another}</button>
          </div>
        )}
        {stage.s === 'review' && form && (
          <div className="impBody">
            <button className="ghost impDocBtn" onClick={() => setShowDoc((v) => !v)} aria-expanded={showDoc}>{showDoc ? t.hideDoc : t.showDoc}</button>
            <div className={`impDocWrap${showDoc ? ' open' : ''}`}>{docView}</div>
            <div className="impForm">
              {ai.s === 'signin' && <p className="hint impAi">{t.aiSignIn}</p>}
              {(ai.s === 'ready' || ai.s === 'error' || ai.s === 'busy') && (
                <div className="impAi" role="group" aria-label={t.aiRead}>
                  {ai.s === 'busy' ? (
                    <div className="impAiBusy" role="status" aria-live="polite">
                      <span>{t.aiBusy}</span><progress />
                      <button type="button" className="ghost" onClick={() => { aiAbort.current?.abort(); setAi({ s: 'ready', left: aiLeft }); }}>{t.cancel}</button>
                    </div>
                  ) : (
                    <button type="button" className="ghost impAiBtn" onClick={() => void readWithAi()} disabled={aiLeft <= 0}>✦ {t.aiRead}</button>
                  )}
                  {ai.s === 'error' && <p className="warnLine" role="alert">{aiMsg[ai.code]}</p>}
                  <p className="hint">{t.aiNote(aiLeft)}</p>
                </div>
              )}
              {ai.s === 'done' && <p className="hint impAi done" role="status">{t.aiDone}</p>}
              {ai.s !== 'hidden' && ai.s !== 'signin' && (
                <div className="impAsk" role="group" aria-labelledby="imp-ask">
                  <h3 className="impSub" id="imp-ask">✦ {t.askTitle}</h3>
                  <div className="chips">
                    {(Object.keys(PRESETS) as Preset[]).map((k) => (
                      <button type="button" key={k} disabled={asking || aiLeft <= 0} onClick={() => void ask(PRESETS[k], t.askPreset[k])}>{t.askPreset[k]}</button>
                    ))}
                  </div>
                  <form className="impAskRow" onSubmit={(e) => { e.preventDefault(); const q = askText.trim(); if (q.length >= 2) { void ask(q, q); setAskText(''); } }}>
                    <input value={askText} maxLength={300} placeholder={t.askPlaceholder} aria-label={t.askTitle} autoComplete="off" onChange={(e) => setAskText(e.target.value)} />
                    <button type="submit" className="primary" disabled={asking || askText.trim().length < 2 || aiLeft <= 0}>{t.askBtn}</button>
                  </form>
                  <p className="hint">{t.askNote}</p>
                  {asked.map((a) => (
                    <div key={a.id} className={`impAnswer${a.s === 'done' && !a.found ? ' none' : ''}`} role={a.s === 'busy' ? 'status' : undefined} aria-live="polite">
                      <b>{a.q}</b>
                      {a.s === 'busy' && <span className="impAiBusy"><span>{t.askBusy}</span><progress /></span>}
                      {a.s === 'error' && <span className="warnLine">{aiMsg[a.code]}</span>}
                      {a.s === 'error' && canRetry(a.code) && (
                        <button type="button" className="linkBtn" disabled={asking} onClick={() => { setAsked((l) => l.filter((x) => x.id !== a.id)); void ask(a.ask, a.q); }}><Icon name="retry" />{t.retry}</button>
                      )}
                      {a.s === 'done' && !a.found && <span>{t.askNotFound}</span>}
                      {a.s === 'done' && a.found && <span className="impAnsText">{a.answer}</span>}
                      {a.s === 'done' && a.quotes.map((x, i) => (
                        <blockquote key={i} className={x.spot ? '' : 'unsure'}>
                          <span>“{x.text}”{x.page > 0 && <em> · {t.askPage(x.page)}</em>}</span>
                          {x.spot ? <button type="button" className="linkBtn" onClick={() => showSpot(x.spot!)}>{t.askShow}</button>
                            : <small>{t.askNotInText}</small>}
                        </blockquote>
                      ))}
                    </div>
                  ))}
                </div>
              )}
              {fieldRow(t.fLoad, form.load, (load) => set({ load }), { id: 'imp-load' })}

              <h3 className="impSub">{t.fStops}</h3>
              {!form.stops.length && <p className="hint">{t.noStops}</p>}
              {form.stops.map((s, i) => (
                <fieldset className={`impStop ${s.kind}${s.picked ? ' picked' : ''}`} key={s.key}>
                  <legend>
                    <span className="impStopN">{i + 1}</span>
                    <select value={s.kind} aria-label={t.kindLabel} onChange={(e) => setStop(s.key, { kind: e.target.value as FormStop['kind'] })}>
                      <option value="pickup">{t.kindPickup}</option>
                      <option value="delivery">{t.kindDelivery}</option>
                    </select>
                    <button type="button" className="linkBtn" onClick={() => set({ stops: form.stops.filter((x) => x.key !== s.key) })}>{t.removeRow}</button>
                  </legend>
                  {s.kind === 'pickup' && (
                    <label className="impPicked"><input type="checkbox" checked={s.picked} onChange={(e) => setStop(s.key, { picked: e.target.checked })} />{t.pickedUp}</label>
                  )}
                  {fieldRow(t.fAddress, s.address, (address) => setStop(s.key, { address }), { wide: true })}
                  {fieldRow(t.fName, s.name, (name) => setStop(s.key, { name }), { wide: true })}
                  {fieldRow(`${t.fDate} / ${t.fTime}`, s.when, (when) => setStop(s.key, { when }), { wide: true })}
                  {fieldRow(t.fRef, s.ref, (ref) => setStop(s.key, { ref }))}
                  {fieldRow(t.fPhone, s.phone, (phone) => setStop(s.key, { phone }), { type: 'tel' })}
                </fieldset>
              ))}
              <div className="impAddRow">
                <button type="button" className="ghost" onClick={() => set({ stops: [...form.stops, blankStop('pickup')] })}>+ {t.kindPickup}</button>
                <button type="button" className="ghost" onClick={() => set({ stops: [...form.stops, blankStop('delivery')] })}>+ {t.kindDelivery}</button>
              </div>
              <p className="hint">{t.localTimeNote}</p>

              <div className="impGrid">
                {fieldRow(t.fRate, form.rate, (rate) => set({ rate }))}
                {fieldRow(t.fBrokerMiles, form.brokerMiles, (brokerMiles) => set({ brokerMiles }), { type: 'text' })}
                {fieldRow(t.fBroker, form.broker, (broker) => set({ broker }), { wide: true })}
                {fieldRow(t.fContact, form.contact, (contact) => set({ contact }))}
                {fieldRow(t.fPhone, form.phone, (phone) => set({ phone }), { type: 'tel' })}
                {fieldRow(t.fEmail, form.email, (email) => set({ email }), { type: 'email', wide: true })}
                {fieldRow(t.fWeight, form.weight, (weight) => set({ weight }))}
                {fieldRow(t.fTrailer, form.trailer, (trailer) => set({ trailer }))}
                {fieldRow(t.fCommodity, form.commodity, (commodity) => set({ commodity }), { wide: true })}
              </div>
            </div>
          </div>
        )}

        {stage.s === 'review' && form && (
          <div className="impFoot">
            {hasRoute && <p className="warnLine">{t.replaceWarn}</p>}
            {nDoubt > 0 && <p className="impDoubt"><b className="impCheck"><i aria-hidden="true">!</i>{t.check}</b> {nDoubt}</p>}
            <button className="primary big" disabled={filling || !form.stops.some((s) => s.address.value.trim() || s.name.value.trim())} onClick={() => void fill()} aria-busy={filling}>{filling ? <span className="spin" aria-hidden="true" /> : null}{t.fillRoute}</button>
          </div>
        )}

        <input ref={fileRef} type="file" hidden multiple accept=".pdf,.docx,.txt,.png,.jpg,.jpeg,.webp,application/pdf,image/*,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={(e) => { pickFiles(e.target.files); e.target.value = ''; }} />
        <input ref={camRef} type="file" hidden accept="image/*" capture="environment" onChange={(e) => { pickFiles(e.target.files); e.target.value = ''; }} />
      </div>
    </div>
  );
}

/** The selected field's place on the page picture (positions are 0..1 of the page). */
function Mark({ spot }: { spot: Spot }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // set from code: inline style attributes are blocked by the CSP
    el.style.left = `${Math.max(0, spot.x - 0.01) * 100}%`;
    el.style.top = `${Math.max(0, spot.y - 0.006) * 100}%`;
    el.style.width = `${Math.min(1, spot.w + 0.02) * 100}%`;
    el.style.height = `${(spot.h + 0.012) * 100}%`;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [spot]);
  return <i className="impMark" ref={ref} aria-hidden="true" />;
}
