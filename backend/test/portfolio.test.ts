import { test } from "node:test";
import assert from "node:assert/strict";
import {
  valueHistory,
  holdingsAt,
  accountTotalsAt,
  positionsByAccountAt,
  calculatedValuation,
  trailingTwelveMonths,
  incomeByMonth,
  incomeBy,
  minusOneYear,
  type PositionRow,
  type TxnRow,
} from "../src/portfolio/compute.js";

const pos = (accountId: number, asOfDate: string, instrumentId: number, quantity: string, price: string, marketValue: string, inc = "0"): PositionRow => ({
  accountId, asOfDate, instrumentId, quantity, price, marketValue, estimatedAnnualIncome: inc,
});

// Hand-verified: values chosen so float arithmetic would drift (0.1 + 0.2 style).
const ROWS: PositionRow[] = [
  pos(1, "2026-12-09", 10, "2", "0.1", "0.1"),
  pos(1, "2026-12-09", 20, "3", "0.2", "0.2"),
  pos(2, "2026-12-09", 20, "8.5", "0.2", "0.7"),
  // account 2 absent on 12-10 (sold out); consolidated rule => 0
  pos(1, "2026-12-10", 10, "2", "0.15", "0.3"),
];

test("valueHistory sums exactly and zero-fills accounts absent from a consolidated statement", () => {
  const h = valueHistory(ROWS, [1, 2]);
  assert.deepEqual(h, [
    { date: "2026-12-09", total: "1", byAccount: { 1: "0.3", 2: "0.7" } },
    { date: "2026-12-10", total: "0.3", byAccount: { 1: "0.3", 2: "0" } },
  ]);
});

test("holdingsAt aggregates instruments across accounts, weights sum to 1, largest first", () => {
  const h = holdingsAt(ROWS, "2026-12-09");
  assert.deepEqual(h.map((x) => [x.instrumentId, x.quantity, x.value, x.weight]), [
    [20, "11.5", "0.9", "0.9"],
    [10, "2", "0.1", "0.1"],
  ]);
  assert.deepEqual(h[0].accountIds, [1, 2]);
});

test("weights are rounded only at the boundary", () => {
  const rows = [pos(1, "2026-01-01", 1, "1", "1", "1"), pos(1, "2026-01-01", 2, "2", "1", "2")];
  assert.deepEqual(holdingsAt(rows, "2026-01-01").map((x) => x.weight), ["0.66666667", "0.33333333"]);
});

test("accountTotalsAt reports zero for an account missing that day; share null on zero total", () => {
  const t = accountTotalsAt(ROWS, "2026-12-10", [1, 2]);
  assert.deepEqual(t.map((x) => [x.accountId, x.value, x.share, x.positions]), [
    [1, "0.3", "1", 1],
    [2, "0", "0", 0],
  ]);
  assert.equal(accountTotalsAt([], "2026-12-10", [1])[0].share, null);
});

const txn = (id: number, tradeDate: string, type: string, amount: string, instrumentId = 10, accountId = 1): TxnRow => ({
  id, accountId, instrumentId, type, tradeDate, amount,
});
const TXNS: TxnRow[] = [
  txn(1, "2025-12-02", "dividend", "100"), // exactly one year before asOf: excluded
  txn(2, "2025-12-03", "dividend", "0.1"),
  txn(3, "2026-03-15", "interest", "0.2", 20, 2),
  txn(4, "2026-03-20", "buy", "-500"), // not income
  txn(5, "2026-11-13", "dividend", "15.6"),
  txn(6, "2026-12-05", "dividend", "9"), // after asOf: excluded
];

test("TTM window is (asOf - 1y, asOf], income types only", () => {
  assert.deepEqual(trailingTwelveMonths(TXNS, "2026-12-02"), { from: "2025-12-02", to: "2026-12-02", amount: "15.9", count: 3 });
});

test("minusOneYear clamps leap day", () => {
  assert.equal(minusOneYear("2028-02-29"), "2027-02-28");
});

