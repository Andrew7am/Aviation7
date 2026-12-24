/**
 * Top-ups a report carries that the wallet already has.
 *
 * A ticket in a re-uploaded report is recognised by its number; a top-up had
 * nothing to be recognised by, so the same report opened twice credited the
 * wallet twice. A payment is the one already held when the wallet, the day
 * and the amount agree - counted, not merely present: two transfers of
 * 50,000 on one day against one held is one new. Where both sides print a
 * receipt number and the numbers differ, they are two payments.
 */
import type { BalanceTopUp, Ticket } from '../../types';

type Wallet = { id: string; vendorName: string };

/** The wallet a source's money moves, as an import files it. */
export function walletOf<W extends Wallet>(source: string, wallets: W[]): W | undefined {
  const s = (source || '').toLowerCase();
  if (!s) return undefined;
  return wallets.find(v => s.includes(v.vendorName.toLowerCase()) || v.vendorName.toLowerCase().includes(s));
}

const REF = /\bRV-?\d+\b/i;
const refOf = (s?: string) => (REF.exec(s || '')?.[0] ?? '').toUpperCase().replace('-', '');

export function splitTopUps(incoming: Ticket[], held: BalanceTopUp[], wallets: Wallet[]): { add: Ticket[]; already: Ticket[] } {
  const free = [...held];
  const add: Ticket[] = [], already: Ticket[] = [];
  for (const t of incoming) {
    const w = walletOf(t.source, wallets);
    const ref = refOf(t.vendorReference);
    const at = !w || !t.date ? -1 : free.findIndex(h => h.vendorId === w.id
      && (h.date || '').slice(0, 10) === t.date.slice(0, 10)
      && Math.abs(Number(h.amount) - t.amount) < 0.01
      && !(ref && refOf(h.note) && refOf(h.note) !== ref));
    if (at === -1) { add.push(t); continue; }
    free.splice(at, 1);
    already.push(t);
  }
  return { add, already };
}
