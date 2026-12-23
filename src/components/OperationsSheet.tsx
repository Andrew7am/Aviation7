import React, { useMemo, useRef, useState } from 'react';
import { AlertTriangle, FileSpreadsheet, Loader2, LogOut, Plane, Search, Upload, X } from 'lucide-react';
import { PageHeader } from './ui/PageHeader';
import { supabase, logout } from '../utils/supabase';
import { matchesSearch } from '../core/helpers/ticketIdentity';
import type { OpsTotal, Withheld } from '../core/helpers/operationsSheet';
import type { OpsAnswer } from '../server/operationsCheck';

const fmt = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** The most a request to the server may carry, a little under Vercel's 4.5 MB. */
const MAX_BYTES = 4_200_000;
const PAGE = 200;

/** The file as text: a CSV as it is, a workbook's first sheet as CSV. */
async function asCsv(file: File): Promise<string> {
  if (/\.(csv|txt)$/i.test(file.name)) return file.text();
  if (!/\.xlsx?$/i.test(file.name)) throw new Error('Choose a CSV or Excel file.');
  const XLSX = await import('xlsx');
  const wb = XLSX.read(await file.arrayBuffer());
  return XLSX.utils.sheet_to_csv(wb.Sheets[wb.SheetNames[0]]);
}

