import { Decimal } from "decimal.js";

// Trade calculator arithmetic: hypothetical trades against latest-statement cash and quantities.
// Cash is netted per account, so sells fund buys in the same account. No fees, tax or settlement timing.

export interface Trade {
  accountId: number;
  side: "buy" | "sell";
  security: string;
  /** Number of shares, or dollars, as typed. */
  amount: string;
  unit: "shares" | "dollars";
  price: string;
}

export interface TradeAccount {
  id: number;
  cash: string;
  positions: { security: string; quantity: string }[];
}

/** A typed positive number ("1,200.50", "$35") as a decimal, or null if blank, zero or not a number. */
export function parseAmount(input: string): Decimal | null {
  const v = input.trim().replace(/^\$/, "").replace(/,/g, "");
  if (!/^(\d+\.?\d*|\.\d+)$/.test(v)) return null;
  const d = new Decimal(v);
  return d.isZero() ? null : d;
}

/** Shares (6 dp) and dollars for one trade, or null while it is incomplete. */
export function tradeSize(t: Trade): { shares: Decimal; dollars: Decimal } | null {
  const amount = parseAmount(t.amount);
  const price = parseAmount(t.price);
  if (!t.security.trim() || !amount || !price) return null;
  return t.unit === "shares"
    ? { shares: amount, dollars: amount.times(price).toDecimalPlaces(2) }
    : { shares: amount.div(price).toDecimalPlaces(6), dollars: amount };
}

export function tradeImpact(accounts: TradeAccount[], trades: Trade[]) {
  const zero = new Decimal(0);
  const sized = trades.map((t) => ({ ...t, size: tradeSize(t) }));
  const rows = accounts.map((a) => {
    const mine = sized.filter((t) => t.accountId === a.id && t.size);
    const total = (side: Trade["side"]) => mine.filter((t) => t.side === side).reduce((s, t) => s.plus(t.size!.dollars), zero);
    const buys = total("buy");
    const sells = total("sell");
    const after = new Decimal(a.cash).plus(sells).minus(buys);

    // Several sells of one security count together against what the statement shows.
    const sold = new Map<string, Decimal>();
    for (const t of mine) if (t.side === "sell") sold.set(t.security, (sold.get(t.security) ?? zero).plus(t.size!.shares));
    const oversold = [...sold]
      .map(([security, selling]) => ({ security, selling, held: new Decimal(a.positions.find((p) => p.security === security)?.quantity ?? 0) }))
      .filter((o) => o.selling.gt(o.held))
      .map((o) => ({ security: o.security, selling: o.selling.toString(), held: o.held.toString() }));

    return {
      accountId: a.id,
      before: a.cash,
      buys: buys.toString(),
      sells: sells.toString(),
      after: after.toString(),
      /** Dollars short, when the trades need more cash than the account has. */
      overspend: after.isNeg() && !after.isZero() ? after.abs().toString() : null,
      oversold,
    };
  });
  return { accounts: rows, incomplete: sized.filter((t) => !t.size).length };
}

export interface LotPosition {
  security: string;
  quantity: string;
  /** Open tax lots, oldest first. */
  lots: { quantity: string; costBasis: string; term: string | null }[];
  lotsMatch: boolean;
}

// Same rounding allowance as the backend's lotDifference: 0.1 shares or $1, whichever is more lenient.
const LOT_SHARES_TOLERANCE = "0.1";
const LOT_VALUE_TOLERANCE = "1";

/**
 * Gain or loss on each sold position, one row per account and security: proceeds minus the cost basis of
 * its tax lots, oldest first. A sale the lots don't cover (beyond rounding) gets no figure and is left out
 * of the totals. Long/short is as reported in the lot file. An estimate, not a tax calculation.
 */
