// "Actividad en vía pública": street works, closures and parking reservations authorised by the
// Intendencia de Montevideo, read from its intranet viewer (visor-avp). The API answers GeoJSON: one
// LineString per block that is affected, with the dates, the hours, the kind of closure and the company.
//
// The host (intranet.imm.gub.uy) only exists inside the Intendencia's network (reached over the VPN), so
// Apps Script cannot fetch it, and the intranet does not let other sites read it (CORS). The "CGM
// Conector" browser extension (src/connector/extensionConnector.ts) fetches it for the map. Without the
// extension a direct fetch is still tried, in case the intranet ever allows it.
//
// useViaPublica (src/viaPublica/useViaPublica.ts) calls these functions; MapView draws the works and
// FeaturePopup shows one of them.

import type { LatitudeLongitude } from "../../shared/types";
import { connectorFetchText, isConnectorInstalled } from "../connector/extensionConnector";

export const VIA_PUBLICA_API_URL: string = "https://intranet.imm.gub.uy/app/visor-avp/api/afectacionesvp";

// The states the API knows, as the `estado` parameter.
export type ViaPublicaState = "ENCURSO" | "PENDIENTES" | "PROXIMO";

export const VIA_PUBLICA_STATES: Array<{ value: ViaPublicaState; label: string }> = [
  { value: "ENCURSO", label: "En curso" },
  { value: "PENDIENTES", label: "Pendientes" },
  { value: "PROXIMO", label: "Próximos" },
];

// The `tipoafectacion` parameter: two "all" choices (with or without scaffolding over the sidewalk),
// or one kind of closure. The colours are used on the map, in the drawer and in the popup.
export interface ViaPublicaKind {
  value: string;
  label: string;
  color: string;
}

export const VIA_PUBLICA_KINDS: ViaPublicaKind[] = [
  { value: "TODOS_SINENTARIMADO", label: "Todos sin entarimado", color: "" },
  { value: "TODOS", label: "Todos", color: "" },
  { value: "TOTALCAL", label: "Calzada total", color: "#db2424" },
  { value: "MEDIACAL", label: "Media calzada", color: "#ea580c" },
  { value: "CUARTOCAL", label: "Cuarto de calzada", color: "#ca8a04" },
  { value: "ESTACIONA", label: "Estacionamiento", color: "#2563eb" },
  { value: "RESERVAESP", label: "Reserva de espacio", color: "#7c3aed" },
  { value: "ENTARIMA", label: "Entarimado", color: "#6b7280" },
];

const FALLBACK_KIND_COLOR: string = "#6b7280";

// Closing the whole street matters most to the monitoring centre, so lists sort by this order.
const KIND_PRIORITY: string[] = ["TOTALCAL", "MEDIACAL", "CUARTOCAL", "RESERVAESP", "ESTACIONA", "ENTARIMA"];

export function colorForKind(kindCode: string): string {
  return VIA_PUBLICA_KINDS.find((kind: ViaPublicaKind) => kind.value === kindCode)?.color || FALLBACK_KIND_COLOR;
}

export function kindPriority(kindCode: string): number {
  const index: number = KIND_PRIORITY.indexOf(kindCode);
  return index === -1 ? KIND_PRIORITY.length : index;
}

// One work, flattened from a GeoJSON feature into what the app shows.
export interface ViaPublicaWork {
  identifier: string;
  streets: string;
  kindCode: string;
  kindLabel: string;
  reasonLabel: string;
  stateCode: string;
  stateLabel: string;
  dateText: string;
  startDate: string;
  endDate: string;
  description: string;
  requestNumber: string;
  companyName: string;
  contactName: string;
  phoneNumbers: string[];
  // Each block as a line; MultiLineString answers give several.
  lines: LatitudeLongitude[][];
  // Middle of the first line, where the popup opens.
  center: LatitudeLongitude;
  color: string;
}

// The parts of the API answer this app reads. Fields can be null, and the company name is sometimes the text "null".
interface ApiCodeAndLabel {
  id?: string | null;
  descripcion?: string | null;
}

interface ApiFeature {
  properties?: {
    id?: number | string;
    fechaDesde?: string | null;
    fechaHasta?: string | null;
    fechaDescripcion?: string | null;
    tipoAfectacionCalzada?: ApiCodeAndLabel | null;
    motivoCorte?: ApiCodeAndLabel | null;
    descripcion?: string | null;
    estado?: ApiCodeAndLabel | null;
    nroSolicitud?: string | null;
    calles?: string | null;
    empresa?: { nombre?: string | null; referente?: string | null; telefonoFijo?: string | null; telefonoCelular?: string | null } | null;
  };
  geometry?: { type?: string; coordinates?: unknown } | null;
}

// Turns "null", blanks and missing values into "".
function cleanText(value: string | null | undefined): string {
  const text: string = (value ?? "").trim();
  return text.toLowerCase() === "null" ? "" : text;
}

// GeoJSON is [longitude, latitude]; Leaflet wants [latitude, longitude]. Repeated points (the API
// often sends each joint twice) are dropped so the lines stay light.
function toLatitudeLongitudeLine(positions: unknown): LatitudeLongitude[] {
  if (!Array.isArray(positions)) return [];
  const line: LatitudeLongitude[] = [];
  positions.forEach((position: unknown) => {
    if (!Array.isArray(position) || typeof position[0] !== "number" || typeof position[1] !== "number") return;
    const point: LatitudeLongitude = [position[1], position[0]];
    const previous: LatitudeLongitude | undefined = line[line.length - 1];
    if (!previous || previous[0] !== point[0] || previous[1] !== point[1]) line.push(point);
  });
  return line;
}

