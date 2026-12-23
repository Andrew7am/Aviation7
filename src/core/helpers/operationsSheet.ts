/**
 * The aviation team's sheet, added up for operations.
 *
 * The user (23 Dec 2026): operations upload the team's export and get the
 * total that is on it - the sheet's own figures, none of ours. A ticket the
 * team priced below what it cost us is left out, and operations are told only
 * how many tickets to take back to Andrew.
 *
 * Two halves, kept apart on purpose:
 *   - what operations see (`operationsResult`) is worked out from the sheet
 *     alone. Our books only decide which rows are left out of it.
 *   - why a ticket was left out (`Withheld`) carries our cost, and is for the
 *     accounts that may read it.
 *
 * One total (the user, 23 Dec 2026): a ticket in any other currency goes into
 * dirhams as it does in our books, and dirhams go into riyals at 1.02. The
 * comparison uses the same 1.02, so 1,020 riyals covers 1,000 dirhams.
 *
 * Pure: no network, no database. It runs on the server; operations' browser
 * never receives a figure of ours.
 */
import Papa from 'papaparse';
import type { Ticket } from '../../types';
import { rowFromSheet, sheetOf } from '../integrations/airtableCsv';
import { teamSerials, excelDamaged } from '../parsers/teamSheet';
import { ticketMatchKey } from './ticketIdentity';
import { riyadhDay, type ProfitSheetRow } from './aviationProfit';
import { AED_TO_SAR, HOME_CURRENCIES } from './homeCurrency';
import { groupPeople, nameKey, namesIn, NO_NAME } from './priceByName';
import { priceReview, PRICE_TOLERANCE, type PriceLine } from './priceReview';

export interface OpsRow extends ProfitSheetRow { issued_text: string; ticket_type: string }

const r2 = (n: number) => Math.round(n * 100) / 100;
const NEEDED = ['Ticket Number', 'Status', 'Net Cost', 'Refund Amount', 'Total Cost with Currency'];

/** The export as rows, or what is wrong with the file. */
export function readOpsSheet(csv: string): { rows: OpsRow[]; problem?: string } {
  const parsed = Papa.parse<Record<string, string>>(csv.replace(/^\uFEFF/, ''), {
    header: true, skipEmptyLines: 'greedy', transformHeader: h => h.replace(/^\uFEFF/, '').trim(),
  });
  const headers = parsed.meta.fields ?? [];
  const missing = NEEDED.filter(h => !headers.includes(h));
  if (missing.length) return { rows: [], problem: `This is not the aviation team's ticket export: it has no "${missing[0]}" column.` };
  /* A ticket number Excel turned into 5.93486E+12 cannot be matched to
     anything, so it could not be checked: the file is refused, not guessed at. */
  if (parsed.data.some(r => excelDamaged(r['Ticket Number'])))
    return { rows: [], problem: 'Excel has shortened the ticket numbers in this file (for example 5.93E+12). Upload the CSV exactly as Airtable exports it, without opening it in Excel.' };
  const rows = parsed.data.map((raw, i): OpsRow => {
    const s = sheetOf(raw), r = rowFromSheet(s, `r${i}`);
    return { ...r, emd: s['EMD Number'], issued_text: (s['Issued Date & Time'] ?? '').trim(), ticket_type: (s['Ticket Type'] ?? '').trim() };
  }).filter(r => r.ticket_cell || r.pnr || r.net_cost !== null);
  if (!rows.length) return { rows: [], problem: 'That file has no tickets in it.' };
  return { rows };
}

/** Between riyals and dirhams, at 1.02. Null for anything else. */
export function toCurrency(v: number, from: string, to: string): number | null {
  const f = (from || '').toUpperCase(), t = (to || '').toUpperCase();
  if (f === t) return v;
  return f === 'AED' && t === 'SAR' ? v * AED_TO_SAR : f === 'SAR' && t === 'AED' ? v / AED_TO_SAR : null;
}

