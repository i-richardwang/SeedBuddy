export type CsvValue = string | number | boolean | null;

// Spreadsheet programs need the mark to read the file as UTF-8.
const BYTE_ORDER_MARK = "\uFEFF";

function written(value: CsvValue): string {
  if (value === null) return "";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Writes RFC 4180 records. A missing value is an empty field. */
export function csv(rows: readonly (readonly CsvValue[])[]): string {
  return (
    BYTE_ORDER_MARK +
    rows.map((row) => `${row.map(written).join(",")}\r\n`).join("")
  );
}
