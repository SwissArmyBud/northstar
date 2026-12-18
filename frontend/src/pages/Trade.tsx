import { useRef, useState } from "preact/hooks";
import { Decimal } from "decimal.js";
import { getJson, useApi, type Research, type TradeInputs } from "../api";
import { Card, Status } from "../components/bits";
import { date, dateTime, money, qty, signedMoney, sumDecimals } from "../format";
import { parseAmount, tradeGains, tradeImpact, tradeSize, tradesText, type Trade as TradeValues } from "../trade";

/** lookupName: description of a ticker that isn't held, from Alpaca. */
type Row = TradeValues & { id: number; priceNote: string; lookupName: string | null };

function download(fileName: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function Trade() {
  const { data, error, loading } = useApi<TradeInputs>("/api/trade/inputs");
  return (
    <div>
      <h1 class="page-title">Trade calculator</h1>
      <Status loading={loading} error={error}>
        {data && (data.accounts.length ? <Calculator inputs={data} /> : <p class="subtitle">No statements imported yet.</p>)}
      </Status>
    </div>
  );
}

function Calculator({ inputs }: { inputs: TradeInputs }) {
  const nextId = useRef(1);
  const blank = (accountId: number): Row => ({ id: nextId.current++, accountId, side: "buy", security: "", amount: "", unit: "shares", price: "", priceNote: "", lookupName: null });
  const [rows, setRows] = useState<Row[]>(() => [blank(inputs.accounts[0].id)]);

  const patch = (id: number, change: Partial<Row> | ((r: Row) => Partial<Row>)) =>
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...(typeof change === "function" ? change(r) : change) } : r)));

  const known = new Map(inputs.accounts.flatMap((a) => a.positions).map((p) => [p.security, p]));
  const impact = tradeImpact(inputs.accounts, rows);
  const gains = tradeGains(inputs.accounts, rows);

  /** Pick a security and fill its price: stored price if held anywhere, otherwise an Alpaca lookup. */
  const pickSecurity = async (id: number, typed: string) => {
    const security = typed.trim().toUpperCase();
    const held = [...known.values()].find((p) => p.security.toUpperCase() === security);
    if (held) {
      patch(id, { security: held.security, price: held.price ?? "", priceNote: held.price ? `${held.priceSource} ${date(held.priceDate)}` : "no price stored; enter one" });
      return;
    }
    patch(id, { security, price: "", lookupName: null, priceNote: security ? "looking up price…" : "" });
    if (!security) return;
    // Applied only if the row still holds this security and no price was typed meanwhile.
    const fill = (change: Partial<Row>) => patch(id, (r) => (r.security === security && !r.price ? change : {}));
    try {
      const { current, name } = await getJson<Research>(`/api/research/${encodeURIComponent(security)}`);
      patch(id, (r) => (r.security === security ? { lookupName: name } : {}));
      fill({ price: current.price, priceNote: `${current.basis}${current.time ? ` ${dateTime(current.time)}` : ""}` });
    } catch {
      fill({ priceNote: "no price found; check the ticker or enter a price" });
    }
  };

  /** Switch account or side; a sell keeps its security only if the account holds it. */
  const retarget = (r: Row, change: Partial<Pick<Row, "accountId" | "side">>) => {
    const next = { ...r, ...change };
    const held = inputs.accounts.find((a) => a.id === next.accountId)!.positions.some((p) => p.security === r.security);
    patch(r.id, next.side === "sell" && !held ? { ...change, security: "", price: "", priceNote: "" } : change);
  };

  const downloadTrades = () =>
    download(
      `trades-${new Date().toLocaleDateString("en-CA")}.txt`,
      tradesText(
        rows.map((r) => {
          const held = known.get(r.security);
          return {
            ...r,
            description: held ? held.name : r.lookupName,
            ticker: held ? (held.ticker ?? `CUSIP ${held.cusip ?? "unknown"}`) : r.security,
            account: inputs.accounts.find((a) => a.id === r.accountId)!.last4,
          };
        }),
      ),
    );

  return (
    <>
      <p class="subtitle">
        What-if only: nothing is saved or sent to a broker. Cash and quantities are from the statement as of {date(inputs.asOfDate)}; trades since then aren't included.
      </p>

      <Card title="Trades" actions={<button onClick={() => setRows([blank(inputs.accounts[0].id)])}>Clear</button>}>
        <datalist id="trade-securities">
          {[...known.values()].map((p) => (
            <option key={p.security} value={p.security}>
              {p.name}
            </option>
          ))}
        </datalist>
        <table class="data trade">
          <thead>
            <tr>
              <th>Account</th>
              <th>Side</th>
              <th>Security</th>
              <th>Amount</th>
              <th>Price</th>
              <th class="num">Shares</th>
              <th class="num">Cash effect</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const account = inputs.accounts.find((a) => a.id === r.accountId)!;
              const held = account.positions.find((p) => p.security === r.security);
              const size = tradeSize(r);
              const over = r.side === "sell" && impact.accounts.find((a) => a.accountId === r.accountId)!.oversold.find((o) => o.security === r.security);
              const badAmount = r.amount.trim() !== "" && !parseAmount(r.amount);
              const badPrice = r.price.trim() !== "" && !parseAmount(r.price);
              return (
                <tr key={r.id}>
                  <td>
                    <select aria-label="Account" value={r.accountId} onChange={(e) => retarget(r, { accountId: Number(e.currentTarget.value) })}>
                      {inputs.accounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.displayName}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <select aria-label="Side" value={r.side} onChange={(e) => retarget(r, { side: e.currentTarget.value as Row["side"] })}>
                      <option value="buy">Buy</option>
                      <option value="sell">Sell</option>
                    </select>
                  </td>
                  <td>
                    {r.side === "sell" ? (
                      <select class="security" aria-label="Security" value={r.security} onChange={(e) => pickSecurity(r.id, e.currentTarget.value)}>
                        <option value="">Choose…</option>
                        {account.positions.map((p) => (
                          <option key={p.security} value={p.security}>
                            {p.security}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input class="security" aria-label="Security" list="trade-securities" placeholder="Ticker" value={r.security} onChange={(e) => pickSecurity(r.id, e.currentTarget.value)} />
                    )}
                    <div class={over ? "hint error" : "hint"}>
                      {over ? `Selling ${qty(over.selling)}, only ${qty(over.held)} held` : held ? heldText(r.side, held) : ""}
                    </div>
                  </td>
                  <td>
                    <div class="amount">
                      <input aria-label="Amount" inputMode="decimal" value={r.amount} onInput={(e) => patch(r.id, { amount: e.currentTarget.value })} />
                      <select aria-label="Unit" value={r.unit} onChange={(e) => patch(r.id, { unit: e.currentTarget.value as Row["unit"] })}>
                        <option value="shares">shares</option>
                        <option value="dollars">$</option>
                      </select>
                    </div>
                    <div class="hint error">{badAmount ? "Enter a number above 0" : ""}</div>
                  </td>
                  <td>
                    <input aria-label="Price" inputMode="decimal" value={r.price} onInput={(e) => patch(r.id, { price: e.currentTarget.value, priceNote: "entered by hand" })} />
                    <div class={badPrice ? "hint error" : "hint"}>{badPrice ? "Enter a number above 0" : r.priceNote}</div>
                  </td>
                  <td class="num">{size ? qty(size.shares.toString()) : "—"}</td>
                  <td class="num">{size ? signedMoney((r.side === "buy" ? size.dollars.neg() : size.dollars).toString()) : "—"}</td>
                  <td class="num">
                    <button aria-label="Remove trade" title="Remove trade" disabled={rows.length === 1} onClick={() => setRows((rs) => rs.filter((x) => x.id !== r.id))}>
                      ×
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p class="trade-actions">
          <button onClick={() => setRows((rs) => [...rs, blank(rs.at(-1)!.accountId)])}>Add trade</button>
          <button onClick={downloadTrades} disabled={impact.incomplete === rows.length} title="Plain text list of sells, then buys">
            Download trades
          </button>
        </p>
      </Card>

      <Card title="Cash by account" note="before fees · sells fund buys in the same account only">
        <table class="data">
          <thead>
            <tr>
              <th>Account</th>
              <th class="num">Cash before</th>
              <th class="num">Sells</th>
              <th class="num">Buys</th>
              <th class="num">Cash after</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {impact.accounts.map((a) => (
              <tr key={a.accountId}>
                <td>{inputs.accounts.find((x) => x.id === a.accountId)!.displayName}</td>
                <td class="num">{money(a.before)}</td>
                <td class="num">{a.sells === "0" ? "—" : money(a.sells)}</td>
                <td class="num">{a.buys === "0" ? "—" : money(a.buys)}</td>
                <td class={a.overspend ? "num error" : "num"}>
                  <strong>{money(a.after)}</strong>
                </td>
                <td class="error" role="status">
                  {[a.overspend && `Overspent by ${money(a.overspend)}`, ...a.oversold.map((o) => `Sells more ${o.security} than held`)].filter(Boolean).join(" · ")}
                </td>
              </tr>
            ))}
            {impact.accounts.length > 1 && (
              <tr>
                <td class="muted">Total</td>
                <td class="num">{money(sumDecimals(impact.accounts.map((a) => a.before)))}</td>
                <td class="num">{money(sumDecimals(impact.accounts.map((a) => a.sells)))}</td>
                <td class="num">{money(sumDecimals(impact.accounts.map((a) => a.buys)))}</td>
                <td class="num">{money(sumDecimals(impact.accounts.map((a) => a.after)))}</td>
                <td></td>
              </tr>
            )}
          </tbody>
        </table>
        {impact.incomplete > 0 && rows.some((r) => r.security || r.amount) && (
          <p class="muted">
            {impact.incomplete} unfinished trade{impact.incomplete === 1 ? " isn't" : "s aren't"} counted: each needs a security, an amount and a price.
          </p>
        )}
      </Card>

      <GainCard inputs={inputs} gains={gains} />
    </>
  );
}

/** Sells show what the position is worth at its stored price; buys just the quantity already held. */
function heldText(side: Row["side"], p: TradeInputs["accounts"][number]["positions"][number]) {
  return side === "sell" && p.price ? `${money(new Decimal(p.quantity).times(p.price).toString())} held via ${qty(p.quantity)} ${qty(p.quantity) === "1" ? "share" : "shares"}` : `${qty(p.quantity)} held`;
}

function GainCard({ inputs, gains }: { inputs: TradeInputs; gains: ReturnType<typeof tradeGains> }) {
  const left = gains.rows.filter((r) => r.status !== "ok");
  const note = inputs.lotsAsOf ? `oldest tax lots sold first · lots as of ${date(inputs.lotsAsOf)} · estimate, not a tax figure` : undefined;
  return (
    <Card title="Gain/loss on sells" note={note}>
      {!inputs.lotsAsOf ? (
        <p class="muted">No tax-lot file imported, so there is no cost basis to compare with.</p>
      ) : !gains.rows.length ? (
        <p class="muted">Add a sell to see its gain or loss.</p>
      ) : (
        <table class="data">
          <thead>
            <tr>
              <th>Account</th>
              <th>Security</th>
              <th class="num">Proceeds</th>
              <th class="num">Cost basis</th>
              <th class="num">Long-term</th>
              <th class="num">Short-term</th>
              <th class="num">Gain/loss</th>
            </tr>
          </thead>
          <tbody>
            {gains.rows.map((r) => (
              <tr key={`${r.accountId}|${r.security}`}>
                <td>{inputs.accounts.find((a) => a.id === r.accountId)!.displayName}</td>
                <td>
                  {r.security}
                  {r.status === "ok" && !r.lotsMatch && <div class="hint">lots and statement quantities differ; check the lots are current</div>}
                </td>
                <td class="num">{money(r.proceeds)}</td>
                {r.status === "ok" ? (
                  <>
                    <td class="num">{money(r.cost)}</td>
                    <td class="num">{signedMoney(r.long)}</td>
                    <td class="num">{signedMoney(r.short)}</td>
                    <td class="num">
                      <strong>{signedMoney(r.gain)}</strong>
                    </td>
                  </>
                ) : (
                  <td class="num muted" colSpan={4}>
                    {r.status === "no_lots" ? "no tax lots for this holding" : `tax lots cover only ${qty(r.covered)} of ${qty(r.selling)} shares`}
                  </td>
                )}
              </tr>
            ))}
            {gains.rows.length > 1 && gains.rows.length > left.length && (
              <tr>
                <td class="muted" colSpan={2}>
                  Total{left.length ? `, excluding ${left.map((r) => r.security).join(", ")}` : ""}
                </td>
                <td class="num">{money(gains.total.proceeds)}</td>
                <td class="num">{money(gains.total.cost)}</td>
                <td class="num">{signedMoney(gains.total.long)}</td>
                <td class="num">{signedMoney(gains.total.short)}</td>
                <td class="num">
                  <strong>{signedMoney(gains.total.gain)}</strong>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </Card>
  );
}
