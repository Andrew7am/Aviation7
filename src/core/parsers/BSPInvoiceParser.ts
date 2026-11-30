import { VendorParser, ParserResult, ExchangeEdge, ParsedRow } from './types';
import { cleanTk, airlineCode } from './shared';
import { SupportedCurrency } from '../helpers/resolveCurrency';
import { decodeRuns, type PdfRun } from '../helpers/pdfText';

/**
 * IATA BSP "Agent Billing Details" (FCAGBILLDET) invoice, read straight from
 * the PDF — no spreadsheet conversion.
 *
 * This is the settlement document, and it carries three things the daily TJQ
 * does not:
 *
 *   1. Commission. The TJQ often shows a ticket with no commission at all,
 *      while the invoice charges one. That gap is real money.
 *   2. The WEBSALES-EDIS channel, which never appears in the TJQ.
 *   3. An issue date on every single line.
 *
 * The invoice states its own arithmetic in its notes, and this parser follows
 * it exactly rather than inventing one:
 *
 *   Balance Payable = Transaction Amount CA FOP (or 0)
 *                     - Std Comm - Supp Comm +/- Tax on Comm
 *
 * Note "CA FOP (or 0)": only a CASH sale contributes to what settles through
 * BSP. On a credit-card sale the airline collects from the passenger directly,
 * so Balance Payable is 0.00 while the transaction amount is not. That is why
 * commission must be READ from the Std and Supp Commission columns and never
 * derived as fare - payable: on a card row the derivation returns the entire
 * fare as commission.
 *
 * Mapping onto the ledger, which already models all three values:
 *   totalDoc   = Transaction Amount (the fare, gross)
 *   commission = Std Comm + Supp Comm, as printed
 *   amount     = Balance Payable  (what is actually owed — the ledger figure)
 *
 * except on a card sale, where the card is the company's own (26 Oct 2026):
 * the airline takes the fare from it, so the ticket still costs the fare less
 * its commission, and that is what the ledger holds. Booked at the payable,
 * the 16-23 Oct billing took fifteen card tickets to 0.00 (53,095.00 AED)
 * and booked four more twice - at the fare, and again at the commission.
 *
 * Each row arrives as two CSV fields (see readFileAsText): the row's text, and
 * its runs with their x positions. The positions are what make the columns
 * readable — a PDF row has no delimiters, and the tax/fee columns vary in
 * count from row to row, so token order identifies nothing.
 */

/** Section headers that switch the meaning of the rows beneath them. */
const SECTION_RE = /^\*+\s*(ISSUES|REFUNDS|DEBIT MEMOS|CREDIT MEMOS)\b/i;

/**
 * Document types seen across the agent's full BSP invoice history (32 weekly
 * periods, 1,936 transaction lines):
 *   TKTT 1268 · RFND 319 · CANN 131 · CANX 73 · EMDA 69 · EMDS 60
 *   SPDR 12 · ADMA 2 · ACMA 2
 * plus the rarer codes below that BSP can issue but this agent has not yet.
 */
const KNOWN_TRNC = new Set([
  'TKTT', 'RFND', 'RFNC',           // sales and refunds
  'EMDA', 'EMDS', 'EMDX',           // electronic miscellaneous documents
  'CANX', 'CANN',                   // cancellations / voids
  'ADMA', 'ADNT', 'ACMA', 'ACNT',   // debit and credit memos
  'SPDR', 'SPCR',                   // supplementary debit / credit (agent fees)
]);

/**
 * Deliberately matches ANY 3-5 letter document code, not just the known list.
 * A type BSP introduces later must surface as unsupported rather than vanish
 * from the totals — silently dropping SPDR is exactly how 22.08 per period
 * went missing before.
 */
const TRNC = '[A-Z]{3,5}';

/** Every row on a BSP invoice belongs to the IATA vendor, whichever channel
 *  it settled through. Wallet matching keys on this. */
const IATA_VENDOR = 'IATA BSP';

/**
 * A transaction line, e.g.
 *   077 TKTT 5513059026 09AUG26 FFVV I 4,080.00 2,240.00 ... 7.00 156.80 ... 3,923.20
 * Leading 3-digit airline code, document type, document number, date.
 */
