import { Ticket } from '../../types';
import { ticketMatchKey } from './ticketIdentity';
import { TeamSheetRow } from '../parsers/teamSheet';
import { portalSource } from '../config/teamPortals';
import { chainIndex, chainOf, type Edge } from './ticketChain';
import { unconfirmed } from './supplierProof';
import { explanationFor, type Explanation } from './sheetMemory';
import { PROFIT_FROM } from '../config/profit';
import { isHiddenProfit, withoutAvMark } from './aviationMark';
import { movementGap, pricedTwice, strangerOn, twiceInOurs } from './sameTicketChecks';

/**
 * Their sheet against our ledger, before a flight sheet is signed off.
 *
 * Two lists of the same tickets, kept by two teams from two directions: they
 * record what they booked, we record what we were billed.
 *
 * THE REQUEST IS THE POINT
 *
 * Both sides file every ticket under a request number, and the request is
 * what the work is built on - it is what gets costed, closed and billed to
 * the client. So the question this answers is not only "do we both have
 * this ticket" but "do we both have it under the SAME request".
 *
 * A ticket filed under KSAML2053 here and KSAML2064 there is the worst case
 * of the lot, and the one no other check can see. Nothing is missing, so
 * every count agrees; the ticket simply sits in the wrong file. Two requests
 * are then wrong at once - one carrying a cost that is not its own, the
 * other short of one that is - and both totals look perfectly reasonable.
 * That is why a misfiled ticket is reported above a missing one.
 *
 * BUT TWO REQUESTS ARE NOT ALWAYS TWO DIFFERENT THINGS
 *
 * A ticket paid in cash is raised under its own request, and that request
 * belongs with the one it was split from. The ledger has said so all along,
 * in the only place it could: fourteen req fields name two requests at once
 * - KSAML43-SA1157, KSAML1294-SA1168, KSAFM2175 - KSAML1533 - and between
 * them they carry 261 rows. Each of those is somebody recording that these
 * two requests are one piece of work.
 *
 * So the relations are read out of the ledger rather than configured. A req
 * field naming several requests links them; their sheet saying SA1157 where
 * we say KSAML43 is then reported as RELATED and not as a mistake. Treating
 * that as misfiled would raise a finding on every cash ticket in the system
 * and teach everyone to ignore the column.
 *
 * WHAT IS COMPARED, AND WHAT DELIBERATELY IS NOT
 *
 * The ticket number is the identity and it is compared. The request is
 * compared, and that is the point of the screen. The refund is compared,
 * because both sides state it and, on the sheets seen so far, the two agree
 * to the fils.
 *
 * The cost is NOT compared, and the reason is not the one written here for
 * a long time. Their "Net Cost" is a genuine net: their sheet keeps the
 * marked-up rate in a separate column ("Rate with MU") that is never read.
 * Measured across a full export, on 986 rows where both sides hold one
 * priced ticket in the same currency:
 *
 *     533   their net equals our net, to the fils
 *      86   their net equals our gross
 *      63   within a dirham of ours
 *     149   between 1 and 20 out, mostly a flat ten
 *     155   further out than that
 *
 * So 84% agree within twenty, and where the rest differ theirs is lower on
 * 184 and higher on 183 - symmetric, which a markup never is. It is not an
 * uplift; it is two systems recording a price at two moments, sometimes in
 * two currencies, with fees landing on one side and not the other.
 *
 * It is still not compared, because 155 findings nobody can act on would
 * bury the ones they can. Both figures are carried so they can be looked
 * at; neither is called an error. The 29 that differ by more than a
 * thousand are worth somebody's afternoon, and are not this screen's job.
 *
 * A REFUND HAS TWO RIGHT ANSWERS: BEFORE AND AFTER OUR COMMISSION
 *
 * This took two wrong attempts to see. The gaps were first reported in
 * full, which raised two dozen findings; then written off as "their
 * uplift" and filtered by a percentage, which was a guess dressed as a
 * rule. Both were wrong, and the real relationship is exact:
 *
 *     they refund 2,890.00 = our document 2,890.00 less 226.00 commission,
 *                            so our ledger carries 2,664.00
 *     they refund   410.00 = our document   410.00 less  94.00 commission,
 *                            so our ledger carries   316.00
 *
 * We keep both figures - `totalDoc` is what the airline refunded, `amount`
 * is what reached us once our commission came back off it - and their
 * sheet records sometimes one and sometimes the other. On a full export 95
 * of their figures equal our net exactly, 12 equal our gross exactly, and
 * the rest are the real disagreements.
 *
 * So a refund agrees when their figure matches EITHER of ours to the fils.
 * No percentage and nothing to tune: two exact comparisons, because both
 * are true answers to "how much was refunded".
 *
 * HOW THE COMPARISON IS SCOPED
 *
 * "What is missing from their sheet" only means something inside a boundary.
 * Compared against the whole ledger, a sheet of forty tickets is missing
 * five thousand. So the boundary comes from the sheet itself: match their
 * tickets to ours, take the REQUESTS those matched tickets belong to, and
 * anything of ours under those requests that their sheet never mentions is
 * the answer. A sheet carrying its own request numbers widens the boundary
 * to those as well.
 *
 * WHEN THEIR EXPORT DOES NOT CARRY THE REQUEST
 *
 * It usually does not, today. So the request can be DECLARED instead - the
 * person running the check types the request their sheet is for, before the
 * file goes in, and the comparison proceeds as though their export had said
 * it.
 *
 * That is a claim by a person rather than a column in a file, so it is
 * labelled as one everywhere it shows, and it behaves differently depending
 * on how much is claimed. One request declared means "this whole sheet is
 * that request", and every check runs. Several declared means "this sheet
 * covers these requests", which cannot say which row is which - so the
 * per-ticket filing check narrows to the honest question it can still
 * answer: is this ticket filed under one of them at all.
 *
 * A row that states its own request always keeps it. What somebody typed
 * fills gaps; it never overrides their file.
 *
 * ONE CELL, SEVERAL TICKETS
 *
 * Their export puts a whole booking in one cell when it was issued or
 * refunded as one - three numbers with /P1 /P2 /P3 after them, or separated
 * by commas. The parser splits those into a ticket each, which is what they
 * are, but the MONEY on that cell belongs to the booking rather than to any
 * one of them. So a refund figure shared by three tickets is never compared
 * against one ticket's refund; only its presence is checked, and the note
 * says the figure covers the group.
 *
 * THE SAME REFERENCE IN TWO DIFFERENT COLUMNS
 *
 * For a carrier that issues no IATA ticket, the booking reference is both
 * the booking AND the document - and the two systems did not pick the same
 * column for it. Our Riyadh Air rows keep RX12237ZB622D in the PNR and a
 * numeric document beside it; their sheet keeps RX12237ZB622D in the ticket
 * column. Matching ticket against ticket, those never meet, and 41 tickets
 * that are plainly in both lists were reported as missing from one.
 *
 * So a reference that finds nothing in our ticket column is looked for in
 * our PNR column as well, and the other way round. Only a REFERENCE: a
 * ten-digit serial is never matched against a PNR, because a serial in a
 * PNR column would be somebody's mistake rather than a filing convention,
 * and pairing them on that basis would invent a match.
 *
 * A TICKET THEIR SHEET STATES A REFUND FOR TWICE
 *
 * Their normal shape is two rows per refunded ticket - one Issued, one
 * Cancelled/Refunded - and only the second carries a figure. Sometimes
 * both carry one: 5512369322 appears twice, each row refunding 815, and
 * 5513059004 appears twice refunding 10,410 and 740. Added together those
 * make 1,630 and 11,150, and both were reported as disagreeing with our
 * books by exactly the amount their own sheet had repeated.
 *
 * A record that contradicts itself cannot be compared against anything, so
 * it is not: the contradiction is reported instead, with both figures, and
 * the refund check stands aside until their side settles on one number.
 *
 * A PERIOD BOUNDS WHAT IS REPORTED, NEVER WHAT IS MATCHED
 *
 * The sheet gets checked every few weeks, not once. Without a period every
 * check reports the same two hundred findings from February, and the
 * fifteen new ones are lost in them - which is how a report stops being
 * read.
 *
 * So a period can be given: "this sheet is 1 August to 15 September". Their
 * rows outside it are set aside and counted; ours outside it are never
 * reported as missing from a sheet that does not cover them.
 *
 * What the period must NOT do is narrow the search. A ticket their sheet
 * dates 3 September may sit in our books dated 28 August - their date is
 * when it was issued, ours is when the supplier billed it, and an invoice
 * crosses a month end without asking anybody. Matching against only the
 * window would report that ticket as missing from our books while it sits
 * in them, which is the worst kind of wrong: a finding that sends somebody
 * to record a ticket we already have.
 *
 * So the whole ledger is always searched, whatever the period. The period
 * decides which of THEIR rows are asked about and which of OURS may be
 * reported back; it never decides where we look.
 *
 * A row with no date is never excluded by a period, on either side. A
 * period cannot say anything about a date nobody wrote down, and dropping
 * those rows would hide real gaps behind a blank cell.
 *
 * NOTHING BEFORE THEIR SYSTEM EXISTED
 *
 * Their first ticket is dated 9 February 2026. Anything of ours issued
 * before that cannot be on their sheet, because there was no sheet - and
 * 165 of our rows were being reported as missing from one for that
 * reason alone.
 *
 * So the earliest date on their export is a floor, and our older rows sit
 * under it. They are counted and named on the screen rather than dropped:
 * a row nobody can see is a row nobody checks, and the count is also the
 * honest measure of how much of our ledger this comparison can speak to
 * at all.
 *
 * Read from their file, never configured. When they send a sheet covering
 * only last month, the floor moves to last month by itself.
 *
 * A BOOKING ON HOLD IS NOT A TICKET
 *
 * 67 of their rows are held options with no ticket number: nothing has
 * been issued, so there is nothing for our books to be missing. They are
 * counted and left out of the report entirely.
 *
 * What stays is the 69 rows that carry no ticket number and are NOT on
 * hold - 60 marked Issued, 8 Cancelled/Refunded, one Reissue. Those are
 * issued tickets whose number nobody wrote down, which is a real gap in
 * their record and the only reason the two lists were ever kept apart.
 *
 * ONE FARE, TWO DOCUMENTS, AND ONLY ONE OF THEM IN OUR BOOKS
 *
 * A conjunction is one passenger and one fare written across two ticket
 * numbers: "065-5513058946-47" is a single booking. The supplier bills
 * the fare on the first document and the second carries nothing of its
 * own, so our ledger holds 26,090 against ...946 and has no ...947 at
 * all. Their sheet names both.
 *
 * Comparing document numbers, ...947 is missing from our books - true of
 * the NUMBER and false of the MONEY. 44 of 139 findings were this, about
 * 134,788 of their figures, every bit of it already recorded under the
 * sibling. Worse, each of those rows then offered to record half the fare
 * a second time.
 *
 * So when a document their sheet groups with others is absent from our
 * books, the siblings are looked for too, and what we hold against them
 * is compared with what their cell was priced at. If our booking covers
 * their booking, the money is accounted for and this is a filing
 * difference rather than a gap - the same finding as a reference in the
 * wrong column, read from the other end.
 *
 * COVERS, not equals. Their figure and ours differ by a commission or a
 * fee: 37,053 against our 37,043, 3,580 against our 3,535.20. What is
 * being asked is "does our booking look like their booking", and a fare
 * short by more than a seventh does not - it is a booking we hold part
 * of, which is a real gap and stays reported.
 *
 * A REISSUE AT NO CHARGE IS NOT A GAP EITHER
 *
 * A reissue their sheet prices at nothing cost nothing: the fare was paid
 * on the original ticket and this is the same journey re-documented, often
 * an involuntary change the airline made. No supplier bills it, so its
 * absence from our books is correct, and reporting it is reporting the
 * system working. 34 of the first sheet's findings were this.
 *
 * Three conditions, all of them theirs, and all three needed:
 *
 *   - their sheet calls it a reissue, in the status or the ticket type;
 *   - no row of theirs on that document states a cost;
 *   - and none states a refund either.
 *
 * The last two are what keep it honest. A reissue WITH a charge is real
 * money and stays in the report, and a document that was also refunded has
 * a credit attached to it that somebody still has to account for. Only a
 * reissue with nothing of either on it drops out.
 *
 * A VOID IS NOT A GAP, BUT A VOID IS NOT ALWAYS A VOID
 *
 * A ticket issued and voided never reaches the supplier's invoice, so its
 * absence from our ledger is correct. Reporting it as missing would be
 * reporting the system working. It is counted separately and said plainly.
 *
 * What is NOT safe is treating any mention of a void as the end of the
 * story. Ten documents on their sheet carry a void row AND an issued row,
 * and four of those issued rows are for 13,200 to 26,540 AED - a ticket
 * voided and then issued again under the same number is live, and
 * dropping it because the word "void" appears somewhere would hide the
 * largest single thing this check could find.
 *
 * So the LAST thing that happened decides. Their dates settle it when
 * they differ. When a void and an issue share one date the sheet cannot
 * say which came last, and that is reported rather than guessed - six of
 * the ten are in that state.
 */

export type Verdict =
  | 'OK'
  | 'REQ_DIFFERS'
  | 'REQ_RELATED'
  | 'FILED_ELSEWHERE'
  | 'CONJUNCT_ALREADY_HELD'
  | 'CONJUNCT_OF_MISSING'
  | 'NOT_IN_LEDGER'
  | 'VOID_NOT_BILLED'
  | 'REISSUE_NO_CHARGE'
  | 'REISSUE_RESIDUAL'
  | 'VOID_AND_ISSUED'
  | 'VOID_BUT_BILLED'
  | 'REFUND_NOT_IN_LEDGER'
  | 'REFUND_AWAITING_BILLING'
  | 'REFUND_NOT_ON_SHEET'
  | 'REFUND_DIFFERS'
  | 'PRICE_DIFFERS'
  | 'NAME_DIFFERS'
  | 'OURS_LOOKS_WRONG'
  | 'TWICE_ON_THEIR_SHEET'
  | 'REFUND_OTHER_NUMBER'
  | 'NO_TICKET_NUMBER'
  | 'UNREADABLE'
  | 'NOT_ON_SHEET';

/**
 * Who a finding is for.
 *
 *   US    - our books are missing something, or the two sides disagree and
 *           somebody here has to decide: a ticket or refund not in our books,
 *           a price or a request that differs, ours that their sheet lacks.
 *   THEM  - both sides hold the ticket; only their sheet needs tidying: a
 *           ticket column reading "EMD" or a name where the PNR finds the
 *           ticket we hold, a refund we hold that they have not marked, a
 *           refund they wrote twice, a reference in the wrong column.
 *   INFO  - a state of the world, nothing to do: agrees, voided and never
 *           billed, reissued at no charge, the other coupon holds the fare.
 *
 * "Things need settling" counts US alone - a row both sides hold is not a
 * thing to settle.
 */
export function whoActs(f: Pick<Finding, 'verdict' | 'ours'>): 'US' | 'THEM' | 'INFO' {
  switch (f.verdict) {
    case 'OK': case 'VOID_NOT_BILLED': case 'REISSUE_NO_CHARGE': case 'REISSUE_RESIDUAL': case 'REQ_RELATED': case 'CONJUNCT_ALREADY_HELD':
    // Its ticket's own finding carries the work; this booklet adds none.
    case 'CONJUNCT_OF_MISSING':
    // Applied, and on its way: it arrives with the supplier's next billing.
    case 'REFUND_AWAITING_BILLING':
      return 'INFO';
    case 'FILED_ELSEWHERE': case 'REFUND_NOT_ON_SHEET': case 'TWICE_ON_THEIR_SHEET': case 'REFUND_OTHER_NUMBER':
      return 'THEM';
    case 'UNREADABLE': case 'NO_TICKET_NUMBER':
      return f.ours.length ? 'THEM' : 'US';
    default:
      return 'US';
  }
}

export const VERDICT_LABEL: Record<Verdict, string> = {
  OK:                   'Agrees',
  REQ_DIFFERS:          'Filed under a different request',
  REQ_RELATED:          'A related request',
  FILED_ELSEWHERE:      'In both, in different columns',
  CONJUNCT_ALREADY_HELD: 'The other coupon holds the fare',
  CONJUNCT_OF_MISSING:  'Second coupon of a ticket not in our books',
  NOT_IN_LEDGER:        'Not in our ledger',
  VOID_NOT_BILLED:      'Void — never billed',
  REISSUE_NO_CHARGE:    'Reissued at no charge',
  REISSUE_RESIDUAL:     'Part of a reissue - its residual paid back',
  VOID_AND_ISSUED:      'Voided and issued the same day',
  VOID_BUT_BILLED:      'Void on their sheet, billed in ours',
  REFUND_NOT_IN_LEDGER: 'Refund not in our ledger',
  REFUND_AWAITING_BILLING: 'Refund applied - waiting for the supplier\'s billing',
  REFUND_NOT_ON_SHEET:  'Refunded, their sheet does not say so',
  REFUND_DIFFERS:       'Refund differs',
  PRICE_DIFFERS:        'Price differs',
  NAME_DIFFERS:         'Another passenger on their sheet',
  OURS_LOOKS_WRONG:     'Our own books look wrong on it',
  TWICE_ON_THEIR_SHEET: 'Their sheet refunds it twice',
  REFUND_OTHER_NUMBER:  'Their refund row names another ticket of the booking',
  NO_TICKET_NUMBER:     'Issued with no ticket number',
  UNREADABLE:           'Their ticket column has no usable number',
  NOT_ON_SHEET:         'Not on their sheet',
};

/** Worst first. The order the screen lists them in, and the order they
 *  matter in: a ticket nobody billed outranks a figure that differs. */
