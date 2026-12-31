import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { keyAction, keyHint, KEY_LIST, useEscape, type KeyAction } from './keys';
import {
  computeEta, formatHHMM, formatInTz, formatTimeInTz, parseHHMM,
  NORMAL_STOPS, SPEED_PROFILES, TIMEZONES, type EtaResult, type Mode, type WorkStop,
} from '@hos/engine';
import { addressesOf, loadSaved, newId, orderHint, persistSaved, sameOrder, tripOrder, type SavedEta } from './saved';
import { clearCaches } from './routeCache';
// The map (and its 1 MB library) loads after the panel is already on screen.
// the import (document readers, rules) loads only when it is first opened
const Importer = lazy(() => import('./Importer').then((m) => ({ default: m.Importer })));
const MapView = lazy(() => import('./MapView').then((m) => ({ default: m.MapView })));
import { BrokerSheet } from './Broker';
import { RestPicker, StatusPicker, type DriverStatus } from './DriverStatus';
import { CrewPicker } from './CrewPicker';
import { computeTeamEta, numField, TEAM_DEFAULTS, type Crew } from './team';
import { EldPaste, type EldGap, type EldHours, type EldInput, type EldKept } from './EldPaste';
import { clampRest } from './restValue';
import { cumulative, pointAtMiles, TRUCK_MPH } from './geo';
import { loadTowns, nearestTown, truckLocation } from './nearCity';
import { durEn, tripFacts } from './tripFacts';
import { DICTS, fmtDuration, I18nCtx, initialLang, LANGS, LOCALE, useI18n, type I18n, type Lang } from './i18n';
import { Icon } from './icons';
import { isTouch, RouteMore, routeLine, RouteStep } from './RoutePanel';
import { checkAppointments } from './apptCheck';
import { useClosing, usePresence } from './motion';
import { loadDoc, type LoadDoc } from './loadDoc';
const LoadAsk = lazy(() => import('./LoadAsk').then((m) => ({ default: m.LoadAsk })));
import { StopsList } from './StopsList';
import { ResultView, splitZone, verdictOf } from './ResultView';
import { ShiftPop } from './ShiftPop';
import { cityState, short } from './PlaceInput';
import { trafficZones } from './traffic';
import { DEFAULT_TRUCK, type TruckSpec } from './routing';
import { reducedMotion, TruckSide } from './truck';
import { clearRoute, currentMiles, trip, useTrip } from './trip';
import type { ImportInput } from './Importer';
import type { LoadInfo } from './trip';
import type { RouteStop } from './share';
import { isField, pasteAction, pictureFor } from './import/paste';
import { go, onPage } from './page';
import { useTripEffects } from './tripEffects';
import { signOut, takeAuthResult, useAccount } from './account';

// every / stopLen: the short stops of one driver; pretrip / tEvery / tLen: the same for a team
type FieldKey = 'miles' | 'drive' | 'shift' | 'cycle' | 'speed' | 'every' | 'stopLen' | 'pretrip' | 'tEvery' | 'tLen';
const TEAM_VALS = { pretrip: String(TEAM_DEFAULTS.pretripMin), tEvery: String(TEAM_DEFAULTS.everyDriveMin / 60), tLen: String(TEAM_DEFAULTS.stopMin) };
type View = 'trip' | 'saved' | 'settings';
type Snap = 'peek' | 'half' | 'full';

