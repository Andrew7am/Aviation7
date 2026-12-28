/**
 * The price review name by name (the user, 14 Dec 2026): operations charges a
 * booking passenger by passenger, so each name's money is told apart, in
 * riyals and dirhams apart, and the names add up to the file.
 *
 * Run: npx tsx scripts/test-price-by-name.ts
 */
import { priceByName, namesAddUp, nameKey, NO_NAME, samePerson, personWords } from '../src/core/helpers/priceByName';
import type { PriceLine } from '../src/core/helpers/priceReview';
import type { ProfitSheetRow } from '../src/core/helpers/aviationProfit';
import type { Ticket } from '../src/types';

let pass = 0, fail = 0;
const check = (name: string, got: unknown, want: unknown) => {
  const ok = typeof want === 'number' && typeof got === 'number' ? Math.abs(got - want) < 0.005 : JSON.stringify(got) === JSON.stringify(want);
  if (ok) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}\n          got  ${JSON.stringify(got)}\n          want ${JSON.stringify(want)}`); }
};

const row = (id: string, name: string, net: number, o: Partial<ProfitSheetRow> = {}): ProfitSheetRow => ({
  record_id: id, serials: [], pnr: '', status: 'Issued', req_num: 'KSAML1', net_cost: net, currency: 'SAR',
  issued_at: '2026-11-20T10:00:00Z', team_member: 'T', client_name: name, ...o });
const sale = (rids: string[], cur: string, toOps: number, net: number, commission: number, o: Partial<PriceLine> = {}): PriceLine => ({
  key: `PRICE|${rids.join('+')}`, kind: 'SALE', req: 'KSAML1', member: 'T', issued: '2026-11-20', docs: ['5000000001'], currency: cur,
  price: net + commission, commission, net, toOps, markup: toOps - net - commission, profit: toOps - net,
  result: 'MARKUP', converted: false, fingerprint: '', ...o });

console.log('\n1. One row a name, riyals and dirhams apart');
{
  const sheet = [row('r1', 'Ahmed Ali', 1200), row('r2', 'Sara Omar', 900, { currency: 'AED' })];
  const lines = [sale(['r1'], 'SAR', 1200, 1000, 50), sale(['r2'], 'AED', 900, 800, 20)];
  const by = priceByName(lines, sheet);
  const ahmed = by.find(n => n.name === 'Ahmed Ali')!, sara = by.find(n => n.name === 'Sara Omar')!;
  check('Ahmed in riyals', [ahmed.currency, ahmed.charged, ahmed.net, ahmed.commission, ahmed.aviation], ['SAR', 1200, 1000, 50, 150]);
  check('Sara in dirhams', [sara.currency, sara.charged, sara.net, sara.commission, sara.aviation], ['AED', 900, 800, 20, 80]);
  check('the names add up to the file', namesAddUp(by, lines), true);
}

console.log('\n2. One row naming two passengers is split evenly');
{
  const sheet = [row('r1', 'Ahmed Ali, Sara Omar', 2000)];
  const lines = [sale(['r1'], 'SAR', 2000, 1600, 100, { docs: ['5000000001', '5000000002'] })];
  const by = priceByName(lines, sheet);
  check('two names', by.map(n => n.name), ['Ahmed Ali', 'Sara Omar']);
  check('each charged half', by.map(n => n.charged), [1000, 1000]);
  check('each one ticket', by.map(n => n.tickets), [1, 1]);
  check('adds up', namesAddUp(by, lines), true);
}

console.log('\n3. One person written several ways is one name');
{
  check('order does not matter', nameKey('DERK ALEXANDER WILLEMS') === nameKey('Willems Derk Alexander'), true);
  check('a GDS name with its title', nameKey('ALI/AHMED MR') === nameKey('Ahmed Ali'), true);
  const sheet = [row('r1', 'DERK ALEXANDER WILLEMS', 500), row('r2', 'Derkalexander', 129), row('r3', 'ABDULRHMAN ALAMRI', 300),
    row('r4', 'ALAMRI/ABDULRHMAN ABDULLAH R', 10), row('r5', 'HUGO BERTHELSEN', 700)];
  const lines = ['r1', 'r2', 'r3', 'r4', 'r5'].map((r, i) => sale([r], 'SAR', [500, 129, 300, 10, 700][i], [480, 129, 290, 10, 650][i], 0));
  const by = priceByName(lines, sheet);
  check('three people', by.map(n => n.name), ['ABDULRHMAN ABDULLAH R ALAMRI', 'DERK ALEXANDER WILLEMS', 'HUGO BERTHELSEN']);
  const two = priceByName([sale(['r1'], 'SAR', 500, 480, 0), sale(['r2'], 'SAR', 129, 129, 0, { req: 'KSAFM2' }), sale(['r5'], 'SAR', 700, 650, 0)], sheet);
  check('each person knows the requests they are on', two.map(n => n.reqs), [['KSAFM2', 'KSAML1'], ['KSAML1']]);
  check('Derk with both spellings', by.find(n => n.name.startsWith('DERK'))!.charged, 629);
  check('Alamri with both spellings', by.find(n => n.name.endsWith('ALAMRI'))!.charged, 310);
  check('the other spellings are listed', by.find(n => n.name.startsWith('DERK'))!.alsoWritten, ['Derkalexander']);
  check('adds up', namesAddUp(by, lines), true);
}

console.log('\n3b. A name the airline system cut short is the same person');
{
  // KSAML2989: his refund row is written TASHKANDI/ABDULZIZ MOHAMMEDSA.
  const sheet = [row('r1', 'Abdulziz Mohammedsaeed Tashkandi', 1500, { currency: 'AED' }),
    row('r2', 'TASHKANDI/ABDULZIZ MOHAMMEDSA', 1500, { currency: 'AED', status: 'Cancelled/Refunded', refund_amount: 1160 })];
  const lines = [sale(['r1'], 'AED', 1500, 1500, 0),
    { ...sale(['r2'], 'AED', 1160, 1160, 0), key: 'REFUND|r2', kind: 'REFUND' as const }];
  const by = priceByName(lines, sheet);
  check('one person', by.length, 1);
  check('his ticket less his refund', by[0].charged, 340);
}

console.log('\n3c. One person: spelling, order, initials, a cut-off word (the user, 14 Dec 2026)');
{
  const P = (a: string, b: string) => samePerson(personWords(a), personWords(b));
  check('father written first, then him', P('Ahmed Mohammed', 'Mohamed Ahmed'), 'same');
  check('IBRAHEEM and IBRAHIM', P('AHMED IBRAHEEM', 'Ahmed Ibrahim'), 'same');
  check('EHAB and EIHAB, an initial left out', P('DAYALA EHAB A AKHDAR', 'DAYALA EIHAB AKHDAR'), 'part');
  check("the father's initial", P('SAUD A ALBRAHIM', 'SAUD ABDULAZIZ ALBRAHIM'), 'same');
  check('a word cut off (ABBA)', P('MOUSTAFA KHALED ABBA ELSHERIF', 'MOUSTAFA KHALED ABBAS ELSHERIF'), 'same');
  check('one letter wrong in a family name', P('Selman Saleh Nur Gunjar', 'SELMAN SALEH NUR TGUNJAR'), 'same');
  check('surname first, AL dropped', P('THEBAITI ARIG ABDULLAH M', 'ARIG ABDULLAH M ALTHEBAITI'), 'same');
  check('first name and family name only', P('DAYALA AKHDAR', 'DAYALA EIHAB AKHDAR'), 'part');
  check('GDS SURNAME/GIVEN', P('ALAMRI/ABDULRHMAN ABDULLAH R', 'ABDULRHMAN ABDULLAH R ALAMRI'), 'same');
  check('ADT stuck on a cut-off word', P('KRISHAN KUMARSINADT CHUDASAMA', 'KRISHAN KUMARSINH CHUDASAMA'), 'same');
  check('a first letter lost (ALUMBO)', P('Fabio Leonardo Alumbo', 'FABIO LEONARDO PALUMBO'), 'same');
  check('TAWEEL and TAWHEEL', P('Maram Ahmed Taweel', 'MARAM AHMED TAWHEEL'), 'same');
  check('two letters swapped in a long word', P('REEM ABDULMOHSIN ABDULMALIK AL SHEIKH', 'REEM ABDULMOSHIN ABDULMALIK AL SHEIKH'), 'same');
  check('a family name split in two (SANDOKJ I)', P('ABDULKAREEM MOHAMMED SANDOKJI', 'ABDULKAREEM MOHAMMED SANDOKJ I'), 'part');
  check('SR after the name', P('LUCAS SAMUEL PITASSI', 'LUCAS SAMUEL PITASSI SR'), 'same');
  check('two letters of a middle name (MA)', P('ABDELRAHMAN MOHAMED MA REKABY', 'ABDELRAHMAN MOHAMED MAHMOUD REKABY'), 'same');
  console.log('   ...and who is NOT one person:');
  check('MAHMOUD is not MASOUD', P('Mohamed Mahmoud', 'Mohamed Masoud'), null);
  check('siblings: another first name', P('NAWAF MOHAMED ALSHENAIFI', 'SALMA MOHAMED ALSHENAIFI'), null);
  check('a daughter beside her father', P('Alya Mohamed Alshenaifi', 'MOHAMED ALI ALSHENAIFI'), null);
  check('the father beside his son', P('MOHAMMED ALZAHRANI', 'TAREK MOHAMMAD ALZAHRANI'), null);
  check('sisters a letter apart', P('HANAN SHAYA ALAJMI', 'HANAA SHAYA ALAJMI'), null);
  check('sisters with a short first name', P('ALAA AHMED SALEH', 'ALIA AHMED SALEH'), null);
  // Merged wrongly by a first version on the live files (KSAML1276, KSAML1928), 14 Dec 2026.
  check('MOHAMED HAMMAD is not MAHMOUD AHMED', P('MOHAMED HAMMAD', 'MAHMOUD AHMED'), null);
  check('HUDA MOHAMMED is not AHMED ALAHMADI', P('HUDA MOHAMMED', 'AHMED ALAHMADI'), null);
  check('an initial is never a family name', P('KHALED AL ATRASH', 'KHALID IBRAHIM A ALHATHLOL'), null);
  check('FAWAZ is not HAFEZ', P('MOHAMMAD FAWAZ MIZYED', 'MOHAMED AHMED HAFEZ M SOLIMAN'), null);
  check('HANA is not HANAN', P('HANA ALI SALEH', 'HANAN ALI SALEH'), null);
  check('the same letters are not the same name', nameKey('HUDA MOHAMMED') === nameKey('MAHMOUD AHMED'), false);
  check("a family name is not the father's name", P('MOHAMMAD ALHASOON', 'MOHAMED ASHRAF MOHAMED HASSAN AZIZA'), null);
}

console.log('\n3d. Names the user said are one person');
{
  const sheet = [row('r1', 'MOHAMMED SALEH DADT ALMANSORI', 300), row('r2', 'MOHAMMED SALEH DAHAN ALMANSORI', 700)];
  const lines = [sale(['r1'], 'SAR', 300, 290, 0), sale(['r2'], 'SAR', 700, 690, 0)];
  check('two names on their own', priceByName(lines, sheet).length, 2);
  const by = priceByName(lines, sheet, [], [['MOHAMMED SALEH DADT ALMANSORI', 'MOHAMMED SALEH DAHAN ALMANSORI']]);
  check('one person once the user says so', by.length, 1);
  check('carrying both', by[0].charged, 1000);
}

console.log('\n4. Two people a short name could mean are not merged');
{
  const sheet = [row('r1', 'Fahad Saleh', 100), row('r2', 'Fahad Ali Saleh', 200), row('r3', 'Fahad Omar Saleh', 300)];
  const lines = ['r1', 'r2', 'r3'].map((r, i) => sale([r], 'SAR', (i + 1) * 100, (i + 1) * 90, 0));
  check('three names kept', priceByName(lines, sheet).length, 3);
}

console.log('\n5. No name of theirs: the passenger on our ticket, else (no name)');
{
  const sheet = [row('r1', 'Client name not found', 400)];
  const ours: Ticket[] = [{ id: 't1', ticketNo: '5000000001', passengerName: 'KHALED/OMAR MR', amount: 380 } as Ticket];
  const lines = [sale(['r1'], 'SAR', 400, 380, 0, { ours: [{ id: 't1', ticketNo: '5000000001', req: 'KSAML1', currency: 'SAR', amount: 380, commission: 0 }] }),
    { ...sale([], 'SAR', 0, 50, 0), key: 'AV|t9', kind: 'REFUND' as const, toOps: 0 }];
  const by = priceByName(lines, sheet, ours);
  check("our passenger's name, in plain order", by[0].name, 'OMAR KHALED');
  check('the rest under (no name), last', by.at(-1)!.req, NO_NAME);
  check('adds up', namesAddUp(by, lines), true);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
