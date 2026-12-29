// The look of the "Reporte de tránsito" document, measured on the PDF the operators used to fill in by hand. The Word
// and the PDF files (reportWord.ts, reportPdf.ts) are both written from `reportTables`, so they always match.

import { TRAVEL_ROUTES, type ReportDocumentContent, type TravelRoute } from "./reportContent";

export const REPORT_TITLE: string = "Reporte De Tránsito";
export const HEADER_COLOR: string = "A6A6A6";
export const CELL_COLOR: string = "D9D9D9";
// Millimetres on an A4 page.
export const PAGE = { width: 210, height: 297, left: 25.5, top: 27, bottom: 20 };

export interface ReportCell {
  text: string;
  isBold?: boolean;
  isCentered?: boolean;
  // The cell covers this many rows ("Al Este" beside its two routes); the rows below it leave its column out.
  rowSpan?: number;
}

export interface ReportTable {
  // The heading above the table, "" for the first one.
  title: string;
  // Column widths in millimetres.
  widths: number[];
  header: string[];
  // A null cell is covered by the one above it.
  rows: Array<Array<ReportCell | null>>;
}

const HALF: number = 82;

function pairRows(pairs: Array<[string, string]>): Array<Array<ReportCell>> {
  const filled: Array<[string, string]> = pairs.length ? pairs : [["-", "-"]];
  return filled.map((pair: [string, string]) => pair.map((text: string): ReportCell => ({ text: text.trim() || "-", isCentered: true })));
}

export function reportTables(content: ReportDocumentContent): ReportTable[] {
  const travelRows: Array<Array<ReportCell | null>> = TRAVEL_ROUTES.map((route: TravelRoute, index: number) => {
    const isFirstOfDirection: boolean = TRAVEL_ROUTES[index - 1]?.direction !== route.direction;
    const routeCount: number = TRAVEL_ROUTES.filter((other: TravelRoute) => other.direction === route.direction).length;
    return [
      isFirstOfDirection ? { text: route.direction, isBold: true, rowSpan: routeCount } : null,
      { text: route.road },
      { text: route.from },
      { text: route.to },
      { text: content.travelMinutes[index] || "-", isBold: true, isCentered: true },
    ];
  });
  const observations: string[] = content.observations.length ? content.observations : ["-"];
  return [
    { title: "", widths: [HALF, HALF], header: ["Fecha", "Hora"], rows: pairRows([[content.date, content.time]]) },
    { title: "Tiempos De Viaje", widths: [17, 57, 34.5, 39.5, 16], header: ["", "Vía", "Desde", "Hacia", "Tiempo"], rows: travelRows },
    { title: "Semáforos Apagados", widths: [HALF, HALF], header: ["Cruce", "Motivo"], rows: pairRows(content.trafficLights) },
    { title: "Siniestros De Tránsito", widths: [HALF, HALF], header: ["Cruce", "Afectación"], rows: pairRows(content.accidents) },
    { title: "Observaciones", widths: [HALF * 2], header: ["Detalle"], rows: observations.map((text: string) => [{ text, isCentered: true }]) },
  ];
}
