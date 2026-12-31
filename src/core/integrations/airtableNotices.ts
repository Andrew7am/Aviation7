/**
 * What a change on the team's Airtable means for our books.
 *
 * Every notice waits for a person. None of them writes on its own: a request
 * moved on their side may be their mistake, and a supplier's figure is still
 * the one that is paid. What a notice carries is exactly what accepting it
 * would do, so the person reads the change and the consequence together.
 *
 *   REQ_CHANGED  their request on a ticket we hold moved     -> move ours
 *   REFUND       their sheet refunded a ticket we hold        -> look; the supplier's report credits it
 *   VOID         their sheet voided a ticket we hold          -> look
 *   PRICE        their cost on a ticket we hold changed       -> look; the supplier's figure stands
 *   REFUND_MISSING  their sheet refunds a ticket we hold, our books have no refund -> wait for it, or record it
 *   REQ_SPLIT    a ticket sold on one request and refunded on another -> look
 *
 * Names and cabins are offered only where the row is one passenger for
 * certain - one document, or a conjunction pair - because their row carries
 * one name and a cell of six tickets is six people.
 */
import type { AirtableTicketRow, FieldChange } from './airtable';
import { reqParts } from '../helpers/teamSheetCompare';
import { cleanPax } from '../parsers/shared';
import type { PendingTicket } from '../../types';
import { dedupeKey } from '../helpers/pendingFromFindings';

export type NoticeKind = 'REQ_CHANGED' | 'NAME' | 'CABIN' | 'REFUND' | 'VOID' | 'PRICE' | 'ONLINE_TICKET' | 'NOT_IN_BOOKS'
  | 'REFUND_MISSING' | 'REQ_SPLIT' | 'VOID_BILLED'
  /** Their sheet and our books cannot both be right (sheetDataIssues.ts). */
  | 'SHEET_DATA';

export interface Notice {
  kind: NoticeKind;
  dedupe_key: string;
  record_id: string;
  ticket_no: string;
  ticket_ids: string[];
  req_num: string;
  title: string;
  detail: string;
  payload: Record<string, unknown>;
}

export interface LedgerLite {
  id: string; ticketNo: string; pnr?: string; reqNum?: string; passengerName?: string; airlineCode?: string;
  cabinClass?: string; source?: string; amount?: number; status?: string; currency?: string;
  /** For a refund application: the ticket it pays back. */
  relatedTicket?: string;
}

