// Vercel serverless function — AI analysis of an unknown vendor report format.
// Mirrors the /api/ai/analyze-report route in server.ts (local dev). The
// Gemini key stays server-side; the browser only ever sends headers + a
// sample of rows and receives a validated column mapping back.
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient } from '@supabase/supabase-js';
import { analyzeReportWithAI } from '../../src/core/ai/analyzeReport';
import { callerOf } from '../../src/server/access';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    res.status(500).json({ error: 'GEMINI_API_KEY is not configured on the server' });
    return;
  }

  // Uploading reports is the admin's alone, and so is this. Open to anyone
  // with the address, it spent the agency's AI account on whatever was sent.
  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) { res.status(500).json({ error: 'The analysis is not configured on the server' }); return; }
  let who;
  try { who = await callerOf(createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } }), req.headers.authorization); }
  catch (e) { console.error(e); res.status(503).json({ error: 'Could not check who is asking. Try again.' }); return; }
  if (who?.role !== 'admin') { res.status(403).json({ error: 'This account cannot analyse a report.' }); return; }

  const { headers, sampleRows } = req.body ?? {};
  if (!Array.isArray(headers) || headers.length === 0 || !Array.isArray(sampleRows)) {
    res.status(400).json({ error: 'Body must be { headers: string[], sampleRows: string[][] }' });
    return;
  }

  try {
    const result = await analyzeReportWithAI(headers, sampleRows, apiKey);
    res.status(200).json(result);
  } catch (err) {
    console.error(err);
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
}
