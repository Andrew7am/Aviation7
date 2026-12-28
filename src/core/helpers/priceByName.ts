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

const TITLES = new Set(['MR', 'MRS', 'MS', 'MISS', 'MSTR', 'MASTER', 'DR', 'CHD', 'INF', 'ADT', 'ENG', 'SR', 'JR']);
export const NO_NAME = '(no name)';
/** What their sheet writes when it has no name: not a passenger. */
const NOT_A_NAME = /^(client name not found|not found|n\/?a|none|-+|tbc|tba)$/i;

/** A name's words, without titles or the passenger type a GDS glues on ("SHAMSIADT"). */
function wordsOf(name: string): string[] {
  return (name || '').toUpperCase().replace(/[^A-Z؀-ۿ ]+/g, ' ').split(/\s+/)
    .map(w => (w.length >= 5 ? w.replace(/(ADT|CHD|INF)$/, '') : w))
    .filter(w => w && !TITLES.has(w));
}

/** The same words in any order: "ALI/AHMED MR", "Ahmed Ali". Words, not letters -
 *  HUDA MOHAMMED and MAHMOUD AHMED are written with the very same letters. */
export function nameKey(name: string): string {
  return wordsOf(name).sort().join(' ');
}

/** One cell naming several passengers: "Ahmed Ali, Sara Ali" or one a line. */
export function namesIn(cell: string): string[] {
  if (NOT_A_NAME.test((cell || '').trim())) return [];
  return (cell || '').split(/\s*(?:[,;\n]|\s&\s|\sand\s)\s*/i).map(s => s.trim()).filter(s => wordsOf(s).length && !NOT_A_NAME.test(s));
}

/** A person's words in the order a person says them: "ALAMRI/ABDULRHMAN A" is ABDULRHMAN A ALAMRI.
 *  A lone AL or EL is joined to the word after it, so "AL SAUD" and "ALSAUD" read alike. */
export function personWords(name: string): string[] {
  const m = /^\s*([^/]+)\/(.+)$/.exec(name || '');
  const w = wordsOf(m ? `${m[2]} ${m[1]}` : name);
  const out: string[] = [];
  for (let i = 0; i < w.length; i++) out.push(/^(AL|EL)$/.test(w[i]) && w[i + 1] ? w[i] + w[++i] : w[i]);
  return out;
}

/** A word without its article, doubled letters written once: MOHAMMED and MOHAMED, ALOTAIBI and OTAIBI. */
const plainWord = (w: string) => w.replace(/^(AL|EL)(?=\w{3})/, '').replace(/(.)\1+/g, '$1');
/* Its consonants in order: two spellings of one name keep them all (KHALED and
   KHALID, IBRAHEEM and IBRAHIM); MOHAMED and MAHMOUD keep them too, which is
   why a spelling is also held to a letter or two of the whole word. */
const consonants = (w: string) => w[0] + w.slice(1).replace(/[AEIOUYW]/g, '');
function distance(a: string, b: string): number {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]; d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return d[b.length];
}

/**
 * Two written words for the same word of a name. A first name is held to more:
 * sisters are HANAN and HANAA, ALAA and ALIA. `last`: the word is a family
 * name, which an initial never stands for.
 */
function sameWord(a: string, b: string, first: boolean, last = false): boolean {
  if (a === b) return true;
  const pa = plainWord(a), pb = plainWord(b);
  if (pa === pb) return true;
  const [s, l] = pa.length <= pb.length ? [pa, pb] : [pb, pa];
  /* An initial: never a first name, never a family name. */
  if (s.length === 1) return !first && !last && l.startsWith(s);
  /* The start of a word an airline system cut off: ABBA for ABBAS, MOHAMMEDSA.
     Written as it was: HANAA is not the start of HANAN. */
  const [rs, rl] = a.length <= b.length ? [a, b] : [b, a];
  if (rs.length >= (first ? 5 : last ? 3 : 2) && rl.startsWith(rs)) return true;
  if (s.length < (first ? 5 : 4) && !(!first && rs.length >= 5)) return false;
  /* The same name spelt another way: every consonant kept, a letter or two apart. */
  const d = distance(s, l);
  if (consonants(s) === consonants(l) && d <= (s.length >= 7 ? 2 : 1)) return true;
  /* A slip in a word that is not the first name: a letter (GUNJAR, TGUNJAR;
     TAWEEL, TAWHEEL; ALUMBO, PALUMBO) or, in a long one, two (ABDULMOHSIN,
     ABDULMOSHIN). */
  if (first) return false;
  const raw = distance(rs, rl);
  return (s.length >= 5 && d <= 1) || (rs.length >= 5 && raw <= 1) || (s.length >= 9 && d <= 2);
}

/**
 * Are these one person? `same`: as many words, each matched, in any order -
 * "Ahmed Mohammed" and "Mohamed Ahmed", the father's name written first one
 * time and second the next (the user, 14 Dec 2026). `part`: every word of the
 * shorter is in the longer and both start with the same first name ("SAUD A
 * ALBRAHIM", "SAUD ABDULAZIZ ALBRAHIM"). Siblings never match: their first
 * names differ (NAWAF / SALMA MOHAMED ALSHENAIFI), and a name that is the
 * father's (MOHAMMED ALZAHRANI beside TAREK MOHAMMAD ALZAHRANI) starts with
 * another first name.
 */