const TXN_RE = new RegExp(`^(\\d{3})\\s+(${TRNC})\\s+([0-9]{8,})\\s+(\\d{2}[A-Z]{3}\\d{2})\\b(.*)$`, 'i');

/** Money token: keeps the sign and the cents. */
const MONEY_RE = /-?\d{1,3}(?:,\d{3})*\.\d{2}|-?\d+\.\d{2}/g;

/**
 * The ticket named by the +RTDN line after a document, before the next one.
 *
 * "Related Ticket Document Number". Returns the ten-digit serial, or '' when
 * the document names none before the next document line starts.
 */
/**
 * The ticket a reissue replaces: its +RTDN, but only when marked EX.
 *
 * "EX" sits on the RTDN line or on the line straight after it. An RTDN
 * without it is not an exchange — a refund, or a conjunction — and must not
 * be read as one.
 */
export function exchangeAfter(lines: string[], from: number): string {
  for (let k = from + 1; k < lines.length; k++) {
    const line = lines[k].trim();
    if (TXN_RE.test(line)) return '';
    const hit = /\+RTDN:\s*(\d{10})(.*)$/.exec(line);
    if (hit) {
      const marked = /\bEX\b/.test(hit[2]) || /^EX\b/.test((lines[k + 1] ?? '').trim());
      return marked ? hit[1] : '';
    }
  }
  return '';
}

export function rtdnAfter(lines: string[], from: number): string {
  for (let k = from + 1; k < lines.length; k++) {
    const line = lines[k].trim();
    if (TXN_RE.test(line)) return '';
    const hit = /\+RTDN:\s*(\d{10})/.exec(line);
    if (hit) return hit[1];
  }
  return '';
}

const MONTHS: Record<string, string> = {
  JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06',
  JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12',
};

/** "09AUG26" -> "2026-08-09". Returns '' rather than guessing on anything else. */
function bspDate(raw: string): string {
  const m = raw.toUpperCase().match(/^(\d{2})([A-Z]{3})(\d{2})$/);
  if (!m || !MONTHS[m[2]]) return '';
  return `20${m[3]}-${MONTHS[m[2]]}-${m[1]}`;
}

