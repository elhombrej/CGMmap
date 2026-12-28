// Turns the raw Waze partner feed JSON (alerts, jams, irregularities) into the normalised
// shapes from shared/types.ts. The server calls `parseWazeFeed` after every poll in
// server/wazePoller.ts, and the result is broadcast to all clients, so parsing happens once
// for everyone instead of once per browser.

import type { LatitudeLongitude, PriorityEventKind, WazeAlertFeature, WazeLineFeature, WazeSnapshot } from "./types.js";

// Icon name, colour and Spanish label for each Waze alert type. The colours follow the app's
// ADG palette: regular reports are quiet graphite and slate tones so the map stays calm, road
// closures are near-black, and only accidents and stopped vehicles (PRIORITY_COLORS) are strong.
const ALERT_TYPE_STYLES: Record<string, [string, string, string]> = {
  ACCIDENT: ["car-front", "#e5252f", "Accidente"],
  JAM: ["turtle", "#8a7350", "Tráfico"],
  HAZARD: ["triangle-alert", "#57534e", "Peligro"],
  ROAD_CLOSED: ["octagon-x", "#121212", "Vía cerrada"],
  WEATHERHAZARD: ["cloud-rain", "#5f7f8c", "Clima"],
  POLICE: ["siren", "#3f5873", "Policía"],
  MISC: ["circle-help", "#8a8a8a", "Otro"],
};

// More specific icon and label for subtypes that matter to operators.
const ALERT_SUBTYPE_STYLES: Record<string, [string, string]> = {
  HAZARD_ON_ROAD_POT_HOLE: ["circle-dashed", "Bache"],
  HAZARD_ON_ROAD_CONSTRUCTION: ["construction", "Obras"],
  HAZARD_ON_ROAD_LANE_CLOSED: ["ban", "Carril cerrado"],
  HAZARD_ON_ROAD_TRAFFIC_LIGHT_FAULT: ["traffic-light", "Semáforo con falla"],
  HAZARD_ON_ROAD: ["triangle-alert", "Peligro en la vía"],
  HAZARD_ON_ROAD_CAR_STOPPED: ["car", "Vehículo detenido"],
  HAZARD_ON_SHOULDER_CAR_STOPPED: ["car", "Vehículo detenido en banquina"],
  ACCIDENT_MAJOR: ["car-front", "Accidente grave"],
  ACCIDENT_MINOR: ["car-front", "Accidente leve"],
};

const STOPPED_VEHICLE_SUBTYPES: string[] = ["HAZARD_ON_ROAD_CAR_STOPPED", "HAZARD_ON_SHOULDER_CAR_STOPPED"];

// Accidents and stopped vehicles get stronger colours than every other report.
export const PRIORITY_COLORS: Record<PriorityEventKind, string> = { accident: "#e5252f", stopped: "#ea580c" };

// Jam level 0 (free) to 5 (standstill).
const JAM_LEVEL_COLORS: string[] = ["#16a34a", "#84cc16", "#eab308", "#f97316", "#dc2626", "#7f1d1d"];

// The raw feed is untyped JSON, so every field is read defensively through these loose shapes.
interface RawPoint { x?: number; y?: number }
interface RawWazeFeed {
  alerts?: Array<Record<string, unknown> & { location?: RawPoint }>;
  jams?: Array<Record<string, unknown> & { line?: RawPoint[] }>;
  irregularities?: Array<Record<string, unknown> & { line?: RawPoint[] }>;
}

// Reads a field as text, returning an empty string for missing values.
function readText(value: unknown): string {
  return value === undefined || value === null ? "" : String(value);
}

// Converts a Waze polyline ({x, y} points) to Leaflet latitude/longitude pairs, dropping broken points.
function convertLine(line: RawPoint[] | undefined): LatitudeLongitude[] {
  return (line ?? [])
    .map((point: RawPoint): LatitudeLongitude => [Number(point.y), Number(point.x)])
    .filter(([latitude, longitude]: LatitudeLongitude) => Number.isFinite(latitude) && Number.isFinite(longitude));
}

// Decides whether an alert is one of the two tracked priority kinds.
function classifyPriority(alertType: string, alertSubtype: string): PriorityEventKind | null {
  if (alertType === "ACCIDENT") return "accident";
  if (STOPPED_VEHICLE_SUBTYPES.includes(alertSubtype)) return "stopped";
  return null;
}

