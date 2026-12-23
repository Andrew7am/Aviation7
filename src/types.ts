import { SupportedCurrency } from './core/helpers/resolveCurrency';
import { NormalizedStatus } from './core/helpers/normalizeStatus';

/** One field an import is about to overwrite, and what it holds today. */
export interface FieldChange {
  /** The name as a person reads it on screen, not the property name. */
  field: string;
  /** Empty when the record simply had nothing there — a gap being filled
   *  rather than a value being replaced, which is a different thing to see. */
  from: string;
  to: string;
}

export interface Ticket {
  id: string;
  ticketNo: string;
  source: string;
  date: string;
  amount: number;
  commission: number;
  totalDoc: number;
  reqNum: string;
  pnr?: string;
  passengerName?: string;
  airlineCode?: string;
  route?: string;
  status?: NormalizedStatus | string;
  isDuplicate?: boolean;
  userId: string;
  importBatchId?: string;
  currency?: SupportedCurrency;
  transactionType?: string;
  reportName?: string;
  vendorReference?: string;
  balanceAfter?: number;
  importTime?: string;
  createdAt?: string;
  /** What an incoming row will change on the record it matched, captured
   *  before the change is applied. Display only, and only ever set on an
   *  import preview's update rows: the count of updates tells you something
   *  is about to be overwritten, and this is what says what. Never persisted
   *  — the save path builds its patch field by field. */
  changes?: FieldChange[];
  /** IATA BSP "Serial" column — a running sequence number in the vendor's own
   *  report. Lets the user spot gaps (missing tickets) by checking for skips
   *  in the sequence. Only populated for vendors whose report has one. */
  serial?: number;
  /** Follow-up workflow status independent of ISSUE/REFUND: true = Closed
   *  (reconciled/finalized with client), false = Not Closed (pending). */
  closed?: boolean;
  /** Cabin sold: FIRST | BUSINESS | PREMIUM_ECONOMY | ECONOMY. Unset when the
   *  source said nothing, said it could not tell, or used a brand name that
   *  states no cabin — see core/helpers/cabinClass. */
  cabinClass?: string;
  /** The cabin exactly as the source wrote it, mixed journeys included
   *  ("Economy; Business"), so a reading can be revisited without the file. */
  cabinRaw?: string;
  /** Settlement channel within a vendor (IATA: 'BSP' | 'WEBSALES-EDIS').
   *  Kept separate from `source`: source names the VENDOR and is what wallet
   *  matching keys on, so putting a channel there would move the row to a
   *  different (or non-existent) wallet. NULL for single-channel vendors. */
  channel?: string;
  /** How it was paid, from BSP's FP column: 'CA' cash - remitted to IATA,
   *  it uses the Remittance Holding Capacity - or 'CC' the company's card,
   *  which IATA never collects (it still costs the fare). Unset: not stated. */
  fop?: string;
  /** What this row's Balance Payable carries above its own Fare. Twenty-one
   *  Ibtekar rows do it, by about ten riyals each, and no other vendor does it
   *  at all. The row stays in the ledger and in every total it is part of;
   *  this only says how much of it sits above the fare, so it can be found
   *  and taken up one at a time.
   *  Undefined means nothing was added, NOT that somebody checked. */
  adjustment?: number;
  /** Why the adjustment is there, in the words of whoever established it. */
  adjustmentNote?: string;
  /** For a refund: the ticket it refunds, as BSP's +RTDN line names it. The
   *  refund keeps its own document number — often a refund application of
   *  its own — in ticketNo; this is the link back to what it pays back. */
  relatedTicket?: string;
  /** Bought in another currency and converted on the way in — USD at 3.67.
   *  What the receipt and their sheet say; `amount` is the dirhams. */
  /** The supplier report that carried this row at the same amount, for a
   *  row first recorded from their sheet or by hand. Empty: not yet. */
  confirmedBy?: string;
  confirmedAt?: string;
  originalCurrency?: string;
  originalAmount?: number;
  fxRate?: number;
}

export type ViewState = 'dashboard' | 'tickets' | 'companies' | 'requests' | 'missing' | 'notclosed' | 'import' | 'teamsheet' | 'airtable' | 'review' | 'vendors' | 'statements' | 'iatastatement' | 'taxinvoices' | 'voids' | 'adms' | 'reports' | 'history' | 'activity' | 'settings' | 'profit' | 'opssheet';

/**
 * A vendor's own account of a period, as their statement prints it.
 *
 * Kept for the vendors we issue against rather than buy from — Ibtekar and NSA
 * — because they adjust the account on their side after the fact and the
 * wallet, which is computed from our own rows, cannot see those adjustments.
 *
 * Signs follow the statement: a positive balance is credit in our favour
 * (their "Cr"), a negative one is what we owe (their "Dr"). The three
 * movements are positive magnitudes, and the period foots when
 * `opening + paid - billed - otherCharges === closing`.
 */