/** A row's own currency when it is not a riyal or a dirham and has money on it. */
const foreignOf = (r: OpsRow) => {
  const cur = (r.currency || '').toUpperCase();
  return !HOME_CURRENCIES.has(cur) && !isVoidRow(r) && !isHoldRow(r) && ((r.net_cost ?? 0) || (r.refund_amount ?? 0)) ? cur || '(none)' : '';
};
/** The counted rows with a price and no currency beside it: nothing to add them up in. */
export const withoutCurrency = (rows: OpsRow[]) => rows.filter(r => foreignOf(r) === '(none)');

/**
 * Dirhams to one unit, for each row in a foreign currency. The rate our books
 * put that very ticket in at, where they hold it, so the two are equal to the
 * fils; else the rate of the day it was issued.
 */
export async function foreignRates(rows: OpsRow[], ledger: Ticket[], rateFor: (currency: string, date: string) => Promise<number>): Promise<Map<string, number>> {
  const booked = new Map(ledger.filter(t => t.fxRate && t.originalCurrency).map(t => [`${ticketMatchKey(t.ticketNo || '')}|${t.originalCurrency!.toUpperCase()}`, t.fxRate!]));
  const asked = new Map<string, Promise<number>>(), out = new Map<string, number>();
  for (const r of rows) {
    const cur = foreignOf(r);
    if (!cur) continue;
    const ours = rowDocs(r).map(d => booked.get(`${d}|${cur}`)).find(Boolean), day = riyadhDay(r.issued_at);
    const key = `${cur}|${day}`;
    if (!ours && !asked.has(key)) asked.set(key, rateFor(cur, day));
    out.set(r.record_id, ours ?? await asked.get(key)!);
  }
  return out;
}

/** The rows with every foreign one in dirhams, each figure rounded as the books round it. */
export const inHomeCurrency = (rows: OpsRow[], rates: ReadonlyMap<string, number>): OpsRow[] => rows.map(r => {
  const k = rates.get(r.record_id), at = (v: number | null) => (v === null ? null : r2(v * k!));
  return k ? { ...r, currency: 'AED', net_cost: at(r.net_cost), refund_amount: at(r.refund_amount) } : r;
});

/** The rows in the currency our books hold each ticket in, at 1.02, so the
 *  review compares like with like and never at the bank's peg. */
function inOurCurrency(rows: OpsRow[], ledger: Ticket[]): OpsRow[] {
  const held = new Map<string, Set<string>>();
  for (const t of ledger) {
    const k = ticketMatchKey(t.ticketNo || ''), cur = (t.currency || '').toUpperCase();
    if (k && cur) held.set(k, (held.get(k) ?? new Set()).add(cur));
  }
  return rows.map(r => {
    const curs = new Set(rowDocs(r).flatMap(d => [...(held.get(d) ?? [])])), [to] = curs;
    if (curs.size !== 1 || to === (r.currency || '').toUpperCase() || toCurrency(1, r.currency, to) === null) return r;
    const at = (v: number | null) => (v === null ? null : r2(toCurrency(v, r.currency, to)!));
    return { ...r, currency: to, net_cost: at(r.net_cost), refund_amount: at(r.refund_amount) };
  });
}

export const isVoidRow = (r: ProfitSheetRow) => /void/i.test(r.status || '');
export const isHoldRow = (r: ProfitSheetRow) => /hold/i.test(r.status || '');
const isRefundRow = (r: ProfitSheetRow) => /cancel|refund/i.test(r.status || '');

/** The documents a row names, or its booking when it names none. */
export function rowDocs(r: ProfitSheetRow): string[] {
  const d = [...new Set([...r.serials, ...teamSerials(r.emd || '').map(x => x.serial)].map(ticketMatchKey).filter(Boolean))];
  if (d.length) return d;
  const p = r.pnr.toUpperCase().split(/[|,/\s]+/).filter(Boolean).map(x => `PNR:${x}`);
  return p.length ? [...new Set(p)] : [`ROW:${r.record_id}`];
}
/** The tickets it is counted as: its own numbers, not the EMDs beside them. */
const rowTickets = (r: ProfitSheetRow): string[] => {
  const d = [...new Set(r.serials.map(ticketMatchKey).filter(Boolean))];
  return d.length ? d : rowDocs(r).slice(0, 1);
};

