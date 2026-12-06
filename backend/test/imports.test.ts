import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanCell, parseUsDate, decimalOrNull, dateFromFileName, readHeader } from "../src/imports/csv.js";
import { stifelHoldings } from "../src/imports/adapters/stifelHoldings.js";
import { stifelActivity, parseAccountDetails } from "../src/imports/adapters/stifelActivity.js";
import { applyCutoff, assignDedupeKeys } from "../src/imports/rules.js";

const HOLDINGS_HEADER =
  "Symbol,CUSIP,OSISymbol,Security Description,Account Nickname,Institution Name,Account Number,Account Name,Asset Classification,Quantity,Price,Estimated Yield,Market Value,Daily Price Change,Daily Dollar Change,Daily Percentage Change,Estimated Annual Income,Holding Percent,Maturity Date,Coupon Rate,Product Type,Analyst Rating,Target Price,Last Research Date";
const HOLDINGS = [
  HOLDINGS_HEADER,
  `"CASY",="147528103",,"CASEYS GENL STORES INC","Porter Allison","Stifel","29557949",,"Equity",2,701.86,0.38,1403.72,10.31,247.44,1.49,62.38888,0.9157076721496319,,,"Common Stock","Buy",800,"12/02/2026"`,
  `"COKE",="191098102",,"COCA-COLA CONSOLIDATED INC","Porter Allison","Stifel","29351844",,"Equity",8.5,220.32,0.47,1872.72,6.02,481.6,2.81,79.9939,0.95,,,"Common Stock",,,""`,
].join("\r\n");

const ACTIVITY_HEADER =
  "Symbol,Merchant Name,Amount,Date,Account Name,Account Details,Category,Subcategory,Transaction Type,Price,Quantity,Description,CUSIP,Id,Source,Note,Update Date";
const activityRow = (date: string, amount: string, type: string, id: string, qty = "", price = "") =>
  `"CASY","CASEYS GENL STORES INC",${amount},"${date}","Porter Allison","Stifel - 2955-7949 - Shared","x","y","${type}",${price},${qty},"desc",="147528103",${id ? `="${id}"` : ""},"CSH",,`;

// ---------- csv helpers ----------

test("cleanCell strips Excel ='...' wrapper", () => {
  assert.equal(cleanCell('="147528103"'), "147528103");
  assert.equal(cleanCell("  CASY "), "CASY");
});

test("parseUsDate handles MM-DD-YY and MM/DD/YYYY and rejects impossible dates", () => {
  assert.equal(parseUsDate("11-13-26"), "2026-11-13");
  assert.equal(parseUsDate("12/02/2026"), "2026-12-02");
  assert.throws(() => parseUsDate("02-30-26"));
  assert.throws(() => parseUsDate("2026-11-13"));
});

test("decimalOrNull preserves exact strings and rejects non-decimals", () => {
  assert.equal(decimalOrNull("0.9157076721496319"), "0.9157076721496319");
  assert.equal(decimalOrNull("-10166.48"), "-10166.48");
  assert.equal(decimalOrNull("1,234.50"), "1234.50");
  assert.equal(decimalOrNull(""), null);
  assert.throws(() => decimalOrNull("1e5"));
  assert.throws(() => decimalOrNull("$5"));
});

test("dateFromFileName reads MM-DD-YY suffix", () => {
  assert.equal(dateFromFileName("MyHoldings-12-09-26.csv"), "2026-12-09");
  assert.equal(dateFromFileName("holdings.csv"), null);
});

// ---------- holdings adapter ----------

test("holdings adapter matches and parses positions", () => {
  assert.ok(stifelHoldings.matches("MyHoldings-12-09-26.csv", readHeader(HOLDINGS)));
  assert.ok(!stifelHoldings.matches("MyActivity-12-09-26.csv", readHeader(HOLDINGS)));

  const { records, errors } = stifelHoldings.parse(HOLDINGS);
  assert.deepEqual(errors, []);
  assert.equal(records.length, 2);
  const [casy, coke] = records;
  assert.equal(casy.instrument.cusip, "147528103");
  assert.equal(casy.instrument.instrumentType, "common_stock");
  assert.equal(casy.account.externalAccountNumber, "29557949");
  assert.equal(casy.quantity, "2");
  assert.equal(casy.marketValue, "1403.72");
  assert.equal(casy.sourceRow, 2);
  assert.equal(coke.quantity, "8.5"); // fractional shares kept exactly
  assert.equal(coke.raw["Last Research Date"], "");
});

