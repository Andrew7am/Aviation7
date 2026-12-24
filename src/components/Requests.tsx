import { isAviationMarked, withoutAvMark } from '../core/helpers/aviationMark';
import React, { useMemo, useState, useEffect } from 'react';
import type { Edge } from '../core/helpers/ticketChain';
import { StatusBadge, badgeClass, ticketStatus } from './ui/StatusBadge';
import { PageHeader, PageTitle } from './ui/PageHeader';
import { Ticket } from '../types';
import {
  Search, FolderOpen, AlertTriangle, CheckCircle2, Circle, Download, Building2, Copy,
} from 'lucide-react';
import { writeClipboard } from '../utils/clipboard';
import { classifyOffice, OFFICE_LABEL, Office } from '../core/helpers/reqOffice';
import { requestFileName } from '../core/helpers/requestFileName';
import { RequestProfile } from './RequestProfile';

/**
 * The spreadsheet writer, fetched the first time something is exported.
 *
 * xlsx is a few hundred kilobytes and it is only ever reached by pressing a
 * button. Imported at the top of the file it rode into the first page load
 * of every session, including the ones where nobody exports anything.
 */
const xlsx = () => import('xlsx');


/**
 * Every request the agency has raised, as a list you can work down.
 *
 * The profile answers "what is in this request" once you already know which
 * one to ask about. This answers the question before it: which ones still
 * need something doing.
 *
 * So the order is the feature. Requests where SOME rows are closed and some
 * are not come first, because that state is invisible everywhere else — a
 * request with seventy-two closed rows and two open ones reads as finished
 * from every other screen in the app. Then the ones nothing has been closed
 * on, which are merely unstarted rather than half-forgotten. Finished
 * requests come last: they are the ones nobody needs.
 *
 * Sorting by "not closed first" alone would mix those two groups together and
 * bury the eight requests that actually hide something under the two hundred
 * that are simply new.
 */

const fmt = (n: number) =>
  Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

type Money = Record<string, number>;
const show = (m: Money) => {
  const parts = Object.entries(m).filter(([, v]) => Math.abs(v) >= 0.005);
  return parts.length ? parts.map(([c, v]) => `${fmt(v)} ${c}`).join(' · ') : '—';
};

/** The three states a request can be in, in the order they need attention. */
type State = 'PART' | 'OPEN' | 'DONE';
/** What each tab is called, for the tab itself and for the file name. */
export const TAB_LABEL: Record<'ALL' | State, string> = {
  ALL: 'All', PART: 'Part closed', OPEN: 'Not closed', DONE: 'Closed',
};

const RANK: Record<State, number> = { PART: 0, OPEN: 1, DONE: 2 };

// label is what the export writes and stays as it was; text is the badge.
const STATE_STYLE: Record<State, { chip: string; row: string; label: string; text: string }> = {
  PART: { chip: badgeClass('warning'), row: 'bg-amber-50/40', label: 'PART CLOSED', text: 'Part closed' },
  OPEN: { chip: badgeClass('warning'), row: '', label: 'NOT CLOSED', text: 'Not closed' },
  DONE: { chip: badgeClass('success'), row: '', label: 'CLOSED', text: 'Closed' },
};

interface Summary {
  reqNum: string;
  rows: number;
  closed: number;
  open: number;
  refunds: number;
  net: Money;
  openValue: Money;
  sources: string[];
  office: Office;
  state: State;
  lastDate: string;
}

interface Props {
  tickets: Ticket[];
  /** The reissue register, for the request profile. */
  exchanges?: Edge[];
  /** Close or reopen one row, when the viewer is allowed to. */
  onUpdateClosed?: (id: string, closed: boolean) => void;
  onCloseMany?: (ids: string[], closed: boolean) => Promise<void>;
  /** Which requests the close/reopen controls are offered on. Absent: all. */
  canCloseReq?: (reqNum: string) => boolean;
}

/**
 * The office filter's choices.
 *
 * 'NONE' is not a tidy-up. Seventy-odd req numbers in this ledger are not
 * office codes at all - ADM, ACM, VOID, CANXX, CREDIT MEMO, a few people's
 * names - and they carry real money. Without a bucket of their own they
 * would be reachable from All and from nowhere else, which is how a row
 * stops being looked at.
 */
