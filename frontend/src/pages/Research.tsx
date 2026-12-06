import { useState } from "preact/hooks";
import { useApi, type Research as ResearchData, type ResearchStatus, type InstrumentListItem } from "../api";
import { Chart } from "../components/Chart";
import { Card, Stat, Status } from "../components/bits";
import { price, date, dateTime, signedMoney, signedPct, pct, qty } from "../format";
import { href } from "../router";

const FEED_LABELS: Record<string, string> = {
  delayed_sip: "all US exchanges, 15-min delayed",
  sip: "all US exchanges",
  iex: "IEX exchange only",
};

export function Research({ symbol }: { symbol?: string }) {
  const status = useApi<ResearchStatus>("/api/research/status");
  const held = useApi<InstrumentListItem[]>("/api/instruments");
  const [input, setInput] = useState(symbol ?? "");

  const go = (e: Event) => {
    e.preventDefault();
    const s = input.trim().toUpperCase();
    if (s) window.location.hash = href("research", s);
  };

  return (
    <div>
      <h1 class="page-title">Research</h1>
      <p class="subtitle">Market data from Alpaca. Only the symbol you look up is sent; no account data leaves this machine.</p>

      {status.data && !status.data.configured && <SetupHelp status={status.data} />}

      <form class="filters" onSubmit={go}>
        <input
          value={input}
          onInput={(e) => setInput((e.target as HTMLInputElement).value)}
          placeholder="Symbol, e.g. COKE"
          aria-label="Symbol"
          style={{ font: "inherit", padding: "0.3rem 0.6rem", borderRadius: 6, border: "1px solid var(--axis)", background: "var(--surface-1)", color: "var(--text-primary)", width: "10rem", textTransform: "uppercase" }}
        />
        <button type="submit" class="primary">Look up</button>
        {held.data
          // Research is Alpaca-only; Tiingo mutual funds and First Trust UITs aren't offered here.
          ?.filter((i) => (i.marketSymbol ?? i.symbol) && i.marketSource !== "tiingo" && i.marketSource !== "firsttrust")
          .map((i) => (
            <a key={i.id} href={href("research", (i.marketSymbol ?? i.symbol)!)} class="badge" style={{ fontSize: "0.85rem" }} title={i.name ?? undefined}>
              {i.marketSymbol ?? i.symbol}
            </a>
          ))}
      </form>

      {symbol && status.data?.configured && <SymbolResearch key={symbol} symbol={symbol.toUpperCase()} />}
    </div>
  );
}

function SetupHelp({ status }: { status: ResearchStatus }) {
  return (
    <Card title="Connect Alpaca">
      <p class="muted">{status.reason}</p>
      <ol>
        <li>Create a free account at alpaca.markets and generate an API key (the paper-trading dashboard works; market data uses the same keys).</li>
        <li>
          Copy <code>data/config.example.json</code> to <code>data/config.json</code> and fill in <code>keyId</code> and <code>secretKey</code>.
        </li>
        <li>Reload this page. No restart is needed.</li>
      </ol>
    </Card>
  );
}

function SymbolResearch({ symbol }: { symbol: string }) {
  const { data, error, loading } = useApi<ResearchData>(`/api/research/${encodeURIComponent(symbol)}`);
  return (
    <Status loading={loading} error={error}>
      {data && (
        <>
          <h2 style={{ margin: "0.5rem 0 0.25rem" }}>{data.symbol}</h2>
          <p class="subtitle">
            {data.current.basis === "latest trade" ? "Last trade" : "Latest close"} {dateTime(data.current.time)} · price feed: {FEED_LABELS[data.source.snapshotFeed] ?? data.source.snapshotFeed} · history:{" "}
            {FEED_LABELS[data.source.barsFeed] ?? data.source.barsFeed}, split-adjusted
          </p>

          <div class="kpis">
            <Stat label="Current price" value={price(data.current.price)} foot={data.current.basis} />
            <Stat
              label="Change since previous close"
              value={signedPct(data.current.changePct)}
              foot={`${signedMoney(data.current.change)} vs ${price(data.current.prevClose)} on ${date(data.current.prevCloseDate)}`}
            />
            <Stat
              label="Dividends, last 12 months"
              value={data.corporateActions.dividendsPerShareTtm == null ? "—" : price(data.corporateActions.dividendsPerShareTtm)}
              foot={data.corporateActions.trailingYield == null ? "per share" : `per share · ${pct(data.corporateActions.trailingYield, 2)} trailing yield`}
            />
          </div>

          <Card title="Price change" note="current price vs split-adjusted close; excludes dividends">
            <table class="data">
              <thead>
                <tr>
                  <th>Period</th>
                  <th>Compared with close on</th>
                  <th class="num">Close then</th>
                  <th class="num">Change</th>
                  <th class="num">Change %</th>
                </tr>
              </thead>
              <tbody>
                {data.periods.map((p) => (
                  <tr key={p.days}>
                    <td>{p.days} days</td>
                    <td>{p.baseDate ? date(p.baseDate) : <span class="muted">no data before {date(p.targetDate)}</span>}</td>
                    <td class="num">{price(p.baseClose)}</td>
                    <td class="num">{signedMoney(p.change)}</td>
                    <td class="num">{signedPct(p.changePct)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>

          <Card title="Daily close, last 360 days" note="split-adjusted">
            {data.history.length ? (
              <Chart
                kind="line"
                labels={data.history.map((h) => date(h.date))}
                values={data.history.map((h) => h.close)}
                seriesName="Close"
                format={price}
                labelEnd
                ariaLabel={`${data.symbol} daily closing price, last 360 days`}
              />
            ) : (
              <p class="muted">No daily bars returned.</p>
            )}
          </Card>

          <div class="grid-2">
            <Card title="Dividends" note={`ex-date ${date(data.corporateActions.from)} – ${date(data.corporateActions.to)}`}>
              {data.corporateActions.error ? (
                <p class="error">Corporate actions unavailable: {data.corporateActions.error}</p>
              ) : data.corporateActions.dividends?.length ? (
                <table class="data">
                  <thead>
                    <tr>
                      <th>Ex-date</th>
                      <th>Record</th>
                      <th>Payable</th>
                      <th class="num">Per share</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.corporateActions.dividends.map((d) => (
                      <tr key={d.exDate + d.rate}>
                        <td>
                          {date(d.exDate)} {d.special && <span class="badge">special</span>}
                        </td>
                        <td>{date(d.recordDate)}</td>
                        <td>{date(d.payableDate)}</td>
                        <td class="num">{price(d.rate)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p class="muted">No cash dividends in the last 12 months.</p>
              )}
            </Card>

            <Card title="Splits" note="last 12 months">
              {data.corporateActions.error ? (
                <p class="error">Corporate actions unavailable.</p>
              ) : data.corporateActions.splits?.length ? (
                <table class="data">
                  <thead>
                    <tr>
                      <th>Ex-date</th>
                      <th>Type</th>
                      <th class="num">Ratio</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.corporateActions.splits.map((s) => (
                      <tr key={s.exDate + s.kind}>
                        <td>{date(s.exDate)}</td>
                        <td>{s.kind === "forward" ? "Forward split" : "Reverse split"}</td>
                        <td class="num">
                          {qty(s.newRate)}-for-{qty(s.oldRate)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p class="muted">No splits in the last 12 months.</p>
              )}
            </Card>
          </div>
        </>
      )}
    </Status>
  );
}
