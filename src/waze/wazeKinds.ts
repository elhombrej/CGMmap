// "Qué mostrar" in the Waze options of the left sidebar: which kinds of Waze report are drawn on the map.
// Accidents and stopped vehicles are not in the list: they are always shown, and whether they notify is chosen
// under "Seguir y avisar" in the notifications drawer. Baches, peligros and
// clima start hidden. The setting stores the hidden kinds
// (settings.wazeHiddenKinds), so a kind added here later starts visible.
// src/App.tsx applies `isAlertKindShown` / `isLineKindShown` to the feed before the map draws it; the police
// check of "Publicar en X" (src/social/policeNearby.ts) reads the whole feed, so hidden police still count.

import type { WazeAlertFeature, WazeLineFeature } from "../../shared/types";

export type WazeKind =
  | "police" | "pothole" | "hazard" | "construction" | "closure" | "trafficLight" | "weather" | "jamReport" | "other"
  | "congestion" | "irregularity";

export const WAZE_KIND_OPTIONS: Array<{ value: WazeKind; label: string }> = [
  { value: "police", label: "Policía" },
  { value: "pothole", label: "Baches" },
  { value: "hazard", label: "Peligros" },
  { value: "construction", label: "Obras" },
  { value: "closure", label: "Cierres y carriles cerrados" },
  { value: "trafficLight", label: "Semáforos con falla" },
  { value: "weather", label: "Clima" },
  { value: "jamReport", label: "Reportes de tráfico" },
  { value: "congestion", label: "Congestiones (líneas)" },
  { value: "irregularity", label: "Irregularidades (líneas)" },
  { value: "other", label: "Otros" },
];

export const DEFAULT_HIDDEN_WAZE_KINDS: WazeKind[] = ["pothole", "hazard", "weather"];

// The kind of a report that is not an accident or stopped vehicle.
export function wazeAlertKind(alert: WazeAlertFeature): WazeKind {
  const subtype: string = alert.alertSubtype;
  if (alert.alertType === "POLICE") return "police";
  if (subtype === "HAZARD_ON_ROAD_POT_HOLE") return "pothole";
  if (subtype === "HAZARD_ON_ROAD_TRAFFIC_LIGHT_FAULT") return "trafficLight";
  if (alert.alertType === "CONSTRUCTION" || subtype === "HAZARD_ON_ROAD_CONSTRUCTION") return "construction";
  if (alert.alertType === "ROAD_CLOSED" || subtype === "HAZARD_ON_ROAD_LANE_CLOSED") return "closure";
  if (alert.alertType === "WEATHERHAZARD") return "weather";
  if (alert.alertType === "JAM") return "jamReport";
  if (alert.alertType === "HAZARD") return "hazard";
  return "other";
}

// Accidents and stopped vehicles (also the ones past the age limit, which lose their priority) always show.
export function isAlertKindShown(alert: WazeAlertFeature, hiddenKinds: Set<string>): boolean {
  if (alert.priorityKind || alert.alertType === "ACCIDENT" || /CAR_STOPPED$/.test(alert.alertSubtype)) return true;
  return !hiddenKinds.has(wazeAlertKind(alert));
}

export function isLineKindShown(line: WazeLineFeature, hiddenKinds: Set<string>): boolean {
  return !hiddenKinds.has(line.layer === "jams" ? "congestion" : "irregularity");
}
