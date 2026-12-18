import type { ComponentChildren } from "preact";
import { Decimal } from "decimal.js";
import { pct, money, qty, price, date, yieldOn, signedMoney, signedPct, TYPE_LABELS } from "../format";
import { href } from "../router";
import type { Holding, HoldingGain, Txn, UnrealizedSummary } from "../api";

/** "$276.37 @ 6.47%" with the yield in small grey text; just the amount when there is no yield. */
export function WithYield({ income, value }: { income: string; value: string }) {
  const y = yieldOn(income, value);
  return (
    <>
      {money(income)}
      {y && <span class="yield"> @ {y}</span>}
    </>
  );
}

/** Unrealized gain tile: "+$1,234.56 +12.3%" over the holdings that have a matching cost basis. */
export function UnrealizedStat({ u }: { u: UnrealizedSummary | null }) {
  if (!u) return <Stat label="Unrealized gain/loss" value="—" foot="no tax-lot file imported" />;
  const left = u.excluded.length ? ` · excludes ${u.excluded.join(", ")} (no matching tax lots)` : "";
  return (
    <Stat
      label="Unrealized gain/loss"
      value={
        <>
          {signedMoney(u.gain)}
          {u.gainPct != null && <span class="yield"> {signedPct(u.gainPct, 1)}</span>}
        </>
      }
      foot={`on ${money(u.costBasis)} cost basis${left}`}
    />
  );
}

export function Stat({ label, value, foot }: { label: string; value: ComponentChildren; foot?: string }) {
  return (
    <div class="stat">
      <div class="label">{label}</div>
      <div class="value">{value}</div>
      {foot && <div class="foot">{foot}</div>}
    </div>
  );
}

export function Card({ title, note, actions, children }: { title: string; note?: string; actions?: ComponentChildren; children: ComponentChildren }) {
  const heading = (
    <h2>
      {title}
      {note && <span class="note">{note}</span>}
    </h2>
  );
  return (
    <section class="card">
      {actions ? (
        <div class="card-head">
          {heading}
          <div class="card-actions">{actions}</div>
        </div>
      ) : (
        heading
      )}
      {children}
    </section>
  );
}

/** Thin share bar + figure. Width from the exact fraction (display only). */
export function Meter({ fraction }: { fraction: string | null }) {
  const w = fraction == null ? 0 : Math.max(0, Math.min(100, new Decimal(fraction).times(100).toNumber()));
  return (
    <div class="meter" aria-label={pct(fraction)}>
      <div class="track">
        <div class="fill" style={{ width: `${w}%` }} />
      </div>
      <span class="fig">{pct(fraction)}</span>
    </div>
  );
}

export function Status({ loading, error, children }: { loading: boolean; error: string | null; children: ComponentChildren }) {
  if (error) return <p class="error">Error: {error}</p>;
  return <div class={loading ? "loading" : ""}>{children}</div>;
}

/** States plainly where values come from. */
export function ReportedNote({ asOfDate, children }: { asOfDate: string | null; children?: ComponentChildren }) {
  return asOfDate ? (
    <p class="subtitle">
      Reported values from the Stifel statement as of {date(asOfDate)}. <span class="badge">reported</span> {children}
    </p>
  ) : (
    <p class="subtitle">No statements imported yet.</p>
  );
}

export function InstrumentLink({ id, symbol, name }: { id: number | null; symbol: string | null; name: string | null }) {
  if (id == null) return <span class="muted">—</span>;
  return (
    <a href={href("holdings", id)} title={name ?? undefined}>
      {symbol ?? name ?? `#${id}`}
    </a>
  );
}

type HoldingRow = Holding & { market?: { close: string | null; closeDate: string | null; value: string | null; basis?: string }; unrealized?: HoldingGain | null };

const lotTerms = (g: { lots: number; long: number; short: number }) =>
  `${g.lots} lot${g.lots === 1 ? "" : "s"}${g.long && g.short ? ` (${g.long} long, ${g.short} short)` : g.long ? " (long term)" : g.short ? " (short term)" : ""}`;

