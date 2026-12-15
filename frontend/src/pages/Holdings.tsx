import { useMemo, useState } from "preact/hooks";
import { useApi, type InstrumentListItem, type InstrumentDetail as InstrumentDetailData } from "../api";
import { Chart } from "../components/Chart";
import { Card, Stat, Status, ReportedNote, TxnTable, Meter } from "../components/bits";
import { money, qty, price, date, month, sumDecimals } from "../format";
import { href } from "../router";
import { GroupLink } from "./Groups";

export function Holdings() {
  const { data, error, loading } = useApi<InstrumentListItem[]>("/api/instruments");
  const showGroup = !!data?.some((i) => i.group);
  return (
    <Status loading={loading} error={error}>
      <h1 class="page-title">Holdings</h1>
      {data && (
        <>
          <ReportedNote asOfDate={data[0]?.asOfDate ?? null} />
          <Card title="Securities" note="all accounts combined">
            <table class="data">
              <thead>
                <tr>
                  <th>Symbol</th>
                  <th>Name</th>
                  {showGroup && <th>Group</th>}
                  <th>CUSIP</th>
                  <th>Type</th>
                  <th class="num">Quantity</th>
                  <th class="num">Price</th>
                  <th class="num">Market value</th>
                  <th>Weight</th>
                </tr>
              </thead>
              <tbody>
                {data.map((i) => (
                  <tr key={i.id}>
                    <td>
                      <a href={href("holdings", i.id)}>{i.symbol ?? "—"}</a>
                    </td>
                    <td>{i.name}</td>
                    {showGroup && (
                      <td>
                        <GroupLink name={i.group} />
                      </td>
                    )}
                    <td class="muted">{i.cusip}</td>
                    <td class="muted">{i.instrumentType.replace("_", " ")}</td>
                    <td class="num">{qty(i.quantity)}</td>
                    <td class="num">{price(i.price)}</td>
                    <td class="num">{money(i.value)}</td>
                    <td>
                      <Meter fraction={i.weight} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </>
      )}
    </Status>
  );
}

/** A statement dated on a weekend/holiday matches the last close up to this many days earlier (as the benchmarks do). */
const MAX_CLOSE_LAG_DAYS = 4;
const daysBetween = (a: string, b: string) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;

/**
 * For each statement (reported price), the index of the market close it lines up with: the close on the
 * statement date, or the last one up to 4 days before. -1 when there's none (e.g. outside the window).
 */
export function statementCloseIndex(statements: { date: string }[], closes: { date: string }[]): number[] {
  return statements.map((st) => {
    let found = -1;
    for (let k = 0; k < closes.length && closes[k].date <= st.date; k++) found = k;
    return found >= 0 && daysBetween(closes[found].date, st.date) <= MAX_CLOSE_LAG_DAYS ? found : -1;
  });
}

const SOURCE_LABEL: Record<string, string> = { alpaca: "Alpaca", tiingo: "Tiingo", firsttrust: "First Trust" };

export function InstrumentDetail({ id }: { id: string }) {
  const { data, error, loading } = useApi<InstrumentDetailData>(`/api/instruments/${id}`);
  // Hovering a statement in the Reported price chart highlights its as-of point on the market close chart.
  const [hoveredStatement, setHoveredStatement] = useState<number | null>(null);
  const closeIndex = useMemo(() => (data ? statementCloseIndex(data.priceHistory, data.market.history) : []), [data]);
  const marks = useMemo(() => {
    if (!data) return undefined;
    const points = data.priceHistory
      .map((st, k) => ({ st, i: closeIndex[k] }))
      .filter(({ i }) => i >= 0)
      .map(({ st, i }) => ({
        index: i,
        tip: `Statement as of ${date(st.date)}: reported ${price(st.price)}${data.market.history[i].date !== st.date ? ` (close shown is ${date(data.market.history[i].date)})` : ""}`,
      }));
    return points.length ? { name: "Statement as-of", points } : undefined;
  }, [data, closeIndex]);
  return (
    <Status loading={loading} error={error}>
      <p>
        <a href={href("holdings")}>← Holdings</a>
      </p>
      {data && (
        <>
          <h1 class="page-title">
            {data.instrument.symbol ?? "—"} <span class="muted" style={{ fontWeight: 400 }}>{data.instrument.name}</span>
          </h1>
          <ReportedNote asOfDate={data.asOfDate} />

          <div class="kpis">
            <Stat
              label="Quantity held"
              value={
                data.instrument.instrumentType === "cash" ? (
                  "—"
                ) : (
                  <>
                    {qty(sumDecimals(data.positions.map((p) => p.quantity ?? "0")))}
                    {data.priceHistory.length > 0 && <span class="yield"> @ {price(data.priceHistory.at(-1)!.price)}</span>}
                  </>
                )
              }
              foot={`${data.positions.length} account(s)${data.priceHistory.length ? ` · reported price ${date(data.priceHistory.at(-1)!.date)}` : ""}`}
            />
            <Stat
              label="Total market value"
              value={money(sumDecimals(data.positions.map((p) => p.value)))}
              foot={`all accounts · as of ${date(data.asOfDate)}`}
            />
            <Stat label="Identifiers" value={data.instrument.cusip ?? "—"} foot={`CUSIP · ${data.instrument.instrumentType.replace("_", " ")}`} />
            {data.group && (
              <div class="stat">
                <div class="label">Group</div>
                <div class="value">
                  <GroupLink name={data.group} />
                </div>
              </div>
            )}
          </div>

          <Card
            title="Market close, last 360 days"
            note={
              data.market.status
                ? `${SOURCE_LABEL[data.instrument.marketSource ?? "alpaca"] ?? "Market"} daily close${data.market.splitsInWindow ? ", split-adjusted" : ""} · ${data.market.status.barCount.toLocaleString()} days stored since ${date(data.market.status.firstBarDate)}`
                : "waiting for market data"
            }
          >
            {data.market.history.length ? (
              <Chart
                kind="line"
                labels={data.market.history.map((h) => date(h.date))}
                values={data.market.history.map((h) => h.adjClose)}
                seriesName={data.market.splitsInWindow ? "Split-adjusted close" : "Close"}
                format={price}
                labelEnd
                marks={marks}
                highlightIndex={hoveredStatement == null ? null : (closeIndex[hoveredStatement] ?? -1)}
                ariaLabel={`${data.instrument.symbol} daily market close`}
                tableView={false}
              />
            ) : (
              <p class="muted">
                {data.instrument.instrumentType === "cash"
                  ? "Cash balance: no market price; counted at the reported amount."
                  : (data.market.status?.message ?? "No market data stored yet. It loads in the background; see progress on the Imports page.")}
              </p>
            )}
          </Card>

          <Card title="Reported price" note={marks ? "per Stifel statement · hover a date to find it on the market close chart" : "per Stifel statement"}>
            <Chart
              kind="line"
              labels={data.priceHistory.map((p) => date(p.date))}
              dates={data.priceHistory.map((p) => p.date)}
              values={data.priceHistory.map((p) => p.price)}
              seriesName="Reported price"
              format={price}
              labelEnd
              onHoverIndex={setHoveredStatement}
              ariaLabel={`Reported price of ${data.instrument.symbol} by statement date`}
            />
          </Card>

          <Card title="Positions by account">
            {data.positions.length ? (
              <table class="data">
                <thead>
                  <tr>
                    <th>Account</th>
                    <th class="num">Quantity</th>
                    <th class="num">Market value</th>
                    <th>Share</th>
                  </tr>
                </thead>
                <tbody>
                  {data.positions.map((p) => (
                    <tr key={p.accountId}>
                      <td>
                        <a href={href("accounts", p.accountId)}>{p.displayName}</a>
                      </td>
                      <td class="num">{qty(p.quantity)}</td>
                      <td class="num">{money(p.value)}</td>
                      <td>
                        <Meter fraction={p.share} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p class="muted">Not held on the latest statement.</p>
            )}
          </Card>

          {data.income.byMonth.length > 0 && (
            <Card title="Income by month" note={`${data.income.events} payment(s)`}>
              <Chart
                kind="column"
                labels={data.income.byMonth.map((m) => month(m.month))}
                values={data.income.byMonth.map((m) => m.amount)}
                seriesName="Income received"
                format={money}
                ariaLabel={`Monthly income from ${data.instrument.symbol}`}
              />
            </Card>
          )}

          <Card title="Transactions">
            <TxnTable txns={data.transactions} showInstrument={false} />
          </Card>
        </>
      )}
    </Status>
  );
}