type OfficeSel = 'ALL' | Exclude<Office, ''> | 'NONE';

const OFFICE_TABS: [OfficeSel, string][] = [
  ['ALL', 'All offices'], ['DUBAI', 'Dubai'], ['SAUDI', 'Saudi'],
  ['EGYPT', 'Egypt'], ['NONE', 'No office'],
];

/**
 * The three filters, each answering its own question.
 *
 * The office comes off the req number's prefix, so it is already known for
 * every request and costs nothing to filter on - KSAML is Saudi, UAEVP is
 * Dubai, EGPML is Egypt. What it buys is the question the offices actually
 * ask: not "what is outstanding" but "what is outstanding on OUR files".
 *
 * Out here rather than inside the component because the counting rule below
 * is the part that can quietly go wrong, and a rule nobody can test is a
 * rule that only gets checked when somebody notices the number is odd.
 */
export type Facet = Pick<Summary, 'state' | 'office' | 'reqNum' | 'sources'>;

export const matchOffice = (r: Facet, sel: OfficeSel) =>
  sel === 'ALL' || (sel === 'NONE' ? !r.office : r.office === sel);

/**
 * Which requests a tab shows.
 *
 * "Not closed" used to mean only requests with NOTHING closed, so a request
 * with three of five settled appeared under Part closed and nowhere else.
 * That is not what not-closed means anywhere else in the app — the sidebar
 * counts open TICKETS, and thirty-one of those live inside part-closed
 * requests — and it is not what it means to a person either: a request with
 * two tickets still open is not finished.
 *
 * It cost more than a label. The export follows the tab, so exporting "Not
 * closed" to send to operations quietly left out fourteen requests holding
 * thirty-one open tickets, and nothing on screen said so.
 *
 * So Not closed now means "still has an open row", and Part closed stays as
 * the narrower view of the same thing: the ones that are half done, which no
 * other screen shows at all. The two overlap on purpose.
 */
export const matchState = (r: Facet, sel: 'ALL' | State) =>
  sel === 'ALL' || (sel === 'OPEN' ? r.state !== 'DONE' : r.state === sel);

export const matchSearch = (r: Facet, q: string) => {
  const s = q.trim().toUpperCase();
  return !s || r.reqNum.toUpperCase().includes(s)
    || r.sources.some(x => (x || '').toUpperCase().includes(s));
};

/**
 * A request number as an Excel tab name.
 *
 * Excel refuses : \ / ? * [ ] in a sheet name, caps it at 31 characters,
 * and silently corrupts a workbook that names two sheets the same. A
 * combined request — "KSAML43-SA1157" — is fine, but "UAEVP420/SA1168"
 * is not, and two requests differing only past the 31st character would
 * collide.
 *
 * `taken` carries the names already used, so a collision gets a suffix
 * rather than losing a request's tickets.
 */
export function sheetName(reqNum: string, taken: Set<string>): string {
  const clean = (reqNum || 'REQUEST').replace(/[:\\/?*[\]]/g, '-').trim() || 'REQUEST';
  let name = clean.slice(0, 31);
  for (let n = 2; taken.has(name.toUpperCase()); n++) {
    const tag = `~${n}`;
    name = clean.slice(0, 31 - tag.length) + tag;
  }
  taken.add(name.toUpperCase());
  return name;
}

export function selectRequests<T extends Facet>(
  list: T[], only: 'ALL' | State, office: OfficeSel, search: string,
): T[] {
  return list.filter(r => matchState(r, only) && matchOffice(r, office) && matchSearch(r, search));
}

/**
 * Each row of tabs counts what the OTHER filters have already left.
 *
 * A tab reading "Part closed 8" while the list below it shows two is worse
 * than no number at all: the eight is true of the whole ledger and false of
 * what is on screen, and the only way to tell which was meant is to click it
 * and look. So the state tabs count within the chosen office, and the office
 * tabs count within the chosen state.
 */