async function check(csv: string, fileName: string): Promise<OpsAnswer> {
  const { data } = await supabase.auth.getSession();
  const r = await fetch('/api/operations/check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session?.access_token ?? ''}` },
    body: JSON.stringify({ csv, fileName }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `The check could not be run (${r.status}).`);
  return j;
}

const WHY: Record<Withheld['why'], string> = {
  BELOW_COST: 'Priced below our cost',
  REFUND_ABOVE: 'Refund above what the supplier gave back',
  NO_COST: 'No cost on their sheet',
  PRICE_KEEPS_CHANGING: 'Price sent too many different ways',
};

const Money: React.FC<{ t: OpsTotal }> = ({ t }) => <span className="font-mono tabular-nums">{fmt(t.total)} <span className="text-slate-400">{t.currency}</span></span>;
const th = 'px-3 py-2 text-micro font-bold text-slate-500 uppercase whitespace-nowrap';

/**
 * Operations' page: the aviation team's export in, its own total out.
 *
 * Everything on it comes from /api/operations/check. The page holds no
 * comparison and no figure of ours, so there is nothing here for an
 * operations account to find: how many tickets go back to Andrew is all it is
 * sent. The accounts that read the books see the same page, and under it
 * which tickets those are.
 */
export const OperationsSheet: React.FC = () => {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fileName, setFileName] = useState('');
  const [answer, setAnswer] = useState<OpsAnswer | null>(null);
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(PAGE);

  const run = async (file: File) => {
    if (busy) return;
    setBusy(true); setError(''); setAnswer(null); setFileName(file.name); setQ(''); setLimit(PAGE);
    try {
      const csv = await asCsv(file);
      if (new Blob([csv]).size > MAX_BYTES) throw new Error('That file is too large. Export one request, or a shorter period.');
      setAnswer(await check(csv, file.name));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  const tickets = useMemo(() => (answer?.tickets ?? []).filter(t => matchesSearch(`${t.ticket} ${t.passenger} ${t.req} ${t.airline}`, q)), [answer, q]);

  return (
    <div className="p-4 sm:p-6 space-y-4 font-sans">
      <PageHeader icon={<FileSpreadsheet />} title="Operations sheet"
        subtitle="Upload the aviation team's ticket export to get the total on it. Refunds are taken off; void and on-hold rows are not counted." />

      <button type="button" disabled={busy} onClick={() => input.current?.click()}
        onDragOver={e => e.preventDefault()}
        onDrop={e => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) run(f); }}
        className="block w-full border-2 border-dashed border-slate-300 rounded-lg px-6 py-8 text-center hover:border-blue-400 hover:bg-blue-50/30 transition-colors disabled:cursor-wait">
        {busy ? (
          <span className="flex items-center justify-center gap-2 text-sm text-slate-500"><Loader2 className="w-4 h-4 animate-spin" /> Checking {fileName}…</span>
        ) : (
          <>
            <Upload className="w-6 h-6 text-slate-400 mx-auto mb-2" aria-hidden="true" />
            <span className="block text-sm text-slate-600">Drop the CSV or Excel export here, or click to choose it</span>
            {fileName && <span className="block text-mini text-slate-400 mt-1 font-mono">{fileName}</span>}
          </>
        )}
      </button>
      <input ref={input} type="file" accept=".csv,.txt,.xls,.xlsx" className="hidden" aria-label="Aviation team's ticket export"
        onChange={e => { const f = e.target.files?.[0]; if (f) run(f); e.target.value = ''; }} />

      {error && (
        <div role="alert" className="bg-red-50 border border-red-200 rounded-lg px-4 py-3 flex items-start gap-2.5">
          <X className="w-4 h-4 text-red-600 mt-0.5 shrink-0" aria-hidden="true" /><span className="text-sm text-red-800">{error}</span>
        </div>
      )}

      {answer && (<>
        {answer.withheld > 0 && (
          <div role="status" className="bg-amber-50 border border-amber-300 rounded-lg px-4 py-3 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-600 mt-0.5 shrink-0" aria-hidden="true" />
            <div className="text-sm text-amber-900">
              <b>{count(answer.withheld, 'ticket')} {answer.withheld === 1 ? 'needs' : 'need'} to go back to Andrew.</b>
              <span className="block mt-0.5">{answer.withheld === 1 ? 'It is' : 'They are'} not listed here and not in the totals below. Check with Andrew before you use them.</span>
            </div>
          </div>
        )}

        <div className="flex flex-wrap gap-3">
          {answer.totals.map(t => (
            <div key={t.currency} className="bg-white border border-slate-200 rounded-lg px-5 py-4 min-w-[15rem]">
              <div className="text-micro font-bold uppercase text-slate-500">Total {t.currency}{answer.withheld > 0 ? ' · without those sent back' : ''}</div>
              <div className="mt-1 text-2xl font-semibold text-slate-900 tabular-nums">{fmt(t.total)}</div>
              <div className="mt-1 text-xs text-slate-500 tabular-nums">{count(t.tickets, 'ticket')} · cost {fmt(t.cost)}{t.refund ? ` · refunds −${fmt(t.refund)}` : ''}</div>
            </div>
          ))}
          {!answer.totals.length && <p className="text-sm text-slate-500">No tickets to add up in this file.</p>}
        </div>

        {(answer.voids > 0 || answer.onHold > 0 || answer.noRefundAmount > 0) && (
          <p className="text-xs text-slate-500">
            {[answer.voids && `${count(answer.voids, 'void ticket')} not counted`, answer.onHold && `${count(answer.onHold, 'row')} on hold not counted`,
              answer.noRefundAmount && `${count(answer.noRefundAmount, 'refunded ticket')} with no refund amount on the sheet, so nothing is taken off for ${answer.noRefundAmount === 1 ? 'it' : 'them'}`]
              .filter(Boolean).join(' · ')}
          </p>
        )}

        {answer.requests.length > 1 && (
          <div className="bg-white border border-slate-200 rounded-lg overflow-auto max-h-96">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 sticky top-0"><tr>
                <th className={th}>Request</th><th className={`${th} text-right`}>Tickets</th><th className={`${th} text-right`}>Total</th><th className={th}>Back to Andrew</th>
              </tr></thead>
              <tbody>{answer.requests.map(r => (
                <tr key={r.req} className="border-b border-slate-100">
                  <td className="px-3 py-2 font-medium text-slate-700">{r.req}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-slate-600">{r.totals.reduce((n, t) => n + t.tickets, 0) || '—'}</td>
                  <td className="px-3 py-2 text-right text-slate-800">{r.totals.length ? r.totals.map(t => <div key={t.currency}><Money t={t} /></div>) : '—'}</td>
                  <td className="px-3 py-2 text-amber-700">{r.withheld ? count(r.withheld, 'ticket') : ''}</td>
                </tr>))}</tbody>
            </table>
          </div>
        )}

        {answer.tickets.length > 0 && (
          <div className="bg-white border border-slate-200 rounded-lg">
            <div className="px-3 py-2 border-b border-slate-200 flex items-center gap-2">
              <Search className="w-4 h-4 text-slate-400" aria-hidden="true" />
              <input value={q} onChange={e => { setQ(e.target.value); setLimit(PAGE); }} placeholder="Search ticket, passenger, request" aria-label="Search the tickets"
                className="flex-1 min-w-0 bg-transparent text-sm text-slate-700 focus:outline-none" />
              <span className="text-xs text-slate-400 tabular-nums">{count(tickets.length, 'row')}</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 border-b border-slate-200"><tr>
                  {['Ticket', 'Passenger', 'Request', 'Status', 'Issued', 'Airline'].map(h => <th key={h} className={th}>{h}</th>)}
                  <th className={`${th} text-right`}>Cost</th><th className={`${th} text-right`}>Refund</th><th className={th}>Cur</th>
                </tr></thead>
                <tbody>{tickets.slice(0, limit).map((t, i) => (
                  <tr key={i} className="border-b border-slate-100">
                    <td className="px-3 py-2 font-mono text-slate-800 min-w-[10rem]">{t.ticket}</td>
                    <td className="px-3 py-2 text-slate-700">{t.passenger || '—'}</td>
                    <td className="px-3 py-2 text-slate-600">{t.req || '—'}</td>
                    <td className="px-3 py-2 text-slate-600 whitespace-nowrap">{t.status}</td>
                    <td className="px-3 py-2 text-slate-500 whitespace-nowrap">{t.issued}</td>
                    <td className="px-3 py-2 text-slate-600">{t.airline}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{t.cost ? fmt(t.cost) : '—'}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-red-700">{t.refund ? `−${fmt(t.refund)}` : t.noRefundAmount ? 'not on sheet' : ''}</td>
                    <td className="px-3 py-2 text-slate-500">{t.currency}</td>
                  </tr>))}</tbody>
              </table>
            </div>
            {tickets.length > limit && (
              <button onClick={() => setLimit(l => l + PAGE)} className="w-full px-3 py-2.5 text-sm font-medium text-blue-700 hover:bg-slate-50">
                Show {Math.min(PAGE, tickets.length - limit)} more of {tickets.length.toLocaleString('en-US')}
              </button>
            )}
          </div>
        )}

        {/* Sent only to the accounts that read the books. */}
        {answer.why && (
          <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
            <div className="px-3 py-2.5 border-b border-slate-200">
              <div className="text-sm font-semibold text-slate-800">Which tickets, and why</div>
              <div className="text-xs text-slate-500 mt-0.5">Operations do not see this part. {answer.notCompared ? `${count(answer.notCompared, 'line')} could not be compared with our books yet, and ${answer.notCompared === 1 ? 'is' : 'are'} shown to them as on the sheet.` : ''}</div>
            </div>
            {answer.why.length === 0 ? <p className="px-3 py-3 text-sm text-slate-500">None: every price on this sheet covers our cost.</p> : (
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 border-b border-slate-200"><tr>
                  {['Ticket', 'Passenger', 'Request', 'Why'].map(h => <th key={h} className={th}>{h}</th>)}
                  <th className={`${th} text-right`}>Their sheet</th><th className={`${th} text-right`}>Ours</th><th className={th}>Cur</th>
                </tr></thead>
                <tbody>{answer.why.map((w, i) => (
                  <tr key={i} className="border-b border-slate-100">
                    <td className="px-3 py-2 font-mono text-slate-800">{w.tickets.map(t => t.replace(/^PNR:/, '')).join(' / ')}</td>
                    <td className="px-3 py-2 text-slate-700">{w.passenger || '—'}</td>
                    <td className="px-3 py-2 text-slate-600">{w.req || '—'}</td>
                    <td className="px-3 py-2 text-slate-600">{WHY[w.why]}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{w.sheet === null ? '—' : fmt(w.sheet)}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{w.ours === null ? '—' : fmt(w.ours)}</td>
                    <td className="px-3 py-2 text-slate-500">{w.currency}</td>
                  </tr>))}</tbody>
              </table>
            )}
          </div>
        )}
      </>)}
    </div>
  );
};

/** The whole app, for an operations account: this one page and Sign out. */
export const OperationsApp: React.FC<{ email: string }> = ({ email }) => (
  <div className="min-h-[100dvh] bg-slate-50">
    <header className="bg-white border-b border-slate-200 px-4 sm:px-6 h-14 flex items-center gap-3">
      <Plane className="w-5 h-5 text-slate-500" aria-hidden="true" />
      <h1 className="text-sm font-bold uppercase tracking-wider text-slate-800">Luxury Explorers</h1>
      <span className="ml-auto text-xs text-slate-500 truncate hidden sm:inline">{email}</span>
      <button onClick={() => logout()} className="ml-auto sm:ml-0 flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50">
        <LogOut className="w-3.5 h-3.5" aria-hidden="true" /> Sign out
      </button>
    </header>
    <main className="max-w-6xl mx-auto"><OperationsSheet /></main>
  </div>
);
