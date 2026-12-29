// Base map choices and the Leaflet marker builders used by src/map/MapView.tsx.
// Keeping the marker markup here means MapView only decides *which* features to draw,
// while this file decides *how* each one looks (camera, regular Waze report, priority event).

import { findCameraLink } from "./cameraLink";
import L from "leaflet";
import type { ControllerMarkState, ReviewStatus } from "../../shared/types";
import { CONTROLLER_MARK_CLASSES } from "../controllers/controllerMarks";
import { iconSvgMarkup } from "../icons";

// One base map choice. None of these need an API key, so the app stays free to run.
export interface BaseMap {
  tileUrl: string;
  attribution: string;
  // Extra CSS class on the tile layer, used to restyle OpenStreetMap tiles (see .paper-tiles in theme.css).
  className: string;
  // Deepest zoom the tile server actually has; Leaflet scales those tiles up beyond it.
  maxNativeZoom: number;
  // Optional transparent layer drawn on top, for maps whose street names come separately.
  labelsUrl?: string;
}

const OPENSTREETMAP_TILES: string = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const ESRI_TILES: string = "https://server.arcgisonline.com/ArcGIS/rest/services";

// The sidebar lists these names in this order; MapView draws the chosen one.
export const BASE_MAPS: Record<string, BaseMap> = {
  "Papel": { tileUrl: OPENSTREETMAP_TILES, attribution: "© OpenStreetMap", className: "paper-tiles", maxNativeZoom: 19 },
  "Gris liso (Esri)": {
    tileUrl: `${ESRI_TILES}/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}`,
    labelsUrl: `${ESRI_TILES}/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}`,
    attribution: "© Esri, HERE, OpenStreetMap",
    className: "",
    maxNativeZoom: 16,
  },
  "OpenStreetMap": { tileUrl: OPENSTREETMAP_TILES, attribution: "© OpenStreetMap", className: "", maxNativeZoom: 19 },
  "Oscuro (OSM invertido)": { tileUrl: OPENSTREETMAP_TILES, attribution: "© OpenStreetMap", className: "dark-tiles", maxNativeZoom: 19 },
  "Satélite (Esri)": { tileUrl: `${ESRI_TILES}/World_Imagery/MapServer/tile/{z}/{y}/{x}`, attribution: "© Esri", className: "", maxNativeZoom: 19 },
};

export const DEFAULT_BASE_MAP: string = "Papel";

// ADG teal ink: cameras are the centre's own equipment, so they carry the brand accent.
export const CAMERA_COLOR: string = "#287c8a";

// Visual weight of each marker family. Higher z-index offsets draw on top.
// "place" is the result of the top-bar search (src/components/GlobalSearch.tsx); it sits above everything.
// "signal": Waze "Semáforo con falla", between a regular report and an accident in size and stacking, so a
// broken traffic light stands out from the other reports without competing with accidents.
// "own": the points the operator added to follow buses (src/busCameras/ownPoints.ts).
const PIN_SIZES = { camera: 18, report: 24, signal: 30, priority: 36, place: 30, own: 30 } as const;
const PIN_Z_INDEX = { camera: 0, report: 1000, signal: 2000, priority: 3000, place: 5000, own: 2500 } as const;

export type PinFamily = keyof typeof PIN_SIZES;

// The ring around a priority pin: a review decision, "viewed" (someone opened it but nobody decided yet),
// or null for an untouched event, which blinks.
export type PinRingState = ReviewStatus | "viewed" | null;

// Builds one pin. Priority pins add `is-pending` (blinking), `is-viewed` (steady light blue ring) or a
// review class (steady green or red ring). MapView decides the ring state from the shared tracked events.
export function createPinMarker(
  coordinates: L.LatLngExpression,
  iconName: string,
  color: string,
  family: PinFamily,
  ringState: PinRingState = null,
  // Combined reports (src/waze/eventGroups.ts): a small number on the pin's corner.
  reportCount: number = 1,
  // An accident or stopped vehicle that is over: faded and without blinking.
  isEnded: boolean = false,
): L.Marker {
  const size: number = PIN_SIZES[family];
  const iconScale: number = family === "camera" ? 0.6 : 0.56;
  const stateClass: string =
    family !== "priority"
      ? ""
      : ringState === "confirmed"
        ? "is-confirmed"
        : ringState === "not_found"
          ? "is-not-found"
          : ringState === "viewed"
            ? "is-viewed"
            : isEnded
              ? ""
              : "is-pending";
  const familyClass: string = family === "priority" ? "is-priority" : family === "camera" ? "is-camera" : family === "place" ? "is-place" : family === "own" ? "is-own" : family === "signal" ? "is-signal" : "is-report";
  return L.marker(coordinates, {
    zIndexOffset: PIN_Z_INDEX[family] + (stateClass === "is-pending" ? 500 : 0),
    keyboard: true,
    riseOnHover: true,
    icon: L.divIcon({
      // The small ones take the mouse a little beyond their drawing (theme.css).
      className: family === "camera" || family === "report" ? "is-small-pin" : "",
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
      html: `<div class="map-pin ${familyClass} ${stateClass}${isEnded ? " is-ended" : ""}" style="--pin-color:${color};width:${size}px;height:${size}px">${iconSvgMarkup(iconName, Math.round(size * iconScale), 2)}${reportCount > 1 ? `<span class="pin-count">${reportCount}</span>` : ""}</div>`,
    }),
  });
}

