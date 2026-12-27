/**
 * The trip facts go to the AI in English ("Sat, Dec 26, 9:34 PM PST"), and it often copies them so into a Russian or
 * Romanian answer. Here the dates and clock times are written as everywhere else on the page ("сб, 26 дек., 21:34 PST").
 * A message to the broker stays in English.
 */
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DATE = new RegExp(`\\b(${DAYS.join('|')}), (${MONTHS.join('|')}) (\\d{1,2})\\b(,)?`, 'g');
const CLOCK = /\b(\d{1,2}):([0-5]\d) ?(AM|PM)\b/g;

export function localDates(text: string, locale: string): string {
  if (locale === 'en-US' || /^\s*Hello team/m.test(text)) return text;
  const day = (i: number) => new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(Date.UTC(2023, 0, 1 + i)); // Jan 1, 2023 is a Sunday
  const date = (mo: number, d: number) => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(Date.UTC(2024, mo, d));
  return text
    .replace(DATE, (all, wd: string, mo: string, d: string, comma = '') => (+d >= 1 && +d <= 31 ? `${day(DAYS.indexOf(wd))}, ${date(MONTHS.indexOf(mo), +d)}${comma}` : all))
    .replace(CLOCK, (all, h: string, mi: string, half: string) => (+h >= 1 && +h <= 12 ? `${(+h % 12) + (half === 'PM' ? 12 : 0)}:${mi}` : all));
}
