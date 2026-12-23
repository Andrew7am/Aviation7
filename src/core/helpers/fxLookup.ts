/**
 * Dirhams to one unit of a foreign currency on a day, read through whichever
 * database client the caller holds: the signed-in user's in the browser
 * (services/fxRates.ts), the service key's on the server.
 *
 * The euro is not pegged, so a ticket bought in euros is put into dirhams at
 * the rate of its own date: the European Central Bank's reference rate to
 * the dollar that day (through frankfurter.dev, which serves the ECB's
 * figures and answers a day with no fixing — a weekend — with the last one
 * before it), times the dollar's 3.67.
 *
 * Each rate fetched is kept in fx_rates, so the same day reads the same
 * figure afterwards and the database (migration 0053) can convert a row
 * written by any path. Nothing about the ticket is sent: a currency and a
 * date.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { USD_TO_AED } from './toDirhams';

const r6 = (n: number) => Math.round(n * 1e6) / 1e6;

export async function lookUpRate(db: SupabaseClient, currency: string, date: string): Promise<number> {
  const cur = currency.trim().toUpperCase();
  if (cur === 'USD') return USD_TO_AED;
  const day = (date || new Date().toISOString()).slice(0, 10);

  const { data: kept } = await db.from('fx_rates').select('usd_per_unit')
    .eq('currency', cur).eq('rate_date', day).maybeSingle();
  if (kept?.usd_per_unit) return r6(Number(kept.usd_per_unit) * USD_TO_AED);

  let usd: number | undefined;
  try {
    const res = await fetch(`https://api.frankfurter.dev/v1/${day}?from=${encodeURIComponent(cur)}&to=USD`);
    if (res.ok) usd = Number((await res.json())?.rates?.USD) || undefined;
  } catch { /* answered below */ }
  if (!usd) throw new Error(`Could not get the ${cur} rate for ${day} to put this ticket into dirhams. Try again in a moment.`);

  // Kept for the next ticket that day and for the database's own check.
  await db.from('fx_rates').upsert({ currency: cur, rate_date: day, usd_per_unit: usd },
    { onConflict: 'currency,rate_date', ignoreDuplicates: true });
  return r6(usd * USD_TO_AED);
}