/** A document's key: the ten-digit serial, or the reference itself (a PNR). */
export const docKey = (t: string) => {
  const d = (t || '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : (t || '').replace(/\s+/g, '').toUpperCase();
};

export function ledgerIndex(ledger: LedgerLite[]): Map<string, LedgerLite[]> {
  const m = new Map<string, LedgerLite[]>();
  for (const t of ledger) {
    const k = docKey(t.ticketNo);
    if (!k) continue;
    if (!m.has(k)) m.set(k, []);
    m.get(k)!.push(t);
  }
  return m;
}

/** One passenger for certain: one document, or two consecutive serials
 *  written as a conjunction ("176-5512845110-11"). */
export function onePassenger(r: AirtableTicketRow): boolean {
  if (r.serials.length === 1) return true;
  if (r.serials.length !== 2) return false;
  const [a, b] = r.serials.map(Number);
  return Number.isFinite(a) && b - a === 1 && /\d{10}-\d{1,2}\b/.test(r.ticket_cell.replace(/\s+/g, ''));
}

const PLACEHOLDER = /NOT FOUND|^CLIENT NAME|^UNKNOWN|^GROUP\b|^N\/?A$|^CC$|^TBA$|^TBC$/;
export function usableName(raw: string): string {
  const n = cleanPax(raw || '').toUpperCase().replace(/\s+/g, ' ').trim()
    .replace(/^(MR|MRS|MS|MISS|MSTR|DR)\s+|\s+(MR|MRS|MS|MISS|MSTR)$/g, '').trim();
  return n.length >= 3 && !PLACEHOLDER.test(n) && /[A-Z]/.test(n) ? n : '';
}

const CABINS: [RegExp, string][] = [[/premium/i, 'PREMIUM_ECONOMY'], [/first/i, 'FIRST'], [/business/i, 'BUSINESS'], [/economy/i, 'ECONOMY']];
export function usableCabin(raw: string): string {
  if (!raw || /;|,|\band\b/i.test(raw) || /couldn|determin|unknown/i.test(raw)) return '';
  return CABINS.find(([re]) => re.test(raw))?.[1] ?? '';
}

const money = (v: string) => (v === '' ? '' : Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

/**
 * The notices one sync raises: from what changed on each record, and - for
 * names and cabins - from what a record now offers that we lack.
 */
export function noticesFor(
  rows: AirtableTicketRow[], changes: Map<string, FieldChange[]>, ledger: Map<string, LedgerLite[]>,
): Notice[] {
  const out: Notice[] = [];
  for (const r of rows) {
    const ours = r.serials.flatMap(s => ledger.get(docKey(s)) ?? []);
    if (!ours.length) continue;
    const label = r.ticket_cell.replace(/\s+/g, ' ').slice(0, 60) || r.pnr;
    const base = { record_id: r.record_id, ticket_no: label, req_num: r.req_num };
    const ch = changes.get(r.record_id) ?? [];
    const changed = (f: keyof AirtableTicketRow) => ch.find(c => c.field === f);

    // Their request moved: offer to move the tickets of ours not already under it.
    const req = changed('req_num');
    if (req && r.req_num) {
      const want = new Set(reqParts(r.req_num));
      /* Only the half of the ticket this row is about: a refund row moved
         moves our refund, a sale row our sale. 5513427841's refund row went
         to KSAML482 while its sale stayed on KSAML2325, and "Move ours"
         would have taken the sale along with it. */
      const refundRow = /refund/i.test(r.status || '');
      const move = ours.filter(t => ((t.amount || 0) < 0) === refundRow)
        .filter(t => !reqParts(t.reqNum).some(k => want.has(k)));
      if (move.length) out.push({ ...base, kind: 'REQ_CHANGED',
        dedupe_key: `REQ|${r.record_id}|${r.req_num}`,
        ticket_ids: move.map(t => t.id),
        title: `Request changed on their sheet: ${req.old || '(none)'} → ${r.req_num}`,
        detail: `${label}: ours is under ${[...new Set(move.map(t => t.reqNum || '(none)'))].join(', ')}. Accept to move ${move.length} ticket${move.length === 1 ? '' : 's'} of ours to ${r.req_num}.`,
        payload: { from: req.old, to: r.req_num, ours: move.map(t => ({ id: t.id, ticketNo: t.ticketNo, reqNum: t.reqNum })) } });
    }

    // Names and cabins are not notices: they are filled from the row by its
    // number, with nobody asked (airtableDetails).

    const st = changed('status');
    if (st && /refund/i.test(r.status)) out.push({ ...base, kind: 'REFUND',
      dedupe_key: `REFUND|${r.record_id}|${r.refund_amount ?? ''}`,
      ticket_ids: ours.map(t => t.id),
      title: `Refunded on their sheet: ${label}${r.refund_amount != null ? ` · ${money(String(r.refund_amount))} ${r.currency}` : ''}`,
      detail: `Their sheet now says ${r.status}. The supplier's report is what credits it - check it has, or follow up.`,
      payload: { status: r.status, refund: r.refund_amount } });
    else if (changed('refund_amount') && r.refund_amount != null) out.push({ ...base, kind: 'REFUND',
      dedupe_key: `REFUND|${r.record_id}|${r.refund_amount}`,
      ticket_ids: ours.map(t => t.id),
      title: `Refund amount changed on their sheet: ${label} · ${money(changed('refund_amount')!.old)} → ${money(String(r.refund_amount))} ${r.currency}`,
      detail: `The supplier's report is what credits it - compare with it.`,
      payload: { refund: r.refund_amount } });
    // A void is read off the sheet as it stands: voidsBilled.
    const price = changed('net_cost');
    if (price && r.net_cost != null) out.push({ ...base, kind: 'PRICE',
      dedupe_key: `PRICE|${r.record_id}|${r.net_cost}`,
      ticket_ids: ours.map(t => t.id),
      title: `Cost changed on their sheet: ${label} · ${money(price.old)} → ${money(String(r.net_cost))} ${r.currency}`,
      detail: `We hold ${ours.map(t => `${money(String(t.amount ?? 0))} ${t.currency || ''}`.trim()).join(' / ')}. The supplier's figure is the one paid - nothing changes unless you correct it.`,
      payload: { from: price.old, to: r.net_cost } });
  }
  return out;
}

/**
 * Refunds on their sheet that our books do not hold.
 *
 * The team rarely changes a row's status to refunded: they add a second row,
 * "Cancelled/Refunded", beside the Issued one. Nothing on the old row moved,
 * so the change-driven REFUND notice above never fired - 4862343302's
 * 1,906.70 and 4862343309's 966.00, added on 9 October, reached Ibtekar's
 * statement two days later without anybody here being told. This reads the
 * sheet as it stands instead: every refunded row whose ticket we hold as a
 * sale with no refund against it is a notice, until the refund arrives.
 *
 * A ticket we do not hold at all is NOT_IN_BOOKS's question, not this one.
 *
 * Only refund rows added from REFUND_NOTICES_FROM on: the older ones (March
 * to August) were left to the request reviews rather than the bell.
 */
export const REFUND_NOTICES_FROM = '2026-09-30T21:00:00Z'; // 1 October 2026, Riyadh time

/**
 * The tickets our refunds give money back on: the refund's own number, and
 * the ticket it names when it came in as an application under a number of its
 * own - 0079555403 refunding 5513427781, whose question stayed open in To
 * Review from 28 to 31 Dec 2026 while the bell's had closed.
 */
export const refundedDocs = (lines: { ticket_no: string | null; related_ticket?: string | null; amount: number | string | null }[]): Set<string> =>
  new Set(lines.filter(t => Number(t.amount) < 0)
    .flatMap(t => [docKey(t.ticket_no || ''), t.related_ticket ? docKey(t.related_ticket) : '']).filter(Boolean));

export function missingRefunds(rows: AirtableTicketRow[], index: Map<string, LedgerLite[]>,
                               from: string = REFUND_NOTICES_FROM): Notice[] {
  const out: Notice[] = [];
  const seen = new Set<string>();
  const since = Date.parse(from);
  /* A refund that came in as an application under a number of its own -
     0079533084 refunding 5512129240 - is a refund we hold. */
  const viaApplication = new Set<string>();
  for (const list of index.values()) for (const t of list)
    if ((t.amount || 0) < 0 && t.relatedTicket) viaApplication.add(docKey(t.relatedTicket));
  /* A refund of ours on the same booking, for the same amount, under a
     ticket their sheet does not refund: their row names the wrong ticket of
     the booking. 5513658205's 780.00 is ours under 5513727227. The Team
     Sheet Check pairs it the same way (REFUND_OTHER_NUMBER). */
  const theirRefunded = new Set(rows.filter(r => /refund/i.test(r.status || '')).flatMap(r => r.serials.map(docKey)));
  const ourRefunds = [...index.values()].flat().filter(t => (t.amount || 0) < 0);
  const heldElsewhere = (k: string, pnr: string, amount: number | null) => amount != null && !!pnr
    && ourRefunds.some(t => {
      const of = docKey(t.relatedTicket || t.ticketNo);
      return of !== k && !theirRefunded.has(of) && Math.abs(Math.abs(t.amount || 0) - Math.abs(amount)) < 1
        && (t.pnr || '').toUpperCase().split(/[|,/\s]+/).includes(pnr);
    });
  for (const r of rows) {
    if (!/refund/i.test(r.status || '')) continue;
    if (!(Date.parse(r.created_at || '') >= since)) continue;
    for (const s of r.serials) {
      const k = docKey(s);
      if (!k || seen.has(k)) continue;
      const ours = index.get(k) ?? [];
      /* A sale we hold is any issue of ours, at 0 too: 4862479143 was
         reissued on KSAML2533 for nothing more (its money is on 4862405610),
         and its refund of 448.50 on their sheet (16 Nov 2026) never reached
         the bell because only a positive amount counted as a sale. */
      const sales = ours.filter(t => (t.amount || 0) >= 0 && !/void|fund/i.test(t.status || ''));
      if (!sales.length || ours.some(t => (t.amount || 0) < 0) || viaApplication.has(k)) continue;
      const amount = r.refund_amount ?? (r.serials.length === 1 ? r.net_cost : null);
      if (heldElsewhere(k, (r.pnr || '').toUpperCase(), amount)) continue;
      seen.add(k);
      const src = sales[0]?.source || 'the supplier';
      const sale = sales.reduce((n, t) => n + (t.amount || 0), 0);
      const added = (r.created_at || '').slice(0, 10);
      out.push({
        kind: 'REFUND_MISSING', dedupe_key: `REFUND_MISSING|${k}`, record_id: r.record_id, ticket_no: k,
        ticket_ids: ours.map(t => t.id), req_num: r.req_num || ours[0]?.reqNum || '',
        title: `Refund not in our books: ${k}${amount != null ? ` · ${money(String(amount))} ${r.currency}` : ''}${r.req_num ? ` · ${r.req_num}` : ''}`,
        detail: `Their sheet refunds it${added ? ` (row added ${added})` : ''}; our books hold the sale (${sale ? money(String(sale)) : 'a reissue at no extra cost'})`
          + ` and no refund. Waiting in To Review: it closes by itself when the refund comes in with ${src}'s report`
          + ' or statement.',
        payload: { refund: amount, currency: r.currency, source: src, added, pnr: r.pnr, portal: r.portal,
          cell: r.ticket_cell, theirReq: r.req_num, airline: sales[0]?.airlineCode ?? '',
          passenger: sales[0]?.passengerName ?? '' },
      });
    }
  }
  return out;
}

/**
 * Tickets their sheet voids that our books still hold as a sale.
 *
 * A void moves no money, so a ticket the team voided and we hold at a price
 * is money we are carrying for nothing - or a void that never happened.
 * 4862765248: voided on their sheet on 4 Nov, billed 1,876.00 on Ibtekar's
 * statement. The old notice fired only when a row's status changed, and the
 * bell never showed it: four sat open from October unseen.
 *
 * Read off the sheet as it stands, every run, from every void row. A ticket
 * stays on the list until our books say it is settled - a refund that takes
 * the sale back to nothing, or the document in our Voids register - or until
 * their sheet stops calling it void. A ticket they voided and also list as
 * issued on another row is a reissue under the same number, not this.
 */
export function voidsBilled(rows: AirtableTicketRow[], index: Map<string, LedgerLite[]>, voided: Set<string>): Notice[] {
  const out: Notice[] = [];
  const seen = new Set<string>();
  const live = new Set(rows.filter(r => /^(issued|reissue)$/i.test((r.status || '').trim())).flatMap(r => r.serials.map(docKey)));
  for (const r of rows) {
    if (!/void/i.test(r.status || '')) continue;
    for (const s of r.serials) {
      const k = docKey(s);
      if (!k || seen.has(k) || voided.has(k) || live.has(k)) continue;
      const ours = index.get(k) ?? [];
      const sales = ours.filter(t => (t.amount || 0) > 0);
      const sold = sales.reduce((n, t) => n + (t.amount || 0), 0);
      const back = ours.filter(t => (t.amount || 0) < 0).reduce((n, t) => n - (t.amount || 0), 0);
      const net = Math.round((sold - back) * 100) / 100;
      if (!sales.length || net <= 0.005) continue;
      seen.add(k);
      const src = sales[0].source || 'the supplier';
      const cur = sales[0].currency || r.currency || '';
      const req = r.req_num || sales[0].reqNum || '';
      out.push({
        kind: 'VOID_BILLED', dedupe_key: `VOID_BILLED|${k}`, record_id: r.record_id, ticket_no: k,
        ticket_ids: ours.map(t => t.id), req_num: req,
        title: `Void on their sheet, billed in ours: ${k} · ${money(String(net))} ${cur}${req ? ` · ${req}` : ''}`,
        detail: `Their sheet marks it Void; our books hold it as a sale from ${src} with nothing back against it.`
          + ` If ${src} voided it, record it in Voids or wait for the refund; if it was issued, their sheet needs the row put right.`
          + ' Closes by itself once either side says so.',
        payload: { net, currency: cur, source: src, pnr: r.pnr, cell: r.ticket_cell, theirReq: r.req_num, status: r.status },
      });
    }
  }
  return out;
}

/**
 * Each missing refund as a To Review item, waiting for the supplier.
 *
 * The bell said so and nothing else did: "Seen" closed the notice and the
 * refund was in nobody's list - 2540225899 and four more of KSAML2257's,
 * 14,000 dirhams each. In To Review it waits like a missing ticket does,
 * and closes by itself when the refund arrives with the supplier's report.
 * Stored negative, as every refund is, which is what that closing reads.
 */
export function refundProposals(notices: Notice[], userId: string, newId: () => string): PendingTicket[] {
  return notices.filter(n => n.kind === 'REFUND_MISSING').map(n => {
    const p = n.payload as Record<string, any>;
    const amount = p.refund != null ? -Math.abs(Number(p.refund)) : 0;
    return {
      id: newId(), userId, ticketNo: n.ticket_no, source: p.source === 'the supplier' ? '' : (p.source || ''),
      date: p.added || '', amount, commission: 0, totalDoc: Math.abs(amount), reqNum: (n.req_num || '').toUpperCase(),
      pnr: (p.pnr || '').toUpperCase(), passengerName: p.passenger || '', airlineCode: p.airline || '', route: '',
      status: 'REFUND', currency: (p.currency || 'AED') as PendingTicket['currency'], transactionType: 'REFUND', vendorReference: '',
      origin: 'AIRTABLE', theirPortal: p.portal || '', theirReq: p.theirReq || '', theirCost: p.refund ?? undefined,
      theirGroup: 1, theirCell: p.cell || '', finding: 'REFUND_NOT_IN_LEDGER', note: n.detail || '',
      heldBack: false, heldBackWhy: '', state: 'PENDING',
      dedupe: dedupeKey('TEAM_SHEET', n.ticket_no, '', 'REFUND_NOT_IN_LEDGER'),
    };
  });
}

/** A request number, not a marker - REFUND, ACM, CREDIT, DXB are not requests. */
const isRequest = (k: string) => /^[A-Z]{2,6}\d{2,6}$/.test(k);

/**
 * A ticket sold on one request and refunded on another.
 *
 * 5513427844: sold under KSAML2325, refunded on a row the team filed under
 * KSAFM2466. Each request then reads complete on its own - one holds a sale
 * with nothing back on it, the other a refund of a ticket it never sold -
 * and the client of either is billed off half the story. Read from their
 * sheet and our books together; only refunds from REFUND_NOTICES_FROM on,
 * like the missing-refund notice, so the old ones do not flood the bell.
 */
export function splitRequests(rows: AirtableTicketRow[], ledger: LedgerLite[], from: string = REFUND_NOTICES_FROM): Notice[] {
  const since = Date.parse(from);
  type Side = { sale: Set<string>; refund: Set<string>; recent: boolean; record: string };
  const docs = new Map<string, Side>();
  const get = (k: string) => docs.get(k) ?? (docs.set(k, { sale: new Set(), refund: new Set(), recent: false, record: '' }), docs.get(k)!);
  const serial10 = (s: string) => { const d = docKey(s); return /^\d{10}$/.test(d) ? d : ''; };
  for (const r of rows) {
    if (/hold|void/i.test(r.status || '')) continue;
    const refund = /refund/i.test(r.status || '');
    for (const s of r.serials) {
      const k = serial10(s);
      if (!k) continue;
      const d = get(k);
      for (const q of reqParts(r.req_num || '').filter(isRequest)) (refund ? d.refund : d.sale).add(q);
      if (refund && Date.parse(r.created_at || '') >= since) { d.recent = true; d.record = r.record_id; }
    }
  }
  for (const t of ledger) {
    const refund = (t.amount || 0) < 0;
    const k = serial10(refund ? (t.relatedTicket || t.ticketNo) : t.ticketNo);
    if (!k || !docs.has(k) && !refund) continue;
    const d = get(k);
    for (const q of reqParts(t.reqNum || '').filter(isRequest)) (refund ? d.refund : d.sale).add(q);
  }
  const out: Notice[] = [];
  for (const [k, d] of docs) {
    if (!d.recent || !d.sale.size || !d.refund.size || [...d.refund].some(q => d.sale.has(q))) continue;
    const sale = [...d.sale].sort().join(', '), refund = [...d.refund].sort().join(', ');
    out.push({
      kind: 'REQ_SPLIT', dedupe_key: `REQ_SPLIT|${k}|${sale}|${refund}`, record_id: d.record, ticket_no: k,
      ticket_ids: ledger.filter(t => docKey(t.ticketNo) === k || docKey(t.relatedTicket || '') === k).map(t => t.id),
      req_num: refund,
      title: `Sold and refunded on different requests: ${k} · sold ${sale} · refunded ${refund}`,
      detail: `The sale is filed under ${sale} and its refund under ${refund}. Each request reads complete on its own;`
        + ' if the refund belongs to the request it was sold on, move it there.',
      payload: { sale: [...d.sale], refund: [...d.refund] },
    });
  }
  return out;
}
