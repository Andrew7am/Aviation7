/**
 * Who is calling a serverless function, by the role the database gives them.
 *
 * "Signed in" is not enough: anyone with a Google account can sign in, and
 * from 23 Dec 2026 operations have accounts that must reach one function and
 * nothing else.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export interface Caller { id: string; email: string; role: string }

/** The roles that read the books (has_access() in the database, 0049). */
export const READERS = new Set(['admin', 'accountant', 'aviation']);

/** The signed-in account behind a bearer token, or null. `db` holds the service key. */
export async function callerOf(db: SupabaseClient, authorization: string | undefined): Promise<Caller | null> {
  const bearer = String(authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (!bearer) return null;
  const { data } = await db.auth.getUser(bearer);
  if (!data?.user) return null;
  const { data: row, error } = await db.from('app_users').select('role').eq('id', data.user.id).maybeSingle();
  if (error || !row) return null;
  return { id: data.user.id, email: data.user.email ?? '', role: String(row.role) };
}
