import { test } from "node:test";
import assert from "node:assert/strict";
import { rebaseToPortfolio } from "../src/marketdata/benchmarks.js";

const PORTFOLIO = [
  { date: "2026-11-27", total: "4000" }, // Friday
  { date: "2026-11-30", total: "4100" }, // Monday
  { date: "2026-12-05", total: "4200" }, // Saturday statement
  { date: "2026-12-20", total: "4300" }, // no close yet
];
const CLOSES = [
  { date: "2026-11-27", close: "500" },
  { date: "2026-11-30", close: "510" },
  { date: "2026-12-04", close: "490" },
];

test("rebases onto the portfolio's value on the first date with a close", () => {
  const r = rebaseToPortfolio(PORTFOLIO, CLOSES);
  assert.equal(r.baseDate, "2026-11-27");
  assert.deepEqual(
    r.points.map((p) => [p.date, p.value, p.close, p.closeDate]),
    [
      ["2026-11-27", "4000", "500", "2026-11-27"], // base: equal to the portfolio
      ["2026-11-30", "4080", "510", "2026-11-30"], // 4000 × 510/500
      ["2026-12-05", "3920", "490", "2026-12-04"], // weekend statement uses Friday's close
      ["2026-12-20", null, null, null], // last close is 16 days earlier: a gap, not a stale value
    ],
  );
});

test("no closes at all (e.g. statement dates after the latest session) -> all gaps", () => {
  const r = rebaseToPortfolio(PORTFOLIO.slice(3), CLOSES);
  assert.equal(r.baseDate, null);
  assert.deepEqual(r.points.map((p) => p.value), [null]);
});

test("base moves to the first matched date when the earliest dates have no close", () => {
  const r = rebaseToPortfolio([{ date: "2026-11-01", total: "1000" }, ...PORTFOLIO.slice(0, 2)], CLOSES);
  assert.equal(r.baseDate, "2026-11-27");
  assert.deepEqual(r.points.map((p) => p.value), [null, "4000", "4080"]);
});
