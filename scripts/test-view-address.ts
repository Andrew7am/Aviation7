/** The open screen is kept in the address. npx tsx scripts/test-view-address.ts */
import { readFileSync } from 'fs';
import { hashOf, viewFromHash } from '../src/hooks/useView';

let pass = 0, fail = 0;
const check = (what: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${what}${ok ? '' : `\n        got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
};
const app = readFileSync('src/App.tsx', 'utf8');
const menu = [...new Set([...app.matchAll(/\{ id: '(\w+)'(?: as ViewState)?, group:/g)].map(m => m[1]))] as Parameters<typeof hashOf>[0][];
const admin = [...app.matchAll(/isAdmin \? \[\{ id: '(\w+)' as ViewState/g)].map(m => m[1]) as typeof menu;
check('the menu was read', [menu.length > 15, admin.length > 0], [true, true]);
check('every screen in the menu comes back after a refresh', menu.filter(v => viewFromHash(hashOf(v), true) !== v), []);
check('an admin screen is the dashboard for anybody else, the rest are not', menu.filter(v => viewFromHash(hashOf(v), false) !== v), admin);
check('no address, or one that is no screen of ours', ['', '#', '#/', '#/nothing', '#/toString', '#access_token=abc&type=recovery'].map(h => viewFromHash(h, true)), Array(6).fill('dashboard'));
check('the dashboard leaves the address clean', hashOf('dashboard'), '');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
