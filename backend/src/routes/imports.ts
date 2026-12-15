import type { FastifyInstance } from "fastify";
import path from "node:path";
import { desc, count } from "drizzle-orm";
import { db } from "../db/client.js";
import { accounts, instruments, importFiles, statements, positionSnapshots, transactions, taxLots } from "../db/schema.js";
import { importDataDir, removeImport, RemoveError } from "../imports/runner.js";
import { z } from "zod";
import { config } from "../config.js";
import { enqueueSync } from "../marketdata/sync.js";

export async function importRoutes(app: FastifyInstance) {
  app.get("/api/imports", async () => {
    return db.select().from(importFiles).orderBy(desc(importFiles.importedAt), desc(importFiles.id));
  });

  app.get("/api/imports/summary", async () => {
    const tables = { accounts, instruments, statements, positionSnapshots, transactions, taxLots };
    const entries = await Promise.all(
      Object.entries(tables).map(async ([name, table]) => {
        const [{ n }] = await db.select({ n: count() }).from(table);
        return [name, n] as const;
      }),
    );
    return Object.fromEntries(entries);
  });

  // Re-scan the data folder (same logic as startup).
  app.post("/api/imports/scan", async (req) => {
    const results = await importDataDir(path.resolve(config.DATA_DIR), req.log);
    // Newly identified holdings start loading market data right away (in the background).
    if (results.some((r) => r.outcome === "imported")) await enqueueSync("new", req.log);
    return results;
  });

  // Remove a committed import (operator action; see removeImport). Does not rescan.
  app.delete("/api/imports/:id", async (req, reply) => {
    const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(req.params);
    try {
      const r = await removeImport(id);
      req.log.warn({ importId: id, ...r }, "import removed");
      return r;
    } catch (e) {
      if (e instanceof RemoveError) return reply.code(e.statusCode).send({ error: e.message });
      throw e;
    }
  });
}
