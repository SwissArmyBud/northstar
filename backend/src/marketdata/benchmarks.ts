import { loadAlpacaCredentials } from "./credentials.js";
import { getDailyBars, getCorporateActions } from "./alpaca.js";
import { barDate, dec } from "./research.js";
import { minusDays, plusDays, todayNY } from "./history.js";
import { Decimal } from "decimal.js";
import { performanceTable, PERIODS, type SecurityInput } from "../portfolio/performance.js";

// Benchmarks for the performance panels. Alpaca has no index data, so each index is represented by
// the ETF that tracks it; its total return (price + distributions, not reinvested) uses exactly the
// same calculation and end date as the portfolio rows. Fetched on demand and cached — they are not
// holdings and are not stored.

export const BENCHMARKS = [
  { name: "S&P 500", symbol: "SPY" },
  { name: "Dow Jones Industrial Average", symbol: "DIA" },
  { name: "Russell 2000", symbol: "IWM" },
] as const;

const TTL_MS = 6 * 60 * 60_000;
const cache = new Map<string, { at: number; rows: Promise<BenchmarkRow[]> }>();

export type BenchmarkRow = ReturnType<typeof performanceTable>[number] & { symbol: string; error: string | null };

async function compute(endDate: string): Promise<BenchmarkRow[]> {
  const c = await loadAlpacaCredentials();
  if (!c.ok) return BENCHMARKS.map((b) => ({ name: b.name, symbol: b.symbol, error: "Alpaca not configured", periods: [] }));
  const start = minusDays(endDate, Math.max(...PERIODS) + 40);

  return Promise.all(
    BENCHMARKS.map(async (b, i): Promise<BenchmarkRow> => {
      try {
        const [bars, actions] = await Promise.all([
          getDailyBars(c.creds, b.symbol, { start, end: plusDays(endDate, 1), adjustment: "raw" }),
          getCorporateActions(c.creds, b.symbol, start, endDate),
        ]);
        const input: SecurityInput = {
          instrumentId: -(i + 1),
          quantity: "1",
          bars: bars.data.map((x) => ({ date: barDate(x), close: dec(x.c).toString() })).filter((x) => x.date <= endDate),
          splits: actions.splits.map((s) => ({ exDate: s.ex_date, oldRate: dec(s.old_rate).toString(), newRate: dec(s.new_rate).toString() })),
          dividends: actions.dividends.map((d) => ({ exDate: d.ex_date, rate: dec(d.rate).toString() })),
        };
        const [row] = performanceTable([input], endDate, [{ name: b.name, instrumentIds: [input.instrumentId] }]);
        return { ...row, symbol: b.symbol, error: null };
      } catch (e) {
        return { name: b.name, symbol: b.symbol, error: (e as Error).message, periods: [] };
      }
    }),
  );
}

/** Benchmark rows measured to `endDate` (the portfolio's latest close), cached per end date. */
export function benchmarkRows(endDate: string): Promise<BenchmarkRow[]> {
  const hit = cache.get(endDate);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.rows;
  const rows = compute(endDate);
  cache.set(endDate, { at: Date.now(), rows });
  // Don't keep a failed fetch for the full TTL.
  void rows.then((r) => r.some((x) => x.error) && cache.delete(endDate));
  return rows;
}

// ---------- day-of values for the Value over time chart ----------

/** A statement date matches the close on that date, or the last close up to 4 days before (weekends/holidays). */
const MAX_CLOSE_LAG_DAYS = 4;

export interface BenchmarkPoint {
  date: string;
  /** Benchmark value rebased to the portfolio's value on the base date; null when there's no close for this date. */
  value: string | null;
  /** The ETF's actual close used for this date, and its date. */
  close: string | null;
  closeDate: string | null;
}

/**
 * Rebase a benchmark onto the portfolio's dollar scale: value(d) = portfolio(base) × close(d) / close(base),
 * where base is the first chart date that has both. One y-axis, directly comparable: "the portfolio, had it
 * moved with this index". Price only (distributions are not added), like a reported value series. Pure.
 */
export function rebaseToPortfolio(
  portfolio: { date: string; total: string }[],
  closes: { date: string; close: string }[], // ascending
): { baseDate: string | null; points: BenchmarkPoint[] } {
  const closeFor = (date: string) => {
    let found: { date: string; close: string } | null = null;
    for (const c of closes) {
      if (c.date <= date) found = c;
      else break;
    }
    return found && found.date >= minusDays(date, MAX_CLOSE_LAG_DAYS) ? found : null;
  };
  const matched = portfolio.map((p) => ({ p, c: closeFor(p.date) }));
  const base = matched.find((m) => m.c);
  if (!base) return { baseDate: null, points: portfolio.map((p) => ({ date: p.date, value: null, close: null, closeDate: null })) };
  const scale = new Decimal(base.p.total).div(base.c!.close);
  return {
    baseDate: base.p.date,
    points: matched.map(({ p, c }) => ({
      date: p.date,
      value: c ? scale.times(c.close).toDecimalPlaces(2).toString() : null,
      close: c?.close ?? null,
      closeDate: c?.date ?? null,
    })),
  };
}

const closesCache = new Map<string, { at: number; rows: Promise<{ symbol: string; closes: { date: string; close: string }[]; error: string | null }[]> }>();

/** Daily closes for each benchmark ETF covering [from − lag, to], completed sessions only. Cached 6h. */
function benchmarkCloses(from: string, to: string) {
  const today = todayNY();
  const key = `${from}|${to}|${today}`;
  const hit = closesCache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.rows;
  const rows = (async () => {
    const c = await loadAlpacaCredentials();
    const start = minusDays(from, MAX_CLOSE_LAG_DAYS + 3);
    const endExcl = plusDays(to, 1) < today ? plusDays(to, 1) : today; // never ask for today's unfinished session
    return Promise.all(
      BENCHMARKS.map(async (b) => {
        if (!c.ok) return { symbol: b.symbol, closes: [], error: "Alpaca not configured" };
        if (start >= endExcl) return { symbol: b.symbol, closes: [], error: null };
        try {
          // split-adjusted so a split inside the window cannot show up as a fake drop in the ratio
          const bars = await getDailyBars(c.creds, b.symbol, { start, end: endExcl, adjustment: "split" });
          return { symbol: b.symbol, closes: bars.data.map((x) => ({ date: barDate(x), close: dec(x.c).toString() })), error: null };
        } catch (e) {
          return { symbol: b.symbol, closes: [], error: (e as Error).message };
        }
      }),
    );
  })();
  closesCache.set(key, { at: Date.now(), rows });
  void rows.then((r) => r.some((x) => x.error) && closesCache.delete(key));
  return rows;
}

/** Benchmark lines for a portfolio value history (statement dates). */
export async function benchmarkHistory(portfolio: { date: string; total: string }[]) {
  if (!portfolio.length) return [];
  const data = await benchmarkCloses(portfolio[0].date, portfolio[portfolio.length - 1].date);
  return BENCHMARKS.map((b) => {
    const d = data.find((x) => x.symbol === b.symbol)!;
    return { name: b.name, symbol: b.symbol, error: d.error, ...rebaseToPortfolio(portfolio, d.closes) };
  });
}
