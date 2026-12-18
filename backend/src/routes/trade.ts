import type { FastifyInstance } from "fastify";
import { Decimal } from "decimal.js";
import { holdingsAt, lotDifference, statementDates } from "../portfolio/compute.js";
import { loadAccounts, loadInstruments, loadLatestTaxLots, loadPositions } from "../portfolio/queries.js";
import { latestCloses } from "../marketdata/sync.js";

export async function tradeRoutes(app: FastifyInstance) {
  // Read-only starting point for the trade calculator: cash and positions per account on the latest
  // statement, with each position's open tax lots (newest lot file, oldest lot first). Trades are worked out in the browser and never sent here or stored.
  app.get("/api/trade/inputs", async () => {
    const [positions, accts, insts, taxLots] = await Promise.all([loadPositions(), loadAccounts(), loadInstruments(), loadLatestTaxLots()]);
    const instMap = new Map(insts.map((i) => [i.id, i]));
    const latest = statementDates(positions).at(-1) ?? null;
    const current = positions.filter((p) => p.asOfDate === latest);
    const closes = await latestCloses([...new Set(current.map((p) => p.instrumentId))]);

    return {
      asOfDate: latest,
      lotsAsOf: taxLots.asOfDate,
      accounts: accts
        .map((a) => ({ account: a, held: latest ? holdingsAt(current.filter((p) => p.accountId === a.id), latest) : [] }))
        .filter(({ held }) => held.length > 0)
        .map(({ account, held }) => {
          const isCash = (id: number) => instMap.get(id)?.instrumentType === "cash";
          return {
            id: account.id,
            displayName: account.displayName,
            last4: account.externalAccountNumber.slice(-4),
            cash: held.filter((h) => isCash(h.instrumentId)).reduce((sum, h) => sum.plus(h.value), new Decimal(0)).toString(),
            positions: held
              .filter((h) => !isCash(h.instrumentId) && h.quantity != null)
              .map((h) => {
                const inst = instMap.get(h.instrumentId);
                const close = closes.get(h.instrumentId);
                const lots = taxLots.lots.filter((l) => l.accountId === account.id && l.instrumentId === h.instrumentId);
                const lotQuantity = lots.reduce((sum, l) => sum.plus(l.quantity), new Decimal(0));
                return {
                  security: inst?.symbol ?? inst?.name ?? inst?.cusip ?? `#${h.instrumentId}`,
                  ticker: inst?.symbol ?? null,
                  cusip: inst?.cusip ?? null,
                  name: inst?.name ?? null,
                  quantity: h.quantity!,
                  price: close?.close ?? h.price,
                  priceSource: close ? "close" : "statement",
                  priceDate: close?.date ?? latest!,
                  lots: lots.map((l) => ({ quantity: l.quantity, costBasis: l.costBasis, term: l.holdingTerm })),
                  /** False when the lots add up to more or less than the statement quantity, beyond rounding. */
                  lotsMatch: lotDifference(lotQuantity, h.quantity!, h.value).matches,
                };
              }),
          };
        }),
    };
  });
}
