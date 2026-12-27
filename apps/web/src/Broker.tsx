import { useEffect, useMemo, useRef, useState } from 'react';
import { useEscape } from './keys';
import { createPortal } from 'react-dom';
import { formatInTz, TIMEZONES } from '@hos/engine';
import { useI18n } from './i18n';
import { Icon } from './icons';
import { zoneOfPlace } from './states';
import type { Place } from './geo';
import { truckLocation } from './nearCity';
import { AiError, aiLetter, aiStatus, type AiCode } from './import/ai';
import { loadAccount } from './account';
import { useClosing } from './motion';
import type { ApptCheck } from './apptCheck';

type Kind = 'late' | 'ontime';

/** Messages go to US brokers: always English, whatever the app language. */
function buildText(kind: Kind, loc: string, eta: string, dest: string): string {
  const where = loc.trim() || '[location]';
  const when = eta.trim() || '[ETA]';
  if (kind === 'late') {
    return `Hello team,

Based on the driver's current location in ${where}, he will miss his scheduled appointment.
His estimated time of delivery is ${when}.

If this ETA changes, we will keep you posted.`;
  }
  const to = dest.trim();
  return `Hello team,

The driver is currently in ${where} and is on schedule.
His approximate ETA${to ? ` to ${to}` : ''} is ${when}.

If anything changes, we will keep you posted.`;
}

/**
 * ETA message for the broker: first "late or on time?", then a ready text that fills itself
 * from the map (truck location, delivery) and the calculation (ETA), and can be edited and sent.
 */
