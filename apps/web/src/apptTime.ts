/**
 * Appointment times from a rate confirmation: in which time zone a stop is, and its local date + time as an instant.
 * A time without a zone is the local time of that stop (that is how US shippers write it).
 */

/** Main IANA zone of each state; split states are refined by longitude below (approximate lines). */
const STATE_TZ: Record<string, string> = {
  WA: 'America/Los_Angeles', OR: 'America/Los_Angeles', CA: 'America/Los_Angeles', NV: 'America/Los_Angeles',
  ID: 'America/Boise', MT: 'America/Denver', WY: 'America/Denver', UT: 'America/Denver', CO: 'America/Denver',
  AZ: 'America/Phoenix', NM: 'America/Denver',
  ND: 'America/Chicago', SD: 'America/Chicago', NE: 'America/Chicago', KS: 'America/Chicago', OK: 'America/Chicago',
  TX: 'America/Chicago', MN: 'America/Chicago', IA: 'America/Chicago', MO: 'America/Chicago', AR: 'America/Chicago',
  LA: 'America/Chicago', WI: 'America/Chicago', IL: 'America/Chicago', MS: 'America/Chicago', AL: 'America/Chicago',
  TN: 'America/Chicago',
  MI: 'America/Detroit', IN: 'America/Indiana/Indianapolis', OH: 'America/New_York', KY: 'America/New_York',
  GA: 'America/New_York', FL: 'America/New_York', SC: 'America/New_York', NC: 'America/New_York', VA: 'America/New_York',
  WV: 'America/New_York', MD: 'America/New_York', DE: 'America/New_York', DC: 'America/New_York', PA: 'America/New_York',
  NJ: 'America/New_York', NY: 'America/New_York', CT: 'America/New_York', RI: 'America/New_York', MA: 'America/New_York',
  VT: 'America/New_York', NH: 'America/New_York', ME: 'America/New_York',
  AK: 'America/Anchorage', HI: 'Pacific/Honolulu',
};

const NAMES: Record<string, string> = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT', delaware: 'DE',
  'district of columbia': 'DC', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA',
  kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN',
  mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ',
  'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR',
  pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT',
  vermont: 'VT', virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY',
};

/** Two-letter state from an address or place label ("Atlanta, Georgia", "Laredo, TX 78045"), or null. */
export function stateOf(text: string): string | null {
  const parts = text.split(',').map((x) => x.trim()).reverse();
  for (const part of parts) {
    const m = /^([A-Z]{2})(?:\s+\d{5}(?:-\d{4})?)?$/.exec(part);
    if (m && STATE_TZ[m[1]]) return m[1];
    const n = NAMES[part.toLowerCase().replace(/\s+\d{5}(?:-\d{4})?$/, '')];
    if (n) return n;
  }
  const m = /\b([A-Z]{2})\s+\d{5}(?:-\d{4})?\b/.exec(text);
  return m && STATE_TZ[m[1]] ? m[1] : null;
}

/** IANA zone of a stop. `guessed` is true when only the longitude could be used. */
export function zoneAt(text: string, lat: number | null, lon: number | null): { tz: string; guessed: boolean } {
  const st = stateOf(text);
  if (st) {
    let tz = STATE_TZ[st];
    if (lon !== null && lat !== null) {
      // the parts of split states that keep the neighbour's time (simplified lines)
      if (st === 'TX' && lon < -104.9) tz = 'America/Denver';
      if (st === 'FL' && lon < -85.0) tz = 'America/Chicago';
      if (st === 'KY' && lon < -86.0) tz = 'America/Chicago';
      if (st === 'TN' && lon > -85.2) tz = 'America/New_York';
      if (st === 'IN' && lon < -86.95 && (lat > 41.0 || lat < 38.5)) tz = 'America/Chicago';
      if (st === 'MI' && lon < -87.6) tz = 'America/Chicago';
      if ((st === 'ND' && lon < -101.3 && lat < 47.3) || (st === 'SD' && lon < -100.5) || (st === 'NE' && lon < -101.5) || (st === 'KS' && lon < -101.6)) tz = 'America/Denver';
      if (st === 'OR' && lon > -117.9 && lat < 44.5) tz = 'America/Boise';
      if (st === 'ID' && lat > 45.5) tz = 'America/Los_Angeles';
    }
    return { tz, guessed: false };
  }
  if (lon === null) return { tz: 'America/Chicago', guessed: true };
  const tz = lon < -114.5 ? 'America/Los_Angeles' : lon < -101.5 ? 'America/Denver' : lon < -86.5 ? 'America/Chicago' : 'America/New_York';
  return { tz, guessed: true };
}

/** Offset of a zone at an instant, in minutes (local = UTC + offset). */
function offsetMin(tz: string, ms: number): number {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    .formatToParts(ms).reduce<Record<string, number>>((a, x) => { if (x.type !== 'literal') a[x.type] = Number(x.value); return a; }, {});
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}

/**
 * Local wall time in a zone -> instant. Daylight saving is handled by the zone rules:
 * a time that happens twice (fall back) takes the first, one that does not exist (spring forward) moves forward.
 */
export function localToMs(y: number, mo: number, d: number, h: number, mi: number, tz: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  let ms = guess - offsetMin(tz, guess) * 60000;
  const again = guess - offsetMin(tz, ms) * 60000;
  if (again !== ms) ms = Math.min(ms, again);
  return ms;
}

/** Stop details from a document: kept in memory with the trip, never stored or put into links. */
export interface Appt {
  /** first and last moment of the window (equal for a fixed appointment); null when only a date is known */
  fromMs: number | null;
  toMs: number | null;
  fcfs: boolean;
  tz: string;
  tzGuessed: boolean;
  /** as written in the document */
  text: string;
}
export interface StopInfo { name?: string; phone?: string; ref?: string; appt?: Appt }

/** Last moment the stop counts as on time: the end of the window, or the appointment itself. */
export const deadlineOf = (a: Appt | undefined): number | null => (a ? a.toMs ?? a.fromMs : null);
