/**
 * A file's prices: commission and the aviation team's markup, ticket by
 * ticket, and what keeps a file from closing.
 *
 *   npx tsx scripts/test-price-review.ts
 */
import { classify, priceReview, priceTotals, booksVsReview, BLOCKS_CLOSING, needsReason, blocksClosing } from '../src/core/helpers/priceReview';
import type { ProfitSheetRow } from '../src/core/helpers/aviationProfit';
import type { Ticket } from '../src/types';
import { compareTeamSheet } from '../src/core/helpers/teamSheetCompare';
import { parseTeamSheet } from '../src/core/parsers/teamSheet';
import { isAviationMarked, withoutAvMark } from '../src/core/helpers/aviationMark';
import { inSar, totalInSar } from '../src/core/helpers/sarTotal';
import { sheetDataIssues, chargesNotHeld } from '../src/core/helpers/sheetDataIssues';

let passed = 0, failed = 0;
const check = (label: string, got: unknown, want: unknown) => {
  const p = JSON.stringify(got) === JSON.stringify(want);
  p ? passed++ : failed++;
  console.log(`  ${p ? 'PASS' : 'FAIL'}  ${label}`);
  if (!p) console.log(`        got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
};
const row = (o: Partial<ProfitSheetRow>): ProfitSheetRow => ({ record_id: 'r1', serials: ['5513727400'], pnr: 'ABC123', status: 'Issued',
  req_num: 'KSAML2900', net_cost: 1100, currency: 'AED', issued_at: '2026-11-20T08:00:00Z', team_member: 'Kerolos Rrad',
  portal: 'IATA Portal (UAE)', airline: 'Emirates', ticket_cell: '176-5513727400', emd: '', ...o });
// The user's ticket: 1,000 fare, 100 commission, 900 to us.
const tk = (o: Partial<Ticket>): Ticket => ({ id: Math.random().toString(36).slice(2), ticketNo: '5513727400', source: 'IATA BSP', status: 'ISSUE',
  amount: 900, commission: 100, totalDoc: 1000, currency: 'AED', date: '2026-11-20', pnr: 'ABC123', reportName: 'IATA BSP', reqNum: 'KSAML2900', ...o } as Ticket);
const one = (netCost: number, ledger = [tk({})]) => {
  const l = priceReview([row({ net_cost: netCost })], ledger)[0];
  return [l.result, l.price, l.commission, l.net, l.markup, l.profit];
};

console.log('\n1. The user\'s example: 1,000 with 100 commission');
check('given at 1,100: 100 commission + 100 markup = 200', one(1100), ['MARKUP', 1000, 100, 900, 100, 200]);
check('given at 1,000: commission only', one(1000), ['COMMISSION_ONLY', 1000, 100, 900, 0, 100]);
check('given at 950: half the commission given away', one(950), ['PART_COMMISSION', 1000, 100, 900, -50, 50]);
check('given at 900: exactly net', one(900), ['EXACTLY_NET', 1000, 100, 900, -100, 0]);
check('given at 850: below net, a loss', one(850), ['BELOW_NET', 1000, 100, 900, -150, -50]);
check('a riyal either way is rounding: 900.80 is exactly net', one(900.8)[0], 'EXACTLY_NET');
check('...and 1,000.90 is commission only', one(1000.9)[0], 'COMMISSION_ONLY');
check('...but 898.50 is below net', one(898.5)[0], 'BELOW_NET');
check('no commission: given at the fare is exactly net', one(1000, [tk({ amount: 1000, commission: 0 })])[0], 'EXACTLY_NET');
check('Ibtekar: their 10-riyal fee is in our net (1,704), so 1,693.95 is below it',
  one(1693.95, [tk({ amount: 1704, commission: 0, totalDoc: 1693.95, source: 'Ibtekar', currency: 'AED' })]).slice(0, 2), ['BELOW_NET', 1704]);
check('classify on its own', [classify(1100, 900, 100), classify(1000, 900, 0)], ['MARKUP', 'MARKUP']);
check('only Below net and a refund above ours block closing', [...BLOCKS_CLOSING].sort(), ['BELOW_NET', 'REFUND_ABOVE']);

console.log('\n2. What is not compared');
check('before 9 Nov: counts only', priceReview([row({ issued_at: '2026-11-08T20:00:00Z' })], [tk({})]).length, 0);
check('not in our books', priceReview([row({})], []).map(l => [l.result, l.why]), [['NOT_COMPARED', 'Not in our books yet']]);
check('voided: never profit or loss - but their charge for it is said, not dropped',
  priceReview([row({})], [tk({})], { voided: ['5513727400'] }).map(l => [l.result, l.toOps, l.profit, l.why?.startsWith('Voided in ours')]),
  [['NOT_COMPARED', 1100, null, true]]);
check('our AED ticket priced in SAR is compared at the peg',
  priceReview([row({ currency: 'SAR', net_cost: 1100 * 3.75 / 3.6725 })], [tk({})]).map(l => [l.result, l.converted]), [['MARKUP', true]]);

console.log('\n3. One request');
const ledger = [tk({}), tk({ ticketNo: '5513727401', reqNum: 'UAEVP771' })];
const rows = [row({}), row({ record_id: 'r2', serials: ['5513727401'], req_num: 'UAEVP771' })];
check('only that request', priceReview(rows, ledger, { requests: ['UAEVP771'] }).map(l => l.docs[0]), ['5513727401']);
check('found by our request when theirs is blank',
  priceReview([row({ req_num: '' })], [tk({})], { requests: ['KSAML2900'] }).length, 1);

console.log('\n4. Refunds: their Refund Amount against what the supplier gave us');
const ref = (given: number | null, back: number | null) => priceReview(
  [row({ record_id: 'x', status: 'Cancelled/Refunded', net_cost: 200, refund_amount: given })],
  back === null ? [] : [tk({ amount: -back, commission: 0, status: 'REFUND' })])
  .filter(l => l.kind === 'REFUND').map(l => [l.result, l.net, l.toOps, l.profit, l.why ?? '']);
check('gave back what we got', ref(800, 800), [['REFUND_SAME', 800, 800, 0, '']]);
check('gave back less: the rest is ours', ref(750, 800), [['REFUND_KEPT', 800, 750, 50, '']]);
check('gave back more: a loss', ref(850, 800), [['REFUND_ABOVE', 800, 850, -50, '']]);
check('no Refund Amount on their sheet', ref(null, 800).map(x => [x[0], x[4]]), [['NOT_COMPARED', 'No Refund Amount on their sheet']]);
check('not refunded to us yet', ref(800, null).map(x => [x[0], x[4]]), [['NOT_COMPARED', 'Refund not in our books yet']]);
// 4862479143 on KSAML2533 (21 Dec 2026): no Refund Amount, but the row's Net Cost is exactly what came back.
{
  const nc = (net: number, back: number, sold = 0) => priceReview(
    [row({ record_id: 'x', status: 'Cancelled/Refunded', net_cost: net, refund_amount: null })],
    [tk({ amount: sold, commission: 0 }), tk({ id: 'r', amount: -back, commission: 0, status: 'REFUND' })])
    .filter(l => l.kind === 'REFUND').map(l => [l.result, l.toOps]);
  check('Net Cost equal to our refund is the refund', nc(448.5, 448.5), [['REFUND_SAME', 448.5]]);
  check('a Net Cost that is also the sale is still not read as the refund', nc(800, 800, 800), [['NOT_COMPARED', 0]]);
  check('a Net Cost that is not our refund is not read as it', nc(251, 305.9), [['NOT_COMPARED', 0]]);
}

console.log('\n5. Totals add up');
const lines = priceReview([
  row({}), row({ record_id: 'r2', serials: ['5513727402'], net_cost: 850 }),
  row({ record_id: 'r3', serials: ['5513727403'], status: 'Cancelled/Refunded', net_cost: null, refund_amount: 750 }),
], [tk({}), tk({ ticketNo: '5513727402' }), tk({ ticketNo: '5513727403', amount: -800, commission: 0 })]);
const [t] = priceTotals(lines);
check('commission, markup, below price, refunds', [t.commission, t.markup, t.belowPrice, t.refunds], [200, 100, -150, 50]);
check('profit = commission + markup + below price + refunds', t.profit, 200);
check('...and the same as to operations less our net, plus refunds', t.profit, (1100 + 850) - (900 + 900) + 50);
check('counted per result', Object.entries(t.counts).sort(), [['BELOW_NET', 1], ['MARKUP', 1], ['REFUND_KEPT', 1]]);
check('two currencies are never summed', priceTotals(priceReview([row({}), row({ record_id: 'r2', serials: ['5513727401'], currency: 'EUR' })],
  [tk({}), tk({ ticketNo: '5513727401', currency: 'EUR' })]), false).map(x => x.currency), ['AED', 'EUR']);

check('charged = our net + commission + aviation profit', [t.charged, t.net, t.commission, t.aviation], [1200, 1000, 200, 0]);
{
  // The user's file: 100,000 charged = 80,000 net + 10,000 commission + 10,000 aviation.
  const [f] = priceTotals(priceReview([row({ net_cost: 100000 })], [tk({ amount: 80000, commission: 10000, totalDoc: 90000 })]), false);
  check("the user's 100k file", [f.charged, f.net, f.commission, f.aviation, f.profit], [100000, 80000, 10000, 10000, 20000]);
}
{
  // A refund of a 1,000 fare: the supplier keeps back its 100 commission and pays 900.
  const r = (given: number) => priceReview([row({ record_id: 'x', status: 'Cancelled/Refunded', refund_amount: given })],
    [tk({ amount: -900, commission: -100, totalDoc: 1000, status: 'REFUND' })]).filter(l => l.kind === 'REFUND')
    .map(l => [l.result, l.price, l.commission, l.net, l.markup, l.profit]);
  check('full fare back to operations: commission goes, the team loses nothing', r(1000), [['REFUND_SAME', 1000, -100, 900, 0, -100]]);
  check('900 back to operations: the team kept the 100', r(900), [['REFUND_KEPT', 1000, -100, 900, 100, 0]]);
  check('1,100 back: above the refund, a loss to explain', r(1100), [['REFUND_ABOVE', 1000, -100, 900, -100, -200]]);
}

console.log('\n5b. A row priced per ticket, with EMD rows beside it (UAEVP771/858)');
{
  const ls = priceReview([
    row({ serials: ['5513853657', '5513853658', '5513853659'], net_cost: 17920 }),
    ...['5513853657', '5513853658', '5513853659'].map((t, i) => row({ record_id: 'e' + i, serials: [t], net_cost: 2870, emd: `065-194993339${3 + i}` })),
  ], [...['5513853657', '5513853658', '5513853659'].map(t => tk({ ticketNo: t, amount: 17920, commission: 0 })),
      ...[3, 4, 5].map(i => tk({ ticketNo: `194993339${i}`, amount: 2870, commission: 0 }))]);
  check('17,920 is each ticket\'s: 3 x 17,920 + 3 x 2,870 = ours, exactly net', ls.map(l => [l.result, l.toOps, l.net]), [['EXACTLY_NET', 62370, 62370]]);
}

console.log('\n6. The count review leaves prices from 9 Nov to this');
const verdicts = (issued: string, cost: string, refund = '') => compareTeamSheet(parseTeamSheet(
  ['Ticket Number,PNR,Status,Req Num,Net Cost,Refund Amount,Issued Date & Time,Total Cost with Currency',
   `176-5513727400,ABC123,Issued,KSAML2900,${cost},,${issued},${cost} AED`,
   ...(refund ? [`176-5513727400,ABC123,Cancelled/Refunded,KSAML2900,100,${refund},${issued},100 AED`] : [])].join('\n')).rows,
  [tk({ date: issued.split('/').reverse().join('-') }),
   ...(refund ? [tk({ amount: -800, commission: 0, status: 'REFUND', transactionType: 'REFUND', totalDoc: 800 } as Partial<Ticket>)] : [])],
  ['KSAML2900']).findings.map(f => f.verdict).filter(v => v !== 'OK');
check('below our net on 20 Nov: not a Price differs, the price review asks why', verdicts('20/11/2026', '700'), []);
check('...but on 1 Nov it is still one', verdicts('01/11/2026', '700'), ['PRICE_DIFFERS']);
check('a refund above ours on 20 Nov: the price review, not Refund differs', verdicts('20/11/2026', '1000', '850'), []);
check('...and on 1 Nov still Refund differs', verdicts('01/11/2026', '1000', '850'), ['REFUND_DIFFERS']);

console.log('\n7. Refunds marked AV: the aviation team\'s hidden profit (KSAML2747-AV)');
check('the mark', ['KSAML2747-AV', 'KSAML2425 - KSAFM2786 - AV', 'KSAML2747', 'UAEVP771', 'KSAML2747 av'].map(isAviationMarked), [true, true, false, false, true]);
check('the request under it', ['KSAML2747-AV', 'KSAML2425 - KSAFM2786 - AV', 'KSAML2747'].map(withoutAvMark), ['KSAML2747', 'KSAML2425 - KSAFM2786', 'KSAML2747']);
{
  const sale = tk({ ticketNo: '5513727231', amount: 1670, commission: 0, date: '2026-10-25', reqNum: 'KSAML2747' });
  const av = tk({ ticketNo: '5513727231', amount: -1250, commission: 0, status: 'REFUND', transactionType: 'REFUND', date: '2026-11-09', reqNum: 'KSAML2747-AV' } as Partial<Ticket>);
  const ls = priceReview([], [sale, av], { requests: ['KSAML2747'] });
  check('all of it is aviation profit, whatever the date', ls.map(l => [l.result, l.req, l.net, l.toOps, l.markup]), [['AV_PROFIT', 'KSAML2747', 1250, 0, 1250]]);
  const [t] = priceTotals(ls, false);
  check('...charged stays, our net drops, aviation rises', [t.charged, t.net, t.commission, t.aviation], [0, -1250, 0, 1250]);
  check('not in another request', priceReview([], [sale, av], { requests: ['KSAML2771'] }).length, 0);
  const csv = ['Ticket Number,PNR,Status,Req Num,Net Cost,Issued Date & Time,Total Cost with Currency',
    '176-5513727231,ABC123,Issued,KSAML2747,1670,25/10/2026,1670 AED'].join('\n');
  const rep = compareTeamSheet(parseTeamSheet(csv).rows, [sale, av], ['KSAML2747']);
  check('the sheet check leaves it out of the counts: no refund missing, not misfiled',
    [rep.findings.map(f => f.verdict).filter(v => v !== 'OK'), rep.docTypes.refunds.ours, rep.aviationMarked.map(x => x.ticketNo)],
    [[], 0, ['5513727231']]);
  const unmarked = { ...av, reqNum: 'KSAML2747' };
  check('...while the same refund unmarked is still one their sheet lacks',
    compareTeamSheet(parseTeamSheet(csv).rows, [sale, unmarked], ['KSAML2747']).findings.map(f => f.verdict).filter(v => v !== 'OK'), ['REFUND_NOT_ON_SHEET']);
}

console.log('\n8. The file in riyals too: AED x 1.02 (the user, 26 Nov)');
check('KSAML2747 charged: 40,560 AED + 4,692.14 SAR', inSar({ AED: 40560, SAR: 4692.14 }), { sar: 46063.34, left: [] });
check('another currency is left out and named', inSar({ SAR: 100, EUR: 403 }), { sar: 100, left: ['EUR'] });
{
  const ls = priceReview([row({ net_cost: 1100 }), row({ record_id: 'r2', serials: ['5513727401'], currency: 'SAR', net_cost: 500 })],
    [tk({}), tk({ ticketNo: '5513727401', currency: 'SAR', amount: 450, commission: 0 })]);
  const t = totalInSar(priceTotals(ls, false))!;
  check('the price totals as one riyal figure', [t.currency, t.charged, t.net, t.commission, t.aviation], ['SAR', 1622, 1368, 102, 152]);
  check('...and it still adds up', Math.round((t.net + t.commission + t.aviation) * 100) / 100, t.charged);
}

console.log('\n9. A whole file: what operations was charged is their sheet, whatever the date');
{
  const old = { issued_at: '2026-10-20T08:00:00Z' };
  const rows = [row({ ...old, net_cost: 1200 }), row({ ...old, record_id: 'r2', serials: ['5513727401'], net_cost: 850 })];
  const ledger = [tk({ date: '2026-10-20' }), tk({ ticketNo: '5513727401', date: '2026-10-20' })];
  check('without it, a file before 9 Nov has no prices', priceReview(rows, ledger, { requests: ['KSAML2900'] }).length, 0);
  const ls = priceReview(rows, ledger, { requests: ['KSAML2900'], wholeFile: true });
  check('with it: their 1,200 on our 1,000 fare is 200 to the team', ls.map(l => [l.result, l.toOps, l.price, l.markup, l.early]),
    [['MARKUP', 1200, 1000, 200, true], ['BELOW_NET', 850, 1000, -150, true]]);
  const [t] = priceTotals(ls, false);
  check('charged is their sheet: 1,200 + 850', [t.charged, t.net, t.commission, t.aviation], [2050, 1800, 200, 50]);
  check('before 9 Nov: never asked about, never holding the file', ls.map(l => [needsReason(l), blocksClosing(l)]), [[false, false], [false, false]]);
  const now = priceReview([row({ net_cost: 850 })], [tk({})], { wholeFile: true });
  check('...while from 9 Nov the same is asked about and holds it', now.map(l => [needsReason(l), blocksClosing(l)]), [[true, true]]);
}

console.log('\n10. KSAML2771: their currency, our books (26 Nov 2026)');
{
  // Their 3,960 SAR on our 3,960 AED: our figure in the wrong currency, not 84 riyals below net.
  const wrong = priceReview([row({ net_cost: 3960, currency: 'SAR' })], [tk({ amount: 3960, commission: 0, totalDoc: 3960 })]);
  check('the same figure in SAR is a currency written wrong, compared in AED', wrong.map(l => [l.result, l.asOurs, l.currency, l.writtenAs, l.toOps, l.net]),
    [['CURRENCY_WRONG', 'EXACTLY_NET', 'AED', 'SAR', 3960, 3960]]);
  check('...and it is not a loss to explain', wrong.map(l => [needsReason(l), blocksClosing(l)]), [[true, false]]);
  const loss = priceReview([row({ net_cost: 900, currency: 'SAR' })], [tk({ amount: 1000, commission: 0, totalDoc: 1000 })]);
  check('a real difference in SAR is still converted, and still below net', loss.map(l => [l.result, l.currency]), [['BELOW_NET', 'SAR']]);
  const fare = priceReview([row({ net_cost: 1000, currency: 'SAR' })], [tk({})]);
  check('their figure equal to our fare (net + commission) is the same mistake', fare.map(l => [l.result, l.asOurs]), [['CURRENCY_WRONG', 'COMMISSION_ONLY']]);

  // Their 808.40 USD, booked in ours as 2,969.74 AED: into dirhams at the rate it was booked at.
  const usd = priceReview([row({ net_cost: 808.4, currency: 'USD' })],
    [tk({ amount: 2969.74, commission: 0, totalDoc: 2969.74, originalCurrency: 'USD', originalAmount: 808.4 } as Partial<Ticket>)]);
  check('dollars on their sheet become our dirhams, at our booked rate', usd.map(l => [l.result, l.currency, l.toOps, l.net, l.theirs?.currency, l.theirs?.amount, l.theirs?.ownRate]),
    [['EXACTLY_NET', 'AED', 2969.74, 2969.74, 'USD', 808.4, true]]);
  const usdPeg = priceReview([row({ net_cost: 1000, currency: 'USD' })], [tk({ amount: 3600, commission: 0, totalDoc: 3600 })]);
  check('...at the peg when it was not booked from dollars', usdPeg.map(l => [l.currency, l.toOps, l.result, l.theirs?.ownRate]), [['AED', 3672.5, 'MARKUP', false]]);
  const eur = priceReview([row({ net_cost: 400, currency: 'EUR' })],
    [tk({ amount: 1700, commission: 0, totalDoc: 1700, originalCurrency: 'EUR', originalAmount: 400 } as Partial<Ticket>)]);
  check('euros booked in dirhams too: no peg, the booked rate', eur.map(l => [l.result, l.currency, l.toOps]), [['EXACTLY_NET', 'AED', 1700]]);
  const eurNo = priceReview([row({ net_cost: 400, currency: 'EUR' })], [tk({ amount: 1700, commission: 0, totalDoc: 1700 })]);
  check('...and with no booked rate, euros are not compared', eurNo.map(l => l.result), ['NOT_COMPARED']);
  const refundUsd = priceReview([row({ status: 'Cancelled', net_cost: null, refund_amount: 808.4, currency: 'USD' })],
    [tk({ amount: -2969.74, commission: 0, status: 'REFUND', originalCurrency: 'USD', originalAmount: -808.4 } as Partial<Ticket>)]);
  check('a refund in dollars, into dirhams the same way', refundUsd.map(l => [l.result, l.currency, l.toOps, l.net]), [['REFUND_SAME', 'AED', 2969.74, 2969.74]]);

  // A dollar total that is left goes into riyals as dirhams first.
  check('Total in SAR: a dollar is 3.6725 dirhams, then 1.02', inSar({ USD: 100 }).sar, 374.6);

  // Their sheet beside our ticket list.
  const t1 = tk({ id: 'a' }), t2 = tk({ id: 'b', ticketNo: '5513727401', reqNum: 'KSAFM2864' }),
    t3 = tk({ id: 'c', ticketNo: '5513727402', amount: -3120, commission: 0, status: 'REFUND' });
  const rows = [row({}), row({ record_id: 'r2', serials: ['5513727401'], net_cost: 26870 }),
    row({ record_id: 'r3', serials: ['5513727402'], status: 'Cancelled', net_cost: null, refund_amount: null })];
  const ls = priceReview(rows, [t1, t2, t3], { requests: ['KSAML2900'], wholeFile: true });
  const v = booksVsReview(ls, [t1, t3]);
  check('the ticket list is ours; the review is theirs', [v.ours, v.review], [{ AED: -2220 }, { AED: 1800 }]);
  check('what moves one from the other is named', v.gaps.map(g => [g.docs.join('/'), g.why.split(';')[0].split(':')[0], g.ours, g.review]).sort((x, y) => String(x[0]).localeCompare(String(y[0]))), [
    ['5513727401', 'On their sheet for KSAML2900', {}, { AED: 900 }],
    ['5513727402', 'Left out of the review', { AED: -3120 }, {}],
  ]);
  check('...and adds up: list + gaps = review', Math.round((v.ours.AED + v.gaps.reduce((n, g) => n + (g.review.AED ?? 0) - (g.ours.AED ?? 0), 0)) * 100) / 100, v.review.AED);
}

console.log('\n11. A sale later refunded: their row turned Cancelled/Refunded (KSAML1145)');
{
  // Their one row: charged 2,140, then 2,000 given back. Ours: the sale and the refund.
  const ledger = [tk({ amount: 2140, commission: 0, totalDoc: 2140 }), tk({ amount: -2100, commission: 0, status: 'REFUND' })];
  const ls = priceReview([row({ status: 'Cancelled/Refunded', net_cost: 2140, refund_amount: 2000 })], ledger, { wholeFile: true });
  check('the sale is counted, then the refund', ls.map(l => [l.kind, l.result, l.toOps, l.net]), [['REFUND', 'REFUND_KEPT', 2000, 2100], ['SALE', 'EXACTLY_NET', 2140, 2140]]);
  const [t] = priceTotals(ls, false);
  check('charged = 2,140 - 2,000; our net = 2,140 - 2,100', [t.charged, t.net, t.aviation], [140, 40, 100]);
  check('...and the ticket list agrees with the review', booksVsReview(ls, ledger).gaps.length, 0);
  // A refund on a row of its own beside the Issued row is only the refund.
  const two = priceReview([row({ net_cost: 2140 }), row({ record_id: 'r2', status: 'Cancelled/Refunded', net_cost: 2140, refund_amount: 2000 })], ledger, { wholeFile: true });
  check('...never the sale twice', two.filter(l => l.kind === 'SALE').length, 1);
}

console.log('\n12. Charged to operations is all of their sheet (KSAML2779, 29 Nov 2026)');
{
  // Four compared at 3,987.00, and two 10.00 rows not in our books yet: their sheet says 4,007.00.
  const rows = [row({ net_cost: 1012, currency: 'SAR' }), row({ record_id: 'r2', serials: ['4862607005'], net_cost: 10, currency: 'SAR' })];
  const [t] = priceTotals(priceReview(rows, [tk({ amount: 925, commission: 0, totalDoc: 925, currency: 'SAR' })]), false);
  check('charged = 1,012 + 10, the line not compared included', [t.charged, t.uncompared], [1022, 10]);
  check('...and still adds up: net + commission + aviation + not compared', Math.round((t.net + t.commission + t.aviation + t.uncompared) * 100) / 100, t.charged);
  // Those two 10.00 rows were free reissues, in our books at 0.00: compared, the 10.00 the team's.
  const free = priceReview([row({ status: 'Reissue', serials: ['4862607005'], net_cost: 10, currency: 'SAR' })],
    [tk({ ticketNo: '4862607005', amount: 0, commission: 0, totalDoc: 0, currency: 'SAR' })]);
  check('a free reissue at 0.00 in ours is compared: 10.00 markup', free.map(l => [l.result, l.net, l.toOps, l.markup]), [['MARKUP', 0, 10, 10]]);
}

console.log('\n13. No row of theirs left out (29 Nov 2026)');
{
  // A refund on a PNR with no ticket number, charged 4,530 and never refunded.
  const ls = priceReview([row({ serials: ['ZVXLXN'], pnr: 'ZVXLXN', status: 'Cancelled/Refunded', net_cost: 4530, currency: 'SAR' })], [], { wholeFile: true });
  check('a booking-reference row is said, with why', ls.map(l => [l.result, l.toOps, l.why?.startsWith('No ticket number')]), [['NOT_COMPARED', 4530, true]]);
  const [t] = priceTotals(ls, false);
  check('...and is in what operations was charged', [t.charged, t.uncompared], [4530, 4530]);
}

console.log('\n14. Their sheet the way the team writes it (29 Nov 2026, all 375 files)');
{
  const sale = tk({ amount: 2410, commission: 0, totalDoc: 2410 }), back = tk({ amount: -2095, commission: 0, status: 'REFUND' });
  // A refund row repeats the Net Cost of its Issued row: the same charge, not a second.
  const rows = [row({ net_cost: 2410 }), row({ record_id: 'r2', status: 'Cancelled/Refunded', net_cost: 2410, refund_amount: 2095 })];
  const [a] = priceTotals(priceReview(rows, [sale, back], { wholeFile: true }), false);
  check('refund row repeating the Net Cost: charged 2,410 - 2,095', a.charged, 315);
  // An Issued row with a Refund Amount and its status left as it was.
  const [b2] = priceTotals(priceReview([row({ net_cost: 2410, refund_amount: 2095 })], [sale, back], { wholeFile: true }), false);
  check('Issued row with a Refund Amount: the refund is taken off', b2.charged, 315);
  // A void row carrying a Refund Amount: operations got it back.
  const [c2] = priceTotals(priceReview([row({ net_cost: 773.5, currency: 'SAR' }), row({ record_id: 'r2', status: 'Void', net_cost: null, refund_amount: 773.5, currency: 'SAR' })],
    [tk({ amount: 773.5, commission: 0, currency: 'SAR' })], { wholeFile: true, voided: ['5513727400'] }), false);
  check('a voided ticket charged then given back: nothing charged', c2?.charged ?? 0, 0);
  // One booking across two requests: each file keeps only its own rows.
  const t1 = tk({ id: 'a', reqNum: 'UAEVP771', amount: 17920, commission: 0 }), t2 = tk({ id: 'b', ticketNo: '1949933393', reqNum: 'UAEVP858', amount: 2870, commission: 0 });
  // the EMD row names the ticket in its EMD column, which joins the two rows into one booking
  const both = [row({ req_num: 'UAEVP771', net_cost: 17920 }), row({ record_id: 'r2', req_num: 'UAEVP858', serials: ['1949933393'], emd: '176-5513727400', net_cost: 2870 })];
  const f771 = priceTotals(priceReview(both, [t1, t2], { requests: ['UAEVP771'], wholeFile: true }), false)[0];
  const f858 = priceTotals(priceReview(both, [t1, t2], { requests: ['UAEVP858'], wholeFile: true }), false)[0];
  check('...it is one booking, cut to the file', priceReview(both, [t1, t2], { requests: ['UAEVP858'], wholeFile: true }).map(l => l.split), [['UAEVP771']]);
  check('a booking across two files: each charged its own rows', [f771.charged, f771.net, f858.charged, f858.net], [17920, 17920, 2870, 2870]);
  // Their rows in two currencies are said in each, never added into one.
  const mixed = priceReview([row({ net_cost: 2510 }), row({ record_id: 'r2', net_cost: 95, currency: 'EUR' })], [tk({ amount: 2510, commission: 0 })], { wholeFile: true });
  check('rows in AED and EUR: one line in each', mixed.map(l => [l.currency, l.toOps]).sort(), [['AED', 2510], ['EUR', 95]]);
}

console.log('\n15. Data not right: the same list for the review and the bell');
{
  const kinds = (ls: ReturnType<typeof priceReview>, rows: ProfitSheetRow[] = []) => sheetDataIssues(ls, rows).map(i => [i.kind, i.amount]);
  // A void still charged; one charged and given back in full is settled.
  const vRows = [row({ net_cost: 9980 })];
  check('void in ours, charged on theirs', kinds(priceReview(vRows, [tk({})], { wholeFile: true, voided: ['5513727400'] }), vRows), [['VOID_CHARGED', 9980]]);
  const vBack = [row({ net_cost: 6260 }), row({ record_id: 'r2', status: 'Cancelled/Refunded', net_cost: 6260, refund_amount: 6260 })];
  check('...charged and given back in full: nothing', kinds(priceReview(vBack, [tk({})], { wholeFile: true, voided: ['5513727400'] }), vBack), []);
  // Refunded in ours, no Refund Amount on theirs.
  const nr = [row({ net_cost: 2410 }), row({ record_id: 'r2', status: 'Cancelled/Refunded', net_cost: 2410 })];
  check('refunded in ours with no Refund Amount', kinds(priceReview(nr, [tk({ amount: 2410, commission: 0 }), tk({ amount: -2095, commission: 0, status: 'REFUND' })], { wholeFile: true }), nr),
    [['NO_REFUND_AMOUNT', 2095]]);
  // A Refund Amount on a row left Issued, refunded in ours too.
  const live = [row({ net_cost: 2410, refund_amount: 2095 })];
  check('Refund Amount on a row still Issued', kinds(priceReview(live, [tk({ amount: 2410, commission: 0 }), tk({ amount: -2095, commission: 0, status: 'REFUND' })], { wholeFile: true }), live),
    [['REFUND_ON_LIVE_ROW', 2095]]);
  // Currency written wrong, two currencies, no ticket number.
  check('currency written wrong', kinds(priceReview([row({ net_cost: 3960, currency: 'SAR' })], [tk({ amount: 3960, commission: 0 })])), [['CURRENCY_WRONG', 3960]]);
  check('one booking in two currencies', kinds(priceReview([row({ net_cost: 2510 }), row({ record_id: 'r2', net_cost: 95, currency: 'EUR' })], [tk({ amount: 2510, commission: 0 })], { wholeFile: true })),
    [['TWO_CURRENCIES', 2510]]);
  check('no ticket number', kinds(priceReview([row({ serials: ['ZF94RO'], pnr: 'ZF94RO', status: 'Cancelled/Refunded', net_cost: 4920 })], [], { wholeFile: true })), [['NO_TICKET_NUMBER', 4920]]);
  check('a clean ticket: nothing', kinds(priceReview([row({})], [tk({})])), []);
}

console.log('\n15b. A charge with nothing readable in the ticket column (UAEVP923, 28 Dec 2026)');
{
  const bag = (o: Partial<ProfitSheetRow> = {}) => row({ record_id: 'bag', serials: [], ticket_cell: '1pc', pnr: 'AAA111', portal: 'IATA Portal (UAE)',
    net_cost: 370, currency: 'AED', issued_at: '2026-12-28T18:49:00Z', req_num: 'UAEVP923', ...o });
  const seat = row({ record_id: 'main', serials: ['5514101156'], pnr: 'AAA111', net_cost: 3210, issued_at: '2026-12-28T16:39:00Z' });
  const main = tk({ id: 'm', ticketNo: '5514101156', pnr: 'AAA111', amount: 3210 });
  const said = (rows: ProfitSheetRow[], ours: any[] = [main]) => chargesNotHeld(rows, ours).map(i => [i.kind, i.docs[0], i.amount, i.currency]);
  const it = [['NO_TICKET_NUMBER', 'AAA111', 370, 'AED']];
  check('said, though its booking has a ticket of ours', said([seat, bag()]), it);
  check('...naming what the cell reads', /reads "1pc"/.test(chargesNotHeld([seat, bag()], [main])[0]?.detail ?? ''), true);
  check('...and "---" reads as blank', /is blank/.test(chargesNotHeld([seat, bag({ ticket_cell: '---' })], [main])[0]?.detail ?? ''), true);
  check('answered when the bag comes in on the booking', said([seat, bag()], [main, tk({ id: 'e', ticketNo: '1949930001', pnr: 'AAA111', amount: 370 })]), []);
  check('one bag in ours answers one of two', said([seat, bag(), bag({ record_id: 'bag2', net_cost: 150 })],
    [main, tk({ id: 'e', ticketNo: '1949930001', pnr: 'AAA111', amount: 370 })]), [['NO_TICKET_NUMBER', 'AAA111', 150, 'AED']]);
  check('answered when the team writes the number', said([seat, bag({ serials: ['1949930001'] })]), []);
  check('...or writes it in the EMD column', said([seat, bag({ emd: '125-1949930001' })]), []);
  check('not for a row on hold, void or free', said([bag({ status: 'On Hold' }), bag({ status: 'Void' }), bag({ net_cost: 0 })]), []);
  check('not for a carrier sold by PNR: To Review asks about it', said([bag({ portal: 'flydubai' }), bag({ portal: 'AL Website' }), bag({ portal: 'F3' }), bag({ portal: 'Air India Express' })]), []);
  check('not for a row from before 1 October', said([bag({ issued_at: '2026-09-24T10:00:00Z' })]), []);
  check('a website row with no booking reference either: said, To Review cannot ask', said([bag({ portal: 'AL Website', pnr: '' })]), [['NO_TICKET_NUMBER', '1pc', 370, 'AED']]);
}

console.log('\n15c. A second charge under a number we hold once (UAECO854, 5 Nov 2026)');
{
  const web = (o: Partial<ProfitSheetRow> = {}) => row({ record_id: 'fare', serials: ['WEB111'], ticket_cell: 'WEB111', pnr: 'WEB111', portal: 'Air India Express',
    net_cost: 1945.68, currency: 'AED', issued_at: '2026-11-01T10:00:00Z', req_num: 'UAECO842', ...o });
  const more = web({ record_id: 'change', status: 'Reissue', net_cost: 84, issued_at: '2026-11-05T10:00:00Z', req_num: 'UAECO854' });
  const held = tk({ id: 'w', ticketNo: 'WEB111', pnr: 'WEB111', amount: 1945.68, reqNum: 'UAECO842' });
  const said = (rows: ProfitSheetRow[], ours: any[] = [held]) => chargesNotHeld(rows, ours).map(i => [i.kind, i.docs[0], i.amount, i.req]);
  const it = [['SECOND_CHARGE', 'WEB111', 84, 'UAECO854']];
  check('the 84.00 is said, on its own request', said([web(), more]), it);
  check('...whichever row comes first', said([more, web()]), it);
  check('...naming what we hold and where', /1,945\.68 AED, UAECO842/.test(chargesNotHeld([web(), more], [held])[0]?.detail ?? ''), true);
  check('one charge, one sale: nothing', said([web()]), []);
  check('answered by a second sale on the number', said([web(), more], [held, tk({ id: 'x', ticketNo: 'WEB111', pnr: 'WEB111', amount: 84 })]), []);
  check('...or on the booking, under a number of its own', said([web(), more], [held, tk({ id: 'x', ticketNo: 'WEB111-2', pnr: 'WEB111', amount: 84 })]), []);
  check('both entered as one figure of ours: nothing', said([web(), more], [tk({ id: 'w', ticketNo: 'WEB111', pnr: 'WEB111', amount: 2029.68 })]), []);
  check('the same price twice is said to be so', /same price/.test(chargesNotHeld([web(), web({ record_id: 'again' })], [held])[0]?.detail ?? ''), true);
  check('a number we do not hold at all is To Review\'s', said([web(), more], []), []);
  check('a void or refunded row is not a charge', said([web(), web({ ...more, status: 'Void' }), web({ ...more, record_id: 'r', status: 'Cancelled/Refunded' })]), []);
  check('dollars against our dirhams: the nearer row is ours', said([web({ net_cost: 602, currency: 'USD' }), web({ record_id: 'bag', net_cost: 94, currency: 'USD' })],
    [tk({ id: 'w', ticketNo: 'WEB111', pnr: 'WEB111', amount: 344.98 })]), [['SECOND_CHARGE', 'WEB111', 602, 'UAECO842']]);
  check('a currency with no fixed rate is still said', said([web(), web({ ...more, currency: 'EUR' })]), it);
  const two = row({ record_id: 'pair', serials: ['5514100001', '5514100002'], pnr: 'BBB222', net_cost: 2000, issued_at: '2026-11-03T10:00:00Z' });
  const ours2 = [tk({ id: 'p1', ticketNo: '5514100001', pnr: 'BBB222', amount: 1000 }), tk({ id: 'p2', ticketNo: '5514100002', pnr: 'BBB222', amount: 1000 })];
  check('one price for two tickets takes both', said([two], ours2), []);
  check('their reissue under the old number, ours under the new one', said([row({ record_id: 'old', serials: ['5514100001'], pnr: 'BBB222', net_cost: 1000, issued_at: '2026-11-03T10:00:00Z' }),
    row({ record_id: 'new', serials: ['5514100001'], pnr: 'BBB222', status: 'Reissue', net_cost: 300, issued_at: '2026-11-04T10:00:00Z' }),
    row({ record_id: 'ref', serials: ['5514100009'], pnr: 'BBB222', status: 'Cancelled/Refunded', net_cost: 0, refund_amount: 900, issued_at: '2026-11-09T10:00:00Z' })],
    [ours2[0], tk({ id: 'p9', ticketNo: '5514100009', pnr: 'BBB222', amount: 300 })]), []);
  const change = row({ record_id: 'chg', serials: ['5514100001'], pnr: 'BBB222', emd: '125-1949930001', net_cost: 271, issued_at: '2026-11-03T10:00:00Z' });
  const bagRow = row({ record_id: 'emd', serials: ['1949930001'], pnr: 'BBB222', net_cost: 207, issued_at: '2026-11-03T10:05:00Z' });
  check('a bag named in the EMD column and on a row of its own is one bag', said([change, bagRow],
    [tk({ id: 'c1', ticketNo: '5514100001', pnr: 'BBB222', amount: 260 }), tk({ id: 'e1', ticketNo: '1949930001', pnr: 'BBB222', amount: 217.01 })]), []);
  const lcc = (o: Partial<ProfitSheetRow>) => web({ serials: [], ticket_cell: '---', portal: 'flydubai', ...o });
  check('a low-cost booking with no number: the second charge is said', said([lcc({}), lcc({ ...more, serials: [], ticket_cell: '---', portal: 'flydubai' })]), it);
  check('...and with nothing of ours on it, To Review asks', said([lcc({})], []), []);
  check('...a row with no number is answered by our sale at its price, though another row names the booking',
    said([lcc({ ticket_cell: 'fz', net_cost: 1070 }), lcc({ record_id: 'ch', net_cost: 170 }), web({ record_id: 'st', portal: 'flydubai', net_cost: 20 })],
      [tk({ id: 'f', ticketNo: 'WEB111', pnr: 'WEB111', amount: 1070 }), tk({ id: 's', ticketNo: 'WEB111', pnr: 'WEB111', amount: 20 })]).map(x => x[2]), [170]);
}

console.log('\n16. A booking reference our books hold as the ticket (Riyadh Air, 30 Nov 2026)');
{
  const rows = [row({ serials: ['RX12239J3SJNR'], pnr: 'RX12239J3SJNR', status: 'Cancelled/Refunded', net_cost: 10120, refund_amount: 10100 }),
    row({ record_id: 'r2', serials: ['RX12239J3SJNR'], pnr: 'RX12239J3SJNR', net_cost: 10120 })];
  const ls = priceReview(rows, [tk({ ticketNo: 'RX12239J3SJNR', pnr: 'RX12239J3SJNR', amount: -10100, commission: 0, status: 'REFUND', source: 'Riyadh Air' })], { wholeFile: true });
  check('its refund is compared, not "no ticket number"', ls.filter(l => l.kind === 'REFUND').map(l => [l.result, l.net]), [['REFUND_SAME', 10100]]);
  check('...and is no data issue', sheetDataIssues(ls, rows).map(i => i.kind), []);
  // Ours under the BSP ticket number with the booking as its PNR: matched on the PNR, months apart.
  const ledger2 = [tk({ ticketNo: '2100133065', pnr: 'RX12239J3SJNR', amount: 10120, commission: 0, date: '2026-09-03' }),
    tk({ ticketNo: '2100133065', pnr: 'RX12239J3SJNR', amount: -10100, commission: 0, status: 'REFUND', date: '2026-11-16' })];
  const l2 = priceReview(rows, ledger2, { wholeFile: true });
  check('the RX booking against our ticket 2100133065, by its PNR', l2.map(l => [l.kind, l.result]).sort(), [['REFUND', 'REFUND_SAME'], ['SALE', 'EXACTLY_NET']]);
  check('...nothing left uncompared', priceTotals(l2, false).map(t => [t.charged, t.net, t.uncompared]), [[20, 20, 0]]);
}

console.log('\nA refund filed under a number of its own');
{
  const rows = [row({ net_cost: 1000 }), row({ record_id: 'r2', status: 'Cancelled/Refunded', net_cost: 1000, refund_amount: 800, issued_at: '2026-12-01T08:00:00Z' })];
  const books = [tk({ commission: 0, amount: 1000 }), tk({ ticketNo: '0079500001', relatedTicket: '5513727400', status: 'REFUND', amount: -800, commission: 0, totalDoc: -800, date: '2026-12-01' })];
  const read = (b: Ticket[]) => priceReview(rows, b, { requests: ['KSAML2900'], wholeFile: true }).map(l => [l.kind, l.result]).sort();
  check('is the refund of the ticket it pays back', read(books), [['REFUND', 'REFUND_SAME'], ['SALE', 'EXACTLY_NET']]);
  check('...and an ADM written against that ticket is not', read([books[0], { ...books[1], status: 'ADM' }]).some(l => l[1] === 'REFUND_SAME'), false);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
