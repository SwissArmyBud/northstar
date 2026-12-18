import { Decimal } from "decimal.js";

// Pure portfolio calculations. Inputs and outputs carry decimal values as strings; all arithmetic
// is decimal.js. Sums are exact. Ratios (weights/shares) are rounded to WEIGHT_DP at this boundary.

export const WEIGHT_DP = 8;
export const INCOME_TYPES = new Set(["dividend", "interest"]);

export interface PositionRow {
  accountId: number;
  asOfDate: string; // YYYY-MM-DD
  instrumentId: number;
  quantity: string | null; // null for cash balances (reported as a market value only)
  price: string | null;
  marketValue: string | null;
  estimatedAnnualIncome: string | null;
}

export interface TxnRow {
  id: number;
  accountId: number;
  instrumentId: number | null;
  type: string;
  tradeDate: string;
  amount: string;
}

const sum = (values: (string | null | undefined)[]): Decimal =>
  values.reduce<Decimal>((acc, v) => (v == null ? acc : acc.plus(v)), new Decimal(0));

/** Sum of quantities, or null when none is reported (cash balances). */
const sumQty = (values: (string | null)[]): string | null => (values.every((v) => v == null) ? null : sum(values).toString());

export function ratio(part: Decimal, whole: Decimal): string | null {
  return whole.isZero() ? null : part.div(whole).toDecimalPlaces(WEIGHT_DP).toString();
}

export function statementDates(rows: PositionRow[]): string[] {
  return [...new Set(rows.map((r) => r.asOfDate))].sort();
}

/**
 * Value per date, consolidated and per account.
 * Statements are consolidated (every account in every file), so an account with no positions on a
 * statement date held nothing that day: it reports "0", not "missing".
 */
export function valueHistory(rows: PositionRow[], accountIds: number[]) {
  return statementDates(rows).map((date) => {
    const onDate = rows.filter((r) => r.asOfDate === date);
    const byAccount: Record<number, string> = {};
    for (const id of accountIds) byAccount[id] = sum(onDate.filter((r) => r.accountId === id).map((r) => r.marketValue)).toString();
    return { date, total: sum(onDate.map((r) => r.marketValue)).toString(), byAccount };
  });
}

/** Holdings on one date, aggregated across accounts per instrument, largest first. */
export function holdingsAt(rows: PositionRow[], date: string) {
  const onDate = rows.filter((r) => r.asOfDate === date);
  const total = sum(onDate.map((r) => r.marketValue));
  const byInstrument = new Map<number, PositionRow[]>();
  for (const r of onDate) byInstrument.set(r.instrumentId, [...(byInstrument.get(r.instrumentId) ?? []), r]);

  return [...byInstrument.entries()]
    .map(([instrumentId, rs]) => {
      const value = sum(rs.map((r) => r.marketValue));
      return {
        instrumentId,
        quantity: sumQty(rs.map((r) => r.quantity)),
        price: rs[0].price, // reported price is per instrument per statement date
        value: value.toString(),
        weight: ratio(value, total),
        estimatedAnnualIncome: sum(rs.map((r) => r.estimatedAnnualIncome)).toString(),
        accountIds: [...new Set(rs.map((r) => r.accountId))],
      };
    })
    .sort((a, b) => new Decimal(b.value).cmp(a.value));
}

/** Account totals on one date; accounts absent from the statement are zero (consolidated rule). */
export function accountTotalsAt(rows: PositionRow[], date: string, accountIds: number[]) {
  const onDate = rows.filter((r) => r.asOfDate === date);
  const total = sum(onDate.map((r) => r.marketValue));
  return accountIds.map((accountId) => {
    const rs = onDate.filter((r) => r.accountId === accountId);
    const value = sum(rs.map((r) => r.marketValue));
    return {
      accountId,
      value: value.toString(),
      share: ratio(value, total),
      positions: rs.length,
      estimatedAnnualIncome: sum(rs.map((r) => r.estimatedAnnualIncome)).toString(),
    };
  });
}

export function totalAt(rows: PositionRow[], date: string): string {
  return sum(rows.filter((r) => r.asOfDate === date).map((r) => r.marketValue)).toString();
}

export function estimatedAnnualIncomeAt(rows: PositionRow[], date: string): string {
  return sum(rows.filter((r) => r.asOfDate === date).map((r) => r.estimatedAnnualIncome)).toString();
}

// ---------- income ----------

export function incomeOnly(txns: TxnRow[]): TxnRow[] {
  return txns.filter((t) => INCOME_TYPES.has(t.type));
}

