import type { Ticket } from '../../types';
import { PROFIT_FROM } from '../config/profit';
import { riyadhDay, type ProfitSheetRow } from './aviationProfit';
import { priceReview, PRICE_TOLERANCE, type PriceLine } from './priceReview';
import { sheetDataIssues, DATA_ISSUE_FIX } from './sheetDataIssues';
import { isHiddenProfit, withoutAvMark } from './aviationMark';
import { ticketMatchKey } from './ticketIdentity';
import { inSar } from './sarTotal';
import type { Explanation } from './sheetMemory';

/**
 * The aviation team's profit, one rule for every ticket: what operations paid
 * less what it cost us, after refunds.
 *
 * The page before this showed 3,647 riyals while the refunds marked AV alone
 * were 55,204, counted slips on their sheet as losses, and used "aviation
 * profit" for another figure than a file's review did - the user took it to
 * their manager and neither could follow it (28 Dec 2026). So now:
 *
 *   - the lines are the price review's own, so the page and a file agree;
 *   - each is put under where its money came from, and those add up to it;
 *   - what somebody has to settle first is listed, and is in no total;
 *   - nothing since 9 Nov is dropped: it is counted, or it is listed.
 */
export type ProfitSource = 'AV' | 'COMMISSION' | 'ABOVE_PRICE' | 'REFUND_KEPT' | 'BELOW_COST' | 'REFUND_OVER' | 'AT_COST' | 'REFUND_SAME';
export const SOURCES: { id: ProfitSource; label: string; note: string; always?: boolean }[] = [
  { id: 'AV', label: 'Refunds we kept', note: 'The airline paid us back; marked AV, so not given to operations', always: true },
  { id: 'COMMISSION', label: 'Airline commission', note: 'Sold at the ticket price; the commission is ours', always: true },
  { id: 'ABOVE_PRICE', label: 'Sold above the ticket price', note: 'What was added on top', always: true },
  { id: 'REFUND_KEPT', label: 'Part of a refund kept', note: 'Operations got back less than the supplier refunded' },
  { id: 'BELOW_COST', label: 'Sold below cost', note: 'Operations paid less than the ticket cost us' },
  { id: 'REFUND_OVER', label: 'Refund given over', note: 'Operations got back more than the supplier refunded' },
  { id: 'AT_COST', label: 'Sold at cost, no commission', note: 'No profit; a riyal or less is rounding' },
  { id: 'REFUND_SAME', label: 'Refund passed on in full', note: 'No profit; a riyal or less is rounding' },
];

export interface ProfitItem {
  key: string; kind: 'SALE' | 'REFUND'; req: string; docs: string[]; member: string; day: string; currency: string;
  /** Operations paid; on a refund, what operations got back. */
  paid: number;
  /** What it cost us; on a refund, what the supplier paid us back. */
  cost: number;
  /** paid - cost; on a refund, cost - paid. */
  profit: number;
  /** The same in riyals: its parts, each rounded, added up. */
  sar: number;
  parts: { source: ProfitSource; amount: number; sar: number }[];
  /** How the profit comes about, in one line. */
  say: string;
  /** Something to look at before relying on it. */
  warn?: string;
  /** A price far from the cost that somebody checked and counted. */
  checkedBy?: string;
}

export type AsideKind = 'UNDECIDED_REFUND' | 'VOID_CHARGED' | 'FAR_PRICE' | 'SHEET_ONLY' | 'BOOKS_ONLY';
export const ASIDE: Record<AsideKind, { label: string; fix: string }> = {
  UNDECIDED_REFUND: { label: 'Refund received, nobody said whose it is',
    fix: 'Ours: write -AV after its request in the ticket list. Operations\u2019: the team writes the Refund Amount on their sheet.' },
  VOID_CHARGED: { label: 'Void ticket still charged on their sheet', fix: DATA_ISSUE_FIX.VOID_CHARGED },
  FAR_PRICE: { label: 'Price far from the cost: check it is not a slip', fix: 'A slip: the team corrects their sheet. Right as it is: Count it.' },
  SHEET_ONLY: { label: 'On their sheet, not matched to our books yet', fix: 'Counted by itself once the supplier\u2019s report brings the ticket in.' },
  BOOKS_ONLY: { label: 'In our books, not on their sheet yet', fix: 'Counted by itself once the team writes it on their sheet.' },
};
export interface AsideItem {
  key: string; kind: AsideKind; req: string; docs: string[]; day: string; currency: string; amount: number; say: string;
  /** What a decision to count it is kept against: other figures, asked again. */
  fingerprint?: string;
}