/** What a row says of money, as one string: two rows alike say the same. */
export const rowFigure = (r: ProfitSheetRow) => [(r.status || '').trim().toUpperCase(), r2(r.net_cost ?? 0).toFixed(2), r2(r.refund_amount ?? 0).toFixed(2),
  (r.currency || '').toUpperCase(), rowDocs(r).sort().join('/')].join('|');

/** One row's part of the sheet's total: the cost charged, and the refund given back. */
export interface RowMoney { cost: number; refund: number; /** A refund row that does not say how much. */ noRefundAmount: boolean }
export function sheetMoney(rows: ProfitSheetRow[]): Map<string, RowMoney> {
  /* A refund row repeats its ticket's Net Cost, or carries the fee kept: the
     sale is the Issued row's. With no Issued row the row itself, turned to a
     refund, is the sale as well. */
  const sold = new Set(rows.filter(r => /^(issued|reissue)$/i.test((r.status || '').trim())).flatMap(rowDocs));
  return new Map(rows.map(r => {
    if (isVoidRow(r) || isHoldRow(r)) return [r.record_id, { cost: 0, refund: 0, noRefundAmount: false }];
    const beside = isRefundRow(r) && rowDocs(r).some(d => sold.has(d));
    return [r.record_id, { cost: beside ? 0 : r.net_cost ?? 0, refund: r.refund_amount ?? 0, noRefundAmount: isRefundRow(r) && r.refund_amount == null }];
  }));
}

/** Why a ticket was left out. Carries our cost: never sent to operations. */
export interface Withheld {
  tickets: string[]; req: string; passenger: string; currency: string;
  sheet: number | null; ours: number | null;
  why: 'BELOW_COST' | 'REFUND_ABOVE' | 'NO_COST' | 'PRICE_KEEPS_CHANGING';
}

const judged = (l: PriceLine) => (l.result === 'CURRENCY_WRONG' ? l.asOurs ?? l.result : l.result);
const idsOf = (key: string) => key.replace(/^(PRICE|REFUND|ROW)\|/, '').replace(/\|[A-Z]{3}$/, '').split('+');

/**
 * The rows left out, and why. By the price review's own rules, so what
 * operations are sent back with is what Andrew sees marked there - whatever
 * the date, since a cost below ours is wrong to use whenever it was written.
 *
 * Every row of the same ticket goes with it: its refund without its sale, or
 * the other way round, would leave a total that is wrong.
 */