const ls = {
  get: (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
};

interface Calc { r: EtaResult; resting: boolean; team: boolean; snap: { miles: number; drive: string; shift: string; cycle: string; mode: Mode } }

export function App() {
  const [lang, setLang] = useState<Lang>(initialLang);
  const i18n = useMemo<I18n>(() => ({ lang, t: DICTS[lang], locale: LOCALE[lang] }), [lang]);
  useEffect(() => { document.documentElement.lang = lang; ls.set('lang', lang); }, [lang]);
  return (
    <I18nCtx.Provider value={i18n}>
      <Shell lang={lang} setLang={setLang} />
    </I18nCtx.Provider>
  );
}

const isWide = () => typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches;

function Shell({ lang, setLang }: { lang: Lang; setLang: (l: Lang) => void }) {
  const { t, locale } = useI18n();
  useTripEffects();
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(i); }, []);
  const [tzId, setTzId] = useState(ls.get('tz', 'pt'));
  const tz = TIMEZONES.find((z) => z.id === tzId) ?? TIMEZONES[0];
  useEffect(() => { trip.set({ tz: tz.iana }); }, [tz.iana]);

  const [view, setView0] = useState<View>('trip');
  const [shiftBtn, setShiftBtn] = useState<HTMLElement | null>(null); // the button its window grows from; null = closed
  // Saved and Settings open from the top; the trip comes back where it was left
  const bodyRef = useRef<HTMLDivElement>(null);
  const tripScroll = useRef(0);
  const setView = (v: View) => { if (view === 'trip' && v !== 'trip') tripScroll.current = bodyRef.current?.scrollTop ?? 0; setView0(v); };
  useLayoutEffect(() => { if (bodyRef.current) bodyRef.current.scrollTop = view === 'trip' ? tripScroll.current : 0; }, [view]);
  const [wide, setWide] = useState(isWide);
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const f = () => setWide(mq.matches);
    mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, []);
  const [open, setOpenRaw] = useState(() => ls.get('panel.open', '1') === '1');
  const setOpen = (v: boolean) => { setOpenRaw(v); ls.set('panel.open', v ? '1' : '0'); };
  const [snap, setSnap] = useState<Snap>('half');
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  useEffect(() => {
    const on = () => setOnline(true), off = () => setOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);

  // ---- inputs ----
  const [vals, setVals] = useState<Record<FieldKey, string>>({
    miles: '', drive: '', shift: '', cycle: '', speed: '',
    every: String(NORMAL_STOPS.everyDriveMin / 60), stopLen: String(NORMAL_STOPS.durationMin), ...TEAM_VALS,
  });
  const set = (k: FieldKey, v: string) => setVals((p) => ({ ...p, [k]: v }));
  const [mode, setMode] = useState<Mode>('normal');
  const [rush, setRushRaw] = useState(() => ls.get('rush', '1') === '1');
  const setRush = (v: boolean) => { setRushRaw(v); ls.set('rush', v ? '1' : '0'); };
  const [status, setStatusRaw] = useState<DriverStatus>(() => {
    const s = ls.get('status', 'drive');
    return s === 'sleeper' || s === 'off' ? s : 'drive';
  });
  const setStatus = (s: DriverStatus) => { setStatusRaw(s); ls.set('status', s); };
  // one driver, or two who take turns (see team.ts): then no hours are needed
  const [crew, setCrewRaw] = useState<Crew>(() => (ls.get('crew', 'solo') === 'team' ? 'team' : 'solo'));
  const setCrew = (c: Crew) => { setCrewRaw(c); ls.set('crew', c); };
  const team = crew === 'team';
  const teamNow = useRef(team); // for the paste listener, which is made once
  teamNow.current = team;
  const [orderN, setOrderN] = useState(0); // grows with every order that ends
  const [restRaw, setRestMin] = useState(0);
  // what the slider shows is what is calculated: 20 h off duty is at most 10 h in the sleeper
  const restMin = status === 'drive' ? restRaw : clampRest(status, restRaw);

  // ---- hours from an ELD screenshot (see EldPaste) ----
  const [eldIn, setEldIn] = useState<EldInput | null>(null);
  const [eldBusy, setEldBusy] = useState(false);
  const [shiftOn, setShiftOn] = useState(false); // the Shift field is on screen while a screenshot gave it
  // what the last screenshot did not show: an empty field then means "not known", never "0:00" or "70:00"
  const [eldGap, setEldGap] = useState<EldGap>({});
  const eldKept = useRef<EldKept | null>(null);
  const eldUndo = useRef<(() => void) | null>(null);
  const calcAfterEld = useRef(false);
  const pickCrew = (c: Crew) => {
    // a team needs no hours: a screenshot that is still being read is let go, or Calculate would wait for it
    if (c === 'team' && eldBusy) { setEldIn(null); eldKept.current = null; setEldBusy(false); calcAfterEld.current = false; }
    setCrew(c);
  };
  const openEld = (x: { file?: File; text?: string }) => {
    if (teamNow.current) { setCrew('solo'); say(t.teamFromEld); } // the hours of one driver were asked for
    setEldBusy(true); setEldIn((p) => ({ n: (p?.n ?? 0) + 1, ...x }));
    // the picture can be pasted from anywhere on the page: its step comes into view, with the fields it fills in
    window.setTimeout(() => {
      const body = bodyRef.current, el = body?.querySelector('.eld');
      if (body && el) body.scrollTo({ top: body.scrollTop + el.getBoundingClientRect().top - body.getBoundingClientRect().top - 52, behavior: reducedMotion() ? 'auto' : 'smooth' });
    }, 60);
  };
  function fillHours(h: EldHours) {
    const prev = { drive: vals.drive, shift: vals.shift, cycle: vals.cycle }, prevStatus = status, prevRest = restRaw, prevGap = eldGap, prevShift = shiftOn;
    eldUndo.current = () => { setVals((p) => ({ ...p, ...prev })); setStatus(prevStatus); setRestMin(prevRest); setEldGap(prevGap); setShiftOn(prevShift); };
    const text = (m: number | null) => (m === null ? '' : formatHHMM(m));
    // the picture is about one driver: what it does not show must not stay from the one before
    setVals((p) => ({ ...p, drive: text(h.drive), shift: text(h.shift), cycle: text(h.cycle) }));
    setEldGap({ drive: h.drive === null, cycle: h.cycle === null, status: !h.status, rest: h.rest === null });
    setShiftOn(h.shift !== null);
    if (h.status) { setStatus(h.status); if (h.status !== 'drive') setRestMin(h.rest ?? 0); }
  }
  const pickRest = (m: number) => { setRestMin(m); setEldGap((g) => (g.rest ? { ...g, rest: false } : g)); };
  /** Calculate was pressed while the hours were still being read: it goes on by itself, unless something needs a look first. */
  function eldSettled(ok: boolean) {
    setEldBusy(false);
    if (calcAfterEld.current && ok) window.setTimeout(() => keyRef.current('calculate'), 0);
    calcAfterEld.current = false;
  }

  // ---- route (miles, work stops, rush-hour zones come from it) ----
  const route = useTrip((s) => s.routes[s.sel] ?? null);
  // miles of the newest route: its length comes before its shape
  const rm = useTrip(currentMiles);
  const routeState = useTrip((s) => s.routeState);
  const stops = useTrip((s) => s.stops);
  const start = useTrip((s) => s.start);
  const placed = stops.filter((s) => s.place);
  const work = useMemo<WorkStop[]>(() => {
    if (!rm) return [];
    let acc = 0;
    return placed.slice(0, -1).flatMap((s, i) => {
      acc += rm.legMiles[i] ?? 0;
      return s.kind === 'via' ? [] : [{ atMile: acc, minutes: s.dwellMin, kind: s.kind, label: `${s.kind === 'pickup' ? t.pickup : t.delivery}: ${short(s.place!)}` }];
    });
  }, [rm, stops, t]); // eslint-disable-line react-hooks/exhaustive-deps
  const zones = useMemo(() => (route ? trafficZones(route, cumulative(route.coords)) : []), [route]);
  const manual = vals.miles.trim() !== '';
  const [manualOpen, setManualOpen] = useState(false);

  // ---- validation: each field says what is wrong ----
  const parsed = useMemo(() => {
    const miles = manual ? Number(vals.miles.replace(',', '.')) : rm ? rm.miles : NaN; // route miles stay unrounded
    const drive = vals.drive.trim() === '' ? 0 : parseHHMM(vals.drive);
    const shift = vals.shift.trim() === '' ? undefined : parseHHMM(vals.shift);
    const cycle = vals.cycle.trim() === '' ? 70 * 60 : parseHHMM(vals.cycle);
    const speed = vals.speed.trim() === '' ? undefined : Number(vals.speed.replace(',', '.'));
    const every = numField(vals.every, NORMAL_STOPS.everyDriveMin / 60, 0.5, 24), stopLen = numField(vals.stopLen, NORMAL_STOPS.durationMin, 0, 600);
    const pretrip = numField(vals.pretrip, TEAM_DEFAULTS.pretripMin, 0, 240);
    const tEvery = numField(vals.tEvery, TEAM_DEFAULTS.everyDriveMin / 60, 0.5, 24), tLen = numField(vals.tLen, TEAM_DEFAULTS.stopMin, 0, 600);
    const errs: Partial<Record<FieldKey, string>> = {};
    // while the route is still being built the miles are not missing, they are on their way
    if (!(miles >= 0 && miles <= 6000) && (manual || routeState !== 'loading')) errs.miles = t.errMiles;
    if (!team && status === 'drive' && (drive === null || drive > 11 * 60 || (eldGap.drive && vals.drive.trim() === ''))) errs.drive = t.errDrive;
    if (!team && status === 'drive' && (shift === null || (shift ?? 0) > 14 * 60)) errs.shift = t.errShift;
    if (!team && (cycle === null || cycle > 70 * 60 || (eldGap.cycle && vals.cycle.trim() === ''))) errs.cycle = t.errCycle;
    // only the stops that are on screen and counted can be wrong
    if (!team && mode === 'normal' && every === null) errs.every = t.errEvery;
    if (!team && mode === 'normal' && stopLen === null) errs.stopLen = t.errStopLen;
    if (team && pretrip === null) errs.pretrip = t.errPretrip;
    if (team && tEvery === null) errs.tEvery = t.errEvery;
    if (team && tLen === null) errs.tLen = t.errStopLen;
    if (speed !== undefined && !(speed >= 20 && speed <= 80)) errs.speed = t.errSpeed;
    return { miles, drive, shift, cycle, speed, every, stopLen, pretrip, tEvery, tLen, errs };
  }, [vals, rm, manual, status, team, mode, t, routeState, eldGap]);

  const [calcOn, setCalcOn] = useState(false);
  // steps 1 and 2 shrink to one line after a calculation; a tap opens them again
  const [folded, setFolded] = useState<{ route: boolean; hours: boolean }>({ route: false, hours: false });
  // rate confirmation import: a paste / drop / button opens it; nothing changes before "Fill in the route"
  const [importIn, setImportIn] = useState<ImportInput | null>(null);
  const openImport = (files?: File[], text?: string) => setImportIn((p) => ({ n: (p?.n ?? 0) + 1, files, text }));
  const [dragging, setDragging] = useState(false);
  // is the hours step what is being filled in right now? then a pasted picture is the ELD (updated below on every render)
  const hoursOpen = useRef(false);
  const openPicture = useRef<(files: File[], onEldLine: boolean) => void>(() => {});
  openPicture.current = (files, onEldLine) => { if (pictureFor(files, onEldLine, hoursOpen.current) === 'eld') openEld({ file: files[0] }); else openImport(files); };
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (!onPage('calc')) return; // hidden behind the lists: the paste is theirs
      // another window is open (save, broker, settings): its fields get the paste as usual
      if (document.querySelector('.overlay:not(.imp)')) return;
      const onEldLine = (e.target as HTMLElement | null)?.id === 'eld-line';
      const a = pasteAction(e.clipboardData, isField(e.target));
      const copied = onEldLine && a.kind === 'none' ? e.clipboardData?.getData('text/plain').trim() : '';
      if (copied) { e.preventDefault(); openEld({ text: copied }); return; }
      if (a.kind === 'none') return;
      e.preventDefault();
      if (a.kind === 'files') openPicture.current(a.files, onEldLine); else openImport(undefined, a.text);
    };
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
    let depth = 0;
    const onEnter = (e: DragEvent) => { if (hasFiles(e) && onPage('calc')) { depth++; setDragging(true); } };
    const onLeave = (e: DragEvent) => { if (hasFiles(e) && --depth <= 0) { depth = 0; setDragging(false); } };
    const onOver = (e: DragEvent) => { if (hasFiles(e)) e.preventDefault(); };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); depth = 0; setDragging(false);
      const files = Array.from(e.dataTransfer!.files);
      if (files.length && onPage('calc')) openPicture.current(files, !!(e.target as HTMLElement | null)?.closest?.('.eld'));
    };
    window.addEventListener('paste', onPaste);
    window.addEventListener('dragenter', onEnter); window.addEventListener('dragleave', onLeave);
    window.addEventListener('dragover', onOver); window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('paste', onPaste);
      window.removeEventListener('dragenter', onEnter); window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('dragover', onOver); window.removeEventListener('drop', onDrop);
    };
  }, []);
  const [calc, setCalc] = useState<Calc | null>(null);
  const [showErrs, setShowErrs] = useState(false);
  const errs = showErrs || calcOn ? parsed.errs : {};
  const hasErrs = Object.keys(parsed.errs).length > 0;

  function compute(): Calc | null {
    if (hasErrs) return null;
    const ts = Date.now();
    const fromRoute = !manual && !!rm;
    if (team) {
      const r = computeTeamEta({
        startMs: ts, milesRemaining: parsed.miles, speedMph: parsed.speed ?? SPEED_PROFILES[mode],
        pretripMin: parsed.pretrip!, everyDriveMin: parsed.tEvery! * 60, stopMin: parsed.tLen!,
        work: fromRoute ? work : [], traffic: rush && fromRoute ? zones : [],
      });
      return { r, resting: false, team, snap: { miles: parsed.miles, drive: '', shift: '', cycle: '', mode } };
    }
    const r = computeEta({
      startMs: ts, milesRemaining: parsed.miles, mode, speedMph: parsed.speed,
      // Driving: Shift from the ELD screenshot; without it, it is taken as at least 3h longer than Drive (max 14h).
      // Sleeper / Off Duty: the engine finishes the reset under way, then starts fresh.
      clocks: status === 'drive'
        ? { driveMin: parsed.drive!, shiftMin: parsed.shift ?? Math.min(14 * 60, parsed.drive! + 180), cycleMin: parsed.cycle! }
        : { driveMin: 0, shiftMin: 0, cycleMin: parsed.cycle! },
      restingMin: status === 'drive' ? undefined : restMin,
      stops: mode === 'normal' ? { everyDriveMin: parsed.every! * 60, durationMin: parsed.stopLen! } : undefined,
      work: fromRoute ? work : [],
      traffic: rush && fromRoute ? zones : [],
    });
    return {
      r, resting: status !== 'drive', team,
      snap: {
        miles: parsed.miles,
        drive: status === 'drive' ? vals.drive.trim() || '0:00' : `${status === 'sleeper' ? 'SB' : 'OFF'} ${Math.floor(restMin / 60)}:${String(restMin % 60).padStart(2, '0')}`,
        shift: status === 'drive' ? vals.shift.trim() : '',
        cycle: vals.cycle.trim() || '70:00', mode,
      },
    };
  }

  function calculate() {
    if (eldBusy) { calcAfterEld.current = true; say(t.eldBusy); return; }
    // several drivers on the screenshot and none chosen: the fields still hold the hours from before
    if (!team && eldKept.current?.st.s === 'who') { say(t.eldWho); setFolded((f) => ({ ...f, hours: false })); return; }
    setNow(Date.now());
    setShowErrs(true);
    if (hasErrs) {
      const first = (['miles', 'drive', 'shift', 'cycle', 'pretrip', 'tEvery', 'tLen', 'speed', 'every', 'stopLen'] as FieldKey[]).find((k) => parsed.errs[k]);
      if (first === 'miles' || first === 'speed' || first === 'every' || first === 'stopLen') { setManualOpen(true); (document.querySelector('details.params') as HTMLDetailsElement | null)?.setAttribute('open', ''); }
      else setFolded((f) => ({ ...f, hours: false }));
      window.setTimeout(() => document.getElementById(`f-${first}`)?.focus(), 30);
      return;
    }
    setCalcOn(true);
    setCalc(compute());
    setFolded({ route: !!(start && placed.length) || manual, hours: true });
    if (!wide) setSnap('half');
    // the answer comes into view (and the screen reader reads it from the live region)
    // (only the panel's own list scrolls: scrollIntoView would also shift the whole fixed layout)
    window.setTimeout(() => {
      const body = document.querySelector('.pbody'), res = document.querySelector('.result');
      if (!body || !res) return;
      const top = body.scrollTop + res.getBoundingClientRect().top - body.getBoundingClientRect().top - 8;
      body.scrollTo({ top, behavior: reducedMotion() ? 'auto' : 'smooth' });
    }, 60);
  }

  // after the first calculation the ETA follows every change by itself;
  // while a new route is on its way, the old ETA stays, marked "updating"
  const updating = calcOn && (routeState === 'loading' || eldBusy);
  useEffect(() => {
    if (!calcOn || routeState === 'loading') return;
    setCalc(compute());
  }, [calcOn, parsed, mode, rush, status, team, restMin, work, zones, routeState]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    trip.set({ plan: calc ? { segments: calc.r.segments, etaMs: calc.r.etaMs, miles: calc.snap.miles, arrivals: calc.r.arrivals, team: calc.team } : null });
  }, [calc]);

  // ---- saved ETAs ----
  const [saved, setSaved] = useState<SavedEta[]>(loadSaved);
  const [saveSheet, setSaveSheet] = useState(false);
  const [saveFx, setSaveFx] = useState<'' | 'shake' | 'saved'>('');
  const [broker, setBroker] = useState(false);
  const toast = useTrip((s) => s.toast);
  // the toast slides away instead of vanishing
  const { shown: toastShown, leaving: toastLeaving } = usePresence(toast);
  const [toastOpen, setToastOpen] = useState(false);
  const [toastUndo, setToastUndo] = useState(false);
  const say = (text: string, openSaved = false, undo = false) => {
    trip.set({ toast: text }); setToastOpen(openSaved); setToastUndo(undo);
    // Undo can be pressed only while its message is on screen; after that the deleted order is held nowhere
    const kept = undoRef.current;
    if (!undo) undoRef.current = null;
    else window.setTimeout(() => { if (undoRef.current === kept) undoRef.current = null; }, 9000);
    // a message with Undo stays longer, so there is time to press it
    window.setTimeout(() => trip.set((s) => (s.toast === text ? { toast: null } : {})), undo ? 9000 : 3500);
  };

  // back from Google sign-in: say how it went, once
  useEffect(() => {
    const r = takeAuthResult();
    if (r) say(r === 'ok' ? t.authOk : r === 'denied' ? t.authDenied : t.authError);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function onSave() {
    if (!calc) { setSaveFx('shake'); window.setTimeout(() => setSaveFx(''), 450); say(t.calcFirst); return; }
    setSaveSheet(true);
  }
  function saveToOrder(order: string) {
    if (!calc) return;
    const { r, snap: sn } = calc;
    const entry: SavedEta = {
      id: newId(), order: order.trim(), savedAtMs: Date.now(), etaMs: r.etaMs,
      resumeAtMs: r.resumeAtMs, needsRest: r.needsRest, needsRestart: r.needsRestart,
      mode: sn.mode, speedMph: r.speedMph, miles: sn.miles,
      drive: sn.drive, shift: sn.shift, cycle: sn.cycle, totalMin: r.totalMin, drivingMin: r.drivingMin,
      ...(calc.team ? { team: true } : {}),
      ...(!manual && placed.length > 1 ? { way: [cityState(placed[0].place!), cityState(placed[placed.length - 1].place!)] as [string, string] } : {}),
    };
    const next = [entry, ...saved];
    setSaved(next); persistSaved(next);
    tripOrder.set({ order: entry.order, route: addressesOf(trip.get().stops) });
    orderHint.clear();
    setSaveSheet(false);
    setSaveFx('saved');
    window.setTimeout(() => setSaveFx(''), 1600);
    say(t.savedTo(entry.order), true);
  }
  /**
   * Deletes saved ETAs. When the last one of an order goes, the order itself is deleted: if it is the one on the
   * screen, its route, rate con, calculation and AI answers go too, without Undo.
   */
  function deleteSaved(gone: (s: SavedEta) => boolean) {
    const order = saved.find(gone)?.order;
    const next = saved.filter((s) => !gone(s));
    setSaved(next); persistSaved(next);
    if (!order || next.some((s) => sameOrder(s.order, order))) return;
    const cur = trip.get(), link = tripOrder.get();
    const linked = !!link && sameOrder(link.order, order);
    if ((linked && link.route === addressesOf(cur.stops)) || (cur.load?.number && sameOrder(cur.load.number, order))) endOrder();
    else { if (linked) tripOrder.set(null); clearCaches(); }
    say(t.orderDeleted(order));
  }
  const recentOrders = useMemo(() => {
    const seen = new Set<string>(); const out: string[] = [];
    for (const s of [...saved].sort((a, b) => b.savedAtMs - a.savedAtMs)) {
      const k = s.order.toUpperCase();
      if (!seen.has(k)) { seen.add(k); out.push(s.order); }
      if (out.length >= 6) break;
    }
    return out;
  }, [saved]);

  // ---- panel: desktop side panel / phone bottom sheet ----
  const panelRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    const report = () => {
      const r = el.getBoundingClientRect();
      if (wide) trip.set({ inset: { left: open ? Math.round(r.right) : 0, bottom: 0 } }); // phones: set by the sheet itself
    };
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    el.addEventListener('transitionend', report);
    return () => { ro.disconnect(); el.removeEventListener('transitionend', report); };
  }, [wide, open, snap]);

  const sheet = useSheetDrag(panelRef, snap, setSnap, !wide);
  const onField = (el: HTMLElement) => {
    if (!wide && snap !== 'full') { setSnap('full'); window.setTimeout(() => el.scrollIntoView({ block: 'center' }), 300); }
  };

  // ---- keyboard: one handler (see keys.ts) ----
  const [keysOpen, setKeysOpen] = useState(false);
  const keyRef = useRef<(a: KeyAction) => void>(() => {});
  keyRef.current = (a: KeyAction) => {
    const etaFirst = () => { say(t.needEta); };
    switch (a) {
      case 'focusAddress': {
        if (view !== 'trip') setView('trip');
        setFolded((f) => ({ ...f, route: false }));
        window.setTimeout(() => {
          const inputs = [...document.querySelectorAll<HTMLInputElement>('.panel .placeInput input')];
          (inputs.find((i) => !i.value.trim()) ?? inputs[0])?.focus();
        }, 0);
        break;
      }
      case 'newTrip': nextLoad(); break;
      case 'calculate': if (view === 'trip') calculate(); break;
      case 'copy': if (calc) copyEta(); else etaFirst(); break;
      case 'save': onSave(); break;
      case 'broker': if (calc) setBroker(true); else etaFirst(); break;
      case 'stops': if (route) trip.set((s) => ({ showStops: !s.showStops })); else say(t.needRoute); break;
      case 'map': trip.set((s) => ({ layerFlip: s.layerFlip + 1 })); break;
      case 'fit': if (route) trip.set((s) => ({ fit: s.fit + 1 })); else say(t.needRoute); break;
      case 'help': setKeysOpen(true); break;
    }
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !onPage('calc')) return;
      const a = keyAction(e, { inField: isField(e.target), dialogOpen: !!document.querySelector('.overlay') });
      if (!a) return;
      e.preventDefault();
      keyRef.current(a);
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  // Escape: back from Saved / Settings (windows above them close first)
  useEscape(() => setView('trip'), view !== 'trip');

  const showStops = useTrip((s) => s.showStops);
  const field = (k: FieldKey, label: string, ph: string, opts?: { hint?: string; num?: boolean }) => (
    <label className={`field ${errs[k] ? 'invalid' : ''}`}>
      <span className="lbl">{label}{opts?.hint && <em>{opts.hint}</em>}</span>
      <input id={`f-${k}`} inputMode={opts?.num ? 'decimal' : 'text'} autoComplete="off" placeholder={ph} value={vals[k]}
        aria-invalid={!!errs[k]} aria-describedby={errs[k] ? `e-${k}` : undefined}
        onFocus={(e) => onField(e.target)} onChange={(e) => set(k, e.target.value)} />
      {errs[k] && <span className="fieldErr" id={`e-${k}`}><Icon name="warn" />{errs[k]}</span>}
    </label>
  );

  const speedShown = vals.speed.trim() || SPEED_PROFILES[mode];
  const eta = calc ? formatInTz(calc.r.etaMs, tz.iana, locale) : null;
  const load = useTrip((s) => s.load);
  const checks = useMemo(() => (calc ? checkAppointments(placed, calc.r.arrivals) : []), [calc, stops]); // eslint-disable-line react-hooks/exhaustive-deps
  const verdict = calc ? verdictOf(calc.r, calc.resting, null, checks) : null;
  const verdictBad = !!verdict?.bad;
  const verdictWords = verdict
    ? (verdict.lateMin !== null ? (verdict.lateMin > 0 ? t.lateBy(fmtDuration(verdict.lateMin, t)) : t.onTime)
      : verdict.later.length ? t.needRest(`${verdict.restart ? 34 : 10} ${t.h}`) : verdict.finishing ? t.finishingRestShort : calc?.team ? t.teamOk : t.hoursEnough)
    : '';
  function copyEta() {
    if (!calc) { say(t.needEta); return; }
    const text = `${load?.number ? `Load ${load.number}: ` : ''}ETA ${formatInTz(calc.r.etaMs, tz.iana, 'en-US')}`;
    void navigator.clipboard?.writeText(text).then(() => say(t.etaCopied), () => say(t.copyFailed));
  }
  /** The trip in plain English for "Ask Gemini about this load": made only when a question is asked. */
  async function loadFacts(signal: AbortSignal) {
    if (!calc) throw new Error('no-eta');
    const v = verdictOf(calc.r, calc.resting, null, checks);
    const rest = v.restart ? '34-hour restart' : '10-hour rest';
    const verdict = v.lateMin !== null ? (v.lateMin > 0 ? `Late by ${durEn(v.lateMin)} (the worst stop)` : 'On time for every appointment')
      : calc.team ? 'A team of two drivers: no long rests on the way'
      : v.later.length ? `Not enough hours: a ${rest} is needed on the way` : v.finishing ? 'The driver finishes the rest first, then has enough hours' : 'Enough hours, no rest needed on the way';
    const cycle = vals.cycle.trim() || '70:00';
    const hours = calc.team ? 'A team of two drivers takes turns, so the truck makes no 10-hour rests and no 34-hour restarts. How many hours each driver has left is not known and was not checked'
      : status === 'drive' ? `The driver is driving now; drive time left ${vals.drive.trim() || '0:00'}${vals.shift.trim() ? `, shift left ${vals.shift.trim()}` : ''}, cycle left ${cycle}`
      : `The driver is ${status === 'sleeper' ? 'in the sleeper berth' : 'off duty'}, resting for ${durEn(restMin)} so far; cycle left ${cycle}`;
    const st = trip.get();
    const notes = [
      'Arrival times do not wait for appointment windows to open: an early arrival is shown as is.',
      st.source === 'osrm' ? 'The route was built for a car (truck routing was not available): miles and times are approximate.' : '',
      manual ? 'Miles were typed by hand, not taken from a route.' : '',
    ].filter(Boolean);
    // where the rests are: the nearest town at that mile of the route (the towns list is on the device)
    let near: ((mile: number) => string) | undefined;
    const rt = st.routes[st.sel];
    const towns = rt ? await loadTowns().catch(() => null) : null;
    if (rt && towns) {
      const cum = cumulative(rt.coords);
      near = (mile) => {
        const [lat, lon] = pointAtMiles(rt, cum, mile);
        const n = nearestTown(lat, lon, towns);
        return !n ? '' : n.miles < 2 ? `in ${n.town.name}, ${n.town.st}` : `${Math.round(n.miles)} mi from ${n.town.name}, ${n.town.st}`;
      };
    }
    const truck = start ? await truckLocation(start, signal).catch(() => '') : '';
    return tripFacts({ r: calc.r, checks, placed, tz: tz.iana, nowMs: Date.now(), truck, hours, verdict, load, notes, near });
  }
  const undoRef = useRef<(() => void) | null>(null);
  function fillFromImport({ stops, load: info, doc }: { stops: RouteStop[]; load: LoadInfo; doc: LoadDoc | null }) {
    const before = trip.get();
    const prev = { stops: before.stops, load: before.load };
    const prevDoc = loadDoc.get();
    // the truck location stays; old stops, load details and rate con are replaced (Undo puts them back)
    const prevOrder = tripOrder.get();
    trip.set({ stops, load: info, plan: null, hi: null });
    loadDoc.set(doc); tripOrder.set(null);
    undoRef.current = () => { trip.set(prev); loadDoc.set(prevDoc); tripOrder.set(prevOrder); };
    setImportIn(null);
    setCalcOn(false); setCalc(null); setFolded({ route: false, hours: false });
    say(t.filled, false, true);
  }
  /** Next Load: the same reset as "New trip" (with Undo), then the cursor in the truck field, the only one on screen. */
  function nextLoad() {
    setView('trip');
    if (wide && !open) setOpen(true);
    newTrip();
    window.setTimeout(() => document.getElementById('addr-start')?.focus(), 60);
  }
  /**
   * The order on the screen is over: the route, the rate con with everything read from it, typed miles, the
   * calculation, the AI answers (their block goes, its requests are cancelled) and the copies in the browser.
   * The server keeps nothing. The driver's hours, status and rest go too: the next load usually has another driver.
   * Returns the way back, for the few seconds Undo is on screen.
   */
  function endOrder(): () => void {
    const prevDoc = loadDoc.get(), prevOrder = tripOrder.get();
    const { miles, drive, shift, cycle } = vals, prevStatus = status, prevRest = restRaw, prevGap = eldGap, prevShift = shiftOn, prevCrew = crew;
    const { pretrip, tEvery, tLen } = vals;
    const undoRoute = clearRoute();
    loadDoc.set(null); tripOrder.set(null);
    setVals((p) => ({ ...p, miles: '', drive: '', shift: '', cycle: '', ...TEAM_VALS }));
    setCrew('solo'); setStatus('drive'); setRestMin(0); setEldGap({}); setShiftOn(false);
    tripScroll.current = 0; if (bodyRef.current) bodyRef.current.scrollTop = 0;
    setImportIn(null); setBroker(false); setSaveSheet(false);
    setEldIn(null); eldKept.current = null; setEldBusy(false); calcAfterEld.current = false; eldUndo.current = null;
    setOrderN((n) => n + 1); // fields and AI answers start from nothing
    setCalcOn(false); setCalc(null); setShowErrs(false); setFolded({ route: false, hours: false });
    // after the page has let go of its requests: stop what is left, forget addresses, miles and routes,
    // and take the map away from the old address
    window.setTimeout(() => { clearCaches(true); trip.set((x) => ({ focus: null, fit: x.fit + 1 })); }, 0);
    return () => {
      undoRoute(); loadDoc.set(prevDoc); tripOrder.set(prevOrder);
      setVals((p) => ({ ...p, miles, drive, shift, cycle, pretrip, tEvery, tLen }));
      setCrew(prevCrew); setStatus(prevStatus); setRestMin(prevRest); setEldGap(prevGap); setShiftOn(prevShift);
    };
  }
  function newTrip() {
    undoRef.current = endOrder();
    say(t.tripCleared, false, true);
  }
  const routeReady = !!(start && placed.length) || manual;
  const showHours = routeReady || calcOn || vals.drive.trim() !== '' || status !== 'drive' || eldIn !== null;
  // a route that is no longer complete opens its step again
  useEffect(() => { if (!routeReady && folded.route) setFolded((f) => ({ ...f, route: false })); }, [routeReady]); // eslint-disable-line react-hooks/exhaustive-deps
  const activeStep = !routeReady ? 1 : !calc ? 2 : 3;
  hoursOpen.current = !team && view === 'trip' && routeReady && !folded.hours && !importIn; // a team has no ELD line
  const cycleShown = vals.cycle.trim() || (eldGap.cycle ? '—' : '70:00');
  const hoursLine = team
    ? t.teamLine(String(parsed.pretrip ?? '—'), String(parsed.tLen ?? '—'), String(parsed.tEvery ?? '—'))
    : status === 'drive'
    ? `${t.stDrive} · Drive ${vals.drive.trim() || (eldGap.drive ? '—' : '0:00')}${vals.shift.trim() ? ` · Shift ${vals.shift.trim()}` : ''} · Cycle ${cycleShown}`
    : `${status === 'sleeper' ? t.stSleeper : t.stOff} · ${fmtDuration(restMin, t)} · Cycle ${cycleShown}`;
  const routeSummary = useTrip(routeLine);
  const milesShown = manual ? vals.miles : rm ? String(Math.round(rm.miles)) : '';

  // the Calculate button: in the panel on desktop, pinned to the bottom of the screen on phones
  const footer = view === 'trip' && (
          <footer className="pfoot">
            <button className={`saveBtn ${calc ? 'ready' : ''} ${saveFx}`} onClick={onSave} aria-label={t.saveAria} title={keyHint(t.saveAria, 'S', isTouch())}>
              <img src="/fab.jpg" alt="" draggable={false} />
              <span className="saveBadge">{saveFx === 'saved' ? <Icon name="check" /> : <Icon name="save" />}</span>
            </button>
            {saveFx === 'saved' && <span className="saveFx" aria-hidden="true"><TruckSide /></span>}
            <button className="primary calcBtn" onClick={calculate} title={keyHint(t.calculate, isMac() ? '⌘ Enter' : 'Ctrl+Enter', isTouch())}>{t.calculate}</button>
          </footer>
  );

  return (
    <div className={`shell ${wide ? 'wide' : 'narrow'} ${open || !wide ? 'panelOpen' : 'panelClosed'}`}>
      {wide && !open && (
        <button className="panelOpenBtn" onClick={() => setOpen(true)} aria-label={t.showPanel} title={t.showPanel}>
          <Icon name="panel" /><span>HOS ETA</span>{eta && <b className="num">{splitZone(eta)[0]} <small>{splitZone(eta)[1]}</small></b>}
        </button>
      )}

      {shiftBtn && <ShiftPop now={now} anchor={shiftBtn} onClose={() => setShiftBtn(null)} />}
      <aside ref={panelRef} className={`panel snap-${snap}`} aria-label="HOS ETA" hidden={wide && !open}>
        {!wide && (
          <div className="grip" {...sheet}>
            <button className="gripBar" onClick={() => setSnap(snap === 'peek' ? 'half' : snap === 'half' ? 'full' : 'peek')}
              aria-label={snap === 'full' ? t.collapse : t.expand} aria-expanded={snap !== 'peek'}><span /></button>
            <div className="peek">
              {eta ? <b className="num">{splitZone(eta)[0]} <small>{splitZone(eta)[1]}</small></b> : <b className="muted">ETA —</b>}
              {milesShown && <span className="num">{milesShown} mi</span>}
              {calc && <span className={`pill ${verdictBad ? 'bad' : 'good'}`}><Icon name={verdictBad ? 'bed' : calc.team && verdict?.lateMin === null ? 'team' : 'check'} />{verdictWords}</span>}
            </div>
          </div>
        )}
        <header className="phead">
          <div className="brand">
            <button className="brandBtn" onClick={() => go('home')} title={t.mainMenu} aria-label={t.mainMenu}><img src="/logo.png" alt="" width="54" height="37" /></button>
            <div><b>HOS ETA</b><span className="num">{formatTimeInTz(now, tz.iana, locale)}</span></div>
          </div>
          <nav className="headBtns" aria-label="HOS ETA">
            <button className={`chipBtn ${shiftBtn ? 'on' : ''}`} onClick={(e) => setShiftBtn(e.currentTarget)} aria-haspopup="dialog" aria-expanded={!!shiftBtn}>
              <Icon name="team" /><span>{t.shift}</span></button>
            <button className={`chipBtn ${view === 'saved' ? 'on' : ''}`} onClick={() => setView(view === 'saved' ? 'trip' : 'saved')} aria-pressed={view === 'saved'}
              title={t.saved} aria-label={saved.length ? `${t.saved}: ${saved.length}` : t.saved}>
              <Icon name="save" />{saved.length > 0 && <span className="count num">{saved.length}</span>}
            </button>
            <button className={`iconBtn ${view === 'settings' ? 'on' : ''}`} onClick={() => setView(view === 'settings' ? 'trip' : 'settings')}
              aria-pressed={view === 'settings'} title={t.settings} aria-label={t.settings}><Icon name="settings" /></button>
            {wide && <button className="iconBtn" onClick={() => setOpen(false)} title={t.hidePanel} aria-label={t.hidePanel}><Icon name="back" /></button>}
          </nav>
        </header>
        {/* the one bright button: reset this order and start the next one, from any screen */}
        <button className="nextLoad" onClick={nextLoad} title={keyHint(t.nextLoad, 'N', isTouch())}><Icon name="plus" />{t.nextLoad}</button>

        <div className="pbody" ref={bodyRef}>
          {/* the trip stays mounted under Saved / Settings: typed text, answers and the rate con survive a language change */}
          <div className="tripView" hidden={view !== 'trip'}>
              <Step n={1} title={t.step1} summary={routeSummary} folded={folded.route} active={activeStep === 1}
                onOpen={() => setFolded((f) => ({ ...f, route: false }))}>
                <RouteStep key={orderN} onField={onField} onImport={() => openImport()} />
              </Step>

              {showHours && (
                <Step n={2} title={t.step2} summary={hoursLine} folded={folded.hours} active={activeStep === 2}
                  onOpen={() => setFolded((f) => ({ ...f, hours: false }))}>
                  <CrewPicker value={crew} onChange={pickCrew} />
                  {team ? (
                    <>
                      <div className="row3 teamRow">
                        {field('pretrip', t.teamPretrip, TEAM_VALS.pretrip, { hint: t.min, num: true })}
                        {field('tEvery', t.teamEvery, TEAM_VALS.tEvery, { hint: ` ${t.h}`, num: true })}
                        {field('tLen', t.teamLen, TEAM_VALS.tLen, { hint: t.min, num: true })}
                      </div>
                      <p className="eldHint">{t.teamHint}</p>
                    </>
                  ) : (<>
                  <EldPaste key={orderN} input={eldIn} kept={eldKept} gap={{ ...eldGap, drive: eldGap.drive && !vals.drive.trim(), cycle: eldGap.cycle && !vals.cycle.trim() }} now={hoursLine} statusNow={{ sleeper: t.stSleeper, off: t.stOff, drive: t.stDrive }[status]} onInput={openEld} onHours={fillHours}
                    onPick={(k, m) => (k === 'rest' ? pickRest(m) : set(k, formatHHMM(m)))} onUndo={() => { eldUndo.current?.(); eldUndo.current = null; }}
                    onSettled={eldSettled} onRateCon={(f) => setImportIn((p) => ({ n: (p?.n ?? 0) + 1, files: [f], notEld: true }))} />
                  <div className="orLine" aria-hidden="true"><span>{t.eldOr}</span></div>
                  <StatusPicker value={status} onChange={(s) => { setStatus(s); setEldGap((g) => ({ ...g, status: false })); }} />
                  {status === 'drive' ? (
                    <div className={shiftOn ? 'row3' : 'row2'}>
                      {field('drive', t.driveLeft, '0:00', { hint: shiftOn ? '' : t.driveExplain })}
                      {shiftOn && field('shift', t.shiftLeft, 'Drive+3')}
                      {field('cycle', t.cycleLeft, '70:00', { hint: shiftOn ? '' : t.cycleExplain })}
                    </div>
                  ) : (
                    <>
                      <RestPicker kind={status} minutes={restMin} onChange={pickRest} cycleOut={parsed.cycle === 0} tz={tz.iana} now={now} />
                      {field('cycle', t.cycleLeft, '70:00', { hint: t.cycleExplain })}
                    </>
                  )}
                  </>)}
                </Step>
              )}

              {(routeReady || calcOn || manualOpen) && (
                <details className="sect params">
                  <summary>
                    <span className="sumTitle">{t.more}</span>
                    <span className="sumVal">{t.moreHint}</span>
                    <Icon name="chevronDown" className="chev" />
                  </summary>
                  <h3>{t.moreSettings}</h3>
                  <div className="segmented" role="radiogroup" aria-label={t.moreSettings}>
                    {(['hurry', 'normal'] as Mode[]).map((m) => (
                      <button key={m} role="radio" aria-checked={mode === m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)}>
                        {t.modeName[m]} · <span className="num">{SPEED_PROFILES[m]} mph</span>
                      </button>
                    ))}
                  </div>
                  {field('speed', t.avgSpeed, String(SPEED_PROFILES[mode]), { hint: t.avgSpeedHint(SPEED_PROFILES[mode]), num: true })}
                  <button className={`switchRow ${rush ? 'on' : ''}`} onClick={() => setRush(!rush)} role="switch" aria-checked={rush}>
                    <Icon name="traffic" />
                    <span className="swText"><b>{t.rushToggle}</b><small>{t.rushHint}</small></span>
                    <span className="sw" aria-hidden="true"><i /></span>
                  </button>
                  {mode === 'normal' && !team && (
                    <div className="row2">
                      {field('every', t.stopEvery, String(NORMAL_STOPS.everyDriveMin / 60), { hint: t.stopEveryHint, num: true })}
                      {field('stopLen', t.stopLen, String(NORMAL_STOPS.durationMin), { hint: t.min, num: true })}
                    </div>
                  )}
                  {field('miles', t.milesLeft, rm ? String(Math.round(rm.miles)) : '0', { hint: rm ? ` · ${t.milesFromRoute}: ${Math.round(rm.miles)}` : ' mi', num: true })}
                  <RouteMore />
                  <button className="textBtn" onClick={() => setView('settings')}><Icon name="truck" />{t.truckSize}</button>
                </details>
              )}

              <div aria-live="assertive">{(showErrs || calcOn) && hasErrs && <div className="formErr" role="alert"><Icon name="warn" />{t.fixFields}</div>}</div>
              {calc && !hasErrs && (
                <section className={`step ${activeStep === 3 ? 'active' : ''}`} aria-label={t.step3}>
                  <div className="stepHead"><span className="stepNum">3</span><h2>{t.step3}</h2></div>
                  <ResultView r={calc.r} tzIana={tz.iana} team={calc.team} resting={calc.resting} updating={updating} onBroker={() => setBroker(true)} onCopy={copyEta} checks={checks} />
                  <Suspense fallback={null}><LoadAsk key={orderN} getFacts={loadFacts} onCopied={() => say(t.copied)} /></Suspense>
                </section>
              )}
              {showStops && route && <StopsList />}
          </div>
          {view === 'saved' && (
            <SavedView saved={saved} tz={tz.iana} onBack={() => setView('trip')}
              onDelete={(id) => deleteSaved((s) => s.id === id)} onDeleteOrder={(o) => deleteSaved((s) => sameOrder(s.order, o))}
              onCopy={(text) => { void navigator.clipboard?.writeText(text).then(() => say(t.copied), () => say(t.copyFailed)); }} />
          )}
          {view === 'settings' && (
            <SettingsView lang={lang} setLang={setLang} tzId={tz.id} setTz={(id) => { setTzId(id); ls.set('tz', id); }} onBack={() => setView('trip')} onKeys={() => setKeysOpen(true)} />
          )}
        </div>

        {wide && footer}
      </aside>
      {!wide && footer}

      {/* after the panel in the page order, so Tab reaches the form first; it is drawn underneath */}
      <main className="mapArea" aria-label={t.mapArea}>
        <Suspense fallback={<div className="mapLoading" aria-busy="true"><TruckSide className="loading" /></div>}>
          <MapView />
        </Suspense>
        {!online && <div className="offline" role="status"><Icon name="offline" />{t.offlineBanner}</div>}
      </main>

      {keysOpen && <KeysHelp onClose={() => setKeysOpen(false)} />}
      {importIn && (
        <Suspense fallback={null}>
          <Importer input={importIn} hasRoute={placed.length > 0} onFill={fillFromImport}
            onEld={(f) => { setImportIn(null); setFolded((x) => ({ ...x, hours: false })); openEld({ file: f }); }} onClose={() => setImportIn(null)} />
        </Suspense>
      )}
      {dragging && !importIn && <div className="dropZone" aria-hidden="true"><span>{t.importDrop}</span></div>}
      {saveSheet && calc && (
        <SaveSheet etaLabel={formatInTz(calc.r.etaMs, tz.iana, locale)} recent={recentOrders} initial={load?.number || orderHint.get(stops)} onSave={saveToOrder} onClose={() => setSaveSheet(false)} />
      )}
      {broker && calc && (
        <BrokerSheet etaMs={calc.r.etaMs} tzId={tz.id} truck={start} final={checks.find((c) => c.final) ?? null} to={placed.length ? cityState(placed[placed.length - 1].place!) : ''}
          onClose={() => setBroker(false)} onCopied={() => say(t.bkCopied)} />
      )}
      <div className="toastWrap" aria-live="polite">
        {toastShown && (
          <div className={`toast${toastLeaving ? ' leaving' : ''}`} role="status">
            <span>{toastShown}</span>
            {toastOpen && <button onClick={() => { setView('saved'); trip.set({ toast: null }); if (!wide) setSnap('full'); }}>{t.open}</button>}
            {toastUndo && <button onClick={() => { undoRef.current?.(); undoRef.current = null; trip.set({ toast: null }); }}>{t.undo}</button>}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Phone: the panel is a sheet with three heights. Dragging works only on the grip / summary strip,
 * so the map underneath keeps its own gestures. The bar is also a button (keyboard, one tap).
 */
function useSheetDrag(ref: React.RefObject<HTMLElement>, snap: Snap, setSnap: (s: Snap) => void, active: boolean) {
  const drag = useRef<{ y0: number; t0: number; base: number; id: number; moved: boolean } | null>(null);
  const offsets = (): Record<Snap, number> => {
    const h = ref.current?.offsetHeight ?? window.innerHeight;
    const foot = document.querySelector<HTMLElement>('.shell.narrow > .pfoot')?.offsetHeight ?? 76;
    const grip = ref.current?.querySelector<HTMLElement>('.grip')?.offsetHeight ?? 80;
    return { full: 0, half: Math.max(0, h - Math.round(window.innerHeight * 0.5)), peek: Math.max(0, h - grip - foot) };
  };
  const place = (y: number, animate: boolean) => {
    const el = ref.current;
    if (!el) return;
    el.style.transition = animate ? '' : 'none';
    el.style.transform = `translate3d(0, ${y}px, 0)`;
    // how much of the map the sheet covers once it settles (the map frames routes above it)
    if (animate) trip.set({ inset: { left: 0, bottom: Math.max(0, Math.round(window.innerHeight - el.offsetTop - y)) } });
  };
  useLayoutEffect(() => {
    if (!active) { if (ref.current) { ref.current.style.transform = ''; ref.current.style.transition = ''; } return; }
    place(offsets()[snap], true);
    const onResize = () => place(offsets()[snap], false);
    window.addEventListener('resize', onResize);
    window.visualViewport?.addEventListener('resize', onResize);
    return () => { window.removeEventListener('resize', onResize); window.visualViewport?.removeEventListener('resize', onResize); };
  }, [snap, active]); // eslint-disable-line react-hooks/exhaustive-deps
  const end = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d || !d.moved) return;
    const dy = e.clientY - d.y0;
    const v = dy / Math.max(1, performance.now() - d.t0); // px per ms: a flick moves one step
    const o = offsets();
    const y = d.base + dy;
    let next: Snap = (['full', 'half', 'peek'] as Snap[]).reduce((a, b) => (Math.abs(o[b] - y) < Math.abs(o[a] - y) ? b : a));
    if (v > 0.5) next = snap === 'full' ? 'half' : 'peek';
    if (v < -0.5) next = snap === 'peek' ? 'half' : 'full';
    if (next === snap) place(o[snap], true); else setSnap(next);
  };
  return {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      drag.current = { y0: e.clientY, t0: performance.now(), base: offsets()[snap], id: e.pointerId, moved: false };
    },
    onPointerMove: (e: React.PointerEvent) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      if (!d.moved) {
        if (Math.abs(e.clientY - d.y0) < 6) return;
        d.moved = true;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      }
      place(Math.min(offsets().peek, Math.max(0, d.base + e.clientY - d.y0)), false);
    },
    onPointerUp: end,
    onPointerCancel: end,
    // a drag that ended on the bar must not also count as a tap
    onClickCapture: (e: React.MouseEvent) => { if (justDragged.current) { e.stopPropagation(); e.preventDefault(); } },
    onPointerUpCapture: () => { justDragged.current = !!drag.current?.moved; window.setTimeout(() => { justDragged.current = false; }, 0); },
  };
}
const justDragged = { current: false };

