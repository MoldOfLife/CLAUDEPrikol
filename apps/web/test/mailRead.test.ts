import { describe, expect, it } from 'vitest';
// @ts-ignore plain JS module
import { asksOf, cleanSubject, htmlLines, isAsk, numbersIn, parseWall, peopleFrom, personFrom, readChain, splitFoot, textLines, unroll, wayIn } from '../../../api/_lib/mailread.mjs';

const text = (l: { s: string }[]) => l.map((x) => x.s).join('\n');
const ME = 'night@ourcarrier.example', NOW = Date.UTC(2026, 11, 31, 8, 30);
const at = (h: number, m = 0) => Date.UTC(2026, 11, 31, h, m);
let n = 0;
const msg = (o: any) => ({ id: `m${++n}`, date: '', to: [{ n: '', a: ME }], subject: 'Load #70000008 // Order #S100008', snip: '', lines: null, unread: false, auto: false, ...o });

describe('the text of a letter', () => {
  it('HTML becomes the lines a person sees: no styles, scripts, hidden text or pictures', () => {
    const l = htmlLines('<html><head><title>x</title><style>p{color:red}</style></head><body><div style="display:none">preheader <b>trick</b></div><p>Hi&nbsp;team,</p><p>ETA&#63; &lt;b&gt; <img src="https://spy.example/p.gif" alt="x"></p><script>alert(1)</script><ul><li>POD</li><li>BOL</li></ul></body></html>');
    expect(text(l)).toBe('Hi team,\n\nETA? <b>\n• POD\n• BOL');
  });
  it('an Outlook letter keeps its lines together and its empty lines apart', () => {
    const l = htmlLines('<p class="MsoNormal">Hello,<o:p></o:p></p><p class="MsoNormal"><o:p>&nbsp;</o:p></p><p class="MsoNormal">Any update?</p><p class="MsoNormal">Thanks</p>');
    expect(text(l)).toBe('Hello,\n\nAny update?\nThanks');
  });
  it('a broken letter does not hang the reader', () => {
    const t = performance.now();
    htmlLines('<a href="'.repeat(60_000)); htmlLines('<'.repeat(600_000)); htmlLines("<b '".repeat(100_000)); htmlLines('<style>'.repeat(50_000));
    unroll(textLines('> '.repeat(200_000))); unroll(textLines('From: a\n'.repeat(5000))); unroll(textLines(`On ${'a '.repeat(300_000)}`)); isAsk('please let me know if '.repeat(20_000)); splitFoot(['this email '.repeat(50_000)]);
    wayIn('PU Aa Aa Aa '.repeat(20_000)); numbersIn('load number '.repeat(50_000)); cleanSubject('re: '.repeat(50_000)); peopleFrom('"a, '.repeat(50_000));
    expect(performance.now() - t).toBeLessThan(2500);
  });
  it('plain text: the marks of a quote are its depth, cut lines are joined', () => {
    const l = textLines(`${'Driver is about two hours away from the receiver in Dallas and'}\nwill call when he is there.\n> old\n>> older`);
    expect(l).toEqual([{ q: 0, s: 'Driver is about two hours away from the receiver in Dallas and will call when he is there.' }, { q: 1, s: 'old' }, { q: 2, s: 'older' }]);
  });
  it('the signature, the small print and the warning on top are kept apart', () => {
    const r = splitFoot(['CAUTION: This email originated from outside the organization.', '', 'Any update on this one?', '', 'Thank you,', 'Dana Whitfield', 'Carrier Rep | 555-0100', 'This email is confidential and intended only for the addressee. Please notify the sender?']);
    expect(r.text).toBe('Any update on this one?\n\nThank you,');
    expect(r.foot).toContain('Dana Whitfield');
    // "Thanks" in the middle is not the end when a question follows
    expect(splitFoot(['Thanks!', 'Can you also send the POD?']).text).toContain('POD');
  });
});

