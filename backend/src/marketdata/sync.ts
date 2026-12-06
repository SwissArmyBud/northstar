import { and, eq, inArray, ne, or, isNotNull, sql } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import { db } from "../db/client.js";
import { instruments, marketPrices, corporateActions, marketDataStatus } from "../db/schema.js";
import { loadAlpacaCredentials, type AlpacaCredentials } from "./credentials.js";
import { getDailyBars, getCorporateActions, getAsset, type Bar } from "./alpaca.js";
import { barDate, dec } from "./research.js";
import { todayNY, historyStartFor, planBarRanges, plusDays, minusDays } from "./history.js";
import { loadTiingoCredentials, getTiingoMeta, getTiingoPrices, type TiingoCredentials } from "./tiingo.js";
import { loadFirstTrustMapping, fetchNavHistory, fetchDistributions, type FirstTrustMapping, type DistributionRow } from "./firsttrust.js";

// Background market-data sync. Instruments are queued (new ones as soon as an import identifies
// them, all of them periodically) and processed one at a time; every Alpaca request goes through
// the shared rate limiter in alpaca.ts. Progress is kept in memory for the status endpoint.

/**
 * Every non-cash security with a CUSIP or symbol is looked up in Alpaca's asset master; what Alpaca
 * doesn't list (UITs, most mutual funds, bonds) is marked no_source and valued at the statement price.
 */
const RESYNC_AFTER_MS = 6 * 60 * 60_000;
const ACTIONS_LOOKAHEAD_DAYS = 90; // announced actions are processed after their ex-date

type Instrument = typeof instruments.$inferSelect;

export interface SyncEvent {
  symbol: string;
  outcome: "ok" | "warning" | "error" | "no_data" | "no_source";
  message: string;
  at: string;
}

export const progress = {
  running: false,
  startedAt: null as string | null,
  finishedAt: null as string | null,
  total: 0,
  completed: 0,
  failed: 0,
  current: null as { instrumentId: number; symbol: string; startedAt: string } | null,
  recent: [] as SyncEvent[],
  stoppedReason: null as string | null,
  msPerInstrument: null as number | null,
};

const queue: number[] = [];
const queued = new Set<number>();

export function queuedIds(): number[] {
  return [...queue];
}

export function etaSeconds(): number | null {
  if (!progress.running || progress.msPerInstrument == null) return null;
  const remaining = queue.length + (progress.current ? 1 : 0);
  return Math.round((remaining * progress.msPerInstrument) / 1000);
}

function pushEvent(e: SyncEvent) {
  progress.recent.unshift(e);
  progress.recent.length = Math.min(progress.recent.length, 25);
}

export async function eligibleInstruments(): Promise<Instrument[]> {
  return db
    .select()
    .from(instruments)
    .where(and(or(isNotNull(instruments.symbol), isNotNull(instruments.cusip)), ne(instruments.instrumentType, "cash")));
}

/** Display label for an instrument in sync progress/status. */
export const instrumentLabel = (i: { symbol: string | null; cusip: string | null; name: string | null; id: number }) =>
  i.symbol ?? i.name ?? i.cusip ?? `#${i.id}`;

/**
 * Alpaca symbols to try for a source symbol. Stifel writes preferred series with an apostrophe
 * ("WFC'L" = Wells Fargo series L); Alpaca uses ".PR" + series ("WFC.PRL"). Share classes use a dot.
 */
export function alpacaSymbolCandidates(symbol: string | null): string[] {
  if (!symbol) return [];
  const s = symbol.trim().toUpperCase();
  const out: string[] = [];
  const pfd = /^([A-Z]+)'([A-Z]+)$/.exec(s);
  if (pfd) out.push(`${pfd[1]}.PR${pfd[2]}`);
  if (/^[A-Z]+[./][A-Z]$/.test(s)) out.push(s.replace("/", "."));
  if (/^[A-Z.]+$/.test(s)) out.push(s);
  return [...new Set(out)];
}

export type MarketSource = "alpaca" | "tiingo" | "firsttrust";
export const SOURCE_LABEL: Record<MarketSource, string> = { alpaca: "Alpaca", tiingo: "Tiingo", firsttrust: "First Trust" };
type Resolved = { symbol: string; source: MarketSource; via: string; fundId?: number };

