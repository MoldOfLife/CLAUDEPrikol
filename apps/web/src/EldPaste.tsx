/**
 * The driver's hours from an ELD screenshot: one line to paste into (Ctrl+V), the fields below fill in by themselves.
 * The picture lives in this component's memory only and is dropped with it.
 */
import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { createPortal } from 'react-dom';
import { formatHHMM } from '@hos/engine';
import { useI18n } from './i18n';
import { Icon } from './icons';
import { useEscape } from './keys';
import { useClosing } from './motion';
import { isTouch, pasteKey } from './RoutePanel';
import type { DriverStatus } from './DriverStatus';
import { ELD_KEYS, type EldKey, type EldResult } from './import/eld';
import type { EldChoice, EldReading } from './import/eldRead';

/** A new `n` means a new picture (or copied text) to read. */
export interface EldInput { n: number; file?: File; text?: string }
/** What goes into the fields, in minutes. null: not on the picture, the field is emptied (it was another driver's). */
export interface EldHours { status: DriverStatus | null; rest: number | null; drive: number | null; shift: number | null; cycle: number | null }
type Differ = EldKey | 'rest';
type State = { s: 'idle' } | { s: 'busy' } | { s: 'error'; code: 'none' | 'broken' | 'noPicture' | 'noAccess' }
  | { s: 'who'; drivers: EldChoice[]; ai: boolean } | { s: 'done'; result: EldResult; ai: boolean; open: Differ[]; /** the user chose between two readings */ chosen?: boolean };

/** What the page remembers while this step is folded into one line: opened again, the picture is not read a second time. */
export interface EldKept { n: number; st: State; file: File | null }
/** What the screenshot did not show and nobody has filled in yet. */
export interface EldGap { drive?: boolean; cycle?: boolean; status?: boolean; rest?: boolean }

const isMac = () => /Mac/.test(navigator.platform || navigator.userAgent) && !isTouch();
const NAME: Record<EldKey, string> = { drive: 'Drive', shift: 'Shift', cycle: 'Cycle' };

