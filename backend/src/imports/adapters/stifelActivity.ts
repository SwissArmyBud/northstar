import { parseCsv, opt, decimalOrNull, parseUsDate } from "../csv.js";
import type { ActivityAdapter, ActivityRecord } from "../types.js";

const REQUIRED = ["Symbol", "Amount", "Date", "Account Details", "Transaction Type", "CUSIP", "Id"];

// Source "Transaction Type" -> canonical type. Unknown types import as "other" with the source type preserved.
const TYPE_MAP: Record<string, string> = {
  "ASSET BOUGHT": "buy",
  "ASSET SOLD": "sell",
  DIVIDEND: "dividend",
  "QUALIFIED DIVIDEND": "dividend",
  INTEREST: "interest",
  REINVESTMENT: "reinvestment",
  "DIVIDEND REINVESTMENT": "reinvestment",
  FEE: "fee",
  DEPOSIT: "deposit",
  WITHDRAWAL: "withdrawal",
  TRANSFER: "transfer",
};

export function mapTransactionType(sourceType: string): string {
  return TYPE_MAP[sourceType.trim().toUpperCase()] ?? "other";
}

/** "Stifel - 2955-7949 - Shared" -> { institution: "Stifel", number: "29557949" } */
export function parseAccountDetails(details: string): { institution: string; number: string } {
  const parts = details.split(" - ").map((p) => p.trim());
  const institution = parts[0];
  const number = (parts[1] ?? "").replace(/\D/g, "");
  if (!institution || !number) throw new Error(`unrecognized Account Details "${details}"`);
  return { institution, number };
}

export const stifelActivity: ActivityAdapter = {
  kind: "activity",
  name: "stifel-activity-v1",

  matches(fileName, header) {
    return /^MyActivity-/i.test(fileName) && REQUIRED.every((c) => header.includes(c));
  },

  parse(text) {
    const { rows } = parseCsv(text);
    const records: ActivityRecord[] = [];
    const errors: string[] = [];
    const skipped: { sourceRow: number; reason: string }[] = [];

    rows.forEach((row, i) => {
      const sourceRow = i + 2;
      try {
        const { institution, number } = parseAccountDetails(row["Account Details"] ?? "");
        const sourceType = opt(row["Transaction Type"]);
        if (!sourceType) throw new Error("missing Transaction Type");
        const amount = decimalOrNull(row["Amount"]);
        if (amount === null) {
          // A blank amount carries nothing to record; skip it (a malformed amount still fails the file).
          skipped.push({ sourceRow, reason: "no Amount" });
          return;
        }
        const dateStr = opt(row["Date"]);
        if (!dateStr) throw new Error("missing Date");

        const cusip = opt(row["CUSIP"]);
        const symbol = opt(row["Symbol"]);

        records.push({
          sourceRow,
          account: { institution, externalAccountNumber: number, nickname: opt(row["Account Name"]) },
          instrument:
            cusip || symbol
              ? { cusip, symbol, name: opt(row["Merchant Name"]), instrumentType: null, assetClassification: null }
              : null,
          type: mapTransactionType(sourceType),
          sourceType,
          externalId: opt(row["Id"]),
          tradeDate: parseUsDate(dateStr),
          quantity: decimalOrNull(row["Quantity"]),
          price: decimalOrNull(row["Price"]),
          amount,
          description: opt(row["Description"]),
          raw: row,
        });
      } catch (e) {
        errors.push(`row ${sourceRow}: ${(e as Error).message}`);
      }
    });

    return { records, errors, skipped };
  },
};
