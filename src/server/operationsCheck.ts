/**
 * Operations' page, answered on the server.
 *
 * The sheet comes up, is compared with our books here, and what goes back is
 * the sheet's own figures without the tickets priced below our cost, and how
 * many those were. An operations account is never sent which tickets they
 * were, why, or a figure of ours; the accounts that read the books are sent
 * all three, so Andrew can upload the same file and see them.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Ticket } from '../types';
import { ticketMatchKey } from '../core/helpers/ticketIdentity';
import { parseTeamSheet, teamSerials } from '../core/parsers/teamSheet';
import { reqTokensOf } from '../core/helpers/reqTokens';
import { lookUpRate } from '../core/helpers/fxLookup';
import { readOpsSheet, foreignRates, inHomeCurrency, withoutCurrency, withholdRows, operationsResult, rowDocs, rowFigure, type OpsResult, type OpsRow, type Withheld } from '../core/helpers/operationsSheet';
import { countProblems, fileProblems, requestsOn, type FileProblem, type FileProblemCount } from '../core/helpers/opsFileCheck';
import { riyadhDay } from '../core/helpers/aviationProfit';
import { READERS, type Caller } from './access';

/** Different prices taken for one ticket before it just goes to Andrew. */
export const PRICES_ALLOWED = 3;

/** Requests in one file that are checked for stray and missing tickets. Operations export one. */
export const REQUESTS_CHECKED = 12;

export interface OpsAnswer extends OpsResult {
  rows: number;
  /** The file is not the request it says it is: how many tickets say so. */
  problem?: FileProblemCount;
  /** Why the file could not be checked for that. */
  unchecked?: 'NO_REQUEST' | 'TOO_MANY';
  /** Never on an operations account's answer. */
  why?: Withheld[]; notCompared?: number; problems?: FileProblem[];
}

const chunks = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

/** Every page of a query: the API stops at 1,000 rows without saying so. */
async function all<R>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<R[]> {
  const out: R[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw new Error(error.message);
    const got = (data ?? []) as R[];
    out.push(...got);
    if (got.length < 1000) return out;
  }
}

const COLS = 'id, ticket_no, source, date, amount, commission, total_doc, req_num, pnr, status, currency, original_currency, original_amount, fx_rate, confirmed_by, report_name, passenger_name, transaction_type, related_ticket, adjustment';
const toTicket = (r: any) => ({ id: r.id, ticketNo: r.ticket_no ?? '', source: r.source ?? '', date: r.date ?? '', amount: Number(r.amount) || 0,
  commission: Number(r.commission) || 0, totalDoc: Number(r.total_doc) || 0, reqNum: r.req_num ?? '', pnr: r.pnr ?? undefined, status: r.status ?? undefined,
  currency: r.currency ?? undefined, originalCurrency: r.original_currency ?? undefined, originalAmount: r.original_amount == null ? undefined : Number(r.original_amount),
  fxRate: r.fx_rate == null ? undefined : Number(r.fx_rate), confirmedBy: r.confirmed_by ?? undefined, reportName: r.report_name ?? undefined,
  passengerName: r.passenger_name ?? undefined, transactionType: r.transaction_type ?? undefined, relatedTicket: r.related_ticket ?? undefined, adjustment: r.adjustment == null ? undefined : Number(r.adjustment) }) as unknown as Ticket;

/** Our tickets the sheet's rows could be: by document, and by booking. Only those - never the whole ledger. */
async function ourTickets(db: SupabaseClient, rows: OpsRow[]) {
  const docs = [...new Set(rows.flatMap(rowDocs).filter(d => !/^(PNR|ROW):/.test(d)))];
  const pnrs = [...new Set(rows.flatMap(r => r.pnr.split(/[|,/\s]+/)).filter(Boolean))];
  const found = new Map<string, Ticket>();
  const take = (list: any[]) => list.forEach(r => found.set(r.id, toTicket(r)));
  for (const c of chunks([...new Set([...docs, ...pnrs])], 200)) take(await all(async (a, b) => db.from('tickets').select(COLS).in('ticket_no', c).order('id').range(a, b)));
  for (const c of chunks(pnrs, 200)) take(await all(async (a, b) => db.from('tickets').select(COLS).in('pnr', c).order('id').range(a, b)));
  const voided: string[] = [];
  for (const c of chunks(docs, 200)) voided.push(...(await all<{ ticket_no: string }>(async (a, b) => db.from('void_tickets').select('ticket_no').in('ticket_no', c).order('id').range(a, b))).map(v => v.ticket_no));
  return { ledger: [...found.values()], voided };
}

/**
 * The tickets whose price keeps changing.
 *
 * A row that is on the sheet we hold is that sheet's, and always answered.
 * Any other price for a ticket of ours is counted: the team does correct a
 * price before we have their new export, but nobody corrects it a fourth time
 * - that is somebody looking for the price at which the ticket appears.
 */
