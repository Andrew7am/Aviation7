import type { Ticket } from '../../types';
import type { PriceLine } from './priceReview';
import type { ProfitSheetRow } from './aviationProfit';
import { ticketMatchKey } from './ticketIdentity';
import { portalSource } from '../config/teamPortals';
import { convertPeg } from './teamSheetCompare';

/**
 * What is wrong with the data, not the prices: a row of theirs, or a ticket of
 * ours, that cannot both be right (the user, 29 Nov 2026 - "wherever it is, in
 * the review and in the bell"). Read off the price review's own lines, so the
 * file review, the request profile and the bell all say the same thing.
 *
 *   VOID_CHARGED        void in our Voids register, still charged to operations
 *   REFUND_NOT_IN_OURS  a Refund Amount on their sheet, no refund in our books
 *   NO_REFUND_AMOUNT    refunded in our books, no Refund Amount on their sheet
 *   REFUND_ON_LIVE_ROW  a Refund Amount on a row still marked Issued/Reissue
 *   CURRENCY_WRONG      our own figure written in another currency
 *   TWO_CURRENCIES      one booking's rows in two currencies
 *   NO_TICKET_NUMBER    a charge on a row with only a booking reference, or
 *                       with nothing readable in the ticket column at all
 *   SECOND_CHARGE       a second charge under a number we hold only once
 */
export type DataIssueKind = 'VOID_CHARGED' | 'REFUND_NOT_IN_OURS' | 'NO_REFUND_AMOUNT' | 'REFUND_ON_LIVE_ROW'
  | 'CURRENCY_WRONG' | 'TWO_CURRENCIES' | 'NO_TICKET_NUMBER' | 'SECOND_CHARGE';

export const DATA_ISSUE_LABEL: Record<DataIssueKind, string> = {
  VOID_CHARGED: 'Void, still charged to operations',
  REFUND_NOT_IN_OURS: 'Refund on their sheet, not in our books',
  NO_REFUND_AMOUNT: 'Refunded in ours, no Refund Amount on theirs',
  REFUND_ON_LIVE_ROW: 'Refund Amount on a row still Issued',
  CURRENCY_WRONG: 'Currency written wrong',
  TWO_CURRENCIES: 'One booking in two currencies',
  NO_TICKET_NUMBER: 'No ticket number on their row',
  SECOND_CHARGE: 'Charged again, and we hold it once',
};
/** Who puts it right. */
export const DATA_ISSUE_FIX: Record<DataIssueKind, string> = {
  VOID_CHARGED: 'The team marks it void and takes the charge off - or the void is not one and our Voids entry is wrong.',
  REFUND_NOT_IN_OURS: 'Find the refund in the supplier\'s report - or the team wrote a Refund Amount nobody refunded.',
  NO_REFUND_AMOUNT: 'The team writes what operations got back.',
  REFUND_ON_LIVE_ROW: 'The team marks the row Cancelled/Refunded.',
  CURRENCY_WRONG: 'The team corrects the currency on its row.',
  TWO_CURRENCIES: 'The team writes the booking in one currency.',
  NO_TICKET_NUMBER: 'The team writes the ticket number in.',
  SECOND_CHARGE: 'A purchase our books lack (a seat, a bag, a change) - record it; or the team wrote the row twice and takes one off.',
};