function readLines(geometry: ApiFeature["geometry"]): LatitudeLongitude[][] {
  if (!geometry) return [];
  if (geometry.type === "LineString") return [toLatitudeLongitudeLine(geometry.coordinates)];
  if (geometry.type === "MultiLineString" && Array.isArray(geometry.coordinates)) return geometry.coordinates.map(toLatitudeLongitudeLine);
  if (geometry.type === "Point" && Array.isArray(geometry.coordinates)) return [toLatitudeLongitudeLine([geometry.coordinates])];
  return [];
}

// Flattens one feature, or returns null when it has no usable geometry.
function toWork(feature: ApiFeature): ViaPublicaWork | null {
  const properties = feature.properties ?? {};
  const lines: LatitudeLongitude[][] = readLines(feature.geometry).filter((line: LatitudeLongitude[]) => line.length > 0);
  if (!lines.length) return null;
  const firstLine: LatitudeLongitude[] = lines[0];
  const kindCode: string = cleanText(properties.tipoAfectacionCalzada?.id);
  const company = properties.empresa ?? {};
  const phoneNumbers: string[] = [cleanText(company.telefonoCelular), cleanText(company.telefonoFijo)].filter(
    (phone: string, index: number, all: string[]) => phone !== "" && all.indexOf(phone) === index,
  );
  return {
    identifier: String(properties.id ?? `${firstLine[0][0]},${firstLine[0][1]}`),
    streets: cleanText(properties.calles) || "Sin calles",
    kindCode,
    kindLabel: cleanText(properties.tipoAfectacionCalzada?.descripcion) || kindCode,
    reasonLabel: cleanText(properties.motivoCorte?.descripcion),
    stateCode: cleanText(properties.estado?.id),
    stateLabel: cleanText(properties.estado?.descripcion),
    dateText: cleanText(properties.fechaDescripcion),
    startDate: cleanText(properties.fechaDesde),
    endDate: cleanText(properties.fechaHasta),
    description: cleanText(properties.descripcion),
    requestNumber: cleanText(properties.nroSolicitud),
    companyName: cleanText(company.nombre),
    contactName: cleanText(company.referente),
    phoneNumbers,
    lines,
    center: firstLine[Math.floor(firstLine.length / 2)],
    color: colorForKind(kindCode),
  };
}

// Reads an API answer (fetched or pasted). Accepts a FeatureCollection or a bare array of features.
export function parseViaPublicaText(text: string): ViaPublicaWork[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("la respuesta no es JSON");
  }
  const features: unknown = Array.isArray(parsed) ? parsed : (parsed as { features?: unknown })?.features;
  if (!Array.isArray(features)) throw new Error("la respuesta no trae \"features\"");
  return features.map((feature: unknown) => toWork(feature as ApiFeature)).filter((work): work is ViaPublicaWork => work !== null);
}

// The URL for one state and one kind, exactly as the visor uses it.
export function buildViaPublicaUrl(state: ViaPublicaState, kindCode: string): string {
  const query: URLSearchParams = new URLSearchParams({ estado: state, tipoafectacion: kindCode });
  return `${VIA_PUBLICA_API_URL}?${query.toString()}`;
}

// Fetches one state and kind: through the CGM Conector extension when it is installed, otherwise
// straight from the page. A blocked direct fetch surfaces as a TypeError, reworded for the drawer.
export async function fetchViaPublica(state: ViaPublicaState, kindCode: string, signal: AbortSignal): Promise<ViaPublicaWork[]> {
  const url: string = buildViaPublicaUrl(state, kindCode);
  if (isConnectorInstalled()) return parseViaPublicaText(await connectorFetchText(url));
  let response: Response;
  try {
    response = await fetch(url, { cache: "no-store", signal });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new Error("falta la extensión CGM Conector para leer la intranet");
  }
  if (!response.ok) throw new Error(`la intranet respondió HTTP ${response.status}`);
  return parseViaPublicaText(await response.text());
}

// Joins answers from several states into one list without repeats, most disruptive first.
export function mergeWorks(lists: ViaPublicaWork[][]): ViaPublicaWork[] {
  const byIdentifier: Map<string, ViaPublicaWork> = new Map();
  lists.flat().forEach((work: ViaPublicaWork) => byIdentifier.set(work.identifier, work));
  return [...byIdentifier.values()].sort(
    (first: ViaPublicaWork, second: ViaPublicaWork) =>
      kindPriority(first.kindCode) - kindPriority(second.kindCode) || first.streets.localeCompare(second.streets, "es"),
  );
}

// The description cut to a readable size for tooltips and list rows; the boilerplate about traffic
// cones ("6 Balizas en forma de cuña…") that most permits repeat is left out when there is anything else.
export function summarizeDescription(description: string, maximumLength: number = 140): string {
  const meaningful: string = description
    .split("\n")
    .map((line: string) => line.trim())
    .filter((line: string) => line !== "" && !/^\d+\s+balizas|^1 cartel|^se debe prohibir el estacionamiento en la acera enfrente|^carteles móviles/i.test(line))
    .join(" ");
  const text: string = (meaningful || description).replace(/\s+/g, " ").trim();
  return text.length > maximumLength ? `${text.slice(0, maximumLength - 1).trimEnd()}…` : text;
}