export interface ProfitReport {
  items: ProfitItem[]; aside: AsideItem[];
  /** The airlines' commission from 1 January to the day before PROFIT_FROM. In
   *  no total: what operations paid then was the cost, so whose it is cannot be read. */
  earlierCommission: Record<string, number>;
}

/** A gap this wide on one row is looked at before it is called profit or loss.
 *  On 28 Dec 2026 every one was a digit written wrong on their sheet: 5,560 for
 *  a refund of 8,660, 9,550 for a ticket of 9,950. */
export const FAR = 500;
const PREFIX = 'PROFIT|';
export const countKey = (itemKey: string) => `${PREFIX}${itemKey}`;

const r2 = (n: number) => Math.round(n * 100) / 100;
const fmt = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const idsOf = (key: string) => key.replace(/^(PRICE|REFUND|AV|ROW)\|/, '').replace(/\|[A-Z]{3}$/, '').split('+');
/** A supplier's debit or credit memo: ours to pay or claim, no ticket of anybody's. */
const isMemo = (t: Ticket) => /^(ADM|ACM|FUND)$/i.test(t.status || '') || /^(ADM|ACM)$/i.test((t.reqNum || '').trim());

/** Where a compared line's money came from. The parts add up to its profit. */
function partsOf(l: PriceLine): { source: ProfitSource; amount: number }[] {
  const profit = l.profit!, team = l.markup!, commission = l.commission ?? 0;
  if (l.result === 'AV_PROFIT') return [{ source: 'AV', amount: profit }];
  if (l.kind === 'SALE') {
    if (profit < -PRICE_TOLERANCE) return [{ source: 'BELOW_COST', amount: profit }];
    if (profit <= PRICE_TOLERANCE) return [{ source: 'AT_COST', amount: profit }];
    if (team > PRICE_TOLERANCE) return [...(commission ? [{ source: 'COMMISSION' as const, amount: commission }] : []), { source: 'ABOVE_PRICE', amount: r2(profit - commission) }];
    // At the price, or below it with part of the commission given away: what is left of the commission.
    return [{ source: 'COMMISSION', amount: profit }];
  }
  /* On a refund the commission is what the supplier took back: commission's, not the refund's. */
  return [{ source: team > PRICE_TOLERANCE ? 'REFUND_KEPT' : team < -PRICE_TOLERANCE ? 'REFUND_OVER' : 'REFUND_SAME', amount: r2(profit - commission) },
    ...(commission ? [{ source: 'COMMISSION' as const, amount: commission }] : [])];
}

function sayOf(l: PriceLine, sale: Ticket | undefined): string {
  const c = l.commission ?? 0, price = l.price!, net = l.net!, given = l.toOps;
  if (l.result === 'AV_PROFIT') return `${sale ? `The ticket cost ${fmt(sale.amount)}. ` : ''}The airline refunded ${fmt(net)}; operations was given nothing back.`;
  if (l.kind === 'REFUND') {
    const took = c ? ` The airline took back ${fmt(Math.abs(c))} commission.` : '';
    return Math.abs(l.markup!) <= PRICE_TOLERANCE ? `Operations got back what was refunded.${took}`
      : `The supplier refunded ${fmt(price)}; operations got back ${fmt(given)}.${took}`;
  }
  const ours = l.ours ?? [], cur = [...new Set(ours.map(o => o.currency))];
  const from = l.converted && cur.length === 1 && cur[0] !== l.currency ? ` (${fmt(ours.reduce((n, o) => n + o.amount, 0))} ${cur[0]} in our books)` : '';
  if (!c) return Math.abs(l.profit!) <= PRICE_TOLERANCE ? `Sold at what it cost${from}. No commission on it.` : `It cost ${fmt(net)}${from}; sold at ${fmt(given)}.`;
  if (Math.abs(l.markup!) <= PRICE_TOLERANCE) return `Sold at the ticket price. The airline gives ${fmt(c)} commission${from}.`;
  return `Ticket price ${fmt(price)}${from}, sold at ${fmt(given)}. The airline gives ${fmt(c)} commission.`;
}

