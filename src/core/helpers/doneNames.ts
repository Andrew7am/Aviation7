/**
 * Operations go down the sheet name by name, copying each total out. A name
 * they have finished with is ticked and fades, so nobody is added twice (the
 * user, 24 Dec 2026).
 *
 * The tick has to outlive the page: the same request is exported again when
 * the aviation team changes something, and the names already done are still
 * done. So a tick is kept by request and passenger, together with the figure
 * it was given at. A name whose figure has moved since is not done - it comes
 * back unticked, with what it was, because that is the one that would be
 * copied wrongly.
 *
 * Pure. Where the ticks are kept is the page's business.
 */
/** `net`: what it cost us, on the price review, where a name is checked against both. */
export interface DoneTotal { currency: string; tickets: number; total: number; net?: number }
export interface DoneMark { at: string; totals: DoneTotal[] }
export type DoneMarks = Record<string, DoneMark>;
interface Person { key: string; name: string; alsoWritten: string[]; totals: DoneTotal[] }
interface Row { names: string[]; req: string }

/** A total a few fils apart is the same total: a rate can settle by that much. */
const SAME = 1;
/** Ticks are dropped after this long: the request is finished, and the list would only grow. */
export const KEPT_DAYS = 180;

const wordsKey = (s: string) => s.toUpperCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').sort().join(' ');

/**
 * What a person's tick is kept under: every spelling of them, on the requests
 * they are on. Every spelling, because one more of them in the next export can
 * change which one the page shows. A sheet with no request number is known by
 * its file name.
 */
export function doneKeys(p: Pick<Person, 'key' | 'name' | 'alsoWritten'>, rows: Row[], fileName: string): string[] {
  const reqs = [...new Set(rows.filter(r => r.names.includes(p.key)).map(r => (r.req || '').trim().toUpperCase()).filter(Boolean))].sort();
  const file = reqs.length ? reqs.join('+') : `file:${fileName.toLowerCase()}`;
  return [...new Set([p.name, ...p.alsoWritten].map(n => `${file}|${wordsKey(n)}`))];
}

const alike = (a: DoneTotal[], b: DoneTotal[]) => a.length === b.length
  && a.every(x => b.some(y => y.currency === x.currency && y.tickets === x.tickets && Math.abs(y.total - x.total) < SAME
    && Math.abs((y.net ?? 0) - (x.net ?? 0)) < SAME));

/** Done, or done at a figure that has changed since (`was`), or neither. */
export function doneState(marks: DoneMarks, keys: string[], totals: DoneTotal[]): { done: boolean; was?: DoneTotal[] } {
  const found = keys.map(k => marks[k]).filter(Boolean).sort((a, b) => b.at.localeCompare(a.at))[0];
  if (!found) return { done: false };
  return alike(found.totals, totals) ? { done: true } : { done: false, was: found.totals };
}

export function withMark(marks: DoneMarks, keys: string[], totals: DoneTotal[], done: boolean, now: Date): DoneMarks {
  const out = { ...marks };
  for (const k of keys) {
    if (done) out[k] = { at: now.toISOString(), totals: totals.map(({ currency, tickets, total, net }) => ({ currency, tickets, total, ...(net == null ? {} : { net }) })) };
    else delete out[k];
  }
  return out;
}

/** What was kept, read back: anything that is not a tick, or is too old, is left out. */
export function readMarks(text: string | null, now: Date): DoneMarks {
  let v: unknown;
  try { v = JSON.parse(text || '{}'); } catch { return {}; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const from = new Date(now.getTime() - KEPT_DAYS * 86_400_000).toISOString();
  return Object.fromEntries(Object.entries(v as DoneMarks).filter(([, m]) => typeof m?.at === 'string' && m.at >= from && Array.isArray(m.totals)));
}
