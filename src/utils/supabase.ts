import { createClient } from '@supabase/supabase-js';

/* Vite puts the env on import.meta at build time; plain Node (the test
   scripts under scripts/, run with tsx) has no import.meta.env at all. Since
   26 Nov a component the tests load reaches this file through a service, and
   reading .VITE_SUPABASE_URL off undefined crashed four of them on import -
   and, because `npm test` is one && chain, silently skipped every test after
   them. Outside Vite the client is built against a placeholder that nothing
   calls; inside Vite a missing URL still fails loudly as before. */
const viteEnv = import.meta.env as ImportMetaEnv | undefined;
const supabaseUrl = viteEnv ? (viteEnv.VITE_SUPABASE_URL as string) : 'http://localhost:54321';
const supabaseAnonKey = viteEnv ? (viteEnv.VITE_SUPABASE_ANON_KEY as string) : 'not-configured-outside-vite';

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: { persistSession: true, autoRefreshToken: true },
});

export const loginWithGoogle = () =>
  supabase.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: window.location.origin },
  });

export const logout = () => supabase.auth.signOut();

const PAGE_SIZE = 1000;

/**
 * PostgREST silently caps any select() at its configured max-rows (1000 on
 * Supabase) — no error, just a truncated result. Every full-table fetch in
 * this app must page through with .range() instead of relying on a single
 * select(), or rows past the cap silently vanish from the UI.
 *
 * `query` must carry an .order() on a UNIQUE column. The pages are separate
 * requests, and with no order - or one that ties, a hundred rows synced in
 * the same second - the database may deal the rows out differently each
 * time: one twice, another not at all, and no error either way.
 *
 * `query` builds everything EXCEPT .range() (filters, .eq(), .order(), ...);
 * this helper appends .range() and keeps requesting pages until one comes
 * back short of PAGE_SIZE.
 */
export async function fetchAllRows<T>(
  query: (from: number, to: number) =>
    PromiseLike<{ data: T[] | null; error: { message: string } | null; count?: number | null }>,
  again = false,
): Promise<T[]> {
  const first = await query(0, PAGE_SIZE - 1);
  if (first.error) throw new Error(first.error.message);
  const head = first.data ?? [];
  if (head.length < PAGE_SIZE) return head;

  // Past the first page the rest are fetched TOGETHER rather than one after
  // another. Each page is its own HTTP round trip and none of them depends on
  // the last, so waiting for page three before asking for page four spends
  // the whole table's latency in series: the ledger is six pages and the
  // audit log nineteen, which is nineteen round trips to open one screen.
  //
  // A caller that asks for `{ count: 'exact' }` tells us how many pages there
  // are, so every remaining one goes out at once. Without a count we cannot
  // know where the end is, so pages are fetched in parallel BATCHES and the
  // walk stops at the first short page - still parallel, and it never reads
  // past the end by more than one batch.
  const rest: T[][] = [];
  const total = first.count ?? null;

  if (total != null) {
    const pages: Promise<{ data: T[] | null; error: { message: string } | null }>[] = [];
    for (let from = PAGE_SIZE; from < total; from += PAGE_SIZE)
      pages.push(Promise.resolve(query(from, from + PAGE_SIZE - 1)));
    for (const r of await Promise.all(pages)) {
      if (r.error) throw new Error(r.error.message);
      rest.push(r.data ?? []);
    }
    /* Fewer than the server counted: rows left while the pages were read,
       and the ones after them moved up across a page already taken. */
    const got = head.length + rest.reduce((n, p) => n + p.length, 0);
    if (got < total && !again) return fetchAllRows(query, true);
  } else {
    const BATCH = 6;
    for (let from = PAGE_SIZE; ; from += PAGE_SIZE * BATCH) {
      const batch = await Promise.all(
        Array.from({ length: BATCH }, (_, i) =>
          Promise.resolve(query(from + i * PAGE_SIZE, from + (i + 1) * PAGE_SIZE - 1))));
      let ended = false;
      for (const r of batch) {
        if (r.error) throw new Error(r.error.message);
        const rows = r.data ?? [];
        rest.push(rows);
        if (rows.length < PAGE_SIZE) ended = true;
      }
      if (ended) break;
    }
  }

  return head.concat(...rest);
}