export function withholdRows(given: OpsRow[], ledger: Ticket[], voided: Iterable<string>, changing: Iterable<string> = []):
{ out: Set<string>; list: Withheld[]; notCompared: number } {
  const rows = inOurCurrency(given, ledger);
  const byId = new Map(rows.map(r => [r.record_id, r]));
  const byDoc = new Map<string, OpsRow[]>();
  for (const r of rows) for (const d of rowDocs(r)) byDoc.set(d, [...(byDoc.get(d) ?? []), r]);
  const list: Withheld[] = [], seeds: OpsRow[] = [];
  const names = (rs: OpsRow[]) => [...new Set(rs.map(r => (r.client_name || '').trim()).filter(Boolean))].join(' / ');
  const add = (rs: OpsRow[], w: Omit<Withheld, 'tickets' | 'req' | 'passenger'>) => {
    seeds.push(...rs);
    list.push({ tickets: [...new Set(rs.flatMap(rowTickets))], req: [...new Set(rs.map(r => r.req_num).filter(Boolean))].join(', '), passenger: names(rs), ...w });
  };

  /* What each document cost us, hand entries included: whatever our books say
     is what a price has to cover. */
  const cost = new Map<string, { v: number; cur: string }>();
  for (const t of ledger) {
    if ((t.amount || 0) <= 0 || (t.status || '').toUpperCase() === 'FUND') continue;
    const k = ticketMatchKey(t.ticketNo || ''), was = cost.get(k);
    cost.set(k, { v: r2((was?.v ?? 0) + (t.amount || 0) - Math.max(0, t.commission || 0)), cur: (t.currency || '').toUpperCase() });
  }

  let notCompared = 0;
  for (const l of priceReview(rows, ledger, { voided, wholeFile: true })) {
    if (l.key.startsWith('AV|')) continue;
    const rs = idsOf(l.key).map(id => byId.get(id)).filter((r): r is OpsRow => !!r);
    if (l.net === null) {
      /* No supplier has vouched for our figure yet, so the review does not
         judge it. It is still what we hold: 25,060 dirhams in our books and
         25,060 riyals on the sheet is a price that does not cover it. */
      const held = l.kind === 'SALE' && l.code === 'AWAITING_SUPPLIER' ? [...new Set(rs.flatMap(rowDocs))].map(d => cost.get(d)) : [];
      if (held.length && held.every(c => c && c.cur === held[0]!.cur)) {
        const cur = held[0]!.cur, ours = r2(held.reduce((n, c) => n + c!.v, 0));
        const parts = rs.map(r => toCurrency(r.net_cost ?? 0, r.currency || cur, cur));
        const sheet = r2(parts.reduce<number>((n, v) => n + (v ?? 0), 0));
        if (parts.every(v => v !== null) && sheet < ours - PRICE_TOLERANCE) { add(rs, { currency: cur, sheet, ours, why: 'BELOW_COST' }); continue; }
      }
      notCompared++; continue;
    }
    const j = judged(l);
    if (l.kind === 'REFUND') {
      if (j === 'REFUND_ABOVE') add(rs, { currency: l.currency, sheet: l.toOps, ours: l.net, why: 'REFUND_ABOVE' });
      continue;
    }
    /* The review forgives a row of three tickets carrying one ticket's fare,
       and a figure in the wrong currency. Added up as written, both leave
       operations with less than the tickets cost. */
    let sheet = l.toOps, low = j === 'BELOW_NET';
    if (!low && (l.perTicket || l.writtenAs)) {
      const raw = r2(rs.reduce((n, r) => n + (r.net_cost ?? 0), 0));
      const v = l.writtenAs ? toCurrency(raw, l.writtenAs, l.currency) : raw;
      if (v !== null && v < l.net - PRICE_TOLERANCE) { low = true; sheet = r2(v); }
    }
    if (low) add(rs, { currency: l.currency, sheet, ours: l.net, why: 'BELOW_COST' });
  }

  /* A row with no cost on it, for a ticket that cost us something: the review
     has nothing to price, and the total would carry it at zero - or, on a
     refunded row, take the refund off a sale that was never added. */
  const priced = new Set(rows.filter(r => (r.net_cost ?? 0) > 0 && !isVoidRow(r) && !isHoldRow(r)).flatMap(rowDocs));
  const gone = new Set([...voided].map(ticketMatchKey));
  for (const r of rows) {
    if ((r.net_cost ?? 0) > 0 || isVoidRow(r) || isHoldRow(r)) continue;
    const due = rowDocs(r).filter(d => !priced.has(d) && !gone.has(d)).map(d => cost.get(d)).filter(c => !!c && c.v > PRICE_TOLERANCE);
    if (due.length) add([r], { currency: due[0]!.cur, sheet: r.net_cost, ours: r2(due.reduce((n, c) => n + c!.v, 0)), why: 'NO_COST' });
  }

  /* A refunded row standing alone is the sale as well (sheetMoney), but the
     review reads it only as a refund: its cost has to cover ours too. */
  const sold = new Set(rows.filter(r => /^(issued|reissue)$/i.test((r.status || '').trim())).flatMap(rowDocs));
  const lone = new Map<string, OpsRow[]>();
  for (const r of rows) if (isRefundRow(r) && (r.net_cost ?? 0) > 0 && !rowDocs(r).some(d => sold.has(d))) {
    const k = rowDocs(r).sort().join('+'); lone.set(k, [...(lone.get(k) ?? []), r]);
  }
  for (const [k, rs] of lone) {
    const held = k.split('+').map(d => cost.get(d));
    if (!held.every(c => c && c.cur === held[0]!.cur) || seeds.some(r => rs.includes(r))) continue;
    const cur = held[0]!.cur, ours = r2(held.reduce((n, c) => n + c!.v, 0));
    const parts = rs.map(r => toCurrency(r.net_cost ?? 0, r.currency || cur, cur));
    const sheet = r2(parts.reduce<number>((n, v) => n + (v ?? 0), 0));
    if (parts.every(v => v !== null) && sheet < ours - PRICE_TOLERANCE) add(rs, { currency: cur, sheet, ours, why: 'BELOW_COST' });
  }

  for (const d of new Set(changing)) {
    const rs = byDoc.get(d) ?? [];
    if (rs.length) add(rs, { currency: (rs[0].currency || '').toUpperCase(), sheet: null, ours: null, why: 'PRICE_KEEPS_CHANGING' });
  }

  const out = new Set<string>(), queue = [...seeds];
  while (queue.length) {
    const r = queue.pop()!;
    if (out.has(r.record_id)) continue;
    out.add(r.record_id);
    for (const d of rowDocs(r)) for (const o of byDoc.get(d) ?? []) if (!out.has(o.record_id)) queue.push(o);
  }
  return { out, list, notCompared };
}

