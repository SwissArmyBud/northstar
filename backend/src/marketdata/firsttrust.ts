import { Decimal } from "decimal.js";
import { z } from "zod";
import { readConfigFile } from "../configFile.js";

// First Trust unit investment trusts. Neither Alpaca nor Tiingo carries UIT prices, but First Trust
// publishes each trust's daily NAV and its distributions on public pages (ftportfolios.com). There is
// no API, so this reads those pages: a site redesign makes the parsers throw (the security then shows
// as an error and falls back to the statement price) rather than store wrong numbers.
//
// Trusts are mapped by hand in config.json, CUSIP -> First Trust fund id (the `fundid` in the trust's
// page URL): "firstTrust": { "30346M598": 20667 }. Trusts mature and roll into new series with new
// CUSIPs, so each rollover is one more line. Only the fund id is sent to First Trust.

const BASE = "https://www.ftportfolios.com/Retail/dp";
const MIN_GAP_MS = 1_000; // one request a second: a handful of requests per trust, never a burst

const FirstTrustSection = z.record(
  z.string().trim().regex(/^[0-9A-Za-z]{9}$/, "keys must be 9-character CUSIPs"),
  z.number().int().positive("values must be First Trust fund ids (the fundid in the trust's page URL)"),
);

export interface FirstTrustMapping {
  /** Upper-cased CUSIP -> First Trust fund id. */
  funds: Map<string, number>;
  error: string | null;
}

/** The config.json "firstTrust" section. Missing means no mapping; invalid is reported, not thrown. */
export async function loadFirstTrustMapping(): Promise<FirstTrustMapping> {
  const file = await readConfigFile();
  if (!file.ok) return { funds: new Map(), error: file.missing ? null : file.reason };
  return parseFirstTrustSection(file.json.firstTrust);
}

export function parseFirstTrustSection(section: unknown): FirstTrustMapping {
  if (section === undefined) return { funds: new Map(), error: null };
  const parsed = FirstTrustSection.safeParse(section);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.length ? i.path.join(".") + ": " : ""}${i.message}`).join("; ");
    return { funds: new Map(), error: `"firstTrust" must map CUSIPs to fund ids, e.g. { "30346M598": 20667 }. ${issues}` };
  }
  return { funds: new Map(Object.entries(parsed.data).map(([cusip, id]) => [cusip.toUpperCase(), id])), error: null };
}

/** The page changed shape: nothing from it is used. */
export class FirstTrustFormatError extends Error {}

// ---------- HTTP ----------

let last = 0;
let tail: Promise<void> = Promise.resolve();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function slot(): Promise<void> {
  const s = tail.then(async () => {
    const wait = last + MIN_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
  });
  tail = s.catch(() => undefined);
  return s;
}

async function fetchPage(url: string, form?: Record<string, string>): Promise<string> {
  await slot();
  const res = await fetch(url, {
    method: form ? "POST" : "GET",
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; portfolio-tracker)",
      ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
    },
    body: form ? new URLSearchParams(form).toString() : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`First Trust ${res.status} ${res.statusText} for ${url.replace(BASE, "")}`);
  return res.text();
}

// ---------- parsing (pure) ----------

const decodeEntities = (s: string) =>
  s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
const cellText = (html: string) => decodeEntities(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
const rowsOf = (html: string) => [...html.matchAll(/<tr\b[\s\S]*?<\/tr>/gi)].map((m) => [...m[0].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => cellText(c[1])));

/** "12/3/2026" or "11/10/26" -> "2026-12-03". */
export function usDate(s: string): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(s.trim());
  if (!m) return null;
  const y = m[3].length === 2 ? `20${m[3]}` : m[3];
  return `${y}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
}

/** "$9.7035" -> "9.7035"; "Not Avail", "---", "N/A" -> null. */
export function money(s: string): string | null {
  const t = s.replace(/[$,\s]/g, "");
  return /^-?\d+(\.\d+)?$/.test(t) ? new Decimal(t).toString() : null;
}

function hiddenFields(html: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of html.matchAll(/<input\b[^>]*type="hidden"[^>]*>/gi)) {
    const name = /name="([^"]+)"/.exec(m[0])?.[1];
    if (name) out[name] = decodeEntities(/value="([^"]*)"/.exec(m[0])?.[1] ?? "");
  }
  return out;
}