export const VERDICT_RANK: Record<Verdict, number> = {
  // First, because it is the only finding that leaves both sides' counts
  // looking right while two requests are wrong.
  REQ_DIFFERS: 0,
  NOT_IN_LEDGER: 1,
  REFUND_NOT_IN_LEDGER: 2,
  REFUND_AWAITING_BILLING: 2.6,
  NOT_ON_SHEET: 3,
  REFUND_NOT_ON_SHEET: 4,
  REFUND_DIFFERS: 5,
  // Both hold the ticket, in the same currency, at different prices. What
  // a file is closed on, so worth seeing before anything cosmetic.
  PRICE_DIFFERS: 5.1,
  // Entered twice, or refunded above what it cost: a total nobody can trust.
  OURS_LOOKS_WRONG: 2.8,
  // The number agrees and the person does not: one of the two is another ticket's.
  NAME_DIFFERS: 5.15,
  // Their own record disagrees with itself, so nothing can be compared
  // against it until they settle on one figure.
  TWICE_ON_THEIR_SHEET: 5.2,
  REFUND_OTHER_NUMBER: 5.3,
  // A row that cannot be checked at all. Above the states of the world,
  // because somebody has to go and ask for the number.
  UNREADABLE: 5.5,
  NO_TICKET_NUMBER: 6,
  // Two requests that belong together - a cash ticket beside the request it
  // was split from. Worth seeing, never worth chasing.
  REQ_RELATED: 7,
  // The same reference, one side's ticket column against the other's PNR.
  // Nothing is missing; the filing differs.
  FILED_ELSEWHERE: 7.5,
  // Beside it: one fare across two documents and we hold the other one.
  // A filing difference, not money anybody is missing.
  CONJUNCT_ALREADY_HELD: 7.6,
  // The second booklet of a ticket that is itself missing: listed under it.
  CONJUNCT_OF_MISSING: 7.7,
  // Their sheet says both and cannot say which came last. Above a plain
  // void, because somebody has to look.
  VOID_AND_ISSUED: 3.5,
  // Money we may be paying for a ticket that does not exist.
  VOID_BUT_BILLED: 3.4,
  VOID_NOT_BILLED: 8,
  // Beside a void: a state of the world, not a disagreement. Nothing to
  // do about either, and both are worth counting.
  REISSUE_NO_CHARGE: 8.5,
  // Part of a reissue their sheet carries; nothing to chase.
  REISSUE_RESIDUAL: 8.6,
  OK: 9,
};

/**
 * The requests named in one req field.
 *
 * Most fields name one. Some name two, because the work was split - most
 * often a cash-paid ticket raised under its own number beside the request
 * it came from - and they are written every way people write them:
 * "KSAML43-SA1157", "KSAFM2175 - KSAML1533", "SA765|REQ10567",
 * "REQ10949|FIT|REQ11432", and "UAECO201UAECO250" with nothing between
 * them at all. So the parts are found by their shape rather than by any
 * separator: letters followed by digits, which is what a request number is.
 *
 * A field with no such shape in it - ADM, COMPANY EXPENSE, ADM-NOT AN ADM,
 * somebody's name - is one part, itself. Splitting those on the dash would
 * invent two requests out of one label.
 */
const REQ_PART = /[A-Z]+\d+/g;

export function reqParts(raw: string | undefined | null): string[] {
  const s = (raw || '').toUpperCase();
  const found = s.match(REQ_PART) || [];
  if (found.length > 1) return [...new Set(found)];
  const whole = reqKey(s);
  return whole ? [whole] : [];
}

/**
 * The rows of their sheet that belong to the requests being reviewed.
 *
 * Reviewing one request is a different job from checking the whole sheet,
 * and it should not depend on which file was dropped in. An export made for
 * that one request is taken whole - its rows with no request are that
 * request's too. The whole sheet is cut down to the rows that name it, so
 * one request declared over two thousand rows never reads as "this sheet
 * is all UAEVP420".
 */
/**
 * The rows to review a request against: its own, and any row elsewhere on
 * their sheet carrying a ticket our books file under it.
 *
 * Cutting their sheet to the request's rows alone loses the misfile in one
 * direction. A ticket we hold under KSAML1690 that they wrote under another
 * request was dropped with that other request's rows, and came back as "not
 * on their sheet" - when it is on their sheet, filed elsewhere.
 */
export function rowsForReview<T extends { reqNum: string; serial: string; pnr?: string }>(
  rows: T[], requests: string[], ledger: { ticketNo?: string; reqNum?: string; pnr?: string }[],
): T[] {
  const own = rowsForRequests(rows, requests);
  if (!requests.flatMap(reqParts).length || own.length === rows.length) return own;
  const ours = ticketsBehind(own, requests, ledger);
  const ownSet = new Set(own);
  return [...own, ...rows.filter(r => !ownSet.has(r) && r.serial && ours.has(r.serial))];
}

/** The ticket numbers to look for elsewhere on their sheet, given a request's
 *  own rows: ours under it, and those on a booking its rows name. */
export function ticketsBehind(
  own: { serial: string }[], requests: string[], ledger: { ticketNo?: string; reqNum?: string; pnr?: string }[],
): Set<string> {
  const want = new Set(requests.flatMap(reqParts));
  const ours = new Set(ledger.filter(t => reqParts(t.reqNum || '').some(k => want.has(k)))
    .map(t => ticketMatchKey(t.ticketNo || '')).filter(Boolean));
  /* A booking reference in the ticket column is matched through the
     tickets we hold on that PNR - and whether their sheet already carries
     those tickets by number, under whatever request. UAEVP656's
     RX12237ZB622D read "the same booking, filed differently" because the
     rows naming those tickets are UAEVP575's and were not looked at. */
  const refs = new Set(own.filter(r => r.serial && isReference(r.serial)).map(r => r.serial));
  if (refs.size) for (const t of ledger)
    if (pnrParts(t.pnr).some(p => refs.has(p))) { const k = ticketMatchKey(t.ticketNo || ''); if (k) ours.add(k); }
  return ours;
}

export function rowsForRequests<T extends { reqNum: string }>(rows: T[], requests: string[]): T[] {
  const want = new Set(requests.flatMap(reqParts));
  if (!want.size) return rows;
  const named = new Set(rows.flatMap(r => reqParts(r.reqNum)));
  if (named.size <= 1) return rows;
  return rows.filter(r => reqParts(r.reqNum).some(k => want.has(k)));
}

/**
 * Which requests belong with which, learned from the ledger.
 *
 * Every req field that names more than one request is a statement that
 * those requests are one piece of work, so the links are read from the
 * data rather than kept in a list somebody has to maintain. Relations are
 * transitive: A written with B and B written with C puts all three
 * together, because that is what the three rows are saying between them.
 */
export function buildRelations(ledger: { reqNum?: string }[]): Map<string, Set<string>> {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    if (!parent.has(x)) parent.set(x, x);
    while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x)!)!); x = parent.get(x)!; }
    return x;
  };
  const union = (a: string, b: string) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };

  for (const t of ledger) {
    const parts = reqParts(t.reqNum).map(reqKey).filter(Boolean);
    for (let i = 1; i < parts.length; i++) union(parts[0], parts[i]);
  }

  const groups = new Map<string, Set<string>>();
  for (const k of parent.keys()) {
    const root = find(k);
    if (!groups.has(root)) groups.set(root, new Set());
    groups.get(root)!.add(k);
  }
  // Keyed by every member, so a lookup is one get.
  const byMember = new Map<string, Set<string>>();
  for (const g of groups.values())
    for (const k of g) byMember.set(k, g);
  return byMember;
}

/** Whether two requests are the same request, or two that belong together. */
export function relatedReq(
  a: string, b: string, relations: Map<string, Set<string>>,
): 'SAME' | 'RELATED' | 'DIFFERENT' {
  const A = reqParts(a).map(reqKey), B = reqParts(b).map(reqKey);
  if (!A.length || !B.length) return 'DIFFERENT';
  // One field naming several requests already contains the other's answer.
  if (A.some(x => B.includes(x))) return 'SAME';
  for (const x of A) {
    const group = relations.get(x);
    if (group && B.some(y => group.has(y))) return 'RELATED';
  }
  return 'DIFFERENT';
}

/**
 * Two request numbers that mean the same request.
 *
 * One side types KSAML2053 and the other "ksaml 2053"; they are the same
 * file and reporting them as a mismatch would bury the real ones. Case and
 * the spaces, dashes and dots people put in are removed - but nothing else
 * is, so KSAML1145-UAEFM2193, which really is a request covering two, stays
 * distinct from either half.
 */
/**
 * MLMI and FM are the same department, written two ways.
 *
 * UAEMLMI2221 and UAEFM2221 are one request; so are UAEMLMI2071 and
 * UAEFM2071, and KSAMLMI1446 and KSAFM1446. The agency confirmed it: if
 * the number matches, it is the same file whichever of the two is
 * written. Eight of the ninety-four "filed differently" findings were
 * nothing but this spelling.
 *
 * Only that one pair is folded together, and only as whole letters inside
 * a code - the numbers still have to match, so KSAMLMI1446 and KSAFM1470
 * remain two different requests.
 */
export const reqKey = (s: string | undefined | null) =>
  (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/MLMI/g, 'FM');

export const sameReq = (a: string, b: string) => reqKey(a) === reqKey(b);

/** A booking reference rather than an IATA serial. Only these are looked
 *  for across the ticket and PNR columns - see the note above. */
const isReference = (s: string) => /^[A-Z0-9]{5,15}$/.test(s) && /[A-Z]/.test(s);

