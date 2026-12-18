import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAmount, tradeGains, tradeSize, tradeImpact, tradesText, type Trade, type TradeAccount } from "../src/trade.ts";

const accounts: TradeAccount[] = [
  { id: 1, cash: "358.59", positions: [{ security: "SCHD", quantity: "60" }] },
  { id: 2, cash: "40.70", positions: [{ security: "VIG", quantity: "8" }] },
];
const trade = (t: Partial<Trade>): Trade => ({ accountId: 1, side: "buy", security: "SCHD", amount: "1", unit: "shares", price: "10", ...t });

test("parseAmount accepts typed numbers and rejects blanks, zero, negatives and text", () => {
  assert.equal(parseAmount("$1,200.50")?.toString(), "1200.5");
  assert.equal(parseAmount(".5")?.toString(), "0.5");
  for (const bad of ["", "0", "-5", "abc", "1e5", "1.2.3"]) assert.equal(parseAmount(bad), null);
});

test("tradeSize: shares to dollars, dollars to shares", () => {
  assert.equal(tradeSize(trade({ amount: "10", price: "33.63" }))?.dollars.toString(), "336.3");
  const d = tradeSize(trade({ amount: "100", unit: "dollars", price: "30" }))!;
  assert.equal(d.shares.toString(), "3.333333");
  assert.equal(d.dollars.toString(), "100");
  assert.equal(tradeSize(trade({ price: "" })), null);
});

test("cash is tracked per account; sells fund buys only in the same account", () => {
  const r = tradeImpact(accounts, [
    trade({ side: "sell", amount: "10", price: "33.63" }),
    trade({ security: "VYM", amount: "4", price: "154.72" }),
    trade({ accountId: 2, security: "VYM", amount: "1", price: "154.72" }),
  ]);
  assert.equal(r.accounts[0].after, "76.01"); // 358.59 + 336.30 - 618.88
  assert.equal(r.accounts[0].overspend, null);
  assert.equal(r.accounts[1].after, "-114.02"); // 40.70 - 154.72
  assert.equal(r.accounts[1].overspend, "114.02");
});

test("spending exactly the cash balance is not an overspend", () => {
  const r = tradeImpact(accounts, [trade({ amount: "358.59", unit: "dollars" })]);
  assert.equal(r.accounts[0].after, "0");
  assert.equal(r.accounts[0].overspend, null);
});

test("selling more than held: split sells add up, and another account's shares don't count", () => {
  const r = tradeImpact(accounts, [
    trade({ side: "sell", amount: "40" }),
    trade({ side: "sell", amount: "20.5" }),
    trade({ accountId: 2, side: "sell", amount: "8", security: "VIG" }),
  ]);
  assert.deepEqual(r.accounts[0].oversold, [{ security: "SCHD", selling: "60.5", held: "60" }]);
  assert.deepEqual(r.accounts[1].oversold, []);
});

test("incomplete trades are counted and leave cash alone", () => {
  const r = tradeImpact(accounts, [trade({ amount: "" })]);
  assert.equal(r.incomplete, 1);
  assert.equal(r.accounts[0].after, "358.59");
});

test("tradesText lists sells then buys, with shares or dollars and a rounded total", () => {
  const row = (t: Partial<Trade>, ticker: string, description: string | null) => ({ ...trade(t), ticker, description, account: "7365" });
  const text = tradesText([
    row({ amount: "1500", unit: "dollars", price: "154.72" }, "VYM", "VANGUARD HIGH DIVIDEND YIELD ETF"),
    row({ side: "sell", amount: "50", price: "33.63" }, "SCHD", "SCHWAB US DIVIDEND EQUITY ETF"),
    row({ amount: "" }, "KO", "unfinished"),
  ]);
  assert.equal(
    text,
    "--- SELL ---\n7365 | SCHWAB US DIVIDEND EQUITY ETF | SCHD | 50 shares | ~$1,682\n\n--- BUY ---\n7365 | VANGUARD HIGH DIVIDEND YIELD ETF | VYM | 1,500 dollars | ~$1,500\n",
  );
  assert.equal(tradesText([]), "--- SELL ---\n(none)\n\n--- BUY ---\n(none)\n");
});

const lots = (...l: [string, string, string | null][]) => l.map(([quantity, costBasis, term]) => ({ quantity, costBasis, term }));
const withLots = [
  {
    id: 1,
    positions: [
      { security: "SCHD", quantity: "60", lotsMatch: true, lots: lots(["50", "1435.5", "long"], ["10", "304.4", "short"]) },
      { security: "NONE", quantity: "5", lotsMatch: false, lots: [] },
    ],
  },
];

test("tradeGains uses the oldest lots first and splits long and short", () => {
  const r = tradeGains(withLots, [trade({ side: "sell", amount: "55", price: "40" })]);
  // 50 long: 2000 - 1435.50 = 564.50; 5 of 10 short: 200 - 152.20 = 47.80
  assert.deepEqual(r.rows, [
    { accountId: 1, security: "SCHD", proceeds: "2200", status: "ok", cost: "1587.7", gain: "612.3", long: "564.5", short: "47.8", lotsMatch: true },
  ]);
  const partial = tradeGains(withLots, [trade({ side: "sell", amount: "10", price: "20" })]).rows[0];
  assert.deepEqual(partial, { accountId: 1, security: "SCHD", proceeds: "200", status: "ok", cost: "287.1", gain: "-87.1", long: "-87.1", short: null, lotsMatch: true });
});

test("tradeGains: separate sells of one security share its lots; buys are ignored", () => {
  const r = tradeGains(withLots, [trade({ side: "sell", amount: "50", price: "40" }), trade({ side: "sell", amount: "5", price: "40" }), trade({ amount: "3" })]);
  assert.equal(r.rows.length, 1);
  assert.equal(r.total.gain, "612.3");
});

test("tradeGains: rounding is allowed; uncovered sales and missing lots are left out of totals", () => {
  const rounding = tradeGains(withLots, [trade({ side: "sell", amount: "60.1", price: "40" })]).rows[0];
  assert.equal(rounding.status, "ok");
  assert.equal(rounding.status === "ok" && rounding.gain, "664.1"); // 2404 - 1739.90
  const r = tradeGains(withLots, [trade({ side: "sell", amount: "70", price: "40" }), trade({ side: "sell", security: "NONE", amount: "1" })]);
  assert.deepEqual(r.rows, [
    { accountId: 1, security: "SCHD", proceeds: "2800", status: "not_covered", selling: "70", covered: "60" },
    { accountId: 1, security: "NONE", proceeds: "10", status: "no_lots" },
  ]);
  assert.equal(r.total.gain, "0");
});