/**
 * Market-data symbol and source for an instrument: stored, or looked up in Alpaca by CUSIP (preferred:
 * unambiguous across ticker reuse) then by symbol candidates, or — for what Alpaca doesn't list, i.e.
 * mutual funds — Tiingo by ticker when Tiingo is configured. Stores what it finds. null = no source.
 */
async function resolveMarketSymbol(
  inst: Instrument,
  creds: AlpacaCredentials,
  tiingo: TiingoCredentials | null,
  firstTrust: FirstTrustMapping,
): Promise<Resolved | null> {
  // A First Trust mapping in config.json is explicit, so it wins over any lookup.
  const fundId = inst.cusip ? firstTrust.funds.get(inst.cusip.toUpperCase()) : undefined;
  if (fundId) {
    const stored = inst.marketSource === "firsttrust" && inst.marketSymbol ? inst.marketSymbol : null;
    if (!stored) await db.update(instruments).set({ marketSymbol: null, marketSource: "firsttrust" }).where(eq(instruments.id, inst.id));
    return { symbol: stored ?? `fund ${fundId}`, source: "firsttrust", via: stored ? "stored" : "config.json firstTrust", fundId };
  }
  if (inst.marketSource === "firsttrust") {
    // Mapping removed: forget it and look the security up like any other.
    await db.update(instruments).set({ marketSymbol: null, marketSource: null }).where(eq(instruments.id, inst.id));
    inst = { ...inst, marketSymbol: null, marketSource: null };
  }
  if (inst.marketSymbol) return { symbol: inst.marketSymbol, source: inst.marketSource === "tiingo" ? "tiingo" : "alpaca", via: "stored" };
  const lookups = [...(inst.cusip ? [{ key: inst.cusip, via: "CUSIP" }] : []), ...alpacaSymbolCandidates(inst.symbol).map((k) => ({ key: k, via: "symbol" }))];
  for (const l of lookups) {
    const asset = await getAsset(creds, l.key);
    if (asset && asset.class === "us_equity") {
      await db.update(instruments).set({ marketSymbol: asset.symbol, marketSource: "alpaca" }).where(eq(instruments.id, inst.id));
      return { symbol: asset.symbol, source: "alpaca", via: l.via };
    }
  }
  // Tiingo has no CUSIP lookup, so match the statement ticker; mutual fund tickers are 5 letters ending in X.
  const ticker = inst.symbol?.trim().toUpperCase();
  if (tiingo && ticker && /^[A-Z]{1,6}$/.test(ticker)) {
    const meta = await getTiingoMeta(tiingo, ticker);
    if (meta) {
      await db.update(instruments).set({ marketSymbol: meta.ticker.toUpperCase(), marketSource: "tiingo" }).where(eq(instruments.id, inst.id));
      return { symbol: meta.ticker.toUpperCase(), source: "tiingo", via: `Tiingo ticker, "${meta.name}"` };
    }
  }
  return null;
}

/**
 * Queue instruments for sync.
 * - new: never synced (an import just identified them)
 * - due: never synced, or last attempt older than 6 hours
 * - all: everything eligible (incremental)
 * - rebuild: everything eligible, refetching the full history window (overwrites stored bars)
 */
export async function enqueueSync(mode: "new" | "due" | "all" | "rebuild", log: FastifyBaseLogger): Promise<number> {
  const insts = await eligibleInstruments();
  const statuses = new Map((await db.select().from(marketDataStatus)).map((s) => [s.instrumentId, s]));
  const now = Date.now();
  const pick = insts.filter((i) => {
    const s = statuses.get(i.id);
    if (mode === "all" || mode === "rebuild") return true;
    if (!s) return true;
    return mode === "due" && now - s.lastAttemptAt.getTime() > RESYNC_AFTER_MS;
  });
  if (mode === "rebuild" && pick.length) {
    // Forget what was fetched so planBarRanges requests the whole window again; rows are upserted.
    await db
      .update(marketDataStatus)
      .set({ historyFrom: null, lastBarDate: null })
      .where(inArray(marketDataStatus.instrumentId, pick.map((i) => i.id)));
    // Re-resolve Alpaca symbols too (picks up listings that changed).
    await db.update(instruments).set({ marketSymbol: null, marketSource: null }).where(inArray(instruments.id, pick.map((i) => i.id)));
  }
  return enqueue(pick.map((i) => i.id), log);
}

