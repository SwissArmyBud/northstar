import { z } from "zod";
import { configPath, readConfigFile } from "../configFile.js";

// Alpaca credentials come from DATA_DIR/config.json ("alpaca" section) or, if set, the
// ALPACA_KEY_ID / ALPACA_SECRET_KEY environment variables. Read on each call so a config file
// dropped into the data folder takes effect without a restart.

const AlpacaConfig = z.object({
  keyId: z.string().min(1),
  secretKey: z.string().min(1),
  baseUrl: z.url().default("https://data.alpaca.markets"),
  // Asset master (CUSIP -> Alpaca symbol). Tried in order; paper keys work on paper-api only.
  tradingBaseUrls: z.array(z.url()).default(["https://paper-api.alpaca.markets", "https://api.alpaca.markets"]),
  // Stored daily history depth: rolling N years back, unless historyStart (YYYY-MM-DD) is given.
  // Moving it earlier later triggers a backfill on the next sync. Basic plan provides ~9 years.
  historyYears: z.number().int().min(1).max(30).default(5),
  historyStart: z.iso.date().optional(),
  // Basic plan allows 200 historical calls/min; stay under it and leave room for the Research tab.
  requestsPerMinute: z.number().int().min(1).max(10_000).default(150),
});

export type AlpacaCredentials = z.infer<typeof AlpacaConfig>;

export type CredentialResult =
  | { ok: true; source: "env" | "config.json"; creds: AlpacaCredentials }
  | { ok: false; reason: string };

export { configPath };

export async function loadAlpacaCredentials(): Promise<CredentialResult> {
  const keyId = process.env.ALPACA_KEY_ID?.trim();
  const secretKey = process.env.ALPACA_SECRET_KEY?.trim();
  if (keyId && secretKey) {
    return { ok: true, source: "env", creds: AlpacaConfig.parse({ keyId, secretKey }) };
  }

  const file = await readConfigFile();
  if (!file.ok) {
    return {
      ok: false,
      reason: file.missing ? `No Alpaca credentials: ${configPath()} not found and ALPACA_KEY_ID/ALPACA_SECRET_KEY not set.` : file.reason,
    };
  }
  const json = file.json;
  const parsed = AlpacaConfig.safeParse((json as { alpaca?: unknown })?.alpaca);
  if (!parsed.success) {
    return { ok: false, reason: `${configPath()} needs an "alpaca" object with "keyId" and "secretKey".` };
  }
  return { ok: true, source: "config.json", creds: parsed.data };
}
