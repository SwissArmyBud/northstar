import { useApi, type Groups as GroupsData, type GroupDetail as GroupDetailData, type GroupSummary, type Performance, type PerformanceCell } from "../api";
import { Chart } from "../components/Chart";
import { Card, Stat, Status, ReportedNote, HoldingsTable, UnrealizedStat, Meter, WithYield } from "../components/bits";
import { money, date, month, pct, signedPts, signedPct, signedMoney, yieldOn } from "../format";
import { href } from "../router";

export const groupHref = (name: string) => href("groups", encodeURIComponent(name));

export function GroupLink({ name }: { name: string | null | undefined }) {
  if (!name) return <span class="muted">—</span>;
  return <a href={groupHref(name)}>{name}</a>;
}

/** Config problems: shown wherever groups appear, so a broken mapping is never silent. */
export function GroupErrors({ errors, warnings = [] }: { errors: string[]; warnings?: string[] }) {
  if (!errors.length && !warnings.length) return null;
  return (
    <section class="card status-panel">
      {errors.length > 0 && (
        <div>
          <strong class="error">✕ Group mapping not applied.</strong> <span class="muted">Fix config.json; everything shows as Unassigned until then.</span>
          <ul class="small">
            {errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </div>
      )}
      {warnings.length > 0 && (
        <ul class="small muted">
          {warnings.map((w) => (
            <li key={w}>⚠ {w}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function GroupsTable({ groups }: { groups: GroupSummary[] }) {
  const anyTarget = groups.some((g) => g.target != null);
  return (
    <table class="data">
      <thead>
        <tr>
          <th>Group</th>
          <th class="num">Holdings</th>
          <th class="num">Market value</th>
          <th>Share</th>
          {anyTarget && <th class="num">Target</th>}
          {anyTarget && <th class="num" title="Share minus target, in percentage points">vs target</th>}
          <th class="num">Income, TTM</th>
          <th class="num">Est. annual income</th>
        </tr>
      </thead>
      <tbody>
        {groups.map((g) => (
          <tr key={g.name}>
            <td>
              <GroupLink name={g.name} />
              {g.description && <div class="muted small">{g.description}</div>}
            </td>
            <td class="num">{g.holdings}</td>
            <td class="num">{money(g.value)}</td>
            <td>
              <Meter fraction={g.share} />
            </td>
            {anyTarget && <td class="num">{g.target == null ? "—" : pct(g.target)}</td>}
            {anyTarget && <td class="num">{signedPts(g.drift)}</td>}
            <td class="num">{money(g.incomeTtm)}</td>
            <td class="num" title="Estimated annual income @ yield on the group's market value">
              <WithYield income={g.estimatedAnnualIncome} value={g.value} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function cellTitle(c: PerformanceCell) {
  if (c.totalReturn == null) return "No market data for this period";
  return `From ${date(c.baseDate)}: price ${signedPct(c.priceReturn)} + dividends ${signedPct(c.dividendReturn)} (${money(c.dividends)})`;
}

/**
 * Trailing total return of current holdings per period. `firstIsTotal` styles the first row as the
 * total (consolidated portfolio, or the group on its own page); `link` turns row names into links.
 */
export function PerformanceTable({
  perf,
  link,
  firstIsTotal = true,
  method = true,
}: {
  perf: Performance;
  link?: (row: Performance["rows"][number]) => string | null;
  firstIsTotal?: boolean;
  /** Show the methodology note (off where the same note already appears on the page). */
  method?: boolean;
}) {
  if (!perf.endDate) return <p class="muted">Waiting for market data. Returns use stored daily closes; see progress on the Imports page.</p>;
  const notes = new Map<string, string[]>();
  for (const row of perf.rows)
    for (const c of row.periods)
      for (const e of c.excluded) {
        const key = `${e.symbol}: ${e.reason}`;
        notes.set(key, [...(notes.get(key) ?? []), `${c.days}d`]);
      }
  return (
    <>
      <table class="data">
        <thead>
          <tr>
            <th></th>
            {perf.periods.map((d) => (
              <th key={d} class="num">
                {d} days
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {perf.rows.map((row, i) => {
            const url = link?.(row);
            const total = firstIsTotal && i === 0;
            return (
              <tr key={row.name} class={total ? "total-row" : ""}>
                <td>
                  {url ? <a href={url}>{row.name}</a> : row.name}
                </td>
                {row.periods.map((c) => (
                  <td key={c.days} class="num" title={cellTitle(c)}>
                    <div>
                      {signedPct(c.totalReturn)}
                      {c.excluded.length > 0 && c.totalReturn != null && <sup>*</sup>}
                    </div>
                    <div class="muted small">{c.gain == null ? "" : signedMoney(c.gain)}</div>
                  </td>
                ))}
              </tr>
            );
          })}
          {perf.benchmarks.map((b, i) => (
            <tr key={b.symbol} class={i === 0 ? "benchmark-row first" : "benchmark-row"}>
              <td>
                {b.name} <span class="muted small">{b.symbol}</span>
              </td>
              {b.error
                ? perf.periods.map((d) => (
                    <td key={d} class="num muted" title={b.error ?? undefined}>
                      —
                    </td>
                  ))
                : b.periods.map((c) => (
                    <td key={c.days} class="num" title={cellTitle(c)}>
                      {signedPct(c.totalReturn)}
                    </td>
                  ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p class="muted small">
        {method && (
          <>
            Current holdings (latest statement quantities) valued at split-adjusted daily closes through {date(perf.endDate)}, plus cash dividends with ex-dates
            in the period (not reinvested). Value-weighted; not adjusted for trades during the period. Hover a figure for the price/dividend split.
            {perf.benchmarks.length > 0 && " Indexes are represented by the ETFs that track them (SPY, DIA, IWM), on the same total-return basis."}
          </>
        )}
        {notes.size > 0 && (
          <>
            {" "}
            * Left out where data is missing: {[...notes.entries()].map(([k, ds]) => `${k} (${ds.join(", ")})`).join("; ")}.
          </>
        )}
      </p>
    </>
  );
}

const EXAMPLE = `"groups": [
  { "name": "Income", "description": "Dividend payers", "targetPct": 40, "securities": ["COKE"] },
  { "name": "Growth", "targetPct": 60, "securities": ["CASY"] }
]`;

function SetupHelp() {
  return (
    <Card title="Define groups">
      <p class="muted">
        Groups are set in <code>data/config.json</code>. Each security belongs to at most one group (by ticker or CUSIP); anything not listed shows as
        Unassigned, so group totals always add up to the portfolio total. The mapping applies to all history.
      </p>
      <pre class="code">{EXAMPLE}</pre>
      <p class="muted small">Reload this page after saving. No restart is needed.</p>
    </Card>
  );
}

export function Groups() {
  const { data, error, loading } = useApi<GroupsData>("/api/groups");
  return (
    <Status loading={loading} error={error}>
      <h1 class="page-title">Groups</h1>
      {data && (
        <>
          <ReportedNote asOfDate={data.asOfDate} />
          <GroupErrors errors={data.errors} warnings={data.warnings} />
          {!data.configured && !data.errors.length ? (
            <SetupHelp />
          ) : (
            <Card title="All groups" note={`share of ${money(data.total)} consolidated`}>
              <GroupsTable groups={data.groups} />
            </Card>
          )}
          <Card title="Performance" note="trailing total return of current holdings">
            <PerformanceTable perf={data.performance} link={(row) => (data.groups.some((g) => g.name === row.name) ? groupHref(row.name) : null)} />
          </Card>
        </>
      )}
    </Status>
  );
}

export function GroupDetail({ name }: { name: string }) {
  const decoded = decodeURIComponent(name);
  const { data, error, loading } = useApi<GroupDetailData>(`/api/groups/${encodeURIComponent(decoded)}`);
  return (
    <Status loading={loading} error={error}>
      <p>
        <a href={href("groups")}>← Groups</a>
      </p>
      {data && (
        <>
          <h1 class="page-title">{data.group.name}</h1>
          {data.group.description && <p class="subtitle">{data.group.description}</p>}
          <ReportedNote asOfDate={data.asOfDate} />
          <GroupErrors errors={data.errors} />

          <div class="kpis">
            <Stat label="Market value" value={money(data.value)} foot={`as of ${date(data.asOfDate)}`} />
            <Stat
              label="Share of portfolio"
              value={pct(data.share)}
              foot={data.group.target == null ? "no target set" : `target ${pct(data.group.target)} · ${signedPts(data.drift)}`}
            />
            <Stat
              label="Income, trailing 12 months"
              value={money(data.income.ttm.amount)}
              foot={`vs. ${money(data.estimatedAnnualIncome)}${yieldOn(data.estimatedAnnualIncome, data.value) ? ` @ ${yieldOn(data.estimatedAnnualIncome, data.value)}` : ""} estimated`}
            />
            <UnrealizedStat u={data.unrealized} />
          </div>

          <Card title="Value over time" note="reported market value per statement · current mapping applied to all dates">
            <Chart
              kind="line"
              labels={data.history.map((p) => date(p.date))}
              dates={data.history.map((p) => p.date)}
              values={data.history.map((p) => p.total)}
              seriesName="Reported value"
              format={money}
              labelEnd
              ariaLabel={`Reported value of the ${data.group.name} group by statement date`}
            />
          </Card>

          <Card title="Performance" note="trailing total return of current holdings">
            <PerformanceTable perf={data.performance} />
          </Card>

          <Card title="Holdings" note="weights within this group, all accounts combined">
            <HoldingsTable holdings={data.holdings} showMarket lotsAsOf={data.unrealized?.lotsAsOf ?? null} />
          </Card>

          <Card title="Holdings performance" note="trailing total return per holding, current quantities">
            <PerformanceTable
              perf={data.holdingsPerformance}
              firstIsTotal={false}
              method={false}
              link={(row) => (row.instrumentId ? href("holdings", row.instrumentId) : null)}
            />
          </Card>

          {data.income.byMonth.length > 0 && (
            <Card title="Income by month">
              <Chart
                kind="column"
                labels={data.income.byMonth.map((m) => month(m.month))}
                values={data.income.byMonth.map((m) => m.amount)}
                seriesName="Income received"
                format={money}
                ariaLabel={`Monthly income from the ${data.group.name} group`}
              />
            </Card>
          )}
        </>
      )}
    </Status>
  );
}