export function enqueue(ids: number[], log: FastifyBaseLogger): number {
  let added = 0;
  for (const id of ids) {
    if (queued.has(id) || progress.current?.instrumentId === id) continue;
    queue.push(id);
    queued.add(id);
    added++;
  }
  if (!added) return 0;
  if (progress.running) {
    progress.total += added;
  } else {
    Object.assign(progress, {
      running: true,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      total: added,
      completed: 0,
      failed: 0,
      stoppedReason: null,
      msPerInstrument: null,
    });
    void runQueue(log);
  }
  log.info({ added, queued: queue.length }, "market data sync queued");
  return added;
}

async function runQueue(log: FastifyBaseLogger) {
  let elapsed = 0;
  let done = 0;
  try {
    while (queue.length) {
      const id = queue.shift()!;
      queued.delete(id);

      const c = await loadAlpacaCredentials();
      if (!c.ok) {
        progress.stoppedReason = c.reason;
        queue.length = 0;
        queued.clear();
        break;
      }

      const [inst] = await db.select().from(instruments).where(eq(instruments.id, id));
      if (!inst) continue;
      const label = instrumentLabel(inst);

      const t0 = Date.now();
      progress.current = { instrumentId: id, symbol: label, startedAt: new Date(t0).toISOString() };
      const result = await syncInstrument(inst, c.creds).catch(async (e: Error) => {
        await writeStatus(inst.id, { status: "error", message: e.message });
        return { outcome: "error" as const, message: e.message };
      });
      elapsed += Date.now() - t0;
      done++;
      progress.msPerInstrument = elapsed / done;
      if (result.outcome === "error") progress.failed++;
      else progress.completed++;
      pushEvent({ symbol: label, outcome: result.outcome, message: result.message, at: new Date().toISOString() });
      log[result.outcome === "error" ? "warn" : "info"]({ symbol: label, ...result }, "market data sync");
    }
  } finally {
    progress.current = null;
    progress.running = false;
    progress.finishedAt = new Date().toISOString();
  }
}

async function writeStatus(instrumentId: number, fields: Partial<typeof marketDataStatus.$inferInsert> & { status: string }) {
  const values = { instrumentId, lastAttemptAt: new Date(), ...fields };
  await db.insert(marketDataStatus).values(values).onConflictDoUpdate({ target: marketDataStatus.instrumentId, set: values });
}

const CHUNK = 500;

async function storeBars(instrumentId: number, bars: Bar[], feed: string) {
  for (let i = 0; i < bars.length; i += CHUNK) {
    const rows = bars.slice(i, i + CHUNK).map((b) => ({
      instrumentId,
      priceDate: barDate(b),
      open: dec(b.o).toString(),
      high: dec(b.h).toString(),
      low: dec(b.l).toString(),
      close: dec(b.c).toString(),
      volume: dec(b.v).toString(),
      vwap: b.vw == null ? null : dec(b.vw).toString(),
      tradeCount: b.n ?? null,
      feed,
      fetchedAt: new Date(),
    }));
    await db
      .insert(marketPrices)
      .values(rows)
      .onConflictDoUpdate({
        target: [marketPrices.instrumentId, marketPrices.priceDate],
        set: {
          open: sql`excluded.open`,
          high: sql`excluded.high`,
          low: sql`excluded.low`,
          close: sql`excluded.close`,
          volume: sql`excluded.volume`,
          vwap: sql`excluded.vwap`,
          tradeCount: sql`excluded.trade_count`,
          feed: sql`excluded.feed`,
          fetchedAt: sql`excluded.fetched_at`,
        },
      });
  }
}

