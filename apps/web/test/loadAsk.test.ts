import { describe, expect, it } from 'vitest';
import type { Arrival, EtaResult, Segment } from '@hos/engine';
// @ts-ignore plain JS modules
import { authConfig, seal } from '../../../api/_lib/auth.mjs';
// @ts-ignore plain JS modules
import { makeGate } from '../../../api/ai.mjs';
// @ts-ignore plain JS modules
import { checkTrip, cleanLoadAnswer } from '../../../api/_lib/gemini.mjs';
import { checkAppointments } from '../src/apptCheck';
import type { Appt } from '../src/apptTime';
import type { RouteStop } from '../src/share';
import { durEn, noCoords, tripFacts } from '../src/tripFacts';
import { localDates } from '../src/localDates';

// ---- the trip facts made on the device ----

const appt = (d: number, from: [number, number], to: [number, number] | null): Appt =>
  ({ date: { y: 2026, mo: 12, d }, from: { h: from[0], mi: from[1] }, to: to ? { h: to[0], mi: to[1] } : null, fcfs: false, text: '' });
const utc = (d: number, h: number, mi = 0) => Date.UTC(2026, 11, d, h, mi);
const placed: RouteStop[] = [
  { id: 'pu', kind: 'pickup', dwellMin: 60, place: { label: 'Dallas', sub: 'Texas', lat: 32.78, lon: -96.8 }, info: { name: 'Acme DC', ref: 'PU 5521', appt: appt(28, [8, 0], [12, 0]) } },
  { id: 'del', kind: 'delivery', dwellMin: 60, place: { label: 'Kingman (35.18800, -114.05300)', sub: 'Arizona', lat: 35.188, lon: -114.053 }, info: { appt: appt(29, [9, 0], null) } },
];
const seg = (type: Segment['type'], startMs: number, minutes: number, miles: number, from: number, toGo: number): Segment =>
  ({ type, startMs, endMs: startMs + minutes * 60_000, minutes, miles, milesFromStart: from, milesToGo: toGo });
const arrivals: Arrival[] = [
  { atMile: 300, arriveMs: utc(28, 15), departMs: utc(28, 16), kind: 'pickup', final: false },
  { atMile: 1100, arriveMs: utc(29, 18, 10), departMs: null, kind: 'delivery', final: true },
];
const r = {
  etaMs: utc(29, 18, 10), speedMph: 55, totalMin: 1800, drivingMin: 1200, stopMin: 30, restMin: 600, workMin: 60, trafficMin: 0,
  needsRest: true, needsReset: true, needsRestart: false, resumeAtMs: null, milesBeforeRest: 600,
  segments: [seg('drive', utc(28, 10), 300, 300, 0, 1100), seg('work', utc(28, 15), 60, 0, 300, 800), seg('reset', utc(28, 23), 600, 0, 600, 500)],
  arrivals,
} as EtaResult;

describe('ask Gemini about the load: the trip facts', () => {
  const facts = tripFacts({
    r, checks: checkAppointments(placed, arrivals), placed, tz: 'America/Chicago', nowMs: utc(28, 4),
    truck: 'Kingman (35.18800, -114.05300)', hours: 'The driver is driving now', verdict: 'Late by 3 h 10 min',
    load: { number: 'L-77', rate: '$2,450' }, notes: ['note'], near: (mile) => (mile === 600 ? 'in Amarillo, TX' : ''),
  });

  it('no coordinates leave the device: places are names only', () => {
    const all = JSON.stringify(facts);
    expect(all).not.toMatch(/35\.18|114\.05|32\.78|96\.8/);
    expect(facts.truck).toBe('Kingman');
    expect(facts.stops[1].place).toBe('Kingman, Arizona');
    expect(noCoords('Rachel\'s Kitchen (36.17000, -115.14000)')).toBe('Rachel\'s Kitchen');
  });

  it('each stop: place, appointment, arrival and the check, in English', () => {
    expect(facts.stops[0]).toMatchObject({ kind: 'pickup', place: 'Acme DC — Dallas, Texas (ref PU 5521)', check: 'on time, 3 h to spare' });
    expect(facts.stops[0].appointment.replace(/\s/g, ' ')).toBe('window Mon, Dec 28, 8:00 AM CST – Mon, Dec 28, 12:00 PM CST');
    expect(facts.stops[0].arrive).toBe('Mon, Dec 28, 9:00 AM CST');
    expect(facts.stops[1].check).toBe('LATE by 2 h 10 min');
    expect(facts.eta).toBe('Tue, Dec 29, 12:10 PM CST');
    expect(facts.load).toMatchObject({ number: 'L-77', rate: '$2,450' });
  });

  it('the HOS plan line by line; rests say the nearest town', () => {
    expect(facts.plan[0]).toBe('Mon, Dec 28, 4:00 AM CST: Driving 5:00, 300 mi (mile 0 → 300)');
    expect(facts.plan[2]).toMatch(/10-hour rest \(reset\) 10:00 at mile 600 \(in Amarillo, TX\), 500 mi to go$/);
    expect(facts.totals).toMatch(/^1,100 mi|^300 mi/);
    expect(durEn(125)).toBe('2 h 05 min');
  });
});