// Parses the whole feed. `fetchedAt` is stamped by the caller so the client can show the feed age.
export function parseWazeFeed(rawFeed: RawWazeFeed, fetchedAt: number): WazeSnapshot {
  const alerts: WazeAlertFeature[] = [];
  const lines: WazeLineFeature[] = [];

  (rawFeed.alerts ?? []).forEach((rawAlert, alertIndex: number) => {
    const latitude: number = Number(rawAlert.location?.y);
    const longitude: number = Number(rawAlert.location?.x);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
    const alertType: string = readText(rawAlert.type) || "MISC";
    const alertSubtype: string = readText(rawAlert.subtype);
    const typeStyle: [string, string, string] = ALERT_TYPE_STYLES[alertType] ?? ALERT_TYPE_STYLES.MISC;
    const subtypeStyle: [string, string] | undefined = ALERT_SUBTYPE_STYLES[alertSubtype];
    const priorityKind: PriorityEventKind | null = classifyPriority(alertType, alertSubtype);
    const label: string = subtypeStyle
      ? subtypeStyle[1]
      : typeStyle[2] + (alertSubtype ? " · " + alertSubtype.replace(/_/g, " ").toLowerCase() : "");
    alerts.push({
      identifier: readText(rawAlert.uuid) || `alert-${alertIndex}-${latitude}-${longitude}`,
      alertType,
      alertSubtype,
      label,
      iconName: subtypeStyle ? subtypeStyle[0] : typeStyle[0],
      color: priorityKind ? PRIORITY_COLORS[priorityKind] : typeStyle[1],
      street: readText(rawAlert.street),
      city: readText(rawAlert.city),
      description: readText(rawAlert.reportDescription),
      coordinates: [latitude, longitude],
      publishedAt: Number(rawAlert.pubMillis) || 0,
      reliability: Number(rawAlert.reliability) || 0,
      confidence: Number(rawAlert.confidence) || 0,
      thumbsUpCount: Number(rawAlert.nThumbsUp) || 0,
      roadType: Number(rawAlert.roadType) || 0,
      heading: rawAlert.magvar === undefined || rawAlert.magvar === null || !Number.isFinite(Number(rawAlert.magvar)) ? null : Number(rawAlert.magvar),
      priorityKind,
    });
  });

  (rawFeed.jams ?? []).forEach((rawJam, jamIndex: number) => {
    const coordinates: LatitudeLongitude[] = convertLine(rawJam.line);
    if (coordinates.length < 2) return;
    const level: number = Math.min(5, Math.max(0, Number(rawJam.level) || 0));
    const speed: number = Number(rawJam.speedKMH);
    lines.push({
      identifier: readText(rawJam.uuid) || `jam-${jamIndex}`,
      layer: "jams",
      name: "Congestión · " + (readText(rawJam.street) || "sin calle"),
      color: JAM_LEVEL_COLORS[level],
      street: readText(rawJam.street),
      city: readText(rawJam.city),
      coordinates,
      publishedAt: Number(rawJam.pubMillis) || 0,
      jam: { level, delaySeconds: Number(rawJam.delay) || 0, speedKmh: Number.isFinite(speed) ? speed : null, lengthMeters: Number(rawJam.length) || 0 },
      details: [
        ["Nivel", String(level)],
        ["Velocidad", Number.isFinite(speed) ? `${Math.round(speed)} km/h` : ""],
        ["Largo", rawJam.length ? `${readText(rawJam.length)} m` : ""],
        // Blocked streets come with -1.
        ["Retraso", Number(rawJam.delay) > 0 ? `${readText(rawJam.delay)} s` : ""],
      ],
    });
  });

  (rawFeed.irregularities ?? []).forEach((rawIrregularity, irregularityIndex: number) => {
    const coordinates: LatitudeLongitude[] = convertLine(rawIrregularity.line);
    if (coordinates.length < 2) return;
    lines.push({
      identifier: readText(rawIrregularity.id) || `irregularity-${irregularityIndex}`,
      layer: "irregularities",
      name: "Irregularidad · " + (readText(rawIrregularity.street) || ""),
      color: "#8a8a8a",
      street: readText(rawIrregularity.street),
      city: readText(rawIrregularity.city),
      coordinates,
      publishedAt: Number(rawIrregularity.detectionDateMillis) || 0,
      details: [
        ["Severidad", readText(rawIrregularity.severity)],
        ["Alertas", readText(rawIrregularity.alertsCount)],
      ],
    });
  });

  return { fetchedAt, alerts, lines, errorMessage: null };
}