describe('people and dates in quotes', () => {
  it('names and addresses', () => {
    expect(personFrom('"Whitfield, Dana" <Dana@X.example>')).toEqual({ n: 'Dana Whitfield', a: 'dana@x.example' });
    expect(personFrom('dana@x.example')).toEqual({ n: '', a: 'dana@x.example' });
    expect(peopleFrom('"Doe, John" <j@x.example>, Night <n@y.example>').map((p: any) => p.a)).toEqual(['j@x.example', 'n@y.example']);
  });
  it.each([
    ['Mon, Dec 28, 2026 at 3:14 PM', 28, 15, 14, null], ['Monday, December 28, 2026 3:14 PM', 28, 15, 14, null], ['Mon, 28 Dec 2026 15:14:05 -0600', 28, 15, 14, -360],
    ['Dec 28, 2026, at 12:05 AM CST', 28, 0, 5, -360], ['12/28/2026 3:14 PM', 28, 15, 14, null], ['28 дек. 2026 г. в 15:14', 28, 15, 14, null], ['28 dec. 2026 la 15:14', 28, 15, 14, null], ['2026-12-28 15:14', 28, 15, 14, null],
  ])('%s', (s, d, h, m, off) => { expect(parseWall(s)).toEqual({ wall: Date.UTC(2026, 11, d as number, h as number, m as number), off }); });
  it('no date is not a date', () => { expect(parseWall('Load 70000008 for 25/99/2026')).toBeNull(); expect(parseWall('hello')).toBeNull(); });
});

describe('quotes become messages again', () => {
  const kinds: [string, string][] = [
    ['Gmail', 'New one\n\nOn Mon, Dec 28, 2026 at 3:14\u202fPM Dana Whitfield <dana@broker.example>\nwrote:\n\n> Where is the driver?\n>\n> On Mon, Dec 28, 2026 at 1:00 PM Al Roe <al@broker.example> wrote:\n>> Loaded'],
    ['Outlook', 'New one\n\n________________________________\nFrom: Dana Whitfield <dana@broker.example>\nSent: Monday, December 28, 2026 3:14 PM\nTo: Al Roe <al@broker.example>;\n  Night <night@ourcarrier.example>\nSubject: RE: Load\n\nWhere is the driver?\n\n-----Original Message-----\nFrom: Al Roe <al@broker.example>\nSent: Monday, December 28, 2026 1:00 PM\nTo: Dana Whitfield\nSubject: Load\n\nLoaded'],
    ['bold Outlook', 'New one\n\n*From:* Dana Whitfield <dana@broker.example>\n*Sent:* Monday, December 28, 2026 3:14 PM\n*To:* Al Roe\n*Subject:* RE: Load\n\nWhere is the driver?\n\nOn 12/28/2026 1:00 PM, Al Roe <al@broker.example> wrote:\nLoaded'],
    ['forwarded', 'New one\n\n---------- Forwarded message ---------\nFrom: Dana Whitfield <dana@broker.example>\nDate: Mon, Dec 28, 2026 at 3:14 PM\nSubject: Load\nTo: <al@broker.example>\n\nWhere is the driver?\n\nпн, 28 дек. 2026 г. в 13:00, Al Roe <al@broker.example>:\n> Loaded'],
  ];
  it.each(kinds)('%s', (_k, s) => {
    const u = unroll(textLines(s));
    expect(u.map((x: any) => x.lines.join('\n'))).toEqual(['New one', 'Where is the driver?', 'Loaded']);
    expect(u.slice(1).map((x: any) => [x.who.a, new Date(x.when.wall).toISOString().slice(0, 16)])).toEqual([['dana@broker.example', '2026-12-28T15:14'], ['al@broker.example', '2026-12-28T13:00']]);
  });
  it('the same from HTML with nested blockquotes', () => {
    const u = unroll(htmlLines('<div dir="ltr">New one</div><br><div class="gmail_quote"><div class="gmail_attr">On Mon, Dec 28, 2026 at 3:14&#8239;PM Dana Whitfield &lt;<a href="mailto:dana@broker.example">dana@broker.example</a>&gt; wrote:<br></div><blockquote><div>Where is the driver?</div><div>From: Al Roe &lt;al@broker.example&gt;<br><b>Sent:</b> Monday, December 28, 2026 1:00 PM<br><b>To:</b> Dana<br><b>Subject:</b> Load</div><p class="MsoNormal">Loaded</p></blockquote></div>'));
    expect(u.map((x: any) => x.lines.join('\n'))).toEqual(['New one', 'Where is the driver?', 'Loaded']);
  });
  it('an answer under the quote stays with the one who answered', () => {
    const u = unroll(textLines('On Mon, Dec 28, 2026 at 3:14 PM Dana <dana@broker.example> wrote:\n> ETA?\n\n6 AM'));
    expect(u.map((x: any) => x.lines.join('|'))).toEqual(['6 AM', 'ETA?']);
  });
  it('ordinary words are not taken for a quote', () => {
    expect(unroll(textLines('From: Joliet, IL\nTo: Dallas, TX\nOn time.\nOn Monday Dana wrote:\nhi'))).toHaveLength(1);
  });
});