export async function syncInstrument(
  inst: Instrument,
  creds: AlpacaCredentials,
): Promise<SyncOutcome> {
  const [tiingo, firstTrust] = await Promise.all([loadTiingoCredentials(), loadFirstTrustMapping()]);
  const resolved = await resolveMarketSymbol(inst, creds, tiingo, firstTrust);
  if (!resolved) {
    const ids = [inst.cusip && `CUSIP ${inst.cusip}`, inst.symbol && `symbol ${inst.symbol}`].filter(Boolean).join(", ");
    const hint =
      firstTrust.error ??
      (inst.instrumentType === "uit" && inst.cusip ? `a First Trust UIT can be mapped by CUSIP under "firstTrust" in config.json` : null);
    const message = `Not listed on Alpaca${tiingo && inst.symbol ? " or Tiingo" : ""} (${ids}); valued at the statement price${hint ? `. ${hint}` : ""}`;
    await writeStatus(inst.id, { status: "no_source", message, lastSuccessAt: new Date() });
    return { outcome: "no_source", message };
  }
  const symbol = resolved.symbol;
  const today = todayNY();
  const start = historyStartFor(creds, today);
  const [state] = await db.select().from(marketDataStatus).where(eq(marketDataStatus.instrumentId, inst.id));
  if (resolved.source === "tiingo") {
    if (!tiingo) {
      const message = `Prices come from Tiingo (${symbol}), but no Tiingo token is configured`;
      await writeStatus(inst.id, { status: "error", message });
      return { outcome: "error", message };
    }
    return syncFromTiingo(inst, resolved, tiingo, state ?? null, start, today);
  }
  if (resolved.source === "firsttrust") return syncFromFirstTrust(inst, resolved, state ?? null, start, today);
  const warnings: string[] = [];

  // --- bars: completed sessions only (end = today, exclusive) ---
  let fetched = 0;
  let feed = state?.feed ?? null;
  for (const range of planBarRanges(start, state ?? null, today)) {
    const res = await getDailyBars(creds, symbol, { start: range.start, end: range.end, adjustment: "raw" });
    const bars = res.data.filter((b) => barDate(b) >= range.start && barDate(b) < range.end);
    await storeBars(inst.id, bars, res.feed);
    fetched += bars.length;
    feed = res.feed;
  }

  // --- corporate actions: full window each sync (a handful of rows; picks up corrections) ---
  const historyFrom = state?.historyFrom && state.historyFrom < start ? state.historyFrom : start;
  const actions = await getCorporateActions(creds, symbol, historyFrom, plusDays(today, ACTIONS_LOOKAHEAD_DAYS));
  const rows: (typeof corporateActions.$inferInsert)[] = [];
  let mismatched = 0;
  const cusipOk = (...cs: (string | null | undefined)[]) => !inst.cusip || cs.every((c) => !c) || cs.includes(inst.cusip);

  for (const d of actions.dividends) {
    if (!cusipOk(d.cusip)) {
      mismatched++;
      continue;
    }
    rows.push({
      instrumentId: inst.id,
      sourceId: d.id,
      type: "cash_dividend",
      cusip: d.cusip ?? null,
      exDate: d.ex_date,
      recordDate: d.record_date ?? null,
      payableDate: d.payable_date ?? null,
      processDate: d.process_date,
      rate: dec(d.rate).toString(),
      special: d.special,
      raw: d as unknown as Record<string, unknown>,
    });
  }
  for (const s of actions.splits) {
    if (!cusipOk(s.cusip, s.old_cusip, s.new_cusip)) {
      mismatched++;
      continue;
    }
    rows.push({
      instrumentId: inst.id,
      sourceId: s.id,
      type: s.kind === "forward" ? "forward_split" : "reverse_split",
      cusip: s.cusip ?? s.new_cusip ?? null,
      exDate: s.ex_date,
      recordDate: s.record_date ?? null,
      payableDate: s.payable_date ?? null,
      processDate: s.process_date,
      oldRate: dec(s.old_rate).toString(),
      newRate: dec(s.new_rate).toString(),
      raw: s as unknown as Record<string, unknown>,
    });
  }
  if (rows.length) {
    await db
      .insert(corporateActions)
      .values(rows)
      .onConflictDoUpdate({
        target: [corporateActions.source, corporateActions.sourceId],
        set: {
          exDate: sql`excluded.ex_date`,
          recordDate: sql`excluded.record_date`,
          payableDate: sql`excluded.payable_date`,
          processDate: sql`excluded.process_date`,
          rate: sql`excluded.rate`,
          special: sql`excluded.special`,
          oldRate: sql`excluded.old_rate`,
          newRate: sql`excluded.new_rate`,
          raw: sql`excluded.raw`,
          fetchedAt: sql`now()`,
        },
      });
  }
  if (feed === "iex") {
    warnings.push("bars came from IEX only (SIP refused); days without IEX trades are missing — use Reload history once SIP is available");
  }
  if (mismatched) {
    warnings.push(`${mismatched} corporate action(s) skipped: CUSIP differs from ${inst.cusip} (possible ticker reuse)`);
  }

  return finishSync(inst, resolved, { fetched, feed, historyFrom, actions: rows.length, warnings });
}

