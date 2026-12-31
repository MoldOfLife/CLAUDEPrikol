/**
 * Reading a chain of mails the way a tired dispatcher needs it (plain data, no I/O, no AI: a mail never leaves for one).
 *
 * People are often added to a chain that is days old. Then the mailbox holds one message, and everything before it is
 * quoted inside. So the quotes are taken apart into the messages they were ("unroll"), put in order by date together
 * with the real ones, and everything asked since our side last answered is listed: who asks, when, in what words.
 *
 * Only text comes out of here. The page shows it as text, so nothing in a mail can become markup, load a picture
 * or tell the sender that it was opened.
 */

/** @typedef {{ q: number, s: string }} Line  q: how deep in quotes the line stands */
/** @typedef {{ n: string, a: string }} Person  name and address (either may be empty) */

const MAX_TEXT = 700_000, MAX_LINES = 6000;

// ---- text of a mail ----

const ENTITY = /** @type {Record<string, string>} */ ({
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ', zwnj: '', zwj: '', shy: '', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', sbquo: '‚', bdquo: '„',
  laquo: '«', raquo: '»', hellip: '…', bull: '•', middot: '·', copy: '©', reg: '®', trade: '™', deg: '°', times: '×', rarr: '→', larr: '←', euro: '€', pound: '£', cent: '¢', sect: '§', eacute: 'é', egrave: 'è', aacute: 'á', oacute: 'ó', iacute: 'í', uacute: 'ú', ntilde: 'ñ', ccedil: 'ç', uuml: 'ü', ouml: 'ö', auml: 'ä',
});
export const decodeEntities = (/** @type {string} */ s) => s.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,8}));?/gi, (all, d, h, n) => {
  if (n) return ENTITY[n] ?? ENTITY[n.toLowerCase()] ?? all;
  const c = d ? Number(d) : parseInt(h, 16);
  return c > 0 && c <= 0x10ffff && !(c >= 0xd800 && c <= 0xdfff) ? String.fromCodePoint(c) : '';
});
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u034f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
const plain = (/** @type {string} */ s) => s.replace(HIDDEN, '').replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\t]/g, ' ');

const BREAKS = new Set(['div', 'tr', 'table', 'tbody', 'thead', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'section', 'article', 'header', 'footer', 'center', 'form', 'address', 'pre', 'blockquote', 'hr', 'fieldset', 'main', 'aside', 'nav', 'figure', 'body', 'html']);
const APART = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'col', 'area', 'base', 'wbr', 'source']);

/** The end of the tag that begins at `i`, or -1. Quotes are respected as long as they are closed. */
function tagEnds(/** @type {string} */ s) {
  let none = false;
  const lost = /** @type {Record<string, boolean>} */ ({});
  return (/** @type {number} */ i) => {
    if (none) return -1;
    for (let j = i + 1; j < s.length; j++) {
      const c = s[j];
      if (c === '>') return j;
      if (c !== '"' && c !== "'") continue;
      const e = lost[c] ? -1 : s.indexOf(c, j + 1);
      if (e < 0) { lost[c] = true; const k = s.indexOf('>', i); none = k < 0; return k; }
      j = e;
    }
    none = true;
    return -1;
  };
}

/** What a person would read in the HTML of a mail, line by line. Styles, scripts, pictures and hidden parts are left out. @returns {Line[]} */
export function htmlLines(/** @type {string} */ html) {
  const s = html.slice(0, MAX_TEXT), end = tagEnds(s);
  /** @type {Line[]} */
  const out = [];
  let line = '', q = 0, hide = '', deep = 0;
  const push = () => { out.push({ q, s: line.replace(/ {2,}/g, ' ').trim() }); line = ''; };
  const close = () => { if (line.trim()) push(); else line = ''; };
  const gap = () => { close(); if (out.length && out[out.length - 1].s) out.push({ q, s: '' }); };
  for (let i = 0; i < s.length && out.length < MAX_LINES;) {
    const lt = s.indexOf('<', i), to = lt < 0 ? s.length : lt;
    if (to > i && !hide) line += plain(decodeEntities(s.slice(i, to).replace(/\s+/g, ' ')));
    if (lt < 0) break;
    if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt + 4); i = e < 0 ? s.length : e + 3; continue; }
    const name = /^<(\/?)([a-z][\w:-]*)/i.exec(s.slice(lt, lt + 40)), e = name || /^<[!?]/.test(s.slice(lt, lt + 2)) ? end(lt) : -1;
    if (e < 0) { if (!hide) line += '<'; i = lt + 1; continue; }
    i = e + 1;
    if (!name) continue;
    const shut = name[1] === '/', tag = name[2].toLowerCase(), attr = shut ? '' : s.slice(lt, Math.min(e, lt + 3000));
    if (!shut && (tag === 'style' || tag === 'script' || tag === 'title')) {
      const re = new RegExp(`</${tag}`, 'gi');
      re.lastIndex = i;
      const m = re.exec(s);
      i = m ? m.index : s.length;
      continue;
    }
    if (hide) { if (tag === hide) { deep += shut ? -1 : 1; if (!deep) hide = ''; } continue; }
    if (!shut && !VOID.has(tag) && !attr.endsWith('/') && /display\s*:\s*none|mso-hide\s*:\s*all/i.test(attr)) { hide = tag; deep = 1; continue; }
    if (tag === 'br') push();
    else if (APART.has(tag)) {
      // Outlook writes every line as a paragraph without a gap; an empty one is its empty line
      if (/MsoNormal|MsoPlainText|MsoListParagraph/i.test(attr)) close(); else if (shut && line && !line.trim()) { line = ''; out.push({ q, s: '' }); } else if (shut) close(); else gap();
    } else if (tag === 'td' || tag === 'th') line += ' ';
    else if (BREAKS.has(tag)) {
      close();
      if (tag === 'blockquote') q = Math.max(0, Math.min(40, q + (shut ? -1 : 1)));
      if (tag === 'li' && !shut) line = '• ';
    }
  }
  close();
  return tidy(out);
}