/** "+$539.64 +41.0%" (percent of cost, small grey), or a muted reason with the detail on hover. */
function GainCell({ g, lotsAsOf }: { g: HoldingGain | null | undefined; lotsAsOf: string | null }) {
  const asOf = lotsAsOf ? ` · tax lots as of ${date(lotsAsOf)}` : "";
  if (!g || g.status === "cash") return <td class="num muted">—</td>;
  if (g.status === "no_lots") return <td class="num muted" title={`No tax lots for this holding${asOf}`}>no basis</td>;
  if (g.status === "mismatch")
    return (
      <td class="num muted" title={`Tax lots cover ${qty(g.lotQuantity)} units (${lotTerms(g)}), ${qty(new Decimal(g.differenceUnits).abs().toString())} ${g.differenceUnits.startsWith("-") ? "fewer" : "more"} than the statement${g.differenceValue ? `, about ${money(new Decimal(g.differenceValue).abs().toString())}` : ""}${asOf}`}>
        lots differ
      </td>
    );
  return (
    <td class="num" title={`Cost basis ${money(g.costBasis)} · ${lotTerms(g)}${asOf}`}>
      {signedMoney(g.gain)}
      {g.gainPct != null && <span class="yield"> {signedPct(g.gainPct, 1)}</span>}
    </td>
  );
}

function marketCloseCell(m: HoldingRow["market"]) {
  if (m?.basis === "cash") return { text: "cash", title: "Cash balance: counted at the reported amount" };
  if (m?.basis === "reported") return { text: "statement", title: "Not listed on Alpaca: counted at the statement price" };
  return { text: price(m?.close ?? null), title: m?.closeDate ? `close ${date(m.closeDate)}` : "no market data yet" };
}

export function HoldingsTable({ holdings, showMarket = false, lotsAsOf = null }: { holdings: HoldingRow[]; showMarket?: boolean; lotsAsOf?: string | null }) {
  const showGroup = holdings.some((h) => h.group);
  const showGain = holdings.some((h) => h.unrealized != null);
  if (!holdings.length) return <p class="muted">No positions on this statement.</p>;
  return (
    <table class="data">
      <thead>
        <tr>
          <th>Security</th>
          <th>Name</th>
          {showGroup && <th>Group</th>}
          <th class="num">Quantity</th>
          {showMarket ? <th class="num" title="Latest stored market close (unadjusted)">Market close</th> : <th class="num">Price</th>}
          <th class="num">Market value</th>
          {showGain && <th class="num" title="Market value minus tax-lot cost basis · % of cost">Unrealized G/L</th>}
          <th>Weight</th>
          <th class="num">Est. annual income</th>
        </tr>
      </thead>
      <tbody>
        {holdings.map((h) => (
          <tr key={h.instrumentId}>
            <td>
              <InstrumentLink id={h.instrumentId} symbol={h.symbol} name={h.name} />
            </td>
            <td class="muted">{h.name}</td>
            {showGroup && (
              <td>
                <a href={href("groups", encodeURIComponent(h.group!))}>{h.group}</a>
              </td>
            )}
            <td class="num">{qty(h.quantity)}</td>
            {showMarket ? (
              <td class={marketCloseCell(h.market).text.startsWith("$") ? "num" : "num muted"} title={marketCloseCell(h.market).title}>
                {marketCloseCell(h.market).text}
              </td>
            ) : (
              <td class="num">{price(h.price)}</td>
            )}
            <td class="num">{money(h.value)}</td>
            {showGain && <GainCell g={h.unrealized} lotsAsOf={lotsAsOf} />}
            <td>
              <Meter fraction={h.weight} />
            </td>
            <td class="num" title="Estimated annual income @ yield on market value">
              <WithYield income={h.estimatedAnnualIncome} value={h.value} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function TxnTable({ txns, showAccount = true, showInstrument = true }: { txns: Txn[]; showAccount?: boolean; showInstrument?: boolean }) {
  if (!txns.length) return <p class="muted">No transactions.</p>;
  return (
    <table class="data">
      <thead>
        <tr>
          <th>Date</th>
          <th>Type</th>
          {showInstrument && <th>Security</th>}
          {showAccount && <th>Account</th>}
          <th class="num">Quantity</th>
          <th class="num">Price</th>
          <th class="num">Amount</th>
          <th>Description</th>
        </tr>
      </thead>
      <tbody>
        {txns.map((t) => (
          <tr key={t.id}>
            <td class="num" style={{ textAlign: "left" }}>{date(t.tradeDate)}</td>
            <td title={t.sourceType}>{TYPE_LABELS[t.type] ?? t.type}</td>
            {showInstrument && (
              <td>
                <InstrumentLink id={t.instrumentId} symbol={t.symbol} name={t.name} />
              </td>
            )}
            {showAccount && (
              <td>
                <a href={href("accounts", t.accountId)}>{t.account}</a>
              </td>
            )}
            <td class="num">{t.quantity == null ? "" : qty(t.quantity)}</td>
            <td class="num">{t.price == null ? "" : price(t.price)}</td>
            <td class="num">{money(t.amount)}</td>
            <td class="muted">{t.description}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
