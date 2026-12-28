/**
 * Optional AI reading (Google Gemini through our own /api/ai). Only when the user presses the button.
 * The AI result is compared with the on-device reading: where they differ, both are offered and the
 * field is marked "Check". Nothing is applied before "Fill in the route".
 */
import type { Appt } from '../apptTime';
import { emptyField, type Field, type Form, type FormStop, blankStop } from './fill';
import type { ReadResult } from './read';
import type { Line, Spot } from './rateCon';
import { cleanText } from '../safe';

export interface AiStop {
  type: 'pickup' | 'delivery'; name: string; address: string; date: string; timeFrom: string; timeTo: string;
  fcfs: boolean; whenText: string; ref: string; phone: string;
}
export interface AiReading {
  loadNumber: string; rate: string; miles: string; broker: string; brokerContact: string; brokerPhone: string;
  brokerEmail: string; weight: string; commodity: string; trailer: string; stops: AiStop[];
}
export type AiCode = 'signin' | 'off' | 'rate' | 'day' | 'busy' | 'size' | 'fail';
export class AiError extends Error { constructor(public code: AiCode) { super(code); } }

/** Is it worth asking the same thing again? (not when signed out, over today's limit, or too big) */
export const canRetry = (c: AiCode) => c === 'busy' || c === 'fail' || c === 'rate';

/** Base64 of all pieces together stays under this (Vercel takes 4.5 MB per request). */
export const MAX_SEND = 3_600_000;

/** The server gives up after 50 s; if even that does not come, the page stops waiting. */
export const WAIT_MS = 65_000;

async function post(body: unknown, signal?: AbortSignal, waitMs = WAIT_MS): Promise<any> {
  const ac = new AbortController();
  const stop = () => ac.abort();
  if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, waitMs);
  let r: Response, j: any;
  try {
    r = await fetch('/api/ai', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ac.signal });
    j = await r.json().catch(() => null);
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new AiError(ac.signal.aborted ? 'busy' : 'fail');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
  if (r.ok) return j;
  const err = String(j?.error ?? '');
  throw new AiError(r.status === 401 ? 'signin' : r.status === 503 ? 'off' : r.status === 413 ? 'size'
    : err === 'day' ? 'day' : err === 'busy' ? 'busy' : r.status === 429 ? 'rate' : 'fail');
}

/** Is AI connected for this person? null: not signed in / not set up (the button stays hidden). */
export async function aiStatus(signal?: AbortSignal): Promise<{ ready: boolean; leftToday: number } | null> {
  try {
    const j = await post({ task: 'status' }, signal);
    return { ready: j?.ready === true, leftToday: Number(j?.leftToday) || 0 };
  } catch { return null; }
}

/** What the server sent, checked once more before it gets into the form: known fields, short plain text, real stops only. */
export function okReading(r: any): AiReading | null {
  if (!r || !Array.isArray(r.stops)) return null;
  const s = (v: unknown, max: number) => (typeof v === 'string' ? cleanText(v, max) : '');
  return {
    loadNumber: s(r.loadNumber, 40), rate: s(r.rate, 40), miles: s(r.miles, 8).replace(/\D/g, ''), broker: s(r.broker, 120), brokerContact: s(r.brokerContact, 80),
    brokerPhone: s(r.brokerPhone, 40), brokerEmail: s(r.brokerEmail, 120), weight: s(r.weight, 40), commodity: s(r.commodity, 120), trailer: s(r.trailer, 60),
    stops: r.stops.slice(0, 12).filter((x: any) => x?.type === 'pickup' || x?.type === 'delivery').map((x: any): AiStop => ({
      type: x.type, name: s(x.name, 120), address: s(x.address, 200), date: s(x.date, 10), timeFrom: s(x.timeFrom, 5), timeTo: s(x.timeTo, 5),
      fcfs: x.fcfs === true, whenText: s(x.whenText, 120), ref: s(x.ref, 60), phone: s(x.phone, 40),
    })),
  };
}

export async function aiRead(parts: AiPart[], signal?: AbortSignal): Promise<{ reading: AiReading; leftToday: number }> {
  const j = await post({ task: 'read', parts }, signal);
  const reading = okReading(j?.reading);
  if (!reading) throw new AiError('fail');
  return { reading, leftToday: Number(j.leftToday) || 0 };
}

