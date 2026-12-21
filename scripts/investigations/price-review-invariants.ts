/**
 * The price review against the live data, every file on their sheet - read only.
 *
 * Three things that must hold for every request (29 Nov 2026, after the user
 * kept finding what the tests had not):
 *   1. Charged to operations is their sheet: each row's Net Cost (a refund row
 *      that repeats its Issued row's is the same charge), less every Refund
 *      Amount - once the review's deliberate moves are undone (a currency
 *      written wrong, dollars into dirhams, a figure read per ticket).
 *   2. charged = our net + commission + aviation profit + not compared.
 *   3. Our ticket list + the lines named between them = the review's net.
 *
 *   npx tsx scripts/investigations/price-review-invariants.ts [REQ,REQ...]
 *
 * Run it after any change to priceReview / aviationProfit. Exits 1 on a break.
 */
import 'dotenv/config';
import pg from 'pg';
import { priceReview, priceTotals, booksVsReview } from '../../src/core/helpers/priceReview';
import { reqTokensOf } from '../../src/core/helpers/reqTokens';
import { withoutAvMark } from '../../src/core/helpers/aviationMark';
import { ticketMatchKey, isBookingRef } from '../../src/core/helpers/ticketIdentity';

const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
await c.connect();
const at = (await c.query(`select record_id, serials, pnr, status, req_num, net_cost, refund_amount, currency, issued_at, team_member, sheet_row->>'EMD Number' emd
  from airtable_tickets where deleted = false`)).rows.map((r: any) => ({ ...r, serials: r.serials ?? [], net_cost: r.net_cost == null ? null : Number(r.net_cost),
  refund_amount: r.refund_amount == null ? null : Number(r.refund_amount), status: r.status ?? '', req_num: r.req_num ?? '', currency: r.currency ?? '',
  team_member: r.team_member ?? '', pnr: r.pnr ?? '', emd: r.emd ?? '', issued_at: r.issued_at ? new Date(r.issued_at).toISOString() : null }));
const ledger = (await c.query(`select id, ticket_no, source, date::text date, amount, commission, total_doc, req_num, pnr, status, currency, original_currency, original_amount, confirmed_by, report_name from tickets`)).rows
  .map((r: any) => ({ id: r.id, ticketNo: r.ticket_no, source: r.source, date: r.date, amount: Number(r.amount), commission: Number(r.commission ?? 0), totalDoc: Number(r.total_doc ?? 0),
    reqNum: r.req_num, pnr: r.pnr ?? undefined, status: r.status ?? undefined, currency: r.currency, originalCurrency: r.original_currency ?? undefined,
    originalAmount: r.original_amount == null ? undefined : Number(r.original_amount), confirmedBy: r.confirmed_by ?? undefined, reportName: r.report_name ?? undefined })) as any[];
const voided = (await c.query(`select ticket_no from void_tickets`)).rows.map((r: any) => r.ticket_no);
await c.end();

const r2 = (n: number) => Math.round(n * 100) / 100;
const keysOf = (r: any) => {
  const d = [...r.serials, ...String(r.emd || '').split(/[^0-9A-Z]+/i)].map((x: string) => ticketMatchKey(x || '')).filter((k: string) => k && !isBookingRef(k));
  return d.length ? d : (r.pnr || '').toUpperCase().split(/[|,/\s]+/).filter(Boolean).map((p: string) => `PNR:${p}`);
};
const saleKeys = new Set(at.filter((r: any) => /^(issued|reissue)$/i.test(r.status.trim()) && (r.net_cost ?? 0) > 0).flatMap(keysOf));
const byId = new Map(at.map((r: any) => [r.record_id, r]));
/* A refund row with no Refund Amount whose Net Cost is what our books got back
   is that refund, written in the other column (4862479143, 21 Dec 2026). */
