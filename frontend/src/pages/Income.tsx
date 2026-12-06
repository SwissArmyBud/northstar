import { Decimal } from "decimal.js";
import { useApi, type Income as IncomeData } from "../api";
import { Chart } from "../components/Chart";
import { Card, Stat, Status, TxnTable, Meter, InstrumentLink } from "../components/bits";
import { money, date, month, sumDecimals } from "../format";
import { href } from "../router";

const share = (part: string, whole: string) => (new Decimal(whole).isZero() ? null : new Decimal(part).div(whole).toString());

export function Income() {
  const { data, error, loading } = useApi<IncomeData>("/api/income");
  const total = data ? sumDecimals(data.byInstrument.map((g) => g.amount)) : "0";
  return (
    <Status loading={loading} error={error}>
      <h1 class="page-title">Income</h1>
      <p class="subtitle">Dividends and interest received, from imported Stifel activity.</p>
      {data && (
        <>
          <div class="kpis">
            <Stat label="Trailing 12 months" value={money(data.ttm.amount)} foot={`${date(data.ttm.from)} – ${date(data.ttm.to)}`} />
            <Stat label="All imported income" value={money(total)} foot={`${data.events.length} payments`} />
          </div>

          <Card title="Income by month" note="received, all accounts">
            {data.byMonth.length ? (
              <Chart
                kind="column"
                labels={data.byMonth.map((m) => month(m.month))}
                values={data.byMonth.map((m) => m.amount)}
                seriesName="Income received"
                format={money}
                ariaLabel="Income received per month"
              />
            ) : (
              <p class="muted">No income imported yet.</p>
            )}
          </Card>

          <div class="grid-2">
            <Card title="By security">
              <table class="data">
                <tbody>
                  {data.byInstrument.map((g) => (
                    <tr key={g.id}>
                      <td>
                        <InstrumentLink id={g.id} symbol={g.symbol} name={g.name} />
                      </td>
                      <td class="num">{money(g.amount)}</td>
                      <td>
                        <Meter fraction={share(g.amount, total)} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
            <Card title="By account">
              <table class="data">
                <tbody>
                  {data.byAccount.map((g) => (
                    <tr key={g.id}>
                      <td>
                        <a href={href("accounts", g.id)}>{g.displayName}</a>
                      </td>
                      <td class="num">{money(g.amount)}</td>
                      <td>
                        <Meter fraction={share(g.amount, total)} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </div>

          <Card title="Payments">
            <TxnTable txns={data.events} />
          </Card>
        </>
      )}
    </Status>
  );
}