// Escapes text for the HTML strings Leaflet tooltips take.
function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character: string) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] ?? character);
}

// Hover tooltip with a title and an optional muted second line (the camera or work description).
// theme.css styles `.tooltip-subtext`; MapView uses this for cameras and "vía pública" works.
export function tooltipMarkup(title: string, subtext: string = ""): string {
  const subtextMarkup: string = subtext ? `<span class="tooltip-subtext">${escapeHtml(subtext)}</span>` : "";
  return `<span class="tooltip-title">${escapeHtml(title)}</span>${subtextMarkup}`;
}

// Hover card of a camera: the same facts as its popup (layer, name, My Maps fields and description) plus a
// hint that a click copies the name. MapView binds it; the description HTML was sanitised in parseKml.ts.
export function cameraTooltipMarkup(camera: { name: string; layerName: string; descriptionHtml: string; extraFields: Array<[string, string]> }): string {
  const rows: string = camera.extraFields
    .filter(([, value]) => value !== "" && value !== "0")
    .map(([label, value]) => `<tr><td>${escapeHtml(label)}</td><td>${escapeHtml(value)}</td></tr>`)
    .join("");
  return [
    `<span class="tooltip-eyebrow">${escapeHtml(camera.layerName)}</span>`,
    `<span class="tooltip-title">${escapeHtml(camera.name)}</span>`,
    rows ? `<table class="tooltip-table">${rows}</table>` : "",
    camera.descriptionHtml ? `<div class="tooltip-html">${camera.descriptionHtml}</div>` : "",
    `<span class="tooltip-hint">Clic para copiar ${findCameraLink(camera) ? "la URL" : "el nombre"}</span>`,
  ].join("");
}


// How an Acyclica sensor looks on the map: "working" green, "down" red and blinking, "ignored" grey.
export type SensorPinState = "working" | "down" | "ignored";

export const SENSOR_COLORS: Record<SensorPinState, string> = { working: "#16a34a", down: "#db2424", ignored: "#8a8a8a" };

// Builds a sensor pin. Sensors are the only diamonds on the map (cameras and reports are squares, events are
// circles), with a thick white border and a soft halo, so they read as a separate kind of equipment at a glance.
// MapView draws them above the regular Waze reports; a down sensor is drawn above everything but the search pin.
export function createSensorMarker(coordinates: L.LatLngExpression, state: SensorPinState): L.Marker {
  const size: number = state === "ignored" ? 22 : 28;
  const boxSize: number = size + 16;
  return L.marker(coordinates, {
    zIndexOffset: state === "down" ? 4000 : state === "working" ? 2000 : 500,
    keyboard: true,
    icon: L.divIcon({
      className: "",
      iconSize: [boxSize, boxSize],
      iconAnchor: [boxSize / 2, boxSize / 2],
      html:
        `<div class="sensor-pin is-${state}" style="--pin-color:${SENSOR_COLORS[state]};--sensor-size:${size}px;width:${boxSize}px;height:${boxSize}px">` +
        `<span class="sensor-diamond"></span><span class="sensor-icon">${iconSvgMarkup(state === "down" ? "wifi-off" : "radio", Math.round(size * 0.55), 2.2)}</span></div>`,
    }),
  });
}

// A controller without communication is black, the only colour far from the purple camera buses and from every other
// state. theme.css finds it by this value to keep it visible on the dark map.
const NO_COMMUNICATION_COLOR: string = "#171717";

