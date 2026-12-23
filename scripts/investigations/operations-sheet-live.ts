/**
 * Operations' page against the live data - read only.
 *
 * For the whole sheet and for each request's own export:
 *   1. shown + left out = the sheet, added up here a second, plainer way;
 *   2. no ticket still shown is priced below our cost, found by adding up
 *      each document on both sides without the price review.
 *
 *   npx tsx scripts/investigations/operations-sheet-live.ts [REQ,REQ...]
 */
import 'dotenv/config';
import pg from 'pg';
import Papa from 'papaparse';
import { readOpsSheet, foreignRates, inHomeCurrency, toCurrency, withholdRows, operationsResult, rowDocs, sheetMoney, isVoidRow, isHoldRow } from '../../src/core/helpers/operationsSheet';
import { SHEET_HEADERS } from '../../src/core/integrations/airtable';
import { reqTokensOf } from '../../src/core/helpers/reqTokens';
import { ticketMatchKey } from '../../src/core/helpers/ticketIdentity';

const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
await c.connect();
const [raw, led, voids] = [
  (await c.query('select sheet_row from airtable_tickets where deleted = false')).rows.map((r: any) => r.sheet_row),
  (await c.query(`select id, ticket_no, source, date::text date, amount, commission, total_doc, req_num, pnr, status, currency, original_currency, original_amount, fx_rate, confirmed_by, report_name from tickets`)).rows,
  (await c.query('select ticket_no from void_tickets')).rows.map((r: any) => r.ticket_no),
];
const kept = new Map((await c.query('select currency, rate_date::text d, usd_per_unit from fx_rates')).rows.map((r: any) => [`${r.currency}|${r.d}`, Number(r.usd_per_unit)]));
await c.end();
const ledger = led.map((r: any) => ({ id: r.id, ticketNo: r.ticket_no, source: r.source, date: r.date, amount: Number(r.amount), commission: Number(r.commission ?? 0), totalDoc: Number(r.total_doc ?? 0),
  reqNum: r.req_num, pnr: r.pnr ?? undefined, status: r.status ?? undefined, currency: r.currency, originalCurrency: r.original_currency ?? undefined,
  originalAmount: r.original_amount == null ? undefined : Number(r.original_amount), fxRate: r.fx_rate == null ? undefined : Number(r.fx_rate), confirmedBy: r.confirmed_by ?? undefined, reportName: r.report_name ?? undefined })) as any[];
const { rows, problem } = readOpsSheet(Papa.unparse({ fields: [...SHEET_HEADERS], data: raw.map((r: any) => SHEET_HEADERS.map(h => r?.[h] ?? '')) }));
if (problem) throw new Error(problem);
// Read only: a day not kept yet is asked for, and not stored.
const rates = await foreignRates(rows, ledger, async (cur, day) => cur === 'USD' ? 3.67
  : Math.round((kept.get(`${cur}|${day}`) ?? (await (await fetch(`https://api.frankfurter.dev/v1/${day}?from=${cur}&to=USD`)).json()).rates.USD) * 3.67 * 1e6) / 1e6);
const homeRows = inHomeCurrency(rows, rates), homeOf = new Map(homeRows.map(r => [r.record_id, r]));
console.log('foreign rows', [...rates].map(([id, k]) => { const r = rows.find(x => x.record_id === id)!; return `${r.req_num} ${r.net_cost} ${r.currency} @${k}`; }).join(' | '));
const r2 = (n: number) => Math.round(n * 100) / 100;

const ours = new Map<string, { v: number; cur: string }>();
for (const t of ledger) if (t.amount > 0) { const k = ticketMatchKey(t.ticketNo || ''), w = ours.get(k); ours.set(k, { v: (w?.v ?? 0) + t.amount - Math.max(0, t.commission || 0), cur: t.currency }); }

