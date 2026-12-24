/**
 * Shared post-parse utilities used by every import flow:
 * - duplicate detection (compound key: ticket+vendor+pnr+amount+date for ISSUE,
 *   ticket+status+amount+date for REFUND/FUND/ADM/ACM so a refund never
 *   collides with its original issue)
 * - generic CSV/Excel file reading
 *
 * The actual per-vendor parsing lives in core/parsers/*Parser.ts — this file
 * intentionally does NOT parse rows itself.
 */
import { extractPdfRows, pdfRowsToCsv } from './helpers/pdfText';
import { Ticket, FieldChange } from '../types';
import { isBookingRef, sameBookingTransaction } from './helpers/ticketIdentity';

/* ─────────────────────────────────────────────
   DUPLICATE DETECTION
   Rules (from roadmap):
   Compare: Ticket + Vendor + PNR + Amount + Date + Status
   REFUND/FUND/ADM/ACM on same ticket = NEVER a duplicate of an ISSUE row
   Two ISSUE rows on the same ticket = duplicate
───────────────────────────────────────────── */
const NON_ISSUE_STATUSES = new Set(['REFUND', 'FUND', 'ADM', 'ACM', 'EMD', 'VOID']);

function dupKey(t: Ticket): string {
  const status = (t.status || '').toUpperCase();
  // A booking reference carries as many transactions as the supplier numbers
  // on it: two seats at one fare on one day are two (6E3M6D, 3 Jul 2026).
  const ref    = (t.vendorReference || '').trim();
  const tk     = t.ticketNo.trim().toUpperCase() + (isBookingRef(t.ticketNo) && /^\d{6,}$/.test(ref) ? `#${ref}` : '');
  if (NON_ISSUE_STATUSES.has(status)) {
    return `${tk}|${status}|${Math.abs(t.amount).toFixed(2)}|${t.date}`;
  }
  return `${tk}|${(t.source||'').toLowerCase()}|${(t.pnr||'').toUpperCase()}|${Math.abs(t.amount).toFixed(2)}|${t.date}`;
}

// ── Detect duplicates within a single import batch ──
export function detectDuplicates(tickets: Ticket[]): Ticket[] {
  const seen = new Set<string>();
  return tickets.map(t => {
    const key = dupKey(t);
    if (seen.has(key)) return { ...t, isDuplicate: true };
    seen.add(key);
    return { ...t, isDuplicate: false };
  });
}

// ── Detect duplicates against the existing Firestore tickets ──
/**
 * The settlement vendor. A row from here is not a second sale — it is the
 * invoice for a document the portal already reported.
 */
export const isSettlementSource = (source: string) => /^iata/i.test((source || '').trim());

/**
 * Document identity, independent of which vendor reported it.
 *
 * A ticket number identifies a document, and airline + serial identifies it
 * uniquely, so those are the key. Direction is part of it: a refund is its own
 * document and must never merge into the issue it reverses. The airline code
 * is only included when BOTH sides state one, so a row that never learned its
 * airline still matches on the serial rather than splitting off on its own.
 */
function documentKey(t: Ticket, withAirline: boolean): string {
  const dir = t.amount < 0 ? 'CR' : 'DR';
  const al  = withAirline ? (t.airlineCode || '').trim() : '';
  return `${al}|${t.ticketNo.trim().toUpperCase()}|${dir}`;
}

/**
 * A row already held, shown as it actually stands rather than as the incoming
 * file describes it.
 *
 * Duplicates are never saved — they exist to tell the person what the file
 * would have done — so the useful thing to show is the ticket as the ledger
 * holds it, not the half of it the file happens to state. A BSP invoice
 * carries no req number, no PNR and no passenger, so every line of a
 * re-uploaded invoice was printing "MISSING" in red against tickets whose req
 * number has been on file for weeks: 96 rows flagged as needing attention, 6
 * in the whole ledger that genuinely do.
 *
 * Only fields the incoming row leaves blank are taken. Nothing here reaches
 * the database.
 */
/** The fields an import is allowed to fill in, and what to call them. */
const TRACKED: [keyof Ticket, string][] = [
  ['reqNum', 'Req num'],
  ['pnr', 'PNR'],
  ['passengerName', 'Passenger'],
  ['route', 'Route'],
  ['cabinRaw', 'Cabin'],
  ['fop', 'Paid by'],
];