// Colour of an Omnia controller alarm (src/controllers/useControllerStatus.ts), by the kind of failure. Every state
// out of "On" is an alarm, so each gets a strong colour: lights off is the brightest red, all red a deep red, flash
// amber, no communication black, starting up blue, anything else magenta.
export function controllerStatusColor(status: string): string {
  const normalized: string = status.toLowerCase();
  if (normalized.includes("dark") || normalized === "oscuro") return "#e5252f";
  if (normalized === "todo rojo") return "#991b1b";
  if (normalized.includes("flash") || normalized === "intermitente") return "#f59e0b";
  if (normalized === "sin info" || normalized === "sin estado") return NO_COMMUNICATION_COLOR;
  if (normalized === "power up") return "#2563eb";
  return "#c026d3";
}

// The same colour for text, where black follows the theme so it can be read on a dark panel.
export function controllerStatusTextColor(status: string): string {
  const color: string = controllerStatusColor(status);
  return color === NO_COMMUNICATION_COLOR ? "var(--adg-fg)" : color;
}

// Builds a controller pin: an octagon (the only one on the map) with the traffic-light icon. A controller out of
// "On" is big, coloured by its failure and blinks, above everything but the search pin; one in "On" (drawn only
// with the "Controladores Omnia" switch on) is a small steady green octagon under the reports. An operator's mark
// adds a steady ring (green On, red Off, light blue opened). A controller out of "On" keeps blinking under its ring:
// marks do not expire, so an old one must not hide a new failure.
export function createControllerMarker(coordinates: L.LatLngExpression, status: string, isAlarm: boolean = true, markState: ControllerMarkState | null = null): L.Marker {
  const size: number = isAlarm ? 28 : 18;
  const boxSize: number = size + 18;
  return L.marker(coordinates, {
    zIndexOffset: isAlarm ? 4500 : 500,
    keyboard: true,
    icon: L.divIcon({
      className: "",
      iconSize: [boxSize, boxSize],
      iconAnchor: [boxSize / 2, boxSize / 2],
      html:
        `<div class="controller-pin${isAlarm ? "" : " is-on"}" style="--pin-color:${isAlarm ? controllerStatusColor(status) : "#16a34a"};--controller-size:${size}px;width:${boxSize}px;height:${boxSize}px">` +
        (markState ? `<span class="controller-mark-ring ${CONTROLLER_MARK_CLASSES[markState]}"></span>` : "") +
        `<span class="controller-octagon"></span><span class="controller-icon">${iconSvgMarkup("traffic-light", Math.round(size * 0.55), 2.2)}</span></div>`,
    }),
  });
}

// How a traffic-light report looks: amber for new, orange while it is being handled, green once fixed.
export type TrafficLightPinState = "new" | "in_progress" | "resolved";

export const TRAFFIC_LIGHT_COLORS: Record<TrafficLightPinState, string> = { new: "#f59e0b", in_progress: "#ea580c", resolved: "#16a34a" };

// Builds a traffic-light pin: a small dark traffic light (the only upright rounded shape on the map) with a
// coloured frame for its state, a count when several people reported the same corner, a blinking ring when
// it was reported in the last hours and nobody handled it yet, and a dashed frame when the place is doubtful.
// MapView draws one per corner (TrafficLightGroup from src/trafficLights/useTrafficLightReports.ts).
export function createTrafficLightMarker(coordinates: L.LatLngExpression, state: TrafficLightPinState, reportCount: number, isDoubtful: boolean, isRecent: boolean): L.Marker {
  const width: number = 22;
  const height: number = 34;
  const boxSize: number = 48;
  const classes: string = ["traffic-light-pin", `is-${state}`, isDoubtful ? "is-doubtful" : "", isRecent && state === "new" ? "is-recent" : ""].filter(Boolean).join(" ");
  return L.marker(coordinates, {
    zIndexOffset: state === "new" ? 3500 : state === "in_progress" ? 2500 : 400,
    keyboard: true,
    icon: L.divIcon({
      className: "",
      iconSize: [boxSize, boxSize],
      iconAnchor: [boxSize / 2, boxSize / 2],
      html:
        `<div class="${classes}" style="--pin-color:${TRAFFIC_LIGHT_COLORS[state]};width:${boxSize}px;height:${boxSize}px">` +
        `<span class="traffic-light-body" style="width:${width}px;height:${height}px"><i></i><i></i><i></i></span>` +
        (reportCount > 1 ? `<span class="traffic-light-count">${reportCount}</span>` : "") +
        `</div>`,
    }),
  });
}
