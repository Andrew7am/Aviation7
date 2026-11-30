import type { Ticket, VendorBalance, BalanceTopUp } from '../../types';
import { vendorMatchesSource, drawsOnWallet, paidByCard } from './walletMath';

/**
 * The IATA statement of account, from our own books, laid out the way the
 * Dubai accountants keep theirs: every document and every payment in date
 * order, CR what IATA charges us, DR what comes back or is paid in, and the
 * balance after each line (the user, 30 Nov 2026: "a statement system like
 * theirs, the balance right, and automatic").
 *
 * It is the IATA wallet's own arithmetic (calcVendorBalance), line by line:
 * the opening balance on the wallet's opening day, plus payments, less every
 * document the wallet draws on - IATA BSP and the portals paid through IATA
 * (IATA_SETTLED_PORTALS). So the statement's closing figure and Vendor
 * Credit's balance are one number, never two answers to one question.
 *
 * Money is the net: what we owe IATA, gross less commission - the ledger's
 * amount. Gross and commission are shown beside it, as their sheet has them.
 */
export type IataLineKind = 'TICKET' | 'PAYMENT';

export interface IataLine {
  kind: IataLineKind;
  date: string;
  /** Who issued it: IATA BSP, or the portal (Turkish Airlines, Riyadh Air...). */
  vendor: string;
  status: string;
  reqNum: string;
  airlineCode: string;
  document: string;
  passenger: string;
  /** Before commission, signed like the amount. */
  gross: number;
  commission: number;
  /** Charged to us: a sale, an EMD, an ADM. */
  cr: number;
  /** In our favour: a refund, an ACM, a payment. */
  dr: number;
  /** Our balance with IATA after this line: positive is credit we hold. */
  balance: number;
  /** Paid on the company's card: on the statement, but IATA collects none of
   *  it, so it moves no balance (CR and DR stay 0). */
  card?: boolean;
  /** How it was paid, as BSP states it: CA, CC, or '' when not stated. */
  fop: string;
  reference: string;
  ticketId?: string;
}

export interface IataStatement {
  vendorName: string;
  /** The first day the statement can run from: the wallet's opening day. */
  openedOn: string;
  from: string;
  to: string;
  opening: number;
  lines: IataLine[];
  charged: number;
  refunded: number;
  paid: number;
  closing: number;
  /** Documents of IATA's dated before the wallet opened: settled before it, not on this statement. */
  beforeOpening: number;
  /** Paid on the company's card inside the range: their fare, net. */
  card: number;
  /** Documents inside the range whose form of payment no report has stated yet. */
  unstated: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const day = (s?: string) => (s || '').slice(0, 10);

/** Every IATA document of the wallet's time, cash or card. */
export function iataDocuments(wallet: VendorBalance, tickets: Ticket[]): Ticket[] {
  return tickets.filter(t => vendorMatchesSource(wallet.vendorName, t.source || '')
    && (t.status || '').toUpperCase() !== 'FUND'
    && drawsOnWallet(wallet, t.date));
}

export function iataStatement(
  wallet: VendorBalance, tickets: Ticket[], topUps: BalanceTopUp[],
  range: { from?: string; to?: string } = {},
): IataStatement {
  const openedOn = day(wallet.openingDate);
  const from = range.from && range.from > openedOn ? range.from : openedOn;
  const to = range.to || '9999-12-31';
  const docs = iataDocuments(wallet, tickets);
  const pays = topUps.filter(p => p.vendorId === wallet.id);

  type Ev = { date: string; order: number; line: Omit<IataLine, 'balance'> };
  const evs: Ev[] = [];
  for (const t of docs) {
    const amt = Number(t.amount) || 0;
    const comm = Number(t.commission) || 0;
    const sign = amt < 0 ? -1 : 1;
    const gross = t.totalDoc ? sign * Math.abs(Number(t.totalDoc)) : r2(amt + comm);
    const card = paidByCard(t);
    evs.push({ date: day(t.date), order: 0, line: {
      kind: 'TICKET', date: day(t.date), vendor: t.source || '', status: (t.status || '').toUpperCase(),
      reqNum: t.reqNum || '', airlineCode: t.airlineCode || '', document: t.ticketNo || '',
      passenger: t.passengerName || '', gross: r2(gross), commission: r2(comm),
      cr: !card && amt > 0 ? r2(amt) : 0, dr: !card && amt < 0 ? r2(-amt) : 0,
      reference: t.vendorReference || t.reportName || '', ticketId: t.id,
      fop: (t.fop || '').toUpperCase(), ...(card ? { card: true } : {}),
    } });
  }
  for (const p of pays) {
    const amt = Number(p.amount) || 0;
    evs.push({ date: day(p.date), order: 1, line: {
      kind: 'PAYMENT', date: day(p.date), vendor: 'Payment', status: amt < 0 ? 'WITHDRAWAL' : 'PAYMENT',
      reqNum: '', airlineCode: '', document: '', passenger: p.note || '', gross: 0, commission: 0,
      cr: amt < 0 ? r2(-amt) : 0, dr: amt > 0 ? r2(amt) : 0, reference: p.note || '', fop: '',
    } });
  }
  evs.sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order
    || a.line.document.localeCompare(b.line.document));

  let bal = Number(wallet.initialBalance) || 0;
  let opening = bal;
  const lines: IataLine[] = [];
  for (const e of evs) {
    bal = r2(bal + e.line.dr - e.line.cr);
    if (e.date < from) { opening = bal; continue; }
    if (e.date > to) continue;
    lines.push({ ...e.line, balance: bal });
  }
  const sum = (f: (l: IataLine) => number, k?: IataLineKind) => r2(lines.filter(l => !k || l.kind === k).reduce((n, l) => n + f(l), 0));
  const charged = r2(sum(l => l.cr, 'TICKET'));
  const refunded = r2(sum(l => l.dr, 'TICKET'));
  const paid = r2(sum(l => l.dr - l.cr, 'PAYMENT'));
  const beforeOpening = openedOn
    ? tickets.filter(t => vendorMatchesSource(wallet.vendorName, t.source || '') && day(t.date) && day(t.date) < openedOn).length
    : 0;
  const docsIn = lines.filter(l => l.kind === 'TICKET');
  const net = (l: IataLine) => l.gross - l.commission;
  return {
    card: r2(docsIn.filter(l => l.card).reduce((n, l) => n + net(l), 0)),
    unstated: docsIn.filter(l => !l.fop).length,
    vendorName: wallet.vendorName, openedOn, from, to: range.to || '', opening: r2(opening), lines,
    charged, refunded, paid, closing: r2(opening - charged + refunded + paid), beforeOpening,
  };
}