const ourBack: Record<string, number> = {}, ourSold: Record<string, number> = {};
for (const t of ledger) { const k = ticketMatchKey(t.ticketNo || ''); if (!k) continue; const m = t.amount < 0 ? ourBack : ourSold; const kk = `${k}|${String(t.currency || '').toUpperCase()}`; m[kk] = (m[kk] ?? 0) + Math.abs(t.amount); }
const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.5, b * 0.005);
const refundInNetCost = (r: any) => r.refund_amount == null && (r.net_cost ?? 0) > 0 && /cancel|refund/i.test(r.status) && (() => {
  const cur = String(r.currency || '').toUpperCase();
  const back = keysOf(r).reduce((n: number, k: string) => n + (ourBack[`${k}|${cur}`] ?? 0), 0);
  const sold = keysOf(r).reduce((n: number, k: string) => n + (ourSold[`${k}|${cur}`] ?? 0), 0);
  return back > 0 && near(r.net_cost, back) && !near(r.net_cost, sold);
})();
const add = (m: Record<string, number>, k: string, v: number) => { m[k] = r2((m[k] ?? 0) + v); };

const reqs = process.argv[2] ? process.argv[2].split(',') : [...new Set(at.flatMap((r: any) => reqTokensOf(r.req_num)))].sort();
const off: string[] = []; let perTicketFiles = 0, identity = 0, gaps = 0;
for (const req of reqs) {
  const lines = priceReview(at as any, ledger, { voided, requests: [req], wholeFile: true });
  // Their sheet the team's way: a sale row's Net Cost, a lone refunded row's too, less every Refund Amount.
  const sheet: Record<string, number> = {};
  for (const r of at) {
    if (!reqTokensOf(r.req_num).includes(req) || /hold/i.test(r.status) || (/void/i.test(r.status) && !r.refund_amount)) continue;
    const cur = r.currency.toUpperCase();
    const restated = /void/i.test(r.status) || (/cancel|refund/i.test(r.status) && keysOf(r).some((k: string) => saleKeys.has(k)));
    if (refundInNetCost(r)) { add(sheet, cur, -(r.net_cost ?? 0)); continue; }
    add(sheet, cur, (restated ? 0 : r.net_cost ?? 0) - (r.refund_amount ?? 0));
  }
  // The review's charge with its moves undone: currency written wrong, dollars into dirhams, per ticket.
  const review: Record<string, number> = {}; let pt = false;
  for (const l of lines) {
    const sign = l.kind === 'SALE' ? 1 : -1;
    let cur = l.currency, v = l.toOps;
    if (l.writtenAs) cur = l.writtenAs;
    if (l.theirs) { cur = l.theirs.currency; v = l.theirs.amount; }
    if (l.key.match(/\|[A-Z]{3}$/)) { add(review, cur, sign * v); continue; }
    if (l.perTicket) { pt = true; v = l.key.replace(/^PRICE\|/, '').split('+').reduce((n, id) => n + ((byId.get(id) as any)?.net_cost ?? 0), 0); }
    add(review, cur, sign * v);
  }
  if (pt) perTicketFiles++;
  const d = [...new Set([...Object.keys(sheet), ...Object.keys(review)])].map(k => [k, r2((review[k] ?? 0) - (sheet[k] ?? 0))] as const).filter(([, x]) => Math.abs(x) >= 0.01);
  if (d.length) off.push(`${req} ${JSON.stringify(d)}`);
  for (const t of priceTotals(lines, false)) if (Math.abs(t.charged - (t.net + t.commission + t.aviation + t.uncompared)) > 0.02) identity++;
  const books = ledger.filter(t => withoutAvMark(t.reqNum || '').toUpperCase() === req);
  const v = booksVsReview(lines, books, at as any);
  const chk: Record<string, number> = { ...v.ours };
  for (const g of v.gaps) { for (const [k, x] of Object.entries(g.review)) add(chk, k, x); for (const [k, x] of Object.entries(g.ours)) add(chk, k, -x); }
  if ([...new Set([...Object.keys(chk), ...Object.keys(v.review)])].some(k => Math.abs(r2((chk[k] ?? 0) - (v.review[k] ?? 0))) >= 0.01)) gaps++;
}
console.log({ files: reqs.length, chargeNotTheirSheet: off.length, filesReadPerTicket: perTicketFiles, identityBroken: identity, booksGapsBroken: gaps });
off.slice(0, 40).forEach(x => console.log(' ', x));
if (off.length || identity || gaps) process.exit(1);
