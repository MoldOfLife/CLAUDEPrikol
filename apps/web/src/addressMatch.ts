/**
 * US street address parsing and matching.
 * Used to check that what a geocoder returned is really the address that was asked for
 * (same house number, same street, same state / ZIP), instead of trusting the first hit.
 */

const DIRS: Record<string, string> = {
  n: 'n', s: 's', e: 'e', w: 'w', ne: 'ne', nw: 'nw', se: 'se', sw: 'sw',
  north: 'n', south: 's', east: 'e', west: 'w', northeast: 'ne', northwest: 'nw', southeast: 'se', southwest: 'sw',
};

const SUFFIX: Record<string, string> = {
  st: 'st', str: 'st', street: 'st', ave: 'ave', av: 'ave', avenue: 'ave', blvd: 'blvd', boulevard: 'blvd', bl: 'blvd', blv: 'blvd',
  rd: 'rd', road: 'rd', dr: 'dr', drive: 'dr', ln: 'ln', lane: 'ln', ct: 'ct', court: 'ct', pl: 'pl', place: 'pl',
  pkwy: 'pkwy', parkway: 'pkwy', pky: 'pkwy', pkw: 'pkwy', hwy: 'hwy', highway: 'hwy', fwy: 'fwy', freeway: 'fwy', expy: 'expy', expressway: 'expy',
  cir: 'cir', circle: 'cir', ter: 'ter', terrace: 'ter', trl: 'trl', trail: 'trl', way: 'way', wy: 'way', sq: 'sq', square: 'sq',
  plz: 'plz', plaza: 'plz', loop: 'loop', pike: 'pike', rte: 'rte', route: 'rte', tpke: 'tpke', turnpike: 'tpke',
  aly: 'aly', alley: 'aly', cv: 'cv', cove: 'cv', xing: 'xing', crossing: 'xing', run: 'run', row: 'row', walk: 'walk', pass: 'pass',
  ext: 'ext', extn: 'ext', extension: 'ext', byp: 'byp', bypass: 'byp', bnd: 'bnd', bend: 'bnd', trce: 'trce', trace: 'trce',
  hts: 'hts', heights: 'hts', holw: 'holw', hollow: 'holw', rdg: 'rdg', ridge: 'rdg', crk: 'crk', creek: 'crk', pt: 'pt', point: 'pt',
};

/** Type words that are often a part of the name, and those that end it. */
const LAND_WORDS = new Set(['rdg', 'crk', 'pt', 'cv', 'xing', 'bnd', 'trce', 'holw', 'hts', 'run', 'pass', 'loop', 'walk', 'row', 'plz', 'pike', 'trl', 'sq', 'pl', 'ct', 'ter']);
const ROAD_WORDS = new Set(['st', 'ave', 'rd', 'dr', 'blvd', 'ln', 'pkwy', 'hwy', 'way', 'cir']);

const ORDINAL: Record<string, string> = {
  first: '1st', second: '2nd', third: '3rd', fourth: '4th', fifth: '5th', sixth: '6th', seventh: '7th', eighth: '8th',
  ninth: '9th', tenth: '10th', eleventh: '11th', twelfth: '12th',
};

/** "FL-200", "PA 896", "TX 121": the state's own highway (not "CO 27", usually a county road). */
const STATE_ROAD = /^(?:al|az|ar|ca|ct|de|fl|ga|id|il|in|ia|ks|ky|la|me|md|ma|mi|mn|ms|mo|mt|ne|nv|nh|nj|nm|ny|nc|nd|oh|ok|or|pa|ri|sc|sd|tn|tx|ut|vt|va|wa|wv|wi|wy) (?:state )?(?:(?:rd|road|hwy|highway|rte|route) )?(\d+[a-z]?)(?= |$)/;

const WORDS: Record<string, string> = { saint: 'st', mount: 'mt', fort: 'ft', interstate: 'i', us: 'us', state: 'state', county: 'co' };

