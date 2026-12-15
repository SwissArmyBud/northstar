import {
  pgTable,
  serial,
  integer,
  text,
  date,
  numeric,
  jsonb,
  timestamp,
  uniqueIndex,
  index,
  boolean,
} from "drizzle-orm/pg-core";

// All financial values are NUMERIC without fixed precision, so source values are stored exactly.
// Drizzle returns them as strings; convert with decimal.js, never Number.

export const accounts = pgTable(
  "accounts",
  {
    id: serial("id").primaryKey(),
    institution: text("institution").notNull(),
    externalAccountNumber: text("external_account_number").notNull(),
    nickname: text("nickname"),
    displayName: text("display_name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("accounts_institution_number_uq").on(t.institution, t.externalAccountNumber)],
);

export const instruments = pgTable(
  "instruments",
  {
    id: serial("id").primaryKey(),
    cusip: text("cusip"),
    symbol: text("symbol"),
    name: text("name"),
    // common_stock | etf | fund | uit | preferred | bond | money_market | cash | other
    instrumentType: text("instrument_type").notNull().default("other"),
    // Alpaca's symbol for this security (resolved by CUSIP; e.g. Stifel "WFC'L" = Alpaca "WFC.PRL").
    // null until resolved, or when Alpaca doesn't list it (see market_data_status).
    marketSymbol: text("market_symbol"),
    // Where marketSymbol's prices come from: alpaca | tiingo (mutual funds, which Alpaca doesn't list) |
    // firsttrust (First Trust UITs, mapped by CUSIP in config.json).
    marketSource: text("market_source"),
    assetClassification: text("asset_classification"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("instruments_cusip_uq").on(t.cusip), index("instruments_symbol_idx").on(t.symbol)],
);

export const importFiles = pgTable(
  "import_files",
  {
    id: serial("id").primaryKey(),
    kind: text("kind").notNull(), // statement | activity | taxlots
    adapter: text("adapter").notNull(),
    fileName: text("file_name").notNull(),
    sha256: text("sha256").notNull(),
    status: text("status").notNull(), // committed | failed | removed
    // set when an operator removes a committed import (its rows are deleted; this record is kept)
    removedAt: timestamp("removed_at", { withTimezone: true }),
    rowsTotal: integer("rows_total").notNull().default(0),
    rowsImported: integer("rows_imported").notNull().default(0),
    rowsSkippedOld: integer("rows_skipped_old").notNull().default(0),
    rowsDuplicate: integer("rows_duplicate").notNull().default(0),
    rowsSkippedNoAmount: integer("rows_skipped_no_amount").notNull().default(0),
    cutoffDate: date("cutoff_date"),
    messages: jsonb("messages").$type<string[]>().notNull().default([]),
    importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("import_files_sha256_idx").on(t.sha256)],
);

export const statements = pgTable(
  "statements",
  {
    id: serial("id").primaryKey(),
    accountId: integer("account_id").notNull().references(() => accounts.id),
    asOfDate: date("as_of_date").notNull(),
    importFileId: integer("import_file_id").notNull().references(() => importFiles.id),
  },
  (t) => [uniqueIndex("statements_account_date_uq").on(t.accountId, t.asOfDate)],
);

export const positionSnapshots = pgTable(
  "position_snapshots",
  {
    id: serial("id").primaryKey(),
    statementId: integer("statement_id").notNull().references(() => statements.id),
    instrumentId: integer("instrument_id").notNull().references(() => instruments.id),
    // null where the source gives none (cash sweep rows report only a market value)
    quantity: numeric("quantity"),
    price: numeric("price"),
    marketValue: numeric("market_value"),
    estimatedYield: numeric("estimated_yield"),
    estimatedAnnualIncome: numeric("estimated_annual_income"),
    sourceRow: integer("source_row").notNull(),
    raw: jsonb("raw").$type<Record<string, string>>().notNull(),
  },
  (t) => [index("position_snapshots_statement_idx").on(t.statementId)],
);

export const transactions = pgTable(
  "transactions",
  {
    id: serial("id").primaryKey(),
    accountId: integer("account_id").notNull().references(() => accounts.id),
    instrumentId: integer("instrument_id").references(() => instruments.id),
    importFileId: integer("import_file_id").notNull().references(() => importFiles.id),
    // buy | sell | deposit | withdrawal | transfer | dividend | interest | fee | reinvestment | corporate_action | other
    type: text("type").notNull(),
    sourceType: text("source_type").notNull(),
    externalId: text("external_id"),
    dedupeKey: text("dedupe_key").notNull(),
    tradeDate: date("trade_date").notNull(),
    quantity: numeric("quantity"),
    price: numeric("price"),
    amount: numeric("amount").notNull(),
    description: text("description"),
    sourceRow: integer("source_row").notNull(),
    raw: jsonb("raw").$type<Record<string, string>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("transactions_dedupe_uq").on(t.dedupeKey),
    index("transactions_account_date_idx").on(t.accountId, t.tradeDate),
  ],
);

// Open tax lots (cost basis), one full snapshot per import file and as-of date. Only the newest
// snapshot is used; older ones are kept as imported, like statements.
export const taxLots = pgTable(
  "tax_lots",
  {
    id: serial("id").primaryKey(),
    importFileId: integer("import_file_id").notNull().references(() => importFiles.id),
    asOfDate: date("as_of_date").notNull(),
    accountId: integer("account_id").notNull().references(() => accounts.id),
    instrumentId: integer("instrument_id").notNull().references(() => instruments.id),
    quantity: numeric("quantity").notNull(),
    costBasis: numeric("cost_basis").notNull(),
    originalInvestment: numeric("original_investment"), // null for reinvested lots
    price: numeric("price"), // as reported in the lot file (informational)
    marketValue: numeric("market_value"),
    openDate: date("open_date"),
    holdingTerm: text("holding_term"), // long | short
    sourceRow: integer("source_row").notNull(),
    raw: jsonb("raw").$type<Record<string, string>>().notNull(),
  },
  (t) => [index("tax_lots_as_of_idx").on(t.asOfDate), index("tax_lots_import_idx").on(t.importFileId)],
);

// ---------- market data (Alpaca) ----------

// Raw (unadjusted) daily bars for completed trading days. Split-adjusted series are derived from
// corporate_actions at read time, so a new split never requires rewriting stored history.
export const marketPrices = pgTable(
  "market_prices",
  {
    id: serial("id").primaryKey(),
    instrumentId: integer("instrument_id").notNull().references(() => instruments.id),
    priceDate: date("price_date").notNull(),
    open: numeric("open").notNull(),
    high: numeric("high").notNull(),
    low: numeric("low").notNull(),
    close: numeric("close").notNull(),
    volume: numeric("volume").notNull(),
    vwap: numeric("vwap"),
    tradeCount: integer("trade_count"),
    source: text("source").notNull().default("alpaca"),
    feed: text("feed").notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("market_prices_instrument_date_uq").on(t.instrumentId, t.priceDate)],
);

export const corporateActions = pgTable(
  "corporate_actions",
  {
    id: serial("id").primaryKey(),
    instrumentId: integer("instrument_id").notNull().references(() => instruments.id),
    source: text("source").notNull().default("alpaca"),
    sourceId: text("source_id").notNull(),
    type: text("type").notNull(), // cash_dividend | forward_split | reverse_split | uit_termination (First Trust final payout)
    cusip: text("cusip"),
    exDate: date("ex_date").notNull(),
    recordDate: date("record_date"),
    payableDate: date("payable_date"),
    processDate: date("process_date"),
    rate: numeric("rate"), // cash dividend per share
    special: boolean("special"),
    oldRate: numeric("old_rate"), // splits: old_rate -> new_rate shares
    newRate: numeric("new_rate"),
    raw: jsonb("raw").$type<Record<string, unknown>>().notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("corporate_actions_source_uq").on(t.source, t.sourceId),
    index("corporate_actions_instrument_ex_idx").on(t.instrumentId, t.exDate),
  ],
);

export const marketDataStatus = pgTable("market_data_status", {
  instrumentId: integer("instrument_id")
    .primaryKey()
    .references(() => instruments.id),
  status: text("status").notNull(), // ok | warning | error | no_data | no_source (not listed on Alpaca)
  message: text("message"),
  feed: text("feed"),
  historyFrom: date("history_from"), // earliest date requested so far (backfill marker)
  firstBarDate: date("first_bar_date"),
  lastBarDate: date("last_bar_date"),
  barCount: integer("bar_count").notNull().default(0),
  lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }).notNull(),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
});
