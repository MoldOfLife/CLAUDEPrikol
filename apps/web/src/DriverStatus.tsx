import { useEffect, useRef, useState } from 'react';
import { formatTimeInTz, formatDayInTz } from '@hos/engine';
import { fmtDuration, useI18n } from './i18n';
import { Icon } from './icons';
import { clampRest, fmtRest, parseRest, REST_MAX, REST_STEP, snapRest, type RestKind } from './restValue';
import { reducedMotion } from './truck';

export type DriverStatus = 'sleeper' | 'off' | 'drive';
const ORDER: DriverStatus[] = ['sleeper', 'off', 'drive'];

const ICONS: Record<DriverStatus, JSX.Element> = { sleeper: <Icon name="bed" />, off: <Icon name="coffee" />, drive: <Icon name="wheel" /> };

/** Three statuses in one track; a pill slides (with a little spring) under the chosen one. */
export function StatusPicker({ value, onChange }: { value: DriverStatus; onChange: (s: DriverStatus) => void }) {
  const { t } = useI18n();
  const label: Record<DriverStatus, string> = { sleeper: t.stSleeper, off: t.stOff, drive: t.stDrive };
  const i = ORDER.indexOf(value);
  return (
    <div className="statusPick" role="radiogroup" aria-label={t.statusTitle} style={{ ['--i' as string]: i }}>
      <span className={`statusPill ${value}`} aria-hidden />
      {ORDER.map((s) => (
        <button key={s} role="radio" aria-checked={s === value} className={`${s} ${s === value ? 'on' : ''}`} onClick={() => onChange(s)}>
          <span className="stIcon">{ICONS[s]}</span>
          <span>{label[s]}</span>
        </button>
      ))}
    </div>
  );
}

const fmtH = fmtRest;
/** While the slider is dragged the result is recalculated at most this often (ms); on release, at once. */
const COMMIT_MS = 80;

/**
 * How long the driver has already been resting: the number, a slider with marks, a field for typing, +/- and quick picks.
 * The thumb follows the finger freely; slider, field and number always show the same value.
 */