describe('dates in the answers follow the language of the page', () => {
  const en = 'Rest from Sat, Dec 26, 9:34 PM PST, ETA Sun, Dec 27, 12:05 AM PST.';
  it('Russian and Romanian: day, month and 24-hour clock, the time zone stays', () => {
    expect(localDates(en, 'ru-RU')).toBe('Rest from сб, 26 дек., 21:34 PST, ETA вс, 27 дек., 0:05 PST.');
    expect(localDates(en, 'ro-RO')).toMatch(/^Rest from sâm\., 26 dec\., 21:34 PST, ETA dum\., 27 dec\., 0:05 PST\.$/);
    expect(localDates('at 12:30 PM, ratio 9:75, 14:00', 'ru-RU')).toBe('at 12:30, ratio 9:75, 14:00');
  });
  it('English and a message to the broker stay as they are', () => {
    expect(localDates(en, 'en-US')).toBe(en);
    expect(localDates(`Hello team,\n\n${en}`, 'ru-RU')).toBe(`Hello team,\n\n${en}`);
  });
});

// ---- the server: checks what the page sent, and what Gemini answered ----

const ORIGIN = 'https://hos.example.com';
const ENV = {
  GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 's', AUTH_SECRET: 'x'.repeat(40), AUTH_ORIGIN: ORIGIN,
  ALLOWED_EMAILS: 'disp1@example.com', GEMINI_API_KEY: 'test-gemini-key',
};
const NOW = 1_800_000_000_000;
const session = `__Host-hos_s=${seal({ e: 'disp1@example.com', x: NOW + 1e9 }, authConfig(ENV).secret)}`;
const own = { 'sec-fetch-site': 'same-origin', origin: ORIGIN, 'content-type': 'application/json', cookie: session };
function mkRes() {
  return {
    statusCode: 0, body: '', headers: {} as Record<string, any>,
    setHeader(k: string, v: any) { this.headers[k.toLowerCase()] = v; },
    end(b?: string) { this.body = b ?? ''; },
    json() { return JSON.parse(this.body); },
  };
}
function fakeGemini(answer: unknown) {
  const calls: { url: string; init: any }[] = [];
  const f = async (url: string, init: any) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ status: 'completed', steps: [{ type: 'model_output', content: [{ text: JSON.stringify(answer) }] }] }) };
  };
  return { f, calls };
}
const call = async (gate: any, body: unknown) => {
  const res = mkRes();
  await gate({ method: 'POST', headers: own, body, socket: { remoteAddress: '10.0.0.9' } }, res, NOW);
  return res;
};
const TRIP = { eta: 'Tue, Dec 29, 12:10 PM CST', stops: [{ kind: 'delivery', place: 'Kingman, Arizona', check: 'LATE by 2 h 10 min' }], plan: ['x'] };
const pdfPart = { mime: 'application/pdf', data: Buffer.from('%PDF-1.4 test').toString('base64') };

