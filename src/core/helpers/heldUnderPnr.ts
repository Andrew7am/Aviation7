/**
 * A sale typed by hand under its ticket number, reported by its portal under
 * the booking reference.
 *
 * Air Arabia's report names a ticket by PNR for some sales and by number for
 * others; the person typing it in has the ticket in front of them. 68CA4Q is
 * in our books as "51 42387292530", and the report calling it 68CA4Q would
 * have gone in beside it as a second sale. The two are one when the vendor,
 * the booking, the direction and the money all agree within a week, and one
 * side was named by the booking itself.
 *
 * Each row held answers for one incoming row only: a booking of two seats at
 * the same fare is two rows on both sides.
 */
import type { Ticket } from '../../types';
import { BOOKING_DAYS_APART } from './ticketIdentity';
import { fromSheetOrHand } from './supplierProof';

const up = (s?: string) => (s || '').trim().toUpperCase();
const day = (d?: string) => Date.parse((d || '').slice(0, 10));

/** Rows worth asking the books about by booking: named by their own PNR. */
export const namedByPnr = (t: Pick<Ticket, 'ticketNo' | 'pnr'>): boolean => !!up(t.pnr) && up(t.ticketNo) === up(t.pnr);

export function heldUnderPnr(incoming: Ticket[], onThesePnrs: Ticket[]): Map<string, Ticket> {
  const used = new Set<string>();
  const out = new Map<string, Ticket>();
  for (const t of incoming) {
    if (!namedByPnr(t) || !t.amount) continue;
    const h = onThesePnrs.find(o => !used.has(o.id)
      && up(o.pnr) === up(t.pnr) && up(o.ticketNo) !== up(t.ticketNo)
      && fromSheetOrHand(o)
      && up(o.source) === up(t.source) && up(o.currency) === up(t.currency)
      && Math.abs((o.amount || 0) - t.amount) < 0.01
      && !(Math.abs(day(o.date) - day(t.date)) / 86_400_000 > BOOKING_DAYS_APART));
    if (h) { used.add(h.id); out.set(t.id, h); }
  }
  return out;
}