export function RestPicker({ kind, minutes, onChange, cycleOut, tz, now }: {
  kind: RestKind; minutes: number; onChange: (m: number) => void; cycleOut: boolean; tz: string; now: number;
}) {
  const { t, locale } = useI18n();
  const max = REST_MAX[kind];
  const quick = kind === 'sleeper' ? [0, 120, 240, 420, 480, 600] : [0, 120, 300, 600, 1440, 2040];

  // where the thumb is while it is held (any minute); null: it stands on the value
  const [thumb, setThumb] = useState<number | null>(null);
  const v = thumb !== null ? snapRest(kind, thumb) : clampRest(kind, minutes);
  const k = (thumb ?? v) / max;

  // what is being typed; null: the field shows the value. A wrong value is marked and never reaches the calculation.
  const [typed, setTyped] = useState<string | null>(null);
  const wrong = typed !== null && typed.trim() !== '' && parseRest(kind, typed) === null;

  const cb = useRef(onChange);
  cb.current = onChange;
  const wait = useRef<{ id: number; m: number } | null>(null);
  const flush = () => { const w = wait.current; if (w) { window.clearTimeout(w.id); wait.current = null; cb.current(w.m); } };
  useEffect(() => () => { if (wait.current) window.clearTimeout(wait.current.id); }, []);
  // another status: its own limits, nothing half-typed or half-dragged is carried over
  useEffect(() => { setTyped(null); setThumb(null); if (wait.current) { window.clearTimeout(wait.current.id); wait.current = null; } }, [kind]);

  const pick = (m: number) => { flush(); setThumb(null); setTyped(null); cb.current(clampRest(kind, m)); };
  function drag(raw: number) {
    const m = snapRest(kind, raw);
    setThumb(raw); setTyped(null);
    if (wait.current) wait.current.m = m;
    else if (m !== minutes) wait.current = { m, id: window.setTimeout(flush, COMMIT_MS) };
  }
  const drop = () => { flush(); setThumb(null); };
  function onKey(e: React.KeyboardEvent) {
    const step = { ArrowLeft: -REST_STEP, ArrowDown: -REST_STEP, ArrowRight: REST_STEP, ArrowUp: REST_STEP, PageDown: -60, PageUp: 60 }[e.key];
    if (step) { e.preventDefault(); pick(v + step); }
    else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); pick(e.key === 'Home' ? 0 : max); }
  }
  function type(text: string) {
    setTyped(text);
    const m = parseRest(kind, text);
    if (m !== null) cb.current(m);
  }

  // the number rolls after a tap on a button; under a finger or while typing it changes at once
  const direct = thumb !== null || typed !== null;
  const [shown, setShown] = useState(v);
  const shownNow = useRef(v);
  const raf = useRef(0);
  useEffect(() => {
    cancelAnimationFrame(raf.current);
    const put = (x: number) => { shownNow.current = x; setShown(x); };
    if (direct || reducedMotion()) { put(v); return; }
    const from = shownNow.current, t0 = performance.now();
    if (from === v) return;
    const step = () => {
      const p = Math.min(1, (performance.now() - t0) / 280);
      put(p < 1 ? from + (v - from) * (1 - (1 - p) ** 3) : v);
      if (p < 1) raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf.current);
  }, [v, direct]);

  const goal = cycleOut ? 34 * 60 : 600;
  const left = Math.max(0, goal - v);
  const doneAt = now + left * 60_000;
  const status = left > 0
    ? (cycleOut ? t.restartLeft : t.restLeft)(fmtDuration(left, t), `${formatTimeInTz(doneAt, tz, locale)} ${formatDayInTz(doneAt, tz, locale)}`)
    : v >= 34 * 60 ? t.restartReady : t.restReady;

  return (
    <div className={`restPick ${kind}`}>
      <div className="rpHead">
        <span className="lbl">{kind === 'sleeper' ? t.inSleeper : t.inOff}</span>
        <div className="rpVal">
          <button className="rpBtn" onClick={() => pick(v - 30)} aria-label={`−30 ${t.min.trim()}`}>−</button>
          <b>{fmtH(direct ? v : shown)}<small>{t.h}</small></b>
          <button className="rpBtn" onClick={() => pick(v + 30)} aria-label={`+30 ${t.min.trim()}`}>+</button>
        </div>
      </div>
      <div className="rpRow">
        <div className="rpTrack" style={{ ['--k' as string]: k }}>
          <div className="rpFill" />
          {kind === 'off' && <i className="rpMark" style={{ ['--k' as string]: 600 / max }}><span>10{t.h}</span></i>}
          <input type="range" min={0} max={max} step="any" value={thumb ?? v} onChange={(e) => drag(Number(e.target.value))} onKeyDown={onKey}
            onPointerUp={drop} onPointerCancel={drop} onLostPointerCapture={drop} onTouchEnd={drop} onBlur={drop}
            aria-valuetext={`${fmtH(v)} ${t.h}`} aria-label={kind === 'sleeper' ? t.inSleeper : t.inOff} />
        </div>
        <input className="rpField num" type="text" inputMode="text" autoComplete="off" maxLength={5} value={typed ?? fmtH(v)} placeholder="0:00"
          aria-label={`${kind === 'sleeper' ? t.inSleeper : t.inOff}: ${t.restType}`} aria-invalid={wrong} aria-describedby={wrong ? 'e-rest' : undefined}
          onFocus={(e) => e.target.select()} onChange={(e) => type(e.target.value)} onBlur={() => setTyped(null)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }} />
      </div>
      {wrong && <span className="fieldErr" id="e-rest" role="alert"><Icon name="warn" />{t.errRest(fmtH(max))}</span>}
      <div className="rpQuick">
        {quick.map((q) => <button key={q} className={q === v ? 'on' : ''} onClick={() => pick(q)}>{fmtH(q)}</button>)}
      </div>
      <div key={left > 0 ? 'wait' : 'ready'} className={`rpStatus ${left > 0 ? 'wait' : 'ready'}`}>{status}</div>
    </div>
  );
}