async function keepsChanging(db: SupabaseClient, rows: OpsRow[], ledger: Ticket[], who: Caller): Promise<string[]> {
  const held = new Set(ledger.flatMap(t => [ticketMatchKey(t.ticketNo || ''), t.pnr ? `PNR:${t.pnr.toUpperCase()}` : '']).filter(Boolean));
  const byDoc = new Map<string, OpsRow[]>();
  for (const r of rows) for (const d of rowDocs(r)) if (held.has(d)) byDoc.set(d, [...(byDoc.get(d) ?? []), r]);
  const docs = [...byDoc.keys()];
  if (!docs.length) return [];

  const known = new Set<string>();
  const ROW = 'record_id, serials, pnr, status, net_cost, refund_amount, currency, emd:sheet_row->>"EMD Number"';
  const learn = (list: any[]) => list.forEach(r => known.add(rowFigure({ ...r, serials: r.serials ?? [], pnr: r.pnr ?? '', status: r.status ?? '', currency: r.currency ?? '',
    emd: r.emd ?? '', net_cost: r.net_cost == null ? null : Number(r.net_cost), refund_amount: r.refund_amount == null ? null : Number(r.refund_amount) } as OpsRow)));
  const serials = [...new Set(rows.flatMap(r => r.serials))], bare = [...new Set(rows.filter(r => !r.serials.length && r.pnr).map(r => r.pnr))];
  for (const c of chunks(serials, 200)) learn(await all(async (a, b) => db.from('airtable_tickets').select(ROW).eq('deleted', false).overlaps('serials', c).order('record_id').range(a, b)));
  for (const c of chunks(bare, 200)) learn(await all(async (a, b) => db.from('airtable_tickets').select(ROW).eq('deleted', false).in('pnr', c).order('record_id').range(a, b)));

  const sent = docs.map(doc => ({ doc, rows: byDoc.get(doc)!.map(rowFigure).sort() })).filter(x => x.rows.some(f => !known.has(f)))
    .map(x => ({ doc: x.doc, figure: x.rows.join(' + ') }));
  if (!sent.length) return [];
  const before = new Map<string, Set<string>>();
  for (const c of chunks(sent.map(s => s.doc), 200))
    for (const r of await all<{ doc: string; figure: string }>(async (a, b) => db.from('ops_sheet_figures').select('doc, figure').in('doc', c).order('doc').order('figure').range(a, b)))
      before.set(r.doc, (before.get(r.doc) ?? new Set()).add(r.figure));
  for (const c of chunks(sent, 500)) {
    const { error } = await db.from('ops_sheet_figures').upsert(c.map(s => ({ ...s, sent_by: who.id })), { onConflict: 'doc,figure', ignoreDuplicates: true });
    if (error) throw new Error(error.message);
  }
  /* Past the limit it stays with Andrew at any price, the first one included:
     answering the old prices still would leave the search its two ends. */
  return sent.filter(s => new Set([...(before.get(s.doc) ?? []), s.figure]).size > PRICES_ALLOWED).map(s => s.doc);
}

/**
 * What the file has that it should not, and the other way round. Read on top
 * of the tickets it names: everything our books hold under its requests, which
 * is the only way to see one that was left out of it.
 */
async function strayOrMissing(db: SupabaseClient, csv: string, named: Ticket[]): Promise<Pick<OpsAnswer, 'unchecked'> & { list: FileProblem[] }> {
  const rows = parseTeamSheet(csv).rows, reqs = requestsOn(rows);
  if (!reqs.length) return { list: [], unchecked: 'NO_REQUEST' };
  if (reqs.length > REQUESTS_CHECKED) return { list: [], unchecked: 'TOO_MANY' };
  const books = new Map(named.map(t => [t.id, t]));
  // reqs are letters and digits (reqParts), or a label with no number in it that no filter could be built from.
  for (const under of await Promise.all(reqs.filter(r => /^[A-Z0-9]+$/.test(r)).map(r => all<any>(async (a, b) => db.from('tickets').select(COLS).ilike('req_num', `%${r}%`).order('id').range(a, b)))))
    for (const r of under) books.set(r.id, toTicket(r));

  const docs = [...new Set([...rows.flatMap(r => [r.serial, ...(r.emds ?? [])]), ...[...books.values()].map(t => ticketMatchKey(t.ticketNo || ''))].filter(Boolean))];
  const [voids, chains, said, first] = await Promise.all([
    Promise.all(chunks(docs, 200).map(c => all<{ ticket_no: string; pnr: string | null }>(async (a, b) => db.from('void_tickets').select('ticket_no, pnr').in('ticket_no', c).order('id').range(a, b)))),
    Promise.all(chunks(docs, 200).flatMap(c => ['ticket_no', 'replaced_ticket'].map(k => all<{ ticket_no: string; replaced_ticket: string }>(async (a, b) =>
      db.from('ticket_exchanges').select('ticket_no, replaced_ticket').in(k, c).order('ticket_no').order('replaced_ticket').order('source').order('period').range(a, b))))),
    all<any>(async (a, b) => db.from('sheet_explanations').select('id, finding_key, fingerprint, note').order('id').range(a, b)),
    db.from('airtable_tickets').select('issued_at').eq('deleted', false).not('issued_at', 'is', null).order('issued_at').limit(1),
  ]);
  if (first.error) throw new Error(first.error.message);
  const v = voids.flat();
  return { list: fileProblems(rows, [...books.values()], {
    voided: v.map(x => x.ticket_no), voidRecords: v.map(x => ({ ticketNo: x.ticket_no, pnr: x.pnr ?? '' })),
    chains: chains.flat().map(c => ({ ticketNo: c.ticket_no, replacedTicket: c.replaced_ticket })),
    explanations: said.map(e => ({ id: e.id, findingKey: e.finding_key, fingerprint: e.fingerprint, note: e.note })),
    // Our tickets from before their sheet began are not missing from it.
    sheetStart: riyadhDay((first.data as { issued_at: string }[] | null)?.[0]?.issued_at ?? null),
  }) };
}

