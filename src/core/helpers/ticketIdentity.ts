/**
 * Ticket identity — the single place that decides what a "ticket number" is.
 *
 * A standard IATA document number is 3-digit airline code + 10-digit serial:
 *
 *     065 5513059068
 *     └┬┘ └────┬────┘
 *   airline   serial   ← the document's real identity
 *
 * Vendors disagree about which half they print. IATA BSP reports the bare
 * 10-digit serial with the airline in its own A/L column; the airline portals
 * (Turkish, NSA, RTS, Ibtekar, Riyadh Air) print all 13 digits joined. Storing
 * whatever the vendor happened to print means the SAME document arrives as
 * "2352540225899" from the portal and "2540225899" from BSP, so duplicate
 * detection and reconciliation — which key on the ticket string — never match
 * the two, and the week's BSP upload lands as a pile of brand-new tickets.
 *
 * So the ledger keeps ONE canonical form: `ticketNo` is always the 10-digit
 * serial, and the airline code lives only in `airlineCode`. Both spellings
 * above normalize to serial 2540225899 + airline 235, and they match.
 *
 * The other half of this is what NOT to do. The old code derived the airline
 * from the ticket with /^(\d{3})\d{7,}/, which on a BARE 10-digit serial
 * happily returns the serial's own first three digits — that is where the
 * ~1,400 rows stamped airline "551" came from (551 is not an airline; it is
 * how Saudia serials begin). A 10-digit serial carries no airline information
 * at all, so when there is no explicit code column the answer is '' — an
 * honest blank, never a guess.
 */

export interface TicketIdentity {
  /** Document serial WITHOUT the airline prefix — 10 digits for a standard
   *  IATA document. Non-standard identifiers (PNRs, LCC references,
   *  placeholders) are returned unchanged. */
  ticketNo: string;
  /** 3-digit numeric IATA airline code, or '' when it cannot be known. */
  airlineCode: string;
}

/** "065 - 5513059068" / "065–5513059068" — airline and serial, separated. */
const SPLIT_FORM = /^(\d{3})\s*[-–—]\s*(\d{10})$/;
/** "0655513059068" — the two halves run together. */
const JOINED_FORM = /^(\d{3})(\d{10})$/;
/** "5513059068" — the serial on its own, as BSP prints it. */
const BARE_SERIAL = /^\d{10}$/;
/** "220-5513537502-03", "2205513537502-03", "5513537502-03" — a conjunction:
 *  airline (optional), the ticket, and the last digits of its next booklet. */
const CONJUNCTION_FORM = /^(?:(\d{3})[-–—]?)?(\d{10})[-–—/](\d{1,3})$/;

const isAirlineCode = (s: string): boolean => /^\d{3}$/.test(s);

/**
 * Split a raw vendor ticket value into its serial and airline halves.
 *
 * @param raw            whatever the vendor's ticket/document column held
 * @param explicitCode   a 3-digit code read from the report's own airline
 *                       column (BSP "A/L"). Authoritative when present — it is
 *                       stated data rather than something inferred from digits.
 */
export function splitTicketNo(raw: string, explicitCode?: string): TicketIdentity {
  const s = (raw || '').replace(/\s+/g, '').toUpperCase();
  const stated = isAirlineCode((explicitCode || '').trim()) ? (explicitCode as string).trim() : '';

  if (!s) return { ticketNo: '', airlineCode: stated };

  // Re-check the dashed form against the ORIGINAL string: stripping whitespace
  // above leaves the dash intact, so "065 - 5513059068" is still matchable.
  const dashed = (raw || '').trim().match(SPLIT_FORM);
  if (dashed) return { ticketNo: dashed[2], airlineCode: stated || dashed[1] };

  const joined = s.match(JOINED_FORM);
  // Prefer the stated code, but split positionally either way — the last 10
  // digits are the serial regardless of which airline claims the document.
  if (joined) return { ticketNo: joined[2], airlineCode: stated || joined[1] };

  // A conjunction - one ticket on two booklets - written the industry's way:
  // "220-5513537502-03". RTS's copy prints it so, and passed through as it
  // was it went in as a ticket of its own beside 5513537502, the same 46,040.
  // The ticket is the first number; the tail must be the next booklet's.
  const conj = s.match(CONJUNCTION_FORM);
  if (conj) {
    const serial = conj[2], tail = conj[3];
    const next = serial.slice(0, 10 - tail.length) + tail;
    if (Number(next) > Number(serial) && Number(next) - Number(serial) <= 3)
      return { ticketNo: serial, airlineCode: stated || conj[1] || '' };
  }

  // A bare serial says nothing about its airline. Only the explicit column can.
  if (BARE_SERIAL.test(s)) return { ticketNo: s, airlineCode: stated };

  // PNRs, LCC references, FUND_/NOREF_ placeholders, and any malformed length
  // pass through untouched — inventing structure here would corrupt them.
  return { ticketNo: s, airlineCode: stated };
}

