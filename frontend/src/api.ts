import { useEffect, useRef, useState } from "preact/hooks";

// Decimal values are strings throughout; see format.ts.

export interface InstrumentLabel { symbol: string | null; name: string | null; cusip: string | null }

export interface Txn extends InstrumentLabel {
  id: number;
  accountId: number;
  instrumentId: number | null;
  type: string;
  sourceType: string;
  tradeDate: string;
  quantity: string | null;
  price: string | null;
  amount: string;
  description: string | null;
  account?: string;
}

export interface Holding extends InstrumentLabel {
  instrumentId: number;
  /** null for cash balances (reported as an amount only) */
  quantity: string | null;
  price: string | null;
  value: string;
  weight: string | null;
  estimatedAnnualIncome: string;
  accountIds: number[];
  /** Investment group; null when no groups are configured. */
  group?: string | null;
}

export interface Ttm { from: string; to: string; amount: string; count: number }
export interface Point { date: string; total: string }

/** Per holding: reported market value minus tax-lot cost basis (newest lot file). */
export type HoldingGain =
  | { status: "ok"; costBasis: string; gain: string; gainPct: string | null; lots: number; long: number; short: number }
  | { status: "mismatch"; lotQuantity: string; differenceUnits: string; differenceValue: string | null; costBasis: string; lots: number; long: number; short: number }
  | { status: "no_lots" }
  | { status: "cash" };

export interface UnrealizedSummary {
  lotsAsOf: string;
  costBasis: string;
  gain: string;
  gainPct: string | null;
  covered: number;
  /** holdings (labels) left out: no lots, or lot quantity differs from the statement */
  excluded: string[];
}

export interface Overview {
  valuation: string;
  asOfDate: string | null;
  total: string;
  estimatedAnnualIncome: string;
  accounts: { accountId: number; displayName: string; value: string; share: string | null; positions: number; estimatedAnnualIncome: string }[];
  holdings: (Holding & { market?: { close: string | null; closeDate: string | null; value: string | null; basis?: string }; unrealized?: HoldingGain | null })[];
  /** null until a tax-lot file is imported */
  unrealized: UnrealizedSummary | null;
  history: Point[];
  /** Index ETFs rebased to the portfolio's value on baseDate; points align with history */
  benchmarkHistory: {
    name: string;
    symbol: string;
    error: string | null;
    baseDate: string | null;
    points: { date: string; value: string | null; close: string | null; closeDate: string | null }[];
  }[];
  income: { ttm: Ttm; recent: Txn[] };
  calculated: CalculatedValuation;
}

export interface Account {
  id: number;
  institution: string;
  externalAccountNumber: string;
  nickname: string | null;
  displayName: string;
}

export interface AccountListItem extends Account { asOfDate: string | null; value: string; share: string | null; positions: number }

export interface AccountDetail {
  account: Account;
  asOfDate: string | null;
  total: string;
  estimatedAnnualIncome: string;
  holdings: Holding[];
  history: Point[];
  transactions: Txn[];
}

export interface Instrument {
  id: number;
  cusip: string | null;
  symbol: string | null;
  name: string | null;
  instrumentType: string;
  assetClassification: string | null;
  /** Symbol at the price source (Alpaca symbol resolved by CUSIP, Tiingo ticker, First Trust ticker); null if not resolved */
  marketSymbol: string | null;
  /** alpaca | tiingo (mutual funds) | firsttrust (UITs mapped in config.json) */
  marketSource: string | null;
}

export interface InstrumentListItem extends Instrument { group: string | null; asOfDate: string | null; quantity: string | null; price: string | null; value: string; weight: string | null }

export interface InstrumentDetail {
  instrument: Instrument;
  group: string | null;
  market: {
    status: { status: string; message: string | null; feed: string | null; firstBarDate: string | null; lastBarDate: string | null; barCount: number; lastSuccessAt: string | null } | null;
    latestClose: { date: string; close: string } | null;
    history: { date: string; close: string; adjClose: string }[];
    splitsInWindow: number;
    dividends: { exDate: string; payableDate: string | null; rate: string | null; special: boolean | null }[];
  };
  asOfDate: string | null;
  positions: { accountId: number; displayName: string; quantity: string | null; value: string; share: string | null }[];
  priceHistory: { date: string; price: string }[];
  income: { byMonth: { month: string; amount: string }[]; events: number };
  transactions: Txn[];
}

export interface Income {
  ttm: Ttm;
  byMonth: { month: string; amount: string }[];
  byInstrument: (InstrumentLabel & { id: number; amount: string; count: number })[];
  byAccount: { id: number; displayName: string; amount: string; count: number }[];
  events: Txn[];
}

export interface ImportFile {
  id: number;
  kind: string;
  adapter: string;
  fileName: string;
  status: string;
  rowsTotal: number;
  rowsImported: number;
  rowsSkippedOld: number;
  rowsDuplicate: number;
  rowsSkippedNoAmount: number;
  cutoffDate: string | null;
  messages: string[];
  importedAt: string;
}

export async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  if (!r.ok) {
    const body = await r.json().catch(() => null);
    throw new Error(body?.error ?? `${r.status} ${r.statusText}`);
  }
  return r.json() as Promise<T>;
}