/** One currency's part. Foreign tickets are in it as dirhams, as in our books. */
export interface OpsTotal { currency: string; tickets: number; cost: number; refund: number; total: number }
/** `sar` is the whole of it as one riyal figure, dirhams at 1.02. */
export interface OpsRequest { req: string; totals: OpsTotal[]; sar: number; /** Tickets of it to take back to Andrew. */ withheld: number }
/** One passenger, under the fullest of the spellings on the sheet. */
export interface OpsName { key: string; name: string; alsoWritten: string[]; totals: OpsTotal[]; sar: number }
export interface OpsTicket { ticket: string; passenger: string; /** The names it is counted under. */ names: string[]; req: string; status: string; issued: string; airline: string; type: string;
  currency: string; cost: number; refund: number; noRefundAmount: boolean;
  /** As the sheet wrote it, when that was not riyals or dirhams. */ written?: { currency: string; cost: number; refund: number } }
export interface OpsResult {
  totals: OpsTotal[]; sar: number; requests: OpsRequest[]; names: OpsName[]; tickets: OpsTicket[];
  /** How many tickets to take back to Andrew. Only the number. */
  withheld: number;
  voids: number; onHold: number; noRefundAmount: number;
}

const ORDER = ['SAR', 'AED'];
const byCur = (a: { currency: string }, b: { currency: string }) => (ORDER.indexOf(a.currency) + 1 || 99) - (ORDER.indexOf(b.currency) + 1 || 99);

/**
 * What operations are shown: the sheet's rows that were not left out, added
 * up as our own price review shows a file - riyals and dirhams apart, the
 * riyal figure beside them, and name by name (the user, 23 Dec 2026). The
 * names are the sheet's own, put together by the review's own rule.
 */
