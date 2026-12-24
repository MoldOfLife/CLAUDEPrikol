import { useEffect, useRef, type ReactNode } from 'react';
import { fmtDuration, useI18n } from './i18n';
import { Icon } from './icons';
import { PlaceInput } from './PlaceInput';
import { MAX_STOPS, routeLink } from './share';
import { TruckSide } from './truck';
import { TRUCK_MPH, type Place } from './geo';
import { fetchMiles, routePoints } from './routing';
import {
  currentMiles, addStop, clearRoute, flash, focusOn, patchStop, removeStop, reverseRoute, setStart, setStopPlace, trip, useTrip,
} from './trip';

const DWELL_OPTIONS = [0, 30, 60, 90, 120, 180, 240, 300, 360, 480];
const SRC_NAME = { here: 'HERE', valhalla: 'Valhalla', osrm: 'OSRM' } as const;

/** Route: where the truck is, pickups / deliveries, order, dwell, and what the router found. */
export function RoutePanel({ milesSlot, onField }: { milesSlot: ReactNode; onField?: (el: HTMLElement) => void }) {
  const { t } = useI18n();
  const start = useTrip((s) => s.start);
  const stops = useTrip((s) => s.stops);
  const routes = useTrip((s) => s.routes);
  const sel = useTrip((s) => s.sel);
  const state = useTrip((s) => s.routeState);
  const err = useTrip((s) => s.routeErr);
  const source = useTrip((s) => s.source);
  const failed = useTrip((s) => s.failed);
  const rm = useTrip(currentMiles);
  const quick = useTrip((s) => s.quick);
  const shape = useTrip((s) => s.shape);
  const refining = useTrip((s) => s.pending || s.entryCheck > 0);
  const fmt = (m: number) => fmtDuration(m, t);
  const route = routes[sel] ?? null;
  const placedN = stops.filter((s) => s.place).length;

  let pN = 0, dN = 0;
  const nP = stops.filter((s) => s.kind === 'pickup').length, nD = stops.filter((s) => s.kind === 'delivery').length;

  // while an address is being chosen: the miles to its one confirmed answer are asked ahead (one request, cancelled when it changes)
  const pre = useRef<{ key: string; ac: AbortController } | null>(null);
  const release = () => { const c = pre.current; pre.current = null; if (c) window.setTimeout(() => c.ac.abort(), 3000); };
  useEffect(() => () => release(), []);
  function preview(slot: string, cand: Place | null) {
    if (!cand) { release(); return; }
    const s = trip.get();
    const pts = [slot === 'start' ? cand : s.start, ...s.stops.map((x) => (x.id === slot ? cand : x.place))].filter((x): x is Place => !!x);
    if (pts.length < 2 || !pts.includes(cand)) return;
    const key = JSON.stringify(routePoints(pts));
    if (pre.current?.key === key) return;
    release();
    const ac = new AbortController();
    pre.current = { key, ac };
    fetchMiles(pts, s.truck, ac.signal).catch(() => { /* only a head start */ });
  }

  async function copyLink() {
    const s = trip.get();
    const url = routeLink({ start: s.start, stops: s.stops });
    try { await navigator.clipboard.writeText(url); flash(t.linkCopied); } catch { window.prompt(t.copyLink, url); }
  }

  return (
    <section className="sect" aria-labelledby="h-route">
      <div className="sectHead">
        <h2 id="h-route">{t.routeTitle}</h2>
        <button className="iconBtn" onClick={reverseRoute} title={t.reverse} aria-label={t.reverse} disabled={!start && !placedN}><Icon name="swap" /></button>
      </div>

      <div className="stopsEd">
        <div className="stopRow">
          <span className="kBadge start" aria-hidden="true"><Icon name="truck" /></span>
          <PlaceInput value={start} label={t.truckNow} placeholder={t.truckNow} onFocusField={onField} onPreview={(p) => preview('start', p)}
            onPick={(p) => { setStart(p); if (p) focusOn(p.lat, p.lon, p.exact ? 16 : 11); }} />
        </div>
        {stops.map((s, i) => {
          const last = i === stops.length - 1;
          const kindName = s.kind === 'pickup' ? t.pickup : s.kind === 'via' ? t.viaStop : t.delivery;
          const tag = s.kind === 'pickup' ? `${t.pickupShort}${nP > 1 ? ++pN : ''}` : s.kind === 'via' ? t.viaShort : `${t.deliveryShort}${nD > 1 ? ++dN : ''}`;
          return (
            <div className="stopRow" key={s.id}>
              <button className={`kBadge ${s.kind}`} title={`${kindName}. ${t.toggleKind}`} aria-label={`${kindName}. ${t.toggleKind}`}
                onClick={() => patchStop(s.id, { kind: s.kind === 'pickup' ? 'delivery' : s.kind === 'delivery' ? 'via' : 'pickup' })}>
                {tag}
              </button>
              <PlaceInput value={s.place} label={t.stopPh(kindName)} placeholder={t.stopPh(kindName)} onFocusField={onField} onPreview={(p) => preview(s.id, p)}
                onPick={(p) => { setStopPlace(s.id, p); if (p) focusOn(p.lat, p.lon, p.exact ? 16.5 : p.coords ? 15 : 11); }} />
              {!last && s.kind !== 'via' && (
                <select className="dwell" value={s.dwellMin} title={t.dwell} aria-label={t.dwell}
                  onChange={(e) => patchStop(s.id, { dwellMin: Number(e.target.value) })}>
                  {DWELL_OPTIONS.map((m) => <option key={m} value={m}>{m === 0 ? '0' : fmt(m)}</option>)}
                </select>
              )}
              {stops.length > 1 && (
                <button className="iconBtn sm" onClick={() => removeStop(s.id)} title={t.removeStop} aria-label={t.removeStop}><Icon name="close" /></button>
              )}
            </div>
          );
        })}
        <div className="rowActions">
          <button className="textBtn" onClick={() => addStop()} disabled={stops.length >= MAX_STOPS}><Icon name="plus" />{t.addStop}</button>
          {(start || placedN > 0) && <button className="textBtn quiet" onClick={clearRoute}><Icon name="close" />{t.clearRoute}</button>}
        </div>
      </div>

      <div aria-live="polite">
        {state === 'loading' && <div className="status"><TruckSide className="loading" /><span>{t.building}</span></div>}
        {state === 'fail' && (
          <div className="status bad" role="alert">
            <Icon name={err === 'offline' ? 'offline' : 'warn'} />
            <span>{err === 'offline' ? t.routeOffline : err === 'notfound' ? t.routeNotFound : t.routeFailed}</span>
            <button className="textBtn" onClick={() => trip.set((s) => ({ retry: s.retry + 1 }))}><Icon name="retry" />{t.retry}</button>
          </div>
        )}
        {state === 'idle' && !start && !placedN && <div className="hint">{t.firstRun}</div>}
      </div>

      {rm && state !== 'fail' && (
        <div className="routeSum">
          <div className="rsMain">
            <b className="num">{Math.round(rm.miles).toLocaleString('en-US')} mi</b>
            <span className="num">{fmt((rm.miles / TRUCK_MPH) * 60)}</span>
            {refining && <span className="refineNote" role="status"><span className="spin" aria-hidden="true" />{t.refining}</span>}
          </div>
          <div className="muted small">{t.pureDriving(TRUCK_MPH)}{route && !quick && route.via && t.via(route.via)}</div>
          {shape === 'loading' && quick && <div className="muted small">{t.shapeLoading}…</div>}
          {shape === 'fail' && quick && (
            <div className="srcNote" role="status">
              <Icon name="warn" /><span>{t.shapeFail}</span>
              <button className="textBtn" onClick={() => trip.set((s) => ({ retry: s.retry + 1 }))}><Icon name="retry" />{t.retry}</button>
            </div>
          )}
          {route && !quick && route.approach && (route.approach.exit || route.approach.side) && (
            <div className="small">
              {[route.approach.exit || route.approach.highway ? t.exitLine(route.approach.highway ?? '', route.approach.exit ?? '', route.approach.toward ?? '') : '',
                route.approach.side ? t.sideLine(route.approach.side, route.approach.road ?? '') : ''].filter(Boolean).join(' · ')}
            </div>
          )}
          {failed.length > 0 && source && (
            <div className="srcNote car" role="status"><Icon name="warn" /><span>{t.fallbackSrc(failed.map((f) => (f === 'server' ? 'API' : SRC_NAME[f])).join(', '), SRC_NAME[source])}</span></div>
          )}
          {source === 'osrm'
            ? <div className="srcNote car"><Icon name="warn" /><span>{t.carRoute}</span></div>
            : source && <div className="srcNote"><Icon name="truck" /><span>{t.truckRoute(SRC_NAME[source])}. {t.checkSigns}</span></div>}
          {!!(quick ?? route)?.warnings?.length && (
            <div className="srcNote car" role="status">
              <Icon name="warn" />
              <span><b>{t.routerWarnings}:</b> {(quick ?? route)!.warnings!.map((w) => w.title || w.code).join('; ')}</span>
            </div>
          )}
          {routes.length > 1 && !quick && (
            <div className="alts" role="radiogroup" aria-label="Routes">
              {routes.map((r, i) => (
                <button key={i} role="radio" aria-checked={i === sel} className={i === sel ? 'on' : ''} onClick={() => trip.set({ sel: i })}>
                  <b className="num">{fmt(r.truckMin)}</b><span>{Math.round(r.miles)} mi{r.via && ` · ${r.via.split(',')[0]}`}</span>
                </button>
              ))}
            </div>
          )}
          <div className="rowActions">
            <button className="textBtn" onClick={() => trip.set((s) => ({ fit: s.fit + 1 }))}><Icon name="fit" />{t.fitTitle}</button>
            <button className="textBtn" onClick={copyLink}><Icon name="link" />{t.copyLink}</button>
          </div>
        </div>
      )}
      {milesSlot}
    </section>
  );
}