const pnrKey = (s: string | undefined | null) =>
  (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

export interface Finding {
  verdict: Verdict;
  serial: string;
  airlineCode: string;
  pnr: string;
  /** Their side, when they have one. */
  sheet?: TeamSheetRow;
  /** Our side: every ledger row on that ticket, issue and refund together. */
  ours: Ticket[];
  /**
   * OUR request for this ticket. Empty when we hold no row for it, which
   * is the honest answer: a ticket that is not in our books is not filed
   * under anything of ours.
   *
   * This used to fall back to theirs when ours was missing, which put
   * their request number in a column labelled "Our request" on all 206
   * rows of the not-in-our-books list - the one list where by definition
   * we have nothing to put there.
   */
  reqNum: string;
  /** Their request, when their sheet states one. Kept beside ours rather
   *  than collapsed into it: on a misfiled ticket the two differ, and which
   *  is which is the whole finding. */
  theirReq: string;
  /** One line saying what to do about it, in the reader's own terms. */
  note: string;
  /**
   * Where the ticket was bought, named as one of our vendors.
   *
   * Their "Portal" column read through `portalSource`, or, on a ticket only
   * we hold, our own source. A list of tickets missing from our books is
   * only actionable if it says where to go and find them, and that column
   * was being thrown away.
   */
  issuedFrom: string;
  /** Their own word for it, kept when it differs from ours. */
  portal: string;
  /**
   * Kept off anything that writes a ticket. Ibtekar and NSA bill on a
   * statement that settles against a credit wallet: keying one of their
   * tickets by hand moves the balance twice. Still reported, never offered.
   */
  heldBack: boolean;
  /** Why it was held back, in the reader's terms. '' when it was not. */
  heldBackWhy: string;
  /** Somebody explained this difference, at these figures: the reason. */
  explained?: string;
  /** Explained once, at other figures; it is back because they changed. */
  explainedBefore?: string;
}

/** One request, as each side holds it. The row a sheet is closed on. */
export interface RequestLine {
  reqNum: string;
  theirTickets: number;
  ourTickets: number;
  /** On their list for this request and not on ours. */
  onlyTheirs: number;
  onlyOurs: number;
  /** Tickets both sides hold, filed under different requests. */
  misfiled: number;
  /** Tickets both sides hold at different prices, in the same currency. */
  priceDiffers: number;
  /** Refunds one side holds and the other does not show. The refund count
   *  has to agree before a file is closed, and counting tickets alone read
   *  KSAML2025 as 16 against 16 while three refunds of ours - 4,480 AED -
   *  were nowhere on their sheet (15 Nov 2026). */
  refundGaps: number;
  /** Our rows under it recorded from their sheet or by hand that no supplier
   *  report has carried yet. A request is not settled on money nobody billed. */
  unconfirmed: number;
  /** Requests this one belongs with, as the ledger has recorded them - a
   *  cash-paid split, usually. Shown so a count that looks short is read
   *  beside the request the rest of it is under. */
  related: string[];
  agrees: boolean;
}

/** A row - theirs or ours - the comparison reached no result on. */
export interface Unaccounted {
  side: 'theirs' | 'ours';
  /** Ticket, PNR or row number. */
  ref: string;
  /** Their row number, when it is theirs. */
  rowNo?: number;
  what: string;
}

export interface DocTypeCount {
  ours: number;
  theirs: number;
  /** In our books, not on their sheet. */
  missingOnTheirs: string[];
  /** On their sheet, not in our books. */
  missingInOurs: string[];
  /** Second coupons of a conjunction on their sheet: part of a ticket
   *  already counted, its fare held under the sibling. Not in either count. */
  conjunctions?: string[];
  /** Of their count, the documents with no ticket number - known by PNR only. */
  byPnrOnly?: number;
  /** Not in our books and nothing to do: "<doc> - <why>" (a reissue at no
   *  charge, a refund on its way, a fare held under the cell's other ticket). */
  noted?: string[];
  /** The documents behind each count, so a count that differs with nothing
   *  missing either side can be read rather than guessed at. */
  docs?: { ours: string[]; theirs: string[] };
}

/** Tickets, refunds, EMDs or voids: the same number on both sides, nothing
 *  missing on either, and nothing set aside unless a person explained it. */
export const countsAgree = (d: DocTypeCount) =>
  !d.missingOnTheirs.length && !d.missingInOurs.length
  && (d.noted ?? []).every(n => n.includes(' - explained: '))
  // A difference a person explained is accepted; any other is not.
  && (d.ours === d.theirs || (d.noted ?? []).length > 0);

export interface TeamSheetReport {
  findings: Finding[];
  /**
   * Every row of their sheet and every row of ours in scope that no result
   * accounts for. Meant to be empty. A row in here is the check failing to
   * look at something - the refund on U92Z3D, swallowed by the finding about
   * its sale; the EMDs in a column nobody read - and is said at the top of
   * the screen instead of being found by hand weeks later.
   */
  unaccounted: Unaccounted[];
  /** Request by request, which is how a sheet gets closed. */
  byRequest: RequestLine[];
  /**
   * Whether their export carried a request column at all.
   *
   * False is not a detail to hide. Without it the tickets can still be
   * matched, but the question the screen exists to answer - is this ticket
   * in the same file on both sides - cannot be asked, and the screen says
   * so rather than showing a clean result that means less than it looks.
   */
  sheetHasReq: boolean;
  /**
   * Where the request on their side came from.
   *
   * 'sheet' - their export stated it. 'typed' - somebody declared it before
   * the file went in. 'none' - nobody said, and the filing check could not
   * run. Carried so the screen can never present a typed claim as though
   * the file had said it.
   */
  reqSource: 'sheet' | 'typed' | 'none';
  /** The requests declared by hand, as given. */
  declared: string[];
  /** The requests the comparison covered, derived from the matches. */
  requests: string[];
  counts: Record<Verdict, number>;
  /** Rows on their sheet, ours in scope, and how many of each side matched. */
  theirRows: number;
  theirTickets: number;
  ourRows: number;
  /**
   * What those rows are. 82 rows on EGPML1909 read as six tickets more than
   * their 76 - they were 75 tickets, 2 EMDs and 5 refund lines against
   * tickets already counted: 77 documents, the 77th on their sheet by PNR.
   */
  ourDocs: { documents: number; tickets: number; emds: number; refunds: number };
  /** Ours under these requests that no supplier report has vouched for yet. */
  unconfirmedOurs: Ticket[];
  /** Refunds of ours marked AV under these requests: the aviation team's
   *  profit, on no sheet of theirs, so left out of every count. */
  aviationMarked: Ticket[];
  /**
   * Each kind of document counted on both sides, and what each side lacks.
   * The question the team sheet answers: we hold 30 tickets, a refund and an
   * EMD - does their sheet carry 30 tickets, that refund and that EMD?
   * A ticket here is the document, whatever became of it; a refund is a
   * ticket with money back on it; an EMD is a bag or a seat bought on one.
   */
  docTypes: Record<'tickets' | 'refunds' | 'emds' | 'voids', DocTypeCount>;
  matched: number;
  /**
   * The earliest ticket on their sheet, and how many of ours predate it.
   *
   * Our older rows are out of this comparison's reach, not missing from
   * it. Carried so the screen can say so.
   */
  sheetFrom: string;
  /**
   * The period actually applied, and where each end came from.
   *
   * 'typed' means somebody said so before the file went in; 'sheet' means
   * it was taken from their own earliest ticket; 'none' means that end is
   * open. Kept apart so the screen can never present a floor the check
   * guessed as one the person chose.
   */
  period: { from: string; to: string };
  periodFromSource: 'typed' | 'sheet' | 'none';
  periodToSource: 'typed' | 'none';
  /** Their rows dated outside the period. Set aside, never reported. */
  theirOutsidePeriod: number;
  /**
   * Ours dated outside the period — older than the floor or later than the
   * ceiling. Out of this comparison's reach, not missing from it, and
   * counted so the screen can say so.
   */
  beforeTheirSystem: number;
  /** Their held options, with no ticket issued. Counted, never listed:
   *  there is nothing for our books to be missing. */
  onHold: number;
  /** True when nothing needs anybody's attention. */
  clean: boolean;
}

/**
 * Below this, a refund gap is two systems rounding, not a disagreement.
 *
 * The real gaps on a full export are 120, 1,450, 2,224 and 2,757; what it
 * keeps out are twelve fils, twenty-two fils and a nine-dirham difference
 * on a four-thousand-dirham refund. Nobody is going to chase those, and a
 * report that lists them is a report that gets skimmed.
 */
export const REFUND_FLOOR = 50;

/** A price gap smaller than this is not reported. Measured on a full
 *  export, 134 of 216 gaps were under it and every one was a fixed habit
 *  rather than a wrong price: the ten dirhams their sheet adds to RTS
 *  tickets, the ten riyals on Ibtekar's, NSA's 2.25. What is left above it
 *  is a different price. */
export const PRICE_FLOOR = 15;
/** One number written in two currencies: within this. A dirham figure turned
 *  into riyals is 2.1% away, so under half of that is not a conversion. */
const SAME_NUMBER = 0.01;
/** Units to the dollar: the dirham and the riyal are pegged. */
const PEG: Record<string, number> = { USD: 1, AED: 3.6725, SAR: 3.75 };
/** A figure in one pegged currency, in another; null where either is not pegged. */
export const convertPeg = (v: number, from: string, to: string): number | null =>
  PEG[from] && PEG[to] ? Math.round((v / PEG[from]) * PEG[to] * 100) / 100 : null;
/** A low-cost carrier's booking with no usable ticket number is matched on its PNR from this day. */
export const LCC_BY_PNR_FROM = '2026-11-01';
/* From 9 Nov 2026 their Net Cost is the cost they quote operations, not the
   supplier's, and their Refund Amount what operations got back. Either way
   it is a price, read by the price review (priceReview.ts) under the counts:
   commission, markup, and a reason for anything at or below our net (the
   user, 26 Nov 2026). Said here as well, it would hold a file open after
   the reason was written. Before that day their figure was the cost, and a
   gap is still a difference. */
const priceReviewed = (r: { issued?: string }) => (r.issued || '') >= PROFIT_FROM;

/**
 * Why two requests differ, when it can be told from the two names alone.
 *
 * Of 96 misfiled tickets on a full export: nine are UAEVP711 with us and
 * UAEVP771 with them, one digit apart; three are the same number under
 * another prefix (UAEC125 / UAECO125, KSAMI1643 / KSAML1643); twelve of ours
 * are under a label that is not a request at all - COMPANY EXPENSE, DXB,
 * the old REQ numbers. Each of those says where to look. Empty when the two
 * are simply different requests.
 */
/** A FIT client's own request - KSAFM, UAEFM (KSAMLMI reads as KSAFM): a
 *  ticket of a bigger file, invoiced on its own. */
export const isFitReq = (req: string | undefined | null) =>
  reqParts(req).some(p => /^[A-Z]{2,3}FM\d/.test(reqKey(p)));

export function reqDiffHint(ours: string, theirs: string): string {
  const a = (ours || '').toUpperCase().replace(/\s+/g, '');
  const b = (theirs || '').toUpperCase().replace(/\s+/g, '');
  const digits = (x: string) => x.replace(/\D/g, '');
  const letters = (x: string) => x.replace(/[^A-Z]/g, '');
  if (!/^(KSA|UAE|EGY)/.test(a))
    return `Ours is ${ours}, which is a label rather than a client's request - theirs names the request.`;
  if (digits(a) && digits(a) === digits(b) && letters(a) !== letters(b))
    return 'The same number under another prefix - most likely one request written two ways.';
  const da = digits(a), db = digits(b);
  if (letters(a) === letters(b) && da.length === db.length && da.length > 1
      && [...da].filter((ch, i) => ch !== db[i]).length === 1)
    return 'One digit apart - most likely a typo on one of the two sides.';
  return '';
}

/** A PNR cell can name several - "GDYW8U|YHCELI", "YUCDOO|YPESA3|YXGU6B". */
export const pnrParts = (pnr?: string | null): string[] =>
  String(pnr || '').toUpperCase().split(/[|/,;\s]+/).map(x => x.trim()).filter(Boolean);

/**
 * How much less than their cell our booking may be and still be it.
 *
 * Their figure and ours are not the same number: ours is net of a
 * commission, theirs sometimes carries a fee. 37,053 against our 37,043
 * is the same booking; 3,580 against our 3,535.20 is too. A seventh is
 * wide enough for every one of those and far too narrow to swallow a
 * booking we only hold half of, which is what this must never do.
 */
export const CONJUNCT_COVERS = 0.85;
/** What a conjunction's first number must hold of its share of the cell.
 *  ABKAR/HAUWA's two Turkish conjunctions sit in one cell at 8,020 and we
 *  hold 3,390 on each first number: 85% of their share, a price question.
 *  Two passengers issued one after the other hold half the cell on the
 *  first - a missing ticket, and under this. */
export const COUPON_SHARE = 0.7;

/**
 * Of a document's rows on their sheet, the one that says what it cost to
 * issue: priced above zero, earliest first. "176-5512970091-92" is on an
 * Issued row at 49,240 and a Reissue row at 0; taking the first row with
 * any figure took the 0, sent the ticket to To Review at nothing, and it
 * was turned away as having no value.
 */
/**
 * Whether their ticket cell names this row's number as an EMD. "EMD" marks
 * the number after it: UAECO467's "065-5512760095 // EMD 065-1930576246" is
 * a ticket and an EMD, and reading the word as about the whole cell made
 * both of them EMDs. A cell of one number marked EMD anywhere is that EMD.
 */
function emdNamed(r: TeamSheetRow): boolean {
  const raw = r.rawTicket || '';
  if (!/\bEMD\b/i.test(raw)) return false;
  if ((r.groupSize ?? 1) <= 1) return true;
  for (const m of raw.matchAll(/\bEMD\b[^0-9]*(?:\d{3}[-\s]?)?(\d{10})/gi))
    if (m[1] === r.serial) return true;
  return false;
}

function pricedRow(rows: TeamSheetRow[], skip: (r: TeamSheetRow) => boolean): TeamSheetRow | undefined {
  const live = rows.filter(r => !skip(r));
  return live.filter(r => r.cost != null && Math.abs(r.cost) >= 0.005)
    .sort((a, b) => String(a.issued || '').localeCompare(String(b.issued || '')))[0]
    ?? live.find(r => r.cost != null);
}

/**
 * The stretch of time a sheet is for, as yyyy-MM-dd.
 *
 * Either end may be left out. With no `from`, the floor is their sheet's
 * own first ticket, which is what the check did before periods existed.
 * With no `to`, the sheet runs to today.
 */
export interface Period {
  from?: string;
  to?: string;
}

/** Whether a date falls in the period. A blank date always does - see the
 *  note above: a period cannot speak about a date nobody wrote down. */
export function inPeriod(date: string, from: string, to: string): boolean {
  const d = (date || '').trim();
  if (!d) return true;
  if (from && d < from) return false;
  if (to && d > to) return false;
  return true;
}

const money = (n: number) =>
  Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Rows that are a refund: the ledger writes them negative and says so. */
const isRefund = (t: Ticket) =>
  (t.amount || 0) < 0 || /^(RFND|REFUND|ACM)$/i.test((t.status || '').trim());

/** A top-up is a payment against the wallet, never a ticket on anybody's
 *  sheet, so it takes no part in this. */
const isTicket = (t: Ticket) => (t.status || '').toUpperCase() !== 'FUND';

export function compareTeamSheet(
  sheet: TeamSheetRow[], ledger: Ticket[], declaredRaw: string[] = [],
  periodRaw: Period = {},
  /** Documents the supplier cancelled — the Voids register. A ticket their
   *  sheet still shows as live is then a void they never updated, not a
   *  ticket missing from our books. */
  opts: { voided?: Iterable<string>; chains?: Edge[]; explanations?: Explanation[];
    /** The Voids register with each void's booking, so a void is counted
     *  under the request its PNR belongs to - the register names none. */
    voidRecords?: { ticketNo: string; pnr?: string }[];
    /** Their whole sheet's first ticket, when the rows passed are one request's.
     *  KSAML1690's first row is 21 May; their sheet began in January. Taking
     *  the request's first row as the start put 18 of our tickets from 19-20
     *  May "before their sheet existed", and out of the comparison. */
    sheetStart?: string } = {},
): TeamSheetReport {
  /* A refund marked AV ("KSAML2747-AV") is money the airline gave back that
     operations never got: the aviation team's hidden profit, deliberately on
     no sheet of theirs (the user, 26 Nov 2026). It is not a refund their
     sheet is missing, so it takes no part in the comparison; the price
     review adds it to their profit. */
  const markedAv = ledger.filter(isHiddenProfit);
  if (markedAv.length) ledger = ledger.filter(t => !isHiddenProfit(t));
  const chains = chainIndex(opts.chains ?? []);
  const voidedSet = new Set([...(opts.voided ?? [])].map(v => ticketMatchKey(v || '')).filter(Boolean));
  /* What somebody typed before dropping the file. Cleaned the same way a
     request read from a file is, so "ksaml 2053" and "KSAML2053" are one
     thing here too. */
  const declared = [...new Set(declaredRaw.map(x => (x || '').trim()).filter(x => reqKey(x)))];
  const declaredKeys = new Set(declared.flatMap(reqParts));

  /* One request declared is a claim about every row: this sheet is that
     request. It is written onto the rows that do not state their own, so
     every check below runs exactly as it would on an export that said it.
     Several declared cannot say which row is which, so nothing is written
     and the narrower check further down does what it can. */
  if (declared.length === 1)
    sheet = sheet.map(r => (reqKey(r.reqNum) ? r : { ...r, reqNum: declared[0] }));

  /* ── the period this sheet is for ──────────────────────────────────────
     Resolved before anything is indexed, because their out-of-window rows
     must not reach the comparison at all - a row set aside should not turn
     up later as a match, a duplicate or a claim on one of ours.

     The floor falls back to their own earliest ticket, which is what this
     did before periods existed, so a check run without one behaves exactly
     as it always has. */
  const everyIssued = sheet.map(r => r.issued).filter(Boolean).sort();
  const typedFrom = (periodRaw.from || '').trim();
  const typedTo = (periodRaw.to || '').trim();
  const from = typedFrom || (opts.sheetStart || '') || (everyIssued[0] ?? '');
  const to = typedTo;

  const theirOutsidePeriod = sheet.filter(r => !inPeriod(r.issued, from, to)).length;
  // Only a typed floor removes their rows. Their own earliest ticket is by
  // definition their earliest, so it excludes nothing - but a period typed
  // by hand is a claim about what the sheet covers, and a row outside it is
  // a row the person did not mean to send.
  if (theirOutsidePeriod) sheet = sheet.filter(r => inPeriod(r.issued, from, to));

  /* On Hold with no ticket number was never issued - whatever else the row
     carries: a cost, a PNR, a booking reference written in the ticket
     column (ZP4D4C, RX12237ZB622D). Nothing of ours can be missing for a
     ticket that does not exist, so these rows are counted as holds and go
     no further. (The agency's rule.) */
  const isTicketNumber = (x: string) => /^\d{10}$/.test(x || '');
  const allTheirRows = sheet.length;
  const neverIssued = sheet.filter(r => r.status === 'ON_HOLD' && !isTicketNumber(r.serial));
  if (neverIssued.length) sheet = sheet.filter(r => !(r.status === 'ON_HOLD' && !isTicketNumber(r.serial)));


  /* ── index our side by serial ─────────────────────────────────────────── */
  const ourBySerial = new Map<string, Ticket[]>();
  for (const t of ledger) {
    if (!isTicket(t)) continue;
    const k = ticketMatchKey(t.ticketNo || '');
    if (!k) continue;
    if (!ourBySerial.has(k)) ourBySerial.set(k, []);
    ourBySerial.get(k)!.push(t);
  }

  /* The latest day each supplier's billing reaches in our books. */
  const lastBilled = new Map<string, string>();
  for (const t of ledger) {
    const s = (t.source || '').trim(), d = String(t.date || '').slice(0, 10);
    if (s && d && d > (lastBilled.get(s) ?? '')) lastBilled.set(s, d);
  }

  /* ── their side, one entry per ticket rather than per row ─────────────── */
  const theirBySerial = new Map<string, TeamSheetRow[]>();
  const noTicket: TeamSheetRow[] = [];
  for (const r of sheet) {
    if (!r.serial) { noTicket.push(r); continue; }
    if (!theirBySerial.has(r.serial)) theirBySerial.set(r.serial, []);
    theirBySerial.get(r.serial)!.push(r);
  }
  /** A conjunction's first number -> its other booklets, as their cells write them. */
  const couponsOf = new Map<string, string[]>();
  for (const r of sheet) if (r.couponOf && r.serial) {
    const list = couponsOf.get(r.couponOf) ?? [];
    if (!list.includes(r.serial)) couponsOf.set(r.couponOf, [...list, r.serial]);
  }

  // Their FILE, not what was typed onto it: the screen has to be able to
  // say which of the two it is looking at.
  /* Their reference may be sitting in our PNR column, and ours in theirs.
     Built once, used in both directions below. */
  const ourByPnr = new Map<string, Ticket[]>();
  for (const t of ledger) {
    if (!isTicket(t)) continue;
    const k = pnrKey(t.pnr);
    if (!k) continue;
    if (!ourByPnr.has(k)) ourByPnr.set(k, []);
    ourByPnr.get(k)!.push(t);
  }
  const theirPnrs = new Set(sheet.map(r => pnrKey(r.pnr)).filter(Boolean));

  /* The day their system starts. Everything of ours older than this is
     outside the comparison rather than missing from it - see the note. */
  const sheetFrom = (opts.sheetStart || '') || (sheet.map(r => r.issued).filter(Boolean).sort()[0] ?? '');

  const sheetHasReq = declared.length === 1
    ? sheet.some(r => reqKey(r.reqNum) && !sameReq(r.reqNum, declared[0]))
    : sheet.some(r => !!reqKey(r.reqNum));

  /* Which requests belong together, read out of the ledger - and out of
     their sheet too, since a combined request may be written on either
     side. See the note on relations above. */
  const relations = buildRelations([
    ...ledger.map(t => ({ reqNum: t.reqNum })),
    ...sheet.map(r => ({ reqNum: r.reqNum })),
  ]);

  /* ── the boundary: every request either side names ────────────────────── */
  const requests = new Set<string>();
  // Each part separately: a row filed "KSAML43-SA1157" puts BOTH requests
  // in scope, which is the point of writing them together.
  const addReq = (r: string) => { for (const part of reqParts(r)) requests.add(part); };
  for (const [serial, rows] of theirBySerial) {
    for (const t of ourBySerial.get(serial) ?? []) addReq(t.reqNum || '');
    // A sheet that names its own requests widens the boundary to them even
    // when not one of their tickets reached the ledger - which is exactly
    // the case worth catching on a request nobody has imported yet.
    for (const r of rows) addReq(r.reqNum);
  }
  for (const r of noTicket) addReq(r.reqNum);
  // Declared requests are in scope whether or not a ticket reached them:
  // an empty request that should have held tickets is worth seeing.
  for (const d of declared) addReq(d);

  const findings: Finding[] = [];
  /* A document whose fare is held under another number of its cell, and
     their sheet refunds it: the refund is still a question. 5512938117,
     Cancelled/Refunded on their sheet, was "held" and its refund never
     looked at. Unticked "Refund Recieved?" is on its way; ticked, it should
     be in our books. */
  const refundOfHeld = (rows: TeamSheetRow[], base: Omit<Finding, 'verdict' | 'note'>) => {
    const refunded = rows.find(x => x.status === 'REFUNDED');
    if (!refunded) return;
    const received = rows.some(x => x.refundReceived);
    findings.push({ ...base, sheet: refunded, verdict: received ? 'REFUND_NOT_IN_LEDGER' : 'REFUND_AWAITING_BILLING',
      note: `Their sheet refunds it${refunded.refund != null ? ` (${money(refunded.refund)} ${refunded.currency || ''})`.trimEnd() : ''};`
          + ' its fare is held under another number of the cell, and no refund is in our books.'
          + (received ? ' Their sheet marks the refund received - it should be here.'
                      : ' Not marked received - it reaches us with the billing from the supplier.') });
  };
  /** Filled by the one pass at the end, once every finding knows which of
   *  their rows it ended up carrying. Spread in so the compiler keeps the
   *  three construction sites honest about it. */
  const UNSOURCED = { issuedFrom: '', portal: '', heldBack: false, heldBackWhy: '' };
  const theirSerials = new Set(theirBySerial.keys());
  /** Rows of ours already accounted for by a finding on their side, so the
   *  sweep below does not report the same tickets a second time as missing
   *  from a sheet that plainly carries them. */
  const claimed = new Set<string>();
  /* A refund row that writes the booking reference where the ticket number
     goes. KSAML2729: "9C4U6F", Cancelled/Refunded, 736.00 - and 4862405604,
     on PNR 9C4U6F, is on their sheet as issued and in our books with a
     refund of 736.00. Read by number, that was a ticket missing from our
     books, its refund missing too, and our refund missing from their
     sheet: three findings about one refund both sides hold. Matched only
     on the PNR AND the amount, to one ticket of ours on their sheet. */
  const pnrRefund = new Map<string, string>();   // reference -> our ticket
  const refundedByPnr = new Set<string>();       // our tickets so refunded
  for (const [ref, rs] of theirBySerial) {
    if (!isReference(ref) || ourBySerial.has(ref) || !rs.every(r => r.status === 'REFUNDED')) continue;
    const amount = Math.abs(rs.find(r => r.refund != null)?.refund ?? rs.find(r => r.cost != null)?.cost ?? 0);
    if (!amount) continue;
    const hits = [...new Set(ledger.filter(t => isTicket(t) && isRefund(t)
        && pnrParts(t.pnr).includes(ref)
        && Math.abs(Math.abs(t.amount || 0) - amount) < 1)
      .map(t => ticketMatchKey(t.relatedTicket || '') || ticketMatchKey(t.ticketNo || ''))
      .filter(k => theirSerials.has(k)))];
    if (hits.length === 1) { pnrRefund.set(ref, hits[0]); refundedByPnr.add(hits[0]); }
  }
  let matched = 0;

  /* Refunds filed under a refund application's own number. BSP prints
     "065 RFND 0079546093 ... +RTDN: 2199622033": the refund has a document
     of its own and names the ticket it pays back. Their sheet writes the
     refund on that ticket's row. Read by the ticket they refund, they are
     that ticket's refund - not a document missing from their sheet. */
  const refundsFor = new Map<string, Ticket[]>();
  for (const t of ledger) {
    if (!isTicket(t) || (t.amount || 0) >= 0 || !t.relatedTicket) continue;
    const own = ticketMatchKey(t.ticketNo || '');
    const rel = ticketMatchKey(t.relatedTicket);
    if (!rel || rel === own || !theirSerials.has(rel)) continue;
    if (!refundsFor.has(rel)) refundsFor.set(rel, []);
    refundsFor.get(rel)!.push(t);
  }

  /* The other bookings a row names in its PNR column, as we hold them under
     the same request - not the documents already counted, and not ones
     their sheet carries on rows of their own. */
  const alsoOnPnrs = (r: TeamSheetRow, already: Ticket[]): Ticket[] => {
    const parts = pnrParts(r.pnr);
    if (parts.length < 2) return [];
    /* Two PNRs are usually one booking under two locators - the airline's
       and the system's, "IXGMPZ|Y29G7O" on a 65.99 seat. Two bookings are
       a row that also names two carriers or two portals: "Saudia,Flyadeal",
       "Ibtkar RUH,F3". Only then, and only what was bought that day. */
    const many = (v: string) => String(v || '').split(/[,;/|]+/).map(x => x.trim()).filter(Boolean).length > 1;
    if (!many(r.airline) && !many(r.portal)) return [];
    const day = r.issued;
    const have = new Set(already.map(t => t.id));
    const own = new Set(pnrParts(already[0]?.pnr));
    const others = new Set(parts.filter(x => !own.has(x)));
    return ledger.filter(t => isTicket(t) && (t.amount || 0) > 0 && !have.has(t.id)
      && pnrParts(t.pnr).some(x => others.has(x))
      && (!r.reqNum || reqParts(t.reqNum || '').some(k => reqParts(r.reqNum).includes(k)))
      && (!day || String(t.date || '').slice(0, 10) === day)
      && !theirSerials.has(ticketMatchKey(t.ticketNo || '')));
  };

  /* Our EMDs by day and PNR, once, for the price check's folded EMDs. */
  const emdIndex = new Map<string, Ticket[]>();
  for (const t of ledger) {
    if (!isTicket(t) || !/^EMD/i.test(t.status || '') || (t.amount || 0) <= 0) continue;
    if (theirSerials.has(ticketMatchKey(t.ticketNo || ''))) continue;
    const day = String(t.date || '').slice(0, 10);
    for (const part of pnrParts(t.pnr)) {
      const k = `${day}|${part}`;
      if (!emdIndex.has(k)) emdIndex.set(k, []);
      emdIndex.get(k)!.push(t);
    }
  }

  /* ── walk their side ──────────────────────────────────────────────────── */
  for (const [serial, rows] of theirBySerial) {
    const applications = refundsFor.get(serial) ?? [];
    for (const t of applications) claimed.add(ticketMatchKey(t.ticketNo || ''));
    let ours = [...(ourBySerial.get(serial) ?? []), ...applications];
    const first = rows[0];
    /* Flyadeal's reports carry no ticket number: we hold its tickets under
       the PNR (H692FC), and their sheet writes the number off the e-ticket
       (560-9152641826). For a flyadeal row the number finds nothing, so the
       booking does - our flyadeal tickets on its PNR. */
    /* flydubai the same way (25 Oct 2026): its bookings are held under the PNR too. */
    const flyadeal = rows.some(r => /flyadeal|fly\s*dubai/i.test(r.airline || '') || /^\s*(f3|fz)\b|fly\s*dubai/i.test(r.portal || ''));
    let byBooking: Set<string> | null = null;
    if (!ours.length && flyadeal) {
      const viaPnr = rows.flatMap(r => pnrParts(r.pnr)).flatMap(p => ourByPnr.get(pnrKey(p)) ?? [])
        .filter((t, i, all) => /flyadeal|fly\s*dubai/i.test(t.source || '') && all.indexOf(t) === i);
      if (viaPnr.length) {
        ours = viaPnr;
        for (const t of viaPnr) claimed.add(ticketMatchKey(t.ticketNo || ''));
        byBooking = new Set(rows.flatMap(r => pnrParts(r.pnr)).map(pnrKey));
      }
    }
    const theirReq = (rows.find(r => reqKey(r.reqNum))?.reqNum || '').trim();
    const ourReq = (ours.find(t => reqKey(t.reqNum || ''))?.reqNum || '').trim();
    /* Matched by the booking, the booking's refund row counts too: KSAML2706's
       H692FC is refunded on a row of its own, written under the PNR, and the
       sale row under 9152641826 read "refund not on their sheet". */
    const theySayRefunded = rows.some(r => r.status === 'REFUNDED')
      || (!!byBooking && sheet.some(r => r.status === 'REFUNDED' && pnrParts(r.pnr).some(p => byBooking!.has(pnrKey(p)))));

    /* Whether a void was the LAST thing that happened to this document.
       Their dates settle it; a tie cannot, and is reported instead. See
       the note above - four of the ties carry five figures. */
    const dates = rows.map(r => r.issued).filter(Boolean).sort();
    const latest = dates[dates.length - 1] ?? '';
    const atLatest = latest ? rows.filter(r => r.issued === latest) : rows;
    const anyVoid = rows.some(r => r.status === 'VOID');
    const theySayVoid = anyVoid && atLatest.every(r => r.status === 'VOID');
    // Only a genuine tie: a void and something else sharing the last date.
    // A void that is plainly NOT the last word leaves the ticket live, and
    // a live ticket we do not hold is a missing ticket, not a question.
    const voidAndIssued = anyVoid && !theySayVoid
      && atLatest.some(r => r.status === 'VOID');
    const base: Omit<Finding, 'verdict' | 'note'> = {
      serial, airlineCode: first.airlineCode, pnr: first.pnr, sheet: first, ours,
      reqNum: ourReq, theirReq, ...UNSOURCED,
    };

    if (ours.length === 0) {
      // A carrier reference we file under the PNR instead. Nothing is
      // missing; the two systems chose different columns for one value.
      /* Only rows of ours their sheet does not carry under a number of their
         own. ZWHPO5 is a 660.00 bag bought on British Airways' site; the two
         BSP tickets on ZWHPO5 are on their sheet as 5513427717 and 718, so
         they are not what this row is - and calling it "the same booking,
         filed differently" hid a purchase missing from our books. */
      const filedUnderPnr = isReference(serial)
        ? (ourByPnr.get(serial) ?? []).filter(t => !theirSerials.has(ticketMatchKey(t.ticketNo || '')))
        : [];
      const refundOf = pnrRefund.get(serial);
      if (refundOf) {
        findings.push({
          ...base, verdict: 'FILED_ELSEWHERE', ours: (ourBySerial.get(refundOf) ?? []).filter(isRefund),
          note: `Their refund row writes the booking reference ${serial} where the ticket number goes.`
              + ` It is ${refundOf}'s refund, which we hold at the same amount - nothing is missing;`
              + ` their row needs the ticket number.`,
        });
        continue;
      }
      if (filedUnderPnr.length) {
        for (const t of filedUnderPnr) claimed.add(ticketMatchKey(t.ticketNo || ''));
        findings.push({
          ...base, verdict: 'FILED_ELSEWHERE', ours: filedUnderPnr,
          reqNum: (filedUnderPnr.find(t => (t.reqNum || '').trim())?.reqNum || '').trim(),
          note: `Their ticket column holds ${serial}; ours holds it as the PNR, against`
              + ` ${filedUnderPnr.length} row(s). The same booking, filed differently.`,
        });
        continue;
      }
      /* A conjunction's second booklet - "176-5512970091-92" - read as
         such, not guessed at from money. With its ticket in our books it
         is held; with its ticket missing it is that ticket's finding, not
         a second one: UAEVP420's two Emirates bookings went to To Review
         as four tickets, and recording them would have put each fare in
         twice. A cell of several tickets that only LOOKS like this - two
         passengers issued one after the other - is told apart by what we
         hold against the first: a share of the cell, not the whole. */
      const head = rows.find(r => r.couponOf)?.couponOf;
      if (head && !voidedSet.has(serial) && !voidedSet.has(head)) {
        const cell = pricedRow(rows, x => x.status === 'REFUNDED' || x.status === 'VOID') ?? first;
        const heads = Math.max(1, sheet.filter(x => x.rowNo === cell.rowNo && x.serial && !x.couponOf).length);
        const share = Math.abs(cell.cost ?? 0) / heads;
        /* The first number held as a sale - at 0.00 too, when the cell is a
           reissue at no charge: UAEVP711's 5513427660 is in our books at 0,
           and its booklet ...661 went to To Review as a ticket. */
        const held = (ourBySerial.get(head) ?? []).filter(t => (t.amount || 0) >= 0 && !isRefund(t));
        const holds = held.reduce((n, t) => n + (t.amount || 0), 0);
        // A cell with no figure cannot say whose share it is; one at 0 (a
        // reissue at no charge) has nothing to cover.
        if (held.length && cell.cost != null && (!share || holds >= share * COUPON_SHARE)) {
          claimed.add(head);
          findings.push({
            ...base, sheet: cell, verdict: 'CONJUNCT_ALREADY_HELD', ours: held,
            reqNum: (held.find(t => (t.reqNum || '').trim())?.reqNum || '').trim(),
            note: `${serial} is the second coupon of ${head} (their cell ${cell.rawTicket}): one ticket,`
                + ` billed on ${head} - we hold ${money(holds)} on it. This booklet carries no fare of its own.`,
          });
          // Its refund is its first number's, and asked about there.
          continue;
        }
      }
      /* One fare across two documents, and we hold the other one. See
         the note above: their sheet names both coupons, the supplier
         bills the fare on one, and comparing numbers calls the other
         missing while the money sits in our books already. */
      /* The row that states what their cell was priced at. `first` is
         whichever came up the file and on a refunded document that is
         the refund, which states no cost - so the test silently did not
         run and a 2,960 coupon we already held was offered for entry.
         The fourth branch to need this; see the note on `first` above. */
      const priced = pricedRow(rows, x => x.status === 'REFUNDED' || x.status === 'VOID') ?? first;
      const sibs = priced.siblings.flatMap(x => ourBySerial.get(x) ?? [])
        .filter(t => (t.amount || 0) > 0);
      const theirCell = Math.abs(priced.cost ?? 0);
      const weHold = sibs.reduce((sum, t) => sum + (t.amount || 0), 0);
      if (sibs.length && theirCell && weHold >= theirCell * CONJUNCT_COVERS) {
        for (const t of sibs) claimed.add(ticketMatchKey(t.ticketNo || ''));
        findings.push({
          ...base, verdict: 'CONJUNCT_ALREADY_HELD', ours: sibs,
          reqNum: (sibs.find(t => (t.reqNum || '').trim())?.reqNum || '').trim(),
          note: `Their cell ${priced.rawTicket} is one booking across`
              + ` ${priced.groupSize} documents, priced at ${money(theirCell)}`
              + ` ${priced.currency}. We hold ${money(weHold)} of it against`
              + ` ${sibs.map(t => ticketMatchKey(t.ticketNo || '')).join(', ')}, so the fare`
              + ' is in our books and this coupon carries none of its own.',
        });
        // Asked only when nothing in the cell has been refunded in our books.
        if (!priced.siblings.some(x => (ourBySerial.get(x) ?? []).some(isRefund) || (refundsFor.get(x) ?? []).length))
          refundOfHeld(rows, base);
        continue;
      }

      // Issued and voided before the supplier ever billed it. Their sheet
      // shows both events; ours shows nothing, and that is correct.
      /* A reissue nobody charged for. See the note above: their word for
         what it is, and no money of any kind on any row of it. */
      const theySayReissue = rows.some(r =>
        /reissue/i.test(r.rawStatus || '') || /reissue/i.test(r.ticketType || ''));
      const nothingCharged = rows.every(r => !r.cost) && rows.every(r => !r.refund);

      if (theySayVoid) {
        findings.push({ ...base, verdict: 'VOID_NOT_BILLED',
          note: 'Voided on their side, so no supplier ever billed it. Nothing to record.' });
      } else if (voidedSet.has(serial)) {
        /* The supplier cancelled it — it is in our Voids — and their sheet
           still carries it as issued. Nothing is missing from our books;
           their record is one update behind. Settled for us, so it does not
           hold a request open. */
        const issued = rows.find(x => x.status !== 'REFUNDED' && x.cost != null) ?? first;
        findings.push({ ...base, sheet: issued, verdict: 'VOID_NOT_BILLED',
          note: 'Cancelled with the supplier — it is in our Voids. Their sheet still shows it'
              + ' as issued, so their record needs marking void. Nothing to add to our books.' });
      } else if (theySayReissue && nothingCharged) {
        findings.push({ ...base, verdict: 'REISSUE_NO_CHARGE',
          note: `Their sheet reissues this at no charge${
            first.rawStatus ? ` (${first.rawStatus})` : ''} — the fare was paid on the`
              + ' original ticket, so it moves no money. Not in our books yet; adding it'
              + ' records it at 0.00 so the booking\'s documents are complete.' });
      } else if (voidAndIssued) {
        // Show the row that carries the money. `first` is whichever of
        // their rows came up the file, and on five of the six that is the
        // void, which has no cost - so the finding would report nothing
        // at stake on a ticket worth 26,540.
        const priced = rows.find(x => x.status !== 'VOID' && x.cost != null) ?? first;
        base.sheet = priced;
        const both = rows.map(r => `${r.rawStatus}${r.issued ? ' ' + r.issued : ''}`
          + (r.cost != null ? ` for ${money(r.cost)}` : '')).join(', and ');
        findings.push({ ...base, verdict: 'VOID_AND_ISSUED',
          note: `Their sheet says ${both} — the same date on both, so it cannot say which`
              + ' came last. If it was voided there is nothing to record; if it was issued'
              + ' again, this is a ticket we do not have.' });
      } else {
        /* The row that says what it cost to ISSUE it.
           Their sheet holds several rows per document and `first` is
           whichever came up the file, which is often the refund. On
           176-5513261452-53 that reported 89.01 — a fee on the refund row
           — for a ticket their issue row prices at 8,980. Seven findings
           were carrying a figure that belonged to a different event on
           the same document. Same trap as the void and refund branches
           above, and the same answer: carry the row the finding is about. */
        const issued = pricedRow(rows, x => x.status === 'REFUNDED' || x.status === 'VOID') ?? first;
        /* Last of all, and only in place of "not in our ledger": the second
           booklet of a ticket that is missing too is that ticket's finding.
           A booklet a cell's other tickets already cover, or one reissued at
           no charge, has said so above. */
        const head = rows.find(r => r.couponOf)?.couponOf;
        if (head && theirBySerial.has(head) && !(ourBySerial.get(head) ?? []).length) {
          findings.push({
            ...base, sheet: issued, verdict: 'CONJUNCT_OF_MISSING',
            note: `${serial} is the second coupon of ${head} (their cell ${issued.rawTicket}). ${head} is not in`
                + ' our books either - that is the one ticket to find; this booklet has no fare of its own.',
          });
          continue;
        }
        /* Written as the next booklet of a ticket we hold, but that ticket
           holds only part of the cell's figure: another passenger issued
           right after, most likely. Missing - and for a person to enter,
           because the To Review queue reads the cell as a conjunction and
           the cell's figure is the booking's, not this ticket's. */
        const nextOfHeld = !!head && (ourBySerial.get(head) ?? []).some(t => !isRefund(t));
        const booklets = couponsOf.get(serial);
        findings.push({ ...base, sheet: issued, verdict: 'NOT_IN_LEDGER',
          note: (theirReq
            ? `On their sheet under ${theirReq} and nowhere in our books — either the`
              + ' supplier has not billed it yet, or an import missed it.'
            : 'On their sheet and nowhere in our books — either the supplier has not billed'
              + ' it yet, or an import missed it.')
            + (booklets?.length ? ` One ticket with its conjunction coupon ${booklets.join(', ')}.` : ''),
          ...(nextOfHeld ? { heldBack: true, heldBackWhy: `Their cell writes it as the second booklet of ${head}, but ${head}`
              + ' holds only part of the cell\'s figure - most likely another passenger. Enter it with its own fare.' } : {}) });
        /* And its refund, when their sheet refunds it too. U92Z3D was issued
           at 1,460.00 and refunded 700.00 the same day; reported as one
           missing ticket, adding it recorded the 1,460.00 and the refund
           was never seen again. The refund is a finding of its own. */
        const refundRow = rows.find(x => x.status === 'REFUNDED' && (x.refund ?? 0) > 0);
        if (refundRow)
          findings.push({ ...base, sheet: refundRow, verdict: 'REFUND_NOT_IN_LEDGER',
            note: `Their sheet refunds ${money(refundRow.refund ?? 0)} ${refundRow.currency}`.trimEnd()
                + ' on this ticket, which is not in our books either. Add the ticket and its refund together.' });
      }
      continue;
    }

    matched++;
    /* Filed under a different request is reported - and the refund is
       still compared. It used to end the comparison of that ticket, so
       4815135258, refunded 1,935.00 on their sheet and not in our books,
       said only that the two requests differ. */
    let misfiled = false;

    /* The finding this screen exists for: both sides hold the ticket, and
       they hold it in different files. Reported before anything else,
       because it is the only disagreement that leaves every count looking
       right - two requests are wrong and neither of them says so. */
    if (theirReq && ourReq) {
      const how = relatedReq(ourReq, theirReq, relations);
      if (how === 'RELATED') {
        // A cash-paid ticket under its own number beside the request it was
        // split from. The ledger says elsewhere that these two go together,
        // so this is worth seeing and not worth chasing.
        findings.push({ ...base, verdict: 'REQ_RELATED',
          note: `We file it under ${ourReq}, their sheet under ${theirReq} —`
              + ' two requests the ledger already records as one piece of work.' });
        continue;
      }
      /* A FIT client: a ticket of a file, moved to a KSAFM request of its own
         so it is invoiced on its own (the user, 15 Nov 2026). 5513427688
         under KSAFM2557 with us and KSAML2025 on their sheet is that, not
         a ticket in the wrong file. Ours carrying the FM request is the
         move made; theirs carrying it while ours does not is still to make. */
      if (how === 'DIFFERENT' && isFitReq(ourReq) && !isFitReq(theirReq)) {
        findings.push({ ...base, verdict: 'REQ_RELATED',
          note: `A FIT client: billed on its own under ${ourReq}, part of ${theirReq}'s file on their sheet.` });
        continue;
      }
      if (how === 'DIFFERENT') {
        const hint = isFitReq(theirReq) && !isFitReq(ourReq)
          ? `Their sheet bills it on its own as a FIT client under ${theirReq}; we still hold it in ${ourReq}'s file - move it if it is invoiced on its own.`
          : reqDiffHint(ourReq, theirReq);
        findings.push({ ...base, verdict: 'REQ_DIFFERS',
          note: `We file it under ${ourReq}; their sheet files it under ${theirReq}.`
              + (hint ? ` ${hint}` : ' One of the two requests is carrying a ticket that is not its own.') });
        misfiled = true;
      }
      // SAME: either the very same request, or one field naming both.
    } else if (!theirReq && ourReq && declaredKeys.size > 0) {
      /* Several requests were declared for the sheet as a whole. Which row
         belongs to which cannot be known, so the only honest question left
         is whether this ticket is filed under one of them at all - and a
         ticket that is not is in neither of the files this sheet covers. */
      const inDeclared = reqParts(ourReq).some(k => declaredKeys.has(k))
        || declared.some(d => relatedReq(ourReq, d, relations) !== 'DIFFERENT');
      if (!inDeclared) {
        findings.push({ ...base, verdict: 'REQ_DIFFERS',
          note: `We file it under ${ourReq}. This sheet was declared as`
              + ` ${declared.join(', ')}, and ${ourReq} is not among them.` });
        misfiled = true;
      }
    }

    // Their sheet names a request and our row has none. Not a mismatch -
    // a gap on our side, and one that can be filled from their sheet.
    if (theirReq && !ourReq) {
      findings.push({ ...base, verdict: 'REQ_DIFFERS',
        note: `Their sheet files it under ${theirReq}; our row carries no request at all.` });
      misfiled = true;
    }

    const ourRefunds = ours.filter(isRefund);

    /* Their last word on it is Void, and we hold it as a sale with nothing
       taking it back. 4862343304: voided on their sheet on 6 October, held
       here at 966.00 from Ibtekar - and the check said it agreed. Either the
       supplier billed a ticket that was voided, and it is money to claim
       back, or their sheet is wrong. Not both fine. */
    const ourSales = ours.filter(t => (t.amount || 0) > 0);
    if (theySayVoid && ourSales.length && !ourRefunds.length) {
      const voidRow = rows.find(x => x.status === 'VOID') ?? first;
      const sold = ourSales.reduce((n, t) => n + (t.amount || 0), 0);
      const src = (ourSales[0].source || '').trim() || 'the supplier';
      findings.push({ ...base, sheet: voidRow, verdict: 'VOID_BUT_BILLED',
        note: `Their sheet voids it${voidRow.issued ? ` (${voidRow.issued})` : ''}; our books hold it as a sale of`
            + ` ${money(sold)} ${ourSales[0].currency || ''} from ${src}, with no refund or void against it.`
            + ` If ${src} billed a voided ticket, it is money to claim back; if it was not voided, their sheet needs correcting.` });
      continue;
    }

    /* We hold its refund and not its sale. KSAML2729's 4862405611 is on
       their sheet issued at 816.50 and in our books only as a refund of
       586.50 - and the check said it agreed. The sale is a ticket missing
       from our books; the refund is still compared below. Not for a
       reissue whose fare sits on the ticket it replaced, nor a sale their
       sheet does not price. */
    const ourIssues = ours.filter(t => !isRefund(t));
    const saleRow = pricedRow(rows, x => x.status === 'VOID') ;
    const replaces = chainOf(serial, chains).documents.some(d => d !== serial && ourBySerial.has(d));
    const saleMissing = !ourIssues.length && ourRefunds.length > 0 && !theySayVoid && !replaces
      && !!saleRow && (saleRow.cost ?? 0) > 0 && saleRow.status !== 'REFUNDED';
    if (saleMissing) {
      findings.push({ ...base, sheet: saleRow, verdict: 'NOT_IN_LEDGER',
        note: `We hold only its refund (${ourRefunds.map(t => `${money(Math.abs(t.amount || 0))} on ${t.ticketNo}`).join(', ')});`
            + ` the sale - ${money(saleRow!.cost ?? 0)} ${saleRow!.currency || ''} on their sheet - is not in our books.`
            + ' Either the supplier has not billed it yet, or an import missed it.' });
    }

    if (theySayRefunded && ourRefunds.length === 0) {
      /* Show the row that carries the figure. Their normal shape is two
         rows per refunded ticket - one Issued, one Cancelled/Refunded -
         and only the second states an amount, so `first` is the issue and
         reading the refund off it would report "no figure stated" on a
         refund their sheet states perfectly clearly. Same trap as the
         void branch above, and the same answer: carry the row that is
         actually about the thing being reported. */
      const stated = rows.find(x => x.refund != null) ?? first;
      const refundRow = { ...base, sheet: stated };
      /* A refund is applied on their side the day it is asked for, and
         reaches our books only with the supplier's billing - BSP's next
         billing for a BSP ticket. Until a billing after it is in, it is on
         its way rather than missing. Said with the last billing we hold, so
         a refund older than that reads for what it is. */
      /* Their "Refund Recieved?" box says which it is. Ticked, the money has
         come back and our books should hold it: missing. Unticked, it was
         applied for and is still on its way. */
      const src = (ours[0]?.source || '').trim();
      const received = rows.some(x => x.refundReceived);
      if (src && !/^airline website$/i.test(src) && !received) {
        const last = lastBilled.get(src) ?? '';
        findings.push({ ...refundRow, verdict: 'REFUND_AWAITING_BILLING',
          note: (stated.refund != null
            ? `Their sheet refunds ${money(stated.refund)} ${stated.currency || ''}`.trim()
            : 'Their sheet says refunded')
            + `; not in our books yet. A ${src} refund reaches us with ${src}'s billing`
            + (last ? ` - the latest we hold runs to ${last}.` : '.')
            + ' If it was applied before that billing, it is missing rather than on its way.' });
        continue;
      }
      findings.push({ ...refundRow, verdict: 'REFUND_NOT_IN_LEDGER',
        note: (stated.refund != null
          ? `Their sheet refunds ${money(stated.refund)} ${stated.currency || ''}`.trim()
            + ' and our books hold none. The credit has not reached us.'
          : 'Their sheet says refunded and our books hold no refund against it.')
          + (received ? ' Their sheet marks the refund as received.' : '')
          + (src && lastBilled.get(src) ? ` The latest ${src} billing we hold runs to ${lastBilled.get(src)}.` : '') });
      continue;
    }

    if (!theySayRefunded && !refundedByPnr.has(serial) && ourRefunds.length > 0) {
      findings.push({ ...base, verdict: 'REFUND_NOT_ON_SHEET',
        note: `We hold a refund of ${money(ourRefunds.reduce((s, t) => s + Math.abs(t.amount || 0), 0))}`
            + ` ${ourRefunds[0].currency || ''}`.trimEnd()
            + ' that their sheet does not show.' });
      continue;
    }

    /* Their sheet stating a refund on more than one row for one ticket.
       Summing those is how 815 became 1,630 - see the note above. */
    const refundRows = rows.filter(r => r.refund != null);
    if (theySayRefunded && refundRows.length > 1) {
      const each = refundRows.map(r => `${money(r.refund!)} on row ${r.rowNo}`).join(' and ');
      findings.push({ ...base, verdict: 'TWICE_ON_THEIR_SHEET',
        note: `Their sheet states a refund for this ticket more than once — ${each}.`
            + (ourRefunds.length
              ? ` We hold ${money(ourRefunds.reduce((s, t) => s + Math.abs(t.amount || 0), 0))}`
                + ` ${ourRefunds[0].currency || ''}`.trimEnd() + '.'
              : ' We hold no refund at all.')
            + ' Nothing can be reconciled until their record settles on one figure.' });
      continue;
    }

    if (theySayRefunded && ourRefunds.length > 0) {
      const theirs = rows.reduce((s, r) => s + Math.abs(r.refund ?? 0), 0);
      // Both of ours: what reached us, and what the airline refunded before
      // our own commission came back off it. Their sheet records either.
      // A refund we converted from dollars is compared in the dollars their
      // sheet writes it in, not the dirhams we keep it in.
      const asBought = (t: Ticket, v: number) =>
        t.originalCurrency && t.fxRate ? Math.abs(v) / t.fxRate : Math.abs(v);
      const ourNet = ourRefunds.reduce((s, t) => s + asBought(t, t.amount || 0), 0);
      const ourGross = ourRefunds.reduce((s, t) => s + asBought(t, t.totalDoc || t.amount || 0), 0);
      // A figure written once for a cell naming three tickets is the
      // booking's, not this ticket's. Comparing it against one ticket's
      // refund would report a difference on all three every time.
      const shared = rows.some(r => (r.cellTickets ?? r.groupSize) > 1);
      // Agreement with either is agreement, so the nearer one is the gap.
      const gap = Math.abs(theirs - ourNet) <= Math.abs(theirs - ourGross)
        ? theirs - ourNet : theirs - ourGross;
      // Only when they actually stated a figure; a blank is not a zero.
      if (!shared && rows.some(r => r.refund != null) && Math.abs(gap) >= REFUND_FLOOR && !rows.every(priceReviewed)) {
        const cur = ourRefunds[0].currency || '';
        const both = Math.abs(ourGross - ourNet) >= 0.01
          ? `${money(ourNet)} after commission, ${money(ourGross)} before`
          : money(ourNet);
        findings.push({ ...base, verdict: 'REFUND_DIFFERS',
          note: `They refund ${money(theirs)}, we hold ${both} ${cur}`.trimEnd()
              + ` — ${money(gap)} apart at the nearest. Neither our commission nor`
              + ' rounding, so one of the two records is wrong.' });
        continue;
      }
    }

    if (misfiled) continue;

    /* The price. Compared only where it can mean something: one priced row
       of theirs for this document, a cell naming only it, and both sides in
       the same currency - a dollar ticket compared in the dollars it was
       bought in. Their net agreeing with either our payable or our fare is
       agreement. Across currencies, at the fixed rates - see below. */
    {
      const priced = rows.filter(r => r.status !== 'VOID' && (r.cost ?? 0) > 0);
      /* A row naming two PNRs - "8KIDTX, BD4C2H" at 1,233.27 - prices both
         bookings together: a Saudia ticket and a Flyadeal one. Its figure is
         read against everything we hold on all of them, not the one ticket
         in its ticket column. */
      const alongside = priced.length === 1 ? alsoOnPnrs(priced[0], ours) : [];
      // ...and those bookings are on their sheet, on this row.
      for (const t of alongside) claimed.add(ticketMatchKey(t.ticketNo || ''));
      const issuedOurs = [...ours.filter(t => (t.amount || 0) > 0), ...alongside];
      /* Not on a refunded ticket: on a "Cancelled/Refunded" row their Net
         Cost is as often what is left after the refund as the fare, and
         5512129159 at 420.00 against our 2,180.00 is the one, not a price.
         Not where we hold the document twice on different days - an issue
         and its reissue - against their one row. */
      const oneEvent = new Set(issuedOurs.map(t => String(t.date || '').slice(0, 10))).size === 1;
      const refunded = rows.some(r => r.status === 'REFUNDED') || ours.some(t => (t.amount || 0) < 0);
      /* One ticket to the cell - a conjunction's booklets are not tickets, so
         KSAML2552's 37,053 against our 37,043 is a price compared, not skipped. */
      if (priced.length === 1 && (priced[0].cellTickets ?? priced[0].groupSize) <= 1 && issuedOurs.length && oneEvent && !refunded) {
        const cur = (priced[0].currency || '').toUpperCase();
        const asBought = (t: Ticket, v: number) =>
          t.originalCurrency && t.fxRate ? Math.abs(v) / t.fxRate : Math.abs(v);
        const sameCur = issuedOurs.every(t =>
          String(t.originalCurrency || t.currency || '').toUpperCase() === cur);
        if (cur && sameCur) {
          const theirs = Math.abs(priced[0].cost ?? 0);
          const payable = issuedOurs.reduce((n, t) => n + asBought(t, t.amount || 0), 0);
          const fare = issuedOurs.reduce((n, t) => n + asBought(t, t.totalDoc || t.amount || 0), 0);
          // What a known addition on our side takes off: Ibtekar's ten riyals.
          const adjusted = payable - issuedOurs.reduce((n, t) => n + (Number(t.adjustment) || 0), 0);
          /* An EMD their row folds in: a reissue at 420.00 on theirs is our
             20.00 reissue and the 400.00 EMD bought with it, same PNR, same
             day. See the EMD note further down. */
          const folded = new Map<string, Ticket>();
          for (const day of new Set(issuedOurs.map(t => String(t.date || '').slice(0, 10))))
            for (const part of pnrParts(priced[0].pnr))
              for (const t of emdIndex.get(`${day}|${part}`) ?? []) folded.set(t.id, t);
          const emds = [...folded.values()].reduce((n, t) => n + asBought(t, t.amount || 0), 0);
          const gap = [payable, fare, adjusted, payable + emds]
            .map(v => theirs - v).sort((a, b) => Math.abs(a) - Math.abs(b))[0];
          if (Math.abs(gap) >= PRICE_FLOOR && !priceReviewed(priced[0])) {
            findings.push({ ...base, sheet: priced[0], verdict: 'PRICE_DIFFERS',
              note: `Their sheet prices it at ${money(theirs)} ${cur}; we hold ${money(payable)}`
                  + (Math.abs(fare - payable) >= 0.01 ? ` (fare ${money(fare)})` : '')
                  + ` ${cur} - ${money(Math.abs(gap))} ${gap > 0 ? 'more on theirs' : 'more in ours'}.` });
            continue;
          }
        } else if (cur) {
          /* Their price in one currency, ours in another: compared at the
             fixed rates, so a team price over the fare is looked at and one
             under what we paid - a loss - is never passed over (the user,
             15 Nov 2026). Until then nothing was said across currencies, and
             KSAML2771's 6,500 and 3,960 in riyals against our dirhams went
             unseen. Rates are pegged, but the airline's own conversion is
             not the peg, so a gap under 3% is the conversion, not a price -
             except the very same number in two currencies, which is one
             side writing the currency wrong. */
          const ourCur = String(issuedOurs[0].currency || '').toUpperCase();
          const theirs = Math.abs(priced[0].cost ?? 0);
          const inOurs = issuedOurs.every(t => !t.originalCurrency && String(t.currency || '').toUpperCase() === ourCur)
            ? convertPeg(theirs, cur, ourCur) : null;
          if (inOurs != null) {
            const payable = issuedOurs.reduce((n, t) => n + Math.abs(t.amount || 0), 0);
            const fare = issuedOurs.reduce((n, t) => n + Math.abs(t.totalDoc || t.amount || 0), 0);
            const sameNumber = [payable, fare].some(v => Math.abs(theirs - v) <= Math.max(0.5, v * SAME_NUMBER));
            const gap = [payable, fare].map(v => inOurs - v).sort((a, b) => Math.abs(a) - Math.abs(b))[0];
            if (sameNumber || (Math.abs(gap) >= Math.max(PRICE_FLOOR, payable * 0.03) && !priceReviewed(priced[0]))) {
              findings.push({ ...base, sheet: priced[0], verdict: 'PRICE_DIFFERS',
                note: `Their sheet prices it at ${money(theirs)} ${cur} (${money(inOurs)} ${ourCur} at the fixed rate); we hold ${money(payable)}`
                    + (Math.abs(fare - payable) >= 0.01 ? ` (fare ${money(fare)})` : '') + ` ${ourCur}`
                    + (sameNumber
                      ? ' - the same number in two currencies: one side has the currency wrong.'
                      : ` - ${money(Math.abs(gap))} ${gap > 0 ? 'more on theirs' : 'more in ours: their price is under what we paid'}.`) });
              continue;
            }
          }
        }
      }
    }

    // A missing sale is the finding; the refund beside it agreeing is not "OK".
    if (!saleMissing) findings.push({ ...base, verdict: 'OK', note: '' });
  }

  /* ── their rows with no ticket number ─────────────────────────────────── */
  /**
   * A damaged number can often still be identified by its PNR.
   *
   * Excel turns a ticket number into 6.55512E+11 and the digits are gone,
   * but the booking reference beside it survives. If exactly one ticket of
   * ours carries that PNR and nothing else on their sheet accounts for it,
   * the row is that ticket - and saying so is worth more than reporting the
   * same ticket twice, once as damaged on their side and once as missing
   * from their sheet.
   *
   * Only when it is unambiguous. A PNR covering three tickets cannot say
   * which one a damaged row is, and guessing there would be inventing the
   * very thing the last fix removed.
   */
  const claimedByPnr = new Set<string>();

  /* Bought on the airline's own website. Their sheet writes these with a
     PNR and no ticket number - a bag, a seat, a Frontier fare - and they are
     exactly the purchases no supplier report will ever show us, so "only
     they can fill the number in" left them unrecorded for good. Here each
     one is matched against what we hold on that PNR, row for row; the rows
     we hold nothing for are missing from our books and can be added, under
     the PNR. */
  const isOnline = (r: TeamSheetRow) => portalSource(r.portal || '').source === 'Airline Website';
  const lccByPnr = (r: TeamSheetRow) => {
    const m = portalSource(r.portal || '');
    return ['AirArabia', 'FlyDubai', 'Flynas'].includes(m.source) || m.choices.some(c => /flyadeal/i.test(c));
  };
  const onlineByPnr = new Map<string, TeamSheetRow[]>();
  for (const r of noTicket)
    if (r.pnr && isOnline(r) && (r.cost ?? 0) > 0 && r.status === 'ISSUED') {
      if (!onlineByPnr.has(r.pnr)) onlineByPnr.set(r.pnr, []);
      onlineByPnr.get(r.pnr)!.push(r);
    }
  const onlinePlace = new Map<TeamSheetRow, { held?: Ticket; label: string }>();
  for (const [pnr, rs] of onlineByPnr) {
    const held = new Map<string, Ticket>();
    for (const t of ledger) {
      if (!isTicket(t) || (t.amount || 0) <= 0) continue;
      // "GDYW8U|YHCELI" on theirs is "YHCELI|GDYW8U" on ours.
      const want = new Set(pnrParts(pnr));
      if (!pnrParts(t.pnr).some(x => want.has(x))) continue;
      const k = ticketMatchKey(t.ticketNo || '');
      if (k && !theirSerials.has(k) && !held.has(k)) held.set(k, t);
    }
    const oursOnPnr = [...held.values()];
    rs.forEach((r, i) => onlinePlace.set(r, { held: oursOnPnr[i], label: rs.length > 1 ? `${pnr}-${i + 1}` : pnr }));
  }

  let onHold = neverIssued.length;
  for (const r of noTicket) {
    // A held option is not a ticket. Nothing was issued, so nothing of
    // ours can be missing, and listing it is listing the system working -
    // whatever they typed in its ticket column while it waits: "Issued",
    // "Waiting Time Limit to get reflected by airlines", "--3pax +1inf".
    if (r.status === 'ON_HOLD') { onHold++; continue; }

    const place = onlinePlace.get(r);
    if (place?.held) {
      const k = ticketMatchKey(place.held.ticketNo || '');
      claimedByPnr.add(k);
      findings.push({
        ...UNSOURCED, verdict: r.unreadable ? 'UNREADABLE' : 'NO_TICKET_NUMBER',
        serial: k, airlineCode: place.held.airlineCode || '', pnr: r.pnr, sheet: r,
        ours: [place.held], reqNum: (place.held.reqNum || '').trim(), theirReq: r.reqNum,
        note: `Bought on the airline's website; their sheet gives PNR ${r.pnr} and no ticket`
            + ` number, and we hold it as ${place.held.ticketNo}. Nothing is missing.`,
      });
      continue;
    }
    if (place) {
      findings.push({
        ...UNSOURCED, verdict: 'NOT_IN_LEDGER',
        serial: place.label, airlineCode: '', pnr: r.pnr, sheet: r, ours: [],
        reqNum: '', theirReq: r.reqNum,
        note: `Bought on the airline's website for ${money(r.cost ?? 0)} ${r.currency}`
            + ` - their sheet gives PNR ${r.pnr} and no ticket number - and not in our books.`
            + ` Adding it records it under ${place.label}`
            + (r.currency === 'USD' ? ', in dirhams at 3.67.' : '.'),
      });
      continue;
    }

    /* A low-cost carrier's booking: Air Arabia, flydubai, flynas and
       flyadeal issue no IATA ticket, and our books hold the booking under
       its PNR. A cell their reader cannot use - "060629220322" for 66SL3L,
       Air Arabia, 2,460.28 AED (14 Nov 2026) - left the row "unreadable",
       for the team to fix, and the bell never said the money was in nobody's
       books. With nothing of ours on the PNR, it is missing from our books. */
    /* From 1 Nov 2026 only: eighteen May-June rows (KSAML1965's flyadeal
       bookings, "F3" in the ticket column) read the same way and were put to
       accounting by hand, not to the bell. */
    if (r.pnr && lccByPnr(r) && (r.cost ?? 0) > 0 && r.status === 'ISSUED' && (r.issued || '') >= LCC_BY_PNR_FROM) {
      const want = new Set(pnrParts(r.pnr));
      const oursOnPnr = ledger.some(t => isTicket(t)
        && (pnrParts(t.pnr).some(x => want.has(x)) || want.has((t.ticketNo || '').replace(/\s+/g, '').toUpperCase())));
      if (!oursOnPnr) {
        findings.push({
          ...UNSOURCED, verdict: 'NOT_IN_LEDGER',
          serial: r.pnr, airlineCode: '', pnr: r.pnr, sheet: r, ours: [],
          reqNum: '', theirReq: r.reqNum,
          note: `${portalSource(r.portal || '').source || r.portal} booking ${r.pnr} for ${money(r.cost ?? 0)} ${r.currency}`
              + ` - their ticket column ${r.unreadable ? 'has no usable number' : 'is blank'}, and we hold nothing on that PNR.`
              + ` Not in our books until the carrier's report brings it.`,
        });
        continue;
      }
    }

    let identified: Ticket[] = [];
    /* A row with no number at all is identified the same way as one whose
       number was damaged: "---", Cancelled/Refunded, PNR ZDY2WX, and the
       one ticket of ours on ZDY2WX their sheet has no other row for. */
    if (r.pnr) {
      const candidates = ledger.filter(t =>
        isTicket(t)
        && (t.pnr || '').replace(/\s+/g, '').toUpperCase() === r.pnr
        && !theirSerials.has(ticketMatchKey(t.ticketNo || ''))
        && reqParts(t.reqNum || '').some(k => requests.has(k)));
      const serials = [...new Set(candidates.map(t => ticketMatchKey(t.ticketNo || '')))];
      if (serials.length === 1) {
        identified = candidates;
        claimedByPnr.add(serials[0]);
      }
    }

    findings.push({
      ...UNSOURCED,
      verdict: r.unreadable ? 'UNREADABLE' : 'NO_TICKET_NUMBER',
      serial: identified.length ? ticketMatchKey(identified[0].ticketNo || '') : '',
      airlineCode: identified[0]?.airlineCode || '', pnr: r.pnr, sheet: r,
      ours: identified,
      reqNum: identified[0]?.reqNum?.trim() || '', theirReq: r.reqNum,
      note: r.unreadable
        // Two different things land here: a 13-digit number Excel rounded
        // away ("6.55512E+11"), and a ticket column holding something that
        // was never a number - "EMD", the passenger's name. Saying the first
        // about the second sent people looking for an export problem.
        ? (r.excelDamaged
            ? `Their cell reads "${r.rawTicket}" — a ticket number Excel stored as a number and rounded away.`
            : `Their ticket column reads "${r.rawTicket}" — not a ticket number.`)
          + (identified.length
            ? ` PNR ${r.pnr} identifies it as this ticket, which is in our books, so nothing`
              + ' is missing on our side — the team only needs to write the number in.'
            : r.excelDamaged ? ' Ask for the export with the ticket column as text.'
              : ' Nothing to match it on until the team writes the number in.')
        : identified.length
          ? `Their sheet marks this ${r.rawStatus || 'issued'} and leaves the ticket number`
            + ` blank. PNR ${r.pnr} identifies it as this ticket, which is in our books, so`
            + ' nothing is missing — but their record needs the number filled in.'
          : `Their sheet marks this ${r.rawStatus || 'issued'} and leaves the ticket number`
            + ' blank, so there is nothing to match it on. Only they can fill it in.',
    });
  }

  /* ── an EMD their sheet folds into the ticket it paid for ─────────────
     A reissue with a penalty is billed as two documents: the reissue for
     its change fee and an EMD for the penalty. Their sheet writes it as one
     row, the reissue, at the total:

        theirs   5513059108  ZOIU62  25 Aug  Reissue   420.00
        ours     5513059108  ZOIU62  25 Aug  ISSUE      20.00
                 1949933369  ZOIU62  25 Aug  EMDS      400.00

     So the EMD is on their sheet, inside that row, and reporting it as
     missing from it sends somebody looking for a record that exists. It is
     counted as theirs only when the arithmetic says so: same PNR, same day,
     and their figure is our ticket plus the EMDs to the dirham. */
  const isEmd = (t: Ticket) => /^EMD/i.test(t.status || '');
  const theirByPnrDay = new Map<string, TeamSheetRow[]>();
  for (const r of sheet) {
    const p = pnrKey(r.pnr);
    if (!p || !r.serial || !r.issued || r.cost == null) continue;
    // "Cancelled/Refunded" is kept: it is one row for two events, and its
    // cost is still what the issue cost — 1,530 on 5513373310, which is our
    // 1,130 reissue and a 400 EMD, refunded a week later.
    if (r.status === 'VOID') continue;
    const k = `${p}|${r.issued}`;
    if (!theirByPnrDay.has(k)) theirByPnrDay.set(k, []);
    theirByPnrDay.get(k)!.push(r);
  }
  const emdsByPnrDay = new Map<string, Ticket[]>();
  for (const t of ledger) {
    if (!isTicket(t) || !isEmd(t) || (t.amount || 0) <= 0) continue;
    const k = ticketMatchKey(t.ticketNo || '');
    if (!k || theirSerials.has(k)) continue;
    const pk = `${pnrKey(t.pnr)}|${String(t.date || '').slice(0, 10)}`;
    if (!pnrKey(t.pnr)) continue;
    if (!emdsByPnrDay.has(pk)) emdsByPnrDay.set(pk, []);
    emdsByPnrDay.get(pk)!.push(t);
  }
  for (const [pk, emds] of emdsByPnrDay) {
    const day = pk.split('|')[1];
    const emdTotal = emds.reduce((n, t) => n + (t.amount || 0), 0);
    const covers = (theirByPnrDay.get(pk) ?? []).some(r => {
      const ticket = (ourBySerial.get(r.serial) ?? [])
        .filter(t => !isEmd(t) && (t.amount || 0) > 0 && String(t.date || '').slice(0, 10) === day)
        .reduce((n, t) => n + (t.amount || 0), 0);
      return ticket > 0 && Math.abs(Math.abs(r.cost ?? 0) - (ticket + emdTotal)) < 1;
    });
    if (covers) for (const t of emds) claimed.add(ticketMatchKey(t.ticketNo || ''));
  }

  /* Their "EMD Number" column: an EMD named there is on their sheet, on
     the row that paid for it. */
  for (const r of sheet) for (const e of r.emds ?? []) claimed.add(e);

  /* ── our side: anything under those requests they never mention ───────── */
  /* One request reviewed: ours is what is filed under it. The boundary above
     widens to every request a matched ticket is filed under, which is right
     for finding the ticket - but taken as "ours", it brought in the whole of
     that other request without its rows. KSAFM2175's 5512759981 is on their
     sheet under KSAML1533, and every KSAML1533 ticket of ours then read "not
     on their sheet": 12 against 2, and 106 such across the open requests,
     each on their sheet under its own request. */
  const ourReqs = declaredKeys.size ? declaredKeys : requests;
  const ourExtra = new Map<string, Ticket[]>();
  const tooOld = new Set<string>();
  for (const t of ledger) {
    if (!isTicket(t)) continue;
    if (!reqParts(t.reqNum || '').some(x => ourReqs.has(x))) continue;
    const k = ticketMatchKey(t.ticketNo || '');
    // claimedByPnr: their sheet does carry it, on a row whose number their
    // export damaged. Reporting it as missing as well would be counting the
    // same fault twice.
    if (!k || theirSerials.has(k) || claimedByPnr.has(k) || claimed.has(k)) continue;
    // And our reference sitting in THEIR PNR column, which is the same
    // filing difference read from the other end.
    if (isReference(k) && theirPnrs.has(k)) continue;
    // Outside the stretch this sheet is for. Counted below, never reported
    // as missing from a sheet that does not cover it. Note this is the ONLY
    // place a date narrows anything: every lookup above searched the whole
    // ledger, so a ticket of theirs matched one of ours whatever its date.
    if (!inPeriod((t.date as string) || '', from, to)) { tooOld.add(k); continue; }
    if (!ourExtra.has(k)) ourExtra.set(k, []);
    ourExtra.get(k)!.push(t);
  }
  /* Why it is not there, where our own books can say. A reissue whose
     original their sheet carries, an EMD on a booking they carry, another
     passenger on a PNR they carry - each is a different conversation with
     the team from "this booking is not on your sheet at all". */
  const theirPnrParts = new Set(sheet.flatMap(r => pnrParts(r.pnr)));
  const whyMissing = (serial: string, ours: Ticket[]): string => {
    const req = (ours[0].reqNum || '').trim();
    const other = chainOf(serial, chains).documents.find(d => d !== serial && theirSerials.has(d));
    const money1 = ours.filter(t => (t.amount || 0) > 0).reduce((n, t) => n + (t.amount || 0), 0);
    if (other)
      return `In our books under ${req}: a document in the same exchange chain as ${other}, which`
        + ` their sheet carries - but not this one${money1 ? `, or the ${money(money1)} it cost` : ''}.`;
    const onTheirs = pnrParts(ours[0].pnr).some(x => theirPnrParts.has(x));
    if (onTheirs && /^EMD/i.test(ours[0].status || ''))
      return `In our books under ${req}: an EMD on ${ours[0].pnr}, a booking their sheet carries,`
        + ' but its number is not in their EMD Number column.';
    if (onTheirs)
      return `In our books under ${req}: PNR ${ours[0].pnr} is on their sheet, but not this ticket`
        + ' - another passenger or another trip on the same booking.';
    return `In our books under ${req} and not on their sheet at all.`;
  };
  /* The residual of a reissue, paid back. When a reissue costs less than the
     ticket it replaces, the airline holds the difference on a document of its
     own and refunds it: KSAML2257's 2540225901 was reissued as 2540225912 on
     9 Aug, BSP issued EMD 4126662045 at nothing in exchange for 2540225901
     and refunded it the same day at 30.00. Their sheet carries the reissue
     and, rightly, no refund of its own - counted as one, the request read
     16 refunds against their 15. A document we hold only as a refund - its sale nowhere in our books - in the
     exchange chain of a ticket their sheet carries. */
  const residuals = new Set<string>();
  const residualOf = (serial: string, ours: Ticket[]) =>
    (ourBySerial.get(serial) ?? ours).every(isRefund)
      ? chainOf(serial, chains).documents.find(d => d !== serial && theirSerials.has(d)) : undefined;
  for (const [serial, ours] of ourExtra) {
    const of = residualOf(serial, ours);
    if (of) residuals.add(serial);
    findings.push({
      ...UNSOURCED,
      verdict: of ? 'REISSUE_RESIDUAL' : 'NOT_ON_SHEET', serial, airlineCode: ours[0].airlineCode || '',
      pnr: ours[0].pnr || '', ours, reqNum: (ours[0].reqNum || '').trim(), theirReq: '',
      note: of
        ? `The residual of the reissue of ${of}, which their sheet carries: issued in exchange for it and paid back`
          + ` (${money(ours.reduce((n, t) => n + (t.amount || 0), 0))}). Part of that reissue, not a refund of its own.`
        : whyMissing(serial, ours),
    });
  }

  /* ── the same ticket, read once more ──────────────────────────────────
     Whose it is, whether our own books hold it twice, and - on a booking
     reference - whether both sides hold every purchase. See
     sameTicketChecks. */
  const namesOn = (ts: Ticket[]) => ts.map(t => t.passengerName || '').filter(Boolean);
  // An export with no price column says nothing about any one price.
  const theyPrice = sheet.some(r => (r.cost ?? 0) > 0);
  for (const [serial, rows] of theirBySerial) {
    const live = rows.filter(r => r.status !== 'VOID' && r.status !== 'ON_HOLD');
    const ours = [...(ourBySerial.get(serial) ?? []), ...(refundsFor.get(serial) ?? [])];
    if (!live.length || !ours.length || voidedSet.has(serial)) continue;
    const at = (r: TeamSheetRow) => ({ ...UNSOURCED, serial, airlineCode: r.airlineCode, pnr: r.pnr, sheet: r, ours,
      reqNum: (ours.find(t => reqKey(t.reqNum || ''))?.reqNum || '').trim(), theirReq: (r.reqNum || '').trim() });

    const mates = namesOn([...ours.flatMap(t => pnrParts(t.pnr)).flatMap(p => ourByPnr.get(p) ?? []),
      ...live.flatMap(r => r.siblings).flatMap(s => ourBySerial.get(s) ?? [])]);
    const odd = live.map(r => ({ r, name: strangerOn(r.name, namesOn(ours), mates) })).find(x => x.name);
    if (odd) {
      const pnrs = [...new Set(ours.flatMap(t => pnrParts(t.pnr)))];
      const otherPnr = pnrs.length && pnrParts(odd.r.pnr).length && !pnrParts(odd.r.pnr).some(p => pnrs.includes(p));
      /* Their name and PNR on a ticket of ours by another number: that is the
         number their row should carry. */
      const meant = otherPnr ? [...new Set(pnrParts(odd.r.pnr).flatMap(p => ourByPnr.get(p) ?? [])
        .filter(t => !strangerOn(odd.r.name, namesOn([t]), [])).map(t => t.ticketNo))].filter(Boolean) : [];
      findings.push({ ...at(odd.r), verdict: 'NAME_DIFFERS',
        note: `Their row ${odd.r.rowNo} names ${odd.name}; we hold it for ${namesOn(ours)[0]}, and nobody by their name is on that booking.`
          + (otherPnr ? ` Their PNR is ${odd.r.pnr}, ours ${pnrs.join(', ')}: their row most likely carries another ticket's number`
              + (meant.length ? ` - it reads like ${meant.slice(0, 3).join(' or ')}.` : '.') : '') });
    }

    /* Their figure left out. A sale with no price, and a refund from 9 Nov on
       with no Refund Amount, had nothing to compare and read as agreeing. */
    const said = (v: Verdict) => findings.some(f => f.verdict === v && f.serial === serial);
    const saleRows = theyPrice || live.some(r => r.cost === 0) ? live.filter(r => r.status !== 'REFUNDED') : [];
    const cost = ours.filter(t => (t.amount || 0) > 0).reduce((n, t) => n + (t.amount || 0), 0);
    if (saleRows.length && live.every(r => !r.cost) && !live.some(r => r.couponOf) && cost > PRICE_FLOOR && !said('PRICE_DIFFERS'))
      findings.push({ ...at(saleRows[0]), verdict: 'PRICE_DIFFERS',
        note: `Their sheet has no price on it; we hold ${money(cost)} ${ours[0].currency || ''}. What it was charged at is missing on their side.` });
    const got = -ours.filter(isRefund).reduce((n, t) => n + (t.amount || 0), 0);
    const unsaid = live.filter(r => r.status === 'REFUNDED');
    if (got > REFUND_FLOOR && unsaid.length && unsaid.every(priceReviewed) && live.every(r => r.refund == null)
        && !unsaid.some(r => r.cost != null && Math.abs(r.cost - got) <= Math.max(0.5, got * 0.005)) && !said('REFUND_DIFFERS'))
      findings.push({ ...at(unsaid[0]), verdict: 'REFUND_DIFFERS',
        note: `Their refund row has no Refund Amount; our books hold ${money(got)} ${ours[0].currency || ''} back. What operations gets back is missing on their side.` });

    if (isTicketNumber(serial)) {
      /* Two rows at one figure are two halves when their sheet states the
         sum: a refund paid back in two equal parts, two bags at one price. */
      const near = (v: number | null, total: number) => v != null && Math.abs(v - total) <= Math.max(Math.min(PRICE_FLOOR, total * 0.1), total * 0.03);
      const twice = twiceInOurs(ours).filter((t, _, g) => {
        const total = g.reduce((n, x) => n + Math.abs(x.amount || 0), 0), cur = (t.currency || '').toUpperCase();
        const stated = live.map(r => ({ r, v: isRefund(t) ? r.refund : r.status === 'REFUNDED' ? null : r.cost })).filter(x => (x.v ?? 0) > 0);
        return !near(stated.reduce((n, x) => n + (convertPeg(x.v!, (x.r.currency || cur).toUpperCase(), cur) ?? 0), 0), total);
      });
      const sales = ours.filter(t => (t.amount || 0) > 0), back = ours.filter(isRefund);
      const paid = Math.max(sales.reduce((n, t) => n + (t.amount || 0), 0), sales.reduce((n, t) => n + (t.totalDoc || t.amount || 0), 0));
      const returned = -back.reduce((n, t) => n + (t.amount || 0), 0);
      /* A reissue is refunded with the fare of the ticket it replaced. */
      const reissued = chainOf(serial, chains).documents.length > 1
        || rows.some(r => /reissue/i.test(`${r.rawStatus} ${r.ticketType}`));
      const cur = (ours[0].currency || '').toUpperCase(), oneCur = ours.every(t => (t.currency || '').toUpperCase() === cur);
      if (twice.length)
        findings.push({ ...at(live[0]), verdict: 'OURS_LOOKS_WRONG',
          note: `Our books hold the same ${isRefund(twice[0]) ? 'refund' : 'sale'} ${twice.length} times: ${twice.map(t => `${money(Math.abs(t.amount || 0))} on ${t.date || 'no date'} (${t.source})`).join(' and ')}.`
            + ' One ticket is sold once and refunded once - check which row is the supplier\'s.' });
      else if (oneCur && paid > 0 && !reissued && returned - paid >= PRICE_FLOOR)
        findings.push({ ...at(live[0]), verdict: 'OURS_LOOKS_WRONG',
          note: `Our books refund ${money(returned)} ${cur} on a ticket that cost ${money(paid)}. Either the refund is another ticket's, or part of this one's cost is not recorded.` });
    }

    if (isTicketNumber(serial) && !said('PRICE_DIFFERS')) {
      const p = pricedTwice(live, ours, convertPeg, PRICE_FLOOR, (r, v, cur) =>
        (r.emds ?? []).some(e => ourBySerial.has(e))
        || pnrParts(r.pnr).flatMap(x => ourByPnr.get(x) ?? []).some(t => (t.amount || 0) > 0 && (t.currency || '').toUpperCase() === cur
          && ticketMatchKey(t.ticketNo || '') !== serial && !theirSerials.has(ticketMatchKey(t.ticketNo || ''))
          && [t.amount || 0, t.totalDoc || 0].some(a => Math.abs(a - v) <= Math.max(PRICE_FLOOR, v * 0.03))));
      const each = (r: TeamSheetRow) => `${money(r.cost ?? 0)} ${r.currency}`;
      if (p) {
        findings.push({ ...at(p.extra[0]), verdict: 'PRICE_DIFFERS',
          note: `Their sheet prices it ${p.all.length} times (${p.all.map(r => `${each(r)} on row ${r.rowNo}${r.reqNum ? `, ${r.reqNum}` : ''}`).join('; ')}); we hold ${money(p.held)} ${p.currency}. `
            + (p.again ? 'The same price is written twice: one of the rows is extra.'
              : `${p.extra.map(each).join(' and ')} is not in our books under this number or this booking: a purchase we lack, or a row written twice.`) });
      }
    }

    if (isReference(serial)) {
      const m = movementGap(live, ourBySerial.get(serial) ?? [], convertPeg, PRICE_FLOOR, priceReviewed);
      if (m && !findings.some(f => f.verdict === 'PRICE_DIFFERS' && f.serial === serial))
        findings.push({ ...at(m.row ?? live[0]), verdict: 'PRICE_DIFFERS',
          note: `${serial} is a booking, and the purchases on it are not the same: ${m.theirs.length} on their sheet (${m.theirs.map(money).join(' + ')}),`
            + ` ${m.ours.length} in our books (${m.ours.map(money).join(' + ')} ${m.currency}) - ${money(Math.abs(m.gap))}`
            + (m.theirs.length === m.ours.length ? ' apart.' : m.gap > 0 ? ' is not in our books.' : ' is not on their sheet.') });
    }
  }

  /* ── where each one was bought ────────────────────────────────────────
     One pass over the finished list rather than a field set at fifteen
     call sites: the void branch swaps `sheet` for the priced row after
     building it, and a value copied before that swap would name the wrong
     row's portal. Reading it here reads whichever row the finding ended
     up carrying. */
  for (const f of findings) {
    const m = portalSource(f.sheet?.portal || '');
    // A ticket only we hold has no portal of theirs; our own books say
    // who billed us, which is the same question answered from our end.
    const oursSource = (f.ours[0]?.source || '').trim();
    f.portal = m.portal;
    f.issuedFrom = m.source || (m.choices.length ? m.choices.join(' or ') : '')
      || m.portal || oursSource;
    // A reason the check already gave is kept; the portal's is the default.
    if (!f.heldBack) { f.heldBack = m.heldBack; f.heldBackWhy = m.why; }
  }

  /* A misfiling is rarely one ticket. 24 tickets sit under UAEVP504 with us
     and UAEVP522 with them; saying so on each row turns 24 questions into
     one, and lets the screen sort them together. */
  const pairCount = new Map<string, number>();
  const pairOf = (f: Finding) => `${f.reqNum}\u0000${f.theirReq}`;
  for (const f of findings) if (f.verdict === 'REQ_DIFFERS' && f.reqNum && f.theirReq)
    pairCount.set(pairOf(f), (pairCount.get(pairOf(f)) ?? 0) + 1);
  for (const f of findings) {
    const n = f.verdict === 'REQ_DIFFERS' ? pairCount.get(pairOf(f)) ?? 0 : 0;
    if (n > 1) f.note += ` ${n} tickets are filed this way - ${f.reqNum} with us, ${f.theirReq} with them.`;
  }

  findings.sort((a, b) =>
    VERDICT_RANK[a.verdict] - VERDICT_RANK[b.verdict]
    || a.reqNum.localeCompare(b.reqNum)
    || a.serial.localeCompare(b.serial));

  const counts = Object.fromEntries(
    (Object.keys(VERDICT_RANK) as Verdict[]).map(v => [v, 0])) as Record<Verdict, number>;
  for (const f of findings) counts[f.verdict]++;

  /* ── request by request, which is how a sheet gets closed ─────────────── */
  const ourSerialsByReq = new Map<string, Set<string>>();
  for (const t of ledger) {
    if (!isTicket(t)) continue;
    const serial = ticketMatchKey(t.ticketNo || '');
    if (!serial) continue;
    // A row filed "KSAML43-SA1157" counts under both, because it is under
    // both. Keying on the whole string instead would leave each of those
    // requests looking as though it held nothing.
    for (const k of reqParts(t.reqNum || '')) {
      if (!ourSerialsByReq.has(k)) ourSerialsByReq.set(k, new Set());
      ourSerialsByReq.get(k)!.add(serial);
    }
  }

  /* ── a cell of several tickets, priced as one ───────────────────────────
     Their sheet often prices a booking in one cell: "079-5513303522 -
     016-5513303523 · 17,140.00". Each ticket on its own cannot be checked
     against that, so it never was - and 5513303522 sat in our books at
     320.00, its seat's price, while its 5,700.00 fare was missing: the cell
     was 5,400.00 short and nothing said so. The cell is checked as a whole:
     the sum of what we hold on its documents, in the same currency, against
     its figure. */
  {
    const seenCells = new Set<string>();
    for (const r of sheet) {
      if ((r.cellTickets ?? r.groupSize) < 2 || !r.serial || r.status === 'VOID' || r.status === 'REFUNDED' || !(r.cost ?? 0)) continue;
      const cellKey = `${r.rowNo}`;
      if (seenCells.has(cellKey)) continue;
      seenCells.add(cellKey);
      const docs = [r.serial, ...r.siblings];
      /* A cell naming a whole group - EGPML1909's 45 tickets at 139,500.00 -
         is still a price: the group's, or each ticket's. It was skipped, so
         a group billed short could never be seen. Read it only those two
         ways; the in-between multiples that suit a small cell would let a
         big one agree with almost anything. */
      const bigGroup = docs.length > 10;
      const inCell = docs.flatMap(d => (ourBySerial.get(d) ?? []).filter(t => (t.amount || 0) > 0));
      const held = [...inCell, ...alsoOnPnrs(r, inCell)];
      if (!held.length || docs.some(d => voidedSet.has(d))) continue;
      const theirCur = (r.currency || '').toUpperCase();
      if (!theirCur) continue;
      const heldCur = String(held[0].currency || '').toUpperCase();
      /* Theirs in riyals, ours in dirhams: read at the fixed rate rather
         than skipped (the user, 15 Nov 2026). */
      const across = !held.every(t => String(t.originalCurrency || t.currency || '').toUpperCase() === theirCur);
      if (across && !(held.every(t => !t.originalCurrency && String(t.currency || '').toUpperCase() === heldCur)
        && convertPeg(1, theirCur, heldCur) != null)) continue;
      const cur = across ? heldCur : theirCur;
      const asBought = (t: Ticket, v: number) => t.originalCurrency && t.fxRate ? Math.abs(v) / t.fxRate : Math.abs(v);
      const payable = held.reduce((n, t) => n + asBought(t, t.amount || 0), 0);
      const fare = held.reduce((n, t) => n + asBought(t, t.totalDoc || t.amount || 0), 0);
      /* Their figure is the cell's total - or, as often, each ticket's: 640.00
         written once for two tickets at 640.00 each. Either reading that
         agrees is agreement; the cell is a difference only when neither
         does. */
      const each = across ? convertPeg(Math.abs(r.cost ?? 0), theirCur, heldCur)! : Math.abs(r.cost ?? 0);
      const readings = bigGroup ? [each, each * docs.length]
        : Array.from({ length: docs.length }, (_, i) => each * (i + 1));
      const gaps = readings.flatMap(t => [payable, fare].map(v => t - v));
      const gap = gaps.sort((a, b) => Math.abs(a) - Math.abs(b))[0];
      // Only a gap no single ticket explains, and big enough to be a fare:
      // a cell is a booking, and its small differences are already the
      // tickets' own.
      // The very same figure in another currency: one side wrote the currency wrong.
      const raw = Math.abs(r.cost ?? 0);
      const sameNumber = across && [payable, fare].some(v => Math.abs(raw - v) <= Math.max(0.5, v * SAME_NUMBER));
      /* The same few dirhams a ticket is let off alone, for each in the cell.
         A twentieth of the figure let 250.00 on UAEVP254's two tickets go by. */
      if (!sameNumber && Math.abs(gap) < (bigGroup ? Math.max(PRICE_FLOOR, each * 0.05) : PRICE_FLOOR * docs.length)) continue;
      if (!sameNumber && priceReviewed(r)) continue;
      if (findings.some(f => f.verdict === 'PRICE_DIFFERS' && docs.includes(f.serial))) continue;
      const missingDocs = docs.filter(d => !ourBySerial.has(d));
      /* A big group with documents we do not hold is usually a cell of
         conjunction pairs and bookings priced line by line (UAEVP420: nine
         bookings at 6,390.00 written once), not one figure for the group.
         Its missing documents are findings of their own; its price is not
         readable. */
      if (bigGroup && missingDocs.length) continue;
      findings.push({
        ...UNSOURCED, verdict: 'PRICE_DIFFERS', serial: r.serial, airlineCode: r.airlineCode, pnr: r.pnr, sheet: r,
        ours: held, reqNum: (held[0].reqNum || '').trim(), theirReq: r.reqNum,
        note: `Their cell ${r.rawTicket.trim()} prices ${docs.length} documents at ${money(each)} ${cur}`
          + (across ? ` (${money(raw)} ${theirCur} at the fixed rate)` : '') + '; we hold'
          + ` ${money(payable)}${across ? ` ${cur}` : ''} on them - `
          + (sameNumber
            ? `${money(raw)} is the same number in two currencies: one side has the currency wrong.`
            : `${money(Math.abs(gap))} ${gap > 0 ? 'short in our books' : 'more in ours'}.`
              + (missingDocs.length ? ` ${missingDocs.join(', ')} not in our books at all.` : '')
              + ' One of the tickets may be recorded at the wrong price, or missing.'),
      });
    }
  }

  // Tallied again: the cells above were priced after the first count, and
  // a cell's price difference was in the findings but never in the counts.
  for (const k of Object.keys(counts)) counts[k as Verdict] = 0;
  for (const f of findings) counts[f.verdict]++;

  /* Differences somebody explained, at the figures they explained them
     at, settle like a void: they stay listed, under Explained, and do not
     hold a request open. Explained at other figures, they are back. */
  const explainedKeys = new Map((opts.explanations ?? []).map(e => [e.findingKey, e]));
  for (const f of findings) {
    if (f.verdict === 'OK') continue;
    const e = explanationFor(f, explainedKeys);
    if (!e) continue;
    if (e.stale) f.explainedBefore = e.explanation.note;
    else f.explained = e.explanation.note;
  }
  const explainedSerials = new Set(findings.filter(f => f.explained).map(f => f.serial).filter(Boolean));

  const settledTheirs = new Set(findings
    .filter(f => f.verdict === 'VOID_NOT_BILLED' || f.verdict === 'REISSUE_NO_CHARGE'
      || f.verdict === 'CONJUNCT_ALREADY_HELD' || f.verdict === 'REQ_RELATED')
    .map(f => f.serial).filter(Boolean));
  /* A FIT client, or a split the ledger records: on their sheet in the file,
     with us in its own request. Neither request is short of it. */
  const relatedSerials = new Set(findings.filter(f => f.verdict === 'REQ_RELATED').map(f => f.serial).filter(Boolean));

  const byRequest: RequestLine[] = [...requests].sort().map(req => {
    const key = reqKey(req);
    const ourSet = ourSerialsByReq.get(key) ?? new Set<string>();
    /* Their list for this request. When their export names the request we
       use what they wrote; when it does not, the honest reading is "their
       tickets that WE hold under this request" - which still says how much
       of the request their sheet accounts for, and never invents a filing
       they did not state. */
    const theirSet = new Set<string>();
    for (const [serial, rows] of theirBySerial) {
      const stated = rows.find(r => reqKey(r.reqNum));
      if (sheetHasReq) { if (stated && reqParts(stated.reqNum).includes(key)) theirSet.add(serial); }
      else if (ourSet.has(serial)) theirSet.add(serial);
    }
    // A ticket their sheet carries on a row whose number was damaged is on
    // their sheet, whatever the cell now reads.
    for (const serial of claimedByPnr) if (ourSet.has(serial)) theirSet.add(serial);
    for (const serial of claimed) if (ourSet.has(serial)) theirSet.add(serial);
    const touches = (f: Finding) =>
      reqParts(f.reqNum).includes(key) || reqParts(f.theirReq).includes(key);
    const misfiled = findings.filter(f => f.verdict === 'REQ_DIFFERS' && !f.explained && touches(f)).length;
    const related = [...(relations.get(key) ?? [])].filter(x => x !== key).sort();
    /* A void, a no-charge reissue and a second coupon are on their sheet and
       rightly absent from our books. Counting them as "only theirs" held a
       request open for tickets nobody ever has to find. */
    const onlyTheirs = [...theirSet].filter(x => !ourSet.has(x) && !settledTheirs.has(x) && !explainedSerials.has(x)).length
      // ...and their website purchases with no ticket number that we do not hold.
      + findings.filter(f => f.verdict === 'NOT_IN_LEDGER' && !f.explained && !theirBySerial.has(f.serial)
        && reqParts(f.theirReq).includes(key)).length;
    const priceDiffers = findings.filter(f => f.verdict === 'PRICE_DIFFERS' && !f.explained && touches(f)).length;
    const onlyOurs = [...ourSet].filter(x => !theirSet.has(x) && !explainedSerials.has(x) && !relatedSerials.has(x)).length;
    const unconf = ledger.filter(t => isTicket(t) && reqParts(t.reqNum || '').includes(key) && unconfirmed(t)).length;
    // Under the request the refund is ours in, or theirs in - once, not on both.
    const refundGaps = findings.filter(f => !f.explained
      && ((f.verdict === 'REFUND_NOT_ON_SHEET' && reqParts(f.reqNum).includes(key))
        || (f.verdict === 'REFUND_NOT_IN_LEDGER' && reqParts(f.theirReq).includes(key)))).length;
    return {
      reqNum: req, theirTickets: theirSet.size, ourTickets: ourSet.size,
      onlyTheirs, onlyOurs, misfiled, related, priceDiffers, refundGaps, unconfirmed: unconf,
      agrees: onlyTheirs === 0 && onlyOurs === 0 && misfiled === 0 && priceDiffers === 0 && refundGaps === 0 && unconf === 0,
    };
  });

  // Reviewing one request: what is filed under it, and whatever of ours their rows name -
  // in the ticket column or in their EMD Number column (UAEVP343's 8 EMDs are ours under UAEVP504).
  const theirDocs = new Set([...theirSerials, ...sheet.flatMap(r => r.emds ?? [])]);
  const inScope = (t: Ticket) => reqParts(t.reqNum || '').some(k => ourReqs.has(k))
    || (ourReqs !== requests && [t.ticketNo, t.relatedTicket].some(n => theirDocs.has(ticketMatchKey(n || ''))));
  /* Each row once: a row of ours their sheet never mentions sits in both
     maps, and was counted twice - an extra ticket read as two. */
  const scoped = [...new Map([...[...ourBySerial.values()].flat().filter(inScope), ...[...ourExtra.values()].flat()]
    .map(t => [t.id, t] as const)).values()];
  const ourRows = scoped.length;
  const ourDocs = {
    documents: new Set(scoped.map(t => ticketMatchKey(t.ticketNo || '') || t.pnr || t.id)).size,
    tickets: scoped.filter(t => (t.amount || 0) >= 0 && !/EMD/i.test(`${t.status} ${t.transactionType}`)).length,
    emds: scoped.filter(t => (t.amount || 0) >= 0 && /EMD/i.test(`${t.status} ${t.transactionType}`)).length,
    refunds: scoped.filter(t => (t.amount || 0) < 0).length,
  };
  const unconfirmedOurs = ledger.filter(t => isTicket(t) && inScope(t) && unconfirmed(t));

  /* A refund their sheet writes under another ticket of the booking.
     KSAML2747's ZO6D8E: their refund row reads 072-5513658205 (780.00), and
     our books hold that 780.00 under 5513727227 - the reissue of
     5513658206, which their sheet carries as a reissue and never refunds.
     One refund on both sides, read as one missing from each. Paired only on
     the PNR AND the amount, to one refund of ours their sheet does not
     refund under its own number. */
  const refundRenamed = new Map<string, string>();   // their number -> ours
  for (const f of findings) {
    if (f.verdict !== 'REFUND_NOT_IN_LEDGER' && f.verdict !== 'REFUND_AWAITING_BILLING') continue;
    const amount = Math.abs(f.sheet?.refund ?? 0);
    const pnr = pnrKey(f.sheet?.pnr || f.pnr);
    if (!f.serial || !amount || !pnr) continue;
    const theirsRefund = (k: string) => (theirBySerial.get(k) ?? []).some(r => r.status === 'REFUNDED') || refundedByPnr.has(k);
    const hits = ledger.filter(t => isTicket(t) && isRefund(t) && inScope(t) && pnrParts(t.pnr).includes(pnr)
      && Math.abs(Math.abs(t.amount || 0) - amount) < 1);
    const keys = [...new Set(hits.map(t => ticketMatchKey(t.relatedTicket || '') || ticketMatchKey(t.ticketNo || '')))]
      .filter(k => k && k !== f.serial && !theirsRefund(k) && ![...refundRenamed.values()].includes(k));
    if (keys.length !== 1) continue;
    const ours = keys[0];
    refundRenamed.set(f.serial, ours);
    f.verdict = 'REFUND_OTHER_NUMBER';
    f.ours = [...f.ours, ...hits.filter(t => (ticketMatchKey(t.relatedTicket || '') || ticketMatchKey(t.ticketNo || '')) === ours)];
    f.note = `Their sheet refunds ${money(amount)} under ${f.serial}; our books hold that refund, ${money(amount)},`
      + ` under ${ours} - the same booking ${pnr} - and their sheet does not refund ${ours}.`
      + ` Nothing is missing: their refund row names the wrong ticket and should read ${ours}.`;
  }
  // ...and the same refund is not also "ours, not on their sheet": that
  // document agrees, its refund carried on the row the pair names.
  const renamedTo = new Map([...refundRenamed].map(([theirs, ours]) => [ours, theirs]));
  for (const f of findings) if (f.verdict === 'REFUND_NOT_ON_SHEET' && renamedTo.has(f.serial)) {
    f.verdict = 'OK';
    f.note = `Its refund is on their sheet under ${renamedTo.get(f.serial)} - see that row.`;
  }
  if (refundRenamed.size) {
    for (const k of Object.keys(counts)) counts[k as Verdict] = 0;
    for (const f of findings) counts[f.verdict]++;
  }

  /* ── each kind of document, both sides ──────────────────────────────────
     Ours: every document under these requests in the period, keyed by its
     number (or its booking reference, for a purchase with no number). A
     refund line is a refund on that document, not another ticket; an EMD is
     its own document. Theirs: every number on a row that was not voided, a
     row with no number keyed by its PNR, refunds from their status, EMDs
     from their EMD column or a ticket cell that says EMD. */
  const emdLine = (t: Ticket) => /^EMD/i.test(`${t.status || ''} ${t.transactionType || ''}`.trim());
  const ourScoped = scoped.filter(t => inPeriod((t.date as string) || '', from, to));
  const keyOf = (t: Ticket) => ticketMatchKey(t.ticketNo || '') || pnrKey(t.pnr) || t.id;
  const oursT = new Set<string>(), oursE = new Set<string>(), oursR = new Set<string>();
  // A void is nobody's document: left out on both sides.
  /* An EMD on either side is an EMD on both: their "EMD 079-1949941530" is
     held here as a plain issue, and counted one as a ticket and the other
     as an EMD the two counts each showed a difference that was not there. */
  const theirEmdDocs = new Set<string>();
  for (const r of sheet) {
    for (const e of r.emds ?? []) theirEmdDocs.add(e);
    if (r.serial && emdNamed(r)) theirEmdDocs.add(r.serial);
  }
  for (const t of ourScoped) {
    const k = keyOf(t);
    if (voidedSet.has(k)) continue;
    /* A refund application has a number of its own and names the ticket it
       pays back: 0079533084 refunds 5512129240. Counted under the number
       it refunds, or 5512129240 read "missing in ours" and 0079533084
       "missing on theirs" beside a check that matched the two. */
    if ((t.amount || 0) < 0) { if (!residuals.has(k)) oursR.add(ticketMatchKey(t.relatedTicket || '') || k); }
    else if (emdLine(t) || theirEmdDocs.has(k)) oursE.add(k);
    else oursT.add(k);
  }
  /* The second coupon of a conjunction is not a ticket of its own:
     "176-4861731808-09" is one passenger on one fare, billed on ...808.
     Counted as a ticket, KSAML2552 read 10 on their sheet against our 9
     with ...809 "missing in our books", beside a check that rightly found
     nothing wrong. It is counted with its sibling and named apart. */
  /* Voids, counted like everything else: 20 issues, 5 refunds, 4 EMDs and 5
     voids on one side are the same on the other, or the sheet is not closed.
     Ours: a void in the register whose number is on their sheet, or whose
     booking is one of these requests'. Theirs: the rows they mark void. */
  const theirV = new Set<string>();
  const onSheet = new Set<string>(), bookings = new Set<string>();
  for (const r of sheet) {
    if (r.status === 'ON_HOLD') continue;
    if (r.serial) onSheet.add(r.serial);
    const p = pnrKey(r.pnr);
    if (p) bookings.add(p);
    if (r.status === 'VOID') { const k = r.serial || p; if (k) theirV.add(k); }
  }
  for (const t of ourScoped) { const p = pnrKey(t.pnr); if (p) bookings.add(p); }
  const oursV = new Set<string>();
  const voidList = opts.voidRecords ?? [...(opts.voided ?? [])].map(ticketNo => ({ ticketNo, pnr: '' }));
  /* A conjunction's second booklet is not a void. BSP prints it on a line
     of its own with no type and no money, which reads as a cancellation:
     KSAML2771's 5513658188 is the second coupon of 157-5513658187-88, a
     ticket we hold at 4,530.00, and counted as a void it read 20 voids in
     our books against their 10. Their cell says which number is a coupon. */
  const secondCoupon = new Set(sheet.filter(r => r.couponOf && r.serial
    && (ourBySerial.get(r.couponOf) ?? []).some(t => !isRefund(t))).map(r => r.serial));
  for (const v of voidList) {
    const k = ticketMatchKey(v.ticketNo || '');
    if (!k || secondCoupon.has(k)) continue;
    if (onSheet.has(k) || theirV.has(k) || (v.pnr && bookings.has(pnrKey(v.pnr)))) oursV.add(k);
  }

  const findingsAt = new Map<string, Finding[]>();
  for (const f of findings) {
    const k = f.serial || pnrKey(f.pnr);
    if (k) findingsAt.set(k, [...(findingsAt.get(k) ?? []), f]);
  }
  /* A booklet whose ticket is counted - unless the check found it to be a
     ticket we lack (two passengers written as a range). */
  const coupons = new Map<string, string>();
  /* ...and not one we hold ourselves: UAEVP420's 5512845111 is billed on the
     booklet, not the first number - it is the ticket on both sides. */
  for (const r of sheet) if (r.couponOf && r.serial && !ourBySerial.has(r.serial)
    && !(findingsAt.get(r.serial) ?? []).some(f => f.verdict === 'NOT_IN_LEDGER')) coupons.set(r.serial, r.couponOf);
  const theirT = new Set<string>(), theirE = new Set<string>(), theirR = new Set<string>();
  /** Their documents known only by a PNR - no ticket number on the row. One
   *  PNR can be two of our tickets, so these are why the two counts can
   *  differ with nothing missing on either side. */
  const pnrOnly = new Set<string>();
  for (const r of sheet) {
    if (r.status === 'VOID' || r.status === 'ON_HOLD') continue;
    for (const e of r.emds ?? []) if (!voidedSet.has(e)) theirE.add(e);
    // A refund written under the booking reference is that ticket's refund.
    const refundOf = r.serial ? pnrRefund.get(r.serial) : undefined;
    if (refundOf) { theirR.add(refundOf); continue; }
    /* flyadeal and flydubai are held under the booking, their reports
       carrying no ticket number: a row of theirs that names the ticket
       number is the booking we hold. KSAML2706's 9152641826 is our H692FC,
       and counted apart it read 3 tickets on their side against our 2. */
    const p = pnrKey(r.pnr);
    const k = r.serial && p && !ourBySerial.has(r.serial) && (ourBySerial.get(p) ?? []).some(t => !isRefund(t))
      ? p : r.serial || p;
    if (!k || voidedSet.has(k) || coupons.has(k)) continue;
    /* Their ticket column rarely says EMD: EGPML1909's two EMDs sit there as
       plain numbers. Our books know which documents are EMDs. */
    /* ...or their EMD column names the same number: KSAML2257's 1949933388
       is in both columns of one row, and counted as a ticket and an EMD it
       read 32 tickets on their side against our 31. */
    const anEmd = !!r.serial && (emdNamed(r) || theirEmdDocs.has(r.serial)
      || (ourBySerial.get(r.serial) ?? []).some(t => emdLine(t)));
    if (anEmd) theirE.add(k); else theirT.add(k);
    if (!r.serial) pnrOnly.add(k);
    if (r.status === 'REFUNDED') theirR.add(refundRenamed.get(k) ?? k);
  }
  /* What counts as carried: the same exclusions "not on their sheet" uses,
     so these lists and the findings below them never disagree. */
  const carried = (k: string) => theirT.has(k) || theirE.has(k) || claimed.has(k) || claimedByPnr.has(k)
    || (isReference(k) && theirPnrs.has(k)) || voidedSet.has(k);
  /* Held means the document as their sheet has it: a sale needs a sale.
     KSAML2729's 4862405611 is in our books only as its refund - its sale is
     missing, and the count called it held. A booking reference is held when
     we hold something on it that their sheet does not carry under a number
     of its own: RX12237ZB622D's tickets are all on their sheet by number,
     so the reissue under the reference is missing, as the check says. */
  const held = (k: string) => voidedSet.has(k)
    || (ourBySerial.get(k) ?? []).some(t => !isRefund(t))
    || (isReference(k)
      ? (ourByPnr.get(k) ?? []).some(t => !theirSerials.has(ticketMatchKey(t.ticketNo || '')))
      : ourByPnr.has(k));
  /* A document of ours their sheet carries some other way - an EMD folded
     into the price of the ticket it was bought with, a ticket on a row whose
     number their export damaged - is on their sheet, and counted there, so
     the two counts and the lists of what is missing always add up. */
  for (const k of oursT) if (!theirT.has(k) && !theirE.has(k) && carried(k)) theirT.add(k);
  for (const k of oursE) if (!theirE.has(k) && !theirT.has(k) && carried(k)) theirE.add(k);
  /* A booking reference their row writes for documents of ours it already
     carries by number is not a document of its own: RX12237ZB622D's one row
     is our 2100060907 and 4200006305, and counting the reference as well
     read 3 on their side against our 2. */
  for (const k of [...theirT]) {
    if (!isReference(k) && /^\d+$/.test(k)) continue;
    const docs = (ourByPnr.get(k) ?? []).filter(t => !isRefund(t)).map(keyOf);
    if (docs.length && docs.every(d => d !== k && (theirT.has(d) || theirE.has(d)))) theirT.delete(k);
  }
  const sorted = (xs: Iterable<string>) => [...xs].sort();
  /* Missing in our books, and nothing to do about it: a reissue no supplier
     charged for, a refund applied and on its way, a document the cell's
     other tickets hold the fare for. Red beside "no problems" is what
     KSAML2552 was - so these are named apart, each with its reason, and
     "missing" means a document somebody has to find. */
  const REFUND_SIDE = new Set<Verdict>(['REFUND_NOT_IN_LEDGER', 'REFUND_AWAITING_BILLING', 'REFUND_DIFFERS', 'REFUND_NOT_ON_SHEET']);
  const split = (ks: string[], refund: boolean) => {
    const missingInOurs: string[] = [], noted: string[] = [];
    for (const k of ks) {
      const fs = (findingsAt.get(k) ?? []).filter(f => REFUND_SIDE.has(f.verdict) === refund);
      // A refund on its way is still a refund our books do not hold.
      if (fs.length && fs.every(f => f.explained || (whoActs(f) === 'INFO' && f.verdict !== 'REFUND_AWAITING_BILLING')))
        noted.push(`${k} - ${fs[0].explained ? `explained: ${fs[0].explained}` : VERDICT_LABEL[fs[0].verdict]}`);
      else missingInOurs.push(k);
    }
    return { missingInOurs, noted };
  };
  /* On their sheet under this request, and in our books under another (or
     outside the period): held, but not one of the documents counted on our
     side - so the two counts differ by exactly these, named with where they
     are. KSAML1276's 5512129122 is ours under KSAML1271. */
  /* Against our documents of the same kind: UAECO30's 5068096990 was sold
     before their sheet began and refunded after - its refund is counted
     here, its sale is not. */
  const inOurs = new Set([...oursT, ...oursE]);
  const elsewhere = (ks: Set<string>) => sorted([...ks].filter(k => (ourBySerial.get(k) ?? []).some(t => !isRefund(t)) && !inOurs.has(k)))
    .map(k => {
      const ts = (ourBySerial.get(k) ?? []).filter(t => (t.amount || 0) >= 0);
      const reqs = [...new Set(ts.map(t => (t.reqNum || '').trim() || 'no request'))];
      const outside = ts.length && ts.every(t => !inPeriod((t.date as string) || '', from, to));
      return `${k} - in our books ${outside ? `dated ${ts.map(t => t.date).join(', ')}, outside the period` : `under ${reqs.join(', ')}`}`;
    });
  const withElsewhere = (s: { missingInOurs: string[]; noted: string[] }, ks: Set<string>) =>
    ({ ...s, noted: [...s.noted, ...elsewhere(ks)] });
  const docTypes = {
    tickets: { ours: oursT.size, theirs: theirT.size, docs: { ours: sorted(oursT), theirs: sorted(theirT) },
      missingOnTheirs: sorted([...oursT].filter(k => !carried(k))),
      ...withElsewhere(split(sorted([...theirT].filter(k => !held(k))), false), theirT),
      byPnrOnly: [...theirT].filter(k => pnrOnly.has(k)).length,
      conjunctions: sorted([...coupons].map(([c, of]) => `${c} (with ${of})`)) },
    refunds: { ours: oursR.size, theirs: theirR.size, docs: { ours: sorted(oursR), theirs: sorted(theirR) },
      missingOnTheirs: sorted([...oursR].filter(k => !theirR.has(k))),
      ...split(sorted([...theirR].filter(k => !oursR.has(k) && !voidedSet.has(k))), true) },
    emds: { ours: oursE.size, theirs: theirE.size, docs: { ours: sorted(oursE), theirs: sorted(theirE) },
      missingOnTheirs: sorted([...oursE].filter(k => !carried(k))),
      ...withElsewhere(split(sorted([...theirE].filter(k => !held(k))), false), theirE) },
    voids: { ours: oursV.size, theirs: theirV.size, docs: { ours: sorted(oursV), theirs: sorted(theirV) },
      // Voided with the supplier; their sheet still shows it live, or not at all.
      missingOnTheirs: sorted([...oursV].filter(k => !theirV.has(k))),
      // Void on their sheet, and no void of it in our register.
      missingInOurs: sorted([...theirV].filter(k => !oursV.has(k))) },
  };

  /* ── did every row reach a result? ───────────────────────────────────── */
  const unaccounted: Unaccounted[] = [];
  const bySerialF = new Map<string, Finding[]>();
  for (const f of findings) if (f.serial) {
    if (!bySerialF.has(f.serial)) bySerialF.set(f.serial, []);
    bySerialF.get(f.serial)!.push(f);
  }
  const sheetsSeen = new Set(findings.map(f => f.sheet).filter(Boolean));
  const REFUND_SAYS = new Set<Verdict>(['REFUND_NOT_IN_LEDGER', 'REFUND_AWAITING_BILLING', 'REFUND_DIFFERS', 'TWICE_ON_THEIR_SHEET',
    'VOID_NOT_BILLED', 'VOID_AND_ISSUED', 'CONJUNCT_ALREADY_HELD', 'CONJUNCT_OF_MISSING', 'REISSUE_NO_CHARGE']);
  for (const r of sheet) {
    // A held booking was not issued: there is nothing it could have reached.
    if (r.status === 'ON_HOLD') continue;
    if (!r.serial) {
      if (!sheetsSeen.has(r)) unaccounted.push({ side: 'theirs', ref: r.pnr || r.rawTicket || `row ${r.rowNo}`, rowNo: r.rowNo,
        what: `Their row ${r.rowNo} ("${r.rawTicket}") reached no result.` });
      continue;
    }
    const fs = bySerialF.get(r.serial) ?? [];
    if (!fs.length) {
      unaccounted.push({ side: 'theirs', ref: r.serial, rowNo: r.rowNo, what: `Their row ${r.rowNo} (${r.serial}) reached no result.` });
      continue;
    }
    if (r.status === 'REFUNDED' && (r.refund ?? 0) > 0
        && !fs.some(f => REFUND_SAYS.has(f.verdict) || f.ours.some(t => (t.amount || 0) < 0)))
      unaccounted.push({ side: 'theirs', ref: r.serial, rowNo: r.rowNo,
        what: `Their row ${r.rowNo} refunds ${money(r.refund ?? 0)} on ${r.serial}; no result says whether we hold it.` });
    // An EMD on a voided row went with it.
    if (r.status !== 'VOID' && !voidedSet.has(r.serial))
      for (const e of r.emds ?? [])
        if (!ourBySerial.has(e) && !voidedSet.has(e))
          unaccounted.push({ side: 'theirs', ref: e, rowNo: r.rowNo,
            what: `Their row ${r.rowNo} names EMD ${e} in its EMD column; it is not in our books under its own number.`
              + (ourBySerial.has(r.serial)
                ? ` If its price is recorded under ${r.serial}, check that ${r.serial}'s own fare is in our books too -`
                  + ` the ticket and its EMD are two documents.`
                : '') });
  }
  const accountedOurs = new Set<string>([...claimed, ...claimedByPnr, ...ourExtra.keys(),
    ...findings.flatMap(f => f.ours.map(t => ticketMatchKey(t.ticketNo || '')))]);
  const OUR_REFUND_SAYS = new Set<Verdict>(['REFUND_NOT_ON_SHEET', 'REFUND_DIFFERS', 'TWICE_ON_THEIR_SHEET', 'NOT_ON_SHEET']);
  for (const [k, rows] of ourBySerial) {
    const mine = rows.filter(t => inScope(t) && inPeriod((t.date as string) || '', from, to));
    if (!mine.length) continue;
    if (!accountedOurs.has(k) && !(isReference(k) && theirPnrs.has(k))) {
      unaccounted.push({ side: 'ours', ref: k, what: `Our ${k} (${mine[0].reqNum}) reached no result.` });
      continue;
    }
    const ourRefund = mine.filter(t => (t.amount || 0) < 0);
    const fs = bySerialF.get(k) ?? [];
    const theyRefund = (theirBySerial.get(k) ?? []).some(r => r.status === 'REFUNDED') || refundedByPnr.has(k)
      || [...refundRenamed.values()].includes(k);
    if (ourRefund.length && theirBySerial.has(k) && !theyRefund && !fs.some(f => OUR_REFUND_SAYS.has(f.verdict)))
      unaccounted.push({ side: 'ours', ref: k,
        what: `We hold a refund of ${money(Math.abs(ourRefund.reduce((n, t) => n + (t.amount || 0), 0)))} on ${k};`
          + ' their sheet does not refund it and no result says so.' });
  }

  return {
    findings, unaccounted, byRequest, sheetHasReq,
    sheetFrom, beforeTheirSystem: tooOld.size, onHold,
    period: { from, to },
    periodFromSource: typedFrom ? 'typed' : from ? 'sheet' : 'none',
    periodToSource: typedTo ? 'typed' : 'none',
    theirOutsidePeriod,
    reqSource: sheetHasReq ? 'sheet' : declared.length ? 'typed' : 'none',
    declared,
    requests: [...requests].sort(), counts,
    theirRows: allTheirRows,
    theirTickets: theirBySerial.size,
    ourRows,
    ourDocs,
    unconfirmedOurs,
    aviationMarked: markedAv.filter(t => reqParts(withoutAvMark(t.reqNum)).some(p => requests.has(p) || declaredKeys.has(p))
      || [...requests].some(r => reqKey(r) === reqKey(withoutAvMark(t.reqNum)))),
    docTypes,
    matched,
    // A void and a row still on hold are states of the world, not
    // disagreements, so a sheet carrying only those is a clean sheet.
    // A void, a row still on hold and a related request are states of the
    // world rather than disagreements, so a sheet carrying only those is a
    // sheet that can be closed.
    // Closed when nothing is left for our books: what remains is either a
    // state of the world or their own sheet to tidy.
    // A refund on its way is nobody's mistake, but it is money not yet in
    // our books: KSAML2064's twelve Turkish refunds read "can be closed".
    clean: findings.every(f => !!f.explained || (whoActs(f) !== 'US' && f.verdict !== 'REFUND_AWAITING_BILLING'))
      // ...and the four counts are the same on both sides, to the document.
      && Object.values(docTypes).every(d => countsAgree(d)),
  };
}