/**
 * An update, carrying what it is about to change.
 *
 * "1 req update" tells you a record is about to be overwritten and nothing
 * else — not which record, not which field, and not what it holds today. On a
 * twenty-five row preview that is a number you either trust blindly or go
 * hunting for, and the whole point of a preview is that you should have to do
 * neither.
 *
 * Only fields the save path will actually write are listed, and only when the
 * incoming value differs from what is held: an import fills gaps, so a blank
 * incoming field changes nothing and does not belong in a list of changes.
 */
function asUpdate(incoming: Ticket, existing: Ticket): Ticket {
  const changes: FieldChange[] = [];
  for (const [field, label] of TRACKED) {
    const to = String(incoming[field] ?? '').trim();
    const from = String(existing[field] ?? '').trim();
    if (to && to !== from) changes.push({ field: label, from, to });
  }
  // Serial is the one field an import backfills without ever replacing, so it
  // only counts as a change when the record has none.
  if (incoming.serial != null && existing.serial == null)
    changes.push({ field: 'Serial', from: '', to: String(incoming.serial) });
  return { ...incoming, id: existing.id, changes };
}

function asHeld(incoming: Ticket, held?: Ticket): Ticket {
  if (!held) return { ...incoming, isDuplicate: true };
  const keep = (a?: string, b?: string) => (a?.trim() ? a : b) ?? '';
  return {
    ...incoming,
    isDuplicate:   true,
    reqNum:        keep(incoming.reqNum, held.reqNum),
    pnr:           keep(incoming.pnr, held.pnr),
    passengerName: keep(incoming.passengerName, held.passengerName),
    route:         keep(incoming.route, held.route),
    airlineCode:   keep(incoming.airlineCode, held.airlineCode),
  };
}

/**
 * Would settling this invoice line onto the row already held change anything
 * a person cares about?
 *
 * Only the figures a settlement exists to carry are compared — the payable,
 * the commission, the fare, the issue date and the type. The channel is
 * deliberately excluded: it records which file a row was settled from, and a
 * row whose money already matches the invoice has been settled whether or not
 * that stamp ever landed. Treating a missing stamp as a change made every
 * re-upload of an old invoice look like a list of discrepancies.
 *
 * A blank incoming field is not a change either. The invoice states some
 * fields and not others, and "" never overwrites a value the ledger holds
 * further down, so it must not count as a difference here.
 */
function settlesNothing(held: Ticket, incoming: Ticket): boolean {
  const near = (a = 0, b = 0) => Math.abs(a - b) < 0.011;
  if (!near(held.amount, incoming.amount)) return false;
  if (!near(held.commission ?? 0, incoming.commission ?? 0)) return false;
  if (incoming.totalDoc && !near(held.totalDoc ?? 0, incoming.totalDoc)) return false;
  if (incoming.date && (held.date || '') !== incoming.date) return false;
  if (incoming.status && (held.status || '') !== incoming.status) return false;
  // Same number, different bucket. Left out, a vendor correcting the currency
  // of a figure was reported as a row with nothing to do.
  if (incoming.currency && (held.currency || '') !== incoming.currency) return false;
  // Cash or card, newly stated: the row has something to learn.
  if (incoming.fop && (held.fop || '') !== incoming.fop) return false;
  return true;
}

/** Does the incoming row carry detail the held one lacks? */
function enrichesRow(t: Ticket, held: Ticket): boolean {
  const adds = (incoming?: string, h?: string) => !!incoming?.trim() && !h?.trim();
  return adds(t.route, held.route) ||
    adds(t.passengerName, held.passengerName) ||
    adds(t.pnr, held.pnr) ||
    adds(t.reqNum, held.reqNum) ||
    (!!t.fop && t.fop !== held.fop);
}

/** Two dates no more than `days` apart; a missing date does not rule it out. */
function withinDays(a: string | undefined, b: string | undefined, days: number): boolean {
  const pa = Date.parse((a || '').slice(0, 10)), pb = Date.parse((b || '').slice(0, 10));
  if (Number.isNaN(pa) || Number.isNaN(pb)) return true;
  return Math.abs(pa - pb) / 86_400_000 <= days;
}

/** A row held that an invoice carries with every figure the same. */
export interface InvoiceConfirmed { id: string; ticketNo: string; channel: string }

