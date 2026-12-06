import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { db } from "../db/client.js";
import { marketDataStatus } from "../db/schema.js";
import { loadAlpacaCredentials } from "../marketdata/credentials.js";
import { rateLimit } from "../marketdata/alpaca.js";
import { progress, etaSeconds, queuedIds, eligibleInstruments, enqueueSync, instrumentLabel } from "../marketdata/sync.js";

const SyncBody = z.object({ mode: z.enum(["new", "due", "all", "rebuild"]).default("due") }).default({ mode: "due" });

export async function marketDataRoutes(app: FastifyInstance) {
  app.get("/api/market-data/status", async () => {
    const [creds, insts, statuses] = await Promise.all([loadAlpacaCredentials(), eligibleInstruments(), db.select().from(marketDataStatus)]);
    const byId = new Map(statuses.map((s) => [s.instrumentId, s]));
    const queued = new Set(queuedIds());

    const instruments = insts
      .map((i) => {
        const s = byId.get(i.id);
        return {
          instrumentId: i.id,
          symbol: instrumentLabel(i),
          marketSymbol: i.marketSymbol,
          marketSource: i.marketSource,
          name: i.name,
          state: progress.current?.instrumentId === i.id ? "syncing" : queued.has(i.id) ? "queued" : (s?.status ?? "pending"),
          message: s?.message ?? null,
          feed: s?.feed ?? null,
          firstBarDate: s?.firstBarDate ?? null,
          lastBarDate: s?.lastBarDate ?? null,
          barCount: s?.barCount ?? 0,
          lastSuccessAt: s?.lastSuccessAt ?? null,
          lastAttemptAt: s?.lastAttemptAt ?? null,
        };
      })
      .sort((a, b) => (a.symbol ?? "").localeCompare(b.symbol ?? ""));

    const count = (pred: (x: (typeof instruments)[number]) => boolean) => instruments.filter(pred).length;
    return {
      configured: creds.ok,
      reason: creds.ok ? null : creds.reason,
      requestsPerMinute: creds.ok ? creds.creds.requestsPerMinute : null,
      progress: { ...progress, queued: queued.size, etaSeconds: etaSeconds() },
      rateLimit,
      summary: {
        eligible: instruments.length,
        synced: count((x) => x.state === "ok" || x.state === "warning"),
        waiting: count((x) => x.state === "pending" || x.state === "queued" || x.state === "syncing"),
        problems: count((x) => x.state === "error" || x.state === "no_data" || x.state === "warning"),
        noSource: count((x) => x.state === "no_source"),
        latestBarDate: instruments.reduce<string | null>((m, x) => (x.lastBarDate && (!m || x.lastBarDate > m) ? x.lastBarDate : m), null),
      },
      instruments,
    };
  });

  app.post("/api/market-data/sync", async (req) => {
    const { mode } = SyncBody.parse(req.body ?? undefined);
    const added = await enqueueSync(mode, req.log);
    return { mode, added };
  });
}