/** The same for plain text: ">" marks are the depth, lines cut at the width of a letter are joined again. @returns {Line[]} */
export function textLines(/** @type {string} */ text) {
  /** @type {Line[]} */
  const out = [];
  for (const l of text.slice(0, MAX_TEXT).split(/\r\n?|\n/).slice(0, MAX_LINES)) {
    const m = /^((?:> ?)+)/.exec(l), q = m ? m[1].replace(/ /g, '').length : 0, s = plain(l.slice(m ? m[1].length : 0)).trim(), p = out[out.length - 1];
    if (p && p.q === q && p.s.length >= 62 && s && !/^(?:[-*•–\d]|[\w ]{1,20}:)/.test(s) && !/[:!?]$/.test(p.s) && p.s.length < 4000 && !HEAD_WROTE.test(p.s)) p.s += ` ${s}`;
    else out.push({ q, s });
  }
  return tidy(out);
}
const HEAD_WROTE = /\b(?:wrote|scris|пишет|написал\S*):$/i;

/** No more than one empty line in a row, none at the ends. */
function tidy(/** @type {Line[]} */ l) {
  const out = l.filter((x, i) => x.s || (i > 0 && l[i - 1].s));
  while (out.length && !out[out.length - 1].s) out.pop();
  while (out.length && !out[0].s) out.shift();
  return out;
}

// ---- people and dates ----

