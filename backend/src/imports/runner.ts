import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { and, eq, sql, max, inArray } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import { db } from "../db/client.js";
import {
  accounts,
  instruments,
  importFiles,
  statements,
  positionSnapshots,
  transactions,
  taxLots,
} from "../db/schema.js";
import { readHeader, dateFromFileName } from "./csv.js";
import { applyCutoff, assignDedupeKeys } from "./rules.js";
import { stifelHoldings } from "./adapters/stifelHoldings.js";
import { stifelActivity } from "./adapters/stifelActivity.js";
import { stifelTaxLots } from "./adapters/stifelTaxLots.js";
import type { AccountRef, InstrumentRef, Adapter, StatementAdapter, ActivityAdapter, TaxLotAdapter } from "./types.js";

const ADAPTERS: Adapter[] = [stifelHoldings, stifelActivity, stifelTaxLots];
const SUBDIRS = { statement: "statements", activity: "activity", taxlots: "taxlots" } as const;
export type ImportKind = keyof typeof SUBDIRS;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface FileResult {
  fileName: string;
  outcome: "imported" | "already-imported" | "failed" | "no-adapter";
  detail?: string;
}

/** Scan dataDir/statements, /activity and /taxlots and import any files not yet committed. */
export async function importDataDir(dataDir: string, log: FastifyBaseLogger): Promise<FileResult[]> {
  const results: FileResult[] = [];
  // Statements first (they carry instrument types), then activity, then tax lots. Oldest file date first within each.
  for (const kind of ["statement", "activity", "taxlots"] as const) {
    const dir = path.join(dataDir, SUBDIRS[kind]);
    let names: string[];
    try {
      names = (await readdir(dir)).filter((n) => n.toLowerCase().endsWith(".csv"));
    } catch {
      log.warn({ dir }, "import directory missing; skipping");
      continue;
    }
    names.sort((a, b) => (dateFromFileName(a) ?? a).localeCompare(dateFromFileName(b) ?? b));
    for (const name of names) {
      const r = await importFile(path.join(dir, name), kind);
      results.push(r);
      const level = r.outcome === "failed" || r.outcome === "no-adapter" ? "warn" : "info";
      log[level]({ file: name, outcome: r.outcome, detail: r.detail }, "import");
    }
  }
  return results;
}

export async function importFile(filePath: string, kind: ImportKind): Promise<FileResult> {
  const fileName = path.basename(filePath);
  const bytes = await readFile(filePath);
  const sha256 = createHash("sha256").update(bytes).digest("hex");

  const existing = await db
    .select({ id: importFiles.id })
    .from(importFiles)
    .where(and(eq(importFiles.sha256, sha256), eq(importFiles.status, "committed")))
    .limit(1);
  if (existing.length) return { fileName, outcome: "already-imported" };

  const text = bytes.toString("utf8");
  const header = readHeader(text);
  const adapter = ADAPTERS.find((a) => a.kind === kind && a.matches(fileName, header));
  if (!adapter) {
    await recordFailure(kind, "none", fileName, sha256, 0, ["no adapter recognizes this file"]);
    return { fileName, outcome: "no-adapter" };
  }

  try {
    const detail =
      adapter.kind === "statement"
        ? await importStatement(adapter, fileName, sha256, text)
        : adapter.kind === "activity"
          ? await importActivity(adapter, fileName, sha256, text)
          : await importTaxLots(adapter, fileName, sha256, text);
    return { fileName, outcome: "imported", detail };
  } catch (e) {
    const err = e as ImportError;
    await recordFailure(kind, adapter.name, fileName, sha256, err.rowsTotal ?? 0, err.messages ?? [err.message]);
    return { fileName, outcome: "failed", detail: (err.messages ?? [err.message]).join("; ") };
  }
}

/** "rows 4, 9 skipped: no Amount" — one message per reason. */
function skippedMessages(skipped: { sourceRow: number; reason: string }[]): string[] {
  const byReason = new Map<string, number[]>();
  for (const s of skipped) byReason.set(s.reason, [...(byReason.get(s.reason) ?? []), s.sourceRow]);
  return [...byReason].map(([reason, rows]) => `row${rows.length > 1 ? "s" : ""} ${rows.join(", ")} skipped: ${reason}`);
}

