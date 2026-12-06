import { parseCsv, opt, decimalOrNull, dateFromFileName } from "../csv.js";
import type { StatementAdapter, PositionRecord } from "../types.js";

const REQUIRED = ["Symbol", "CUSIP", "Institution Name", "Account Number", "Quantity", "Price", "Market Value"];

const PRODUCT_TYPES: Record<string, string> = {
  "common stock": "common_stock",
  etf: "etf",
  "exchange traded fund": "etf",
  "exchange traded funds": "etf",
  "mutual fund": "fund",
  uit: "uit",
  "unit investment trust": "uit",
  "preferred stock": "preferred",
  preferred: "preferred",
  bond: "bond",
  "fixed income": "bond",
  "money market": "money_market",
  cash: "cash",
  "cash product": "cash",
};

export function mapProductType(productType: string | null): string | null {
  if (!productType) return null;
  const key = productType.trim().toLowerCase();
  // Stifel mixes singular and plural ("Exchange Traded Funds", "Mutual Funds").
  return PRODUCT_TYPES[key] ?? PRODUCT_TYPES[key.replace(/s$/, "")] ?? "other";
}

/**
 * Cash sweep rows (e.g. "STIFEL FDIC INSURED BANK DEPOSIT PROGRAM") have no Symbol, CUSIP, Quantity
 * or Price — only a description and a market value. They are recognised by classification/product
 * type and identified by their description.
 */
export function isCashRow(row: Record<string, string>): boolean {
  return (
    opt(row["Asset Classification"])?.toLowerCase() === "cash and equivalents" || opt(row["Product Type"])?.toLowerCase() === "cash product"
  );
}

export const stifelHoldings: StatementAdapter = {
  kind: "statement",
  name: "stifel-holdings-v1",

  matches(fileName, header) {
    return /^MyHoldings-/i.test(fileName) && REQUIRED.every((c) => header.includes(c));
  },

  asOfDate(fileName) {
    return dateFromFileName(fileName);
  },

  parse(text) {
    const { rows } = parseCsv(text);
    const records: PositionRecord[] = [];
    const errors: string[] = [];
    const skipped: { sourceRow: number; reason: string }[] = [];

    rows.forEach((row, i) => {
      const sourceRow = i + 2; // 1-based, after header
      try {
        const institution = opt(row["Institution Name"]);
        const accountNumber = opt(row["Account Number"])?.replace(/\D/g, "") || null;
        if (!institution) throw new Error("missing Institution Name");
        if (!accountNumber) throw new Error("missing Account Number");
        const cusip = opt(row["CUSIP"]);
        const symbol = opt(row["Symbol"]);
        const cash = !cusip && !symbol && isCashRow(row);
        const quantity = decimalOrNull(row["Quantity"]);
        const marketValue = decimalOrNull(row["Market Value"]);
        if (cash) {
          // Kept as reported: no quantity or price is invented for a cash balance.
          if (!opt(row["Security Description"])) throw new Error("cash row without a Security Description");
          if (marketValue === null) {
            skipped.push({ sourceRow, reason: "cash row with no Market Value" });
            return;
          }
        } else {
          if (!cusip && !symbol) throw new Error("missing both CUSIP and Symbol (and not a cash row)");
          if (quantity === null) throw new Error("missing Quantity");
        }

        records.push({
          sourceRow,
          account: { institution, externalAccountNumber: accountNumber, nickname: opt(row["Account Nickname"]) },
          instrument: {
            cusip,
            symbol,
            name: opt(row["Security Description"]),
            instrumentType: cash ? "cash" : mapProductType(opt(row["Product Type"])),
            assetClassification: opt(row["Asset Classification"]),
          },
          quantity,
          price: decimalOrNull(row["Price"]),
          marketValue,
          estimatedYield: decimalOrNull(row["Estimated Yield"]),
          estimatedAnnualIncome: decimalOrNull(row["Estimated Annual Income"]),
          raw: row,
        });
      } catch (e) {
        errors.push(`row ${sourceRow}: ${(e as Error).message}`);
      }
    });

    return { records, errors, skipped };
  },
};