// ---- ask the document ----

export interface AiQuote { text: string; page: number }
export interface AiAnswer { found: boolean; answer: string; quotes: AiQuote[] }

/** Ready questions: the label is shown in the app language, the question goes to the AI in English. */
export const PRESETS = {
  lumper: 'Is lumper paid or reimbursed to the carrier? By whom, how (receipt needed?) and up to what amount?',
  detention: 'Is detention paid? After how many free hours, at what rate, and what proof is needed?',
  tonu: 'Is TONU (truck ordered not used) paid, and how much?',
  layover: 'Is layover paid, and how much?',
  late: 'Are there fines or deductions for being late, missing an appointment, or not sharing tracking?',
} as const;
export type Preset = keyof typeof PRESETS;

export async function aiAsk(parts: AiPart[], question: string, lang: string, signal?: AbortSignal): Promise<{ answer: AiAnswer; leftToday: number }> {
  const j = await post({ task: 'ask', parts, question, lang }, signal);
  const a = j?.answer;
  if (!a || typeof a.found !== 'boolean' || !Array.isArray(a.quotes)) throw new AiError('fail');
  const quotes = a.quotes.filter((q: any) => typeof q?.text === 'string').map((q: any) => ({ text: String(q.text), page: Number(q.page) || 0 }));
  return { answer: { found: a.found && quotes.length > 0, answer: String(a.answer ?? ''), quotes }, leftToday: Number(j.leftToday) || 0 };
}

// ---- ask about the load: the ETA calculation plus the attached rate confirmation ----

export interface LoadAnswer { found: boolean; answer: string; sources: ('trip' | 'document')[]; quotes: AiQuote[] }

/** Ready questions about the load (label in the app language, the question in English). "pay" needs the rate con. */
export const LOAD_PRESETS = {
  ontime: 'Will the driver make every appointment? For each stop give the arrival and the appointment, and say which stop is late and by how much.',
  rests: 'When and where will the driver take stops, the 10-hour rest or the 34-hour restart? Give the time, the mile and the nearest town.',
  pay: 'What does the rate confirmation say about pay: the rate, lumper, detention, layover, TONU and fines?',
  summary: 'Summarize this load in a few short lines: the stops with appointments and arrivals, the ETA, the rests on the way and anything important in the rate confirmation.',
} as const;
export type LoadPreset = keyof typeof LOAD_PRESETS;

export async function aiLoad(trip: unknown, parts: AiPart[] | null, question: string, lang: string, signal?: AbortSignal): Promise<{ answer: LoadAnswer; leftToday: number }> {
  const j = await post({ task: 'load', trip, ...(parts?.length ? { parts } : {}), question, lang }, signal);
  const a = j?.answer;
  if (!a || typeof a.found !== 'boolean' || typeof a.answer !== 'string') throw new AiError('fail');
  const quotes: AiQuote[] = (Array.isArray(a.quotes) ? a.quotes : []).filter((q: any) => typeof q?.text === 'string').map((q: any) => ({ text: String(q.text), page: Number(q.page) || 0 }));
  const sources = (Array.isArray(a.sources) ? a.sources : []).filter((x: unknown): x is 'trip' | 'document' => x === 'trip' || x === 'document');
  return { answer: { found: a.found && !!a.answer, answer: a.answer, sources, quotes }, leftToday: Number(j.leftToday) || 0 };
}

const words = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9$]+/g, ' ').trim();

/**
 * Where a quote stands in the document read on this device: the lines that hold it, as one box on the page.
 * null when it is not there (the AI must not be trusted blindly: such a quote is marked "not found in the text").
 * Fuzzy, because OCR text has small mistakes: at least 80% of the quote's words in a run of up to 5 lines.
 */
