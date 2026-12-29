// Writes the "Reporte de tránsito" document as a PDF, from the same tables as the Word file (reportLayout.ts). jsPDF and
// the font are loaded with the first download (src/components/ReportDocument.tsx imports this file then).
//
// The font is Carlito, free (SIL Open Font License) and with the same measures as Calibri, reduced to the Latin letters.

import { jsPDF } from "jspdf";
import boldFontUrl from "./fonts/Carlito-Bold.ttf?url";
import regularFontUrl from "./fonts/Carlito-Regular.ttf?url";
import type { ReportDocumentContent } from "./reportContent";
import { CELL_COLOR, HEADER_COLOR, PAGE, REPORT_TITLE, reportTables, type ReportCell, type ReportTable } from "./reportLayout";

const FONT_NAME: string = "Carlito";
const FONT_SIZE: number = 11;
const ROW_HEIGHT: number = 5.7;
const LINE_HEIGHT: number = 4.7;
const CELL_PADDING: number = 1.9;
const POINT_MILLIMETERS: number = 25.4 / 72;

async function loadFont(url: string): Promise<string> {
  const response: Response = await fetch(url);
  if (!response.ok) throw new Error(`fuente HTTP ${response.status}`);
  const bytes: Uint8Array = new Uint8Array(await response.arrayBuffer());
  let binary: string = "";
  for (let start: number = 0; start < bytes.length; start += 8192) binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
  return btoa(binary);
}

export async function buildReportPdf(content: ReportDocumentContent): Promise<Blob> {
  const [regularFont, boldFont] = await Promise.all([loadFont(regularFontUrl), loadFont(boldFontUrl)]);
  const page: jsPDF = new jsPDF({ unit: "mm", format: "a4" });
  page.addFileToVFS("Carlito-Regular.ttf", regularFont);
  page.addFont("Carlito-Regular.ttf", FONT_NAME, "normal");
  page.addFileToVFS("Carlito-Bold.ttf", boldFont);
  page.addFont("Carlito-Bold.ttf", FONT_NAME, "bold");
  page.setProperties({ title: `${REPORT_TITLE} ${content.date} ${content.time}` });
  page.setDrawColor("#ffffff");
  page.setLineWidth(0.35);
  page.setTextColor("#000000");

  let top: number = PAGE.top;
  // Moves to a new page when what comes next does not fit in this one.
  const makeRoom = (height: number): boolean => {
    if (top + height <= PAGE.height - PAGE.bottom) return false;
    page.addPage();
    top = PAGE.top;
    return true;
  };

  const linesOf = (item: ReportCell, width: number): string[] => {
    page.setFont(FONT_NAME, item.isBold ? "bold" : "normal");
    page.setFontSize(FONT_SIZE);
    return page.splitTextToSize(item.text, width - CELL_PADDING * 2) as string[];
  };
  const drawCell = (item: ReportCell, left: number, width: number, height: number, color: string): void => {
    page.setFillColor(`#${color}`);
    page.rect(left, top, width, height, "FD");
    const lines: string[] = linesOf(item, width);
    // The baseline of the first line, for a block of lines centred in the cell.
    const firstBaseline: number = top + (height - lines.length * LINE_HEIGHT) / 2 + LINE_HEIGHT / 2 + FONT_SIZE * POINT_MILLIMETERS * 0.32;
    lines.forEach((line: string, index: number) =>
      page.text(line, item.isCentered ? left + width / 2 : left + CELL_PADDING, firstBaseline + index * LINE_HEIGHT, { align: item.isCentered ? "center" : "left" }),
    );
  };
  const heightOf = (row: Array<ReportCell | null>, widths: number[]): number =>
    Math.max(ROW_HEIGHT, ...row.map((item: ReportCell | null, column: number) => (item && !item.rowSpan ? linesOf(item, widths[column]).length * LINE_HEIGHT + 1 : 0)));

  const drawTable = ({ widths, header, rows }: ReportTable): void => {
    const leftOf = (column: number): number => PAGE.left + widths.slice(0, column).reduce((total: number, width: number) => total + width, 0);
    const drawHeader = (): void => {
      header.forEach((text: string, column: number) => drawCell({ text, isBold: true, isCentered: true }, leftOf(column), widths[column], ROW_HEIGHT, HEADER_COLOR));
      top += ROW_HEIGHT;
    };
    drawHeader();
    const heights: number[] = rows.map((row: Array<ReportCell | null>) => heightOf(row, widths));
    rows.forEach((row: Array<ReportCell | null>, rowIndex: number) => {
      if (makeRoom(heights[rowIndex])) drawHeader();
      row.forEach((item: ReportCell | null, column: number) => {
        if (!item) return;
        const height: number = heights.slice(rowIndex, rowIndex + (item.rowSpan ?? 1)).reduce((total: number, value: number) => total + value, 0);
        drawCell(item, leftOf(column), widths[column], height, CELL_COLOR);
      });
      top += heights[rowIndex];
    });
  };

  page.setFont(FONT_NAME, "bold");
  page.setFontSize(20);
  page.text(REPORT_TITLE, PAGE.width / 2, top + 5.5, { align: "center" });
  top += 13;
  reportTables(content).forEach((table: ReportTable) => {
    if (table.title) {
      top += 6;
      // The heading never stays alone at the foot of a page.
      makeRoom(9 + ROW_HEIGHT * 2);
      page.setFont(FONT_NAME, "bold");
      page.setFontSize(FONT_SIZE);
      page.text(table.title, PAGE.left, top + 3);
      top += 8;
    }
    drawTable(table);
  });
  return page.output("blob");
}
