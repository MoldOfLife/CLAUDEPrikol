import { formatHHMM, formatInTz, type EtaResult, type Segment } from '@hos/engine';
import { apptTimes, type Appt, type Where } from './apptTime';
import type { ApptCheck } from './apptCheck';
import type { RouteStop } from './share';
import type { LoadInfo } from './trip';
import { isPretrip } from './team';

/**
 * What Gemini gets about the trip when the dispatcher asks about the load: plain English lines made from the
 * HOS ETA calculation. No coordinates: places are names, the truck is the nearest town.
 */
export interface TripStop { kind: 'pickup' | 'delivery' | 'via'; place: string; appointment: string; arrive: string; depart: string; check: string }
export interface TripFacts {
  now: string; truck: string; hours: string; eta: string; verdict: string; totals: string;
  load: { number: string; broker: string; rate: string; brokerMiles: string };
  stops: TripStop[]; plan: string[]; notes: string[];
}

/** "2 h 05 min" in English, whatever the app language is (the AI translates the answer itself). */
export function durEn(min: number): string {
  const m = Math.max(0, Math.round(min));
  const h = Math.floor(m / 60), r = m % 60;
  return h ? (r ? `${h} h ${String(r).padStart(2, '0')} min` : `${h} h`) : `${r} min`;
}

/** Coordinates never leave the device: "Kingman (35.18800, -114.05300)" -> "Kingman". */
export const noCoords = (s: string) => s.replace(/\(?\s*-?\d{1,3}\.\d{2,}\s*,\s*-?\d{1,3}\.\d{2,}\s*\)?/g, '').replace(/\s{2,}/g, ' ').replace(/\s+,/g, ',').trim().replace(/^,|,$/g, '').trim();

function apptEn(a: Appt, where: Where): string {
  const { fromMs, toMs, tz, guessed } = apptTimes(a, where);
  const f = (ms: number) => formatInTz(ms, tz, 'en-US');
  let s = a.text;
  if (fromMs !== null && toMs !== null && toMs !== fromMs) s = `window ${f(fromMs)} – ${f(toMs)}`;
  else if (fromMs !== null) s = f(fromMs);
  return `${s}${a.fcfs ? ' (FCFS)' : ''}${guessed && fromMs !== null ? ' (time zone guessed from the address)' : ''}`;
}

const placeOf = (s: RouteStop) => {
  const where = s.place ? noCoords([s.place.label, s.place.sub].filter(Boolean).join(', ')) : s.draft?.text ?? '';
  return [s.info?.name, where].filter(Boolean).join(' — ') + (s.info?.ref ? ` (ref ${s.info.ref})` : '');
};

const SEG: Record<Segment['type'], string> = {
  drive: 'Driving', stop: 'Stop (fuel / restroom / food, on duty)', work: 'Loading / unloading (on duty)', reset: '10-hour rest (reset)', restart: '34-hour restart',
};

/** One line per piece of the HOS plan, in the dispatcher's time zone; rests and stops say where they are. */
export function planLines(r: EtaResult, tz: string, near?: (mile: number) => string): string[] {
  return r.segments.map((s) => {
    const at = formatInTz(s.startMs, tz, 'en-US');
    if (s.type === 'drive') {
      const rush = s.traffic ? `, rush hour in ${s.traffic}` : '';
      return `${at}: ${SEG.drive} ${formatHHMM(s.minutes)}, ${Math.round(s.miles)} mi (mile ${Math.round(s.milesFromStart)} → ${Math.round(s.milesFromStart + s.miles)})${rush}`;
    }
    const place = near?.(s.milesFromStart);
    return `${at}: ${isPretrip(s) ? 'Pre-trip inspection (on duty)' : SEG[s.type]} ${formatHHMM(s.minutes)} at mile ${Math.round(s.milesFromStart)}${place ? ` (${place})` : ''}, ${Math.round(s.milesToGo)} mi to go`;
  });
}

export interface TripInput {
  r: EtaResult; checks: ApptCheck[]; placed: RouteStop[]; tz: string; nowMs: number;
  truck: string; hours: string; verdict: string; load: LoadInfo | null; notes: string[];
  near?: (mile: number) => string;
}

export function tripFacts(p: TripInput): TripFacts {
  const { r, tz } = p;
  const t = (ms: number) => formatInTz(ms, tz, 'en-US');
  // arrivals pair with stops as in the appointment check: the stops on the way, then the last one
  const last = p.placed[p.placed.length - 1];
  const mid = p.placed.slice(0, -1).filter((s) => s.kind !== 'via');
  const onTheWay = r.arrivals.filter((a) => !a.final);
  const fin = r.arrivals.find((a) => a.final);
  const arrival = (s: RouteStop) => (s === last ? fin : onTheWay.length === mid.length ? onTheWay[mid.indexOf(s)] : undefined);
  const stops = p.placed.map((s): TripStop => {
    const a = arrival(s);
    const c = p.checks.find((x) => x.stop.id === s.id);
    const check = !c ? '' : c.lateMin > 0 ? `LATE by ${durEn(c.lateMin)}`
      : c.earlyMin > 0 ? `arrives ${durEn(c.earlyMin)} before the window opens (the calculation does not wait for it)` : `on time, ${durEn(c.spareMin)} to spare`;
    return {
      kind: s.kind, place: placeOf(s),
      // the stop's time zone is found the same way as on screen (address text + point)
      appointment: s.info?.appt ? apptEn(s.info.appt, { text: s.place ? `${s.place.label}, ${s.place.sub}` : s.draft?.text ?? '', lat: s.place?.lat ?? null, lon: s.place?.lon ?? null }) : '',
      arrive: a ? t(a.arriveMs) : '', depart: a?.departMs ? t(a.departMs) : '', check,
    };
  });
  const miles = Math.round(r.segments.reduce((x, s) => x + s.miles, 0));
  const totals = [
    `${miles.toLocaleString('en-US')} mi, ${durEn(r.totalMin)} from now to arrival`,
    `driving ${durEn(r.drivingMin)}`, r.stopMin ? `stops ${durEn(r.stopMin)}` : '', r.workMin ? `loading/unloading ${durEn(r.workMin)}` : '',
    r.restMin ? `rests ${durEn(r.restMin)}` : '', `average speed ${r.speedMph} mph`, r.trafficMin >= 1 ? `rush-hour traffic adds ${durEn(r.trafficMin)}` : '',
  ].filter(Boolean).join('; ');
  const ld = p.load ?? {};
  return {
    now: t(p.nowMs), truck: noCoords(p.truck), hours: p.hours, eta: t(r.etaMs), verdict: p.verdict, totals,
    load: { number: ld.number ?? '', broker: ld.broker ?? '', rate: ld.rate ?? '', brokerMiles: ld.brokerMiles ? String(ld.brokerMiles) : '' },
    stops, plan: planLines(r, tz, p.near).slice(0, 80), notes: p.notes.slice(0, 8),
  };
}