function selectOptions(html: string, idSuffix: string) {
  const sel = new RegExp(`<select\\b[^>]*id="[^"]*${idSuffix}"[^>]*>([\\s\\S]*?)</select>`, "i").exec(html);
  if (!sel) return null;
  const options = [...sel[1].matchAll(/<option\b([^>]*)value="(\d+)"/gi)].map((m) => ({ value: Number(m[2]), selected: /selected/i.test(m[1]) }));
  return { values: options.map((o) => o.value), selected: options.find((o) => o.selected)?.value ?? null };
}

export interface NavRow {
  date: string;
  nav: string;
  /** Public offer price; null once the offering period is over ("Not Avail"). */
  offer: string | null;
}

export interface PriceHistoryPage {
  ticker: string | null;
  /** The trust has matured/terminated: its last NAV is final. */
  terminated: boolean;
  /** Whether the page lists this CUSIP (guards against a wrong fund id in the mapping). */
  listsCusip: (cusip: string) => boolean;
  month: number | null;
  year: number | null;
  years: number[];
  /** Months offered for the selected year. */
  months: number[];
  rows: NavRow[];
  form: Record<string, string>;
}

const PRICE_TABLE = "uc_DPPriceHistory_dgPrices";
const PRICE_FIELD = "ctl00$ContentPlaceHolder1$uc_DPPriceHistory$";

/** Parse a dppricehistory.aspx page: one month of daily NAVs plus the form state to ask for another month. */
export function parsePriceHistory(html: string): PriceHistoryPage {
  const at = html.indexOf(PRICE_TABLE);
  const month = selectOptions(html, "ddlMonth");
  const year = selectOptions(html, "ddlYear");
  // A month with no prices (before the trust started, after it terminated) has a message instead of a table.
  const noPrices = at < 0 && /No Pricing History is Available/i.test(html);
  if ((at < 0 && !noPrices) || !month || !year)
    throw new FirstTrustFormatError("First Trust price history page has changed (price table or month/year selector not found)");
  const [header, ...body]: (string[] | undefined)[] = noPrices ? [] : rowsOf(html.slice(html.lastIndexOf("<table", at), html.indexOf("</table>", at)));
  if (!noPrices && header?.join("|").toLowerCase() !== "date|public offer price|net asset value")
    throw new FirstTrustFormatError(`First Trust price table has changed (columns: ${header?.join(", ") ?? "none"})`);
  const rows: NavRow[] = [];
  for (const cells of body as string[][]) {
    const date = usDate(cells[0] ?? "");
    const nav = money(cells[2] ?? "");
    if (!date) continue; // blank / footer rows
    if (!nav) throw new FirstTrustFormatError(`First Trust price row for ${cells[0]} has no NAV ("${cells[2] ?? ""}")`);
    rows.push({ date, nav, offer: money(cells[1] ?? "") });
  }
  const text = html.toUpperCase();
  return {
    ticker: /Ticker:\s*([A-Z0-9]+)/.exec(html)?.[1] ?? null,
    terminated: /class="DPPageHeader">[^<]*\(Terminated\)/i.test(html),
    listsCusip: (cusip) => text.includes(cusip.toUpperCase()),
    month: month.selected,
    year: year.selected,
    years: year.values,
    months: month.values,
    rows: rows.sort((a, b) => a.date.localeCompare(b.date)),
    form: hiddenFields(html),
  };
}

export interface DistributionRow {
  recordDate: string;
  payableDate: string | null;
  reinvestDate: string | null;
  reinvestPrice: string | null;
  principal: string | null;
  income: string | null;
  /** Cash per unit: income + principal. */
  total: string;
}

