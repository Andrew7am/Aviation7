import { useState, useCallback, useMemo } from 'react';
import { invoiceDifferences } from '../core/helpers/portalVsInvoice';
import Papa from 'papaparse';
import { Ticket } from '../types';
import { runParser } from '../core/parsers';
import type { ExchangeEdge } from '../core/parsers/types';
import { keepHeldRequests, detectDuplicates, detectDuplicatesAgainstExisting, classifyAgainstExisting, ClassifiedRow, readFileAsText, type InvoiceConfirmed } from '../core/ImportEngine';
import { heldUnderPnr, namedByPnr } from '../core/helpers/heldUnderPnr';
import { SupportedCurrency } from '../core/helpers/resolveCurrency';
import { sourceToCurrency } from '../core/helpers/sourceCurrency';
import { isVoidRow } from '../core/helpers/normalizeStatus';
import { LearnedProfile } from '../core/ai/learnedProfile';
import { parseGrid, gridProblem } from '../core/helpers/parseGrid';
import { v4 as uuidv4 } from 'uuid';
import { TicketService } from '../services/TicketService';
import { fileUnderOriginal } from '../core/helpers/freeReissue';
import { keepOutVoided, voidedWarning, salesVoided, salesVoidedWarning } from '../core/helpers/keepOutVoided';
import { VoidTicketService } from '../services/VoidTicketService';
import { confirmationsFrom, correctionsFrom, type Confirmation, type Correction } from '../core/helpers/supplierProof';
import { AirtableService } from '../services/AirtableService';
import { requestsFor } from '../core/integrations/airtableRequests';

export interface ImportErrorEntry { row: number; raw: string; error: string }

export interface ImportPreview {
  /** Tickets whose request came from the team's Airtable, not the file. */
  reqFromAirtable?: string[];
  fresh:       Ticket[];
  updates:     Ticket[];
  duplicates:  Ticket[];
  topUps:      Ticket[];
  /** Invoice lines landing on a document the portal already recorded. They
   *  update that row's money rather than adding a second row for the sale. */
  settlements: Ticket[];
  /** Rows held whose every figure the invoice repeats: marked as settled by
   *  it, so no later sales report can move them. */
  invoiceConfirmed?: InvoiceConfirmed[];
  /** Voided documents found in the file and discarded — never saved. */
  voided:      Ticket[];
  /** Sales already in our books that this file voids: they leave the ledger. */
  voidedSales?: Ticket[];
  /** Reissues the file records — kept in their own register, not the
   *  ledger, because the zero-value ones never become ledger rows. */
  exchanges:   ExchangeEdge[];
  /** Rows we recorded from their sheet or by hand that this report carries
   *  at the same amount - confirmed by it on import. */
  confirmations?: Confirmation[];
  /** Rows from their sheet or by hand that this report carries at a
   *  different amount - put right to the report's figure on import. */
  corrections?: Correction[];
  errors:      ImportErrorEntry[];
  warnings:    string[];
  parserName:  string;
  confidence:  number;
  totalRows:   number;
  /** The vendor the FILE named, when every row agreed on one. A format shared
   *  by several vendors says which one it belongs to inside the file (a BSP
   *  sales report carries the office that ran it), and that beats the format's
   *  own name as a label. Blank when the rows name no vendor, or disagree —
   *  a genuinely multi-vendor file, where the format name is the honest one. */
  routedVendor: string;
  /** Per-row reconciliation verdict, for the preview only. The save path
   *  still goes through fresh/updates/duplicates above, unchanged. */
  classified:  ClassifiedRow[];
}

export interface ImportMeta {
  parserName: string;
  confidence: number;
  totalRows:  number;
  warnings:   number;
  errors:     ImportErrorEntry[];
  vendor:     string;
  reportName: string;
  confirmations?: Confirmation[];
  corrections?: Correction[];
  /** Sales in our books this file voids - they leave the ledger on import. */
  voidedSales?: Ticket[];
  invoiceConfirmed?: InvoiceConfirmed[];
}

/**
 * useImport — single source of truth for the import preview/validation flow.
 * Accepts userId so it can query the DB directly for dup detection — this
 * avoids the race condition where the in-memory ticket list hasn't finished
 * loading yet when the user runs a preview.
 */