/** Subtract one year from YYYY-MM-DD, clamping Feb 29 to Feb 28. */
export function minusOneYear(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const day = m === 2 && d === 29 ? 28 : d;
  return `${y - 1}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Trailing twelve months: income with from < tradeDate <= asOf. */
export function trailingTwelveMonths(txns: TxnRow[], asOf: string) {
  const from = minusOneYear(asOf);
  const inWindow = incomeOnly(txns).filter((t) => t.tradeDate > from && t.tradeDate <= asOf);
  return { from, to: asOf, amount: sum(inWindow.map((t) => t.amount)).toString(), count: inWindow.length };
}

/** Income per calendar month, every month from first to last income event (gaps filled with "0"). */
export function incomeByMonth(txns: TxnRow[]): { month: string; amount: string }[] {
  const income = incomeOnly(txns);
  if (!income.length) return [];
  const totals = new Map<string, Decimal>();
  for (const t of income) {
    const month = t.tradeDate.slice(0, 7);
    totals.set(month, (totals.get(month) ?? new Decimal(0)).plus(t.amount));
  }
  const months = [...totals.keys()].sort();
  const out: { month: string; amount: string }[] = [];
  let [y, m] = months[0].split("-").map(Number);
  const [ly, lm] = months[months.length - 1].split("-").map(Number);
  while (y < ly || (y === ly && m <= lm)) {
    const key = `${y}-${String(m).padStart(2, "0")}`;
    out.push({ month: key, amount: (totals.get(key) ?? new Decimal(0)).toString() });
    if (++m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}

/** Income grouped by a key (instrument or account), largest first. */
export function incomeBy<K extends "instrumentId" | "accountId">(txns: TxnRow[], key: K) {
  const groups = new Map<TxnRow[K], Decimal>();
  const counts = new Map<TxnRow[K], number>();
  for (const t of incomeOnly(txns)) {
    groups.set(t[key], (groups.get(t[key]) ?? new Decimal(0)).plus(t.amount));
    counts.set(t[key], (counts.get(t[key]) ?? 0) + 1);
  }
  return [...groups.entries()]
    .map(([id, amount]) => ({ id, amount: amount.toString(), count: counts.get(id)! }))
    .sort((a, b) => new Decimal(b.amount).cmp(a.amount));
}

/** For rows of a single instrument: quantity and value per account on one date, largest first. */
export function positionsByAccountAt(rows: PositionRow[], date: string) {
  const onDate = rows.filter((r) => r.asOfDate === date);
  const total = sum(onDate.map((r) => r.marketValue));
  const ids = [...new Set(onDate.map((r) => r.accountId))];
  return ids
    .map((accountId) => {
      const rs = onDate.filter((r) => r.accountId === accountId);
      const value = sum(rs.map((r) => r.marketValue));
      return { accountId, quantity: sumQty(rs.map((r) => r.quantity)), value: value.toString(), share: ratio(value, total) };
    })
    .sort((a, b) => new Decimal(b.value).cmp(a.value));
}

/**
 * Calculated valuation: statement quantity x stored market close (raw, unadjusted).
 * Cash balances (ids in `cashIds`) have no market price and count at their reported amount, as do
 * securities with no market-data source (ids in `reportedIds`, e.g. UITs), labelled basis "reported".
 * Holdings without a close are listed in `missing` and excluded from the total, so the total is
 * never silently partial. `closeDate` is the oldest close used (the valuation is only as fresh as that).
 */
export function calculatedValuation(
  holdings: { instrumentId: number; quantity: string | null; value: string }[],
  closes: Map<number, { date: string; close: string }>,
  cashIds: Set<number> = new Set(),
  reportedIds: Set<number> = new Set(),
) {
  let total = new Decimal(0);
  const missing: number[] = [];
  const reported: number[] = [];
  const dates: string[] = [];
  const rows = holdings.map((h) => {
    if (cashIds.has(h.instrumentId)) {
      total = total.plus(h.value);
      return { instrumentId: h.instrumentId, close: null, closeDate: null, value: h.value, basis: "cash" as const };
    }
    if (reportedIds.has(h.instrumentId)) {
      total = total.plus(h.value);
      reported.push(h.instrumentId);
      return { instrumentId: h.instrumentId, close: null, closeDate: null, value: h.value, basis: "reported" as const };
    }
    const c = closes.get(h.instrumentId);
    if (!c) {
      missing.push(h.instrumentId);
      return { instrumentId: h.instrumentId, close: null, closeDate: null, value: null, basis: "missing" as const };
    }
    if (h.quantity == null) {
      missing.push(h.instrumentId);
      return { instrumentId: h.instrumentId, close: c.close, closeDate: c.date, value: null, basis: "missing" as const };
    }
    const value = new Decimal(h.quantity).times(c.close);
    total = total.plus(value);
    dates.push(c.date);
    return { instrumentId: h.instrumentId, close: c.close, closeDate: c.date, value: value.toString(), basis: "market" as const };
  });
  dates.sort();
  return {
    total: total.toString(),
    complete: missing.length === 0 && holdings.length > 0,
    oldestCloseDate: dates[0] ?? null,
    newestCloseDate: dates.at(-1) ?? null,
    missing,
    /** Securities with no market source, included at their statement value. */
    reported,
    holdings: rows,
  };
}

// ---------- arbitrary groupings (investment groups) ----------

/**
 * Totals per key on one date. Every key in `keys` is returned (zero if it holds nothing), so
 * consolidated totals reconcile: the values sum to totalAt(rows, date).
 */
export function totalsByAt<K extends string | number>(rows: PositionRow[], date: string, keyOf: (instrumentId: number) => K, keys: K[]) {
  const onDate = rows.filter((r) => r.asOfDate === date);
  const total = sum(onDate.map((r) => r.marketValue));
  return keys.map((key) => {
    const rs = onDate.filter((r) => keyOf(r.instrumentId) === key);
    const value = sum(rs.map((r) => r.marketValue));
    return {
      key,
      value: value.toString(),
      share: ratio(value, total),
      holdings: new Set(rs.map((r) => r.instrumentId)).size,
      estimatedAnnualIncome: sum(rs.map((r) => r.estimatedAnnualIncome)).toString(),
    };
  });
}

/** Value per statement date, split by key. Keys absent on a date are "0" (consolidated statements). */
export function valueHistoryBy<K extends string | number>(rows: PositionRow[], keyOf: (instrumentId: number) => K, keys: K[]) {
  return statementDates(rows).map((date) => {
    const onDate = rows.filter((r) => r.asOfDate === date);
    const by = {} as Record<K, string>;
    for (const k of keys) by[k] = sum(onDate.filter((r) => keyOf(r.instrumentId) === k).map((r) => r.marketValue)).toString();
    return { date, total: sum(onDate.map((r) => r.marketValue)).toString(), by };
  });
}

// ---------- unrealized gain/loss (tax lots) ----------

export interface LotRow {
  accountId: number;
  instrumentId: number;
  quantity: string;
  costBasis: string;
  holdingTerm: string | null;
  openDate?: string | null;
}

// Rounding allowed between the lot file and the statement: whichever of these is more lenient.
// (A dollar limit alone would be stricter than 0.1 units for anything priced above $10.)
export const LOT_QTY_TOLERANCE = "0.1";
export const LOT_VALUE_TOLERANCE = "1";

/** Lot quantity minus statement quantity, its value at the statement's price, and whether it is just rounding. */
export function lotDifference(lotQuantity: Decimal.Value, quantity: Decimal.Value, value: Decimal.Value) {
  const units = new Decimal(lotQuantity).minus(quantity);
  const dollars = new Decimal(quantity).isZero() ? null : units.times(value).div(quantity);
  const matches = units.abs().lte(LOT_QTY_TOLERANCE) || (dollars != null && dollars.abs().lte(LOT_VALUE_TOLERANCE));
  return { units, dollars, matches };
}

/**
 * Unrealized gain per holding: reported market value (statement) minus the cost basis of the newest
 * tax-lot snapshot. Cost basis doesn't move with price, so a lot file dated after the statement is fine,
 * but only while it covers the same position: when the lots' quantity differs from the statement's by
 * more than rounding (see lotDifference; e.g. a buy or sell in between) the holding is "mismatch" and left
 * out rather than shown wrong.
 * Cash has no basis. Totals cover only holdings with a gain, and say how many were left out.
 */
export function unrealizedGains(
  holdings: { instrumentId: number; quantity: string | null; value: string }[],
  lots: LotRow[],
  cashIds: Set<number> = new Set(),
) {
  let cost = new Decimal(0);
  let value = new Decimal(0);
  const excluded: number[] = [];
  const rows = holdings.map((h) => {
    if (cashIds.has(h.instrumentId) || h.quantity == null) return { instrumentId: h.instrumentId, status: "cash" as const };
    const mine = lots.filter((l) => l.instrumentId === h.instrumentId);
    if (!mine.length) {
      excluded.push(h.instrumentId);
      return { instrumentId: h.instrumentId, status: "no_lots" as const };
    }
    const lotQuantity = sum(mine.map((l) => l.quantity));
    const costBasis = sum(mine.map((l) => l.costBasis));
    const terms = { lots: mine.length, long: mine.filter((l) => l.holdingTerm === "long").length, short: mine.filter((l) => l.holdingTerm === "short").length };
    const diff = lotDifference(lotQuantity, h.quantity, h.value);
    if (!diff.matches) {
      excluded.push(h.instrumentId);
      return {
        instrumentId: h.instrumentId,
        status: "mismatch" as const,
        lotQuantity: lotQuantity.toString(),
        differenceUnits: diff.units.toString(),
        differenceValue: diff.dollars?.toDecimalPlaces(2).toString() ?? null,
        costBasis: costBasis.toString(),
        ...terms,
      };
    }
    const gain = new Decimal(h.value).minus(costBasis);
    cost = cost.plus(costBasis);
    value = value.plus(h.value);
    return {
      instrumentId: h.instrumentId,
      status: "ok" as const,
      costBasis: costBasis.toString(),
      gain: gain.toString(),
      gainPct: ratio(gain, costBasis),
      ...terms,
    };
  });
  const gain = value.minus(cost);
  return {
    costBasis: cost.toString(),
    gain: gain.toString(),
    gainPct: ratio(gain, cost),
    covered: rows.filter((r) => r.status === "ok").length,
    excluded,
    holdings: rows,
  };
}