/** The spellings the user said are one person, for the requests on the sheet. */
async function onePerson(db: SupabaseClient, rows: OpsRow[]): Promise<string[][]> {
  const { data } = await db.from('app_settings').select('value').eq('key', 'same_people').maybeSingle();
  const said = (data?.value && typeof data.value === 'object' ? data.value : {}) as Record<string, string[][]>;
  const reqs = new Set(rows.flatMap(r => reqTokensOf(r.req_num)));
  return Object.entries(said).filter(([r]) => reqTokensOf(r).some(t => reqs.has(t))).flatMap(([, groups]) => groups);
}

/** A sentence for the person who sent the file; anything else is ours to read in the log. */
export class SheetProblem extends Error {}

export async function checkOperationsSheet(db: SupabaseClient, who: Caller, csv: string, fileName: string): Promise<OpsAnswer> {
  const { rows, problem } = readOpsSheet(csv);
  if (problem) throw new SheetProblem(problem);
  if (rows.length > 20_000) throw new SheetProblem('That file is too large.');

  const bare = withoutCurrency(rows)[0];
  if (bare) throw new SheetProblem(`Ticket ${bare.ticket_cell || bare.pnr} has a price with no currency beside it. Ask the aviation team to add it and export again.`);

  const { ledger, voided } = await ourTickets(db, rows);
  const reader = READERS.has(who.role);
  const changing = reader ? [] : await keepsChanging(db, rows, ledger, who);
  const rates = await foreignRates(rows, ledger, async (cur, day) => {
    try { return await lookUpRate(db, cur, day); }
    catch { throw new SheetProblem(`Could not get the ${cur} rate for ${day || 'today'}, so there is no total yet. Try again in a moment, and tell Andrew if it keeps happening.`); }
  });
  const { out, list, notCompared } = withholdRows(inHomeCurrency(rows, rates), ledger, voided, changing);
  const stray = await strayOrMissing(db, csv, ledger), wrong = countProblems(stray.list);
  const result: OpsAnswer = { ...operationsResult(rows, out, rates, await onePerson(db, rows)), rows: rows.length,
    ...(wrong ? { problem: wrong } : {}), ...(stray.unchecked ? { unchecked: stray.unchecked } : {}) };
  if (reader) return { ...result, why: list, notCompared, problems: stray.list };

  const reqs = result.requests.map(r => r.req);
  const { error } = await db.from('audit_log').insert({
    id: `audit_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`, user_id: who.id, actor_id: who.id, actor_email: who.email,
    action: 'OPS_SHEET_CHECK', entity: fileName.slice(0, 200), entity_type: 'operations',
    detail: `${reqs.slice(0, 5).join(', ')}${reqs.length > 5 ? ` and ${reqs.length - 5} more` : ''} — ${rows.length} rows, ${result.withheld} tickets sent back to Andrew`
      + (list.length ? `: ${list.slice(0, 30).map(w => `${w.tickets.join('/')} (${w.why === 'PRICE_KEEPS_CHANGING' ? 'price changed too many times'
        : `${w.why === 'REFUND_ABOVE' ? 'refund ' : ''}sheet ${w.sheet ?? 'blank'}, ours ${w.ours} ${w.currency}`})`).join('; ')}` : '')
      + (wrong ? `. Problem with the file - ${[['OTHER_REQUEST', 'of another request'], ['NOT_ON_SHEET', 'missing from it'], ['NOT_IN_BOOKS', 'not in our books']]
        .map(([k, what]) => [stray.list.filter(p => p.kind === k), what] as const).filter(([l]) => l.length)
        .map(([l, what]) => `${l.length} ${what}: ${l.slice(0, 15).map(p => p.ticket + (p.kind === 'OTHER_REQUEST' ? ` (${p.ourReq})` : '')).join(', ')}`).join('; ')}` : ''),
    after_data: { withheld: list, notCompared, problems: stray.list },
  });
  // Without its record the check is not one Andrew can follow up: not answered.
  if (error) throw new Error(error.message);
  return result;
}
