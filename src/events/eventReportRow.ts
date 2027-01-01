// The "Copiar fila" button of an event popup (src/components/FeaturePopup.tsx): one tab-separated row in the
// column order of the operators' incident sheet, ready to paste into Excel. Accidents and stopped vehicles
// come from Waze alerts (or the shared tracked event), congestion lines are copied as "Demora".
//
// Street and corners come from src/geocoding/streetLookup.ts; the direction comes from the heading Waze
// gives for the report (or the direction the jam line runs). Columns the operator fills by hand are left
// empty, and the ones that are never used for Waze reports carry "-", like the sheet's own example.

import type { LatitudeLongitude, TrackedEvent, WazeAlertFeature, WazeLineFeature } from "../../shared/types";
import { lookUpLocation, type StreetLocation } from "../geocoding/streetLookup";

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

// The sheet's choices for "Tipo de obstrucción" and "Dirección", in the sheet's order. The event popup
// (src/components/FeaturePopup.tsx) offers them as dropdowns preset from Waze, and "Copiar fila" copies the pick.
export const OBSTRUCTION_OPTIONS: string[] = ["Corte total", "Media calzada", "Carril", "Dársena de giro", "Tránsito enlentecido", "Intersección", "Dos carriles"];
export const DIRECTION_OPTIONS: string[] = ["Este", "Oeste", "Norte", "Sur", "Norte y Oeste", "Norte y Este", "Sur y Este", "Sur y Oeste", "Sur y Norte", "Este y Oeste"];

// What an accident or a stopped vehicle starts with: Waze does not say how much of the street it takes.
export const DEFAULT_OBSTRUCTION: string = "Carril";

// The sheet has one choice for each number of lanes: the first is one lane, the second two. The detail of an accident or
// a stopped vehicle (reportChoiceRows in FeaturePopup.tsx) shows them as "Carril" plus a row with the number.
export const LANE_OBSTRUCTIONS: string[] = ["Carril", "Dos carriles"];

// What the operator picked in the popup; an empty direction means "unknown" and is copied empty.
export interface ReportChoices {
  obstruction: string;
  direction: string;
}

// Degrees (0 = north, 90 = east) -> the closest of the four cardinal directions. The sheet's options with two
// directions mean that both are obstructed, which one driver's heading cannot tell, so only the operator picks them.
export function directionFromHeading(heading: number | null): string {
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

// The popup's starting values: the obstruction from the kind of report and the direction from Waze's heading
// (or the direction the jam line runs). An event that already left the feed has no alert, so its heading comes
// from the shared tracked event, as in the daily report (src/dayReport/reportContent.ts).
export function defaultReportChoices(source: ReportSource): ReportChoices {
  const heading: number | null = source.line ? bearingOfLine(source.line.coordinates) : source.alert?.heading ?? source.trackedEvent?.heading ?? null;
  return { obstruction: classify(source).obstruction, direction: directionFromHeading(heading) };
}

// The kind of incident and of obstruction, in the sheet's words.
function classify(source: ReportSource): { incident: string; obstruction: string } {
  if (source.line) return { incident: "Demora", obstruction: "Tránsito enlentecido" };
  const kind: string = source.alert?.priorityKind ?? source.trackedEvent?.kind ?? "";
  if (kind === "accident") return { incident: "Siniestro", obstruction: DEFAULT_OBSTRUCTION };
  if (kind === "stopped") return { incident: "Vehículo detenido", obstruction: DEFAULT_OBSTRUCTION };
  return { incident: source.alert?.label ?? "", obstruction: DEFAULT_OBSTRUCTION };
}

// Builds the row. `operatorFirstName` fills "Recibe" and "Registra"; `choices` are the popup's dropdowns
// (without them the Waze-based defaults are used). The street lookup can fail (the service is down): the row
// is still copied, with Waze's street name and empty corners.
export async function buildEventReportRow(source: ReportSource, operatorFirstName: string, choices: ReportChoices = defaultReportChoices(source), now: number = Date.now()): Promise<string[]> {
  const point: LatitudeLongitude | undefined = source.line
    ? source.line.coordinates[Math.floor(source.line.coordinates.length / 2)]
    : source.alert?.coordinates ?? source.trackedEvent?.coordinates;
  const wazeStreet: string = source.line?.street ?? source.alert?.street ?? source.trackedEvent?.street ?? "";
  let location: StreetLocation = { streetName: wazeStreet, crossStreetBefore: "", crossStreetAfter: "" };
  if (point) {
    try {
      location = await lookUpLocation(point, wazeStreet);
    } catch {
      // Keep Waze's street name.
    }
  }
  const startedAt: number = source.line?.publishedAt || source.alert?.publishedAt || source.trackedEvent?.publishedAt || source.trackedEvent?.firstSeenAt || 0;
  const { incident } = classify(source);
  return [
    formatSheetDate(now),
    formatSheetTime(now),
    location.streetName,
    location.crossStreetBefore,
    // The sheet never leaves "Entre 2" blank: "-" when the event is at a corner or the far corner is unknown.
    location.crossStreetAfter || "-",
    incident,
    choices.obstruction,
    choices.direction,
    "", // N. de Rep.
    "", // Comunicado
    "-", // Comentario alfa
    "-", // Controlador
    "-", // Plan
    // A stopped vehicle is not published. The operator fills it for everything else.
    incident.startsWith("Vehículo detenido") ? "No" : "", // Redes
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
