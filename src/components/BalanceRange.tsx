import React, { useMemo, useState } from 'react';
import { Ticket, VendorStatement, VendorBalance, BalanceTopUp } from '../types';
import {
  CalendarRange, ArrowRight, TrendingDown, TrendingUp, Wallet, Info, AlertTriangle, Download,
} from 'lucide-react';
import { balanceOverRange, Payment } from '../core/helpers/statementMath';
import { runningStatement } from '../core/helpers/runningStatement';
import { localToday } from '../core/helpers/walletOrder';

const xlsx = () => import('xlsx');

/**
 * The account between two dates the user picks, rather than the ones the
 * vendor cut on.
 *
 * "What was the balance on the 1st, what is it on the 15th, and what went out
 * and came back in between" is the question actually asked of these accounts,
 * and no statement answers it: Ibtekar's first period runs 01/08 to 14/09
 * because that is when someone happened to print it.
 *
 * The opening figure is carried from the last balance the vendor stated, using
 * our own rows for the days since. Where it came from is shown with it, every
 * time — a balance the vendor signed and a balance we worked out are not the
 * same kind of thing, and a screen that prints them identically invites them
 * to be trusted identically.
 */
const fmt = (n: number) =>
  Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const drCr = (n: number) => `${fmt(n)} ${n < 0 ? 'Dr' : 'Cr'}`;

const today = localToday;
const monthStart = () => today().slice(0, 8) + '01';

interface Props {
  vendors: string[];
  statements: VendorStatement[];
  tickets: Ticket[];
  topUps: BalanceTopUp[];
  wallets: VendorBalance[];
}

const ANCHOR_STYLE = {
  statement: 'bg-emerald-50 border-emerald-200 text-emerald-800',
  wallet:    'bg-amber-50 border-amber-200 text-amber-800',
  none:      'bg-slate-50 border-slate-200 text-slate-600',
} as const;

