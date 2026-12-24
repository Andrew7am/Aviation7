/**
 * Foreign currencies into dirhams, on the way into the books.
 *
 * A ticket bought on an airline's own website is paid in whatever the site
 * charges — dollars mostly, euros on Ryanair or Pegasus — and the books are
 * kept in dirhams. The user (15 Dec 2026): every foreign currency is
 * converted to dirhams.
 *
 * The dirham is pegged at 3.67 to the dollar, so that is the dollar's rate,
 * fixed; a riyal bought on an airline's site is 1/1.02 dirhams. The euro is
 * not pegged (4.27 dirhams in May 2026, 3.95 in December), so a euro ticket is converted at its own day's rate: the ECB's
 * euro-to-dollar rate that day, times 3.67 (fxRates.ts fetches it).
 *
 * The original is kept beside the converted figure. Their sheet and the
 * airline's receipt both say "1,323.40 USD", and a ticket that only says
 * "4,856.88 AED" can no longer be matched against either.
 *
 * The database applies the same rule (migration 0053), so a row written by
 * any path is converted; this does it first so the screen shows dirhams the
 * moment a ticket is added.
 */
import type { Ticket } from '../../types';
import { vendorCurrency } from './sourceCurrency';
import { HOME_CURRENCIES } from './homeCurrency';
import { localToday } from './walletOrder';

export const USD_TO_AED = 3.67;
/** A riyal in dirhams, at the 1.02 riyals to the dirham the app adds them up
 *  at everywhere else (the user, 20 Dec 2026). */
export const SAR_TO_AED = Math.round((1 / 1.02) * 1e6) / 1e6; // AED_TO_SAR in sarTotal.ts
const isWebsite = (source?: string | null) => /^\s*airline website\s*$/i.test(source || '');
/** The currencies the books are kept in: never converted. */
export { HOME_CURRENCIES };

const r2 = (n: number) => Math.round(n * 100) / 100;

/** The foreign currency a ticket still has to be converted from, or ''. */
export function foreignCurrency(t: Partial<Ticket>): string {
  const cur = (t.currency || '').trim().toUpperCase();
  if (!cur || t.originalCurrency) return '';
  // A riyal purchase on an airline's site goes in as dirhams too (the user,
  // 20 Dec 2026: Airline Website is kept in dirhams); a riyal vendor's ticket
  // stays in riyals.
  if (cur === 'SAR' && isWebsite(t.source)) return 'SAR';
  if (HOME_CURRENCIES.has(cur)) return '';
  // A vendor's ticket is in the vendor's currency whatever its label says:
  // its figure was never foreign, only the word beside it.
  if (vendorCurrency(t.source) !== null) return '';
  return cur;
}

/** The ticket in dirhams at `rate` dirhams to one unit of its currency. */
export function convertAt<T extends Partial<Ticket>>(t: T, rate: number): T {
  const from = foreignCurrency(t);
  if (!from) return t;
  return {
    ...t,
    amount: r2((t.amount ?? 0) * rate),
    totalDoc: t.totalDoc == null ? t.totalDoc : r2(t.totalDoc * rate),
    commission: t.commission == null ? t.commission : r2(t.commission * rate),
    currency: 'AED',
    originalCurrency: from,
    originalAmount: t.amount ?? 0,
    fxRate: rate,
  };
}

/** The ticket in dirhams, when it was in dollars. Anything else unchanged. */
export function toDirhams<T extends Partial<Ticket>>(t: T): T {
  const from = foreignCurrency(t);
  return from === 'USD' ? convertAt(t, USD_TO_AED) : from === 'SAR' ? convertAt(t, SAR_TO_AED) : t;
}

/**
 * The ticket in dirhams, whatever foreign currency it was in. `rateFor`
 * gives the dirhams to one unit of a currency on a day (fxRates.ts).
 */
export async function inDirhams<T extends Partial<Ticket>>(
  t: T, rateFor: (currency: string, date: string) => Promise<number>,
): Promise<T> {
  const from = foreignCurrency(t);
  if (!from) return t;
  if (from === 'USD') return convertAt(t, USD_TO_AED);
  if (from === 'SAR') return convertAt(t, SAR_TO_AED);
  return convertAt(t, await rateFor(from, t.date || localToday()));
}