describe('what is asked', () => {
  it.each([
    ['Any update on this one?', ['status']], ['Please provide an ETA for tomorrow.', ['eta']], ['pls advise on POD', ['pod']], ['We still need the signed BOL.', ['pod', 'bol']], ['Can you have the driver accept MacroPoint?', ['track']],
    ['Need driver name and phone number asap', ['driver']], ['Is he still good for the 8:00 AM appointment?', ['eta', 'appt']], ['Send in and out times', ['times']], ['ETA?', ['eta']], ['Подскажите, где водитель', ['where']],
  ])('%s', (s, k) => { expect(asksOf(s)).toEqual([{ s, k }]); });
  it.each(['Please let me know if you have any questions.', 'Rate confirmation is attached.', 'Please see attached.', 'Thank you for the update!', 'Driver is empty.', 'If you need anything else, call us at 555-0100.', 'Hope you are doing well.', 'Please note the receiver closes at 5.', 'How are you doing?', 'Got it, thanks.', 'POD attached.', 'ETA 6 AM.', 'Location updates stopped.'])('not a request: %s', (s) => { expect(asksOf(s)).toEqual([]); });
  it('takes the list after a colon along', () => {
    expect(asksOf('Hi,\nPlease send the following:\n- Driver name\n- Trailer number\n\nThank you')).toEqual([{ s: 'Please send the following: Driver name; Trailer number', k: ['driver'] }]);
  });
});

describe('the load', () => {
  it('numbers', () => {
    expect(numbersIn('Load #70000008 // Order #S100008 // Truck 400008 Doe, John // Trailer W10008')).toEqual({ load: ['70000008'], order: ['S100008'], truck: ['400008'], trailer: ['W10008'] });
    expect(numbersIn('Load needs an update, order now, 24/7')).toEqual({});
  });
  it('the way only when both ends are said', () => {
    expect(wayIn('Joliet, IL to Dallas, TX')).toEqual(['Joliet, IL', 'Dallas, TX']);
    expect(wayIn('Pickup: ACME, 1 Main St, North Platte, NE 69101\nDelivery: Foo, DENVER, CO 80014')).toEqual(['North Platte, NE', 'Denver, CO']);
    expect(wayIn('Update from the driver in Springfield, IL. Delivery Dallas, TX')).toBeNull();
    expect(wayIn('call me in a bit, OK')).toBeNull();
  });
  it('subject without Re: and Fwd:', () => { expect(cleanSubject('RE: FW: [EXTERNAL] Load #1')).toBe('Load #1'); expect(cleanSubject('Reefer alarm')).toBe('Reefer alarm'); });
});