export function detectDuplicatesAgainstExisting(
  newTickets: Ticket[],
  existingTickets: Ticket[]
): { fresh: Ticket[]; updates: Ticket[]; duplicates: Ticket[]; settlements: Ticket[]; confirmed: InvoiceConfirmed[] } {
  const existingKeys = new Set(existingTickets.map(t => dupKey(t)));
  // Keyed on ticket AND vendor, never the ticket alone.
  //
  // Ticket numbers are stored as the bare serial now, so the portal row and
  // its BSP invoice line finally carry the SAME number — that is the whole
  // point of the normalisation, and it is what lets reconciliation pair them.
  // But this map decides whether an incoming row is new, and a ticket-only key
  // would answer "already have it" for the settlement row of a document the
  // portal reported first. The BSP line would then be dropped as a duplicate
  // (losing the commission and the payable, which only the invoice states) or
  // pushed as an update onto the portal row's id, overwriting it.
  //
  // A vendor-scoped key keeps both records: the same document seen through two
  // channels is two rows, one per vendor, exactly as the ledger needs it —
  // while a re-upload of the SAME report still dedupes, because that row
  // matches on vendor too.
  // Direction is part of the key, not just the vendor. A document usually has
  // both an issue and a refund under the same vendor, and a key without it
  // keeps only whichever came last — so an incoming refund could be compared
  // against the sale it reverses, and vice versa.
  const vendorKey = (t: Ticket) =>
    `${t.ticketNo.trim().toUpperCase()}|${(t.source || '').trim().toLowerCase()}|${t.amount < 0 ? 'CR' : 'DR'}`;
  /* Every row under the key, not the last one: a booking reference can carry
     two sales (EKER1I, 5 Sep and 6 Nov), and the incoming row is held
     against the one that is the same transaction, or against none. */
  const existingByTicket = new Map<string, Ticket[]>();
  for (const t of existingTickets) {
    const k = vendorKey(t);
    existingByTicket.set(k, [...(existingByTicket.get(k) ?? []), t]);
  }

  // The same DOCUMENT, whoever reported it. Used to spot the invoice line for
  // a ticket the portal already recorded. Indexed with and without the airline
  // so a row missing its airline code still finds its counterpart.
  const existingByDoc = new Map<string, Ticket>();
  for (const t of existingTickets) {
    existingByDoc.set(documentKey(t, true), t);
    const bare = documentKey(t, false);
    if (!existingByDoc.has(bare)) existingByDoc.set(bare, t);
  }
  const findDocument = (t: Ticket): Ticket | undefined => {
    const exact = existingByDoc.get(documentKey(t, true));
    if (exact) return exact;
    const bare = existingByDoc.get(documentKey(t, false));
    if (!bare) return undefined;
    // The serial-only fallback exists for rows that never learned their
    // airline. It must not reach across two airlines that DID state one and
    // disagree — airline + serial is what makes a document unique, and two
    // carriers can legitimately issue the same serial.
    const incoming = (t.airlineCode || '').trim();
    const held     = (bare.airlineCode || '').trim();
    if (incoming && held && incoming !== held) return undefined;
    return bare;
  };

  const fresh:       Ticket[] = [];
  const updates:     Ticket[] = [];
  const duplicates:  Ticket[] = [];
  const settlements: Ticket[] = [];
  /* Nothing to show and nothing to correct, but something to remember: the
     invoice has spoken for this row. Left unsaid, "settled is final" never
     protected exactly the rows that were right - the report was still free
     to move the date and commission of 40 rows of the last three invoices
     (24 Dec 2026). The preview keeps calling them already held. */
  const confirmed: InvoiceConfirmed[] = [];
  const confirm = (h: Ticket, t: Ticket) => {
    if (t.channel && !h.channel && !confirmed.some(c => c.id === h.id)) confirmed.push({ id: h.id, ticketNo: h.ticketNo, channel: t.channel });
  };

  newTickets.forEach(t => {
    const status   = (t.status || '').toUpperCase();
    const key      = dupKey(t);
    const held = (existingByTicket.get(vendorKey(t)) ?? []).filter(e => sameBookingTransaction(e, t));
    const existing = held[held.length - 1];

    // A refund is a document in its own right and gets the same treatment as a
    // sale: its invoice line settles it, a re-report fills in what is missing,
    // and it is never confused with the issue it reverses. Both the vendor key
    // and the document key carry direction, so a credit only ever meets
    // another credit. The status-scoped fallback for these rows comes after
    // the document checks, further down.

    // ── The weekly invoice for a ticket the portal already reported ──
    //
    // The agency issues on a portal and uploads it daily to see what is
    // running; at the end of the week BSP invoices the same documents. Those
    // are ONE sale, so keeping both rows would double the money — 25 documents
    // in this ledger were counting 454,371.30 for 229,860.00 of real sales.
    //
    // The invoice supersedes: it alone states the commission and the balance
    // actually payable. So it does not become a row of its own, it updates the
    // document already there — one row per document, with the settled figures
    // on it. The vendor stays the issuing portal, so the ticket is still
    // visibly a Turkish sale, with the channel recording that it settled
    // through BSP.
    if (!existing && isSettlementSource(t.source)) {
      const doc = findDocument(t);
      if (doc && !isSettlementSource(doc.source)) {
        // A sales report (no channel) for a portal row the invoice already
        // settled: the invoice's figures are final, nothing moves.
        if (!t.channel && doc.channel) { duplicates.push(asHeld(t, doc)); return; }
        // Already settled once. Re-uploading the same invoice would otherwise
        // list it again under "settled from invoice" with every figure
        // identical, which reads as a discrepancy the file does not contain —
        // and the whole point of opening an invoice twice is to find out
        // whether anything moved.
        if (settlesNothing(doc, t)) { confirm(doc, t); duplicates.push(asHeld(t, doc)); return; }
        settlements.push({
          ...doc,                                   // keep vendor, pax, PNR, route
          amount:     t.amount,                     // net payable — the invoice's figure
          commission: t.commission,
          totalDoc:   t.totalDoc || doc.totalDoc,
          date:       t.date || doc.date,
          status:     t.status || doc.status,
          channel:    t.channel || 'BSP',
          fop:        t.fop || doc.fop,
          serial:     t.serial ?? doc.serial,
          // The portal usually carries the req number and the invoice does not.
          reqNum:     doc.reqNum?.trim() ? doc.reqNum : t.reqNum,
          route:         doc.route?.trim()         ? doc.route         : t.route,
          passengerName: doc.passengerName?.trim() ? doc.passengerName : t.passengerName,
        });
        return;
      }
    }

    // ── The weekly invoice for a document the SALES REPORT already recorded ──
    //
    // The branch above settles a row held by a DIFFERENT vendor, so it cannot
    // see this case: the daily BSP sales report and the weekly BSP invoice
    // both arrive under the same vendor, 'IATA BSP'. The agency uploads the
    // sales report each day to watch what is running and waits for the invoice
    // to state the commission, the tickets the report did not show, and the
    // exact issue date. That is one sale reported twice, not two sales.
    //
    // Without this the invoice inserted a second row instead of settling the
    // first: five refunds were held twice, 6,763.00 of credit that never
    // happened, and they stayed invisible because one copy had no date and so
    // matched nothing.
    //
    // The channel separates the two files. The invoice parser stamps one (BSP
    // or WEBSALES-EDIS); the sales report never does. So this fires only for
    // an invoice landing on a sales-report row — re-importing either file
    // finds the channel already set and falls through to ordinary duplicate
    // detection.
    if (isSettlementSource(t.source) && t.channel && existing && !existing.channel) {
      // Same reasoning as above: the channel is missing, but if every figure
      // already agrees there is nothing to settle and saying so is noise.
      if (settlesNothing(existing, t)) { confirm(existing, t); duplicates.push(asHeld(t, existing)); return; }
      settlements.push({
        ...existing,
        amount:     t.amount,                       // the invoice's payable
        commission: t.commission,                   // stated nowhere else
        totalDoc:   t.totalDoc || existing.totalDoc,
        // The report only bounds the issue date — where it covers several days
        // it cannot say which. The invoice names the day, so it wins.
        date:       t.date || existing.date,
        status:     t.status || existing.status,
        channel:    t.channel,
        fop:        t.fop || existing.fop,
        // The sales report carries the vendor's own sequence number and the
        // PNR; the invoice carries neither. Keep what the ledger already has.
        serial:     existing.serial ?? t.serial,
        reqNum:        existing.reqNum?.trim()        ? existing.reqNum        : t.reqNum,
        pnr:           existing.pnr?.trim()           ? existing.pnr           : t.pnr,
        route:         existing.route?.trim()         ? existing.route         : t.route,
        passengerName: existing.passengerName?.trim() ? existing.passengerName : t.passengerName,
      });
      return;
    }

    // ── The sales report arriving AFTER the invoice settled the document ──
    //
    // The same pair the other way round. The invoice came first, so the row
    // held carries the invoice's channel and figures; the report now describes
    // the same document with its own rounding (2,242.00 for 2,242.50), no
    // commission for some carriers, and its own date. None of that is a second
    // credit. Without this the refund branch below compared payables, found
    // them a few fils apart and inserted the document again: three refunds held
    // twice, 12,049.00 AED of credit that never happened (14 Dec 2026).
    //
    // Once settled from the invoice, the row is final: a sales report, however
    // old or new, changes nothing on it - not the date, not the commission, not
    // the payable, not even a blank field (the user's rule, 14 Dec 2026). It is
    // shown as already held and saved nowhere. A credit is held only within a
    // month of the settled one, so a genuine second refund on the same
    // document, months apart, still arrives; a sale has no such second.
    const settledHeld = [...held].reverse().find(h => !!h.channel);
    if (isSettlementSource(t.source) && !t.channel && settledHeld
        && (t.amount >= 0 || withinDays(settledHeld.date, t.date, 31))) {
      duplicates.push(asHeld(t, settledHeld));
      return;
    }

    // The mirror image: a portal report arriving for a document the invoice
    // already settled. The money on the settled row is the better figure, so
    // the portal row is not added — it may still contribute a req number.
    if (!existing && !isSettlementSource(t.source)) {
      const doc = findDocument(t);
      if (doc && isSettlementSource(doc.source)) {
        if (t.reqNum && !doc.reqNum?.trim()) updates.push(asUpdate(t, doc));
        else duplicates.push(asHeld(t, doc));
        return;
      }
    }

    // Same ticket appeared more than once WITHIN this import batch itself
    // (detectDuplicates() already flagged every occurrence after the first).
    // Without this check, two copies of the same ticket in one uploaded file
    // both land in `fresh` on a first-time import — neither exists in the DB
    // yet, so the against-existing check below never catches it — and the
    // "DUP" badge shown in the preview would be cosmetic only.
    if (t.isDuplicate) { duplicates.push(t); return; }

    // ── The same document, re-reported with a commission the ledger lacks ──
    //
    // A vendor's newer export can state things its older one did not. Turkish's
    // agency sales report gives the discount — the agency's earning, and the
    // same figure BSP invoices as commission — where the older export gave only
    // the gross. Re-uploading such a document matched on nothing (the payable
    // differs BY the commission) and was discarded as a duplicate, so the
    // commission it was carrying never reached the ledger.
    //
    // The guard is that the GROSS FARE must already agree. That is what makes
    // this safe: the two sides are demonstrably the same sale at the same
    // price, and the only thing changing is a commission recorded as zero
    // being replaced by one the vendor has now stated. A row whose fare
    // disagrees is a real conflict and still falls through to be reported.
    if (existing
        && Math.abs(money(t.commission) ) > 0.005
        && Math.abs(money(existing.commission)) <= 0.005
        && !differs(t.totalDoc, existing.totalDoc)) {
      settlements.push({
        ...existing,
        amount:     t.amount,
        commission: t.commission,
        totalDoc:   t.totalDoc || existing.totalDoc,
        date:       t.date || existing.date,
        status:     t.status || existing.status,
        channel:    t.channel ?? existing.channel,
        fop:        t.fop || existing.fop,
        serial:     t.serial ?? existing.serial,
        reqNum:     existing.reqNum?.trim() ? existing.reqNum : t.reqNum,
        // Fill in only what the ledger is missing. The newer export carries
        // the route and the passenger name that the older one left blank; a
        // value already recorded is never replaced.
        route:         existing.route?.trim()         ? existing.route         : t.route,
        passengerName: existing.passengerName?.trim() ? existing.passengerName : t.passengerName,
      });
      return;
    }

    // A row whose money already agrees can still be carrying detail the ledger
    // does not have. Turkish's older export had no passenger or route column at
    // all, so 43 tickets sit there with both blank while the newer report
    // states them. Treating that as "nothing to do" would keep the ledger
    // emptier than the file it was just given.
    const enriches = existing && enrichesRow(t, existing);

    // REFUND / FUND / ADM / ACM. dupKey() gives these a status-scoped format
    // (no source or pnr) so they can never collide with an ISSUE on the same
    // document, and they still need to dedupe against a previously saved copy
    // of this exact refund — otherwise every re-import inserts it again.
    //
    // Matching on the exact key alone is not enough here, though: two sources
    // can date the same refund differently (BSP recorded one on 26 Aug that
    // Turkish's own report dates 28 Aug), and dupKey includes the date. So a
    // credit already held for this document, in this direction, at this
    // amount, is the same credit whatever day each side wrote down.
    //
    // The amount is what came back, and the two reports do not state it the
    // same way: the BSP sales report gives -3,340.00 and no commission, our
    // row has the invoice's -3,303.60 and the 36.40 it took back. The fare is
    // one, so an old sales report opened again added 21 refunds a second time
    // (found 24 Dec 2026, before it happened). The same fare within a month is
    // the same credit; months apart it may be a second one, and still arrives.
    if (NON_ISSUE_STATUSES.has(status)) {
      const gross = (x: Ticket) => Math.abs(money(x.totalDoc)) || Math.abs(money(x.amount)) + Math.abs(money(x.commission));
      const same = held.filter(h => (h.status || '').toUpperCase() === status);
      const credit = same.find(h => !differs(Math.abs(h.amount), Math.abs(t.amount)))
        ?? same.find(h => gross(t) > 0.005 && !differs(gross(h), gross(t))
          && (!money(h.commission) || !money(t.commission)) && withinDays(h.date, t.date, 31));
      if (existingKeys.has(key) || credit) {
        const h = credit ?? existing;
        if (h && enrichesRow(t, h)) updates.push(asUpdate(t, h));
        else duplicates.push(asHeld(t, h));
      } else {
        fresh.push(t);
      }
      return;
    }

    if (existingKeys.has(key)) {
      if (existing && enriches) {
        updates.push(asUpdate(t, existing));
      } else {
        duplicates.push(asHeld(t, existing));
      }
    } else if (!existing) {
      fresh.push(t);
    } else if (enriches) {
      updates.push(asUpdate(t, existing));
    } else if (t.reqNum && existing.reqNum && t.reqNum !== existing.reqNum) {
      updates.push(asUpdate(t, existing));
    } else {
      duplicates.push(asHeld(t, existing));
    }
  });

  return { fresh, updates, duplicates, settlements, confirmed };
}