/** Parse a dpdistributions.aspx page. Columns: record, distribution, reinvest date, reinvest price, reinvest interest, principal, income × (monthly, quarterly, semi-annual, annual). */
export function parseDistributions(html: string): { rows: DistributionRow[]; fullHistory: boolean } {
  const at = html.search(/Record\s*(<[^>]*>\s*)*Date/i);
  if (at < 0) throw new FirstTrustFormatError("First Trust distributions page has changed (table not found)");
  const table = html.slice(html.lastIndexOf("<table", at), html.indexOf("Sub-Totals", at) > 0 ? html.indexOf("Sub-Totals", at) : undefined);
  const all = rowsOf(table);
  const headerText = all.slice(0, 3).flat().join(" ").toLowerCase();
  for (const col of ["record date", "distribution date", "principal distributions", "income distributions", "monthly", "annual"])
    if (!headerText.includes(col)) throw new FirstTrustFormatError(`First Trust distributions table has changed (no "${col}" column)`);

  const rows: DistributionRow[] = [];
  for (const cells of all) {
    const recordDate = usDate(cells[0] ?? "");
    if (!recordDate) continue;
    if (cells.length !== 10) throw new FirstTrustFormatError(`First Trust distribution row for ${cells[0]} has ${cells.length} columns, expected 10`);
    const principal = money(cells[5]);
    const incomes = cells.slice(6).map(money).filter((x): x is string => x != null);
    const income = incomes.length ? incomes.reduce((a, b) => a.plus(b), new Decimal(0)).toString() : null;
    rows.push({
      recordDate,
      payableDate: usDate(cells[1]),
      reinvestDate: usDate(cells[2]),
      reinvestPrice: money(cells[3]),
      principal,
      income,
      total: new Decimal(income ?? 0).plus(principal ?? 0).toString(),
    });
  }
  // The date filter defaults to the whole life of the trust; if that ever changes, say so.
  const min = Object.entries(hiddenFields(html)).find(([k]) => k.endsWith("$hfFromMinDate"))?.[1];
  const input = /<input\b[^>]*\$txtFromDate"[^>]*>/i.exec(html)?.[0];
  const shown = input && /value="([^"]*)"/.exec(input)?.[1];
  const fullHistory = !min || !shown || usDate(shown) === usDate(min);
  return { rows: rows.sort((a, b) => a.recordDate.localeCompare(b.recordDate)), fullHistory };
}

// ---------- fetching ----------

const ym = (date: string) => ({ year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) });

/**
 * Daily NAVs from `from` (YYYY-MM-DD) to the latest published, walking back a month at a time from the
 * current month (one GET, then one POST per earlier month). Stops at `from`'s month, or at the first
 * empty month before the trust's first price.
 */
export async function fetchNavHistory(fundId: number, from: string) {
  const url = `${BASE}/dppricehistory.aspx?fundid=${fundId}`;
  const first = parsePriceHistory(await fetchPage(url));
  if (first.month == null || first.year == null) throw new FirstTrustFormatError("First Trust price history page shows no selected month");
  const minYear = Math.min(...first.years);
  const stop = ym(from);
  const rows = [...first.rows];
  let requests = 1;
  let { year, month } = { year: first.year, month: first.month };
  let seen = rows.length > 0;
  for (;;) {
    month -= 1;
    if (month === 0) {
      month = 12;
      year -= 1;
    }
    if (year < minYear || year < stop.year || (year === stop.year && month < stop.month)) break;
    if (year === first.year && !first.months.includes(month)) break; // not offered: before the trust started
    const page = parsePriceHistory(
      await fetchPage(url, { ...first.form, [`${PRICE_FIELD}ddlMonth`]: String(month), [`${PRICE_FIELD}ddlYear`]: String(year), [`${PRICE_FIELD}btnSubmit`]: "List Price History" }),
    );
    requests++;
    if (page.month !== month || page.year !== year) {
      // A month the selector doesn't offer (before the trust started) resets the page to its first month.
      const got = (page.year ?? 0) * 12 + (page.month ?? 0);
      if (got > year * 12 + month) break;
      throw new FirstTrustFormatError(`First Trust returned ${page.month}/${page.year} when asked for ${month}/${year}`);
    }
    if (!page.rows.length && seen) break; // before the trust's first price
    seen ||= page.rows.length > 0;
    rows.push(...page.rows);
  }
  const unique = [...new Map(rows.filter((r) => r.date >= from).map((r) => [r.date, r])).values()].sort((a, b) => a.date.localeCompare(b.date));
  return { ticker: first.ticker, terminated: first.terminated, listsCusip: first.listsCusip, rows: unique, requests };
}

export async function fetchDistributions(fundId: number) {
  return parseDistributions(await fetchPage(`${BASE}/dpdistributions.aspx?fundid=${fundId}`));
}

export const firstTrustPage = (fundId: number) => `${BASE}/dpsummary.aspx?fundid=${fundId}`;