/** "Mon, Dec 29, 9:00 AM PST" or a window, in the stop's own zone: how the appointment is given to the AI. */
function apptEn(c: ApptCheck): string {
  const f = (ms: number) => new Intl.DateTimeFormat('en-US', { timeZone: c.tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(ms);
  return c.toMs !== c.fromMs ? `${f(c.fromMs)} - ${f(c.toMs)}` : f(c.toMs);
}
const durEn = (min: number) => (min >= 60 ? `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}` : `${min} min`);

export function BrokerSheet({ etaMs, tzId, truck, to, final, onClose, onCopied }: {
  etaMs: number; tzId: string; truck: Place | null; to: string; onClose: () => void; onCopied: () => void;
  /** the last stop's appointment check, when it has a dated appointment */
  final: ApptCheck | null;
}) {
  const { t } = useI18n();
  const [closing, close] = useClosing(onClose);
  const [kind, setKind] = useState<Kind | null>(null);
  // the nearest town to the truck (never raw coordinates); typing in the field takes over
  const [loc, setLoc] = useState('');
  const [locBusy, setLocBusy] = useState(!!truck);
  const locTouched = useRef(false);
  useEffect(() => {
    if (!truck) { setLocBusy(false); return; }
    const ac = new AbortController();
    setLocBusy(true);
    truckLocation(truck, ac.signal)
      .then((v) => { if (!ac.signal.aborted && !locTouched.current) setLoc(v); })
      .finally(() => { if (!ac.signal.aborted) setLocBusy(false); });
    return () => ac.abort();
  }, [truck]);
  const [dest, setDest] = useState(to);
  // ETA in the delivery's own time zone when we can tell it from the state, else the app's zone
  const [zone, setZone] = useState(() => zoneOfPlace(to) ?? tzId);
  const iana = (TIMEZONES.find((z) => z.id === zone) ?? TIMEZONES[0]).iana;
  const autoEta = useMemo(() => formatInTz(etaMs, iana, 'en-US'), [etaMs, iana]);
  const [eta, setEta] = useState(autoEta);
  const etaTouched = useRef(false);
  useEffect(() => { if (!etaTouched.current) setEta(autoEta); }, [autoEta]);

  const auto = kind ? buildText(kind, loc, eta, dest) : '';
  const [text, setText] = useState('');
  const [edited, setEdited] = useState(false);
  useEffect(() => { if (!edited) setText(auto); }, [auto, edited]);

  // optional AI wording: only for signed-in people when the server has a key
  const [aiOn, setAiOn] = useState(false);
  const [aiNote, setAiNote] = useState('');
  const [resched, setResched] = useState(true);
  const [aiState, setAiState] = useState<{ s: 'idle' | 'busy' | 'done' } | { s: 'error'; code: AiCode }>({ s: 'idle' });
  const aiAbort = useRef<AbortController | null>(null);
  useEffect(() => {
    const c = new AbortController();
    void (async () => {
      const acc = await loadAccount(c.signal);
      if (c.signal.aborted || !acc.email) return;
      const st = await aiStatus(c.signal);
      if (!c.signal.aborted && st?.ready && st.leftToday > 0) setAiOn(true);
    })();
    return () => { c.abort(); aiAbort.current?.abort(); };
  }, []);
  // the fields changed and the ready-made text is back: it is no longer the AI's
  useEffect(() => { if (!edited) setAiState((a) => (a.s === 'done' ? { s: 'idle' } : a)); }, [edited]);
  async function improve() {
    if (!kind) return;
    aiAbort.current?.abort();
    const ac = new AbortController();
    aiAbort.current = ac;
    setAiState({ s: 'busy' });
    try {
      const { text: out } = await aiLetter({
        kind, location: loc.trim(), eta: eta.trim(), dest: dest.trim(),
        appointment: final ? apptEn(final) : '', lateBy: final && final.lateMin > 0 ? durEn(final.lateMin) : '',
        note: aiNote.trim(), reschedule: kind === 'late' && resched,
      }, ac.signal);
      if (ac.signal.aborted) return;
      setText(out); setEdited(true); setAiState({ s: 'done' });
    } catch (e) {
      if (!ac.signal.aborted) setAiState({ s: 'error', code: e instanceof AiError ? e.code : 'fail' });
    }
  }
  const aiMsg: Record<AiCode, string> = {
    signin: t.aiErrSignin, off: t.aiErrOff, rate: t.aiErrRate, day: t.aiErrDay, busy: t.aiErrBusy, size: t.aiErrSize, fail: t.aiErrFail,
  };

  useEscape(() => { if (aiState.s === 'busy') { aiAbort.current?.abort(); setAiState({ s: 'idle' }); } else close(); });

  // one big button: copy, then it says "Copied" for a moment
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(copiedTimer.current), []);
  async function copy() {
    try { await navigator.clipboard.writeText(text); } catch { window.prompt(t.copy, text); return; }
    onCopied();
    setCopied(true);
    window.clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => setCopied(false), 1800);
  }

  // Rendered on <body> so nothing on the page (the map card) can sit above it.
  return createPortal(
    <div className={`overlay${closing ? ' closing' : ''}`} onClick={close}>
      <div className="sheet broker" role="dialog" aria-modal="true" aria-label={t.bkOpen} onClick={(e) => e.stopPropagation()}>
        <div className="grab" />
        <button className="iconBtn sheetClose" onClick={close} aria-label={t.close} title={t.close}><Icon name="close" /></button>
        {!kind ? (
          <div className="bkStep" key="pick">
            <div className="bkTitle">{t.bkQuestion}</div>
            <div className="bkChoice">
              <button className="late" onClick={() => setKind('late')}>
                <span className="bkIco"><Icon name="clock" /></span><b>{t.bkLate}</b><small>{t.bkLateSub}</small>
              </button>
              <button className="ontime" onClick={() => setKind('ontime')}>
                <span className="bkIco"><Icon name="check" /></span><b>{t.bkOnTime}</b><small>{t.bkOnTimeSub}</small>
              </button>
            </div>
          </div>
        ) : (
          <div className="bkStep" key="edit">
            <div className="bkHead">
              <button className="bkBack" onClick={() => { setKind(null); setEdited(false); }} aria-label={t.bkBack} title={t.bkBack}><Icon name="back" /></button>
              <span className={`bkTag ${kind}`}>{kind === 'late' ? t.bkLate : t.bkOnTime}</span>
              <div className="bkSwitch">
                <button className={kind === 'late' ? 'on late' : ''} onClick={() => { setKind('late'); setEdited(false); }}>{t.bkLate}</button>
                <button className={kind === 'ontime' ? 'on ontime' : ''} onClick={() => { setKind('ontime'); setEdited(false); }}>{t.bkOnTime}</button>
              </div>
            </div>

            <label className="field sm"><span className="lbl">{t.bkLocation}</span>
              <input value={loc} placeholder={locBusy ? t.bkLocFinding : 'Dallas, TX'} onChange={(e) => { locTouched.current = true; setLoc(e.target.value); setEdited(false); }} /></label>
            {kind === 'ontime' && (
              <label className="field sm"><span className="lbl">{t.bkDest}</span>
                <input value={dest} placeholder="Atlanta, GA" onChange={(e) => { setDest(e.target.value); setEdited(false); }} /></label>
            )}
            <label className="field sm"><span className="lbl">ETA</span>
              <input value={eta} onChange={(e) => { etaTouched.current = true; setEta(e.target.value); setEdited(false); }} /></label>
            <div className="bkZones">
              {TIMEZONES.map((z) => (
                <button key={z.id} className={z.id === zone ? 'on' : ''} onClick={() => { etaTouched.current = false; setZone(z.id); setEdited(false); }}>{z.name}</button>
              ))}
            </div>

            {aiOn && (
              <div className="bkAi" role="group" aria-label={t.bkAi}>
                <label className="field sm"><span className="lbl">{t.bkAiNote}</span>
                  <input value={aiNote} maxLength={200} placeholder={t.bkAiNotePh} onChange={(e) => setAiNote(e.target.value)} /></label>
                {kind === 'late' && <label className="bkCheck"><input type="checkbox" checked={resched} onChange={(e) => setResched(e.target.checked)} />{t.bkAiResched}</label>}
                {aiState.s === 'busy' ? (
                  <div className="impAiBusy" role="status" aria-live="polite">
                    <span>{t.bkAiBusy}</span><progress />
                    <button type="button" className="ghost" onClick={() => { aiAbort.current?.abort(); setAiState({ s: 'idle' }); }}>{t.cancel}</button>
                  </div>
                ) : (
                  <button type="button" className="ghost bkAiBtn" onClick={() => void improve()} disabled={!eta.trim()}>✦ {t.bkAi}</button>
                )}
                {aiState.s === 'error' && <p className="warnLine" role="alert">{aiMsg[aiState.code]}</p>}
                <p className="hint">{aiState.s === 'done' ? t.bkAiDone : t.bkAiSends}</p>
              </div>
            )}

            <label className="field bkText"><span className="lbl">{t.bkMessage}{edited && aiState.s !== 'done' && <em> · {t.bkEdited}</em>}</span>
              <textarea value={text} rows={8} onChange={(e) => { setText(e.target.value); setEdited(true); if (aiState.s === 'done') setAiState({ s: 'idle' }); }} /></label>

            <button className={`primary big bkCopy${copied ? ' done' : ''}`} onClick={copy} disabled={!text.trim()} aria-live="polite">
              <Icon name={copied ? 'check' : 'copy'} />{copied ? t.bkCopied : t.copy}
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
