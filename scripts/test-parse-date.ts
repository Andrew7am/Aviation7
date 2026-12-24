/** A supplier's date is the day it wrote: never a day early, never invented. */
import { parseDate } from '../src/core/helpers/parseDate';
let pass = 0, fail = 0;
const is = (raw: unknown, want: string, order?: 'mdy' | 'dmy', now?: Date) => {
  const got = parseDate(raw, order, now);
  if (got === want) pass++; else { fail++; console.log(`  FAIL  ${JSON.stringify(raw)} ${order ?? ''}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); }
};
// The month in letters, however punctuated. "5 Oct 2026" used to read as the 4th.
for (const s of ['05-Oct-2026', '5 Oct 2026', '05OCT26', '05-OCT-2026', '5-Oct-26', 'Oct 5, 2026', '5 October 2026', '05-OCT-26']) is(s, '2026-10-05');
is('05-SEPT-2026', '2026-09-05'); is('3-Jul-26', '2026-07-03'); is('06-Aug-26', '2026-08-06');
// A time says nothing about the day.
is('10/22/2026   2:27:45PM', '2026-10-22'); is('9/5/2026 1:20', '2026-09-05'); is('2026-10-05 01:00', '2026-10-05');
is('2026-10-05T01:00:00+03:00', '2026-10-05'); is('2026-10-05T22:30:00Z', '2026-10-05');
// Slash: month first unless told, and the only reading that is a day when one is not.
is('06/09/2026', '2026-06-09'); is('06/09/2026', '2026-09-06', 'dmy'); is('13/9/2026', '2026-09-13'); is('9/13/2026', '2026-09-13', 'dmy');
is('05-09-2026', '2026-09-05'); is('31.07.2026', '2026-07-31'); is('02.08.2026', '2026-08-02');
is('2026/09/05', '2026-09-05'); is('20260905', '2026-09-05'); is(46270, '2026-09-05');
// Not days, and not dates.
for (const s of ['2026-02-31', '02/31/2026', '32-Jan-2026', '00/00/2026', '1', '2070', 'Row 5', '', null, undefined, '0', 'TOTAL', 'KSAML2771']) is(s, '');
// No year printed: this year's, unless that is still far ahead.
is('28-Dec', '2026-12-28', undefined, new Date(2026, 11, 24)); is('28-Dec', '2026-12-28', undefined, new Date(2027, 0, 4)); is('3-Jan', '2027-01-03', undefined, new Date(2027, 0, 4));
// Odd but written: kept as written, for a person to chase.
is('1970-01-01', '1970-01-01'); is(25569, '1970-01-01');
console.log(`${pass} passed, ${fail} failed (offset ${new Date().getTimezoneOffset()})`);
process.exit(fail ? 1 : 0);
