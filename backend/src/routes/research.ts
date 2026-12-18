import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { Decimal } from "decimal.js";
import { loadAlpacaCredentials, configPath } from "../marketdata/credentials.js";
import { AlpacaError, getAsset, getSnapshot, getDailyBars, getCorporateActions } from "../marketdata/alpaca.js";
import { periodChanges, minusDays, plusDays, barDate, dec, change, exDateInWindow, PROCESS_LAG_DAYS } from "../marketdata/research.js";
import { minusOneYear } from "../portfolio/compute.js";
import { today } from "../portfolio/queries.js";

const SymbolParams = z.object({
  symbol: z
    .string()
    .transform((s) => s.trim().toUpperCase())
    .pipe(z.string().regex(/^[A-Z][A-Z0-9.\-]{0,9}$/, "invalid symbol")),
});

// Small in-memory cache: keeps repeated views well under the free plan's 200 requests/minute.
const TTL_MS = 5 * 60_000;
const cache = new Map<string, { at: number; value: unknown }>();
async function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value as T;
  const value = await load();
  cache.set(key, { at: Date.now(), value });
  return value;
}

export async function researchRoutes(app: FastifyInstance) {
  app.get("/api/research/status", async () => {
    const c = await loadAlpacaCredentials();
    return c.ok ? { configured: true, source: c.source } : { configured: false, reason: c.reason, configPath: configPath() };
  });

  app.get("/api/research/:symbol", async (req, reply) => {
    const { symbol } = SymbolParams.parse(req.params);
    const c = await loadAlpacaCredentials();
    if (!c.ok) return reply.code(503).send({ error: c.reason });
    const creds = c.creds;

    const asOf = today();
    const yearAgo = minusOneYear(asOf);

    try {
      return await cached(`research:${symbol}:${asOf}`, async () => {
        const [snap, bars, actions, asset] = await Promise.all([
          getSnapshot(creds, symbol),
          getDailyBars(creds, symbol, { start: minusDays(asOf, 375), adjustment: "split" }), // 360 days + room for weekends/holidays
          getCorporateActions(creds, symbol, yearAgo, plusDays(asOf, PROCESS_LAG_DAYS)).then(
            (v) => ({
              ok: true as const,
              dividends: exDateInWindow(v.dividends, yearAgo, asOf),
              splits: exDateInWindow(v.splits, yearAgo, asOf),
            }),
            (e: Error) => ({ ok: false as const, error: e.message }),
          ),
          getAsset(creds, symbol).catch(() => null), // only for the name; prices matter more than a label
        ]);

        const trade = snap.data.latestTrade;
        const lastBar = bars.data.at(-1);
        if (!trade && !lastBar) throw new AlpacaError(404, `No market data for ${symbol}`);

        // Current = latest trade; fall back to the latest daily close.
        const current = trade ? dec(trade.p) : dec(lastBar!.c);
        const prevClose = snap.data.prevDailyBar ? dec(snap.data.prevDailyBar.c) : null;

        const dividends = actions.ok
          ? actions.dividends
              .map((d) => ({
                exDate: d.ex_date,
                recordDate: d.record_date ?? null,
                payableDate: d.payable_date ?? null,
                rate: dec(d.rate).toString(),
                special: d.special,
                subType: d.sub_type ?? null,
              }))
              .sort((a, b) => b.exDate.localeCompare(a.exDate))
          : null;
        const ttmPerShare = dividends ? dividends.reduce((s, d) => s.plus(d.rate), new Decimal(0)) : null;

        return {
          symbol,
          name: asset?.name ?? null,
          asOf,
          source: { provider: "alpaca", snapshotFeed: snap.feed, barsFeed: bars.feed, adjustment: "split" },
          current: {
            price: current.toString(),
            time: trade?.t ?? lastBar?.t ?? null,
            basis: trade ? "latest trade" : "latest daily close",
            prevClose: prevClose?.toString() ?? null,
            prevCloseDate: snap.data.prevDailyBar ? barDate(snap.data.prevDailyBar) : null,
            ...(prevClose ? change(prevClose, current) : { change: null, changePct: null }),
          },
          periods: periodChanges(bars.data, current, asOf),
          history: bars.data.filter((b) => barDate(b) >= minusDays(asOf, 360)).map((b) => ({ date: barDate(b), close: dec(b.c).toString() })),
          corporateActions: {
            from: yearAgo,
            to: asOf,
            error: actions.ok ? null : actions.error,
            dividends,
            dividendsPerShareTtm: ttmPerShare?.toString() ?? null,
            trailingYield: ttmPerShare && !current.isZero() ? ttmPerShare.div(current).toDecimalPlaces(6).toString() : null,
            splits: actions.ok
              ? actions.splits
                  .map((s) => ({ kind: s.kind, exDate: s.ex_date, oldRate: dec(s.old_rate).toString(), newRate: dec(s.new_rate).toString() }))
                  .sort((a, b) => b.exDate.localeCompare(a.exDate))
              : null,
          },
        };
      });
    } catch (e) {
      if (e instanceof AlpacaError) {
        // Unknown symbol -> 404; auth, plan, rate-limit and upstream failures -> 502 with Alpaca's message.
        const status = e.status === 404 || e.status === 422 ? 404 : 502;
        req.log.warn({ symbol, status: e.status }, "alpaca request failed");
        return reply.code(status).send({ error: e.message });
      }
      throw e;
    }
  });
}
