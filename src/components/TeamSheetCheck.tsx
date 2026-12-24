import React, { useState, useRef, useMemo, useEffect } from 'react';
import { PageHeader, PageTitle } from './ui/PageHeader';
import { FileSearch } from 'lucide-react';
import { Ticket, PendingTicket } from '../types';
import {
  Upload, AlertTriangle, CheckCircle2, X, Loader2, FileSpreadsheet, Download,
  ChevronDown, ChevronRight, Info, ArrowLeftRight, FolderOpen, Copy, ClipboardCheck, Plus, RefreshCw,
} from 'lucide-react';
import { Dialog } from './ui/Dialog';
import { readFileAsText } from '../core/ImportEngine';
import Papa from 'papaparse';
import { AirtableService } from '../services/AirtableService';
import { rowsToCsv } from '../core/integrations/airtable';
import { parseTeamSheet, TeamSheetRow } from '../core/parsers/teamSheet';
import { countsAgree,
  compareTeamSheet, TeamSheetReport, Finding, Verdict, VERDICT_LABEL, VERDICT_RANK, rowsForReview, whoActs,
} from '../core/helpers/teamSheetCompare';
import { writeClipboard } from '../utils/clipboard';
import { addabilityByKey, findingKey, proposalsByKey, neverByHand } from '../core/helpers/addFromSheet';
import { whyNotConfirmable } from '../core/helpers/pendingFromFindings';
import { TeamSheetMemoryService } from '../services/TeamSheetMemoryService';
import { explanationKey, fingerprint, snapRows, sheetDiff, type Explanation, type SheetDiff } from '../core/helpers/sheetMemory';
import { priceReview, type PriceLine } from '../core/helpers/priceReview';
import type { ProfitSheetRow } from '../core/helpers/aviationProfit';
import { PROFIT_FROM } from '../core/config/profit';
import { PriceReview, priceBlockers } from './PriceReview';
import { reqTokensOf } from '../core/helpers/reqTokens';
import { withoutAvMark } from '../core/helpers/aviationMark';

const xlsx = () => import('xlsx');

/**
 * The aviation team's sheet against ours, before a flight sheet is closed.
 *
 * The team books the travel and records every ticket against its request;
 * accounting records the same tickets from what the suppliers bill. The two
 * lists are meant to be the same list, and until now the only way to check
 * that was by eye, a page at a time, which is why nobody did it.
 *
 * Nothing here writes. Their sheet is a claim about what was booked, and the
 * useful question about a claim is where it and the ledger disagree - so the
 * screen answers that and stops. Acting on a finding is a separate decision
 * made on a separate screen, with the audit trail that comes with it.
 */

const money = (n: number) =>
  Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** How each verdict reads. Money findings in red; the two that are states of
 *  the world rather than disagreements in grey, so they never look like work. */
const TONE: Record<Verdict, { chip: string; band: string; money: boolean }> = {
  REQ_DIFFERS:          { chip: 'bg-red-100 text-red-700',        band: 'border-red-300',     money: true },
  NOT_IN_LEDGER:        { chip: 'bg-red-100 text-red-700',        band: 'border-red-200',     money: true },
  REFUND_NOT_IN_LEDGER: { chip: 'bg-red-100 text-red-700',        band: 'border-red-200',     money: true },
  REFUND_AWAITING_BILLING: { chip: 'bg-sky-100 text-sky-700',      band: 'border-sky-200',     money: false },
  NOT_ON_SHEET:         { chip: 'bg-amber-100 text-amber-800',    band: 'border-amber-200',   money: true },
  REFUND_NOT_ON_SHEET:  { chip: 'bg-amber-100 text-amber-800',    band: 'border-amber-200',   money: true },
  REFUND_DIFFERS:       { chip: 'bg-amber-100 text-amber-800',    band: 'border-amber-200',   money: true },
  PRICE_DIFFERS:        { chip: 'bg-amber-100 text-amber-800',    band: 'border-amber-200',   money: true },
  NAME_DIFFERS:         { chip: 'bg-amber-100 text-amber-800',    band: 'border-amber-200',   money: true },
  OURS_LOOKS_WRONG:     { chip: 'bg-red-100 text-red-700',        band: 'border-red-200',     money: true },
  TWICE_ON_THEIR_SHEET: { chip: 'bg-amber-100 text-amber-800',    band: 'border-amber-200',   money: true },
  REFUND_OTHER_NUMBER:  { chip: 'bg-amber-100 text-amber-800',    band: 'border-amber-200',   money: true },
  NO_TICKET_NUMBER:     { chip: 'bg-amber-100 text-amber-800',    band: 'border-amber-200',   money: true },
  UNREADABLE:           { chip: 'bg-amber-100 text-amber-800',    band: 'border-amber-200',   money: true },
  REQ_RELATED:          { chip: 'bg-sky-100 text-sky-700',         band: 'border-sky-200',     money: false },
  FILED_ELSEWHERE:      { chip: 'bg-sky-100 text-sky-700',         band: 'border-sky-200',     money: false },
  CONJUNCT_ALREADY_HELD:{ chip: 'bg-sky-100 text-sky-700',         band: 'border-sky-200',     money: false },
  CONJUNCT_OF_MISSING:  { chip: 'bg-sky-100 text-sky-700',         band: 'border-sky-200',     money: false },
  VOID_NOT_BILLED:      { chip: 'bg-slate-100 text-slate-500',    band: 'border-slate-200',   money: false },
  REISSUE_NO_CHARGE:    { chip: 'bg-slate-100 text-slate-500',    band: 'border-slate-200',   money: false },
  REISSUE_RESIDUAL:     { chip: 'bg-slate-100 text-slate-500',    band: 'border-slate-200',   money: false },
  VOID_AND_ISSUED:      { chip: 'bg-amber-100 text-amber-800',    band: 'border-amber-200',   money: true },
  VOID_BUT_BILLED:      { chip: 'bg-red-100 text-red-700',        band: 'border-red-200',     money: true },
  OK:                   { chip: 'bg-emerald-100 text-emerald-700',band: 'border-emerald-200', money: false },
};

/** What each verdict means, said once at the top of its group rather than
 *  repeated on every row. */
const WHY: Record<Verdict, string> = {
  REQ_DIFFERS:
    'Both sides hold the ticket and each has filed it under a different request. This is'
    + ' the one disagreement where every count still looks right: two requests are wrong at'
    + ' once — one carrying a cost that is not its own, the other short of one that is —'
    + ' and neither total says so. Settle which request is correct before closing either.',
  NOT_IN_LEDGER:
    'On their sheet and nowhere in our books. Either the supplier has not billed it yet,'
    + ' or an import missed it. Worth checking before the sheet is signed off.',
  REFUND_NOT_IN_LEDGER:
    'They booked a refund and our books hold none. This is money we are owed and have'
    + ' not recorded receiving.',
  REFUND_AWAITING_BILLING:
    'A refund they have applied for and our books do not hold yet. A refund reaches us with'
    + " the supplier's billing - for a BSP ticket, the next IATA billing - so until a billing"
    + ' after it is imported it is on its way, not missing. Each row says how far the latest'
    + ' billing we hold reaches; a refund applied before that date is missing.',
  NOT_ON_SHEET:
    'In our books under a request their sheet covers, and not on their sheet at all.'
    + ' Either their record is short a ticket, or ours carries one that belongs elsewhere.',
  REFUND_NOT_ON_SHEET:
    'We hold a refund their sheet does not show. Their record may be behind, or the credit'
    + ' belongs to another booking.',
  REFUND_DIFFERS:
    'Both sides refunded, and the two figures are further apart than rounding can'
    + ' explain. Their refund carries the same uplift their cost does — measured across a'
    + ' full export it runs under three per cent — so only the gaps wider than that are'
    + ' listed here. Something on one of the two sides is wrong.',
  PRICE_DIFFERS:
    'Both sides hold the ticket and the money is not the same: their price against our payable'
    + ' and our fare, in one currency or at the fixed rate between two. Also here: a ticket their'
    + ' sheet gives no price, one it prices on two rows while we hold one, and a booking with more'
    + ' purchases on one side than on the other - each names the figures and which side lacks what.',
  NAME_DIFFERS:
    'The ticket number is on both sides and the passenger is not the same: their row names somebody'
    + ' who is nobody on that booking in our books. Usually their row carries another ticket\'s number -'
    + ' the money then sits on the wrong passenger, or in the wrong file, on one of the two sides. Their'
    + ' habit of writing the first passenger on every ticket of a group is not listed here.',
  OURS_LOOKS_WRONG:
    'Nothing to do with their sheet: our own books hold the same sale or the same refund of one ticket'
    + ' twice, or refund more than the ticket cost. The file\'s total is wrong until it is settled.',
  TWICE_ON_THEIR_SHEET:
    'Their sheet states a refund for one ticket on more than one row. Their normal shape is'
    + ' two rows — one Issued, one Cancelled/Refunded — with only the second carrying a'
    + ' figure; these carry two. Until their record settles on one number there is nothing'
    + ' ours can be compared against, so the refund check stands aside for them.',
  REFUND_OTHER_NUMBER:
    'Their sheet refunds one ticket of a booking, and our books hold a refund of the same amount,'
    + ' on the same PNR, under another ticket of it - one their sheet does not refund. It is one'
    + ' refund, held on both sides: their refund row names the wrong ticket. Nothing is missing on'
    + ' our side; the team should write the number we name on their refund row.',
  REQ_RELATED:
    'Each side files it under a different request, and the ledger already records those'
    + ' two as one piece of work — a cash-paid ticket raised under its own number beside'
    + ' the request it was split from. Listed so it is seen, not so it is chased.',
  UNREADABLE:
    'Their ticket column holds something other than a ticket number — a word such as "EMD",'
    + ' the passenger\'s name, or a number Excel rounded away (6.55512E+11). Where the PNR'
    + ' identifies the ticket and it is in our books, nothing is missing on our side: the row'
    + ' only needs the team to write the number in.',
  FILED_ELSEWHERE:
    'The carriers that issue no IATA ticket give a booking reference that is both the'
    + ' booking and the document, and the two systems put it in different columns — theirs'
    + ' in the ticket column, ours in the PNR. Nothing is missing here; it is the same'
    + ' booking read from two sides.',
  NO_TICKET_NUMBER:
    'Their sheet marks these issued or refunded and leaves the ticket number blank, so'
    + ' nothing can be matched on them. Their held options are not here — a booking on hold'
    + ' has no ticket for our books to be missing, and those are counted at the top instead.'
    + ' These are different: the ticket exists and its number was never written down.',
  VOID_BUT_BILLED:
    'The last word on their sheet is Void, and our books hold each as a sale with no refund or'
    + ' void against it - the supplier billed it. Either the supplier charged for a ticket that was'
    + ' voided, and the money is to be claimed back, or it was never voided and their sheet is wrong.',
  VOID_AND_ISSUED:
    'Their sheet both issues and voids these, on the same date, so it cannot say which came'
    + ' last. A ticket voided and then issued again under the same number is live and we do'
    + ' not have it; one voided after issue is nothing at all. Four of them carry five'
    + ' figures, which is why they are asked about rather than assumed.',
  REISSUE_NO_CHARGE:
    'Their sheet reissues these and charges nothing for them — the fare was paid on the'
    + ' original ticket and this is the same journey re-documented, usually a change the'
    + ' airline made. No supplier bills them, so our books are right to be without them.'
    + ' Shown in grey because there is nothing to do: a reissue that DOES carry a charge'
    + ' is real money and stays in the list above.',
  REISSUE_RESIDUAL:
    'A reissue that cost less than the ticket it replaced: the airline held the difference on a'
    + ' document of its own (an EMD issued in exchange for the old ticket) and paid it back. Their'
    + ' sheet carries the reissue; this refund is part of it, not a refund of a ticket of its own,'
    + ' so it is left out of the refund count on both sides.',
  CONJUNCT_OF_MISSING:
    'The second booklet of a conjunction ticket whose first number is not in our books either.'
    + ' It is one ticket: the first number is listed as missing, with the fare, and this booklet'
    + ' carries none of its own - so it is not a second ticket to record.',
  CONJUNCT_ALREADY_HELD:
    'One passenger, one fare, two ticket numbers. Their sheet names both coupons; the'
    + ' supplier bills the fare on one of them and the other carries nothing of its own,'
    + ' so our books hold the booking under the sibling and not under this number.'
    + ' Nothing is missing — comparing document numbers made it look that way, and each'
    + ' of these rows was about to be offered for entry at half the fare a second time.',
  VOID_NOT_BILLED:
    'Issued and voided on their side, so no supplier ever billed it. Its absence from our'
    + ' books is correct — listed so nobody goes looking for it.',
  OK: 'The ticket is in both, and the refunds agree.',
};

