import { parseCsv, opt, decimalOrNull, dateFromFileName, parseUsDate } from "../csv.js";
import type { TaxLotAdapter, TaxLotRecord } from "../types.js";

// Stifel "Unrealized Gain/Loss" export, one row per open tax lot. It names no institution and carries
// no product type: the account is matched as a Stifel account by number, the security by CUSIP/Symbol.
const REQUIRED = ["Symbol", "CUSIP", "Account Number", "Quantity", "Cost Basis", "Open Date"];
const INSTITUTION = "Stifel";

/** Open dates arrive as YYYY-MM-DD; accept MM/DD/YYYY too. */
function lotDate(value: string | undefined): string | null {
  const v = opt(value);
  if (!v) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return parseUsDate(`${v.slice(5, 7)}/${v.slice(8, 10)}/${v.slice(0, 4)}`);
  return parseUsDate(v);
}

export const stifelTaxLots: TaxLotAdapter = {
  kind: "taxlots",
  name: "stifel-taxlots-v1",

  matches(fileName, header) {
    return /^MyUnrealizedTaxLots-/i.test(fileName) && REQUIRED.every((c) => header.includes(c));
  },

  asOfDate(fileName) {
    return dateFromFileName(fileName);
  },

  parse(text) {
    const { rows } = parseCsv(text);
    const records: TaxLotRecord[] = [];
    const errors: string[] = [];
    const skipped: { sourceRow: number; reason: string }[] = [];

    rows.forEach((row, i) => {
      const sourceRow = i + 2;
      try {
        const accountNumber = opt(row["Account Number"])?.replace(/\D/g, "") || null;
        if (!accountNumber) throw new Error("missing Account Number");
        const cusip = opt(row["CUSIP"]);
        const symbol = opt(row["Symbol"]);
        if (!cusip && !symbol) throw new Error("missing both CUSIP and Symbol");
        const quantity = decimalOrNull(row["Quantity"]);
        if (quantity === null) throw new Error("missing Quantity");
        const costBasis = decimalOrNull(row["Cost Basis"]);
        if (costBasis === null) {
          skipped.push({ sourceRow, reason: "no Cost Basis" });
          return;
        }
        const term = opt(row["Holding Term"])?.toLowerCase() ?? null;
        records.push({
          sourceRow,
          account: { institution: INSTITUTION, externalAccountNumber: accountNumber, nickname: null },
          instrument: { cusip, symbol, name: opt(row["Security Description"]), instrumentType: null, assetClassification: null },
          quantity,
          costBasis,
          originalInvestment: decimalOrNull(row["Original Investment"]),
          price: decimalOrNull(row["Price"]),
          marketValue: decimalOrNull(row["Market Value"]),
          openDate: lotDate(row["Open Date"]),
          holdingTerm: term === "long" || term === "short" ? term : null,
          raw: row,
        });
      } catch (e) {
        errors.push(`row ${sourceRow}: ${(e as Error).message}`);
      }
    });

    return { records, errors, skipped };
  },
};
