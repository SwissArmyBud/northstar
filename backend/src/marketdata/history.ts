import { Decimal } from "decimal.js";
import { minusDays, plusDays } from "./research.js";

// Pure helpers for stored market history. Dates are YYYY-MM-DD strings.

/** Today's date in US/Eastern — the exchange calendar date. */
export function todayNY(now = new Date()): string {
  return now.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

export function minusYears(date: string, years: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const day = m === 2 && d === 29 ? 28 : d;
  return `${y - years}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function historyStartFor(opts: { historyStart?: string; historyYears: number }, today: string): string {
  return opts.historyStart ?? minusYears(today, opts.historyYears);
}

export interface SyncState {
  historyFrom: string | null; // earliest date requested so far
  lastBarDate: string | null; // latest stored bar
}

/**
 * Bar ranges to fetch, as [start, endExclusive). Only completed sessions are stored, so the end is
 * always `today` (exclusive).
 * - Nothing requested yet: [start, today).
 * - Configured start moved earlier than what was requested before: backfill [start, historyFrom).
 * - Otherwise: incremental [lastBarDate + 1, today), when non-empty.
 * - A previous request that returned nothing (no lastBarDate) retries from historyFrom.
 */
export function planBarRanges(start: string, state: SyncState | null, today: string): { start: string; end: string }[] {
  if (!state?.historyFrom) return start < today ? [{ start, end: today }] : [];
  const ranges: { start: string; end: string }[] = [];
  if (start < state.historyFrom) ranges.push({ start, end: state.historyFrom });
  const from = state.lastBarDate ? plusDays(state.lastBarDate, 1) : state.historyFrom;
  if (from < today) ranges.push({ start: from, end: today });
  return ranges;
}

export interface SplitEvent {
  exDate: string;
  oldRate: string;
  newRate: string;
}

/**
 * Split-adjust closes: a price dated before a split's ex-date is multiplied by old/new for that
 * split (10-for-1 forward: old 1, new 10 -> x0.1; 1-for-5 reverse: old 5, new 1 -> x5).
 * Prices on or after the ex-date are already post-split.
 */
export function splitAdjust<T extends { date: string; close: string }>(rows: T[], splits: SplitEvent[]): (T & { adjClose: string })[] {
  const sorted = [...splits].sort((a, b) => a.exDate.localeCompare(b.exDate));
  return rows.map((r) => {
    let factor = new Decimal(1);
    for (const s of sorted) if (r.date < s.exDate) factor = factor.times(s.oldRate).div(s.newRate);
    return { ...r, adjClose: new Decimal(r.close).times(factor).toString() };
  });
}

export { minusDays, plusDays };
