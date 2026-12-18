import { asc, desc, eq, max } from "drizzle-orm";
import { db } from "../db/client.js";
import { accounts, instruments, positionSnapshots, statements, transactions, taxLots } from "../db/schema.js";
import type { PositionRow, TxnRow, LotRow } from "./compute.js";

// Data volumes are small (tens of holdings, years of history), so views load the relevant rows and
// compute in memory with the pure functions in compute.ts.

export async function loadPositions(): Promise<PositionRow[]> {
  return db
    .select({
      accountId: statements.accountId,
      asOfDate: statements.asOfDate,
      instrumentId: positionSnapshots.instrumentId,
      quantity: positionSnapshots.quantity,
      price: positionSnapshots.price,
      marketValue: positionSnapshots.marketValue,
      estimatedAnnualIncome: positionSnapshots.estimatedAnnualIncome,
    })
    .from(positionSnapshots)
    .innerJoin(statements, eq(statements.id, positionSnapshots.statementId))
    .orderBy(asc(statements.asOfDate));
}

export async function loadAccounts() {
  return db.select().from(accounts).orderBy(asc(accounts.displayName));
}

export async function loadInstruments() {
  return db.select().from(instruments).orderBy(asc(instruments.symbol));
}

export async function loadTransactions(): Promise<(TxnRow & TxnDetail)[]> {
  return db
    .select({
      id: transactions.id,
      accountId: transactions.accountId,
      instrumentId: transactions.instrumentId,
      type: transactions.type,
      sourceType: transactions.sourceType,
      tradeDate: transactions.tradeDate,
      quantity: transactions.quantity,
      price: transactions.price,
      amount: transactions.amount,
      description: transactions.description,
    })
    .from(transactions)
    .orderBy(desc(transactions.tradeDate), desc(transactions.id));
}

export interface TxnDetail {
  sourceType: string;
  quantity: string | null;
  price: string | null;
  description: string | null;
}

/** Today's date in the server's local time zone, YYYY-MM-DD. */
export function today(): string {
  return new Date().toLocaleDateString("en-CA");
}

/** The newest tax-lot snapshot (cost basis), or none. */
export async function loadLatestTaxLots(): Promise<{ asOfDate: string | null; lots: LotRow[] }> {
  const [{ d }] = await db.select({ d: max(taxLots.asOfDate) }).from(taxLots);
  if (!d) return { asOfDate: null, lots: [] };
  const lots = await db
    .select({
      accountId: taxLots.accountId,
      instrumentId: taxLots.instrumentId,
      quantity: taxLots.quantity,
      costBasis: taxLots.costBasis,
      holdingTerm: taxLots.holdingTerm,
      openDate: taxLots.openDate,
    })
    .from(taxLots)
    .where(eq(taxLots.asOfDate, d))
    .orderBy(asc(taxLots.openDate), asc(taxLots.id)); // oldest first; lots without a date last
  return { asOfDate: d, lots };
}
