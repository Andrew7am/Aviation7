import React, { useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, Download, FileSpreadsheet, Loader2, LogOut, Plane, Search, Upload, X } from 'lucide-react';
import { PageHeader } from './ui/PageHeader';
import { supabase, logout } from '../utils/supabase';
import { matchesSearch } from '../core/helpers/ticketIdentity';
import type { OpsName, OpsTotal, Withheld } from '../core/helpers/operationsSheet';
import type { FileProblemCount, FileProblemKind } from '../core/helpers/opsFileCheck';
import { doneKeys, doneState, readMarks, withMark, type DoneMarks } from '../core/helpers/doneNames';
import { AED_TO_SAR, useSarTotal } from '../core/helpers/sarTotal';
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

/** The names this account ticked as done, kept in this browser only. */
const marksKey = async () => { const { data } = await supabase.auth.getSession(); return `opsDone|${data.session?.user?.id ?? ''}`; };
const loadMarks = (key: string) => { try { return readMarks(localStorage.getItem(key), new Date()); } catch { return {}; } };

/** What is on the screen, as a workbook. Never the part operations do not see. */
async function exportReport(a: OpsAnswer, fileName: string) {
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new(), sheet = (name: string, rows: Record<string, unknown>[]) => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), name);
  const money = (t: OpsTotal) => ({ Tickets: t.tickets, Cost: t.cost, Refund: t.refund, Total: t.total, Currency: t.currency });
  sheet('Total', [...a.totals.map(money), { Total: a.sar, Currency: `Everything in SAR (AED x ${AED_TO_SAR})` },
    ...(a.withheld ? [{ Tickets: a.withheld, Currency: 'to go back to Andrew, not in these totals' }] : []),
    ...(a.problem ? ['This file has a problem. Go back to Andrew before using it.', ...wrongWith(a.problem, a.requests.length === 1)].map(Currency => ({ Currency })) : [])]);
  sheet('By name', a.names.flatMap(n => n.totals.map((t, i) => ({ Name: n.name, ...money(t), 'In SAR': i === 0 ? n.sar : '', 'Also written as': i === 0 ? n.alsoWritten.join(' ; ') : '' }))));
  sheet('Tickets', a.tickets.map(t => ({ Ticket: t.ticket, Passenger: t.passenger, Request: t.req, Status: t.status, Issued: t.issued, Airline: t.airline,
    Cost: t.cost, Refund: t.noRefundAmount ? 'not on sheet' : t.refund, Currency: t.currency, 'As on the sheet': t.written ? `${fmt(t.written.cost - t.written.refund)} ${t.written.currency}` : '' })));
  XLSX.writeFile(wb, `${a.requests.length === 1 ? a.requests[0].req : fileName.replace(/\.[^.]+$/, '')}_total.xlsx`);
}

const WHY: Record<Withheld['why'], string> = {
  BELOW_COST: 'Priced below our cost',
  REFUND_ABOVE: 'Refund above what the supplier gave back',
  NO_COST: 'No cost on their sheet',
  PRICE_KEEPS_CHANGING: 'Price sent too many different ways',
};

