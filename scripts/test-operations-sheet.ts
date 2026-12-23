/**
 * Operations' page: the sheet's own total, less what is priced below our cost.
 *
 *   npx tsx scripts/test-operations-sheet.ts
 *
 * The user, 23 Dec 2026: operations are told how many tickets to take back to
 * Andrew, never our cost.
 */
import Papa from 'papaparse';
import { readOpsSheet, withholdRows, operationsResult, foreignRates, inHomeCurrency } from '../src/core/helpers/operationsSheet';
import { checkOperationsSheet, PRICES_ALLOWED } from '../src/server/operationsCheck';
import { callerOf, READERS } from '../src/server/access';
import { canRead } from '../src/services/AuditService';
import { SHEET_HEADERS } from '../src/core/integrations/airtable';

let passed = 0, failed = 0;
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? passed++ : failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) console.log(`        got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
};

type Row = { t?: string; st?: string; net?: string; ref?: string; cur?: string; req?: string; pnr?: string; emd?: string; name?: string; portal?: string };
const csv = (rows: Row[]) => Papa.unparse({ fields: [...SHEET_HEADERS], data: rows.map(r => SHEET_HEADERS.map(h => ({
  'Ticket Number': r.t ?? '', 'PNR': r.pnr ?? 'ABC123', 'Status': r.st ?? 'Issued', 'Net Cost': r.net ?? '', 'Refund Amount': r.ref ?? '',
  'Total Cost with Currency': `${r.net || 0} ${r.cur ?? 'SAR'}`, 'Issued Date & Time': '15/11/2026 2:43pm', 'EMD Number': r.emd ?? '', 'Portal': r.portal ?? 'Ibtkar RUH',
  'REQ No (Auto) (MICE) (from Aviation Quotations)': r.req ?? 'KSAML2533', 'Extracted Client Name': r.name ?? 'SOMEBODY',
} as Record<string, string>)[h] ?? '')) });
const tk = (no: string, amount: number, o: Record<string, unknown> = {}) => ({ id: `${no}${amount}`, ticketNo: no, source: 'Ibtekar', date: '2026-11-15', amount, commission: 0,
  totalDoc: Math.abs(amount), reqNum: 'KSAML2533', status: amount < 0 ? 'REFUND' : 'ISSUE', currency: 'SAR', reportName: 'Ibtekar', ...o }) as any;
const run = (rows: Row[], ours: any[], voided: string[] = [], changing: string[] = []) => {
  const { rows: r, problem } = readOpsSheet(csv(rows));
  if (problem) throw new Error(problem);
  const w = withholdRows(r, ours, voided, changing);
  return { ...operationsResult(r, w.out), why: w.list.map(x => x.why), notCompared: w.notCompared };
};
const money = (r: { totals: { currency: string; total: number }[] }) => r.totals.map(t => [t.currency, t.total]);
const A = '065-4863000001', B = '065-4863000002', C = '065-4863000003';
const a = '4863000001', b = '4863000002', c = '4863000003';

console.log('\n1. The total is the sheet\'s');
{
  const r = run([{ t: A, net: '1000.00' }, { t: B, net: '2,000.50' }, { t: C, net: '500', cur: 'AED' }], [tk(a, 900), tk(b, 1500), tk(c, 400, { currency: 'AED' })]);
  check('added as written, riyals and dirhams apart', money(r), [['SAR', 3000.5], ['AED', 500]]);
  check('nothing to take back', r.withheld, 0);
}
{
  const r = run([{ t: A, net: '1000' }, { t: A, st: 'Cancelled/Refunded', net: '1000', ref: '800' }], [tk(a, 900), tk(a, -850)]);
  check('a refund row beside its ticket takes the refund off, once', money(r), [['SAR', 200]]);
  check('one ticket, two rows', [r.totals[0].tickets, r.tickets.length], [1, 2]);
}
check('the ticket\'s own row turned to a refund is the sale too', money(run([{ t: A, st: 'Cancelled/Refunded', net: '1000', ref: '800' }], [tk(a, 900), tk(a, -850)])), [['SAR', 200]]);
{
  const r = run([{ t: A, net: '1000' }, { t: B, st: 'Void', net: '700' }, { t: '', st: 'On Hold', net: '900' }], [tk(a, 900)]);
  check('void and on hold are not counted, and said', [money(r), r.voids, r.onHold], [[['SAR', 1000]], 1, 1]);
}
{
  const r = run([{ t: A, st: 'Reissue', net: '0' }, { t: A, st: 'Cancelled/Refunded', net: '448.50' }], [tk(a, 0), tk(a, -448.5)]);
  check('a refund with no amount takes nothing off, adds nothing, and is said', [money(r), r.noRefundAmount], [[['SAR', 0]], 1]);
}

console.log('\n2. Priced below what it cost us: left out, and counted');
{
  const r = run([{ t: A, net: '1000' }, { t: B, net: '1500' }], [tk(a, 1010), tk(b, 1400)]);
  check('its cost is not in the total', money(r), [['SAR', 1500]]);
  check('it is not in the list', r.tickets.map(t => t.ticket), [B]);
  check('one ticket to take back', [r.withheld, r.why], [1, ['BELOW_COST']]);
}
check('before 9 Nov as well', readOpsSheet(csv([{ t: A, net: '1000' }]).replace('15/11/2026', '15/10/2026')).rows.map(r => withholdRows([r], [tk(a, 1010, { date: '2026-10-15' })], []).out.size), [1]);
check('exactly at our cost, or within a riyal, is not below it', run([{ t: A, net: '1000' }, { t: B, net: '999.50' }], [tk(a, 1000), tk(b, 1000)]).withheld, 0);
{
  const r = run([{ t: A, net: '1000' }, { t: A, st: 'Cancelled/Refunded', net: '1000', ref: '500' }], [tk(a, 1010), tk(a, -500)]);
  check('its refund row goes with it', [r.tickets.length, r.withheld, money(r)], [0, 1, []]);
}
check('a refund written twice, more than came back', run([{ t: A, net: '1564', ref: '1334' }, { t: A, st: 'Cancelled/Refunded', ref: '1334' }], [tk(a, 1500), tk(a, -1334)]).why, ['REFUND_ABOVE']);
check('one row, three tickets, one ticket\'s fare', run([{ t: `${A} / ${B} / ${C}`, net: '1000' }], [tk(a, 1000), tk(b, 1000), tk(c, 1000)]).withheld, 3);
check('our dirham figure written as riyals is less than it cost', run([{ t: A, net: '1000', cur: 'SAR' }], [tk(a, 1000, { currency: 'AED', source: 'IATA BSP' })]).withheld, 1);
check('no cost on the row, for a ticket that cost us', run([{ t: A, net: '' }], [tk(a, 700)]).why, ['NO_COST']);
check('a refund with no cost beside it, for a ticket that cost us', run([{ t: A, st: 'Cancelled/Refunded', net: '', ref: '500' }], [tk(a, 700), tk(a, -500)]).why, ['NO_COST']);
check('a hand entry in dirhams, the same figure in riyals on the sheet', run([{ t: A, net: '25060', cur: 'SAR' }], [tk(a, 25060, { currency: 'AED', source: 'RTS', reportName: 'team sheet' })]).withheld, 1);
check('a refunded row alone, its cost below ours', run([{ t: A, st: 'Cancelled/Refunded', net: '7427' }], [tk(a, 7473), tk(a, -7442)]).withheld, 1);
check('a free reissue at zero is fine', run([{ t: A, st: 'Reissue', net: '0' }], [tk(a, 0)]).withheld, 0);
{
  const r = run([{ t: A, net: '1000', req: 'KSAML1' }, { t: B, net: '100', req: 'KSAML2' }], [tk(a, 1010), tk(b, 90)]);
  check('the request it is missing from says so', r.requests.map(q => [q.req, q.withheld, q.totals.length]), [['KSAML1', 1, 0], ['KSAML2', 0, 1]]);
}
{
  const r = run([{ t: A, net: '1000' }], []);
  check('not in our books yet: shown as on the sheet', [money(r), r.withheld, r.notCompared], [[['SAR', 1000]], 0, 1]);
}

console.log('\n3. One total: any currency into dirhams, dirhams into riyals at 1.02');
await (async () => {
  const fx = async (rows: Row[], ours: any[]) => {
    const asked: string[] = [], { rows: r } = readOpsSheet(csv(rows));
    const rates = await foreignRates(r, ours, async (c, d) => { asked.push(`${c} ${d}`); return c === 'USD' ? 3.67 : 4; });
    const w = withholdRows(inHomeCurrency(r, rates), ours, []);
    return { ...operationsResult(r, w.out, rates), why: w.list, asked };
  };
  {
    const r = await fx([{ t: A, net: '1000' }, { t: B, net: '500', cur: 'AED' }, { t: C, net: '100', cur: 'EUR' }], [tk(a, 900), tk(b, 400, { currency: 'AED' })]);
    check('1000 SAR + (500 AED + 100 EUR at 4) x 1.02', r.sar, 1918);
    check('riyals and dirhams apart, the euros among the dirhams', money(r), [['SAR', 1000], ['AED', 900]]);
    check('the euro row in dirhams, with its euros beside', r.tickets.filter(t => t.written).map(t => [t.cost, t.currency, t.written]), [[400, 'AED', { currency: 'EUR', cost: 100, refund: 0 }]]);
    check('at the rate of the day it was issued', r.asked, ['EUR 2026-11-15']);
  }
  {
    const ours = tk(a, 427.33, { currency: 'AED', source: 'Airline Website', originalCurrency: 'EUR', originalAmount: 100, fxRate: 4.2733 });
    const r = await fx([{ t: A, net: '100', cur: 'EUR' }], [ours]);
    check('a ticket we hold goes at the rate our books used: equal, so shown', [money(r), r.withheld, r.asked], [[['AED', 427.33]], 0, []]);
    check('fewer euros than it cost is below it', (await fx([{ t: A, net: '90', cur: 'EUR' }], [ours])).withheld, 1);
  }
  check('dollars too', (await fx([{ t: A, net: '100', cur: 'USD' }], [])).sar, 374.34);
  check('1,020 riyals covers 1,000 dirhams', run([{ t: A, net: '1020' }], [tk(a, 1000, { currency: 'AED', source: 'IATA BSP' })]).withheld, 0);
  check('1,018 does not', run([{ t: A, net: '1018' }], [tk(a, 1000, { currency: 'AED', source: 'IATA BSP' })]).withheld, 1);
  check('1,000 dirhams covers 1,020 riyals', run([{ t: A, net: '1000', cur: 'AED' }], [tk(a, 1020)]).withheld, 0);
  check('a euro refund comes off in dirhams', (await fx([{ t: A, net: '100', cur: 'EUR' }, { t: A, st: 'Cancelled/Refunded', net: '100', ref: '60', cur: 'EUR' }], [])).sar, 163.2);
})();

console.log('\n3b. Name by name');
{
  const r = run([{ t: A, net: '1000', name: 'ABDULRHMAN ALAMRI' }, { t: B, net: '300', cur: 'AED', name: 'ALAMRI/ABDULRHMAN ABDULLAH R MR' }, { t: C, net: '900', name: 'SARA ALI, OMAR ALI' },
    { t: '065-4863000004', net: '50', name: 'HIDDEN PERSON' }, { t: '065-4863000005', net: '70', name: 'Client name not found' }], [tk('4863000004', 90)]);
  check('one person two ways, riyals and dirhams apart, and in riyals', r.names.filter(n => /ALAMRI/.test(n.name)).map(n => [n.totals.map(t => [t.currency, t.total]), n.sar]), [[[['SAR', 1000], ['AED', 300]], 1306]]);
  check('one row, two names: half each', r.names.filter(n => / ALI$/.test(n.name)).map(n => [n.name, n.sar]), [['OMAR ALI', 450], ['SARA ALI', 450]]);
  check('no name on the sheet: said, last', r.names[r.names.length - 1], { key: '(no name)', name: '(no name)', alsoWritten: [], totals: [{ currency: 'SAR', tickets: 1, cost: 70, refund: 0, total: 70 }], sar: 70 });
  check('a ticket left out gives no name', r.names.some(n => /HIDDEN/.test(n.name)), false);
  check('the names add up to the total', Math.round(r.names.reduce((n, x) => n + x.sar, 0) * 100) / 100, r.sar);
}

console.log('\n3c. The file');
check('another file is refused', !!readOpsSheet('Name,Amount\nx,1').problem, true);
check('ticket numbers Excel shortened are refused', /shortened/.test(readOpsSheet(csv([{ t: '5.93486E+12', net: '10' }])).problem ?? ''), true);
check('a byte-order mark is not a column name', readOpsSheet('\uFEFF' + csv([{ t: A, net: '10' }])).rows.length, 1);

/* A stand-in for the database: enough of PostgREST for the server's code. */
type Tables = Record<string, any[]>;
const fakeDb = (tables: Tables, users: Record<string, { id: string; email: string }> = {}) => ({
  auth: { getUser: async (t: string) => ({ data: { user: users[t] ?? null } }) },
  from: (name: string) => {
    let rows = [...(tables[name] ??= [])];
    const api: any = {
      select: () => api, order: () => api,
      eq: (k: string, v: unknown) => { rows = rows.filter(r => r[k] === v); return api; },
      in: (k: string, v: unknown[]) => { rows = rows.filter(r => v.includes(r[k])); return api; },
      overlaps: (k: string, v: unknown[]) => { rows = rows.filter(r => (r[k] ?? []).some((x: unknown) => v.includes(x))); return api; },
      range: async (x: number, y: number) => ({ data: rows.slice(x, y + 1), error: null }),
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      insert: async (r: any) => { tables[name].push(r); return { error: null }; },
      upsert: async (list: any[]) => { for (const r of list) if (!tables[name].some(x => x.doc === r.doc && x.figure === r.figure)) tables[name].push(r); return { error: null }; },
    };
    return api;
  },
}) as any;
const book = (no: string, amount: number) => ({ id: `${no}${amount}`, ticket_no: no, source: 'Ibtekar', date: '2026-11-15', amount, commission: 0, total_doc: amount, req_num: 'KSAML2533', pnr: 'ABC123', status: 'ISSUE', currency: 'SAR', report_name: 'Ibtekar' });
const ops = { id: 'u1', email: 'ops@example.com', role: 'operations' }, admin = { id: 'u2', email: 'a@example.com', role: 'admin' };

await (async () => {
  console.log('\n4. What an operations account is sent');
  const t: Tables = { tickets: [book(a, 1013.37), book(b, 1400)], void_tickets: [], airtable_tickets: [], ops_sheet_figures: [], audit_log: [] };
  const file = csv([{ t: A, net: '1000', name: 'HIDDEN PERSON' }, { t: B, net: '1500' }]);
  const r = await checkOperationsSheet(fakeDb(t), ops, file, 'x.csv');
  check('only these fields', Object.keys(r).sort(), ['names', 'noRefundAmount', 'onHold', 'requests', 'rows', 'sar', 'tickets', 'totals', 'voids', 'withheld']);
  const said = JSON.stringify(r);
  check('not our cost, for either ticket', ['1013.37', '1400'].filter(x => said.includes(x)), []);
  check('not which ticket, nor whose', [a, 'HIDDEN PERSON', 'BELOW', 'why'].filter(x => said.includes(x)), []);
  check('one to take back', r.withheld, 1);
  check('Andrew\'s log has the ticket and both figures', [a, '1000', '1013.37'].every(x => t.audit_log[0]?.detail.includes(x)), true);
  const seen = await checkOperationsSheet(fakeDb(t), admin, file, 'x.csv');
  check('an account that reads the books is told which and why', seen.why?.map(w => [w.tickets[0], w.sheet, w.ours]), [[a, 1000, 1013.37]]);
  check('and is not logged as operations', t.audit_log.length, 1);

  console.log('\n5. Our cost cannot be searched for');
  {
    const db: Tables = { tickets: [book(a, 1013.37)], void_tickets: [], airtable_tickets: [], ops_sheet_figures: [], audit_log: [] };
    let lo = 0, hi = 4000;
    for (let i = 0; i < 25; i++) {
      const mid = Math.round((lo + hi) * 50) / 100;
      (await checkOperationsSheet(fakeDb(db), ops, csv([{ t: A, net: String(mid) }]), 'x.csv')).withheld ? lo = mid : hi = mid;
    }
    check('25 guesses do not find 1,013.37', Math.abs(hi - 1013.37) > 50, true);
    const again = await checkOperationsSheet(fakeDb(db), ops, csv([{ t: A, net: '3999' }]), 'x.csv');
    check('after that it goes to Andrew at any price', again.withheld, 1);
    db.airtable_tickets.push({ record_id: 'r', deleted: false, serials: [a], pnr: 'ABC123', status: 'Issued', net_cost: 1100, refund_amount: null, currency: 'SAR', emd: '' });
    check('but the price on the sheet we hold is always answered', (await checkOperationsSheet(fakeDb(db), ops, csv([{ t: A, net: '1100.00' }]), 'x.csv')).withheld, 0);
  }
  {
    const db: Tables = { tickets: [book(a, 900)], void_tickets: [], airtable_tickets: [], ops_sheet_figures: [], audit_log: [] };
    const seenAt = [];
    for (let i = 0; i < PRICES_ALLOWED; i++) seenAt.push((await checkOperationsSheet(fakeDb(db), ops, csv([{ t: A, net: String(1000 + i) }]), 'x.csv')).withheld);
    check('a price the team really corrected twice is still shown', seenAt, [0, 0, 0]);
  }

  console.log('\n6. Who gets in');
  const people = { app_users: [{ id: 'u1', role: 'operations' }, { id: 'u2', role: 'admin' }, { id: 'u3', role: 'pending' }] };
  const db = fakeDb(people, { t1: { id: 'u1', email: '' }, t2: { id: 'u2', email: '' }, t3: { id: 'u3', email: '' }, t4: { id: 'nobody', email: '' } });
  const role = async (x?: string) => (await callerOf(db, x))?.role ?? null;
  check('by the role in the database', [await role('Bearer t1'), await role('Bearer t2'), await role('Bearer t3'), await role('Bearer t4'), await role('Bearer zz'), await role(undefined)],
    ['operations', 'admin', 'pending', null, null, null]);
  check('operations are not readers of the books', [READERS.has('operations'), canRead('operations'), READERS.has('pending')], [false, false, false]);
})();

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
