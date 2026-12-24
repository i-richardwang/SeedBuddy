export type CsvValue = string | number | boolean | null;

// Spreadsheet programs need the mark to read the file as UTF-8.
const BYTE_ORDER_MARK = "\uFEFF";

const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

// Spreadsheet programs run text that looks like a formula. An apostrophe in front keeps it text.
function asText(text: string): string {
  return FORMULA_START.test(text) && !PLAIN_NUMBER.test(text)
    ? `'${text}`
    : text;
}

function written(value: CsvValue): string {
  if (value === null) return "";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  const text = typeof value === "string" ? asText(value) : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Writes RFC 4180 records. A missing value is an empty field, and no text is taken for a formula. */
export function csv(rows: readonly (readonly CsvValue[])[]): string {
  return (
    BYTE_ORDER_MARK +
    rows.map((row) => `${row.map(written).join(",")}\r\n`).join("")
  );
}