const names = process.argv[2] ? process.argv[2].split(',') : ['(whole sheet)', ...new Set(rows.flatMap(r => reqTokensOf(r.req_num)))];
let off = 0, withFile = 0, total = 0; const low = new Map<string, string>(); const t0 = Date.now();
for (const req of names) {
  const file = req === '(whole sheet)' ? rows : rows.filter(r => reqTokensOf(r.req_num).includes(req));
  const w = withholdRows(file.map(r => homeOf.get(r.record_id)!), ledger, voids), res = operationsResult(file, w.out, rates);
  if (res.withheld) { withFile++; if (req !== '(whole sheet)') total += res.withheld; }
  // 1. the sheet, the plain way
  const issued = new Set(file.filter(r => /^(issued|reissue)$/i.test(r.status.trim())).flatMap(rowDocs));
  const want: Record<string, number> = {}, got: Record<string, number> = {};
  for (const r of file.map(x => homeOf.get(x.record_id)!)) { if (isVoidRow(r) || isHoldRow(r)) continue;
    const again = /cancel|refund/i.test(r.status) && rowDocs(r).some(d => issued.has(d)), cur = r.currency.toUpperCase() || '(no currency)';
    want[cur] = (want[cur] ?? 0) + (again ? 0 : r.net_cost ?? 0) - (r.refund_amount ?? 0); }
  for (const t of res.totals) got[t.currency] = (got[t.currency] ?? 0) + t.total;
  const m = sheetMoney(file.map(r => homeOf.get(r.record_id)!));
  for (const r of file.map(x => homeOf.get(x.record_id)!)) if (w.out.has(r.record_id)) { const x = m.get(r.record_id)!, cur = r.currency.toUpperCase() || '(no currency)'; got[cur] = (got[cur] ?? 0) + x.cost - x.refund; }
  for (const cur of new Set([...Object.keys(want), ...Object.keys(got)])) if (Math.abs((want[cur] ?? 0) - (got[cur] ?? 0)) > 0.05) { off++; console.log('OFF', req, cur, r2(want[cur] ?? 0), r2(got[cur] ?? 0)); }
  // 2. shown, yet below our cost
  // (rows that share a document stand together, foreign rows in dirhams)
  const g0 = { sar: 0, aed: 0 }, mh = sheetMoney(file.map(r => homeOf.get(r.record_id)!));
  for (const r of file) if (!w.out.has(r.record_id)) { const x = mh.get(r.record_id)!; g0[homeOf.get(r.record_id)!.currency.toUpperCase() === 'SAR' ? 'sar' : 'aed'] += x.cost - x.refund; }
  if (Math.abs(res.sar - (g0.sar + g0.aed * 1.02)) > 0.05) { off++; console.log('OFF in riyals', req, res.sar, g0); }
  for (const t of res.totals) { const n = res.names.flatMap(x => x.totals).filter(x => x.currency === t.currency).reduce((k, x) => k + x.total, 0); if (Math.abs(n - t.total) > 0.01 * Math.max(5, res.names.length)) { off++; console.log('OFF names', req, t.currency, t.total, r2(n)); } }
  const live = file.map(r => homeOf.get(r.record_id)!).filter(r => !w.out.has(r.record_id) && !isVoidRow(r) && !isHoldRow(r) && r.serials.length);
  const par = new Map<string, string>(), find = (x: string): string => { const p = par.get(x) ?? x; return p === x ? x : find(p); };
  for (const r of live) { const d = rowDocs(r); d.forEach(x => par.set(find(x), find(d[0]))); }
  const groups = new Map<string, { docs: Set<string>; rows: typeof live }>();
  for (const r of live) { const k = find(rowDocs(r)[0]), g = groups.get(k) ?? { docs: new Set<string>(), rows: [] }; g.rows.push(r); rowDocs(r).forEach(d => g.docs.add(d)); groups.set(k, g); }
  for (const g of groups.values()) {
    const hit = [...g.docs].map(d => ours.get(d)); if (hit.some(h => !h)) continue;
    const cur = hit[0]!.cur, v = g.rows.map(r => toCurrency(mh.get(r.record_id)!.cost, r.currency, cur)); if (v.some(x => x === null)) continue;
    const sheet = r2(v.reduce<number>((n, x) => n + x!, 0)), o = r2(hit.reduce((n, h) => n + h!.v, 0));
    if (sheet < o - 1) low.set(`${[...g.docs].join('+')} sheet ${sheet} ours ${o} ${cur} ${g.rows.map(r => r.status).join('/')}`, req);
  }
  if (req === '(whole sheet)') {
    const by: Record<string, number> = {}, first = new Map<string, string>();
    for (const r of [...file].reverse()) for (const d of rowDocs(r)) if (r.issued_at) first.set(d, new Date(r.issued_at).toISOString().slice(0, 10));
    for (const x of w.list) { const d = x.tickets.map(t => first.get(t)).find(Boolean) ?? ''; const k = `${x.why} ${!d ? 'no date' : d < '2026-11-09' ? 'before 9 Nov' : 'from 9 Nov'}`; by[k] = (by[k] ?? 0) + 1; }
    console.log('why', by); }
  if (names.length < 10 || req === '(whole sheet)') console.log(req, 'in SAR', res.sar, res.names.length, 'names', JSON.stringify(res.totals), 'withheld', res.withheld, 'not compared', w.notCompared);
}
console.log(`${names.length} files, ${off} totals off, ${withFile} with tickets left out, ${total} left out by request; ${low.size} shown below our net by the plain sum; ${Date.now() - t0} ms`);
for (const [k, r] of [...low].slice(0, 40)) console.log('  ', r, k);
process.exitCode = off ? 1 : 0;
