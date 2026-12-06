// The "Copiar fila" button of an event popup (src/components/FeaturePopup.tsx): one tab-separated row in the
// column order of the operators' incident sheet, ready to paste into Excel. Accidents and stopped vehicles
// come from Waze alerts (or the shared tracked event), congestion lines are copied as "Demora".
//
// Street and corners come from src/geocoding/streetLookup.ts; the direction comes from the heading Waze
// gives for the report (or the direction the jam line runs). Columns the operator fills by hand are left
// empty, and the ones that are never used for Waze reports carry "-", like the sheet's own example.

import type { LatitudeLongitude, TrackedEvent, WazeAlertFeature, WazeLineFeature } from "../../shared/types";
import { describeLocation, type StreetLocation } from "../geocoding/streetLookup";

// The sheet's columns, in order. Kept here so the row and its titles never drift apart.
export const EVENT_REPORT_COLUMNS: string[] = [
  "Fecha", "Hora", "Vía", "Entre 1", "Entre 2", "Incidente", "Tipo de obstrucción", "Dirección", "N. de Rep.", "Comunicado",
  "Comentario alfa", "Controlador", "Plan", "Redes", "Comentario redes", "VMS (Id)", "Fecha inicio", "Hora inicio", "Fecha fin", "Hora fin",
  "Informa", "Recibe", "Publica", "Trasmite", "Registra", "Modifica", "Registro CCTV (Id)", "OTTO", "Comentarios",
];

// What the popup knows about the clicked event. `alert` is missing for an event that already left the feed.
export interface ReportSource {
  alert?: WazeAlertFeature;
  trackedEvent?: TrackedEvent;
  line?: WazeLineFeature;
}

// Uruguay is UTC-3 all year, so a fixed offset gives the Montevideo date and time.
const MONTEVIDEO_OFFSET_MILLISECONDS: number = -3 * 3600000;

// 1733457300000 -> "06/12/2026".
function formatSheetDate(timestamp: number): string {
  if (!timestamp) return "";
  const [year, month, day] = new Date(timestamp + MONTEVIDEO_OFFSET_MILLISECONDS).toISOString().slice(0, 10).split("-");
  return `${day}/${month}/${year}`;
}

// 1733457300000 -> "1:55" (hours without a leading zero, as the sheet writes them).
function formatSheetTime(timestamp: number): string {
  if (!timestamp) return "";
  const shifted: Date = new Date(timestamp + MONTEVIDEO_OFFSET_MILLISECONDS);
  return `${shifted.getUTCHours()}:${String(shifted.getUTCMinutes()).padStart(2, "0")}`;
}

// Degrees (0 = north, 90 = east) -> one of the sheet's four single directions.
function directionFromHeading(heading: number | null): string {
  if (heading === null) return "";
  const names: string[] = ["Norte", "Este", "Sur", "Oeste"];
  return names[Math.round((((heading % 360) + 360) % 360) / 90) % 4];
}

// Compass bearing from the first to the last point of a line, for the direction a jam runs.
function bearingOfLine(coordinates: LatitudeLongitude[]): number | null {
  if (coordinates.length < 2) return null;
  const [startLatitude, startLongitude] = coordinates[0];
  const [endLatitude, endLongitude] = coordinates[coordinates.length - 1];
  const eastward: number = (endLongitude - startLongitude) * Math.cos((startLatitude * Math.PI) / 180);
  const northward: number = endLatitude - startLatitude;
  return (Math.atan2(eastward, northward) * 180) / Math.PI;
}

// The kind of incident and of obstruction, in the sheet's words.
function classify(source: ReportSource): { incident: string; obstruction: string } {
  if (source.line) return { incident: "Demora", obstruction: "Tránsito enlentecido" };
  const kind: string = source.alert?.priorityKind ?? source.trackedEvent?.kind ?? "";
  if (kind === "accident") return { incident: "Siniestro", obstruction: "Carril" };
  if (kind === "stopped") return { incident: "Vehículo detenido", obstruction: "Carril" };
  return { incident: source.alert?.label ?? "", obstruction: "Carril" };
}

// Builds the row. `operatorFirstName` fills "Recibe" and "Registra". The street lookup can fail (the service
// is down): the row is still copied, with Waze's street name and empty corners.
export async function buildEventReportRow(source: ReportSource, operatorFirstName: string, now: number = Date.now()): Promise<string[]> {
  const point: LatitudeLongitude | undefined = source.line
    ? source.line.coordinates[Math.floor(source.line.coordinates.length / 2)]
    : source.alert?.coordinates ?? source.trackedEvent?.coordinates;
  const wazeStreet: string = source.line?.street ?? source.alert?.street ?? source.trackedEvent?.street ?? "";
  let location: StreetLocation = { streetName: wazeStreet, crossStreetBefore: "", crossStreetAfter: "" };
  if (point) {
    try {
      location = await describeLocation(point, wazeStreet);
    } catch {
      // Keep Waze's street name.
    }
  }
  const heading: number | null = source.line ? bearingOfLine(source.line.coordinates) : source.alert?.heading ?? null;
  const startedAt: number = source.line?.publishedAt || source.alert?.publishedAt || source.trackedEvent?.publishedAt || source.trackedEvent?.firstSeenAt || 0;
  const { incident, obstruction } = classify(source);
  return [
    formatSheetDate(now),
    formatSheetTime(now),
    location.streetName,
    location.crossStreetBefore,
    location.crossStreetAfter,
    incident,
    obstruction,
    directionFromHeading(heading),
    "", // N. de Rep.
    "", // Comunicado
    "-", // Comentario alfa
    "-", // Controlador
    "-", // Plan
    "", // Redes
    "-", // Comentario redes
    "-", // VMS (Id)
    formatSheetDate(startedAt),
    formatSheetTime(startedAt),
    "", // Fecha fin: the operator writes it when the event is closed.
    "", // Hora fin: likewise.
    "Waze",
    operatorFirstName,
    "-", // Publica
    "", // Trasmite
    operatorFirstName,
    "-", // Modifica
    "-", // Registro CCTV (Id)
    "", // OTTO
    "-", // Comentarios
  ];
}
