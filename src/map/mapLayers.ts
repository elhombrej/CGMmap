// Base map choices and the Leaflet marker builders used by src/map/MapView.tsx.
// Keeping the marker markup here means MapView only decides *which* features to draw,
// while this file decides *how* each one looks (camera, regular Waze report, priority event).

import L from "leaflet";
import type { ReviewStatus } from "../../shared/types";
import { iconSvgMarkup } from "../icons";

// [tile URL, attribution, extra CSS class for the tile layer]. None of these need an API key.
export const BASE_MAPS: Record<string, [string, string, string]> = {
  "OpenStreetMap": ["https://tile.openstreetmap.org/{z}/{x}/{y}.png", "© OpenStreetMap", ""],
  "Oscuro (OSM invertido)": ["https://tile.openstreetmap.org/{z}/{x}/{y}.png", "© OpenStreetMap", "dark-tiles"],
  "Satélite (Esri)": ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", "© Esri", ""],
};

export const DEFAULT_BASE_MAP: string = "OpenStreetMap";

// Muted slate: cameras are context, Waze events are the focus.
export const CAMERA_COLOR: string = "#3d5a73";

// Visual weight of each marker family. Higher z-index offsets draw on top.
const PIN_SIZES = { camera: 18, report: 24, priority: 36 } as const;
const PIN_Z_INDEX = { camera: 0, report: 1000, priority: 3000 } as const;

export type PinFamily = keyof typeof PIN_SIZES;

// Builds one round pin. Priority pins add `is-pending` (blinking) or a review class (steady green/red ring).
export function createPinMarker(
  coordinates: L.LatLngExpression,
  iconName: string,
  color: string,
  family: PinFamily,
  reviewStatus: ReviewStatus | null = null,
): L.Marker {
  const size: number = PIN_SIZES[family];
  const iconScale: number = family === "camera" ? 0.6 : 0.56;
  const stateClass: string =
    family !== "priority" ? "" : reviewStatus === "confirmed" ? "is-confirmed" : reviewStatus === "not_found" ? "is-not-found" : "is-pending";
  const familyClass: string = family === "priority" ? "is-priority" : family === "camera" ? "is-camera" : "";
  return L.marker(coordinates, {
    zIndexOffset: PIN_Z_INDEX[family] + (stateClass === "is-pending" ? 500 : 0),
    keyboard: true,
    icon: L.divIcon({
      className: "",
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
      html: `<div class="map-pin ${familyClass} ${stateClass}" style="--pin-color:${color};width:${size}px;height:${size}px">${iconSvgMarkup(iconName, Math.round(size * iconScale), 2)}</div>`,
    }),
  });
}
