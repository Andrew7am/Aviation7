import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { StatusBadge, badgeClass, ticketStatus } from './ui/StatusBadge';
import { PageHeader, PageTitle } from './ui/PageHeader';
import { Ticket } from '../types';
import { Search, Download, Filter, Replace, CheckCircle2, Circle, Calendar, X, ChevronDown, FolderOpen, Copy } from 'lucide-react';
import { writeClipboard } from '../utils/clipboard';
import { ticketLine, ticketLines, copyableTickets } from '../core/helpers/ticketClipboard';
import { ticketCurrency, byCurrencyOrder, vendorCurrency } from '../core/helpers/sourceCurrency';
import { totalsByVendor } from '../core/helpers/vendorTotals';
import { unconfirmed } from '../core/helpers/supplierProof';
import { RequestProfile } from './RequestProfile';

/**
 * The spreadsheet writer, fetched the first time something is exported.
 *
 * xlsx is a few hundred kilobytes and it is only ever reached by pressing a
 * button. Imported at the top of the file it rode into the first page load
 * of every session, including the ones where nobody exports anything.
 */
const xlsx = () => import('xlsx');

import { costMatches } from '../core/helpers/costMatch';
import { ticketMatchKey, matchesSearch } from '../core/helpers/ticketIdentity';
import { classifyTravel, TRAVEL_LABEL, type TravelScope } from '../core/helpers/travelScope';
import { extractRoute } from '../core/helpers/extractRoute';
import { missingDate, displayDate } from '../core/helpers/missingDate';
import { chainIndex, chainOf, isReissue } from '../core/helpers/ticketChain';
import { CABIN_LABEL, type Cabin } from '../core/helpers/cabinClass';
import { classifyOffice, OFFICE_LABEL, type Office } from '../core/helpers/reqOffice';
import { Ban } from 'lucide-react';
import { airlineName, airlineIata } from '../core/config/airlines';
import { endOfMonth, monthLabel, monthsIn, selectedMonth } from '../core/helpers/period';

interface TicketTableProps {
  tickets: Ticket[];
  title: string;
  /** The menu's icon for the screen this list is, beside its title. */
  icon?: React.ReactNode;
  /** What the search box starts with - the ticket picked in the menu's search. */
  initialSearch?: string;
  defaultFilter?: 'ALL' | 'NEED_REQ' | 'DUPLICATE' | 'ADJUSTED' | 'NO_DATE' | 'CHANGED' | 'UNCONFIRMED' | 'VOIDS' | 'FREE_REISSUE' | 'SPLIT_REQ' | 'REFUNDS';
  /** Opens the table already narrowed to a closure state, so a view can be
   *  "the outstanding list" without the user having to find the dropdown. */
  defaultClosed?: 'ALL' | 'CLOSED' | 'NOT_CLOSED';
  /**
   * The cancelled documents, listed among the tickets as rows of their own.
   *
   * They are still not in the ledger: a void is in no balance and no
   * request, so its row is read-only, carries 0.00, and stays out of every
   * total, count and bulk action on screen - those are all worked off the
   * ledger rows alone. The team asked to see them in the list all the same:
   * a ticket missing from it reads as never issued, when it was issued and
   * cancelled.
   */
  voids?: { id?: string; ticketNo: string; pnr?: string; passengerName?: string; date: string; period?: string;
            source?: string; airlineCode?: string; currency?: string; reportName?: string }[];
  /**
   * Tickets whose money moved after they were closed, keyed by ticket id.
   *
   * Closing means the figure was settled with the client, so a change
   * afterwards is one the client has not seen. Sometimes it is right —
   * the supplier's statement bills ten riyals the ledger lacked — but it
   * should never happen without anybody noticing, and it has been.
   */
  afterClose?: Map<string, { closedAt: string; changes: { at: string; detail: string; by: string }[] }>;
  /** Reissues — which document replaced which — so a refund of a reissue
   *  can say what the original was. */
  exchanges?: { ticketNo: string; replacedTicket: string; fee?: number | null }[];
  /** The company a ticket was issued for (the team's Airtable) - a column,
   *  a filter and a search term when given. */
  companyOf?: (t: Ticket) => string;
  onDelete?: (id: string) => void;
  onUpdateReqNum?: (id: string, reqNum: string) => void;
  onUpdateTicket?: (id: string, patch: Partial<Ticket>) => void;
  onBulkUpdateReqNum?: (findVal: string, replaceVal: string, ids: string[]) => Promise<void>;
  onUpdateClosed?: (id: string, closed: boolean) => void;
  onBulkUpdateClosed?: (ids: string[], closed: boolean) => Promise<void>;
  /** Which tickets the close/reopen controls are offered on. Absent: every
   *  one (an admin). An account allowed one office only gets its tickets. */
  canClose?: (t: Ticket) => boolean;
}

type EditableField = 'reqNum' | 'passengerName' | 'amount' | 'pnr' | 'route' | 'cabinClass' | 'date'
  | 'adjustment';

/**
 * A document the vendor issued, by its own numbering.
 *
 * The five families the vendors actually use — an invoice, a refund document,
 * a receipt voucher, a debit memo, a note — in both the dashed form NSA writes
 * (INV-25-12-3761) and the compact one Ibtekar writes (INV261658).
 *
 * The trailing digits matter. Several carriers' booking references begin with
 * these same letters — RBDBU8, RMYM5F — and requiring the rest to be digits is
 * what keeps a PNR out of a column that claims to hold invoice numbers.
 */
const VENDOR_DOC = /^(INV|RFD|RV|DMA|DN)-?\d[\d-]*(_[A-Z])?$/i;

/**
 * The A/L filter: one airline or several, "065 235" or "065, 235, SV". A
 * ticket shows when any of them is its airline. A number matches the code as
 * before (part of it, so "06" still finds 065) or as spoken, "65" for 065; two
 * letters match the carrier's IATA code, "SV" for 065.
 */
export function airlineFilterMatches(filter: string, code: string | undefined | null): boolean {
  const tokens = filter.split(/[\s,;/|+]+/).map(x => x.trim().toUpperCase()).filter(Boolean);
  if (!tokens.length) return true;
  const c = (code || '').trim().toUpperCase();
  if (!c) return false;
  const iata = airlineIata(c).toUpperCase();
  return tokens.some(tk => /^\d+$/.test(tk)
    ? c.includes(tk) || c === tk.padStart(3, '0')
    : tk === iata || c.includes(tk));
}

/**
 * An airline's ADM passed on by a supplier, filed by the memo's own number:
 * "ADM 6015705384". NSA's statement names neither the memo nor the ticket, so
 * these rows sit under a NOREF placeholder and the memo number is the only
 * thing anyone holding the ADM can search by. One memo over several tickets
 * names them after it: "ADM 6015705384 (157-5066192122 / 5066192123)".
 */
const ADM_DOC = /^ADM[-\s]?\d{9,10}(\s+\(.+\))?$/i;

/**
 * Ibtekar's ZATCA e-invoices carry no prefix at all: the document's own number
 * field reads "Invoice NO 1559", and its footer "InvoNO: 1559". Four bare
 * digits, which is narrow enough not to catch a PNR — those are five or six
 * characters and carry letters — or a ticket serial, which is ten.
 */
const ZATCA_DOC = /^\d{4}$/;

/**
 * The vendor's reference, when the row carries a real one.
 *
 * The stored column has been a dumping ground: importers have written the req
 * num back into it, the PNR, a BSP billing period, even the words "need req".
 * Of 5,586 rows only 39 held an actual vendor document number, so printing the
 * column raw produced a list of request numbers under a heading promising
 * invoices — the same figure already sitting in the next column along.
 *
 * Nothing is deleted; the stored value stays for anyone who needs it. This
 * decides only what the column claims to be showing.
 */
export { reqTokensOf } from '../core/helpers/reqTokens';
import { reqTokensOf } from '../core/helpers/reqTokens';
import { PaidBy } from './ui/PaidBy';

export function vendorRef(t: { vendorReference?: string }): string {
  const v = (t.vendorReference ?? '').trim();
  return VENDOR_DOC.test(v) || ZATCA_DOC.test(v) || ADM_DOC.test(v) ? v : '';
}

/**
 * The figure moved after it was settled with the client.
 *
 * A button, not a span. A span inside the amount cell took the click with
 * it: into the cell's copy handler, so the figure went to the clipboard, or
 * into the amount editor beside it, so pressing the badge to read it opened
 * the price for editing instead. A button is skipped by both, and it is the
 * right element for "press to see what happened".
 */
const ChangedBadge: React.FC<{
  history: { closedAt: string; changes: { at: string; detail: string; by: string }[] };
}> = ({ history }) => {
  const [open, setOpen] = useState(false);
  const when = (s: string) => s.slice(0, 16).replace('T', ' ');
  return (
    <span className="relative inline-block align-middle">
      <button type="button"
        onClick={e => { e.stopPropagation(); setOpen(o => !o); }}
        onBlur={() => setOpen(false)}
        title="Changed after it was closed — press to see what changed"
        className="ml-1 bg-orange-100 text-orange-700 border border-orange-300 text-micro
                   font-bold px-1 rounded hover:bg-orange-200">
        CHANGED{history.changes.length > 1 ? ` ${history.changes.length}` : ''}
      </button>
      {open && (
        <span className="absolute right-0 top-full mt-1 z-30 w-80 bg-white border border-slate-200
                         rounded-lg shadow-lg p-3 text-left font-sans block">
          <span className="block text-mini font-bold text-slate-700">
            Closed {when(history.closedAt)}, then changed:
          </span>
          {history.changes.map((c, i) => (
            <span key={i} className="block mt-1.5 text-mini leading-snug">
              <span className="font-mono text-slate-500">{when(c.at)}</span>
              <span className="block font-mono text-slate-800">{c.detail}</span>
              <span className="block text-slate-400">{c.by}</span>
            </span>
          ))}
        </span>
      )}
    </span>
  );
};

type SortKey =
  | 'serial' | 'airlineCode' | 'ticketNo' | 'source' | 'status' | 'date'
  | 'route' | 'travel' | 'cabin' | 'totalDoc' | 'commission' | 'amount'
  | 'currency' | 'pnr' | 'passengerName' | 'reqNum' | 'vendorReference' | 'closed'
  | 'adjustment'
  | null;

/** Cabins sort by where they sit on the aircraft, not alphabetically — First
 *  above Business above Economy is the order anyone means by "sort by cabin",
 *  and A-before-B would put Business above First. */
const CABIN_ORDER: Record<string, number> = {
  FIRST: 0, BUSINESS: 1, PREMIUM_ECONOMY: 2, ECONOMY: 3,
};

/** Comparable value for a sort key, or null when the row has nothing to sort
 *  by. Amount sorts on the SIGNED value so refunds group at one end rather
 *  than interleaving with issues of a similar size. Dates are ISO strings,
 *  so a plain string compare is already chronological.
 *
 *  Every column on screen is here. A column that shows something derived
 *  rather than stored — Travel from the route, Cabin from its class — sorts on
 *  what the eye sees, not on the field behind it. */
function sortValue(t: Ticket, key: Exclude<SortKey, null>): number | string | null {
  switch (key) {
    case 'serial':        return t.serial ?? null;
    case 'airlineCode':   return t.airlineCode || null;
    case 'ticketNo':      return t.ticketNo || null;
    case 'source':        return t.source || null;
    case 'status':        return t.status || null;
    case 'date':          return t.date || null;
    case 'route':         return t.route || null;
    case 'travel':        return classifyTravel(t.route) || null;
    case 'cabin':         return t.cabinClass ? (CABIN_ORDER[t.cabinClass] ?? 9) : null;
    // Zero is a real fare and a real commission — a ticket issued at no charge,
    // a sale that earned nothing — so they sort as zero rather than sinking to
    // the bottom with the rows that never had the column at all.
    case 'totalDoc':      return t.totalDoc ?? null;
    case 'commission':    return t.commission ?? null;
    case 'amount':        return t.amount ?? null;
    // Null, not 0: a row with no adjustment has not been found to have none,
    // it has not been looked at. It sorts to the end rather than among the
    // settled ones.
    case 'adjustment':    return t.adjustment ?? null;
    case 'currency':      return ticketCurrency(t) || null;
    case 'pnr':           return t.pnr || null;
    case 'passengerName': return t.passengerName || null;
    case 'reqNum':        return t.reqNum || null;
    case 'vendorReference': return vendorRef(t) || null;
    // Not Closed first when ascending: the outstanding ones are what anyone
    // sorting this column is looking for.
    case 'closed':        return t.closed ? 1 : 0;
  }
}

/** Closed / Not Closed is a follow-up state on the AGENCY's side — has this
 *  document been reconciled and finalised with the client — so it applies to
 *  every ticket regardless of which vendor issued it. It used to be offered
 *  for four vendors only, which left the rest with a dash and no way to track
 *  the same workflow. The `closed` column has always existed for every row. */

const SOURCE_COLORS: Record<string, string> = {
  'flyadeal ksa': 'bg-orange-100 text-orange-700',
  'flyadeal dxb': 'bg-amber-100 text-amber-700',
  'flynas': 'bg-green-100 text-green-700',
  'flydubai': 'bg-sky-100 text-sky-700',
  'airarabia': 'bg-rose-100 text-rose-700',
  'air arabia': 'bg-rose-100 text-rose-700',
  'iata': 'bg-indigo-100 text-indigo-700',
  'rts': 'bg-emerald-100 text-emerald-700',
  'ibtekar': 'bg-purple-100 text-purple-700',
  'gold medal': 'bg-yellow-100 text-yellow-700',
  'riyadh air': 'bg-violet-100 text-violet-700',
  'turkish': 'bg-red-100 text-red-700',
};


function getSourceColor(source: string) {
  const s = source.toLowerCase();
  for (const [key, val] of Object.entries(SOURCE_COLORS)) {
    if (s.includes(key)) return val;
  }
  return 'bg-slate-100 text-slate-700';
}

/**
 * A hand-typed date, checked before it is believed.
 *
 * A date picker still hands back whatever was typed into it, and a date is
 * not an ordinary field: the whole ledger is cut by it. A row dated 2062
 * would sit outside every period forever, foot nowhere, and never be looked
 * at again - the same silence the missing date caused, wearing a number.
 *
 * So three things have to hold: the shape, the day actually existing (31
 * February parses and then quietly becomes 3 March), and the year being one
 * the agency has traded in. Returns the date when all three do, and empty
 * when any does not, so the caller has nothing ambiguous to act on.
 */
export function validDateEntry(raw: string): string {
  const iso = (raw || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) return '';
  if (iso < '2024-01-01' || iso > '2027-12-31') return '';
  return iso;
}


/**
 * A total that can be clicked to copy.
 *
 * The number copied is the PLAIN one — "5295441.46", not "5,295,441.46" — so
 * it pastes into a spreadsheet or an invoice as a value rather than as text a
 * locale has to re-interpret. The separators are only there to be read.
 *
 * navigator.clipboard needs a secure context, which production has and a plain
 * http origin does not, so a failure falls back to the old textarea trick and
 * then says so instead of silently doing nothing.
 */