export const STATE_CODES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
  DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa',
  KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
  NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon',
  PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico',
};
const STATE_BY_NAME = new Map(Object.entries(STATE_CODES).map(([c, n]) => [n.toLowerCase(), c]));

/** "Nevada" / "nv" / "NV" -> "NV" */
export function stateCode(s: string | undefined): string | undefined {
  if (!s) return undefined;
  const t = s.trim();
  if (/^[A-Za-z]{2}$/.test(t) && STATE_CODES[t.toUpperCase()]) return t.toUpperCase();
  return STATE_BY_NAME.get(t.toLowerCase());
}

const words = (s: string) => s.toLowerCase().replace(/[.,#]/g, ' ').replace(/[^a-z0-9\s'-]/g, ' ').replace(/'/g, '').split(/[\s-]+/).filter(Boolean);

export interface StreetParts {
  /** N / S / E / W ... before or after the name, if written */
  dir?: string;
  /** the name itself, normalized: "5th", "buena vista", "i 15" */
  core: string;
  /** St / Ave / Blvd ..., if written */
  type?: string;
}

/**
 * "N. Fifth Street" -> { dir: 'n', core: '5th', type: 'st' };  "NE One Microsoft Way" -> { dir: 'ne', core: '1 microsoft', type: 'way' }
 * Utah grid streets are named by a number and its own direction: "N 5600 W" is the street "5600 West" (its name is "5600 w"),
 * and the N in front only tells the half of it, exactly as "5600 West" in the map data.
 */
export function parseStreet(s: string): StreetParts {
  let w = words(s).map((x) => ORDINAL[x] ?? WORDS[x] ?? x);
  let dir: string | undefined;
  let type: string | undefined;
  const grid = /^(?:(\S+) )?(\d+) (\S+)$/.exec(w.join(' '));
  if (grid && DIRS[grid[3]]?.length === 1 && (!grid[1] || DIRS[grid[1]])) return { dir: grid[1] ? DIRS[grid[1]] : undefined, core: `${grid[2]} ${DIRS[grid[3]]}`, type: undefined };
  if (w.length > 1 && DIRS[w[0]]) { dir = DIRS[w[0]]; w = w.slice(1); }
  if (w.length > 1 && DIRS[w[w.length - 1]]) { dir ??= DIRS[w[w.length - 1]]; w = w.slice(0, -1); }
  if (w.length > 1 && SUFFIX[w[w.length - 1]]) { type = SUFFIX[w[w.length - 1]]; w = w.slice(0, -1); }
  if (w.length > 1 && DIRS[w[w.length - 1]]) { dir ??= DIRS[w[w.length - 1]]; w = w.slice(0, -1); } // "Coliseum Blvd E"
  w = w.map((x) => (x === 'one' ? '1' : x));
  // "I-40 Frontage Rd" is where "W Interstate 40" addresses really are: same road corridor
  if (w.length > 1 && /^(frontage|service|access)$/.test(w[w.length - 1])) { w = w.slice(0, -1); type = undefined; }
  // "12th Street Ext" = "12th St Extension", "Park Place Dr" = "Park Pl Dr": type words inside the name are shortened alike
  w = w.map((x, i) => (i > 0 && !/^(hwy|rte)$/.test(SUFFIX[x] ?? '') ? SUFFIX[x] ?? x : x));
  // "US Hwy 95" = "US 95", "State Hwy 18" = "SR 18", "Farm to Market 1960" = "FM 1960"
  const joined = w.join(' ')
    .replace(/^u s (hwy|highway|route|rte) /, 'us ').replace(/^us (hwy|highway|route|rte) /, 'us ')
    .replace(/^(state (hwy|highway|rd|road|route|rte)|sh|state) (\d)/, 'sr $3')
    .replace(STATE_ROAD, 'sr $1')
    .replace(/^(?:co|cr) (?:(?:rd|road|hwy|highway|rte|route) )?(\d)/, 'cr $1')
    .replace(/^farm to market( road| rd)? /, 'fm ').replace(/^(highway|hwy|route|rte) (\d)/, 'hwy $2');
  w = joined.split(' ');
  return { dir, core: w.join(' '), type };
}

export interface ParsedAddress {
  number?: string;
  street?: string;
  unit?: string;
  city?: string;
  state?: string;
  zip?: string;
}

// a whole word (not "rm" inside "Bowerman"), followed by a unit id like 200, B, 4-C
const UNIT_RE = /(?:\s*,\s*|\s+)(?:(?:apt|apartment|unit|ste|suite|bldg|fl|floor|rm|room)\.?\s*#?\s*|#\s*)(?:\d[a-z0-9-]*|[a-z])(?=[\s,]|$)/i;

/** "3750 N 5th St Las Vegas, NV 89032", "123 Main Street, Dallas, TX 75201, USA" -> parts. Never throws. */
export function parseUsAddress(raw: string): ParsedAddress {
  let s = raw.replace(/\s+/g, ' ').trim().replace(/,?\s*(usa|u\.s\.a\.|united states( of america)?)\.?$/i, '');
  const out: ParsedAddress = {};
  const zip = /[\s,]+(\d{5})(?:-\d{4})?$/.exec(s) ?? /^(\d{5})(?:-\d{4})?$/.exec(s);
  if (zip) { out.zip = zip[1]; s = s.slice(0, zip.index).trim(); }
  // state: last 2-letter code or full name
  const st = /[\s,]+([A-Za-z]{2})\.?$/.exec(s);
  if (st && STATE_CODES[st[1].toUpperCase()]) { out.state = st[1].toUpperCase(); s = s.slice(0, st.index).trim(); }
  else {
    for (const [name, code] of STATE_BY_NAME) {
      const m = new RegExp(`[\\s,]+${name.replace(/ /g, '\\s+')}$`, 'i').exec(s);
      if (m) { out.state = code; s = s.slice(0, m.index).trim(); break; }
    }
  }
  s = s.replace(/,$/, '').trim();
  const unit = UNIT_RE.exec(s);
  if (unit && unit.index > 0) { out.unit = unit[0].replace(/^[\s,]+/, ''); s = (s.slice(0, unit.index) + s.slice(unit.index + unit[0].length)).trim(); }
  const num = /^(\d+[A-Za-z]?(?:-\d+)?)\s+(.*)$/.exec(s);
  if (!num) { out.city = s || undefined; return out; }
  out.number = num[1].toUpperCase();
  const rest = num[2];
  const parts = rest.split(',').map((x) => x.trim()).filter(Boolean);
  if (parts.length > 1) {
    out.street = parts[0];
    out.city = parts.slice(1).join(' ');
    return out;
  }
  // "I-15", "US 95", "W Hwy 30" style streets end after their number
  const hw = /^((?:[nsew]{1,2}\.?\s+)?(?:interstate|i|u\.?s\.?(?:\s+(?:hwy|highway|route))?|sr|sh|state\s+(?:hwy|highway|road|route)|hwy|highway|route|rte|fm|rr|farm\s+to\s+market(?:\s+road)?|ranch\s+road|cr|co(?:unty)?\.?\s+(?:road|rd|highway|hwy))[\s-]*\d+[a-z]?(?:\s+(?:frontage|service|access)(?:\s+(?:rd|road|dr|drive))?)?)(?=[\s,]|$)/i.exec(rest);
  if (hw) { out.street = hw[1]; out.city = rest.slice(hw[1].length).trim() || undefined; return out; }
  // no commas: the street ends at its type word (St, Ave, Hwy ...) or trailing direction
  const w = rest.split(' ');
  let end = -1;
  for (let i = 1; i < w.length; i++) {
    const x = w[i].toLowerCase().replace(/\./g, '');
    if (SUFFIX[x]) {
      // "Laurel Ridge Ave", "Mill Creek Rd": a ridge or a creek is part of the name when the real type word follows
      if (LAND_WORDS.has(SUFFIX[x]) && i + 1 < w.length && ROAD_WORDS.has(SUFFIX[w[i + 1].toLowerCase().replace(/\./g, '')])) i++;
      end = i;
      if (i + 1 < w.length && DIRS[w[i + 1].toLowerCase().replace(/\./g, '')]) end = i + 1;
      break;
    }
  }
  if (end >= 0) { out.street = w.slice(0, end + 1).join(' '); out.city = w.slice(end + 1).join(' ') || undefined; }
  else out.street = rest;
  return out;
}

export type Mismatch = 'number' | 'street' | 'state' | 'zip' | 'city';

export interface Candidate {
  number?: string;
  street?: string;
  city?: string;
  state?: string;
  zip?: string;
}

const cityWords = (s: string) => words(s).map((x) => DIRS[x] ?? WORDS[x] ?? x).join(' ');

/** Letters and digits of the street's name only: the key for "the same street" when answers are merged. */
export const streetKey = (s: string) => parseStreet(s).core.replace(/ /g, '');

/** Same street? Name must match; direction and type only count when both sides have them. */
export function sameStreet(a: string, b: string): boolean {
  const x = parseStreet(a), y = parseStreet(b);
  if (!x.core || !y.core) return false;
  // "Bay Lake Trail" = "Baylake Trl", "Mc Donald" = "McDonald": the same letters, only the gap differs
  if (x.core !== y.core && x.core.replace(/ /g, '') !== y.core.replace(/ /g, '')) {
    // "i 15" vs "interstate 15" are both "i 15"; tolerate a missing leading word like "old"
    const xs = x.core.split(' '), ys = y.core.split(' ');
    const shorter = xs.length < ys.length ? xs : ys, longer = xs.length < ys.length ? ys : xs;
    if (!(shorter.length >= 1 && longer.slice(-shorter.length).join(' ') === shorter.join(' ') && /\d|[a-z]{4,}/.test(shorter.join(' ')))) return false;
  }
  if (x.dir && y.dir && x.dir !== y.dir) return false;
  if (x.type && y.type && x.type !== y.type) return false;
  return true;
}

/**
 * "San Michele Road" and "San Michele Avenue": one name, two kinds of street. Often one road that changes its kind
 * at a crossing, but it can be two roads, so it is never taken for the same street in an address check.
 */
export function sameNameOtherType(a: string, b: string): boolean {
  const x = parseStreet(a), y = parseStreet(b);
  return !!x.type && !!y.type && x.type !== y.type && !!x.core && x.core.replace(/ /g, '') === y.core.replace(/ /g, '')
    && !(x.dir && y.dir && x.dir !== y.dir);
}

/** Everything in the request that the candidate contradicts. Empty = consistent. */
export function compareAddress(want: ParsedAddress, got: Candidate): Mismatch[] {
  const bad: Mismatch[] = [];
  if (want.number && (!got.number || got.number.toUpperCase().replace(/\s/g, '') !== want.number.replace(/\s/g, ''))) bad.push('number');
  if (want.street && (!got.street || !sameStreet(want.street, got.street))) bad.push('street');
  if (want.state && got.state && stateCode(got.state) !== want.state) bad.push('state');
  if (want.zip && got.zip && got.zip.slice(0, 5) !== want.zip) bad.push('zip');
  // a city is often written differently (Las Vegas / North Las Vegas): only a clear contradiction counts,
  // and only when the ZIP does not already confirm the place
  if (want.city && got.city && !(want.zip && got.zip && got.zip.slice(0, 5) === want.zip)) {
    const a = cityWords(want.city), b = cityWords(got.city);
    if (!(a.includes(b) || b.includes(a))) bad.push('city');
  }
  return bad;
}
