import { readFile } from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";

// DATA_DIR/config.json holds operator settings (Alpaca credentials, group mappings).
// Read on each call so edits take effect without a restart.

export function configPath(): string {
  return path.join(path.resolve(config.DATA_DIR), "config.json");
}

export type ConfigFileResult = { ok: true; json: Record<string, unknown> } | { ok: false; missing: boolean; reason: string };

export async function readConfigFile(): Promise<ConfigFileResult> {
  let raw: string;
  try {
    raw = await readFile(configPath(), "utf8");
  } catch {
    return { ok: false, missing: true, reason: `${configPath()} not found.` };
  }
  try {
    const json = JSON.parse(raw);
    if (json == null || typeof json !== "object" || Array.isArray(json)) return { ok: false, missing: false, reason: `${configPath()} must be a JSON object.` };
    return { ok: true, json };
  } catch {
    return { ok: false, missing: false, reason: `${configPath()} is not valid JSON.` };
  }
}