export function stateCounts(list: Facet[], office: OfficeSel, search: string) {
  const base = list.filter(r => matchOffice(r, office) && matchSearch(r, search));
  return {
    ALL: base.length,
    PART: base.filter(r => matchState(r, 'PART')).length,
    // Counted through matchState, not by comparing the state, so the badge
    // and the list it opens can never mean two different things — Not closed
    // now covers part-closed requests as well.
    OPEN: base.filter(r => matchState(r, 'OPEN')).length,
    DONE: base.filter(r => matchState(r, 'DONE')).length,
  } as Record<'ALL' | State, number>;
}

export function officeTabCounts(list: Facet[], only: 'ALL' | State, search: string) {
  const base = list.filter(r => matchState(r, only) && matchSearch(r, search));
  return {
    ALL: base.length,
    DUBAI: base.filter(r => r.office === 'DUBAI').length,
    SAUDI: base.filter(r => r.office === 'SAUDI').length,
    EGYPT: base.filter(r => r.office === 'EGYPT').length,
    NONE: base.filter(r => !r.office).length,
  } as Record<OfficeSel, number>;
}

export const Requests: React.FC<Props> = ({ tickets, exchanges, onUpdateClosed, onCloseMany, canCloseReq }) => {
  const [search, setSearch] = useState('');
  const [only, setOnly] = useState<'ALL' | State>('ALL');
  const [office, setOffice] = useState<OfficeSel>('ALL');
  const [openReq, setOpenReq] = useState<string | null>(null);

  /**
   * The request number itself copies; the rest of the row opens the folder.
   *
   * The number is the thing that travels. It goes into a message to the
   * office, into a subject line, into the search box of whatever system the
   * other side uses - and typing KSAML2218 by hand off a screen is how a
   * digit gets dropped and a question comes back about a request nobody can
   * find.
   *
   * Which cell does what has to be learnable in one go, so it follows the
   * ledger's rule: a cell copies what it shows. Opening stays on the row,
   * where it already was, and the footer says both.
   */
  const [copied, setCopied] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(''), 1400);
    return () => clearTimeout(t);
  }, [copied]);

  const copyReq = async (e: React.MouseEvent, reqNum: string) => {
    // Without this the row underneath opens the folder as well, and the
    // copy is hidden behind a modal nobody asked for.
    e.stopPropagation();
    if (await writeClipboard(reqNum)) setCopied(reqNum);
  };

  /** Every ticket, under the request it is filed against. Lifted out of
   *  the summary because the per-request export needs the same grouping
   *  and two groupings that drift apart is a bug waiting to happen. */
  const byRequest = useMemo(() => {
    const by = new Map<string, Ticket[]>();
    for (const t of tickets) {
      // "KSAML2747-AV" is KSAML2747's: a refund the aviation team kept.
      const k = withoutAvMark(t.reqNum);
      if (!k || (t.status || '').toUpperCase() === 'FUND') continue;
      // Case is not identity: the ledger holds Ksaml1452 beside KSAML1452 and
      // they are one request. The first spelling seen is the one displayed.
      const key = k.toUpperCase();
      if (!by.has(key)) by.set(key, []);
      by.get(key)!.push(t);
    }
    return by;
  }, [tickets]);

  const all = useMemo<Summary[]>(() => {
    const by = byRequest;

    return [...by.entries()].map(([key, rows]) => {
      const closed = rows.filter(t => t.closed).length;
      const open = rows.length - closed;
      const net: Money = {}, openValue: Money = {};
      for (const t of rows) {
        const c = t.currency || 'SAR';
        net[c] = Math.round(((net[c] ?? 0) + (t.amount || 0)) * 100) / 100;
        if (!t.closed) openValue[c] = Math.round(((openValue[c] ?? 0) + (t.amount || 0)) * 100) / 100;
      }
      const state: State = closed > 0 && open > 0 ? 'PART' : open > 0 ? 'OPEN' : 'DONE';
      return {
        reqNum: withoutAvMark(rows.find(t => !isAviationMarked(t.reqNum))?.reqNum || rows[0].reqNum || key),
        rows: rows.length, closed, open,
        refunds: rows.filter(t => (t.amount || 0) < 0).length,
        net, openValue,
        sources: [...new Set(rows.map(t => t.source).filter(Boolean))],
        office: classifyOffice(key),
        state,
        lastDate: rows.map(t => t.date || '').filter(Boolean).sort().pop() || '',
      };
    }).sort((a, b) =>
      RANK[a.state] - RANK[b.state]
      // Inside a group, the most outstanding rows first, then the most recent:
      // a request nobody has touched since March matters less than one from
      // last week with the same number of loose ends.
      || b.open - a.open
      || b.lastDate.localeCompare(a.lastDate)
      || a.reqNum.localeCompare(b.reqNum));
  }, [byRequest]);

  const shown = useMemo(
    () => selectRequests(all, only, office, search),
    [all, search, only, office]);

  const counts = useMemo(() => stateCounts(all, office, search), [all, office, search]);
  const officeCounts = useMemo(() => officeTabCounts(all, only, search), [all, only, search]);

  /** Whether the ledger has unfiled requests at all, so the tab does not
   *  appear and vanish as the other filters move. */
  const hasUnfiled = useMemo(() => all.some(r => !r.office), [all]);

  /** The list as it stands, filter and order included — what is on screen is
   *  what lands in the file. */
  const exportList = async () => {
    const XLSX = await xlsx();
    const ws = XLSX.utils.json_to_sheet(shown.map(r => ({
      'Request': r.reqNum,
      'State': STATE_STYLE[r.state].label,
      'Office': r.office ? OFFICE_LABEL[r.office as Exclude<Office, ''>] : '',
      'Rows': r.rows,
      'Closed': r.closed,
      'Not closed': r.open,
      'Refunds': r.refunds,
      'Outstanding': show(r.openValue),
      'Net': show(r.net),
      'Suppliers': r.sources.join(', '),
      'Last activity': r.lastDate,
    })));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Requests');
    XLSX.writeFile(wb, `${fileStem()}.xlsx`);
  };

  /** What the file is called, so a folder of them stays legible: the
   *  filter that produced it, not "Requests (3).xlsx". */
  const fileStem = () => {
    const state = only === 'ALL' ? '' : ` - ${TAB_LABEL[only].toLowerCase()}`;
    const where = office === 'ALL' ? '' : office === 'NONE' ? ' - unfiled'
      : ` - ${OFFICE_LABEL[office as Exclude<Office, ''>]}`;
    return `Requests${state}${where}`;
  };

  /**
   * A zip: one workbook per request, each holding that request's tickets.
   *
   * This used to be a single workbook with a tab per request, and a tab is
   * the better thing to READ. But this file is not read here — it is taken
   * apart and sent on, one request to whoever is chasing it, and you cannot
   * send somebody a tab. Handing operations a twenty-tab workbook to close
   * four tickets means every one of them receives the other nineteen
   * requests' figures as well.
   *
   * So the unit of the export is the unit of the errand. A summary stays at
   * the top level of the zip, for whoever opens the zip rather than the
   * files inside it.
   */
  const exportTickets = async () => {
    if (!shown.length) return;
    setBusy(true);
    try {
      const [XLSX, { zipSync }] = await Promise.all([xlsx(), import('fflate')]);
      const files: Record<string, Uint8Array> = {};
      const book = (ws: unknown, tab: string) => {
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, tab);
        return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
      };

      files['_Summary.xlsx'] = book(XLSX.utils.json_to_sheet(shown.map(r => ({
        'Request': r.reqNum,
        'State': STATE_STYLE[r.state].label,
        'Office': r.office ? OFFICE_LABEL[r.office as Exclude<Office, ''>] : '',
        'Tickets': r.rows,
        'Not closed': r.open,
        'Outstanding': show(r.openValue),
        'Suppliers': r.sources.join(', '),
        'Last activity': r.lastDate,
      }))), 'Summary');

      const taken = new Set<string>(['_SUMMARY.XLSX']);
      for (const r of shown) {
        const rows = byRequest.get(r.reqNum.toUpperCase()) ?? [];
        // Open rows first: this is sent to close them, and a sheet that
        // opens on eighty settled tickets buries the four that are not.
        const ordered = [...rows].sort((a, x) =>
          Number(a.closed) - Number(x.closed)
          || (a.date || '').localeCompare(x.date || '')
          || (a.ticketNo || '').localeCompare(x.ticketNo || ''));

        const ws = XLSX.utils.json_to_sheet(ordered.map(t => ({
          'Ticket': t.airlineCode && t.ticketNo
            ? `${t.airlineCode}-${t.ticketNo}` : t.ticketNo || '',
          'PNR': t.pnr || '',
          'Passenger': t.passengerName || '',
          'Route': t.route || '',
          'Date': t.date || '',
          'Type': t.transactionType || t.status || '',
          'Supplier': t.source || '',
          'Amount': t.amount ?? 0,
          'Currency': t.currency || '',
          'Closed': t.closed ? 'Closed' : 'Not closed',
        })));
        // The tab inside each file is still named for the request, so a
        // file that gets renamed on the way still says what it is.
        files[requestFileName(r.reqNum, taken)] =
          book(ws, sheetName(r.reqNum, new Set()));
      }

      // An .xlsx is a zip already, so its bytes do not compress again.
      // Storing them keeps the build instant on a hundred requests.
      const zipped = zipSync(files, { level: 0 });
      const url = URL.createObjectURL(
        new Blob([zipped as BlobPart], { type: 'application/zip' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${fileStem()} - tickets.zip`;
      a.click();
      // Revoked on the next tick: Safari has not started the download yet
      // when click() returns, and a revoked URL downloads nothing at all.
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } finally { setBusy(false); }
  };

  // One list of labels, so the tab and the file name can never disagree.
  const TABS = Object.entries(TAB_LABEL) as ['ALL' | State, string][];

  return (
    <div className="flex flex-col h-full bg-app">
      {openReq && (
        <RequestProfile reqNum={openReq} tickets={tickets} exchanges={exchanges} onUpdateClosed={!canCloseReq || canCloseReq(openReq) ? onUpdateClosed : undefined}
          onCloseMany={onCloseMany}
          onClose={() => setOpenReq(null)} />
      )}

      {/* Names what landed on the clipboard rather than only saying something
          did: two requests a row apart differ by one digit. */}
      {copied && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2
                        bg-slate-800 text-white px-4 py-2 rounded-lg shadow-lg
                        text-xs font-mono max-w-md">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span className="truncate">Copied <span className="font-bold">{copied}</span></span>
        </div>
      )}

      <div className="px-4 sm:px-6 py-4 space-y-3 shrink-0 bg-white border-b border-slate-200">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <PageTitle icon={<FolderOpen />} title="Requests"
            subtitle="Every request number, its tickets on every supplier, and how much of it is closed." />
          <div className="flex items-center gap-2">
            <button onClick={exportList}
              className="flex items-center gap-1.5 bg-white text-slate-600 text-xs font-bold
                         px-3 py-1.5 rounded border border-slate-200 hover:bg-slate-50">
              <Download className="w-3.5 h-3.5" /> Export list
            </button>
            <button onClick={exportTickets} disabled={busy || !shown.length}
              title={`A zip holding one file per request, with its tickets — ${shown.length} of them`}
              className="flex items-center gap-1.5 bg-blue-700 text-white text-xs font-bold
                         px-3 py-1.5 rounded hover:bg-blue-800 disabled:opacity-50">
              <Download className="w-3.5 h-3.5" />
              {busy ? 'Building…' : `Export ${shown.length} with tickets`}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input value={search} onChange={e => setSearch(e.target.value)}
              placeholder="Search a request or a supplier"
              className="bg-slate-50 border border-slate-200 rounded pl-8 pr-3 py-1.5 text-xs
                         w-64 focus:outline-none focus:ring-2 focus:ring-purple-500/20" />
          </div>
          {TABS.map(([k, label]) => (
            <button key={k} onClick={() => setOnly(k)}
              className={`text-mini font-bold uppercase px-2.5 py-1.5 rounded transition
                ${only === k
                  ? 'bg-slate-800 text-white'
                  : 'bg-slate-100 text-slate-500 hover:bg-slate-200'}`}>
              {label} <span className="opacity-80 dark:opacity-100">{counts[k]}</span>
            </button>
          ))}
        </div>

        {/* The office, on its own line rather than in among the states: they
            are two different questions and reading them as one row invites
            clicking one thinking it does the other. */}
        <div className="flex flex-wrap items-center gap-2">
          <Building2 className="w-3.5 h-3.5 text-slate-400" />
          {OFFICE_TABS.filter(([k]) => k !== 'NONE' || hasUnfiled).map(([k, label]) => (
            <button key={k} onClick={() => setOffice(k)}
              title={k === 'NONE'
                ? 'Req numbers that are not an office code — ADM, VOID, credit memos, names'
                : undefined}
              className={`text-mini font-bold uppercase px-2.5 py-1.5 rounded border transition
                ${office === k
                  ? 'bg-blue-700 text-white border-blue-700'
                  : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-50'}`}>
              {label} <span className="opacity-80 dark:opacity-100">{officeCounts[k]}</span>
            </button>
          ))}
        </div>

        {counts.PART > 0 && only !== 'PART' && (
          <button onClick={() => setOnly('PART')}
            className="w-full text-left bg-amber-50 border border-amber-300 rounded-lg px-4 py-2.5
                       flex items-start gap-2.5 hover:bg-amber-100 transition">
            <AlertTriangle className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
            <span className="text-xs text-amber-900">
              <b>{counts.PART} request{counts.PART === 1 ? '' : 's'} part closed.</b>{' '}
              Some of their rows are finished and some are not — the one state no other
              screen shows. They are listed first. Click to see only those.
            </span>
          </button>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-auto p-4">
        {shown.length === 0 ? (
          <p className="text-xs text-slate-400 italic text-center py-10">
            No request matches
            {office !== 'ALL' && <> in {office === 'NONE' ? 'the unfiled group'
              : OFFICE_LABEL[office as Exclude<Office, ''>]}</>}.
          </p>
        ) : (<>
          {/* A phone: a card per request, the money in view. The table is
              880px wide and kept Outstanding and Net off a 375px screen. */}
          <div className="sm:hidden space-y-2">
            {shown.map(r => (
              <button key={r.reqNum} type="button" onClick={() => setOpenReq(r.reqNum)}
                className={`w-full text-left bg-white border border-slate-200 rounded-lg px-3 py-2.5 ${STATE_STYLE[r.state].row}`}>
                <div className="flex items-center gap-2">
                  <FolderOpen className="w-4 h-4 text-purple-400 shrink-0" />
                  <span className="font-mono font-bold text-[13px] text-purple-700">{r.reqNum}</span>
                  <span className={`ml-auto ${STATE_STYLE[r.state].chip}`}>
                    {STATE_STYLE[r.state].text}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 mt-1.5 text-xs text-slate-500">
                  {r.office && <span>{OFFICE_LABEL[r.office as Exclude<Office, ''>]}</span>}
                  <span>{r.rows} rows</span>
                  {r.open > 0 && <span className="font-bold text-orange-600">{r.open} not closed</span>}
                  <span className="font-mono">{r.lastDate || 'no date'}</span>
                </div>
                <div className="flex items-baseline gap-3 mt-1.5 font-mono">
                  <span className="text-[13px] font-bold text-slate-800">{show(r.net)}</span>
                  {r.open > 0 && <span className="text-xs text-orange-600">open {show(r.openValue)}</span>}
                </div>
                <div className="text-mini text-slate-400 mt-1 truncate">{r.sources.join(', ')}</div>
              </button>
            ))}
          </div>
          <div className="hidden sm:block bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="overflow-x-auto table-scroll">
              <table className="data-table text-left min-w-[880px]">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-micro uppercase
                                 tracking-wider text-slate-400">
                    <th className="px-3 py-2">Request</th>
                    <th className="px-3 py-2">State</th>
                    <th className="px-3 py-2">Office</th>
                    <th className="px-3 py-2 text-right">Rows</th>
                    <th className="px-3 py-2 text-right">Not closed</th>
                    <th className="px-3 py-2 text-right">Outstanding</th>
                    <th className="px-3 py-2 text-right">Net</th>
                    <th className="px-3 py-2">Suppliers</th>
                    <th className="px-3 py-2">Last activity</th>
                  </tr>
                </thead>
                <tbody className="text-xs font-mono">
                  {shown.map(r => (
                    <tr key={r.reqNum}
                        onClick={() => setOpenReq(r.reqNum)}
                        className={`border-b border-slate-100 cursor-pointer hover:bg-purple-50
                                    ${STATE_STYLE[r.state].row}`}>
                      <td className="px-3 py-2 font-bold text-purple-700 whitespace-nowrap">
                        <button type="button"
                          onClick={e => copyReq(e, r.reqNum)}
                          title={`Copy ${r.reqNum} — click anywhere else on the row to open it`}
                          className="group flex items-center gap-1.5 font-bold text-purple-700
                                     rounded px-1 -mx-1 hover:bg-purple-100 transition-colors">
                          <FolderOpen className="w-3.5 h-3.5 text-purple-400 shrink-0
                                                 group-hover:hidden" />
                          <Copy className="w-3.5 h-3.5 text-purple-500 shrink-0 hidden
                                           group-hover:block" />
                          {r.reqNum}
                        </button>
                      </td>
                      <td className="px-3 py-2">
                        <span className={`font-sans ${STATE_STYLE[r.state].chip}`}>
                          {r.state === 'PART' && <AlertTriangle className="w-2.5 h-2.5" />}
                          {r.state === 'DONE' && <CheckCircle2 className="w-2.5 h-2.5" />}
                          {r.state === 'OPEN' && <Circle className="w-2.5 h-2.5" />}
                          {STATE_STYLE[r.state].text}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-mini text-slate-500 whitespace-nowrap">
                        {r.office ? (
                          <span className="flex items-center gap-1">
                            <Building2 className="w-3 h-3 text-slate-400" />
                            {OFFICE_LABEL[r.office as Exclude<Office, ''>]}
                          </span>
                        ) : <span className="text-slate-400">—</span>}
                      </td>
                      <td className="px-3 py-2 text-right text-slate-600">{r.rows}</td>
                      <td className={`px-3 py-2 text-right font-bold
                        ${r.open ? 'text-orange-600' : 'text-slate-400'}`}>
                        {r.open || '—'}
                      </td>
                      <td className="px-3 py-2 text-right text-mini text-slate-600 whitespace-nowrap">
                        {r.open ? show(r.openValue) : <span className="text-slate-400">—</span>}
                      </td>
                      <td className="px-3 py-2 text-right text-mini text-slate-700 whitespace-nowrap">
                        {show(r.net)}
                      </td>
                      <td className="px-3 py-2 text-mini text-slate-500 max-w-[180px] truncate">
                        {r.sources.join(', ')}
                      </td>
                      <td className="px-3 py-2 text-mini text-slate-400 whitespace-nowrap">
                        {r.lastDate || <span className="text-red-400">no date</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>)}
      </div>

      <div className="px-4 py-2 bg-white border-t border-slate-200 shrink-0 text-mini
                      font-mono text-slate-500 flex flex-wrap gap-x-3 gap-y-1">
        <span>
          {shown.length} of {all.length} requests
          {office !== 'ALL' && ` · ${office === 'NONE' ? 'no office'
            : OFFICE_LABEL[office as Exclude<Office, ''>]}`}
        </span>
        <span className="text-slate-400">|</span>
        <span className="text-amber-700">{counts.PART} part closed</span>
        <span className="text-orange-600">· {counts.OPEN} not closed</span>
        <span className="text-emerald-600">· {counts.DONE} closed</span>
        <span className="text-slate-400 hidden sm:inline">|</span>
        <span className="text-slate-400 hidden sm:inline">
          click a row to open it · click the request number to copy it
        </span>
      </div>
    </div>
  );
};

export default Requests;
