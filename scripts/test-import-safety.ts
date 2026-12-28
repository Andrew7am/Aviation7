/** Opening a file twice, or losing the connection half way, never changes the money. 24 Dec 2026. */
import { detectDuplicates, detectDuplicatesAgainstExisting, mergeImported } from '../src/core/ImportEngine';
import { splitTopUps } from '../src/core/helpers/topUpsHeld';
import { heldUnderPnr } from '../src/core/helpers/heldUnderPnr';
import { askToClose, countMessage, heldByCount, heldByPrice, requestsFinished, requestsToCheck } from '../src/core/helpers/closingHold';
import { parseTeamSheet } from '../src/core/parsers/teamSheet';
import { undoableAction } from '../src/core/helpers/undoableAction';
import { balanceOverRange } from '../src/core/helpers/statementMath';
import { calcVendorBalance } from '../src/core/helpers/walletMath';
import { fetchAllRows, supabase } from '../src/utils/supabase';
import { TaxInvoiceService } from '../src/services/TaxInvoiceService';
import { TicketService } from '../src/services/TicketService';
import { undoEdit } from '../src/core/helpers/applyTicketChanges';
import type { BalanceTopUp, Ticket, VendorBalance } from '../src/types';

let pass = 0, fail = 0;
const check = (name: string, got: unknown, want: unknown) => {
  if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}\n          got  ${JSON.stringify(got)}\n          want ${JSON.stringify(want)}`); }
};
let n = 0;
const T = (o: Partial<Ticket>): Ticket => ({ id: `t${++n}`, ticketNo: '5512129122', pnr: '', passengerName: 'ONE A', airlineCode: '065', source: 'IATA BSP', date: '2026-04-06',
  amount: 1000, totalDoc: Math.abs(o.amount ?? 1000), commission: 0, reqNum: 'KSAML1', vendorReference: '', status: (o.amount ?? 1) < 0 ? 'REFUND' : 'ISSUE', currency: 'AED', userId: 'u', ...o } as Ticket);
const sizes = (d: ReturnType<typeof detectDuplicatesAgainstExisting>) => [d.fresh.length, d.updates.length, d.duplicates.length, d.settlements.length];

(async () => {
console.log('\nA refund the sales report states at its fare');
{
  const held = T({ amount: -3303.6, commission: -36.4, totalDoc: 3340 });
  const again = (o: Partial<Ticket>) => sizes(detectDuplicatesAgainstExisting([T({ amount: -3340, totalDoc: 3340, ...o })], [held]));
  check('the same fare is the same credit', again({}), [0, 0, 1, 0]);
  check('...a few days apart too', again({ date: '2026-04-20' }), [0, 0, 1, 0]);
  check('...months apart it is a second one', again({ date: '2026-08-20' }), [1, 0, 0, 0]);
  check('another fare is another credit', again({ amount: -1000, totalDoc: 1000 }), [1, 0, 0, 0]);
  check('two commissions that disagree are not one credit', again({ amount: -3300, commission: -40 }), [1, 0, 0, 0]);
}

console.log('\nThe invoice repeating a row to the fils');
{
  const held = T({});
  const d = detectDuplicatesAgainstExisting([T({ channel: 'BSP' })], [held]);
  check('shows as already held', sizes(d), [0, 0, 1, 0]);
  check('...and is remembered as settled by it', d.confirmed, [{ id: held.id, ticketNo: held.ticketNo, channel: 'BSP' }]);
  const after = mergeImported([held], [], [], [], d.confirmed);
  check('...on the row, its money untouched', [after[0].channel, after[0].amount, after[0].date], ['BSP', 1000, '2026-04-06']);
  check('...after which an old sales report moves nothing', sizes(detectDuplicatesAgainstExisting([T({ amount: 990, commission: 10, totalDoc: 1000, date: '2026-04-01' })], after)), [0, 0, 1, 0]);
  check('a sales report confirms nothing', detectDuplicatesAgainstExisting([T({})], [held]).confirmed, []);
  check('a stamp already there is left', detectDuplicatesAgainstExisting([T({ channel: 'BSP' })], after).confirmed, []);
}

console.log('\nThe same payment, twice in two files');
{
  const wallets = [{ id: 'w1', vendorName: 'NSA' }, { id: 'w2', vendorName: 'Ibtekar' }];
  const F = (date: string, amount: number, ref = '') => T({ status: 'FUND', source: 'NSA', date, amount, vendorReference: ref });
  const H = (date: string, amount: number, note = '', vendorId = 'w1') => ({ id: `h${++n}`, vendorId, vendorName: 'NSA', date, amount, note, userId: 'u' }) as BalanceTopUp;
  const go = (inc: Ticket[], held: BalanceTopUp[]) => { const r = splitTopUps(inc, held, wallets); return [r.add.length, r.already.length]; };
  check('held already: not credited again', go([F('2026-10-20', 50000)], [H('2026-10-20', 50000)]), [0, 1]);
  check('two on one day against one held: one is new', go([F('2026-10-20', 50000), F('2026-10-20', 50000)], [H('2026-10-20', 50000)]), [1, 1]);
  check('another day, another amount, another wallet', go([F('2026-10-21', 50000), F('2026-10-20', 40000)], [H('2026-10-20', 50000), H('2026-10-20', 40000, '', 'w2')]), [2, 0]);
  check('two receipt numbers are two payments', go([F('2026-10-20', 50000, 'RV-102')], [H('2026-10-20', 50000, 'Auto top-up from NSA RV-101')]), [1, 0]);
  check('one receipt number is one', go([F('2026-10-20', 50000, 'RV-101')], [H('2026-10-20', 50000, 'Auto top-up from NSA RV-101')]), [0, 1]);
}

console.log('\nTyped under its number, reported under its booking');
{
  const mine = T({ ticketNo: '2387292530', pnr: '68CA4Q', source: 'AirArabia', amount: 700, reportName: 'Manual entry', date: '2026-10-01' });
  const rep = (o: Partial<Ticket> = {}) => T({ ticketNo: '68CA4Q', pnr: '68CA4Q', source: 'AirArabia', amount: 700, date: '2026-10-02', ...o });
  const hit = (inc: Ticket[], held = [mine]) => heldUnderPnr(inc, held).size;
  check('the same sale', hit([rep()]), 1);
  check('two seats against one typed: one is new', hit([rep(), rep()]), 1);
  check('another amount, a refund, a month later, another vendor', [hit([rep({ amount: 710 })]), hit([rep({ amount: -700 })]), hit([rep({ date: '2026-11-05' })]), hit([rep({ source: 'Flynas' })])], [0, 0, 0, 0]);
  check('a row a report brought is not a typed one', hit([rep()], [{ ...mine, reportName: 'AirArabia' }]), 0);
}

console.log('\nBalance Range and Vendor Credit are one wallet');
{
  const wallet = { id: 'w', vendorName: 'IATA', initialBalance: 1000, currentBalance: 0, userId: 'u', openingDate: '2026-09-02' } as VendorBalance;
  const tk = [T({ date: '2026-05-01', amount: 900000 }), T({ date: '2026-09-10', amount: 300 }), T({ date: '2026-09-12', amount: -50 }),
    T({ date: '2026-09-11', amount: 5000, fop: 'CC' }), T({ date: '', amount: 77 })];
  const r = balanceOverRange('IATA', '2026-09-01', '2026-09-30', [], tk, [], wallet);
  check('closing is what Vendor Credit shows', r.closingBalance, calcVendorBalance(wallet, tk, []));
  check('...1000 - 300 + 50', r.closingBalance, 750);
  const early = balanceOverRange('IATA', '2026-05-01', '2026-05-31', [], tk, [], wallet);
  check('a sale before the wallet opened is counted out, and said so', [early.notCharged, early.openedOn], [1, '2026-09-02']);
}

console.log('\nClosing a ticket priced below our net');
let priced: ReturnType<typeof heldByPrice> = [];
{
  const ours = T({ ticketNo: '5513900001', amount: 1000, commission: 50, totalDoc: 1050, date: '2026-12-01', reqNum: 'KSAML9' });
  const other = T({ ticketNo: '5513900002', amount: 500, totalDoc: 500, date: '2026-12-01', reqNum: 'KSAML9' });
  const row = (no: string, net: number) => ({ record_id: `r${no}`, serials: [no], pnr: '', status: 'Issued', req_num: 'KSAML9', net_cost: net, refund_amount: null, currency: 'AED',
    issued_at: '2026-12-01T09:00:00Z', team_member: 'M', client_name: 'ONE A', portal: 'IATA', airline: 'SV', ticket_cell: no, emd: '' }) as any;
  const sheet = [row('5513900001', 800), row('5513900002', 600)];
  const book = [ours, other];
  const hold = (ids: string[], why: any[] = []) => heldByPrice(ids, book, sheet, why, [], requestsToCheck(ids, book));
  const h = hold([ours.id]);
  priced = h;
  check('is shown before closing', h.map(l => l.docs), [['5513900001']]);
  check('its neighbour closes by itself', hold([other.id]).length, 0);
  check('a reason written at these figures settles it', hold([ours.id], [{ findingKey: h[0].key, fingerprint: h[0].fingerprint }]).length, 0);
  check('...but not one written at other figures', hold([ours.id], [{ findingKey: h[0].key, fingerprint: 'older' }]).length, 1);
  check('reopening, or a ticket already closed, asks nothing', requestsToCheck([ours.id], [{ ...ours, closed: true }]), []);
}

console.log('\nClosing a file whose counts are not theirs');
{
  const book = (no: string, o: Partial<Ticket> = {}) => T({ ticketNo: no, date: '2026-12-01', reqNum: 'KSAML9', pnr: 'AAAAAA', ...o });
  const a = book('5513900011'), b = book('5513900012'), back = book('5513900012', { amount: -400, date: '2026-12-02' });
  const theirs = (rows: string[][]) => parseTeamSheet(['Ticket Number,PNR,Status,Net Cost,Refund Amount,Total Cost with Currency,Issued Date & Time,Extracted Client Name,REQ No (Auto) (Trip) (from Aviation Quotations)',
    ...rows.map(([no, status, cost, refund, req]) => `065-${no},AAAAAA,${status},${cost},${refund},${cost} AED,1/12/2026 9:00am,ONE A,${req}`)].join('\n')).rows;
  const full = [['5513900011', 'Issued', '1000', '', 'KSAML9'], ['5513900012', 'Issued', '1000', '', 'KSAML9'], ['5513900012', 'Cancelled/Refunded', '0', '400', 'KSAML9']];
  const held = (rows: string[][], req = 'KSAML9', tk = [a, b, back]) => heldByCount([req], tk, theirs(rows), { sheetStart: '2026-02-09' });
  check('the same on both sides closes', held(full), []);
  check('a refund they do not show holds it', held(full.slice(0, 2)).map(h => h.off.map(o => [o.kind, o.count.ours, o.count.theirs])), [[['refunds', 1, 0]]]);
  check('a ticket they do not have holds it', held(full.slice(1)).map(h => h.off.map(o => [o.kind, o.count.missingOnTheirs])), [[['tickets', ['5513900011']]]]);
  const moved = held([['5513900011', 'Issued', '1000', '', 'KSAML8'], ...full.slice(1)]);
  check('a ticket they file under another request holds it, the counts agreeing', moved.map(h => [h.off.length, h.misfiled]), [[0, [{ ticket: '5513900011', ours: 'KSAML9', theirs: 'KSAML8' }]]]);
  check('...and the message says where it is', countMessage(moved).includes('1 ticket ours under KSAML9, theirs under KSAML8: 5513900011'), true);
  /* What comes back, and which boxes were opened on the way. */
  const ask = (counts: typeof moved, prices: typeof priced, office: boolean, answer: boolean | string | null) => {
    const seen: string[] = [], text: string[] = [], box = (kind: string) => (m: string) => { seen.push(kind); text.push(m); return answer as any; };
    return { note: askToClose(counts, prices, office, { confirm: box('confirm'), prompt: box('prompt'), alert: box('alert') }), seen, text: text.join() };
  };
  const ok = ask(moved, priced, false, true);
  check('the admin closes over both with OK, nothing to write', [ok.seen, ok.note], [['confirm'], ' - counts differ (KSAML9), 1 below our net with no reason']);
  check('...having been shown both, the counts first', ok.text.includes('theirs under KSAML8') && ok.text.indexOf('theirs under KSAML8') < ok.text.indexOf('below our net'), true);
  check('...prices alone the same, and Cancel leaves it open', [ask([], priced, false, true).note, ask([], priced, false, false).note], [' - 1 below our net with no reason', null]);
  check('nothing differs: closed without a word', [ask([], [], false, false), ask([], [], true, null)].map(a => [a.note, a.seen]), [['', []], ['', []]]);
  check('an office account still needs its price reason', [ask(moved, priced, true, 'x')].map(a => [a.note, a.seen]), [[null, ['alert']]]);
  check('...and writes why the counts differ', [ask(moved, [], true, 'moved later').note, ask(moved, [], true, ' ').note, ask(moved, [], true, null).note], [' - counts differ (KSAML9): moved later', null, null]);
  check('a file on no sheet of theirs is said to be', held([['5513900099', 'Issued', '1', '', 'KSAML99']]).map(h => h.notOnSheet), [true]);
  check('a label of ours is not a request, and is not asked about', held([], 'OFFICEEXPENSE', [book('5513900013', { reqNum: 'OFFICE EXPENSE' })]), []);
  check('asked only when the close finishes the file', [requestsFinished([a.id], [a, b, back]), requestsFinished([a.id, b.id, back.id], [a, b, back])], [[], ['KSAML9']]);
  check('...what is already closed is not left open', requestsFinished([a.id], [a, { ...b, closed: true }]), ['KSAML9']);
  const entry = (detail: string) => undoableAction({ id: 'x', action: 'BULK_UPDATE_CLOSED', entity: 'a,b', detail } as any)?.from;
  check('a reason that says "not closed" does not turn the close into a reopening', entry('Closed (2 tickets) - counts differ (KSAML9): their file is not closed yet'), true);
  check('...and a reopening still reads as one', entry('Not Closed (2 tickets)'), false);
}

console.log('\nRows that move while the pages are read');
{
  let round = 0;
  const page = (from: number, to: number) => { if (from === 0) round++;
    const total = 2500, short = round === 1 && from === 2000 ? 1 : 0;
    return Promise.resolve({ data: Array.from({ length: Math.min(to + 1, total) - from - short }, (_, i) => from + i), error: null, count: total }); };
  check('a short read is read once more', [(await fetchAllRows<number>(page)).length, round], [2500, 2]);
}

console.log('\nReplacing a tax invoice');
{
  /* The two tables, in memory, with the one constraint that matters. */
  const db: Record<string, any[]> = { tax_invoices: [], tax_invoice_lines: [], balance_topups: [], tickets: [] };
  let refuse = '', refuseDelete = false, loseAnswer = false;
  const from = (table: string) => {
    const f: ((r: any) => boolean)[] = []; let op = 'select', body: any;
    const run = () => {
      const hit = (r: any) => f.every(x => x(r));
      if (op === 'insert') { if (refuse === table) return { error: new Error('refused'), data: null }; db[table].push(...body); return { error: null, data: null }; }
      if (op === 'update') { db[table].filter(hit).forEach(r => Object.assign(r, body)); return { error: null, data: null }; }
      if (op === 'upsert') { for (const b of body) { db[table] = db[table].filter(r => r.id !== b.id); db[table].push(b); } return { error: loseAnswer ? new Error('connection lost') : null, data: null }; }
      if (op === 'delete' && refuseDelete) return { error: new Error('refused'), data: null };
      if (op === 'delete') { const out = new Set(db[table].filter(hit).map(r => r.id)); db[table] = db[table].filter(r => !out.has(r.id));
        if (table === 'tax_invoices') db.tax_invoice_lines = db.tax_invoice_lines.filter(l => !out.has(l.invoice_id)); return { error: null, data: null }; }
      return { error: null, data: db[table].filter(hit) };
    };
    const q: any = { select: () => q, order: () => q, range: () => q, eq: (c: string, v: any) => (f.push(r => r[c] === v), q), in: (c: string, v: any[]) => (f.push(r => v.includes(r[c])), q),
      insert: (b: any) => (op = 'insert', body = Array.isArray(b) ? b : [b], q), update: (b: any) => (op = 'update', body = b, q), upsert: (b: any) => (op = 'upsert', body = Array.isArray(b) ? b : [b], q), delete: () => (op = 'delete', q),
      then: (ok: any, no: any) => Promise.resolve(run()).then(ok, no) };
    return q;
  };
  (supabase as any).from = from;
  const read = (o: any) => ({ invoice: { invoice: 'INV1', invoiceDate: '2026-10-01', taxInvoice: true, subTotal: 100, vat: 0, total: 100, lines: [{ airline: '065', ticketNo: '5513000001', passenger: 'A', sector: '', carrier: '', pnr: '', cabin: '', amount: 100, travelDate: '', issueDate: '' }], ...o }, layout: 'x', theirSerial: '' }) as any;
  const reset = () => { db.tax_invoices = [{ id: 'old', vendor: 'Ibtekar', invoice_no: 'INV1', their_serial: null, is_tax_invoice: false, total: null, net: null, vat: null }];
    db.tax_invoice_lines = [{ id: 'l1', invoice_id: 'old', ticket_serial: '5513000001', amount: 100 }]; };
  const nos = () => db.tax_invoices.map(i => i.invoice_no);
  const svc = new TaxInvoiceService('u');
  reset(); await svc.save([read({})], 'Ibtekar', 'f.pdf');
  check('the final copy takes its place, alone', [nos(), db.tax_invoices[0].is_tax_invoice, db.tax_invoice_lines.length], [['INV1'], true, 1]);
  for (const t of ['tax_invoices', 'tax_invoice_lines']) {
    reset(); refuse = t; let threw = false;
    try { await svc.save([read({})], 'Ibtekar', 'f.pdf'); } catch { threw = true; }
    refuse = '';
    check(`${t} refused: the old copy and its tickets are still there`, [threw, nos(), db.tax_invoices[0].id, db.tax_invoice_lines.length], [true, ['INV1'], 'old', 1]);
  }
  reset(); db.tax_invoices[0].invoice_no = 'INV1~old'; await svc.save([read({})], 'Ibtekar', 'f.pdf');
  check('cut off half way last time: finished this time', nos(), ['INV1']);
  reset(); refuseDelete = true; let said = ''; try { await svc.save([read({})], 'Ibtekar', 'f.pdf'); } catch (e) { said = (e as Error).message; } refuseDelete = false;
  check('clean-up refused: said so, both there', [/still on file/.test(said), nos().sort()], [true, ['INV1', 'INV1~old']]);
  await svc.save([read({})], 'Ibtekar', 'f.pdf');
  check('...and the same file again leaves the new one alone', [nos(), db.tax_invoices[0].is_tax_invoice, db.tax_invoice_lines.length], [['INV1'], true, 1]);
  reset(); db.tax_invoices[0].invoice_no = 'INV1~old'; db.tax_invoices.push({ id: 'half', vendor: 'Ibtekar', invoice_no: 'INV1', their_serial: null, is_tax_invoice: true, total: 100, net: 100, vat: 0 });
  await svc.save([read({ taxInvoice: false, total: null, subTotal: null, vat: null })], 'Ibtekar', 'f.pdf');
  check('a new copy that never got its tickets gives way to the old', [nos(), db.tax_invoice_lines.length], [['INV1'], 1]);

  console.log('\nThe answer to a save lost on the way back');
  const fund = T({ status: 'FUND', source: 'NSA', amount: 50000, date: '2026-10-20' }), books = new TicketService('u'), ws = [{ id: 'w1', vendorName: 'NSA' }];
  loseAnswer = true; let lost = false; try { await books.saveImport([], [], [fund], ws); } catch { lost = true; } loseAnswer = false;
  await books.saveImport([], [], [fund], ws);
  check('Confirm pressed again credits the wallet once', [lost, db.balance_topups.length, db.balance_topups[0].amount], [true, 1, 50000]);

  const before = T({ reqNum: 'A', closed: false }), edit = (t: Ticket) => ({ ...t, reqNum: 'B' });
  const now = { ...edit(before), closed: true };
  check('a refused edit goes back, one saved meanwhile stays', [undoEdit(now, before, edit(before)).reqNum, undoEdit(now, before, edit(before)).closed], ['A', true]);
  check('...even on the same field', undoEdit({ ...now, reqNum: 'C' }, before, edit(before)).reqNum, 'C');
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
})();
