import { test } from "node:test";
import assert from "node:assert/strict";
import { Decimal } from "decimal.js";
import { periodChanges, barOnOrBefore, minusDays, dec, exDateInWindow } from "../src/marketdata/research.js";
import type { Bar } from "../src/marketdata/alpaca.js";

const bar = (date: string, c: number): Bar => ({ t: `${date}T05:00:00Z`, o: c, h: c, l: c, c, v: 0 });

test("minusDays crosses month and year boundaries", () => {
  assert.equal(minusDays("2026-12-02", 30), "2026-11-02");
  assert.equal(minusDays("2026-01-15", 30), "2025-12-16");
  assert.equal(minusDays("2026-03-01", 1), "2026-02-28");
});

test("barOnOrBefore picks the last trading day at or before the date (weekends/holidays)", () => {
  const bars = [bar("2026-10-30", 1), bar("2026-11-02", 2)]; // Fri, Mon
  assert.equal(barOnOrBefore(bars, "2026-11-01")!.c, 1); // Sunday -> Friday
  assert.equal(barOnOrBefore(bars, "2026-11-02")!.c, 2);
  assert.equal(barOnOrBefore(bars, "2026-10-01"), null);
});

test("dec keeps JSON prices exact (no float drift)", () => {
  assert.equal(dec(0.1).plus(dec(0.2)).toString(), "0.3");
  assert.equal(dec(188.1462).toString(), "188.1462");
});

test("periodChanges: base close, change and percent; null when history is too short", () => {
  const bars = [bar("2025-12-05", 200), bar("2026-06-05", 220), bar("2026-09-03", 240), bar("2026-11-02", 250)];
  const p = periodChanges(bars, new Decimal("275"), "2026-12-02");
  assert.deepEqual(p.map((x) => [x.days, x.targetDate, x.baseDate, x.baseClose, x.change, x.changePct]), [
    [30, "2026-11-02", "2026-11-02", "250", "25", "0.1"],
    [90, "2026-09-03", "2026-09-03", "240", "35", "0.145833"],
    [180, "2026-06-05", "2026-06-05", "220", "55", "0.25"],
    [360, "2025-12-07", "2025-12-05", "200", "75", "0.375"],
  ]);
  const short = periodChanges([bar("2026-11-30", 10)], new Decimal("11"), "2026-12-02");
  assert.equal(short[0].baseClose, null);
  assert.equal(short[0].changePct, null);
});

test("exDateInWindow keeps (from, to] by ex-date, regardless of process date", () => {
  const acts = [
    { id: "old", ex_date: "2025-11-30", process_date: "2025-12-20" }, // processed in window, ex before it
    { id: "edge", ex_date: "2025-12-02", process_date: "2025-12-15" }, // exactly one year ago: excluded
    { id: "in", ex_date: "2026-06-01", process_date: "2026-06-20" },
    { id: "pending", ex_date: "2026-11-28", process_date: "2026-12-20" }, // ex passed, not yet processed
    { id: "future", ex_date: "2026-12-10", process_date: "2026-12-30" },
  ];
  assert.deepEqual(exDateInWindow(acts, "2025-12-02", "2026-12-02").map((a) => a.id), ["in", "pending"]);
});
