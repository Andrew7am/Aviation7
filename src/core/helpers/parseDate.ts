/** Which way round a slash date like 06/09/2026 should be read.
 *
 *  Only ever matters when both halves are 12 or less — the reading is then
 *  genuinely ambiguous and no amount of inspection settles it, so the format
 *  has to say. Left out, a slash date is read month first, which is what this
 *  function has always assumed and what every builtin parser was written
 *  against, and a hyphened one ("05-09-2026") day first, the way it is
 *  written wherever hyphens are used for it. */
export type DateOrder = 'mdy' | 'dmy';

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august',
  'september', 'october', 'november', 'december'];
/** "Oct", "OCT", "SEPT", "October" -> its number; anything else 0. */
const monthOf = (w: string): number => {
  const s = w.toLowerCase();
  return s.length < 3 ? 0 : MONTHS.findIndex(m => m.startsWith(s)) + 1;
};
const pad = (n: number) => String(n).padStart(2, '0');

/** yyyy-MM-dd, or '' when the calendar has no such day (31 February). Written
 *  out rather than taken through toISOString(): a date read as local midnight
 *  is the day before in UTC, and the office runs at UTC+2 and +3. */
const ymd = (y: number, m: number, d: number): string => {
  if (!(m >= 1 && m <= 12 && d >= 1)) return '';
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate() ? `${String(y).padStart(4, '0')}-${pad(m)}-${pad(d)}` : '';
};
const fullYear = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));

/** "28-Dec" names no year. This year's, unless that is over a month ahead:
 *  December's report opened in January is last year's. */
const yearFor = (m: number, d: number, now = new Date()): number => {
  const y = now.getFullYear();
  return Date.UTC(y, m - 1, d) - Date.UTC(y, now.getMonth(), now.getDate()) > 31 * 86400000 ? y - 1 : y;
};

export function parseDate(raw: unknown, order?: DateOrder, now?: Date): string {
  // Blank/unparseable input returns '' — NEVER "today". A "today" fallback
  // is non-deterministic: the same source row gets a different date every
  // time it's re-parsed, which silently breaks duplicate detection (dupKey
  // includes date) for any row with a missing date field — exactly the kind
  // of no-ticket/no-PNR placeholder row this happens to correlate with.
  if (raw === null || raw === undefined || raw === '') return '';
  let s = String(raw).trim();
  if (!s || s === '0') return '';

  // Excel serial. Lower bound is 10000 (1927) rather than 40000 so a genuine
  // old date survives — Ibtekar's export writes epoch dates, and 25569 is
  // exactly 1970-01-01. Bare small numbers ("1", "0", "2070") are NOT serials
  // in any real report and are left to fall through, so they can't be turned
  // into an invented date.
  const serial = Number(s);
  if (!isNaN(serial) && serial >= 10000 && serial < 60000)
    return new Date(Math.floor(serial - 25569) * 86400000).toISOString().split('T')[0];

  // yyyy-MM-dd, alone or opening a timestamp: the day as written, whatever
  // time or zone follows it.
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/);
  if (m) return ymd(+m[1], +m[2], +m[3]);

  // A time after the date says nothing about the day ("10/22/2026  2:27:45PM").
  s = s.replace(/[\s,T]+\d{1,2}:\d{2}.*$/i, '').trim();

  // yyyy/MM/dd, yyyy.MM.dd, yyyyMMdd
  m = s.match(/^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/) ?? s.match(/^((?:19|20)\d{2})(\d{2})(\d{2})$/);
  if (m) return ymd(+m[1], +m[2], +m[3]);

  // The month in letters: "05-Sep-2026", "5 Sep 2026", "05SEP26", "05-OCT",
  // "Sep 5, 2026". Unambiguous however it is punctuated.
  m = s.match(/^(\d{1,2})[\s\-/.]*([A-Za-z]{3,9})\.?(?:[\s\-/.,]*(\d{4}|\d{2}))?$/);
  let mon = m ? monthOf(m[2]) : 0;
  if (m && mon) return ymd(m[3] ? fullYear(m[3]) : yearFor(mon, +m[1], now), mon, +m[1]);
  m = s.match(/^([A-Za-z]{3,9})\.?[\s\-/.]*(\d{1,2})(?:st|nd|rd|th)?[\s\-/.,]+(\d{4}|\d{2})$/);
  mon = m ? monthOf(m[1]) : 0;
  if (m && mon) return ymd(fullYear(m[3]), mon, +m[2]);

  // dd.MM.yyyy — the dot form Turkish Airlines (and most European carriers)
  // export. Always day-first: "31.07.2026" can only be the 31st, and left to
  // a generic reading JS takes it US-style as MM.dd, silently swapping day
  // and month on every date that could be either ("02.08.2026" became 7 Feb
  // instead of 2 Aug) and rejecting the ones that couldn't.
  m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})$/);
  if (m) return ymd(fullYear(m[3]), +m[2], +m[1]);

  // MM/dd/yy(yy), or dd/MM when the format has declared itself day-first.
  //
  // "06/09/2026" is a real September 6th to half the world and a real June 9th
  // to the other half; nothing in the string decides it. Reading it the wrong
  // way round does not fail loudly — it files the ticket in the wrong month
  // and quietly moves money between two periods' totals. So the caller says,
  // and the default stays what every builtin parser was written against.
  // Where only one reading is a day at all, that one is it: "13/9/2026".
  m = s.match(/^(\d{1,2})([/-])(\d{1,2})\2(\d{4}|\d{2})$/);
  if (m) {
    const y = fullYear(m[4]), a = +m[1], b = +m[3];
    return (order ?? (m[2] === '-' ? 'dmy' : 'mdy')) === 'dmy'
      ? ymd(y, b, a) || ymd(y, a, b)
      : ymd(y, a, b) || ymd(y, b, a);
  }

  // Last resort. Whatever date the vendor wrote is kept EXACTLY as written,
  // however odd the year looks — Ibtekar's report genuinely contains
  // 1970-01-01 rows, and blanking them would hide a real data problem the
  // agency needs to see and chase with the vendor. A wrong-looking date on
  // screen is honest; a silently emptied one is not.
  //
  // The one thing not allowed is INVENTING a date: JS happily turns "1" into
  // 2001, "2070" into the year 2070 and "Row 5" into 1 May 2001, so nothing
  // without a four-figure year in it is read here at all.
  if (/^-?\d+(\.\d+)?$/.test(s) || !/\d{4}/.test(s)) return '';
  const fallback = new Date(s);
  return isNaN(fallback.getTime()) ? '' : ymd(fallback.getFullYear(), fallback.getMonth() + 1, fallback.getDate());
}
