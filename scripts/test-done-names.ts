/** The names operations tick as done on their page. npx tsx scripts/test-done-names.ts */
import { doneKeys, doneState, readMarks, withMark, KEPT_DAYS } from '../src/core/helpers/doneNames';
import { operationsResult, readOpsSheet } from '../src/core/helpers/operationsSheet';

let pass = 0, fail = 0;
const check = (what: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${what}${ok ? '' : `\n        got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
};
type R = [ticket: string, name: string, cost: number, req?: string];
const HEAD = 'Ticket Number,PNR,Status,Net Cost,Total Cost with Currency,Refund Amount,Issued Date & Time,REQ No (Auto) (MICE) (from Aviation Quotations),Extracted Client Name';
/** The page as it reads one export: the very answer the server gives. */
const open = (rows: R[], file = 'sheet.csv') => {
  const got = readOpsSheet([HEAD, ...rows.map(([t, n, c, r = 'KSAML1'], i) => `065-${t},AAA${100 + i},Issued,${c},${c} AED,,1/12/2026 1:00pm,${r},"${n}"`)].join('\n'));
  const a = operationsResult(got.rows, new Set());
  const who = (name: string) => { const n = a.names.find(x => [x.name, ...x.alsoWritten].some(s => s.toUpperCase() === name.toUpperCase()))!; return { n, keys: doneKeys(n, a.tickets, file) }; };
  return { a, who };
};
const now = new Date('2026-12-24T10:00:00Z');
const base: R[] = [['5510000001', 'Jane Bishop', 1000], ['5510000002', 'Peter Green', 500], ['5510000003', 'Peter Green', 250]];

const first = open(base), jane = first.who('Jane Bishop'), peter = first.who('Peter Green');
const marks = withMark({}, jane.keys, jane.n.totals, true, now);
check('nothing is done to begin with', doneState({}, jane.keys, jane.n.totals), { done: false });
check('ticked is done, and only that name', [doneState(marks, jane.keys, jane.n.totals).done, doneState(marks, peter.keys, peter.n.totals).done], [true, false]);
check('ticked again is not', doneState(withMark(marks, jane.keys, jane.n.totals, false, now), jane.keys, jane.n.totals), { done: false });
const both = withMark(marks, peter.keys, peter.n.totals, true, now);
const seen = (rows: R[], name: string, file?: string, m = both) => { const p = open(rows, file).who(name); return doneState(m, p.keys, p.n.totals); };
check('still done after the page is closed', doneState(readMarks(JSON.stringify(marks), now), jane.keys, jane.n.totals).done, true);
check('and when the request is exported again under another file name', seen([...base].reverse(), 'Jane Bishop', 'sheet (2).csv').done, true);
check('and beside another request', seen([...base, ['5510000009', 'Omar Hill', 90, 'KSAML2']], 'Jane Bishop').done, true);
check('a new ticket for a name brings it back, with what it was', seen([...base, ['5510000004', 'Jane Bishop', 300]], 'Jane Bishop'), { done: false, was: [{ currency: 'AED', tickets: 1, total: 1000 }] });
check('and leaves the others done', seen([...base, ['5510000004', 'Jane Bishop', 300]], 'Peter Green').done, true);
check('a changed price brings it back', seen([['5510000001', 'Jane Bishop', 1100], ...base.slice(1)], 'Jane Bishop').done, false);
check('two tickets for one at the same total bring it back', seen([['5510000001', 'Jane Bishop', 600], ['5510000008', 'Jane Bishop', 400]], 'Jane Bishop').done, false);
check('a few fils do not', seen([['5510000001', 'Jane Bishop', 1000.4], ...base.slice(1)], 'Jane Bishop').done, true);
check('the same passenger on another request is not done', seen([['5510000001', 'Jane Bishop', 1000, 'KSAML7']], 'Jane Bishop').done, false);
const fuller: R[] = [['5510000001', 'BISHOP/JANE MRS', 500], ['5510000011', 'Jane Ann Bishop', 500]];
const short = open([fuller[0]]).who('Jane Bishop'.toUpperCase());
const m2 = withMark({}, short.keys, short.n.totals, true, now), later = open(fuller).who('Jane Ann Bishop');
check('one more spelling of a name does not lose its tick', doneState(m2, later.keys, later.n.totals), { done: false, was: [{ currency: 'AED', tickets: 1, total: 500 }] });
const noReq = (file: string) => { const p = open([['5510000001', 'Jane Bishop', 1000, '']], file).who('Jane Bishop'); return p; };
const m3 = withMark({}, noReq('A.csv').keys, noReq('A.csv').n.totals, true, now);
check('with no request on the sheet, the file name tells them apart', ['a.csv', 'B.csv'].map(f => doneState(m3, noReq(f).keys, noReq(f).n.totals).done), [true, false]);
const loose = open([['5510000001', 'Client name not found', 70]]).a.names[0], lk = doneKeys(loose, open([['5510000001', 'Client name not found', 70]]).a.tickets, 'x');
check('the rows with no name can be ticked too', doneState(withMark({}, lk, loose.totals, true, now), lk, loose.totals).done, true);
check('what is kept is read back or left out, never an error', [readMarks(null, now), readMarks('{broken', now), readMarks('[1]', now), readMarks('{"a":1,"b":null}', now)], [{}, {}, {}, {}]);
check(`a tick is dropped after ${KEPT_DAYS} days`, Object.keys(readMarks(JSON.stringify(marks), new Date(now.getTime() + (KEPT_DAYS + 1) * 86_400_000))).length, 0);

/* The price review: a name is checked against what it was charged and what it cost us. */
const at = (total: number, net: number) => [{ currency: 'AED', tickets: 1, total, net }];
const pk = doneKeys({ key: 'k', name: 'Jane Bishop', alsoWritten: [] }, [{ names: ['k'], req: 'KSAML1' }], 'KSAML1');
const pm = withMark({}, pk, at(1000, 900), true, now);
check('on the price review the same figures are done', doneState(readMarks(JSON.stringify(pm), now), pk, at(1000, 900)).done, true);
check('a cost of ours that moved brings the name back, with what it was', doneState(pm, pk, at(1000, 950)), { done: false, was: at(1000, 900) });
check('so does what they charged', doneState(pm, pk, at(1100, 900)).done, false);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
