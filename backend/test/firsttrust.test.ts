import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePriceHistory, parseDistributions, parseFirstTrustSection, usDate, money, FirstTrustFormatError } from "../src/marketdata/firsttrust.js";
import { firstTrustDistributions, previousWeekday, UIT_TERMINATION } from "../src/marketdata/sync.js";

// Markup trimmed from the real ftportfolios.com pages (ASP.NET WebForms), keeping what the parsers rely on.

const priceCell = (v: string) => `<td class="DPPortPagesBody">\n\t\t\t\t\t${v}\n\t\t\t\t</td>`;
const pricePage = (rows: [string, string, string][], opts: { header?: string[]; month?: number; year?: number } = {}) => `
<html><body><span>Target Dividend Blend, 4th Qtr 2026 &nbsp;Ticker: FNUELX </span>
<form method="post" action="./dppricehistory.aspx?fundid=20667" id="form1">
<input type="hidden" name="__VIEWSTATE" id="__VIEWSTATE" value="abc&amp;def" />
<input type="hidden" name="__EVENTVALIDATION" id="__EVENTVALIDATION" value="xyz" />
<select name="ctl00$ContentPlaceHolder1$uc_DPPriceHistory$ddlMonth" id="ContentPlaceHolder1_uc_DPPriceHistory_ddlMonth" class="DPPortPagesBody">
  <option value="10">October</option><option value="11">November</option><option ${opts.month === 11 ? "" : 'selected="selected" '}value="12">December</option>
</select>
<select name="ctl00$ContentPlaceHolder1$uc_DPPriceHistory$ddlYear" id="ContentPlaceHolder1_uc_DPPriceHistory_ddlYear" class="DPPortPagesBody">
  <option selected="selected" value="${opts.year ?? 2026}">${opts.year ?? 2026}</option>
</select>
<table cellspacing="0" id="ContentPlaceHolder1_uc_DPPriceHistory_dgPrices">
  <tr class="DPSectionTitle">${(opts.header ?? ["Date", "Public Offer Price", "Net Asset Value"]).map((h) => `<td class="DPSectionTitle">${h}</td>`).join("")}</tr>
  ${rows.map((r) => `<tr class="DPPortPagesBody">${r.map(priceCell).join("")}</tr>`).join("\n")}
</table>
<a href="x">CUSIP 30346M598</a>
</form></body></html>`;

test("price history: daily NAVs, ascending, offer price optional", () => {
  const p = parsePriceHistory(
    pricePage([
      ["12/3/2026", "$9.8355", "$9.7035"],
      ["12/2/2026", "Not Avail", "$9.7435"],
    ]),
  );
  assert.equal(p.ticker, "FNUELX");
  assert.deepEqual(p.rows, [
    { date: "2026-12-02", nav: "9.7435", offer: null },
    { date: "2026-12-03", nav: "9.7035", offer: "9.8355" },
  ]);
  assert.equal(p.month, 12);
  assert.equal(p.year, 2026);
  assert.deepEqual(p.years, [2026]);
  assert.equal(p.form.__VIEWSTATE, "abc&def");
  assert.ok(p.listsCusip("30346m598"));
  assert.ok(!p.listsCusip("30346M599"));
});

test("price history: an empty month is no rows, not an error", () => {
  assert.deepEqual(parsePriceHistory(pricePage([])).rows, []);
  // Months with no prices at all replace the table with a message.
  const noTable = pricePage([]).replace(/<table cellspacing="0" id="ContentPlaceHolder1_uc_DPPriceHistory_dgPrices">[\s\S]*?<\/table>/, "<span>No Pricing History is Available for Selected Time Period.</span>");
  assert.ok(!noTable.includes("dgPrices"));
  assert.deepEqual(parsePriceHistory(noTable).rows, []);
});

test("price history: terminated trusts are recognised from the page header", () => {
  assert.equal(parsePriceHistory(pricePage([])).terminated, false);
  const ended = pricePage([]).replace("<span>Target Dividend Blend, 4th Qtr 2026 &nbsp;", '<span class="DPPageHeader">Target Dividend Blend, 3rd Qtr 2025&nbsp;(Terminated)&nbsp;</span><span>');
  assert.equal(parsePriceHistory(ended).terminated, true);
});

test("price history: changed columns or a row without NAV are format errors", () => {
  assert.throws(() => parsePriceHistory(pricePage([], { header: ["Date", "NAV", "Public Offer Price"] })), FirstTrustFormatError);
  assert.throws(() => parsePriceHistory(pricePage([["12/3/2026", "$9.8355", "Not Avail"]])), FirstTrustFormatError);
  assert.throws(() => parsePriceHistory("<html><body>Page not found</body></html>"), FirstTrustFormatError);
});