export function findQuote(lines: Line[], quote: string, page = 0): Spot | null {
  const want = words(quote).split(' ').filter((w) => w.length > 1);
  if (!want.length) return null;
  let best: { score: number; from: number; to: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    let seen = new Set<string>();
    for (let k = i; k < Math.min(lines.length, i + 5) && lines[k].page === lines[i].page; k++) {
      seen = new Set([...seen, ...words(lines[k].text).split(' ')]);
      const score = want.filter((w) => seen.has(w)).length / want.length + (page && lines[i].page === page ? 0.01 : 0);
      // a shorter run wins a tie: it marks the quote more exactly
      if (!best || score > best.score + 1e-9 || (score > best.score - 1e-9 && k - i < best.to - best.from)) best = { score, from: i, to: k };
      if (score >= 1) break;
    }
  }
  if (!best || best.score < 0.8) return null;
  const run = lines.slice(best.from, best.to + 1);
  const first = run[0];
  if (first.x < 0) return { page: first.page, x: first.x, y: first.y, w: first.w, h: first.h }; // text document: the line itself
  const x = Math.min(...run.map((l) => l.x)), y = Math.min(...run.map((l) => l.y));
  return { page: first.page, x, y, w: Math.max(...run.map((l) => l.x + l.w)) - x, h: Math.max(...run.map((l) => l.y + l.h)) - y };
}

// ---- message to the broker ----

export interface LetterFacts {
  kind: 'late' | 'ontime'; location: string; eta: string; dest: string; appointment: string; lateBy: string; note: string; reschedule: boolean;
}

/** Only these facts go to the AI: no document, no rate, no contacts. */
export async function aiLetter(facts: LetterFacts, signal?: AbortSignal): Promise<{ text: string; leftToday: number }> {
  const j = await post({ task: 'letter', facts }, signal);
  if (typeof j?.letter?.text !== 'string' || !j.letter.text.trim()) throw new AiError('fail');
  return { text: j.letter.text, leftToday: Number(j.leftToday) || 0 };
}

// ---- ELD screenshot ----

/** One driver as the AI copied it: times exactly as written on the screen ("6h 24m"), turned into minutes by our own code. */
export interface AiEldDriver { name: string; status: 'driving' | 'on_duty' | 'off_duty' | 'sleeper' | 'unknown'; statusTime: string; drive: string; shift: string; cycle: string }

/** The picture is redrawn as a JPEG first: nothing hidden in the file (place, device) goes along. The page reads it too, so it does not wait long. */
export async function aiEld(picture: Blob, signal?: AbortSignal): Promise<AiEldDriver[]> {
  const bmp = await createImageBitmap(picture);
  let part: AiPart;
  try { part = await drawJpeg(bmp, 2000, 0.92); } finally { bmp.close(); }
  const j = await post({ task: 'eld', parts: [part] }, signal, 26_000);
  if (!Array.isArray(j?.eld?.drivers)) throw new AiError('fail');
  const s = (v: unknown, max: number) => (typeof v === 'string' ? cleanText(v, max) : '');
  return j.eld.drivers.slice(0, 12).map((d: any): AiEldDriver => ({
    name: s(d?.name, 60), status: ['driving', 'on_duty', 'off_duty', 'sleeper'].includes(d?.status) ? d.status : 'unknown',
    statusTime: s(d?.statusTime, 20), drive: s(d?.drive, 20), shift: s(d?.shift, 20), cycle: s(d?.cycle, 20),
  }));
}

// ---- what is sent ----

export type AiPart = { text: string } | { mime: string; data: string };

function b64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function drawJpeg(src: CanvasImageSource & { width: number; height: number }, maxSide: number, quality: number): Promise<AiPart> {
  const k = Math.min(1, maxSide / Math.max(src.width, src.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(src.width * k));
  c.height = Math.max(1, Math.round(src.height * k));
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(src, 0, 0, c.width, c.height);
  const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/jpeg', quality));
  c.width = c.height = 0;
  if (!blob) throw new AiError('fail');
  return { mime: 'image/jpeg', data: b64(await blob.arrayBuffer()) };
}

function loadImg(url: string): Promise<HTMLImageElement> {
  return new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new AiError('fail')); i.src = url; });
}

const size = (parts: AiPart[]) => parts.reduce((n, p) => n + ('data' in p ? p.data.length : p.text.length), 0);

/**
 * The pieces to send: text documents as text; a PDF as it is when small enough; pictures (and big PDFs,
 * through the page pictures already made on this device) as JPEG, made smaller until they fit.
 */
