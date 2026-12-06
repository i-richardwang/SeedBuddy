import ExcelJS from "exceljs";

import type {
  Workbook,
  WorkbookCell,
  WorkbookSheet,
} from "../../../lib/spreadsheet/workbook";

const CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const COUNT_FORMAT = "0";
const DATE_FORMAT = "yyyy-mm-dd";
const RATIO_FORMAT = "0.0%";

function decimalFormat(digits: number): string {
  return digits > 0 ? `0.${"0".repeat(digits)}` : "0";
}

function writeCell(cell: WorkbookCell, target: ExcelJS.Cell) {
  if (cell.strong) target.font = { bold: true };
  if (cell.note) target.note = cell.note;
  switch (cell.kind) {
    case "blank":
      return;
    case "text":
      target.value = cell.text;
      return;
    case "date":
      target.value = cell.date;
      target.numFmt = DATE_FORMAT;
      return;
    case "count":
      target.value = cell.count;
      target.numFmt = COUNT_FORMAT;
      return;
    case "decimal":
      target.value = cell.value;
      target.numFmt = decimalFormat(cell.digits);
      return;
    case "ratio":
      target.value = cell.ratio;
      target.numFmt = RATIO_FORMAT;
      return;
  }
}

function writeSheet(file: ExcelJS.Workbook, item: WorkbookSheet) {
  const sheet = file.addWorksheet(item.name);
  sheet.columns = item.columns.map(({ width }) => ({ width }));
  if (item.stickyColumns || item.stickyRows)
    sheet.views = [
      { state: "frozen", xSplit: item.stickyColumns, ySplit: item.stickyRows },
    ];
  for (const [rowIndex, row] of item.rows.entries()) {
    for (const [columnIndex, cell] of row.entries()) {
      if (cell.kind === "blank") continue;
      const target = sheet.getCell(rowIndex + 1, columnIndex + 1);
      writeCell(cell, target);
      if (cell.columns || cell.rows)
        sheet.mergeCells(
          rowIndex + 1,
          columnIndex + 1,
          rowIndex + (cell.rows ?? 1),
          columnIndex + (cell.columns ?? 1),
        );
    }
  }
}

function attachment(filename: string): string {
  const plain = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${plain}"; filename*=UTF-8''${encoded}`;
}

export async function workbookResponse(
  workbook: Workbook,
  filename: string,
): Promise<Response> {
  const document = new ExcelJS.Workbook();
  for (const sheet of workbook.sheets) writeSheet(document, sheet);
  const file = await document.xlsx.writeBuffer();
  const bytes = new Uint8Array(file);
  return new Response(bytes, {
    headers: {
      "Content-Type": CONTENT_TYPE,
      "Content-Disposition": attachment(filename),
      "Cache-Control": "no-store",
    },
  });
}