export function useImport(userId: string) {
  const [preview,   setPreview]   = useState<ImportPreview | null>(null);
  const [loading,   setLoading]   = useState(false);
  const [inputText, setInputText] = useState('');

  const svc = useMemo(() => new TicketService(userId), [userId]);

  const runValidation = useCallback(async (
    text:            string,
    defaultSource?:  string,
    defaultCurrency: SupportedCurrency = 'SAR',
    reportName?:     string,
    learnedProfiles: LearnedProfile[] = []
  ) => {
    if (!text.trim()) {
      setPreview({
        fresh: [], updates: [], duplicates: [], topUps: [], settlements: [], voided: [], exchanges: [],
        errors: [{ row: 0, raw: '', error: 'Please enter some data.' }],
        warnings: [], parserName: '', confidence: 0, totalRows: 0, routedVendor: '',
        // Every other preview carries this, and the screen maps over it
        // without asking. Left out here, an empty submit made the next
        // render read a property of undefined and take the page with it.
        classified: [],
      });
      return;
    }
    setLoading(true);

    try {
      // Columns first. A paste whose columns cannot be told apart is refused
      // here rather than handed on: the parsers would find none of their
      // columns, build a row out of the whole line, and present it as an
      // ordinary ticket ready to import.
      const grid = parseGrid(text);
      const problem = gridProblem(grid);
      if (problem) {
        setPreview({
          fresh: [], updates: [], duplicates: [], topUps: [], settlements: [], voided: [], exchanges: [],
          errors: [{ row: 0, raw: text.split('\n')[0]?.slice(0, 120) ?? '', error: problem }],
          warnings: [], parserName: '', confidence: 0, totalRows: 0, routedVendor: '',
          classified: [],
        });
        setLoading(false);
        return;
      }
      const allRows = grid.rows;
      const { rows, errors, warnings, parserName, confidence, exchanges = [] } = runParser(
        allRows, defaultSource, defaultCurrency, reportName, learnedProfiles
      );

      // What the file itself said the vendor was, when it said so at all and
      // every row agreed. A BSP sales report pulled from the Riyadh office is
      // NSA's rather than IATA's, and the label an auditor reads months later
      // should say so — "IATA BSP" on a file of NSA tickets is a lie the
      // format's name tells by default.
      const named = new Set(rows.map(r => r.source).filter(Boolean) as string[]);
      const routedVendor = named.size === 1 ? [...named][0] : '';

      const rawTickets: Ticket[] = rows.map(r => ({
        id:              uuidv4(),
        ticketNo:        r.ticketNo,
        pnr:             r.pnr || '',
        passengerName:   r.passengerName || '',
        airlineCode:     r.airlineCode || '',
        route:           r.route || '',
        // A row may name its own vendor (a multi-vendor re-import); only
        // fall back to the single source picked in the UI when it doesn't.
        source:          r.source || defaultSource || parserName,
        date:            r.date,
        amount:          r.amount,
        totalDoc:        r.totalDoc || Math.abs(r.amount),
        commission:      r.commission || 0,
        reqNum:          r.reqNum,
        vendorReference: r.vendorReference || '',
        status:          r.status,
        // A file that names no currency is in its vendor's: IATA's Dubai office
        // bills in dirhams whatever the import screen was left on.
        currency:        r.currencyUnstated ? sourceToCurrency(r.source || defaultSource || parserName) as typeof r.currency : r.currency,
        serial:          r.serial,
        // A reissue at no charge is a ticket at 0, marked so it can be filed
        // under the one it replaces and shown as what it is.
        transactionType: (r.reissueOf || r.freeReissue) && !r.amount ? 'REISSUE' : r.status,
        closed:          r.closed ?? false,
        channel:         r.channel,
        ...(r.fop ? { fop: r.fop } : {}),
        cabinClass:      r.cabinClass,
        cabinRaw:        r.cabinRaw,
        relatedTicket:   r.relatedTicket,
        // A row that names its own vendor came from that vendor's report:
        // RTS Dubai's copy is the very same page as Ibtekar's, and the
        // vendor picked on the screen is not proof of which one it was.
        reportName:      r.source || reportName || defaultSource || routedVendor || parserName,
        importTime:      new Date().toISOString(),
        isDuplicate:     false,
        userId:          'temp',
      }));

      /* A supplier report carries no request; the team's Airtable does. Each
         ticket without one takes theirs here, before the preview - by its
         number, or failing that by its booking - so it is imported filed
         rather than landing in Needs Action. */
      const filledFromAirtable = new Set<string>();
      const needReq = rawTickets.filter(t => !t.reqNum && t.status !== 'FUND');
      if (needReq.length) {
        try {
          const sources = await new AirtableService().reqSources();
          for (const f of requestsFor(needReq.map(t => ({ id: t.id, ticketNo: t.ticketNo, pnr: t.pnr || '', source: t.source, status: t.status || '', date: t.date })), sources)) {
            const t = rawTickets.find(x => x.id === f.id);
            if (t) { t.reqNum = f.req; filledFromAirtable.add(t.ticketNo); }
          }
        } catch (e) { console.error('requests from Airtable', e); }
      }
      /* A sales report pulled for several days gives no day per ticket: every
         row took the first. A sale the team logged inside that range takes
         the team's day - the BSP invoice settles the exact one later. */
      const ranged = rows.map((r, i) => ({ r, t: rawTickets[i] })).filter(x => x.r.dateRange && x.t.amount >= 0);
      let redated = 0;
      if (ranged.length) {
        try {
          const days = await new AirtableService().issuedDays(ranged.map(x => x.t.ticketNo));
          for (const { r, t } of ranged) {
            const d = days.get(t.ticketNo);
            if (d && d >= r.dateRange!.from && d <= r.dateRange!.to && d !== t.date) { t.date = d; redated++; }
          }
        } catch (e) { console.error('issue days from Airtable', e); }
      }
      if (ranged.length) warnings.push(redated
        ? `${redated} of ${ranged.length} sales took their issue day from the team's sheet; the report gave only a range.`
        : `The report gives only a range: ${ranged.length} sales are dated its first day until the BSP invoice names theirs.`);

      const reqWarnings = filledFromAirtable.size
        ? [`${filledFromAirtable.size} ticket(s) took their request from the team's Airtable.`] : [];

      const topUps   = rawTickets.filter(t => t.status === 'FUND');

      // Voided documents are dropped, not stored. VOID covers the vendors'
      // cancellation vocabulary — VOID / CANN / CANX / CANCEL / RFNX — and
      // every one of them settles at zero, so the row carries no money and no
      // obligation; keeping them only pads the ticket count and the "not
      // closed" list with documents nobody has to act on. They are counted in
      // the preview so the import still says what it found and discarded.
      const voided   = rawTickets.filter(t => t.status !== 'FUND' && isVoidRow(t));
      const keepable = rawTickets.filter(t => t.status !== 'FUND' && !isVoidRow(t));
      const realTkts = detectDuplicates(keepable);

      // Query DB for only the ticket numbers in this batch — always fresh,
      // no dependency on the in-memory list that may not have loaded yet.
      const batchTicketNos = keepable.map(t => t.ticketNo);
      const existingFromDB = await svc.fetchByTicketNos(batchTicketNos);

      const dup = detectDuplicatesAgainstExisting(realTkts, existingFromDB);
      /* A sale typed by hand under its ticket number, which the portal's own
         report calls by its PNR: the same sale, not a second one. */
      const byPnr = dup.fresh.filter(t => namedByPnr(t) && !existingFromDB.some(e => e.ticketNo === t.ticketNo));
      const underPnr = byPnr.length
        ? heldUnderPnr(byPnr, await svc.fetchByPnrs([...new Set(byPnr.map(t => t.pnr))])) : new Map<string, Ticket>();
      if (underPnr.size) {
        dup.duplicates.push(...dup.fresh.filter(t => underPnr.has(t.id)).map(t => ({ ...t, isDuplicate: true, reqNum: underPnr.get(t.id)!.reqNum || t.reqNum })));
        dup.fresh = dup.fresh.filter(t => !underPnr.has(t.id));
        warnings.push(`${underPnr.size} booking(s) are already in the books under their ticket number and were not added again: `
          + [...underPnr.values()].map(h => `${h.pnr} = ${h.ticketNo}`).join(', ') + '.');
      }
      /* A request taken from the team's Airtable only fills a gap. On a ticket
         we already file somewhere it is the team's opinion, and a change of it
         is the bell's to raise, never an import's to apply (30 Nov 2026: a
         TJQ put 28 tickets back from UAEVP858 to UAEVP771 that way). */
      keepHeldRequests(dup.updates, filledFromAirtable);
      const { updates, duplicates, settlements } = dup;
      /* A reissue at no charge goes in under the ticket it replaces - its
         request, PNR and passenger - looked up in the books, or earlier in
         this same file when the original is new too. */
      const replacedNos = exchanges.map(e => e.replacedTicket).filter(Boolean);
      const originals = replacedNos.length && dup.fresh.some(t => t.transactionType === 'REISSUE')
        ? await svc.fetchByTicketNos(replacedNos) : [];
      // A report that names no replaced ticket (RTS) is filed by PNR instead.
      const pnrs = [...new Set(dup.fresh.filter(t => t.transactionType === 'REISSUE' && t.pnr).map(t => t.pnr))];
      if (pnrs.length) originals.push(...await svc.fetchByPnrs(pnrs));
      const filed = fileUnderOriginal(dup.fresh, [...existingFromDB, ...originals], exchanges);
      // A document in our Voids register is not sold again by a later report.
      const voidedHere = filed.length ? await new VoidTicketService(userId).voidedAmong(filed.map(t => t.ticketNo)) : [];
      // ...and a sale already in our books that this file voids leaves them.
      const voidedSales = voided.length
        ? salesVoided(voided.map(v => ({ ticketNo: v.ticketNo, source: v.source })), await svc.fetchByTicketNos(voided.map(v => v.ticketNo)))
        : [];
      const { kept: fresh, out: keptOutVoided } = keepOutVoided(filed, voidedHere);
      const classified = classifyAgainstExisting(realTkts, existingFromDB);

      /**
       * Dates that cannot be true, said before the import is confirmed.
       *
       * parseDate deliberately keeps whatever the vendor wrote rather than
       * inventing a replacement, which is right — but nothing then pointed at
       * the result. Two Ibtekar tickets sat in the ledger dated 1970-01-01 and
       * 2070-01-01 for months, out of reach of every period filter and sitting
       * at either end of the month picker, until someone happened to open that
       * dropdown and notice.
       *
       * A warning rather than a rejection: the row is real and its money is
       * real, and the vendor is the one who has to correct the date.
       */
      const YEAR = new Date().getFullYear();
      const odd = keepable.filter(t => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(t.date || '')) return false;
        const y = Number(t.date.slice(0, 4));
        return y < YEAR - 3 || y > YEAR + 1;
      });
      const dateWarnings = odd.length
        ? [`${odd.length} row(s) carry a date that cannot be right — ` +
           `${[...new Set(odd.map(t => t.date))].slice(0, 4).join(', ')}` +
           `${new Set(odd.map(t => t.date)).size > 4 ? ' and more' : ''}. ` +
           `They will import with the date the report gave them; check it with the vendor.`]
        : [];

      /* What this report says about rows we recorded from their sheet or by
         hand: the same amount confirms them; a different one is said here,
         before the import, because one of the two records is wrong. */
      const proofBy = routedVendor || reportName || parserName;
      const proof = confirmationsFrom(realTkts, existingFromDB, proofBy);
      const fix = correctionsFrom(proof.differ, proofBy);
      const proofWarnings = [
        ...fix.correct.map(c =>
          `${c.ticketNo}: recorded ${c.was.amount} from their sheet or by hand; this report says ${c.amount} -`
          + ' it will be corrected to the report\'s figure.'),
        ...fix.ask.map(d =>
          `${d.ours.ticketNo}: we recorded ${d.ours.amount} ${d.ours.currency} from ${d.ours.reportName || 'their sheet'};`
          + ` this report says ${d.report.amount} ${d.report.currency}. Not changed - check which is right.`),
      ];
      proofWarnings.push(...invoiceDifferences(realTkts, existingFromDB).map(d =>
        `${d.ticketNo}: this report says ${d.reported.toFixed(2)} ${d.currency}; the IATA invoice charged ${d.invoiced.toFixed(2)}`
        + ` (${d.apart > 0 ? '+' : '−'}${Math.abs(d.apart).toFixed(2)}). Our books keep the invoice - ask the airline.`));
      if (proof.confirm.length)
        proofWarnings.unshift(`${proof.confirm.length} row(s) recorded from their sheet or by hand are carried by this`
          + ' report at the same amount and will be marked confirmed.');

      setPreview({
        fresh, updates, duplicates, topUps, settlements, voided, exchanges, voidedSales,
        invoiceConfirmed: dup.confirmed,
        confirmations: proof.confirm,
        corrections: fix.correct,
        reqFromAirtable: [...filledFromAirtable],
        classified,
        errors: errors.map((e, i) => ({ row: i, raw: e, error: e })),
        warnings: [...(voidedSales.length ? [salesVoidedWarning(voidedSales)] : []),
           ...(keptOutVoided.length ? [voidedWarning(keptOutVoided)] : []), ...reqWarnings, ...proofWarnings, ...dateWarnings,
           ...warnings.filter(w => !/Missing Req Num/i.test(w) || ![...filledFromAirtable].some(tk => w.includes(tk)))], parserName, confidence, routedVendor,
        totalRows: allRows.length,
      });
    } finally {
      setLoading(false);
    }
  }, [svc, userId]);

  const clear = useCallback(() => {
    setPreview(null);
    setInputText('');
  }, []);

  /** Build the meta object handleImport needs, once the user confirms */
  const buildMeta = useCallback((defaultSource: string): ImportMeta | null => {
    if (!preview) return null;
    // The file's own statement of its vendor wins over the screen's choice.
    const vendor = preview.routedVendor
      || (defaultSource === 'Auto-detect' ? preview.parserName : defaultSource);
    return {
      parserName: preview.parserName,
      confidence: preview.confidence,
      totalRows:  preview.totalRows,
      warnings:   preview.warnings.length,
      errors:     preview.errors,
      vendor,
      reportName: vendor,
      confirmations: (preview.confirmations ?? []).map(c => ({ ...c, by: vendor || c.by })),
      corrections: (preview.corrections ?? []).map(c => ({ ...c, by: vendor || c.by })),
      voidedSales: preview.voidedSales ?? [],
      invoiceConfirmed: preview.invoiceConfirmed ?? [],
    };
  }, [preview]);

  return {
    preview, loading, inputText, setInputText,
    runValidation, readFileAsText, clear, buildMeta,
  };
}
