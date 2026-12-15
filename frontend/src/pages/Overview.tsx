import { useApi, type Overview as OverviewData, type Groups } from "../api";
import { Chart } from "../components/Chart";
import { Card, Stat, Status, ReportedNote, HoldingsTable, UnrealizedStat, TxnTable, Meter } from "../components/bits";
import { SyncBadge } from "../components/MarketDataPanel";
import { money, date, price, signedMoney, signedPct, yieldOn } from "../format";
import { useMemo, useState } from "preact/hooks";
import { Decimal } from "decimal.js";
import { href } from "../router";
import { GroupsTable, GroupErrors, PerformanceTable } from "./Groups";

export function Overview() {
  const { data, error, loading, reload } = useApi<OverviewData>("/api/portfolio/overview");
  const groups = useApi<Groups>("/api/groups");
  const reloadAll = () => {
    reload();
    groups.reload();
  };
  return (
    <Status loading={loading} error={error}>
      <h1 class="page-title">Overview</h1>
      {data && (
        <>
          <ReportedNote asOfDate={data.asOfDate}>
            <SyncBadge onSyncFinished={reloadAll} />
          </ReportedNote>

          <div class="hero-label">Consolidated portfolio value</div>
          <div class="hero">{money(data.total)}</div>
          <p class="subtitle">as of {date(data.asOfDate)}</p>

          <div class="kpis">
            <Stat
              label="Income, trailing 12 months"
              value={money(data.income.ttm.amount)}
              foot={`vs. ${money(data.estimatedAnnualIncome)}${yieldOn(data.estimatedAnnualIncome, data.total) ? ` @ ${yieldOn(data.estimatedAnnualIncome, data.total)}` : ""} estimated`}
            />
            <YtdStat groups={groups.data} />
            <UnrealizedStat u={data.unrealized} />
            <Stat label="Accounts · holdings" value={`${data.accounts.length} · ${data.holdings.length}`} />
          </div>

          <ValueOverTime data={data} />

          <PerformanceCard data={groups.data} />

          <Card title="Accounts">
            <table class="data">
              <thead>
                <tr>
                  <th>Account</th>
                  <th class="num">Positions</th>
                  <th class="num">Market value</th>
                  <th>Share</th>
                  <th class="num">Est. annual income</th>
                </tr>
              </thead>
              <tbody>
                {data.accounts.map((a) => (
                  <tr key={a.accountId}>
                    <td>
                      <a href={href("accounts", a.accountId)}>{a.displayName}</a>
                    </td>
                    <td class="num">{a.positions}</td>
                    <td class="num">{money(a.value)}</td>
                    <td>
                      <Meter fraction={a.share} />
                    </td>
                    <td class="num">{money(a.estimatedAnnualIncome)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>

          <GroupsCard data={groups.data} />

          <Card title="Holdings" note="all accounts combined">
            <HoldingsTable holdings={data.holdings} showMarket lotsAsOf={data.unrealized?.lotsAsOf ?? null} />
          </Card>

          <Card title="Recent income">
            <TxnTable txns={data.income.recent} />
            <p>
              <a href={href("income")}>All income →</a>
            </p>
          </Card>
        </>
      )}
    </Status>
  );
}

/** Year-to-date total return of the consolidated portfolio (current holdings, same method as the performance panel). */
function YtdStat({ groups }: { groups: Groups | null }) {
  const y = groups?.performance.ytd;
  if (!y || y.totalReturn == null) return <Stat label="Return, year to date" value="—" foot={groups ? "waiting for market data" : "loading…"} />;
  return (
    <Stat
      label="Return, year to date"
      value={
        <>
          {signedPct(y.totalReturn)}
          <span class="yield"> {signedMoney(y.gain)}</span>
        </>
      }
      foot={`price ${signedPct(y.priceReturn)} + dividends ${signedPct(y.dividendReturn)}`}
    />
  );
}

/** Group summary; hidden until groups are configured (setup lives on the Groups page). */
function GroupsCard({ data }: { data: Groups | null }) {
  if (!data || (!data.configured && !data.errors.length)) return null;
  return (
    <>
      <GroupErrors errors={data.errors} />
      <Card title="Groups">
        <GroupsTable groups={data.groups} />
      </Card>
    </>
  );
}

/** Consolidated row only; the per-group breakdown lives on the Groups page. */
function PerformanceCard({ data }: { data: Groups | null }) {
  if (!data) return null;
  const perf = { ...data.performance, rows: data.performance.rows.slice(0, 1) };
  return (
    <Card title="Performance" note="trailing total return of current holdings">
      <PerformanceTable perf={perf} />
      <p class="small">
        <a href={href("groups")}>By group →</a>
      </p>
    </Card>
  );
}

/** Reported value per statement, with the three index ETFs rebased onto the same dollar scale. */
type BenchmarkLine = OverviewData["benchmarkHistory"][number];

/**
 * Rebase a benchmark onto the portfolio from the first shown statement that has a close:
 * value(d) = portfolio(base) × close(d) / close(base). Same rule as the API's rebasing, re-run when the
 * chart starts at a later statement. `points` and `totals` are aligned by statement.
 */
export function rebase(points: BenchmarkLine["points"], totals: string[]) {
  const base = points.findIndex((p) => p.close != null);
  if (base < 0) return { baseIndex: null, values: points.map(() => null as string | null) };
  const scale = new Decimal(totals[base]).div(points[base].close!);
  return { baseIndex: base, values: points.map((p) => (p.close == null ? null : scale.times(p.close).toDecimalPlaces(2).toString())) };
}

function ValueOverTime({ data }: { data: OverviewData }) {
  const all = data.history;
  // First statement shown: earlier ones are dropped and the indexes rebase to it. Default: all of them.
  const [fromDate, setFromDate] = useState<string | null>(null);
  const start = Math.max(0, fromDate ? all.findIndex((p) => p.date === fromDate) : 0);
  const history = all.slice(start);
  const totals = history.map((p) => p.total);

  const { extraSeries, baseDate } = useMemo(() => {
    let baseDate: string | null = null;
    const extraSeries = (data.benchmarkHistory ?? []).map((b) => {
      const points = b.points.slice(start);
      const r = rebase(points, totals);
      if (r.baseIndex != null) baseDate ??= points[r.baseIndex].date;
      return {
        name: `${b.name} (${b.symbol})`,
        values: r.values,
        detail: (i: number) => {
          const p = points[i];
          return p.close == null ? null : `${b.symbol} ${price(p.close)}${p.closeDate !== p.date ? ` on ${date(p.closeDate)}` : ""}`;
        },
      };
    });
    return { extraSeries, baseDate };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, start]);

  const bench = data.benchmarkHistory ?? [];
  const note = baseDate
    ? `reported market value per statement · indexes rebased to the portfolio on ${date(baseDate)} (price only)`
    : bench.length
      ? "reported market value per statement · no index closes yet for these statement dates"
      : "reported market value per statement";
  const picker =
    all.length > 1 ? (
      <label>
        First statement{" "}
        <select
          value={all[start].date}
          // the last statement alone isn't a line, so it isn't offered
          onChange={(e) => setFromDate((e.target as HTMLSelectElement).value === all[0].date ? null : (e.target as HTMLSelectElement).value)}
        >
          {all.slice(0, -1).map((p) => (
            <option key={p.date} value={p.date}>
              {date(p.date)}
            </option>
          ))}
        </select>
      </label>
    ) : undefined;
  return (
    <Card title="Value over time" note={note} actions={picker}>
      <Chart
        kind="line"
        labels={history.map((p) => date(p.date))}
        dates={history.map((p) => p.date)}
        values={totals}
        seriesName="Portfolio (reported)"
        format={money}
        labelEnd
        extraSeries={extraSeries}
        ariaLabel="Consolidated reported portfolio value by statement date, with S&P 500, Dow Jones and Russell 2000 ETFs rebased to the same starting value"
      />
    </Card>
  );
}