/** What is wrong with the file, in counts: the most operations are told. */
const wrongWith = (p: FileProblemCount, one: boolean) => [
  p.OTHER_REQUEST && `${count(p.OTHER_REQUEST, 'ticket')} on it ${p.OTHER_REQUEST === 1 ? 'belongs' : 'belong'} to another request.`,
  p.NOT_ON_SHEET && `${count(p.NOT_ON_SHEET, 'ticket or refund', 'tickets or refunds')} of ${one ? 'this request' : 'these requests'} ${p.NOT_ON_SHEET === 1 ? 'is' : 'are'} missing from it.`,
  p.NOT_IN_BOOKS && `${count(p.NOT_IN_BOOKS, 'ticket or refund', 'tickets or refunds')} on it ${p.NOT_IN_BOOKS === 1 ? 'is' : 'are'} not recorded with Andrew yet.`,
].filter((x): x is string => !!x);
const PROBLEM: Record<FileProblemKind, string> = {
  OTHER_REQUEST: 'We file it under another request', NOT_ON_SHEET: 'In our books, not on this file', NOT_IN_BOOKS: 'On this file, not in our books',
};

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
  const [person, setPerson] = useState('');
  const [sarOn, setSarOn] = useSarTotal();
  const [limit, setLimit] = useState(PAGE);
  const [marks, setMarks] = useState<DoneMarks>({});
  const keptAt = useRef('');

  const run = async (file: File) => {
    if (busy) return;
    setBusy(true); setError(''); setAnswer(null); setFileName(file.name); setQ(''); setPerson(''); setLimit(PAGE);
    try {
      const csv = await asCsv(file);
      if (new Blob([csv]).size > MAX_BYTES) throw new Error('That file is too large. Export one request, or a shorter period.');
      const got = await check(csv, file.name);
      keptAt.current = await marksKey();
      setMarks(loadMarks(keptAt.current));
      setAnswer(got);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  const tickets = useMemo(() => (answer?.tickets ?? []).filter(t => (!person || t.names.includes(person)) && matchesSearch(`${t.ticket} ${t.passenger} ${t.req} ${t.airline}`, q)), [answer, q, person]);
  const chosen = answer?.names.find(n => n.key === person);
  /** Every name with its tick: done, or ticked at a figure that has moved since. */
  const ticks = useMemo(() => new Map((answer?.names ?? []).map(n => {
    const keys = doneKeys(n, answer!.tickets, fileName);
    return [n.key, { keys, ...doneState(marks, keys, n.totals) }];
  })), [answer, marks, fileName]);
  const doneCount = [...ticks.values()].filter(t => t.done).length;
  const isDone = (key: string) => !!ticks.get(key)?.done;
  const tick = (n: OpsName) => {
    const t = ticks.get(n.key)!;
    /* From what is kept, not from the screen: a second tab may have ticked since. */
    const next = withMark({ ...marks, ...loadMarks(keptAt.current) }, t.keys, n.totals, !t.done, new Date());
    setMarks(next);
    try { localStorage.setItem(keptAt.current, JSON.stringify(next)); } catch { /* private window: this session only */ }
  };

  return (
    <div className="p-4 sm:p-6 space-y-4 font-sans">
      <PageHeader icon={<FileSpreadsheet />} title="Operations sheet"
        subtitle="Upload the aviation team's ticket export for the request to get the total on it, and the total of each name. Refunds are taken off; void and on-hold rows are not counted." />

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
        {answer.problem && (
          <div role="alert" className="bg-red-50 border border-red-300 rounded-lg px-4 py-3 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-red-600 mt-0.5 shrink-0" aria-hidden="true" />
            <div className="text-sm text-red-900">
              <b>This file has a problem. Go back to Andrew before you use it.</b>
              <ul className="mt-1 space-y-0.5">{wrongWith(answer.problem, answer.requests.length === 1).map(w => <li key={w}>{w}</li>)}</ul>
            </div>
          </div>
        )}
        {answer.unchecked && (
          <div role="status" className="bg-amber-50 border border-amber-300 rounded-lg px-4 py-3 text-sm text-amber-900">
            {answer.unchecked === 'TOO_MANY' ? 'This file has too many requests to be checked for tickets that are missing or belong to another request. Export one request at a time.'
              : 'This file has no request number on it, so it was not checked for tickets that are missing or belong to another request. Check with Andrew.'}
          </div>
        )}
        {answer.withheld > 0 && (
          <div role="status" className="bg-amber-50 border border-amber-300 rounded-lg px-4 py-3 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-600 mt-0.5 shrink-0" aria-hidden="true" />
            <div className="text-sm text-amber-900">
              <b>{count(answer.withheld, 'ticket')} {answer.withheld === 1 ? 'needs' : 'need'} to go back to Andrew.</b>
              <span className="block mt-0.5">{answer.withheld === 1 ? 'It is' : 'They are'} not listed here and not in the totals below. Check with Andrew before you use {answer.withheld === 1 ? 'it' : 'them'}.</span>
            </div>
          </div>
        )}

        <div className="bg-white border border-slate-200 rounded-lg">
          <div className="px-3 py-2.5 border-b border-slate-200 flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="text-sm font-semibold text-slate-800">{answer.requests.length === 1 ? `${answer.requests[0].req} total` : `Total of ${answer.requests.length} requests`}</span>
            {answer.problem && <span className="text-xs font-semibold text-red-700">Not final: check with Andrew first</span>}
            {answer.withheld > 0 && <span className="text-xs text-amber-700">without the {count(answer.withheld, 'ticket')} for Andrew</span>}
            <label className="ml-auto flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
              <input type="checkbox" checked={sarOn} onChange={e => setSarOn(e.target.checked)} /> Total in SAR (AED × {AED_TO_SAR})
            </label>
            <button type="button" onClick={() => void exportReport(answer, fileName)} disabled={!answer.tickets.length}
              className="flex items-center gap-1.5 border border-slate-200 text-slate-700 text-xs font-semibold px-3 py-1.5 rounded hover:bg-slate-50 disabled:opacity-40">
              <Download className="w-3.5 h-3.5" aria-hidden="true" /> Excel
            </button>
          </div>
          {answer.totals.length ? (
            <div className="px-5 py-4 flex flex-wrap gap-x-12 gap-y-4">
              {answer.totals.map(t => (
                <div key={t.currency}>
                  <div className="text-2xl font-semibold text-slate-900 tabular-nums">{fmt(t.total)} <span className="text-sm text-slate-400">{t.currency}</span></div>
                  <div className="mt-0.5 text-xs text-slate-500 tabular-nums">{count(t.tickets, 'ticket')} · cost {fmt(t.cost)}{t.refund ? ` · refunds −${fmt(t.refund)}` : ''}</div>
                </div>
              ))}
              {sarOn && (
                <div className="sm:border-l sm:border-slate-200 sm:pl-12">
                  <div className="text-2xl font-semibold text-blue-700 tabular-nums">{fmt(answer.sar)} <span className="text-sm text-slate-400">SAR</span></div>
                  <div className="mt-0.5 text-xs text-slate-500">everything in riyals</div>
                </div>
              )}
            </div>
          ) : <p className="px-5 py-4 text-sm text-slate-500">No tickets to add up in this file.</p>}
        </div>

        {(answer.voids > 0 || answer.onHold > 0 || answer.noRefundAmount > 0) && (
          <p className="text-xs text-slate-500">
            {[answer.voids && `${count(answer.voids, 'void ticket')} not counted`, answer.onHold && `${count(answer.onHold, 'row')} on hold not counted`,
              answer.noRefundAmount && `${count(answer.noRefundAmount, 'refunded ticket')} with no refund amount on the sheet, so nothing is taken off for ${answer.noRefundAmount === 1 ? 'it' : 'them'}`]
              .filter(Boolean).join(' · ')}
          </p>
        )}

        {answer.names.length > 0 && (
          <div className="bg-white border border-slate-200 rounded-lg">
            <div className="px-3 py-2.5 border-b border-slate-200 flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="text-sm font-semibold text-slate-800">Name by name ({answer.names.filter(n => n.key !== '(no name)').length})</span>
              <span className="text-xs text-slate-500">Tick a name when you are done with it. Click the name to see its tickets.</span>
              <span className="ml-auto text-xs font-medium text-slate-600 tabular-nums" role="status">{doneCount} done · {answer.names.length - doneCount} left</span>
            </div>
            <div className="overflow-auto max-h-[50vh]">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 sticky top-0"><tr>
                  <th className={`${th} w-10`}>Done</th><th className={th}>Name</th>{['Tickets', 'Cost', 'Refund', 'Total'].map(h => <th key={h} className={`${th} text-right`}>{h}</th>)}<th className={th}>Cur</th>
                  {sarOn && <th className={`${th} text-right`}>In SAR</th>}
                </tr></thead>
                <tbody>{answer.names.flatMap(n => { const { done, was } = ticks.get(n.key)!; return n.totals.map((t, i) => (
                  <tr key={n.key + t.currency} className={`tabular-nums ${i === n.totals.length - 1 ? 'border-b border-slate-100' : ''} ${person === n.key ? 'bg-blue-50' : done ? 'bg-slate-50' : ''}`}>
                    <td className="p-0 align-top">{i === 0 && (
                      <button type="button" role="checkbox" aria-checked={done} aria-label={`Done with ${n.name}`} title={done ? 'Done. Click to undo' : 'Mark as done'} onClick={() => tick(n)}
                        className="group flex w-full justify-center px-3 py-2">
                        <span className={`flex h-5 w-5 items-center justify-center rounded border ${done ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-slate-300 bg-white group-hover:border-emerald-600'}`}>
                          {done && <Check className="h-3.5 w-3.5" strokeWidth={3} aria-hidden="true" />}</span>
                      </button>)}</td>
                    <td className="px-3 py-2 align-top">{i === 0 && (<>
                      <button type="button" aria-pressed={person === n.key} onClick={() => { setPerson(p => (p === n.key ? '' : n.key)); setLimit(PAGE); }}
                        title={n.alsoWritten.length ? `Also written as: ${n.alsoWritten.join(' · ')}` : undefined}
                        className={`text-left font-medium hover:text-blue-700 ${done ? 'text-slate-400' : 'text-slate-800'}`}>
                        {n.name}{n.alsoWritten.length > 0 && <span className="ml-1 text-xs font-normal text-slate-400">+{count(n.alsoWritten.length, 'spelling')}</span>}
                      </button>
                      {was && <span className="mt-0.5 block text-xs text-amber-700">Changed since you marked it done: it was {was.map(w => `${fmt(w.total)} ${w.currency} on ${count(w.tickets, 'ticket')}`).join(' + ')}</span>}
                    </>)}</td>
                    <td className={`px-3 py-2 text-right ${done ? 'text-slate-400' : 'text-slate-600'}`}>{t.tickets}</td>
                    <td className={`px-3 py-2 text-right ${done ? 'text-slate-400' : 'text-slate-600'}`}>{fmt(t.cost)}</td>
                    <td className={`px-3 py-2 text-right ${done ? 'text-slate-400' : 'text-red-700'}`}>{t.refund ? `−${fmt(t.refund)}` : ''}</td>
                    <td className={`px-3 py-2 text-right font-semibold ${done ? 'text-slate-400' : 'text-slate-900'}`}>{fmt(t.total)}</td>
                    <td className={`px-3 py-2 ${done ? 'text-slate-400' : 'text-slate-500'}`}>{t.currency}</td>
                    {sarOn && <td className={`px-3 py-2 text-right font-semibold ${done ? 'text-slate-400' : 'text-blue-700'}`}>{i === 0 ? fmt(n.sar) : ''}</td>}
                  </tr>)); })}</tbody>
              </table>
            </div>
            <p className="px-3 py-2 text-xs text-slate-500 border-t border-slate-100">One row naming several passengers is split evenly. The names add up to the total above. Your ticks are kept on this computer, for your account.</p>
          </div>
        )}

        {answer.requests.length > 1 && (
          <div className="bg-white border border-slate-200 rounded-lg overflow-auto max-h-96">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 sticky top-0"><tr>
                <th className={th}>Request</th><th className={`${th} text-right`}>Tickets</th><th className={`${th} text-right`}>Total</th>{sarOn && <th className={`${th} text-right`}>In SAR</th>}<th className={th}>Back to Andrew</th>
              </tr></thead>
              <tbody>{answer.requests.map(r => (
                <tr key={r.req} className="border-b border-slate-100">
                  <td className="px-3 py-2 font-medium text-slate-700">{r.req}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-slate-600">{r.totals.reduce((n, t) => n + t.tickets, 0) || '—'}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-slate-800">{r.totals.length ? r.totals.map(t => <div key={t.currency}>{fmt(t.total)} <span className="text-slate-400">{t.currency}</span></div>) : '—'}</td>
                  {sarOn && <td className="px-3 py-2 text-right tabular-nums font-semibold text-blue-700">{r.totals.length ? fmt(r.sar) : '—'}</td>}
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
              {chosen && (<>
                <button type="button" onClick={() => setPerson('')} className="flex items-center gap-1 text-xs font-medium text-blue-700 bg-blue-50 rounded px-2 py-1">{chosen.name} <X className="w-3 h-3" aria-label="Show every name" /></button>
                <button type="button" aria-pressed={isDone(chosen.key)} onClick={() => tick(chosen)}
                  className={`flex items-center gap-1 whitespace-nowrap rounded border px-2 py-1 text-xs font-medium ${isDone(chosen.key) ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-slate-300 text-slate-700 hover:border-emerald-600'}`}>
                  <Check className="w-3 h-3" aria-hidden="true" /> {isDone(chosen.key) ? 'Done' : 'Mark as done'}
                </button>
              </>)}
              <span className="text-xs text-slate-400 tabular-nums whitespace-nowrap">{count(tickets.length, 'row')}</span>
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
                    <td className="px-3 py-2 text-slate-500 whitespace-nowrap">{t.currency}{t.written && <span className="block text-mini text-slate-400 tabular-nums">{fmt(t.written.cost - t.written.refund)} {t.written.currency}</span>}</td>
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
        {!!answer.problems?.length && (
          <div className="bg-white border border-slate-200 rounded-lg">
            <div className="px-3 py-2.5 border-b border-slate-200">
              <div className="text-sm font-semibold text-slate-800">What is wrong with this file ({answer.problems.length})</div>
              <div className="text-xs text-slate-500 mt-0.5">Operations are told only how many. Correct the request, or ignore the difference in Team Sheet Check, and the warning goes.</div>
            </div>
            <div className="overflow-auto max-h-96">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 sticky top-0"><tr>
                  {['Ticket', 'Passenger', 'Problem', 'Our request', 'Request on the file'].map(h => <th key={h} className={th}>{h}</th>)}
                </tr></thead>
                <tbody>{answer.problems.map(p => (
                  <tr key={p.ticket} className="border-b border-slate-100">
                    <td className="px-3 py-2 font-mono text-slate-800">{p.ticket}</td>
                    <td className="px-3 py-2 text-slate-700">{p.passenger || '—'}</td>
                    <td className="px-3 py-2 text-slate-600">{p.refund ? 'Refund: ' : ''}{PROBLEM[p.kind]}</td>
                    <td className="px-3 py-2 text-slate-600">{p.ourReq || '—'}</td>
                    <td className="px-3 py-2 text-slate-600">{p.sheetReq || '—'}</td>
                  </tr>))}</tbody>
              </table>
            </div>
          </div>
        )}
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