/** One of the three steps: full while being filled, one tappable line once done. */
function Step({ n, title, summary, folded, active, onOpen, children }: {
  n: number; title: string; summary: string; folded: boolean; active: boolean; onOpen: () => void; children: React.ReactNode;
}) {
  const { t } = useI18n();
  if (folded) {
    return (
      <button className="stepLine" onClick={onOpen} aria-expanded={false} aria-label={`${title}: ${summary}. ${t.edit}`}>
        <span className="stepNum done"><Icon name="check" /></span>
        <span className="stepText"><span className="stepTitle">{title}</span><span className="stepSum num">{summary}</span></span>
        <Icon name="chevronDown" className="chev" />
      </button>
    );
  }
  return (
    <section className={`step ${active ? 'active' : ''}`} aria-labelledby={`h-step${n}`}>
      <div className="stepHead"><span className="stepNum">{n}</span><h2 id={`h-step${n}`}>{title}</h2></div>
      {children}
    </section>
  );
}

/** Focus goes back where it was when a dialog closes. */
export function useReturnFocus() {
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    return () => { prev?.focus?.(); };
  }, []);
}

function SaveSheet(p: { etaLabel: string; recent: string[]; initial: string; onSave: (order: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  useReturnFocus();
  const [order, setOrder] = useState(p.initial);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const [closing, close] = useClosing(p.onClose);
  useEscape(close);
  const ok = order.trim().length > 0;
  return (
    <div className={`overlay${closing ? ' closing' : ''}`} onClick={close}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="save-title" onClick={(e) => e.stopPropagation()}>
        <div className="dlgHead"><h2 id="save-title">{t.saveThisEta}</h2>
          <button className="iconBtn" onClick={close} aria-label={t.close} title={t.close}><Icon name="close" /></button></div>
        <div className="sheetEta num">{p.etaLabel}</div>
        <label className="field">
          <span className="lbl">{t.order}</span>
          <input ref={ref} value={order} autoComplete="off" autoCapitalize="characters" enterKeyHint="done"
            placeholder={t.orderNumber} onChange={(e) => setOrder(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && ok) p.onSave(order); }} />
        </label>
        {p.recent.length > 0 && (
          <div className="chips">
            {p.recent.map((o) => <button key={o} className={o === order ? 'on' : ''} aria-pressed={o === order} onClick={() => setOrder(o)}>{o}</button>)}
          </div>
        )}
        <button className="primary big" disabled={!ok} onClick={() => p.onSave(order)}><Icon name="save" />{t.save}</button>
      </div>
    </div>
  );
}

function SavedView(p: { saved: SavedEta[]; tz: string; onBack: () => void; onDelete: (id: string) => void; onDeleteOrder: (order: string) => void; onCopy: (text: string) => void }) {
  const { t, locale } = useI18n();
  const [q, setQ] = useState('');
  const groups = useMemo(() => {
    const map = new Map<string, SavedEta[]>();
    const needle = q.trim().toUpperCase();
    for (const s of [...p.saved].sort((a, b) => b.savedAtMs - a.savedAtMs)) {
      const k = s.order.toUpperCase();
      if (needle && !k.includes(needle)) continue;
      const arr = map.get(k);
      if (arr) arr.push(s); else map.set(k, [s]);
    }
    return [...map.values()];
  }, [p.saved, q]);

  return (
    <section className="sect" aria-labelledby="h-saved">
      <div className="sectHead">
        <button className="iconBtn" onClick={p.onBack} aria-label={t.back} title={t.back}><Icon name="back" /></button>
        <h2 id="h-saved">{t.saved}</h2>
      </div>
      {p.saved.length === 0 ? (
        <div className="empty"><Icon name="save" /><b>{t.savedEmptyTitle}</b><span>{t.emptySaved.split('\n')[1]}</span></div>
      ) : (
        <>
          <label className="field search"><Icon name="search" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t.searchOrder} aria-label={t.searchOrder} autoComplete="off" /></label>
          {groups.length === 0 && <div className="empty">{t.nothingFound}</div>}
          {groups.map((g) => (
            <div className="group" key={g[0].order.toUpperCase()}>
              <div className="gh"><b>{g[0].order}</b><span className="muted small">{t.etaCount(g.length)}</span><DeleteBtn label={t.delOrder} onConfirm={() => p.onDeleteOrder(g[0].order)} /></div>
              {g.map((s, i) => (
                <div className={`entry ${i === 0 ? 'latest' : ''}`} key={s.id}>
                  <div className="e1 num">{splitZone(formatInTz(s.etaMs, p.tz, locale))[0]} <small>{splitZone(formatInTz(s.etaMs, p.tz, locale))[1]}</small></div>
                  <div className="muted small">{t.savedAt(formatInTz(s.savedAtMs, p.tz, locale))}</div>
                  <div className="chips static">
                    {s.team && <span><Icon name="team" />Team</span>}
                    <span className="num">{Math.round(s.miles)} mi</span>
                    <span>{t.modeName[s.mode]} · {s.speedMph} mph</span>
                    <span className="num">{t.onRoad(formatHHMM(s.drivingMin))}</span>
                    {s.needsRest && s.resumeAtMs && <span className="bad"><Icon name="bed" />{t.resumes(s.needsRestart ? t.seg.restart : t.seg.reset, formatTimeInTz(s.resumeAtMs, p.tz, locale))}</span>}
                  </div>
                  <div className="eActions">
                    <button className="secondary" onClick={() => p.onCopy(`${s.order}: ETA ${formatInTz(s.etaMs, p.tz, locale)}`)}><Icon name="copy" />{t.copy}</button>
                    <DeleteBtn onConfirm={() => p.onDelete(s.id)} />
                  </div>
                </div>
              ))}
            </div>
          ))}
        </>
      )}
    </section>
  );
}