class ImportError extends Error {
  constructor(
    public messages: string[],
    public rowsTotal: number,
  ) {
    super(messages.join("; "));
  }
}

async function recordFailure(
  kind: string,
  adapter: string,
  fileName: string,
  sha256: string,
  rowsTotal: number,
  messages: string[],
) {
  await db.insert(importFiles).values({ kind, adapter, fileName, sha256, status: "failed", rowsTotal, messages });
}

// ---------- statements ----------

async function importStatement(adapter: StatementAdapter, fileName: string, sha256: string, text: string) {
  const asOfDate = adapter.asOfDate(fileName);
  const { records, errors, skipped } = adapter.parse(text);
  const total = records.length + errors.length + skipped.length;
  if (!asOfDate) throw new ImportError([`cannot determine as-of date from file name "${fileName}"`], total);
  if (errors.length) throw new ImportError(errors, total);
  if (!records.length) throw new ImportError(["file contains no positions"], 0);

  return db.transaction(async (tx) => {
    const [file] = await tx
      .insert(importFiles)
      .values({
        kind: "statement",
        adapter: adapter.name,
        fileName,
        sha256,
        status: "committed",
        rowsTotal: total,
        rowsSkippedNoAmount: skipped.length,
        messages: skippedMessages(skipped),
      })
      .returning({ id: importFiles.id });

    // One statement per account per as-of date. An existing one is never overwritten.
    const statementIds = new Map<number, number>();
    for (const r of records) {
      const accountId = await upsertAccount(tx, r.account);
      if (statementIds.has(accountId)) continue;
      const clash = await tx
        .select({ fileName: importFiles.fileName, importedAt: importFiles.importedAt })
        .from(statements)
        .innerJoin(importFiles, eq(importFiles.id, statements.importFileId))
        .where(and(eq(statements.accountId, accountId), eq(statements.asOfDate, asOfDate)));
      if (clash.length) {
        throw new ImportError(
          [
            `a statement for account ${r.account.externalAccountNumber} on ${asOfDate} already exists (from ${clash[0].fileName}). ` +
              `Statements are never overwritten: to replace it, remove that import on the Imports page, then rescan.`,
          ],
          records.length,
        );
      }
      const [s] = await tx
        .insert(statements)
        .values({ accountId, asOfDate, importFileId: file.id })
        .returning({ id: statements.id });
      statementIds.set(accountId, s.id);
    }

    for (const r of records) {
      const accountId = await upsertAccount(tx, r.account);
      const instrumentId = await upsertInstrument(tx, r.instrument);
      await tx.insert(positionSnapshots).values({
        statementId: statementIds.get(accountId)!,
        instrumentId,
        quantity: r.quantity,
        price: r.price,
        marketValue: r.marketValue,
        estimatedYield: r.estimatedYield,
        estimatedAnnualIncome: r.estimatedAnnualIncome,
        sourceRow: r.sourceRow,
        raw: r.raw,
      });
    }

    await tx.update(importFiles).set({ rowsImported: records.length }).where(eq(importFiles.id, file.id));
    return `${records.length} positions across ${statementIds.size} account(s) as of ${asOfDate}${skipped.length ? `, ${skipped.length} skipped (no amount)` : ""}`;
  });
}

// ---------- activity ----------