export function samePerson(a: string[], b: string[]): 'same' | 'part' | null {
  if (!a.length || !b.length) return null;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  const used = new Array(l.length).fill(false);
  const take = (w: string, isFirst: boolean, at?: number, isLast = false): boolean => {
    for (let i = at ?? 0; i < (at === undefined ? l.length : at + 1); i++) {
      if (used[i]) continue;
      /* One word, or two or three of theirs run together ("DERKALEXANDER"). */
      for (let n = 1; n <= 3 && i + n <= l.length; n++) {
        if (used.slice(i, i + n).some(Boolean)) break;
        const run = l.slice(i, i + n).join('');
        if (n === 1 ? sameWord(w, run, isFirst, isLast || i === l.length - 1) : w === run) { for (let k = i; k < i + n; k++) used[k] = true; return true; }
      }
    }
    return false;
  };
  if (s.length === l.length && s.every((w, i) => take(w, i === 0, undefined, i === s.length - 1))) return 'same';
  used.fill(false);
  /* The shorter name: its first name the other's first name, its family name
     the other's family name (MOHAMMAD ALHASOON is not part of MOHAMED ASHRAF
     MOHAMED HASSAN AZIZA), and every word between somewhere in it. */
  if (!take(s[0], true, 0)) return null;
  if (s.length === 1) return s.length === l.length ? 'same' : 'part';
  /* The family name: the other's last word, or its last words run together (SANDOKJ I). */
  const lastWord = s[s.length - 1];
  const ends = [l.length - 1, l.length - 2, l.length - 3].filter(i => i > 0 && !used.slice(i).some(Boolean));
  const end = ends.find(i => (i === l.length - 1 ? sameWord(lastWord, l[i], false, true) : l.slice(i).join('') === lastWord));
  if (end === undefined) return null;
  for (let k = end; k < l.length; k++) used[k] = true;
  if (s.slice(1, -1).every(w => take(w, false))) return s.length === l.length ? 'same' : 'part';
  return null;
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
  /** The requests this person's lines are on. */
  reqs: string[];
}

/**
 * The people behind the spellings in a file: which spellings are one person,
 * and how to show them. `spellings` is every way each nameKey was written.
 */
export function groupPeople(spellings: ReadonlyMap<string, ReadonlySet<string>>, samePeople: string[][] = []):
{ rootOf: (key: string) => string; shownAs: (root: string) => { name: string; alsoWritten: string[] } } {
  /* One person, several spellings (the user, 14 Dec 2026). Names that are
     the same words in any order go together first; then a shorter name goes
     under the one fuller person it is part of - never when two people in the
     file could be meant. */
  const keys = [...spellings.keys()].filter(k => k !== NO_NAME);
  const wordsByKey = new Map(keys.map(k => [k, personWords([...spellings.get(k)!].sort((a, b) => personWords(b).length - personWords(a).length || b.length - a.length)[0])]));
  const parent = new Map(keys.map(k => [k, k]));
  const rootOf = (k: string): string => { let r = k; while (parent.get(r) !== r) r = parent.get(r)!; return r; };
  const join = (a: string, b: string) => { const ra = rootOf(a), rb = rootOf(b); if (ra !== rb) parent.set(ra, rb); };
  for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) {
    const a = wordsByKey.get(keys[i])!, b = wordsByKey.get(keys[j])!;
    if (a.length === b.length && samePerson(a, b) === 'same') join(keys[i], keys[j]);
  }
  const longest = (r: string) => keys.filter(k => rootOf(k) === r).map(k => wordsByKey.get(k)!)
    .sort((a, b) => b.length - a.length || b.join('').length - a.join('').length)[0];
  const byLength = [...keys].sort((a, b) => wordsByKey.get(b)!.length - wordsByKey.get(a)!.length);
  for (let pass = 0; pass < 2; pass++) for (const k of byLength) {
    const w = wordsByKey.get(k)!, mine = rootOf(k);
    const fuller = new Set(keys.filter(o => rootOf(o) !== mine && wordsByKey.get(o)!.length > w.length
      && samePerson(w, wordsByKey.get(o)!) === 'part').map(rootOf));
    /* Part of one person only - and that person is not itself part of another. */
    if (fuller.size === 1) {
      const target = [...fuller][0];
      if (longest(target).length > longest(mine).length) join(k, target);
    }
  }
  /* What a person decided outranks every rule: these spellings are one. */
  for (const group of samePeople) {
    const present = [...new Set(group.map(nameKey).filter(k => parent.has(k)))];
    for (const k of present.slice(1)) join(k, present[0]);
  }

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
  return { rootOf, shownAs };
}

/**
 * Every name in the review, with its money per currency. `tickets` lets a
 * line with no name of theirs fall back on our passenger name.
 */
export function priceByName(lines: PriceLine[], sheet: ProfitSheetRow[], tickets: Ticket[] = [],
  /** Names the user said are one person (the user, 14 Dec 2026): each list one person. */
  samePeople: string[][] = []): NameTotal[] {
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
  /** What each share's line is on, before its request gives way to the name. */
  const onReq = new Map<PriceLine, string>();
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
    [...merged].forEach(([key, w], i) => {
      const share = {
        ...l, req: key,
        docs: docsEach ? [l.docs[i]] : l.docs,
        toOps: l.toOps * w, price: scale(l.price, w), commission: scale(l.commission, w),
        net: scale(l.net, w), markup: scale(l.markup, w), profit: scale(l.profit, w),
      };
      shares.push(share); onReq.set(share, l.req);
    });
  }

  const { rootOf, shownAs } = groupPeople(spellings, samePeople);
  const reqsOf = new Map<string, Set<string>>();
  for (const s of shares) {
    s.req = s.req === NO_NAME ? NO_NAME : rootOf(s.req);
    reqsOf.set(s.req, (reqsOf.get(s.req) ?? new Set()).add(onReq.get(s)!));
  }

  return priceTotals(shares, true)
    .map(t => ({ ...t, reqs: [...reqsOf.get(t.req)!].sort(), ...(t.req === NO_NAME ? { name: NO_NAME, alsoWritten: [] } : shownAs(t.req)) }))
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