function DeleteBtn({ onConfirm, label }: { onConfirm: () => void; label?: string }) {
  const { t } = useI18n();
  const [armed, setArmed] = useState(false);
  useEffect(() => { if (!armed) return; const x = setTimeout(() => setArmed(false), 3000); return () => clearTimeout(x); }, [armed]);
  return <button className={`secondary ${armed ? 'danger' : ''}`} onClick={() => (armed ? onConfirm() : setArmed(true))}><Icon name="trash" />{armed ? t.delSure : label ?? t.del}</button>;
}

function SettingsView({ lang, setLang, tzId, setTz, onBack, onKeys }: { lang: Lang; setLang: (l: Lang) => void; tzId: string; setTz: (id: string) => void; onBack: () => void; onKeys: () => void }) {
  const { t } = useI18n();
  const truck = useTrip((s) => s.truck);
  const setTruck = (p: Partial<TruckSpec>) => trip.set((s) => ({ truck: { ...s.truck, ...p } }));
  const num = (id: string, label: string, value: number, unit: string, min: number, max: number, apply: (v: number) => void, step = 1) => (
    <label className="field">
      <span className="lbl">{label}<em> · {unit}</em></span>
      <input id={id} type="number" inputMode="decimal" min={min} max={max} step={step} defaultValue={value} key={value}
        onBlur={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v >= min && v <= max) apply(v); else e.target.value = String(value); }} />
    </label>
  );
  return (
    <section className="sect" aria-labelledby="h-settings">
      <div className="sectHead">
        <button className="iconBtn" onClick={onBack} aria-label={t.back} title={t.back}><Icon name="back" /></button>
        <h2 id="h-settings">{t.settings}</h2>
      </div>
      <h3>{t.language}</h3>
      <div className="segmented" role="radiogroup" aria-label={t.language}>
        {LANGS.map((l) => <button key={l.id} role="radio" aria-checked={l.id === lang} className={l.id === lang ? 'on' : ''} onClick={() => setLang(l.id)}>{l.label}</button>)}
      </div>
      <h3>{t.tzEta}</h3>
      <div className="segmented" role="radiogroup" aria-label={t.tzEta}>
        {TIMEZONES.map((z) => (
          <button key={z.id} role="radio" aria-checked={z.id === tzId} className={z.id === tzId ? 'on' : ''} onClick={() => setTz(z.id)}>
            <b>{z.id.toUpperCase()}</b> <small>{z.name}</small>
          </button>
        ))}
      </div>
      <h3>{t.truckTitle}</h3>
      <div className="row2">
        {num('tr-h', t.heightFt, +(truck.heightIn / 12).toFixed(2), 'ft', 7, 15, (v) => setTruck({ heightIn: Math.round(v * 12) }), 0.01)}
        {num('tr-w', t.widthIn, truck.widthIn, 'in', 84, 120, (v) => setTruck({ widthIn: v }))}
        {num('tr-l', t.lengthFt, truck.lengthFt, 'ft', 20, 120, (v) => setTruck({ lengthFt: v }))}
        {num('tr-g', t.weightLb, truck.weightLb, 'lb', 5000, 200000, (v) => setTruck({ weightLb: v }), 500)}
        {num('tr-a', t.axles, truck.axles, '#', 2, 12, (v) => setTruck({ axles: Math.round(v) }))}
      </div>
      <div className="muted small num">{Math.floor(truck.heightIn / 12)}′{truck.heightIn % 12}″ · {truck.widthIn}″ · {truck.lengthFt}′ · {truck.weightLb.toLocaleString('en-US')} lb · {t.axles.toLowerCase()}: {truck.axles}</div>
      <button className={`switchRow ${truck.hazmat ? 'on' : ''}`} onClick={() => setTruck({ hazmat: !truck.hazmat })} role="switch" aria-checked={truck.hazmat}>
        <Icon name="warn" /><span className="swText"><b>{t.hazmat}</b></span><span className="sw" aria-hidden="true"><i /></span>
      </button>
      <div className="hint"><Icon name="info" />{t.truckNote}</div>
      <button className="textBtn" onClick={() => trip.set({ truck: DEFAULT_TRUCK })}><Icon name="retry" />{t.resetTruck}</button>
      <div className="muted small">{t.pureDriving(TRUCK_MPH)}</div>
      {!isTouch() && <button className="textBtn" onClick={onKeys}><Icon name="info" />{t.showKeys}</button>}
      <AccountBlock />
    </section>
  );
}

