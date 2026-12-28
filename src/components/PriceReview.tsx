import React, { useEffect, useMemo, useState } from 'react';
import { Download, Loader2, ChevronDown, ChevronRight } from 'lucide-react';
import {
  priceTotals, booksVsReview, RESULT_LABEL, RESULT_MEANS, needsReason, blocksClosing,
  type PriceLine, type PriceResult, type PriceTotal,
} from '../core/helpers/priceReview';
import type { Ticket } from '../types';
import type { ProfitSheetRow } from '../core/helpers/aviationProfit';
import { sheetDataIssues, DATA_ISSUE_LABEL, DATA_ISSUE_FIX, type DataIssueKind } from '../core/helpers/sheetDataIssues';
import { PROFIT_FROM } from '../core/config/profit';
import type { Explanation } from '../core/helpers/sheetMemory';
import { totalInSar, useSarTotal, inSar, sarRule, AED_TO_SAR, USD_TO_AED } from '../core/helpers/sarTotal';
import { priceByName, NO_NAME, type NameTotal } from '../core/helpers/priceByName';
import { AppSettingsService } from '../services/AppSettingsService';
import { reqTokensOf } from '../core/helpers/reqTokens';
import { cellText } from '../utils/clipboard';
import { COPY_CELLS, COPY_ITEM, useCellCopy } from './ui/CellCopy';
import { doneKeys, doneState, type DoneTotal } from '../core/helpers/doneNames';
import { DoneTick, useDoneMarks } from './ui/DoneTick';

/**
 * The file's prices, under its counts: what operations was given against
 * what each ticket cost us, the commission and the team's markup apart, and
 * a reason for every ticket given at or below cost.
 */
const xlsx = () => import('xlsx');
const fmt = (n: number | null | undefined) => n == null ? '—'
  : n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = (n: number | null | undefined) => n == null ? '—' : `${n > 0.005 ? '+' : ''}${fmt(n)}`;
const CUR_ORDER = ['SAR', 'AED', 'USD'];
const curs = (m: Record<string, number>) => Object.keys(m).filter(c => Math.abs(m[c]) >= 0.005)
  .sort((a, b) => (CUR_ORDER.indexOf(a) + 1 || 9) - (CUR_ORDER.indexOf(b) + 1 || 9) || a.localeCompare(b));
/** "AED 26,870.00 · SAR 7,495.00", or a dash. */
const money = (m: Record<string, number>, sign = false) => curs(m).map(c => `${c} ${sign ? signed(m[c]) : fmt(m[c])}`).join(' · ') || '—';
/** The same on screen, each currency's figure copied by itself. */
const Money: React.FC<{ m: Record<string, number>; sign?: boolean }> = ({ m, sign }) => <>{curs(m).map((c, i) => (
  <React.Fragment key={c}>{i > 0 && ' · '}<span data-copy={m[c].toFixed(2)} className={COPY_ITEM}>{c} {sign ? signed(m[c]) : fmt(m[c])}</span></React.Fragment>
))}{!curs(m).length && '—'}</>;
const minus = (a: Record<string, number>, b: Record<string, number>) => {
  const m: Record<string, number> = {};
  for (const c of new Set([...Object.keys(a), ...Object.keys(b)])) m[c] = Math.round(((a[c] ?? 0) - (b[c] ?? 0)) * 100) / 100;
  return m;
};

const TONE: Record<PriceResult, string> = {
  MARKUP: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  COMMISSION_ONLY: 'bg-sky-50 text-sky-800 border-sky-200',
  PART_COMMISSION: 'bg-amber-50 text-amber-800 border-amber-200',
  EXACTLY_NET: 'bg-amber-50 text-amber-800 border-amber-200',
  BELOW_NET: 'bg-red-50 text-red-700 border-red-200',
  REFUND_SAME: 'bg-slate-50 text-slate-600 border-slate-200',
  REFUND_KEPT: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  REFUND_ABOVE: 'bg-red-50 text-red-700 border-red-200',
  AV_PROFIT: 'bg-violet-50 text-violet-800 border-violet-200',
  CURRENCY_WRONG: 'bg-orange-50 text-orange-800 border-orange-200',
  NOT_COMPARED: 'bg-slate-50 text-slate-500 border-slate-200',
};
const ORDER: PriceResult[] = ['BELOW_NET', 'REFUND_ABOVE', 'CURRENCY_WRONG', 'EXACTLY_NET', 'PART_COMMISSION', 'COMMISSION_ONLY', 'MARKUP',
  'AV_PROFIT', 'REFUND_KEPT', 'REFUND_SAME', 'NOT_COMPARED'];

/** The reason written for a line, if it was written at these figures. */
export const reasonFor = (l: PriceLine, byKey: Map<string, Explanation>) => {
  const e = byKey.get(l.key);
  return e && e.fingerprint === l.fingerprint ? e : null;
};
/** A loss with no reason written: shown before the file is closed. */
export const priceBlockers = (lines: PriceLine[], byKey: Map<string, Explanation>) =>
  lines.filter(l => blocksClosing(l) && !reasonFor(l, byKey));

type Filter = 'EXPLAIN' | 'ALL' | PriceResult;