const ADDR = /[\w.!#$%&'*+/=?^`{|}~-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,6}/;
/** "Dana Whitfield <dana@x.com>", "dana@x.com", "Whitfield, Dana [mailto:dana@x.com]" @returns {Person} */
export function personFrom(/** @type {string} */ v) {
  const s = v.slice(0, 400), a = ADDR.exec(s)?.[0].toLowerCase() ?? '';
  let n = s.replace(ADDR, ' ').replace(/mailto:/gi, ' ').replace(/[<>[\]"*]|\(\s*\)/g, ' ').replace(/\s+/g, ' ').replace(/^[\s,;:']+|[\s,;:']+$/g, '');
  if (ADDR.test(n)) n = '';
  const turned = /^([^\s,]+(?: [^\s,]+)?), ([^\s,]+(?: [^\s,]+)?)$/.exec(n); // "Whitfield, Dana"
  if (turned) n = `${turned[2]} ${turned[1]}`;
  return { n: n.slice(0, 80), a };
}
/** The list in To and Cc: commas inside quotes do not divide it. @returns {Person[]} */
export const peopleFrom = (/** @type {string} */ v) => (v.slice(0, 20_000).match(/(?:"[^"]*"|[^,;"])+/g) ?? []).map(personFrom).filter((p) => p.a).slice(0, 200);

const MONTHS = ['jan|ian|янв', 'feb|фев', 'mar|мар', 'apr|апр', 'may|mai|мая|май', 'jun|iun|июн', 'jul|iul|июл', 'aug|авг', 'sep|сен', 'oct|окт', 'nov|noi|ноя', 'dec|дек'].map((m) => new RegExp(`^(?:${m})`, 'i'));
const ZONES = /** @type {Record<string, number>} */ ({ UTC: 0, GMT: 0, EST: -300, EDT: -240, CST: -360, CDT: -300, MST: -420, MDT: -360, PST: -480, PDT: -420, EET: 120, EEST: 180 });
/**
 * A date as it stands in a quote. `wall`: the clock of that letter written as if it were UTC; `off`: minutes from UTC if the letter says it.
 * @returns {{ wall: number, off: number|null }|null}
 */
export function parseWall(/** @type {string} */ v) {
  const s = v.replace(/\s+/g, ' ').slice(0, 200);
  let y = 0, mo = -1, d = 0, at = 0, m;
  if ((m = /([a-zа-яё]{3,12})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})/i.exec(s)) && MONTHS.some((x) => x.test(m[1]))) { mo = MONTHS.findIndex((x) => x.test(m[1])); d = +m[2]; y = +m[3]; }
  else if ((m = /(\d{1,2})[ -]([a-zа-яё]{3,12})\.?,?[ -](\d{4})/i.exec(s)) && MONTHS.some((x) => x.test(m[2]))) { mo = MONTHS.findIndex((x) => x.test(m[2])); d = +m[1]; y = +m[3]; }
  else if ((m = /\b(\d{4})-(\d\d)-(\d\d)\b/.exec(s))) { y = +m[1]; mo = +m[2] - 1; d = +m[3]; }
  else if ((m = /\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/.exec(s))) { d = +m[1]; mo = +m[2] - 1; y = +m[3]; }
  else if ((m = /\b(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/.exec(s))) { const us = +m[1] <= 12; mo = +(us ? m[1] : m[2]) - 1; d = +(us ? m[2] : m[1]); y = +m[3] + (+m[3] < 100 ? 2000 : 0); }
  else return null;
  at = m.index + m[0].length;
  const t = /(\d{1,2}):(\d{2})(?::\d{2})?(?: ?([ap])\.?m\b\.?)?/i.exec(s.slice(at)), off = t ? s.slice(at + t.index + t[0].length) : '';
  if (mo < 0 || mo > 11 || d < 1 || d > 31 || y < 1995 || y > 2100) return null;
  let h = t ? +t[1] : 12;
  if (t?.[3]) h = (h % 12) + (/p/i.test(t[3]) ? 12 : 0);
  if (h > 23 || (t && +t[2] > 59)) return null;
  const z = /^ ?\(?(?:GMT|UTC)?([+-])(\d{2}):?(\d{2})/.exec(off), n = /^ ?\(?([A-Z]{3,4})\b/.exec(off);
  return { wall: Date.UTC(y, mo, d, h, t ? +t[2] : 0), off: z ? (z[1] === '-' ? -1 : 1) * (+z[2] * 60 + +z[3]) : n && n[1] in ZONES ? ZONES[n[1]] : null };
}
/** The zone of the one who wrote, from the Date header; 0 says nothing: Exchange writes every letter in UTC. */
export const zoneOf = (/** @type {string} */ date) => { const m = /([+-])(\d{2})(\d{2})\s*(?:\(|$)/.exec(date); return m ? (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +m[3]) || null : null; };

// ---- quotes inside a mail ----

const ON = /^(?:On|În data de|În|In data de|Pe|Le|Am) (.{6,300}?),? ?(?:wrote|a scris|a écrit) ?:$/i;
const RU = /^((?:пн|вт|ср|чт|пт|сб|вс|понедельник|вторник|среда|четверг|пятница|суббота|воскресенье)?[.,]* ?\d{1,2}[ .].{6,300}?)(?: ?(?:пишет|написал|написала|написал\(а\)) ?)?:$/i;
const FROM = /^\*?(?:From|De la|De|От|Von)\*? ?: ?\*? ?(\S.*)$/i;
const FIELD = /^\*?(From|Sent|Date|To|Cc|Bcc|Subject|Importance|Attachments|Reply-To|De la|De|Trimis|Data|Către|Catre|Subiect|От|Отправлено|Дата|Кому|Копия|Тема)\*? ?: ?\*? ?(.*)$/i;
const SENT = /^(?:sent|date|trimis|data|отправлено|дата)$/i, TO = /^(?:to|cc|către|catre|кому|копия)$/i, SUBJ = /^(?:subject|subiect|тема)$/i;
const RULE = /^(?:[-_=]{5,}|-{2,} ?(?:Original Message|Forwarded message|Mesaj original|Mesaj redirecționat|Исходное сообщение|Пересылаемое сообщение).*|Begin forwarded message:|Mesaj redirecționat:|Начало переадресованного сообщения:)$/i;

/** The time and the name in "On Mon, Dec 29, 2026 at 3:14 PM Dana Whitfield <dana@x.com> wrote:" */
function whoWhen(/** @type {string} */ s) {
  const t = /^(.*?\d{1,2}:\d{2}(?::\d{2})?(?: ?[ap]\.?m\b\.?)?(?: ?(?:\((?:GMT|UTC)?[+-]?[\w:]{1,6}\)|[+-]\d{4}|(?:UTC|GMT|[ECMP][SD]T)\b))?),? ?(.*)$/i.exec(s) ?? /^(.*?\b20\d\d(?: ?г\.)?),? ?(.*)$/.exec(s);
  return t ? { when: parseWall(t[1]), who: personFrom(t[2]) } : null;
}

/** Does a quoted message begin at line `i`? `next`: where its text starts. */
function heading(/** @type {Line[]} */ L, /** @type {number} */ i) {
  const s = L[i].s;
  if (/^(?:On|În|In data|Pe|Le|Am) /.test(s) || /^(?:(?:пн|вт|ср|чт|пт|сб|вс|понед|четв|пятн|субб|воскр)|\d{1,2}[ .])/i.test(s)) {
    let one = '';
    for (let j = i; j < Math.min(i + 5, L.length) && L[j].s && one.length < 400; j++) {
      one = one ? `${one} ${L[j].s}` : L[j].s;
      const m = ON.exec(one) ?? (/[@>]|пишет|написал/.test(one) ? RU.exec(one) : null), w = m && whoWhen(m[1]);
      if (w && w.when && (w.who.a || w.who.n)) return { ...w, to: /** @type {Person[]} */ ([]), next: j + 1 };
      if (one.endsWith(':')) break;
    }
  }
  const f = FROM.exec(s);
  if (!f) return null;
  /** @type {{ when: ReturnType<typeof parseWall>, who: Person, to: Person[], next: number }} */
  const h = { when: null, who: personFrom(f[1]), to: [], next: i + 1 };
  let last = '', to = '', known = 0;
  for (let j = i + 1; j < Math.min(i + 40, L.length); j++) {
    const m = FIELD.exec(L[j].s);
    if (!m) {
      if (!L[j].s) { if (known >= 2) break; continue; } // a gap between the fields themselves
      if (TO.test(last)) { to += `, ${L[j].s}`; continue; } // a long list of people goes on in the next line
      if (SUBJ.test(last) || known >= 2) break;
      return null;
    }
    if (/^(?:from|de|de la|от)$/i.test(m[1])) return null;
    last = m[1]; known++;
    if (SENT.test(last)) h.when = parseWall(m[2]);
    if (TO.test(last)) to += `, ${m[2]}`;
    h.next = j + 1;
  }
  if (known < 2 || !(h.when || to)) return null;
  h.to = peopleFrom(to);
  return h;
}

/**
 * The text a person wrote in this mail and the quoted messages under it, the newest first.
 * @param {Line[]} L @returns {{ who: Person|null, when: ReturnType<typeof parseWall>, to: Person[], lines: string[] }[]}
 */
export function unroll(L) {
  /** @type {{ who: Person|null, when: any, to: Person[], q: number, lines: string[] }[]} */
  const all = [{ who: null, when: null, to: [], q: 0, lines: [] }];
  let open = [all[0]];
  for (let i = 0; i < L.length; i++) {
    const l = L[i];
    // an answer written under a quote belongs to the one who quoted
    while (l.s && open.length > 1 && l.q < open[open.length - 1].q) open = open.slice(0, -1);
    const h = l.s && all.length < 80 ? heading(L, i) : null;
    if (!h) { open[open.length - 1].lines.push(l.s); continue; }
    let j = h.next;
    while (j < L.length && !L[j].s) j++;
    const seg = { who: h.who, when: h.when, to: h.to, q: j < L.length && L[j].q > l.q ? l.q + 1 : l.q, lines: /** @type {string[]} */ ([]) };
    all.push(seg); open = [...open, seg];
    i = h.next - 1;
  }
  return all.map((x) => {
    while (x.lines.length && (!x.lines[x.lines.length - 1] || RULE.test(x.lines[x.lines.length - 1]))) x.lines.pop();
    while (x.lines.length && (!x.lines[0] || RULE.test(x.lines[0]))) x.lines.shift();
    return { who: x.who, when: x.when, to: x.to, lines: x.lines };
  });
}

// ---- what the letter says and what is under it ----

const CLOSING = /^(?:many |kind |best |warm |warmest )?(?:thanks|thank you|thx|regards|best|sincerely|cheers|respectfully|cordially)(?: (?:in advance|again|so much|very much|and|&|kind|best|warm|regards|thanks|thank you|a lot|for your (?:help|time|assistance)))*[ ,.!-]*$|^(?:с уважением|спасибо|mulțumesc|multumesc|cu respect|o zi bună)[ ,.!-]*$/i;
const FOOT = /^(?:--+ ?$|—+$|_{5,}$|sent from (?:my|yahoo|mail for|outlook)|get outlook for|trimis de pe|отправлено с |confidential(?:ity)?\b|disclaimer\b|notice:|privileged|this (?:e-?mail|message|communication|transmission)\b.{0,200}\b(?:confidential|intended|privileged|proprietary)|the information (?:contained|transmitted)|if you (?:are not the intended|have received this)|please consider the environment|virus-free|to unsubscribe|unsubscribe\b)/i;
const BANNER = /^\W*(?:caution|external|warning|attention|\[external\]|\[ext\])\b.{0,40}(?:e-?mail|sender|message|originated|organi[sz]ation|outside|links|attachments)|^(?:you don't often get email from|do not click (?:on )?(?:any )?links|this (?:e-?mail|message) (?:originated|came|was sent) (?:from )?outside)/i;

/** The letter itself and, apart, its signature with the small print. */
export function splitFoot(/** @type {string[]} */ lines) {
  let l = lines;
  while (l.length && (!l[0] || BANNER.test(l[0]))) l = l.slice(1);
  let at = l.findIndex((s) => FOOT.test(s));
  if (at < 0) at = l.length;
  for (let i = 0; i < at; i++) {
    if (!CLOSING.test(l[i])) continue;
    const rest = l.slice(i + 1, at).filter(Boolean);
    if (rest.length <= 25 && !rest.some((s) => isAsk(s) || s.length > 220)) { at = i + 1; break; }
  }
  const text = l.slice(0, at).join('\n').trim();
  return { text, foot: l.slice(at).join('\n').trim() };
}

// ---- what is asked ----

/** Politeness that looks like a request. */
const POLITE = [
  /\b(?:please |pls )?(?:do not hesitate to |don'?t hesitate to |feel free to )?(?:let (?:me|us) know|call|contact|reach out|reach|reply|email|e-mail|text)\b[^.?!]{0,60}\b(?:if|should|with)\b[^.?!]{0,60}\b(?:questions?|concerns?|anything(?: else)?|assistance|further|clarifications?)\b[^.?!]*/gi,
  /\b(?:if|should) you (?:have|need)\b[^.?!]{0,60}\b(?:questions?|concerns?|anything(?: else)?|assistance|help)\b[^.?!]*/gi,
  /\bplease (?:note|be advised|be aware|find|see|disregard|ignore|do not (?:reply|click|open)|don'?t reply|refer|feel free|accept|excuse|forgive|consider the environment)\b/gi,
  /\bhow are you\b[^?]{0,30}\?|\bhow(?:'s| is) (?:it going|everything|your (?:day|night|morning|evening))\b[^?]{0,20}\?|\bhope (?:you|this|all)\b[^.?!]*/gi,
];
const ASK = [
  /\?(?=\s|$|["”')])/,
  /\b(?:please|pls|plz|kindly|asap)\b/i,
  /\b(?:can|could|would|will) (?:you|u|someone|somebody|anyone|we (?:get|have)|i (?:get|have))\b/i,
  /^(?:(?:and|also|then|so|hi|hello|hey|team|all|just|good (?:morning|evening|afternoon))\b[ ,:-]*)*(?:advise|confirm|provide|send|share|update|reply|respond|call|let (?:me|us) know|get back|check|make sure|keep (?:me|us)|have (?:the |your )?driver|resend|forward|sign)\b(?! (?:is|was|has|to follow))/i,
  /\b(?:we|i|they|customer|receiver|shipper|consignee|broker) (?:still |also |really |just |do |will |now |urgently )*(?:need|needs|require|requires|(?:is|are|am) (?:asking|waiting|requesting|missing|looking))\b/i,
  /\b(?:need|needs|needed|missing|awaiting|waiting (?:for|on)|looking for|request(?:ing|ed)?|required)\b.{0,60}\b(?:eta|update|updates|pod|pods|bol|bols|info|information|receipts?|times?|location|tracking|appointment|appt|photos?|pictures?|paperwork|documents?|signature|name|number|phone|temp|temperature|check ?call|call|status|confirmation)\b/i,
  /\bany (?:update|updates|news|word|eta|luck)\b/i,
  /^(?:eta|updates?|status|location|pod|bol|driver info|check ?call)(?: (?:please|pls|needed|asap|request(?:ed)?|required))?[ ?!.]*$/i,
  /(?:^|[^а-яё])(?:пожалуйста|подскажи|пришли|скинь|уточни|проверь|ответь|напиши|позвони|нуж(?:ен|на|но|ны))(?:те)?(?![а-яё])/i,
  /\b(?:vă rog|va rog|te rog|trimite|confirmă|verifică|spune-mi)\b/i,
];
const unpolite = (/** @type {string} */ s) => POLITE.reduce((x, re) => x.replace(re, ' '), s);
export const isAsk = (/** @type {string} */ s) => { const x = unpolite(s.slice(0, 1500)).trim(); return x.length > 2 && ASK.some((re) => re.test(x)); };

/** What it is about; the page has the words for these. */
const ABOUT = /** @type {[string, RegExp][]} */ ([
  ['eta', /\beta\b|\bestimated (?:time|arrival|delivery)|\b(?:when|what time)\b.{0,60}\b(?:arriv|deliver|there|get|reach|make|unload|load|empty)|\bon (?:time|schedule|track)\b|\b(?:running|be) late\b|\bstill good\b|(?:^|[^а-яё])(?:когда|во сколько|успева)/i],
  ['where', /\bwhere(?:'s| is| are)?\b|\blocation\b|\bcheck ?calls?\b|\bhow far\b|\bmiles out\b|(?:^|[^а-яё])где(?![а-яё])/i],
  ['track', /\btracking\b|\bmacro ?point\b|\bfour ?kites\b|\bproject ?44\b|\bp44\b|\btrucker ?tools\b|\bdescartes\b|\bgps\b/i],
  ['pod', /\bpods?\b|\bproof of delivery\b|\bsigned (?:bol|bill|paperwork)\b/i],
  ['bol', /\bbols?\b|\bbill of lading\b/i],
  ['driver', /\bdriver(?:'?s)? (?:info|information|name|phone|cell|number|details|contact)\b|\b(?:truck|tractor|trailer)(?: and trailer)? ?(?:#|numbers?|no\b|info)|\b(?:phone|cell) (?:#|number)/i],
  ['times', /\bin (?:and|&|\/|\+) ?out\b|\bin\/out\b|\bcheck(?:ed)?[ -]?in\b|\b(?:arrival|departure) times?\b|\b(?:un)?loaded\b|\btimestamps?\b/i],
  ['appt', /\bappointments?\b|\bappts?\b|\breschedul/i],
  ['lumper', /\blumper\b|\breceipts?\b/i],
  ['money', /\bdetention\b|\blayover\b|\btonu\b|\binvoices?\b|\brate con(?:firmation)?s?\b|\bquickpay\b|\bfactoring\b/i],
  ['temp', /\btemp(?:erature)?s?\b|\breefer\b|\bset ?point\b/i],
  ['call', /\bcall (?:me|us|back|the|him|her|this)\b|\bgive (?:me|us) a call\b/i],
  ['photo', /\bphotos?\b|\bpictures?\b|\bpics?\b/i],
  ['status', /\bupdates?\b|\bstatus\b|\bnews\b/i],
]);
export function aboutOf(/** @type {string} */ s) {
  const l = ABOUT.filter(([, re]) => re.test(s)).map(([k]) => k);
  return (l.length > 1 ? l.filter((k) => k !== 'status') : l).slice(0, 3);
}

/** The requests of a letter in its own words. "Please send:" takes the lines of its list along. @returns {{ s: string, k: string[] }[]} */
export function asksOf(/** @type {string} */ text) {
  const lines = text.split('\n'), out = [];
  for (let i = 0; i < lines.length && out.length < 6; i++) {
    for (const part of lines[i].split(/(?<=[.!?…]["”')]?) +(?=[^\s])/)) {
      let s = part.replace(/^[\s•*–-]+/, '').trim();
      if (!s || s.length > 1200 || !isAsk(s)) continue;
      if (s.endsWith(':') && lines[i].trim().endsWith(s)) {
        const list = [];
        for (let j = i + 1; j < lines.length && list.length < 10; j++) {
          const x = lines[j].replace(/^[\s•*–\d.)-]+/, '').trim();
          if (!x) { if (list.length) break; continue; }
          if (x.length > 90) break;
          list.push(x); i = j;
        }
        if (list.length) s += ` ${list.join('; ')}`;
      }
      s = s.length > 320 ? `${s.slice(0, 318).trimEnd()}…` : s;
      if (!out.some((o) => o.s === s)) out.push({ s, k: aboutOf(s) });
    }
  }
  return out;
}

// ---- what the letter is about: the load, the way, the kind ----

const ID = '((?=[\\w-]*\\d{3})[a-z]{0,5}-?\\d[\\w-]{2,17})', HASH = '(?:\\s*(?:number|num|no\\.?|id|ref)\\b\\.?)?\\s*[:#=]*\\s*#?\\s*';
const KEYS = /** @type {[string, RegExp][]} */ ([
  ['load', new RegExp(`\\b(?:load|shipment|tender|trip)${HASH}${ID}\\b`, 'gi')],
  ['order', new RegExp(`\\b(?:order|ord)${HASH}${ID}\\b`, 'gi')],
  ['ref', new RegExp(`\\b(?:pro|p\\.?o\\.?|bol|ref(?:erence)?|pickup|pu)(?:\\s*(?:number|num|no\\.?)\\b\\.?\\s*[:#]*|\\s*[:#]+)\\s*#?${ID}\\b`, 'gi')],
  ['truck', new RegExp(`\\b(?:truck|tractor|unit)${HASH}([a-z]{0,2}\\d{2,8})\\b`, 'gi')],
  ['trailer', new RegExp(`\\b(?:trailer|trl)${HASH}([a-z]{0,5}\\d{2,9}[a-z]?)\\b`, 'gi')],
]);
/** Numbers with their names: { load: ['70000008'], order: ['S100008'], truck: ['400008'] } */
export function numbersIn(/** @type {string} */ text) {
  /** @type {Record<string, string[]>} */
  const out = {};
  for (const [k, re] of KEYS) for (const m of text.slice(0, 8000).matchAll(re)) { const id = m[1].toUpperCase(), l = out[k] ??= []; if (!l.includes(id) && l.length < 6) l.push(id); }
  return out;
}

const STATE = '(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|AB|BC|MB|NB|NS|ON|QC|SK)';
const TOWN = `([A-Z][A-Za-z.'’]{1,18}(?:[ -][A-Z][A-Za-z.'’]{1,18}){0,3}),? ${STATE}\\b(?:,? \\d{5}(?:-\\d{4})?)?`;
const PAIR = new RegExp(`${TOWN} ?(?:→|-+>|=+>|>|–|—|-|/|to|TO)+ ?${TOWN}`);
const FIRST = new RegExp(`\\b(?:pick ?-?up|PU|P/U|shipper|origin)\\b[^\\n]{0,90}?${TOWN}`, 'gi'), LAST = new RegExp(`\\b(?:delivery|deliver to|DEL|D/O|drop(?: ?-?off)?|consignee|receiver|destination)\\b[^\\n]{0,90}?${TOWN}`, 'gi');
const town = (/** @type {string} */ c, /** @type {string} */ s) => `${c === c.toUpperCase() ? c.toLowerCase().replace(/(^|[ -])[a-z]/g, (x) => x.toUpperCase()) : c}, ${s}`;
/** From where to where, only when both ends are plainly said. A city is written with a capital letter: nothing else is taken for one. @returns {[string, string]|null} */
export function wayIn(/** @type {string} */ text) {
  const t = text.slice(0, 12_000), p = PAIR.exec(t.replace(/\n/g, ' \n '));
  if (p) return [town(p[1], p[2]), town(p[3], p[4])];
  // the words may be in any case, the city may not
  const find = (/** @type {RegExp} */ re) => { for (const m of t.matchAll(re)) if (/^[A-Z]/.test(m[1]) && m[2] === m[2].toUpperCase()) return town(m[1].replace(/^(?:.*\b(?:at|in|from|to) )(?=[A-Z])/, ''), m[2]); return null; };
  const a = find(FIRST), b = find(LAST);
  return a && b && a !== b ? [a, b] : null;
}

const BROKEN = /\b(?:flat tires?|blow[n ]?(?:out)?(?: a)? tires?|tires? (?:blew|blown|blow ?out)|(?:truck|trailer|tractor) (?:is )?(?:down|broke)|break ?down|broke(?:n)? down|roadside (?:assistance|service)|tow(?:ed|ing)? (?:truck|service)|(?:being|got|getting|was) towed|accident|collision|won'?t start|dead battery|jump ?start|check engine|engine (?:light|issue|problem|failure)|coolant leak|air leak|reefer (?:unit )?(?:is )?(?:down|failure|alarm|issue)|mechanical (?:issue|problem|failure|breakdown))\b/gi;
const NOT_NOW = /\b(?:in case of|in the event of|any|no|if|avoid|without|report|prevent)\b[^.\n]{0,25}$/i, FIXED = /\b(?:fixed|repaired|back on the road|rolling again|resolved|all set|good to go|tire (?:replaced|changed))\b/i;
const broken = (/** @type {string} */ t) => [...t.matchAll(BROKEN)].some((m) => !NOT_NOW.test(t.slice(Math.max(0, m.index - 60), m.index)));
const KINDS = /** @type {[string, RegExp][]} */ ([
  ['gone', /\bcancel(?:l?ed|lation)\b/i],
  ['track', /\bnot tracking\b|\btracking (?:invite|request|alert|lost|issue|required)\b|\bmacro ?point\b|\bfour ?kites\b|\bproject ?44\b/i],
  ['rate', /\brate ?con(?:firmation|s)?\b|\bload tender\b|\bbooking confirmation\b|\bcarrier (?:setup|confirmation)\b/i],
  ['pay', /\bdetention\b|\blayover\b|\blumper\b|\btonu\b|\binvoice\b|\bremittance\b|\bshort pay\b/i],
  ['claim', /\bos&d\b|\bdamaged?\b|\bshortage\b|\bclaim\b/i],
  ['pod', /\bpods?\b|\bproof of delivery\b/i],
  ['appt', /\breschedul|\bappointment\b|\bappt\b/i],
  ['late', /\blate eta\b|\bdelay(?:ed)?\b|\brunning late\b/i],
]);
const SUBJECT_ASKS = /\b(?:eta|check ?calls?|updates?|status)\b.{0,30}\b(?:request|needed|required)\b|\b(?:update|status|check ?call) request\b|\bany updates?\b|\burgent\b.{0,40}\b(?:eta|update|status|call)\b|\bmissing\b.{0,30}\bpod\b/i;

export const cleanSubject = (/** @type {string} */ s) => plain(s).replace(/\s+/g, ' ').trim().replace(/^(?:(?:re|fwd?|fw|ответ|отв|răspuns|\[external\]|\[ext\])\s*:?\s*(?=\S)(?<=[:\]]\s*))+/i, '').trim().slice(0, 400);

// ---- the whole chain ----

const letters = (/** @type {string} */ s) => s.slice(0, 600).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '').slice(0, 200);
const nameKey = (/** @type {string} */ s) => s.toLowerCase().split(/[^\p{L}]+/u).filter((x) => x.length > 1).sort().join(' ');
const PUBLIC = /^(?:gmail|googlemail|yahoo|outlook|hotmail|live|aol|icloud|me|msn|proton(?:mail)?|mail|yandex)\./;
const DAY = 86_400_000, MIN = 60_000;
/** A question nobody answered for a day is no longer something the night has to answer. */
export const WAIT_MAX = DAY;

/**
 * @typedef {{ id: string, t: number, date: string, from: Person, to: Person[], subject: string, snip: string, lines: Line[]|null, unread: boolean, auto: boolean, files?: object[] }} Msg
 *   the messages of a thread, the oldest first; `lines` = null: only the beginning of the text is known (`snip`)
 * @typedef {{ n: string, a: string, t: number, wall: number|null, us: boolean, me: boolean, text: string, foot: string, real: string, asks: { s: string, k: string[] }[], inner: boolean, seen: number, files?: object[] }} Entry
 *   `wall`: the clock as the letter wrote it, when nobody can say of which zone; `real`: the id in the mailbox, '' = known only from a quote
 */

/** @param {Msg[]} msgs @param {string} mine my address @param {Set<string>} [team] @param {number} [now] */
export function readChain(msgs, mine, team = new Set(), now = Date.now()) {
  const domain = mine.split('@')[1] ?? '', shared = PUBLIC.test(domain);
  const ours = (/** @type {string} */ a) => !!a && (a === mine || team.has(a) || (!shared && a.endsWith(`@${domain}`)));
  // the same person is sometimes only a name in a quote
  const book = new Map();
  for (const m of msgs) for (const p of [m.from, ...m.to]) if (p.n && p.a && !book.has(nameKey(p.n))) book.set(nameKey(p.n), p.a);
  const zones = new Map();
  for (const m of msgs) { const z = zoneOf(m.date); if (z !== null) zones.set(m.from.a, z); }

  const parts = msgs.map((m) => (m.lines ? unroll(m.lines) : null));
  /** @type {WeakMap<Entry, string>} */
  const heads = new WeakMap();
  const head = (/** @type {Entry} */ e) => { let h = heads.get(e); if (h === undefined) { h = letters(e.text); heads.set(e, h); } return h; };
  /** @type {Entry[]} */
  const real = msgs.map((m, i) => {
    const own = parts[i], { text, foot } = own ? splitFoot(own[0].lines) : { text: m.snip, foot: '' };
    return { n: m.from.n, a: m.from.a, t: m.t, wall: null, us: ours(m.from.a), me: m.from.a === mine, text, foot, real: m.id, asks: [], inner: m.to.length > 0 && m.to.every((p) => ours(p.a)), seen: m.t, ...(m.files?.length ? { files: m.files } : {}) };
  });
  /** @type {Entry[]} */
  const old = [];
  const same = (/** @type {Entry} */ x, /** @type {Entry} */ y) => {
    const a = head(x), b = head(y), n = Math.min(a.length, b.length, 60), alike = n > 0 && a.slice(0, n) === b.slice(0, n);
    const known = !!(x.a && y.a) || !!(x.n && y.n), who = x.a && y.a ? x.a === y.a : nameKey(x.n) === nameKey(y.n);
    if (known && !who) return false;
    if (alike && n >= (known ? 12 : 30)) return true;
    // short ones ("Thanks!"): the minute has to be the same; two clocks of different zones are whole half hours apart
    const gap = Math.abs((x.wall ?? x.t) - (y.wall ?? y.t)), over = gap % (30 * MIN);
    return known && (alike || !n) && gap < 15 * 60 * MIN && (over <= MIN || over >= 29 * MIN);
  };
  msgs.forEach((m, i) => {
    const quoted = parts[i]?.slice(1) ?? [];
    let after = m.t, quoter = m.from.a;
    for (const p of quoted) {
      const a = p.who?.a || book.get(nameKey(p.who?.n ?? '')) || '', { text, foot } = splitFoot(p.lines);
      const off = p.when ? p.when.off ?? zones.get(quoter) ?? null : null;
      const at = p.when ? p.when.wall - (off ?? 0) * MIN : after - 1000;
      /** @type {Entry} */
      const e = { n: p.who?.n ?? '', a, t: Math.min(at, after - 1000), wall: p.when && off === null ? p.when.wall : null, us: ours(a), me: a === mine, text, foot, real: '', asks: [], inner: p.to.length > 0 && p.to.every((x) => ours(x.a)), seen: m.t };
      after = e.t; quoter = a;
      if (!e.n && a) e.n = msgs.find((x) => x.from.a === a)?.from.n ?? '';
      if (!text && !p.when) continue;
      if (real.slice(0, i + 1).some((x) => same(e, x))) continue;
      const twin = old.find((x) => same(e, x));
      if (!twin) old.push(e); else if (twin.wall !== null && e.wall === null) { twin.wall = null; twin.t = e.t; }
    }
  });
  const chain = [...old, ...real].sort((x, y) => x.t - y.t || (x.real ? 1 : 0) - (y.real ? 1 : 0));

  // ---- what is still asked ----
  const subject = cleanSubject(msgs[msgs.length - 1]?.subject ?? ''), auto = msgs[msgs.length - 1]?.auto ?? false;
  const nums = numbersIn(`${subject}\n${msgs[0]?.subject ?? ''}`), whole = chain.map((e) => e.text).join('\n');
  if (!nums.load && !nums.order) { const more = numbersIn(whole); for (const k of Object.keys(more)) nums[k] ??= more[k]; }
  /** @type {{ s: string, k: string[], a: string, n: string, t: number, wall: number|null, since: number }[]} */
  let asks = [];
  for (const e of chain) {
    // an answer of our side closes what others asked; a note to our own people does not
    if (e.us && !e.inner) asks = asks.filter((x) => x.a === e.a); else if (e.us) asks = asks.filter((x) => x.a === e.a || !ours(x.a));
    e.asks = asksOf(e.text);
    if (!e.me && (!e.us || e.inner)) for (const x of e.asks) { asks = asks.filter((y) => y.s !== x.s); asks.push({ ...x, a: e.a, n: e.n, t: e.t, wall: e.wall, since: e.seen }); }
  }
  const last = real[real.length - 1], first = real[0];
  if (!asks.length && last && !last.us && !chain.some((e) => e.us && !e.inner) && SUBJECT_ASKS.test(subject)) asks = [{ s: subject, k: aboutOf(subject), a: last.a, n: last.n, t: last.t, wall: null, since: last.t }];
  const known = !!(nums.load || nums.order);
  if (auto && !known) asks = [];
  // "Please park along the fence": a notice to everybody, nobody waits for an answer to it
  if (!known) asks = asks.filter((x) => x.k.length || x.s.includes('?'));
  const since = asks.length ? Math.min(...asks.map((x) => x.since)) : 0, wait = since && now - since < WAIT_MAX ? since : 0;

  const fresh = last?.text.slice(0, 1500) ?? '';
  const down = !FIXED.test(fresh) && (broken(subject) || (!auto && broken(fresh)));
  const kind = down ? 'bad' : KINDS.find(([, re]) => re.test(subject))?.[0] ?? (asks.length ? 'ask' : known ? 'load' : 'mail');

  const before = first ? chain.slice(0, chain.indexOf(first)) : [];
  // I took part in it earlier, or got it: then it is just an old chain
  const added = before.length > 0 && !before.some((e) => e.me) && !msgs.some((m) => m.from.a === mine && m.t <= first.t) ? { t: first.t, n: before.length } : null;
  return { subject, kind, nums, way: wayIn(`${subject}\n${whole}`), chain, asks, wait, added };
}
