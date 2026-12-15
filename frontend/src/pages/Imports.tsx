import { useApi, getJson, type ImportFile } from "../api";
import { Card, Status } from "../components/bits";
import { MarketDataPanel, useMarketDataStatus, startSyncWithMessage } from "../components/MarketDataPanel";
import { AsyncButton, ActionResult, type Result } from "../components/AsyncButton";
import { useState } from "preact/hooks";
import { date, dateTime } from "../format";
import { href } from "../router";

const STATUS_LABEL: Record<string, string> = { committed: "✓ committed", failed: "✕ failed", removed: "⊘ removed" };

export function Imports() {
  const files = useApi<ImportFile[]>("/api/imports");
  const summary = useApi<Record<string, number>>("/api/imports/summary");
  // Errors surface through AsyncButton's result line.
  const rescan = async () => {
    const results = await getJson<{ outcome: string }[]>("/api/imports/scan", { method: "POST" });
    files.reload();
    summary.reload();
    const imported = results.filter((r) => r.outcome === "imported").length;
    const failed = results.filter((r) => r.outcome === "failed" || r.outcome === "no-adapter").length;
    if (failed) throw new Error(`${imported} imported, ${failed} failed (see history below)`);
    return imported ? `${imported} file${imported === 1 ? "" : "s"} imported` : "No new files";
  };

  const [historyResult, setHistoryResult] = useState<Result>(null);
  const removeImport = async (f: ImportFile) => {
    const r = await getJson<{ fileName: string; removed: string }>(`/api/imports/${f.id}`, { method: "DELETE" });
    files.reload();
    summary.reload();
    return `Removed ${r.fileName}: ${r.removed}. Rescan to import the file again.`;
  };

  return (
    <div>
      <h1 class="page-title">Imports</h1>
      <p class="subtitle">
        Files from the data folder are imported on startup. Activity rows older than the newest stored transaction are skipped.
      </p>
      <div class="filters">
        <AsyncButton action={rescan} pendingLabel="Scanning…" primary title="Import any new files in the data folder">
          Rescan data folder
        </AsyncButton>
        {summary.data && (
          <span class="muted">
            {Object.entries(summary.data)
              .map(([k, v]) => `${v} ${k.replace(/([A-Z])/g, " $1").toLowerCase()}`)
              .join(" · ")}
          </span>
        )}
      </div>

      <Status loading={files.loading} error={files.error}>
        <Card title="Import history">
          <ActionResult result={historyResult} />
          <table class="data">
            <thead>
              <tr>
                <th>File</th>
                <th>Kind</th>
                <th>Status</th>
                <th class="num">Rows</th>
                <th class="num">Imported</th>
                <th class="num">Older than cutoff</th>
                <th class="num">Duplicate</th>
                <th class="num" title="Rows with a blank amount, left out by design">No amount</th>
                <th>Cutoff</th>
                <th>Imported at</th>
                <th>Messages</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {files.data?.map((f) => (
                <tr key={f.id}>
                  <td>{f.fileName}</td>
                  <td>{f.kind}</td>
                  <td>
                    <span class={f.status === "failed" ? "badge error" : "badge"}>{STATUS_LABEL[f.status] ?? f.status}</span>
                  </td>
                  <td class="num">{f.rowsTotal}</td>
                  <td class="num">{f.rowsImported}</td>
                  <td class="num">{f.rowsSkippedOld}</td>
                  <td class="num">{f.rowsDuplicate}</td>
                  <td class="num">{f.rowsSkippedNoAmount}</td>
                  <td>{f.cutoffDate ?? "—"}</td>
                  <td>{new Date(f.importedAt).toLocaleString()}</td>
                  <td class="muted">{f.messages.join("; ")}</td>
                  <td>
                    {f.status === "committed" && (
                      <AsyncButton
                        action={() => removeImport(f)}
                        pendingLabel="Removing…"
                        report={setHistoryResult}
                        confirm={`Remove ${f.fileName}? This deletes the ${f.kind === "statement" ? "statements and positions" : f.kind === "taxlots" ? "tax lots" : "transactions"} it imported. The file stays in the data folder; rescan to import it (or a corrected version) again.`}
                        title={`Delete what this import created, so the file (or a corrected re-export) can be imported again`}
                      >
                        Remove
                      </AsyncButton>
                    )}
                  </td>
                </tr>
              ))}
              {files.data?.length === 0 && (
                <tr>
                  <td colSpan={12} class="muted">
                    No imports yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </Card>
      </Status>

      <MarketDataSection />
    </div>
  );
}

const SOURCE_LABEL: Record<string, string> = { alpaca: "Alpaca", tiingo: "Tiingo", firsttrust: "First Trust" };

const STATE_LABEL: Record<string, string> = {
  no_source: "— not on Alpaca",
  ok: "✓ loaded",
  warning: "⚠ warning",
  error: "✕ error",
  no_data: "✕ no data",
  pending: "… pending",
  queued: "… queued",
  syncing: "↻ syncing",
};

function MarketDataSection() {
  const state = useMarketDataStatus();
  const { data, refresh } = state;
  const [result, setResult] = useState<Result>(null);
  return (
    <>
      <MarketDataPanel state={state} />
      {data?.configured && (
        <Card title="Market data by security" note="daily closes from Alpaca, Tiingo or First Trust, stored locally">
          <div class="filters">
            <AsyncButton
              action={() => startSyncWithMessage("due", refresh)}
              pendingLabel="Queuing…"
              report={setResult}
              disabled={data.progress.running}
              title={data.progress.running ? "A sync is already running" : "Fetch new closes for securities last synced over 6 hours ago"}
            >
              Sync now
            </AsyncButton>
            <AsyncButton
              action={() => startSyncWithMessage("rebuild", refresh)}
              pendingLabel="Queuing…"
              report={setResult}
              disabled={data.progress.running}
              confirm="Refresh the full price history for every security? This re-downloads all stored bars."
              title={data.progress.running ? "A sync is already running" : "Refetch the full history window and overwrite stored bars"}
            >
              Refresh history
            </AsyncButton>
            <span class="muted small">Securities are re-checked hourly once their data is over 6 hours old.</span>
          </div>
          <ActionResult result={result} />
          <table class="data">
            <thead>
              <tr>
                <th>Security</th>
                <th>State</th>
                <th class="num">Daily bars</th>
                <th>History</th>
                <th>Feed</th>
                <th>Last success</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {data.instruments.map((i) => (
                <tr key={i.instrumentId}>
                  <td>
                    <a href={href("holdings", i.instrumentId)}>{i.symbol}</a>
                    {i.marketSymbol && i.marketSymbol !== i.symbol && (
                      <div class="muted small">
                        {SOURCE_LABEL[i.marketSource ?? "alpaca"] ?? i.marketSource}: {i.marketSymbol}
                      </div>
                    )}
                  </td>
                  <td>
                    <span class={i.state === "error" || i.state === "no_data" ? "badge error" : "badge"}>{STATE_LABEL[i.state] ?? i.state}</span>
                  </td>
                  <td class="num">{i.barCount.toLocaleString()}</td>
                  <td>{i.firstBarDate ? `${date(i.firstBarDate)} – ${date(i.lastBarDate)}` : "—"}</td>
                  <td class="muted">{i.feed ?? "—"}</td>
                  <td>{i.lastSuccessAt ? dateTime(i.lastSuccessAt) : "—"}</td>
                  <td class="muted small">{i.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </>
  );
}