test("holdings adapter reports row errors instead of guessing", () => {
  const bad = HOLDINGS_HEADER + "\r\n" + `"X",="1",,"X","n","Stifel","",,"Equity",abc,1,,1,,,,,,,,"Common Stock",,,""`;
  const { records, errors } = stifelHoldings.parse(bad);
  assert.equal(records.length, 0);
  assert.match(errors[0], /row 2: missing Account Number/);
});

// ---------- activity adapter ----------

test("parseAccountDetails normalizes dashed account numbers", () => {
  assert.deepEqual(parseAccountDetails("Stifel - 2955-7949 - Shared"), { institution: "Stifel", number: "29557949" });
  assert.throws(() => parseAccountDetails("garbage"));
});

test("activity adapter maps types and keeps missing fields null", () => {
  const text = [
    ACTIVITY_HEADER,
    activityRow("11-13-26", "15.6", "DIVIDEND", "2668302875572949090112"),
    activityRow("08-12-26", "-1676.08", "ASSET BOUGHT", "", "2", "838.04"),
    activityRow("08-12-26", "1", "SOMETHING NEW", ""),
  ].join("\r\n");
  const { records, errors } = stifelActivity.parse(text);
  assert.deepEqual(errors, []);
  assert.equal(records[0].type, "dividend");
  assert.equal(records[0].externalId, "2668302875572949090112");
  assert.equal(records[0].quantity, null);
  assert.equal(records[0].tradeDate, "2026-11-13");
  assert.equal(records[1].type, "buy");
  assert.equal(records[1].externalId, null);
  assert.equal(records[1].amount, "-1676.08");
  assert.equal(records[2].type, "other");
  assert.equal(records[2].sourceType, "SOMETHING NEW");
});

test("mixed CRLF/LF line endings parse as separate rows", () => {
  const text =
    ACTIVITY_HEADER + "\r\n" +
    activityRow("11-13-26", "1", "DIVIDEND", "A") + "\n" +
    activityRow("11-14-26", "2", "DIVIDEND", "B") + "\n";
  const { records, errors } = stifelActivity.parse(text);
  assert.deepEqual(errors, []);
  assert.deepEqual(records.map((r) => r.externalId), ["A", "B"]);
});

test("a row with the wrong column count fails the parse rather than shifting fields", () => {
  const text = ACTIVITY_HEADER + "\n" + `"CASY",15.6,"11-13-26"` + "\n";
  assert.throws(() => stifelActivity.parse(text), /Record Length/i);
});

// ---------- cutoff & dedupe ----------

test("applyCutoff drops strictly older records and keeps the cutoff date", () => {
  const recs = [{ tradeDate: "2026-08-11" }, { tradeDate: "2026-08-12" }, { tradeDate: "2026-11-13" }];
  const { kept, skippedOld } = applyCutoff(recs, "2026-08-12");
  assert.deepEqual(kept.map((r) => r.tradeDate), ["2026-08-12", "2026-11-13"]);
  assert.deepEqual(skippedOld.map((r) => r.tradeDate), ["2026-08-11"]);
  assert.equal(applyCutoff(recs, null).kept.length, 3);
});

test("dedupe keys: source Id when present, stable content hash otherwise", () => {
  const text = [
    ACTIVITY_HEADER,
    activityRow("11-13-26", "15.6", "DIVIDEND", "ABC"),
    activityRow("08-12-26", "-1676.08", "ASSET BOUGHT", "", "2", "838.04"),
    activityRow("08-12-26", "-1676.08", "ASSET BOUGHT", "", "2", "838.04"), // genuine identical second trade
  ].join("\r\n");
  const first = stifelActivity.parse(text).records;
  const k1 = assignDedupeKeys(first);
  assert.equal(k1.get(first[0]), "Stifel:29557949:id:ABC");
  assert.notEqual(k1.get(first[1]), k1.get(first[2]));
  assert.match(k1.get(first[1])!, /:1$/);
  assert.match(k1.get(first[2])!, /:2$/);

  // Re-exported file yields identical keys, so re-import is a no-op.
  const again = stifelActivity.parse(text).records;
  const k2 = assignDedupeKeys(again);
  assert.deepEqual(again.map((r) => k2.get(r)), first.map((r) => k1.get(r)));
});

// ---------- cash rows ----------

