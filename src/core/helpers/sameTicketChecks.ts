/**
 * A ticket both sides hold by number, read once more.
 *
 * The number, the request, the price and the refund were compared; whose
 * ticket it is was not. Twenty kinds of mistake planted in the files that
 * read as closable (24 Dec 2026) showed what went through: a wrong passenger,
 * the same sale or refund in our books twice, a refund above what the ticket
 * cost, and a second purchase on a booking reference that is in one list only
 * (a fare of 1,945.68 and a reissue of 84.00 on their sheet, the first alone
 * in our books).
 */
import type { Ticket } from '../../types';
import type { TeamSheetRow } from '../parsers/teamSheet';
import { namesIn, personWords, samePerson } from './priceByName';

/** Words half the passengers carry: sharing one says nothing. */
const COMMON = /^(BIN|BINT|IBN|ABU|ABD|ABDEL|ABDUL|MOHAM+[AE]D|MUHAM+[AE]D|MOHD|AHMED|AHMAD|VAN|DER|DELA|DOS|SANTOS)$/;
const latin = (ws: string[]) => ws.some(w => /[A-Z]/.test(w));

/** One person, or near enough for a ticket the number already matched: a
 *  supplier cuts names off ("MONTGOME", "JA BISHOP"), so a family name in
 *  common is agreement. */
export function nameAgrees(a: string[], b: string[]): boolean {
  if (samePerson(a, b)) return true;
  const start = (x: string, y: string) => Math.min(x.length, y.length) >= 4 && (x.startsWith(y) || y.startsWith(x));
  /* Not the first word of both: JOHN BISHOP and JOHN GREEN are two people -
     unless it is several names run together, as an airline prints them. */
  if (a.some((x, i) => x.length > 2 && !COMMON.test(x) && b.some((y, j) => (i > 0 || j > 0 || x.length >= 10) && !COMMON.test(y) && (x === y || start(x, y))))) return true;
  /* All a supplier printed is the start of it: "AHMED", "ABDEL HA" for ABDEL HAFIZ. */
  return b.join('').length > 2 && b.every(y => a.some(x => x.startsWith(y)));
}

/**
 * The name on their row when it is nobody on our booking; '' when it agrees
 * or cannot be read. `mates`: everyone we hold on the ticket's booking -
 * their sheet writes the first passenger's name on each ticket of a group
 * (216 of 3,008 rows), and that is their habit, not a wrong ticket.
 */
export function strangerOn(cell: string | undefined, ours: string[], mates: string[]): string {
  const theirs = namesIn(cell || '').map(personWords).filter(w => latin(w) && w.join('').length > 2);
  const known = [...ours, ...mates].map(personWords).filter(latin);
  if (!theirs.length || !ours.map(personWords).some(latin)) return '';
  return theirs.some(t => known.some(k => nameAgrees(t, k))) ? '' : (cell || '').replace(/\s+/g, ' ').trim();
}

/** Our rows that say the same thing twice: one direction, one figure. */
export function twiceInOurs(rows: Ticket[]): Ticket[] {
  const by = new Map<string, Ticket[]>();
  for (const t of rows) {
    if (!t.amount) continue;
    const k = `${(t.amount).toFixed(2)}|${(t.currency || '').toUpperCase()}`;
    by.set(k, [...(by.get(k) ?? []), t]);
  }
  return [...by.values()].find(g => g.length > 1) ?? [];
}

export interface MovementGap { row?: TeamSheetRow; theirs: number[]; ours: number[]; gap: number; currency: string }

/**
 * A booking reference is not one ticket: flydubai, Air Arabia and Riyadh Air
 * sell a fare and later a bag under the same one. So a purchase in one list
 * only is a reference with more purchases on one side and a different total.
 * One row of theirs for two of ours at the same total is not a gap.
 */
