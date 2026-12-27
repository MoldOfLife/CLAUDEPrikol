import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from './i18n';
import { Icon } from './icons';
import { useEscape } from './keys';
import { useClosing } from './motion';
import { clockText, dayNames, DISPATCH, dispatchOn, hhmm, moldovaNow, nameOf, nextUp, onShift, shiftsOf, type Who } from './shifts';

const AXIS = [0, 6, 12, 18, 24];
const LINES = 6; // the most a day has (five shifts and the dispatch): the window never changes its height
const EDGE = 12;
interface Line { name: string; from: number; to: number; desk: boolean }

/**
 * A small window that grows out of the Shift button: who of the after-hours team works now, who is next, and the
 * shifts of any day on one 00:00 – 00:00 line. Picking a day slides the same bars to their new places. Moldova time.
 */
export function ShiftPop({ now, anchor, onClose }: { now: number; anchor: HTMLElement; onClose: () => void }) {
  const { t, lang, locale } = useI18n();
  const [closing, close] = useClosing(onClose, 220);
  useEscape(close);
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<CSSProperties>({});
  // under the button when there is room, always whole on the screen; it grows from the middle of the button
  useLayoutEffect(() => {
    const place = () => {
      const el = box.current;
      if (!el) return;
      const a = anchor.getBoundingClientRect(), x = a.left + a.width / 2, w = el.offsetWidth, h = el.offsetHeight;
      const left = Math.max(EDGE, Math.min(x - w / 2, window.innerWidth - w - EDGE));
      const top = Math.max(EDGE, Math.min(a.bottom + 8, window.innerHeight - h - EDGE));
      setAt({ left, top, transformOrigin: `${x - left}px ${a.top + a.height / 2 - top}px` });
    };
    place();
    box.current?.focus({ preventScroll: true });
    window.addEventListener('resize', place);
    return () => { window.removeEventListener('resize', place); anchor.focus({ preventScroll: true }); };
  }, [anchor]);

  const clock = moldovaNow(now);
  const [picked, setPicked] = useState<number | null>(null); // nothing picked: today, also after midnight
  const day = picked ?? clock.day;
  const today = day === clock.day;
  const days = useMemo(() => dayNames(locale), [locale]);

  const on = onShift(clock);
  const next = nextUp(clock);
  const names = (who: Who[]) => who.map((w) => nameOf(w, lang)).join(', ');
  const ends = [...new Set(on.map((s) => s.to))];
  const until = !on.length ? (dispatchOn(clock) ? t.shiftUntil('00:00') : '')
    : ends.length === 1 ? t.shiftUntil(hhmm(ends[0]))
      : ends.map((e) => `${names(on.filter((s) => s.to === e).map((s) => s.who))} ${t.shiftUntil(hhmm(e))}`).join(' · ');

  const desk = DISPATCH[day];
  const lines: Line[] = [
    ...shiftsOf(day).map((s) => ({ name: nameOf(s.who, lang), from: s.from, to: s.to, desk: false })),
    ...(desk ? [{ name: t.shiftDesk, from: desk[0], to: desk[1], desk: true }] : []),
  ];
  // a line the new day does not have fades out where it was
  const last = useRef<Line[]>([]);
  lines.forEach((l, i) => { last.current[i] = l; });

  return createPortal(
    <div className={`overlay shOver${closing ? ' closing' : ''}`} onClick={close}>
      <div className="shWin" ref={box} style={at} role="dialog" aria-modal="true" aria-labelledby="h-shift" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <div className="shHead">
          <h2 id="h-shift">{t.shift}</h2>
          <span className="muted small num">{days[clock.day]} {clockText(clock.min)} · {t.shiftZone}</span>
          <button className="iconBtn sm" onClick={close} aria-label={t.close} title={t.close}><Icon name="close" /></button>
        </div>

        <div className="shNow">
          <span className="muted small">{t.shiftNow}</span>
          <b>{on.length ? names(on.map((s) => s.who)) : dispatchOn(clock) ? t.shiftDesk : t.shiftNobody}</b>
          <span className="small num">{until}{next && <span className="muted">{until && ' · '}{t.shiftNext}: {names(next.who)}, {next.day !== clock.day ? `${days[next.day]} ` : ''}{hhmm(next.from)}</span>}</span>
        </div>

        <div className="shDays" role="group" aria-label={t.shiftDays} style={{ '--d': day } as CSSProperties}>
          <span className="shPill" aria-hidden="true" />
          {days.map((d, i) => (
            <button key={i} className={i === day ? 'on' : ''} aria-pressed={i === day} aria-current={i === clock.day ? 'date' : undefined}
              onClick={() => setPicked(i === clock.day ? null : i)}>{d}</button>
          ))}
        </div>

        <div className="shLine">
          <div className="shAxis num" aria-hidden="true">{AXIS.map((h) => <span key={h}>{hhmm(h).slice(0, 2)}</span>)}</div>
          <ul>
            {Array.from({ length: LINES }, (_, i) => {
              const gone = i >= lines.length;
              const l = lines[i] ?? last.current[i];
              if (!l) return null;
              const live = today && !gone && l.from * 60 <= clock.min && clock.min < l.to * 60;
              const past = today && clock.min >= l.to * 60;
              return (
                <li key={i} style={{ '--i': i } as CSSProperties} aria-hidden={gone || undefined}
                  className={`${gone ? 'gone' : ''}${live ? ' live' : ''}${past ? ' past' : ''}${l.desk ? ' desk' : ''}`}>
                  <div key={day}><b>{l.name}</b>{live && <i>{t.shiftHere}</i>}<span className="num">{hhmm(l.from)} – {hhmm(l.to)} · {l.to - l.from} {t.h}</span></div>
                  <div className="shTrack" aria-hidden="true">
                    <span style={{ left: `${(l.from / 24) * 100}%`, width: `${((l.to - l.from) / 24) * 100}%` }} />
                    {today && <em style={{ left: `${(clock.min / 1440) * 100}%` }} />}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>, document.body);
}
