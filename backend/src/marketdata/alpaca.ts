import type { AlpacaCredentials } from "./credentials.js";

// Thin client for Alpaca Market Data (https://docs.alpaca.markets).
// Only stock symbols are sent to Alpaca; no account or holdings data leaves this machine.

export class AlpacaError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface Bar { t: string; o: number; h: number; l: number; c: number; v: number; n?: number; vw?: number }
export interface Trade { t: string; p: number; s: number; x: string }
export interface Snapshot {
  latestTrade?: Trade | null;
  dailyBar?: Bar | null;
  prevDailyBar?: Bar | null;
  minuteBar?: Bar | null;
}

export interface CashDividend {
  id: string;
  symbol: string;
  cusip?: string | null;
  rate: number;
  special: boolean;
  foreign: boolean;
  sub_type?: string;
  process_date: string;
  ex_date: string;
  record_date?: string | null;
  payable_date?: string | null;
}

export interface Split {
  id: string;
  symbol: string;
  cusip?: string | null; // forward splits
  old_cusip?: string | null; // reverse splits
  new_cusip?: string | null;
  old_rate: number;
  new_rate: number;
  process_date: string;
  ex_date: string;
  record_date?: string | null;
  payable_date?: string | null;
}

// ---------- rate limiting ----------
// One limiter for every Alpaca call in this process (sync and Research). Requests are spaced to
// creds.requestsPerMinute; a 429 waits for X-RateLimit-Reset and retries.

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let nextSlot = 0;
let queueTail: Promise<void> = Promise.resolve();

export const rateLimit = {
  limit: null as number | null,
  remaining: null as number | null,
  resetAt: null as string | null,
  requests: 0,
  throttled429: 0,
};

/** Reserve the next request slot (serialized so concurrent callers can't share a slot). */
function acquire(perMinute: number): Promise<void> {
  const spacing = 60_000 / perMinute;
  const slot = queueTail.then(async () => {
    const wait = nextSlot - Date.now();
    if (wait > 0) await sleep(wait);
    nextSlot = Math.max(Date.now(), nextSlot) + spacing;
  });
  queueTail = slot.catch(() => undefined);
  return slot;
}

function recordRateHeaders(res: Response) {
  const n = (h: string) => {
    const v = res.headers.get(h);
    return v == null || v === "" ? null : Number(v);
  };
  rateLimit.limit = n("x-ratelimit-limit") ?? rateLimit.limit;
  rateLimit.remaining = n("x-ratelimit-remaining") ?? rateLimit.remaining;
  const reset = n("x-ratelimit-reset");
  if (reset != null) rateLimit.resetAt = new Date(reset * 1000).toISOString();
}

function get<T>(creds: AlpacaCredentials, pathAndQuery: string): Promise<T> {
  return request<T>(creds, creds.baseUrl + pathAndQuery);
}