export function tradeGains(accounts: { id: number; positions: LotPosition[] }[], trades: Trade[]) {
  const zero = new Decimal(0);
  const sales = new Map<string, { accountId: number; security: string; shares: Decimal; proceeds: Decimal }>();
  for (const t of trades) {
    const size = t.side === "sell" ? tradeSize(t) : null;
    if (!size) continue;
    const key = `${t.accountId}|${t.security}`;
    const s = sales.get(key) ?? { accountId: t.accountId, security: t.security, shares: zero, proceeds: zero };
    sales.set(key, { ...s, shares: s.shares.plus(size.shares), proceeds: s.proceeds.plus(size.dollars) });
  }

  const totals = { proceeds: zero, cost: zero, long: zero, short: zero, gain: zero };
  const rows = [...sales.values()].map(({ accountId, security, shares, proceeds }) => {
    const base = { accountId, security, proceeds: proceeds.toString() };
    const position = accounts.find((a) => a.id === accountId)?.positions.find((p) => p.security === security);
    const lots = position?.lots ?? [];
    if (!lots.length) return { ...base, status: "no_lots" as const };

    let left = shares;
    const used: { shares: Decimal; cost: Decimal; term: string | null }[] = [];
    for (const l of lots) {
      const q = new Decimal(l.quantity);
      if (left.lte(0)) break;
      if (q.lte(0)) continue;
      const take = Decimal.min(left, q);
      used.push({ shares: take, cost: new Decimal(l.costBasis).times(take).div(q), term: l.term });
      left = left.minus(take);
    }
    const covered = shares.minus(left);
    const rounding = left.lte(LOT_SHARES_TOLERANCE) || left.times(proceeds).div(shares).lte(LOT_VALUE_TOLERANCE);
    if (covered.isZero() || !rounding) return { ...base, status: "not_covered" as const, selling: shares.toString(), covered: covered.toString() };

    const sumOf = (term?: string) =>
      used.filter((u) => term == null || u.term === term).reduce((s, u) => s.plus(proceeds.times(u.shares).div(covered)).minus(u.cost), zero);
    const cost = used.reduce((s, u) => s.plus(u.cost), zero);
    const [long, short, gain] = [sumOf("long"), sumOf("short"), proceeds.minus(cost)];
    totals.proceeds = totals.proceeds.plus(proceeds);
    totals.cost = totals.cost.plus(cost);
    totals.long = totals.long.plus(long);
    totals.short = totals.short.plus(short);
    totals.gain = totals.gain.plus(gain);
    return {
      ...base,
      status: "ok" as const,
      cost: cents(cost),
      gain: cents(gain),
      /** null when no lot of that term was sold */
      long: used.some((u) => u.term === "long") ? cents(long) : null,
      short: used.some((u) => u.term === "short") ? cents(short) : null,
      lotsMatch: position!.lotsMatch,
    };
  });
  return {
    rows,
    total: { proceeds: cents(totals.proceeds), cost: cents(totals.cost), long: cents(totals.long), short: cents(totals.short), gain: cents(totals.gain) },
  };
}

const cents = (d: Decimal) => d.toDecimalPlaces(2).toString();

export interface ListedTrade extends Trade {
  description: string | null;
  /** Ticker, or a stand-in such as "CUSIP 30346N158" for securities without one. */
  ticker: string;
  /** Last 4 digits of the account number. */
  account: string;
}

const grouped = (d: Decimal) => {
  const [i, f] = d.toFixed().split(".");
  return i.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (f ? "." + f : "");
};

/** The trades as plain text, sells then buys, one per line. Unfinished trades are left out. */
export function tradesText(trades: ListedTrade[]): string {
  const section = (side: Trade["side"]) => {
    const lines = trades.flatMap((t) => {
      const size = t.side === side ? tradeSize(t) : null;
      if (!size) return [];
      const volume = `${grouped(parseAmount(t.amount)!)} ${t.unit}`;
      const total = `~$${grouped(size.dollars.toDecimalPlaces(0, Decimal.ROUND_HALF_UP))}`;
      return [[t.account, t.description ?? "(no description)", t.ticker, volume, total].join(" | ")];
    });
    return lines.length ? lines : ["(none)"];
  };
  return ["--- SELL ---", ...section("sell"), "", "--- BUY ---", ...section("buy"), ""].join("\n");
}
