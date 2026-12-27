import { useMemo, useState } from 'react';
import { useI18n } from './i18n';
import { Icon } from './icons';
import { clockText, dayNames, DISPATCH, dispatchOn, hhmm, moldovaNow, nameOf, nextUp, onShift, shiftsOf } from './shifts';

const AXIS = [0, 6, 12, 18, 24];

/** Who of the after-hours team works now, who is next, and the shifts of any day on one 00:00 – 00:00 line. Moldova time. */
export function ShiftView({ now, onBack }: { now: number; onBack: () => void }) {
  const { t, lang, locale } = useI18n();
  const clock = moldovaNow(now);
  const [picked, setPicked] = useState<number | null>(null); // nothing picked: today, also after midnight
  const day = picked ?? clock.day;
  const today = day === clock.day;
  const days = useMemo(() => dayNames(locale), [locale]);
  const on = onShift(clock);
  const next = nextUp(clock);
  const names = (who: Parameters<typeof nameOf>[0][]) => who.map((w) => nameOf(w, lang)).join(', ');
  const sameEnd = on.every((s) => s.to === on[0].to);
  const until = on.length === 0 ? (dispatchOn(clock) ? t.shiftUntil('00:00') : '')
    : sameEnd ? t.shiftUntil(hhmm(on[0].to)) : on.map((s) => `${nameOf(s.who, lang)} ${t.shiftUntil(hhmm(s.to))}`).join(' · ');
  const desk = DISPATCH[day];
  const rows = [
    ...shiftsOf(day).map((s) => ({ key: s.who as string, name: nameOf(s.who, lang), from: s.from, to: s.to, desk: false })),
    ...(desk ? [{ key: 'desk', name: t.shiftDesk, from: desk[0], to: desk[1], desk: true }] : []),
  ];

  return (
    <section className="sect" aria-labelledby="h-shift">
      <div className="sectHead">
        <button className="iconBtn" onClick={onBack} aria-label={t.back} title={t.back}><Icon name="back" /></button>
        <h2 id="h-shift">{t.shift}</h2>
        <span className="muted small num">{days[clock.day]} {clockText(clock.min)} · {t.shiftZone}</span>
      </div>

      <div className="shNow">
        <span className="muted small">{t.shiftNow}</span>
        <b>{on.length ? names(on.map((s) => s.who)) : dispatchOn(clock) ? t.shiftDesk : t.shiftNobody}</b>
        {until && <span className="small num">{until}</span>}
        {next && <span className="muted small num">{t.shiftNext}: {names(next.who)}, {next.day !== clock.day ? `${days[next.day]} ` : ''}{hhmm(next.from)}</span>}
      </div>

      <div className="shDays" role="group" aria-label={t.shiftDays}>
        {days.map((d, i) => (
          <button key={i} className={i === day ? 'on' : ''} aria-pressed={i === day} aria-current={i === clock.day ? 'date' : undefined}
            onClick={() => setPicked(i === clock.day ? null : i)}>{d}</button>
        ))}
      </div>

      <div className="shLine" key={day}>
        <div className="shAxis num" aria-hidden="true">{AXIS.map((h) => <span key={h}>{hhmm(h).slice(0, 2)}</span>)}</div>
        <ul>
          {rows.map((r) => {
            const live = today && r.from * 60 <= clock.min && clock.min < r.to * 60;
            const past = today && clock.min >= r.to * 60;
            return (
              <li key={r.key} className={`${live ? 'live' : ''}${past ? ' past' : ''}${r.desk ? ' desk' : ''}`}>
                <div><b>{r.name}</b>{live && <i>{t.shiftHere}</i>}<span className="num">{hhmm(r.from)} – {hhmm(r.to)} · {r.to - r.from} {t.h}</span></div>
                <div className="shTrack" aria-hidden="true"><span style={{ left: `${(r.from / 24) * 100}%`, width: `${((r.to - r.from) / 24) * 100}%` }} />
                  {today && <em style={{ left: `${(clock.min / 1440) * 100}%` }} />}</div>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
