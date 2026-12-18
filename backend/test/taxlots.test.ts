import { test } from "node:test";
import assert from "node:assert/strict";
import { readHeader } from "../src/imports/csv.js";
import { stifelTaxLots } from "../src/imports/adapters/stifelTaxLots.js";
import { unrealizedGains, type LotRow } from "../src/portfolio/compute.js";

const HEADER =
  "Security Description,Symbol,CUSIP,Balance Sheet Type,Account Number,Quantity,Price,Market Value,Average Price,Cost Basis,Net Gain $,Net Gain %,Original Investment,Cumulative Return,Open Date,Holding Term,Daily Price Change,Daily Dollar Change,Daily Percentage Change";
const FILE = [
  HEADER,
  `"SCHWAB US DIVIDEND EQUITY ETF","SCHD",="808524797","Equity","41827365",50,33.63,1681.5,28.71,1435.5,246,17.14,1435.5,246,"2024-11-20","Long",-0.39,-19.5,-1.15`,
  `"FIRST TRUST STRATEGIC ALLOC 60/40 4Q26 MO RE","",="30346N158","Other","41827365",70,9.6825,677.78,10.06171,704.32,-26.54,-3.77,704.32,-26.54,"2026-10-16","Short",,,`,
  `"PGIM JENNISON GROWTH CL A","PJFAX",="74437E107","Equity","41829210",0.09,50.17,4.52,50.66667,4.56,-0.04,-0.88,,4.52,"2023-12-15","Long",-0.52,-0.05,-1.03`,
  `"NO BASIS","XYZ",="000000000","Equity","41829210",1,1,1,,,,,,,"2020-01-01","Long",,,`,
].join("\r\n");

test("stifelTaxLots matches by file name and header, dates from the file name", () => {
  assert.ok(stifelTaxLots.matches("MyUnrealizedTaxLots-12-15-26.csv", readHeader(FILE)));
  assert.ok(!stifelTaxLots.matches("MyHoldings-12-15-26.csv", readHeader(FILE)));
  assert.equal(stifelTaxLots.asOfDate("MyUnrealizedTaxLots-12-15-26.csv"), "2026-12-15");
});

test("stifelTaxLots parses lots: CUSIP-only UITs, reinvested lots, rows without a cost basis skipped", () => {
  const { records, errors, skipped } = stifelTaxLots.parse(FILE);
  assert.deepEqual(errors, []);
  assert.deepEqual(skipped, [{ sourceRow: 5, reason: "no Cost Basis" }]);
  assert.equal(records.length, 3);
  const [schd, uit, pj] = records;
  assert.deepEqual(schd.account, { institution: "Stifel", externalAccountNumber: "41827365", nickname: null });
  assert.equal(schd.costBasis, "1435.5");
  assert.equal(schd.openDate, "2024-11-20");
  assert.equal(schd.holdingTerm, "long");
  assert.equal(uit.instrument.symbol, null);
  assert.equal(uit.instrument.cusip, "30346N158");
  assert.equal(pj.originalInvestment, null);
});

test("stifelTaxLots reports bad rows instead of guessing", () => {
  const bad = [HEADER, `"X","X",="1","Equity","",1,1,1,1,1,0,0,1,0,"2020-01-01","Long",,,`, `"Y","Y",="2","Equity","1",1,1,1,1,1,0,0,1,0,"2020-13-01","Long",,,`].join("\n");
  const { errors } = stifelTaxLots.parse(bad);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /row 2: missing Account Number/);
  assert.match(errors[1], /row 3: invalid date/);
});

const lot = (instrumentId: number, quantity: string, costBasis: string, holdingTerm: string | null = "long", accountId = 1): LotRow => ({
  accountId,
  instrumentId,
  quantity,
  costBasis,
  holdingTerm,
});

test("unrealizedGains: reported value minus summed lot basis, across accounts and lots", () => {
  const g = unrealizedGains(
    [
      { instrumentId: 1, quantity: "60", value: "2117.40" },
      { instrumentId: 2, quantity: "1", value: "1049.24" },
    ],
    [lot(1, "50", "1435.5"), lot(1, "10", "304.4", "short", 2), lot(2, "1", "1194.07")],
  );
  assert.deepEqual(g.holdings[0], { instrumentId: 1, status: "ok", costBasis: "1739.9", gain: "377.5", gainPct: "0.21696649", lots: 2, long: 1, short: 1 });
  assert.equal(g.holdings[1].status, "ok");
  assert.equal((g.holdings[1] as { gain: string }).gain, "-144.83");
  assert.equal(g.costBasis, "2933.97");
  assert.equal(g.gain, "232.67");
  assert.equal(g.covered, 2);
  assert.deepEqual(g.excluded, []);
});

test("unrealizedGains: lot quantities within 0.1 of the statement count as a match (export rounding)", () => {
  const g = unrealizedGains(
    [
      { instrumentId: 1, quantity: "6.2981", value: "316" },
      { instrumentId: 2, quantity: "10.1", value: "500" },
      { instrumentId: 3, quantity: "10.11", value: "500" },
    ],
    [lot(1, "6.23", "100"), lot(1, "0.07", "1"), lot(2, "10", "400"), lot(3, "10", "400")],
  );
  assert.deepEqual(
    g.holdings.map((h) => h.status),
    ["ok", "ok", "mismatch"],
  );
  assert.equal((g.holdings[0] as { gain: string }).gain, "215");
});

test("unrealizedGains: differences worth up to $1 also match; larger ones report the gap", () => {
  const g = unrealizedGains(
    [
      { instrumentId: 1, quantity: "1000", value: "1000" }, // $1 a unit, 1 unit apart = $1.00
      { instrumentId: 2, quantity: "1000", value: "1000" }, // 1.01 units apart = $1.01
      { instrumentId: 3, quantity: "10", value: "1000" }, // $100 a unit, 0.1 apart = $10, within the unit limit
      { instrumentId: 4, quantity: "0", value: "0" },
    ],
    [lot(1, "999", "900"), lot(2, "998.99", "900"), lot(3, "10.1", "900"), lot(4, "5", "50")],
  );
  assert.deepEqual(
    g.holdings.map((h) => h.status),
    ["ok", "mismatch", "ok", "mismatch"],
  );
  const gap = g.holdings[1] as { differenceUnits: string; differenceValue: string | null };
  assert.equal(gap.differenceUnits, "-1.01");
  assert.equal(gap.differenceValue, "-1.01");
  assert.equal((g.holdings[3] as { differenceValue: string | null }).differenceValue, null);
});

test("unrealizedGains: cash skipped; no lots and quantity mismatches excluded from totals", () => {
  const g = unrealizedGains(
    [
      { instrumentId: 1, quantity: "60", value: "2000" },
      { instrumentId: 2, quantity: "10", value: "500" },
      { instrumentId: 3, quantity: "5", value: "100" },
      { instrumentId: 9, quantity: null, value: "358.59" },
    ],
    [lot(1, "60", "1500"), lot(2, "8", "300")],
    new Set([9]),
  );
  assert.deepEqual(
    g.holdings.map((h) => h.status),
    ["ok", "mismatch", "no_lots", "cash"],
  );
  assert.equal((g.holdings[1] as { lotQuantity: string }).lotQuantity, "8");
  assert.deepEqual(g.excluded, [2, 3]);
  assert.equal(g.gain, "500");
  assert.equal(g.gainPct, "0.33333333");
});