type SyncOutcome = { outcome: "ok" | "warning" | "no_data" | "no_source" | "error"; message: string };

/** Summarize what's stored for an instrument and write its status row. */
async function finishSync(
  inst: Instrument,
  resolved: Resolved,
  r: { fetched: number; feed: string | null; historyFrom: string; actions: number; warnings: string[]; note?: string },
): Promise<SyncOutcome> {
  const { fetched, feed, historyFrom, warnings } = r;
  const symbol = resolved.symbol;
  const [agg] = await db
    .select({
      first: sql<string | null>`min(${marketPrices.priceDate})`,
      last: sql<string | null>`max(${marketPrices.priceDate})`,
      n: sql<number>`count(*)::int`,
    })
    .from(marketPrices)
    .where(eq(marketPrices.instrumentId, inst.id));

  const outcome = agg.n === 0 ? "no_data" : warnings.length ? "warning" : "ok";
  const message =
    agg.n === 0
      ? `${SOURCE_LABEL[resolved.source]} returned no daily prices for ${symbol}`
      : [
          r.note ? `${agg.n} stored ${agg.first} → ${agg.last}; ${r.note}` : `${fetched} new bar(s); ${agg.n} stored ${agg.first} → ${agg.last}; ${r.actions} corporate action(s)`,
          ...(resolved.source !== "alpaca"
            ? [`from ${SOURCE_LABEL[resolved.source]}${resolved.via === "stored" ? "" : ` (matched by ${resolved.via})`}`]
            : symbol !== inst.symbol
              ? [`Alpaca symbol ${symbol}${resolved.via === "stored" ? "" : ` (matched by ${resolved.via})`}`]
              : []),
          ...warnings,
        ].join("; ");

  await writeStatus(inst.id, {
    status: outcome,
    message,
    feed,
    historyFrom,
    firstBarDate: agg.first,
    lastBarDate: agg.last,
    barCount: agg.n,
    lastSuccessAt: new Date(),
  });
  return { outcome, message };
}

/** Latest stored raw close on or before a date, per instrument. */
export async function latestCloses(instrumentIds: number[], onOrBefore?: string) {
  if (!instrumentIds.length) return new Map<number, { date: string; close: string }>();
  const rows = await db
    .selectDistinctOn([marketPrices.instrumentId], {
      instrumentId: marketPrices.instrumentId,
      date: marketPrices.priceDate,
      close: marketPrices.close,
    })
    .from(marketPrices)
    .where(
      onOrBefore
        ? and(inArray(marketPrices.instrumentId, instrumentIds), sql`${marketPrices.priceDate} <= ${onOrBefore}`)
        : inArray(marketPrices.instrumentId, instrumentIds),
    )
    .orderBy(marketPrices.instrumentId, sql`${marketPrices.priceDate} desc`);
  return new Map(rows.map((r) => [r.instrumentId, { date: r.date, close: r.close }]));
}

/** Instruments Alpaca doesn't list: calculated values use their statement price instead. */
export async function noSourceIds(): Promise<Set<number>> {
  const rows = await db.select({ id: marketDataStatus.instrumentId }).from(marketDataStatus).where(eq(marketDataStatus.status, "no_source"));
  return new Set(rows.map((r) => r.id));
}

/**
 * Mutual funds via Tiingo: daily NAV (stored as raw bars, feed "tiingo") and distributions/splits from
 * the same rows (divCash on its ex-date; splitFactor = new shares per old). Same history window and
 * incremental ranges as Alpaca. Tiingo has no CUSIP, so there is no ticker-reuse check here.
 */
