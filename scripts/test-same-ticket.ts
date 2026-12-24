/** Mistakes that read as "this sheet can be closed" until 24 Dec 2026. npx tsx scripts/test-same-ticket.ts */
import type { Ticket } from '../src/types';
import { parseTeamSheet } from '../src/core/parsers/teamSheet';
import { compareTeamSheet, whoActs, type Verdict } from '../src/core/helpers/teamSheetCompare';
import { nameAgrees } from '../src/core/helpers/sameTicketChecks';
import { personWords } from '../src/core/helpers/priceByName';

let pass = 0, fail = 0;
const check = (what: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${what}${ok ? '' : `\n        got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
};
let id = 0;
const T = (o: Partial<Ticket>): Ticket => ({ id: `t${++id}`, ticketNo: '5510000001', source: 'IATA BSP', date: '2026-07-01', amount: 1000, commission: 0, totalDoc: Math.abs(o.amount ?? 1000),
  reqNum: 'KSAML1', pnr: 'AAA111', passengerName: 'OMAR SALEH', status: (o.amount ?? 1) < 0 ? 'REFUND' : 'ISSUE', currency: 'AED', closed: false, reportName: 'Billing 1', userId: 'u', ...o } as Ticket);
const HEAD = 'Ticket Number,PNR,Status,Net Cost,Total Cost with Currency,Refund Amount,Issued Date & Time,REQ No,Extracted Client Name,Ticket Type,EMD Number';
type R = { t?: string; pnr?: string; st?: string; cost?: string; cur?: string; back?: string; day?: string; req?: string; name?: string; type?: string; emd?: string };
const sheet = (...rs: R[]) => parseTeamSheet([HEAD, ...rs.map(r => [r.t ?? '065-5510000001', r.pnr ?? 'AAA111', r.st ?? 'Issued', r.cost ?? '1000', `${r.cost ?? '1000'} ${r.cur ?? 'AED'}`,
  r.back ?? '', `${r.day ?? '1/7/2026'} 1:00pm`, r.req ?? 'KSAML1', `"${r.name ?? 'Omar Saleh'}"`, r.type ?? '', r.emd ?? ''].join(','))].join('\n')).rows;
const run = (s: ReturnType<typeof sheet>, ours: Ticket[], opts = {}) => compareTeamSheet(s, ours, [], {}, opts);
const only = (r: ReturnType<typeof run>) => r.findings.filter(f => f.verdict !== 'OK').map(f => f.verdict);
const note = (r: ReturnType<typeof run>, v: Verdict) => r.findings.find(f => f.verdict === v)?.note ?? '';

console.log('Whose ticket it is');
{
  check('the same person: closable', [only(run(sheet({}), [T({})])), run(sheet({}), [T({})]).clean], [[], true]);
  const wrong = run(sheet({ name: 'NADER/LINA MS', pnr: 'BBB222', t: '065-5510000001' }), [T({}), T({ ticketNo: '5510000009', pnr: 'BBB222', passengerName: 'LINA NADER', reqNum: 'KSAML8' })]);
  check('another person and another PNR', [only(wrong).includes('NAME_DIFFERS'), wrong.clean], [true, false]);
  check('...and the number their row should carry', /reads like 5510000009/.test(note(wrong, 'NAME_DIFFERS')), true);
  check('somebody here has to decide', whoActs({ verdict: 'NAME_DIFFERS', ours: [T({})] }), 'US');
  const group = [T({}), T({ ticketNo: '5510000002', passengerName: 'LINA NADER' })];
  check('the first passenger on every ticket of the booking is their habit',
    only(run(sheet({}, { t: '065-5510000002' }), group)), []);
  check('no name on their row says nothing', only(run(sheet({ name: 'Client name not found' }), [T({})])), []);
  check('nor a name in Arabic letters', only(run(sheet({ name: 'عمر صالح' }), [T({})])), []);
  check('nor one we do not hold', only(run(sheet({}), [T({ passengerName: '' })])), []);
  const same = (a: string, b: string) => nameAgrees(personWords(a), personWords(b));
  check('names a supplier cut off', [same('PETER JAMES MONTGOMERY', 'MONTGOME'), same('JANE ANN BISHOP', 'JA BISHOP'), same('MOHAMAD OMAR ABDEL HAFIZ', 'ABDEL HA'), same('BISHOP/AHMED MR', 'BISHOP')], [true, true, true, true]);
  check('MOHAMED in common is not a person in common', same('Mohamed Bishop', 'MOHAMED MR GREEN'), false);
  check('nor is a first name', same('JOHN BISHOP', 'JOHN GREEN'), false);
  check('the family name written first', same('JANE ANN BISHOP', 'BISHOP J A'), true);
  const why = wrong.findings.find(f => f.verdict === 'NAME_DIFFERS')!;
  const { explanationKey, fingerprint } = await import('../src/core/helpers/sheetMemory');
  const e = { id: 'e', findingKey: explanationKey(why), fingerprint: fingerprint(why), note: 'paid for by a friend' };
  const again = (name: string) => compareTeamSheet(sheet({ name, pnr: 'BBB222' }), [T({})], [], {}, { explanations: [{ ...e, fingerprint: fingerprint({ ...why, ours: [T({})] }) }] }).findings.find(f => f.verdict === 'NAME_DIFFERS');
  check('explained once: settled', again('NADER/LINA MS')?.explained, 'paid for by a friend');
  check('...and a third name asks again', [again('HADI/SAMI MR')?.explained, again('HADI/SAMI MR')?.explainedBefore], [undefined, 'paid for by a friend']);
}

console.log('\nOur own books');
{
  const twice = run(sheet({}), [T({}), T({ date: '2026-08-09', source: 'RTS' })]);
  check('one sale held twice, on two days', [only(twice).includes('OURS_LOOKS_WRONG'), twice.clean], [true, false]);
  const refunded = sheet({}, { st: 'Cancelled/Refunded', cost: '', day: '5/7/2026' });
  check('one refund held once', only(run(refunded, [T({}), T({ amount: -900 })])), []);
  check('...and twice', only(run(refunded, [T({}), T({ amount: -900 }), T({ amount: -900, date: '2026-08-01' })])), ['OURS_LOOKS_WRONG']);
  check('...but paid back in two equal parts is one refund',
    only(run(sheet({}, { st: 'Cancelled/Refunded', cost: '', back: '900', day: '5/7/2026' }), [T({}), T({ amount: -450 }), T({ amount: -450, date: '2026-08-01' })])), []);
  check('refunded above what it cost', only(run(refunded, [T({}), T({ amount: -5000 })])), ['OURS_LOOKS_WRONG']);
  check('...but a reissue is refunded with the fare it replaced',
    only(run(sheet({ cost: '20', type: 'Reissue' }, { st: 'Cancelled/Refunded', cost: '', day: '5/7/2026' }), [T({ amount: 20 }), T({ amount: -5000 })])), []);
  check('two charges of different amounts are not one twice', only(run(sheet({ cost: '1200' }), [T({}), T({ amount: 200 })])), []);
}

console.log('\nA figure left out, and a cell of several tickets');
{
  const none = run(sheet({ cost: '0' }), [T({})]);
  check('no price on their side', [only(none), /no price on it; we hold 1,000\.00/.test(note(none, 'PRICE_DIFFERS'))], [['PRICE_DIFFERS'], true]);
  const late = { day: '2/12/2026' }, ours = [T({ date: '2026-12-02' }), T({ date: '2026-12-05', amount: -800 })];
  check('a December refund with no amount', only(run(sheet(late, { ...late, st: 'Cancelled/Refunded', cost: '' }), ours)), ['REFUND_DIFFERS']);
  check('...given in the other column', only(run(sheet(late, { ...late, st: 'Cancelled/Refunded', cost: '800' }), ours)), []);
  const cell = (cost: string) => only(run(sheet({ t: '"077-5510000001/065-5510000002"', cost }), [T({ amount: 2300 }), T({ ticketNo: '5510000002', amount: 2540, passengerName: 'OMAR SALEH' })]));
  check('two tickets in a cell, 250 apart', cell('5090'), ['PRICE_DIFFERS']);
  check('...and a few dirhams each', cell('4860'), []);
}

console.log('\nPurchases in one list only');
{
  const fd = (o: Partial<Ticket>) => T({ ticketNo: 'ADPJJR', pnr: 'ADPJJR', source: 'FlyDubai', ...o }), at = (o: R): R => ({ t: 'ADPJJR', pnr: 'ADPJJR', ...o });
  const bag = run(sheet(at({ cost: '1945.68' }), at({ cost: '84', type: 'Reissue', req: 'KSAML2' })), [fd({ amount: 1945.68 })]);
  const f = bag.findings.find(x => x.verdict === 'PRICE_DIFFERS');
  check('a second purchase on a booking is missing from our books', [/84\.00 is not in our books/.test(f?.note ?? ''), f?.theirReq], [true, 'KSAML2']);
  check('one row of theirs for our two, same total', only(run(sheet(at({ cost: '1198', cur: 'SAR' })), [fd({ amount: 918.71 }), fd({ amount: 254.65, date: '2026-07-02' })])), []);
  check('one row of theirs for our two, short', only(run(sheet(at({ cost: '20' })), [fd({ amount: 1070 }), fd({ amount: 20, date: '2026-07-02' })])), ['PRICE_DIFFERS']);
  const two = (b: R, more: Ticket[] = []) => run(sheet({}, { ...b, day: '3/7/2026' }), [T({}), ...more]);
  check('the same price written twice', /written twice: one/.test(note(two({ req: 'KSAML2' }), 'PRICE_DIFFERS')), true);
  check('...also as the same money in riyals', /written twice: one/.test(note(two({ cost: '1021', cur: 'SAR' }), 'PRICE_DIFFERS')), true);
  check('another purchase under the ticket number', /602\.00 USD is not in our books/.test(note(two({ cost: '602', cur: 'USD' }), 'PRICE_DIFFERS')), true);
  check('...held under a number of its own', only(two({ cost: '640' }, [T({ ticketNo: '1930000001', amount: 640, status: 'EMD' })])).includes('PRICE_DIFFERS'), false);
  check('...or both of them ours', only(run(sheet({}, { cost: '200', type: 'Reissue' }), [T({}), T({ amount: 200 })])), []);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
