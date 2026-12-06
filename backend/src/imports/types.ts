// Normalized records produced by source adapters. Adapters only parse and map;
// they never touch the database. Decimal values are kept as validated strings.

export interface AccountRef {
  institution: string;
  externalAccountNumber: string;
  nickname: string | null;
}

export interface InstrumentRef {
  cusip: string | null;
  symbol: string | null;
  name: string | null;
  instrumentType: string | null;
  assetClassification: string | null;
}

export interface PositionRecord {
  sourceRow: number;
  account: AccountRef;
  instrument: InstrumentRef;
  quantity: string | null; // null only for cash rows, which report just a market value
  price: string | null;
  marketValue: string | null;
  estimatedYield: string | null;
  estimatedAnnualIncome: string | null;
  raw: Record<string, string>;
}

export interface ActivityRecord {
  sourceRow: number;
  account: AccountRef;
  instrument: InstrumentRef | null;
  type: string;
  sourceType: string;
  externalId: string | null;
  tradeDate: string; // YYYY-MM-DD
  quantity: string | null;
  price: string | null;
  amount: string;
  description: string | null;
  raw: Record<string, string>;
}

export interface ParseResult<T> {
  records: T[];
  errors: string[];
  /** Rows deliberately left out (e.g. no amount); reported, but they don't fail the file. */
  skipped: { sourceRow: number; reason: string }[];
}

export interface StatementAdapter {
  kind: "statement";
  name: string;
  matches(fileName: string, header: string[]): boolean;
  asOfDate(fileName: string): string | null;
  parse(text: string): ParseResult<PositionRecord>;
}

export interface ActivityAdapter {
  kind: "activity";
  name: string;
  matches(fileName: string, header: string[]): boolean;
  parse(text: string): ParseResult<ActivityRecord>;
}

export type Adapter = StatementAdapter | ActivityAdapter;
