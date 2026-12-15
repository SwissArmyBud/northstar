import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  valueHistory,
  holdingsAt,
  accountTotalsAt,
  positionsByAccountAt,
  totalAt,
  estimatedAnnualIncomeAt,
  statementDates,
  trailingTwelveMonths,
  incomeByMonth,
  incomeBy,
  incomeOnly,
  calculatedValuation,
  unrealizedGains,
} from "../portfolio/compute.js";
import { latestCloses, noSourceIds } from "../marketdata/sync.js";
import { splitAdjust } from "../marketdata/history.js";
import { minusDays } from "../marketdata/research.js";
import { db } from "../db/client.js";
import { marketPrices, corporateActions, marketDataStatus } from "../db/schema.js";
import { and, asc, desc, eq, gte, inArray } from "drizzle-orm";
import { loadPositions, loadAccounts, loadInstruments, loadTransactions, loadLatestTaxLots, today } from "../portfolio/queries.js";
import { loadGroupMapping } from "../groups/config.js";
import { benchmarkHistory } from "../marketdata/benchmarks.js";

const IdParams = z.object({ id: z.coerce.number().int().positive() });
const AsOfQuery = z.object({ asOf: z.iso.date().optional() });
const TxnQuery = z.object({
  accountId: z.coerce.number().int().positive().optional(),
  instrumentId: z.coerce.number().int().positive().optional(),
  type: z.string().optional(),
});

type Lookup<T extends { id: number }> = Map<number, T>;
const byId = <T extends { id: number }>(rows: T[]): Lookup<T> => new Map(rows.map((r) => [r.id, r]));

function instrumentLabel(i: { symbol: string | null; name: string | null; cusip: string | null } | undefined) {
  return { symbol: i?.symbol ?? null, name: i?.name ?? null, cusip: i?.cusip ?? null };
}

/** Totals for display: excluded holdings by label instead of id. */
export function unrealizedSummary(
  g: ReturnType<typeof unrealizedGains>,
  instMap: Map<number, { symbol: string | null; name: string | null; cusip: string | null }>,
) {
  const { holdings: _rows, excluded, ...totals } = g;
  return { ...totals, excluded: excluded.map((id) => instMap.get(id)?.symbol ?? instMap.get(id)?.name ?? instMap.get(id)?.cusip ?? `#${id}`) };
}

