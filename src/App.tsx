import React, { useState, useCallback, useEffect } from 'react';
import { configuredWalletOrder } from './core/config/appSettings';
import { ViewState, Ticket, VendorBalance, BalanceTopUp, VendorStatement, AppAlert, PendingTicket } from './types';
import { logout } from './utils/supabase';
import { v4 as uuidv4 } from 'uuid';
import { AuthGuard } from './components/AuthGuard';
import { AlertBanner } from './components/AlertBanner';
import { Shell } from './components/Shell';
import { GlobalSearch } from './components/GlobalSearch';
import { Dashboard } from './components/Dashboard';

/**
 * Every screen except the two you land on is fetched when it is opened.
 *
 * All of them used to ship in one bundle - 1.2 MB before the dashboard could
 * paint - and most of that is weight nobody asked for: the spreadsheet writer
 * behind an export button, the charts on Reports, the whole of Settings. A
 * screen nobody opens today should cost nothing today.
 *
 * Dashboard and the ledger stay eager. They are what opens first and what
 * opens next, and splitting those would trade a smaller download for a
 * spinner on the two screens most used.
 */
// The ledger is the biggest screen in the app and the dashboard opens first:
// its code waits until a ticket list is asked for.
const TicketTable     = React.lazy(() => import('./components/TicketTable').then(m => ({ default: m.TicketTable })));
const Requests        = React.lazy(() => import('./components/Requests').then(m => ({ default: m.Requests })));
const ImportData      = React.lazy(() => import('./components/ImportData').then(m => ({ default: m.ImportData })));
const AirtablePage = React.lazy(() => import('./components/AirtablePage').then(m => ({ default: m.AirtablePage })));
const TeamSheetCheck  = React.lazy(() => import('./components/TeamSheetCheck').then(m => ({ default: m.TeamSheetCheck })));
const OperationsSheet = React.lazy(() => import('./components/OperationsSheet').then(m => ({ default: m.OperationsSheet })));
const OperationsApp   = React.lazy(() => import('./components/OperationsSheet').then(m => ({ default: m.OperationsApp })));
const Companies       = React.lazy(() => import('./components/Companies').then(m => ({ default: m.Companies })));
const PendingReview   = React.lazy(() => import('./components/PendingReview').then(m => ({ default: m.PendingReview })));
const VendorBalances  = React.lazy(() => import('./components/VendorBalances').then(m => ({ default: m.VendorBalances })));
const VendorStatements = React.lazy(() => import('./components/VendorStatements').then(m => ({ default: m.VendorStatements })));
const IataStatement = React.lazy(() => import('./components/IataStatement').then(m => ({ default: m.IataStatement })));
const Reports         = React.lazy(() => import('./components/Reports').then(m => ({ default: m.Reports })));
const TaxInvoices     = React.lazy(() => import('./components/TaxInvoices').then(m => ({ default: m.TaxInvoices })));
const AviationProfit  = React.lazy(() => import('./components/AviationProfit').then(m => ({ default: m.AviationProfit })));
const Voids           = React.lazy(() => import('./components/Voids').then(m => ({ default: m.Voids })));
const Adms            = React.lazy(() => import('./components/Adms').then(m => ({ default: m.Adms })));
const ImportHistory   = React.lazy(() => import('./components/ImportHistory').then(m => ({ default: m.ImportHistory })));
const ActivityLog     = React.lazy(() => import('./components/ActivityLog').then(m => ({ default: m.ActivityLog })));
const Settings        = React.lazy(() => import('./components/Settings').then(m => ({ default: m.Settings })));
const RequestProfile  = React.lazy(() => import('./components/RequestProfile').then(m => ({ default: m.RequestProfile })));
const ManualEntry     = React.lazy(() => import('./components/ManualEntry').then(m => ({ default: m.ManualEntry })));

/** Shown while a screen's code is on its way. Deliberately plain: a skeleton
 *  that mimics a table invites the reader to believe figures are loading when
 *  what is loading is the page itself. */
/** While a screen's code arrives. A skeleton of the page it is about to be -
 *  a heading and a few rows - so the screen does not jump from a word in the
 *  middle to a table at the top. */
const Loading: React.FC = () => (
  <div className="p-4 sm:p-6 space-y-4" role="status" aria-label="Loading">
    <div className="h-3 w-40 rounded bg-slate-200 motion-safe:animate-pulse" />
    <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
      {[0, 1, 2, 3, 4].map(i => (
        <div key={i} className="h-3 rounded bg-slate-100 motion-safe:animate-pulse"
             style={{ width: `${92 - i * 9}%` }} />
      ))}
    </div>
  </div>
);
import { AuditService, AuditRecord, canRead, type Role } from './services/AuditService';
import { classifyOffice, OFFICE_LABEL } from './core/helpers/reqOffice';
import { undoableAction, UNDO_OF } from './core/helpers/undoableAction';
import { summariseVendor } from './core/helpers/statementMath';
import type { Reprice } from './core/helpers/statementAgainstBooks';
import { AirtableService, type AirtableNotice, type SyncState } from './services/AirtableService';
import { AppSettingsService } from './services/AppSettingsService';
import { companyIndex, companyOf, type CompanyRow, type CompanyAssignment } from './core/helpers/companies';
import { CompanyService } from './services/CompanyService';
import { AirtableBell, NEEDS_APPROVAL } from './components/AirtableBell';
import { useTickets } from './hooks/useTickets';
import { useView } from './hooks/useView';
import { useWallet } from './hooks/useWallet';
import { useStatements } from './hooks/useStatements';
import { usePending } from './hooks/usePending';
import { useTaxInvoices } from './hooks/useTaxInvoices';
import { cacheGet, cachePut } from './utils/ledgerCache';
import type { InvoiceNoFill } from './core/helpers/statementInvoiceNos';
import { confirmationsFromSaved } from './core/helpers/statementInvoiceNos';
import { useVoids } from './hooks/useVoids';
import { admKind } from './core/helpers/admRegister';
import { VoidTicketService } from './services/VoidTicketService';
import { ExchangeService } from './services/ExchangeService';
import type { ExchangeEdge } from './core/parsers/types';
import { voidsFromImport } from './core/helpers/voidFromImport';
import { changedAfterClose, AuditEvent } from './core/helpers/changedAfterClose';
import { coverageReport } from './core/helpers/taxInvoiceCoverage';
import { pendingFromFindings, ticketFromPending, whyNotConfirmable } from './core/helpers/pendingFromFindings';
import { planSheetAdd, waitingReasons, neverByHand } from './core/helpers/addFromSheet';
import type { Finding } from './core/helpers/teamSheetCompare';
import { TicketService } from './services/TicketService';
import { TeamSheetMemoryService } from './services/TeamSheetMemoryService';
import { countMessage, heldByCount, heldByPrice, holdMessage, requestsFinished, requestsToCheck } from './core/helpers/closingHold';
import { sheetForClosing } from './services/closingSheet';
import type { InvoiceConfirmed } from './core/ImportEngine';
import { EMIRATES_IATA, limitUse, limitWeek, localDate, type SheetRow } from './core/helpers/airlineLimit';
import { LimitBanner } from './components/LimitBanner';
import { LimitChip } from './components/LimitChip';
import { RequestAlertBanner, type RequestAlert } from './components/RequestAlertBanner';
import { ImportService, ImportRecord } from './services/ImportService';
import {
  LayoutDashboard, List, AlertTriangle, Upload, Wallet, BarChart2, History,
  ShieldCheck, Circle, Settings as SettingsIcon, FileText, FolderOpen, FileSearch, FileSpreadsheet, ClipboardCheck, Receipt, Ban, FileWarning, Table2, Building2, ScrollText } from 'lucide-react';
import type { User } from '@supabase/supabase-js';

const LOW_PCT = 0.2;

