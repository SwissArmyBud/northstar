import { Decimal } from "decimal.js";

// Values arrive from the API as exact decimal strings. Formatting rounds only for display.

function group(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function fixed(value: string, dp: number): string {
  const s = new Decimal(value).toFixed(dp);
  const neg = s.startsWith("-");
  const [i, f] = (neg ? s.slice(1) : s).split(".");
  return (neg ? "-" : "") + group(i) + (f ? "." + f : "");
}

export function money(value: string | null | undefined): string {
  if (value == null) return "—";
  const s = fixed(value, 2);
  return s.startsWith("-") ? `-$${s.slice(1)}` : `$${s}`;
}

/** Quantity: up to 6 decimals, trailing zeros removed. */
export function qty(value: string | null | undefined): string {
  if (value == null) return "—";
  const d = new Decimal(value).toDecimalPlaces(6);
  const [i, f] = d.abs().toFixed().split(".");
  return (d.isNeg() ? "-" : "") + group(i) + (f ? "." + f : "");
}

/** Price: at least 2 decimals, up to 4. */
export function price(value: string | null | undefined): string {
  if (value == null) return "—";
  const d = new Decimal(value);
  const dp = Math.min(4, Math.max(2, d.decimalPlaces()));
  return "$" + fixed(value, dp);
}

/** Fraction (0.1234) -> "12.3%". */
export function pct(fraction: string | null | undefined, dp = 1): string {
  if (fraction == null) return "—";
  return new Decimal(fraction).times(100).toFixed(dp) + "%";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** YYYY-MM-DD -> "Dec 11, 2026" (no Date parsing, so no time-zone shift). */
export function date(value: string | null | undefined): string {
  if (!value) return "—";
  const [y, m, d] = value.split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

/** YYYY-MM -> "Nov 2026". */
export function month(value: string): string {
  const [y, m] = value.split("-").map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}

/** Exact sum of decimal strings. */
export function sumDecimals(values: string[]): string {
  return values.reduce((acc, v) => acc.plus(v), new Decimal(0)).toString();
}

/** Chart plotting only — never for arithmetic or display text. */
export function toPlot(value: string): number {
  return new Decimal(value).toNumber();
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export const TYPE_LABELS: Record<string, string> = {
  buy: "Buy",
  sell: "Sell",
  dividend: "Dividend",
  interest: "Interest",
  fee: "Fee",
  deposit: "Deposit",
  withdrawal: "Withdrawal",
  transfer: "Transfer",
  reinvestment: "Reinvestment",
  corporate_action: "Corporate action",
  other: "Other",
};

/** Signed money: "+$1.23" / "-$1.23". */
export function signedMoney(value: string | null | undefined): string {
  if (value == null) return "—";
  return new Decimal(value).isNeg() ? money(value) : "+" + money(value);
}

/** Signed percent from a fraction: "+12.3%". */
export function signedPct(fraction: string | null | undefined, dp = 2): string {
  if (fraction == null) return "—";
  const s = pct(fraction, dp);
  return new Decimal(fraction).isNeg() ? s : "+" + s;
}

/** ISO timestamp -> local "Dec 2, 2026, 1:59 PM". */
export function dateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

/** Signed percentage points from a fraction difference: "+3.1 pts". */
export function signedPts(fraction: string | null | undefined, dp = 1): string {
  if (fraction == null) return "—";
  const d = new Decimal(fraction).times(100).toDecimalPlaces(dp);
  return (d.isNeg() ? "" : d.isZero() ? "±" : "+") + d.toFixed(dp) + " pts";
}

/** Yield of an income amount on a value, as "6.47%"; null when either is zero. */
export function yieldOn(income: string, value: string): string | null {
  const v = new Decimal(value);
  const i = new Decimal(income);
  return v.isZero() || i.isZero() ? null : pct(i.div(v).toString(), 2);
}