const distPage = (rows: string[][], from = "10/12/2026") => `
<input type="hidden" name="ctl00$ContentPlaceHolder1$DPDistributions$hfFromMinDate" id="x" value="10/12/2026" />
<input name="ctl00$ContentPlaceHolder1$DPDistributions$txtFromDate" type="text" value="${from}" id="ContentPlaceHolder1_DPDistributions_txtFromDate" />
<table><tr><td><span class="disclaimer">* All distributions are considered estimated until Record Date.</span>
<table>
 <tr><td rowspan="2">Record<br/>Date *</td><td rowspan="2">Distribution<br/>Date</td><td rowspan="2">Reinvest<br/>Date</td><td rowspan="2">Reinvest<br/>Price **</td>
     <td rowspan="2">Reinvest<br/>Interest</td><td rowspan="2">Principal<br/>Distributions<br/>(per unit)</td><td colspan="4">Income Distributions (per unit)</td></tr>
 <tr><td>Monthly</td><td>Quarterly</td><td>Semi-Annual</td><td>Annual</td></tr>
 ${rows.map((r) => `<tr>${r.map((c) => `<td class="DPPortPagesBody">${c}</td>`).join("")}</tr>`).join("\n")}
 <tr><td></td><td></td><td></td><td>Sub-Totals:</td><td></td></tr>
 <tr><td></td><td></td><td></td><td>2026</td><td>---</td><td>$0.01470</td></tr>
</table></td></tr></table>`;

test("distributions: income columns plus principal, dates parsed", () => {
  const d = parseDistributions(
    distPage([
      ["11/10/26", "11/25/26", "11/24/26", "$9.57520", "N/A", "---", "$0.01470", "---", "---", "---"],
      ["12/10/26", "12/24/26", "12/23/26", "---", "N/A", "$0.10000", "$0.01500", "---", "---", "---"],
    ]),
  );
  assert.equal(d.fullHistory, true);
  assert.deepEqual(d.rows[0], {
    recordDate: "2026-11-10",
    payableDate: "2026-11-25",
    reinvestDate: "2026-11-24",
    reinvestPrice: "9.5752",
    principal: null,
    income: "0.0147",
    total: "0.0147",
  });
  assert.equal(d.rows[1].total, "0.115");
  assert.equal(d.rows[1].reinvestPrice, null);
});

test("distributions: partial history is flagged; a changed table is a format error", () => {
  assert.equal(parseDistributions(distPage([], "11/01/2026")).fullHistory, false);
  assert.throws(() => parseDistributions(distPage([]).replace("Principal", "Capital")), FirstTrustFormatError);
  assert.throws(() => parseDistributions(distPage([["11/10/26", "11/25/26", "$0.01470"]])), FirstTrustFormatError);
});

test("distributions become cash dividends; estimates after today wait", () => {
  const rows = firstTrustDistributions(
    7,
    20667,
    [
      { recordDate: "2026-11-10", payableDate: "2026-11-25", reinvestDate: null, reinvestPrice: null, principal: null, income: "0.0147", total: "0.0147" },
      { recordDate: "2026-12-10", payableDate: "2026-12-24", reinvestDate: null, reinvestPrice: null, principal: null, income: "0.015", total: "0.015" },
    ],
    "2026-12-03",
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].type, "cash_dividend");
  assert.equal(rows[0].source, "firsttrust");
  assert.equal(rows[0].sourceId, "20667:2026-11-10");
  assert.equal(rows[0].exDate, "2026-11-10");
  assert.equal(rows[0].rate, "0.0147");
});

test("config mapping: CUSIP -> fund id, validated", () => {
  const ok = parseFirstTrustSection({ "30346m598": 20667 });
  assert.equal(ok.error, null);
  assert.equal(ok.funds.get("30346M598"), 20667);
  assert.equal(parseFirstTrustSection(undefined).funds.size, 0);
  assert.match(parseFirstTrustSection({ FNUELX: 20667 }).error ?? "", /CUSIP/);
  assert.match(parseFirstTrustSection({ "30346M598": "20667" }).error ?? "", /firstTrust/);
});

test("helpers: US dates, money, previous weekday", () => {
  assert.equal(usDate("1/2/26"), "2026-01-02");
  assert.equal(usDate("12/31/2025"), "2025-12-31");
  assert.equal(usDate("Sub-Totals:"), null);
  assert.equal(money("$1,234.50"), "1234.5");
  assert.equal(money("Not Avail"), null);
  assert.equal(previousWeekday("2026-12-03"), "2026-12-02"); // Thu -> Wed
  assert.equal(previousWeekday("2026-12-07"), "2026-12-04"); // Mon -> Fri
});

test("terminated trust: the final principal payout is not a dividend; income in it still is", () => {
  const row = (recordDate: string, principal: string | null, income: string | null, total: string) =>
    ({ recordDate, payableDate: null, reinvestDate: null, reinvestPrice: null, principal, income, total });
  const dist = [row("2026-09-10", null, "0.0498", "0.0498"), row("2026-10-09", "11.9259", "0.01", "11.9359")];

  const live = firstTrustDistributions(9, 19494, dist, "2026-12-03"); // not known to be terminated
  assert.deepEqual(live.map((r) => [r.type, r.rate]), [["cash_dividend", "0.0498"], ["cash_dividend", "11.9359"]]);

  const ended = firstTrustDistributions(9, 19494, dist, "2026-12-03", "2026-10-09");
  assert.deepEqual(
    ended.map((r) => [r.type, r.rate, r.sourceId]),
    [
      ["cash_dividend", "0.0498", "19494:2026-09-10"],
      ["cash_dividend", "0.01", "19494:2026-10-09"],
      [UIT_TERMINATION, "11.9259", "19494:2026-10-09:termination"],
    ],
  );
  // Principal paid before the final NAV (return of capital along the way) stays a distribution.
  const early = firstTrustDistributions(9, 19494, [row("2026-05-10", "0.1", null, "0.1")], "2026-12-03", "2026-10-09");
  assert.deepEqual(early.map((r) => r.type), ["cash_dividend"]);
});
