import { test } from "node:test";
import assert from "node:assert/strict";
import { Decimal } from "decimal.js";
import { buildGroupMapping, UNASSIGNED } from "../src/groups/config.js";
import { totalsByAt, valueHistoryBy, totalAt, type PositionRow } from "../src/portfolio/compute.js";

const INSTS = [
  { id: 1, symbol: "CASY", cusip: "147528103" },
  { id: 2, symbol: "COKE", cusip: "191098102" },
  { id: 3, symbol: null, cusip: "912828XX0" }, // e.g. a Treasury with no ticker
  { id: 4, symbol: "SPAXX", cusip: null },
];

test("maps by symbol or CUSIP, case-insensitive; unmapped goes to Unassigned", () => {
  const m = buildGroupMapping(
    [
      { name: "Growth", targetPct: 50, securities: ["casy"] },
      { name: "Income", targetPct: 40.5, securities: ["COKE", "912828xx0"] },
    ],
    INSTS,
  );
  assert.deepEqual(m.errors, []);
  assert.deepEqual([1, 2, 3, 4].map(m.groupOf), ["Growth", "Income", "Income", UNASSIGNED]);
  assert.deepEqual(m.names, ["Growth", "Income", UNASSIGNED]);
  assert.equal(m.groups[1].target, "0.405");
});

test("no groups section means no groups and no errors", () => {
  const m = buildGroupMapping(undefined, INSTS);
  assert.deepEqual([m.groups, m.errors, m.groupOf(1)], [[], [], UNASSIGNED]);
});

test("a security in two groups is an error and nothing is mapped", () => {
  const m = buildGroupMapping(
    [
      { name: "A", securities: ["CASY"] },
      { name: "B", securities: ["casy"] },
    ],
    INSTS,
  );
  assert.equal(m.errors.length, 1);
  assert.match(m.errors[0], /casy is in both "A" and "B"/i);
  assert.equal(m.groupOf(1), UNASSIGNED);
  assert.deepEqual(m.groups, []);
});

test("symbol in one group and CUSIP in another is the same double mapping", () => {
  const m = buildGroupMapping(
    [
      { name: "A", securities: ["COKE"] },
      { name: "B", securities: ["191098102"] },
    ],
    INSTS,
  );
  assert.equal(m.errors.length, 1);
  assert.match(m.errors[0], /COKE is mapped to "A" and "B"/);
});

test("duplicate names, reserved name and bad shape are errors", () => {
  assert.equal(buildGroupMapping([{ name: "A" }, { name: "a" }], INSTS).errors.length, 1);
  assert.match(buildGroupMapping([{ name: "unassigned" }], INSTS).errors[0], /reserved/);
  assert.equal(buildGroupMapping({ Income: ["COKE"] }, INSTS).errors.length, 1);
  assert.equal(buildGroupMapping([{ name: "A", targetPct: 150 }], INSTS).errors.length, 1);
});

test("warns on unknown identifiers and targets over 100%", () => {
  const m = buildGroupMapping(
    [
      { name: "A", targetPct: 70, securities: ["CASY", "NVDA"] },
      { name: "B", targetPct: 40, securities: [] },
    ],
    INSTS,
  );
  assert.deepEqual(m.errors, []);
  assert.equal(m.warnings.length, 2);
  assert.match(m.warnings.join(" "), /110%/);
  assert.match(m.warnings.join(" "), /NVDA/);
});

const pos = (accountId: number, asOfDate: string, instrumentId: number, marketValue: string): PositionRow => ({
  accountId, asOfDate, instrumentId, quantity: "1", price: marketValue, marketValue, estimatedAnnualIncome: "0",
});
const ROWS = [
  pos(1, "2026-12-09", 1, "0.1"),
  pos(2, "2026-12-09", 1, "0.2"), // same security, two accounts: counted once in its group
  pos(1, "2026-12-09", 2, "0.3"),
  pos(1, "2026-12-09", 4, "0.4"),
  pos(1, "2026-12-10", 1, "0.5"),
];

test("group totals reconcile exactly to the consolidated total, and empty groups are zero", () => {
  const m = buildGroupMapping([{ name: "Growth", securities: ["CASY"] }, { name: "Income", securities: ["COKE"] }], INSTS);
  const t = totalsByAt(ROWS, "2026-12-09", m.groupOf, m.names);
  assert.deepEqual(t.map((x) => [x.key, x.value, x.share, x.holdings]), [
    ["Growth", "0.3", "0.3", 1],
    ["Income", "0.3", "0.3", 1],
    [UNASSIGNED, "0.4", "0.4", 1],
  ]);
  const sum = t.reduce((a, x) => a.plus(x.value), new Decimal(0)).toString();
  assert.equal(sum, totalAt(ROWS, "2026-12-09"));

  const h = valueHistoryBy(ROWS, m.groupOf, m.names);
  assert.deepEqual(h[1], { date: "2026-12-10", total: "0.5", by: { Growth: "0.5", Income: "0", [UNASSIGNED]: "0" } });
});

test('"cash": true claims every cash balance; only one group may hold cash', () => {
  const insts = [...INSTS, { id: 5, symbol: null, cusip: null, instrumentType: "cash" }, { id: 6, symbol: null, cusip: null, instrumentType: "cash" }];
  const m = buildGroupMapping([{ name: "Growth", securities: ["CASY"] }, { name: "Cash Reserves", cash: true }], insts);
  assert.deepEqual(m.errors, []);
  assert.deepEqual([1, 5, 6].map(m.groupOf), ["Growth", "Cash Reserves", "Cash Reserves"]);
  const two = buildGroupMapping([{ name: "A", cash: true }, { name: "B", cash: true }], insts);
  assert.match(two.errors[0], /Only one group can hold cash/);
});
