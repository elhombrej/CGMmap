// The two copy buttons of the plan check drawer (src/components/PlanCheckDrawer.tsx): the column pasted into the
// operators' Excel sheet and the table of exceptions pasted into an Outlook message.

import { copyRichText, copyTableForExcel, escapeHtml, type ExcelCell } from "../travelTimes/excelClipboard";
import type { PlanShift } from "./expectedPlans";
import type { PlanCheckRow } from "./planCheck";

// The sheet's own colours for a right and a wrong plan.
const MATCH_COLOR: string = "#00b050";
const MISMATCH_COLOR: string = "#ff0000";

// Copies the sheet's column: 1 (green) or 0 (red) per corner in row order, then the operator's name in the
// "Operador" row. A corner that could not be checked is left empty, to be filled by hand.
export function copyPlanColumn(rows: PlanCheckRow[], operatorName: string): Promise<boolean> {
  const valueCells: ExcelCell[][] = rows.map((row: PlanCheckRow): ExcelCell[] => {
    if (row.outcome === "error") return [{ text: "", alignment: "center" }];
    const isMatch: boolean = row.outcome === "match";
    return [{ text: isMatch ? "1" : "0", alignment: "center", backgroundColor: isMatch ? MATCH_COLOR : MISMATCH_COLOR }];
  });
  return copyTableForExcel([...valueCells, [{ text: operatorName, isText: true, alignment: "center" }]]);
}

// Copies the exceptions as a bordered table. Styles are written on every cell because Outlook ignores style sheets.
export function copyExceptionsTable(exceptions: PlanCheckRow[], shift: PlanShift): Promise<boolean> {
  const header: string[] = ["SPOT", "Cruce", "Plan ejecutado", "Plan esperado"];
  const lines: string[][] = exceptions.map((row: PlanCheckRow) => [String(row.corner.spot), row.corner.corner, row.executedPlan, row.corner.plans[shift].label]);
  const cellStyle: string = "border:1px solid #808080;padding:4px 10px;font-family:Calibri,Arial,sans-serif;font-size:11pt;text-align:center";
  const headerStyle: string = `${cellStyle};background-color:#4472c4;color:#ffffff;font-weight:bold`;
  const renderLine = (cells: string[], tag: "th" | "td", style: string): string =>
    `<tr>${cells.map((cell: string) => `<${tag} style="${style}">${escapeHtml(cell)}</${tag}>`).join("")}</tr>`;
  const html: string =
    `<table style="border-collapse:collapse">` + renderLine(header, "th", headerStyle) + lines.map((line: string[]) => renderLine(line, "td", cellStyle)).join("") + "</table>";
  const plainText: string = [header, ...lines].map((line: string[]) => line.join("\t")).join("\n");
  return copyRichText(html, plainText);
}