export interface ProfitReportOptions { voided?: Iterable<string>; /** The price gaps somebody counted: `explain(countKey, fingerprint, ...)`. */ decisions?: Explanation[] }

/** `rows`: their sheet from PROFIT_FROM, with the older rows of the same tickets (AirtableService.profitRows). */
export function profitReport(rows: ProfitSheetRow[], ledger: Ticket[], opts: ProfitReportOptions = {}): ProfitReport {
  const voided = [...(opts.voided ?? [])], gone = new Set(voided.map(ticketMatchKey).filter(Boolean));
  const counted = new Map((opts.decisions ?? []).filter(d => d.findingKey.startsWith(PREFIX)).map(d => [d.findingKey, d]));
  const dayOf = new Map(rows.map(r => [r.record_id, riyadhDay(r.issued_at)]));
  const pnrOf = new Map(rows.map(r => [r.record_id, (r.pnr || '').trim()]));
  /* Read whole and cut to the days after: read from 9 Nov, a refund row whose
     Issued row is older was taken for a sale at the fee that was kept (UAEVP771,
     seven tickets, 8,640 dirhams of loss that was not one). */
  const lines = priceReview(rows, ledger, { voided, wholeFile: true });
  const day = (l: PriceLine) => (l.kind === 'SALE' ? idsOf(l.key).map(i => dayOf.get(i) || l.issued).sort()[0] : '') || l.issued;
  const since = lines.map(l => ({ l, day: day(l) })).filter(x => x.day >= PROFIT_FROM || x.l.result === 'AV_PROFIT');

  const byDoc = new Map<string, Ticket[]>();
  for (const t of ledger) { const k = ticketMatchKey(t.ticketNo || ''); if (k) byDoc.set(k, [...(byDoc.get(k) ?? []), t]); }
  const byId = new Map(ledger.map(t => [t.id, t]));
  const items: ProfitItem[] = [], aside: AsideItem[] = [];

  for (const { l, day: d } of since) {
    const base = { req: withoutAvMark(l.req), docs: l.docs.length ? l.docs : [...new Set(idsOf(l.key).map(i => pnrOf.get(i) ?? '').filter(Boolean))], day: d, currency: l.currency };
    if (l.result === 'NOT_COMPARED') {
      // A void is netted below; a refund with no amount is on our side of it, further down.
      if (l.code === 'VOID_CHARGED' || l.code === 'VOID_GIVEN_BACK' || Math.abs(l.toOps) < 0.005) continue;
      aside.push({ ...base, key: l.key, kind: 'SHEET_ONLY', amount: l.kind === 'SALE' ? l.toOps : -l.toOps, say: l.why || 'Not compared' });
      continue;
    }
    /* The ticket an AV refund pays back: its own number, or the one it names. */
    const av = l.result === 'AV_PROFIT' ? byId.get(idsOf(l.key)[0]) : undefined;
    const sale = av && [av.ticketNo, av.relatedTicket].flatMap(n => byDoc.get(ticketMatchKey(n || '')) ?? []).find(t => (t.amount || 0) > 0);
    const say = sayOf(l, sale);
    const decision = counted.get(countKey(l.key)), checked = decision?.fingerprint === l.fingerprint ? decision : undefined;
    if (l.result !== 'AV_PROFIT' && Math.abs(l.markup!) > FAR && !checked) {
      aside.push({ ...base, key: l.key, kind: 'FAR_PRICE', amount: l.markup!, say, fingerprint: l.fingerprint });
      continue;
    }
    const parts = partsOf(l).map(p => ({ ...p, sar: inSar({ [l.currency]: p.amount }) }));
    if (parts.some(p => p.sar.left.length)) {
      aside.push({ ...base, key: l.key, kind: 'SHEET_ONLY', amount: l.toOps, say: `In ${l.currency}, with no rate to riyals` });
      continue;
    }
    items.push({ ...base, key: l.key, kind: l.kind, member: l.member, paid: l.toOps, cost: l.net!, profit: l.profit!,
      parts: parts.map(p => ({ ...p, sar: r2(p.sar.sar) })), sar: r2(parts.reduce((n, p) => n + r2(p.sar.sar), 0)), say,
      ...(av && !sale ? { warn: 'The ticket it refunds is not in our books' } : {}), ...(checked ? { checkedBy: checked.createdBy || 'checked' } : {}) });
  }
  for (const i of sheetDataIssues(since.map(x => x.l)).filter(x => x.kind === 'VOID_CHARGED')) {
    const at = since.find(x => i.recordIds.some(id => idsOf(x.l.key).includes(id)));
    aside.push({ key: i.key, kind: 'VOID_CHARGED', req: i.req, docs: i.docs, day: at?.day ?? '', currency: i.currency, amount: i.amount, say: i.detail });
  }

  /* Our side: what the airline paid back or billed since then that no line
     above holds. A refund with no Refund Amount is in one of those lines, but
     nobody has said what operations gets of it. */
  const held = new Set(lines.filter(l => !(l.kind === 'REFUND' && l.result === 'NOT_COMPARED')).flatMap(l => (l.ours ?? []).map(o => o.id)));
  const theirs = new Set(rows.flatMap(r => [...r.serials, ...String(r.emd || '').split(/[^0-9A-Z]+/i)]).map(x => ticketMatchKey(x || '')).filter(Boolean));
  /* A booking with no ticket number on their row (flydubai, flyadeal): a refund
     written there is already among the lines not matched. */
  const refundedPnr = new Set(rows.filter(r => r.refund_amount).flatMap(r => (r.pnr || '').toUpperCase().split(/[|,/\s]+/)).filter(Boolean));
  for (const t of ledger) {
    const on = (t.date || '').slice(0, 10), amount = t.amount || 0;
    if (on < PROFIT_FROM || Math.abs(amount) < 0.005 || isMemo(t) || isHiddenProfit(t) || held.has(t.id)) continue;
    const own = ticketMatchKey(t.ticketNo || ''), of = ticketMatchKey(t.relatedTicket || '') || own;
    if (gone.has(own)) continue;
    const named = theirs.has(own) || theirs.has(of);
    /* Bought and refunded in full and never on their sheet: nobody was charged, nothing is left. */
    const all = [...new Map([...(byDoc.get(own) ?? []), ...(byDoc.get(of) ?? []), t].map(x => [x.id, x])).values()];
    if (!named && all.some(x => (x.amount || 0) > 0) && Math.abs(all.reduce((n, x) => n + (x.amount || 0), 0)) < 0.01) continue;
    if (amount < 0 && refundedPnr.has((t.pnr || '').toUpperCase()) && !named) continue;
    const base = { key: `OURS|${t.id}`, req: withoutAvMark(t.reqNum) || '', docs: [of && of !== own ? `${t.ticketNo} (for ${t.relatedTicket})` : t.ticketNo || t.pnr || ''],
      day: on, currency: (t.currency || '').toUpperCase(), amount: Math.abs(amount) };
    if (amount < 0) {
      const sold = all.find(x => (x.amount || 0) > 0);
      aside.push({ ...base, kind: 'UNDECIDED_REFUND', say: `The supplier refunded ${fmt(-amount)}${sold ? ` of ${fmt(sold.amount)}` : ''}; no Refund Amount on their sheet and not marked AV.`
        + (sold ? '' : ' The ticket it refunds is not in our books.') });
    } else aside.push({ ...base, kind: 'BOOKS_ONLY', say: named ? 'On their sheet with no price' : 'Not on their sheet' });
  }

  const earlierCommission: Record<string, number> = {};
  const january = `${PROFIT_FROM.slice(0, 4)}-01-01`;
  for (const t of ledger) {
    const on = (t.date || '').slice(0, 10), c = (t.currency || '').toUpperCase();
    if (!t.commission || on < january || on >= PROFIT_FROM || (t.status || '').toUpperCase() === 'FUND' || isHiddenProfit(t)) continue;
    earlierCommission[c] = r2((earlierCommission[c] ?? 0) + t.commission);
  }
  const byDay = <T extends { day: string; req: string }>(a: T, b: T) => b.day.localeCompare(a.day) || a.req.localeCompare(b.req);
  return { items: items.sort(byDay), aside: aside.sort(byDay), earlierCommission };
}