async function syncFromTiingo(
  inst: Instrument,
  resolved: Resolved,
  tiingo: TiingoCredentials,
  state: typeof marketDataStatus.$inferSelect | null,
  start: string,
  today: string,
): Promise<SyncOutcome> {
  let fetched = 0;
  let actions = 0;
  for (const range of planBarRanges(start, state, today)) {
    const prices = await getTiingoPrices(tiingo, resolved.symbol, range.start, minusDays(range.end, 1));
    const inRange = prices.filter((p) => p.date.slice(0, 10) >= range.start && p.date.slice(0, 10) < range.end);
    await storeBars(
      inst.id,
      inRange.map((p) => ({ t: p.date, o: p.open, h: p.high, l: p.low, c: p.close, v: p.volume })),
      "tiingo",
    );
    fetched += inRange.length;

    const rows = tiingoCorporateActions(inst.id, resolved.symbol, inRange);
    if (rows.length) {
      await db
        .insert(corporateActions)
        .values(rows)
        .onConflictDoUpdate({
          target: [corporateActions.source, corporateActions.sourceId],
          set: { exDate: sql`excluded.ex_date`, rate: sql`excluded.rate`, oldRate: sql`excluded.old_rate`, newRate: sql`excluded.new_rate`, raw: sql`excluded.raw`, fetchedAt: sql`now()` },
        });
    }
    actions += rows.length;
  }
  const historyFrom = state?.historyFrom && state.historyFrom < start ? state.historyFrom : start;
  return finishSync(inst, resolved, { fetched, feed: "tiingo", historyFrom, actions, warnings: [] });
}

/** Distributions and splits carried on Tiingo price rows, as corporate_actions rows. Pure. */
export function tiingoCorporateActions(
  instrumentId: number,
  symbol: string,
  prices: { date: string; divCash: number; splitFactor: number }[],
): (typeof corporateActions.$inferInsert)[] {
  const rows: (typeof corporateActions.$inferInsert)[] = [];
  for (const p of prices) {
    const day = p.date.slice(0, 10);
    if (p.divCash > 0) {
      rows.push({
        instrumentId,
        source: "tiingo",
        sourceId: `${symbol}:${day}:div`,
        type: "cash_dividend",
        exDate: day,
        rate: dec(p.divCash).toString(),
        raw: p as unknown as Record<string, unknown>,
      });
    }
    // splitFactor = new shares per old share (2 = 2-for-1, 0.2 = 1-for-5): old 1 -> new splitFactor.
    if (p.splitFactor !== 1 && p.splitFactor > 0) {
      rows.push({
        instrumentId,
        source: "tiingo",
        sourceId: `${symbol}:${day}:split`,
        type: p.splitFactor > 1 ? "forward_split" : "reverse_split",
        exDate: day,
        oldRate: "1",
        newRate: dec(p.splitFactor).toString(),
        raw: p as unknown as Record<string, unknown>,
      });
    }
  }
  return rows;
}

// ---------- First Trust UITs ----------

/** Last weekday before `today` (holidays aside: on those an extra check just finds nothing new). */
export function previousWeekday(today: string): string {
  let d = minusDays(today, 1);
  while ([0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay())) d = minusDays(d, 1);
  return d;
}

/**
 * First Trust UITs (mapped by CUSIP in config.json): daily NAV from the trust's price history page,
 * stored as bars (open = high = low = close = NAV, feed "firsttrust"), and distributions from its
 * distributions page as cash dividends (ex-date = record date). Checks the site at most once a
 * trading day: once the previous weekday's NAV is stored, later syncs that day make no requests.
 */