export function movementGap(rows: TeamSheetRow[], ours: Ticket[], convert: (v: number, from: string, to: string) => number | null, floor: number, marked: (r: TeamSheetRow) => boolean): MovementGap | null {
  const priced = rows.filter(r => (r.status === 'ISSUED' || r.status === 'UNKNOWN') && (r.cost ?? 0) > 0);
  const sold = ours.filter(t => (t.amount || 0) > 0);
  if (!priced.length || !sold.length || (priced.length === 1 && sold.length === 1)) return null;
  // As many on both sides: a difference is a price, and from 9 Nov the price review's.
  if (priced.length === sold.length && priced.every(marked)) return null;
  const currency = (sold[0].currency || '').toUpperCase();
  if (sold.some(t => (t.currency || '').toUpperCase() !== currency)) return null;
  const same = priced.every(r => (r.currency || '').toUpperCase() === currency);
  const each = priced.map(r => (r.currency.toUpperCase() === currency ? r.cost! : convert(r.cost!, r.currency.toUpperCase(), currency)));
  if (each.some(v => v == null)) return null;
  const theirs = each as number[], mine = sold.map(t => t.amount || 0);
  const total = mine.reduce((n, v) => n + v, 0);
  const gap = Math.round((theirs.reduce((n, v) => n + v, 0) - total) * 100) / 100;
  if (Math.abs(gap) < (same ? floor : Math.max(floor, total * 0.03))) return null;
  // One figure of theirs for several of ours, above them: their price, marked up.
  if (priced.length < sold.length && gap > 0 && priced.every(marked)) return null;
  const near = priced.map((r, i) => ({ r, d: Math.abs(theirs[i] - gap) })).sort((a, b) => a.d - b.d)[0];
  return { row: priced.length > sold.length ? near.r : priced[0], theirs, ours: mine, gap, currency };
}

/**
 * One ticket number their sheet prices on several rows, and our books on
 * fewer. The price check read a single priced row and stood aside for two, so
 * a fare written twice (once in each of two requests) and a purchase put under
 * the ticket's number (94 and 602 dollars, the first alone in our
 * books) both read as agreeing. The rows left over are returned; `elsewhere`
 * says a row is held under a number of its own.
 */
export function pricedTwice(rows: TeamSheetRow[], ours: Ticket[], convert: (v: number, from: string, to: string) => number | null, floor: number, elsewhere: (r: TeamSheetRow, value: number, currency: string) => boolean): { all: TeamSheetRow[]; extra: TeamSheetRow[]; again: boolean; held: number; currency: string } | null {
  const all = rows.filter(r => r.status === 'ISSUED' && (r.cost ?? 0) > 0 && (r.cellTickets ?? 1) <= 1);
  const sold = ours.filter(t => (t.amount || 0) > 0);
  if (all.length < 2 || !sold.length) return null;
  const currency = (sold[0].currency || '').toUpperCase();
  const value = (r: TeamSheetRow) => { const c = (r.currency || '').toUpperCase(); return c === currency ? r.cost! : convert(r.cost!, c, currency); };
  const net = sold.reduce((n, t) => n + (t.amount || 0), 0), fare = sold.reduce((n, t) => n + (t.totalDoc || t.amount || 0), 0);
  const off = (v: number) => Math.min(Math.abs(v - net), Math.abs(v - fare));
  // A currency with no fixed rate is somebody else's figure: never the one we hold.
  const read = all.map(r => ({ r, v: value(r) }));
  if (read.every(x => x.v != null) && off(read.reduce((n, x) => n + x.v!, 0)) < Math.max(floor, net * 0.03)) return null;
  const ourRow = read.filter(x => x.v != null).sort((a, b) => off(a.v!) - off(b.v!))[0]?.r ?? all[0];
  const extra = read.filter(x => x.r !== ourRow && !elsewhere(x.r, x.v ?? 0, currency)).map(x => x.r);
  /* The same figure, or the same money in the other currency. */
  const near = (x: TeamSheetRow, y: TeamSheetRow) => x.cost === y.cost
    || (value(x) != null && value(y) != null && Math.abs(value(x)! - value(y)!) <= value(y)! * 0.03);
  const again = extra.every(x => all.some(y => y !== x && near(x, y)));
  return extra.length ? { all, extra, again, held: net, currency } : null;
}
