import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { Decimal } from "decimal.js";
import {
  holdingsAt,
  statementDates,
  totalAt,
  totalsByAt,
  valueHistoryBy,
  trailingTwelveMonths,
  incomeByMonth,
  calculatedValuation,
  unrealizedGains,
} from "../portfolio/compute.js";
import { loadPositions, loadInstruments, loadTransactions, loadLatestTaxLots, today } from "../portfolio/queries.js";
import { unrealizedSummary } from "./portfolio.js";
import { loadGroupMapping, UNASSIGNED, type GroupMapping } from "../groups/config.js";
import { latestCloses, noSourceIds } from "../marketdata/sync.js";
import { performanceTable, ytdReturn, PERIODS, type SecurityInput } from "../portfolio/performance.js";
import { db } from "../db/client.js";
import { benchmarkRows, type BenchmarkRow } from "../marketdata/benchmarks.js";
import { marketPrices, corporateActions } from "../db/schema.js";
import { and, asc, gte, inArray, sql } from "drizzle-orm";

const NameParams = z.object({ name: z.string().min(1) });
const AsOfQuery = z.object({ asOf: z.iso.date().optional() });

/** Share minus target, as a fraction ("0.031" = 3.1 points over). */
const drift = (share: string | null, target: string | null) => (share == null || target == null ? null : new Decimal(share).minus(target).toString());

function describe(mapping: GroupMapping, name: string) {
  const g = mapping.groups.find((x) => x.name === name);
  return g ?? { name, description: name === UNASSIGNED ? "Securities not mapped to a group in config.json" : null, target: null, securities: [], cash: false };
}

/** Bars, splits and dividends for the current holdings, enough to cover the longest period. */
type HeldRow = { instrumentId: number; quantity: string | null; value: string };

async function performanceInputs(holdings: HeldRow[], cashIds: Set<number>) {
  const ids = holdings.filter((h) => !cashIds.has(h.instrumentId)).map((h) => h.instrumentId);
  const closes = await latestCloses(ids);
  // A cash-only set has no closes of its own: measure it to the newest close stored for anything.
  const endDate =
    [...closes.values()].map((c) => c.date).sort().at(-1) ??
    (await db.select({ d: sql<string | null>`max(${marketPrices.priceDate})` }).from(marketPrices))[0]?.d ??
    null;
  if (!endDate) return { endDate: null, inputs: [] as SecurityInput[] };
  // 40 days of slack so the base close (on/before end − 360d) is found across holidays.
  const since = new Date(`${endDate}T00:00:00Z`);
  since.setUTCDate(since.getUTCDate() - Math.max(...PERIODS) - 40);
  const [bars, actions] = await Promise.all([
    db
      .select({ instrumentId: marketPrices.instrumentId, date: marketPrices.priceDate, close: marketPrices.close })
      .from(marketPrices)
      .where(and(inArray(marketPrices.instrumentId, ids), gte(marketPrices.priceDate, since.toISOString().slice(0, 10))))
      .orderBy(asc(marketPrices.priceDate)),
    db
      .select({
        instrumentId: corporateActions.instrumentId,
        type: corporateActions.type,
        exDate: corporateActions.exDate,
        rate: corporateActions.rate,
        oldRate: corporateActions.oldRate,
        newRate: corporateActions.newRate,
      })
      .from(corporateActions)
      .where(inArray(corporateActions.instrumentId, ids)),
  ]);
  const inputs: SecurityInput[] = holdings.map((h) => {
    const mine = actions.filter((a) => a.instrumentId === h.instrumentId);
    return {
      instrumentId: h.instrumentId,
      quantity: h.quantity,
      cashValue: cashIds.has(h.instrumentId) ? h.value : undefined,
      bars: bars.filter((b) => b.instrumentId === h.instrumentId),
      splits: mine
        .filter((a) => (a.type === "forward_split" || a.type === "reverse_split") && a.oldRate && a.newRate)
        .map((a) => ({ exDate: a.exDate, oldRate: a.oldRate!, newRate: a.newRate! })),
      dividends: mine.filter((a) => a.type === "cash_dividend" && a.rate != null).map((a) => ({ exDate: a.exDate, rate: a.rate! })),
    };
  });
  return { endDate, inputs };
}