describe('the whole chain', () => {
  const dana = { n: 'Dana Whitfield', a: 'dana@broker.example' }, day = { n: 'Day Desk', a: 'day@ourcarrier.example' };
  it('added to an old chain: the quotes are messages with their dates, the newest request is on top of all', () => {
    const lines = textLines('Adding the night team.\nPlease send an updated ETA for the 8:00 appointment.\n\nThanks,\nDana\n\nOn Wed, Dec 30, 2026 at 4:10 PM Day Desk <day@ourcarrier.example> wrote:\n> Loaded, rolling.\n>\n> On Wed, Dec 30, 2026 at 2:00 PM Dana Whitfield <dana@broker.example> wrote:\n>> Did he check in?');
    const r = readChain([msg({ t: at(7, 50), date: 'Thu, 31 Dec 2026 01:50:00 -0600', from: dana, lines, unread: true })], ME, new Set(), NOW);
    expect(r.chain.map((e: any) => [e.n, e.text, !!e.real])).toEqual([['Dana Whitfield', 'Did he check in?', false], ['Day Desk', 'Loaded, rolling.', false], ['Dana Whitfield', 'Adding the night team.\nPlease send an updated ETA for the 8:00 appointment.\n\nThanks,', true]]);
    // Dana's own clock is known from the letter: 4:10 PM in Chicago; the clock of Day Desk is not
    expect(r.chain[1]).toMatchObject({ t: Date.UTC(2026, 11, 30, 22, 10), wall: null, us: true });
    expect(r.chain[0].wall).toBe(Date.UTC(2026, 11, 30, 14, 0));
    expect(r.added).toEqual({ t: at(7, 50), n: 2 });
    expect(r.asks.map((x: any) => x.s)).toEqual(['Please send an updated ETA for the 8:00 appointment.']); // the check-in was answered by the day shift
    expect(r.wait).toBe(at(7, 50));
  });
  it('asked before I was added and never answered: it still waits, from the minute I got it', () => {
    const lines = textLines('+ night team\n\nFrom: Dana Whitfield <dana@broker.example>\nSent: Wednesday, December 30, 2026 11:00 PM\nTo: Al\nSubject: Load\n\nWhere is the driver?');
    const r = readChain([msg({ t: at(8), from: { n: 'Al Roe', a: 'al@broker.example' }, lines })], ME, new Set(), NOW);
    expect(r.asks[0]).toMatchObject({ s: 'Where is the driver?', n: 'Dana Whitfield', since: at(8) });
    expect(r.wait).toBe(at(8));
  });
  it('a quote of a message that is in the mailbox is not shown twice', () => {
    const q = 'On Thu, Dec 31, 2026 at 9:00 AM Dana Whitfield <dana@broker.example> wrote:\n> ETA?';
    const r = readChain([
      msg({ t: at(7), date: 'x -0600', from: dana, lines: textLines('ETA?') }),
      msg({ t: at(7, 5), date: 'x +0200', from: { n: 'Night', a: ME }, to: [dana], lines: textLines(`6 AM\n\n${q}`) }),
      msg({ t: at(7, 9), date: 'x -0600', from: dana, lines: textLines(`Thank you!\n\nOn Thu, Dec 31, 2026 at 1:05 AM Night <${ME}> wrote:\n> 6 AM\n>\n> ${q.replace(/\n/g, '\n> ')}`) }),
    ], ME, new Set(), NOW);
    expect(r.chain.map((e: any) => e.text)).toEqual(['ETA?', '6 AM', 'Thank you!']);
    expect(r.wait).toBe(0); expect(r.added).toBeNull();
  });
  it('who waits: answered by a colleague = no; a note inside the team = still yes; older than a day = no', () => {
    const ask = msg({ t: at(7), from: dana, lines: textLines('Can you send the POD?') });
    expect(readChain([ask], ME, new Set(), NOW).wait).toBe(at(7));
    expect(readChain([ask, msg({ t: at(8), from: day, to: [dana], lines: textLines('Attached') })], ME, new Set(), NOW).wait).toBe(0);
    expect(readChain([ask, msg({ t: at(8), from: day, to: [{ n: '', a: ME }], lines: textLines('fyi') })], ME, new Set(), NOW).wait).toBe(at(7));
    expect(readChain([ask], ME, new Set(), NOW + 86_400_000).wait).toBe(0);
  });
  it('a request in the subject counts until somebody answered', () => {
    const s = 'URGENT: ETA / Check Call Needed - Load #70000008 (Pickup Today)', a = msg({ t: at(8), from: dana, subject: s, lines: textLines('Load 70000008') });
    expect(readChain([a], ME, new Set(), NOW).asks[0].k).toEqual(['eta', 'where']);
    expect(readChain([a, msg({ t: at(8, 5), from: { n: '', a: ME }, to: [dana], subject: `Re: ${s}`, lines: textLines('6 AM') }), msg({ t: at(8, 9), from: dana, subject: `Re: ${s}`, lines: textLines('Thank you') })], ME, new Set(), NOW).wait).toBe(0);
  });
  it('a newsletter never waits, a breakdown is seen and ends when it is fixed', () => {
    expect(readChain([msg({ t: at(8), from: { n: '', a: 'news@shop.example' }, subject: 'Sale', auto: true, lines: textLines('Can you believe it? Please confirm your address') })], ME, new Set(), NOW).wait).toBe(0);
    const flat = { t: at(8), from: day, subject: 'Order P100012 // Truck 408 // Roe, Richard // Flat tire // Springfield, IL' };
    expect(readChain([msg({ ...flat, lines: textLines('On the shoulder') })], ME, new Set(), NOW).kind).toBe('bad');
    expect(readChain([msg({ ...flat, lines: textLines('Tire replaced, rolling again') })], ME, new Set(), NOW).kind).toBe('load');
    expect(readChain([msg({ t: at(8), from: dana, lines: textLines('In case of breakdown call us') })], ME, new Set(), NOW).kind).not.toBe('bad');
  });
  it('a notice to everybody asks for no answer, a question does', () => {
    const o = { t: at(8), from: { n: 'Office', a: 'office@ourcarrier.example' }, subject: 'Parking' };
    expect(readChain([msg({ ...o, lines: textLines('Please park along the north fence.') })], ME, new Set(), NOW).wait).toBe(0);
    expect(readChain([msg({ ...o, lines: textLines('Who is working on Monday?') })], ME, new Set(), NOW).wait).toBe(at(8));
  });
  it('people of a public mail service are not colleagues', () => {
    const r = readChain([msg({ t: at(8), from: { n: 'A', a: 'a@gmail.com' }, to: [{ n: '', a: 'me@gmail.com' }], lines: textLines('ETA?') })], 'me@gmail.com', new Set(), NOW);
    expect(r.wait).toBe(at(8));
  });
});