export function EldPaste({ input, kept, gap, statusNow, now, onInput, onHours, onPick, onUndo, onSettled, onRateCon }: {
  input: EldInput | null; kept: MutableRefObject<EldKept | null>; gap: EldGap; statusNow: string; /** all the hours in one line, as they stand in the fields */ now: string; onInput: (x: { file?: File; text?: string }) => void;
  onHours: (h: EldHours) => void; onPick: (k: Differ, minutes: number) => void; onUndo: () => void;
  /** reading is over: `ok` when every value is certain enough to calculate with */
  onSettled: (ok: boolean) => void; onRateCon: (file: File) => void;
}) {
  const { t } = useI18n();
  const [st, setSt0] = useState<State>({ s: 'idle' });
  const [pic, setPic] = useState<string | null>(null);
  const [big, setBig] = useState(false);
  const file = useRef<File | null>(null);
  const url = useRef<string | null>(null);
  const work = useRef<AbortController | null>(null);
  const pick = useRef<HTMLInputElement>(null);
  const line = useRef<HTMLInputElement>(null);
  const setSt = (next: State) => { kept.current = { n: input?.n ?? 0, st: next, file: file.current }; setSt0(next); };
  const cb = useRef({ onHours, onSettled });
  cb.current = { onHours, onSettled };

  const show = (f: File | null) => {
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = f ? URL.createObjectURL(f) : null;
    file.current = f; setPic(url.current); setBig(false);
  };
  useEffect(() => () => { work.current?.abort(); if (url.current) URL.revokeObjectURL(url.current); }, []);

  function use(c: EldChoice, ai: boolean) {
    const r = c.result;
    const open = ([...ELD_KEYS, 'rest'] as Differ[]).filter((k) => r[k]?.options);
    setSt({ s: 'done', result: r, ai, open });
    cb.current.onHours({ status: r.status, rest: r.rest?.min ?? null, drive: r.drive?.min ?? null, shift: r.shift?.min ?? null, cycle: r.cycle?.min ?? null });
    const resting = r.status === 'sleeper' || r.status === 'off';
    cb.current.onSettled(!open.length && !!r.status && (resting ? !!r.rest : !!r.drive) && !!r.cycle);
  }

  // a new picture replaces the one before it, also while that one is still being read
  useEffect(() => {
    if (!input || (!input.file && input.text === undefined)) return;
    const was = kept.current;
    if (was?.n === input.n && was.st.s !== 'busy') { show(was.file); setSt0(was.st); return; } // the step was only folded
    work.current?.abort();
    const ac = new AbortController();
    work.current = ac;
    show(input.file ?? null);
    setSt({ s: 'busy' });
    void (async () => {
      try {
        const m = await import('./import/eldRead');
        const r: EldReading = input.file ? await m.readShot(input.file, ac.signal) : m.readCopied(input.text!);
        if (ac.signal.aborted) return;
        if (r.drivers.length > 1) { setSt({ s: 'who', drivers: r.drivers, ai: r.ai === null }); cb.current.onSettled(false); }
        else use(r.drivers[0], r.ai === null);
      } catch (e) {
        if (ac.signal.aborted) return;
        setSt({ s: 'error', code: (e as { code?: string })?.code === 'none' ? 'none' : 'broken' });
        cb.current.onSettled(false);
      }
    })();
  }, [input?.n]); // eslint-disable-line react-hooks/exhaustive-deps

  const stop = () => { work.current?.abort(); show(null); setSt({ s: 'idle' }); onSettled(false); line.current?.focus(); };

  /** The button does what Ctrl+V does, for a mouse or a phone; the browser asks for its permission once. */
  async function fromClipboard() {
    line.current?.focus();
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((x) => /^image\//.test(x));
        if (type) { onInput({ file: new File([await item.getType(type)], 'screenshot', { type }) }); return; }
      }
      setSt({ s: 'error', code: 'noPicture' });
    } catch { setSt({ s: 'error', code: 'noAccess' }); }
  }

  const touch = isTouch();
  const err = st.s !== 'error' ? '' : { none: t.eldNone, broken: t.eldBroken, noPicture: t.eldNoPicture, noAccess: t.eldNoAccess(pasteKey()) }[st.code];
  const done = st.s === 'done' ? st : null;
  const resting = done?.result.status === 'sleeper' || done?.result.status === 'off';
  const missing = done ? (['drive', 'cycle'] as const).filter((k) => gap[k] && (k === 'cycle' || !resting)).map((k) => NAME[k]) : [];
  const nameOf = (k: Differ) => (k === 'rest' ? t.eldRest : NAME[k]);
  // read by one reader only; for a resting driver Drive and Shift are not used, so nothing is said about them
  const single = done ? ([...ELD_KEYS, 'rest'] as Differ[]).filter((k) => done.result[k] && !done.result[k]!.agreed && !done.result[k]!.options && (!resting || k === 'cycle' || k === 'rest')) : [];

  return (
    <div className={`eld ${st.s}`}>
      <div className="eldLine">
        <Icon name="shot" />
        {/* a real field, so Ctrl+V and the menu "Paste" work everywhere; typing into it does nothing */}
        <input ref={line} id="eld-line" type="text" value="" inputMode="none" autoComplete="off" spellCheck={false} aria-label={t.eldLabel}
          placeholder={touch ? t.eldPlacePhone : t.eldPlace(pasteKey())} onChange={() => {}} />
        {touch
          ? <button type="button" className="secondary" onClick={() => pick.current?.click()}>{t.eldChoose}</button>
          : <button type="button" className="secondary" onClick={() => void fromClipboard()}>{t.eldPaste}</button>}
        <input ref={pick} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onInput({ file: f }); }} />
      </div>

      {(st.s === 'idle' || (st.s === 'error' && !pic)) && !err && (
        <p className="eldHint">{!touch && <>{t.eldHow(isMac() ? 'Ctrl+Shift+Cmd+4' : 'Win+Shift+S')} </>}{t.eldPrivacy}</p>
      )}

      {pic && (
        <button type="button" className="eldPic" onClick={() => setBig(true)} title={t.eldPicture} aria-label={t.eldPicture}><img src={pic} alt="" /></button>
      )}

      <div aria-live="polite" className="eldSay">
        {st.s === 'busy' && <div className="eldRow"><span className="spin" aria-hidden="true" /><span>{t.eldBusy}</span><button type="button" className="linkBtn" onClick={stop}>{t.cancel}</button></div>}
        {err && (
          <div className="eldRow bad" role="alert"><Icon name="warn" /><span>{err}</span>
            {st.s === 'error' && st.code === 'none' && file.current && <button type="button" className="linkBtn" onClick={() => { const f = file.current!; stop(); onRateCon(f); }}>{t.eldAsRate}</button>}
          </div>
        )}
        {st.s === 'who' && (
          <div className="eldAsk"><div className="eldRow"><span>{t.eldWho}</span><button type="button" className="linkBtn" onClick={stop}>{t.cancel}</button></div>
            <div className="chips">{st.drivers.map((d, i) => (
              <button type="button" key={i} onClick={() => use(d, st.ai)}><b>{d.name || `${i + 1}`}</b> <span className="num">{d.result.drive ? formatHHMM(d.result.drive.min) : '—'}</span></button>
            ))}</div>
          </div>
        )}
        {done && (
          <>
            <div className={`eldRow ${done.open.length || missing.length ? '' : 'good'}`}>
              <Icon name={done.open.length || missing.length ? 'info' : 'check'} />
              <span><b className="num">{now}</b><small>{done.open.length || !pic ? '' : single.length ? t.eldOne(single.map(nameOf).join(', ')) : done.chosen ? '' : t.eldBoth}</small></span>
              <button type="button" className="linkBtn" onClick={() => { onUndo(); stop(); }}>{t.undo}</button>
            </div>
            {done.open.length > 0 && (
              <div className="eldAsk"><span>{t.eldDiffer}</span>
                {done.open.map((k) => (
                  <div className="eldPick" key={k}><b>{nameOf(k)}</b>
                    <div className="chips">{done.result[k]!.options!.map((m) => (
                      <button type="button" key={m} className="num" onClick={() => {
                        const open = done.open.filter((x) => x !== k);
                        setSt({ ...done, open, chosen: true, result: { ...done.result, [k]: { min: m, agreed: true } } });
                        onPick(k, m);
                      }}>{formatHHMM(m)}</button>
                    ))}</div>
                  </div>
                ))}
              </div>
            )}
            {missing.length > 0 && <div className="eldRow bad"><Icon name="warn" /><span>{t.eldMissing(missing.join(', '))}</span></div>}
            {gap.status && <div className="eldRow bad"><Icon name="warn" /><span>{t.eldNoStatus(statusNow)}</span></div>}
            {gap.rest && resting && <div className="eldRow bad"><Icon name="warn" /><span>{t.eldNoRest}</span></div>}
          </>
        )}
      </div>
      {/* outside the panel: on a phone the panel is a moving sheet, a window inside it would move with it */}
      {big && pic && createPortal(<BigPicture src={pic} label={t.eldLabel} close={t.close} onClose={() => setBig(false)} />, document.body)}
    </div>
  );
}

/** The screenshot at its own size, to compare the numbers. */
function BigPicture({ src, label, close: closeText, onClose }: { src: string; label: string; close: string; onClose: () => void }) {
  const [closing, close] = useClosing(onClose);
  useEscape(close);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => { btn.current?.focus(); }, []);
  return (
    <div className={`overlay${closing ? ' closing' : ''}`} onClick={close}>
      <div className="dialog eldBig" role="dialog" aria-modal="true" aria-label={label} onClick={(e) => e.stopPropagation()}>
        <div className="dlgHead"><h2>{label}</h2><button ref={btn} className="iconBtn" onClick={close} aria-label={closeText} title={closeText}><Icon name="close" /></button></div>
        <div className="eldBigPic"><img src={src} alt={label} /></div>
      </div>
    </div>
  );
}
