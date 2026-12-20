/**
 * A ticket is shown in its own currency, not its vendor's.
 *
 *   npx tsx scripts/test-ticket-currency.ts
 *
 * 2792120971148, JetBlue bought on the airline's site: 1,323.40 USD on
 * their sheet, in Airtable and in our database — and "SAR" in the ticket
 * list, in "Net SAR" and in every export, because the list read the
 * currency off the vendor and "Airline Website" is not an AED vendor.
 */
import { ticketCurrency, vendorCurrency, sourceToCurrency, byCurrencyOrder } from '../src/core/helpers/sourceCurrency';
import { toDirhams, inDirhams, convertAt, foreignCurrency } from '../src/core/helpers/toDirhams';
import { ticketFromPending } from '../src/core/helpers/pendingFromFindings';
import type { Ticket } from '../src/types';

let passed = 0, failed = 0;
const check = (label: string, got: unknown, want: unknown) => {
  const p = JSON.stringify(got) === JSON.stringify(want);
  p ? passed++ : failed++;
  console.log(`  ${p ? 'PASS' : 'FAIL'}  ${label}`);
  if (!p) console.log(`        got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
};

console.log('\n1. Its own currency wins');
check('the JetBlue ticket is dollars', ticketCurrency({ source: 'Airline Website', currency: 'USD' }), 'USD');
check('the vendor alone would have said riyals', sourceToCurrency('Airline Website'), 'SAR');
// The user (22 Oct 2026): a vendor's ticket is in the vendor's currency, whatever the row says.
check('an RTS ticket written in riyals is in dirhams, as RTS bills', ticketCurrency({ source: 'RTS', currency: 'SAR' }), 'AED');
check('an NSA refund the sheet put in dirhams is in riyals', ticketCurrency({ source: 'NSA', currency: 'AED' }), 'SAR');
check('an airline website purchase keeps its own', vendorCurrency('Airline Website'), null);
check('euros', ticketCurrency({ source: 'Airline Website', currency: 'eur' }), 'EUR');

console.log('\n2. No currency recorded — the vendor\'s, as before');
check('RTS', ticketCurrency({ source: 'RTS', currency: null }), 'AED');
check('Ibtekar', ticketCurrency({ source: 'Ibtekar', currency: '' }), 'SAR');

console.log('\n3. Order for the summary bar');
check('SAR, AED, then the rest', ['USD', 'AED', 'EUR', 'SAR', 'GBP'].sort(byCurrencyOrder), ['SAR', 'AED', 'USD', 'EUR', 'GBP']);

console.log('\n4. Dollars go into the books as dirhams, the dollars kept');
{
  const t = toDirhams<Partial<Ticket>>({ ticketNo: '2120971148', amount: 1323.4, totalDoc: 1323.4, commission: 0, currency: 'USD' });
  check('1,323.40 USD is 4,856.88 AED', [t.amount, t.currency], [4856.88, 'AED']);
  check('the fare too', t.totalDoc, 4856.88);
  check('and what it was', [t.originalCurrency, t.originalAmount, t.fxRate], ['USD', 1323.4, 3.67]);
  check('never converted twice', toDirhams(t).amount, 4856.88);
  check('a refund stays a refund', toDirhams({ amount: -100, currency: 'USD' }).amount, -367);
  check('riyals are left alone', toDirhams({ amount: 1274, currency: 'SAR' }), { amount: 1274, currency: 'SAR' });
}

console.log('\n5. From their sheet into the books');
{
  // Their row: United, bought on the airline's site, 70.00 USD.
  const p = { id: 'p', state: 'PENDING', source: 'Airline Website', ticketNo: '4733988310', pnr: 'Y29G7O',
    date: '2026-09-23', amount: 70, totalDoc: 70, currency: 'USD', reqNum: 'UAECO716', transactionType: 'ISSUE' } as any;
  const t = ticketFromPending(p, 'id', 'u');
  check('recorded in dirhams', [t.amount, t.currency], [256.9, 'AED']);
  check('saying it was 70 dollars', [t.originalCurrency, t.originalAmount], ['USD', 70]);
  // 2254611898, Pegasus on KSAML1533: 1,274 SAR on the airline's site (the user, 20 Dec 2026).
  check('a riyal purchase on an airline\'s site goes in as dirhams at 1.02',
        (({ amount, currency, originalCurrency, originalAmount }) => [amount, currency, originalCurrency, originalAmount])(
          ticketFromPending({ ...p, amount: 1274, totalDoc: 1274, currency: 'SAR' }, 'id', 'u')), [1249.02, 'AED', 'SAR', 1274]);
  check('a riyal vendor\'s ticket stays in riyals',
        ticketFromPending({ ...p, source: 'NSA', amount: 1274, totalDoc: 1274, currency: 'SAR' }, 'id', 'u').currency, 'SAR');
}

console.log('\n6. Every foreign currency goes in as dirhams (15 Dec 2026)');
await (async () => {
  // R2VBSZ, Ryanair on KSAML1690: 84.11 EUR on 29 May 2026, when the ECB had 1.1644 dollars to the euro.
  const asked: string[] = [];
  const rate = async (c: string, d: string) => { asked.push(`${c} ${d}`); return 1.1644 * 3.67; };
  const r = { ticketNo: 'R2VBSZ', source: 'Airline Website', date: '2026-05-29', amount: 84.11, totalDoc: 84.11, commission: 0, currency: 'EUR' } as Partial<Ticket>;
  const t = await inDirhams(r, rate);
  check('84.11 EUR is 359.43 AED', [t.amount, t.currency], [359.43, 'AED']);
  check('at the rate of its own day', asked, ['EUR 2026-05-29']);
  check('the euros kept', [t.originalCurrency, t.originalAmount], ['EUR', 84.11]);
  check('never converted twice', (await inDirhams(t, rate)).amount, 359.43);
  check('dollars still at the peg, no rate asked', [(await inDirhams({ amount: 70, currency: 'USD' }, rate)).amount, asked.length], [256.9, 1]);
  check('riyals and dirhams are home currencies', [foreignCurrency({ currency: 'SAR' }), foreignCurrency({ currency: 'aed' as any })], ['', '']);
  // A vendor's ticket is in its vendor's currency: only the label was foreign.
  check('an RTS row labelled USD is not converted', foreignCurrency({ source: 'RTS', currency: 'USD' }), '');
  check('an airline website purchase in pounds is', convertAt({ source: 'Airline Website', currency: 'GBP' as any, amount: 10 }, 4.9).amount, 49);
  let refused = '';
  try { await inDirhams(r, async () => { throw new Error('no rate'); }); } catch (e) { refused = String(e); }
  check('no rate, no ticket in euros', refused.includes('no rate'), true);
})();

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