const CopyableAmount: React.FC<{
  label: string;
  value: number;
  fmt: (n: number) => string;
}> = ({ label, value, fmt }) => {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');

  useEffect(() => {
    if (state === 'idle') return;
    const t = setTimeout(() => setState('idle'), 1500);
    return () => clearTimeout(t);
  }, [state]);

  const copy = async () => {
    setState(await writeClipboard(value.toFixed(2)) ? 'copied' : 'failed');
  };

  return (
    <button
      type="button"
      onClick={copy}
      title={`Click to copy ${value.toFixed(2)}`}
      className={`font-mono rounded px-1 -mx-1 transition-colors hover:bg-slate-200 ${
        state === 'copied' ? 'text-emerald-600 font-bold'
        : state === 'failed' ? 'text-red-600 font-bold'
        : value < 0 ? 'text-red-600 font-bold' : 'text-slate-600'
      }`}
    >
      {state === 'copied' ? `${label}: copied`
       : state === 'failed' ? `${label}: press Ctrl+C`
       : `${label}: ${fmt(value)}`}
    </button>
  );
};

/** The itinerary's verdict as text, blank when the route says nothing. */
const travelText = (route?: string): string => {
  const s = classifyTravel(route);
  return s ? TRAVEL_LABEL[s] : '';
};

/** The cabin as text for a spreadsheet: the reading when there is one, and
 *  otherwise the wording the source used, so nothing is exported as blank that
 *  the source actually said something about. */
const cabinText = (t: Ticket): string =>
  t.cabinClass ? (CABIN_LABEL[t.cabinClass as Exclude<Cabin, ''>] ?? t.cabinClass) : (t.cabinRaw || '');

/** Domestic / International, or an em-dash when there is no route to read. */
const TravelBadge: React.FC<{ route?: string }> = ({ route }) => {
  const scope = classifyTravel(route);
  if (!scope) return <span className="text-slate-400 text-micro">—</span>;
  return (
    <span className={`px-1.5 py-0.5 rounded text-micro font-bold whitespace-nowrap ${
      scope === 'DOMESTIC' ? 'bg-teal-100 text-teal-700' : 'bg-blue-100 text-blue-700'
    }`}>
      {TRAVEL_LABEL[scope]}
    </span>
  );
};

/**
 * The cabin the ticket was sold in.
 *
 * Hovering shows what the source actually called it, which is often longer
 * than the badge — "Economy; Business" for a journey that ran through both, or
 * "Business Elite" for a name the airline invented. The badge shows the cabin;
 * the tooltip shows the wording it was read from.
 */
const CABIN_STYLE: Record<string, string> = {
  FIRST:           'bg-purple-100 text-purple-700',
  BUSINESS:        'bg-blue-100 text-blue-700',
  PREMIUM_ECONOMY: 'bg-teal-100 text-teal-700',
  ECONOMY:         'bg-slate-100 text-slate-600',
};

const CabinBadge: React.FC<{ cabin?: string; raw?: string }> = ({ cabin, raw }) => {
  if (!cabin) {
    // A cabin name the reader could not place still gets shown, greyed, rather
    // than reduced to an em-dash as if the source had said nothing.
    return raw
      ? <span className="px-1.5 py-0.5 rounded text-micro bg-amber-50 text-amber-700 whitespace-nowrap"
              title={`Not recognised as a cabin: ${raw}`}>{raw}</span>
      : <span className="text-slate-400 text-micro">—</span>;
  }
  const label = CABIN_LABEL[cabin as Exclude<Cabin, ''>] ?? cabin;
  return (
    <span className={`px-1.5 py-0.5 rounded text-micro font-bold whitespace-nowrap ${
      CABIN_STYLE[cabin] ?? 'bg-slate-100 text-slate-600'}`}
      title={raw && raw.toLowerCase() !== label.toLowerCase() ? `Source: ${raw}` : label}>
      {label}
    </span>
  );
};

/**
 * A cancelled document, listed among the tickets. Read-only and greyed: it
 * is in no balance and no request, so nothing on it opens an editor and it
 * has no closure state to flip.
 */
const VoidLine: React.FC<{ ticket: Ticket; withDelete: boolean; withCompany?: boolean }> = ({ ticket, withDelete, withCompany }) => {
  const dash = <span className="text-slate-400">—</span>;
  return (
    <tr className="border-b border-slate-100 bg-slate-50/70 text-slate-400"
        title="Voided at the supplier - not in the ledger, no balance or total counts it. Kept on the Voids screen.">
      <td className="px-3 py-2">{dash}</td>
      <td className="px-3 py-2 text-center">
        {ticket.airlineCode
          ? <span className="font-mono font-black text-xs bg-slate-100 px-1.5 py-0.5 rounded">{ticket.airlineCode}</span>
          : dash}
      </td>
      <td className="px-3 py-2 font-bold select-all whitespace-nowrap line-through decoration-slate-300">{ticket.ticketNo}</td>
      <td className="px-3 py-2">
        <span className={`px-1.5 py-0.5 rounded text-micro font-sans font-bold uppercase opacity-60 ${getSourceColor(ticket.source || '')}`}>
          {ticket.source || 'UNKNOWN'}
        </span>
      </td>
      <td className="px-3 py-2">
        <span className="px-1.5 py-0.5 rounded text-micro font-bold bg-slate-200 text-slate-600">VOID</span>
      </td>
      <td className="px-3 py-2 whitespace-nowrap">{ticket.date || dash}</td>
      <td className="px-3 py-2">{dash}</td>
      <td className="px-3 py-2">{dash}</td>
      <td className="px-3 py-2">{dash}</td>
      <td className="px-3 py-2">{dash}</td>
      <td className="px-3 py-2">{dash}</td>
      <td className="px-3 py-2 font-bold">0.00</td>
      <td className="px-3 py-2">{dash}</td>
      <td className="px-3 py-2 text-micro font-bold">{ticket.currency || ''}</td>
      <td className="px-3 py-2">{ticket.pnr || dash}</td>
      <td className="px-3 py-2 max-w-[140px]"><span className="block truncate">{ticket.passengerName || dash}</span></td>
      <td className="px-3 py-2">{dash}</td>
      {withCompany && <td className="px-3 py-2">{dash}</td>}
      <td className="px-3 py-2 font-mono text-mini whitespace-nowrap">{ticket.vendorReference || dash}</td>
      <td className="px-3 py-2 font-bold text-micro">VOIDED</td>
      <td className="px-3 py-2">{dash}</td>
      {withDelete && <td className="px-3 py-2" />}
    </tr>
  );
};

type TicketKind = 'ISSUE' | 'REISSUE' | 'REFUND' | 'EMD' | 'MEMO' | 'VOID' | 'TOPUP';
const KIND_ORDER: TicketKind[] = ['ISSUE', 'REISSUE', 'REFUND', 'EMD', 'MEMO', 'VOID', 'TOPUP'];
const KIND_LABEL: Record<TicketKind, string> = {
  ISSUE: 'Issue', REISSUE: 'Reissue', REFUND: 'Refund', EMD: 'EMD', MEMO: 'ADM / ACM', VOID: 'Void', TOPUP: 'Top-up',
};

