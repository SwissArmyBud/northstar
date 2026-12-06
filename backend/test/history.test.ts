import { test } from "node:test";
import assert from "node:assert/strict";
import { todayNY, minusYears, historyStartFor, planBarRanges, splitAdjust } from "../src/marketdata/history.js";

test("todayNY uses the Eastern calendar date", () => {
  // 03:30Z on Dec 3 is still Dec 2 in New York
  assert.equal(todayNY(new Date("2026-12-03T03:30:00Z")), "2026-12-02");
  assert.equal(todayNY(new Date("2026-12-03T06:00:00Z")), "2026-12-03");
});

test("history start: rolling years by default, explicit date overrides", () => {
  assert.equal(minusYears("2028-02-29", 5), "2023-02-28");
  assert.equal(historyStartFor({ historyYears: 5 }, "2026-12-02"), "2021-12-02");
  assert.equal(historyStartFor({ historyYears: 5, historyStart: "2019-01-01" }, "2026-12-02"), "2019-01-01");
});

test("planBarRanges: first sync, incremental, nothing new, backfill, retry after empty", () => {
  const today = "2026-12-02";
  assert.deepEqual(planBarRanges("2021-12-02", null, today), [{ start: "2021-12-02", end: today }]);
  assert.deepEqual(planBarRanges("2021-12-02", { historyFrom: "2021-12-02", lastBarDate: "2026-11-27" }, today), [
    { start: "2026-11-28", end: today },
  ]);
  assert.deepEqual(planBarRanges("2021-12-02", { historyFrom: "2021-12-02", lastBarDate: "2026-12-01" }, today), []);
  // Rolling window moved forward a day: no refetch of older history
  assert.deepEqual(planBarRanges("2021-12-03", { historyFrom: "2021-12-02", lastBarDate: "2026-12-01" }, "2026-12-03"), [
    { start: "2026-12-02", end: "2026-12-03" },
  ]);
  // Configured start moved earlier: backfill the gap, plus incremental
  assert.deepEqual(planBarRanges("2019-01-01", { historyFrom: "2021-12-02", lastBarDate: "2026-11-27" }, today), [
    { start: "2019-01-01", end: "2021-12-02" },
    { start: "2026-11-28", end: today },
  ]);
  // Earlier attempt returned no bars: retry the whole window
  assert.deepEqual(planBarRanges("2021-12-02", { historyFrom: "2021-12-02", lastBarDate: null }, today), [{ start: "2021-12-02", end: today }]);
});

test("splitAdjust: forward and reverse splits apply only before their ex-date", () => {
  const rows = [
    { date: "2025-05-23", close: "1300" },
    { date: "2025-05-27", close: "131" }, // ex-date of 10-for-1
    { date: "2026-01-02", close: "40" },
    { date: "2026-03-02", close: "205" }, // ex-date of 1-for-5 reverse
  ];
  const out = splitAdjust(rows, [
    { exDate: "2026-03-02", oldRate: "5", newRate: "1" },
    { exDate: "2025-05-27", oldRate: "1", newRate: "10" },
  ]);
  assert.deepEqual(out.map((r) => r.adjClose), ["650", "655", "200", "205"]);
  assert.deepEqual(splitAdjust(rows, []).map((r) => r.adjClose), ["1300", "131", "40", "205"]);
});

import { alpacaSymbolCandidates } from "../src/marketdata/sync.js";

test("alpacaSymbolCandidates maps Stifel preferred and class notation to Alpaca's", () => {
  assert.deepEqual(alpacaSymbolCandidates("WFC'L"), ["WFC.PRL"]);
  assert.deepEqual(alpacaSymbolCandidates("BRK/B"), ["BRK.B"]);
  assert.deepEqual(alpacaSymbolCandidates("BRK.B"), ["BRK.B"]);
  assert.deepEqual(alpacaSymbolCandidates("casy"), ["CASY"]);
  assert.deepEqual(alpacaSymbolCandidates(null), []);
  assert.deepEqual(alpacaSymbolCandidates("30346M598"), []); // not a symbol
});

import { tiingoCorporateActions } from "../src/marketdata/sync.js";

test("Tiingo rows: distributions on their ex-date; splitFactor becomes old 1 -> new factor", () => {
  const rows = tiingoCorporateActions(7, "PJFAX", [
    { date: "2025-12-05T00:00:00.000Z", divCash: 8.07924, splitFactor: 1 },
    { date: "2025-12-08T00:00:00.000Z", divCash: 0, splitFactor: 1 },
    { date: "2026-03-02T00:00:00.000Z", divCash: 0, splitFactor: 0.2 },
  ]);
  assert.deepEqual(
    rows.map((r) => [r.type, r.exDate, r.rate ?? null, r.oldRate ?? null, r.newRate ?? null, r.sourceId]),
    [
      ["cash_dividend", "2025-12-05", "8.07924", null, null, "PJFAX:2025-12-05:div"],
      ["reverse_split", "2026-03-02", null, "1", "0.2", "PJFAX:2026-03-02:split"],
    ],
  );
  // 1-for-5 reverse split: a pre-split close of 10 adjusts to 50 (old/new = 1/0.2 = 5).
  const [adj] = splitAdjust([{ date: "2026-02-27", close: "10" }], [{ exDate: "2026-03-02", oldRate: "1", newRate: "0.2" }]);
  assert.equal(adj.adjClose, "50");
});