const money = (s: string): number => {
  const n = parseFloat(s.replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
};

/** Round to cents without floating-point crumbs (0.1+0.2 style drift). */
const cents = (n: number): number => Math.round(n * 100) / 100;

/**
 * Where each money column sits on the page.
 *
 * The invoice prints its own heading row:
 *
 *   AIR TRNC Number Date CPUI Code STAT FOP  Amount  Amount  TAX  F&C  PEN
 *       Amount  Rate  Amt  Rate  Amt  Comm  Payable
 *
 * reading, left to right: Transaction Amount, FARE Amount, the three tax
 * columns, COBL Amount, Standard Commission rate and amount, Supplementary
 * Commission rate and amount, Tax on Commission, and Balance Payable.
 */
interface Columns {
  txn: number; fare: number; cobl: number;
  /** Form of payment; absent on a grid whose heading does not print it. */
  fop?: number;
  taxCols: number[];
  stdRate: number; stdAmt: number;
  suppRate: number; suppAmt: number;
  taxOnComm: number; payable: number;
}

/** Locate the columns from the heading row. Returns null when the grid carries
 *  no positions at all, which must fail loudly rather than fall back to
 *  guessing which number is a commission. */
function findColumns(runsPerRow: PdfRun[][]): Columns | null {
  for (const runs of runsPerRow) {
    const at = (label: string) => runs.filter(r => r.text.trim() === label).map(r => r.x).sort((a, b) => a - b);
    const amounts = at('Amount');
    const amts = at('Amt');
    const rates = at('Rate');
    const payable = at('Payable');
    const taxOnComm = at('Comm');
    // The heading row is the one carrying all of these at once.
    if (amounts.length < 3 || amts.length < 2 || rates.length < 2 || !payable.length || !taxOnComm.length) continue;
    const taxCols = [...at('TAX'), ...at('F&C'), ...at('PEN')];
    return {
      txn: amounts[0], fare: amounts[1], cobl: amounts[2], taxCols, fop: at('FOP')[0],
      stdRate: rates[0], stdAmt: amts[0],
      suppRate: rates[1], suppAmt: amts[1],
      taxOnComm: taxOnComm[0], payable: payable[0],
    };
  }
  return null;
}

/**
 * Assign every money token on a row to the column it physically sits under.
 *
 * Each number goes to its NEAREST column, which is what makes the reading
 * robust: the tax and fee columns vary in how many are printed from row to
 * row, so counting tokens tells you nothing, but a number's position tells you
 * exactly which column it belongs to.
 */
function readColumns(runs: PdfRun[], c: Columns): Record<keyof Columns | 'none', number | undefined> {
  const centres: [string, number][] = [
    ['txn', c.txn], ['fare', c.fare], ['cobl', c.cobl],
    ['stdRate', c.stdRate], ['stdAmt', c.stdAmt],
    ['suppRate', c.suppRate], ['suppAmt', c.suppAmt],
    ['taxOnComm', c.taxOnComm], ['payable', c.payable],
    ...c.taxCols.map((x, i) => [`tax${i}`, x] as [string, number]),
  ];
  const out: Record<string, number | undefined> = {};
  const dist: Record<string, number> = {};
  for (const run of runs) {
    const t = run.text.trim();
    if (!MONEY_CELL_RE.test(t)) continue;
    let best = centres[0];
    for (const cand of centres) {
      if (Math.abs(run.x - cand[1]) < Math.abs(run.x - best[1])) best = cand;
    }
    const d = Math.abs(run.x - best[1]);
    // Keep the closest candidate when two numbers land on one column.
    if (out[best[0]] === undefined || d < dist[best[0]]) { out[best[0]] = cents(money(t)); dist[best[0]] = d; }
  }
  return out as Record<keyof Columns | 'none', number | undefined>;
}

/** A whole cell that is a money value — anchored, unlike the scanning MONEY_RE. */
const MONEY_CELL_RE = /^-?\d{1,3}(?:,\d{3})*\.\d{2}$|^-?\d+\.\d{2}$/;

export const BSPInvoiceParser: VendorParser = {
  id: 'BSP_INVOICE',
  name: 'IATA BSP Invoice (PDF)',
  // Rows are free text lines, not a header + data grid.
  headerless: true,

  detect: (headers) => {
    const joined = (headers || []).join(' ').toUpperCase();
    return /FCAGBILLDET/.test(joined) || /AGENT BILLING DETAILS/.test(joined);
  },

  parse: (rows, _headers, defaultCurrency): ParserResult => {
    let evenExchanges = 0;
    let freeReissues = 0;
    const errors: string[] = [];
    const warnings: string[] = [];
    const result: ParsedRow[] = [];

    // Cell 0 is the row's text; cell 1 carries its runs with their x positions.
    const lines = rows.map(r => (r[0] ?? '').toString());
    const runsPerRow = rows.map(r => decodeRuns((r[1] ?? '').toString()));

    // Money columns are located from the invoice's own heading row rather than
    // hardcoded, so a shift in the layout moves the columns with it.
    const columns = findColumns(runsPerRow);
    if (!columns) {
      return {
        rows: [], warnings,
        errors: ['This BSP invoice carries no column positions, so Standard and '
               + 'Supplementary Commission cannot be told apart from the tax '
               + 'columns. Import the original PDF rather than a converted copy.'],
      };
    }

    // Currency and billing period come from the header block.
    let currency: SupportedCurrency = defaultCurrency;
    let billingPeriod = '';
    for (const line of lines.slice(0, 40)) {
      const cur = line.match(/\bGRAND TOTAL\s*\(([A-Z]{3})\)/);
      if (cur && (cur[1] === 'AED' || cur[1] === 'SAR')) currency = cur[1] as SupportedCurrency;
      const per = line.match(/Billing Period:\s*(\d+)\s*\(([^)]+)\)/i);
      if (per) billingPeriod = per[2].trim();
    }

    let section = '';
    // Channel within the IATA vendor, NOT the vendor itself.
    let channel = 'BSP';
    let seenTxn = 0;
    const unknownTypes = new Map<string, number>();
    const exchanges: ExchangeEdge[] = [];

    for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
      const line = lines[lineIdx];
      // Channel changes ONLY on the invoice's own category header, e.g.
      //   "CATEGORY WEBSALES-EDIS"
      // Matching a bare mention of the name is not safe: the page-1 summary
      // block contains the line "WEBSALES-EDIS TOTAL", which would flip the
      // channel before a single transaction is read and leave every BSP row
      // mislabelled — and therefore drawn against the wrong wallet.
      const cat = line.match(/^CATEGORY\s+([A-Z][A-Z0-9\-\s]*?)\s*$/i);
      if (cat) {
        const name = cat[1].trim().toUpperCase();
        channel = name;
        continue;
      }

      const sec = line.match(SECTION_RE);
      if (sec) { section = sec[1].toUpperCase(); continue; }

      const m = line.match(TXN_RE);
      if (!m) continue;

      const [, airline, trncRaw, docNo, dateRaw, rest] = m;
      const trnc = trncRaw.toUpperCase();
      seenTxn++;

      const cols = readColumns(runsPerRow[lineIdx] ?? [], columns);
      const nums = (rest.match(MONEY_RE) || []).map(money);
      if (nums.length === 0) {
        // A void with no money at all still belongs in the ledger as a record.
        result.push({
          ticketNo: cleanTk(docNo), pnr: '', passengerName: '',
          airlineCode: airline, route: '', date: bspDate(dateRaw),
          amount: 0, totalDoc: 0, commission: 0, reqNum: '',
          vendorReference: billingPeriod, status: 'VOID',
          currency, source: IATA_VENDOR, channel, rawType: trnc,
        });
        continue;
      }

      // Every value is read from its own column.
      //
      // Commission is NOT derived as fare - payable. That derivation is wrong
      // whenever the two are not related by commission alone, and the invoice
      // says so itself in its footnote:
      //
      //   Balance Payable = Transaction Amount CA FOP (or 0)
      //                     - Std Comm - Supp Comm +/- Tax on Comm
      //
      // "CA FOP (or 0)" means only a CASH sale contributes; on a credit-card
      // sale the airline collects directly, so Balance Payable is 0.00 while
      // the transaction amount is not. Deriving there manufactures a
      // commission equal to the entire fare — 341,050.00 of phantom
      // commission across this agent's 18 card rows.
      const fare = cents(cols.txn ?? 0);
      const payable = cents(cols.payable ?? 0);
      const commission = cents((cols.stdAmt ?? 0) + (cols.suppAmt ?? 0));

      const isRefund = trnc === 'RFND' || trnc === 'RFNC' || section === 'REFUNDS';
      const isVoid = trnc === 'CANX' || trnc === 'CANN';
      const isEmd = trnc.startsWith('EMD');

      if (!KNOWN_TRNC.has(trnc)) {
        // Unrecognised type: still imported, with its financial values intact
        // and its raw code preserved, then reported. Never dropped — a type
        // that disappears silently takes its money out of the totals with it.
        unknownTypes.set(trnc, (unknownTypes.get(trnc) ?? 0) + 1);
      }

      let status: string;
      if (isVoid) status = 'VOID';
      else if (isRefund) status = 'REFUND';
      else if (isEmd) status = 'EMDS';
      else if (trnc === 'ADMA' || trnc === 'ADNT' || trnc === 'SPDR') status = 'ADM';
      else if (trnc === 'ACMA' || trnc === 'ACNT' || trnc === 'SPCR') status = 'ACM';
      else status = 'ISSUE';

      // Signs come from the invoice itself — a refund line already carries
      // negative figures, so they are used as-is rather than being re-derived
      // with Math.abs, which would silently turn a refund into a sale.
      const finalFare = isVoid ? 0 : fare;
      // Paid with the company's card: BSP settles only the commission, the
      // card paid the fare. The cost is the fare less the commission.
      /* The form of payment is not always on the transaction's own line: on
         the 9-15 Nov 2026 invoice STAT "I" is there and CA or CC sits under
         it, on the first line of taxes ("CC -180.00 IO"). Read only on its
         own line, the card refunds 5513658343 (-1,520.00) and 5513658344
         (-370.00) came in at 0.00, beside the same refunds already held. */
      const runs = runsPerRow[lineIdx] ?? [];
      const next = lines[lineIdx + 1] ?? '';
      const under = lineIdx + 1 < lines.length && !TXN_RE.test(next) && !/^\s*\+RTDN/i.test(next)
        ? runsPerRow[lineIdx + 1] ?? [] : [];
      const atFop = (r: { x: number }) => Math.abs(r.x - columns.fop!) < 20;
      const card = columns.fop !== undefined
        ? runs.some(r => /^CC/i.test(r.text.trim()) && atFop(r)) || under.some(r => /^CC$/i.test(r.text.trim()) && atFop(r))
        : /^\s*(?:\S+\s+){0,3}CC\b/i.test(rest);
      const finalPayable = isVoid ? 0 : card ? cents(finalFare - commission) : payable;

      // Now that commission is read rather than derived, these guards test
      // something real: a commission is a cut of the fare, so it cannot exceed
      // it, and it cannot run against its sign. Either would mean a number was
      // picked up from the wrong column.
      //
      // They apply ONLY where a fare exists to compare against. A memo can
      // legitimately carry no fare and consist purely of a commission
      // adjustment — a real ADMA on this account reads
      //   0.00 ... -104.36 ... 104.36
      // zero transaction amount, commission recalled. Applying "commission
      // cannot exceed the fare" there rejects a correct row, which is how a
      // genuine 104.36 debit memo went missing.
      const hasFare = Math.abs(finalFare) > 0.005;
      if (!isVoid && hasFare && Math.abs(commission) > Math.abs(finalFare) + 0.011) {
        errors.push(
          `${trnc} ${docNo}: commission ${commission.toFixed(2)} exceeds the fare ${finalFare.toFixed(2)} — line misread, skipped.`
        );
        continue;
      }
      if (!isVoid && hasFare && commission !== 0 && Math.sign(commission) !== Math.sign(finalFare)) {
        errors.push(
          `${trnc} ${docNo}: commission ${commission.toFixed(2)} has the opposite sign to the fare ${finalFare.toFixed(2)} — line misread, skipped.`
        );
        continue;
      }

      /**
       * An even exchange is not a sale.
       *
       *   157 TKTT 5512369347 09APR26 FFFF I 0.00 0.00 0.00 0.00 0.00 0.00
       *   +RTDN: 5512369256 1234 0.00
       *   EX
       *
       * A ticket reissued against an existing one with no money changing
       * hands. The fare sits on the original document; this one exists so
       * the airline has a number for the new coupon, and the invoice
       * states no fare, no commission, no payable — and no passenger and
       * no PNR either, because it has nothing to say about them.
       *
       * Imported as tickets, 25 of these landed in the ledger carrying
       * nothing at all: no money, no name, no booking reference, a
       * permanent "Missing REQ" and a "Not Closed" nobody can ever close.
       * That is the same argument the codebase already makes for voids,
       * which it discards rather than stores.
       *
       * A memo is deliberately exempt. A real ADMA on this account reads
       * "0.00 ... -104.36 ... 104.36" — no transaction amount and a
       * commission recall — and it is a genuine debit of 104.36 that must
       * not be dropped with the empty exchanges.
       */
      /* A reissue names the ticket it replaces on the same +RTDN line a
         refund uses, marked EX. Recorded for every reissue — including the
         even exchange about to be dropped, whose link is the only thing
         connecting a later refund of it to the original that holds the
         money. */
      const replaced = !isRefund && !isVoid ? exchangeAfter(lines, lineIdx) : '';
      if (replaced && replaced !== docNo.replace(/\D/g, '').slice(-10))
        exchanges.push({
          ticketNo: cleanTk(docNo, airline), replacedTicket: replaced,
          airlineCode: airline, date: bspDate(dateRaw), fee: Math.abs(finalFare),
        });

      if (!isVoid && !hasFare && Math.abs(finalPayable) < 0.005
          && Math.abs(commission) < 0.005) {
        /* A reissue at no charge is kept, at 0. It is a ticket the
           passenger flies on, and their sheet lists it; without it the
           ticket list cannot show what the original became. It carries the
           document it replaces, so the import can file it under that
           ticket's request, PNR and passenger - which is what the 25 that
           once went in bare were missing. A zero document that replaces
           nothing is still nothing, and still dropped. */
        if (replaced) {
          freeReissues++;
          result.push({
            ticketNo: cleanTk(docNo, airline), pnr: '', passengerName: '',
            airlineCode: airlineCode(docNo, airline), route: '', date: bspDate(dateRaw),
            amount: 0, totalDoc: 0, commission: 0, reqNum: '',
            vendorReference: billingPeriod, status: 'ISSUE', currency,
            source: IATA_VENDOR, channel, rawType: trnc, reissueOf: replaced,
          });
          continue;
        }
        evenExchanges++;
        continue;
      }

      /* A refund names the ticket it refunds on the +RTDN line beneath it,
         after however many lines of tax breakdown the document carries —
         seven on one refund of 9,530. So the search runs to the next
         document line, not a fixed number of lines. Not read on an
         exchange: there the same line names the ticket being exchanged,
         which is a different relationship and is not what this records.

         A memo names its ticket the same way. "065 ADMA 6206503067 ...
         170.00" is an airline charging us 170.00 over ticket 6075549430,
         and "125 ACMA 0820147238 ... -30,699.00" is one giving 30,699.00
         back on 5512129182. Without the link, an ADM is a charge nobody
         can trace to a booking, a request or a client. */
      const isMemo = /^(ADMA|ADNT|ACMA|ACNT)$/.test(trnc);
      const relatedTicket = isRefund || isMemo ? rtdnAfter(lines, lineIdx) : '';

      result.push({
        ticketNo: cleanTk(docNo, airline),
        pnr: '',
        passengerName: '',
        airlineCode: airlineCode(docNo, airline),
        route: '',
        date: bspDate(dateRaw),
        amount: finalPayable,      // ledger figure: what is actually owed (a card sale: what it cost)
        totalDoc: Math.abs(finalFare),
        commission,
        reqNum: '',
        vendorReference: billingPeriod,
        status,
        currency,
        // Vendor stays IATA for every channel: WEBSALES-EDIS is a settlement
        // channel, not a vendor, and putting it in source would detach those
        // rows from IATA tracking and from wallet matching.
        source: IATA_VENDOR,
        channel,
        // Paid on the company's card or in cash: only cash is remitted to IATA.
        ...(columns.fop !== undefined || card ? { fop: card ? 'CC' : 'CA' } : {}),
        rawType: trnc,
        ...(relatedTicket ? { relatedTicket } : {}),
      });
    }

    if (freeReissues) {
      warnings.push(
        `${freeReissues} reissue(s) at no charge kept at 0.00, each filed under the request`
        + ' of the ticket it replaces. The money is on the original.');
    }
    if (evenExchanges) {
      warnings.push(
        `${evenExchanges} empty document(s) dropped: no fare, no commission, nothing payable,`
        + ' and no ticket they replace.');
    }

    if (seenTxn === 0) {
      errors.push('No BSP transaction lines found in this PDF.');
    }
    const web = result.filter(r => r.channel === 'WEBSALES-EDIS').length;
    if (web > 0) {
      warnings.push(
        `${web} WEBSALES-EDIS transaction(s) found — recorded under vendor IATA with channel WEBSALES-EDIS.`
      );
    }
    if (unknownTypes.size > 0) {
      const list = [...unknownTypes.entries()].map(([t, n]) => `${t} (${n})`).join(', ');
      warnings.push(`Unsupported IATA document type(s) imported and flagged, not skipped: ${list}. Their amounts are included in the totals.`);
    }
    const withComm = result.filter(r => Math.abs(r.commission ?? 0) > 0.005).length;
    if (withComm > 0) {
      warnings.push(`${withComm} transaction(s) carry commission on this invoice.`);
    }

    return { rows: result, errors, warnings, exchanges };
  },
};