function MainApp({ user, role }: { user: User; role: Role }) {
  const [alerts, setAlerts]     = useState<AppAlert[]>([]);
  const [importHistory, setImportHistory] = useState<ImportRecord[]>([]);
  // The gate has already asked for the role, so an admin's screen is there from
  // the first moment - a refresh on Settings must not read "Admin access required".
  const [isAdmin, setIsAdmin]   = useState(role === 'admin');
  const [view, setView]         = useView(isAdmin);
  const [showManualEntry, setShowManualEntry] = useState(false);

  React.useEffect(() => { AuditService.myRole().then(r => setIsAdmin(r === 'admin')).catch(() => setIsAdmin(false)); }, [user.id]);
  /* Offices whose tickets this account may close or reopen without being an
     admin - accounting6, Dubai (16 Nov 2026). The database checks it too. */
  const [closeOffices, setCloseOffices] = useState<string[]>([]);
  React.useEffect(() => { AuditService.myCloseOffices().then(setCloseOffices).catch(() => setCloseOffices([])); }, [user.id]);

  const { tickets, missingReq, deleteTicket, updateReqNum, updateTicket, bulkUpdateReqNum, updateClosed, bulkUpdateClosed, setClosedByOffice, revertClosed, addManualTicket, applyImport } = useTickets(user.id);
  const { vendors: vendorBalancesLive, topUps, saveVendor, deleteVendor, addTopUp, updateTopUpDate, lowVendors } = useWallet(user.id, tickets);
  const { statements, saveStatement, deleteStatement } = useStatements(user.id);
  const {
    pending, raisePending, patchPending, patchManyPending, confirmPending,
    rejectPending, reopenPending, deletePending,
  } = usePending(user.id);
  const {
    invoices: taxInvoices, upload: uploadTaxInvoices, remove: removeTaxInvoice,
  } = useTaxInvoices(user.id);
  const { voids, refresh: refreshVoids } = useVoids(user.id);
  const voidNos = React.useMemo(() => voids.map(v => v.ticketNo), [voids]);
  const [exchanges, setExchanges] = useState<{ ticketNo: string; replacedTicket: string; fee?: number | null }[]>([]);
  React.useEffect(() => {
    new ExchangeService().list().then(setExchanges).catch(e => console.error('exchanges', e));
  }, []);

  /* Money changed after a ticket was closed. Read from the audit log, which
     only an admin can see — so for anyone else this stays empty and the
     badge never appears. Refetched when the ledger changes, because an edit
     is exactly what moves it. */
  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>([]);
  const auditLastRef = React.useRef('');
  React.useEffect(() => {
    if (!isAdmin) return;
    let live = true;
    /* The ledger changes in bursts — a bulk close moves forty rows and fires
       forty updates. Waiting for it to settle turns forty fetches into one. */
    // The whole history once; after that only what was logged since the
    // newest event already held. Ordered by time, so appending keeps order.
    const t = setTimeout(() => {
      const last = auditLastRef.current;
      AuditService.closeAndMoneyEvents(last || undefined)
        .then(e => {
          if (!live) return;
          if (e.length) auditLastRef.current = e.reduce((m, x) => (x.performedAt > m ? x.performedAt : m), last);
          setAuditEvents(prev => (last ? (e.length ? [...prev, ...e] : prev) : e));
        })
        .catch(err => console.error('audit events', err));
    }, 800);
    return () => { live = false; clearTimeout(t); };
  }, [isAdmin, tickets]);
  const afterClose = React.useMemo(
    () => changedAfterClose(auditEvents, tickets), [auditEvents, tickets]);

  const ticketSvc = new TicketService(user.id);
  const importSvc = new ImportService(user.id);

  React.useEffect(() => importSvc.subscribeHistory(setImportHistory), [user.id]);

  /* Low balance is no longer raised as a banner across the top of every
   * screen. It was the same fact the Vendor Credit page already states more
   * usefully — an amber figure, a LOW badge and a bar showing how far down it
   * is — and a warning that follows you onto pages you cannot act from is one
   * you learn to dismiss without reading. The sidebar still carries the count
   * as a standing reminder, and lowVendors below still feeds it. */

  /* ── Import handler — now logs to ImportHistory + ErrorLog + AuditLog ── */
  const handleImport = async (
    newTickets: Ticket[],
    updateTickets: Ticket[],
    topUpTickets: Ticket[],
    settlementTickets: Ticket[],
    voidedTickets: Ticket[],
    exchanges: ExchangeEdge[],
    meta?: { parserName: string; confidence: number; totalRows: number; warnings: number; errors: { row: number; raw: string; error: string }[]; vendor: string; reportName: string; confirmations?: { id: string; ticketNo: string; by: string }[];
      corrections?: { id: string; ticketNo: string; by: string; amount: number; totalDoc: number; commission: number; was: { amount: number } }[];
      voidedSales?: Ticket[]; invoiceConfirmed?: InvoiceConfirmed[] }
  ) => {
    const startTime = Date.now();
    /* The tickets are the import: if they cannot be saved it fails, out loud,
       and the preview stays where it is (ImportData catches it). Everything
       after them is said by name if it did not go through - each used to end
       in the browser's console, where nobody looks, under a green tick. */
    const missed: string[] = [];
    const missing = (what: string, e: unknown) => { console.error(what, e); missed.push(what); };
    // Calculate balanceAfter per ticket
    const vendorRunning: Record<string, number> = {};
    vendorBalancesLive.forEach(v => { vendorRunning[v.vendorName.toLowerCase()] = v.currentBalance; });
    const ticketsWithBalance = newTickets.map(t => {
      const vKey = (t.source || '').toLowerCase();
      const matched = Object.keys(vendorRunning).find(vn => vKey.includes(vn) || vn.includes(vKey));
      if (matched) {
        vendorRunning[matched] -= t.amount;
        return { ...t, balanceAfter: vendorRunning[matched] };
      }
      return t;
    });

    const { saved, updated, topups, settled } = await ticketSvc.saveImport(
      ticketsWithBalance, updateTickets, topUpTickets, vendorBalancesLive, settlementTickets
    );

    // On screen the moment they are saved, whatever happens to the rest.
    applyImport(ticketsWithBalance, updateTickets, settlementTickets);

    if (meta?.invoiceConfirmed?.length) {
      try {
        await ticketSvc.confirmByInvoice(meta.invoiceConfirmed);
        applyImport([], [], [], meta.invoiceConfirmed);
      } catch (e) { missing(`${meta.invoiceConfirmed.length} ticket(s) not marked as settled by the invoice`, e); }
    }

    /* Cancelled documents are still discarded from the ledger — they move
       no money and belong in no balance — but they are no longer thrown
       away. IATA caps how much of a year's issuance may be voided, and
       that ratio cannot be counted from documents nobody kept. */
    /* Reissues, money or none. The zero-value ones never became ledger
       rows, and their link is the only thing tying a later refund of them
       back to the original that holds the money. */
    /* Rows recorded from their sheet or by hand that this supplier report
       carries at the same amount: confirmed, and said by what. */
    if (meta?.confirmations?.length) {
      try {
        await ticketSvc.confirm(meta.confirmations);
        for (const c of meta.confirmations)
          importSvc.audit('CONFIRMED', c.ticketNo, `Confirmed by ${c.by}: the supplier's report carries it at the amount we recorded.`);
      } catch (e) { missing(`${meta.confirmations.length} confirmation(s) not recorded`, e); }
    }

    /* Rows from their sheet or by hand this supplier's report carries at a
       different amount: the report's figure goes in, and says so. */
    if (meta?.corrections?.length) {
      try {
        await ticketSvc.correctFromSupplier(meta.corrections);
        for (const c of meta.corrections)
          importSvc.audit('EDIT_TICKET', c.ticketNo,
            `amount: ${c.was.amount} -> ${c.amount} (corrected to ${c.by}; it had been recorded from the team sheet or by hand)`);
      } catch (e) { missing(`${meta.corrections.length} amount correction(s) not recorded`, e); }
    }

    let exchangesKept = 0;
    if (exchanges?.length) {
      try {
        exchangesKept = await new ExchangeService()
          .record(exchanges, 'IATA BSP', meta?.reportName ?? '');
      } catch (e) { missing('the reissue links not recorded', e); }
    }

    let voidsKept = 0, voidsRecorded = false;
    if (voidedTickets?.length) {
      try {
        voidsKept = await new VoidTicketService(user.id)
          .record(voidsFromImport(voidedTickets, meta?.reportName ?? ''));
        voidsRecorded = true;
        await refreshVoids();
      } catch (e) {
        // Never fail an import over the register: the tickets are saved
        // and the voids can be re-read from the same file.
        missing(`${voidedTickets.length} cancelled document(s) not recorded`, e);
      }
    }

    /* A sale already in our books that this report voids leaves them -
       5513427890 and 5513427891 stayed as 33,340 AED of sales after BSP's
       next report voided both. Only once the void is in the register. */
    if (voidsRecorded && meta?.voidedSales?.length) {
      for (const t of meta.voidedSales) {
        try {
          await ticketSvc.delete(t.id);
          importSvc.audit('DELETE', t.ticketNo,
            `${t.source} ${t.ticketNo} (${t.amount} ${t.currency}${t.reqNum ? `, ${t.reqNum}` : ''}): VOID in ${meta.reportName || t.source}'s report - the sale left the ledger.`);
        } catch (e) { missing(`${t.ticketNo}, voided by this report, is still in the books`, e); }
      }
    }

    const duration = Date.now() - startTime;

    // Save Import History record
    if (meta) try {
      const importId = await importSvc.saveImportRecord({
        vendor:     meta.vendor,
        reportName: meta.reportName,
        parserName: meta.parserName,
        confidence: meta.confidence,
        totalRows:  meta.totalRows,
        imported:   saved,
        updated,
        topups,
        failed:     meta.errors.length,
        warnings:   meta.warnings,
        duration,
      });

      // Save Error Log
      if (meta.errors.length > 0) {
        await importSvc.saveErrors(importId, meta.vendor, meta.errors);
      }

      // Audit log
      await importSvc.audit('IMPORT', meta.vendor,
        `${saved} tickets, ${updated} updates, ${settled} settled from invoice, ${topups} top-ups`
        + (voidsKept ? `, ${voidsKept} cancelled documents recorded` : '')
        + (meta.invoiceConfirmed?.length ? `, ${meta.invoiceConfirmed.length} confirmed by the invoice` : '')
        + (exchangesKept ? `, ${exchangesKept} reissue links recorded` : '')
        + (missed.length ? `. NOT DONE: ${missed.join('; ')}` : ''));
    } catch (e) { missing('the import is not in the import history', e); }

    const parts = [
      saved   > 0 ? `${saved} tickets`   : '',
      updated > 0 ? `${updated} req updates` : '',
      settled > 0 ? `${settled} settled from invoice` : '',
      topups  > 0 ? `${topups} top-ups`  : '',
      meta?.invoiceConfirmed?.length ? `${meta.invoiceConfirmed.length} confirmed by the invoice` : '',
      voidsKept > 0 ? `${voidsKept} voids` : '',
    ].filter(Boolean);
    const at = new Date().toISOString();
    setAlerts(prev => [...prev,
      { id: `import_${Date.now()}`, type: 'duplicate' as const, message: `✓ Imported: ${parts.join(' · ') || 'nothing new in this file'}`, dismissed: false, createdAt: at },
      ...(missed.length ? [{ id: `import_missed_${Date.now()}`, type: 'duplicate' as const, dismissed: false, createdAt: at,
        message: `⚠ Saved, but not everything: ${missed.join('; ')}. Upload the same file again to finish - what is saved is not added twice.` }] : []),
    ]);
    setView('tickets');
    /* A supplier report carries no request; their Airtable does. Sync now
       rather than in up to two minutes, so the tickets just imported take
       their requests while the person is still looking at them. */
    airtable.syncNow().then(loadAirtable).catch(e => console.error('airtable sync after import', e));
  };

  const handleSaveVendor   = (v: VendorBalance) => { saveVendor(v); importSvc.audit('ADD_VENDOR', v.vendorName, `Initial balance: ${v.initialBalance}`); };
  /* Set a wallet to the balance it should read today: the opening balance
     moves by the difference, every ticket and top-up stays where it is. */
  const handleSetBalance = async (v: VendorBalance, target: number, note: string) => {
    const diff = Math.round((target - v.currentBalance) * 100) / 100;
    const initial = Math.round((v.initialBalance + diff) * 100) / 100;
    await saveVendor({ ...v, initialBalance: initial, currentBalance: target });
    importSvc.audit('EDIT_VENDOR', v.vendorName,
      `Balance set: ${v.currentBalance.toFixed(2)} -> ${target.toFixed(2)} (initial ${v.initialBalance.toFixed(2)} -> ${initial.toFixed(2)})${note ? ` - ${note}` : ''}`);
  };
  const handleDeleteVendor = (id: string) => { if (confirm('Delete vendor?')) { deleteVendor(id); importSvc.audit('DELETE_VENDOR', id, 'Vendor deleted'); } };
  const handleTopUpDate    = async (tu: BalanceTopUp, date: string) => {
    await updateTopUpDate(tu.id, date);
    importSvc.audit('EDIT_TOPUP', tu.vendorName, `+${tu.amount}${tu.note ? ` (${tu.note})` : ''}: date ${tu.date || '-'} -> ${date}`)
      .catch(e => console.error('top-up date not in the log', e));
  };
  const handleWalletOrder  = async (ids: string[]) => {
    await new AppSettingsService().saveWalletOrder(ids, ids.map(id => vendorBalancesLive.find(v => v.id === id)?.vendorName ?? id));
    setSettingsRev(r => r + 1);
  };
  const handleTopUp        = (tu: BalanceTopUp) => { addTopUp(tu); importSvc.audit('TOPUP', tu.vendorName, `+${tu.amount} on ${tu.date}`); };
  /* ── the team's Airtable, live ─────────────────────────────────────────
     The server syncs it every two minutes; this reads the notices it left
     and the sync's health, and carries out what a person accepts. */
  const airtable = React.useMemo(() => new AirtableService(), []);
  const [atNotices, setAtNotices] = useState<AirtableNotice[]>([]);
  const [atSync, setAtSync] = useState<SyncState | null>(null);
  /* Whose ticket each one is - the company on the team's Airtable. Read once;
     it changes when their sheet does, not while somebody is looking. */
  const [companyRows, setCompanyRows] = useState<CompanyRow[]>([]);
  const [companiesLoading, setCompaniesLoading] = useState(true);
  /* Kept on the device for six hours: 300 KB read on every open, for a
     list that moves when their sheet does. */
  useEffect(() => {
    const KEY = 'companyRows:v1';
    (async () => {
      const held = await cacheGet<{ at: number; rows: CompanyRow[] }>(KEY);
      if (held && Date.now() - held.at < 6 * 60 * 60_000) { setCompanyRows(held.rows); return; }
      const rows = await airtable.companyRows();
      setCompanyRows(rows);
      void cachePut(KEY, { at: Date.now(), rows });
    })().catch(e => console.error('companies', e)).finally(() => setCompaniesLoading(false));
  }, [airtable]);
  const companySvc = React.useMemo(() => new CompanyService(), []);
  const [companyAssignments, setCompanyAssignments] = useState<CompanyAssignment[]>([]);
  const loadAssignments = React.useCallback(() =>
    companySvc.assignments().then(setCompanyAssignments).catch(e => console.error('company assignments', e)), [companySvc]);
  useEffect(() => { loadAssignments(); }, [loadAssignments]);
  const assignCompany = async (req: string, company: string) => {
    await companySvc.assign(req, company, user.email ?? '');
    importSvc.audit('UPDATE_REQ', req, `Request placed under company: ${company}`);
    await loadAssignments();
  };
  const unassignCompany = async (req: string) => {
    await companySvc.unassign(req);
    importSvc.audit('UPDATE_REQ', req, 'Request taken back from its company');
    await loadAssignments();
  };
  const companyIdx = React.useMemo(() => companyIndex(companyRows, companyAssignments), [companyRows, companyAssignments]);
  const companyFn = React.useCallback((t: Ticket) => companyOf(t, companyIdx), [companyIdx]);
  /* Emirates' weekly IATA limit. Their sheet's rows for the week ride along
     with the bell - a few dozen rows, read only from the week's first day. */
  const [ekWeek, setEkWeek] = useState<{ today: string; rows: SheetRow[] }>({ today: localDate(new Date().toISOString()), rows: [] });
  const [reqAlerts, setReqAlerts] = useState<RequestAlert[]>([]);
  /* The Settings screen's settings - vendors' currencies, the Emirates
     limit - read once on opening and again whenever an admin saves them;
     the count makes everything that reads them draw again. */
  const [settingsRev, setSettingsRev] = useState(0);
  useEffect(() => {
    new AppSettingsService().load().then(() => setSettingsRev(r => r + 1)).catch(e => console.error('app settings', e));
  }, []);
  const loadAirtable = React.useCallback(async () => {
    try {
      const today = localDate(new Date().toISOString());
      const { from } = limitWeek(today, EMIRATES_IATA.weekFrom);
      const [n, s, ek] = await Promise.all([airtable.notices(), airtable.state(),
        airtable.iataRowsSince(EMIRATES_IATA.airline, `${from}T00:00:00+03:00`)]);
      setAtNotices(n); setAtSync(s); setEkWeek({ today, rows: ek });
      airtable.requestAlerts().then(a => setReqAlerts(a as RequestAlert[])).catch(e => console.error('request alerts', e));
    } catch (e) { console.error('airtable notices', e); }
  }, [airtable, settingsRev]); // eslint-disable-line react-hooks/exhaustive-deps
  const ekUse = React.useMemo(() => limitUse(EMIRATES_IATA, tickets, ekWeek.rows, ekWeek.today), [tickets, ekWeek, settingsRev]); // eslint-disable-line react-hooks/exhaustive-deps
  /* Every five minutes, and only while the page is in view - read every
     minute in every open tab, the bell alone was ~100 MB a day of egress. */
  useEffect(() => {
    loadAirtable();
    const tick = () => { if (document.visibilityState === 'visible') loadAirtable(); };
    const t = window.setInterval(tick, 5 * 60_000);
    const back = () => { if (document.visibilityState === 'visible') loadAirtable(); };
    document.addEventListener('visibilitychange', back);
    return () => { window.clearInterval(t); document.removeEventListener('visibilitychange', back); };
  }, [loadAirtable]);

  const acceptNotices = async (list: AirtableNotice[]) => {
    const done: string[] = [];
    for (const n of list) {
      if (n.kind === 'REQ_CHANGED') {
        for (const o of (n.payload.ours ?? []) as { id: string; ticketNo: string; reqNum: string }[]) {
          if (!tickets.some(t => t.id === o.id)) continue;
          await updateTicket(o.id, { reqNum: String(n.payload.to) });
          importSvc.audit('EDIT_TICKET', o.ticketNo, `req: ${o.reqNum || '-'} -> ${n.payload.to} (moved on the team's Airtable)`);
        }
      } else if (n.kind === 'NAME' || n.kind === 'CABIN') {
        const field = n.kind === 'NAME' ? 'passengerName' : 'cabinClass';
        const value = String(n.kind === 'NAME' ? n.payload.name : n.payload.cabin);
        for (const id of n.ticketIds) {
          const t = tickets.find(x => x.id === id);
          // Fill only: a value somebody put in since is left alone.
          if (!t || String((t as any)[field] ?? '').trim()) continue;
          await updateTicket(id, { [field]: value } as Partial<Ticket>);
          importSvc.audit('EDIT_TICKET', t.ticketNo, `${n.kind === 'NAME' ? 'passenger_name' : 'cabin'}: - -> ${value} (from the team's Airtable)`);
        }
      } else if (n.kind === 'ONLINE_TICKET' || n.kind === 'NOT_IN_BOOKS') {
        // Decided where every proposal is decided; the notice closes itself then.
        setView('review');
        continue;
      }
      done.push(n.id);
    }
    if (done.length) await airtable.decide(done, 'ACCEPTED', user.email ?? '');
    await loadAirtable();
  };
  const dismissNotices = async (list: AirtableNotice[]) => {
    await airtable.decide(list.map(n => n.id), 'DISMISSED', user.email ?? '');
    await loadAirtable();
  };
  const syncAirtableNow = async () => { await airtable.syncNow(); await loadAirtable(); };
  /* A ticket bought online is decided in To Review; once it is, its notice is done. */
  useEffect(() => {
    if (!isAdmin) return;
    const decided = atNotices.filter(n => (n.kind === 'ONLINE_TICKET' || n.kind === 'NOT_IN_BOOKS') && n.state === 'OPEN'
      && pending.some(p => p.dedupe === n.payload.dedupe && p.state !== 'PENDING'));
    if (decided.length) airtable.decide(decided.map(n => n.id), 'ACCEPTED', user.email ?? '').then(loadAirtable).catch(console.error);
  }, [atNotices, pending, isAdmin, airtable, loadAirtable, user.email]);

  const handleSaveStatement   = (s: VendorStatement) => {
    /* A statement opening on the same day as one already saved is its newer
       issue: Ibtekar's 01/08-30/09 opens where their 01/08-14/09 did, on a
       figure they have since revised. Kept side by side the two would split
       the account into overlapping periods, so the newer replaces it. */
    const superseded = statements.filter(o => o.id !== s.id && o.vendorName === s.vendorName
      && o.periodStart === s.periodStart);
    saveStatement(s);
    for (const o of superseded) deleteStatement(o.id);
    importSvc.audit('SAVE_STATEMENT', s.vendorName, `${s.periodStart} to ${s.periodEnd}: closing ${s.closingBalance}`
      + (superseded.length ? ` (replaces ${superseded.map(o => `${o.periodStart} to ${o.periodEnd}`).join(', ')})` : ''));
  };
  /* Tickets a vendor's statement bills at another figure: the statement is
     what will be paid, so its figure goes in, and the log says so. */
  const handleRepriceFromStatement = async (list: Reprice[]) => {
    for (const x of list) {
      await updateTicket(x.id, { amount: x.amount, adjustment: x.adjustment, adjustmentNote: x.adjustmentNote });
      importSvc.audit('EDIT_TICKET', x.ticketNo, `amount: ${x.was} -> ${x.amount} (the vendor's statement of account)`);
    }
  };
  /* The invoice number each ticket is billed on, off the statement: what a
     request for its ZATCA tax invoice quotes. Blanks and booking references
     only - statementInvoiceNos.ts. */
  const handleFillInvoiceNos = useCallback(async (list: InvoiceNoFill[], period: string) => {
    for (const x of list) {
      await updateTicket(x.id, { vendorReference: x.doc });
      importSvc.audit('EDIT_TICKET', x.ticketNo, `vendor_reference: ${x.was || '-'} -> ${x.doc} (the vendor's statement of account, ${period})`);
    }
  }, [updateTicket, importSvc]);
  /* Rows keyed from their sheet or by hand that a statement bills at the
     figure we recorded: confirmed by it, as a supplier report confirms them. */
  const handleConfirmFromStatement = useCallback(async (list: { id: string; ticketNo: string; by: string }[]) => {
    await ticketSvc.confirm(list);
    for (const c of list) importSvc.audit('CONFIRMED', c.ticketNo, `Confirmed by ${c.by}: it bills it at the amount we recorded.`);
  }, [ticketSvc, importSvc]); // eslint-disable-line react-hooks/exhaustive-deps
  /* A ticket a vendor's statement billed and their next one dropped: voided
     on their side (4862765248, 9 Nov 2026). Into the register first, then
     out of the ledger, so the balance never loses it without a trace. */
  const handleVoidDropped = useCallback(async (list: Ticket[], why: string, from = 'Dropped from statement') => {
    await new VoidTicketService(user.id).record(list.map(t => ({
      ticketNo: t.ticketNo, airlineCode: t.airlineCode || '', pnr: t.pnr || '', passengerName: t.passengerName || '',
      date: (t.date || '').slice(0, 10), source: t.source, period: (t.date || '').slice(0, 7), currency: t.currency,
      faceValue: t.amount, rawStatus: 'VOID', reportName: from, note: why,
    })));
    await refreshVoids();
    for (const t of list) {
      await deleteTicket(t.id);
      importSvc.audit('DELETE', t.ticketNo, `${t.source} ${t.ticketNo} (${t.amount} ${t.currency}${t.reqNum ? `, ${t.reqNum}` : ''}): ${why}`);
    }
  }, [user.id, refreshVoids, deleteTicket, importSvc]); // eslint-disable-line react-hooks/exhaustive-deps
  /* A row recorded from their sheet after the statement that bills it was
     uploaded: the saved statement confirms it all the same, without anybody
     uploading it again (0050). Writes are the admin's, so it runs there. */
  const confirmTried = React.useRef(new Set<string>());
  React.useEffect(() => {
    if (!isAdmin || !statements.some(s => s.lines?.length)) return;
    const list = confirmationsFromSaved(statements, tickets).filter(c => !confirmTried.current.has(c.id));
    if (!list.length) return;
    list.forEach(c => confirmTried.current.add(c.id));
    void handleConfirmFromStatement(list).catch(e => console.error('confirm from saved statements', e));
  }, [isAdmin, statements, tickets, handleConfirmFromStatement]);
  const handleDeleteStatement = (id: string) => {
    deleteStatement(id);
    importSvc.audit('DELETE_STATEMENT', id, 'Statement deleted');
  };
  /* ── the review queue ──────────────────────────────────────────────────
     The team-sheet check finds tickets our books do not have; this is the
     only route from that screen into the ledger, and it stops at a
     proposal. Confirming one is what records it, one at a time, and every
     step of that is logged: a couple of hundred rows going into the ledger
     with nobody's name on them is exactly what this exists to prevent. */
  const handleSendToReview = async (findings: Finding[]) => {
    const batch = pendingFromFindings(findings, { newId: uuidv4, userId: user.id });
    const r = await raisePending(batch);
    importSvc.audit('PENDING_RAISED', 'TEAM_SHEET',
      `${r.added} raised, ${r.refreshed} refreshed, ${r.settled} already decided`);
    return r;
  };
  /**
   * Record the sheet's missing tickets that can be recorded, and queue the rest.
   *
   * "Ready" is decided by whyNotConfirmable — the same function behind the
   * confirm button in the review queue — so a row cannot get in through this
   * door that could not get in through that one. Everything else is raised
   * for review with the reason it is waiting, which is where it would have
   * gone anyway.
   */
  const handleAddFromSheet = async (findings: Finding[]) => {
    // Never a document the supplier voided, whatever their sheet still says.
    const voided = new Set(voids.map(v => (v.ticketNo || '').replace(/\D/g, '').slice(-10)));
    findings = findings.filter(f => !voided.has((f.serial || '').replace(/\D/g, '').slice(-10)));
    const plan = planSheetAdd(findings, { newId: uuidv4, userId: user.id, tickets });
    for (const p of plan.ready) {
      const t = await addManualTicket(ticketFromPending(p, uuidv4(), user.id));
      importSvc.audit('MANUAL_ENTRY', t.ticketNo,
        `Recorded from the team sheet — ${t.source} ${t.amount} ${t.currency}`
        + `${t.reqNum ? ` (req ${t.reqNum})` : ''}`);
    }
    // The rest go where they were always going.
    const queued = plan.waiting.length
      ? await raisePending(plan.waiting.map(w => w.proposal))
      : { added: 0, refreshed: 0, settled: 0 };
    importSvc.audit('PENDING_RAISED', 'TEAM_SHEET',
      `${plan.ready.length} recorded straight away, ${queued.added} raised for review,`
      + ` ${plan.alreadyHeld.length} already in the books`);
    return {
      added: plan.ready.length,
      queued: queued.added + queued.refreshed,
      alreadyHeld: plan.alreadyHeld.length,
      reasons: waitingReasons(plan),
    };
  };

  /* A row Team Sheet Check held back, put in by a person who read why. Never
     a wallet vendor's or a voided one, whatever the screen sends. It goes in
     as from their sheet, so it waits for a supplier report like any other. */
  const handleAddByHand = async (p: PendingTicket, why: string) => {
    const no = neverByHand(p);
    if (no) throw new Error(no);
    const voided = new Set(voids.map(v => (v.ticketNo || '').replace(/\D/g, '').slice(-10)));
    if (voided.has((p.ticketNo || '').replace(/\D/g, '').slice(-10))) throw new Error('Voided at the supplier - nothing to add.');
    const left = whyNotConfirmable(p);
    if (left) throw new Error(left);
    const t = await addManualTicket(ticketFromPending(p, uuidv4(), user.id));
    importSvc.audit('MANUAL_ENTRY', t.ticketNo,
      `Recorded from the team sheet by hand — ${t.source} ${t.amount} ${t.currency}`
      + `${t.reqNum ? ` (req ${t.reqNum})` : ''}; the check had held it back: ${why}`);
  };

  const handleConfirmPending = async (p: Parameters<typeof confirmPending>[0]) => {
    const t = await confirmPending(p);
    importSvc.audit('PENDING_CONFIRMED', t.ticketNo,
      `Recorded from the team sheet — ${t.source} ${t.amount} ${t.currency}`
      + `${t.reqNum ? ` (req ${t.reqNum})` : ''}`);
    return t;
  };
  const handleRejectPending = async (id: string, why: string) => {
    await rejectPending(id, why);
    importSvc.audit('PENDING_REJECTED', id, why || 'No reason given');
  };

  const handleAddManual = async (entered: Ticket) => {
    const t = await addManualTicket(entered);
    importSvc.audit('MANUAL_ENTRY', t.ticketNo, `Manual ${t.transactionType} — ${t.source} ${t.amount} ${t.currency}${t.reqNum ? ` (req ${t.reqNum})` : ''}`);
  };
  /** Save, then log it. A write the database refused is put back on screen
   *  (useTickets), said here, and never logged as if it had happened. */
  const saved = async (work: () => Promise<unknown>): Promise<boolean> => {
    try { await work(); return true; }
    catch (e) { console.error(e); alert(`Not saved: ${e instanceof Error ? e.message : String(e)}`); return false; }
  };
  const handleDelete       = async (id: string) => { if (confirm('Delete this ticket?') && await saved(() => deleteTicket(id))) importSvc.audit('DELETE', id, 'Ticket deleted'); };
  const handleUpdateReqNum      = async (id: string, req: string) => { if (await saved(() => updateReqNum(id, req))) importSvc.audit('UPDATE_REQ', id, `New req: ${req}`); };
  const handleBulkUpdateReqNum  = async (findVal: string, replaceVal: string, ids: string[]) => {
    if (!await saved(() => bulkUpdateReqNum(ids, replaceVal.toUpperCase()))) return;
    importSvc.audit('BULK_UPDATE_REQ', ids.join(','), `Find: ${findVal} → Replace: ${replaceVal} (${ids.length} tickets)`);
  };
  const handleUpdateTicket = async (id: string, patch: Partial<Ticket>) => {
    /* Only what actually differs. A patch that repeats the current value is
       no edit at all — and on a closed ticket, logged as one, it reads as
       money changed after the client settled. The table guards this too;
       this is the second lock, for any caller that does not. */
    const current = tickets.find(t => t.id === id) as unknown as Record<string, unknown> | undefined;
    const same = (a: unknown, b: unknown) =>
      typeof a === 'number' || typeof b === 'number'
        ? Math.abs(Number(a ?? 0) - Number(b ?? 0)) < 0.005 && (a == null) === (b == null)
        : String(a ?? '') === String(b ?? '');
    const real = Object.fromEntries(
      Object.entries(patch).filter(([k, v]) => !current || !same(v, current[k])));
    if (!Object.keys(real).length) return;
    if (!await saved(() => updateTicket(id, real as Partial<Ticket>))) return;
    const summary = Object.entries(real).map(([k, v]) => `${k}=${v}`).join(', ');
    importSvc.audit('EDIT_TICKET', id, `Edited: ${summary}`);
  };
  /**
   * May these be closed? Not while one is priced below our net with no reason
   * written - the rule the Team Sheet Check keeps, kept here too. And when it
   * would finish the file, not while its tickets, refunds, EMDs and voids
   * differ from their sheet's, unless the person says why; that goes in the log.
   *
   * null is no. Anything else is yes, and what to add to the log.
   */
  const mayClose = async (ids: string[]): Promise<string | null> => {
    const reqs = requestsToCheck(ids, tickets);
    if (!reqs.length) return '';
    try {
      const chunks = Array.from({ length: Math.ceil(reqs.length / 40) }, (_, i) => reqs.slice(i * 40, i * 40 + 40));
      const finished = requestsFinished(ids, tickets);
      const [reasons, theirs, ...sheets] = await Promise.all([
        new TeamSheetMemoryService(user.id).explanations(),
        finished.length ? sheetForClosing(airtable, finished, tickets) : null,
        ...chunks.map(c => airtable.profitRowsFor(c))]);
      const counts = theirs ? heldByCount(finished, tickets, theirs.rows, { voided: voidNos, voidRecords: voids.map(v => ({ ticketNo: v.ticketNo, pnr: v.pnr })),
        chains: exchanges, explanations: reasons, sheetStart: theirs.sheetStart }) : [];
      const rows = [...new Map(sheets.flat().map(r => [r.record_id, r])).values()];
      const hold = heldByPrice(ids, tickets, rows, reasons, voidNos, reqs);
      // The counts first: a file not moved on their sheet reads as a price too low.
      if (hold.length) { alert([counts.length ? countMessage(counts) : '', holdMessage(hold)].filter(Boolean).join('\n\n')); return null; }
      if (!counts.length) return '';
      const why = window.prompt(`${countMessage(counts)}\n\nNot closed. To close it as it is, write why:`)?.trim();
      return why ? ` - counts differ (${counts.map(h => h.req).join(', ')}): ${why}` : null;
    } catch (e) {
      console.error(e);
      alert(`Not closed: the prices and counts could not be checked (${e instanceof Error ? e.message : String(e)}). Try again.`);
    }
    return null;
  };
  const handleUpdateClosed     = async (id: string, closed: boolean) => {
    const note = closed ? await mayClose([id]) : '';
    if (note === null) return;
    if (await saved(() => updateClosed(id, closed))) importSvc.audit('UPDATE_CLOSED', id, `${closed ? 'Closed' : 'Not Closed'}${note}`);
  };
  const handleBulkUpdateClosed = async (ids: string[], closed: boolean) => {
    const note = closed ? await mayClose(ids) : '';
    if (note === null) return;
    if (!await saved(() => bulkUpdateClosed(ids, closed))) return;
    importSvc.audit('BULK_UPDATE_CLOSED', ids.join(','), `${closed ? 'Closed' : 'Not Closed'} (${ids.length} tickets)${note}`);
  };
  /**
   * Take back a close or reopen that was logged earlier.
   *
   * The reversal is logged as its own entry naming the one it undid, which is
   * what stops the same mistake being undone twice and what makes the pair
   * legible in the log later. It records how many tickets actually moved, not
   * how many the original touched — tickets someone has since changed back by
   * hand are deliberately left where they are.
   */
  const handleUndoAction = async (entry: AuditRecord) => {
    const u = undoableAction(entry);
    if (!u) return;
    const moved = await revertClosed(u.ids, u.from, u.to);
    await importSvc.audit(
      u.ids.length > 1 ? 'BULK_UPDATE_CLOSED' : 'UPDATE_CLOSED',
      u.ids.join(','),
      `${u.to ? 'Closed' : 'Not Closed'} (${moved} ticket${moved === 1 ? '' : 's'}) ${UNDO_OF}${entry.id}`);
  };

  const dismissAlert       = useCallback((id: string) => setAlerts(prev => prev.map(a => a.id === id ? { ...a, dismissed: true } : a)), []);

  const missingReqCount = missingReq.length;
  // Same rule the Not Closed export uses: a top-up is not a ticket that
  // can be reconciled, so it is not outstanding work.
  const notClosedCount  = tickets.filter(t => !t.closed && t.status !== 'FUND').length;
  const lowVendorCount  = lowVendors.length;
  // A statement whose period disagrees with our own rows for the same dates,
  // or whose own figures do not foot. Either way somebody has to look at it,
  // so it earns a count in the sidebar the way missing req nums do.
  const statementGapCount = React.useMemo(
    () => ['Ibtekar', 'NSA']
      .flatMap(v => summariseVendor(v, statements, tickets).checks)
      .filter(c => Math.abs(c.billedGap) >= 0.011 || !c.foots).length,
    [statements, tickets]);

  /** Closing and reopening for an account allowed to for its own offices
   *  only: only those tickets are offered, and the database refuses the rest. */
  const canClose = useCallback((t: Pick<Ticket, 'reqNum'>) =>
    closeOffices.includes(classifyOffice(t.reqNum)), [closeOffices]);
  const officeLabel = closeOffices.map(o => OFFICE_LABEL[o as keyof typeof OFFICE_LABEL] ?? o).join(', ');
  const officeBulkClosed = async (ids: string[], closed: boolean) => {
    const byId = new Map(tickets.map(t => [t.id, t]));
    const mine = ids.filter(id => { const t = byId.get(id); return !!t && canClose(t); });
    if (!mine.length) { alert(`Only the ${officeLabel} office's tickets can be closed or reopened from this account.`); return; }
    const note = closed ? await mayClose(mine) : '';
    if (note === null) return;
    try {
      const moved = await setClosedByOffice(mine, closed);
      await importSvc.audit(mine.length > 1 ? 'BULK_UPDATE_CLOSED' : 'UPDATE_CLOSED', mine.join(','),
        `${closed ? 'Closed' : 'Not Closed'} (${moved} ticket${moved === 1 ? '' : 's'}, ${officeLabel} office)${note}`);
    } catch (e) {
      alert(`Not saved: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const closeHandlers = isAdmin ? {}
    : closeOffices.length ? {
      onUpdateClosed: (id: string, closed: boolean) => { void officeBulkClosed([id], closed); },
      onBulkUpdateClosed: officeBulkClosed,
      canClose,
    } : {};

  /** Everything that changes data. Passed only to an admin — the database
   *  refuses these writes for anyone else (migration 0019), so offering the
   *  controls to a viewer would only produce failures. */
  const writeHandlers = {
    onDelete:            handleDelete,
    onUpdateReqNum:      handleUpdateReqNum,
    onUpdateTicket:      handleUpdateTicket,
    onBulkUpdateReqNum:  handleBulkUpdateReqNum,
    onUpdateClosed:      handleUpdateClosed,
    onBulkUpdateClosed:  handleBulkUpdateClosed,
  };

  /**
   * Requests whose rows are partly closed and partly not.
   *
   * The badge carries this rather than the number of requests, because the
   * total is a fact about how much work exists and this is a fact about work
   * that is being missed: a request with seventy-two closed rows and two open
   * ones reads as finished on every other screen.
   */
  const partClosedCount = React.useMemo(() => {
    const by = new Map<string, { closed: number; open: number }>();
    for (const t of tickets) {
      const k = (t.reqNum || '').trim().toUpperCase();
      if (!k || (t.status || '').toUpperCase() === 'FUND') continue;
      const g = by.get(k) ?? { closed: 0, open: 0 };
      t.closed ? g.closed++ : g.open++;
      by.set(k, g);
    }
    return [...by.values()].filter(g => g.closed > 0 && g.open > 0).length;
  }, [tickets]);

  /** Waiting on somebody, so it belongs on the badge. A confirmed or
   *  rejected proposal is finished work and is not counted. */
  const pendingCount = pending.filter(p => p.state === 'PENDING').length;

  /** Tickets we could not produce a tax invoice for.
   *
   *  Counted only once an invoice has been uploaded. Before that every ticket
   *  is uncovered and the badge would read 294 in red — which is true and
   *  useless: it would be reporting that nobody has started, not that
   *  anything is wrong. */
  const noTaxInvoiceCount = React.useMemo(() => {
    if (!taxInvoices.length) return 0;
    const r = coverageReport(taxInvoices, tickets.filter(t => t.source === 'Ibtekar'));
    return r.uncovered.length + r.totalOff.length;
  }, [taxInvoices, tickets]);

  /* The menu's search: a request opens its profile over whatever screen is
     showing; a ticket opens All Tickets searched for it (the key remounts the
     list so the search box takes the new term). */
  const [searchReq, setSearchReq] = useState<string | null>(null);
  const [ticketQuery, setTicketQuery] = useState({ q: '', n: 0 });

  type NavItem = { id: ViewState; group: string; label: string; icon: React.ReactNode; badge?: number; badgeColor?: 'red' | 'amber' | 'slate' };
  // Real memos only - an airline's ADM or ACM, or a supplier's. BSP's own fee is not counted.
  const admCount = React.useMemo(() => tickets.filter(t => { const k = admKind(t); return k && k !== 'BSP_FEE'; }).length, [tickets]);
  const NAV: NavItem[] = [
    { id: 'dashboard', group: 'Overview', label: 'Dashboard',       icon: <LayoutDashboard className="w-4 h-4" /> },
    { id: 'tickets', group: 'Ledger',   label: 'All Tickets',     icon: <List className="w-4 h-4" />, badge: tickets.length },
    { id: 'companies', group: 'Ledger', label: 'Companies',       icon: <Building2 className="w-4 h-4" /> },
    { id: 'requests', group: 'Ledger',  label: 'Requests',        icon: <FolderOpen className="w-4 h-4" />, badge: partClosedCount || undefined, badgeColor: 'amber' },
    { id: 'missing', group: 'Ledger',   label: 'Action Required', icon: <AlertTriangle className="w-4 h-4" />, badge: missingReqCount, badgeColor: 'red' },
    { id: 'notclosed', group: 'Ledger', label: 'Not Closed',      icon: <Circle className="w-4 h-4" />, badge: notClosedCount || undefined, badgeColor: 'amber' },
    ...(isAdmin ? [{ id: 'import' as ViewState, group: 'Imports & checks', label: 'Import Data', icon: <Upload className="w-4 h-4" /> }] : []),
    { id: 'teamsheet', group: 'Imports & checks', label: 'Team Sheet Check', icon: <FileSearch className="w-4 h-4" /> },
    { id: 'opssheet', group: 'Imports & checks', label: 'Operations Sheet', icon: <FileSpreadsheet className="w-4 h-4" /> },
    { id: 'airtable', group: 'Imports & checks',  label: 'Airtable',        icon: <Table2 className="w-4 h-4" />, badge: atNotices.filter(n => n.state === 'OPEN' && NEEDS_APPROVAL.has(n.kind)).length || undefined, badgeColor: 'red' },
    { id: 'review', group: 'Imports & checks',    label: 'To Review',        icon: <ClipboardCheck className="w-4 h-4" />,
      badge: pendingCount || undefined, badgeColor: 'amber' },
    { id: 'history', group: 'Imports & checks',   label: 'Import History',  icon: <History className="w-4 h-4" />, badge: importHistory.length || undefined },
    { id: 'vendors', group: 'Suppliers',   label: 'Vendor Credit',   icon: <Wallet className="w-4 h-4" />, badge: lowVendorCount || undefined, badgeColor: 'amber' },
    { id: 'statements', group: 'Suppliers', label: 'Vendor Statements', icon: <FileText className="w-4 h-4" />, badge: statementGapCount || undefined, badgeColor: 'red' },
    { id: 'iatastatement', group: 'Suppliers', label: 'IATA Statement', icon: <ScrollText className="w-4 h-4" /> },
    { id: 'taxinvoices', group: 'Suppliers', label: 'Tax Invoices', icon: <Receipt className="w-4 h-4" />, badge: noTaxInvoiceCount || undefined, badgeColor: 'red' },
    { id: 'voids', group: 'Suppliers',     label: 'Voids',           icon: <Ban className="w-4 h-4" />, badge: voids.length || undefined, badgeColor: 'slate' },
    { id: 'adms', group: 'Suppliers',      label: 'ADMs',            icon: <FileWarning className="w-4 h-4" />, badge: admCount || undefined, badgeColor: 'red' },
    { id: 'reports', group: 'Reports',   label: 'Reports',         icon: <BarChart2 className="w-4 h-4" /> },
    { id: 'profit', group: 'Reports',    label: 'Aviation Profit', icon: <BarChart2 className="w-4 h-4" /> },
    ...(isAdmin ? [{ id: 'activity' as ViewState, group: 'Admin', label: 'Activity Log', icon: <ShieldCheck className="w-4 h-4" /> }] : []),
    ...(isAdmin ? [{ id: 'settings' as ViewState, group: 'Admin', label: 'Settings', icon: <SettingsIcon className="w-4 h-4" /> }] : []),
  ];

  return (
    <Shell
      navItems={NAV}
      view={view}
      onView={v => setView(v as ViewState)}
      isAdmin={isAdmin}
      email={user.email ?? ''}
      stats={[
        ['Tickets', tickets.length, ''],
        ['Missing REQ', missingReqCount, missingReqCount > 0 ? 'text-red-600' : 'text-emerald-600'],
        ['Low Balance', `${lowVendorCount} vendors`, lowVendorCount > 0 ? 'text-amber-600' : 'text-emerald-600'],
      ]}
      onAddManually={() => setShowManualEntry(true)}
      onImport={() => setView('import')}
      onLogout={logout}
      navTop={close => (
        <GlobalSearch tickets={tickets}
          onOpenRequest={req => { close(); setSearchReq(req); }}
          onOpenTicket={no => { close(); setTicketQuery(t => ({ q: no, n: t.n + 1 })); setView('tickets'); }} />
      )}
      headerExtra={<><LimitChip cfg={EMIRATES_IATA} use={ekUse} /><AirtableBell notices={atNotices} sync={atSync} canEdit={isAdmin}
        onAccept={acceptNotices} onDismiss={dismissNotices} onSyncNow={syncAirtableNow} /></>}
      banner={<><RequestAlertBanner alerts={reqAlerts} /><LimitBanner cfg={EMIRATES_IATA} use={ekUse} /><AlertBanner alerts={alerts} onDismiss={dismissAlert} /></>}
    >
      <React.Suspense fallback={<Loading />}>
      {searchReq && (
        <RequestProfile reqNum={searchReq} tickets={tickets} exchanges={exchanges} voidedNos={voidNos} onClose={() => setSearchReq(null)}
          onCloseMany={isAdmin ? handleBulkUpdateClosed : closeOffices.length && canClose({ reqNum: searchReq }) ? officeBulkClosed : undefined}
          onUpdateClosed={isAdmin ? handleUpdateClosed
            : closeOffices.length && canClose({ reqNum: searchReq })
              ? (id: string, closed: boolean) => { void officeBulkClosed([id], closed); } : undefined} />
      )}
      {showManualEntry && (
        <ManualEntry
          vendorNames={vendorBalancesLive.map(v => v.vendorName)}
          ledgerSources={[...new Set(tickets.map(t => t.source).filter(Boolean))]}
          onSave={handleAddManual}
          onClose={() => setShowManualEntry(false)}
        />
      )}

      {view === 'dashboard' && <Dashboard tickets={tickets} vendorBalances={vendorBalancesLive} topUps={topUps} />}
      {view === 'tickets'   && <TicketTable key={`tickets-${ticketQuery.n}`} initialSearch={ticketQuery.q} title="All tickets" icon={<List className="w-4 h-4" />} tickets={tickets} voids={voids} afterClose={afterClose} exchanges={exchanges} companyOf={companyRows.length ? companyFn : undefined} {...(isAdmin ? writeHandlers : closeHandlers)} />}
      {view === 'companies' && <Companies tickets={tickets} rows={companyRows} loading={companiesLoading}
        assignments={companyAssignments} {...(isAdmin ? { onAssign: assignCompany, onUnassign: unassignCompany } : {})}
        tableProps={{ afterClose, exchanges, ...(isAdmin ? writeHandlers : closeHandlers) }} />}
      {view === 'requests'  && <Requests tickets={tickets} exchanges={exchanges}
        {...(isAdmin ? { onUpdateClosed: handleUpdateClosed, onCloseMany: handleBulkUpdateClosed }
          : closeOffices.length ? { onCloseMany: officeBulkClosed, onUpdateClosed: (id: string, closed: boolean) => { void officeBulkClosed([id], closed); },
            canCloseReq: (req: string) => canClose({ reqNum: req }) } : {})} />}
      {view === 'missing'   && <TicketTable title="Action required · missing request numbers" icon={<AlertTriangle className="w-4 h-4" />} tickets={tickets} exchanges={exchanges} defaultFilter="NEED_REQ" {...(isAdmin ? writeHandlers : closeHandlers)} />}
      {view === 'notclosed' && <TicketTable title="Not closed · still to reconcile" icon={<Circle className="w-4 h-4" />} tickets={tickets} defaultClosed="NOT_CLOSED" {...(isAdmin ? writeHandlers : closeHandlers)} />}
      {view === 'import'    && isAdmin && <ImportData userId={user.id} onImport={handleImport} vendorNames={vendorBalancesLive.map(v => v.vendorName)}
        wallets={vendorBalancesLive} ledger={tickets} walletTopUps={topUps} />}
      {/* Read-only, so everybody gets it: the person closing a flight sheet
          is not always the person who can write to the ledger. */}
      {view === 'airtable' && <AirtablePage tickets={tickets} notices={atNotices} sync={atSync} canEdit={isAdmin}
        onAccept={acceptNotices} onDismiss={dismissNotices} onSyncNow={syncAirtableNow}
        onOpenSheetCheck={() => setView('teamsheet')} onRefresh={loadAirtable} />}
      {view === 'teamsheet' && <TeamSheetCheck tickets={tickets}
        voids={voids} exchanges={exchanges} userId={user.id} userEmail={user.email}
        {...(isAdmin ? { onSendToReview: handleSendToReview,
                         onAddToLedger: handleAddFromSheet, onAddByHand: handleAddByHand } : {})} />}
      {view === 'review'    && (
        <PendingReview
          pending={pending}
          voids={voids}
          vendorNames={vendorBalancesLive.map(v => v.vendorName)}
          ledgerSources={[...new Set(tickets.map(t => t.source).filter(Boolean))]}
          {...(isAdmin ? {
            onPatch:     patchPending,
            onPatchMany: patchManyPending,
            onConfirm: handleConfirmPending,
            onReject:  handleRejectPending,
            onReopen:  reopenPending,
            onDelete:  deletePending,
          } : {})} />
      )}
      {view === 'history'   && <ImportHistory records={importHistory} getErrorsFor={(id, cb) => importSvc.subscribeErrors(id, cb)} />}
      {/* No h-full on the wrapper below. Pinning it to the viewport meant
          an expanded vendor's transactions were taller than the box that
          held them, so the lower half — and the vendors under it — could
          not be reached: the wrapper never exceeded its parent, so main's
          own scrollbar never appeared. Letting it grow with its content is
          what gives the page something to scroll. */}
      {view === 'vendors'   && (
        <div className="p-4 sm:p-6">
          <VendorBalances vendorBalances={vendorBalancesLive} topUps={topUps} tickets={tickets}
            canEdit={isAdmin}
            onSaveVendor={handleSaveVendor} onDeleteVendor={handleDeleteVendor} onSetBalance={isAdmin ? handleSetBalance : undefined}
            onTopUp={handleTopUp} onTopUpDate={handleTopUpDate}
            order={configuredWalletOrder()} onReorder={handleWalletOrder} />
        </div>
      )}
      {view === 'statements' && (
        <VendorStatements statements={statements} tickets={tickets} canEdit={isAdmin}
          topUps={topUps} wallets={vendorBalancesLive}
          onSave={handleSaveStatement} onDelete={handleDeleteStatement}
          onReprice={handleRepriceFromStatement} onFillInvoiceNos={handleFillInvoiceNos}
          onConfirmFromStatement={handleConfirmFromStatement} onVoidDropped={handleVoidDropped} />
      )}
      {view === 'iatastatement' && <IataStatement tickets={tickets} wallets={vendorBalancesLive} topUps={topUps} />}
      {view === 'profit' && <AviationProfit tickets={tickets} voidedNos={voidNos} />}
      {view === 'taxinvoices' && (
        <TaxInvoices tickets={tickets} invoices={taxInvoices}
          {...(isAdmin ? { onUpload: uploadTaxInvoices, onDelete: removeTaxInvoice } : {})} />
      )}
      {view === 'opssheet'  && <OperationsSheet />}
      {view === 'voids'     && <Voids voids={voids} tickets={tickets} />}
      {view === 'adms'      && <Adms tickets={tickets} />}
      {view === 'reports'   && <Reports tickets={tickets} vendorBalances={vendorBalancesLive} topUps={topUps} />}
      {view === 'activity'  && (isAdmin
        ? <ActivityLog currentUserId={user.id} onUndo={handleUndoAction} />
        : <div className="p-10 text-center text-slate-400 font-sans text-sm">Admin access required.</div>)}
      {view === 'settings'  && (isAdmin
        ? <Settings onSettingsChanged={() => setSettingsRev(r => r + 1)} />
        : <div className="p-10 text-center text-slate-400 font-sans text-sm">Admin access required.</div>)}
      </React.Suspense>
    </Shell>
  );
}

/* Nothing of the books is loaded for an account without a role: a new sign-up
   gets this page and no data. Operations get their sheet's total and nothing
   else (0055). The database enforces both (0049). */
function AccessGate({ user }: { user: User }) {
  const [role, setRole] = useState<Role | null>(null);
  React.useEffect(() => { AuditService.myRole().then(setRole).catch(() => setRole('pending')); }, [user.id]);
  if (role === null) return <div className="min-h-screen flex items-center justify-center text-sm text-slate-400">Loading…</div>;
  if (role === 'operations') return <React.Suspense fallback={<Loading />}><OperationsApp email={user.email ?? ''} /></React.Suspense>;
  if (!canRead(role)) return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
      <div className="max-w-sm w-full bg-white border border-slate-200 rounded-xl p-6 text-center">
        <div className="text-base font-bold text-slate-800">No access</div>
        <p className="text-sm text-slate-500 mt-2">{user.email} is signed in but has no access to this system. Ask the administrator.</p>
        <button onClick={() => logout()} className="mt-4 px-4 py-2 rounded-lg bg-slate-800 text-white text-sm font-bold">Sign out</button>
      </div>
    </div>);
  return <MainApp user={user} role={role} />;
}

export default function App() {
  return <AuthGuard>{(user) => <AccessGate user={user} />}</AuthGuard>;
}