const CASH_ROWS = [
  `,,,"STIFEL FDIC INSURED BANK DEPOSIT FOR RETIREMENT ACCT","Porter Allison","Stifel","29351844",,"Cash and Equivalents",,,,40.7,,,,,0.2292659527763145,,,"Cash Product",,,""`,
  `,,,"STIFEL FDIC INSURED BANK DEPOSIT PROGRAM","Porter Allison","Stifel","29557949",,"Cash and Equivalents",,,,358.59,,,,,1.8723139776360267,,,"Cash Product",,,""`,
];

test("holdings adapter accepts cash sweep rows without identifiers, quantity or price", () => {
  const { records, errors } = stifelHoldings.parse([HOLDINGS, ...CASH_ROWS].join("\r\n"));
  assert.deepEqual(errors, []);
  assert.equal(records.length, 4);
  const cash = records[3];
  assert.deepEqual(cash.instrument, {
    cusip: null,
    symbol: null,
    name: "STIFEL FDIC INSURED BANK DEPOSIT PROGRAM",
    instrumentType: "cash",
    assetClassification: "Cash and Equivalents",
  });
  assert.equal(cash.quantity, null);
  assert.equal(cash.price, null);
  assert.equal(cash.marketValue, "358.59");
  assert.equal(cash.account.externalAccountNumber, "29557949");
});

test("an identifier-less row that is not cash is still an error", () => {
  const notCash = CASH_ROWS[1].replace("Cash and Equivalents", "Equity").replace("Cash Product", "Common Stock");
  const { records, errors } = stifelHoldings.parse([HOLDINGS_HEADER, notCash].join("\r\n"));
  assert.equal(records.length, 0);
  assert.match(errors[0], /missing both CUSIP and Symbol \(and not a cash row\)/);
});

test("a cash row with no market value is skipped and reported, not an error", () => {
  const noValue = CASH_ROWS[1].replace(",358.59,", ",,");
  const r = stifelHoldings.parse([HOLDINGS_HEADER, CASH_ROWS[0], noValue].join("\r\n"));
  assert.deepEqual(r.errors, []);
  assert.equal(r.records.length, 1);
  assert.deepEqual(r.skipped, [{ sourceRow: 3, reason: "cash row with no Market Value" }]);
});

test("preferreds and UITs parse with their types; a blank symbol is null", () => {
  const rows = [
    HOLDINGS_HEADER,
    `"WFC'L",="949746804",,"WELLS FARGO & COMPANY PERPETUAL PFD CONVERTIBLE CL A 7.5%","Porter Allison","Stifel","29351844",,"Fixed Income",1,1047.5,7.16,147.5,,,,,,,7.5,"Preferred Stock",,,""`,
    `"",="30346M598",,"FIRST TRUST TARGET DIV BLEND 4Q26 MO RE","Porter Allison","Stifel","29557949",,"Other",70,10.04,,702.8,,,,,,,,"UIT",,,""`,
  ].join("\r\n");
  const { records, errors } = stifelHoldings.parse(rows);
  assert.deepEqual(errors, []);
  assert.deepEqual(records.map((r) => [r.instrument.symbol, r.instrument.cusip, r.instrument.instrumentType, r.quantity, r.price]), [
    ["WFC'L", "949746804", "preferred", "1", "1047.5"],
    [null, "30346M598", "uit", "70", "10.04"],
  ]);
});

test("product types: singular and plural Stifel labels map the same", async () => {
  const { mapProductType } = await import("../src/imports/adapters/stifelHoldings.js");
  assert.equal(mapProductType("Exchange Traded Funds"), "etf");
  assert.equal(mapProductType("ETF"), "etf");
  assert.equal(mapProductType("Mutual Funds"), "fund");
  assert.equal(mapProductType("UIT"), "uit");
  assert.equal(mapProductType("Something New"), "other");
});

test("activity rows with a blank Amount are skipped; a malformed Amount still fails", () => {
  const text = [ACTIVITY_HEADER, activityRow("12/01/2026", "15.6", "DIVIDEND", "1"), activityRow("12/01/2026", "", "DIVIDEND", "2")].join("\r\n");
  const r = stifelActivity.parse(text);
  assert.deepEqual(r.errors, []);
  assert.equal(r.records.length, 1);
  assert.deepEqual(r.skipped, [{ sourceRow: 3, reason: "no Amount" }]);

  const bad = stifelActivity.parse([ACTIVITY_HEADER, activityRow("12/01/2026", "abc", "DIVIDEND", "3")].join("\r\n"));
  assert.equal(bad.records.length, 0);
  assert.match(bad.errors[0], /invalid decimal/);
});