/**
 * A request the import took from the team's Airtable (not from the file)
 * fills a gap only: on a ticket already filed, the held request stays and
 * the change is the bell's to raise. In place, on `updates`.
 */
export function keepHeldRequests(updates: Ticket[], fromAirtable: Set<string>): void {
  for (const u of updates) {
    const was = (u.changes ?? []).find(c => c.field === 'Req num');
    if (!was?.from || !fromAirtable.has(u.ticketNo)) continue;
    u.reqNum = was.from;
    u.changes = (u.changes ?? []).filter(c => c !== was);
  }
}

/**
 * Fold a saved import into the list already on screen.
 *
 * Each group is applied EXACTLY as TicketService.saveImport() writes it, so
 * the local list says what the database says: fresh rows are added whole,
 * `updates` touch only the req number and serial (that save path patches
 * nothing else, by design), and settlements carry the invoice's money onto the
 * row already there.
 *
 * Pure, so the merge can be exercised without React — the hook only wraps it.
 */
export function mergeImported(
  prev:        Ticket[],
  fresh:       Ticket[],
  updates:     Ticket[] = [],
  settlements: Ticket[] = [],
  confirmed:   InvoiceConfirmed[] = [],
): Ticket[] {
  const byId = new Map<string, Ticket>(prev.map(t => [t.id, t] as [string, Ticket]));

  for (const u of updates) {
    const cur = byId.get(u.id);
    // Fill-only, never blank — the same rule the save path applies.
    if (cur) byId.set(u.id, {
      ...cur,
      reqNum:        u.reqNum?.trim()        ? u.reqNum        : cur.reqNum,
      serial:        u.serial ?? cur.serial,
      route:         u.route?.trim()         ? u.route         : cur.route,
      passengerName: u.passengerName?.trim() ? u.passengerName : cur.passengerName,
      pnr:           u.pnr?.trim()           ? u.pnr           : cur.pnr,
      fop:           u.fop?.trim()           ? u.fop           : cur.fop,
    });
  }

  for (const s of settlements) {
    const cur = byId.get(s.id);
    if (cur) byId.set(s.id, {
      ...cur,
      amount:     s.amount,
      commission: s.commission,
      totalDoc:   s.totalDoc,
      date:       s.date,
      status:     s.status,
      channel:    s.channel ?? 'BSP',
      reqNum:     s.reqNum,
      serial:     s.serial ?? cur.serial,
      route:         s.route         || cur.route,
      passengerName: s.passengerName || cur.passengerName,
      fop:           s.fop           || cur.fop,
    });
  }

  for (const c of confirmed) {
    const cur = byId.get(c.id);
    if (cur && !cur.channel) byId.set(c.id, { ...cur, channel: c.channel });
  }

  for (const f of fresh) byId.set(f.id, f);

  return [...byId.values()];
}

