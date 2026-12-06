import { z } from "zod";
import { readConfigFile } from "../configFile.js";

// Tiingo end-of-day data: the second market-data source, used only for securities Alpaca doesn't
// list (mutual funds). Only the ticker is sent. Config: config.json "tiingo": { apiToken }, or the
// TIINGO_API_TOKEN environment variable.

const TiingoConfig = z.object({
  apiToken: z.string().min(1),
  baseUrl: z.url().default("https://api.tiingo.com"),
  // Free plan: 50 requests/hour, 1000/day. Stay a little under.
  requestsPerHour: z.number().int().min(1).max(100_000).default(45),
});
export type TiingoCredentials = z.infer<typeof TiingoConfig>;

export async function loadTiingoCredentials(): Promise<TiingoCredentials | null> {
  const env = process.env.TIINGO_API_TOKEN?.trim();
  if (env) return TiingoConfig.parse({ apiToken: env });
  const file = await readConfigFile();
  if (!file.ok) return null;
  const parsed = TiingoConfig.safeParse(file.json.tiingo);
  return parsed.success ? parsed.data : null;
}

export class TiingoError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

// Rolling one-hour budget (the free plan limit is per hour, so short bursts are fine).
const sent: number[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let queueTail: Promise<void> = Promise.resolve();

function acquire(perHour: number): Promise<void> {
  const slot = queueTail.then(async () => {
    for (;;) {
      const now = Date.now();
      while (sent.length && now - sent[0] > 3_600_000) sent.shift();
      if (sent.length < perHour) break;
      await sleep(sent[0] + 3_600_000 - now + 50);
    }
    sent.push(Date.now());
  });
  queueTail = slot.catch(() => undefined);
  return slot;
}

async function get<T>(creds: TiingoCredentials, path: string): Promise<T> {
  await acquire(creds.requestsPerHour);
  const res = await fetch(creds.baseUrl + path, {
    headers: { Authorization: `Token ${creds.apiToken}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    let message = body;
    try {
      message = (JSON.parse(body) as { detail?: string }).detail ?? body;
    } catch {
      /* plain text */
    }
    throw new TiingoError(res.status, `Tiingo ${res.status}: ${message || res.statusText}`);
  }
  return res.json() as Promise<T>;
}

export interface TiingoMeta { ticker: string; name: string; startDate: string | null; endDate: string | null; exchangeCode?: string }

/** Ticker metadata, or null if Tiingo doesn't cover it. */
export async function getTiingoMeta(creds: TiingoCredentials, ticker: string): Promise<TiingoMeta | null> {
  try {
    return await get<TiingoMeta>(creds, `/tiingo/daily/${encodeURIComponent(ticker)}`);
  } catch (e) {
    if (e instanceof TiingoError && e.status === 404) return null;
    throw e;
  }
}

/** One row per trading day. close/open/high/low are raw (unadjusted); divCash is the per-share distribution with that ex-date. */
export interface TiingoPrice {
  date: string; // 2026-12-01T00:00:00.000Z
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  divCash: number;
  splitFactor: number; // new shares per old share on the ex-date (2 = 2-for-1); 1 otherwise
}

/** Daily prices for [start, endInclusive] (YYYY-MM-DD). */
export function getTiingoPrices(creds: TiingoCredentials, ticker: string, start: string, endInclusive: string) {
  const q = new URLSearchParams({ startDate: start, endDate: endInclusive, format: "json" });
  return get<TiingoPrice[]>(creds, `/tiingo/daily/${encodeURIComponent(ticker)}/prices?${q}`);
}
