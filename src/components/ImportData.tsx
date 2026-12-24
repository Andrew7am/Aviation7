import React, { useRef, useState, useMemo, useEffect } from 'react';
import { Wallet } from 'lucide-react';
import type { VendorBalance, BalanceTopUp } from '../types';
import { projectWallets } from '../core/helpers/importProjection';
import { splitTopUps } from '../core/helpers/topUpsHeld';
import { walletReference } from '../core/config/appSettings';
import { StatusBadge } from './ui/StatusBadge';
import { PageHeader, PageTitle } from './ui/PageHeader';
import Papa from 'papaparse';
import type { ExchangeEdge } from '../core/parsers/types';
import { Ticket, FieldChange } from '../types';
import { useImport, ImportMeta } from '../hooks/useImport';
import { ClassifiedRow, ReconClass, RECON_LABEL } from '../core/ImportEngine';
import { sourceToCurrency } from '../core/helpers/sourceCurrency';
import { knownSources } from '../core/config/sources';
import { findHeaderRow } from '../core/helpers/columnResolver';
import { LearnedProfile, bestHeaderRowForAI } from '../core/ai/learnedProfile';
import { Upload, AlertTriangle, CheckCircle2, Info, Gauge, Sparkles } from 'lucide-react';
import { AIProfileService } from '../services/AIProfileService';
import { parseGrid } from '../core/helpers/parseGrid';
import { PaidBy } from './ui/PaidBy';

const aiProfileSvc = new AIProfileService();

interface ImportDataProps {
  userId: string;
  onImport: (newTickets: Ticket[], updateTickets: Ticket[], topUpTickets: Ticket[], settlementTickets: Ticket[], voidedTickets: Ticket[], exchanges: ExchangeEdge[], meta: ImportMeta) => Promise<void>;
  vendorNames?: string[];
  /** The wallets, the ledger and the top-ups as they stand - for the balance
   *  each wallet will read once this import is confirmed. Read only. */
  wallets?: VendorBalance[];
  ledger?: Ticket[];
  walletTopUps?: BalanceTopUp[];
}

const STATUS_COLORS: Record<string, string> = {
  ISSUE: 'bg-emerald-100 text-emerald-700', REFUND: 'bg-red-100 text-red-700',
  FUND: 'bg-emerald-200 text-emerald-800', VOID: 'bg-slate-200 text-slate-600',
  ADM: 'bg-blue-100 text-blue-700', ACM: 'bg-purple-100 text-purple-700',
  HOLD: 'bg-amber-100 text-amber-800', EMDS: 'bg-purple-100 text-purple-700',
};

/** Reconciliation verdict colours. Commission gaps are money the ledger is
 *  missing, so they read as a warning rather than a neutral difference. */
const RECON_COLORS: Record<ReconClass, string> = {
  NEW:                'bg-emerald-100 text-emerald-700',
  EXACT_MATCH:        'bg-slate-100 text-slate-500',
  COMMISSION_MISSING: 'bg-red-100 text-red-700',
  COMMISSION_DIFF:    'bg-amber-100 text-amber-700',
  FARE_DIFF:          'bg-amber-100 text-amber-700',
  PAYABLE_DIFF:       'bg-amber-100 text-amber-700',
  CURRENCY_DIFF:      'bg-red-100 text-red-700',
  DATE_DIFF:          'bg-blue-100 text-blue-700',
  CHANNEL_DIFF:       'bg-violet-100 text-violet-700',
  DUPLICATE:          'bg-slate-200 text-slate-600',
};

const verdictKey = (ticketNo: string, amount: number) =>
  `${ticketNo.trim().toUpperCase()}|${amount < 0 ? '-' : '+'}`;

