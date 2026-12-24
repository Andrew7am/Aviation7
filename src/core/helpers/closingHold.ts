/**
 * The price rule, wherever a ticket is closed.
 *
 * "Below net blocks closing until a reason is written" (26 Nov 2026) was
 * kept by the Team Sheet Check alone: the ticket list, the request page and
 * the bulk button closed the very same ticket without a word. The rule is on
 * the ticket, not on the screen.
 *
 * Only the tickets being closed are asked about: a loss on one ticket of a
 * file does not stop another being closed by itself. Reopening is free.
 */
import type { Ticket } from '../../types';
import type { ProfitSheetRow } from './aviationProfit';
import type { Explanation } from './sheetMemory';
import { blocksClosing, priceReview, type PriceLine } from './priceReview';
import { withoutAvMark } from './aviationMark';
import { ticketMatchKey } from './ticketIdentity';

/** The requests whose sheet rows have to be read before these can be closed. */
export function requestsToCheck(ids: string[], tickets: Ticket[]): string[] {
  const want = new Set(ids);
  return [...new Set(tickets.filter(t => want.has(t.id) && !t.closed && (t.status || '').toUpperCase() !== 'FUND')
    .map(t => withoutAvMark(t.reqNum || '').trim().toUpperCase()).filter(Boolean))];
}

export function heldByPrice(
  ids: string[], tickets: Ticket[], sheet: ProfitSheetRow[], reasons: Explanation[], voided: string[], requests: string[],
): PriceLine[] {
  if (!requests.length) return [];
  const want = new Set(ids);
  const closing = tickets.filter(t => want.has(t.id) && !t.closed);
  const side = (n: number) => (n < 0 ? 'REFUND' : 'SALE');
  const docs = new Set(closing.map(t => `${ticketMatchKey(t.ticketNo)}|${side(t.amount || 0)}`));
  const written = new Map(reasons.map(e => [e.findingKey, e.fingerprint]));
  return priceReview(sheet, tickets, { voided, requests, wholeFile: true })
    .filter(l => blocksClosing(l) && written.get(l.key) !== l.fingerprint
      && l.docs.some(d => docs.has(`${ticketMatchKey(d)}|${l.kind}`)));
}

/** What the person is told: which tickets, and where the reason is written. */
export function holdMessage(lines: PriceLine[]): string {
  const f = (n: number | null) => (n == null ? '-' : n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  return `Not closed: ${lines.length} price${lines.length === 1 ? ' is' : 's are'} below our net with no reason written.\n\n`
    + lines.slice(0, 8).map(l => `${l.req}  ${l.docs.slice(0, 2).join(' / ')}  charged ${f(l.toOps)}, ours ${f(l.net)} ${l.currency}`).join('\n')
    + (lines.length > 8 ? `\n… and ${lines.length - 8} more` : '')
    + '\n\nWrite the reason in Team Sheet Check (type the request number), then close.';
}