export interface DataIssue {
  kind: DataIssueKind;
  /** Stable across runs: the bell dedupes on it. */
  key: string;
  req: string; docs: string[]; currency: string;
  /** The money in question, in `currency`. */
  amount: number;
  recordIds: string[];
  detail: string;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const fmt = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const idsOf = (l: PriceLine) => l.key.replace(/^(PRICE|REFUND|AV|ROW)\|/, '').replace(/\|[A-Z]{3}$/, '').split('+');

export function sheetDataIssues(lines: PriceLine[], rows: ProfitSheetRow[] = []): DataIssue[] {
  const out: DataIssue[] = [];
  const push = (kind: DataIssueKind, l: PriceLine, amount: number, detail: string, key = idsOf(l).join('+')) =>
    out.push({ kind, key: `${kind}|${key}`, req: l.req, docs: l.docs, currency: l.currency, amount: r2(amount), recordIds: idsOf(l), detail });

  /* A void charged and given back in full is settled: only what is left counts. */
  const voids = new Map<string, { charged: number; back: number; line: PriceLine }>();
  for (const l of lines) {
    if (l.code !== 'VOID_CHARGED' && l.code !== 'VOID_GIVEN_BACK') continue;
    const k = `${l.req}|${[...l.docs].sort().join('/')}|${l.currency}`;
    const v = voids.get(k) ?? { charged: 0, back: 0, line: l };
    if (l.code === 'VOID_CHARGED') { v.charged += l.toOps; v.line = l; } else v.back += l.toOps;
    voids.set(k, v);
  }
  for (const [k, v] of voids) {
    const left = r2(v.charged - v.back);
    if (left > 1) push('VOID_CHARGED', v.line, left,
      `Voided in our Voids register; their sheet charges operations ${fmt(left)} ${v.line.currency} for it.`, k);
  }
  for (const l of lines) {
    if (l.code === 'REFUND_NOT_IN_OURS') push('REFUND_NOT_IN_OURS', l, l.toOps,
      `Their Refund Amount ${fmt(l.toOps)} ${l.currency}; no refund of it in our books.`);
    if (l.code === 'NO_REFUND_AMOUNT' && (l.ours ?? []).length) {
      const back = r2((l.ours ?? []).reduce((n, p) => n + Math.abs(p.amount), 0));
      push('NO_REFUND_AMOUNT', l, back, `Refunded ${fmt(back)} in our books; their row has no Refund Amount, so what operations got back is not known.`);
    }
    if (l.result === 'CURRENCY_WRONG') push('CURRENCY_WRONG', l, l.toOps,
      `Their ${fmt(l.toOps)} is written in ${l.writtenAs}; it is our own figure in ${l.currency}.`);
    if (l.code === 'NO_TICKET_NUMBER') push('NO_TICKET_NUMBER', l, l.toOps,
      `${fmt(l.toOps)} ${l.currency} on a row with only a booking reference: nothing to match it on.`);
  }
  /* One booking in two currencies: one issue for the booking, not one per currency. */
  const two = new Map<string, PriceLine[]>();
  for (const l of lines) if (l.code === 'TWO_CURRENCIES' && l.kind === 'SALE') {
    const k = idsOf(l).join('+'); two.set(k, [...(two.get(k) ?? []), l]);
  }
  for (const [k, ls] of two) push('TWO_CURRENCIES', ls[0], ls[0].toOps,
    `Their rows for it are in ${ls.map(l => `${fmt(l.toOps)} ${l.currency}`).join(' and ')}.`, k);
  /* A Refund Amount on a row the team left Issued. */
  const byId = new Map(rows.map(r => [r.record_id, r]));
  for (const l of lines) {
    if (l.kind !== 'REFUND') continue;
    for (const id of idsOf(l)) {
      const r = byId.get(id);
      if (!r || !(r.refund_amount ?? 0) || !/^(issued|reissue)$/i.test((r.status || '').trim())) continue;
      out.push({ kind: 'REFUND_ON_LIVE_ROW', key: `REFUND_ON_LIVE_ROW|${id}`, req: r.req_num, docs: l.docs, currency: (r.currency || '').toUpperCase(),
        amount: r2(r.refund_amount ?? 0), recordIds: [id],
        detail: `Refund Amount ${fmt(r.refund_amount ?? 0)} on a row still marked ${r.status}.` });
    }
  }
  return out.sort((a, b) => a.req.localeCompare(b.req) || a.kind.localeCompare(b.kind));
}

/** Rows added before this were settled by hand, in the request reviews - the
 *  day the bell's refund notices start from too (1 October 2026, Riyadh time). */
export const NOT_HELD_FROM = '2026-09-30T21:00:00Z';

/**
 * The charges on their sheet that nothing in our books answers, though the
 * check has a heading for the row and so nobody was asked about them.
 *
 * Each charge is paired with one sale of ours: by its number first, the
 * nearest price first, then by its booking: a sale at the same price, then
 * one no row of theirs names. What is left is said when it is one of two:
 *
 *   NO_TICKET_NUMBER  "1pc" on UAEVP923, 370.00 for a bag (28 Dec 2026): the
 *                     check calls the row unreadable and stops there.
 *   SECOND_CHARGE     84.00 on UAECO854 (5 Nov 2026), under a booking we
 *                     bought once for 1,945.68: the number is in our books,
 *                     so the row read as held.
 *
 * A number we do not hold at all is To Review's, and so is a booking of an
 * airline website or a low-cost carrier with no number and nothing of ours on
 * it. All of it closes by itself once the ticket arrives, the number is
 * written, or the extra row is taken off.
 */
export function chargesNotHeld(rows: ProfitSheetRow[], ledger: Ticket[], from: string = NOT_HELD_FROM): DataIssue[] {
  const refs = (s?: string | null) => (s || '').toUpperCase().split(/[|,/\s]+/).filter(Boolean);
  const docsOf = (r: ProfitSheetRow) => [...new Set([...r.serials.map(ticketMatchKey),
    ...String(r.emd || '').split(/[^0-9]+/).map(ticketMatchKey).filter(k => /^\d{10}$/.test(k))].filter(Boolean))];
  const soldByPnr = (portal?: string | null) => {
    const m = portalSource(portal || '');
    return ['Airline Website', 'AirArabia', 'FlyDubai', 'Flynas'].includes(m.source) || m.choices.some(c => /flyadeal/i.test(c));
  };
  const cur = (c?: string | null) => (c || '').toUpperCase();
  const gap = (r: ProfitSheetRow, t: Ticket) => {
    const v = cur(r.currency) === cur(t.currency) ? r.net_cost! : convertPeg(r.net_cost!, cur(r.currency), cur(t.currency));
    return v == null ? Infinity : Math.abs(v - (t.amount || 0));
  };

  const live = rows.filter(r => /^(issued|reissue)$/i.test((r.status || '').trim()));
  const charges = live.filter(r => (r.net_cost ?? 0) > 0).map(r => ({ r, docs: docsOf(r) }));
  const sales = ledger.filter(t => (t.amount || 0) > 0);
  const byDoc = new Map<string, Ticket[]>();
  for (const t of sales) { const k = ticketMatchKey(t.ticketNo || ''); if (k) byDoc.set(k, [...(byDoc.get(k) ?? []), t]); }

  const used = new Set<string>(), taken = new Map<string, number>();
  const take = (r: ProfitSheetRow, t: Ticket) => { used.add(t.id); taken.set(r.record_id, (taken.get(r.record_id) ?? 0) + 1); };
  /* A row's own number before one it only names in the EMD column: a bag is
     often written there beside its ticket, and again on a row of its own
     (207.00 on KSAML2533, 540.00 on UAEVP923). A cell of several tickets
     carries one price for them all, and takes them all. */
  const pairs = charges.flatMap(c => {
    const own = new Set(c.r.serials.map(ticketMatchKey));
    return c.docs.flatMap(k => (byDoc.get(k) ?? []).map(t => {
      const off = own.size > 1 ? 0 : gap(c.r, t);
      return { c, t, off, rank: !own.has(k) ? 3 : own.size > 1 ? 1 : off < 1 ? 0 : 2 };
    }));
  });
  for (const { c, t } of pairs.sort((a, b) => a.rank - b.rank || a.off - b.off))
    if (!used.has(t.id) && (taken.get(c.r.record_id) ?? 0) < c.docs.length) take(c.r, t);

  const named = new Set(live.flatMap(docsOf));
  /* At our own price a sale answers whatever it is called: a row reading "fz"
     for a booking another row of theirs names (KSAML1857). At any other price,
     only a sale none of their rows names. */
  for (const same of [true, false]) for (const { r } of charges) {
    if (taken.has(r.record_id)) continue;
    const want = new Set(refs(r.pnr));
    const t = sales.find(x => !used.has(x.id) && refs(x.pnr).some(p => want.has(p))
      && (same ? gap(r, x) < 1 : !named.has(ticketMatchKey(x.ticketNo || ''))));
    if (t) take(r, t);
  }

  const since = Date.parse(from), out: DataIssue[] = [];
  for (const { r, docs } of charges) {
    if (taken.has(r.record_id) || !(Date.parse(r.issued_at || '') >= since)) continue;
    const cell = (r.ticket_cell || '').trim(), pnr = (r.pnr || '').trim().toUpperCase(), want = new Set(refs(r.pnr));
    const amount = `${fmt(r.net_cost!)} ${cur(r.currency)}`;
    const issue = (kind: DataIssueKind, doc: string, detail: string) => out.push({ kind, key: `${kind}|${r.record_id}`, req: r.req_num, docs: [doc],
      currency: cur(r.currency), amount: r2(r.net_cost!), recordIds: [r.record_id], detail });
    const byPnr = !docs.length && want.size > 0 && soldByPnr(r.portal);
    const held = docs.length ? docs.flatMap(k => byDoc.get(k) ?? [])
      : byPnr ? sales.filter(t => [...refs(t.pnr), ticketMatchKey(t.ticketNo || '')].some(p => want.has(p))) : [];

    if (held.length) {
      /* Two rows of theirs for one sale of ours: the fare and the bag we
         entered as one figure. Their total is ours, and nothing is missing. */
      const others = charges.filter(x => x.r !== r && (x.docs.some(k => docs.includes(k)) || (byPnr && refs(x.r.pnr).some(p => want.has(p)))));
      const c0 = cur(held[0].currency), total = held.reduce((n, t) => n + (t.amount || 0), 0);
      const theirs = [r, ...others.map(x => x.r)].map(x => cur(x.currency) === c0 ? x.net_cost! : convertPeg(x.net_cost!, cur(x.currency), c0));
      if (held.every(t => cur(t.currency) === c0) && theirs.every(v => v != null)
        && Math.abs(theirs.reduce<number>((n, v) => n + v!, 0) - total) <= Math.max(5, total * 0.03)) continue;
      const again = others.some(x => x.r.net_cost === r.net_cost && cur(x.r.currency) === cur(r.currency));
      const doc = docs.find(k => byDoc.has(k)) ?? pnr, reqs = [...new Set(held.map(t => (t.reqNum || '').trim()).filter(q => q && q !== r.req_num))];
      issue('SECOND_CHARGE', doc, `${amount} under ${doc}, and what we hold there (${held.map(t => `${fmt(t.amount || 0)} ${cur(t.currency)}`).join(' + ')}`
        + `${reqs.length ? `, ${reqs.join(', ')}` : ''}) answers another row of theirs.${again ? ' The other row has the same price.' : ''}`);
    } else if (!docs.length && !byPnr) {
      issue('NO_TICKET_NUMBER', pnr || cell || r.record_id, `${amount} on a row whose ticket column ${/[A-Z0-9]/i.test(cell) ? `reads "${cell}"` : 'is blank'};`
        + ` nothing of ours${pnr ? ` on ${pnr}` : ''} can be it.`);
    }
  }
  return out;
}