export const ImportData: React.FC<ImportDataProps> = ({
  userId, onImport, vendorNames = [], wallets = [], ledger = [], walletTopUps = [],
}) => {
  const { preview, inputText, setInputText, runValidation, readFileAsText, clear, buildMeta } = useImport(userId);
  const [defaultSource, setDefaultSource] = useState('Auto-detect');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [aiProfiles, setAiProfiles] = useState<LearnedProfile[]>([]);
  const [aiAnalyzing, setAiAnalyzing] = useState(false);
  const [aiMessage, setAiMessage] = useState('');

  useEffect(() => {
    aiProfileSvc.listProfiles()
      .then(setAiProfiles)
      .catch(e => console.error('ai profiles load error', e));
  }, []);

  const fmt = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const sourceOptions = useMemo(() => {
    return ['Auto-detect', ...knownSources(vendorNames)];
  }, [vendorNames]);

  const loadFile = async (file: File) => {
    try { setInputText(await readFileAsText(file)); } catch { /* surfaced via validation errors */ }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await loadFile(file);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  /* A file dropped anywhere on the input card is read exactly as one picked
     with Upload File. Without this the browser takes the drop itself and
     opens the file in the tab, and the page is gone. */
  const [dragging, setDragging] = useState(false);
  const dropProps = {
    onDragOver: (e: React.DragEvent) => {
      if (!Array.from(e.dataTransfer.types).includes('Files')) return;
      e.preventDefault();
      setDragging(true);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
    },
    onDrop: (e: React.DragEvent) => {
      const file = e.dataTransfer.files?.[0];
      if (!file) return;
      e.preventDefault();
      setDragging(false);
      loadFile(file);
    },
  };

  const handlePreview = (profiles: LearnedProfile[] = aiProfiles) => {
    const src = defaultSource === 'Auto-detect' ? undefined : defaultSource;
    runValidation(inputText, src, 'SAR', src, profiles).catch(console.error);
  };

  /**
   * One-time AI mapping for an unknown format: send headers + a sample of
   * rows to the server-side analyzer, save the returned profile, then re-run
   * the normal validation — which now recognizes the format deterministically
   * (and will forever, without another AI call).
   */
  const handleAnalyzeWithAI = async () => {
    setAiAnalyzing(true);
    setAiMessage('');
    try {
      const allRows = parseGrid(inputText).rows;
      if (allRows.length < 2) throw new Error('Not enough rows to analyze.');
      const headerRowIdx = bestHeaderRowForAI(allRows, findHeaderRow(allRows));
      const headers = allRows[headerRowIdx];
      const sampleRows = allRows.slice(headerRowIdx + 1, headerRowIdx + 16);

      const profile = await aiProfileSvc.analyzeReport(headers, sampleRows);
      await aiProfileSvc.saveProfile(profile);
      const updated = [...aiProfiles.filter(p => p.fingerprint !== profile.fingerprint), profile];
      setAiProfiles(updated);
      setAiMessage(`✓ Learned "${profile.vendorName}" — this format is now recognized permanently.`);
      handlePreview(updated);
    } catch (e) {
      setAiMessage(`✗ ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setAiAnalyzing(false);
    }
  };

  /* Payments this file carries that the wallet already has: not credited twice. */
  const topUpsNew = useMemo(() => splitTopUps(preview?.topUps ?? [], walletTopUps, wallets), [preview, walletTopUps, wallets]);

  /* The balance each wallet this import touches will read after Confirm -
     the wallet's own arithmetic over the ledger as the confirm will leave it. */
  const projected = useMemo(() => !preview || !wallets.length ? [] : projectWallets(wallets, ledger, walletTopUps, {
    fresh: preview.fresh, settlements: preview.settlements, topUps: topUpsNew.add,
    corrections: preview.corrections, voidedSales: preview.voidedSales,
  }), [preview, wallets, ledger, walletTopUps, topUpsNew]);

  /* Saved first, cleared after. The preview used to be wiped the moment the
     button was pressed, so an import the database refused looked exactly
     like one that went in. */
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  useEffect(() => setSaveError(''), [preview]);
  const handleConfirm = async () => {
    if (!preview || saving) return;
    const meta = buildMeta(defaultSource);
    if (!meta) return;
    setSaving(true); setSaveError('');
    try {
      await onImport(preview.fresh, preview.updates, topUpsNew.add, preview.settlements, preview.voided, preview.exchanges, meta);
      clear();
      setDefaultSource('Auto-detect');
    } catch (e) {
      console.error('Import error', e);
      setSaveError(e instanceof Error ? e.message : String(e));
    } finally { setSaving(false); }
  };

  /** Reconciliation verdict per row, keyed by ticket id. Display only —
   *  what actually gets saved is still decided by fresh/updates/duplicates. */
  const verdicts = useMemo(() => {
    const m = new Map<string, ClassifiedRow>();
    // Keyed on ticket number + direction of money, NOT on row id: an update
    // row is re-issued carrying the EXISTING record's id, so an id lookup
    // would silently miss exactly the rows whose verdict matters most.
    for (const c of preview?.classified ?? []) m.set(verdictKey(c.ticket.ticketNo, c.ticket.amount), c);
    return m;
  }, [preview]);
  const verdictFor = (ticketNo: string, amount: number) => verdicts.get(verdictKey(ticketNo, amount));

  /**
   * Which slice of the preview the table is showing.
   *
   * The counts along the top say how many rows are about to be created,
   * overwritten or skipped, and until now that was all they said: finding the
   * one row behind "1 REQ UPDATES" meant scrolling twenty-five rows looking
   * for a blue stripe. A count you cannot open is a count you either trust or
   * verify by hand, and a preview exists so you have to do neither.
   */
  type Slice = 'all' | 'new' | 'updates' | 'duplicates' | 'settlements' | 'topups';
  const [slice, setSlice] = useState<Slice>('all');
  // A slice that no longer exists would show an empty table with no way back.
  useEffect(() => setSlice('all'), [preview]);

  // Flatten preview into one renderable list, tagging dup/update for styling
  const rows = preview
    ? [
        ...(slice === 'all' || slice === 'topups' ? preview.topUps : []),
        ...(slice === 'all' || slice === 'new' ? preview.fresh : []),
        ...(slice === 'all' || slice === 'updates'
          ? preview.updates.map(t => ({ ...t, _isUpdate: true } as any)) : []),
        ...(slice === 'all' || slice === 'settlements'
          ? preview.settlements.map(t => ({ ...t, _isSettlement: true } as any)) : []),
        ...(slice === 'all' || slice === 'duplicates' ? preview.duplicates : []),
      ]
    : [];

  /* Which columns the updates will fill in, and how many of each. The
     count alone tells you something is about to be written and nothing
     about what, which is the part worth knowing before pressing Confirm. */
  const updateFields = useMemo(() => {
    const by = new Map<string, number>();
    for (const u of preview?.updates ?? [])
      for (const ch of (u.changes ?? [])) by.set(ch.field, (by.get(ch.field) ?? 0) + 1);
    return [...by].sort((a, b) => b[1] - a[1]);
  }, [preview]);

  const totalNet = rows
    .filter((t: any) => !t.isDuplicate && t.status !== 'FUND')
    .reduce((s, t) => s + t.amount, 0);

  return (
    // min-h-full below lg rather than h-full: the source picker, the paste
    // box, the buttons and a 280px preview together are taller than a phone,
    // and a column pinned to exactly the viewport's height has nowhere to put
    // the overflow but off the bottom. Growing past it lets main scroll.
    <div className="flex flex-col min-h-full lg:h-full bg-app p-4 sm:p-6 space-y-4">
      <PageHeader icon={<Upload />} title="Import data" className="shrink-0"
        subtitle="A supplier's report, statement or invoice - as a file or pasted - checked against the books before anything is recorded." />

      <div className="bg-white border border-slate-200 rounded-lg p-4 shadow-sm shrink-0 flex flex-wrap items-end gap-4">
        <div>
          <label className="text-mini font-bold uppercase text-slate-500 block mb-1.5">Source / Vendor</label>
          <select value={defaultSource} onChange={e => setDefaultSource(e.target.value)}
            className="bg-slate-50 border border-slate-200 text-xs font-bold uppercase text-slate-700 px-3 py-1.5 rounded focus:outline-none focus:ring-2 focus:ring-blue-500/20 min-w-[160px]">
            {sourceOptions.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <div className="ml-auto flex items-center space-x-2 text-mini text-slate-400 font-mono bg-slate-50 border border-slate-200 rounded px-3 py-2">
          <Info className="w-3 h-3 text-blue-400 shrink-0" />
          <span>Re-import with Req Nums to auto-match existing tickets by Ticket No.</span>
        </div>
      </div>

      <div {...dropProps}
        className={`bg-white border rounded-lg p-4 shadow-sm shrink-0 transition-colors ${
          dragging ? 'border-blue-400 ring-2 ring-blue-500/20 bg-blue-50/40' : 'border-slate-200'}`}>
        <div className="flex items-center justify-between mb-2">
          <label className="text-mini font-bold uppercase text-slate-500">Data Input</label>
          <div className="flex space-x-2">
            <input type="file" accept=".csv,.txt,.xls,.xlsx,.pdf" className="hidden" ref={fileInputRef} onChange={handleFileUpload} />
            <button onClick={() => fileInputRef.current?.click()}
              className="px-3 py-1 flex items-center space-x-2 bg-slate-100 border border-slate-200 rounded text-mini font-bold uppercase text-slate-600 hover:bg-slate-200">
              <Upload className="w-3 h-3" /><span>Upload File</span>
            </button>
          </div>
        </div>
        <textarea rows={6} value={inputText} onChange={e => setInputText(e.target.value)}
          className="w-full bg-slate-50 border border-slate-200 rounded p-3 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-blue-500/20 resize-none shadow-inner"
          placeholder={dragging ? 'Drop it here' : 'Paste CSV / Excel data here, drop a file here, or upload one...'} />
        <div className="flex justify-end space-x-2 mt-3">
          <button onClick={clear}
            className="px-3 py-1.5 border border-slate-200 rounded text-mini font-bold uppercase text-slate-500 hover:bg-slate-50">Clear</button>
          <button onClick={() => handlePreview()}
            className="px-4 py-1.5 bg-slate-800 text-white rounded text-mini font-bold uppercase tracking-wider hover:bg-slate-700 shadow-sm">
            Run Validation
          </button>
        </div>
      </div>

      {/* Unknown format (or a parser that matched but extracted nothing) →
          one-time AI analysis. Covers both "no parser detected" and "user
          picked a vendor whose format has since changed and it parsed 0 rows". */}
      {preview && (preview.confidence === 0 ||
        (preview.fresh.length + preview.updates.length + preview.duplicates.length + preview.topUps.length + preview.settlements.length) === 0) && (
        <div className="shrink-0 rounded-lg px-4 py-3 flex items-center justify-between border bg-violet-50 border-violet-200">
          <div className="flex items-center space-x-2">
            <Sparkles className="w-4 h-4 text-violet-600" />
            <span className="text-mini font-bold uppercase text-violet-800">
              Unknown report format — let AI map it once, then it's recognized forever
            </span>
          </div>
          <button onClick={handleAnalyzeWithAI} disabled={aiAnalyzing}
            className="px-4 py-1.5 bg-blue-700 text-white rounded text-mini font-bold uppercase tracking-wider hover:bg-blue-800 shadow-sm disabled:opacity-50 flex items-center space-x-1.5">
            <Sparkles className="w-3 h-3" /><span>{aiAnalyzing ? 'Analyzing…' : 'Analyze with AI'}</span>
          </button>
        </div>
      )}
      {aiMessage && (
        <div className={`shrink-0 rounded-lg px-4 py-2 border text-mini font-mono ${aiMessage.startsWith('✓') ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-red-50 border-red-200 text-red-700'}`}>
          {aiMessage}
        </div>
      )}

      {/* Parser confidence banner */}
      {preview && preview.parserName && (
        <div className={`shrink-0 rounded-lg px-4 py-2 flex items-center justify-between border ${
          preview.confidence >= 90 ? 'bg-emerald-50 border-emerald-200' :
          preview.confidence >= 60 ? 'bg-amber-50 border-amber-200' :
          'bg-red-50 border-red-200'
        }`}>
          <div className="flex items-center space-x-2">
            <Gauge className={`w-4 h-4 ${preview.confidence >= 90 ? 'text-emerald-600' : preview.confidence >= 60 ? 'text-amber-600' : 'text-red-600'}`} />
            <span className="text-mini font-bold uppercase">
              Detected: <span className="font-mono">{preview.parserName}</span> · {preview.confidence}% confidence
            </span>
          </div>
          <span className="text-mini font-mono text-slate-500">{preview.totalRows} rows in file</span>
        </div>
      )}

      {rows.length > 0 && projected.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-lg shadow-sm shrink-0 overflow-hidden">
          <div className="px-4 py-2.5 border-b border-slate-200 flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <Wallet className="w-4 h-4 text-slate-400 shrink-0" />
            <span className="text-sm font-semibold text-slate-800 whitespace-nowrap">Balance after this import</span>
            <span className="text-mini text-slate-500 basis-full sm:basis-auto">what the wallet will read once you press Confirm - nothing is saved yet</span>
          </div>
          <div className="divide-y divide-slate-100">
            {projected.map(p => {
              const cur = sourceToCurrency(p.vendorName);
              const ref = walletReference(p.vendorName, wallets.find(w => w.id === p.vendorId)?.initialBalance ?? 0);
              const tone = p.after < 0 ? 'danger' : ref > 0 && p.after < ref * 0.2 ? 'warning' : 'success';
              const money = (n: number) => `${n < 0 ? '-' : ''}${cur} ${fmt(Math.abs(n))}`;
              return (
                <div key={p.vendorId} className="px-4 py-2.5 flex flex-wrap items-center gap-x-6 gap-y-1.5">
                  <span className="w-32 shrink-0 text-xs font-semibold uppercase tracking-wide text-slate-700">{p.vendorName}</span>
                  <span className="text-mini text-slate-500">now <span className="font-mono text-xs text-slate-700">{money(p.before)}</span></span>
                  <span className={`font-mono text-xs font-semibold ${p.change < 0 ? 'text-red-600' : p.change > 0 ? 'text-emerald-700' : 'text-slate-500'}`}>
                    {p.change > 0 ? '+' : p.change < 0 ? '−' : '±'}{fmt(Math.abs(p.change))}
                  </span>
                  <span className="text-mini text-slate-500">after <span className="font-mono text-sm font-bold text-slate-900">{money(p.after)}</span></span>
                  <StatusBadge tone={tone}>{tone === 'danger' ? 'Overdraft' : tone === 'warning' ? 'Low' : 'OK'}</StatusBadge>
                  <span className="text-mini text-slate-400 ml-auto">{p.rows} row{p.rows === 1 ? '' : 's'} of this file</span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {rows.length > 0 && (
        <div className="flex-1 bg-white border border-slate-200 rounded-lg overflow-hidden shadow-sm flex flex-col min-h-[280px]">
          <div className="flex justify-between items-center p-3 border-b border-slate-100 bg-slate-50 shrink-0 flex-wrap gap-2">
            <div className="flex items-center space-x-2 flex-wrap gap-y-1">
              <CheckCircle2 className="w-4 h-4 text-emerald-500" />
              <span className="text-mini font-bold uppercase text-slate-600">
                {rows.filter((t: any) => !t.isDuplicate && t.status !== 'FUND').length} tickets
              </span>
              {preview!.topUps.length > 0 && <span className="bg-emerald-100 text-emerald-700 text-micro font-bold px-1.5 py-0.5 rounded">{preview!.topUps.length} TOP-UPS</span>}
              {preview!.updates.length > 0 && (
                <button
                  onClick={() => setSlice(slice === 'updates' ? 'all' : 'updates')}
                  /* It used to say REQ UPDATES, and an update is not a req
                     update. An RTS sales report carries no request column at
                     all, and its 266 updates fill in Route and Passenger —
                     not one request number among them. The badge now names
                     what the batch will actually change. */
                  title={'These rows already exist here. The import fills in what is EMPTY'
                    + ' on them and overwrites nothing:\n'
                    + updateFields.map(([f, n]) => `  ${n} × ${f}`).join('\n')
                    + '\n\nClick to show only these rows.'}
                  className={`text-micro font-bold px-1.5 py-0.5 rounded transition
                    ${slice === 'updates'
                      ? 'bg-blue-600 text-white ring-2 ring-blue-300'
                      : 'bg-blue-100 text-blue-700 hover:bg-blue-200'}`}>
                  {preview!.updates.length} FILL IN
                  {updateFields.length ? ` ${updateFields.map(([f]) => f).join(' + ')}` : ''}
                </button>
              )}
              {preview!.voided.length > 0 && <span title="Voided / cancelled documents (VOID, CANN, CANX, RFNX). They settle at zero, so they are kept out of the ledger — but recorded on the Voids screen, because IATA caps what share of a year's issuance may be voided." className="bg-slate-200 text-slate-600 text-micro font-bold px-1.5 py-0.5 rounded">{preview!.voided.length} VOID → VOIDS</span>}
              {preview!.settlements.length > 0 && <span title="Invoice lines for tickets already uploaded from the portal — these update that ticket instead of adding a second row" className="bg-violet-100 text-violet-700 text-micro font-bold px-1.5 py-0.5 rounded">{preview!.settlements.length} SETTLED FROM INVOICE</span>}
              {preview!.duplicates.length > 0 && <span className="bg-amber-100 text-amber-700 text-micro font-bold px-1.5 py-0.5 rounded">{preview!.duplicates.length} DUPS SKIPPED</span>}
              <span className="text-mini font-mono text-slate-500">Net: {fmt(totalNet)}</span>
            </div>
            <button onClick={handleConfirm} disabled={saving}
              className="px-4 py-1.5 bg-blue-600 text-white rounded text-mini font-bold uppercase tracking-wider hover:bg-blue-700 shadow-sm flex items-center space-x-1.5 disabled:opacity-60">
              <CheckCircle2 className="w-3 h-3" /><span>{saving ? 'Saving…' : 'Confirm & Import'}</span>
            </button>
          </div>
          {saveError && (
            <div className="shrink-0 px-4 py-2 bg-red-50 border-b border-red-200 text-xs text-red-800 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-red-600" />
              <span><b>The import did not finish.</b> {saveError}. The file is still here: press Confirm &amp; Import again,
                or open the file again to see what is left - what was saved is not added twice.</span>
            </div>
          )}
          {topUpsNew.already.length > 0 && (
            <div className="shrink-0 px-4 py-2 bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
              {topUpsNew.already.length} top-up(s) in this file are already in the wallet - same day, same amount - and will not be
              added again: {topUpsNew.already.slice(0, 5).map(t => `${t.date} ${fmt(t.amount)}`).join(', ')}{topUpsNew.already.length > 5 ? '…' : ''}.
              If one is a second payment, add it from Vendor Credit.
            </div>
          )}
          <div className="overflow-auto flex-1">
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 z-10 bg-slate-50 shadow-sm">
                <tr>
                  {['Serial','A/L','Ticket No.','Source','Type','Date','Route','Fare','Commission','Balance Payable','Curr','PNR','Passenger','Req Num','Status'].map(col => (
                    <th key={col} className="px-3 py-2 text-micro font-bold text-slate-500 uppercase tracking-wider whitespace-nowrap border-b border-slate-200">{col}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="text-xs font-mono">
                {rows.map((t: any) => {
                  const isDup = t.isDuplicate, isUpd = t._isUpdate, isFund = t.status === 'FUND';
                  return (
                    <tr key={t.id} className={`border-b border-slate-100 ${isDup ? 'bg-amber-50 opacity-60' : isUpd ? 'bg-blue-50' : isFund ? 'bg-emerald-50' : 'hover:bg-slate-50'}`}>
                      <td className="px-3 py-2 text-slate-500 whitespace-nowrap">{t.serial ?? <span className="text-slate-400">—</span>}</td>
                      <td className="px-3 py-2 text-center">{t.airlineCode ? <span className="font-mono font-black text-xs text-slate-700 bg-slate-100 px-1.5 py-0.5 rounded">{t.airlineCode}</span> : <span className="text-slate-400 text-micro">—</span>}</td>
                      <td className="px-3 py-2 font-bold select-all whitespace-nowrap">
                        {t.ticketNo}
                        {isDup && <span className="ml-1 bg-amber-400 text-black px-1 rounded text-micro font-bold">DUP</span>}
                        {isUpd && (
                          <span
                            title={(t.changes ?? []).length
                              ? 'This import will change:\n'
                                + (t.changes as FieldChange[])
                                    .map(ch => `  ${ch.field}: ${ch.from || '(empty)'} -> ${ch.to}`)
                                    .join('\n')
                              : 'This row matched an existing record and will update it.'}
                            className="ml-1 bg-blue-500 text-white px-1 rounded text-micro font-bold cursor-help">
                            UPD{(t.changes ?? []).length > 1 ? ` ${(t.changes as FieldChange[]).length}` : ''}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2"><span className="px-1.5 py-0.5 rounded text-micro font-sans font-bold uppercase bg-slate-100 text-slate-700">{t.source || '—'}</span></td>
                      <td className="px-3 py-2 whitespace-nowrap">{t.status ? <span className={`px-1.5 py-0.5 rounded text-micro font-bold ${STATUS_COLORS[t.status] ?? 'bg-slate-100 text-slate-500'}`}>{t.status}</span> : <span className="text-slate-400">—</span>}
                        <PaidBy fop={t.fop} className="ml-1" /></td>
                      <td className="px-3 py-2 text-slate-500 whitespace-nowrap">{t.date}</td>
                      <td className="px-3 py-2 text-slate-400 text-mini max-w-[80px] truncate">{t.route || '—'}</td>
                      {/* Fare | Commission | Balance Payable, always all three.
                          `> 0` would hide a refund's negative commission and
                          make the payable look wrong for no visible reason. */}
                      <td className="px-3 py-2 text-slate-500">{t.totalDoc ? fmt(t.totalDoc) : '—'}</td>
                      <td className={`px-3 py-2 ${t.commission < 0 ? 'text-red-500' : 'text-slate-400'}`}>{t.commission ? fmt(t.commission) : '—'}</td>
                      <td className={`px-3 py-2 font-bold ${t.amount < 0 ? 'text-red-600' : ''}`}>{t.amount < 0 ? '-' : ''}{fmt(Math.abs(t.amount))}</td>
                      <td className="px-3 py-2 text-slate-400 text-micro">{t.currency || sourceToCurrency(t.source || '')}</td>
                      <td className="px-3 py-2 text-slate-600">{t.pnr || '—'}</td>
                      <td className="px-3 py-2 text-slate-500 max-w-[120px] truncate">{t.passengerName || '—'}</td>
                      {/* On an update row the new value alone is the least
                          useful thing to print: what matters is what it
                          replaces. A gap being filled and a value being
                          overwritten look identical otherwise, and only one
                          of them is worth stopping for. */}
                      <td className={`px-3 py-2 font-bold ${t.reqNum ? 'text-blue-600' : 'text-red-400 italic'}`}>
                        {(() => {
                          const was = (t.changes ?? []).find((ch: FieldChange) => ch.field === 'Req num');
                          // Where the request came from: the file, or the team's Airtable.
                          const fromAirtable = (preview.reqFromAirtable ?? []).includes(t.ticketNo);
                          if (!was) return t.reqNum
                            ? <span className="whitespace-nowrap">{t.reqNum}{fromAirtable && (
                                <span title="Not in the file - taken from the team's Airtable by this ticket number"
                                  className="ml-1.5 text-micro font-bold uppercase bg-purple-100 text-purple-700 px-1.5 py-0.5 rounded align-middle">Airtable</span>)}</span>
                            : 'MISSING';
                          return (
                            <span className="whitespace-nowrap">
                              {was.from
                                ? <span className="text-slate-400 line-through font-normal">{was.from}</span>
                                : <span className="text-slate-400 font-normal italic">none</span>}
                              <span className="text-slate-400 mx-1">→</span>
                              <span className="text-blue-600">{was.to}</span>
                            </span>
                          );
                        })()}
                      </td>
                      <td className="px-3 py-2">
                        {(() => {
                          const v = verdictFor(t.ticketNo, t.amount);
                          if (!v) return <span className="text-slate-400 text-micro">—</span>;
                          return (
                            <span
                              title={v.cls === 'COMMISSION_MISSING'
                                ? `Invoice charges ${fmt(Math.abs(v.delta.commission))} commission the system does not have — payable differs by ${fmt(Math.abs(v.delta.payable))}`
                                : undefined}
                              className={`px-1.5 py-0.5 rounded text-micro font-sans font-bold whitespace-nowrap ${RECON_COLORS[v.cls]}`}
                            >
                              {RECON_LABEL[v.cls]}
                            </span>
                          );
                        })()}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {preview && (preview.errors.length > 0 || preview.warnings.length > 0) && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 shadow-sm shrink-0">
          <div className="flex items-center space-x-2 mb-2">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
            <h4 className="text-mini font-bold uppercase text-amber-700">Warnings ({preview.errors.length + preview.warnings.length})</h4>
          </div>
          <ul className="space-y-0.5 max-h-32 overflow-y-auto">
            {[...preview.errors.map(e => e.error), ...preview.warnings].map((msg, i) => (
              <li key={i} className="text-mini font-mono text-amber-700 flex items-start space-x-1.5">
                <span className="text-amber-400 shrink-0">▸</span><span>{msg}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};
