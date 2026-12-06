import { useEffect, useRef, useState } from "preact/hooks";
import { getJson, type MarketDataStatus } from "../api";
import { Meter } from "./bits";
import { date, dateTime } from "../format";
import { href } from "../router";

/** Poll market-data status: every 3s while a sync runs, every 10s otherwise (catches hourly/import-triggered syncs). */
export function useMarketDataStatus(onSyncFinished?: () => void) {
  const [data, setData] = useState<MarketDataStatus | null>(null);
  const wasRunning = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    getJson<MarketDataStatus>("/api/market-data/status")
      .then((d) => {
        if (cancelled) return;
        if (wasRunning.current && !d.progress.running) onSyncFinished?.();
        wasRunning.current = d.progress.running;
        setData(d);
        setError(null);
      })
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [tick]);

  useEffect(() => {
    const ms = data?.progress.running ? 3_000 : 10_000;
    const t = setTimeout(() => setTick((n) => n + 1), ms);
    return () => clearTimeout(t);
  }, [data, tick]);

  return { data, error, refresh: () => setTick((n) => n + 1) };
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m} min ${seconds % 60}s`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

export async function startSync(mode: "due" | "all" | "rebuild") {
  return getJson<{ added: number }>("/api/market-data/sync", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ mode }),
  });
}

/** Start a sync and describe what happened, for AsyncButton's result line. */
export async function startSyncWithMessage(mode: "due" | "all" | "rebuild", after?: () => void): Promise<string> {
  const { added } = await startSync(mode);
  after?.();
  if (added === 0) return mode === "due" ? "Already up to date (nothing older than 6 h)" : "Nothing to sync";
  return `Queued ${added} ${added === 1 ? "security" : "securities"}`;
}

/** Compact status for the homepage: progress while syncing, freshness when idle. */
type StatusState = ReturnType<typeof useMarketDataStatus>;

/** Pass `state` to share one status poll with other components on the page. */
export function MarketDataPanel({ onSyncFinished, state }: { onSyncFinished?: () => void; state?: StatusState }) {
  return state ? <PanelBody {...state} /> : <OwnPanel onSyncFinished={onSyncFinished} />;
}

function OwnPanel({ onSyncFinished }: { onSyncFinished?: () => void }) {
  return <PanelBody {...useMarketDataStatus(onSyncFinished)} />;
}

function PanelBody({ data, error }: StatusState) {
  if (error) return <p class="error">Market data status unavailable: {error}</p>;
  if (!data) return null;

  if (!data.configured) {
    return (
      <section class="card status-panel">
        <strong>Market data not connected.</strong> <span class="muted">Calculated values need Alpaca credentials.</span>{" "}
        <a href={href("research")}>Set up →</a>
      </section>
    );
  }

  const p = data.progress;
  const s = data.summary;
  const problems = data.instruments.filter((i) => i.state === "error" || i.state === "no_data" || i.state === "warning");

  if (p.running) {
    const done = p.completed + p.failed;
    const fraction = p.total ? String(done / p.total) : "0";
    return (
      <section class="card status-panel" aria-live="polite">
        <div class="status-row">
          <strong>Loading market data</strong>
          <span class="muted">
            {done} of {p.total} securities
            {p.current && (
              <>
                {" "}
                · now <strong class="ink">{p.current.symbol}</strong>
              </>
            )}
            {p.queued > 0 && ` · ${p.queued} queued`}
            {p.etaSeconds != null && (p.etaSeconds < 1 ? " · finishing…" : ` · about ${formatDuration(p.etaSeconds)} left`)}
          </span>
        </div>
        <Meter fraction={fraction} />
        <div class="muted small">
          Throttled to {data.requestsPerMinute} requests/min
          {data.rateLimit.remaining != null && ` · Alpaca quota left this minute: ${data.rateLimit.remaining}/${data.rateLimit.limit}`}
          {data.rateLimit.throttled429 > 0 && ` · rate-limited ${data.rateLimit.throttled429}× (waited and retried)`}
          {p.failed > 0 && <span class="error"> · ✕ {p.failed} failed</span>}
          {" · "}
          <a href={href("imports")}>Details</a>
        </div>
      </section>
    );
  }

  return (
    <section class="card status-panel">
      <div class="status-row">
        <span>
          {s.waiting === 0 && problems.length === 0 ? "✓ " : ""}
          <strong>Market data</strong>{" "}
          <span class="muted">
            {s.synced} of {s.eligible - s.noSource} securities loaded
            {s.noSource > 0 && ` · ${s.noSource} not on Alpaca (statement price)`}
            {s.latestBarDate && ` · closes through ${date(s.latestBarDate)}`}
            {p.finishedAt && ` · last sync ${dateTime(p.finishedAt)}`}
          </span>
        </span>
      </div>
      {p.stoppedReason && <div class="error small">Sync stopped: {p.stoppedReason}</div>}
      {problems.length > 0 && (
        <div class="small">
          <span class="error">⚠ {problems.length} need attention:</span>{" "}
          <span class="muted">{problems.map((i) => i.symbol).join(", ")}</span> · <a href={href("imports")}>Details</a>
        </div>
      )}
    </section>
  );
}

/**
 * Compact indicator: a "↻ syncing" badge while a market-data sync runs, nothing otherwise.
 * Keeps polling so the page can refresh when the sync finishes.
 */
export function SyncBadge({ onSyncFinished }: { onSyncFinished?: () => void }) {
  const { data } = useMarketDataStatus(onSyncFinished);
  const p = data?.progress;
  if (!p?.running) return null;
  const tip = `Loading market data: ${p.completed + p.failed} of ${p.total}${p.current ? ` · now ${p.current.symbol}` : ""}${p.queued ? ` · ${p.queued} queued` : ""}`;
  return (
    <a href={href("imports")} class="badge" title={tip} aria-live="polite">
      ↻ syncing
    </a>
  );
}
