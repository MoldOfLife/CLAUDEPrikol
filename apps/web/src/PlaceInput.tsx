import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useI18n } from './i18n';
import { fmtCoords, looksLikeAddress, parseCoords, reversePlace, searchLive, type Place } from './geo';
import { ambiguous } from './precise';

/** The building / entry lookup is its own small file, fetched when first needed (and warmed up on focus). */
const loadEntry = () => import('./entry');
/** The live services are asked only after a short pause in typing; the site's own database answers every letter. */
const TYPING_PAUSE_MS = 140;
/** Everything an address needs, into the browser ahead of time. */
const warmUp = () => { void loadEntry(); void import('./addrDb').then((m) => Promise.all([m.loadZips(), m.loadTowns()])).catch(() => {}); void import('./tileSite').then((m) => m.tileTemplate()).catch(() => {}); };
import { STATE_LABELS } from './states';
import { Icon } from './icons';
import { trip } from './trip';

export const short = (p: Place) => p.label.replace(/\s*\([^)]*\)$/, '');

/** "Dallas, TX": how brokers write a place. For an address or a business, the town from its details, not the street. */
export function cityState(p: Place): string {
  const name = short(p);
  if (/,\s*[A-Z]{2}$/.test(name)) return name;
  const parts = [name, ...(p.sub ?? '').split(',')].map((x) => x.trim().replace(/\s+\d{5}(-\d{4})?$/, '')).filter(Boolean);
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i];
    const st = STATE_LABELS.find(([code, full]) => part === code || part.toLowerCase() === full.toLowerCase());
    if (st) return `${i >= 2 ? parts[i - 1] : name.split(',')[0]}, ${st[0]}`;
  }
  return name;
}

/**
 * Address / city / coordinates input with live suggestions.
 * Arrow keys move, Enter picks, Escape closes. The list is a proper listbox for screen readers.
 */