/** Google sign-in for AI features. Hidden when the server has no sign-in set up. */
function AccountBlock() {
  const { t } = useI18n();
  const [acc, reload] = useAccount();
  if (!acc?.configured) return null;
  return (
    <>
      <h3>{t.account}</h3>
      {acc.email ? (
        <div className="accountRow">
          <span className="muted small">{t.signedAs}</span> <b className="accEmail">{acc.email}</b>
          <button className="textBtn" onClick={() => { void signOut().then(() => { reload(); window.location.assign('/'); }); }}>{t.signOut}</button>
        </div>
      ) : (
        <>
          <a className="linkBtnBox" href="/api/auth/login">{t.signIn}</a>
          <div className="muted small">{t.signInWhy}</div>
        </>
      )}
    </>
  );
}

const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** The shortcut list (also opened from Settings). */
function KeysHelp({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const [closing, close] = useClosing(onClose);
  useEscape(close);
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const label: Record<string, string> = {
    paste: t.keyPaste, focusAddress: t.keySlash, newTrip: t.keyNew, calculate: t.keyCalc, copy: t.keyCopy, save: t.keySave,
    broker: t.keyBroker, stops: t.keyStops, map: t.keyMap, fit: t.keyFit, help: t.keyHelp, esc: t.keyEsc,
  };
  const mac = isMac();
  return (
    <div className={`overlay${closing ? ' closing' : ''}`} onClick={close}>
      <div className="dialog keysDlg" role="dialog" aria-modal="true" aria-labelledby="keys-title" onClick={(e) => e.stopPropagation()}>
        <div className="impHead">
          <h2 id="keys-title">{t.keysTitle}</h2>
          <button ref={ref} className="iconBtn" onClick={close} aria-label={t.close} title={t.close}>×</button>
        </div>
        <dl className="keysList">
          {KEY_LIST.map((k) => (
            <div key={k.action}>
              <dt>{k.keys.map((x) => <kbd key={x}>{x === 'Ctrl/⌘' ? (mac ? '⌘' : 'Ctrl') : x}</kbd>)}</dt>
              <dd>{label[k.action]}</dd>
            </div>
          ))}
        </dl>
        <p className="hint">{t.keysWork}</p>
      </div>
    </div>
  );
}
