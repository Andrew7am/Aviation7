import type { PriceLine } from './priceReview';
import type { ProfitSheetRow } from './aviationProfit';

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
 *   NO_TICKET_NUMBER    a charge on a row with only a booking reference
 */
export type DataIssueKind = 'VOID_CHARGED' | 'REFUND_NOT_IN_OURS' | 'NO_REFUND_AMOUNT' | 'REFUND_ON_LIVE_ROW'
  | 'CURRENCY_WRONG' | 'TWO_CURRENCIES' | 'NO_TICKET_NUMBER';

export const DATA_ISSUE_LABEL: Record<DataIssueKind, string> = {
  VOID_CHARGED: 'Void, still charged to operations',
  REFUND_NOT_IN_OURS: 'Refund on their sheet, not in our books',
  NO_REFUND_AMOUNT: 'Refunded in ours, no Refund Amount on theirs',
  REFUND_ON_LIVE_ROW: 'Refund Amount on a row still Issued',
  CURRENCY_WRONG: 'Currency written wrong',
  TWO_CURRENCIES: 'One booking in two currencies',
  NO_TICKET_NUMBER: 'No ticket number on their row',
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
