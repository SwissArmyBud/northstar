import path from "node:path";
import Fastify from "fastify";
import { ZodError } from "zod";
import { config } from "./config.js";
import { pool, pingDb } from "./db/client.js";
import { runMigrations } from "./db/migrate.js";
import { importDataDir } from "./imports/runner.js";
import { importRoutes } from "./routes/imports.js";
import { portfolioRoutes } from "./routes/portfolio.js";
import { researchRoutes } from "./routes/research.js";
import { marketDataRoutes } from "./routes/marketData.js";
import { groupRoutes } from "./routes/groups.js";
import { tradeRoutes } from "./routes/trade.js";
import { enqueueSync } from "./marketdata/sync.js";

export function buildServer() {
  const app = Fastify({ logger: { level: config.LOG_LEVEL } });

  app.get("/api/health", async (_req, reply) => {
    const dbOk = await pingDb();
    reply.code(dbOk ? 200 : 503);
    return { status: dbOk ? "ok" : "degraded", db: dbOk ? "up" : "down" };
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ZodError) return reply.code(400).send({ error: "invalid request", issues: err.issues });
    reply.send(err);
  });

  app.register(importRoutes);
  app.register(portfolioRoutes);
  app.register(researchRoutes);
  app.register(marketDataRoutes);
  app.register(groupRoutes);
  app.register(tradeRoutes);

  app.addHook("onClose", async () => {
    await pool.end();
  });

  return app;
}

const app = buildServer();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    app.close().then(() => process.exit(0));
  });
}

try {
  await runMigrations();
  app.log.info("migrations applied");
  if (config.IMPORT_ON_STARTUP) {
    const dataDir = path.resolve(config.DATA_DIR);
    app.log.info({ dataDir }, "importing data folder");
    await importDataDir(dataDir, app.log);
  }
  await app.listen({ host: config.HOST, port: config.PORT });

  // Market data runs in the background so the API is usable while history loads.
  const syncDue = () => enqueueSync("due", app.log).catch((e) => app.log.error(e, "market data enqueue failed"));
  void syncDue();
  setInterval(syncDue, 60 * 60_000).unref();
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