/* ─────────────────────────────────────────────
   RECONCILIATION CLASSIFICATION

   Used for DISPLAY ONLY — the save path still runs through
   detectDuplicatesAgainstExisting above, unchanged. This exists so the
   import preview can explain *why* a row differs rather than just marking
   it a duplicate, which is what a settlement invoice needs: an invoice line
   whose only difference is commission is not a conflict, it is money the
   ledger has not captured yet.
───────────────────────────────────────────── */
export type ReconClass =
  | 'NEW'                 // not in the system at all
  | 'EXACT_MATCH'         // fare, commission and payable all agree
  | 'COMMISSION_MISSING'  // invoice charges commission the ledger does not have
  | 'COMMISSION_DIFF'     // both have commission, amounts differ
  | 'FARE_DIFF'           // the gross fare itself disagrees
  | 'PAYABLE_DIFF'        // payable differs for some other reason
  | 'CURRENCY_DIFF'       // the same figure, counted in another currency
  | 'DATE_DIFF'           // same money, different transaction date
  | 'CHANNEL_DIFF'        // same document settled under another channel
  | 'DUPLICATE';          // already present, identical

export interface ClassifiedRow {
  ticket:   Ticket;
  existing?: Ticket;
  cls:      ReconClass;
  /** invoice minus system, per value. Positive = invoice is higher. */
  delta:    { fare: number; commission: number; payable: number };
}

