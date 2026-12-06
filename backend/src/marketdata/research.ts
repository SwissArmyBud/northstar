import { Decimal } from "decimal.js";
import type { Bar } from "./alpaca.js";

// Pure calculations for the Research view. Alpaca returns JSON numbers; they are converted with
// String(n), which yields the shortest exact representation of the parsed value, then decimal.js.

export const PERIODS = [30, 90, 180, 360] as const;
export const PCT_DP = 6;

export const dec = (n: number) => new Decimal(String(n));

/** Daily bar timestamps are midnight US/Eastern (04:00/05:00Z), so the UTC date is the trading date. */
export const barDate = (b: Bar) => b.t.slice(0, 10);

export function minusDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

/** Last bar on or before the date (bars sorted ascending), or null if none. */
export function barOnOrBefore(bars: Bar[], date: string): Bar | null {
  let found: Bar | null = null;
  for (const b of bars) {
    if (barDate(b) <= date) found = b;
    else break;
  }
  return found;
}

export function change(from: Decimal, to: Decimal) {
  return {
    change: to.minus(from).toString(),
    changePct: from.isZero() ? null : to.minus(from).div(from).toDecimalPlaces(PCT_DP).toString(),
  };
}

/**
 * Price change over each period: current price vs the split-adjusted close on the last trading day
 * on or before (asOf - N calendar days). Excludes dividends (price change, not total return).
 */
export function periodChanges(bars: Bar[], current: Decimal, asOf: string) {
  return PERIODS.map((days) => {
    const target = minusDays(asOf, days);
    const base = barOnOrBefore(bars, target);
    if (!base) return { days, targetDate: target, baseDate: null, baseClose: null, change: null, changePct: null };
    const baseClose = dec(base.c);
    return { days, targetDate: target, baseDate: barDate(base), baseClose: baseClose.toString(), ...change(baseClose, current) };
  });
}

export function plusDays(date: string, days: number): string {
  return minusDays(date, -days);
}

/**
 * Alpaca filters corporate actions by process_date, which falls on or after the ex-date (often near
 * the payable date). Query process dates from `from` to `to + PROCESS_LAG_DAYS`, then keep actions
 * whose ex-date is in the window (from, to].
 */
export const PROCESS_LAG_DAYS = 90;
export function exDateInWindow<T extends { ex_date: string }>(actions: T[], from: string, to: string): T[] {
  return actions.filter((a) => a.ex_date > from && a.ex_date <= to);
}