export async function portfolioRoutes(app: FastifyInstance) {
  // ---------- overview ----------
  app.get("/api/portfolio/overview", async (req) => {
    const { asOf = today() } = AsOfQuery.parse(req.query);
    const [positions, accts, insts, txns] = await Promise.all([loadPositions(), loadAccounts(), loadInstruments(), loadTransactions()]);
    const acctIds = accts.map((a) => a.id);
    const instMap = byId(insts);
    const acctMap = byId(accts);
    const dates = statementDates(positions);
    const latest = dates.at(-1) ?? null;
    const holdings = latest ? holdingsAt(positions, latest) : [];
    const closes = await latestCloses(holdings.map((h) => h.instrumentId));
    const cashIds = new Set(insts.filter((i) => i.instrumentType === "cash").map((i) => i.id));
    const calc = calculatedValuation(holdings, closes, cashIds, await noSourceIds());
    const groups = await loadGroupMapping(insts);
    const history = valueHistory(positions, acctIds).map(({ date, total }) => ({ date, total }));
    const taxLots = await loadLatestTaxLots();
    const gains = unrealizedGains(holdings, taxLots.lots, cashIds);

    return {
      valuation: "reported",
      asOfDate: latest,
      // Latest statement quantities x latest stored market close. Labelled separately; never mixed into reported values.
      calculated: {
        ...calc,
        missing: calc.missing.map((id) => instMap.get(id)?.symbol ?? instMap.get(id)?.name ?? `#${id}`),
        reported: calc.reported.map((id) => instMap.get(id)?.symbol ?? instMap.get(id)?.name ?? `#${id}`),
      },
      total: latest ? totalAt(positions, latest) : "0",
      estimatedAnnualIncome: latest ? estimatedAnnualIncomeAt(positions, latest) : "0",
      // Reported market value minus cost basis from the newest tax-lot file (null when none imported).
      unrealized: taxLots.asOfDate ? { ...unrealizedSummary(gains, instMap), lotsAsOf: taxLots.asOfDate } : null,
      accounts: latest
        ? accountTotalsAt(positions, latest, acctIds).map((a) => ({ ...a, displayName: acctMap.get(a.accountId)!.displayName }))
        : [],
      holdings: holdings.map((h, i) => ({
        ...h,
        ...instrumentLabel(instMap.get(h.instrumentId)),
        group: groups.groups.length ? groups.groupOf(h.instrumentId) : null,
        market: calc.holdings[i],
        unrealized: taxLots.asOfDate ? gains.holdings[i] : null,
      })),
      history,
      // Index ETFs rebased onto the portfolio's dollar scale, on the same statement dates.
      benchmarkHistory: await benchmarkHistory(history),
      income: {
        ttm: trailingTwelveMonths(txns, asOf),
        recent: incomeOnly(txns)
          .slice(0, 5)
          .map((t) => ({ ...t, ...instrumentLabel(t.instrumentId ? instMap.get(t.instrumentId) : undefined), account: acctMap.get(t.accountId)!.displayName })),
      },
    };
  });

  // ---------- accounts ----------
  app.get("/api/accounts", async () => {
    const [positions, accts] = await Promise.all([loadPositions(), loadAccounts()]);
    const latest = statementDates(positions).at(-1);
    const totals = latest ? accountTotalsAt(positions, latest, accts.map((a) => a.id)) : [];
    return accts.map((a) => {
      const t = totals.find((x) => x.accountId === a.id);
      return { ...a, asOfDate: latest ?? null, value: t?.value ?? "0", share: t?.share ?? null, positions: t?.positions ?? 0 };
    });
  });

  app.get("/api/accounts/:id", async (req, reply) => {
    const { id } = IdParams.parse(req.params);
    const [positions, accts, insts, txns] = await Promise.all([loadPositions(), loadAccounts(), loadInstruments(), loadTransactions()]);
    const account = accts.find((a) => a.id === id);
    if (!account) return reply.code(404).send({ error: "account not found" });
    const instMap = byId(insts);
    const mine = positions.filter((p) => p.accountId === id);
    const latest = statementDates(positions).at(-1) ?? null;
    const myTxns = txns.filter((t) => t.accountId === id);

    return {
      account,
      valuation: "reported",
      asOfDate: latest,
      total: latest ? totalAt(mine, latest) : "0",
      estimatedAnnualIncome: latest ? estimatedAnnualIncomeAt(mine, latest) : "0",
      holdings: latest ? holdingsAt(mine, latest).map((h) => ({ ...h, ...instrumentLabel(instMap.get(h.instrumentId)) })) : [],
      // consolidated statement dates, so days this account held nothing show as 0
      history: valueHistory(positions, [id]).map(({ date, byAccount }) => ({ date, total: byAccount[id] })),
      transactions: myTxns.map((t) => ({ ...t, ...instrumentLabel(t.instrumentId ? instMap.get(t.instrumentId) : undefined) })),
    };
  });

  // ---------- instruments ----------
  app.get("/api/instruments", async () => {
    const [positions, insts] = await Promise.all([loadPositions(), loadInstruments()]);
    const latest = statementDates(positions).at(-1);
    const holdings = latest ? holdingsAt(positions, latest) : [];
    const groups = await loadGroupMapping(insts);
    return insts.map((i) => {
      const h = holdings.find((x) => x.instrumentId === i.id);
      return { ...i, group: groups.groups.length ? groups.groupOf(i.id) : null, asOfDate: latest ?? null, quantity: h?.quantity ?? "0", price: h?.price ?? null, value: h?.value ?? "0", weight: h?.weight ?? null };
    });
  });

  app.get("/api/instruments/:id", async (req, reply) => {
    const { id } = IdParams.parse(req.params);
    const [positions, accts, insts, txns] = await Promise.all([loadPositions(), loadAccounts(), loadInstruments(), loadTransactions()]);
    const instrument = insts.find((i) => i.id === id);
    if (!instrument) return reply.code(404).send({ error: "instrument not found" });
    const acctMap = byId(accts);
    const latest = statementDates(positions).at(-1) ?? null;
    const mine = positions.filter((p) => p.instrumentId === id);

    // One reported price per statement date (the same across accounts on a consolidated statement).
    const priceByDate = new Map<string, string>();
    for (const p of mine) if (p.price != null && !priceByDate.has(p.asOfDate)) priceByDate.set(p.asOfDate, p.price);

    const myTxns = txns.filter((t) => t.instrumentId === id);

    // Stored market data: raw closes for the last 360 days, split-adjusted for the chart.
    const latestClose = (await latestCloses([id])).get(id) ?? null;
    const since = minusDays(latestClose?.date ?? today(), 360);
    const [bars, splits, [mdStatus]] = await Promise.all([
      db
        .select({ date: marketPrices.priceDate, close: marketPrices.close })
        .from(marketPrices)
        .where(and(eq(marketPrices.instrumentId, id), gte(marketPrices.priceDate, since)))
        .orderBy(asc(marketPrices.priceDate)),
      db
        .select({ exDate: corporateActions.exDate, oldRate: corporateActions.oldRate, newRate: corporateActions.newRate })
        .from(corporateActions)
        .where(and(eq(corporateActions.instrumentId, id), inArray(corporateActions.type, ["forward_split", "reverse_split"]))),
      db.select().from(marketDataStatus).where(eq(marketDataStatus.instrumentId, id)),
    ]);
    const dividends = await db
      .select({ exDate: corporateActions.exDate, payableDate: corporateActions.payableDate, rate: corporateActions.rate, special: corporateActions.special })
      .from(corporateActions)
      .where(and(eq(corporateActions.instrumentId, id), eq(corporateActions.type, "cash_dividend")))
      .orderBy(desc(corporateActions.exDate))
      .limit(8);

    const groups = await loadGroupMapping(insts);

    return {
      instrument,
      group: groups.groups.length ? groups.groupOf(id) : null,
      market: {
        status: mdStatus ?? null,
        latestClose,
        history: splitAdjust(bars, splits.map((s) => ({ exDate: s.exDate, oldRate: s.oldRate!, newRate: s.newRate! }))).map((b) => ({
          date: b.date,
          close: b.close,
          adjClose: b.adjClose,
        })),
        splitsInWindow: splits.filter((s) => s.exDate > since).length,
        dividends,
      },
      valuation: "reported",
      asOfDate: latest,
      positions: latest
        ? positionsByAccountAt(mine, latest).map((a) => ({ ...a, displayName: acctMap.get(a.accountId)!.displayName }))
        : [],
      priceHistory: [...priceByDate.entries()].map(([date, price]) => ({ date, price })),
      income: { byMonth: incomeByMonth(myTxns), events: incomeOnly(myTxns).length },
      transactions: myTxns.map((t) => ({ ...t, account: acctMap.get(t.accountId)!.displayName })),
    };
  });

  // ---------- income ----------
  app.get("/api/income", async (req) => {
    const { asOf = today() } = AsOfQuery.parse(req.query);
    const [accts, insts, txns] = await Promise.all([loadAccounts(), loadInstruments(), loadTransactions()]);
    const acctMap = byId(accts);
    const instMap = byId(insts);
    return {
      ttm: trailingTwelveMonths(txns, asOf),
      byMonth: incomeByMonth(txns),
      byInstrument: incomeBy(txns, "instrumentId").map((g) => ({ ...g, ...instrumentLabel(g.id ? instMap.get(g.id) : undefined) })),
      byAccount: incomeBy(txns, "accountId").map((g) => ({ ...g, displayName: acctMap.get(g.id)!.displayName })),
      events: incomeOnly(txns).map((t) => ({
        ...t,
        ...instrumentLabel(t.instrumentId ? instMap.get(t.instrumentId) : undefined),
        account: acctMap.get(t.accountId)!.displayName,
      })),
    };
  });

  // ---------- transactions ----------
  app.get("/api/transactions", async (req) => {
    const q = TxnQuery.parse(req.query);
    const [accts, insts, txns] = await Promise.all([loadAccounts(), loadInstruments(), loadTransactions()]);
    const acctMap = byId(accts);
    const instMap = byId(insts);
    return txns
      .filter((t) => (q.accountId ? t.accountId === q.accountId : true))
      .filter((t) => (q.instrumentId ? t.instrumentId === q.instrumentId : true))
      .filter((t) => (q.type ? t.type === q.type : true))
      .map((t) => ({ ...t, ...instrumentLabel(t.instrumentId ? instMap.get(t.instrumentId) : undefined), account: acctMap.get(t.accountId)!.displayName }));
  });
}
