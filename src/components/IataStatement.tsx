import React, { useMemo, useState } from 'react';
import { ScrollText, Download, Search, AlertTriangle } from 'lucide-react';
import { PageHeader } from './ui/PageHeader';
import type { Ticket, VendorBalance, BalanceTopUp } from '../types';
import { iataStatement, type IataLine } from '../core/helpers/iataStatement';
import { calcVendorBalance } from '../core/helpers/walletMath';
import { airlineName } from '../core/config/airlines';
import { searchSerial } from '../core/helpers/ticketIdentity';

const xlsx = () => import('xlsx');
const fmt = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (n: number) => (n ? fmt(n) : '');
const today = () => new Date().toISOString().slice(0, 10);
const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * IATA's statement of account from our books - the layout the Dubai
 * accountants keep (Date, REQ no, AL code, Document no, Name, Amount,
 * Commission, DR, CR, Balance), built by itself from the ledger and the
 * payments on the IATA wallet. Its closing is Vendor Credit's IATA balance.
 */
export const IataStatement: React.FC<{
  tickets: Ticket[];
  wallets: VendorBalance[];
  topUps: BalanceTopUp[];
}> = ({ tickets, wallets, topUps }) => {
  const wallet = useMemo(() => wallets.find(w => w.vendorName.trim().toLowerCase() === 'iata'), [wallets]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState(today());
  const [vendor, setVendor] = useState('ALL');
  const [q, setQ] = useState('');

  const st = useMemo(() => (wallet ? iataStatement(wallet, tickets, topUps, { from: from || undefined, to: to || undefined }) : null),
    [wallet, tickets, topUps, from, to]);
  const walletBalance = useMemo(() => (wallet ? calcVendorBalance(wallet, tickets, topUps) : 0), [wallet, tickets, topUps]);
  const vendors = useMemo(() => [...new Set((st?.lines ?? []).map(l => l.vendor))].sort(), [st]);
  const shown = useMemo(() => {
    const needle = q.trim().toUpperCase().replace(/\s+/g, '');
    const serial = searchSerial(q);
    return (st?.lines ?? []).filter(l => (vendor === 'ALL' || l.vendor === vendor)
      && (!needle || [l.document, l.reqNum, l.passenger, l.reference].some(x =>
        x.toUpperCase().replace(/\s+/g, '').includes(needle) || (!!serial && x.includes(serial)))));
  }, [st, vendor, q]);
  const byVendor = useMemo(() => {
    const m = new Map<string, { n: number; cr: number; dr: number }>();
    for (const l of st?.lines ?? []) {
      if (l.kind !== 'TICKET') continue;
      const v = m.get(l.vendor) ?? { n: 0, cr: 0, dr: 0 };
      v.n++; v.cr += l.cr; v.dr += l.dr; m.set(l.vendor, v);
    }
    return [...m.entries()].sort((a, b) => b[1].cr - a[1].cr);
  }, [st]);

  if (!wallet) return (
    <div className="p-4 sm:p-6">
      <PageHeader icon={<ScrollText />} title="IATA Statement" />
      <div className="mt-4 text-sm text-slate-500">No IATA wallet in Vendor Credit yet. Open one there with its opening balance and day.</div>
    </div>
  );
  if (!st) return null;
  const toToday = !to || to >= today();
  const filtered = vendor !== 'ALL' || !!q.trim();

  const exportXls = async () => {
    const XLSX = await xlsx();
    const head = ['Date', 'Reference', 'Vendor', 'Type', 'REQ no', 'AL CODE', 'Airlines', 'Document no', 'Name', 'Amount', 'Commission', 'DR', 'CR', 'Balance'];
    const rows: (string | number)[][] = [
      ['International Air Transport Association SOA'],
      [`From ${st.from} to ${st.to || today()}, AED. From our books: IATA BSP and the portals paid through IATA.`],
      [],
      head,
      [st.from, '', '', '', 'OPENING BALANCE', '', '', '', '', '', '', '', '', st.opening],
      ...shown.map(l => [l.date, l.reference, l.vendor, l.status, l.reqNum, l.airlineCode, airlineName(l.airlineCode) || '', l.document,
        l.passenger, l.kind === 'TICKET' ? l.gross : '', l.commission || '', l.dr || '', l.cr || '', l.balance]),
      [],
      ['', '', '', '', 'TOTAL', '', '', '', '', '', '', st.refunded + st.paid, st.charged, st.closing],
    ];
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = [11, 26, 16, 9, 18, 8, 22, 13, 30, 12, 11, 12, 12, 13].map(w => ({ wch: w }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'IATA SOA');
    XLSX.writeFile(wb, `IATA_statement_${st.from}_to_${st.to || today()}.xlsx`);
  };

  const tile = (label: string, value: number, tone = 'text-slate-800', hint?: string) => (
    <div className="bg-white border border-slate-200 rounded-lg px-3 py-2">
      <div className="text-micro font-bold uppercase text-slate-400">{label}</div>
      <div className={`font-mono font-black text-base ${tone}`}>{fmt(value)} <span className="text-mini text-slate-400">AED</span></div>
      {hint && <div className="text-mini text-slate-400">{hint}</div>}
    </div>
  );

  return (
    <div className="p-4 sm:p-6 space-y-3 h-full overflow-auto">
      <PageHeader icon={<ScrollText />} title="IATA Statement"
        subtitle="Every IATA document and payment in date order, with the balance after each - IATA BSP and the portals paid through IATA (Turkish Airlines, Riyadh Air, Emirates). Built from the ledger; the closing is Vendor Credit's IATA balance." />

      <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
        {tile('Opening', st.opening, 'text-slate-800', st.from)}
        {tile('Charged (CR)', st.charged, 'text-slate-800', many(st.lines.filter(l => l.cr && l.kind === 'TICKET').length, 'document'))}
        {tile('Refunds (DR)', st.refunded, 'text-emerald-600', many(st.lines.filter(l => l.dr && l.kind === 'TICKET').length, 'document'))}
        {tile('Payments (DR)', st.paid, 'text-emerald-600', many(st.lines.filter(l => l.kind === 'PAYMENT').length, 'payment'))}
        {tile('Closing', st.closing, st.closing < 0 ? 'text-red-600' : 'text-emerald-700', st.to || today())}
      </div>

      {toToday && Math.abs(st.closing - walletBalance) > 0.005 && (
        <div className="flex items-center gap-2 text-xs text-red-800 bg-red-50 border border-red-200 rounded px-3 py-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          Closing {fmt(st.closing)} is not Vendor Credit's IATA balance {fmt(walletBalance)}: a document is dated after today.
        </div>
      )}
      {st.beforeOpening > 0 && (
        <div className="text-xs text-slate-500">
          The IATA wallet opens on {st.openedOn} at {fmt(Number(wallet.initialBalance) || 0)}; documents dated before it were settled earlier and are left off ({many(st.beforeOpening, 'document')}).
          To run it from an earlier day, set the wallet's opening day and balance in Vendor Credit and add the payments since.
        </div>
      )}

      {byVendor.length > 1 && (
        <div className="flex flex-wrap gap-2 text-xs">
          {byVendor.map(([v, x]) => (
            <button key={v} onClick={() => setVendor(vendor === v ? 'ALL' : v)}
              className={`px-2.5 py-1 rounded border ${vendor === v ? 'bg-slate-800 text-white border-slate-800' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}`}>
              <span className="font-bold">{v}</span> · {x.n}{x.cr ? ` · CR ${fmt(x.cr)}` : ''}{x.dr ? ` · DR ${fmt(x.dr)}` : ''}
            </button>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <label className="text-mini font-bold uppercase text-slate-500">From</label>
        <input type="date" value={from || st.from} min={st.openedOn || undefined} onChange={e => setFrom(e.target.value)}
          className="px-2 py-1 text-xs border border-slate-200 rounded bg-white" />
        <label className="text-mini font-bold uppercase text-slate-500">To</label>
        <input type="date" value={to} onChange={e => setTo(e.target.value)}
          className="px-2 py-1 text-xs border border-slate-200 rounded bg-white" />
        <div className="relative ml-auto">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2" />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Document, request, name..."
            className="pl-7 pr-2 py-1.5 text-xs border border-slate-200 rounded w-56 focus:outline-none focus:ring-2 focus:ring-blue-500/20" />
        </div>
        <button onClick={exportXls}
          className="flex items-center gap-1.5 bg-blue-600 text-white text-mini font-bold uppercase px-3 py-1.5 rounded hover:bg-blue-700">
          <Download className="w-3.5 h-3.5" /> Export XLS
        </button>
      </div>
      {filtered && <div className="text-mini text-slate-400">Filtered: the Balance column is still the whole statement's, line by line.</div>}

      <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto table-scroll">
        <table className="data-table text-left min-w-[1100px]">
          <thead className="bg-slate-50 border-b border-slate-100 sticky top-0">
            <tr className="text-micro uppercase tracking-wider text-slate-400">
              <th className="px-3 py-2">Date</th>
              <th className="px-3 py-2">Vendor</th>
              <th className="px-3 py-2">REQ no</th>
              <th className="px-3 py-2">Airline</th>
              <th className="px-3 py-2">Document no</th>
              <th className="px-3 py-2">Name</th>
              <th className="px-3 py-2 text-right">Amount</th>
              <th className="px-3 py-2 text-right">Commission</th>
              <th className="px-3 py-2 text-right">DR</th>
              <th className="px-3 py-2 text-right">CR</th>
              <th className="px-3 py-2 text-right">Balance</th>
            </tr>
          </thead>
          <tbody className="text-xs font-mono">
            <tr className="border-b border-slate-100 bg-slate-50/60">
              <td className="px-3 py-1.5 text-slate-500">{st.from}</td>
              <td colSpan={9} className="px-3 py-1.5 font-sans font-bold text-slate-600">Opening balance</td>
              <td className="px-3 py-1.5 text-right font-bold">{fmt(st.opening)}</td>
            </tr>
            {shown.map((l: IataLine, i) => (
              <tr key={l.ticketId ?? `${l.kind}${l.date}${i}`} className={`border-b border-slate-50 ${l.kind === 'PAYMENT' ? 'bg-emerald-50/50' : ''}`}>
                <td className="px-3 py-1.5 text-slate-500 whitespace-nowrap">{l.date}</td>
                <td className="px-3 py-1.5 font-sans whitespace-nowrap">
                  <span className={l.kind === 'PAYMENT' ? 'font-bold text-emerald-700' : l.vendor === 'IATA BSP' ? 'text-slate-500' : 'font-bold text-purple-700'}>{l.vendor}</span>
                  {l.status && l.status !== 'ISSUE' && l.kind === 'TICKET' && <span className="ml-1 text-micro text-slate-400">{l.status}</span>}
                </td>
                <td className="px-3 py-1.5 text-purple-700 whitespace-nowrap">{l.reqNum}</td>
                <td className="px-3 py-1.5 font-sans text-slate-500 whitespace-nowrap">{l.airlineCode}{airlineName(l.airlineCode) ? ` ${airlineName(l.airlineCode)}` : ''}</td>
                <td className="px-3 py-1.5 font-bold whitespace-nowrap">{l.document}</td>
                <td className="px-3 py-1.5 font-sans text-slate-600 max-w-[220px] truncate" title={l.passenger}>{l.passenger}</td>
                <td className="px-3 py-1.5 text-right">{l.kind === 'TICKET' ? fmt(l.gross) : ''}</td>
                <td className="px-3 py-1.5 text-right text-slate-500">{money(l.commission)}</td>
                <td className="px-3 py-1.5 text-right text-emerald-600">{money(l.dr)}</td>
                <td className="px-3 py-1.5 text-right">{money(l.cr)}</td>
                <td className={`px-3 py-1.5 text-right font-bold ${l.balance < 0 ? 'text-red-600' : ''}`}>{fmt(l.balance)}</td>
              </tr>
            ))}
            <tr className="bg-slate-50 font-bold">
              <td colSpan={8} className="px-3 py-2 font-sans text-slate-600">Total</td>
              <td className="px-3 py-2 text-right text-emerald-600">{fmt(st.refunded + st.paid)}</td>
              <td className="px-3 py-2 text-right">{fmt(st.charged)}</td>
              <td className="px-3 py-2 text-right">{fmt(st.closing)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default IataStatement;