export async function aiParts(src: { files?: File[]; text?: string }, doc: ReadResult): Promise<AiPart[]> {
  const asText = (): AiPart[] => [{ text: doc.lines.map((l) => l.text).join('\n').slice(0, 200_000) }];
  if (src.text !== undefined || doc.kinds.every((k) => k === 'text' || k === 'docx')) return asText();
  const files = src.files ?? [];
  for (const [maxSide, q] of [[2200, 0.85], [1700, 0.75], [1300, 0.65]] as const) {
    const parts: AiPart[] = [];
    for (const [i, f] of files.entries()) {
      const kind = doc.kinds[i];
      if (kind === 'pdf' && f.size <= MAX_SEND * 0.7 && maxSide === 2200) parts.push({ mime: 'application/pdf', data: b64(await f.arrayBuffer()) });
      else if (kind === 'pdf') {
        // big PDF: the page pictures made while reading on this device
        for (const p of doc.pages.filter(Boolean)) parts.push(await drawJpeg(await loadImg(p.url), maxSide, q));
      } else if (kind === 'image') {
        const bmp = await createImageBitmap(f);
        try { parts.push(await drawJpeg(bmp, maxSide, q)); } finally { bmp.close(); }
      } else if (kind === 'text' || kind === 'docx') parts.push(...asText());
    }
    if (parts.length && parts.length <= 10 && size(parts) <= MAX_SEND) return parts;
  }
  throw new AiError('size');
}

// ---- from the AI answer to the review form ----

const fld = (v: string): Field => (v ? { value: v, sure: true } : emptyField());
const p2 = (n: number) => String(n).padStart(2, '0');

export function apptFromAi(s: AiStop): Appt | undefined {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.date);
  const tm = (x: string) => { const m = /^(\d{2}):(\d{2})$/.exec(x); return m ? { h: +m[1], mi: +m[2] } : null; };
  const from = tm(s.timeFrom), to = tm(s.timeTo);
  if (!d && !from && !s.fcfs) return undefined;
  return { date: d ? { y: +d[1], mo: +d[2], d: +d[3] } : null, from, to: from ? to : null, fcfs: s.fcfs, text: whenText(s) };
}
function whenText(s: AiStop): string {
  if (s.whenText) return s.whenText;
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.date);
  const date = d ? `${d[2]}/${d[3]}/${d[1]}` : '';
  const time = s.timeFrom ? (s.timeTo ? `${s.timeFrom}-${s.timeTo}` : s.timeFrom) : s.fcfs ? 'FCFS' : '';
  return [date, time].filter(Boolean).join(' ');
}

export function formFromAi(r: AiReading): Form {
  return {
    load: fld(r.loadNumber), rate: fld(r.rate), brokerMiles: fld(r.miles), broker: fld(r.broker), contact: fld(r.brokerContact),
    phone: fld(r.brokerPhone), email: fld(r.brokerEmail), weight: fld(r.weight), commodity: fld(r.commodity), trailer: fld(r.trailer),
    stops: r.stops.map((s): FormStop => {
      const appt = apptFromAi(s);
      return { ...blankStop(s.type), name: fld(s.name), address: fld(s.address), when: fld(appt?.text ?? whenText(s)), ref: fld(s.ref), phone: fld(s.phone), appt };
    }),
  };
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

/** One field: the AI value first; if the device read something else, both are offered and marked "Check". */
export function mergeField(ai: Field, dev: Field): Field {
  if (!ai.value) return dev;
  if (!dev.value) return { ...ai, sure: true };
  if (norm(ai.value) === norm(dev.value)) return { value: ai.value, sure: true, at: dev.at };
  return { value: ai.value, sure: false, at: dev.at, options: [ai.value, dev.value] };
}

export function mergeForms(ai: Form, dev: Form): Form {
  const keys = ['load', 'rate', 'brokerMiles', 'broker', 'contact', 'phone', 'email', 'weight', 'commodity', 'trailer'] as const;
  const out = { ...ai } as Form;
  for (const k of keys) out[k] = mergeField(ai[k], dev[k]);
  const sameShape = ai.stops.length === dev.stops.length && ai.stops.every((s, i) => s.kind === dev.stops[i].kind);
  out.stops = !ai.stops.length ? dev.stops : ai.stops.map((s, i) => {
    if (!sameShape) return s;
    const d = dev.stops[i];
    const when = mergeField(s.when, d.when);
    return {
      ...s, name: mergeField(s.name, d.name), address: mergeField(s.address, d.address), when, ref: mergeField(s.ref, d.ref),
      phone: mergeField(s.phone, d.phone), appt: s.appt ?? d.appt,
    };
  });
  return out;
}
