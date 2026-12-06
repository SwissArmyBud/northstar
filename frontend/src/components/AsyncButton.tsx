import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";

export type Result = { ok: boolean; text: string } | null;

interface Props {
  /** Runs on click. Return a short message to show briefly afterwards (e.g. "Queued 2"). */
  action: () => Promise<string | void>;
  children: ComponentChildren;
  /** Label while the action runs, e.g. "Queuing…". */
  pendingLabel?: string;
  disabled?: boolean;
  /** Shown as the tooltip, and as the reason when disabled. */
  title?: string;
  primary?: boolean;
  /** Optional confirmation prompt before running. */
  confirm?: string;
  /** Send the result to a shared line (see ActionResult) instead of showing it under this button. */
  report?: (r: Result | ((prev: Result) => Result)) => void;
}

/**
 * Button with visible feedback: spinner + pending label while working, then a short result
 * ("✓ Queued 2", "✕ <error>") for a few seconds. Prevents double clicks.
 */
export function AsyncButton({ action, children, pendingLabel, disabled, title, primary, confirm: confirmText, report }: Props) {
  const [busy, setBusy] = useState(false);
  const [ownResult, setOwnResult] = useState<Result>(null);
  const setResult = report ?? setOwnResult;
  const result = report ? null : ownResult;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  const run = async () => {
    if (busy) return;
    if (confirmText && !window.confirm(confirmText)) return;
    clearTimeout(timer.current);
    setResult(null);
    setBusy(true);
    let r: Result;
    try {
      const msg = await action();
      r = { ok: true, text: msg || "Done" };
    } catch (e) {
      r = { ok: false, text: (e as Error).message };
    }
    setBusy(false);
    setResult(r);
    // Clear after a few seconds — but on a shared line only if it still shows our result.
    timer.current = setTimeout(() => (report ? report((prev) => (prev === r ? null : prev)) : setOwnResult(null)), 5000);
  };

  return (
    <span class="btn-group">
      <button class={primary ? "primary" : undefined} onClick={run} disabled={disabled || busy} aria-busy={busy} title={title}>
        {busy && <span class="spinner" aria-hidden="true" />}
        {busy ? (pendingLabel ?? children) : children}
      </button>
      {result && (
        <span class={`btn-result ${result.ok ? "ok" : "err"}`} role="status">
          {result.ok ? "✓" : "✕"} {result.text}
        </span>
      )}
    </span>
  );
}

/** Shared result line for a group of AsyncButtons (in normal flow, fixed height: no layout shift). */
export function ActionResult({ result }: { result: Result }) {
  return (
    <div class="action-result" role="status">
      {result && <span class={result.ok ? "btn-result-inline ok" : "btn-result-inline err"}>{result.ok ? "✓" : "✕"} {result.text}</span>}
    </div>
  );
}
