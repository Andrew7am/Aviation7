/**
 * A file's prices, name by name (the user, 14 Dec 2026).
 *
 * Operations often gives no total for a booking: their sheet charges it
 * passenger by passenger, one row a name. So the file is also told the way
 * they write it - what each name was charged, in riyals and in dirhams apart,
 * what it cost us, the commission and the aviation team's part - with the
 * same arithmetic as the file's own total (charged = our net + commission +
 * aviation + not compared yet), so the names add up to it exactly.
 *
 * The name is theirs (Extracted Client Name); a line with no name of theirs
 * behind it (a refund marked AV, "Client name not found") takes the passenger
 * on our ticket. A line built from several of their rows is shared out by each
 * row's own figure; one row naming several passengers is split evenly between
 * them, as a shared cell always is.
 *
 * One person is written many ways across a file - "DERKALEXANDER WILLEMS" and
 * "DERK ALEXANDER WILLEMS", "ABDULRHMAN ALAMRI" and "ABDULRHMAN ABDULLAH R
 * ALAMRI" (UAECO593, KSAML2533). Those are put together under the fullest
 * spelling, the others listed beside it, and only when exactly one person in
 * the file could be meant.
 */
import type { Ticket } from '../../types';
import type { ProfitSheetRow } from './aviationProfit';
import { priceTotals, type PriceLine, type PriceTotal } from './priceReview';

const TITLES = new Set(['MR', 'MRS', 'MS', 'MISS', 'MSTR', 'MASTER', 'DR', 'CHD', 'INF', 'ADT', 'ENG']);
export const NO_NAME = '(no name)';
/** What their sheet writes when it has no name: not a passenger. */
const NOT_A_NAME = /^(client name not found|not found|n\/?a|none|-+|tbc|tba)$/i;

/** A name's words, without titles or the passenger type a GDS glues on ("SHAMSIADT"). */
function wordsOf(name: string): string[] {
  const gds = name.includes('/');
  return (name || '').toUpperCase().replace(/[^A-Z؀-ۿ ]+/g, ' ').split(/\s+/)
    .map(w => (gds && w.length > 5 ? w.replace(/(ADT|CHD|INF)$/, '') : w))
    .filter(w => w && !TITLES.has(w));
}

/** The same person however the words were ordered or spaced: "ALI/AHMED MR", "Ahmed Ali". */
export function nameKey(name: string): string {
  return wordsOf(name).join('').split('').sort().join('');
}

/** One cell naming several passengers: "Ahmed Ali, Sara Ali" or one a line. */
function namesIn(cell: string): string[] {
  if (NOT_A_NAME.test((cell || '').trim())) return [];
  return (cell || '').split(/\s*(?:[,;\n]|\s&\s|\sand\s)\s*/i).map(s => s.trim()).filter(s => wordsOf(s).length && !NOT_A_NAME.test(s));
}

/** Every word of `short` is in `long`: the same word, two of its words run
 *  together, or the start of one cut off the way an airline system cuts a
 *  long name ("MOHAMMEDSA" for MOHAMMEDSAEED, KSAML2989, 14 Dec 2026). */