export function PlaceInput({ value, placeholder, label, onPick, onFocusField, onPreview, draft, inputId }: {
  value: Place | null; placeholder: string; label: string;
  /** `quiet`: the same address, only located better in the background; the map stays where it is */
  onPick: (p: Place | null, quiet?: boolean) => void; onFocusField?: (el: HTMLElement) => void;
  /** an address from a document: searched like typed text + Enter, so the same strict check picks it or the user chooses */
  draft?: { text: string; n: number } | null;
  inputId?: string;
  /** the one confirmed answer at the top of the list while the user is still choosing (to get its route ready) */
  onPreview?: (p: Place | null) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [text, setText] = useState(value?.label ?? '');
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Place[]>([]);
  const [hi, setHi] = useState(0);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const typed = useRef(false);
  const coord = useMemo(() => parseCoords(text), [text]);
  const enterPending = useRef(false);
  // an address filled from a document: its list opens only when the user comes to this box (several boxes fill at once)
  const fromDraft = useRef(false);
  const [needPick, setNeedPick] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const openList = () => { if (!fromDraft.current || document.activeElement === inputRef.current) setOpen(true); };
  const full = (p: Place) => (p.exact ? `${p.label}, ${p.sub}` : p.label + (p.sub ? `, ${p.sub.split(',')[0]}` : ''));
  useEffect(() => { setText(value ? full(value) : ''); }, [value]);
  useEffect(() => {
    if (!draft?.text || value) return;
    typed.current = true; enterPending.current = true; fromDraft.current = true; setNeedPick(false);
    setText(draft.text);
  }, [draft?.n]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!typed.current) return;
    setNote(null);
    const q = text.trim();
    if (coord) {
      void import('./nearCity').then((m) => m.loadTowns()).catch(() => {});
      setItems(coord.inUS ? [{ label: fmtCoords(coord.lat, coord.lon), sub: t.coords, lat: coord.lat, lon: coord.lon, coords: true }] : []);
      if (!coord.inUS) setNote(t.coordsOutside);
      setHi(0); setOpen(true);
      return;
    }
    if (q.length < 2) { setItems([]); return; }
    const ac = new AbortController();
    setBusy(true);
    void searchLive(q, ac.signal, (list, done) => {
      // already picked (Enter before the last service answered): a late answer must not open the list again
      if (ac.signal.aborted || !typed.current) return;
      setItems(list); setHi(0); openList();
      if (done) setBusy(false);
      if (done && !list.length) setNote(navigator.onLine === false ? t.offlineBanner : t.noMatches);
      const asked = !!list.length && list.some((p) => p.number || p.issues);
      const addrQ = looksLikeAddress(q);
      if (done && asked && addrQ) setNote(ambiguous(list) ? t.pickOne : !list[0].exact && !list[0].begun ? t.noExact : null);
      // one verified exact address (or, for a city, the finished list's first answer) is enough
      const sure = list.length > 0 && (addrQ ? !!list[0].exact && !ambiguous(list) : done);
      onPreview?.(sure && !list[0].coords ? list[0] : null);
      if (enterPending.current && (sure || done)) {
        enterPending.current = false;
        if (sure) void pick(list[0]);
        else if (fromDraft.current) setNeedPick(true);
      }
    }, TYPING_PAUSE_MS).finally(() => { if (!ac.signal.aborted) setBusy(false); });
    return () => { ac.abort(); setBusy(false); };
  }, [text, coord?.lat, coord?.lon]); // eslint-disable-line react-hooks/exhaustive-deps

  // the map around the suggestion that will probably be picked is fetched ahead: its building and entry are there at once
  const next = open ? items[hi] : undefined;
  useEffect(() => {
    if (!next?.number) return;
    const timer = window.setTimeout(() => void import('./tileSite').then((m) => m.warmTiles(next)).catch(() => {}), next.exact ? 0 : TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [next]);

  const refining = useRef<AbortController | null>(null);
  const current = useRef(value);
  current.current = value;
  async function pick(chosen: Place) {
    // finished by the user's own choice: now it is the address asked for
    const { begun, ...rest } = chosen;
    const p: Place = begun ? { ...rest, exact: true, issues: [] } : chosen;
    typed.current = false; fromDraft.current = false; setNeedPick(false);
    setOpen(false);
    refining.current?.abort();
    onPreview?.(null);
    if (!p.coords) {
      // the route starts at once from the geocoder's point
      current.current = p;
      onPick(p); setItems([]); setNote(null);
      await refine(p);
      return;
    }
    // the point is known: it is used at once, named by the nearest town; the name of the place there comes a little later
    const at = fmtCoords(p.lat, p.lon);
    const named = (label: string): Place => ({ label: label ? `${label} (${at})` : at, sub: '', lat: p.lat, lon: p.lon });
    const ac = new AbortController();
    refining.current = ac;
    const looked = reversePlace(p.lat, p.lon);
    const town = await import('./nearCity').then((m) => m.townPlace(p.lat, p.lon)).catch(() => null);
    if (ac.signal.aborted) return;
    const first = named(town?.label ?? '');
    setNote(null); setItems([]);
    current.current = first;
    onPick(first);
    const near = await looked;
    // changed, cleared or moved meanwhile: a late name must not bring the old point back
    if (ac.signal.aborted || current.current?.label !== first.label) return;
    if (!near) { onPick(null); setNote(t.coordsOutside); setOpen(true); return; }
    if (near.sub === 'map point') return; // the name service is down
    const better = named(near.label);
    if (better.label !== first.label) { current.current = better; onPick(better, true); }
  }

  /** The official point, the building and the truck entry on the address's street; each better answer updates the place. */
  async function refine(p: Place, quiet = false) {
    if (!p.number || !p.street) return;
    const ac = new AbortController();
    refining.current = ac;
    setBusy(true);
    // "checking the entry" lasts until the first answer; a late building is applied quietly in the background
    let checking = true;
    const doneChecking = () => { if (checking) { checking = false; trip.set((s) => ({ entryCheck: Math.max(0, s.entryCheck - 1) })); } };
    trip.set((s) => ({ entryCheck: s.entryCheck + 1 }));
    // the trip was cleared, reversed or loaded anew meanwhile: a late answer must not bring the old address back
    const still = () => !ac.signal.aborted && current.current?.label === p.label && current.current?.sub === p.sub;
    try {
      const { resolvePrecise } = await loadEntry();
      await resolvePrecise(p, ac.signal, (better) => { if (still()) { current.current = better; onPick(better, quiet); } doneChecking(); }, doneChecking);
    } catch { /* the place stays as picked */ } finally {
      doneChecking();
      if (refining.current === ac) setBusy(false);
    }
  }
  // an address saved by an older version of the page has no entry on its own street yet: look it up once, quietly
  useEffect(() => {
    if (value?.exact && value.number && value.street && !value.access?.road) void refine(value, true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // once the page is up and quiet: the first letter typed finds everything in place
  useEffect(() => { const timer = window.setTimeout(warmUp, 2000); return () => clearTimeout(timer); }, []);

  const listId = `${id}-list`;
  const showList = open && (items.length > 0 || !!note);
  return (
    <div className="placeInput">
      <input id={inputId} ref={inputRef}
        value={text} placeholder={placeholder} aria-label={label} autoComplete="off" spellCheck={false} enterKeyHint="search"
        role="combobox" aria-expanded={showList} aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={showList && items.length ? `${id}-o${hi}` : undefined}
        onChange={(e) => { fromDraft.current = false; setNeedPick(false); typed.current = true; enterPending.current = false; refining.current?.abort(); setText(e.target.value); if (!e.target.value) onPick(null); }}
        onFocus={(e) => { warmUp(); e.target.select(); onFocusField?.(e.target); if (items.length || note) setOpen(true); }}
        onBlur={() => window.setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (!open || !items.length) && typed.current && text.trim().length > 2) { e.preventDefault(); enterPending.current = true; return; }
          if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); return; }
          if (!open || !items.length) return;
          if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(items.length - 1, h + 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
          if (e.key === 'Enter') { e.preventDefault(); void pick(items[hi]); }
        }}
      />
      {busy && <span className="spin in" aria-hidden="true" />}
      {needPick && !open && <button type="button" className="linkBtn pickHint" onClick={() => { inputRef.current?.focus(); setOpen(true); }}>{note ?? t.pickOne}</button>}
      {showList && (
        <ul className="sugg" id={listId} role="listbox" aria-label={label}>
          {note && <li className="noteItem" role="presentation">{note}</li>}
          {items.map((p, i) => (
            <li key={i} id={`${id}-o${i}`} role="option" aria-selected={i === hi} className={i === hi ? 'hi' : ''}
              onMouseDown={(e) => { e.preventDefault(); void pick(p); }} onMouseEnter={() => setHi(i)}>
              <Icon name={p.coords ? 'target' : p.number ? 'building' : 'pin'} />
              <div><b>{p.label}<AccTag p={p} /></b><span>{p.sub}</span></div>
            </li>
          ))}
        </ul>
      )}
      {!open && value?.number && <AccLine p={value} busy={busy} />}
    </div>
  );
}

/** Small badge in the suggestion list: how exactly this answer locates the house. */
function AccTag({ p }: { p: Place }) {
  const { t } = useI18n();
  if (p.coords) return null;
  if (p.issues?.length) return <i className="accTag warn">{p.issues.map((x) => t.issue[x]).join(', ')}</i>;
  if (p.exact) return <i className={`accTag ${p.precision}`}>{p.precision === 'range' ? t.prec.range : t.prec[p.precision ?? 'point']}</i>;
  if (p.precision === 'street') return <i className="accTag street">{t.prec.street}</i>;
  return null;
}

/** Under the picked address: what is really known about its location. */
function AccLine({ p, busy }: { p: Place; busy: boolean }) {
  const { t } = useI18n();
  if (p.issues?.length) return <div className="accLine warn" role="status"><Icon name="warn" />{t.issueLong(p.issues.map((x) => t.issue[x]).join(', '))}</div>;
  const parts = [busy && p.precision !== 'building' ? t.findingBuilding : t.precLong[p.precision ?? 'area']];
  if (p.access?.road) parts.push(t.entryFrom(p.access.road));
  const good = p.precision === 'building' || p.precision === 'point';
  return <div className={`accLine ${p.precision ?? ''}`} role="status">{good && <Icon name="check" />}{parts.join(' · ')}</div>;
}
