import { Decimal } from "decimal.js";
import { WEIGHT_DP } from "./compute.js";

// Trailing total return of the CURRENT holdings (latest statement quantities) over fixed lookbacks,
// from stored daily closes and cash dividends. It answers "how has what I hold now done over the
// last N days" — not a cash-flow-adjusted return on what was actually held during the period.
//
// Per security, in today's share terms (split-adjusted):
//   start = quantity × close on/before (end − N days)
//   end   = quantity × close on/before end  +  quantity × dividends with ex-date in (base, end]
// Dividends are cash, not reinvested. A group's return is Σend / Σstart − 1 (value-weighted).
// Cash balances are held flat at their current reported amount (sweep interest is not included).
// Securities without market data, or whose history doesn't reach back far enough, are left out of
// that period and listed, so a figure is never silently based on part of the group.

export const PERIODS = [30, 90, 180, 360] as const;
const MAX_BASE_GAP_DAYS = 7;

export interface SecurityInput {
  instrumentId: number;
  quantity: string | null;
  /** Set for cash balances: counted at this amount at both ends of every period. */
  cashValue?: string;
  /** Raw (unadjusted) daily closes, ascending. */
  bars: { date: string; close: string }[];
  splits: { exDate: string; oldRate: string; newRate: string }[];
  dividends: { exDate: string; rate: string }[];
}

export type Component =
  | { instrumentId: number; ok: true; baseDate: string; endDate: string; start: Decimal; endPrice: Decimal; dividends: Decimal }
  | { instrumentId: number; ok: false; reason: "no market data" | "history too short" | "no close near start" };

function minusDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

function onOrBefore(bars: SecurityInput["bars"], date: string) {
  let found: SecurityInput["bars"][number] | null = null;
  for (const b of bars) {
    if (b.date <= date) found = b;
    else break;
  }
  return found;
}

/** Multiplier turning a per-share amount on `date` into today's share terms (same rule as splitAdjust). */
function splitFactor(splits: SecurityInput["splits"], date: string): Decimal {
  let f = new Decimal(1);
  for (const s of splits) if (date < s.exDate) f = f.times(s.oldRate).div(s.newRate);
  return f;
}

export function securityPeriod(s: SecurityInput, endDate: string, days: number): Component {
  if (s.cashValue != null) {
    const v = new Decimal(s.cashValue);
    return { instrumentId: s.instrumentId, ok: true, baseDate: minusDays(endDate, days), endDate, start: v, endPrice: v, dividends: new Decimal(0) };
  }
  if (s.quantity == null) return { instrumentId: s.instrumentId, ok: false, reason: "no market data" };
  const end = onOrBefore(s.bars, endDate);
  if (!end) return { instrumentId: s.instrumentId, ok: false, reason: "no market data" };
  const target = minusDays(endDate, days);
  const base = onOrBefore(s.bars, target);
  if (!base) return { instrumentId: s.instrumentId, ok: false, reason: "history too short" };
  // Don't measure from a stale close (data gap); a long weekend/holiday is at most a few days.
  if (base.date < minusDays(target, MAX_BASE_GAP_DAYS)) return { instrumentId: s.instrumentId, ok: false, reason: "no close near start" };

  const q = new Decimal(s.quantity);
  const perShareDivs = s.dividends
    .filter((d) => d.exDate > base.date && d.exDate <= end.date)
    .reduce((acc, d) => acc.plus(new Decimal(d.rate).times(splitFactor(s.splits, d.exDate))), new Decimal(0));
  return {
    instrumentId: s.instrumentId,
    ok: true,
    baseDate: base.date,
    endDate: end.date,
    start: q.times(base.close).times(splitFactor(s.splits, base.date)),
    endPrice: q.times(end.close).times(splitFactor(s.splits, end.date)),
    dividends: q.times(perShareDivs),
  };
}

const r = (d: Decimal) => d.toDecimalPlaces(WEIGHT_DP).toString();

/** Value-weighted total return of a set of securities over one period. */
export function aggregate(components: Component[], days: number) {
  const ok = components.filter((c): c is Extract<Component, { ok: true }> => c.ok);
  const excluded = components.filter((c): c is Extract<Component, { ok: false }> => !c.ok).map((c) => ({ instrumentId: c.instrumentId, reason: c.reason }));
  const start = ok.reduce((a, c) => a.plus(c.start), new Decimal(0));
  const endPrice = ok.reduce((a, c) => a.plus(c.endPrice), new Decimal(0));
  const dividends = ok.reduce((a, c) => a.plus(c.dividends), new Decimal(0));
  if (start.isZero()) return { days, totalReturn: null, priceReturn: null, dividendReturn: null, gain: null, dividends: null, baseDate: null, excluded };
  const total = endPrice.plus(dividends).div(start).minus(1);
  const price = endPrice.div(start).minus(1);
  const baseDates = ok.map((c) => c.baseDate).sort();
  return {
    days,
    totalReturn: r(total),
    priceReturn: r(price),
    dividendReturn: r(dividends.div(start)),
    /** Price gain plus dividends, in dollars, for the current quantities. */
    gain: endPrice.plus(dividends).minus(start).toDecimalPlaces(2).toString(),
    dividends: dividends.toDecimalPlaces(2).toString(),
    /** Oldest close used as the starting point (bases can differ by a day or two around holidays). */
    baseDate: baseDates[0],
    excluded,
  };
}

/** Days from the last day of the previous calendar year to endDate (year to date). */
export function ytdDays(endDate: string): number {
  const start = Date.UTC(Number(endDate.slice(0, 4)) - 1, 11, 31);
  return Math.round((Date.parse(`${endDate}T00:00:00Z`) - start) / 86_400_000);
}

/** Year-to-date total return of one set: same method as the trailing periods, from the prior year's last close. */
export function ytdReturn(inputs: SecurityInput[], endDate: string, instrumentIds: number[]) {
  const days = ytdDays(endDate);
  const byId = new Map(inputs.map((s) => [s.instrumentId, s]));
  return aggregate(
    instrumentIds.map((id) => {
      const s = byId.get(id);
      return s ? securityPeriod(s, endDate, days) : { instrumentId: id, ok: false as const, reason: "no market data" as const };
    }),
    days,
  );
}

/** Return rows for named sets of securities, one cell per period. */
export function performanceTable(inputs: SecurityInput[], endDate: string, sets: { name: string; instrumentIds: number[] }[]) {
  const comps = new Map(PERIODS.map((p) => [p, new Map(inputs.map((s) => [s.instrumentId, securityPeriod(s, endDate, p)]))]));
  return sets.map((set) => ({
    name: set.name,
    periods: PERIODS.map((p) =>
      aggregate(
        set.instrumentIds.map((id) => comps.get(p)!.get(id) ?? { instrumentId: id, ok: false as const, reason: "no market data" as const }),
        p,
      ),
    ),
  }));
}
