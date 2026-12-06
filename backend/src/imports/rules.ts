import { createHash } from "node:crypto";
import type { ActivityRecord } from "./types.js";

/**
 * Transaction cutoff: drop records strictly older than the newest transaction date already stored.
 * The cutoff is global across accounts by design: Stifel is the only source and its exports are
 * consolidated (every account in every file), so a per-account cutoff isn't needed.
 * Records ON the cutoff date are kept (a later export may add same-day activity); duplicates are
 * removed afterwards by dedupe key.
 */
export function applyCutoff<T extends { tradeDate: string }>(
  records: T[],
  cutoff: string | null,
): { kept: T[]; skippedOld: T[] } {
  if (!cutoff) return { kept: records, skippedOld: [] };
  const kept: T[] = [];
  const skippedOld: T[] = [];
  for (const r of records) (r.tradeDate < cutoff ? skippedOld : kept).push(r);
  return { kept, skippedOld };
}

/**
 * Stable identity for a transaction across overlapping exports.
 * - Source Id when present.
 * - Otherwise a hash of the economic fields plus an occurrence counter, so two genuinely identical
 *   rows in one file both import, while the same rows re-exported later dedupe.
 */
export function assignDedupeKeys(records: ActivityRecord[]): Map<ActivityRecord, string> {
  const keys = new Map<ActivityRecord, string>();
  const seen = new Map<string, number>();
  for (const r of records) {
    const acct = `${r.account.institution}:${r.account.externalAccountNumber}`;
    if (r.externalId) {
      keys.set(r, `${acct}:id:${r.externalId}`);
      continue;
    }
    const content = [
      acct,
      r.tradeDate,
      r.sourceType,
      r.instrument?.cusip ?? "",
      r.instrument?.symbol ?? "",
      r.quantity ?? "",
      r.price ?? "",
      r.amount,
      r.description ?? "",
    ].join("|");
    const hash = createHash("sha256").update(content).digest("hex").slice(0, 32);
    const n = (seen.get(hash) ?? 0) + 1;
    seen.set(hash, n);
    keys.set(r, `${acct}:h:${hash}:${n}`);
  }
  return keys;
}