const money = (n: number | undefined) => Math.round((n ?? 0) * 100) / 100;
const differs = (a: number | undefined, b: number | undefined) => Math.abs(money(a) - money(b)) > 0.005;

/**
 * Compare incoming rows against what the system already holds and say what
 * kind of difference each one is.
 *
 * A row is NOT a mismatch merely because fare !== payable — that gap is the
 * commission and is expected on every commissionable ticket.
 */
export function classifyAgainstExisting(
  incoming: Ticket[],
  existing: Ticket[],
): ClassifiedRow[] {
  const byTicket = new Map<string, Ticket[]>();
  for (const t of existing) {
    const k = t.ticketNo.trim().toUpperCase();
    const list = byTicket.get(k);
    if (list) list.push(t); else byTicket.set(k, [t]);
  }

  return incoming.map(t => {
    const key = t.ticketNo.trim().toUpperCase();
    const sameDoc = byTicket.get(key) ?? [];
    // Match within the same direction of money: a refund must not be compared
    // against the original issue of the same document number.
    //
    // There is deliberately no fallback to "any row on this document". A
    // refund that the ledger has not seen before has nothing to be compared
    // WITH, and pairing it with the issue it reverses reported a fare
    // difference on every single refund — the two are supposed to differ, so
    // the finding carried no information and buried the ones that did. With no
    // counterpart the row is simply NEW, which is what it is.
    const wantNegative = t.amount < 0;
    const match = sameDoc.find(e => (e.amount < 0) === wantNegative);

    const delta = {
      fare:       money((t.totalDoc ?? 0) - (match?.totalDoc ?? 0)),
      commission: money((t.commission ?? 0) - (match?.commission ?? 0)),
      payable:    money(t.amount - (match?.amount ?? 0)),
    };

    if (!match) return { ticket: t, cls: 'NEW' as ReconClass, delta };

    const commissionOnInvoice = Math.abs(money(t.commission)) > 0.005;
    const commissionInSystem  = Math.abs(money(match.commission)) > 0.005;

    let cls: ReconClass;
    if (commissionOnInvoice && !commissionInSystem)      cls = 'COMMISSION_MISSING';
    else if (differs(t.commission, match.commission))    cls = 'COMMISSION_DIFF';
    else if (differs(t.totalDoc, match.totalDoc))        cls = 'FARE_DIFF';
    else if (differs(t.amount, match.amount))            cls = 'PAYABLE_DIFF';
    // Ranked above channel and date because it is the quietest of the lot:
    // every figure on the row reads correctly and only the bucket they are
    // counted in is wrong, so nothing looks amiss until a balance is totalled.
    else if (t.currency && match.currency && t.currency !== match.currency)
                                                         cls = 'CURRENCY_DIFF';
    else if ((t.source || '') !== (match.source || ''))  cls = 'CHANNEL_DIFF';
    else if (t.date && match.date && t.date !== match.date) cls = 'DATE_DIFF';
    else if (t.isDuplicate)                              cls = 'DUPLICATE';
    else                                                 cls = 'EXACT_MATCH';

    return { ticket: t, existing: match, cls, delta };
  });
}

