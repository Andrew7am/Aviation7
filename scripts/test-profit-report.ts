/**
 * The Aviation profit page: what operations paid less what the tickets cost
 * us after refunds, by where it came from, with what is not settled apart.
 *
 *   npx tsx scripts/test-profit-report.ts
 */
import { profitReport, sourceTotals, groupTotals, totalSar, soldAtCost, refundedTickets, countKey } from '../src/core/helpers/profitReport';
import type { ProfitSheetRow } from '../src/core/helpers/aviationProfit';
import type { Ticket } from '../src/types';

let passed = 0, failed = 0;
const check = (label: string, got: unknown, want: unknown) => {
  const p = JSON.stringify(got) === JSON.stringify(want);
  p ? passed++ : failed++;
  console.log(`  ${p ? 'PASS' : 'FAIL'}  ${label}`);
  if (!p) console.log(`        got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
};
let n = 0;
const row = (serial: string, cost: number | null, o: Partial<ProfitSheetRow> = {}): ProfitSheetRow => ({ record_id: `r${++n}`, serials: serial ? [serial] : [], pnr: 'ABC123', status: 'Issued',
  req_num: 'KSAML1', net_cost: cost, refund_amount: null, currency: 'AED', issued_at: '2026-12-02T08:00:00Z', team_member: 'One', portal: 'IATA Portal (UAE)', airline: '', ticket_cell: serial, emd: '', ...o });
const back = (serial: string, cost: number | null, refund: number | null, o: Partial<ProfitSheetRow> = {}) => row(serial, cost, { status: 'Cancelled/Refunded', refund_amount: refund, issued_at: '2026-12-10T08:00:00Z', ...o });
const tk = (no: string, amount: number, o: Partial<Ticket> = {}): Ticket => ({ id: `t${++n}`, ticketNo: no, source: 'IATA BSP', status: amount < 0 ? 'REFUND' : 'ISSUE', amount, commission: 0,
  currency: 'AED', date: amount < 0 ? '2026-12-10' : '2026-12-02', pnr: 'ABC123', reportName: 'IATA BSP', reqNum: 'KSAML1', ...o } as Ticket);
const parts = (r: ReturnType<typeof profitReport>) => r.items.map(i => [i.profit, ...i.parts.map(p => `${p.source} ${p.amount}`)]);
const waiting = (r: ReturnType<typeof profitReport>) => r.aside.map(a => [a.kind, a.amount]);
const A = '5513900001', B = '5513900002', C = '5513900003';

console.log('\n1. Every ticket: what operations paid less what it cost us');
check('at the ticket price: the commission', parts(profitReport([row(A, 1000)], [tk(A, 900, { commission: 100 })])), [[100, 'COMMISSION 100']]);
check('above it: the commission and what was added', parts(profitReport([row(A, 1100)], [tk(A, 900, { commission: 100 })])), [[200, 'COMMISSION 100', 'ABOVE_PRICE 100']]);
check('part of the commission given away: what is left of it', parts(profitReport([row(A, 950)], [tk(A, 900, { commission: 100 })])), [[50, 'COMMISSION 50']]);
check('at cost, no commission: nothing', parts(profitReport([row(A, 1000)], [tk(A, 1000)])), [[0, 'AT_COST 0']]);
check('below cost: a loss', parts(profitReport([row(A, 990)], [tk(A, 1000)])), [[-10, 'BELOW_COST -10']]);
check('below cost with a commission: one loss, no commission beside it', parts(profitReport([row(A, 880)], [tk(A, 900, { commission: 100 })])), [[-20, 'BELOW_COST -20']]);

console.log('\n2. Refunds');
const sold = [row(A, 1000), tk(A, 1000)] as const;
check('all of it passed on', parts(profitReport([sold[0], back(A, 1000, 800)], [sold[1], tk(A, -800)])).sort(), [[0, 'AT_COST 0'], [0, 'REFUND_SAME 0']]);
check('part of it kept', parts(profitReport([sold[0], back(A, 1000, 700)], [sold[1], tk(A, -800)])), [[100, 'REFUND_KEPT 100'], [0, 'AT_COST 0']]);
check('marked AV: all of it, though it is on no sheet', parts(profitReport([sold[0]], [sold[1], tk(A, -800, { reqNum: 'KSAML1-AV' })])), [[800, 'AV 800'], [0, 'AT_COST 0']]);
const av = profitReport([], [tk(A, -800, { reqNum: 'KSAML1-AV' })]).items[0];
check('...under its request without the mark', av.req, 'KSAML1');
check('...and said when the ticket it refunds is not ours', av.warn, 'The ticket it refunds is not in our books');
check('the commission the airline took back with it is off the cash', parts(profitReport([], [tk(A, 1000, { date: '2026-05-01' }), tk(A, -700, { commission: -100, reqNum: 'KSAML1-AV' })])), [[700, 'AV 700']]);
check('a refund row of a ticket sold before 9 Nov is not a sale at the fee that was kept',
  parts(profitReport([row(A, 860, { issued_at: '2026-11-07T08:00:00Z' }), back(A, 320, 540, { issued_at: '2026-11-11T08:00:00Z' })], [tk(A, 860, { date: '2026-11-07' }), tk(A, -540, { date: '2026-11-11' })])), [[0, 'REFUND_SAME 0']]);
const own = [row(A, 860), back(A, 860, 840)], ownBooks = [tk(A, 860), tk('0079500001', -840, { relatedTicket: A })];
check('a refund filed under a number of its own is its ticket\'s', [parts(profitReport(own, ownBooks)).sort(), waiting(profitReport(own, ownBooks))], [[[0, 'AT_COST 0'], [0, 'REFUND_SAME 0']], []]);

console.log('\n3. Not settled: listed, in no total');
const undecided = profitReport([sold[0]], [sold[1], tk(A, -800)]);
check('a refund nobody gave an owner', [waiting(undecided), totalSar(undecided.items)], [[['UNDECIDED_REFUND', 800]], 0]);
check('...nor one whose row has no Refund Amount', waiting(profitReport([sold[0], back(A, null, null)], [sold[1], tk(A, -800)])), [['UNDECIDED_REFUND', 800]]);
check('bought and refunded in full, never on their sheet: nothing to settle', profitReport([], [tk(A, 500), tk(A, -500)]).aside, []);
check('a void their sheet still charges', waiting(profitReport([row(A, 1000)], [], { voided: [A] })), [['VOID_CHARGED', 1000]]);
check('not in our books yet', waiting(profitReport([row(A, 1000)], [])), [['SHEET_ONLY', 1000]]);
check('in our books, not on their sheet', waiting(profitReport([], [tk(A, 1000)])), [['BOOKS_ONLY', 1000]]);
check('an ADM is not a ticket of theirs', profitReport([], [tk('6000090001', 20, { status: 'ADM' })]).aside, []);

console.log('\n4. A price far from the cost waits for somebody to look');
const far = [row(A, 9550)], farBooks = [tk(A, 9950, { amount: 10150 })];
const asked = profitReport(far, farBooks);
check('600 below cost is not a loss yet', [waiting(asked), asked.items.length], [[['FAR_PRICE', -600]], 0]);
const said = (fingerprint: string) => [{ id: 'x', findingKey: countKey(asked.aside[0].key), fingerprint, note: '', createdBy: 'somebody' }];
const yes = profitReport(far, farBooks, { decisions: said(asked.aside[0].fingerprint!) });
check('counted once somebody says it is right', [parts(yes), yes.items[0].checkedBy, yes.aside], [[[-600, 'BELOW_COST -600']], 'somebody', []]);
check('...at those figures only', waiting(profitReport([{ ...far[0], net_cost: 9450 }], farBooks, { decisions: said(asked.aside[0].fingerprint!) })), [['FAR_PRICE', -700]]);
check('500 is counted', parts(profitReport([row(A, 1500)], [tk(A, 1000)])), [[500, 'ABOVE_PRICE 500']]);
check('a commission of any size is the airline\'s own figure', parts(profitReport([row(A, 10160)], [tk(A, 9294, { commission: 866 })])), [[866, 'COMMISSION 866']]);

console.log('\n5. Added up');
const many = profitReport([row(A, 1000.01), row(B, 777.77, { req_num: 'UAEVP2', team_member: 'Two', issued_at: '2026-11-20T08:00:00Z' }), row(C, 505, { currency: 'SAR' })],
  [tk(A, 900, { commission: 100.01 }), tk(B, 766.66, { reqNum: 'UAEVP2', date: '2026-11-20' }), tk(C, 500, { currency: 'SAR' })]);
const src = sourceTotals(many.items), sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;
check('dirhams at 1.02', totalSar(many.items), 118.34);
check('the sources add up to it', sum(src.map(s => s.sar)), 118.34);
check('...and so do the months', sum(src.flatMap(s => Object.values(s.months))), 118.34);
check('...and the requests', groupTotals(many.items, i => i.req).map(g => [g.key, g.sar]), [['KSAML1', 107.01], ['UAEVP2', 11.33]]);
check('...and the team', sum(groupTotals(many.items, i => i.member).map(g => g.sar)), 118.34);
check('tickets sold, and how many made nothing', soldAtCost(profitReport([row(A, 1000), row(B, 900)], [tk(A, 1000), tk(B, 800)]).items), { sold: 2, nothing: 1 });

console.log('\n6. Before 9 Nov');
const old = profitReport([row(A, 1200, { issued_at: '2026-10-02T08:00:00Z' })], [tk(A, 900, { commission: 100, date: '2026-10-02' })]);
check('their sheet had the cost: nothing is counted, the commission is said apart', [old.items.length, old.aside.length, old.earlierCommission], [0, 0, { AED: 100 }]);
check('a refund since then is looked for on their sheet by both its numbers', refundedTickets([tk('0079500001', -840, { relatedTicket: A }), tk(B, -10, { date: '2026-10-01' }), tk(C, 5)]), ['0079500001', A]);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