async function syncFromFirstTrust(
  inst: Instrument,
  resolved: Resolved,
  state: typeof marketDataStatus.$inferSelect | null,
  start: string,
  today: string,
): Promise<SyncOutcome> {
  const fundId = resolved.fundId!;
  const historyFrom = state?.historyFrom && state.historyFrom < start ? state.historyFrom : start;
  const covered = state?.historyFrom != null && state.historyFrom <= start && state.lastBarDate != null;
  // A terminated trust whose final payout is stored has nothing more to fetch.
  const [ended] = covered
    ? await db
        .select({ exDate: corporateActions.exDate })
        .from(corporateActions)
        .where(and(eq(corporateActions.instrumentId, inst.id), eq(corporateActions.type, UIT_TERMINATION)))
    : [];
  if (ended && state?.status !== "error") {
    return finishSync(inst, { ...resolved, via: "stored" }, {
      fetched: 0,
      feed: "firsttrust",
      historyFrom,
      actions: 0,
      warnings: [],
      note: `trust terminated ${ended.exDate}; final NAV and payout stored, nothing more to fetch`,
    });
  }
  if (covered && state.lastBarDate! >= previousWeekday(today) && state.status !== "error") {
    return finishSync(inst, { ...resolved, via: "stored" }, {
      fetched: 0,
      feed: "firsttrust",
      historyFrom,
      actions: 0,
      warnings: [],
      note: "already up to date (First Trust is checked once per trading day)",
    });
  }

  // Incremental: from the month of the last stored NAV (that month is re-read; rows are upserted).
  const from = covered ? state.lastBarDate! : start;
  const nav = await fetchNavHistory(fundId, from);
  if (inst.cusip && !nav.listsCusip(inst.cusip)) {
    throw new Error(`First Trust fund ${fundId} doesn't list CUSIP ${inst.cusip}; check the "firstTrust" mapping in config.json`);
  }
  // Completed sessions only, like the other sources: today's NAV (posted after the close) is stored
  // tomorrow, so every holding and benchmark is measured to the same date.
  const completed = nav.rows.filter((r) => r.date < today);
  await storeBars(
    inst.id,
    completed.map((r) => ({ t: r.date, o: Number(r.nav), h: Number(r.nav), l: Number(r.nav), c: Number(r.nav), v: 0 })),
    "firsttrust",
  );

  const lastNav = [completed.at(-1)?.date, state?.lastBarDate].filter((d): d is string => !!d).sort().at(-1) ?? null;
  const finalNavDate = nav.terminated ? lastNav : null;
  const dist = await fetchDistributions(fundId);
  const rows = firstTrustDistributions(inst.id, fundId, dist.rows, today, finalNavDate);
  await db.transaction(async (tx) => {
    // The page lists the trust's whole history: replace what's stored so reclassified rows
    // (e.g. a payout first stored before the trust was marked terminated) don't linger.
    if (dist.fullHistory)
      await tx.delete(corporateActions).where(and(eq(corporateActions.instrumentId, inst.id), eq(corporateActions.source, "firsttrust")));
    if (rows.length)
      await tx
        .insert(corporateActions)
        .values(rows)
        .onConflictDoUpdate({
          target: [corporateActions.source, corporateActions.sourceId],
          set: { type: sql`excluded.type`, exDate: sql`excluded.ex_date`, recordDate: sql`excluded.record_date`, payableDate: sql`excluded.payable_date`, rate: sql`excluded.rate`, raw: sql`excluded.raw`, fetchedAt: sql`now()` },
        });
  });
  const ticker = nav.ticker ?? `fund ${fundId}`;
  await db.update(instruments).set({ marketSymbol: ticker, marketSource: "firsttrust" }).where(eq(instruments.id, inst.id));

  const warnings = dist.fullHistory ? [] : ["First Trust showed only part of the distribution history; earlier distributions may be missing"];
  if (finalNavDate) warnings.push(`trust terminated: final NAV ${finalNavDate}, principal paid out at termination (not counted as income)`);
  return finishSync(inst, { ...resolved, symbol: ticker }, { fetched: completed.length, feed: "firsttrust", historyFrom, actions: rows.length, warnings });
}

/** Final principal payout of a terminated UIT. Not a dividend: it returns the units' value, which the final NAV already carries. */
export const UIT_TERMINATION = "uit_termination";

/**
 * First Trust distributions as corporate_actions rows (ex-date = record date). Amounts are estimates
 * until the record date, so later ones wait. For a terminated trust (`finalNavDate` set), principal
 * paid on or after the final NAV date is the termination payout: stored as UIT_TERMINATION so total
 * return doesn't count the trust's value twice; any income in that payment stays a dividend. Pure.
 */
export function firstTrustDistributions(
  instrumentId: number,
  fundId: number,
  rows: DistributionRow[],
  today: string,
  finalNavDate: string | null = null,
): (typeof corporateActions.$inferInsert)[] {
  const out: (typeof corporateActions.$inferInsert)[] = [];
  for (const r of rows) {
    if (r.recordDate > today) continue;
    const base = { instrumentId, source: "firsttrust", exDate: r.recordDate, recordDate: r.recordDate, payableDate: r.payableDate, raw: r as unknown as Record<string, unknown> };
    const payout = finalNavDate != null && r.recordDate >= finalNavDate && r.principal != null && Number(r.principal) > 0;
    const dividend = payout ? r.income : r.total;
    if (dividend != null && Number(dividend) > 0) out.push({ ...base, sourceId: `${fundId}:${r.recordDate}`, type: "cash_dividend", rate: dividend });
    if (payout) out.push({ ...base, sourceId: `${fundId}:${r.recordDate}:termination`, type: UIT_TERMINATION, rate: r.principal });
  }
  return out;
}
