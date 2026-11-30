/**
 * The IATA statement: the wallet's own arithmetic, line by line, with the
 * portals paid through IATA on it.
 *
 * Run: npx tsx scripts/test-iata-statement.ts
 */
import { iataStatement } from '../src/core/helpers/iataStatement';
import { calcVendorBalance, vendorMatchesSource } from '../src/core/helpers/walletMath';
import type { Ticket, VendorBalance, BalanceTopUp } from '../src/types';
import { IATAParser, fopOf } from '../src/core/parsers/IATAParser';
import { detectDuplicatesAgainstExisting, mergeImported, keepHeldRequests } from '../src/core/ImportEngine';

let pass = 0, fail = 0;
const check = (name: string, got: unknown, want: unknown) => {
  const ok = typeof want === 'number' && typeof got === 'number'
    ? Math.abs(got - want) < 0.005 : JSON.stringify(got) === JSON.stringify(want);
  if (ok) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}\n          got  ${JSON.stringify(got)}\n          want ${JSON.stringify(want)}`); }
};
let n = 0;
const tk = (p: Partial<Ticket>): Ticket => ({
  id: `t${++n}`, ticketNo: p.ticketNo ?? `55100000${n}`, source: 'IATA BSP', date: '2026-11-20', amount: 0, commission: 0,
  totalDoc: 0, reqNum: 'UAEVP1', status: 'ISSUE', currency: 'AED', ...p,
} as Ticket);

const wallet: VendorBalance = { id: 'w_iata', vendorName: 'IATA', initialBalance: 100000, currentBalance: 0, userId: 'u', openingDate: '2026-11-16' };
const tickets: Ticket[] = [
  tk({ date: '2026-11-10', amount: 5000, totalDoc: 5000 }),                                  // before the wallet opened
  tk({ date: '2026-11-17', amount: 6675, commission: 1465, totalDoc: 8140, reqNum: 'KSACO379' }),
  tk({ date: '2026-11-18', amount: -2000, totalDoc: 2000, status: 'REFUND' }),
  tk({ date: '2026-11-19', source: 'Turkish Airlines', channel: 'WEBSALES-EDIS', amount: 2528.8, commission: 41.2, totalDoc: 2570 } as Partial<Ticket>),
  tk({ date: '2026-11-20', source: 'Riyadh Air', amount: -840, totalDoc: 840, status: 'REFUND' }),
  tk({ date: '2026-11-21', source: 'Emirates', amount: 4460, totalDoc: 4460 }),
  tk({ date: '2026-11-21', source: 'NSA', amount: 9999, totalDoc: 9999 }),                    // not IATA's
  tk({ date: '2026-11-22', source: 'WEBSALES-EDIS', amount: 777, totalDoc: 777 }),            // a source by that name is nobody's
  tk({ date: '2026-11-22', amount: 50, status: 'FUND' }),                                     // a fund row is not a document
];
const topUps: BalanceTopUp[] = [{ id: 'p1', vendorId: 'w_iata', vendorName: 'IATA', amount: 20000, note: 'PAYMENT', date: '2026-11-19', userId: 'u' }];

console.log('Which documents are IATA\'s');
check('IATA takes Turkish Airlines', vendorMatchesSource('IATA', 'Turkish Airlines'), true);
check('IATA takes Riyadh Air', vendorMatchesSource('IATA', 'Riyadh Air'), true);
check('IATA takes Emirates', vendorMatchesSource('IATA', 'Emirates'), true);
check('IATA does not take NSA', vendorMatchesSource('IATA', 'NSA'), false);
check('Turkish Airlines does not take IATA BSP', vendorMatchesSource('Turkish Airlines', 'IATA BSP'), false);

console.log('\nThe statement is the wallet, line by line');
const s = iataStatement(wallet, tickets, topUps);
check('closing = Vendor Credit balance', s.closing, calcVendorBalance(wallet, tickets, topUps));
check('closing = the last line\'s balance', s.closing, s.lines[s.lines.length - 1].balance);
check('opens on the wallet\'s day, at its opening balance', [s.from, s.opening], ['2026-11-16', 100000]);
check('lines: 5 documents and 1 payment', [s.lines.filter(l => l.kind === 'TICKET').length, s.lines.filter(l => l.kind === 'PAYMENT').length], [5, 1]);
check('charged = 6,675 + 2,528.80 + 4,460', s.charged, 13663.8);
check('refunded = 2,000 + 840', s.refunded, 2840);
check('paid 20,000', s.paid, 20000);
check('closing = 100,000 - 13,663.80 + 2,840 + 20,000', s.closing, 109176.2);
check('one document dated before the opening, left off', s.beforeOpening, 1);
const ks = s.lines.find(l => l.reqNum === 'KSACO379')!;
check('gross, commission and net as their sheet has them', [ks.gross, ks.commission, ks.cr, ks.dr], [8140, 1465, 6675, 0]);
const rf = s.lines.find(l => l.vendor === 'Riyadh Air')!;
check('a portal refund is a DR, gross negative', [rf.gross, rf.cr, rf.dr], [-840, 0, 840]);
const tkLine = s.lines.find(l => l.vendor === 'Turkish Airlines')!;
check('the portal stays the vendor', tkLine.status, 'ISSUE');

console.log('\nA range carries the balance in');
const r = iataStatement(wallet, tickets, topUps, { from: '2026-11-19', to: '2026-11-20' });
check('opening on the 19th = after the 17th and 18th', r.opening, 100000 - 6675 + 2000);
check('lines inside the range only', r.lines.map(l => l.date), ['2026-11-19', '2026-11-19', '2026-11-20']);
check('payment after the documents of its day', r.lines.map(l => l.kind), ['TICKET', 'PAYMENT', 'TICKET']);
check('closing of the range = its last balance', r.closing, r.lines[r.lines.length - 1].balance);
const early = iataStatement(wallet, tickets, topUps, { from: '2026-01-01' });
check('a range before the opening starts at the opening', early.from, '2026-11-16');

console.log('\nCard sales: on the statement, off the balance');
{
  const withCard = [...tickets, tk({ date: '2026-11-21', amount: 9000, commission: 200, totalDoc: 9200, fop: 'CC' } as Partial<Ticket>),
    tk({ date: '2026-11-21', amount: 1000, totalDoc: 1000, fop: 'CA' } as Partial<Ticket>)];
  const c = iataStatement(wallet, withCard, topUps);
  check('a card sale moves no balance', c.closing, s.closing - 1000);
  check('= Vendor Credit, which leaves card out too', c.closing, calcVendorBalance(wallet, withCard, topUps));
  const line = c.lines.find(l => l.card)!;
  check('the card line: gross shown, CR and DR 0', [line.gross, line.cr, line.dr, line.fop], [9200, 0, 0, 'CC']);
  check('card total = its net cost', c.card, 9000);
  check('documents with no form of payment counted', c.unstated, 5);
}

console.log('\nThe sales report (TJQ): FP read, a range-dated row says so');
{
  const PRE = [['Agy no', '86219136', '', 'Report date range', '25NOV-28NOV', '', 'Currency', 'AED'], ['Office', 'DXBAD32AQ'], ['Agent', 'ALL', '', 'Current date', '30-NOV-2026'], []];
  const H = ['SEQ NO', 'A/L', 'DOC NUMBER', 'TOTAL DOC', 'TAX', 'FEE', 'COMM', 'AGENT', 'FP', 'PAX NAME', 'AS', 'RLOC', 'TRNC'];
  const row = (doc: string, fp: string) => ['1', '065', doc, '1500.00', '200.00', '0.00', '0.00', '0.00', fp, 'TEST/PAX', 'AB', 'ABC123', 'TKTT'];
  const r = IATAParser.parse([row('5513853751', 'CC'), row('5513853752', 'CA'), row('5513853753', '')], H, 'AED', undefined, PRE);
  check('card, cash, unstated', r.rows.map(x => x.fop ?? ''), ['CC', 'CA', '']);
  check('dated the range\'s first day', r.rows[0].date, '2026-11-25');
  check('and carries the range', r.rows[0].dateRange, { from: '2026-11-25', to: '2026-11-28' });
  const one = IATAParser.parse([row('5513853751', 'CA')], H, 'AED', undefined, [['Agy no', '86219136', '', 'Report date range', '25NOV', '', 'Currency', 'AED'], ['Agent', 'ALL', '', 'Current date', '30-NOV-2026'], []]);
  check('a one-day report carries no range', one.rows[0].dateRange, undefined);
  check('fopOf reads CC with a card type', fopOf('CCVI'), 'CC');
}

console.log('\nA sales report uploaded again teaches held tickets how they were paid');
{
  const held = tk({ ticketNo: '5513853751', date: '2026-11-25', amount: 1500, totalDoc: 1500, reqNum: 'KSAML2989' });
  const again = { ...held, id: 'new', fop: 'CC', reqNum: '' } as Ticket;
  const d = detectDuplicatesAgainstExisting([again], [held]);
  check('an update, not a duplicate', [d.updates.length, d.duplicates.length, d.fresh.length], [1, 0, 0]);
  check('onto the held row', d.updates[0]?.id, held.id);
  check('carrying CC', d.updates[0]?.fop, 'CC');
  const merged = mergeImported([held], [], d.updates);
  check('the list on screen learns it, keeping the request', [merged[0].fop, merged[0].reqNum], ['CC', 'KSAML2989']);
  const same = detectDuplicatesAgainstExisting([{ ...again, fop: 'CC' }], [{ ...held, fop: 'CC' }]);
  check('known already: a duplicate', [same.updates.length, same.duplicates.length], [0, 1]);
}

console.log("\nA request from the team's Airtable never replaces one we hold");
{
  const held = tk({ ticketNo: '5513853702', amount: 1930, totalDoc: 1930, reqNum: 'UAEVP858' });
  const incoming = { ...held, id: 'n2', reqNum: 'UAEVP771', fop: 'CA' } as Ticket;
  const d = detectDuplicatesAgainstExisting([incoming], [held]);
  keepHeldRequests(d.updates, new Set(['5513853702']));
  check('still an update (it learns CA)', d.updates.length, 1);
  check('keeps UAEVP858', d.updates[0].reqNum, 'UAEVP858');
  check('no request change listed', (d.updates[0].changes ?? []).map(c => c.field), ['Paid by']);
  const d2 = detectDuplicatesAgainstExisting([incoming], [held]);
  keepHeldRequests(d2.updates, new Set());
  check('a request the file itself states still moves it', d2.updates[0].reqNum, 'UAEVP771');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
