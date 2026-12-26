/**
 * Optional AI reading (Google Gemini through our own /api/ai). Only when the user presses the button.
 * The AI result is compared with the on-device reading: where they differ, both are offered and the
 * field is marked "Check". Nothing is applied before "Fill in the route".
 */
import type { Appt } from '../apptTime';
import { emptyField, type Field, type Form, type FormStop, blankStop } from './fill';
import type { ReadResult } from './read';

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

/** Base64 of all pieces together stays under this (Vercel takes 4.5 MB per request). */
export const MAX_SEND = 3_600_000;

async function post(body: unknown, signal?: AbortSignal): Promise<any> {
  let r: Response;
  try {
    r = await fetch('/api/ai', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new AiError('fail');
  }
  const j = await r.json().catch(() => null);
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

export async function aiRead(parts: AiPart[], signal?: AbortSignal): Promise<{ reading: AiReading; leftToday: number }> {
  const j = await post({ task: 'read', parts }, signal);
  if (!j?.reading || !Array.isArray(j.reading.stops)) throw new AiError('fail');
  return { reading: j.reading as AiReading, leftToday: Number(j.leftToday) || 0 };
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
