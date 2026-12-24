import "dotenv/config";
import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  // A whole team sheet is over a megabyte; Vercel takes up to 4.5.
  app.use(express.json({ limit: "5mb" }));

  // API Routes
  app.get("/api/health", (req, res) => {
    res.json({ status: "ok" });
  });

  // Mirrors api/airtable/sync.ts for local development.
  app.post("/api/airtable/sync", async (req, res) => {
    const { createClient } = await import("@supabase/supabase-js");
    const { syncAirtable } = await import("./src/server/airtableSync");
    const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "";
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
    const token = process.env.AIRTABLE_TOKEN || "";
    if (!url || !key || !token) return res.status(500).json({ error: "Airtable sync is not configured" });
    const { callerOf, READERS } = await import("./src/server/access");
    const secretOk = !!process.env.AIRTABLE_SYNC_SECRET && req.headers["x-sync-secret"] === process.env.AIRTABLE_SYNC_SECRET;
    const who = secretOk ? null : await callerOf(createClient(url, key, { auth: { persistSession: false } }), req.headers.authorization);
    if (!secretOk && !(who && READERS.has(who.role))) return res.status(401).json({ error: "Not allowed" });
    try { res.json(await syncAirtable({ airtableToken: token, supabaseUrl: url, serviceKey: key, forceFull: req.query.full === "1", fillNow: req.query.fill === "1" })); }
    catch (e) { res.status(500).json({ error: e instanceof Error ? e.message : String(e) }); }
  });

  // api/operations/check.ts, for local development.
  app.post("/api/operations/check", async (req, res) => {
    const { default: handler } = await import("./functions/operations/check");
    await handler(req as any, res as any);
  });

  // functions/ai/analyze-report.ts, for local development.
  app.post("/api/ai/analyze-report", async (req, res) => {
    const { default: handler } = await import("./functions/ai/analyze-report");
    await handler(req as any, res as any);
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