export interface StatementTicketLine {
  ticketNo: string;
  date: string;
  document: string;
  debit: number;
  credit: number;
}

export interface VendorStatement {
  id: string;
  vendorName: string;
  /** Inclusive, YYYY-MM-DD. Vendors do not cut on month ends. */
  periodStart: string;
  periodEnd: string;
  currency: string;
  openingBalance: number;
  closingBalance: number;
  /** What the vendor charged for tickets in the period. */
  billed: number;
  /** What we paid them in the period — their receipt vouchers. */
  paid: number;
  /** What the vendor added on their own side: service fees, penalties,
   *  corrections. None of it arrives as a ticket, so nothing else records it. */
  otherCharges: number;
  /** Its ticket lines, kept so a row recorded after the upload is still
   *  confirmed by it (0050). Absent on statements keyed by hand or saved before. */
  lines?: StatementTicketLine[];
  sourceFile?: string;
  note?: string;
  userId?: string;
  createdAt?: string;
}

export interface VendorBalance {
  id: string;
  vendorName: string;
  initialBalance: number;
  currentBalance: number;
  userId: string;
  createdAt?: string;
  /** The day the opening balance is true as of, YYYY-MM-DD. Tickets dated
   *  before it were settled beforehand and are not charged to this wallet.
   *  Unset charges every ticket the vendor ever issued — what wallets opened
   *  alongside the data need, and what they all did before this existed. */
  openingDate?: string;
}

export interface BalanceTopUp {
  id: string;
  vendorId: string;
  vendorName: string;
  amount: number;
  note: string;
  date: string;
  userId: string;
}

/** The banner now carries one thing: what an import just skipped. Low balance
 *  moved to where it can be acted on (the Vendor Credit page and the sidebar
 *  count), and missing_req was never raised at all — the Action Required view
 *  is how that surfaces. */
export type AlertType = 'duplicate';

export interface AppAlert {
  id: string;
  type: AlertType;
  message: string;
  vendorName?: string;
  dismissed: boolean;
  createdAt: string;
}

/**
 * A ticket somebody has proposed and nobody has agreed to.
 *
 * The team-sheet check finds a couple of hundred tickets on their sheet and
 * in nobody's books. Each one probably belongs in the ledger; none of them
 * should go in on the say-so of a comparison. So they land here first — the
 * ticket as it would be recorded, beside the evidence for it — and confirming
 * one is what writes it. Nothing here touches a balance or a report.
 */
export interface PendingTicket {
  id: string;
  userId: string;

  /* The ticket, as it would be recorded. */
  ticketNo: string;
  source: string;
  date: string;
  amount: number;
  commission: number;
  totalDoc: number;
  reqNum: string;
  pnr?: string;
  passengerName?: string;
  airlineCode?: string;
  route?: string;
  status?: string;
  currency?: SupportedCurrency;
  transactionType?: string;
  vendorReference?: string;

  /* Where it came from and what the check concluded. */
  origin: string;
  /** Their "Portal" column, their word for it. */
  theirPortal?: string;
  /** The request THEIR sheet files it under, kept apart from reqNum. */
  theirReq?: string;
  /** Their own "Net Cost", kept beside `amount` after being copied into
   *  it, so a figure nobody has checked can still be told from one
   *  somebody corrected. */
  theirCost?: number;
  /** How many tickets shared the cell `theirCost` came from. 1 means the
   *  figure is this ticket's and was copied into `amount`; more means it
   *  is the booking's and the row arrived unpriced. */
  theirGroup?: number;
  /** Their ticket cell as it reads in their export. A conjunction is
   *  written "176-5513261452-53", so the second document never appears in
   *  their file as text and searching for it finds nothing. */
  theirCell?: string;
  /** The check's verdict — NOT_IN_LEDGER, REFUND_NOT_IN_LEDGER. */
  finding?: string;
  note?: string;
  /** Kept off the confirm button: Ibtekar and NSA settle against a wallet
   *  and their tickets arrive with their statement. */
  heldBack: boolean;
  heldBackWhy?: string;

  /* Review. */
  state: 'PENDING' | 'CONFIRMED' | 'REJECTED';
  reviewNote?: string;
  reviewedAt?: string;
  /** The ticket it became. */
  ticketId?: string;
  /** What this proposal is ABOUT, so checking the same sheet twice updates
   *  the row it already raised instead of raising it again. */
  dedupe: string;
  createdAt?: string;
}
