/** What suppliers' own files taught us, 24 Dec 2026: each line here is one a real report printed. */
import { runParser } from '../src/core/parsers';
import { parseGrid } from '../src/core/helpers/parseGrid';
import { detectDuplicates, detectDuplicatesAgainstExisting } from '../src/core/ImportEngine';
import { movementNo } from '../src/core/parsers/AirArabiaParser';
import { otherClient } from '../src/core/parsers/NSAStatementParser';
import type { Ticket } from '../src/types';

let pass = 0, fail = 0;
const check = (name: string, got: unknown, want: unknown) => {
  if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}\n          got  ${JSON.stringify(got)}\n          want ${JSON.stringify(want)}`); }
};
const read = (text: string, source?: string) => runParser(parseGrid(text).rows, source, 'SAR', source ?? 'file');
const asTickets = (rows: any[], source: string) => rows.map((r, i) => ({ id: `n${i}`, pnr: '', ...r, source: r.source || source })) as Ticket[];

console.log('\nAir Arabia: a credit is printed negative, in its own column');
{
  const head = ',,AGENT TRANSACTION,,,,\n,,Detail Report,,,,\nReference Code,Transaction date,Debit Amount,Credit Amount,Remarks,User ID,Carrier\n';
  const r = read(head + '8.7063563E7,06-Aug-26,588.69,0.00,61WNMT,U, \n8.7064037E7,06-Aug-26,0.00,-588.69,61WNMT,U, \n8.7064099E7,07-Aug-26,0.00,"-1,459.41",649S1H,U, \n');
  check('a sale, its refund and another refund', r.rows.map(x => [x.ticketNo, x.status, x.amount, x.date]),
    [['61WNMT', 'ISSUE', 588.69, '2026-08-06'], ['61WNMT', 'REFUND', -588.69, '2026-08-06'], ['649S1H', 'REFUND', -1459.41, '2026-08-07']]);
  check('its own movement number is kept', r.rows.map(x => x.vendorReference), ['87063563', '87064037', '87064099']);

  const two = read(head + '8.6300001E7,3-Jul-26,0,"-2,882.30",6E3M6D,U, \n8.6300002E7,3-Jul-26,0,"-2,882.30",6E3M6D,U, \n');
  const t = detectDuplicates(asTickets(two.rows, 'AirArabia'));
  check('two seats at one fare are two refunds', t.map(x => x.isDuplicate), [false, false]);
  const first = detectDuplicatesAgainstExisting(t, []);
  check('...and both are new', first.fresh.length, 2);
  const again = detectDuplicatesAgainstExisting(detectDuplicates(asTickets(two.rows, 'AirArabia')), first.fresh);
  check('...and the same file again adds neither', [again.fresh.length, again.duplicates.length], [0, 2]);

  const cut = read(head + '8.63E+07,3-Jul-26,0,"-2,882.30",6E3M6D,U, \n8.63E+07,3-Jul-26,0,"-2,882.30",6E3M6D,U, \n');
  check('numbers Excel cut short name nothing', cut.rows.map(x => x.vendorReference), ['', '']);
  check('...so one goes in', detectDuplicates(asTickets(cut.rows, 'AirArabia')).filter(x => !x.isDuplicate).length, 1);
  check('...and the import says so', cut.warnings.some(w => /more than once/.test(w)), true);
  const filed = read(head.replace('Carrier', 'Carrier,Request Number') + '8.6300001E7,3-Jul-26,0,"-2,882.30",6E3M6D,U, ,KSAML1\n8.6300002E7,3-Jul-26,0,"-2,882.30",6E3M6D,U, ,KSAML1\n');
  check('two seats filed under one request are still two', [filed.rows.map(x => x.reqNum), detectDuplicates(asTickets(filed.rows, 'AirArabia')).filter(x => !x.isDuplicate).length], [['KSAML1', 'KSAML1'], 2]);
  check('a plain number stands', [movementNo('87063563'), movementNo('8.63E+07'), movementNo('abc')], ['87063563', '', '']);
}

console.log('\nflynas: money read as every other report\'s is');
{
  const head = 'Date\tPNR2\tpax\tRoute\tAMOUNT\tREQ. NUMBER\tStatus\n';
  const r = read(head + '05-Oct-2026\tABC123\tONE A\tRUH-JED\t1,721.55 SAR\tKSAML1\tConfirmed\n05-Oct-2026\tDEF456\tTWO B\tRUH-JED\t1.721,55\tKSAML1\tConfirmed\n'
    + '05-Oct-2026\tGHJ789\tTHREE C\tRUH-JED\t(500.00)\tKSAML1\tConfirmed\n05-Oct-2026\tKLM234\tFOUR D\tRUH-JED\t0\tKSAML1\tCancelled\n');
  check('both spellings of 1,721.55, a bracketed credit, and a void at nothing', r.rows.map(x => [x.ticketNo, x.status, x.amount]),
    [['ABC123', 'ISSUE', 1721.55], ['DEF456', 'ISSUE', 1721.55], ['GHJ789', 'REFUND', -500], ['KLM234', 'VOID', 0]]);
}

console.log('\nRTS: "Commission" is a percentage of theirs, never our money');
{
  const head = 'PNR creation date,Record Locator,OfficeId Bk,OfficeId Tk,SignInBooking,SignInTicketing,Passenger,PaxType,DepDate,ArrDate,NumberOfSegments,Fare basis(es),Booking class(es),Service class(es),Route,Flight numbers,Baggage,Ticketing date,Void date,Refund date,Reissue date,Ticket No,Carrier,Interline,Type,Issue type,DisplayStatus,Fare,Fare currency,Net fare,Fare equiv,Fare equiv. currency,Commission,Commission equiv,Taxes,Taxes currency,SFDiscount,Service fee,SfTotal,MarkUpTotal,MarkUpVat,MarkUpDiscount,Service fee VAT,Total,Total currency,National total,National currency,Misc. fees,Grand total,Currency rate,FOP,Refund,Refund Fee,Balance,HF';
  const line = '"2026-05-08",XC4UK4,DXBAD32AQ,DXBDN38DA,A,A,TRAVELLER ONE ,,"2026-10-09","2026-10-09",1,TA0,Z,,LAS-LAX,DL2253,,"2026-05-08",,,,"006-5512023251",DL,No,Electron,BSP,issued,2850.00,AED,,2850.00,AED,25,712.50,290.00,AED,0.00,0,0,0.00,0.00,0.00,0,3140.00,AED,3140.00,AED,0.00,3140.00,1,CASH,0,0,3140.00,0.00';
  const r = read(`${head}\n${line}\n`);
  check('25 percent is not 25.00', r.rows.map(x => [x.ticketNo, x.amount, x.commission]), [['5512023251', 3140, 0]]);
}

console.log('\nNSA: whose account a statement is');
{
  check('ours, however the client is spelled', [otherClient([['Client:', '', 'LUXURY TRAVEL FOR ORGANIZING - FLIGHTS']]), otherClient([['Client: Luxury Travel']]), otherClient([['Period', '1/11']])], ['', '', '']);
  check('another agency\'s is named', otherClient([['', 'Client :', 'SOME OTHER AGENCY LLC']]), 'SOME OTHER AGENCY LLC');
  const cols = 'Date\tFile No\tDoc No\tTicket\tPNR\tIssue Date\tLPO No\tPassenger\tSector\tDebit\tCredit\tBalance\tNarration';
  const st = (client: string) => read(`Ticketwise Client Statement Of Accounts\nClient:\t${client}\n${cols}\n26/11/2026\tF1\tINV-1\t5513000001\tABC123\t26/11/2026\t\tONE A\tRUH-JED\t500.00\t0.00\t500.00\t\n`);
  check('...before the import', st('SOME OTHER AGENCY LLC').warnings.some(w => /NOT OUR ACCOUNT/.test(w)), true);
  check('...and ours is not questioned', st('Luxury travel for exhibitions - flights').warnings.some(w => /NOT OUR ACCOUNT/.test(w)), false);
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
