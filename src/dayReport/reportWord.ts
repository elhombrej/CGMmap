// Writes the "Reporte de tránsito" document as a Word file. A .docx is a zip of XML parts, and this document is only a
// title and five tables, so the parts are written here with JSZip (already used for the KMZ) instead of a Word library.
// Called by src/components/ReportDocument.tsx.

import JSZip from "jszip";
import type { ReportDocumentContent } from "./reportContent";
import { CELL_COLOR, HEADER_COLOR, PAGE, REPORT_TITLE, reportTables, type ReportCell, type ReportTable } from "./reportLayout";

const WORD_NAMESPACE: string = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const XML_HEADER: string = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

// Word measures in twentieths of a point.
const twips = (millimeters: number): number => Math.round((millimeters / 25.4) * 1440);

function escapeXml(text: string): string {
  // Control characters are not allowed in XML, and one pasted into a row would make Word refuse the file.
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

interface ParagraphLook {
  isBold?: boolean;
  isCentered?: boolean;
  // Half points: 22 is 11 pt.
  halfPoints?: number;
  spaceBefore?: number;
  spaceAfter?: number;
  isTitleOfTable?: boolean;
}

function paragraph(text: string, look: ParagraphLook = {}): string {
  const size: number = look.halfPoints ?? 22;
  return (
    `<w:p><w:pPr>${look.isTitleOfTable ? "<w:keepNext/>" : ""}<w:spacing w:before="${look.spaceBefore ?? 0}" w:after="${look.spaceAfter ?? 0}"/>${look.isCentered ? '<w:jc w:val="center"/>' : ""}</w:pPr>` +
    `<w:r><w:rPr>${look.isBold ? "<w:b/>" : ""}<w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`
  );
}

function cell(content: string, width: number, color: string, merge: "" | "start" | "continue" = ""): string {
  const mergeMark: string = merge === "start" ? '<w:vMerge w:val="restart"/>' : merge === "continue" ? "<w:vMerge/>" : "";
  return `<w:tc><w:tcPr><w:tcW w:w="${twips(width)}" w:type="dxa"/>${mergeMark}<w:shd w:val="clear" w:color="auto" w:fill="${color}"/><w:vAlign w:val="center"/></w:tcPr>${content}</w:tc>`;
}

function table({ widths, header, rows }: ReportTable): string {
  const border = (side: string): string => `<w:${side} w:val="single" w:sz="8" w:space="0" w:color="FFFFFF"/>`;
  const rowHeight: string = `<w:trHeight w:val="${twips(5.7)}" w:hRule="atLeast"/>`;
  const headerRow: string = `<w:tr><w:trPr><w:cantSplit/>${rowHeight}<w:tblHeader/></w:trPr>${header.map((text: string, column: number) => cell(paragraph(text, { isBold: true, isCentered: true }), widths[column], HEADER_COLOR)).join("")}</w:tr>`;
  const bodyRows: string = rows
    .map((row: Array<ReportCell | null>) => {
      const cells: string = row
        .map((item: ReportCell | null, column: number) =>
          item ? cell(paragraph(item.text, { isBold: item.isBold, isCentered: item.isCentered }), widths[column], CELL_COLOR, item.rowSpan ? "start" : "") : cell(paragraph(""), widths[column], CELL_COLOR, "continue"),
        )
        .join("");
      return `<w:tr><w:trPr><w:cantSplit/>${rowHeight}</w:trPr>${cells}</w:tr>`;
    })
    .join("");
  const totalWidth: number = widths.reduce((total: number, width: number) => total + twips(width), 0);
  return (
    `<w:tbl><w:tblPr><w:tblW w:w="${totalWidth}" w:type="dxa"/><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(border).join("")}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr>` +
    `<w:tblGrid>${widths.map((width: number) => `<w:gridCol w:w="${twips(width)}"/>`).join("")}</w:tblGrid>${headerRow}${bodyRows}</w:tbl>`
  );
}

function documentXml(content: ReportDocumentContent): string {
  const body: string = reportTables(content)
    // A paragraph always separates two tables; Word would join them otherwise.
    .map((item: ReportTable) => (item.title ? paragraph(item.title, { isBold: true, spaceBefore: 280, spaceAfter: 200, isTitleOfTable: true }) : "") + table(item))
    .join("");
  const side: number = twips(PAGE.left);
  return (
    `${XML_HEADER}<w:document xmlns:w="${WORD_NAMESPACE}"><w:body>${paragraph(REPORT_TITLE, { isBold: true, isCentered: true, halfPoints: 40, spaceAfter: 320 })}${body}${paragraph("")}` +
    `<w:sectPr><w:pgSz w:w="${twips(PAGE.width)}" w:h="${twips(PAGE.height)}"/><w:pgMar w:top="${twips(PAGE.top)}" w:right="${twips(PAGE.width - PAGE.left - 164)}" w:bottom="${twips(PAGE.bottom)}" w:left="${side}" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`
  );
}

const CONTENT_TYPES_XML: string =
  `${XML_HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>';
const PACKAGE_RELATIONSHIPS_XML: string = `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
const DOCUMENT_RELATIONSHIPS_XML: string = `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
const STYLES_XML: string = `${XML_HEADER}<w:styles xmlns:w="${WORD_NAMESPACE}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="es-UY"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`;

export async function buildReportWord(content: ReportDocumentContent): Promise<Blob> {
  const zip: JSZip = new JSZip();
  zip.file("[Content_Types].xml", CONTENT_TYPES_XML);
  zip.file("_rels/.rels", PACKAGE_RELATIONSHIPS_XML);
  zip.file("word/document.xml", documentXml(content));
  zip.file("word/styles.xml", STYLES_XML);
  zip.file("word/_rels/document.xml.rels", DOCUMENT_RELATIONSHIPS_XML);
  return zip.generateAsync({ type: "blob", compression: "DEFLATE", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
}