type PerfSets = { name: string; instrumentIds: number[]; instrumentId?: number; symbol?: string | null }[];

async function performance(holdings: HeldRow[], cashIds: Set<number>, sets: PerfSets, label: (id: number) => string) {
  const { endDate, inputs } = await performanceInputs(holdings, cashIds);
  if (!endDate) return { endDate: null, periods: PERIODS, rows: [], benchmarks: [] as BenchmarkRow[], ytd: null };
  const ytd = ytdReturn(inputs, endDate, sets[0]?.instrumentIds ?? []);
  return {
    endDate,
    periods: PERIODS,
    // Year to date for the first set (the consolidated portfolio, or the group), same method as the periods.
    ytd: { ...ytd, excluded: ytd.excluded.map((e) => ({ symbol: label(e.instrumentId), reason: e.reason })) },
    // Index proxies (SPY/DIA/IWM) over the same periods to the same end date.
    benchmarks: await benchmarkRows(endDate),
    rows: performanceTable(inputs, endDate, sets).map((row, i) => ({
      ...row,
      instrumentId: sets[i].instrumentId ?? null,
      symbol: sets[i].symbol ?? null,
      periods: row.periods.map((c) => ({ ...c, excluded: c.excluded.map((e) => ({ symbol: label(e.instrumentId), reason: e.reason })) })),
    })),
  };
}

const cashIdsOf = (insts: { id: number; instrumentType: string }[]) => new Set(insts.filter((i) => i.instrumentType === "cash").map((i) => i.id));

export const CONSOLIDATED = "Consolidated portfolio";