/** The canonical serial for a raw vendor ticket value. */
export function toSerial(raw: string, explicitCode?: string): string {
  return splitTicketNo(raw, explicitCode).ticketNo;
}

/** The airline code for a raw vendor ticket value, or '' when unknowable. */
export function toAirlineCode(raw: string, explicitCode?: string): string {
  return splitTicketNo(raw, explicitCode).airlineCode;
}

/**
 * Display form — how a full document number reads on a report or an export:
 * "065-5513059068". Falls back to the bare serial when the airline is unknown.
 */
export function formatTicketNo(ticketNo: string, airlineCode?: string): string {
  const code = (airlineCode || '').trim();
  if (!isAirlineCode(code) || !BARE_SERIAL.test(ticketNo)) return ticketNo;
  return `${code}-${ticketNo}`;
}

/** A document known by its booking reference rather than a ticket number:
 *  flydubai, flyadeal, a website booking. */
export const isBookingRef = (ticketNo: string) => !/\d{10}/.test(ticketNo || '');

/**
 * Two rows under one booking reference: the same transaction, or two?
 *
 * A ticket number is one document for life. A booking reference is not:
 * flydubai sold EKER1I on 5 Sep 2026 for 1,440 and again on 6 Nov for 635,
 * and the second read as the first - it was dropped, and the first was
 * "corrected" to 635. Two different supplier invoice numbers are two
 * transactions, and so are two dates more than a week apart; a row typed
 * from their sheet a day off the supplier's date is still the same one.
 * A ticket number always answers yes.
 */
export const BOOKING_DAYS_APART = 7;
export function sameBookingTransaction(
  a: { ticketNo: string; date?: string; vendorReference?: string },
  b: { ticketNo: string; date?: string; vendorReference?: string },
): boolean {
  if (!isBookingRef(a.ticketNo) || !isBookingRef(b.ticketNo)) return true;
  const ra = (a.vendorReference || '').trim(), rb = (b.vendorReference || '').trim();
  const invoice = (r: string) => /^\d{6,}$/.test(r);
  if (invoice(ra) && invoice(rb) && ra !== rb) return false;
  const day = (d?: string) => (/^\d{4}-\d{2}-\d{2}/.test(d || '') ? Date.parse(String(d).slice(0, 10)) : NaN);
  const da = day(a.date), db = day(b.date);
  if (Number.isNaN(da) || Number.isNaN(db)) return true;
  return Math.abs(da - db) / 86_400_000 <= BOOKING_DAYS_APART;
}

/**
 * Matching key for comparing documents ACROSS vendors — the serial alone.
 * A portal row and its BSP invoice line agree on the serial and that is the
 * only half both are guaranteed to print.
 */
/**
 * The ten-digit serial a search term names when it is a whole document
 * number written with its airline code - "256-8654543453", "2568654543453",
 * "256 8654543453" - and '' for anything else. Their sheet writes it every
 * one of these ways and our books keep the serial alone, so a search typed
 * the way it was read off their sheet found nothing.
 */
export function searchSerial(term: string): string {
  const s = (term || '').trim();
  if (!/^[\d\s\-–—/]+$/.test(s)) return '';
  const k = ticketMatchKey(s);
  return /^\d{10}$/.test(k) && k !== s ? k : '';
}

/** A search box's test: the text as typed, or the serial it names. */
export function matchesSearch(haystack: string, term: string): boolean {
  const q = (term || '').trim().toLowerCase();
  if (!q) return true;
  if (haystack.toLowerCase().includes(q)) return true;
  /* Spaces do not count (the user, 20 Dec 2026): "sa 993" finds SA993 and
     "sa993" finds a field written "SA 993". */
  const bare = q.replace(/\s+/g, '');
  if (bare && haystack.toLowerCase().replace(/\s+/g, '').includes(bare)) return true;
  const k = searchSerial(term);
  return !!k && haystack.includes(k);
}

export function ticketMatchKey(ticketNo: string): string {
  const s = (ticketNo || '').replace(/\s+/g, '').toUpperCase();
  const joined = s.match(JOINED_FORM);
  if (joined) return joined[2];
  // The same thirteen digits written with the dash people put in them -
  // "065-5513059068". Every screen that prints a full document number
  // prints it this way, so it is the form that gets pasted back into a
  // search box, and without this it matched nothing at all.
  //
  // Narrow on purpose: only a 3-and-10 digit pair is treated this way, so
  // an identifier that merely contains a dash keeps every character.
  const dashed = s.match(/^(\d{3})[-\u2013\u2014](\d{10})$/);
  if (dashed) return dashed[2];
  // A conjunction is the ticket its first number names.
  const conj = splitTicketNo(s);
  return CONJUNCTION_FORM.test(s) && conj.ticketNo !== s ? conj.ticketNo : s;
}