export function operationsResult(written: OpsRow[], out: ReadonlySet<string>, rates: ReadonlyMap<string, number> = new Map(), samePeople: string[][] = []): OpsResult {
  const rows = inHomeCurrency(written, rates), money = sheetMoney(rows), asWritten = sheetMoney(written);
  const curOf = new Map(written.map(r => [r.record_id, (r.currency || '').toUpperCase()]));
  const counted = rows.filter(r => !isVoidRow(r) && !isHoldRow(r));
  const shown = counted.filter(r => !out.has(r.record_id));
  const reqOf = (r: OpsRow) => r.req_num || '(no request)';
  const count = (list: OpsRow[]) => new Set(list.flatMap(rowTickets)).size;

  /** One row's money, or the part of it one passenger carries. */
  interface Share { row: OpsRow; part: number; docs: string[] }
  const whole = (r: OpsRow): Share => ({ row: r, part: 1, docs: rowTickets(r) });
  const add = (list: Share[]): { totals: OpsTotal[]; sar: number } => {
    const m = new Map<string, { cost: number; refund: number; docs: Set<string> }>();
    for (const { row, part, docs } of list) {
      const cur = (row.currency || '').toUpperCase(), x = money.get(row.record_id)!;
      if (!cur && !x.cost && !x.refund) continue;
      const t = m.get(cur) ?? { cost: 0, refund: 0, docs: new Set<string>() };
      t.cost += x.cost * part; t.refund += x.refund * part; docs.forEach(d => t.docs.add(d));
      m.set(cur, t);
    }
    const totals = [...m].map(([currency, t]) => ({ currency, tickets: t.docs.size, cost: r2(t.cost), refund: r2(t.refund), total: r2(t.cost - t.refund) })).sort(byCur);
    return { totals, sar: r2(totals.reduce((n, t) => n + (toCurrency(t.total, t.currency, 'SAR') ?? 0), 0)) };
  };

  const spellings = new Map<string, Set<string>>(), namesOf = new Map<string, string[]>();
  for (const r of shown) {
    const names = namesIn(r.client_name || '');
    names.forEach(n => { const k = nameKey(n); spellings.set(k, (spellings.get(k) ?? new Set()).add(n.trim().replace(/\s+/g, ' '))); });
    namesOf.set(r.record_id, names.length ? names.map(nameKey) : [NO_NAME]);
  }
  const { rootOf, shownAs } = groupPeople(spellings, samePeople);
  const people = new Map<string, Share[]>();
  for (const r of shown) {
    const keys = namesOf.get(r.record_id)!.map(k => (k === NO_NAME ? k : rootOf(k))), docs = rowTickets(r);
    namesOf.set(r.record_id, [...new Set(keys)]);
    // One row naming several passengers is split evenly, a ticket each where there are as many.
    keys.forEach((k, i) => people.set(k, [...(people.get(k) ?? []), { row: r, part: 1 / keys.length, docs: docs.length === keys.length ? [docs[i]] : docs }]));
  }

  const left = counted.filter(r => out.has(r.record_id));
  return {
    ...add(shown.map(whole)),
    requests: [...new Set(counted.map(reqOf))].sort().map(req => ({ req, ...add(shown.filter(r => reqOf(r) === req).map(whole)),
      withheld: count(left.filter(r => reqOf(r) === req)) })),
    names: [...people].map(([key, list]) => ({ key, ...(key === NO_NAME ? { name: NO_NAME, alsoWritten: [] } : shownAs(key)), ...add(list) }))
      .sort((a, b) => (a.key === NO_NAME ? 1 : 0) - (b.key === NO_NAME ? 1 : 0) || a.name.localeCompare(b.name)),
    tickets: shown.map(r => { const x = money.get(r.record_id)!, w = asWritten.get(r.record_id)!; return {
      ticket: (r.ticket_cell || '').replace(/\s+/g, ' ').trim() || r.pnr, passenger: r.client_name || '', names: namesOf.get(r.record_id)!, req: r.req_num, status: r.status, issued: r.issued_text,
      airline: r.airline || '', type: r.ticket_type, currency: (r.currency || '').toUpperCase(), cost: r2(x.cost), refund: r2(x.refund), noRefundAmount: x.noRefundAmount,
      ...(rates.has(r.record_id) ? { written: { currency: curOf.get(r.record_id)!, cost: w.cost, refund: w.refund } } : {}) }; }),
    withheld: count(left),
    voids: count(rows.filter(isVoidRow)), onHold: rows.filter(isHoldRow).length,
    noRefundAmount: shown.filter(r => money.get(r.record_id)!.noRefundAmount).length,
  };
}