describe('ask Gemini about the load: server', () => {
  it('sends the trip (and the rate con if attached) with the question; the answer comes back checked', async () => {
    const g = fakeGemini({ found: true, answer: 'Опоздание на 2 ч 10 мин в Kingman.', sources: ['trip'], quotes: [] });
    const res = await call(makeGate(ENV, g.f), { task: 'load', trip: TRIP, question: 'Почему опаздываем?', lang: 'ru' });
    expect(res.statusCode).toBe(200);
    expect(res.json().answer).toEqual({ found: true, answer: 'Опоздание на 2 ч 10 мин в Kingman.', sources: ['trip'], quotes: [] });
    const sent = JSON.parse(g.calls[0].init.body);
    expect(sent.store).toBe(false);
    expect(JSON.stringify(sent.input)).toContain('TRIP: ');
    expect(JSON.stringify(sent.input)).toContain('Почему опаздываем?');
    expect(sent.system_instruction).toMatch(/only authority/);
    expect(sent.system_instruction).toMatch(/Russian/);

    const g2 = fakeGemini({ found: true, answer: 'Detention $50/h after 2 h.', sources: ['document'], quotes: [{ text: 'Detention $50/hr after 2 hours.', page: 1 }] });
    const res2 = await call(makeGate(ENV, g2.f), { task: 'load', trip: TRIP, parts: [pdfPart], question: 'detention?' });
    expect(res2.json().answer).toMatchObject({ found: true, sources: ['document'], quotes: [{ page: 1 }] });
    expect(JSON.stringify(JSON.parse(g2.calls[0].init.body).input)).toContain('application/pdf');
  });

  it('a broken request is refused before Google is called, and costs no daily use', async () => {
    const g = fakeGemini({});
    const gate = makeGate(ENV, g.f);
    expect((await call(gate, { task: 'load', question: 'why?' })).statusCode).toBe(400); // no trip
    expect((await call(gate, { task: 'load', trip: { eta: 'x', stops: [] }, question: 'why?' })).statusCode).toBe(400); // no stops
    expect((await call(gate, { task: 'load', trip: TRIP })).statusCode).toBe(400); // no question
    expect((await call(gate, { task: 'load', trip: TRIP, parts: [{ mime: 'text/html', data: 'AA==' }], question: 'why?' })).statusCode).toBe(400); // bad document
    expect(g.calls.length).toBe(0);
  });

  it('only known trip fields go on, as short plain text; lists are capped', () => {
    const t = checkTrip({ ...TRIP, secret: 'x', truck: 'A\u202eB', plan: Array.from({ length: 200 }, (_, i) => `line ${i}`), stops: [{ ...TRIP.stops[0], kind: 'evil', extra: 1 }] });
    expect(t).not.toHaveProperty('secret');
    expect(t.truck).toBe('A B');
    expect(t.plan).toHaveLength(80);
    expect(t.stops[0]).not.toHaveProperty('extra');
    expect(t.stops[0].kind).toBe('delivery');
    expect(checkTrip([])).toBeNull();
    expect(checkTrip('trip')).toBeNull();
  });

  it('anything taken from the rate con needs a quote; the calculation needs none', () => {
    expect(cleanLoadAnswer({ found: true, answer: 'Lumper is paid.', sources: ['document'], quotes: [] }, true).found).toBe(false);
    expect(cleanLoadAnswer({ found: true, answer: 'ETA 12:10 PM.', sources: ['trip'], quotes: [] }, true)).toMatchObject({ found: true, sources: ['trip'] });
    // no document attached: quotes are dropped, never shown as if from a document
    expect(cleanLoadAnswer({ found: true, answer: 'ETA 12:10 PM.', sources: ['trip', 'document'], quotes: [{ text: 'made up', page: 1 }] }, false))
      .toMatchObject({ found: true, sources: ['trip'], quotes: [] });
    expect(cleanLoadAnswer({ found: false, answer: 'x', sources: [], quotes: [] }, true).found).toBe(false);
    // several lines stay, markdown goes
    expect(cleanLoadAnswer({ found: true, answer: '**Hello team,**\n\nThe driver is late.', sources: ['trip'], quotes: [] }).answer).toBe('Hello team,\n\nThe driver is late.');
  });
});
