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
 *
 * And the counts (28 Dec 2026): tickets, refunds, EMDs and voids the same on
 * both sides. That one is on the file, so it is asked when a close would leave
 * the file with nothing open. UAEVP858 stood at 80 tickets against their 20,
 * and one reason typed against a price would have closed it.
 *
 * Neither stops the admin (28 Dec 2026, the same day): "I want to close without
 * a reason; if I want to change something I will". What differs is shown, OK
 * closes, and the log keeps what was shown. An account that closes for its own
 * office still writes the reason.
 */
import type { Ticket } from '../../types';
import type { TeamSheetRow } from '../parsers/teamSheet';
import { compareTeamSheet, countsAgree, reqParts, ticketsBehind, type DocTypeCount } from './teamSheetCompare';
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

/** What the person is told: which tickets, and both figures. */
export function holdMessage(lines: PriceLine[]): string {
  const f = (n: number | null) => (n == null ? '-' : n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  return `${lines.length} price${lines.length === 1 ? ' is' : 's are'} below our net with no reason written.\n\n`
    + lines.slice(0, 8).map(l => `${l.req}  ${l.docs.slice(0, 2).join(' / ')}  charged ${f(l.toOps)}, ours ${f(l.net)} ${l.currency}`).join('\n')
    + (lines.length > 8 ? `\n… and ${lines.length - 8} more` : '');
}

const isOpen = (t: Ticket) => !t.closed && (t.status || '').toUpperCase() !== 'FUND';
const partsOf = (t: Ticket) => reqParts(withoutAvMark(t.reqNum || ''));

/** The requests this close would finish: nothing under them left open. */
export function requestsFinished(ids: string[], tickets: Ticket[]): string[] {
  const want = new Set(ids);
  const closing = new Set(tickets.filter(t => want.has(t.id) && isOpen(t)).flatMap(partsOf));
  for (const t of tickets) if (isOpen(t) && !want.has(t.id)) for (const p of partsOf(t)) closing.delete(p);
  return [...closing].sort();
}

type Kind = keyof ReturnType<typeof compareTeamSheet>['docTypes'];
export interface CountHold {
  req: string;
  /** Nothing of theirs names it. */
  notOnSheet: boolean;
  off: { kind: Kind; count: DocTypeCount }[];
  /** On both sides, under two requests. The counts agree on these - the
   *  document is on their sheet - and the file is still not theirs. */
  misfiled: { ticket: string; ours: string; theirs: string }[];
}

/**
 * The finished requests whose counts are not the same on both sides - the Team
 * Sheet Check's own counts for one request, not a second opinion.
 *
 * `sheet` holds at least the rows naming each request and the rows carrying
 * its tickets; more does no harm. A label of ours that is no client's request
 * (GENERAL EXPENSES, ADM) is on no sheet of theirs, and is not asked about.
 */
export function heldByCount(
  requests: string[], tickets: Ticket[], sheet: TeamSheetRow[], opts: Parameters<typeof compareTeamSheet>[4] = {},
): CountHold[] {
  const out: CountHold[] = [];
  for (const req of requests) {
    // By name, never "the only request in the file": these rows were looked up, not dropped in.
    const own = sheet.filter(r => reqParts(r.reqNum).includes(req));
    const behind = ticketsBehind(own, [req], tickets), mine = new Set(own);
    const rows = [...own, ...sheet.filter(r => !mine.has(r) && r.serial && behind.has(r.serial))];
    if (!rows.length && !/^(KSA|UAE|EGY)/.test(req)) continue;
    const { docTypes, findings } = compareTeamSheet(rows, tickets, [req], {}, opts);
    const off = (Object.keys(docTypes) as Kind[]).filter(k => !countsAgree(docTypes[k])).map(kind => ({ kind, count: docTypes[kind] }));
    const misfiled = findings.filter(f => f.verdict === 'REQ_DIFFERS' && !f.explained)
      .map(f => ({ ticket: f.serial || f.pnr, ours: f.reqNum, theirs: f.theirReq }));
    if (off.length || misfiled.length) out.push({ req, notOnSheet: !own.length, off, misfiled });
  }
  return out;
}

const KIND_LABEL: Record<Kind, string> = { tickets: 'Tickets', refunds: 'Refunds', emds: 'EMDs', voids: 'Voids' };
const some = (xs: string[], n = 3) => xs.slice(0, n).join(', ') + (xs.length > n ? ` +${xs.length - n}` : '');

/** What the person is asked: each count on both sides, and what is missing where. */
export function countMessage(held: CountHold[]): string {
  return held.slice(0, 5).map(h => [
    `${h.req}: ${h.off.length ? 'the counts are not the same on both sides' : 'tickets are filed under another request'}${h.notOnSheet ? ' (no row on their sheet names it)' : ''}.`,
    ...h.off.flatMap(({ kind, count: c }) => [
      `  ${KIND_LABEL[kind]}: ours ${c.ours}, their sheet ${c.theirs}`,
      ...(c.missingOnTheirs.length ? [`     not on their sheet: ${some(c.missingOnTheirs)}`] : []),
      ...(c.missingInOurs.length ? [`     not in our books: ${some(c.missingInOurs)}`] : [])]),
    ...[...new Set(h.misfiled.map(m => `${m.ours || 'no request'}|${m.theirs || 'no request'}`))].map(pair => {
      const [ours, theirs] = pair.split('|'), ts = h.misfiled.filter(m => (m.ours || 'no request') === ours && (m.theirs || 'no request') === theirs);
      return `  ${ts.length} ticket${ts.length === 1 ? '' : 's'} ours under ${ours}, theirs under ${theirs}: ${some(ts.map(t => t.ticket))}`;
    }),
  ].join('\n')).join('\n\n')
    + (held.length > 5 ? `\n\n… and ${held.length - 5} more requests` : '');
}

/** The browser's own boxes, or a test's. */
export interface Boxes { confirm(m: string): boolean; prompt(m: string): string | null; alert(m: string): void }

/**
 * Asks about what differs, and answers with what the log keeps - '' when there
 * was nothing to ask, null when the tickets stay open.
 *
 * The counts first: a file not moved on their sheet reads as a price too low.
 * `mustExplain` is the office account: a price needs its reason written in the
 * Team Sheet Check, a count needs one typed here. The admin only presses OK.
 */
export function askToClose(counts: CountHold[], prices: PriceLine[], mustExplain: boolean, box: Boxes): string | null {
  if (!counts.length && !prices.length) return '';
  const message = [counts.length ? countMessage(counts) : '', prices.length ? holdMessage(prices) : ''].filter(Boolean).join('\n\n');
  const note = ' - ' + [counts.length ? `counts differ (${counts.map(h => h.req).join(', ')})` : '',
    prices.length ? `${prices.length} below our net with no reason` : ''].filter(Boolean).join(', ');
  if (!mustExplain) return box.confirm(`${message}\n\nClose anyway?`) ? note : null;
  if (prices.length) {
    box.alert(`Not closed.\n\n${message}\n\nWrite the reason in Team Sheet Check (type the request number), then close.`);
    return null;
  }
  const why = box.prompt(`${message}\n\nNot closed. To close it as it is, write why:`)?.trim();
  return why ? `${note}: ${why}` : null;
}
