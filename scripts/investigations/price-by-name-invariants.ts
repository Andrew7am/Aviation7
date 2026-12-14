/**
 * The price review name by name, against the live data - read only.
 *
 * For every file on their sheet: the names, added up, give back the file's
 * own totals per currency (charged, net, commission, aviation, not compared).
 * Also says how many lines had no name of theirs and took ours, and how many
 * have no name at all.
 *
 *   npx tsx scripts/investigations/price-by-name-invariants.ts [REQ,REQ]
 */
import 'dotenv/config';
import pg from 'pg';
import { priceReview } from '../../src/core/helpers/priceReview';
import { priceByName, namesAddUp } from '../../src/core/helpers/priceByName';
import { reqTokensOf } from '../../src/core/helpers/reqTokens';
import { withoutAvMark } from '../../src/core/helpers/aviationMark';

const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
await c.connect();
const at = (await c.query(`select record_id, serials, pnr, status, req_num, net_cost, refund_amount, currency, issued_at, team_member, client_name, sheet_row->>'EMD Number' emd
  from airtable_tickets where deleted = false`)).rows.map((r: any) => ({ ...r, serials: r.serials ?? [], net_cost: r.net_cost == null ? null : Number(r.net_cost),
  refund_amount: r.refund_amount == null ? null : Number(r.refund_amount), status: r.status ?? '', req_num: r.req_num ?? '', currency: r.currency ?? '',
  team_member: r.team_member ?? '', client_name: r.client_name ?? '', pnr: r.pnr ?? '', emd: r.emd ?? '', issued_at: r.issued_at ? new Date(r.issued_at).toISOString() : null }));
const ledger = (await c.query(`select id, ticket_no, source, date::text date, amount, commission, total_doc, req_num, pnr, status, currency, original_currency, original_amount, passenger_name from tickets`)).rows
  .map((r: any) => ({ id: r.id, ticketNo: r.ticket_no, source: r.source, date: r.date, amount: Number(r.amount), commission: Number(r.commission ?? 0), totalDoc: Number(r.total_doc ?? 0),
    reqNum: r.req_num, pnr: r.pnr ?? undefined, status: r.status ?? undefined, currency: r.currency, originalCurrency: r.original_currency ?? undefined,
    originalAmount: r.original_amount == null ? undefined : Number(r.original_amount), passengerName: r.passenger_name ?? '' })) as any[];
const voided = (await c.query(`select ticket_no from void_tickets`)).rows.map((r: any) => r.ticket_no);
const same: Record<string, string[][]> = (await c.query(`select value from app_settings where key = 'same_people'`)).rows[0]?.value ?? {};
await c.end();

const reqs = process.argv[2] ? process.argv[2].split(',') : [...new Set(at.flatMap((r: any) => reqTokensOf(r.req_num)))].sort();
const broken: string[] = []; let names = 0, noName = 0, files = 0;
for (const req of reqs) {
  const lines = priceReview(at as any, ledger, { voided, requests: [req], wholeFile: true });
  if (!lines.length) continue;
  files++;
  const books = ledger.filter(t => withoutAvMark(t.reqNum || '').toUpperCase() === req);
  const rows = at.filter((r: any) => reqTokensOf(r.req_num).includes(req));
  const by = priceByName(lines, rows as any, books, Object.entries(same).filter(([r]) => reqTokensOf(r).includes(req)).flatMap(([, g]) => g));
  names += new Set(by.map(n => n.req)).size;
  noName += by.filter(n => n.req === '(no name)').length;
  if (!namesAddUp(by, lines)) broken.push(req);
  if (process.argv[2]) for (const n of by) console.log(req, '|', n.name, n.alsoWritten.length ? '(also: ' + n.alsoWritten.join(' ; ') + ')' : '', '|', n.currency, '| charged', n.charged, '| net', n.net, '| comm', n.commission, '| aviation', n.aviation, '| not compared', n.uncompared);
}
console.log({ files, names, filesWithUnnamedLines: noName, namesDoNotAddUp: broken.length, broken: broken.slice(0, 20) });
