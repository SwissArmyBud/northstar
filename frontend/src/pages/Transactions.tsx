import { useState } from "preact/hooks";
import { useApi, type Txn, type AccountListItem } from "../api";
import { Card, Status, TxnTable } from "../components/bits";
import { TYPE_LABELS, money, sumDecimals } from "../format";

export function Transactions() {
  const [accountId, setAccountId] = useState("");
  const [type, setType] = useState("");
  const params = new URLSearchParams();
  if (accountId) params.set("accountId", accountId);
  if (type) params.set("type", type);

  const accounts = useApi<AccountListItem[]>("/api/accounts");
  const { data, error, loading } = useApi<Txn[]>(`/api/transactions?${params}`);

  return (
    <div>
      <h1 class="page-title">Transactions</h1>
      <p class="subtitle">Imported Stifel activity, newest first.</p>

      <div class="filters">
        <label>
          Account{" "}
          <select value={accountId} onChange={(e) => setAccountId((e.target as HTMLSelectElement).value)}>
            <option value="">All accounts</option>
            {accounts.data?.map((a) => (
              <option key={a.id} value={a.id}>
                {a.displayName}
              </option>
            ))}
          </select>
        </label>
        <label>
          Type{" "}
          <select value={type} onChange={(e) => setType((e.target as HTMLSelectElement).value)}>
            <option value="">All types</option>
            {Object.entries(TYPE_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
      </div>

      <Status loading={loading} error={error}>
        {data && (
          <Card title={`${data.length} transaction(s)`} note={`net amount ${money(sumDecimals(data.map((t) => t.amount)))}`}>
            <TxnTable txns={data} />
          </Card>
        )}
      </Status>
    </div>
  );
}