export async function groupRoutes(app: FastifyInstance) {
  app.get("/api/groups", async (req) => {
    const { asOf = today() } = AsOfQuery.parse(req.query);
    const [positions, insts, txns] = await Promise.all([loadPositions(), loadInstruments(), loadTransactions()]);
    const mapping = await loadGroupMapping(insts);
    const latest = statementDates(positions).at(-1) ?? null;
    const totals = latest ? totalsByAt(positions, latest, mapping.groupOf, mapping.names) : [];
    const groupOfTxn = (id: number | null) => (id == null ? UNASSIGNED : mapping.groupOf(id));

    const groups = mapping.names
      .map((name) => {
        const t = totals.find((x) => x.key === name);
        const def = describe(mapping, name);
        return {
          ...def,
          value: t?.value ?? "0",
          share: t?.share ?? null,
          drift: drift(t?.share ?? null, def.target),
          holdings: t?.holdings ?? 0,
          estimatedAnnualIncome: t?.estimatedAnnualIncome ?? "0",
          incomeTtm: trailingTwelveMonths(txns.filter((x) => groupOfTxn(x.instrumentId) === name), asOf).amount,
        };
      })
      // Hide an empty Unassigned bucket; keep configured groups even when empty.
      .filter((g) => g.name !== UNASSIGNED || g.holdings > 0 || new Decimal(g.incomeTtm).gt(0));

    const held = latest ? holdingsAt(positions, latest) : [];
    const instMap = new Map(insts.map((i) => [i.id, i]));
    const label = (id: number) => instMap.get(id)?.symbol ?? instMap.get(id)?.name ?? instMap.get(id)?.cusip ?? `#${id}`;
    const sets: PerfSets = [
      { name: CONSOLIDATED, instrumentIds: held.map((h) => h.instrumentId) },
      ...(mapping.groups.length
        ? groups.map((g) => ({ name: g.name, instrumentIds: held.filter((h) => mapping.groupOf(h.instrumentId) === g.name).map((h) => h.instrumentId) }))
        : []),
    ];

    return {
      configured: mapping.groups.length > 0,
      errors: mapping.errors,
      warnings: mapping.warnings,
      asOfDate: latest,
      total: latest ? totalAt(positions, latest) : "0",
      groups,
      history: valueHistoryBy(positions, mapping.groupOf, mapping.names),
      performance: await performance(held, cashIdsOf(insts), sets, label),
    };
  });

  app.get("/api/groups/:name", async (req, reply) => {
    const { name } = NameParams.parse(req.params);
    const { asOf = today() } = AsOfQuery.parse(req.query);
    const [positions, insts, txns] = await Promise.all([loadPositions(), loadInstruments(), loadTransactions()]);
    const mapping = await loadGroupMapping(insts);
    if (!mapping.names.includes(name)) return reply.code(404).send({ error: `group "${name}" not found` });

    const def = describe(mapping, name);
    const instMap = new Map(insts.map((i) => [i.id, i]));
    const latest = statementDates(positions).at(-1) ?? null;
    const mine = positions.filter((p) => mapping.groupOf(p.instrumentId) === name);
    const myTxns = txns.filter((t) => (t.instrumentId == null ? UNASSIGNED : mapping.groupOf(t.instrumentId)) === name);
    const [t] = latest ? totalsByAt(positions, latest, mapping.groupOf, [name]) : [];

    // Weights within the group (holdingsAt on the group's rows only).
    const holdings = latest ? holdingsAt(mine, latest) : [];
    const closes = await latestCloses(holdings.map((h) => h.instrumentId));
    const calc = calculatedValuation(holdings, closes, cashIdsOf(insts), await noSourceIds());
    const taxLots = await loadLatestTaxLots();
    const gains = unrealizedGains(holdings, taxLots.lots, cashIdsOf(insts));

    return {
      group: def,
      errors: mapping.errors,
      valuation: "reported",
      asOfDate: latest,
      value: t?.value ?? "0",
      share: t?.share ?? null,
      drift: drift(t?.share ?? null, def.target),
      estimatedAnnualIncome: t?.estimatedAnnualIncome ?? "0",
      unrealized: taxLots.asOfDate ? { ...unrealizedSummary(gains, instMap), lotsAsOf: taxLots.asOfDate } : null,
      holdings: holdings.map((h, i) => {
        const inst = instMap.get(h.instrumentId);
        return {
          ...h,
          symbol: inst?.symbol ?? null,
          name: inst?.name ?? null,
          cusip: inst?.cusip ?? null,
          market: calc.holdings[i],
          unrealized: taxLots.asOfDate ? gains.holdings[i] : null,
        };
      }),
      // consolidated statement dates, so dates the group held nothing show as 0
      history: valueHistoryBy(positions, mapping.groupOf, [name]).map((p) => ({ date: p.date, total: p.by[name] })),
      income: { ttm: trailingTwelveMonths(myTxns, asOf), byMonth: incomeByMonth(myTxns) },
      ...(await groupAndHoldingsPerformance(
        holdings,
        cashIdsOf(insts),
        [
          { name, instrumentIds: holdings.map((h) => h.instrumentId) },
          ...holdings.map((h) => {
            const inst = instMap.get(h.instrumentId);
            // Ticker when there is one; otherwise the description (UITs and cash have no ticker).
            return { name: inst?.symbol ?? inst?.name ?? inst?.cusip ?? `#${h.instrumentId}`, instrumentId: h.instrumentId, instrumentIds: [h.instrumentId] };
          }),
        ],
        (id) => instMap.get(id)?.symbol ?? instMap.get(id)?.name ?? instMap.get(id)?.cusip ?? `#${id}`,
      )),
    };
  });
}

/** Group page: the group's own row with benchmarks, and its holdings' rows as a separate table. */
async function groupAndHoldingsPerformance(...args: Parameters<typeof performance>) {
  const perf = await performance(...args);
  return {
    performance: { ...perf, rows: perf.rows.slice(0, 1) },
    holdingsPerformance: { ...perf, rows: perf.rows.slice(1), benchmarks: [] as BenchmarkRow[] },
  };
}
