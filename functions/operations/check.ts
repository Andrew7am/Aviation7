// Vercel serverless function — operations' page: the aviation team's sheet
// comes up, the sheet's own total goes back, less the tickets priced below our
// cost and with how many those were. The comparison is made here and nowhere
// else: an operations account reads no table (0049, 0055).
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient } from '@supabase/supabase-js';
import { callerOf, READERS } from '../../src/server/access';
import { checkOperationsSheet, SheetProblem } from '../../src/server/operationsCheck';

export const config = { maxDuration: 60 };

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }
  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) { res.status(500).json({ error: 'The check is not configured on the server.' }); return; }
  const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
  try {
    const who = await callerOf(db, req.headers.authorization);
    if (!who || !(who.role === 'operations' || READERS.has(who.role))) { res.status(403).json({ error: 'This account has no access.' }); return; }
    const { csv, fileName } = (req.body ?? {}) as { csv?: unknown; fileName?: unknown };
    if (typeof csv !== 'string' || !csv.trim()) { res.status(400).json({ error: 'No file was sent.' }); return; }
    res.status(200).json(await checkOperationsSheet(db, who, csv, String(fileName ?? '')));
  } catch (err) {
    if (err instanceof SheetProblem) { res.status(400).json({ error: err.message }); return; }
    // The database's own words can name a ticket or a figure: logged, not sent.
    console.error(err);
    res.status(500).json({ error: 'The check could not be run. Try again, and tell Andrew if it keeps happening.' });
  }
}