/** The two verdicts that describe a ticket to add rather than a
 *  disagreement to settle. Everything else the check finds is already in the
 *  books somewhere, and "adding" it would make a second copy. */
const PROPOSABLE_VERDICTS = new Set<Verdict>(['NOT_IN_LEDGER', 'REFUND_NOT_IN_LEDGER', 'REISSUE_NO_CHARGE']);
/** Theirs to fix, but it leaves the counts apart, and a file is not closed
 *  until they agree - so it is listed with the things to settle, not folded
 *  under "their sheet to tidy - nothing missing on our side". KSAML2025's
 *  three refunds (4,480 AED) were counted red in the table of documents and
 *  shown nowhere else (15 Nov 2026). */
const COUNT_GAP = new Set<Verdict>(['REFUND_NOT_ON_SHEET']);
/** Stable, so a screen given no reissue links does not recompare on every render. */
const NO_EXCHANGES: { ticketNo: string; replacedTicket: string }[] = [];

const Tile: React.FC<{ label: string; value: React.ReactNode; tone?: string; sub?: string }> =
  ({ label, value, tone, sub }) => (
  <div className="bg-white border border-slate-200 rounded-lg px-3 py-2.5">
    <div className={`font-mono font-bold text-lg ${tone ?? 'text-slate-700'}`}>{value}</div>
    <div className="text-micro uppercase text-slate-400 font-bold mt-0.5">{label}</div>
    {sub && <div className="text-mini text-slate-500 mt-0.5">{sub}</div>}
  </div>
);

