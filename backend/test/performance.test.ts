import { test } from "node:test";
import assert from "node:assert/strict";
import { securityPeriod, aggregate, performanceTable, ytdDays, ytdReturn, type SecurityInput } from "../src/portfolio/performance.js";

// A: 10 shares now. 2-for-1 split on 2026-06-01. Closes: 100 (pre-split) a year ago, 58 a month ago, 60 now.
// Dividends: $1.00 pre-split (= $0.50 per current share) and $0.50 post-split.
const A: SecurityInput = {
  instrumentId: 1,
  quantity: "10",
  bars: [
    { date: "2025-12-05", close: "100" },
    { date: "2026-10-30", close: "58" },
    { date: "2026-12-01", close: "60" },
  ],
  splits: [{ exDate: "2026-06-01", oldRate: "1", newRate: "2" }],
  dividends: [
    { exDate: "2026-03-01", rate: "1" },
    { exDate: "2026-09-01", rate: "0.5" },
    { exDate: "2026-12-15", rate: "9" }, // after end: ignored
  ],
};
// B: 4 shares, history starts 2026-10-30.
const B: SecurityInput = { instrumentId: 2, quantity: "4", bars: [{ date: "2026-10-30", close: "50" }, { date: "2026-12-01", close: "55" }], splits: [], dividends: [] };

test("360-day total return: split-adjusted start, dividends in current-share terms", () => {
  // start = 10 × 100 × ½ = 500; end price = 600; dividends = 10 × (0.5 + 0.5) = 10.
  const c = aggregate([securityPeriod(A, "2026-12-01", 360)], 360);
  assert.equal(c.totalReturn, "0.22");
  assert.equal(c.priceReturn, "0.2");
  assert.equal(c.dividendReturn, "0.02");
  assert.equal(c.gain, "110");
  assert.equal(c.dividends, "10");
  assert.equal(c.baseDate, "2025-12-05");
});

test("group return is value-weighted; short history is excluded and listed, not zero", () => {
  const [row] = performanceTable([A, B], "2026-12-01", [{ name: "G", instrumentIds: [1, 2] }]);
  const [d30, , , d360] = row.periods;
  // 30d: A 580 -> 600, B 200 -> 220: 40 / 780
  assert.equal(d30.totalReturn, "0.05128205");
  assert.deepEqual(d30.excluded, []);
  // 360d: B has no close a year back -> A only
  assert.equal(d360.totalReturn, "0.22");
  assert.deepEqual(d360.excluded, [{ instrumentId: 2, reason: "history too short" }]);
});

test("a stale base close (data gap) is excluded rather than used", () => {
  const gappy: SecurityInput = { ...B, bars: [{ date: "2026-09-01", close: "50" }, { date: "2026-12-01", close: "55" }] };
  assert.deepEqual(securityPeriod(gappy, "2026-12-01", 30), { instrumentId: 2, ok: false, reason: "no close near start" });
});

test("no market data at all -> null return with the reason", () => {
  const none: SecurityInput = { ...B, bars: [] };
  const c = aggregate([securityPeriod(none, "2026-12-01", 30)], 30);
  assert.equal(c.totalReturn, null);
  assert.deepEqual(c.excluded, [{ instrumentId: 2, reason: "no market data" }]);
});

test("cash is held flat at its current amount and dilutes the return", () => {
  const cash: SecurityInput = { instrumentId: 9, quantity: null, cashValue: "500", bars: [], splits: [], dividends: [] };
  const [row] = performanceTable([A, cash], "2026-12-01", [{ name: "All", instrumentIds: [1, 9] }]);
  // 360d: A 500 -> 610, cash 500 -> 500: 110 / 1000
  assert.equal(row.periods[3].totalReturn, "0.11");
  assert.deepEqual(row.periods[3].excluded, []);
});

test("ytdDays counts from the previous year's last day", () => {
  assert.equal(ytdDays("2026-12-14"), 348);
  assert.equal(ytdDays("2026-01-02"), 2);
});

test("ytdReturn measures from the last close of the prior year, dividends included", () => {
  const r = ytdReturn(
    [
      {
        instrumentId: 1,
        quantity: "10",
        bars: [
          { date: "2025-12-30", close: "90" },
          { date: "2025-12-31", close: "100" },
          { date: "2026-06-30", close: "110" },
        ],
        splits: [],
        dividends: [{ exDate: "2026-03-01", rate: "2" }],
      },
    ],
    "2026-06-30",
    [1, 2],
  );
  assert.equal(r.baseDate, "2025-12-31");
  assert.equal(r.totalReturn, "0.12");
  assert.equal(r.priceReturn, "0.1");
  assert.deepEqual(r.excluded, [{ instrumentId: 2, reason: "no market data" }]);
});