/** What the suppliers refunded us since PROFIT_FROM, to be found on their sheet whatever its date there. */
export const refundedTickets = (ledger: Ticket[]): string[] => [...new Set(ledger
  .filter(t => (t.amount || 0) < 0 && (t.date || '') >= PROFIT_FROM && !isMemo(t))
  .flatMap(t => [ticketMatchKey(t.ticketNo || ''), ticketMatchKey(t.relatedTicket || '')]).filter(Boolean))];

const ticketsOf = (i: Pick<ProfitItem, 'docs'>) => Math.max(1, i.docs.length);
export const monthsOf = (items: Pick<ProfitItem, 'day'>[]) => [...new Set(items.map(i => i.day.slice(0, 7)))].sort();
export const totalSar = (items: ProfitItem[]) => r2(items.reduce((n, i) => n + i.sar, 0));

export interface SourceTotal { id: ProfitSource; label: string; note: string; tickets: number; months: Record<string, number>; sar: number }
/** Riyals by source and month. Every figure is a sum of the tickets' own
 *  rounded riyals, so across and down they add up to the halala. */
export function sourceTotals(items: ProfitItem[]): SourceTotal[] {
  return SOURCES.map(({ id, label, note, always }) => {
    const months: Record<string, number> = {}; let tickets = 0, sar = 0;
    for (const i of items) for (const p of i.parts) if (p.source === id) {
      tickets += ticketsOf(i); sar += p.sar; months[i.day.slice(0, 7)] = r2((months[i.day.slice(0, 7)] ?? 0) + p.sar);
    }
    return { id, label, note, tickets, months, sar: r2(sar), always };
  }).filter(s => s.tickets || s.always).map(({ always: _, ...s }) => s);
}

export interface GroupTotal { key: string; tickets: number; sar: number; bySource: Partial<Record<ProfitSource, number>> }
/** By request or by team member, most first. */
export function groupTotals(items: ProfitItem[], keyOf: (i: ProfitItem) => string): GroupTotal[] {
  const m = new Map<string, GroupTotal>();
  for (const i of items) {
    const key = keyOf(i), g = m.get(key) ?? { key, tickets: 0, sar: 0, bySource: {} };
    g.tickets += ticketsOf(i); g.sar = r2(g.sar + i.sar);
    for (const p of i.parts) g.bySource[p.source] = r2((g.bySource[p.source] ?? 0) + p.sar);
    m.set(key, g);
  }
  return [...m.values()].sort((a, b) => b.sar - a.sar || a.key.localeCompare(b.key));
}

/** How many tickets sold, and how many of them made nothing. */
export function soldAtCost(items: ProfitItem[]): { sold: number; nothing: number } {
  const sales = items.filter(i => i.kind === 'SALE');
  return { sold: sales.reduce((n, i) => n + ticketsOf(i), 0), nothing: sales.filter(i => i.parts.every(p => p.source === 'AT_COST')).reduce((n, i) => n + ticketsOf(i), 0) };
}