export const RECON_LABEL: Record<ReconClass, string> = {
  NEW:                'New',
  EXACT_MATCH:        'Match',
  COMMISSION_MISSING: 'Commission Missing',
  COMMISSION_DIFF:    'Commission Differs',
  FARE_DIFF:          'Fare Differs',
  PAYABLE_DIFF:       'Payable Differs',
  CURRENCY_DIFF:      'Currency Differs',
  DATE_DIFF:          'Date Differs',
  CHANNEL_DIFF:       'Channel Differs',
  DUPLICATE:          'Duplicate',
};

/* ─────────────────────────────────────────────
   FILE READING — CSV/TXT as plain text, XLSX via SheetJS → CSV,
   PDF via its own text layer → one CSV field per visual row
───────────────────────────────────────────── */
export function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    if (file.name.match(/\.(csv|txt)$/i)) {
      reader.onload  = e => resolve(e.target?.result as string || '');
      reader.onerror = reject;
      reader.readAsText(file);
    } else if (file.name.match(/\.pdf$/i)) {
      // A PDF row is free text, not delimited columns, so the row's text goes
      // into ONE quoted CSV field — commas inside "4,080.00" would otherwise
      // be read as column breaks and shred every amount. A second field
      // carries the row's runs with their x positions, because a table's
      // columns cannot be recovered from token order alone: on a BSP invoice,
      // Standard and Supplementary Commission are told apart only by where
      // they sit on the page.
      reader.onload = async e => {
        try {
          const rows = await extractPdfRows(e.target?.result as ArrayBuffer);
          resolve(pdfRowsToCsv(rows));
        } catch (err) {
          reject(err instanceof Error ? err : new Error('Failed to read PDF'));
        }
      };
      reader.onerror = reject;
      reader.readAsArrayBuffer(file);
    } else {
      reader.onload  = async e => {
        try {
          // Fetched here rather than imported at the top of the file. This
          // module is loaded on every page load - detectDuplicates runs over
          // the ledger the moment it arrives - so a static import dragged the
          // whole spreadsheet library into the first paint of every session
          // to serve a function that only runs when a file is dropped.
          const XLSX = await import('xlsx');
          const wb = XLSX.read(e.target?.result, { type: 'array' });
          const ws = wb.Sheets[wb.SheetNames[0]];
          // rawNumbers keeps the cell's underlying value instead of the text
          // Excel happens to display. Without it a long ticket number stored
          // as a number comes through as "2.35254E+12" — identical for every
          // row — so a whole report collapses onto one ticket and the rest
          // are silently discarded as duplicates.
          resolve(XLSX.utils.sheet_to_csv(ws, { rawNumbers: true }));
        } catch { reject(new Error('Failed to read Excel file')); }
      };
      reader.onerror = reject;
      reader.readAsArrayBuffer(file);
    }
  });
}