/** Fetch JSON; keeps the previous data while a new URL loads (no flash). */
export function useApi<T>(url: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  const latest = useRef(url);

  useEffect(() => {
    latest.current = url;
    setLoading(true);
    getJson<T>(url)
      .then((d) => {
        if (latest.current !== url) return;
        setData(d);
        setError(null);
      })
      .catch((e: Error) => latest.current === url && setError(e.message))
      .finally(() => latest.current === url && setLoading(false));
  }, [url, nonce]);

  return { data, error, loading, reload: () => setNonce((n) => n + 1) };
}

/** Starting point for the trade calculator: latest-statement cash and positions per account. */
export interface TradeInputs {
  asOfDate: string | null;
  /** date of the newest tax-lot file; null when none is imported */
  lotsAsOf: string | null;
  accounts: {
    id: number;
    displayName: string;
    last4: string;
    cash: string;
    positions: { security: string; ticker: string | null; cusip: string | null; name: string | null; quantity: string; price: string | null; priceSource: "close" | "statement"; priceDate: string; lots: { quantity: string; costBasis: string; term: string | null }[]; lotsMatch: boolean }[];
  }[];
}

export interface ResearchStatus { configured: boolean; source?: string; reason?: string; configPath?: string }

export interface Research {
  symbol: string;
  name: string | null;
  asOf: string;
  source: { provider: string; snapshotFeed: string; barsFeed: string; adjustment: string };
  current: { price: string; time: string | null; basis: string; prevClose: string | null; prevCloseDate: string | null; change: string | null; changePct: string | null };
  periods: { days: number; targetDate: string; baseDate: string | null; baseClose: string | null; change: string | null; changePct: string | null }[];
  history: { date: string; close: string }[];
  corporateActions: {
    from: string;
    to: string;
    error: string | null;
    dividends: { exDate: string; recordDate: string | null; payableDate: string | null; rate: string; special: boolean; subType: string | null }[] | null;
    dividendsPerShareTtm: string | null;
    trailingYield: string | null;
    splits: { kind: "forward" | "reverse"; exDate: string; oldRate: string; newRate: string }[] | null;
  };
}

export interface MarketDataInstrument {
  instrumentId: number;
  symbol: string | null;
  name: string | null;
  state: "syncing" | "queued" | "pending" | "ok" | "warning" | "error" | "no_data" | "no_source";
  marketSymbol: string | null;
  marketSource: string | null;
  message: string | null;
  feed: string | null;
  firstBarDate: string | null;
  lastBarDate: string | null;
  barCount: number;
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
}

export interface MarketDataStatus {
  configured: boolean;
  reason: string | null;
  requestsPerMinute: number | null;
  progress: {
    running: boolean;
    startedAt: string | null;
    finishedAt: string | null;
    total: number;
    completed: number;
    failed: number;
    queued: number;
    current: { instrumentId: number; symbol: string; startedAt: string } | null;
    recent: { symbol: string; outcome: string; message: string; at: string }[];
    stoppedReason: string | null;
    etaSeconds: number | null;
  };
  rateLimit: { limit: number | null; remaining: number | null; resetAt: string | null; requests: number; throttled429: number };
  summary: { eligible: number; synced: number; waiting: number; problems: number; noSource: number; latestBarDate: string | null };
  instruments: MarketDataInstrument[];
}

export interface CalculatedValuation {
  total: string;
  complete: boolean;
  oldestCloseDate: string | null;
  newestCloseDate: string | null;
  missing: string[];
  /** no market source (e.g. UITs): included at statement value */
  reported: string[];
}

export interface GroupDef { name: string; description: string | null; target: string | null; securities: string[] }

export interface GroupSummary extends GroupDef {
  value: string;
  share: string | null;
  /** share − target, as a fraction */
  drift: string | null;
  holdings: number;
  estimatedAnnualIncome: string;
  incomeTtm: string;
}

export interface Groups {
  configured: boolean;
  errors: string[];
  warnings: string[];
  asOfDate: string | null;
  total: string;
  groups: GroupSummary[];
  history: { date: string; total: string; by: Record<string, string> }[];
  performance: Performance;
}

export interface GroupDetail {
  group: GroupDef;
  errors: string[];
  asOfDate: string | null;
  value: string;
  share: string | null;
  drift: string | null;
  estimatedAnnualIncome: string;
  unrealized: UnrealizedSummary | null;
  holdings: Overview["holdings"];
  history: Point[];
  income: { ttm: Ttm; byMonth: { month: string; amount: string }[] };
  performance: Performance;
  holdingsPerformance: Performance;
}

export interface PerformanceCell {
  days: number;
  totalReturn: string | null;
  priceReturn: string | null;
  dividendReturn: string | null;
  gain: string | null;
  dividends: string | null;
  baseDate: string | null;
  excluded: { symbol: string; reason: string }[];
}

export interface Performance {
  endDate: string | null;
  periods: number[];
  /** instrumentId/symbol are set on per-security rows (group pages) */
  rows: { name: string; instrumentId?: number | null; symbol?: string | null; periods: PerformanceCell[] }[];
  /** Index proxies (SPY/DIA/IWM), same periods and end date; empty on per-holding tables */
  benchmarks: { name: string; symbol: string; error: string | null; periods: PerformanceCell[] }[];
  /** Year to date for the first row's set (consolidated portfolio / the group); null without market data */
  ytd: PerformanceCell | null;
}
