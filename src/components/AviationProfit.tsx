import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Download, Loader2, Search, TrendingUp, X } from 'lucide-react';
import type { Ticket } from '../types';
import { PageHeader } from './ui/PageHeader';
import { COPY_CELLS, COPY_ITEM, useCellCopy } from './ui/CellCopy';
import { AirtableService } from '../services/AirtableService';
import { TeamSheetMemoryService } from '../services/TeamSheetMemoryService';
import { PROFIT_FROM } from '../core/config/profit';
import { AED_TO_SAR } from '../core/helpers/sarTotal';
import { ticketMatchKey } from '../core/helpers/ticketIdentity';
import type { ProfitSheetRow } from '../core/helpers/aviationProfit';
import type { Explanation } from '../core/helpers/sheetMemory';
import {
  profitReport, refundedTickets, sourceTotals, groupTotals, totalSar, monthsOf, soldAtCost, countKey, SOURCES, ASIDE,
  type AsideItem, type AsideKind, type ProfitItem, type ProfitSource,
} from '../core/helpers/profitReport';

/**
 * The aviation team's profit, for somebody who has never seen this system:
 * one figure, where it came from, what is still to be settled, and the
 * tickets behind any of it (the user and their manager, 28 Dec 2026).
 */
const xlsx = () => import('xlsx');
const fmt = (n: number) => (Math.abs(n) < 0.005 ? 0 : n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (d: string) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const month = (m: string, long = false) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-GB', { month: long ? 'long' : 'short', year: 'numeric' });
const LABEL = new Map(SOURCES.map(s => [s.id, s.label]));
const BADGE: Record<ProfitSource, string> = {
  AV: 'bg-violet-50 text-violet-800', COMMISSION: 'bg-sky-50 text-sky-800', ABOVE_PRICE: 'bg-emerald-50 text-emerald-800',
  REFUND_KEPT: 'bg-emerald-50 text-emerald-800', BELOW_COST: 'bg-red-50 text-red-700', REFUND_OVER: 'bg-red-50 text-red-700',
  AT_COST: 'bg-slate-100 text-slate-600', REFUND_SAME: 'bg-slate-100 text-slate-600',
};
const tone = (n: number) => (n < -0.005 ? 'text-red-600' : n > 0.005 ? 'text-slate-900' : 'text-slate-400');
const sumBy = (list: AsideItem[]) => {
  const m: Record<string, number> = {};
  for (const a of list) m[a.currency] = Math.round(((m[a.currency] ?? 0) + a.amount) * 100) / 100;
  return Object.entries(m).map(([c, v]) => `${fmt(v)} ${c}`).join(' · ');
};
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
type View = 'tickets' | 'request' | 'member';
const PAGE = 100;

export const AviationProfit: React.FC<{
  tickets: Ticket[]; voidedNos: string[]; userId?: string; userEmail?: string;
  /** May say that a price far from the cost is right, and count it. */
  canDecide?: boolean;
}> = ({ tickets, voidedNos, userId = '', userEmail = '', canDecide = false }) => {
  const [rows, setRows] = useState<ProfitSheetRow[] | null>(null);
  const [asOf, setAsOf] = useState('');
  const [decisions, setDecisions] = useState<Explanation[]>([]);
  const [err, setErr] = useState('');
  const [period, setPeriod] = useState('');
  const [from, setFrom] = useState(PROFIT_FROM);
  const [to, setTo] = useState('');
  const [source, setSource] = useState<ProfitSource | ''>('');
  const [open, setOpen] = useState<AsideKind | ''>('');
  const [view, setView] = useState<View>('tickets');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [saving, setSaving] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const copy = useCellCopy();

  /* Read again only when a refund comes in, not at every change to the ledger. */
  const refunded = useMemo(() => refundedTickets(tickets).join(','), [tickets]);
  useEffect(() => {
    let live = true;
    const svc = new AirtableService();
    setErr('');
    svc.profitRows(PROFIT_FROM, refunded ? refunded.split(',') : []).then(r => { if (live) setRows(r); })
      .catch(e => { if (live) setErr(`Their sheet could not be read: ${e instanceof Error ? e.message : String(e)}`); });
    svc.state().then(s => { if (live) setAsOf(s?.lastOkAt ?? ''); }).catch(() => { /* the date only */ });
    return () => { live = false; };
  }, [refunded]);
  const memory = useMemo(() => new TeamSheetMemoryService(userId), [userId]);
  const loadDecisions = useCallback(() => memory.explanations().then(setDecisions), [memory]);
  useEffect(() => { loadDecisions().catch(() => setDecisions([])); }, [loadDecisions]);

  const report = useMemo(() => (rows ? profitReport(rows, tickets, { voided: voidedNos, decisions }) : null), [rows, tickets, voidedNos, decisions]);
  const months = useMemo(() => (report ? monthsOf([...report.items, ...report.aside]) : []), [report]);
  const inPeriod = useCallback((d: string) => (period === 'custom' ? (!from || d >= from) && (!to || d <= to) : !period || d.startsWith(period)), [period, from, to]);
  const items = useMemo(() => (report?.items ?? []).filter(i => inPeriod(i.day)), [report, inPeriod]);
  const aside = useMemo(() => (report?.aside ?? []).filter(i => inPeriod(i.day)), [report, inPeriod]);
  const total = totalSar(items);
  const sources = useMemo(() => sourceTotals(items), [items]);
  const cols = useMemo(() => monthsOf(items), [items]);
  const made = soldAtCost(items);
  const kinds = (Object.keys(ASIDE) as AsideKind[]).map(k => ({ k, list: aside.filter(a => a.kind === k) })).filter(x => x.list.length);

  const q = query.trim().toUpperCase(), qDoc = ticketMatchKey(q);
  const shown = useMemo(() => items.filter(i => (!source || i.parts.some(p => p.source === source))
    && (!q || i.req.toUpperCase().includes(q) || i.member.toUpperCase().includes(q) || i.docs.some(d => d.toUpperCase().includes(q) || (qDoc.length > 5 && d.includes(qDoc))))),
    [items, source, q, qDoc]);
  const groups = useMemo(() => (view === 'tickets' ? [] : groupTotals(shown, i => (view === 'request' ? i.req || '(no request)' : i.member))), [shown, view]);
  useEffect(() => { setLimit(PAGE); }, [source, q, period, from, to, view]);
  const usedSources = sources.filter(s => s.tickets && groups.some(g => Math.abs(g.bySource[s.id] ?? 0) >= 0.005));

  const show = (s: ProfitSource | '', text = '') => { setSource(s); setQuery(text); setView('tickets'); requestAnimationFrame(() => list.current?.scrollIntoView({ block: 'start' })); };
  const decide = async (key: string, fingerprint: string | null, note = '') => {
    setSaving(key); setErr('');
    try {
      if (fingerprint === null) await memory.unexplain(countKey(key)); else await memory.explain(countKey(key), fingerprint, note, userEmail);
      await loadDecisions();
    } catch (e) { setErr(`Not saved: ${e instanceof Error ? e.message : String(e)}`); }
    finally { setSaving(''); }
  };

  const when = period === 'custom' ? `${from ? day(from) : 'the start'} to ${to ? day(to) : 'today'}` : period ? month(period, true) : `since ${day(PROFIT_FROM)}`;
  const earlier = Object.entries(report?.earlierCommission ?? {}).map(([c, v]) => `${fmt(v)} ${c}`).join(' · ');

  const exportExcel = async () => {
    const XLSX = await xlsx();
    const wb = XLSX.utils.book_new();
    const add = (name: string, data: Record<string, unknown>[], widths: number[]) => {
      const ws = XLSX.utils.json_to_sheet(data.length ? data : [{ None: '' }]);
      ws['!cols'] = widths.map(wch => ({ wch }));
      XLSX.utils.book_append_sheet(wb, ws, name);
      return ws;
    };
    const summary = add('Summary', [...sources.map(s => ({ Source: s.label, 'What it is': s.note, Tickets: s.tickets,
      ...Object.fromEntries(cols.map(m => [month(m), s.months[m] ?? 0])), 'Total SAR': s.sar })),
      { Source: 'Profit', 'What it is': 'What operations paid, less what the tickets cost us after refunds', Tickets: '',
        ...Object.fromEntries(cols.map(m => [month(m), totalSar(items.filter(i => i.day.startsWith(m)))])), 'Total SAR': total }], [30, 58, 9, ...cols.map(() => 13), 13]);
    XLSX.utils.sheet_add_aoa(summary, [[], ['Period', when], ['Riyals', `A dirham at ${AED_TO_SAR}`],
      ...(asOf ? [['Their sheet', `As uploaded ${new Date(asOf).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}`]] : []),
      ...(kinds.length ? [[], ['Not in the profit until it is settled'], ...kinds.map(({ k, list: l }) => [ASIDE[k].label, sumBy(l), l.length])] : []),
      ...(earlier ? [[], ['Airline commission before', `${earlier} from 1 January to the day before ${day(PROFIT_FROM)}, not in the profit`]] : [])], { origin: -1 });
    add('Tickets', items.map(i => ({ Date: i.day, Request: i.req, 'Ticket(s)': i.docs.join(' / '), 'Team member': i.member, Kind: i.kind === 'SALE' ? 'Ticket' : 'Refund', Currency: i.currency,
      'Operations paid (refund: given back)': i.paid, 'Cost us (refund: paid back to us)': i.cost, Profit: i.profit, 'Profit in SAR': i.sar,
      'From': i.parts.map(p => LABEL.get(p.source)).join(' + '), 'How': i.say, 'Look at': i.warn ?? '', 'Counted by': i.checkedBy ?? '' })), [11, 14, 26, 18, 8, 9, 16, 16, 12, 12, 28, 70, 34, 24]);
    add('Not settled', aside.map(a => ({ What: ASIDE[a.kind].label, Date: a.day, Request: a.req, 'Ticket(s)': a.docs.join(' / '), Amount: a.amount, Currency: a.currency, Detail: a.say, 'What settles it': ASIDE[a.kind].fix })), [44, 11, 14, 30, 12, 9, 70, 70]);
    for (const [name, key] of [['By request', (i: ProfitItem) => i.req || '(no request)'], ['By team member', (i: ProfitItem) => i.member]] as const)
      add(name, groupTotals(items, key).map(g => ({ [name === 'By request' ? 'Request' : 'Team member']: g.key, Tickets: g.tickets, ...Object.fromEntries(sources.map(s => [s.label, g.bySource[s.id] ?? 0])), 'Profit in SAR': g.sar })), [22, 9, ...sources.map(() => 16), 14]);
    XLSX.writeFile(wb, `Aviation_profit_${(period === 'custom' ? `${from}_${to}` : period) || `from_${PROFIT_FROM}`}.xlsx`);
  };

  const field = 'h-8 border border-slate-200 rounded bg-white px-2 text-xs text-slate-700';
  const card = 'bg-white border border-slate-200 rounded-lg overflow-hidden';
  return (
    <div className="space-y-5 p-4 sm:p-6 max-w-6xl" onClick={e => void copy.onClick(e)}>
      {copy.note}
      <PageHeader icon={<TrendingUp />} title="Aviation profit"
        subtitle={<>What operations paid, less what the tickets cost us after refunds.{asOf && <> Their sheet as uploaded {new Date(asOf).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}.</>}</>}
        actions={<>
          <select aria-label="Period" value={period} onChange={e => setPeriod(e.target.value)} className={field}>
            <option value="">Since {day(PROFIT_FROM)}</option>
            {[...months].reverse().map(m => <option key={m} value={m}>{month(m, true)}</option>)}
            <option value="custom">Choose dates</option>
          </select>
          {period === 'custom' && <>
            <input type="date" aria-label="From" min={PROFIT_FROM} value={from} onChange={e => setFrom(e.target.value)} className={field} />
            <input type="date" aria-label="To" min={from} value={to} onChange={e => setTo(e.target.value)} className={field} />
          </>}
          <button type="button" onClick={() => void exportExcel()} disabled={!report}
            className="h-8 flex items-center gap-1.5 bg-white border border-slate-200 text-slate-700 text-xs font-bold px-3 rounded hover:bg-slate-50 disabled:opacity-40">
            <Download className="w-3.5 h-3.5" /> Excel</button>
        </>} />

      {err && <div role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded p-3">{err}</div>}
      {!report && !err && <div className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="w-4 h-4 animate-spin" /> Reading their sheet…</div>}

      {report && (<>
        <section className={card}>
          <div className="px-4 sm:px-5 py-4 flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
            <div>
              <div className="text-xs text-slate-500">Profit, {when}</div>
              <div className={`mt-1 text-3xl font-semibold tabular-nums tracking-tight ${total < 0 ? 'text-red-600' : 'text-slate-900'}`}>
                <span data-copy={total.toFixed(2)} className={COPY_ITEM}>{fmt(total)}</span> <span className="text-base font-medium text-slate-500">SAR</span></div>
              <div className="mt-1 text-xs text-slate-500">Dirhams turned into riyals at {AED_TO_SAR}</div>
            </div>
            {made.sold > 0 && <div className="text-xs text-slate-500 max-w-xs">
              <b className="text-slate-800">{made.nothing} of {made.sold}</b> tickets sold went at exactly what they cost us, with no commission: no profit on them.</div>}
          </div>
          <div className="overflow-x-auto border-t border-slate-200">
            <table className="data-table text-xs">
              <thead><tr><th className="text-left">Where it came from</th><th className="text-right">Tickets</th>
                {cols.length > 1 && cols.map(m => <th key={m} className="text-right">{month(m)}</th>)}<th className="text-right">Total SAR</th></tr></thead>
              <tbody className={COPY_CELLS}>
                {sources.map(s => (
                  <tr key={s.id}>
                    <td data-nocopy="">
                      <button type="button" onClick={() => show(s.id)} disabled={!s.tickets} title="See these tickets" className="text-left group disabled:cursor-default">
                        <span className={`font-semibold text-slate-800 ${s.tickets ? 'group-hover:underline' : ''}`}>{s.label}</span>
                        <span className="block text-mini text-slate-500">{s.note}</span></button></td>
                    <td className="text-right font-mono text-slate-600">{s.tickets}</td>
                    {cols.length > 1 && cols.map(m => <td key={m} className={`text-right font-mono ${tone(s.months[m] ?? 0)}`}>{fmt(s.months[m] ?? 0)}</td>)}
                    <td className={`text-right font-mono font-semibold ${tone(s.sar)}`}>{fmt(s.sar)}</td>
                  </tr>
                ))}
                <tr className="font-bold">
                  <td data-nocopy="" className="border-t border-slate-300 text-slate-900">Profit</td><td data-nocopy="" className="border-t border-slate-300" />
                  {cols.length > 1 && cols.map(m => { const v = totalSar(items.filter(i => i.day.startsWith(m))); return <td key={m} className={`border-t border-slate-300 text-right font-mono ${tone(v)}`}>{fmt(v)}</td>; })}
                  <td className={`border-t border-slate-300 text-right font-mono ${tone(total)}`}>{fmt(total)}</td>
                </tr>
              </tbody>
            </table>
          </div>
          {earlier && !period && <p className="px-4 sm:px-5 py-3 border-t border-slate-100 text-xs text-slate-500">
            Not in the profit: <b className="text-slate-700">{earlier}</b> of airline commission from 1 January to the day before {day(PROFIT_FROM)}. Until then their sheet had
            the cost, not what operations paid, so whose it is cannot be read from it.</p>}
        </section>

        {kinds.length > 0 && (
          <section className={card}>
            <h3 className="px-4 sm:px-5 pt-4 text-sm font-semibold text-slate-900">Not in the profit until it is settled</h3>
            <div className="mt-2 divide-y divide-slate-100 border-t border-slate-200">
              {kinds.map(({ k, list: l }) => (
                <div key={k}>
                  <button type="button" aria-expanded={open === k} onClick={() => setOpen(open === k ? '' : k)}
                    className="w-full px-4 sm:px-5 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-left text-xs hover:bg-slate-50">
                    {open === k ? <ChevronDown className="w-3.5 h-3.5 text-slate-400" /> : <ChevronRight className="w-3.5 h-3.5 text-slate-400" />}
                    <span className="font-semibold text-slate-800">{ASIDE[k].label}</span>
                    <span className="text-slate-500">{l.length}</span>
                    <span className="ml-auto font-mono text-slate-700">{sumBy(l)}</span>
                  </button>
                  {open === k && (
                    <div className="px-4 sm:px-5 pb-4">
                      <p className="text-xs text-slate-600 mb-2">{ASIDE[k].fix}</p>
                      <div className="overflow-x-auto border border-slate-200 rounded">
                        <table className="data-table text-xs">
                          <thead><tr><th className="text-left">Date</th><th className="text-left">Request</th><th className="text-left">Ticket</th><th className="text-right">Amount</th><th className="text-left">Detail</th>
                            {k === 'FAR_PRICE' && canDecide && <th />}</tr></thead>
                          <tbody className={COPY_CELLS}>
                            {l.map(a => (
                              <tr key={a.key}>
                                <td className="whitespace-nowrap text-slate-500">{day(a.day)}</td>
                                <td className="font-semibold text-slate-800">{a.req || '—'}</td>
                                <td className="font-mono text-slate-700">{a.docs.join(', ') || '—'}</td>
                                <td className="text-right font-mono whitespace-nowrap" data-copy={a.amount.toFixed(2)}>{fmt(a.amount)} {a.currency}</td>
                                <td className="text-slate-600 min-w-[11rem]">{a.say}</td>
                                {k === 'FAR_PRICE' && canDecide && <td data-nocopy="" className="text-right">
                                  <button type="button" disabled={!!saving} onClick={() => void decide(a.key, a.fingerprint ?? '', `Counted as it is: ${a.say}`)}
                                    className="h-7 px-2.5 rounded border border-slate-200 bg-white font-bold text-slate-700 whitespace-nowrap hover:bg-slate-50 disabled:opacity-40">
                                    {saving === a.key ? 'Saving…' : 'Count it'}</button></td>}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        <section ref={list} className={`${card} scroll-mt-4`}>
          <div className="px-4 sm:px-5 py-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-slate-200">
            <div role="group" aria-label="Show" className="flex rounded border border-slate-200 overflow-hidden text-xs font-bold">
              {([['tickets', 'Tickets'], ['request', 'By request'], ['member', 'By team member']] as const).map(([v, label]) => (
                <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}
                  className={`h-8 px-3 border-r last:border-r-0 border-slate-200 ${view === v ? 'bg-slate-100 text-slate-900' : 'bg-white text-slate-500 hover:bg-slate-50'}`}>{label}</button>
              ))}
            </div>
            {source && <button type="button" onClick={() => setSource('')} title="Show every source"
              className={`h-7 px-2 rounded flex items-center gap-1 text-xs font-bold ${BADGE[source]}`}>{LABEL.get(source)} <X className="w-3 h-3" aria-hidden="true" /></button>}
            <label className="ml-auto flex items-center gap-2 h-8 border border-slate-200 rounded px-2 bg-white">
              <Search className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
              <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Request, ticket or team member" aria-label="Find a request, ticket or team member" className="w-56 max-w-full text-xs bg-transparent outline-none" />
              {query && <button type="button" onClick={() => setQuery('')} aria-label="Clear"><X className="w-3 h-3 text-slate-400" /></button>}
            </label>
            <span className="text-xs text-slate-500" role="status">{count(shown.reduce((n, i) => n + Math.max(1, i.docs.length), 0), 'ticket')} · <b className="font-mono text-slate-800">{fmt(totalSar(shown))} SAR</b></span>
          </div>
          <div className="table-scroll overflow-x-auto">
            {view === 'tickets' ? (
              <table className="data-table text-xs">
                <thead><tr><th className="text-left">Request</th><th className="text-left">Ticket</th><th className="text-right">Operations paid</th>
                  <th className="text-right">Cost us</th><th className="text-right">Profit</th><th className="text-left">Where from</th></tr></thead>
                <tbody className={COPY_CELLS}>
                  {shown.slice(0, limit).map(i => (
                    <tr key={i.key}>
                      <td className="whitespace-nowrap font-semibold text-slate-800" data-copy={i.req}>{i.req || '—'}<span className="block text-mini font-normal text-slate-500">{day(i.day)}</span></td>
                      <td className="font-mono text-slate-700" title={i.docs.join(', ')} data-copy={i.docs.join(', ')}>{i.docs.slice(0, 2).join(', ')}{i.docs.length > 2 ? ` +${i.docs.length - 2}` : ''}</td>
                      <td className="text-right font-mono whitespace-nowrap" data-copy={i.paid.toFixed(2)}>{fmt(i.paid)}{i.kind === 'REFUND' && <span className="block text-mini font-sans text-slate-500">given back</span>}</td>
                      <td className="text-right font-mono whitespace-nowrap" data-copy={i.cost.toFixed(2)}>{fmt(i.cost)}{i.kind === 'REFUND' && <span className="block text-mini font-sans text-slate-500">refunded to us</span>}</td>
                      <td className={`text-right font-mono font-semibold whitespace-nowrap ${tone(i.profit)}`} data-copy={i.profit.toFixed(2)}>{fmt(i.profit)} <span className="font-normal text-slate-500">{i.currency}</span>
                        {i.currency !== 'SAR' && Math.abs(i.sar) >= 0.005 && <span className="block text-mini font-normal text-slate-500">{fmt(i.sar)} SAR</span>}</td>
                      <td data-nocopy="" className="min-w-[12rem]">
                        <span className="flex flex-wrap gap-1">{i.parts.map(p => <span key={p.source} className={`px-1.5 py-0.5 rounded text-mini font-bold ${BADGE[p.source]}`}>{LABEL.get(p.source)}</span>)}</span>
                        <span className="block mt-0.5 text-mini text-slate-500">{i.say}</span>
                        {i.warn && <span className="block mt-0.5 text-mini font-bold text-amber-700">{i.warn}</span>}
                        {i.checkedBy && <span className="block mt-0.5 text-mini text-slate-500">Far from the cost; counted by {i.checkedBy}
                          {canDecide && <button type="button" disabled={!!saving} onClick={() => void decide(i.key, null)} className="ml-2 font-bold text-slate-700 underline">Undo</button>}</span>}
                      </td>
                    </tr>
                  ))}
                  {!shown.length && <tr><td colSpan={6} className="px-4 py-10 text-center text-slate-500">{items.length ? 'Nothing matches.' : 'Nothing counted in this period.'}</td></tr>}
                </tbody>
              </table>
            ) : (
              <table className="data-table text-xs">
                <thead><tr><th className="text-left">{view === 'request' ? 'Request' : 'Team member'}</th><th className="text-right">Tickets</th>
                  <th className="text-right">Profit, SAR</th>{usedSources.map(s => <th key={s.id} className="text-right">{s.label}</th>)}</tr></thead>
                <tbody className={COPY_CELLS}>
                  {groups.slice(0, limit).map(g => (
                    <tr key={g.key}>
                      <td data-nocopy=""><button type="button" onClick={() => show(source, g.key.startsWith('(') ? '' : g.key)} title="See its tickets" className="font-semibold text-slate-800 hover:underline text-left">{g.key}</button></td>
                      <td className="text-right font-mono text-slate-600">{g.tickets}</td>
                      <td className={`text-right font-mono font-semibold ${tone(g.sar)}`}>{fmt(g.sar)}</td>
                      {usedSources.map(s => <td key={s.id} className={`text-right font-mono ${tone(g.bySource[s.id] ?? 0)}`}>{fmt(g.bySource[s.id] ?? 0)}</td>)}
                    </tr>
                  ))}
                  {!groups.length && <tr><td colSpan={3 + usedSources.length} className="px-4 py-10 text-center text-slate-500">Nothing matches.</td></tr>}
                </tbody>
              </table>
            )}
          </div>
          {(view === 'tickets' ? shown : groups).length > limit && (
            <button type="button" onClick={() => setLimit(1e6)} className="w-full py-2.5 border-t border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-50">
              Show all {(view === 'tickets' ? shown : groups).length}</button>
          )}
        </section>
      </>)}
    </div>
  );
};

export default AviationProfit;