test("incomeByMonth fills empty months with zero", () => {
  const m = incomeByMonth([txn(1, "2026-01-05", "dividend", "1"), txn(2, "2026-03-05", "dividend", "2.5"), txn(3, "2026-03-09", "buy", "-9")]);
  assert.deepEqual(m, [
    { month: "2026-01", amount: "1" },
    { month: "2026-02", amount: "0" },
    { month: "2026-03", amount: "2.5" },
  ]);
  assert.deepEqual(incomeByMonth([]), []);
});

test("incomeBy groups by instrument and by account", () => {
  assert.deepEqual(incomeBy(TXNS, "instrumentId"), [
    { id: 10, amount: "124.7", count: 4 },
    { id: 20, amount: "0.2", count: 1 },
  ]);
  assert.deepEqual(incomeBy(TXNS, "accountId").map((g) => [g.id, g.amount]), [
    [1, "124.7"],
    [2, "0.2"],
  ]);
});

test("positionsByAccountAt splits one instrument across accounts", () => {
  const coke = ROWS.filter((r) => r.instrumentId === 20);
  assert.deepEqual(positionsByAccountAt(coke, "2026-12-09"), [
    { accountId: 2, quantity: "8.5", value: "0.7", share: "0.77777778" },
    { accountId: 1, quantity: "3", value: "0.2", share: "0.22222222" },
  ]);
});

test("calculatedValuation: quantity x close, exact; missing closes listed and excluded", () => {
  const closes = new Map([
    [10, { date: "2026-12-01", close: "0.1" }],
    [20, { date: "2026-11-28", close: "0.2" }],
  ]);
  const v = calculatedValuation(
    [
      { instrumentId: 10, quantity: "3", value: "9" },
      { instrumentId: 20, quantity: "8.5", value: "9" },
      { instrumentId: 30, quantity: "1", value: "9" },
    ],
    closes,
  );
  assert.equal(v.total, "2"); // 0.3 + 1.7
  assert.equal(v.complete, false);
  assert.deepEqual(v.missing, [30]);
  assert.equal(v.oldestCloseDate, "2026-11-28");
  assert.equal(v.newestCloseDate, "2026-12-01");
  assert.deepEqual(v.holdings[1], { instrumentId: 20, close: "0.2", closeDate: "2026-11-28", value: "1.7", basis: "market" });
  assert.equal(calculatedValuation([], closes).complete, false);
});

test("cash balances: no quantity is invented; valued at the reported amount", () => {
  const rows: PositionRow[] = [
    pos(1, "2026-12-11", 10, "2", "0.1", "0.2"),
    { accountId: 1, asOfDate: "2026-12-11", instrumentId: 99, quantity: null, price: null, marketValue: "358.59", estimatedAnnualIncome: null },
    { accountId: 2, asOfDate: "2026-12-11", instrumentId: 98, quantity: null, price: null, marketValue: "40.7", estimatedAnnualIncome: null },
  ];
  const h = holdingsAt(rows, "2026-12-11");
  const cash = h.find((x) => x.instrumentId === 99)!;
  assert.equal(cash.quantity, null);
  assert.equal(cash.value, "358.59");
  assert.equal(h.reduce((a, x) => a + Number(x.weight), 0).toFixed(8), "1.00000000");

  const v = calculatedValuation(h, new Map([[10, { date: "2026-12-01", close: "0.15" }]]), new Set([98, 99]));
  assert.equal(v.total, "399.59"); // 0.3 + 358.59 + 40.7
  assert.equal(v.complete, true);
  assert.equal(v.holdings.find((x) => x.instrumentId === 99)!.basis, "cash");
});

test("securities with no market source count at their statement value, listed as reported", () => {
  const v = calculatedValuation(
    [
      { instrumentId: 10, quantity: "2", value: "9" },
      { instrumentId: 77, quantity: "70", value: "702.8" }, // UIT
    ],
    new Map([[10, { date: "2026-12-01", close: "0.15" }]]),
    new Set(),
    new Set([77]),
  );
  assert.equal(v.total, "703.1");
  assert.equal(v.complete, true);
  assert.deepEqual(v.reported, [77]);
  assert.equal(v.holdings[1].basis, "reported");
});
