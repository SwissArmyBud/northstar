import { parse } from "csv-parse/sync";

/**
 * Parse CSV text into header-keyed rows. Cells are cleaned (see cleanCell).
 * Line endings are normalized first: csv-parse locks onto the first line's terminator, so a
 * CRLF header followed by LF rows would otherwise be read as one merged record.
 * Column counts are enforced so a malformed row fails the file instead of shifting fields.
 */
export function parseCsv(text: string): { header: string[]; rows: Record<string, string>[] } {
  const normalized = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const matrix: string[][] = parse(normalized, {
    relax_quotes: true, // allow Excel-style ="0123" cells
    skip_empty_lines: true,
  });
  if (matrix.length === 0) return { header: [], rows: [] };
  const header = matrix[0].map((h) => h.trim());
  const rows = matrix.slice(1).map((cells) => {
    const row: Record<string, string> = {};
    header.forEach((h, i) => (row[h] = cleanCell(cells[i] ?? "")));
    return row;
  });
  return { header, rows };
}

export function readHeader(text: string): string[] {
  const firstLine = text.replace(/^﻿/, "").split(/\r?\n/, 1)[0] ?? "";
  return parseCsv(firstLine + "\n").header;
}

/**
 * Excel-protected values arrive as ="0123" (after CSV unquoting). Strip that wrapper and trim.
 */
export function cleanCell(value: string): string {
  const v = value.trim();
  const m = /^="(.*)"$/.exec(v);
  return m ? m[1] : v;
}

/** Empty string -> null, otherwise trimmed value. */
export function opt(value: string | undefined): string | null {
  const v = (value ?? "").trim();
  return v === "" ? null : v;
}

const DECIMAL_RE = /^-?\d+(\.\d+)?$/;

/** Validate a decimal string without converting through floating point. Commas are removed. */
export function decimalOrNull(value: string | undefined): string | null {
  const v = opt(value)?.replace(/,/g, "") ?? null;
  if (v === null) return null;
  if (!DECIMAL_RE.test(v)) throw new Error(`invalid decimal "${value}"`);
  return v;
}

/** Parse MM-DD-YY or MM/DD/YY(YY) into YYYY-MM-DD. Two-digit years are 20YY. */
export function parseUsDate(value: string): string {
  const m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{2}|\d{4})$/.exec(value.trim());
  if (!m) throw new Error(`invalid date "${value}"`);
  const [, mm, dd, yy] = m;
  const year = yy.length === 2 ? 2000 + Number(yy) : Number(yy);
  const month = Number(mm);
  const day = Number(dd);
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
    throw new Error(`invalid date "${value}"`);
  }
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Extract an MM-DD-YY date embedded in a file name, e.g. MyHoldings-12-09-26.csv. */
export function dateFromFileName(fileName: string): string | null {
  const m = /(\d{2}-\d{2}-\d{2})(?:\.\w+)?$/.exec(fileName);
  if (!m) return null;
  try {
    return parseUsDate(m[1]);
  } catch {
    return null;
  }
}
