import { useApi, type AccountListItem, type AccountDetail as AccountDetailData } from "../api";
import { Chart } from "../components/Chart";
import { Card, Stat, Status, ReportedNote, HoldingsTable, TxnTable, Meter } from "../components/bits";
import { money, date } from "../format";
import { href } from "../router";

export function Accounts() {
  const { data, error, loading } = useApi<AccountListItem[]>("/api/accounts");
  return (
    <Status loading={loading} error={error}>
      <h1 class="page-title">Accounts</h1>
      {data && (
        <>
          <ReportedNote asOfDate={data[0]?.asOfDate ?? null} />
          <Card title="All accounts">
            <table class="data">
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Institution</th>
                  <th>Account number</th>
                  <th class="num">Positions</th>
                  <th class="num">Market value</th>
                  <th>Share</th>
                </tr>
              </thead>
              <tbody>
                {data.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <a href={href("accounts", a.id)}>{a.displayName}</a>
                    </td>
                    <td>{a.institution}</td>
                    <td class="num" style={{ textAlign: "left" }}>{a.externalAccountNumber}</td>
                    <td class="num">{a.positions}</td>
                    <td class="num">{money(a.value)}</td>
                    <td>
                      <Meter fraction={a.share} />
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

export function AccountDetail({ id }: { id: string }) {
  const { data, error, loading } = useApi<AccountDetailData>(`/api/accounts/${id}`);
  return (
    <Status loading={loading} error={error}>
      <p>
        <a href={href("accounts")}>← Accounts</a>
      </p>
      {data && (
        <>
          <h1 class="page-title">{data.account.displayName}</h1>
          <ReportedNote asOfDate={data.asOfDate} />

          <div class="kpis">
            <Stat label="Market value" value={money(data.total)} foot={`as of ${date(data.asOfDate)}`} />
            <Stat label="Estimated annual income" value={money(data.estimatedAnnualIncome)} />
            <Stat label="Account" value={data.account.externalAccountNumber} foot={data.account.institution} />
          </div>

          <Card title="Value over time" note="reported market value per statement">
            <Chart
              kind="line"
              labels={data.history.map((p) => date(p.date))}
              dates={data.history.map((p) => p.date)}
              values={data.history.map((p) => p.total)}
              seriesName="Reported value"
              format={money}
              labelEnd
              ariaLabel={`Reported value of ${data.account.displayName} by statement date`}
            />
          </Card>

          <Card title="Holdings">
            <HoldingsTable holdings={data.holdings} />
          </Card>

          <Card title="Transactions">
            <TxnTable txns={data.transactions} showAccount={false} />
          </Card>
        </>
      )}
    </Status>
  );
}