async function importActivity(adapter: ActivityAdapter, fileName: string, sha256: string, text: string) {
  const { records, errors, skipped } = adapter.parse(text);
  if (errors.length) throw new ImportError(errors, records.length + errors.length + skipped.length);

  return db.transaction(async (tx) => {
    // Serialize activity imports so the cutoff read and the inserts can't interleave with another import.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('northstar:activity-import'))`);

    const [{ newest }] = await tx.select({ newest: max(transactions.tradeDate) }).from(transactions);
    const cutoff = newest ?? null;

    const keys = assignDedupeKeys(records); // computed on the full file so occurrence counters are stable
    const { kept, skippedOld } = applyCutoff(records, cutoff);

    const [file] = await tx
      .insert(importFiles)
      .values({
        kind: "activity",
        adapter: adapter.name,
        fileName,
        sha256,
        status: "committed",
        rowsTotal: records.length + skipped.length,
        rowsSkippedOld: skippedOld.length,
        rowsSkippedNoAmount: skipped.length,
        messages: skippedMessages(skipped),
        cutoffDate: cutoff,
      })
      .returning({ id: importFiles.id });

    let imported = 0;
    for (const r of kept) {
      const accountId = await upsertAccount(tx, r.account);
      const instrumentId = r.instrument ? await upsertInstrument(tx, r.instrument) : null;
      const inserted = await tx
        .insert(transactions)
        .values({
          accountId,
          instrumentId,
          importFileId: file.id,
          type: r.type,
          sourceType: r.sourceType,
          externalId: r.externalId,
          dedupeKey: keys.get(r)!,
          tradeDate: r.tradeDate,
          quantity: r.quantity,
          price: r.price,
          amount: r.amount,
          description: r.description,
          sourceRow: r.sourceRow,
          raw: r.raw,
        })
        .onConflictDoNothing({ target: transactions.dedupeKey })
        .returning({ id: transactions.id });
      imported += inserted.length;
    }
    const duplicates = kept.length - imported;

    await tx
      .update(importFiles)
      .set({ rowsImported: imported, rowsDuplicate: duplicates })
      .where(eq(importFiles.id, file.id));

    return `${imported} imported, ${skippedOld.length} older than cutoff ${cutoff ?? "(none)"}, ${duplicates} duplicate, ${skipped.length} no amount`;
  });
}

// ---------- tax lots ----------

async function importTaxLots(adapter: TaxLotAdapter, fileName: string, sha256: string, text: string) {
  const asOfDate = adapter.asOfDate(fileName);
  const { records, errors, skipped } = adapter.parse(text);
  const total = records.length + errors.length + skipped.length;
  if (!asOfDate) throw new ImportError([`cannot determine as-of date from file name "${fileName}"`], total);
  if (errors.length) throw new ImportError(errors, total);
  if (!records.length) throw new ImportError(["file contains no tax lots"], 0);

  return db.transaction(async (tx) => {
    // One snapshot per as-of date; like statements, an existing one is never overwritten.
    const clash = await tx
      .selectDistinct({ fileName: importFiles.fileName })
      .from(taxLots)
      .innerJoin(importFiles, eq(importFiles.id, taxLots.importFileId))
      .where(eq(taxLots.asOfDate, asOfDate));
    if (clash.length) {
      throw new ImportError(
        [
          `tax lots as of ${asOfDate} already exist (from ${clash[0].fileName}). ` +
            `They are never overwritten: to replace them, remove that import on the Imports page, then rescan.`,
        ],
        total,
      );
    }

    const [file] = await tx
      .insert(importFiles)
      .values({
        kind: "taxlots",
        adapter: adapter.name,
        fileName,
        sha256,
        status: "committed",
        rowsTotal: total,
        rowsSkippedNoAmount: skipped.length,
        messages: skippedMessages(skipped),
      })
      .returning({ id: importFiles.id });

    const accountIds = new Set<number>();
    for (const r of records) {
      const accountId = await upsertAccount(tx, r.account);
      accountIds.add(accountId);
      await tx.insert(taxLots).values({
        importFileId: file.id,
        asOfDate,
        accountId,
        instrumentId: await upsertInstrument(tx, r.instrument),
        quantity: r.quantity,
        costBasis: r.costBasis,
        originalInvestment: r.originalInvestment,
        price: r.price,
        marketValue: r.marketValue,
        openDate: r.openDate,
        holdingTerm: r.holdingTerm,
        sourceRow: r.sourceRow,
        raw: r.raw,
      });
    }

    await tx.update(importFiles).set({ rowsImported: records.length }).where(eq(importFiles.id, file.id));
    return `${records.length} tax lots across ${accountIds.size} account(s) as of ${asOfDate}${skipped.length ? `, ${skipped.length} skipped (no cost basis)` : ""}`;
  });
}

// ---------- reference data ----------