async function request<T>(creds: AlpacaCredentials, url: string): Promise<T> {
  let res: Response;
  for (let attempt = 0; ; attempt++) {
    await acquire(creds.requestsPerMinute);
    rateLimit.requests++;
    res = await fetch(url, {
      headers: { "APCA-API-KEY-ID": creds.keyId, "APCA-API-SECRET-KEY": creds.secretKey, Accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
    recordRateHeaders(res);
    if (res.status !== 429 || attempt >= 4) break;
    rateLimit.throttled429++;
    const reset = Number(res.headers.get("x-ratelimit-reset"));
    const waitMs = Number.isFinite(reset) && reset > 0 ? Math.max(1_000, reset * 1000 - Date.now() + 250) : 15_000;
    nextSlot = Math.max(nextSlot, Date.now() + waitMs); // hold every caller, not just this one
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    let message = body;
    try {
      message = (JSON.parse(body) as { message?: string }).message ?? body;
    } catch {
      /* plain text body */
    }
    throw new AlpacaError(res.status, `Alpaca ${res.status}: ${message || res.statusText}`);
  }
  return res.json() as Promise<T>;
}

/** Try each feed in order; move on only when the plan doesn't cover a feed (403). */
async function withFeedFallback<T>(feeds: string[], call: (feed: string) => Promise<T>): Promise<{ feed: string; data: T }> {
  let last: unknown;
  for (const feed of feeds) {
    try {
      return { feed, data: await call(feed) };
    } catch (e) {
      last = e;
      if (!(e instanceof AlpacaError && e.status === 403)) throw e;
    }
  }
  throw last;
}

export function getSnapshot(creds: AlpacaCredentials, symbol: string) {
  // delayed_sip: consolidated tape, 15 min delay (Basic plan). iex: real-time but one exchange only.
  return withFeedFallback(["delayed_sip", "iex"], (feed) =>
    get<Snapshot>(creds, `/v2/stocks/${encodeURIComponent(symbol)}/snapshot?feed=${feed}`),
  );
}

/**
 * Daily bars, all pages. `start`/`end` are YYYY-MM-DD; `end` is passed as that date's midnight UTC,
 * so bars dated `end` are excluded (daily bars are stamped 04:00/05:00Z on their trading date).
 * It must be a full timestamp: a date-only end is read as end-of-day, which the Basic plan refuses
 * for SIP ("subscription does not permit querying recent SIP data").
 * Omit `end` for "latest allowed" (Basic plan: up to 15 minutes ago).
 */
export function getDailyBars(
  creds: AlpacaCredentials,
  symbol: string,
  opts: { start: string; end?: string; adjustment: "raw" | "split" },
) {
  return withFeedFallback(["sip", "iex"], async (feed) => {
    const bars: Bar[] = [];
    let pageToken: string | null = null;
    do {
      const q = new URLSearchParams({ symbols: symbol, timeframe: "1Day", start: opts.start, adjustment: opts.adjustment, feed, limit: "10000", sort: "asc" });
      if (opts.end) q.set("end", `${opts.end}T00:00:00Z`);
      if (pageToken) q.set("page_token", pageToken);
      const page = await get<{ bars: Record<string, Bar[]>; next_page_token: string | null }>(creds, `/v2/stocks/bars?${q}`);
      bars.push(...(page.bars?.[symbol] ?? []));
      pageToken = page.next_page_token;
    } while (pageToken);
    return bars;
  });
}

export async function getCorporateActions(creds: AlpacaCredentials, symbol: string, start: string, end: string) {
  const dividends: CashDividend[] = [];
  const splits: (Split & { kind: "forward" | "reverse" })[] = [];
  let pageToken: string | null = null;
  do {
    const q = new URLSearchParams({ symbols: symbol, types: "cash_dividend,forward_split,reverse_split", start, end, limit: "1000", sort: "asc" });
    if (pageToken) q.set("page_token", pageToken);
    const page = await get<{
      corporate_actions: { cash_dividends?: CashDividend[]; forward_splits?: Split[]; reverse_splits?: Split[] };
      next_page_token: string | null;
    }>(creds, `/v1/corporate-actions?${q}`);
    const ca = page.corporate_actions ?? {};
    dividends.push(...(ca.cash_dividends ?? []));
    splits.push(...(ca.forward_splits ?? []).map((s) => ({ ...s, kind: "forward" as const })));
    splits.push(...(ca.reverse_splits ?? []).map((s) => ({ ...s, kind: "reverse" as const })));
    pageToken = page.next_page_token;
  } while (pageToken);
  return { dividends, splits };
}

export interface Asset {
  id: string;
  symbol: string;
  name: string;
  class: string; // us_equity | crypto | ...
  exchange: string;
  status: string; // active | inactive
  tradable: boolean;
}

/**
 * Look up a security in Alpaca's asset master by CUSIP or symbol (trading API; same keys).
 * Returns null when Alpaca doesn't list it (404). Paper and live keys use different hosts, so a
 * 401/403 on the first host tries the next.
 */
export async function getAsset(creds: AlpacaCredentials, cusipOrSymbol: string): Promise<Asset | null> {
  let last: unknown;
  for (const base of creds.tradingBaseUrls) {
    try {
      return await request<Asset>(creds, `${base}/v2/assets/${encodeURIComponent(cusipOrSymbol)}`);
    } catch (e) {
      if (e instanceof AlpacaError && e.status === 404) return null;
      // 422 = malformed symbol (e.g. "WFC'L"): Alpaca can't list it under that name.
      if (e instanceof AlpacaError && e.status === 422) return null;
      last = e;
      if (!(e instanceof AlpacaError && (e.status === 401 || e.status === 403))) throw e;
    }
  }
  throw last;
}