export const PriceReview: React.FC<{
  lines: PriceLine[] | null;
  explanations: Explanation[];
  /** Absent for someone who cannot write a reason. */
  onReason?: (l: PriceLine, note: string) => Promise<void>;
  onClearReason?: (l: PriceLine) => Promise<void>;
  /** "KSAML2533", or "whole sheet" - for the heading and the file name. */
  scope: string;
  error?: string;
  /** "Also in riyals", when the page around it holds the switch. */
  sar?: [boolean, (on: boolean) => void];
  /** One file: its tickets in our ledger, to lay the review beside its ticket list. */
  books?: Ticket[] | null;
  /** Their rows behind the review, to say what became of ours it has no line for. */
  sheet?: ProfitSheetRow[] | null;
}> = ({ lines, explanations, onReason, onClearReason, scope, error, sar, books, sheet }) => {
  const byKey = useMemo(() => new Map(explanations.map(e => [e.findingKey, e])), [explanations]);
  const own = useSarTotal();
  const copy = useCellCopy();
  const [sarOn, setSarOn] = sar ?? own;
  const [picked, setFilter] = useState<Filter | null>(null);
  const [open, setOpen] = useState(true);
  const [reqOpen, setReqOpen] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState('');
  const [saveErr, setSaveErr] = useState('');

  const all = lines ?? [];
  const totals = useMemo(() => priceTotals(all, false), [all]);
  /* Riyals and dirhams as one riyal figure (AED x 1.02), beside each
     currency's own - only when there are dirhams to convert. */
  const sarTotal = useMemo(() => totals.some(t => t.currency !== 'SAR') ? totalInSar(totals) : null, [totals]);
  const rule = sarRule(totals.map(t => t.currency));
  /* The review beside the file's ticket list: what moves one from the other, named. */
  const vsBooks = useMemo(() => (books && lines ? booksVsReview(lines, books, sheet ?? []) : null), [books, lines, sheet]);
  /* Data that cannot be right on both sides - the same list the bell keeps. */
  const issues = useMemo(() => (lines ? sheetDataIssues(lines, sheet ?? []) : []), [lines, sheet]);
  const [issuesOpen, setIssuesOpen] = useState(true);
  const perReq = useMemo(() => priceTotals(all, true), [all]);
  /* Name by name, as operations writes the file (the user, 14 Dec 2026):
     their rows carry a name each and often no total. */
  const [samePeople, setSamePeople] = useState<Record<string, string[][]>>({});
  useEffect(() => { if (sheet?.length) new AppSettingsService().samePeople().then(setSamePeople).catch(() => setSamePeople({})); }, [sheet]);
  const byName = useMemo(() => {
    if (!lines || !sheet?.length) return [];
    /* The user's own "one person" for the files in view only. */
    const reqs = new Set(lines.flatMap(l => reqTokensOf(l.req)));
    const groups = Object.entries(samePeople).filter(([r]) => reqTokensOf(r).some(t => reqs.has(t))).flatMap(([, g]) => g);
    return priceByName(lines, sheet, books ?? [], groups);
  }, [lines, sheet, books, samePeople]);
  const people = useMemo(() => {
    const m = new Map<string, NameTotal[]>();
    for (const n of byName) m.set(n.req, [...(m.get(n.req) ?? []), n]);
    return [...m.values()];
  }, [byName]);
  /* Going down the names, the ones finished with are ticked and fade (the
     user, 28 Dec 2026), as on the operations page. One whose figures move
     after that comes back unticked. */
  const { marks, mark } = useDoneMarks('priceDone');
  const ticks = useMemo(() => new Map(people.map(p => {
    const { req: key, name, alsoWritten } = p[0];
    const keys = doneKeys({ key, name, alsoWritten }, p.flatMap(n => n.reqs.map(req => ({ names: [key], req }))), scope);
    const totals: DoneTotal[] = p.map(n => ({ currency: n.currency, tickets: n.tickets, total: n.charged, net: n.net }));
    return [key, { keys, totals, ...doneState(marks, keys, totals) }];
  })), [people, marks, scope]);
  const doneCount = [...ticks.values()].filter(t => t.done).length;
  const [namesOpen, setNamesOpen] = useState(false);
  const [nameFilter, setNameFilter] = useState('');
  const counts = useMemo(() => {
    const m = new Map<PriceResult, number>();
    all.forEach(l => m.set(l.result, (m.get(l.result) ?? 0) + 1));
    return m;
  }, [all]);
  const toExplain = all.filter(needsReason);
  // What needs a reason first, while anything does; otherwise everything.
  const filter: Filter = picked ?? (toExplain.length ? 'EXPLAIN' : 'ALL');
  const blockers = priceBlockers(all, byKey);
  const shown = (filter === 'ALL' ? all : filter === 'EXPLAIN' ? toExplain : all.filter(l => l.result === filter))
    .slice().sort((a, b) => ORDER.indexOf(a.result) - ORDER.indexOf(b.result) || a.req.localeCompare(b.req) || a.issued.localeCompare(b.issued));

  const save = async (l: PriceLine, typed: string) => {
    const note = typed.trim();
    if (!note || !onReason) return;
    setSaving(l.key); setSaveErr('');
    try { await onReason(l, note); setDraft(d => { const n = { ...d }; delete n[l.key]; return n; }); }
    catch (e) { setSaveErr(e instanceof Error ? e.message : 'The reason could not be saved.'); }
    finally { setSaving(''); }
  };
  const clear = async (l: PriceLine) => {
    if (!onClearReason) return;
    setSaving(l.key); setSaveErr('');
    try { await onClearReason(l); } catch (e) { setSaveErr(e instanceof Error ? e.message : 'The reason could not be removed.'); }
    finally { setSaving(''); }
  };

  const exportReport = async () => {
    const XLSX = await xlsx();
    const line = (l: PriceLine) => ({
      'Request': l.req, 'Kind': l.kind === 'SALE' ? 'Ticket' : 'Refund', 'Ticket(s)': l.docs.join(' / '),
      'Team member': l.member, 'Issued': l.issued, 'Currency': l.currency,
      'Ticket price': l.price ?? '', 'Commission': l.commission ?? '',
      'Our net': l.kind === 'SALE' ? (l.net ?? '') : '', 'Given to operations': l.kind === 'SALE' ? l.toOps : '',
      'Refunded to us': l.kind === 'REFUND' ? (l.net ?? '') : '', 'Refunded to operations': l.kind === 'REFUND' ? l.toOps : '',
      'Markup and refunds': l.markup ?? '', 'Aviation profit (commission + markup and refunds)': l.profit ?? '',
      'Result': RESULT_LABEL[l.result] + (l.asOurs ? ` (in ${l.currency}: ${RESULT_LABEL[l.asOurs]})` : ''), 'Before 9 Nov': l.early ? 'yes' : '', 'What it means': l.why || RESULT_MEANS[l.result],
      'Reason': reasonFor(l, byKey)?.note ?? '', 'Reason by': reasonFor(l, byKey)?.createdBy ?? '',
      ...(l.converted ? { 'Note': 'Our cost was in another currency, converted at the peg' } : {}),
      ...(l.theirs ? { 'Their figure': `${l.theirs.currency} ${l.theirs.amount}`, 'Rate': Number(l.theirs.rate.toFixed(4)) } : {}),
      ...(l.writtenAs ? { 'Note': `Their sheet wrote it in ${l.writtenAs}: our own figure, so compared in ${l.currency}` } : {}),
    });
    const total = (t: PriceTotal) => ({
      'Request': t.req, 'Currency': t.currency, 'Tickets compared': t.tickets,
      'Charged to operations': t.charged, 'Our net': t.net, 'Commission': t.commission, 'Markup and refunds': t.aviation,
      'Not compared yet (their figure)': t.uncompared,
      'Aviation profit (commission + markup and refunds)': t.profit,
      'Markup': t.markup, 'Given below the price': t.belowPrice, 'Refunds kept (+) / given over (-)': t.refunds,
      ...Object.fromEntries(ORDER.map(r => [RESULT_LABEL[r], t.counts[r] ?? 0])),
    });
    const wb = XLSX.utils.book_new();
    const inSarRow = totalInSar(priceTotals(all, false));
    const summary = XLSX.utils.json_to_sheet([...priceTotals(all, false).map(t => ({ ...total(t), Request: 'ALL' })),
      // Both: each currency's own, and riyals and dirhams as riyals.
      ...(inSarRow && sarTotal
        ? [{ ...total(inSarRow), Request: 'ALL', Currency: `SAR (${sarRule(totals.map(t => t.currency), 'x')})` }] : []),
      ...perReq.map(total)]);
    XLSX.utils.sheet_add_aoa(summary, [[],
      ['Scope', scope], ['Before 9 Nov', `Before ${PROFIT_FROM} their Net Cost was the cost: those tickets are added up but never asked about and never hold a file`],
      ['Their figures', 'Net Cost (given to operations) and Refund Amount, from their sheet as last uploaded'],
      ['Charged to operations', 'All of their sheet: our net + commission + markup and refunds + their figure on lines not compared yet'],
      ['Markup and refunds', 'Markup above the ticket price, less anything given below it, plus what refunds left with the team'],
      ['Aviation profit', 'Commission + markup and refunds = charged to operations - our net. The same as on the Aviation profit page'],
      ['Rounding', 'A difference of 1.00 or less is taken as none'],
      ['Exported', new Date().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })]], { origin: -1 });
    XLSX.utils.book_append_sheet(wb, summary, 'Summary');
    const compared = all.filter(l => l.result !== 'NOT_COMPARED');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(compared.length ? compared.map(line) : [{ Request: 'None' }]), 'Tickets');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(toExplain.length ? toExplain.map(line) : [{ Request: 'None' }]), 'To explain');
    const skipped = all.filter(l => l.result === 'NOT_COMPARED');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(skipped.length ? skipped.map(line) : [{ Request: 'None' }]), 'Not compared');
    if (issues.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(issues.map(i => ({ 'What': DATA_ISSUE_LABEL[i.kind], 'Request': i.req,
      'Ticket(s)': i.docs.join(' / '), 'Amount': i.amount, 'Currency': i.currency, 'Detail': i.detail, 'Who puts it right': DATA_ISSUE_FIX[i.kind] }))), 'Data not right');
    if (byName.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(byName.map(n => ({
      'Name': n.name, 'Also written as': n.alsoWritten.join(' ; '), 'Currency': n.currency, 'Tickets compared': n.tickets,
      'Charged to operations': n.charged, 'Our net': n.net, 'Commission': n.commission, 'Markup and refunds': n.aviation,
      'Not compared yet (their figure)': n.uncompared, 'Aviation profit (commission + markup and refunds)': n.profit,
      'Charged in SAR': inSar({ [n.currency]: n.charged }).left.length ? '' : inSar({ [n.currency]: n.charged }).sar,
    }))), 'By name');
    if (vsBooks) {
      const bk = XLSX.utils.json_to_sheet([
        { 'Ticket(s)': 'Ticket list of this file', 'Why': '', 'Ticket list': money(vsBooks.ours), 'Review': '', 'Review - ticket list': '', 'In SAR': inSar(vsBooks.ours).sar },
        ...vsBooks.gaps.map(g => ({ 'Ticket(s)': g.docs.join(' / '), 'Why': g.why, 'Ticket list': money(g.ours), 'Review': money(g.review),
          'Review - ticket list': money(minus(g.review, g.ours), true), 'In SAR': Math.round((inSar(g.review).sar - inSar(g.ours).sar) * 100) / 100 })),
        { 'Ticket(s)': 'Our net in this review', 'Why': '', 'Ticket list': '', 'Review': money(vsBooks.review), 'Review - ticket list': money(minus(vsBooks.review, vsBooks.ours), true), 'In SAR': inSar(vsBooks.review).sar },
      ]);
      XLSX.utils.book_append_sheet(wb, bk, 'Books vs review');
    }
    XLSX.writeFile(wb, `Prices_${scope.replace(/[^A-Za-z0-9_-]+/g, '_')}_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const chip = (f: Filter, label: string, n: number, tone: string) => (
    <button key={f} type="button" onClick={() => setFilter(f)}
      className={`px-2 py-1 rounded border text-mini font-bold whitespace-nowrap ${tone} ${filter === f ? 'ring-2 ring-offset-1 ring-blue-500' : ''}`}>
      {label} {n}</button>
  );

  return (
    <div className="bg-white border border-slate-200 rounded-lg overflow-hidden" onClick={e => void copy.onClick(e)}>
      {copy.note}
      <div className="px-4 py-2 bg-slate-50 border-b border-slate-100 flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => setOpen(!open)}
          className="flex items-center gap-1.5 text-micro font-bold uppercase text-slate-500 hover:text-slate-700">
          {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          Prices: net, commission and aviation profit
        </button>
        <span className={`text-xs font-bold ${blockers.length ? 'text-red-600' : 'text-emerald-600'}`}>
          {lines === null ? '' : blockers.length
            ? `${blockers.length} below our net with no reason`
            : toExplain.length ? `${toExplain.length} to explain, no loss without a reason` : 'nothing to explain'}
        </span>
        <label className="ml-auto flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer"
          title={`Riyals and dirhams added up in riyals, at ${AED_TO_SAR} a dirham (a dollar as dirhams first: ${USD_TO_AED}), beside each currency's own figures`}>
          <input type="checkbox" checked={sarOn} onChange={e => setSarOn(e.target.checked)} /> Total in SAR (AED × {AED_TO_SAR})
        </label>
        <button type="button" onClick={() => void exportReport()} disabled={!all.length}
          className="flex items-center gap-1.5 bg-white border border-slate-200 text-slate-700 text-xs font-bold px-3 py-1.5 rounded hover:bg-slate-50 disabled:opacity-40">
          <Download className="w-3.5 h-3.5" /> Price report (Excel)
        </button>
      </div>
      {open && (
        <div className="p-4 space-y-3">
          {error && <div role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2">{error}</div>}
          {lines === null && !error && (
            <div className="flex items-center gap-2 text-xs text-slate-500"><Loader2 className="w-4 h-4 animate-spin" /> Reading their prices…</div>
          )}
          {lines !== null && !all.length && (
            <p className="text-xs text-slate-500">No ticket of theirs to compare here.</p>
          )}
          {[...totals.map(t => ({ t, sar: false })), ...(sarOn && sarTotal ? [{ t: sarTotal, sar: true }] : [])].map(({ t, sar: combined }) => (
            <div key={combined ? 'SAR-ALL' : t.currency} className={combined ? 'border-t border-dashed border-slate-300 pt-3' : ''}>
              <div className="text-mini font-bold uppercase text-slate-400 mb-1">
                {combined
                  ? <>Total in SAR: {rule}{sarTotal?.left.length ? ` · ${sarTotal.left.join(', ')} not included` : ''}</>
                  : <>{t.currency} · {t.tickets} ticket{t.tickets === 1 ? '' : 's'} compared
                    {t.counts.AV_PROFIT ? ` · ${t.counts.AV_PROFIT} refund${t.counts.AV_PROFIT === 1 ? '' : 's'} marked AV` : ''}
                    {t.counts.NOT_COMPARED ? ` · ${t.counts.NOT_COMPARED} not compared (left out, see Not compared)` : ''}</>}
              </div>
              {/* The file the way it is talked about: charged = net + commission + markup and refunds.
                  "Aviation profit" is the last two together, here and on its own page: it
                  was the last one alone here, and neither figure explained the other
                  (the user and their manager, 28 Dec 2026). */}
              <div className="flex flex-wrap items-stretch gap-2">
                {([
                  ['Charged to operations', fmt(t.charged), 'text-slate-900', '='],
                  ['Our net', fmt(t.net), '', '+'],
                  ['Commission', fmt(t.commission), t.commission < 0 ? 'text-red-600' : 'text-sky-700', '+'],
                  ['Markup and refunds', signed(t.aviation), t.aviation < 0 ? 'text-red-600' : 'text-emerald-700', t.uncompared ? '+' : ''],
                  /* Their figure for lines with nothing of ours to set it
                     against yet: in what operations was charged, so said. */
                  ...(t.uncompared ? [['Not compared yet', fmt(t.uncompared), 'text-slate-500', ''] as const] : []),
                ] as const).map(([label, v, tone, op]) => (
                  <React.Fragment key={label}>
                    <div className="bg-slate-50 rounded px-3 py-2 min-w-[140px] flex-1">
                      <div className="text-mini text-slate-500">{label}</div>
                      <div className={`font-mono font-bold text-sm ${tone || 'text-slate-700'}`}><span data-copy={cellText(v)} className={COPY_ITEM}>{v}</span></div>
                    </div>
                    {op && <span className="self-center font-mono font-bold text-slate-400">{op}</span>}
                  </React.Fragment>
                ))}
              </div>
              <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-mini text-slate-500">
                <span>Markup <b data-copy={t.markup.toFixed(2)} className={`${COPY_ITEM} font-mono text-slate-700`}>{signed(t.markup)}</b></span>
                <span>below the price <b data-copy={t.belowPrice.toFixed(2)} className={`${COPY_ITEM} font-mono ${t.belowPrice < 0 ? 'text-red-600' : 'text-slate-700'}`}>{signed(t.belowPrice)}</b></span>
                <span>refunds <b data-copy={t.refunds.toFixed(2)} className={`${COPY_ITEM} font-mono ${t.refunds < 0 ? 'text-red-600' : 'text-slate-700'}`}>{signed(t.refunds)}</b></span>
                <span className="text-slate-300">|</span>
                <span className="text-slate-700">Aviation profit (commission + markup and refunds) <b data-copy={t.profit.toFixed(2)} className={`${COPY_ITEM} font-mono text-xs ${t.profit < 0 ? 'text-red-600' : 'text-emerald-700'}`}>{signed(t.profit)}</b></span>
              </div>
            </div>
          ))}

          {issues.length > 0 && (
            <div className="border border-orange-200 bg-orange-50/40 rounded">
              <button type="button" onClick={() => setIssuesOpen(!issuesOpen)}
                className="w-full px-3 py-2 flex items-center gap-1.5 text-left text-xs font-bold text-orange-900">
                {issuesOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                Data not right: {issues.length}
                <span className="font-normal text-orange-800">
                  {' '}· {Object.entries(issues.reduce<Record<string, number>>((m, i) => ({ ...m, [i.kind]: (m[i.kind] ?? 0) + 1 }), {}))
                    .map(([k, n]) => `${DATA_ISSUE_LABEL[k as DataIssueKind]} ${n}`).join(' · ')}
                </span>
              </button>
              {issuesOpen && (
                <div className="overflow-auto max-h-[40vh] border-t border-orange-100">
                  <table className={`w-full text-xs min-w-[760px] ${COPY_CELLS}`}>
                    <thead className="sticky top-0 bg-white"><tr className="text-micro uppercase text-slate-400 border-b border-slate-100">
                      <th className="px-2 py-1.5 text-left">What</th><th className="px-2 py-1.5 text-left">Ticket</th>
                      <th className="px-2 py-1.5 text-left">Request</th><th className="px-2 py-1.5 text-right">Amount</th>
                      <th className="px-2 py-1.5 text-left">Detail, and who puts it right</th>
                    </tr></thead>
                    <tbody>
                      {issues.map(i => (
                        <tr key={i.key} className="border-b border-slate-50 align-top">
                          <td className="px-2 py-1 font-bold text-orange-900 whitespace-nowrap">{DATA_ISSUE_LABEL[i.kind]}</td>
                          <td data-copy={i.docs.join(', ')} className="px-2 py-1 font-mono text-slate-700">{i.docs.length > 2 ? `${i.docs[0]} +${i.docs.length - 1}` : i.docs.join(' + ')}</td>
                          <td className="px-2 py-1 font-mono text-purple-700">{i.req || '—'}</td>
                          <td data-copy={i.amount == null ? undefined : i.amount.toFixed(2)} className="px-2 py-1 text-right font-mono">{fmt(i.amount)} {i.currency}</td>
                          <td className="px-2 py-1 text-slate-600">{i.detail} <span className="text-slate-400">{DATA_ISSUE_FIX[i.kind]}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {vsBooks && all.length > 0 && (
            <div className="border border-slate-200 rounded">
              <div className="px-3 py-2 text-xs text-slate-600 space-y-0.5">
                <div className="text-mini font-bold uppercase text-slate-400">Our books vs this review</div>
                <div>This file's ticket list: <b className="font-mono text-slate-800"><Money m={vsBooks.ours} /></b>
                  {sarOn && <span className="text-slate-500"> · in SAR <b data-copy={inSar(vsBooks.ours).sar.toFixed(2)} className={`font-mono ${COPY_ITEM}`}>{fmt(inSar(vsBooks.ours).sar)}</b></span>}</div>
                <div>Our net in this review: <b className="font-mono text-slate-800"><Money m={vsBooks.review} /></b>
                  {sarOn && <span className="text-slate-500"> · in SAR <b data-copy={inSar(vsBooks.review).sar.toFixed(2)} className={`font-mono ${COPY_ITEM}`}>{fmt(inSar(vsBooks.review).sar)}</b></span>}</div>
                <div className={vsBooks.gaps.length ? 'text-amber-700' : 'text-emerald-700'}>
                  {vsBooks.gaps.length
                    ? `${vsBooks.gaps.length} line${vsBooks.gaps.length === 1 ? '' : 's'} make the difference. The review is read from their sheet; the ticket list from ours.`
                    : 'The same, currency by currency.'}
                </div>
              </div>
              {vsBooks.gaps.length > 0 && (
                <div className="overflow-auto max-h-[40vh] border-t border-slate-100">
                  <table className={`w-full text-xs min-w-[760px] ${COPY_CELLS}`}>
                    <thead className="sticky top-0 bg-white"><tr className="text-micro uppercase text-slate-400 border-b border-slate-100">
                      <th className="px-2 py-1.5 text-left">Ticket</th><th className="px-2 py-1.5 text-left">Why</th>
                      <th className="px-2 py-1.5 text-right">Ticket list</th><th className="px-2 py-1.5 text-right">Review</th>
                      <th className="px-2 py-1.5 text-right">Difference</th>{sarOn && <th className="px-2 py-1.5 text-right">In SAR</th>}
                    </tr></thead>
                    <tbody>
                      {vsBooks.gaps.map((g, i) => (
                        <tr key={i} className="border-b border-slate-50 align-top">
                          <td data-copy={g.docs.join(', ')} className="px-2 py-1 font-mono font-bold text-slate-700">{g.docs.length > 2 ? `${g.docs[0]} +${g.docs.length - 1}` : g.docs.join(' + ')}</td>
                          <td className="px-2 py-1 text-slate-600">{g.why}</td>
                          <td className="px-2 py-1 text-right font-mono"><Money m={g.ours} /></td>
                          <td className="px-2 py-1 text-right font-mono"><Money m={g.review} /></td>
                          <td className="px-2 py-1 text-right font-mono font-bold"><Money m={minus(g.review, g.ours)} sign /></td>
                          {sarOn && <td className="px-2 py-1 text-right font-mono">{signed(Math.round((inSar(g.review).sar - inSar(g.ours).sar) * 100) / 100)}</td>}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {perReq.length > 1 && (
            <div className="border border-slate-200 rounded">
              <button type="button" onClick={() => setReqOpen(!reqOpen)}
                className="w-full px-3 py-1.5 text-left text-mini font-bold uppercase text-slate-500 flex items-center gap-1.5 hover:bg-slate-50">
                {reqOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />} Request by request ({perReq.length})
              </button>
              {reqOpen && (
                <div className="overflow-auto max-h-[40vh]">
                  <table className={`w-full text-xs min-w-[720px] ${COPY_CELLS}`}>
                    <thead className="sticky top-0 bg-white"><tr className="text-micro uppercase text-slate-400 border-b border-slate-100">
                      {['Request', 'Cur', 'Tickets', 'Charged', 'Our net', 'Commission', 'Markup and refunds', 'Markup', 'Below price', 'Refunds', 'Aviation profit', 'Below net'].map(h =>
                        <th key={h} className={`px-2 py-1.5 ${h === 'Request' || h === 'Cur' ? 'text-left' : 'text-right'}`}>{h}</th>)}
                    </tr></thead>
                    <tbody className="font-mono">
                      {perReq.map(t => (
                        <tr key={t.req + t.currency} className="border-b border-slate-50">
                          <td className="px-2 py-1 font-bold text-purple-700">{t.req}</td><td className="px-2 py-1">{t.currency}</td>
                          <td className="px-2 py-1 text-right">{t.tickets}</td><td className="px-2 py-1 text-right">{fmt(t.charged)}</td>
                          <td className="px-2 py-1 text-right">{fmt(t.net)}</td><td className="px-2 py-1 text-right">{fmt(t.commission)}</td>
                          <td className={`px-2 py-1 text-right font-bold ${t.aviation < 0 ? 'text-red-600' : ''}`}>{signed(t.aviation)}</td>
                          <td className="px-2 py-1 text-right">{signed(t.markup)}</td>
                          <td className={`px-2 py-1 text-right ${t.belowPrice < 0 ? 'text-red-600' : ''}`}>{signed(t.belowPrice)}</td>
                          <td className="px-2 py-1 text-right">{signed(t.refunds)}</td>
                          <td className="px-2 py-1 text-right font-bold">{signed(t.profit)}</td>
                          <td className={`px-2 py-1 text-right ${t.counts.BELOW_NET ? 'text-red-600 font-bold' : 'text-slate-400'}`}>{t.counts.BELOW_NET || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {people.length > 0 && (
            <div className="border border-slate-200 rounded">
              <button type="button" onClick={() => setNamesOpen(!namesOpen)}
                className="w-full px-3 py-1.5 text-left text-mini font-bold uppercase text-slate-500 flex items-center gap-1.5 hover:bg-slate-50">
                {namesOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                Name by name ({people.filter(p => p[0].req !== NO_NAME).length})
                <span className="normal-case font-normal text-slate-400">· what each passenger was charged, riyals and dirhams apart</span>
                <span role="status" className="ml-auto normal-case text-xs font-medium text-slate-600 tabular-nums whitespace-nowrap">{doneCount} done · {people.length - doneCount} left</span>
              </button>
              {namesOpen && (<>
                <div className="px-3 pb-2">
                  <input value={nameFilter} onChange={e => setNameFilter(e.target.value)} placeholder="Find a name"
                    aria-label="Find a name"
                    className="w-full sm:w-64 border border-slate-200 rounded px-2 py-1 text-xs" />
                </div>
                <div className="overflow-auto max-h-[50vh]">
                  <table className={`w-full text-xs min-w-[760px] ${COPY_CELLS}`}>
                    <thead className="sticky top-0 bg-white"><tr className="text-micro uppercase text-slate-400 border-b border-slate-100">
                      <th className="px-2 py-1.5 w-10">Done</th>
                      {['Name', 'Cur', 'Tickets', 'Charged', 'Our net', 'Commission', 'Markup and refunds', 'Not compared', 'Aviation profit', ...(sarOn ? ['Charged in SAR'] : [])].map(h =>
                        <th key={h} className={`px-2 py-1.5 ${h === 'Name' || h === 'Cur' ? 'text-left' : 'text-right'}`}>{h}</th>)}
                    </tr></thead>
                    <tbody className="font-mono">
                      {people.filter(p => !nameFilter.trim() || [p[0].name, ...p[0].alsoWritten].some(n => n.toLowerCase().includes(nameFilter.trim().toLowerCase())))
                        .map(p => {
                          const both = inSar(Object.fromEntries(p.map(n => [n.currency, n.charged])));
                          const { done, was, keys, totals: at } = ticks.get(p[0].req)!;
                          const tone = (t: string) => (done ? 'text-slate-400' : t);
                          return p.map((n, i) => (
                            <tr key={n.req + n.currency} className={`${i === p.length - 1 ? 'border-b border-slate-100' : ''} ${done ? 'bg-slate-50 text-slate-400' : ''}`}>
                              <td data-nocopy className="p-0 align-top">{i === 0 && <DoneTick done={done} name={n.name} onTick={() => void mark(keys, at, !done)} className="px-2 py-1" />}</td>
                              <td data-copy={i === 0 ? n.name : ''} className={`px-2 py-1 font-sans font-bold align-top ${tone('text-slate-800')}`}
                                title={n.alsoWritten.length ? `Also written as: ${n.alsoWritten.join(' · ')}` : undefined}>
                                {i === 0 ? <>{n.name}{n.alsoWritten.length > 0 && <span className="ml-1 font-normal text-slate-400">+{n.alsoWritten.length} spelling{n.alsoWritten.length === 1 ? '' : 's'}</span>}
                                  {was && <span className="block font-normal text-amber-700">Changed since you marked it done: it was {was.map(w => `${fmt(w.total)} ${w.currency}, our net ${fmt(w.net)}, on ${w.tickets} ticket${w.tickets === 1 ? '' : 's'}`).join(' + ')}</span>}</> : ''}
                              </td>
                              <td className="px-2 py-1">{n.currency}</td>
                              <td className="px-2 py-1 text-right">{n.tickets || '—'}</td>
                              <td className={`px-2 py-1 text-right font-bold ${tone('text-slate-900')}`}>{fmt(n.charged)}</td>
                              <td className="px-2 py-1 text-right">{fmt(n.net)}</td>
                              <td className="px-2 py-1 text-right">{fmt(n.commission)}</td>
                              <td className={`px-2 py-1 text-right font-bold ${tone(n.aviation < 0 ? 'text-red-600' : 'text-emerald-700')}`}>{signed(n.aviation)}</td>
                              <td className={`px-2 py-1 text-right ${tone('text-slate-500')}`}>{n.uncompared ? fmt(n.uncompared) : '—'}</td>
                              <td className={`px-2 py-1 text-right ${tone(n.profit < 0 ? 'text-red-600' : '')}`}>{signed(n.profit)}</td>
                              {sarOn && <td data-copy={i === 0 ? both.sar.toFixed(2) : ''} className="px-2 py-1 text-right align-top">{i === 0 ? <>{fmt(both.sar)}{both.left.length ? <span className="text-amber-700"> +{both.left.join(', ')}</span> : null}</> : ''}</td>}
                            </tr>
                          ));
                        })}
                    </tbody>
                  </table>
                </div>
                <p className="px-3 py-1.5 text-mini text-slate-400 border-t border-slate-100">
                  The name is the one on their sheet (else the passenger on our ticket). One row naming several passengers is split evenly;
                  the same person written several ways is put together under the fullest spelling. Added up, the names give the totals above.
                  Tick a name when you have checked it: it comes back by itself if its figures change. Your ticks are kept on this computer, for your account.
                </p>
              </>)}
            </div>
          )}

          {all.length > 0 && (<>
            <div className="flex flex-wrap gap-1.5">
              {chip('EXPLAIN', 'To explain', toExplain.length, 'bg-white text-slate-700 border-slate-300')}
              {chip('ALL', 'All', all.length, 'bg-white text-slate-700 border-slate-300')}
              {ORDER.filter(r => counts.get(r)).map(r => chip(r, RESULT_LABEL[r], counts.get(r)!, TONE[r]))}
            </div>
            {saveErr && <div role="alert" className="text-xs text-red-600">{saveErr}</div>}
            <div className="overflow-auto max-h-[60vh] border border-slate-100 rounded">
              <table className={`w-full text-xs min-w-[980px] ${COPY_CELLS}`}>
                <thead className="sticky top-0 z-10 bg-white"><tr className="text-micro uppercase tracking-wider text-slate-400 border-b border-slate-100">
                  <th className="px-2 py-1.5 text-left">Ticket</th><th className="px-2 py-1.5 text-left">Request</th>
                  <th className="px-2 py-1.5 text-right">Price</th><th className="px-2 py-1.5 text-right">Commission</th>
                  <th className="px-2 py-1.5 text-right">Our net</th><th className="px-2 py-1.5 text-right">To operations</th>
                  <th className="px-2 py-1.5 text-right" title="Given to operations less the ticket price; on a refund, what was kept">Markup and refunds</th><th className="px-2 py-1.5 text-right" title="Commission + markup and refunds">Aviation profit</th>
                  <th className="px-2 py-1.5 text-left">Result and reason</th>
                </tr></thead>
                <tbody>
                  {shown.map(l => {
                    const reason = reasonFor(l, byKey), old = byKey.get(l.key);
                    const needs = needsReason(l), blocks = blocksClosing(l) && !reason;
                    return (
                      <tr key={l.key} className={`border-b border-slate-50 align-top ${blocks ? 'bg-red-50/40' : ''}`}>
                        <td data-copy={l.docs.join(', ')} className="px-2 py-1.5">
                          <div className="font-mono font-bold text-slate-700">{l.kind === 'REFUND' && <span className="font-sans text-mini text-slate-500 mr-1">Refund</span>}
                            {l.docs.length > 2 ? `${l.docs[0]} +${l.docs.length - 1}` : l.docs.join(' + ') || '—'}</div>
                          <div className="text-mini text-slate-400">{l.member} · {l.issued} · {l.currency}{l.converted ? ' · converted at the peg' : ''}{l.writtenAs ? ` · their sheet: ${l.writtenAs}` : ''}{l.perTicket ? ` · their figure read per ticket (× ${l.docs.length})` : ''}{l.split ? ` · booking shared with ${l.split.join(', ')}: this file's part` : ''}{l.theirs
                            ? ` · their sheet: ${l.theirs.currency} ${fmt(l.theirs.amount)} at ${l.theirs.rate.toFixed(4)}${l.theirs.ownRate ? ' (as booked)' : ' (peg)'}` : ''}</div>
                        </td>
                        <td className="px-2 py-1.5 font-mono text-purple-700">{l.req || '—'}</td>
                        <td className="px-2 py-1.5 text-right font-mono">{fmt(l.price)}</td>
                        <td className="px-2 py-1.5 text-right font-mono">{fmt(l.commission)}</td>
                        <td className="px-2 py-1.5 text-right font-mono" title={l.kind === 'REFUND' ? 'Refunded to us by the supplier' : undefined}>{fmt(l.net)}</td>
                        <td className="px-2 py-1.5 text-right font-mono" title={l.kind === 'REFUND' ? 'Their Refund Amount' : 'Their Net Cost'}>{l.result === 'NOT_COMPARED' && l.kind === 'REFUND' && l.why?.startsWith('No Refund') ? '—' : fmt(l.toOps)}</td>
                        <td className={`px-2 py-1.5 text-right font-mono ${(l.markup ?? 0) < 0 ? 'text-red-600' : ''}`}>{signed(l.markup)}</td>
                        <td className={`px-2 py-1.5 text-right font-mono font-bold ${(l.profit ?? 0) < -0.005 ? 'text-red-600' : ''}`}>{signed(l.profit)}</td>
                        <td data-nocopy className="px-2 py-1.5 min-w-[260px]">
                          <span className={`inline-block px-1.5 py-0.5 rounded border text-mini font-bold ${TONE[l.result]}`}>{RESULT_LABEL[l.result]}</span>
                          {l.early && l.result !== 'AV_PROFIT' && (
                            <span className="ml-1.5 text-mini text-slate-400" title={`Before ${PROFIT_FROM} their Net Cost was the cost: not asked about`}>before 9 Nov</span>)}
                          {l.asOurs && <span className={`ml-1.5 inline-block px-1.5 py-0.5 rounded border text-mini font-bold ${TONE[l.asOurs]}`}
                            title={`Compared in ${l.currency}, the currency of our own figure`}>in {l.currency}: {RESULT_LABEL[l.asOurs]}</span>}
                          <span className="text-mini text-slate-500 ml-1.5">{l.why || (l.writtenAs
                            ? `Their sheet wrote our ${l.currency} figure in ${l.writtenAs}: correct the currency there.`
                            : needs ? RESULT_MEANS[l.result] : '')}</span>
                          {reason && (
                            <div className="mt-1 text-mini text-slate-700">
                              <b>Why:</b> {reason.note}
                              <span className="text-slate-400"> · {reason.createdBy || ''} {reason.createdAt ? reason.createdAt.slice(0, 10) : ''}</span>
                              {onClearReason && <button type="button" disabled={saving === l.key} onClick={() => void clear(l)}
                                className="ml-2 text-slate-400 hover:text-red-600">Remove</button>}
                            </div>
                          )}
                          {needs && !reason && onReason && (
                            <div className="mt-1 flex gap-1.5">
                              <input value={draft[l.key] ?? old?.note ?? ''} placeholder="Why?"
                                aria-label={`Reason for ${l.docs[0] ?? l.key}`}
                                onChange={e => setDraft(d => ({ ...d, [l.key]: e.target.value }))}
                                onKeyDown={e => { if (e.key === 'Enter') void save(l, draft[l.key] ?? old?.note ?? ''); }}
                                className="flex-1 min-w-0 px-2 py-1 border border-slate-200 rounded text-xs focus:outline-none focus:ring-2 focus:ring-blue-500/20" />
                              <button type="button" disabled={saving === l.key || !(draft[l.key] ?? old?.note ?? '').trim()}
                                onClick={() => void save(l, draft[l.key] ?? old?.note ?? '')}
                                className="px-2 py-1 rounded bg-blue-700 text-white text-mini font-bold disabled:opacity-40">
                                {saving === l.key ? 'Saving…' : 'Save'}</button>
                            </div>
                          )}
                          {needs && !reason && old && <div className="mt-0.5 text-mini text-amber-700">A reason was written for other figures; save it again if it still holds.</div>}
                        </td>
                      </tr>
                    );
                  })}
                  {!shown.length && <tr><td data-nocopy colSpan={9} className="px-3 py-6 text-center text-slate-400">Nothing here.</td></tr>}
                </tbody>
              </table>
            </div>
            <p className="text-mini text-slate-400">
              Price = our net + the supplier's commission. Markup = given to operations − price. Aviation profit = commission + markup and refunds, as on the Aviation profit page.
              A refund compares their Refund Amount with what the supplier gave us back. A difference of 1.00 or less is rounding.
              Their figures come from their sheet as last uploaded on the Airtable page. Before {PROFIT_FROM} their Net Cost was the cost: those
              tickets are added up but never asked about and never hold a file.
            </p>
          </>)}
        </div>
      )}
    </div>
  );
};