async function upsertAccount(tx: Tx, a: AccountRef): Promise<number> {
  const found = await tx
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.institution, a.institution), eq(accounts.externalAccountNumber, a.externalAccountNumber)));
  if (found.length) return found[0].id;
  const last4 = a.externalAccountNumber.slice(-4);
  const [row] = await tx
    .insert(accounts)
    .values({
      institution: a.institution,
      externalAccountNumber: a.externalAccountNumber,
      nickname: a.nickname,
      displayName: `${a.nickname ?? a.institution} …${last4}`,
    })
    .returning({ id: accounts.id });
  return row.id;
}

/**
 * Match by CUSIP, else by symbol among CUSIP-less instruments, else (cash products, which have
 * neither) by description among identifier-less cash instruments. Fills in missing descriptive fields only.
 */
async function upsertInstrument(tx: Tx, i: InstrumentRef): Promise<number> {
  const found = i.cusip
    ? await tx.select().from(instruments).where(eq(instruments.cusip, i.cusip))
    : i.symbol
      ? await tx
          .select()
          .from(instruments)
          .where(and(eq(instruments.symbol, i.symbol), sql`${instruments.cusip} is null`))
      : await tx
          .select()
          .from(instruments)
          .where(
            and(eq(instruments.name, i.name!), eq(instruments.instrumentType, "cash"), sql`${instruments.cusip} is null and ${instruments.symbol} is null`),
          );

  if (found.length) {
    const cur = found[0];
    const patch: Partial<typeof instruments.$inferInsert> = {};
    if (!cur.symbol && i.symbol) patch.symbol = i.symbol;
    if (!cur.name && i.name) patch.name = i.name;
    if (cur.instrumentType === "other" && i.instrumentType && i.instrumentType !== "other") patch.instrumentType = i.instrumentType;
    if (!cur.assetClassification && i.assetClassification) patch.assetClassification = i.assetClassification;
    if (Object.keys(patch).length) await tx.update(instruments).set(patch).where(eq(instruments.id, cur.id));
    return cur.id;
  }

  const [row] = await tx
    .insert(instruments)
    .values({
      cusip: i.cusip,
      symbol: i.symbol,
      name: i.name,
      instrumentType: i.instrumentType ?? "other",
      assetClassification: i.assetClassification,
    })
    .returning({ id: instruments.id });
  return row.id;
}

// ---------- removal ----------

/**
 * Remove a committed import: delete the statements/positions or transactions it created, and mark the
 * import record "removed" (kept for history). The same file — or a corrected re-export with the
 * same dates — can then be imported again. This is the only way stored source data is replaced.
 */
export async function removeImport(id: number): Promise<{ fileName: string; removed: string }> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('northstar:activity-import'))`);
    const [file] = await tx.select().from(importFiles).where(eq(importFiles.id, id)).for("update");
    if (!file) throw new RemoveError(404, "import not found");
    if (file.status !== "committed") throw new RemoveError(409, `only committed imports can be removed (this one is ${file.status})`);

    let removed: string;
    if (file.kind === "statement") {
      const stmts = await tx.select({ id: statements.id }).from(statements).where(eq(statements.importFileId, id));
      const ids = stmts.map((s) => s.id);
      const positions = ids.length ? await tx.delete(positionSnapshots).where(inArray(positionSnapshots.statementId, ids)).returning({ id: positionSnapshots.id }) : [];
      if (ids.length) await tx.delete(statements).where(inArray(statements.id, ids));
      removed = `${ids.length} statement(s), ${positions.length} position(s)`;
    } else if (file.kind === "taxlots") {
      const lots = await tx.delete(taxLots).where(eq(taxLots.importFileId, id)).returning({ id: taxLots.id });
      removed = `${lots.length} tax lot(s)`;
    } else {
      const txns = await tx.delete(transactions).where(eq(transactions.importFileId, id)).returning({ id: transactions.id });
      removed = `${txns.length} transaction(s)`;
    }
    await tx
      .update(importFiles)
      .set({ status: "removed", removedAt: new Date(), messages: [...file.messages, `removed: ${removed}`] })
      .where(eq(importFiles.id, id));
    return { fileName: file.fileName, removed };
  });
}

export class RemoveError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
  }
}