const DocTypeTable: React.FC<{ docTypes: TeamSheetReport['docTypes'] }> = ({ docTypes }) => {
  const [open, setOpen] = useState<string | null>(null);
  const kinds = [['tickets', 'Tickets'], ['refunds', 'Refunds'], ['emds', 'EMDs'], ['voids', 'Voids']] as const;
  const chips = (xs: string[]) => (
    <div className="flex flex-wrap gap-1 mt-1.5">
      {xs.map(x => <span key={x} className="font-mono text-mini bg-slate-100 text-slate-700 rounded px-1.5 py-0.5">{x}</span>)}
    </div>
  );
  return (
    <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      <table className="w-full text-xs">
        <thead className="bg-slate-50 border-b border-slate-200">
          <tr className="text-mini font-bold uppercase tracking-wide text-slate-500">
            <th className="px-3 py-2 text-left">Document</th>
            <th className="px-3 py-2 text-right">In our books</th>
            <th className="px-3 py-2 text-right">On their sheet</th>
            <th className="px-3 py-2 text-left">Missing on their sheet</th>
            <th className="px-3 py-2 text-left">Missing in our books</th>
          </tr>
        </thead>
        <tbody>
          {kinds.map(([k, label]) => {
            const d = docTypes[k];
            return (
              <tr key={k} className="border-b border-slate-50 align-top">
                <td className="px-3 py-2 font-bold text-slate-700">{label}</td>
                <td className="px-3 py-2 text-right font-mono">{d.ours}</td>
                <td className="px-3 py-2 text-right font-mono">
                  {d.theirs}
                  {/* One PNR can be two of our tickets, so these are why the
                      counts can differ with nothing missing either side. */}
                  {!!d.byPnrOnly && (
                    <span className="block font-sans text-mini text-slate-500 whitespace-nowrap"
                      title="Rows on their sheet with no ticket number, matched to ours by PNR. One PNR can be several of our tickets.">
                      {d.byPnrOnly} by PNR only
                    </span>
                  )}
                  {!!d.conjunctions?.length && (
                    <span className="block font-sans text-mini text-sky-700 whitespace-nowrap"
                      title={`Second coupon of a conjunction ticket - one passenger, one fare, billed on the first number: ${d.conjunctions.join('; ')}`}>
                      + {d.conjunctions.length} conjunction coupon{d.conjunctions.length === 1 ? '' : 's'}
                    </span>
                  )}
                </td>
                <td className="px-3 py-2">
                  {d.missingOnTheirs.length
                    ? <button onClick={() => setOpen(open === k + 'T' ? null : k + 'T')} className="font-mono font-bold text-red-600 hover:underline">
                        {d.missingOnTheirs.length}</button>
                    : <span className="text-emerald-600">none</span>}
                  {open === k + 'T' && chips(d.missingOnTheirs)}
                </td>
                <td className="px-3 py-2">
                  {d.missingInOurs.length
                    ? <button onClick={() => setOpen(open === k + 'O' ? null : k + 'O')} className="font-mono font-bold text-red-600 hover:underline">
                        {d.missingInOurs.length}</button>
                    : <span className="text-emerald-600">none</span>}
                  {open === k + 'O' && chips(d.missingInOurs)}
                  {/* Not in our books and nothing to do - each says why. */}
                  {!!d.noted?.length && (
                    <button onClick={() => setOpen(open === k + 'N' ? null : k + 'N')}
                      className="block text-mini text-slate-500 hover:underline">
                      + {d.noted.length} with nothing to do</button>
                  )}
                  {open === k + 'N' && chips(d.noted ?? [])}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="px-3 py-1.5 text-mini text-slate-400 border-t border-slate-100">
        A refund is money back on a ticket already counted, not another ticket. A ticket of ours their sheet carries under
        another number of the same exchange, or by its PNR, counts as carried. A conjunction ticket (176-4861731808-09)
        is one ticket: its second coupon has no fare of its own and is shown beside the count, not as missing.
        Click a number to see which.
        {!!docTypes.tickets.conjunctions?.length && (
          <span className="block mt-0.5 text-sky-700">Conjunction coupons: {docTypes.tickets.conjunctions.join('; ')}</span>
        )}
      </div>
    </div>
  );
};

/**
 * One row's own button.
 *
 * Most of these cannot be recorded unread, and the reason is known before
 * anybody clicks — so the row says it instead of offering a button that
 * would refuse. A button pressed and then explained is a wasted click, and
 * on two hundred rows it is two hundred of them.
 */
const VOIDED_WHY = 'Voided at the supplier - it is in our Voids register. Nothing to add to our books.';

/**
 * A row the check held back, put in by a person who has read why.
 *
 * Starts from what the check filled in; the person supplies what it could
 * not - the vendor, the figure - and the row goes in exactly as a confirmed
 * proposal does. It is recorded as from their sheet, so it shows as not
 * confirmed by the supplier until a report carries it, and that report's
 * figure replaces this one if they differ.
 */
const ByHand: React.FC<{
  p: PendingTicket; why: string; sources: string[];
  onAdd: (p: PendingTicket, why: string) => Promise<void>;
  onClose: () => void;
}> = ({ p, why, sources, onAdd, onClose }) => {
  const isRefund = (p.transactionType || '').toUpperCase() === 'REFUND';
  const [source, setSource] = useState(p.source || '');
  const [date, setDate] = useState(p.date || '');
  const [amount, setAmount] = useState(p.amount ? String(Math.abs(p.amount)) : '');
  const [currency, setCurrency] = useState<string>(p.currency || 'AED');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const next: PendingTicket = {
    ...p, source: source.trim(), date, currency: currency as PendingTicket['currency'],
    amount: Math.abs(Number(amount) || 0), totalDoc: Math.abs(Number(amount) || 0),
  };
  const blocked = neverByHand(next) || whyNotConfirmable(next);
  const field = 'border border-slate-200 rounded px-1.5 py-1 text-xs font-mono w-full';
  return (
    // Over the page rather than inside the row: the table scrolls and would cut it off.
    <Dialog onClose={onClose} label={`Add ${p.ticketNo || p.pnr} anyway`}
      className="sm:max-w-sm border border-slate-300 p-4 text-left font-sans space-y-2 whitespace-normal overflow-y-auto">
      <div className="text-xs font-bold text-slate-700 font-mono">
        {p.ticketNo || p.pnr} · {p.reqNum || p.theirReq || 'no request'}{(p.transactionType || '').toUpperCase() === 'REFUND' ? ' · refund' : ''}
      </div>
      <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1.5 leading-snug">
        <b>Held back:</b> {why}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className="col-span-2 text-mini text-slate-500">Vendor
          <input list="byhand-sources" value={source} onChange={e => setSource(e.target.value)} className={field} />
        </label>
        <label className="text-mini text-slate-500">Date
          <input type="date" value={date} onChange={e => setDate(e.target.value)} className={field} />
        </label>
        <label className="text-mini text-slate-500">{isRefund ? 'Refund' : 'Cost'}
          <div className="flex gap-1">
            <input value={amount} onChange={e => setAmount(e.target.value.replace(/[^\d.]/g, ''))} className={field} placeholder="0.00" />
            <select value={currency} onChange={e => setCurrency(e.target.value)} className="border border-slate-200 rounded text-xs">
              {['AED', 'SAR', 'USD', 'EUR'].map(c => <option key={c}>{c}</option>)}
            </select>
          </div>
        </label>
      </div>
      <datalist id="byhand-sources">{sources.map(s => <option key={s} value={s} />)}</datalist>
      <div className="text-mini text-slate-500 leading-snug">
        Goes in as recorded from their sheet: marked <b>not confirmed by supplier</b> until a report carries it,
        and that report's figure replaces this one if they differ.
      </div>
      {(blocked || err) && <div className="text-xs text-red-700">{err || blocked}</div>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className="text-xs text-slate-500 px-2 py-1">Cancel</button>
        <button type="button" disabled={!!blocked || busy}
          onClick={async () => {
            setBusy(true); setErr('');
            try { await onAdd(next, why); onClose(); }
            catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
            finally { setBusy(false); }
          }}
          className="text-xs font-bold bg-blue-600 text-white px-3 py-1 rounded disabled:opacity-40">
          {busy ? 'Adding…' : `Add anyway${isRefund ? ' (refund)' : ''}`}
        </button>
      </div>
    </Dialog>
  );
};

const RowAdd: React.FC<{
  f: Finding;
  onAdd: (f: Finding) => Promise<void>;
  why?: string;
  state?: 'adding' | 'added' | 'queued';
  proposal?: PendingTicket;
  sources?: string[];
  onAddByHand?: (p: PendingTicket, why: string) => Promise<void>;
}> = ({ f, onAdd, why, state, proposal, sources = [], onAddByHand }) => {
  const [open, setOpen] = useState(false);
  const [byHand, setByHand] = useState(false);
  if (byHand)
    return (
      <span className="text-mini font-bold text-emerald-700 inline-flex items-center gap-1">
        <CheckCircle2 className="w-3 h-3" /> Added by hand
      </span>
    );
  if (state === 'adding')
    return <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-400 inline" />;
  if (state === 'added')
    return (
      <span className="text-mini font-bold text-emerald-700 inline-flex items-center gap-1">
        <CheckCircle2 className="w-3 h-3" /> Added
      </span>
    );
  if (state === 'queued')
    return <span className="text-mini font-bold text-amber-700">To Review</span>;

  if (why === VOIDED_WHY)
    return <span title={why} className="text-mini text-slate-400 italic cursor-help">voided</span>;
  // Known in advance: say so rather than offering a button that refuses -
  // and where a person may decide otherwise, let them.
  if (why) {
    const canDecide = !!(onAddByHand && proposal && !neverByHand(proposal));
    if (!canDecide)
      return (
        <span title={why}
          className="text-mini text-slate-400 italic cursor-help">
          needs a look
        </span>
      );
    return (
      <span className="inline-block">
        <button type="button" onClick={() => setOpen(o => !o)} title={why}
          className="text-mini italic text-amber-700 underline decoration-dotted hover:text-amber-900">
          needs a look
        </button>
        {open && proposal && onAddByHand && (
          <ByHand p={proposal} why={why} sources={sources} onClose={() => setOpen(false)}
            onAdd={async (p, w) => { await onAddByHand(p, w); setByHand(true); }} />
        )}
      </span>
    );
  }

  return (
    <button type="button" onClick={() => void onAdd(f)}
      title="Record this one in the ledger now"
      className="inline-flex items-center gap-1 bg-blue-50 text-blue-700 border border-blue-200
                 text-mini font-bold px-2 py-0.5 rounded hover:bg-blue-100">
      <Plus className="w-3 h-3" /> Add
    </button>
  );
};

const Group: React.FC<{
  verdict: Verdict; rows: Finding[]; onCopy: (text: string) => void;
  /** Present only on the two verdicts that describe a ticket to add. */
  onAddOne?: (f: Finding) => Promise<void>;
  /** Each row's proposal, so one held back can be put in by a person. */
  proposals?: Map<string, { proposal: PendingTicket; why: string }>;
  sources?: string[];
  onAddByHand?: (p: PendingTicket, why: string) => Promise<void>;
  /** Why each row can or cannot go in, worked out before anybody clicks. */
  why?: Map<string, string>;
  /** What became of the ones already pressed, by the same key. */
  done?: Map<string, 'adding' | 'added' | 'queued'>;
  /** Documents we know were cancelled, by ten-digit serial. */
  voided?: Map<string, { date: string; period?: string }>;
  /** Explain a difference so it stops coming back - or undo that. */
  onExplain?: (f: Finding) => void;
  onUnexplain?: (f: Finding) => void;
  /** Shown under another name - the Explained group. */
  title?: string;
}> = ({ verdict, rows, onCopy, onAddOne, why, done, voided, onExplain, onUnexplain, title, proposals, sources, onAddByHand }) => {
  const tone = TONE[verdict];
  // A long group starts shut - its count is on the bar - so the page is a
  // list of groups to open rather than a scroll through every row of each.
  const [open, setOpen] = useState(verdict !== 'OK' && rows.length <= 10);
  if (!rows.length) return null;

  /**
   * A finding about refunds shows the refunds.
   *
   * The money columns used to show their COST beside our NET whatever the
   * finding was, which on a refund row put two figures side by side that
   * often agree — 770.00 against 770.00 — under a note claiming a
   * difference of 240.90. The evidence for the finding was the one thing
   * not on the screen.
   */
  const refundRow = verdict === 'REFUND_DIFFERS' || verdict === 'TWICE_ON_THEIR_SHEET'
    || verdict === 'REFUND_NOT_IN_LEDGER' || verdict === 'REFUND_NOT_ON_SHEET';

  return (
    <div className={`bg-white border ${tone.band} rounded-lg overflow-hidden`}>
      <button onClick={() => setOpen(o => !o)}
        className="w-full flex items-center gap-2 px-4 py-2.5 hover:bg-slate-50 text-left">
        {open ? <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              : <ChevronRight className="w-3.5 h-3.5 text-slate-400" />}
        <span className={`px-2 py-0.5 rounded text-mini font-bold ${title ? 'bg-slate-100 text-slate-600' : tone.chip}`}>
          {title ?? VERDICT_LABEL[verdict]}
        </span>
        <span className="font-mono text-xs font-bold text-slate-700">{rows.length}</span>
      </button>

      {open && (
        <>
          <p className="px-4 pb-2 text-xs text-slate-500 leading-relaxed">
            {title ? 'Differences somebody has looked at and explained. They stay out of the lists above while'
              + ' their figures stay what they were; a change brings them back.' : WHY[verdict]}
          </p>
          {/* Scrolls inside a box no taller than the screen, both ways. A
              group of 89 rows put the sideways scroll bar 89 rows down, so
              the right-hand columns could not be reached without first
              scrolling to the very end. The header stays put. */}
          <div className="overflow-auto max-h-[70vh] border-t border-slate-100">
            <table className="w-full text-left min-w-[1280px]">
              <thead className="sticky top-0 z-10">
                <tr className="bg-slate-50 border-b border-slate-100 text-micro uppercase
                               tracking-wider text-slate-400">
                  <th className="px-3 py-1.5">Ticket</th>
                  <th className="px-3 py-1.5">PNR</th>
                  <th className="px-3 py-1.5">Issued</th>
                  <th className="px-3 py-1.5">Issued from</th>
                  <th className="px-3 py-1.5">Request</th>
                  <th className="px-3 py-1.5">Their sheet</th>
                  <th className="px-3 py-1.5 text-right">
                    {refundRow ? 'Their refund' : 'Their cost'}
                  </th>
                  <th className="px-3 py-1.5">Our books</th>
                  <th className="px-3 py-1.5 text-right">
                    {refundRow ? 'Our refund' : 'Our net'}
                  </th>
                  <th className="px-3 py-1.5 min-w-[320px]">What it means</th>
                  {onAddOne && <th className="px-3 py-1.5 text-right">Add</th>}
                </tr>
              </thead>
              <tbody className="font-mono text-xs">
                {rows.map(f => (
                  <tr key={`${f.verdict}-${f.serial || f.pnr}-${f.sheet?.rowNo ?? 0}`}
                      className="border-b border-slate-50">
                    {/* The number is the thing that travels: into a message to
                        the team, into a supplier's portal, into the search box
                        of whatever system is being checked against. Typing it
                        off a screen is how a digit gets dropped. */}
                    <td className="px-3 py-1.5 font-bold text-slate-700 whitespace-nowrap">
                      {f.serial ? (
                        <button type="button"
                          onClick={() => onCopy(f.airlineCode ? `${f.airlineCode}-${f.serial}` : f.serial)}
                          title="Copy the ticket number"
                          className="group flex items-center gap-1.5 font-bold text-slate-700
                                     rounded px-1 -mx-1 hover:bg-slate-100 transition-colors">
                          <Copy className="w-3 h-3 text-slate-400 shrink-0
                                           group-hover:text-slate-500" />
                          {f.airlineCode ? `${f.airlineCode}-${f.serial}` : f.serial}
                        </button>
                      ) : <span className="text-slate-400">— none —</span>}
                    </td>
                    {/* The PNR travels as often as the number does: it is
                        what an airline's own site asks for, and what finds a
                        booking again when the ticket number will not. */}
                    <td className="px-3 py-1.5 text-slate-500">
                      {f.pnr ? (
                        <button type="button"
                          onClick={() => onCopy(f.pnr)}
                          title="Copy the PNR"
                          className="group flex items-center gap-1.5 text-slate-500
                                     rounded px-1 -mx-1 hover:bg-slate-100 transition-colors">
                          <Copy className="w-3 h-3 text-slate-400 shrink-0
                                           group-hover:text-slate-500" />
                          {f.pnr}
                        </button>
                      ) : '—'}
                    </td>
                    {/* When their sheet says a ticket was issued. It is what
                        anybody looks for first — a list of two hundred is
                        scanned by date, not by document number — and it was
                        the one column the screen had but never showed.
                        Theirs, because on a ticket missing from our books
                        theirs is the only date there is; ours stands in
                        where their export left it blank, marked so the two
                        are never mistaken for each other. */}
                    <td className="px-3 py-1.5 text-slate-500 whitespace-nowrap">
                      {f.sheet?.issued
                        ? f.sheet.issued
                        : f.ours[0]?.date
                          ? <span title="Their sheet states no date — this is ours"
                                  className="text-slate-400">{f.ours[0].date}<span
                                  className="font-sans text-micro"> · ours</span></span>
                          : <span className="text-slate-400">—</span>}
                    </td>
                    {/* Where it was bought. The first question anybody asks
                        about a ticket that is missing from our books is where
                        to go and find it, and their sheet has always known. */}
                    <td className="px-3 py-1.5 whitespace-nowrap">
                      {f.issuedFrom ? (
                        <span className={f.heldBack ? 'text-amber-700' : 'text-slate-600'}
                              title={f.heldBackWhy || f.portal}>
                          {f.issuedFrom}
                          {f.heldBack && (
                            <span className="text-micro font-sans text-amber-600"> · held</span>
                          )}
                        </span>
                      ) : <span className="text-slate-400">—</span>}
                    </td>
                    <td className="px-3 py-1.5 whitespace-nowrap">
                      {f.verdict === 'REQ_DIFFERS' || f.verdict === 'REQ_RELATED' ? (
                        // Both, because which is which IS the finding.
                        <span className="flex items-center gap-1">
                          <span className="text-purple-700 font-bold">{f.reqNum || '— none —'}</span>
                          <ArrowLeftRight className={`w-3 h-3 shrink-0 ${
                            f.verdict === 'REQ_RELATED' ? 'text-sky-400' : 'text-red-400'}`} />
                          <span className={`font-bold ${
                            f.verdict === 'REQ_RELATED' ? 'text-sky-700' : 'text-red-600'}`}>
                            {f.theirReq}
                          </span>
                        </span>
                      ) : f.reqNum ? (
                        <span className="text-purple-700">{f.reqNum}</span>
                      ) : f.theirReq ? (
                        // Nothing of ours to file it under, so the only
                        // request there is theirs — labelled as theirs.
                        <span className="text-slate-500">
                          {f.theirReq}<span className="text-slate-400"> (theirs)</span>
                        </span>
                      ) : <span className="text-slate-400">—</span>}
                    </td>
                    <td className="px-3 py-1.5 text-slate-500 whitespace-nowrap">
                      {f.sheet
                        ? <>{f.sheet.rawStatus || '—'}
                            <span className="text-slate-400"> · row {f.sheet.rowNo}</span>
                            {/* Their cell, when the number above is not in
                                it as text. A conjunction is written
                                "176-5513261452-53" and the second document
                                is 5513261453 — correct, and not findable by
                                searching their sheet for it. */}
                            {f.serial && !f.sheet.rawTicket.includes(f.serial) && (
                              <span className="block text-micro text-sky-700 font-mono">
                                their cell: {f.sheet.rawTicket.length > 34
                                  ? f.sheet.rawTicket.slice(0, 34) + '…'
                                  : f.sheet.rawTicket}
                              </span>
                            )}</>
                        : <span className="text-slate-400">not on it</span>}
                    </td>
                    <td className="px-3 py-1.5 text-right text-slate-600 whitespace-nowrap">
                      {refundRow ? (
                        f.sheet?.refund != null
                          ? `${money(f.sheet.refund)} ${f.sheet.currency}`.trim()
                          : <span className="text-slate-400">none stated</span>
                      ) : f.sheet?.cost != null ? (
                        <>
                          {`${money(f.sheet.cost)} ${f.sheet.currency}`.trim()}
                          {/* Their cell named several tickets, so the figure
                              beside it is the booking's, not this one's. */}
                          {/* A conjunction's booklets are not tickets: 065-5513427706-07
                              is one ticket on two numbers, priced as one. */}
                          {f.sheet.groupSize > 1 && (() => {
                            const tickets = f.sheet.cellTickets ?? f.sheet.groupSize;
                            return (
                              <span className="block text-micro text-slate-400 font-sans">
                                {tickets <= 1
                                  ? `one ticket on ${f.sheet.groupSize} numbers`
                                  : tickets < f.sheet.groupSize
                                    ? `for ${tickets} tickets (${f.sheet.groupSize} numbers)`
                                    : `for ${tickets} tickets`}
                              </span>
                            );
                          })()}
                        </>
                      ) : <span className="text-slate-400">—</span>}
                    </td>
                    <td className="px-3 py-1.5 text-slate-500 whitespace-nowrap">
                      {f.ours.length
                        ? f.ours.map(t => `${t.source} ${t.status || 'ISSUE'}`).join(' · ')
                        : <span className="text-slate-400">nothing</span>}
                    </td>
                    <td className="px-3 py-1.5 text-right whitespace-nowrap">
                      {f.ours.length ? (() => {
                        const refunds = f.ours.filter(t => (t.amount || 0) < 0);
                        const shown = refundRow
                          ? refunds.reduce((s, t) => s + Math.abs(t.amount || 0), 0)
                          : f.ours.reduce((s, t) => s + (t.amount || 0), 0);
                        if (refundRow && !refunds.length)
                          return <span className="text-slate-400">none</span>;
                        return (
                          <span className={refundRow || refunds.length
                            ? 'text-emerald-600' : 'text-slate-600'}>
                            {money(shown)}{' '}
                            <span className="text-slate-400">{f.ours[0].currency}</span>
                          </span>
                        );
                      })() : <span className="text-slate-400">—</span>}
                    </td>
                    <td className="px-3 py-1.5 text-slate-500 font-sans text-xs leading-snug min-w-[320px] max-w-[460px]">
                      {(() => {
                        /* A ticket missing from our books usually means a
                           supplier who has not billed yet. When we already
                           know the document was cancelled, it means their
                           sheet was never updated — a different job, for a
                           different person, and the row should not read as
                           money to chase. */
                        const v = voided?.get((f.serial || '').replace(/\D/g, '').slice(-10));
                        const extra = (
                          <>
                            {f.explained && (
                              <span className="block mt-1 text-slate-700">
                                <b>Ignored:</b> {f.explained}
                                {onUnexplain && (
                                  <button onClick={() => onUnexplain(f)}
                                    className="ml-2 text-mini font-bold text-slate-400 hover:text-red-600 underline">undo</button>
                                )}
                              </span>
                            )}
                            {f.explainedBefore && (
                              <span className="block mt-1 text-amber-700">
                                <b>Ignored before</b> ("{f.explainedBefore}") - its figures have changed since, so it is back.
                              </span>
                            )}
                            {onExplain && !f.explained && f.verdict !== 'OK' && (
                              <button onClick={() => onExplain(f)}
                                className="block mt-1 text-mini font-bold text-sky-700 hover:text-sky-900 underline">
                                {f.explainedBefore ? 'Ignore again' : 'Ignore'}
                              </button>
                            )}
                          </>
                        );
                        if (!v) return <>{f.note}{extra}</>;
                        // Their sheet may already say void. Telling them it
                        // was "never updated" then is simply untrue.
                        const theyKnow = f.sheet?.status === 'VOID';
                        return (
                          <span>
                            <span className="font-bold text-slate-700">
                              This document was voided{v.period ? ` in period ${v.period}` : ''}.
                            </span>{' '}
                            {theyKnow
                              ? 'Their sheet says void too — both sides agree. Nothing to add to our books.'
                              : 'It is on their sheet as live, so their sheet was never updated. Nothing to add to our books.'}
                          </span>
                        );
                      })()}
                    </td>
                    {onAddOne && (
                      <td className="px-3 py-1.5 text-right whitespace-nowrap font-sans">
                        <RowAdd f={f} onAdd={onAddOne}
                          why={why?.get(findingKey(f))}
                          state={done?.get(findingKey(f))}
                          proposal={proposals?.get(findingKey(f))?.proposal}
                          sources={sources} onAddByHand={onAddByHand} />
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
};

interface Props {
  tickets: Ticket[];
  /**
   * Send what the check found to the review queue.
   *
   * Absent for a reader, which is why the button is not always there: the
   * screen itself still writes nothing, and this hands the findings to the
   * one place that does. Returns what actually happened, because a second
   * run of the same sheet mostly finds rows somebody has already decided
   * about and saying "0 added" without saying why would look broken.
   */
  onSendToReview?: (findings: Finding[]) =>
    Promise<{ added: number; refreshed: number; settled: number }>;
  /**
   * Record the ones that can be recorded, right now.
   *
   * Most of these cannot go in unread — a shared cell prices a whole
   * booking and arrives at zero, a wallet vendor's row would move its
   * balance twice — so this puts in only what already passes every test
   * the confirm button applies, and queues the rest with the reason.
   */
  /** Put in a row the check held back, after a person has read why. */
  onAddByHand?: (p: PendingTicket, why: string) => Promise<void>;
  onAddToLedger?: (findings: Finding[]) => Promise<{
    added: number; queued: number; alreadyHeld: number;
    reasons: { why: string; count: number }[];
  }>;
  /**
   * The cancelled documents.
   *
   * A ticket on their sheet and in nobody's books is normally a supplier
   * who has not billed yet or an import that missed it. Sometimes it is
   * neither: the document was voided and their sheet was never updated.
   * Those look identical on this screen, and only one of them is worth
   * chasing.
   */
  voids?: { ticketNo: string; date: string; source: string; period?: string; pnr?: string }[];
  /** Reissue links, so a reissue their sheet does not carry can say whose it is. */
  exchanges?: { ticketNo: string; replacedTicket: string; fee?: number | null }[];
  /** Who is looking - for explanations and the last sheet, remembered between runs. */
  userId?: string;
  userEmail?: string;
}

export const TeamSheetCheck: React.FC<Props> = ({
  tickets, onSendToReview, onAddToLedger, onAddByHand, voids = [], exchanges = NO_EXCHANGES, userId, userEmail,
}) => {
  /* What the check remembers between runs: explained differences, and the
     last sheet uploaded so the next one can say what changed. */
  const memory = useMemo(() => (userId ? new TeamSheetMemoryService(userId) : null), [userId]);
  const [explanations, setExplanations] = useState<Explanation[]>([]);
  const [changes, setChanges] = useState<{ since: string; at: string; diff: SheetDiff } | null>(null);
  /* Only what arrived since the last sheet: rows of theirs that are new or
     changed, and tickets of ours imported after it. With the ignored ones
     out, what is left is what still has to be done. */
  const [onlyNew, setOnlyNew] = useState(false);
  const newRows = useMemo(() => new Set((changes ? [...changes.diff.added, ...changes.diff.changed] : [])
    .map(c => c.rowNo).filter((n): n is number => n != null)), [changes]);
  const isNew = (f: Finding) => !changes ? true
    : f.sheet ? newRows.has(f.sheet.rowNo)
    : f.ours.some(t => (t.importTime || '') > changes.at);
  const [changesOpen, setChangesOpen] = useState(false);
  const loadExplanations = React.useCallback(() => {
    memory?.explanations().then(setExplanations).catch(e => console.error('explanations', e));
  }, [memory]);
  useEffect(() => { loadExplanations(); }, [loadExplanations]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState<TeamSheetRow[] | null>(null);
  const input = useRef<HTMLInputElement>(null);

  /**
   * The request their sheet is for, typed by hand.
   *
   * Their export does not carry it today, and without it the main question
   * - is this ticket in the same file on both sides - cannot be asked at
   *   all. Typing it costs one field and turns the check back on.
   *
   * It is a person's claim rather than a column in their file, so it is
   * labelled as one wherever it shows, and it never overwrites a request
   * their sheet does state.
   *
   * Several may be given, separated by commas, for a sheet covering more
   * than one. That cannot say which row belongs to which, so the filing
   * check narrows to the question it can still answer honestly: is this
   * ticket filed under one of them at all.
   */
  /** What was last put on the clipboard, named rather than merely confirmed:
   *  two tickets a row apart differ by one digit. */
  const [copied, setCopied] = useState('');
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(''), 1400);
    return () => clearTimeout(t);
  }, [copied]);

  const copy = async (text: string) => {
    if (await writeClipboard(text)) setCopied(text);
  };

  const [declaredText, setDeclaredText] = useState('');
  /* Two different jobs. The whole sheet is checked against the last one,
     with what was ignored kept out, and becomes the last one. One request is
     read fresh: every difference shows, nothing ignored applies, and nothing
     is remembered - so reviewing UAEVP420 never moves the whole-sheet
     baseline and never hides what the person came to look at. */
  const [mode, setMode] = useState<'sheet' | 'request'>('sheet');
  /**
   * The stretch of time this copy of their sheet is for.
   *
   * The sheet is taken every few weeks, and without this every check
   * reports the same couple of hundred findings from February and the new
   * ones are lost among them. Both ends are optional: left empty, the
   * check behaves exactly as it did before, floored at their own first
   * ticket.
   */
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const declared = useMemo(
    () => declaredText.split(/[,;\n]+/).map(x => x.trim()).filter(Boolean),
    [declaredText]);

  /* The request under review: as typed, or - for an export of one request
     with nothing typed - the one request the file itself names. */
  const reviewing = useMemo(() => {
    if (mode !== 'request' || declared.length || !rows) return declared;
    const named = [...new Set(rows.map(r => (r.reqNum || '').trim()).filter(Boolean))];
    return named.length === 1 ? named : [];
  }, [mode, declared, rows]);

  /* Recomputed rather than re-read: changing the request after the file is
     in must not mean finding the file again. */
  const report = useMemo<TeamSheetReport | null>(
    () => (rows && (mode === 'sheet' || reviewing.length)
      ? compareTeamSheet(mode === 'request' ? rowsForReview(rows, reviewing, tickets) : rows, tickets,
          mode === 'request' ? reviewing : declared, { from: fromDate, to: toDate },
          { voided: voids.map(v => v.ticketNo), voidRecords: voids.map(v => ({ ticketNo: v.ticketNo, pnr: v.pnr })), chains: exchanges, explanations: mode === 'request' ? [] : explanations,
            // One request's rows start where that request starts; their sheet started long before.
            sheetStart: rows.map(r => r.issued).filter(Boolean).sort()[0] ?? '' })
      : null),
    [rows, tickets, declared, reviewing, fromDate, toDate, voids, exchanges, explanations, mode]);

  /* Prices, from 9 Nov: their Net Cost against what each ticket cost us.
     Read from our copy of their sheet - the export last uploaded on the
     Airtable page - each time a sheet is checked; it is a few hundred rows. */
  const [profitRows, setProfitRows] = useState<ProfitSheetRow[] | null>(null);
  const [priceErr, setPriceErr] = useState('');
  /* One request is a whole file: every ticket of it, whatever its date. The
     whole sheet stays from 9 Nov - before that, their Net Cost was the cost. */
  const reviewKey = mode === 'request' ? reviewing.join(',') : '';
  useEffect(() => {
    if (!rows) return;
    setPriceErr(''); setProfitRows(null);
    const svc = new AirtableService();
    (reviewKey ? svc.profitRowsFor(reviewKey.split(',')) : svc.profitRows(PROFIT_FROM)).then(setProfitRows)
      .catch(e => setPriceErr(`Their prices could not be read: ${e instanceof Error ? e.message : String(e)}`));
  }, [rows, reviewKey]);
  const priceLines = useMemo<PriceLine[] | null>(() => (report && profitRows
    ? priceReview(profitRows, tickets, { from: fromDate, to: toDate, voided: voids.map(v => v.ticketNo),
        requests: mode === 'request' ? reviewing : declared, wholeFile: mode === 'request' })
    : null), [report, profitRows, tickets, fromDate, toDate, voids, mode, reviewing, declared]);
  const explainedByKey = useMemo(() => new Map(explanations.map(e => [e.findingKey, e])), [explanations]);
  /** A ticket given below our net, or a refund above ours, with no reason: the file waits. */
  /* One request: its ticket list in ours, to lay the review beside. */
  const priceBooks = useMemo(() => {
    if (mode !== 'request' || !reviewing.length) return null;
    const want = new Set(reviewing.flatMap(reqTokensOf));
    return tickets.filter(t => reqTokensOf(withoutAvMark(t.reqNum || '')).some(k => want.has(k)));
  }, [mode, reviewing, tickets]);
  const priceHold = useMemo(() => priceBlockers(priceLines ?? [], explainedByKey), [priceLines, explainedByKey]);
  const priceReason = async (l: PriceLine, note: string) => {
    if (!memory) return;
    await memory.explain(l.key, l.fingerprint, note, userEmail ?? '');
    loadExplanations();
  };
  const priceUnreason = async (l: PriceLine) => {
    if (!memory) return;
    await memory.unexplain(l.key);
    loadExplanations();
  };

  const explain = async (f: Finding) => {
    if (!memory) return;
    // Ignored until its figures change: a reason is kept if one is given.
    const note = window.prompt(`Ignore this from now on? It comes back only if its figures change.\n`
      + `A reason (optional):\n\n${f.serial || f.pnr} - ${VERDICT_LABEL[f.verdict]}\n${f.note}`,
      f.explainedBefore ?? '');
    if (note === null) return;
    try { await memory.explain(explanationKey(f), fingerprint(f), note.trim() || 'Ignored', userEmail ?? ''); loadExplanations(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const unexplain = async (f: Finding) => {
    if (!memory) return;
    try { await memory.unexplain(explanationKey(f)); loadExplanations(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };

  /* Their sheet, from a file they exported or live from their Airtable -
     the same text either way, read by the same reader. */
  /* A file becomes the last sheet the moment it is read. The live copy does
     not: it is read every time the screen opens, and taken as the new
     baseline only when somebody says they have reviewed it - otherwise
     opening the screen would make everything new look old. */
  const [toMark, setToMark] = useState<{ name: string; snap: ReturnType<typeof snapRows> } | null>(null);
  const [marked, setMarked] = useState('');
  const run = async (file: File | { name: string; text: () => Promise<string>; live?: boolean }) => {
    setBusy(true); setError(''); setRows(null); setFileName(file.name);
    try {
      const text = file instanceof File ? await readFileAsText(file) : await file.text();
      const parsed = parseTeamSheet(text);
      if (parsed.problem) { setError(parsed.problem); return; }
      setRows(parsed.rows);
      /* Against the last sheet uploaded: what is new, changed, gone. Then
         this one becomes the last. Never in the way of the check. */
      setChanges(null);
      if (memory && mode === 'sheet') {
        const snap = snapRows(parsed.rows);
        // Against the last FULL sheet: a short export of a few rows is not
        // what the team's sheet looked like, and laid against it everything
        // else would read as new.
        memory.lastSnapshot(Math.floor(snap.length / 2))
          .then(prev => {
            if (prev) setChanges({ since: `${prev.fileName} · ${prev.uploadedAt.slice(0, 16).replace('T', ' ')}`,
              at: prev.uploadedAt, diff: sheetDiff(prev.rows, snap) });
            if (!(file instanceof File) && file.live) { setToMark({ name: file.name, snap }); setMarked(''); return; }
            if (onAddToLedger) return memory.saveSnapshot(file.name, snap);
          })
          .catch(e => console.error('sheet snapshot', e));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That file could not be read.');
    } finally {
      setBusy(false);
    }
  };

  /* ── the missing ones ──────────────────────────────────────────────────
     Only the two verdicts that describe a ticket our books do not have.
     Everything else the check finds is a disagreement to settle rather than
     a ticket to add, and offering to "add" a misfiled ticket would create a
     second copy of one we already hold. */
  const proposable = useMemo(() => (report?.findings ?? []).filter(f =>
    PROPOSABLE_VERDICTS.has(f.verdict)), [report]);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState('');
  /* The request table folds away: on a full sheet it is 341 rows, and the
     findings it summarises sit underneath it. Shut by default when long. */
  const [reqOpen, setReqOpen] = useState<boolean | null>(null);
  const [reqOnlyBad, setReqOnlyBad] = useState(false);
  const [reqFind, setReqFind] = useState('');

  const sendToReview = async () => {
    if (!onSendToReview || sending || !proposable.length) return;
    setSending(true); setSent(''); setError('');
    try {
      const r = await onSendToReview(proposable);
      setSent(
        [r.added && `${r.added} sent for review`,
         r.refreshed && `${r.refreshed} already waiting, updated`,
         r.settled && `${r.settled} already decided, left alone`]
          .filter(Boolean).join(' · ') || 'Nothing to send');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setSending(false); }
  };

  /* The voided documents, by serial, so a row missing from our books can
     say WHY it is missing when the answer is already known. */
  const voidedSerials = useMemo(() => {
    const m = new Map<string, { date: string; period?: string }>();
    for (const v of voids) {
      const k = (v.ticketNo || '').replace(/\D/g, '').slice(-10);
      if (k && !m.has(k)) m.set(k, { date: v.date, period: v.period });
    }
    return m;
  }, [voids]);

  /* Why each of them can or cannot go in, worked out from the findings the
     moment they exist rather than when a button is pressed. Same helper the
     handler uses, so a row that says "needs a look" is exactly a row the
     handler would queue. */
  const addability = useMemo(() => {
    const m = addabilityByKey(proposable, { newId: () => '', userId: '', tickets });
    // A document in our Voids register was cancelled at the supplier: their
    // sheet still showing it live is their sheet not updated, not a ticket
    // missing from our books. 5513427809 and 810 were offered for entry at
    // 32,730.00 and 14,550.00 while voided at IATA.
    for (const f of proposable)
      if (voidedSerials.has((f.serial || '').replace(/\D/g, '').slice(-10)))
        m.set(findingKey(f), VOIDED_WHY);
    return m;
  }, [proposable, tickets, voidedSerials]);

  const proposals = useMemo(
    () => proposalsByKey(proposable, { newId: () => crypto.randomUUID(), userId: userId ?? '', tickets }),
    [proposable, tickets, userId]);
  const sources = useMemo(() => [...new Set(tickets.map(t => t.source).filter(Boolean))].sort(), [tickets]);

  const [rowState, setRowState] =
    useState<Map<string, 'adding' | 'added' | 'queued'>>(new Map());

  const addOne = async (f: Finding) => {
    if (!onAddToLedger) return;
    const k = findingKey(f);
    const mark = (v: 'adding' | 'added' | 'queued') =>
      setRowState(m => new Map(m).set(k, v));
    mark('adding');
    setError('');
    try {
      const r = await onAddToLedger([f]);
      mark(r.added ? 'added' : 'queued');
    } catch (e) {
      setRowState(m => { const n = new Map(m); n.delete(k); return n; });
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  /* Every missing ticket that already passes each test the confirm button
     applies - in one go, for one request or the whole sheet. The rest are
     not touched here: each still says on its row why it waits. */
  const ready = useMemo(() => proposable.filter(f =>
    addability.get(findingKey(f)) === '' && !rowState.has(findingKey(f))), [proposable, addability, rowState]);
  const [addingAll, setAddingAll] = useState(false);
  const [addedMsg, setAddedMsg] = useState('');
  const addAll = async () => {
    if (!onAddToLedger || addingAll || !ready.length) return;
    const total = ready.reduce((n, f) => n + Math.abs(f.sheet?.cost ?? f.sheet?.refund ?? 0), 0);
    if (!window.confirm(`Add ${ready.length} ticket(s) from their sheet to our books`
      + ` (${total.toLocaleString('en-US', { maximumFractionDigits: 2 })} in their figures)?\n\n`
      + ready.slice(0, 15).map(f => `${f.serial || f.pnr}  ${f.theirReq || ''}  ${f.sheet?.cost ?? f.sheet?.refund ?? ''} ${f.sheet?.currency ?? ''}`).join('\n')
      + (ready.length > 15 ? `\n...and ${ready.length - 15} more` : ''))) return;
    setAddingAll(true); setError(''); setAddedMsg('');
    const keys = ready.map(findingKey);
    setRowState(m => { const n = new Map(m); keys.forEach(k => n.set(k, 'adding')); return n; });
    try {
      const r = await onAddToLedger(ready);
      setRowState(m => { const n = new Map(m); keys.forEach(k => n.set(k, 'added')); return n; });
      setAddedMsg([r.added && `${r.added} added to the books`, r.queued && `${r.queued} sent to To review`,
        r.alreadyHeld && `${r.alreadyHeld} already in the books`].filter(Boolean).join(' · ') || 'Nothing added');
    } catch (e) {
      setRowState(m => { const n = new Map(m); keys.forEach(k => n.delete(k)); return n; });
      setError(e instanceof Error ? e.message : String(e));
    } finally { setAddingAll(false); }
  };

  /* Live, from the copy of their Airtable the server keeps. */
  const runLive = () => run({
    name: `Airtable (live, ${new Date().toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })})`,
    live: true,
    text: async () => {
      const rowsLive = await new AirtableService().liveSheetRows();
      if (!rowsLive.length) throw new Error('The live copy of their Airtable is empty - has the sync run yet?');
      return rowsToCsv(rowsLive, d => Papa.unparse(d as Papa.UnparseObject<string[]>));
    },
  });
  // The screen opens on their sheet as it is now; a file is for when one is wanted.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !tickets.length) return;
    opened.current = true;
    runLive();
  }, [tickets.length]); // eslint-disable-line react-hooks/exhaustive-deps

  /** The findings as a sheet, worst first, same order as the screen. */
  const exportReport = async () => {
    if (!report) return;
    const XLSX = await xlsx();
    const ws = XLSX.utils.json_to_sheet(report.findings.map(f => ({
      'Verdict':      VERDICT_LABEL[f.verdict],
      'Ticket':       f.serial ? (f.airlineCode ? `${f.airlineCode}-${f.serial}` : f.serial) : '',
      'PNR':          f.pnr,
      'Issued':       f.sheet?.issued || f.ours[0]?.date || '',
      'Issued from':  f.issuedFrom,
      'Their portal': f.portal,
      'Our request':   f.reqNum,
      'Their request': f.theirReq,
      'Their row':    f.sheet?.rowNo ?? '',
      'Their status': f.sheet?.rawStatus ?? '',
      'Their cost':   f.sheet?.cost ?? '',
      'Their refund': f.sheet?.refund ?? '',
      'Currency':     f.sheet?.currency ?? (f.ours[0]?.currency ?? ''),
      'Our rows':     f.ours.length,
      'Our sources':  [...new Set(f.ours.map(t => t.source))].join(', '),
      'Our net':      f.ours.reduce((s, t) => s + (t.amount || 0), 0),
      'Our currency': f.ours[0]?.currency ?? '',
      'Passenger':    f.ours[0]?.passengerName ?? '',
      'Name on their sheet': f.sheet?.name ?? '',
      'What it means': f.note,
    })));
    XLSX.utils.sheet_add_aoa(ws, [
      [],
      ['THEIR SHEET', fileName],
      ['Requests covered', report.requests.join(', ')],
      ['Request taken from',
        report.reqSource === 'sheet' ? 'their own export'
        : report.reqSource === 'typed' ? `typed by hand: ${report.declared.join(', ')}`
        : 'nowhere — the filing check did not run'],
      ['Requests that agree',
        `${report.byRequest.filter(r => r.agrees).length} of ${report.byRequest.length}`],
      ['Rows on their sheet', report.theirRows],
      ['Tickets on their sheet', report.theirTickets],
      ['Matched to our books', report.matched],
      ['Our documents in scope', report.ourDocs.documents],
      ['Our rows in scope', report.ourRows],
      ['Checked', new Date().toISOString().slice(0, 16).replace('T', ' ')],
    ], { origin: -1 });
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Team sheet check');
    XLSX.writeFile(wb, `Team_sheet_check_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const order = (Object.keys(VERDICT_RANK) as Verdict[])
    .sort((a, b) => VERDICT_RANK[a] - VERDICT_RANK[b]);
  // Only what is ours to settle: a row both sides hold, that their sheet
  // merely writes untidily, is theirs to tidy and not a thing to settle.
  const needsWork = report
    ? report.findings.filter(f => !f.explained && (whoActs(f) === 'US' || COUNT_GAP.has(f.verdict)) && TONE[f.verdict].money).length : 0;
  const forThem = report ? report.findings.filter(f => !f.explained && whoActs(f) === 'THEM' && !COUNT_GAP.has(f.verdict) && (!onlyNew || isNew(f))) : [];
  /** Refunds their sheet has and our books do not, still on their way: not
   *  a mistake to settle, but the sheet is not closed until they land. */
  const awaiting = report ? report.findings.filter(f => !f.explained && f.verdict === 'REFUND_AWAITING_BILLING') : [];
  /** The four counts that have to be the same on both sides, where they are not. */
  const countGaps = report ? ([['tickets', 'tickets'], ['refunds', 'refunds'], ['emds', 'EMDs'], ['voids', 'voids']] as const)
    .filter(([k]) => !countsAgree(report.docTypes[k]))
    .map(([k, label]) => `${label} ${report.docTypes[k].ours} in our books, ${report.docTypes[k].theirs} on their sheet`) : [];
  const countNote = countGaps.length > 0 && (
    <>{' '}<b>The counts are not the same:</b> {countGaps.join('; ')}. See the table of documents below.</>
  );
  const awaitingNote = awaiting.length > 0 && (
    <>
      {' '}<b>{awaiting.length} refund{awaiting.length === 1 ? ' is' : 's are'} on their sheet and not in our books yet</b>
      {' '}({[...new Set(awaiting.map(f => f.sheet?.currency || ''))].map(cur =>
        `${awaiting.filter(f => (f.sheet?.currency || '') === cur).reduce((n, f) => n + (f.sheet?.refund ?? 0), 0)
          .toLocaleString('en-US', { minimumFractionDigits: 2 })} ${cur}`.trim()).join(' + ')})
      {' '}- applied, waiting for the supplier's billing. The sheet is closed once they arrive.
    </>
  );
  const priceNote = priceHold.length > 0 && (
    <>{' '}<b>{priceHold.length} {priceHold.length === 1 ? 'price is' : 'prices are'} below our net with no reason</b>
      {' '}- write why under Prices below.</>
  );
  const conjunctions = report?.docTypes.tickets.conjunctions?.length ?? 0;

  return (
    <div className="p-6 space-y-4">
      {copied && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2
                        bg-slate-800 text-white px-4 py-2 rounded-lg shadow-lg
                        text-xs font-mono max-w-md">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span className="truncate">Copied <span className="font-bold">{copied}</span></span>
        </div>
      )}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageTitle icon={<FileSearch />} title="Team sheet check" className="flex-1 basis-64"
          subtitle={<>Drop the aviation team's ticket export here and it is read against our books,
            request by request: does each request hold the same tickets on both sides, is
            any ticket filed under a different request here than there, and what is on one
            list and not the other. Nothing is imported and nothing is changed — this only
            reports.</>} />
        {report && (
          <div className="flex flex-wrap items-center gap-2">
            {onAddToLedger && ready.length > 0 && (
              <button onClick={addAll} disabled={addingAll}
                title={`${ready.length} ticket(s) on their sheet, missing from our books, that pass every check`}
                className="flex items-center gap-1.5 bg-blue-600 text-white text-xs
                           font-bold px-3 py-1.5 rounded hover:bg-blue-700 disabled:opacity-50">
                {addingAll ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                Add {ready.length} ready to the books
              </button>
            )}
            {onSendToReview && proposable.length > 0 && (
              <button onClick={sendToReview} disabled={sending}
                title={`${proposable.length} ticket(s) on their sheet and in nobody's books`}
                className="flex items-center gap-1.5 bg-emerald-600 text-white text-xs
                           font-bold px-3 py-1.5 rounded hover:bg-emerald-700
                           disabled:opacity-50">
                {sending
                  ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  : <ClipboardCheck className="w-3.5 h-3.5" />}
                Send {proposable.length} for review
              </button>
            )}
            <button onClick={exportReport}
              className="flex items-center gap-1.5 bg-blue-700 text-white text-xs font-bold
                         px-3 py-1.5 rounded hover:bg-blue-800">
              <Download className="w-3.5 h-3.5" /> Export
            </button>
          </div>
        )}
      </div>

      {addedMsg && (
        <div className="bg-blue-50 border border-blue-200 rounded-lg px-4 py-2.5 text-xs text-blue-800 flex items-start gap-2">
          <CheckCircle2 className="w-3.5 h-3.5 mt-px shrink-0" />
          <span>{addedMsg}. Each is in All Tickets, marked as recorded from their sheet until a supplier report confirms it.</span>
        </div>
      )}

      {sent && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-2.5
                        text-xs text-emerald-800 flex items-start gap-2">
          <CheckCircle2 className="w-3.5 h-3.5 mt-px shrink-0" />
          <span>
            {sent}. Nothing has been recorded yet — they are waiting on{' '}
            <b>To review</b>, where each one is priced and confirmed one at a time.
          </span>
        </div>
      )}

      {/* Which job this is - first, because it decides everything below. */}
      <div className="bg-white border border-slate-200 rounded-lg p-1.5 flex flex-col sm:flex-row gap-1.5">
        {([
          ['sheet', 'Whole sheet', 'Against the last full sheet. Ignored differences stay out, and this sheet becomes the last one.'],
          ['request', 'One request', 'Read fresh, as if for the first time: every difference shows, nothing ignored applies, nothing is remembered.'],
        ] as const).map(([m, label, hint]) => (
          <button key={m} onClick={() => { setMode(m); setOnlyNew(false); }}
            className={`flex-1 text-left rounded px-3 py-2 border ${mode === m
              ? 'bg-purple-50 border-purple-300' : 'bg-white border-transparent hover:bg-slate-50'}`}>
            <div className={`text-xs font-bold ${mode === m ? 'text-purple-800' : 'text-slate-600'}`}>{label}</div>
            <div className="text-xs text-slate-500 leading-snug">{hint}</div>
          </button>
        ))}
      </div>

      {/* Before the drop zone, because it is meant to be filled in first. */}
      <div className={`bg-white border rounded-lg px-4 py-3 ${mode === 'request' && !reviewing.length ? 'border-purple-300' : 'border-slate-200'}`}>
        <label className="flex flex-wrap items-center gap-3">
          <span className="text-mini font-bold uppercase text-slate-500 tracking-wider shrink-0">
            Request number
          </span>
          <input
            value={declaredText}
            onChange={e => setDeclaredText(e.target.value.toUpperCase())}
            placeholder="KSAML2053"
            className="font-mono text-xs px-2.5 py-1.5 border border-slate-200 rounded w-56
                       focus:outline-none focus:ring-2 focus:ring-purple-500/20
                       focus:border-purple-400" />
          <span className="text-xs text-slate-500">
            {mode === 'request'
              ? <>The request to review. Drop in the whole sheet or an export of just that request -
                  only its rows are compared. Several, separated by commas.</>
              : <>Which request their sheet is for. Their export does not carry it, so typing it
                  here turns the filing check on. Several, separated by commas, for a sheet
                  covering more than one.</>}
          </span>
        </label>

        {/* The period. Second, because a sheet for one request usually needs
            no dates and a periodic copy of the whole sheet usually needs no
            request - whichever you are doing, one of these two rows is the
            one you fill in. */}
        <div className="flex flex-wrap items-center gap-3 mt-3 pt-3 border-t border-slate-100">
          <span className="text-mini font-bold uppercase text-slate-500 tracking-wider shrink-0">
            Period
          </span>
          <div className="flex items-center gap-2 min-w-0 w-full sm:w-auto">
            <input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)}
              className="min-w-0 flex-1 sm:flex-none font-mono text-xs px-2.5 py-1.5 border border-slate-200 rounded
                         focus:outline-none focus:ring-2 focus:ring-purple-500/20
                         focus:border-purple-400" />
            <span className="text-xs text-slate-400">to</span>
            <input type="date" value={toDate} onChange={e => setToDate(e.target.value)}
              className="min-w-0 flex-1 sm:flex-none font-mono text-xs px-2.5 py-1.5 border border-slate-200 rounded
                         focus:outline-none focus:ring-2 focus:ring-purple-500/20
                         focus:border-purple-400" />
            {(fromDate || toDate) && (
              <button onClick={() => { setFromDate(''); setToDate(''); }}
                className="text-xs text-slate-400 hover:text-slate-700 px-1">clear</button>
            )}
          </div>
          <span className="text-xs text-slate-500 flex-1 basis-full md:basis-auto md:min-w-[280px]">
            What this copy of their sheet covers. Their rows outside it are set aside, and
            nothing of ours outside it is reported as missing.{' '}
            <b className="text-slate-600">Your books are searched in full whatever you put
            here</b> — their date is when a ticket was issued and ours is when the supplier
            billed it, and those cross a month end.
          </span>
        </div>
      </div>

      {/* Live: the copy of their Airtable the server keeps, two minutes old
          at most - no export, no file. */}
      <div className="bg-white border border-purple-200 rounded-lg px-4 py-3 flex flex-wrap items-center gap-3">
        <button type="button" disabled={busy}
          onClick={runLive}
          className="flex items-center gap-1.5 bg-blue-700 text-white text-xs font-bold px-3 py-2 rounded hover:bg-blue-800 disabled:opacity-50">
          <RefreshCw className="w-3.5 h-3.5" /> Live from Airtable
        </button>
        <span className="text-xs text-slate-500 flex-1 min-w-[200px]">
          Their Airtable as it is now - kept in step every two minutes, so there is nothing to export.
          {mode === 'request' ? ' Type the request above first; only its rows are read.' : ''}
        </span>
      </div>

      <div
        onDragOver={e => e.preventDefault()}
        onDrop={e => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) run(f); }}
        onClick={() => input.current?.click()}
        className="border-2 border-dashed border-slate-300 rounded-lg px-6 py-8 text-center
                   cursor-pointer hover:border-purple-400 hover:bg-purple-50/30 transition">
        <input ref={input} type="file" accept=".csv,.txt,.xls,.xlsx" className="hidden"
          onChange={e => { const f = e.target.files?.[0]; if (f) run(f); e.target.value = ''; }} />
        {busy ? (
          <span className="flex items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin" /> Reading {fileName}…
          </span>
        ) : (
          <>
            <Upload className="w-6 h-6 text-slate-400 mx-auto mb-2" />
            <p className="text-xs text-slate-500">
              Drop their CSV or Excel export here, or click to choose one
            </p>
            {fileName && !busy && (
              <p className="text-mini text-slate-400 mt-1 font-mono">{fileName}</p>
            )}
          </>
        )}
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-3 flex items-start gap-2.5">
          <X className="w-4 h-4 text-red-600 mt-0.5 shrink-0" />
          <span className="text-xs text-red-800">{error}</span>
        </div>
      )}

      {report && changes && (
        <div className="bg-sky-50 border border-sky-200 rounded-lg text-xs text-sky-900">
          <button onClick={() => setChangesOpen(o => !o)} className="w-full flex items-center gap-2 px-4 py-2.5 text-left">
            {changesOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            <b>Since the last sheet</b>
            <span className="text-sky-700">({changes.since}):</span>
            <span>{changes.diff.added.length} new · {changes.diff.changed.length} changed · {changes.diff.removed.length} gone</span>
          </button>
          {toMark && memory && onAddToLedger && (
            <div className="flex items-center gap-2 px-4 pb-2 -mt-1">
              <button type="button" disabled={!!marked}
                onClick={async () => {
                  try { await memory.saveSnapshot(toMark.name, toMark.snap); setMarked(new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })); }
                  catch (e) { setError(e instanceof Error ? e.message : String(e)); }
                }}
                className="text-xs font-bold bg-sky-600 text-white px-2.5 py-1 rounded hover:bg-sky-700 disabled:opacity-60">
                {marked ? `Marked as reviewed at ${marked}` : 'Mark as reviewed'}
              </button>
              <span className="text-xs text-sky-700">The next "what is new" is counted from here.</span>
            </div>
          )}
          <label className="flex items-center gap-2 px-4 pb-2.5 -mt-1 cursor-pointer select-none">
            <input type="checkbox" checked={onlyNew} onChange={e => setOnlyNew(e.target.checked)} />
            <span><b>Show only what is new</b> — differences on rows that are new or changed since that sheet,
              and tickets of ours added after it. Ignored ones stay out either way.</span>
          </label>
          {changesOpen && (
            <div className="px-4 pb-3 space-y-2 max-h-[45vh] overflow-auto">
              {([['New rows', changes.diff.added], ['Changed', changes.diff.changed], ['Gone from their sheet', changes.diff.removed]] as const)
                .filter(([, l]) => l.length).map(([label, l]) => (
                  <div key={label}>
                    <div className="font-bold mb-0.5">{label} ({l.length})</div>
                    <ul className="space-y-0.5 font-mono text-xs">
                      {l.map((c, i) => (
                        <li key={i}><span className="font-bold">{c.ref}</span>{c.rowNo ? <span className="text-sky-600"> · row {c.rowNo}</span> : null} — {c.what}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              {!changes.diff.added.length && !changes.diff.changed.length && !changes.diff.removed.length && (
                <div>Nothing changed.</div>
              )}
            </div>
          )}
        </div>
      )}

      {report && (
        <>
          {/* Rows nothing below accounts for. Meant to be empty; a row here
              is the check not looking at something, said up front. */}
          {report.unaccounted.length > 0 && (
            <div className="bg-red-50 border border-red-300 rounded-lg px-4 py-3 text-xs text-red-900">
              <div className="flex items-center gap-2 font-bold mb-1">
                <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                {report.unaccounted.length} row{report.unaccounted.length === 1 ? '' : 's'} not accounted for by any result below
              </div>
              <ul className="list-disc pl-6 space-y-0.5">
                {report.unaccounted.slice(0, 25).map((u, i) => (
                  <li key={i}><span className="font-mono">{u.side === 'theirs' ? 'Theirs' : 'Ours'}</span> — {u.what}</li>
                ))}
              </ul>
              {report.unaccounted.length > 25 && (
                <div className="mt-1 text-red-700">and {report.unaccounted.length - 25} more</div>
              )}
            </div>
          )}
          {report.clean && !report.unaccounted.length && report.unconfirmedOurs.length > 0 ? (
            /* The lists agree, but a ticket of ours was typed in and no
               supplier report has carried it yet. "Can be closed" next to
               "1 not confirmed" said two things at once. */
            <div className="bg-amber-50 border border-amber-200 rounded-lg px-4 py-3
                            flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
              <span className="text-xs text-amber-900">
                <b>Both lists agree on every ticket</b> — but{' '}
                {report.unconfirmedOurs.length === 1 ? 'one of ours is' : `${report.unconfirmedOurs.length} of ours are`}{' '}
                not yet confirmed by the supplier's own report:{' '}
                {report.unconfirmedOurs.map(t => (
                  <b key={t.id} className="font-mono">
                    {t.ticketNo || t.pnr} ({t.source}, {Math.abs(t.amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })} {t.currency}){' '}
                  </b>
                ))}
                — entered from their sheet or by hand. Close this sheet once that report carries{' '}
                {report.unconfirmedOurs.length === 1 ? 'it' : 'them'}.
              </span>
            </div>
          ) : report.clean && !report.unaccounted.length && (priceHold.length > 0 || priceLines === null) ? (
            /* The counts agree; the prices hold it - or are still being read. */
            <div className="bg-amber-50 border border-amber-200 rounded-lg px-4 py-3
                            flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
              <span className="text-xs text-amber-900">
                <b>The counts agree.</b>{' '}
                {priceLines === null
                  ? (priceErr ? <>{priceErr} The prices have to be checked before this sheet is closed.</> : <>Checking the prices…</>)
                  : <>Not ready to close:{priceNote}</>}
              </span>
            </div>
          ) : report.clean && !report.unaccounted.length ? (
            <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3
                            flex items-start gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
              <span className="text-xs text-emerald-900">
                <b>Both lists agree.</b> Every ticket on their sheet is in our books with the
                same refunds, and our books hold nothing under these requests that their
                sheet does not show, and no ticket went below our net without a reason.
                This sheet can be closed.
              </span>
            </div>
          ) : (
            <div className="bg-amber-50 border border-amber-300 rounded-lg px-4 py-3
                            flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
              <span className="text-xs text-amber-900">
                {needsWork === 0 && (awaiting.length > 0 || countGaps.length > 0) && !report.unaccounted.length ? (
                  <><b>Not ready to close.</b>{countNote}{awaitingNote}{priceNote}</>
                ) : (<>
                  <b>{needsWork} {needsWork === 1 ? 'thing needs' : 'things need'} settling
                  before this sheet is closed.</b>{' '}
                  They are listed worst first below. Anything marked in grey is a state of the
                  world rather than a disagreement.{countNote}{awaitingNote}{priceNote}
                </>)}
              </span>
            </div>
          )}

          {/* Said plainly rather than hidden: without their request column the
              screen cannot answer the question it exists to answer. */}
          {report.reqSource === 'none' && (
            <div className="bg-slate-100 border border-slate-300 rounded-lg px-4 py-3
                            flex items-start gap-2.5">
              <Info className="w-4 h-4 text-slate-500 mt-0.5 shrink-0" />
              <span className="text-xs text-slate-700 leading-relaxed">
                <b>No request number, so the filing check did not run.</b> The tickets still
                match, and what is missing on each side is real — but whether a ticket sits
                under the same request on both sides cannot be asked. Type the request in
                the field above, or export their sheet again with a column named Req, Req
                Num, Request or Request Number.
              </span>
            </div>
          )}

          {/* A typed request is a person's claim, never presented as though
              their file had said it. */}
          {report.reqSource === 'typed' && (
            <div className="bg-sky-50 border border-sky-200 rounded-lg px-4 py-3
                            flex items-start gap-2.5">
              <Info className="w-4 h-4 text-sky-600 mt-0.5 shrink-0" />
              <span className="text-xs text-sky-900 leading-relaxed">
                {report.declared.length === 1 ? (
                  <>Read as request <b className="font-mono">{report.declared[0]}</b> —
                  from what you typed, not from their file. Every row on their sheet is
                  being treated as belonging to it.</>
                ) : (
                  <>Read as covering <b className="font-mono">{report.declared.join(', ')}</b> —
                  from what you typed, not from their file. With more than one, nothing says
                  which row belongs to which, so a ticket is only questioned when it is
                  filed under none of them.</>
                )}
              </span>
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
            <Tile label="Rows on their sheet" value={report.theirRows} />
            {/* A conjunction's second coupon is a number on their sheet but
                no ticket of its own: KSAML2552's "10 against 9" was one. */}
            <Tile label="Tickets on it" value={report.theirTickets}
              sub={conjunctions ? `incl. ${conjunctions} conjunction coupon${conjunctions === 1 ? '' : 's'} - no fare of ${conjunctions === 1 ? 'its' : 'their'} own` : undefined} />
            <Tile label="Matched to ours" value={report.matched}
              sub={conjunctions ? `+ ${conjunctions} coupon${conjunctions === 1 ? '' : 's'} held under the first number` : undefined}
              tone={report.matched + conjunctions >= report.theirTickets ? 'text-emerald-600' : 'text-slate-700'} />
            {/* Documents, not rows: a refund is a second row on a ticket
                already counted. 82 rows read against their 76 tickets looked
                like six tickets nobody billed; they were 77 documents. */}
            <Tile label="Our documents" value={report.ourDocs.documents}
              sub={`${report.ourRows} rows: ${report.ourDocs.tickets} tickets`
                + (report.ourDocs.emds ? ` · ${report.ourDocs.emds} EMD${report.ourDocs.emds === 1 ? '' : 's'}` : '')
                + (report.ourDocs.refunds ? ` · ${report.ourDocs.refunds} refund${report.ourDocs.refunds === 1 ? '' : 's'}` : '')} />
            {/* A refund on its way is still one to settle: KSAML2064 read 0 here
                beside 11 refunds missing from our books. */}
            <Tile label="Needs settling" value={needsWork + awaiting.length}
              tone={needsWork + awaiting.length || countGaps.length ? 'text-red-600' : 'text-emerald-600'} />
          </div>

          {/* Each kind of document, counted on both sides: 30 tickets, a
              refund and an EMD of ours should be 30 tickets, that refund and
              that EMD on theirs - and whatever is not, named. */}
          <DocTypeTable docTypes={report.docTypes} />

          {/* Refunds marked AV: the aviation team's, on no sheet of theirs. Out
              of the counts above, into the aviation profit below. */}
          {report.aviationMarked.length > 0 && (
            <div className="flex items-start gap-2 text-xs text-violet-900 bg-violet-50 border border-violet-200 rounded-lg px-3 py-2">
              <Info className="w-3.5 h-3.5 mt-0.5 shrink-0 text-violet-500" />
              <span>
                <b>{report.aviationMarked.length} refund{report.aviationMarked.length === 1 ? '' : 's'} marked AV</b>{' '}
                ({[...new Set(report.aviationMarked.map(t => t.currency || ''))].map(c =>
                  `${Math.abs(report.aviationMarked.filter(t => (t.currency || '') === c).reduce((n, t) => n + (t.amount || 0), 0))
                    .toLocaleString('en-US', { minimumFractionDigits: 2 })} ${c}`).join(' + ')}):{' '}
                {report.aviationMarked.map(t => t.ticketNo).join(', ')}. Refunded to us and not given back to operations,
                so the aviation team's hidden profit. Not on their sheet, so left out of the counts and added to the aviation profit below.
              </span>
            </div>
          )}

          {/* Then the prices: commission, the team's markup, and why a ticket went at or below cost. */}
          <PriceReview lines={priceLines} explanations={explanations} error={priceErr} books={priceBooks} sheet={profitRows}
            scope={(mode === 'request' ? reviewing : declared).join(', ') || 'Whole sheet'}
            {...(memory && onAddToLedger ? { onReason: priceReason, onClearReason: priceUnreason } : {})} />

          {/* Their sheet has a beginning, and our ledger is older than it.
              Said out loud, because the count is also the honest measure
              of how much of our books this check can speak to. */}
          {(report.beforeTheirSystem > 0 || report.onHold > 0
            || report.theirOutsidePeriod > 0) && (
            <div className="flex items-start gap-2 text-xs text-slate-500 bg-slate-50
                            border border-slate-200 rounded-lg px-3 py-2">
              <Info className="w-3.5 h-3.5 mt-0.5 shrink-0 text-slate-400" />
              <span>
                {report.onHold > 0 && (
                  <><b>{report.onHold}</b> of their rows are options still on hold, with no
                  ticket issued — nothing for our books to be missing, so they are left out.
                  {' '}</>
                )}
                {/* A period somebody typed and a floor taken from their own
                    sheet are different claims and are never worded alike. */}
                {report.periodFromSource === 'typed' || report.periodToSource === 'typed' ? (
                  <>
                    This sheet was read as{' '}
                    <b className="font-mono text-slate-700">
                      {report.period.from || 'the beginning'}
                    </b>{' '}to{' '}
                    <b className="font-mono text-slate-700">
                      {report.period.to || 'today'}
                    </b>.
                    {report.theirOutsidePeriod > 0 && (
                      <> <b>{report.theirOutsidePeriod}</b> of their rows fall outside it and
                      were set aside.</>
                    )}
                    {report.beforeTheirSystem > 0 && (
                      <> <b>{report.beforeTheirSystem}</b> of ours do too, so they are not
                      reported as missing from a sheet that does not cover them.</>
                    )}
                    {' '}Your books were searched in full whatever their date.
                  </>
                ) : (
                  <>
                    Their sheet begins{' '}
                    <b className="font-mono text-slate-700">{report.sheetFrom}</b>.
                    {' '}<b>{report.beforeTheirSystem}</b> of our tickets under these requests
                    were issued before that, so they are outside this comparison rather than
                    missing from it — there was no sheet for them to be on.
                  </>
                )}
              </span>
            </div>
          )}

          <div className="flex items-start gap-2 text-xs text-slate-500 bg-slate-50
                          border border-slate-200 rounded-lg px-3 py-2">
            <Info className="w-3.5 h-3.5 mt-0.5 shrink-0 text-slate-400" />
            <span>
              Checked against{' '}
              <b className="font-mono text-slate-700">
                {report.requests.length ? report.requests.join(', ') : 'no request'}
              </b>
              {' '}— the requests their matched tickets belong to. Costs are compared ticket by
              ticket wherever both sides price it in the same currency, and a gap is listed as
              Price differs. Their net agreeing with our fare is agreement: we often pay less than
              the fare after commission. A refunded ticket, and tickets priced in different
              currencies, are not compared. From {PROFIT_FROM} their figure is the price given to
              operations, so those tickets are read under Prices above instead.
            </span>
          </div>

          {/* Request by request: the row a sheet is actually closed on. */}
          {report.byRequest.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <button onClick={() => setReqOpen(!(reqOpen ?? report.byRequest.length <= 8))}
                className="w-full px-4 py-2 bg-slate-50 border-b border-slate-100 flex items-center
                           justify-between text-micro font-bold uppercase text-slate-500 hover:bg-slate-100">
                <span className="flex items-center gap-1.5">
                  {(reqOpen ?? report.byRequest.length <= 8)
                    ? <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                    : <ChevronRight className="w-3.5 h-3.5 text-slate-400" />}
                  Request by request
                  <span className="font-normal normal-case text-slate-400">
                    · {report.byRequest.filter(r => !r.agrees).length} to settle
                  </span>
                </span>
                <span className={report.byRequest.every(r => r.agrees)
                  ? 'text-emerald-600' : 'text-red-600'}>
                  {report.byRequest.filter(r => r.agrees).length} of {report.byRequest.length} agree
                </span>
              </button>
              {(reqOpen ?? report.byRequest.length <= 8) && (<>
              <p className="px-4 pt-2 text-xs text-slate-500">
                One line per request. The first two numbers count its tickets on each side; every column after them
                counts something keeping it from agreeing - a ticket only one side has, one filed under another request,
                a price that differs, a refund one side does not show. A request agrees when they are all "—".
              </p>
              <div className="flex flex-wrap items-center gap-3 px-4 py-2 border-b border-slate-100 text-xs">
                <label className="flex items-center gap-1.5 text-slate-600 cursor-pointer">
                  <input type="checkbox" checked={reqOnlyBad} onChange={e => setReqOnlyBad(e.target.checked)} />
                  Only the ones that do not agree
                </label>
                <input value={reqFind} onChange={e => setReqFind(e.target.value)} placeholder="Find a request..."
                  className="ml-auto px-2 py-1 text-xs border border-slate-200 rounded w-48
                             focus:outline-none focus:ring-2 focus:ring-blue-500/20" />
              </div>
              {/* Scrolls inside its own box, header held, so the findings
                  below it are a short scroll away rather than 341 rows. */}
              <div className="overflow-auto max-h-[55vh]">
                <table className="w-full text-left min-w-[620px]">
                  <thead className="sticky top-0 z-10 bg-white">
                    <tr className="border-b border-slate-100 text-micro uppercase
                                   tracking-wider text-slate-400">
                      <th className="px-3 py-1.5">Request</th>
                      <th className="px-3 py-1.5 text-right">On their sheet</th>
                      <th className="px-3 py-1.5 text-right">In our books</th>
                      <th className="px-3 py-1.5 text-right">Only theirs</th>
                      <th className="px-3 py-1.5 text-right">Only ours</th>
                      <th className="px-3 py-1.5 text-right">Misfiled</th>
                      <th className="px-3 py-1.5 text-right">Price differs</th>
                      <th className="px-3 py-1.5 text-right" title="Refunds one side holds and the other does not show">Refund missing</th>
                      <th className="px-3 py-1.5"></th>
                    </tr>
                  </thead>
                  <tbody className="font-mono text-xs">
                    {report.byRequest
                      .filter(r => !reqOnlyBad || !r.agrees)
                      .filter(r => !reqFind.trim() || r.reqNum.toUpperCase().replace(/\s+/g, '')
                        .includes(reqFind.toUpperCase().replace(/\s+/g, '')))
                      .map(r => (
                      <tr key={r.reqNum}
                          className={`border-b border-slate-50 ${r.agrees ? '' : 'bg-red-50/40'}`}>
                        <td className="px-3 py-1.5 font-bold text-purple-700 whitespace-nowrap">
                          <span className="flex items-center gap-1.5">
                            <FolderOpen className="w-3.5 h-3.5 text-purple-400 shrink-0" />
                            {r.reqNum}
                            {/* A request whose other half is elsewhere. Without
                                this, its count reads as short. */}
                            {r.related.length > 0 && (
                              <span className="text-micro font-sans font-bold text-sky-700
                                               bg-sky-50 border border-sky-200 rounded px-1 py-0.5"
                                title="Recorded in the ledger as one piece of work with these">
                                with {r.related.join(', ')}
                              </span>
                            )}
                          </span>
                        </td>
                        <td className="px-3 py-1.5 text-right text-slate-600">{r.theirTickets}</td>
                        <td className="px-3 py-1.5 text-right text-slate-600">{r.ourTickets}</td>
                        <td className={`px-3 py-1.5 text-right font-bold
                          ${r.onlyTheirs ? 'text-red-600' : 'text-slate-400'}`}>
                          {r.onlyTheirs || '—'}
                        </td>
                        <td className={`px-3 py-1.5 text-right font-bold
                          ${r.onlyOurs ? 'text-amber-600' : 'text-slate-400'}`}>
                          {r.onlyOurs || '—'}
                        </td>
                        <td className={`px-3 py-1.5 text-right font-bold
                          ${r.misfiled ? 'text-red-600' : 'text-slate-400'}`}>
                          {r.misfiled || '—'}
                        </td>
                        <td className={`px-3 py-1.5 text-right font-bold
                          ${r.priceDiffers ? 'text-amber-600' : 'text-slate-400'}`}>
                          {r.priceDiffers || '—'}
                        </td>
                        <td className={`px-3 py-1.5 text-right font-bold
                          ${r.refundGaps ? 'text-red-600' : 'text-slate-400'}`}>
                          {r.refundGaps || '—'}
                        </td>
                        <td className="px-3 py-1.5 text-right">
                          {r.agrees
                            ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 inline" />
                            : <AlertTriangle className="w-3.5 h-3.5 text-red-500 inline" />}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              </>)}
            </div>
          )}

          <div className="space-y-2">
            {order.map(v => (
              <Group key={v} verdict={v} onCopy={copy}
                rows={report.findings.filter(f => f.verdict === v && !f.explained && (whoActs(f) !== 'THEM' || COUNT_GAP.has(f.verdict)) && (!onlyNew || isNew(f)))}
                voided={voidedSerials}
                {...(memory && onAddToLedger && mode === 'sheet' ? { onExplain: explain } : {})}
                {...(onAddToLedger && PROPOSABLE_VERDICTS.has(v)
                  ? { onAddOne: addOne, why: addability, done: rowState, proposals, sources, onAddByHand }
                  : {})} />
            ))}
            {/* Their sheet to tidy: both sides hold these, nothing is
                missing on our side. Apart, folded, and out of the count. */}
            {forThem.length > 0 && (
              <details className="bg-slate-50 border border-slate-200 rounded-lg">
                <summary className="px-4 py-3 cursor-pointer text-xs text-slate-600 select-none">
                  <b>Their sheet to tidy — nothing missing on our side</b>{' '}
                  <span className="text-slate-400">({forThem.length})</span>
                  <span className="block text-xs text-slate-400 mt-0.5">
                    Both sides hold these tickets. Their sheet writes them untidily — a ticket column reading
                    "EMD" or a name, a refund not marked, a refund written twice. Not counted as things to settle;
                    send them to the team (Airtable → For the team to fix).
                  </span>
                </summary>
                <div className="p-2 space-y-2">
                  {order.map(v => (
                    <Group key={`them-${v}`} verdict={v} onCopy={copy}
                      rows={forThem.filter(f => f.verdict === v)} voided={voidedSerials}
                      {...(memory && onAddToLedger && mode === 'sheet' ? { onExplain: explain } : {})} />
                  ))}
                </div>
              </details>
            )}
            {/* Ignored differences: kept, apart, with the reason. */}
            {!onlyNew && mode === 'sheet' && <Group key="explained" verdict="OK" title="Ignored" onCopy={copy}
              rows={report.findings.filter(f => f.explained)}
              voided={voidedSerials}
              {...(memory && onAddToLedger ? { onUnexplain: unexplain } : {})} />}
          </div>
        </>
      )}

      {!report && !busy && !error && (
        <p className="text-xs text-slate-400 italic flex items-center gap-1.5">
          <FileSpreadsheet className="w-3.5 h-3.5" />
          Their export needs a ticket number column, and should carry the request number —
          that is what the comparison is built on. PNR, status and refund are used when
          they are there.
        </p>
      )}
    </div>
  );
};

export default TeamSheetCheck;