const TicketList: React.FC<{
  title: string; rows: Ticket[]; total: number; currency: string;
  tone: 'out' | 'in'; icon: React.ReactNode;
}> = ({ title, rows, total, currency, tone, icon }) => (
  <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
    <div className="px-4 py-2 bg-slate-50 border-b border-slate-100 flex items-center justify-between">
      <span className="text-micro font-bold uppercase text-slate-500 flex items-center gap-1.5">
        {icon}{title} ({rows.length})
      </span>
      <span className={`font-mono text-xs font-bold ${tone === 'in' ? 'text-emerald-600' : 'text-slate-700'}`}>
        {tone === 'in' ? '+' : '−'}{fmt(total)} {currency}
      </span>
    </div>
    {rows.length === 0 ? (
      <p className="px-4 py-3 text-xs text-slate-400 italic">Nothing in these dates.</p>
    ) : (
      <div className="max-h-72 overflow-auto">
        <table className="w-full text-left">
          <thead className="sticky top-0 bg-white">
            <tr className="border-b border-slate-100 text-micro uppercase tracking-wider text-slate-400">
              <th className="px-3 py-2">Date</th>
              <th className="px-3 py-2">Ticket</th>
              <th className="px-3 py-2">Passenger</th>
              <th className="px-3 py-2">Invoice</th>
              <th className="px-3 py-2 text-right">Amount</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(t => (
              <tr key={t.id} className="border-b border-slate-50 text-xs">
                <td className="px-3 py-1.5 font-mono text-mini text-slate-500">{t.date}</td>
                <td className="px-3 py-1.5 font-mono text-mini text-slate-700">
                  {t.airlineCode ? `${t.airlineCode}-${t.ticketNo}` : t.ticketNo}
                </td>
                <td className="px-3 py-1.5 text-slate-600">{t.passengerName}</td>
                <td className="px-3 py-1.5 font-mono text-mini text-slate-500">
                  {t.vendorReference || <span className="text-slate-400">—</span>}
                </td>
                <td className={`px-3 py-1.5 text-right font-mono
                  ${tone === 'in' ? 'text-emerald-600' : 'text-slate-700'}`}>
                  {fmt(t.amount || 0)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </div>
);

export const BalanceRange: React.FC<Props> = ({
  vendors, statements, tickets, topUps, wallets,
}) => {
  const [vendor, setVendor] = useState(vendors[0] ?? 'Ibtekar');
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());

  const payments: Payment[] = useMemo(
    () => topUps.map(t => ({
      id: t.id, vendorName: t.vendorName, amount: t.amount, date: t.date, note: t.note,
    })),
    [topUps],
  );

  const wallet = useMemo(
    () => wallets.find(w => w.vendorName === vendor),
    [wallets, vendor],
  );

  const r = useMemo(
    () => balanceOverRange(vendor, from, to, statements, tickets, payments,
      wallet ? { initialBalance: wallet.initialBalance, openingDate: wallet.openingDate } : undefined),
    [vendor, from, to, statements, tickets, payments, wallet],
  );

  const bad = from > to;

  /**
   * The account as a statement: every line in date order, the balance after
   * each. Built from the figures already on screen — same opening, same
   * rows — so the last balance it prints is the closing figure above it,
   * and when it is not, the file says so on its first page rather than
   * handing over a statement that disagrees with the screen it came from.
   */
  const exportStatement = async () => {
    if (bad) return;
    const rs = runningStatement(r.openingBalance ?? 0, r.issues, r.refunds, r.payments,
                                r.closingBalance);
    const XLSX = await xlsx();
    const cur = r.currency;
    const label = (n: number) => `${fmt(n)} ${n < 0 ? 'Dr' : 'Cr'}`;
    const TYPE = { OPENING: 'Opening balance', ISSUE: 'Issue', REFUND: 'Refund', PAYMENT: 'Payment' };

    const head: (string | number)[][] = [
      [`${vendor} — statement of account`],
      [`${from} to ${to}`, '', '', '', '', '', '', '', cur],
      [],
      ['Opening balance', '', '', '', '', '', '', '', r.openingBalance === null ? '—' : label(r.openingBalance)],
      ['Issued', '', '', '', '', '', '', '', -r.issued],
      ['Refunded', '', '', '', '', '', '', '', r.refunded],
      ['Paid', '', '', '', '', '', '', '', r.paid],
      ['Closing balance', '', '', '', '', '', '', '', label(rs.closing)],
      [],
      [r.openingBalance === null
        ? 'No balance is recorded for this supplier, so this is the movement only, starting from zero.'
        : rs.foots === false
          ? `WARNING: these lines close at ${label(rs.closing)}, the screen at `
            + `${label(r.closingBalance ?? 0)} — ${fmt(rs.gap)} apart.`
          : `The last balance below is the closing balance on the screen, to the piastre.`],
      [r.anchorLabel],
      [],
      ['Date', 'Type', 'Ticket / reference', 'Passenger', 'Req', 'Invoice',
       'Debit', 'Credit', 'Balance', 'Dr/Cr'],
    ];
    const body = rs.lines.map(l => [
      l.date, TYPE[l.kind], l.reference, l.passenger, l.reqNum, l.invoice,
      // Debit lowers what we hold with them, credit raises it — the columns a
      // statement is read by, rather than one signed figure to be decoded.
      l.effect < 0 ? Math.abs(l.effect) : '',
      l.effect > 0 ? l.effect : '',
      Math.abs(l.balance), l.balance < 0 ? 'Dr' : 'Cr',
    ]);
    const ws = XLSX.utils.aoa_to_sheet([...head, ...body]);
    ws['!cols'] = [12, 16, 20, 30, 12, 14, 12, 12, 14, 6].map(w => ({ wch: w }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Statement');
    XLSX.writeFile(wb, `${vendor} statement ${from} to ${to}.xlsx`);
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="px-5 py-3 border-b border-slate-100 flex items-center gap-3 flex-wrap">
        <h3 className="font-bold text-slate-700 uppercase text-xs tracking-wide flex items-center gap-2 mr-auto">
          <CalendarRange className="w-3.5 h-3.5 text-purple-600" />
          The account between two dates
        </h3>
        <select value={vendor} onChange={e => setVendor(e.target.value)}
          className="bg-slate-50 border border-slate-200 rounded px-2 py-1.5 text-xs font-bold">
          {vendors.map(v => <option key={v} value={v}>{v}</option>)}
        </select>
        <input type="date" value={from} onChange={e => setFrom(e.target.value)}
          className="bg-slate-50 border border-slate-200 rounded px-2 py-1.5 text-xs font-mono" />
        <ArrowRight className="w-3 h-3 text-slate-400" />
        <input type="date" value={to} onChange={e => setTo(e.target.value)}
          className="bg-slate-50 border border-slate-200 rounded px-2 py-1.5 text-xs font-mono" />
        <button onClick={exportStatement} disabled={bad}
          title="Every line in date order with the balance after each — issues lower it, refunds and payments raise it"
          className="flex items-center gap-1.5 bg-blue-700 text-white text-xs font-bold
                     px-3 py-1.5 rounded hover:bg-blue-800 disabled:opacity-40">
          <Download className="w-3.5 h-3.5" /> Statement
        </button>
      </div>

      <div className="p-5 space-y-4">
        {bad ? (
          <div className="bg-amber-50 border border-amber-200 rounded px-4 py-3 text-xs text-amber-800
                          flex items-center gap-2">
            <AlertTriangle className="w-3.5 h-3.5" />
            The first date is after the second one.
          </div>
        ) : (
          <>
            {/* The five figures, in the order the arithmetic runs.
                
                The two balances are OURS — the ledger the agency runs on, and
                the same arithmetic Vendor Credit does, so the closing figure
                is the number that screen shows. The vendor's own figure is
                underneath, with what the two disagree by: it is what we settle
                against, but it stops where their last statement stopped, and
                it is not the balance anybody is working from. */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 text-center">
              {([
                ['Our balance on ' + from,
                 r.openingBalance === null ? '—' : drCr(r.openingBalance),
                 r.openingBalance === null ? 'text-slate-400'
                   : r.openingBalance < 0 ? 'text-red-600' : 'text-emerald-700'],
                ['Issued', `−${fmt(r.issued)}`, 'text-slate-700'],
                ['Refunded', r.refunded ? `+${fmt(r.refunded)}` : '—', 'text-emerald-600'],
                ['Paid to them', r.paid ? `+${fmt(r.paid)}` : '—', 'text-emerald-600'],
                ['Our balance on ' + to,
                 r.closingBalance === null ? '—' : drCr(r.closingBalance),
                 r.closingBalance === null ? 'text-slate-400'
                   : r.closingBalance < 0 ? 'text-red-600' : 'text-emerald-700'],
              ] as const).map(([label, value, cls]) => (
                <div key={label} className="bg-slate-50 border border-slate-200 rounded px-2 py-2.5">
                  <div className={`font-mono font-bold text-sm ${cls}`}>{value}</div>
                  <div className="text-micro uppercase text-slate-400 font-bold mt-0.5">{label}</div>
                </div>
              ))}
            </div>

            {r.statedClosing !== null && (
              <div className={`rounded-lg border px-4 py-3 text-xs
                ${r.balanceGap !== null && Math.abs(r.balanceGap) < 0.011
                  ? 'bg-emerald-50 border-emerald-200' : 'bg-white border-slate-200'}`}>
                <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
                  <span className="text-slate-600">
                    {vendor}'s balance on {to}, from their last statement and our tickets and payments since:
                  </span>
                  <span className={`font-mono font-bold text-sm
                    ${r.statedClosing < 0 ? 'text-red-600' : 'text-emerald-700'}`}>
                    {drCr(r.statedClosing)}
                  </span>
                </div>
                {r.balanceGap !== null && (
                  <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 mt-2 pt-2
                                  border-t border-slate-100">
                    <span className="text-slate-500 text-xs">
                      {Math.abs(r.balanceGap) < 0.011
                        ? `Our books match.`
                        : `Our books do not match. Open the periods below to see why.`}
                    </span>
                    <span className={`font-mono font-bold text-xs
                      ${Math.abs(r.balanceGap) < 0.011 ? 'text-emerald-600' : 'text-red-600'}`}>
                      {Math.abs(r.balanceGap) < 0.011 ? 'no difference'
                        : `${r.balanceGap > 0 ? '+' : '−'}${fmt(r.balanceGap)} ${r.currency}`}
                    </span>
                  </div>
                )}
              </div>
            )}

            <div className={`rounded-lg border px-4 py-2.5 text-xs flex items-start gap-2
              ${ANCHOR_STYLE[r.anchor]}`}>
              <Info className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span>{r.anchorLabel}</span>
            </div>

            {r.notCharged > 0 && (
              <div className="bg-slate-50 border border-slate-200 rounded px-4 py-2 text-xs text-slate-500">
                {r.notCharged} {vendor} row(s) in these dates are not in this balance:{' '}
                {r.openedOn ? `they are dated before the balance was opened on ${r.openedOn}, or were paid by card.` : 'they were paid by card.'}
              </div>
            )}

            {r.undated > 0 && (
              <div className="bg-slate-50 border border-slate-200 rounded px-4 py-2 text-xs text-slate-500">
                {r.undated} {vendor} row(s) have no date, so they are not in any period on this screen.
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              <TicketList title="Issued" rows={r.issues} total={r.issued} currency={r.currency}
                tone="out" icon={<TrendingDown className="w-3 h-3" />} />
              <TicketList title="Refunded" rows={r.refunds} total={r.refunded} currency={r.currency}
                tone="in" icon={<TrendingUp className="w-3 h-3" />} />
            </div>

            {r.payments.length > 0 && (
              <div className="bg-white border border-emerald-100 rounded-lg overflow-hidden">
                <div className="px-4 py-2 bg-emerald-50 border-b border-emerald-100 flex items-center justify-between">
                  <span className="text-micro font-bold uppercase text-emerald-700 flex items-center gap-1.5">
                    <Wallet className="w-3 h-3" /> Paid to {vendor} ({r.payments.length})
                  </span>
                  <span className="font-mono text-xs font-bold text-emerald-600">
                    +{fmt(r.paid)} {r.currency}
                  </span>
                </div>
                <table className="w-full text-left">
                  <tbody>
                    {r.payments.map(p => (
                      <tr key={p.id} className="border-b border-slate-50 text-xs">
                        <td className="px-3 py-1.5 font-mono text-mini text-slate-500 w-28">{p.date}</td>
                        <td className="px-3 py-1.5 text-slate-600">{p.note}</td>
                        <td className="px-3 py-1.5 text-right font-mono text-emerald-600">
                          +{fmt(p.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};

export default BalanceRange;