function partOf(short: string[], long: string[]): boolean {
  if (short.length > long.length) return false;
  const runs = long.flatMap((_, i) => long.slice(i).reduce<string[]>((acc, x) => [...acc, (acc.at(-1) ?? '') + x], []));
  return short.every(w => long.includes(w) || runs.includes(w) || (w.length >= 5 && long.some(x => x.length > w.length && x.startsWith(w))));
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const scale = (v: number | null, w: number) => (v == null ? null : v * w);

/** The rows of theirs a line was built from, read off its key. */
function rowIdsOf(l: PriceLine): string[] {
  const m = /^(PRICE|REFUND|ROW)\|(.+)$/.exec(l.key);
  return m ? m[2].replace(/\|[A-Z]{3}$/, '').split('+') : [];
}

export interface NameTotal extends PriceTotal {
  /** The fullest spelling, for showing. */
  name: string;
  /** The other ways the file wrote the same person. */
  alsoWritten: string[];
}

/**
 * Every name in the review, with its money per currency. `tickets` lets a
 * line with no name of theirs fall back on our passenger name.
 */
export function priceByName(lines: PriceLine[], sheet: ProfitSheetRow[], tickets: Ticket[] = []): NameTotal[] {
  const byRow = new Map(sheet.map(r => [r.record_id, r]));
  const byTicket = new Map(tickets.map(t => [t.id, t]));
  /** Every spelling seen, by key. */
  const spellings = new Map<string, Set<string>>();
  const label = (n: string) => {
    const k = nameKey(n) || NO_NAME;
    if (!spellings.has(k)) spellings.set(k, new Set());
    if (k !== NO_NAME) spellings.get(k)!.add(n.trim().replace(/\s+/g, ' '));
    return k;
  };

  const shares: PriceLine[] = [];
  for (const l of lines) {
    /* Who this line is for, and what part of it each one carries. */
    const parts: { key: string; weight: number }[] = [];
    const rows = rowIdsOf(l).map(id => byRow.get(id)).filter((r): r is ProfitSheetRow => !!r);
    const figure = (r: ProfitSheetRow) => Math.abs((l.kind === 'REFUND' ? r.refund_amount : r.net_cost) ?? 0);
    const totalFigure = rows.reduce((n, r) => n + figure(r), 0);
    for (const r of rows) {
      const names = namesIn(r.client_name || '');
      const rowWeight = totalFigure > 0 ? figure(r) / totalFigure : 1 / rows.length;
      if (!names.length) { parts.push({ key: '', weight: rowWeight }); continue; }
      for (const n of names) parts.push({ key: label(n), weight: rowWeight / names.length });
    }
    /* Nothing of theirs named it: the passenger on our ticket. */
    if (!parts.length || parts.every(p => !p.key)) {
      const ours = [...new Set((l.ours ?? []).map(p => byTicket.get(p.id)?.passengerName?.trim() || '').filter(s => wordsOf(s).length))];
      parts.length = 0;
      if (ours.length) ours.forEach(n => parts.push({ key: label(n), weight: 1 / ours.length }));
      else parts.push({ key: label(''), weight: 1 });
    }
    for (const p of parts) if (!p.key) p.key = label('');

    /* The same name twice on one line (two rows of one passenger) is one share. */
    const merged = new Map<string, number>();
    for (const p of parts) merged.set(p.key, (merged.get(p.key) ?? 0) + p.weight);
    const docsEach = merged.size > 1 && l.docs.length === merged.size;
    [...merged].forEach(([key, w], i) => shares.push({
      ...l, req: key,
      docs: docsEach ? [l.docs[i]] : l.docs,
      toOps: l.toOps * w, price: scale(l.price, w), commission: scale(l.commission, w),
      net: scale(l.net, w), markup: scale(l.markup, w), profit: scale(l.profit, w),
    }));
  }

  /* One person, several spellings: a shorter name goes under the one fuller
     name it is part of - never when two people in the file could be meant. */
  const keys = [...spellings.keys()].filter(k => k !== NO_NAME);
  const wordsByKey = new Map(keys.map(k => [k, wordsOf([...spellings.get(k)!].sort((a, b) => b.length - a.length)[0])]));
  const home = new Map<string, string>();
  for (const k of keys) {
    const w = wordsByKey.get(k)!;
    const fuller = keys.filter(o => o !== k && wordsByKey.get(o)!.join('').length > w.join('').length && partOf(w, wordsByKey.get(o)!));
    if (fuller.length === 1) home.set(k, fuller[0]);
  }
  const rootOf = (k: string) => { let r = k; for (let i = 0; i < 5 && home.has(r); i++) r = home.get(r)!; return r; };
  for (const s of shares) s.req = s.req === NO_NAME ? NO_NAME : rootOf(s.req);

  const written = new Map<string, string[]>();
  for (const k of keys) {
    const r = rootOf(k);
    written.set(r, [...(written.get(r) ?? []), ...spellings.get(k)!]);
  }
  const shownAs = (r: string) => {
    /* The fullest, written plainly: no "SURNAME/GIVEN" and no title if there is a choice. */
    const plain = (s: string) => (s.includes('/') ? 2 : 0) + (/^(mr|mrs|ms|miss|dr)\b|\b(mr|mrs|ms|miss)$/i.test(s.trim()) ? 1 : 0);
    const all = [...new Set(written.get(r) ?? [])].sort((a, b) => wordsOf(b).length - wordsOf(a).length || plain(a) - plain(b) || b.length - a.length);
    /* "ALAMRI/ABDULRHMAN ABDULLAH R MR" read the way a person says it. */
    const said = (s: string) => {
      const m = /^\s*([^/]+)\/(.+)$/.exec(s);
      return m ? wordsOf(`${m[2]} ${m[1]}`).join(' ') : s;
    };
    const first = all[0] ?? NO_NAME;
    return { name: said(first), alsoWritten: [...(said(first) !== first ? [first] : []), ...all.slice(1)] };
  };

  return priceTotals(shares, true)
    .map(t => ({ ...t, ...(t.req === NO_NAME ? { name: NO_NAME, alsoWritten: [] } : shownAs(t.req)) }))
    .sort((a, b) => (a.req === NO_NAME ? 1 : 0) - (b.req === NO_NAME ? 1 : 0) || a.name.localeCompare(b.name) || a.currency.localeCompare(b.currency));
}

/** Added up again, the names must give back the file's own totals: said so here. */
export function namesAddUp(byName: NameTotal[], lines: PriceLine[]): boolean {
  const whole = priceTotals(lines, false);
  return whole.every(t => {
    const mine = byName.filter(n => n.currency === t.currency);
    const sum = (k: keyof PriceTotal) => r2(mine.reduce((n, x) => n + (x[k] as number), 0));
    return (['charged', 'net', 'commission', 'aviation', 'uncompared'] as const)
      .every(k => Math.abs(sum(k) - (t[k] as number)) < 0.01 * Math.max(1, mine.length));
  });
}
