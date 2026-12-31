// Copies a table to the clipboard so it pastes cleanly into Excel. Used by the
// travel-times drawer for both "Copiar tabla" (TravelTimesDrawer.tsx) and
// "Copiar reporte" (PublishList.tsx), and by the plan check copies (src/planCheck/planCheckClipboard.ts).
//
// Excel reads "25:41" as a clock time, so cells marked `isText` are sent as
// rich HTML with the text number format. Durations that must stay numbers carry
// `numberFormat` instead. Plain tab-separated text goes along
// as a fallback for apps that ignore HTML.

import { copyPlainText } from "../format";

export interface ExcelCell {
  text: string;
  isText?: boolean;
  // An Excel number format such as "[mm]:ss", for a value Excel reads as a number but must show in that format.
  numberFormat?: string;
  alignment?: "left" | "right" | "center";
  // Cell fill, for the plan check's green and red values.
  backgroundColor?: string;
}

// Returns true when something was copied.
export async function copyTableForExcel(rows: ExcelCell[][]): Promise<boolean> {
  const plainText: string = rows.map((row: ExcelCell[]) => row.map((cell: ExcelCell) => cell.text).join("\t")).join("\n");
  const renderCell = (cell: ExcelCell): string => {
    const styles: string[] = [`text-align:${cell.alignment ?? "left"}`];
    if (cell.isText) styles.push("mso-number-format:'\\@'");
    // Excel expects every symbol of the format escaped with a backslash, as in \[mm\]\:ss.
    else if (cell.numberFormat) styles.push(`mso-number-format:'${cell.numberFormat.replace(/[^A-Za-z0-9]/g, "\\$&")}'`);
    if (cell.backgroundColor) styles.push(`background-color:${cell.backgroundColor}`);
    return `<td style="${styles.join(";")}">${escapeHtml(cell.text)}</td>`;
  };
  const html: string = "<table><tbody>" + rows.map((row: ExcelCell[]) => "<tr>" + row.map(renderCell).join("") + "</tr>").join("") + "</tbody></table>";
  return copyRichText(html, plainText);
}

// Puts formatted HTML on the clipboard with a plain-text version beside it. Returns true when something was copied.
export async function copyRichText(html: string, plainText: string): Promise<boolean> {
  try {
    if (window.ClipboardItem && navigator.clipboard?.write) {
      await navigator.clipboard.write([
        new ClipboardItem({ "text/html": new Blob([html], { type: "text/html" }), "text/plain": new Blob([plainText], { type: "text/plain" }) }),
      ]);
      return true;
    }
  } catch {
    // Falls through to the plain-text copy below (for example on plain-http pages).
  }
  return copyPlainText(plainText);
}

// Makes a value safe to place inside the copied HTML.
export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
