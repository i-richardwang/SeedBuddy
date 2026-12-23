export interface CalendarDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

type CellValue =
  | { readonly kind: "blank" }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "date"; readonly date: Date }
  | { readonly kind: "count"; readonly count: number }
  | {
      readonly kind: "decimal";
      readonly value: number;
      readonly digits: number;
    }
  | { readonly kind: "ratio"; readonly ratio: number };

export interface CellStyle {
  readonly note?: string;
  readonly strong?: boolean;
  readonly columns?: number;
  readonly rows?: number;
}

export type WorkbookCell = CellValue & CellStyle;

export const blankCell: WorkbookCell = { kind: "blank" };

export function textCell(text: string, style: CellStyle = {}): WorkbookCell {
  return { kind: "text", text, ...style };
}

/** Encodes as midnight UTC so spreadsheet serial dates stay timezone-independent. */
export function dateCell(
  { year, month, day }: CalendarDate,
  style: CellStyle = {},
): WorkbookCell {
  return {
    kind: "date",
    date: new Date(Date.UTC(year, month - 1, day)),
    ...style,
  };
}

export function countCell(count: number, style: CellStyle = {}): WorkbookCell {
  return { kind: "count", count, ...style };
}

export function decimalCell(
  value: number,
  digits: number,
  style: CellStyle = {},
): WorkbookCell {
  return { kind: "decimal", value, digits, ...style };
}

/** Fractional ratio (1 = 100%), formatted as a percentage to one decimal place. */
export function ratioCell(ratio: number, style: CellStyle = {}): WorkbookCell {
  return { kind: "ratio", ratio, ...style };
}

interface WorkbookColumn {
  readonly width: number;
}

export interface WorkbookSheet {
  name: string;
  columns: WorkbookColumn[];
  rows: WorkbookCell[][];
  stickyRows: number;
  stickyColumns: number;
}

export interface Workbook {
  sheets: WorkbookSheet[];
}

function tidy(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

const UNWRITABLE = /[\\/:*?"<>|\p{Cc}]/gu;

export function spreadsheetFilename(
  name: string,
  fallback: string,
  extension: "xlsx" | "csv",
  suffix = "",
): string {
  const written = tidy(name.replace(UNWRITABLE, " "));
  return `${written.length > 0 ? written : fallback}${suffix}.${extension}`;
}