export const TicketTable: React.FC<TicketTableProps> = ({
  tickets, title, icon, initialSearch = '', defaultFilter = 'ALL', defaultClosed = 'ALL', voids = [], afterClose, exchanges = [], companyOf, onDelete, onUpdateReqNum, onUpdateTicket, onBulkUpdateReqNum, onUpdateClosed, onBulkUpdateClosed, canClose,
}) => {
  const [searchTerm, setSearchTerm]     = useState(initialSearch);
  const chainIdx = useMemo(() => chainIndex(exchanges), [exchanges]);
  const [filterMode, setFilterMode] =
    useState<'ALL' | 'NEED_REQ' | 'DUPLICATE' | 'ADJUSTED' | 'NO_DATE' | 'CHANGED' | 'UNCONFIRMED' | 'VOIDS' | 'FREE_REISSUE' | 'SPLIT_REQ' | 'REFUNDS'>(defaultFilter);
  // Vendors are multi-select: comparing NSA against IATA, or a handful of
  // portals at once, is the normal reconciliation question. Empty = every
  // vendor, so the filter starts out of the way.
  const [sourceSel, setSourceSel]       = useState<string[]>([]);
  const [showSources, setShowSources]   = useState(false);
  const [dateFrom, setDateFrom]         = useState('');
  const [dateTo, setDateTo]             = useState('');
  const [closedFilter, setClosedFilter] = useState<'ALL' | 'CLOSED' | 'NOT_CLOSED'>(defaultClosed);
  const [travelFilter, setTravelFilter] = useState<'ALL' | TravelScope>('ALL');
  const [cabinFilter, setCabinFilter]   = useState<string>('ALL');
  /** What kind of document a row is: an issue, a reissue, a refund... */
  const [typeFilter, setTypeFilter]     = useState<'ALL' | TicketKind>('ALL');
  /** Which office raised the request, read off the req number's prefix. */
  const [officeFilter, setOfficeFilter] = useState<string>('ALL');
  /** Whose ticket: a company from the team's Airtable, or NONE for the ones nothing names. */
  const [companyFilter, setCompanyFilter] = useState<string>('ALL');
  const companies = useMemo(() => companyOf
    ? [...new Set(tickets.map(t => companyOf(t)).filter(Boolean))].sort() : [], [tickets, companyOf]);
  const [filterTicket, setFilterTicket] = useState('');
  const [filterAL, setFilterAL]         = useState('');
  const [filterPax, setFilterPax]       = useState('');
  const [filterPNR, setFilterPNR]       = useState('');
  /** A cost to find: an exact figure, a whole number, or a range (costMatch.ts). */
  const [filterCost, setFilterCost]     = useState('');
  const [showColFilters, setShowColFilters] = useState(false);
  /** On a phone the filters fold behind one button: seven rows of them
   *  filled the first screen, and not one ticket showed until you scrolled. */
  const [mobileFilters, setMobileFilters] = useState(false);
  const [showFindReplace, setShowFindReplace] = useState(false);
  const [findVal, setFindVal]           = useState('');
  const [replaceVal, setReplaceVal]     = useState('');
  const [frBusy, setFrBusy]            = useState(false);
  const [bulkClosedBusy, setBulkClosedBusy] = useState(false);
  const [editingCell, setEditingCell]   = useState<{ id: string; field: EditableField } | null>(null);
  const [editValue, setEditValue]       = useState('');
  const [sortKey, setSortKey]           = useState<SortKey>(null);
  const [sortDir, setSortDir]           = useState<'asc' | 'desc'>('asc');
  const [page, setPage]                 = useState(0);
  const PAGE_SIZE = 100;

  const fmt = (n: number) =>
    n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const sources = useMemo(
    () => Array.from(new Set(tickets.map(t => t.source).filter(Boolean))).sort(),
    [tickets]
  );
  /* The vendor list in two halves, riyals and dirhams (the user, 26 Nov
     2026): each vendor bills in one currency. Airline Website is listed with
     the dirhams (the user, 20 Dec 2026). */
  const sourceGroups = useMemo(() => {
    const by = new Map<string, string[]>();
    for (const s of sources) {
      // An airline's own site sits with the dirham vendors: what it charged
      // in a foreign currency goes into the books in dirhams (the user, 20 Dec 2026).
      const c = vendorCurrency(s) ?? 'AED';
      by.set(c, [...(by.get(c) ?? []), s]);
    }
    return [...by].sort((a, b) => (a[0] === 'OWN' ? 1 : b[0] === 'OWN' ? -1 : byCurrencyOrder(a[0], b[0])))
      .map(([cur, list]) => ({ cur, label: cur === 'OWN' ? 'Own currency' : cur, list }));
  }, [sources]);

  /** Months present in the data, newest first — the quick-pick for "show me
   *  April". */
  const months = useMemo(() => monthsIn(tickets.map(t => t.date)), [tickets]);

  const monthSel = selectedMonth(dateFrom, dateTo);

  const pickMonth = (m: string) => {
    if (!m) { setDateFrom(''); setDateTo(''); return; }
    setDateFrom(`${m}-01`);
    setDateTo(endOfMonth(m));
  };

  const toggleSource = (s: string) =>
    setSourceSel(cur => cur.includes(s) ? cur.filter(x => x !== s) : [...cur, s]);

  // Close the vendor popover on an outside click, so it behaves like a menu.
  const srcRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!showSources) return;
    const onDown = (e: MouseEvent) => {
      if (srcRef.current && !srcRef.current.contains(e.target as Node)) setShowSources(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [showSources]);

  /** A reissue at no charge: 0.00 because the fare is on the ticket it
   *  replaced. Read off the transaction type, or off the reissue register -
   *  the ones imported before the type was kept say ISSUE. */
  /** A ticket sold on one request and refunded on another - 5513427844,
   *  sold under KSAML2325, refunded under KSAFM2466. Said on both rows: what
   *  the other half is filed under. Request markers (REFUND, ACM) are not
   *  requests. */
  const splitReq = useMemo(() => {
    const isReq = (k: string) => /^[A-Z]{2,6}\d{2,6}$/.test(k);
    const parts = (r: string) => (r || '').toUpperCase().split(/[\s,/;|+&-]+/).filter(isReq);
    const by = new Map<string, { sale: Set<string>; refund: Set<string> }>();
    for (const t of tickets) {
      if ((t.status || '').toUpperCase() === 'FUND') continue;
      const refund = (t.amount || 0) < 0;
      const k = ticketMatchKey(refund ? (t.relatedTicket || t.ticketNo || '') : (t.ticketNo || ''));
      if (!/^\d{10}$/.test(k)) continue;
      const e = by.get(k) ?? { sale: new Set<string>(), refund: new Set<string>() };
      for (const q of parts(t.reqNum || '')) (refund ? e.refund : e.sale).add(q);
      by.set(k, e);
    }
    const out = new Map<string, { sale: string; refund: string }>();
    for (const [k, e] of by)
      if (e.sale.size && e.refund.size && ![...e.refund].some(q => e.sale.has(q)))
        out.set(k, { sale: [...e.sale].join(', '), refund: [...e.refund].join(', ') });
    return out;
  }, [tickets]);
  const splitOf = useCallback((t: Ticket) =>
    splitReq.get(ticketMatchKey((t.amount || 0) < 0 ? (t.relatedTicket || t.ticketNo || '') : (t.ticketNo || ''))), [splitReq]);

  const isFreeReissue = useCallback((t: Ticket) =>
    !t.amount && !/^(VOID|FUND|EMDS?)$/i.test(t.status || '')
    && ((t.transactionType || '').toUpperCase() === 'REISSUE'
        || chainOf((t.ticketNo || '').replace(/\D/g, '').slice(-10), chainIdx).position > 0),
  [chainIdx]);

  /** The kind of document a row is. */
  const kindOf = useCallback((t: Ticket): TicketKind => {
    if (t.id.startsWith('void:')) return 'VOID';
    const st = (t.status || '').toUpperCase();
    if (st === 'FUND') return 'TOPUP';
    if (/^(REFUND|RFND)$/.test(st)) return 'REFUND';
    if (/^EMDS?$/.test(st)) return 'EMD';
    if (/^(ADM|ACM)$/.test(st)) return 'MEMO';
    if (/^(VOID|CANN|CANX|RFNX)$/.test(st)) return 'VOID';
    return isReissue(t, chainIdx) ? 'REISSUE' : 'ISSUE';
  }, [chainIdx]);

  /** The status as it is read: a reissue says so, though it is stored ISSUE. */
  const statusOf = useCallback((t: Ticket) => kindOf(t) === 'REISSUE' ? 'REISSUE' : t.status || '', [kindOf]);

  /** Every request number the ledger holds, as whole tokens. */
  /* "SA 993" and "SA993" are one request, in the field and in the search box. */
  const reqTokensSpaced = (req: string) => reqTokensOf((req || '').replace(/([A-Za-z])\s+(\d)/g, '$1$2'));
  const reqTokens = useMemo(() => new Set(tickets.flatMap(t => reqTokensSpaced(t.reqNum || ''))), [tickets]);

  const sortRows = useCallback((rows: Ticket[]) => {
    if (!sortKey) return rows;
    const dir = sortDir === 'asc' ? 1 : -1;
    return rows.sort((a, b) => {
      // Blanks always sink to the bottom regardless of direction — a row
      // with no date or no serial is missing data, not "the earliest", and
      // flipping the arrow shouldn't parade it to the top.
      const value = (t: Ticket) => sortKey === 'status' ? statusOf(t) || null : sortValue(t, sortKey);
      const av = value(a), bv = value(b);
      if (av === null && bv === null) return 0;
      if (av === null) return 1;
      if (bv === null) return -1;
      return av < bv ? -dir : av > bv ? dir : 0;
    });
  }, [sortKey, sortDir, statusOf]);

  const filtered = useMemo(() => {
    const rows = tickets.filter(t => {
      // Voids are rows of their own (voidShown below), never ledger rows.
      if (filterMode === 'VOIDS') return false;
      if (filterMode === 'FREE_REISSUE' && !isFreeReissue(t)) return false;
      if (filterMode === 'SPLIT_REQ' && !splitOf(t)) return false;
      if (filterMode === 'REFUNDS' && kindOf(t) !== 'REFUND') return false;
      if (filterMode === 'NEED_REQ' && (t.reqNum || t.status === 'FUND')) return false;
      if (filterMode === 'DUPLICATE' && !t.isDuplicate) return false;
      if (filterMode === 'ADJUSTED' && t.adjustment == null) return false;
      if (filterMode === 'NO_DATE' && !missingDate(t.date)) return false;
      if (filterMode === 'CHANGED' && !afterClose?.has(t.id)) return false;
      if (filterMode === 'UNCONFIRMED' && !unconfirmed(t)) return false;
      if (typeFilter !== 'ALL' && kindOf(t) !== typeFilter) return false;
      // No vendor ticked means every vendor, not none.
      if (sourceSel.length > 0 && !sourceSel.includes(t.source)) return false;
      // Dates are YYYY-MM-DD, so these compare as strings. A row with no date
      // cannot satisfy a date window, so it drops out while one is set.
      if (dateFrom || dateTo) {
        const d = t.date || '';
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
        if (dateFrom && d < dateFrom) return false;
        if (dateTo   && d > dateTo)   return false;
      }
      // Closed status is only tracked for a subset of vendors — exclude
      // everyone else when the user filters on closure state.
      // A top-up has no closure state, so it belongs to neither side of this
      // filter rather than falling into "not closed" by default.
      if (closedFilter !== 'ALL' && t.status === 'FUND') return false;
      if (closedFilter === 'CLOSED'     && !t.closed) return false;
      if (closedFilter === 'NOT_CLOSED' &&  t.closed) return false;
      // Domestic / international is read off the itinerary, so a ticket with
      // no route satisfies neither — it is unknown, not one or the other.
      if (travelFilter !== 'ALL' && classifyTravel(t.route) !== travelFilter) return false;
      // "Not recorded" finds the tickets nobody wrote a cabin for, which is
      // how that gap gets closed rather than just counted.
      if (cabinFilter !== 'ALL') {
        if (cabinFilter === 'NONE') { if (t.cabinClass) return false; }
        else if (t.cabinClass !== cabinFilter) return false;
      }
      // "Other" is the useful half of this filter as much as the three
      // offices: it is how the req numbers that are markers rather than
      // requests — ADM, VOID, CREDIT MEMO, someone's name — get found.
      if (companyOf && companyFilter !== 'ALL') {
        const c = companyOf(t);
        if (companyFilter === 'NONE' ? !!c : c !== companyFilter) return false;
      }
      if (officeFilter !== 'ALL') {
        const office = classifyOffice(t.reqNum);
        if (officeFilter === 'OTHER') { if (office) return false; }
        else if (office !== officeFilter) return false;
      }
      // Ticket numbers are stored as the bare 10-digit serial, but the number
      // to hand is often the full 13-digit one off the airline's site or an
      // older report. Both are matched, so pasting either finds the document.
      if (filterTicket) {
        const q = ticketMatchKey(filterTicket);
        if (!q || !t.ticketNo.toUpperCase().includes(q)) return false;
      }
      if (filterAL  && !airlineFilterMatches(filterAL, t.airlineCode)) return false;
      if (filterPax && !(t.passengerName || '').toLowerCase().includes(filterPax.toLowerCase())) return false;
      if (filterPNR && !(t.pnr || '').toLowerCase().includes(filterPNR.toLowerCase())) return false;
      if (filterCost && !costMatches(filterCost, [t.amount, t.totalDoc])) return false;
      if (searchTerm) {
        const q = searchTerm.toLowerCase();
        /* A whole request number finds that request and nothing else. Read
           as text, "UAEVP32" also found UAEVP322 and UAEVP329 - 47 rows of
           other requests in its list and in its exported total. Part of a
           number, or anything that is not a request, is searched as text. */
        const asReq = searchTerm.trim().toUpperCase().replace(/\s+/g, '');
        if (reqTokens.has(asReq)) return reqTokensSpaced(t.reqNum || '').includes(asReq);
        // A refund is found by the ticket it refunds as well as by its own
        // number: searching the original should turn up what paid it back.
        const haystack = `${t.ticketNo} ${t.reqNum} ${vendorRef(t)} ${t.pnr} ${t.source} ${t.passengerName}`
          + ` ${t.relatedTicket ?? ''}` + (companyOf ? ` ${companyOf(t)}` : '');
        // "065-5513059068" and "0655513059068" find 5513059068 too.
        if (!matchesSearch(haystack, q)) return false;
      }
      return true;
    });
    return sortRows(rows);
  }, [tickets, searchTerm, filterMode, typeFilter, kindOf, sourceSel, dateFrom, dateTo, closedFilter, travelFilter, cabinFilter, officeFilter, filterTicket, filterAL, filterPax, filterPNR, filterCost, sortRows, isFreeReissue, companyOf, companyFilter, splitOf, reqTokens]);

  /** The voids, shaped as rows so they sort and page with the tickets. */
  const voidRows = useMemo(() => voids.map((v, i): Ticket => ({
    id: `void:${v.id ?? i}`, ticketNo: v.ticketNo, source: v.source || '', date: v.date || '',
    amount: 0, commission: 0, totalDoc: 0, reqNum: '', pnr: v.pnr || '', passengerName: v.passengerName || '',
    airlineCode: v.airlineCode || '', status: 'VOID', currency: (v.currency || undefined) as Ticket['currency'],
    reportName: v.reportName || '', vendorReference: v.period || '', userId: '',
  })), [voids]);

  /** The voids the screen's filters let through. Only under All or Voids:
   *  every other view asks something of ledger rows (a missing req, a
   *  closure state, a cabin) that a void has no answer to. */
  const voidShown = useMemo(() => {
    if (filterMode !== 'ALL' && filterMode !== 'VOIDS') return [];
    if (typeFilter !== 'ALL' && typeFilter !== 'VOID') return [];
    if (closedFilter !== 'ALL' || travelFilter !== 'ALL' || cabinFilter !== 'ALL' || officeFilter !== 'ALL' || companyFilter !== 'ALL') return [];
    return voidRows.filter(t => {
      if (sourceSel.length > 0 && !sourceSel.includes(t.source)) return false;
      if (dateFrom || dateTo) {
        const d = t.date || '';
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
        if (dateFrom && d < dateFrom) return false;
        if (dateTo   && d > dateTo)   return false;
      }
      if (filterTicket) {
        const q = ticketMatchKey(filterTicket);
        if (!q || !t.ticketNo.toUpperCase().includes(q)) return false;
      }
      if (filterAL  && !airlineFilterMatches(filterAL, t.airlineCode)) return false;
      if (filterPax && !(t.passengerName || '').toLowerCase().includes(filterPax.toLowerCase())) return false;
      if (filterPNR && !(t.pnr || '').toLowerCase().includes(filterPNR.toLowerCase())) return false;
      if (filterCost && !costMatches(filterCost, [t.amount, t.totalDoc])) return false;
      if (searchTerm) {
        if (!matchesSearch(`${t.ticketNo} ${t.pnr} ${t.source} ${t.passengerName} void`, searchTerm)) return false;
      }
      return true;
    });
  }, [voidRows, filterMode, typeFilter, closedFilter, travelFilter, cabinFilter, officeFilter, companyFilter, sourceSel, dateFrom, dateTo, filterTicket, filterAL, filterPax, filterPNR, filterCost, searchTerm]);

  /** What the table lists: the ledger rows, then the voids - or the two
   *  merged when a column is sorted. */
  const shown = useMemo(
    () => voidShown.length ? sortRows([...filtered, ...voidShown]) : filtered,
    [filtered, voidShown, sortRows]);
  const isVoidLine = (t: Ticket) => t.id.startsWith('void:');
  const freeReissueCount = useMemo(() => tickets.filter(isFreeReissue).length, [tickets, isFreeReissue]);
  const refundCount = useMemo(() => tickets.filter(t => kindOf(t) === 'REFUND').length, [tickets, kindOf]);
  const kindCounts = useMemo(() => {
    const c: Partial<Record<TicketKind, number>> = { VOID: voids.length };
    for (const t of tickets) { const k = kindOf(t); c[k] = (c[k] ?? 0) + 1; }
    return c;
  }, [tickets, voids, kindOf]);

  /* Only while something is being searched for. A standing list of every
     void under the ledger would be a second table nobody asked for. */
  const voidHits = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (q.length < 3) return [];
    return voids.filter(v => matchesSearch(`${v.ticketNo} ${v.pnr || ''} ${v.passengerName || ''}`, q));
  }, [voids, searchTerm]);

  useEffect(() => setPage(0), [searchTerm, filterMode, typeFilter, sourceSel, dateFrom, dateTo, closedFilter, travelFilter, cabinFilter, officeFilter, companyFilter, filterTicket, filterAL, filterPax, filterPNR, filterCost, sortKey, sortDir]);

  const totalPages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const paged = useMemo(
    () => shown.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE),
    [shown, page]
  );

  // Tickets that will be affected by Find & Replace
  const frTargets = useMemo(() => {
    if (!findVal.trim()) return [];
    const q = findVal.trim().toUpperCase();
    return filtered.filter(t => (t.reqNum || '').toUpperCase() === q);
  }, [filtered, findVal]);

  const applyFindReplace = async () => {
    if (!onBulkUpdateReqNum || frTargets.length === 0 || !replaceVal.trim()) return;
    setFrBusy(true);
    try {
      await onBulkUpdateReqNum(findVal.trim(), replaceVal.trim(), frTargets.map(t => t.id));
      setFindVal(''); setReplaceVal(''); setShowFindReplace(false);
    } finally {
      setFrBusy(false);
    }
  };

  /** Bulk-close operates on the entire filtered result set — so the natural
   *  workflow is: search by req num (or any filter), then click Close All /
   *  Reopen All to flip every currently-visible ticket at once. */
  /* Only what would change: rows already closed are not offered for closing
     again, so "Close (378)" over 378 closed rows never reads as work left
     (the user, 26 Nov 2026). Top-ups are not tickets to close. */
  const closable = (t: Ticket) => t.status !== 'FUND' && (!canClose || canClose(t));
  const toClose = useMemo(() => filtered.filter(t => !t.closed && t.status !== 'FUND'), [filtered]);
  const toReopen = useMemo(() => filtered.filter(t => t.closed), [filtered]);
  const applyBulkClosed = async (closed: boolean) => {
    if (!onBulkUpdateClosed) return;
    const pool = closed ? toClose : toReopen;
    const targets = pool.filter(closable).map(t => t.id);
    if (targets.length === 0) return;
    const label = closed ? 'Close' : 'Reopen';
    const left = pool.length - targets.length;
    // Name the count and say it follows the filter — this flips every visible
    // row, so the user needs to know the filter is the selection.
    if (!confirm(`${label} all ${targets.length} ticket${targets.length !== 1 ? 's' : ''} in the current filter?`
      + (left ? `
${left} of another office ${left === 1 ? 'is' : 'are'} left as ${left === 1 ? 'it is' : 'they are'}.` : ''))) return;
    setBulkClosedBusy(true);
    try {
      await onBulkUpdateClosed(targets, closed);
    } finally {
      setBulkClosedBusy(false);
    }
  };

  /** Click a sortable header to cycle: ascending -> descending -> unsorted. */
  const toggleSort = (key: Exclude<SortKey, null>) => {
    // Whichever direction it starts on, the second click gives the OPPOSITE
    // one and only the third turns sorting off — otherwise one of the two is
    // unreachable, which is what used to happen here: every column but serial
    // went descending -> off and could never be sorted ascending at all.
    //
    // Which direction opens depends on the column. Money and dates are wanted
    // biggest and newest first; a name, a route or a PNR is wanted A-to-Z, and
    // opening those on Z-to-A would be answering a question nobody asked.
    const DESC_FIRST = new Set<Exclude<SortKey, null>>([
      'date', 'amount', 'totalDoc', 'commission',
    ]);
    const first: 'asc' | 'desc' = DESC_FIRST.has(key) ? 'desc' : 'asc';
    const second: 'asc' | 'desc' = first === 'asc' ? 'desc' : 'asc';
    if (sortKey !== key)          { setSortKey(key); setSortDir(first); }
    else if (sortDir === first)   { setSortDir(second); }
    else                          { setSortKey(null); setSortDir('asc'); }
  };
  const sortArrow = (key: Exclude<SortKey, null>) =>
    sortKey !== key ? '' : sortDir === 'asc' ? ' ▲' : ' ▼';

  const serialGapBefore = useMemo(() => {
    const gaps = new Map<string, number>();
    if (sortKey !== 'serial' || sortDir !== 'asc') return gaps;
    let prev: number | null = null;
    for (const t of filtered) {
      if (t.serial != null) {
        if (prev != null && t.serial - prev > 1) gaps.set(t.id, t.serial - prev - 1);
        prev = t.serial;
      }
    }
    return gaps;
  }, [filtered, sortKey, sortDir]);

  // Per-currency net totals, in each ticket's own currency. Dollars are
  // never added to riyals: every currency present gets a total of its own.
  const unconfirmedCount = useMemo(() => tickets.filter(unconfirmed).length, [tickets]);

  // The net of each currency. What went into it - sales, refunds, top-ups -
  // is in the export and the reports, not on this strip.
  const totalsByCurrency = useMemo(() => {
    const m = new Map<string, { net: number; commission: number }>();
    for (const t of filtered) {
      const c = ticketCurrency(t);
      const e = m.get(c) ?? { net: 0, commission: 0 };
      e.net += t.amount || 0;
      // The supplier's commission, less what refunds took back (kept negative on them).
      if (t.status !== 'FUND') e.commission += Number(t.commission) || 0;
      m.set(c, e);
    }
    return [...m].sort((a, b) => byCurrencyOrder(a[0], b[0]));
  }, [filtered]);
  // And how much of it each vendor holds, in that vendor's own currency -
  // said only when the rows on screen come from more than one.
  const vendorTotals = useMemo(() => totalsByVendor(filtered), [filtered]);

  /** Build a filename that reflects what the user filtered by, so an export
   *  saved off a search for "REQ12345" lands as "REQ12345_Export.xlsx" not a
   *  generic title. Priority chain: general search text → find/replace target
   *  → column filters (PNR / passenger / A/L) → source/status filter → title.
   *  Sanitizes to filename-safe chars; caps at 40 to avoid OS length issues. */
  const filenameForFilter = (): string => {
    const sanitize = (s: string) => s.trim().replace(/[^\w\-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
    const parts: string[] = [];
    if (searchTerm.trim()) parts.push(sanitize(searchTerm));
    else if (findVal.trim() && showFindReplace) parts.push('REQ_' + sanitize(findVal));
    else {
      if (travelFilter === 'DOMESTIC') parts.push('Domestic');
      else if (travelFilter === 'INTERNATIONAL') parts.push('International');
      if (filterTicket) parts.push('TK_' + sanitize(filterTicket));
      if (filterPNR) parts.push('PNR_' + sanitize(filterPNR));
      if (filterPax) parts.push('PAX_' + sanitize(filterPax));
      if (filterAL)  parts.push('AL_'  + sanitize(filterAL));
      if (filterCost) parts.push('COST_' + sanitize(filterCost));
      // Name every selected vendor, up to a point — an export filtered to
      // three portals should say so, but not run to a 200-character filename.
      if (sourceSel.length > 0) {
        parts.push(sourceSel.length <= 3 ? sourceSel.map(sanitize).join('_')
                                         : `${sourceSel.length}_vendors`);
      }
      if (monthSel) parts.push(monthSel);
      else if (dateFrom || dateTo) parts.push(`${dateFrom || 'start'}_to_${dateTo || 'end'}`);
      if (closedFilter !== 'ALL') parts.push(closedFilter === 'CLOSED' ? 'Closed' : 'NotClosed');
      if (typeFilter !== 'ALL') parts.push(KIND_LABEL[typeFilter].replace(/\W+/g, ''));
      if (filterMode === 'NEED_REQ') parts.push('MissingREQ');
      else if (filterMode === 'DUPLICATE') parts.push('Duplicates');
      else if (filterMode === 'ADJUSTED') parts.push('Adjusted');
      else if (filterMode === 'NO_DATE') parts.push('NoDate');
      else if (filterMode === 'CHANGED') parts.push('ChangedAfterClose');
      else if (filterMode === 'UNCONFIRMED') parts.push('Unconfirmed');
      else if (filterMode === 'REFUNDS') parts.push('Refunds');
    }
    if (parts.length === 0) parts.push(sanitize(title));
    return parts.join('-');
  };

  const exportToExcel = async () => {
    const XLSX = await xlsx();
    /**
     * Columns are chosen from what the exported rows actually contain, so a
     * review sheet never carries a column that is the same on every line or
     * empty on every line.
     *
     * Permanently dropped:
     *   Report Name  — held the vendor name, identical to Source on every row
     *   Type         — identical to Status on every row
     *   Recon Status — always "MATCHED" once a req num exists, and a ticket
     *                  without one cannot appear in a req-num report at all
     *   Import Time  — a system timestamp, not something being reviewed
     */
    const has = {
      serial: filtered.some(t => t.serial != null),
      al:     filtered.some(t => !!t.airlineCode),
      route:  filtered.some(t => !!t.route),
      pnr:    filtered.some(t => !!t.pnr),
      pax:    filtered.some(t => !!t.passengerName),
      comm:   filtered.some(t => !!t.commission),
      fop:    filtered.some(t => !!t.fop),
      cabin:  filtered.some(t => !!t.cabinClass || !!t.cabinRaw),
      office: filtered.some(t => !!classifyOffice(t.reqNum)),
      // Only worth a column when something in the sheet actually carries one.
      adj:    filtered.some(t => t.adjustment != null),
      // Total Doc only earns a column when it differs from the net somewhere.
      total:  filtered.some(t => Math.abs((t.totalDoc ?? 0) - Math.abs(t.amount)) > 0.005),
      closed: filtered.length > 0,
    };

    type Col = { key: string; get: (t: Ticket) => string | number; w: number; money?: boolean };
    const cols: Col[] = [
      ...(has.serial ? [{ key: '#',          get: (t: Ticket) => t.serial ?? '', w: 7 }] : []),
      { key: 'Date',        get: (t: Ticket) => t.date || '',            w: 11 },
      ...(has.al ? [{ key: 'A/L',            get: (t: Ticket) => t.airlineCode || '', w: 6 }] : []),
      { key: 'Ticket No.',  get: (t: Ticket) => t.ticketNo,              w: 16 },
      // With a single vendor the value repeats on every line; the filename
      // and the totals block already name it.
      // Always present, exactly once. The old sheet printed the vendor twice
      // (Source in the middle, Report Name at the end); the fix is dropping
      // the duplicate, not the column itself.
      { key: 'Source', get: (t: Ticket) => t.source || 'UNKNOWN', w: 15 },
      { key: 'Status',      get: statusOf,          w: 9 },
      ...(has.fop   ? [{ key: 'Paid by',     get: (t: Ticket) => (t.fop === 'CC' ? 'Card' : t.fop === 'CA' ? 'Cash' : t.fop || ''), w: 8 }] : []),
      ...(has.route ? [{ key: 'Route',       get: (t: Ticket) => t.route || '',  w: 18 }] : []),
      ...(has.route ? [{ key: 'Travel',      get: (t: Ticket) => travelText(t.route), w: 13 }] : []),
      ...(has.cabin ? [{ key: 'Cabin',       get: (t: Ticket) => cabinText(t), w: 15 }] : []),
      ...(has.pnr   ? [{ key: 'PNR',         get: (t: Ticket) => t.pnr || '',    w: 9 }] : []),
      ...(has.pax   ? [{ key: 'Passenger',   get: (t: Ticket) => t.passengerName || '', w: 26 }] : []),
      ...(has.total ? [{ key: 'Fare',        get: (t: Ticket) => t.totalDoc ?? 0, w: 12, money: true }] : []),
      ...(has.comm  ? [{ key: 'Commission',  get: (t: Ticket) => t.commission ?? 0, w: 12, money: true }] : []),
      // Money in the row the vendor's own document does not bill. Blank, not
      // zero, where there is none: zero would read as "checked, nothing found".
      ...(has.adj   ? [{ key: 'Adjustment',  get: (t: Ticket) => t.adjustment ?? '', w: 12, money: true }] : []),
      { key: 'Balance Payable', get: (t: Ticket) => t.amount ?? 0,           w: 13, money: true },
      { key: 'Cur',         get: (t: Ticket) => ticketCurrency(t), w: 6 },
      { key: 'Bought in',   get: (t: Ticket) => t.originalCurrency ? `${t.originalCurrency} ${t.originalAmount ?? ''}` : '', w: 12 },
      { key: 'Req Num',     get: (t: Ticket) => t.reqNum || '',          w: 14 },
      ...(companyOf ? [{ key: 'Company', get: (t: Ticket) => companyOf(t), w: 20 }] : []),
      { key: 'Vendor Ref',  get: (t: Ticket) => vendorRef(t),            w: 18 },
      ...(has.office ? [{ key: 'Office',
        get: (t: Ticket) => OFFICE_LABEL[classifyOffice(t.reqNum) as Exclude<Office, ''>] ?? '',
        w: 10 }] : []),
      ...(has.closed ? [{ key: 'Closed', get: (t: Ticket) => t.closed ? 'Closed' : 'Not Closed', w: 11 }] : []),
    ];

    // The voids listed go out too, as VOID at 0.00 - and stay out of the totals.
    const out = shown;
    const data = out.map(t => Object.fromEntries(cols.map(c => [c.key, isVoidLine(t) && c.key === 'Closed' ? '' : c.get(t)])));
    const ws = XLSX.utils.json_to_sheet(data, { header: cols.map(c => c.key) });

    // Presentation: sized columns so nothing shows as ####, a filter dropdown
    // on every heading, and real Excel number formatting on the money columns
    // (negatives in red brackets) so refunds stand out while reviewing.
    ws['!cols'] = cols.map(c => ({ wch: c.w }));
    const lastCol = XLSX.utils.encode_col(cols.length - 1);
    ws['!autofilter'] = { ref: `A1:${lastCol}${out.length + 1}` };
    // (No freeze-pane line here: this build of SheetJS writes no <pane>
    //  element, so setting !freeze would look like it worked and do nothing.)
    cols.forEach((c, ci) => {
      if (!c.money) return;
      for (let r = 1; r <= out.length; r++) {
        const cell = ws[XLSX.utils.encode_cell({ c: ci, r })];
        if (cell && typeof cell.v === 'number') cell.z = '#,##0.00;[Red](#,##0.00)';
      }
    });

    // Totals block, split by currency. A req-num report almost always mixes
    // SAR and AED vendors, and adding those together gives a meaningless
    // number — so each currency is totalled on its own line, with issued and
    // refunds shown separately so the net is auditable rather than just
    // asserted. Only currencies actually present are listed.
    const byCurrency = (cur: string) => {
      const rows = filtered.filter(t => ticketCurrency(t) === cur);
      return {
        cur,
        count:   rows.length,
        issued:  rows.filter(t => t.amount > 0).reduce((s, t) => s + t.amount, 0),
        refunds: rows.filter(t => t.amount < 0).reduce((s, t) => s + Math.abs(t.amount), 0),
        net:     rows.reduce((s, t) => s + t.amount, 0),
      };
    };
    const totals = [...new Set(filtered.map(t => ticketCurrency(t)))].sort(byCurrencyOrder)
      .map(byCurrency).filter(t => t.count > 0);

    const block: (string | number)[][] = [[], ['TOTALS BY CURRENCY']];
    block.push(['Currency', 'Tickets', 'Issued', 'Refunds', 'Net']);
    for (const t of totals) {
      block.push([t.cur, t.count, Number(t.issued.toFixed(2)), Number(t.refunds.toFixed(2)), Number(t.net.toFixed(2))]);
    }
    const vendors = totalsByVendor(filtered);
    if (vendors.length > 1) {
      block.push([], ['TOTALS BY VENDOR'], ['Vendor', 'Currency', 'Tickets', 'Issued', 'Refunds', 'Net']);
      for (const v of vendors) block.push([v.vendor, v.currency, v.count, v.issued, Math.abs(v.refunds), v.net]);
    }
    block.push([]);
    block.push(['Total tickets', filtered.length]);
    if (voidShown.length) block.push(['Voids listed (not in the ledger)', voidShown.length]);
    // The label names the exact filter this export was taken under, so a
    // saved file still says what it was a report OF weeks later.
    block.push(['Report filter', filenameForFilter().replace(/_/g, ' ')]);
    block.push(['Generated', new Date().toLocaleString()]);
    XLSX.utils.sheet_add_aoa(ws, block, { origin: -1 });

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Tickets');
    XLSX.writeFile(wb, `${filenameForFilter()}_Export.xlsx`);
  };

  /** One row of a worklist export. Shared so the two lists cannot drift into
   *  describing the same ticket differently. */
  const worklistRow = (t: Ticket) => ({
    'A/L':        t.airlineCode || '',
    'Route':      t.route || '',
    'Travel':     travelText(t.route),
    'Ticket No.': t.ticketNo,
    'Source':     t.source || '',
    'Status':     statusOf(t),
    'Date':       t.date,
    'Balance Payable': t.amount,
    'Adjustment': t.adjustment ?? '',
    'Currency':   ticketCurrency(t),
    'Bought in':  t.originalCurrency ? `${t.originalCurrency} ${t.originalAmount ?? ''}` : '',
    'PNR':        t.pnr || '',
    'Passenger':  t.passengerName || '',
  });

  const writeSheet = async (rows: object[], sheetName: string, fileName: string) => {
    const XLSX = await xlsx();
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, sheetName);
    XLSX.writeFile(wb, fileName);
  };

  const exportMissingReq = () => {
    const missing = tickets.filter(t => !t.reqNum && t.status !== 'FUND');
    // Req Num is deliberately blank: this sheet exists to be filled in and
    // re-imported, and a column with something already in it invites editing
    // the wrong row.
    writeSheet(missing.map(t => ({ ...worklistRow(t), 'Req Num': '' })),
      'Missing REQ', 'Missing_REQ_Numbers.xlsx');
  };

  /**
   * Everything still outstanding, whatever the screen is currently filtered to.
   *
   * Deliberately ignores the filters, the way the missing-REQ export does: this
   * is the "what is still open" list, and getting a partial one because a
   * vendor or a month happened to be selected would be worse than useless. A
   * narrower slice is still available by filtering and using Export XLS.
   *
   * Top-ups are left out — a balance payment is not a ticket that can be
   * closed.
   */
  const exportNotClosed = () => {
    const open = tickets
      .filter(t => !t.closed && t.status !== 'FUND')
      .sort((a, b) => (a.source || '').localeCompare(b.source || '')
                   || (a.date || '').localeCompare(b.date || ''));
    writeSheet(open.map(t => ({ ...worklistRow(t), 'Req Num': t.reqNum || '', 'Closed': 'Not Closed' })),
      'Not Closed', 'Not_Closed_Tickets.xlsx');
  };

  const notClosedCount = useMemo(
    () => tickets.filter(t => !t.closed && t.status !== 'FUND').length,
    [tickets]
  );

  const canEdit = !!onUpdateReqNum || !!onUpdateTicket;

  /**
   * Click a cell to copy it.
   *
   * A viewer cannot change anything, which left them dragging a selection
   * across a monospace table to lift a PNR — and the passenger column is
   * truncated, so the full name could not be selected at all. Clicking copies
   * the whole value, truncated or not.
   *
   * It applies to anyone on any cell they cannot edit: for a viewer that is
   * every cell, and for an admin it is everything except the four that open an
   * editor, which keep their own click.
   */
  /**
   * The request whose profile is open, if any.
   *
   * It is handed the WHOLE ticket list rather than the filtered one on screen.
   * The profile's job is to say whether a request is part closed, and a view
   * filtered to Not Closed contains only the open rows - from inside it, a
   * request with seventy-two closed rows and two open ones is indistinguishable
   * from one with two rows. The filter belongs on the way in, not on the data.
   */
  const [profileReq, setProfileReq] = useState<string | null>(null);

  const [copied, setCopied] = useState('');
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(''), 1400);
    return () => clearTimeout(t);
  }, [copied]);

  /** The rows on screen, by id, so a cell can reach its own ticket. */
  const byId = useMemo(() => new Map(paged.map(t => [t.id, t])), [paged]);

  /** Put `text` on the clipboard, and report it as `label`. */
  const copyText = async (text: string, label: string) => {
    if (await writeClipboard(text)) setCopied(label);
  };

  /**
   * Every row the filter is showing, on the clipboard at once.
   *
   * Closing a file goes: narrow to the supplier, work through what comes
   * back, then hand that list to somebody. Lifting it a row at a time was
   * the part still being done by hand, and dragging a selection down the
   * table cannot do it either - the rows past the first page are not on
   * screen to be dragged over.
   *
   * So it follows the FILTER rather than the page, and the button names the
   * count for exactly that reason: what gets copied is what the filter
   * holds, which is usually more than what is visible.
   */
  const copyRows = useMemo(() => copyableTickets(filtered), [filtered]);

  const copyAll = async () => {
    if (copyRows.length === 0) return;
    // An unfiltered ledger is tens of thousands of lines and is almost never
    // what was meant. Ask once, name the number, then let it through.
    if (copyRows.length > 500
      && !confirm(`Copy all ${copyRows.length.toLocaleString()} tickets in this filter?`
        + `\n\nAirline, ticket number, passenger and PNR \u2014 one to a line.`)) return;
    await copyText(ticketLines(copyRows),
      `${copyRows.length.toLocaleString()} ticket${copyRows.length === 1 ? '' : 's'}`);
  };

  const handleCellClick = async (e: React.MouseEvent<HTMLTableSectionElement>) => {
    const el = e.target as HTMLElement;
    // An editor's own controls, the delete button, the closed toggle: those
    // clicks mean something already.
    if (el.closest('button, input, select, textarea, a')) return;
    // On an editable cell the admin's click opens the editor instead.
    if (canEdit && el.closest('[data-editable]')) return;

    const cell = el.closest('td');
    if (!cell) return;

    // Source is the cell that copies the ticket rather than itself, and it
    // earns that by having the least worth copying on its own: the vendor name
    // is usually the thing you filtered by to arrive here.
    const rowId = (cell.closest('[data-copy-row]') as HTMLElement | null)?.dataset.copyRow;
    if (rowId) {
      const t = byId.get(rowId);
      if (!t) return;
      await copyText(ticketLine(t), `${t.ticketNo} · ${t.passengerName || 'no name'}`);
      return;
    }

    // What the eye sees, minus the decorations a badge stacks underneath it.
    let text = (cell.innerText || '').trim().split('\n')[0].trim();
    if (!text || text === '—' || text === '[+ ADD]') return;
    // A money cell copies the plain number — "2810.00", not "2,810.00" — so it
    // pastes into a spreadsheet as a value rather than as text a locale has to
    // re-interpret. The separators are only there to be read.
    if (/^-?[\d,]+\.\d{2}$/.test(text)) text = text.replace(/,/g, '');

    await copyText(text, text);
  };

  /**
   * A date can be filled in, never changed.
   *
   * Every other editable cell corrects what a report got wrong. A date does
   * not behave like that: the whole ledger is cut by it. Periods, vendor
   * statements, the BSP settlement window and every opening balance are
   * decided by which side of a date a row falls on, so moving one silently
   * re-bills a settled period, and the balance that comes out still looks
   * like money.
   *
   * A row with NO date is the opposite case - it sits in no period at all,
   * cancels out of every movement, and is the reason a total quietly fails
   * to foot. Thirteen rows are in that state. Letting those be filled in
   * costs nothing and removes them from the ledger's blind spot.
   *
   * And an empty date does not always arrive empty. Three Ibtekar rows hold
   * 1970-01-01, which is what a blank becomes after a trip through a number.
   * It is missing in every way that matters and missing in none that show,
   * so missingDate() decides this rather than a test for an empty string.
   *
   * So: editable only while the row does not say when. A date that states
   * something is set through an import, from the document that states it,
   * with the audit trail that comes with that.
   */
  const canSetDate = (t: Ticket) => canEdit && missingDate(t.date);

  const startEdit = (ticket: Ticket, field: EditableField) => {
    if (!canEdit) return;
    if (field === 'date' && !canSetDate(ticket)) return;
    const current =
      field === 'reqNum'          ? (ticket.reqNum || '')
      : field === 'passengerName' ? (ticket.passengerName || '')
      : field === 'pnr'           ? (ticket.pnr || '')
      : field === 'route'         ? (ticket.route || '')
      : field === 'cabinClass'    ? (ticket.cabinClass || '')
      : field === 'date'          ? displayDate(ticket.date)
      : field === 'adjustment'    ? (ticket.adjustment == null ? '' : String(ticket.adjustment))
      : String(ticket.amount ?? '');
    setEditingCell({ id: ticket.id, field });
    setEditValue(current);
    editStart.current = current;
  };

  /** What the cell held when it was opened, to compare against on the way out. */
  const editStart = useRef('');

  /**
   * Did anything actually change?
   *
   * Leaving a cell used to write whatever was in it, changed or not. Opening
   * an amount to look at it and clicking away logged an edit of 2,872 to
   * 2,872 — thirty-five of the sixty-two amount edits in the log moved
   * nothing — and on a closed ticket each one then read as money changed
   * after the client had settled. Numbers are compared as numbers, so
   * "1000.50" left as "1000.5" is no change; text as the field stores it.
   */
  const unchanged = (field: EditableField, raw: string): boolean => {
    const was = editStart.current.trim();
    if (field === 'amount' || field === 'adjustment') {
      if (!raw && !was) return true;
      const a = Number(raw.replace(/[^0-9.-]/g, '')), b = Number(was.replace(/[^0-9.-]/g, ''));
      return raw !== '' && was !== '' && Math.abs(a - b) < 0.005;
    }
    const upper = field === 'reqNum' || field === 'passengerName' || field === 'pnr' || field === 'route';
    return (upper ? raw.toUpperCase() : raw) === (upper ? was.toUpperCase() : was);
  };

  const commitEdit = () => {
    if (!editingCell) return;
    const { id, field } = editingCell;
    const raw = editValue.trim();
    if (unchanged(field, raw)) { setEditingCell(null); return; }
    if (field === 'reqNum') {
      onUpdateReqNum?.(id, raw.toUpperCase());
    } else if (field === 'amount') {
      const n = Number(raw.replace(/[^0-9.-]/g, ''));
      if (!Number.isNaN(n)) onUpdateTicket?.(id, { amount: n });
    } else if (field === 'passengerName') {
      onUpdateTicket?.(id, { passengerName: raw.toUpperCase() });
    } else if (field === 'pnr') {
      onUpdateTicket?.(id, { pnr: raw.toUpperCase() });
    } else if (field === 'route') {
      // Normalised the way every parser normalises a route, so one typed by
      // hand groups with the imported ones in the route ranking instead of
      // sitting beside them as a near-duplicate.
      onUpdateTicket?.(id, { route: extractRoute(raw) || raw.toUpperCase() });
    } else if (field === 'date') {
      const iso = validDateEntry(raw);
      if (iso) onUpdateTicket?.(id, { date: iso });
    } else if (field === 'adjustment') {
      /* Cleared is null, not zero. Zero would say somebody checked this row
         and found nothing added; empty says nobody has looked, which is true
         of almost every row in the table. */
      if (!raw) { onUpdateTicket?.(id, { adjustment: undefined, adjustmentNote: undefined }); }
      else {
        const n = Number(raw.replace(/[^0-9.-]/g, ''));
        if (!Number.isNaN(n)) onUpdateTicket?.(id, { adjustment: n });
      }
    } else if (field === 'cabinClass') {
      // Both columns move together. cabin_raw is what the source called it,
      // and for a cabin chosen from this list the source IS this list — so
      // leaving the old wording behind would have the row claiming it came
      // from a report that said something else.
      const cabin = raw as Exclude<Cabin, ''>;
      onUpdateTicket?.(id, CABIN_LABEL[cabin]
        ? { cabinClass: cabin, cabinRaw: CABIN_LABEL[cabin] }
        : { cabinClass: '', cabinRaw: '' });
    }
    setEditingCell(null);
  };

  const cancelEdit = () => setEditingCell(null);
  const isEditing = (id: string, field: EditableField) => editingCell?.id === id && editingCell.field === field;

  const editorInput = (
    <input
      type="text"
      value={editValue}
      onChange={e => setEditValue(e.target.value)}
      onKeyDown={e => { if (e.key === 'Enter') commitEdit(); if (e.key === 'Escape') cancelEdit(); }}
      onBlur={commitEdit}
      className="w-24 px-1.5 py-0.5 text-xs font-bold border border-blue-400 rounded focus:outline-none focus:ring-1 ring-blue-400"
      autoFocus
    />
  );

  /** A real date picker, so the only thing that can be typed is a date. */
  const editorDate = (
    <input
      type="date"
      value={editValue}
      min="2024-01-01"
      max="2027-12-31"
      onChange={e => setEditValue(e.target.value)}
      onKeyDown={e => { if (e.key === 'Enter') commitEdit(); if (e.key === 'Escape') cancelEdit(); }}
      onBlur={commitEdit}
      className="px-1.5 py-0.5 text-xs font-mono border border-blue-400 rounded
                 focus:outline-none focus:ring-1 ring-blue-400"
      autoFocus
    />
  );

  /**
   * The cabin editor is a list, not a text box.
   *
   * Cabin is one of four values and the analytics count on it being exactly
   * those — a hand-typed "buisness" would land in the ranking as its own
   * cabin. Blank is offered too, so a cabin entered in error can be taken back
   * out rather than being stuck as whatever was picked first.
   */
  const editorSelect = (
    <select
      value={editValue}
      onChange={e => { setEditValue(e.target.value); }}
      onKeyDown={e => { if (e.key === 'Escape') cancelEdit(); }}
      onBlur={commitEdit}
      className="px-1.5 py-0.5 text-xs font-bold border border-blue-400 rounded focus:outline-none focus:ring-1 ring-blue-400"
      autoFocus
    >
      <option value="">— not recorded —</option>
      <option value="ECONOMY">Economy</option>
      <option value="PREMIUM_ECONOMY">Premium Economy</option>
      <option value="BUSINESS">Business</option>
      <option value="FIRST">First</option>
    </select>
  );

  const activeColFilters = [filterTicket, filterAL, filterPax, filterPNR, filterCost].filter(Boolean).length;
  const activeFilterCount = [sourceSel.length > 0, dateFrom || dateTo, filterMode !== 'ALL', typeFilter !== 'ALL', closedFilter !== 'ALL',
    travelFilter !== 'ALL', cabinFilter !== 'ALL', officeFilter !== 'ALL', companyFilter !== 'ALL', activeColFilters > 0].filter(Boolean).length;

  return (
    <div className="flex flex-col h-full bg-app">
      {profileReq && (
        <RequestProfile reqNum={profileReq} tickets={tickets} exchanges={exchanges} onUpdateClosed={!canClose || canClose({ reqNum: profileReq } as Ticket) ? onUpdateClosed : undefined}
          onCloseMany={onBulkUpdateClosed}
          onClose={() => setProfileReq(null)} />
      )}
      {/* Says what landed on the clipboard, not just that something did — a
          click near a cell edge could otherwise copy the neighbour without
          anyone noticing. */}
      {voidHits.length > 0 && filterMode !== 'ALL' && filterMode !== 'VOIDS' && (
        <div className="mx-4 mt-3 bg-slate-100 border border-slate-300 rounded-lg px-3 py-2
                        text-xs text-slate-700 flex items-start gap-2">
          <Ban className="w-3.5 h-3.5 mt-px shrink-0 text-slate-500" />
          <span>
            {voidHits.length} cancelled document{voidHits.length === 1 ? '' : 's'} also
            match{voidHits.length === 1 ? 'es' : ''} this search. Voids are not in the ledger —
            they are on the Voids screen.{' '}
            <span className="font-mono text-slate-600">
              {voidHits.slice(0, 6).map(v => v.ticketNo).join(', ')}
              {voidHits.length > 6 && ` and ${voidHits.length - 6} more`}
            </span>
          </span>
        </div>
      )}
      {copied && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2
                        bg-slate-800 text-white px-4 py-2 rounded-lg shadow-lg
                        text-xs font-mono max-w-md">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span className="truncate">Copied <span className="font-bold">{copied}</span></span>
        </div>
      )}
      {/* Header */}
      <div className="px-4 sm:px-6 py-4 flex flex-wrap justify-between items-center gap-x-4 gap-y-3 shrink-0 bg-white border-b border-slate-200">
        <PageTitle icon={icon} title={title} />
        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          {/* General search */}
          <div className="relative flex-1 sm:flex-none min-w-0">
            <Search className="absolute left-2 top-1/2 -translate-y-1/2 w-3 h-3 text-slate-400" />
            <input
              type="text"
              placeholder="Search ticket, PNR, req, invoice..."
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              className="pl-7 pr-2 py-1.5 bg-white border border-slate-200 rounded text-mini font-mono focus:outline-none focus:ring-2 focus:ring-blue-500/20 w-full sm:w-48"
            />
          </div>
          <button type="button" onClick={() => setMobileFilters(v => !v)}
            className={`sm:hidden px-3 py-1.5 rounded text-xs font-bold uppercase border flex items-center gap-1.5 ${
              mobileFilters ? 'bg-slate-800 text-white border-slate-800' : 'bg-white text-slate-600 border-slate-200'}`}>
            <Filter className="w-3.5 h-3.5" /> Filters{activeFilterCount ? ` (${activeFilterCount})` : ''}
          </button>

          {/* Everything else: always there from sm up (the wrapper is
              display: contents, so the desktop row is as it was), and behind
              the Filters button on a phone. */}
          <div className={`${mobileFilters ? 'flex' : 'hidden'} sm:contents w-full flex-wrap items-center gap-2`}>

          {/* Vendor filter — multi-select, so several portals can be compared
              against IATA in one view. */}
          <div className="relative" ref={srcRef}>
            <button
              type="button"
              onClick={() => setShowSources(v => !v)}
              title="Filter by one or more vendors"
              className={`pl-7 pr-6 py-1.5 rounded text-mini font-bold uppercase border transition-colors flex items-center ${
                sourceSel.length > 0
                  ? 'bg-blue-50 text-blue-700 border-blue-200'
                  : 'bg-white text-slate-500 border-slate-200'
              }`}
            >
              <Filter className="absolute left-2 top-1/2 -translate-y-1/2 w-3 h-3 pointer-events-none" />
              {sourceSel.length === 0 ? 'All Vendors'
                : sourceSel.length === 1 ? sourceSel[0]
                : `${sourceSel.length} Vendors`}
              <ChevronDown className="absolute right-1.5 top-1/2 -translate-y-1/2 w-3 h-3 pointer-events-none" />
            </button>

            {showSources && (
              <div className="absolute z-30 mt-1 left-0 w-56 max-h-72 overflow-y-auto bg-white border border-slate-200 rounded shadow-lg py-1">
                <div className="flex items-center justify-between px-2 py-1 border-b border-slate-100 mb-1">
                  <span className="text-micro font-bold uppercase tracking-widest text-slate-400">
                    {sourceSel.length || 'all'} selected
                  </span>
                  {sourceSel.length > 0 && (
                    <button
                      onClick={() => setSourceSel([])}
                      className="text-micro font-bold uppercase tracking-widest text-blue-600 hover:text-blue-800"
                    >
                      Clear
                    </button>
                  )}
                </div>
                {sourceGroups.map(g => {
                  const all = g.list.every(s => sourceSel.includes(s));
                  return (
                    <div key={g.cur} className="pb-1">
                      {/* The half's heading picks all of it, or lets all of it go. */}
                      <button type="button"
                        onClick={() => setSourceSel(sel => all ? sel.filter(s => !g.list.includes(s)) : [...new Set([...sel, ...g.list])])}
                        title={all ? `Clear the ${g.label} vendors` : `Select every ${g.label} vendor`}
                        className="w-full flex items-center justify-between px-2 py-1 mt-1 bg-slate-50 border-y border-slate-100 text-micro font-bold uppercase tracking-widest text-slate-500 hover:text-blue-700">
                        <span>{g.label} <span className="font-normal text-slate-400">({g.list.length})</span></span>
                        <span className="text-blue-600">{all ? 'Clear' : 'All'}</span>
                      </button>
                      {g.list.map(s => {
                        const on = sourceSel.includes(s);
                        return (
                          <label
                            key={s}
                            className="flex items-center gap-2 px-2 py-1.5 hover:bg-slate-50 cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={on}
                              onChange={() => toggleSource(s)}
                              className="w-3 h-3 accent-blue-600"
                            />
                            <span className={`px-1.5 py-0.5 rounded text-micro font-bold uppercase ${getSourceColor(s)}`}>
                              {s}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Date range — a month quick-pick for the common case, explicit
              from/to for anything else. Both drive the same two values. */}
          <div className="flex flex-wrap items-center gap-1">
            <div className="relative">
              <Calendar className="absolute left-2 top-1/2 -translate-y-1/2 w-3 h-3 text-slate-400 pointer-events-none" />
              <select
                value={monthSel}
                onChange={e => pickMonth(e.target.value)}
                title="Jump to a whole month"
                className={`pl-7 pr-2 py-1.5 rounded text-mini font-bold uppercase border focus:outline-none transition-colors ${
                  monthSel ? 'bg-blue-50 text-blue-700 border-blue-200'
                           : 'bg-white text-slate-500 border-slate-200'
                }`}
              >
                <option value="">Month</option>
                {months.map(m => <option key={m} value={m}>{monthLabel(m)}</option>)}
              </select>
            </div>

            <input
              type="date"
              value={dateFrom}
              max={dateTo || undefined}
              onChange={e => setDateFrom(e.target.value)}
              title="From date"
              className={`px-1.5 py-1.5 rounded text-mini font-mono border focus:outline-none focus:ring-2 focus:ring-blue-500/20 ${
                dateFrom ? 'bg-blue-50 text-blue-700 border-blue-200'
                         : 'bg-white text-slate-500 border-slate-200'
              }`}
            />
            <span className="text-micro font-bold uppercase text-slate-400">to</span>
            <input
              type="date"
              value={dateTo}
              min={dateFrom || undefined}
              onChange={e => setDateTo(e.target.value)}
              title="To date"
              className={`px-1.5 py-1.5 rounded text-mini font-mono border focus:outline-none focus:ring-2 focus:ring-blue-500/20 ${
                dateTo ? 'bg-blue-50 text-blue-700 border-blue-200'
                       : 'bg-white text-slate-500 border-slate-200'
              }`}
            />
            {(dateFrom || dateTo) && (
              <button
                onClick={() => { setDateFrom(''); setDateTo(''); }}
                title="Clear the date range"
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          {/* Type: what kind of document the row is */}
          <select
            value={typeFilter}
            onChange={e => setTypeFilter(e.target.value as 'ALL' | TicketKind)}
            aria-label="Ticket type"
            title="Show one kind of ticket: issues, reissues, refunds..."
            className={`px-2 py-1.5 rounded text-mini font-bold uppercase border focus:outline-none transition-colors ${
              typeFilter === 'ALL' ? 'bg-white text-slate-500 border-slate-200' : 'bg-blue-50 text-blue-700 border-blue-200'
            }`}
          >
            <option value="ALL">All types</option>
            {KIND_ORDER.filter(k => kindCounts[k]).map(k => (
              <option key={k} value={k}>{KIND_LABEL[k]} ({kindCounts[k]!.toLocaleString('en-US')})</option>
            ))}
          </select>

          {/* Status filter */}
          <select
            value={filterMode}
            onChange={e => setFilterMode(e.target.value as any)}
            className={`px-2 py-1.5 rounded text-mini font-bold uppercase border focus:outline-none transition-colors ${
              filterMode === 'NEED_REQ' ? 'bg-red-50 text-red-600 border-red-200'
              : filterMode === 'DUPLICATE' ? 'bg-amber-50 text-amber-700 border-amber-200'
              : filterMode === 'ADJUSTED' ? 'bg-amber-50 text-amber-700 border-amber-200'
              : filterMode === 'NO_DATE' ? 'bg-red-50 text-red-600 border-red-200'
              : filterMode === 'CHANGED' ? 'bg-orange-50 text-orange-700 border-orange-200'
              : filterMode === 'UNCONFIRMED' ? 'bg-violet-50 text-violet-700 border-violet-200'
              : filterMode === 'REFUNDS' ? 'bg-blue-50 text-blue-700 border-blue-200'
              : 'bg-white text-slate-500 border-slate-200'
            }`}
          >
            <option value="ALL">All</option>
            <option value="NEED_REQ">Missing REQ</option>
            <option value="DUPLICATE">Duplicates</option>
            <option value="ADJUSTED">Adjusted</option>
            <option value="NO_DATE">No date</option>
            {afterClose && afterClose.size > 0 && (
              <option value="CHANGED">Changed after close ({afterClose.size})</option>
            )}
            {unconfirmedCount > 0 && (
              <option value="UNCONFIRMED">Not confirmed by supplier ({unconfirmedCount})</option>
            )}
            {voids.length > 0 && <option value="VOIDS">Voids ({voids.length})</option>}
            {splitReq.size > 0 && <option value="SPLIT_REQ">Split requests ({splitReq.size})</option>}
            {refundCount > 0 && <option value="REFUNDS">Refunds ({refundCount})</option>}
            {freeReissueCount > 0 && <option value="FREE_REISSUE">Free reissues ({freeReissueCount})</option>}
          </select>

          {/* Domestic / International — read off the itinerary, so a ticket
              with no route belongs to neither and drops out of both. */}
          <select
            value={travelFilter}
            onChange={e => setTravelFilter(e.target.value as 'ALL' | TravelScope)}
            title="Domestic = every airport on the route is in Saudi Arabia"
            className={`px-2 py-1.5 rounded text-mini font-bold uppercase border focus:outline-none transition-colors ${
              travelFilter === 'DOMESTIC' ? 'bg-teal-50 text-teal-700 border-teal-200'
              : travelFilter === 'INTERNATIONAL' ? 'bg-blue-50 text-blue-700 border-blue-200'
              : 'bg-white text-slate-500 border-slate-200'
            }`}
          >
            <option value="ALL">All Travel</option>
            <option value="DOMESTIC">Domestic</option>
            <option value="INTERNATIONAL">International</option>
          </select>

          {/* Cabin. "Not recorded" is a choice of its own, because finding the
              tickets nobody wrote a cabin for is the way that gap gets closed. */}
          <select
            value={cabinFilter}
            onChange={e => setCabinFilter(e.target.value)}
            title="Cabin the ticket was sold in"
            className={`px-2 py-1.5 rounded text-mini font-bold uppercase border focus:outline-none transition-colors ${
              cabinFilter === 'ALL' ? 'bg-white text-slate-500 border-slate-200'
                                    : 'bg-blue-50 text-blue-700 border-blue-200'
            }`}
          >
            <option value="ALL">All Cabins</option>
            <option value="FIRST">First</option>
            <option value="BUSINESS">Business</option>
            <option value="PREMIUM_ECONOMY">Premium Economy</option>
            <option value="ECONOMY">Economy</option>
            <option value="NONE">Not recorded</option>
          </select>

          {/* Office, from the req number's prefix. */}
          <select
            value={officeFilter}
            onChange={e => setOfficeFilter(e.target.value)}
            title="Office that raised the request, read from the req number"
            className={`px-2 py-1.5 rounded text-mini font-bold uppercase border focus:outline-none transition-colors ${
              officeFilter === 'ALL' ? 'bg-white text-slate-500 border-slate-200'
                                     : 'bg-violet-50 text-violet-700 border-violet-200'
            }`}
          >
            <option value="ALL">All Offices</option>
            <option value="DUBAI">Dubai</option>
            <option value="SAUDI">Saudi</option>
            <option value="EGYPT">Egypt</option>
            <option value="OTHER">Other / not an office</option>
          </select>

          {/* Whose ticket, from the team's Airtable. */}
          {companyOf && (
            <select
              value={companyFilter}
              onChange={e => setCompanyFilter(e.target.value)}
              title="The company the ticket was issued for, from the team's Airtable"
              className={`px-2 py-1.5 rounded text-mini font-bold uppercase border focus:outline-none transition-colors ${
                companyFilter === 'ALL' ? 'bg-white text-slate-500 border-slate-200'
                                        : 'bg-blue-50 text-blue-700 border-blue-200'
              }`}
            >
              <option value="ALL">All Companies</option>
              {companies.map(c => <option key={c} value={c}>{c}</option>)}
              <option value="NONE">No company</option>
            </select>
          )}

          {/* Closed / Not Closed filter */}
          <select
            value={closedFilter}
            onChange={e => setClosedFilter(e.target.value as any)}
            className={`px-2 py-1.5 rounded text-mini font-bold uppercase border focus:outline-none transition-colors ${
              closedFilter === 'CLOSED' ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
              : closedFilter === 'NOT_CLOSED' ? 'bg-orange-50 text-orange-700 border-orange-200'
              : 'bg-white text-slate-500 border-slate-200'
            }`}
          >
            <option value="ALL">All Closure</option>
            <option value="CLOSED">Closed</option>
            <option value="NOT_CLOSED">Not Closed</option>
          </select>

          {/* Bulk close / reopen — operates on entire filtered set */}
          {onBulkUpdateClosed && filtered.length > 0 && (searchTerm || closedFilter !== 'ALL' || travelFilter !== 'ALL' || filterTicket || filterAL || filterPax || filterPNR || filterCost || sourceSel.length > 0 || dateFrom || dateTo) && (
            <>
              {toClose.length > 0 ? (
                <button
                  onClick={() => applyBulkClosed(true)}
                  disabled={bulkClosedBusy}
                  title={`Close the ${toClose.length} not closed of the ${filtered.length} filtered tickets`}
                  className="px-2 py-1.5 bg-emerald-600 text-white rounded text-mini font-bold uppercase tracking-widest hover:bg-emerald-700 disabled:opacity-40 flex items-center gap-1"
                >
                  <CheckCircle2 className="w-3 h-3" />
                  Close ({toClose.length})
                </button>
              ) : (
                /* Nothing left to close: said, not offered. */
                <span title={`Every one of the ${filtered.length} filtered tickets is closed`}
                  className="px-2 py-1.5 border border-emerald-300 bg-emerald-50 text-emerald-700 rounded text-mini font-bold uppercase tracking-widest flex items-center gap-1">
                  <CheckCircle2 className="w-3 h-3" />
                  All closed ({toReopen.length})
                </span>
              )}
              {toReopen.length > 0 && (
                <button
                  onClick={() => applyBulkClosed(false)}
                  disabled={bulkClosedBusy}
                  title={`Reopen the ${toReopen.length} closed of the ${filtered.length} filtered tickets`}
                  className="px-2 py-1.5 bg-orange-600 text-white rounded text-mini font-bold uppercase tracking-widest hover:bg-orange-700 disabled:opacity-40 flex items-center gap-1"
                >
                  <Circle className="w-3 h-3" />
                  Reopen ({toReopen.length})
                </button>
              )}
            </>
          )}

          {/* Column filters toggle */}
          <button
            onClick={() => setShowColFilters(v => !v)}
            className={`px-2 py-1.5 rounded text-mini font-bold uppercase border transition-colors flex items-center gap-1 ${
              showColFilters || activeColFilters > 0
                ? 'bg-blue-50 text-blue-700 border-blue-200'
                : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-50'
            }`}
          >
            <Filter className="w-3 h-3" />
            Filters{activeColFilters > 0 ? ` (${activeColFilters})` : ''}
          </button>

          {/* Find & Replace toggle */}
          {onBulkUpdateReqNum && (
            <button
              onClick={() => setShowFindReplace(v => !v)}
              className={`px-2 py-1.5 rounded text-mini font-bold uppercase border transition-colors flex items-center gap-1 ${
                showFindReplace ? 'bg-violet-50 text-violet-700 border-violet-200' : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <Replace className="w-3 h-3" />
              Find &amp; Replace
            </button>
          )}

          {/* Export missing REQ */}
          {defaultFilter === 'NEED_REQ' && (
            <button
              onClick={exportMissingReq}
              className="px-2 py-1.5 bg-red-600 text-white rounded text-mini font-bold uppercase tracking-widest hover:bg-red-700 flex items-center gap-1"
            >
              <Download className="w-3 h-3" />
              Export Missing REQ
            </button>
          )}

          {/* Everything still open, regardless of the current filter. Hidden
              when nothing is outstanding, so it never offers an empty file. */}
          {notClosedCount > 0 && (
            <button
              onClick={exportNotClosed}
              title="Export every ticket that is still Not Closed, ignoring the filters above"
              className="px-2 py-1.5 bg-orange-600 text-white rounded text-mini font-bold uppercase tracking-widest hover:bg-orange-700 flex items-center gap-1"
            >
              <Download className="w-3 h-3" />
              Not Closed ({notClosedCount})
            </button>
          )}

          {/* The filtered rows as text. Beside Export rather than among the
              filters, because it answers the same question the exports do -
              "give me this list" - only for a message instead of a file. */}
          {copyRows.length > 0 && (
            <button
              onClick={copyAll}
              title={`Copy ${copyRows.length.toLocaleString()} ticket(s) \u2014 airline, number, passenger, PNR, one to a line`}
              className="px-2 py-1.5 bg-white text-slate-600 border border-slate-200 rounded text-mini font-bold uppercase tracking-widest hover:bg-slate-50 flex items-center gap-1"
            >
              <Copy className="w-3 h-3" />
              Copy ({copyRows.length.toLocaleString()})
            </button>
          )}

          {/* Export all */}
          <button
            onClick={exportToExcel}
            className="px-2 py-1.5 bg-blue-600 text-white rounded text-mini font-bold uppercase tracking-widest hover:bg-blue-700 flex items-center gap-1"
          >
            <Download className="w-3 h-3" />
            Export XLS
          </button>
          </div>
        </div>
      </div>

      {/* Column-specific filters panel */}
      {showColFilters && (
        <div className="px-4 py-2 bg-blue-50 border-b border-blue-100 flex flex-wrap items-center gap-3 shrink-0">
          <span className="text-micro font-bold uppercase text-blue-500 tracking-wider">Filter by column:</span>
          {/* Ordered to match the table's own columns — A/L then Ticket No —
              so the eye moves the same way in the filter bar as in the rows. */}
          <div className="flex items-center gap-1">
            <span className="text-micro text-blue-400 font-mono uppercase">A/L</span>
            <input
              type="text" placeholder="065, 235"
              title="One airline or several: 065 235, or 065, 235, SV. A ticket shows when it is any of them."
              value={filterAL} onChange={e => setFilterAL(e.target.value)}
              className="w-28 px-1.5 py-1 text-mini font-mono border border-blue-200 rounded focus:outline-none focus:ring-1 ring-blue-400 bg-white"
            />
          </div>
          <div className="flex items-center gap-1">
            <span className="text-micro text-blue-400 font-mono uppercase">Ticket No</span>
            <input
              type="text" placeholder="2540225922"
              title="Full or partial ticket number. The 13-digit form works too — the airline code is ignored."
              value={filterTicket} onChange={e => setFilterTicket(e.target.value)}
              className="w-32 px-1.5 py-1 text-mini font-mono border border-blue-200 rounded focus:outline-none focus:ring-1 ring-blue-400 bg-white"
            />
          </div>
          <div className="flex items-center gap-1">
            <span className="text-micro text-blue-400 font-mono uppercase">Passenger</span>
            <input
              type="text" placeholder="name..."
              value={filterPax} onChange={e => setFilterPax(e.target.value)}
              className="w-32 px-1.5 py-1 text-mini font-mono border border-blue-200 rounded focus:outline-none focus:ring-1 ring-blue-400 bg-white"
            />
          </div>
          <div className="flex items-center gap-1">
            <span className="text-micro text-blue-400 font-mono uppercase">PNR</span>
            <input
              type="text" placeholder="PNR..."
              value={filterPNR} onChange={e => setFilterPNR(e.target.value)}
              className="w-24 px-1.5 py-1 text-mini font-mono border border-blue-200 rounded focus:outline-none focus:ring-1 ring-blue-400 bg-white"
            />
          </div>
          <div className="flex items-center gap-1">
            <span className="text-micro text-blue-400 font-mono uppercase">Cost</span>
            <input
              type="text" inputMode="decimal" placeholder="2,320 or 1000-2000"
              title="Balance payable or fare. 2,320.50 finds that figure; 2320 finds any 2,320.xx; 1000-2000 finds a range. Refunds are found by their size."
              value={filterCost} onChange={e => setFilterCost(e.target.value)}
              className="w-32 px-1.5 py-1 text-mini font-mono border border-blue-200 rounded focus:outline-none focus:ring-1 ring-blue-400 bg-white"
            />
          </div>
          {activeColFilters > 0 && (
            <button
              onClick={() => { setFilterTicket(''); setFilterAL(''); setFilterPax(''); setFilterPNR(''); setFilterCost(''); }}
              className="text-micro text-blue-500 hover:text-blue-700 font-bold underline"
            >
              Clear all
            </button>
          )}
        </div>
      )}

      {/* Find & Replace panel */}
      {showFindReplace && (
        <div className="px-4 py-2 bg-violet-50 border-b border-violet-100 flex flex-wrap items-center gap-3 shrink-0">
          <span className="text-micro font-bold uppercase text-violet-500 tracking-wider">Find &amp; Replace REQ:</span>
          <div className="flex items-center gap-1">
            <span className="text-micro text-violet-400 font-mono">Find</span>
            <input
              type="text" placeholder="current req num..."
              value={findVal} onChange={e => setFindVal(e.target.value)}
              className="w-36 px-1.5 py-1 text-mini font-mono border border-violet-200 rounded focus:outline-none focus:ring-1 ring-violet-400 bg-white"
            />
          </div>
          <span className="text-violet-300 font-bold">→</span>
          <div className="flex items-center gap-1">
            <span className="text-micro text-violet-400 font-mono">Replace</span>
            <input
              type="text" placeholder="new req num..."
              value={replaceVal} onChange={e => setReplaceVal(e.target.value)}
              className="w-36 px-1.5 py-1 text-mini font-mono border border-violet-200 rounded focus:outline-none focus:ring-1 ring-violet-400 bg-white"
            />
          </div>
          {findVal.trim() && (
            <span className={`text-micro font-bold font-mono ${frTargets.length > 0 ? 'text-violet-600' : 'text-slate-400'}`}>
              {frTargets.length} ticket{frTargets.length !== 1 ? 's' : ''} will be updated
            </span>
          )}
          <button
            onClick={applyFindReplace}
            disabled={frBusy || frTargets.length === 0 || !replaceVal.trim()}
            className="px-3 py-1 bg-blue-700 text-white rounded text-mini font-bold uppercase tracking-widest hover:bg-blue-800 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {frBusy ? 'Applying...' : 'Apply'}
          </button>
          <button onClick={() => { setShowFindReplace(false); setFindVal(''); setReplaceVal(''); }} className="text-micro text-violet-400 hover:text-violet-600 font-bold">✕ Close</button>
        </div>
      )}

      {/* Summary row */}
      {/* Wraps rather than runs off. On a phone this strip was 123px wider
          than the screen, which took the "not closed" count and the hint about
          clicking a cell off the edge entirely. The dividers go with it: a
          pipe at the start of a wrapped line reads as a typo. */}
      <div className="touch-compact flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 bg-slate-50 border-b border-slate-200 shrink-0 text-mini font-mono text-slate-500">
        <span>{filtered.length} tickets</span>
        {voidShown.length > 0 && (
          <span className="text-slate-400" title="Listed for reference: a void is in no balance, total or count here">
            + {voidShown.length} void{voidShown.length === 1 ? '' : 's'}
          </span>
        )}
        <span className="text-slate-400 hidden sm:inline">|</span>
        {totalsByCurrency.map(([cur, t], i) => (
          <React.Fragment key={cur}>
            {i > 0 && <span className="text-slate-400 hidden sm:inline">|</span>}
            <span className="inline-flex flex-wrap sm:flex-nowrap items-center gap-x-1.5 sm:whitespace-nowrap">
              {/* The net only: issued, refunds and top-ups are for the reports
                  and the export (the user, 22 Oct 2026). */}
              <b><CopyableAmount label={`Net ${cur}`} value={t.net} fmt={fmt} /></b>
              {/* And the commission in it: net + commission is the fare (the user, 26 Nov 2026). */}
              <span className="text-sky-700"><CopyableAmount label={`Commission ${cur}`} value={t.commission} fmt={fmt} /></span>
            </span>
          </React.Fragment>
        ))}
        {vendorTotals.length > 1 && <>
          <span className="text-slate-400 hidden sm:inline">|</span>
          <span className="inline-flex flex-wrap items-center gap-x-1.5">
            <span className="text-slate-400">by vendor:</span>
            {vendorTotals.map((v, i) => (
              <React.Fragment key={`${v.vendor}|${v.currency}`}>
                {i > 0 && <span className="text-slate-400">·</span>}
                <span className="whitespace-nowrap">
                  <span className="font-bold text-slate-600">{v.vendor}</span>{' '}
                  <CopyableAmount label={`${v.currency} (${v.count})`} value={v.net} fmt={fmt} />
                </span>
              </React.Fragment>
            ))}
          </span>
        </>}
        <span className="text-slate-400 hidden sm:inline">|</span>
        <span className="text-red-500">{filtered.filter(t => !t.reqNum).length} missing req</span>
        <span className="text-slate-400 hidden sm:inline">|</span>
        {/* Top-ups are excluded from both: a balance payment is not a ticket
            that can be reconciled and closed, and counting it as outstanding
            overstated the work left. This is the same rule the Not Closed
            export uses, so the badge and the file agree. */}
        <span className="text-emerald-600">{filtered.filter(t => t.closed && t.status !== 'FUND').length} closed</span>
        <span className="text-orange-600">· {filtered.filter(t => !t.closed && t.status !== 'FUND').length} not closed</span>
        {/* Nothing on screen would otherwise suggest a cell is clickable. */}
        <span className="text-slate-400 hidden sm:inline">|</span>
        <span className="text-slate-400 hidden sm:inline">
          click a cell to copy it · click the source for A/L, ticket, name and PNR{canEdit && ' · the editable ones open for editing'}
        </span>
      </div>

      {/* A phone: one card per ticket. The table is 900px of twenty columns;
          at 375px it showed serial, airline, number, source and status, and
          the passenger, the money and the request were off the edge. */}
      <div className="sm:hidden flex-1 px-3 py-3 space-y-2">
        {paged.map(ticket => {
          const cur = ticketCurrency(ticket);
          const voided = isVoidLine(ticket);
          return (
            <div key={ticket.id} className={`bg-white border rounded-lg px-3 py-2.5 ${
              voided ? 'border-slate-200 opacity-60' : !ticket.reqNum ? 'border-red-200' : 'border-slate-200'}`}>
              <div className="flex items-center gap-2">
                <span className="font-mono font-bold text-[13px] text-slate-800">{ticket.airlineCode ? `${ticket.airlineCode}-` : ''}{ticket.ticketNo}</span>
                <StatusBadge tone={ticketStatus(voided ? 'VOID' : statusOf(ticket))[0]} className="ml-auto">
                  {ticketStatus(voided ? 'VOID' : statusOf(ticket))[1]}
                </StatusBadge>
              </div>
              <div className="text-[12px] text-slate-700 mt-1 truncate">{ticket.passengerName || '—'}</div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1 text-xs text-slate-500">
                <span className={`px-1.5 py-0.5 rounded text-mini font-bold ${getSourceColor(ticket.source || '')}`}>{ticket.source}</span>
                <PaidBy fop={ticket.fop} />
                <span className="font-mono">{ticket.date || 'no date'}</span>
                {ticket.route && <span className="font-mono">{ticket.route}</span>}
                {ticket.pnr && <span className="font-mono">{ticket.pnr}</span>}
              </div>
              <div className="flex items-center gap-2 mt-2">
                {isEditing(ticket.id, 'reqNum') ? <div className="flex-1">{editorInput}</div> : ticket.reqNum ? (
                  <button onClick={() => setProfileReq(ticket.reqNum)}
                    className="font-mono font-bold text-[12px] text-blue-600 underline flex items-center gap-1">
                    <FolderOpen className="w-3.5 h-3.5" /> {ticket.reqNum}
                  </button>
                ) : canEdit && !voided ? (
                  <button onClick={() => startEdit(ticket, 'reqNum')}
                    className="text-xs font-bold text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1">+ Add REQ</button>
                ) : (
                  <span className="text-xs font-bold text-red-600">No REQ</span>
                )}
                <span className={`ml-auto font-mono font-bold text-[14px] ${(ticket.amount ?? 0) < 0 ? 'text-red-600' : 'text-slate-800'}`}>
                  {fmt(ticket.amount ?? 0)} <span className="text-mini text-slate-400">{cur}</span>
                </span>
              </div>
              {!voided && ticket.status !== 'FUND' && (
                <div className="mt-2">
                  {onUpdateClosed && (!canClose || canClose(ticket)) ? (
                    <button onClick={() => onUpdateClosed(ticket.id, !ticket.closed)}
                      className={`${badgeClass(ticket.closed ? 'success' : 'warning')} py-1`}>
                      {ticket.closed ? <CheckCircle2 className="w-3 h-3" /> : <Circle className="w-3 h-3" />}
                      {ticket.closed ? 'Closed' : 'Not closed'}
                    </button>
                  ) : (
                    <StatusBadge tone={ticket.closed ? 'success' : 'warning'}>
                      {ticket.closed ? 'Closed' : 'Not closed'}
                    </StatusBadge>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {shown.length === 0 && (
          <div className="py-10 text-center text-slate-400 text-sm">No tickets found matching your filters.</div>
        )}
      </div>

      {/* Table */}
      <div className="hidden sm:block flex-1 mx-4 my-4 bg-white border border-slate-200 rounded-lg overflow-auto">
        <table className="w-full text-left border-collapse min-w-[900px]">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 sticky top-0 z-10 shadow-sm">
              {/* Sortable headers cycle ascending -> descending -> unsorted. */}
              {([
                ['Serial',     'serial'],
                ['A/L',        'airlineCode'],
                ['Ticket No.', 'ticketNo'],
                ['Source',     'source'],
                ['Status',     'status'],
                ['Date',       'date'],
                ['Route',      'route'],
                ['Travel',     'travel'],
                ['Cabin',      'cabin'],
                ['Fare',       'totalDoc'],
                ['Commission', 'commission'],
                ['Balance Payable', 'amount'],
                // Money in the row the vendor's own document does not bill.
                ['Adj.',       'adjustment'],
                ['Curr',       'currency'],
                ['PNR',        'pnr'],
                ['Passenger',  'passengerName'],
                ['Req Num',    'reqNum'],
                // Whose ticket, from the team's Airtable - only where it is known.
                ...(companyOf ? [['Company', null]] : []),
                // The vendor's own reference for the document — their invoice
                // number, where they give one. Req Num is what WE called the
                // request; this is what THEY call the bill, and a dispute is
                // argued in their numbering, not ours.
                ['Vendor Ref', 'vendorReference'],
                // Recon is derived entirely from Req Num — a row is MATCHED
                // exactly when it has one — so sorting it would just be the
                // Req Num sort with less information in it.
                ['Recon',      null],
                ['Closed',     'closed'],
              ] as [string, Exclude<SortKey, null> | null][]).map(([label, key]) => (
                <th
                  key={label}
                  onClick={key ? () => toggleSort(key) : undefined}
                  title={key ? `Sort by ${label}` : undefined}
                  className={`px-3 py-2 text-micro font-bold uppercase whitespace-nowrap ${
                    key
                      ? `cursor-pointer select-none hover:text-slate-700 ${sortKey === key ? 'text-blue-600' : 'text-slate-500'}`
                      : 'text-slate-500'
                  }`}
                >
                  {label}{key ? sortArrow(key) : ''}
                </th>
              ))}
              {onDelete && <th className="px-3 py-2 text-micro font-bold text-slate-500 uppercase text-right">Del</th>}
            </tr>
          </thead>
          {/* Click any cell you cannot edit to copy what it says.
              Delegated to the tbody rather than attached per cell, so it
              covers every column — including ones added later — without
              eighteen near-identical handlers. */}
          <tbody className="text-xs font-mono" onClick={handleCellClick}>
            {paged.map(ticket => {
              if (isVoidLine(ticket)) return <VoidLine key={ticket.id} ticket={ticket} withDelete={!!onDelete} withCompany={!!companyOf} />;
              const rowCurrency = ticketCurrency(ticket);
              return (
                <tr key={ticket.id} className={`border-b border-slate-100 hover:bg-slate-50 ${!ticket.reqNum ? 'bg-red-50/20' : ''}`}>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {ticket.serial != null ? (
                      <span className="text-slate-500">{ticket.serial}</span>
                    ) : <span className="text-slate-400">—</span>}
                    {serialGapBefore.has(ticket.id) && (
                      <span className="ml-1.5 bg-red-100 text-red-700 px-1 py-0.5 rounded text-micro font-bold">
                        GAP −{serialGapBefore.get(ticket.id)}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-center">
                    {ticket.airlineCode
                      ? <span
                          title={airlineName(ticket.airlineCode) || `Airline code ${ticket.airlineCode}`}
                          className="font-mono font-black text-xs text-slate-700 bg-slate-100 px-1.5 py-0.5 rounded"
                        >{ticket.airlineCode}</span>
                      : <span className="text-slate-400 text-micro">—</span>
                    }
                  </td>
                  <td className="px-3 py-2 font-bold select-all whitespace-nowrap">
                    {ticket.ticketNo}
                    {ticket.isDuplicate && (
                      <span className="ml-1.5 bg-amber-400 text-black px-1 py-0.5 rounded text-micro font-bold">DUP</span>
                    )}
                    {/* A refund filed under a number of its own — a refund
                        application — says which ticket it pays back. Shown
                        only when the two differ: a refund filed under the
                        ticket's own number already says it. Search finds it
                        by either number. */}
                    {/* From their sheet or by hand, and no supplier report has
                        carried it yet. 7,025.00 on 5513408117 sat as an RTS
                        refund that way while RTS's report never showed it. */}
                    {unconfirmed(ticket) && (
                      <span className="block text-micro font-normal text-violet-600 select-none"
                        title={`Recorded from ${ticket.reportName || 'their sheet'}. No ${ticket.source} report has carried it yet - it is confirmed when one does, at the same amount.`}>
                        not confirmed by {ticket.source}
                      </span>
                    )}
                    {/* A reissue at no charge: 0.00 here because the fare
                        is on the ticket it replaced. Said, so a zero row
                        does not read as a price nobody entered. */}
                    {/* Sold on one request, refunded on another: what the
                        other half is filed under, on each half. */}
                    {(() => {
                      const sp = splitOf(ticket);
                      if (!sp) return null;
                      const refund = (ticket.amount || 0) < 0;
                      return (
                        <span className="block text-micro font-bold text-violet-700 bg-violet-50 rounded px-1 mt-0.5 select-none w-fit"
                          title={`Sold under ${sp.sale}, refunded under ${sp.refund}`}>
                          ⇄ {refund ? `sold under ${sp.sale}` : `refunded under ${sp.refund}`}
                        </span>
                      );
                    })()}
                    {isFreeReissue(ticket) && (() => {
                      const own = (ticket.ticketNo || '').replace(/\D/g, '').slice(-10);
                      const c = chainOf(own, chainIdx);
                      const before = c.position > 0 ? c.documents[c.position - 1] : '';
                      return (
                        <span className="block text-micro font-normal text-sky-600 select-none"
                          title={c.documents.length > 1 ? `The chain: ${c.documents.join(' → ')}` : 'Reissued at no charge'}>
                          free reissue{before ? ` of ${before}` : ''}
                        </span>
                      );
                    })()}
                    {/* A debit or credit memo: the ticket the airline charged
                        or credited us over, as BSP's +RTDN line names it. */}
                    {/^(ADM|ACM)$/i.test(ticket.status || '') && ticket.relatedTicket && (
                      <span className="block text-micro font-normal text-violet-600 select-none"
                        title={`${(ticket.status || '').toUpperCase() === 'ADM' ? 'Debit' : 'Credit'} memo on ticket ${ticket.relatedTicket}`}>
                        {(ticket.status || '').toUpperCase()} on {ticket.relatedTicket}
                      </span>
                    )}
                    {!/^(ADM|ACM)$/i.test(ticket.status || '') && (() => {
                      /* What a refund is paying back. The document it names
                         is often a reissue whose own value is the change fee —
                         20.00 against a refund of 48,890 — so the line also
                         names the original the money sits on. */
                      if ((ticket.amount ?? 0) >= 0) return null;
                      const own = (ticket.ticketNo || '').replace(/\D/g, '').slice(-10);
                      const named = ticket.relatedTicket || own;
                      const chain = chainOf(named, chainIdx);
                      const viaReissue = chain.original !== named;
                      if (named === own && !viaReissue) return null;
                      return (
                        <span className="block text-micro font-normal text-violet-600 select-none"
                          title={`Refunds ${named}`
                            + (viaReissue ? `, a reissue. The chain: ${chain.documents.join(' → ')}` : '')}>
                          ↩ refunds {named}
                          {viaReissue && <span className="text-violet-400"> · reissue of {chain.original}</span>}
                        </span>
                      );
                    })()}
                  </td>
                  <td className="px-3 py-2 cursor-copy" data-copy-row={ticket.id}
                      title="Copy the ticket — airline, number, passenger, PNR">
                    <span className={`px-1.5 py-0.5 rounded text-micro font-sans font-bold uppercase ${getSourceColor(ticket.source || '')}`}>
                      {ticket.source || 'UNKNOWN'}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    {ticket.status
                      ? <StatusBadge tone={ticketStatus(statusOf(ticket))[0]}>{ticketStatus(statusOf(ticket))[1]}</StatusBadge>
                      : <span className="text-slate-400">—</span>
                    }
                    <PaidBy fop={ticket.fop} className="ml-1" />
                  </td>
                  {/* Only a missing date opens an editor. One already
                      recorded is plain text, exactly as it has always been. */}
                  <td className="px-3 py-2 text-slate-500 whitespace-nowrap">
                    {isEditing(ticket.id, 'date') ? editorDate
                      : !missingDate(ticket.date) ? ticket.date
                      : canSetDate(ticket) ? (
                        <span
                          data-editable
                          onClick={() => startEdit(ticket, 'date')}
                          title={ticket.date
                            ? `This row says ${ticket.date}, which is what an empty date becomes`
                              + ` when something converts it to a number and back. It sits in no`
                              + ` real period. Click to set the date it actually happened.`
                            : 'This row has no date, so it sits in no period. Click to set one.'}
                          className="text-red-500 italic font-bold cursor-pointer
                                     hover:bg-red-50 px-1 py-0.5 rounded"
                        >{ticket.date ? `[${ticket.date}]` : '[+ DATE]'}</span>
                      ) : <span className="text-red-400 italic">no date</span>}
                  </td>
                  <td className="px-3 py-2 text-mini text-slate-400">
                    {isEditing(ticket.id, 'route') ? editorInput : (
                      <span
                        data-editable
                        onClick={() => startEdit(ticket, 'route')}
                        className={canEdit ? 'cursor-pointer hover:bg-slate-100 px-1 py-0.5 rounded' : ''}
                        title={canEdit ? 'Click to edit route' : undefined}
                      >
                        {ticket.route || '—'}
                      </span>
                    )}
                  </td>
                  {/* Travel is read off the route, so editing the route above
                      is how this changes; it has no editor of its own. */}
                  <td className="px-3 py-2">
                    <TravelBadge route={ticket.route} />
                  </td>
                  <td className="px-3 py-2">
                    {isEditing(ticket.id, 'cabinClass') ? editorSelect : (
                      <span
                        data-editable
                        onClick={() => startEdit(ticket, 'cabinClass')}
                        className={canEdit ? 'cursor-pointer hover:bg-slate-100 px-1 py-0.5 rounded inline-block' : ''}
                        title={canEdit ? 'Click to set the cabin' : undefined}
                      >
                        <CabinBadge cabin={ticket.cabinClass} raw={ticket.cabinRaw} />
                      </span>
                    )}
                  </td>
                  {/* Negative values must render, not collapse to an em-dash:
                      a refund's clawed-back commission is real data, and
                      hiding it makes the net amount look unexplainable. */}
                  <td className="px-3 py-2 text-slate-500">{ticket.totalDoc ? fmt(ticket.totalDoc) : '—'}</td>
                  <td className={`px-3 py-2 ${ticket.commission < 0 ? 'text-red-500' : 'text-slate-400'}`}>
                    {ticket.commission ? fmt(ticket.commission) : '—'}
                  </td>
                  <td className={`px-3 py-2 font-bold ${ticket.amount < 0 ? 'text-red-600' : ''}`}>
                    {isEditing(ticket.id, 'amount') ? editorInput : (
                      <span
                        className={canEdit ? 'cursor-pointer hover:bg-slate-100 px-1 py-0.5 rounded' : ''}
                        data-editable
                        onClick={() => startEdit(ticket, 'amount')}
                        title={canEdit ? 'Click to edit amount' : undefined}
                      >
                        {ticket.amount < 0 ? '-' : ''}{fmt(Math.abs(ticket.amount))}
                      </span>
                    )}
                    {afterClose?.get(ticket.id) && (
                      <ChangedBadge history={afterClose.get(ticket.id)!} />
                    )}
                  </td>
                  {/* Money in the row the vendor's own document does not
                      bill. Editable so it can be cleared the moment it is
                      settled with the client, which is the only way the
                      column ever empties. */}
                  <td className="px-3 py-2">
                    {isEditing(ticket.id, 'adjustment') ? editorInput : (
                      <span
                        className={`${canEdit ? 'cursor-pointer px-1 py-0.5 rounded' : ''} ${
                          ticket.adjustment == null
                            ? 'text-slate-400'
                            : 'font-bold text-amber-700 bg-amber-50 hover:bg-amber-100'}`}
                        data-editable
                        onClick={() => startEdit(ticket, 'adjustment')}
                        title={ticket.adjustmentNote
                          || (canEdit ? 'Click to set what this row carries above its own fare'
                                      : undefined)}
                      >
                        {ticket.adjustment == null ? '—'
                          : `${ticket.adjustment > 0 ? '+' : ''}${fmt(ticket.adjustment)}`}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-micro font-bold text-slate-400 whitespace-nowrap">
                    {rowCurrency}
                    {/* Bought in dollars and kept in dirhams. Said on the row,
                        because their sheet and the receipt still say dollars. */}
                    {ticket.originalCurrency && (
                      <span className="block font-normal text-amber-600"
                        title={`Bought in ${ticket.originalCurrency}: ${fmt(ticket.originalAmount ?? 0)}`
                          + ` ${ticket.originalCurrency} × ${ticket.fxRate ?? ''} = ${fmt(ticket.amount)} ${rowCurrency}`}>
                        was {ticket.originalCurrency} {fmt(ticket.originalAmount ?? 0)}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-slate-600">
                    {isEditing(ticket.id, 'pnr') ? editorInput : (
                      <span
                        className={canEdit ? 'cursor-pointer hover:bg-slate-100 px-1 py-0.5 rounded' : ''}
                        data-editable
                        onClick={() => startEdit(ticket, 'pnr')}
                        title={canEdit ? 'Click to edit PNR' : undefined}
                      >
                        {ticket.pnr || '—'}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-slate-500 max-w-[140px]">
                    {isEditing(ticket.id, 'passengerName') ? editorInput : (
                      <span
                        className={`block truncate ${canEdit ? 'cursor-pointer hover:bg-slate-100 px-1 py-0.5 rounded' : ''}`}
                        data-editable
                        onClick={() => startEdit(ticket, 'passengerName')}
                        title={canEdit ? (ticket.passengerName || 'Click to edit name') : ticket.passengerName}
                      >
                        {ticket.passengerName || '—'}
                      </span>
                    )}
                  </td>
                  {/* Two actions on one cell, and they must not fight. Admins
                      edit req numbers constantly - 388 of them last month - so
                      the click stays the editor it has always been, and the
                      profile gets a control of its own rather than stealing
                      it. A cell that does something different depending on
                      where in it you land is worse than a second button. */}
                  <td className="px-3 py-2">
                    {isEditing(ticket.id, 'reqNum') ? editorInput : (
                      <div className="flex items-center gap-1 group/req">
                        <div
                          className={`font-bold inline-block px-1 py-0.5 rounded ${canEdit ? 'cursor-pointer hover:bg-slate-100' : ''} ${ticket.reqNum ? 'text-blue-600 underline' : 'text-red-400 italic'}`}
                          data-editable
                          onClick={() => startEdit(ticket, 'reqNum')}
                          title={canEdit ? 'Click to edit' : undefined}
                        >
                          {ticket.reqNum || '[+ ADD]'}
                        </div>
                        {ticket.reqNum && (
                          <button
                            onClick={e => { e.stopPropagation(); setProfileReq(ticket.reqNum); }}
                            title={`Open everything booked under ${ticket.reqNum}`}
                            className="shrink-0 p-0.5 rounded text-slate-400 hover:text-purple-600
                                       hover:bg-purple-50 opacity-0 group-hover/req:opacity-100
                                       focus:opacity-100 transition">
                            <FolderOpen className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                  {companyOf && (
                    <td className="px-3 py-2 text-mini font-bold text-blue-700 whitespace-nowrap">
                      {companyOf(ticket) || <span className="text-slate-400 font-normal">—</span>}
                    </td>
                  )}
                  <td className="px-3 py-2 font-mono text-mini text-slate-600 whitespace-nowrap"
                      title={ticket.vendorReference || undefined}>
                    {vendorRef(ticket) || <span className="text-slate-400">—</span>}
                  </td>
                  <td className={`px-3 py-2 font-bold text-micro ${!ticket.reqNum ? 'text-red-600' : 'text-emerald-600'}`}>
                    {!ticket.reqNum ? 'NEED REQ' : 'MATCHED'}
                  </td>
                  <td className="px-3 py-2">
                    {onUpdateClosed && (!canClose || canClose(ticket)) ? (
                      <button
                        onClick={() => onUpdateClosed(ticket.id, !ticket.closed)}
                        title={ticket.closed ? 'Click to reopen' : 'Click to close'}
                        className={`${badgeClass(ticket.closed ? 'success' : 'warning')} transition-colors hover:brightness-95`}
                      >
                        {ticket.closed ? <CheckCircle2 className="w-2.5 h-2.5" /> : <Circle className="w-2.5 h-2.5" />}
                        {ticket.closed ? 'Closed' : 'Not closed'}
                      </button>
                    ) : (
                      <StatusBadge tone={ticket.closed ? 'success' : 'warning'}>
                        {ticket.closed ? 'Closed' : 'Not closed'}
                      </StatusBadge>
                    )}
                  </td>
                  {onDelete && (
                    <td className="px-3 py-2 text-right">
                      <button onClick={() => onDelete(ticket.id)} className="text-slate-400 hover:text-red-500 font-bold text-xs transition-colors">✕</button>
                    </td>
                  )}
                </tr>
              );
            })}
            {shown.length === 0 && (
              <tr>
                <td colSpan={(onDelete ? 22 : 21) + (companyOf ? 1 : 0)} className="px-4 py-10 text-center text-slate-400 font-sans text-sm">
                  No tickets found matching your filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-4 py-2 bg-white border-t border-slate-200 text-mini font-mono text-slate-500">
          <span>Page {page + 1} of {totalPages} · showing {paged.length} of {shown.length}</span>
          <div className="flex items-center gap-1">
            <button onClick={() => setPage(0)} disabled={page === 0} className="px-2 py-1 rounded border border-slate-200 hover:bg-slate-50 disabled:opacity-30">«</button>
            <button onClick={() => setPage(p => Math.max(0, p - 1))} disabled={page === 0} className="px-2 py-1 rounded border border-slate-200 hover:bg-slate-50 disabled:opacity-30">‹ Prev</button>
            <button onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))} disabled={page >= totalPages - 1} className="px-2 py-1 rounded border border-slate-200 hover:bg-slate-50 disabled:opacity-30">Next ›</button>
            <button onClick={() => setPage(totalPages - 1)} disabled={page >= totalPages - 1} className="px-2 py-1 rounded border border-slate-200 hover:bg-slate-50 disabled:opacity-30">»</button>
          </div>
        </div>
      )}
    </div>
  );
};
