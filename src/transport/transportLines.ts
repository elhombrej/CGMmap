// "Líneas de transporte": the click lookup for the IMM bus-route layer drawn by src/map/MapView.tsx.
// The layer is a WMS image, so a click asks the same GeoServer which routes pass under that pixel (GetFeatureInfo).
// App holds the answer as a `TransportHit` and FeaturePopup.tsx's TransportPopup shows it in the detail drawer.

import L from "leaflet";
import type { LatitudeLongitude } from "../../shared/types";

export const TRANSPORT_WMS_URL: string = "https://intranet.imm.gub.uy/app/geoserver/ows";
export const TRANSPORT_WMS_LAYER: string = "mapstore-tematicas:vyt_v_uptu_lsv";

// One route variant under the click: a line (for example "103"), its sub-line code and where it goes.
export interface TransportRoute {
  lineName: string;
  subLineCode: string;
  routeDescription: string;
  // Ascending or descending, as the IMM writes it.
  directionDescription: string;
}

// What the last click on the layer found. `isLoading` is true until the GeoServer answers; `errorMessage` is set
// when it could not be read (outside the IMM network, for example).
export interface TransportHit {
  coordinates: LatitudeLongitude;
  routes: TransportRoute[];
  isLoading: boolean;
  errorMessage: string;
}

// Builds the GetFeatureInfo address for a click, the same way Leaflet's own WMS layer builds its tile requests:
// the whole visible map in Web Mercator is the image, and the click pixel is I/J. `buffer` widens the hit to a few
// pixels so a thin route line is easy to hit.
export function transportInfoUrl(map: L.Map, point: L.Point): string {
  const size: L.Point = map.getSize();
  const northWest: L.Point = L.CRS.EPSG3857.project(map.containerPointToLatLng([0, 0]));
  const southEast: L.Point = L.CRS.EPSG3857.project(map.containerPointToLatLng(size));
  const parameters: Record<string, string> = {
    service: "WMS",
    version: "1.3.0",
    request: "GetFeatureInfo",
    layers: TRANSPORT_WMS_LAYER,
    query_layers: TRANSPORT_WMS_LAYER,
    styles: "",
    crs: "EPSG:3857",
    bbox: [northWest.x, southEast.y, southEast.x, northWest.y].join(","),
    width: String(Math.round(size.x)),
    height: String(Math.round(size.y)),
    i: String(Math.round(point.x)),
    j: String(Math.round(point.y)),
    info_format: "application/json",
    feature_count: "50",
    buffer: "8",
  };
  return `${TRANSPORT_WMS_URL}?${new URLSearchParams(parameters).toString()}`;
}

// Same GetFeatureInfo question for a bare point, with no map on screen: a small square around the point stands in
// for the visible map (about 12 m a side per pixel at 1:1 would be too tight, so the square is 100 m and 100 px wide).
export function transportInfoUrlForPoint(coordinates: LatitudeLongitude): string {
  const center: L.Point = L.CRS.EPSG3857.project(L.latLng(coordinates[0], coordinates[1]));
  const halfSideMeters: number = 50;
  const parameters: Record<string, string> = {
    service: "WMS",
    version: "1.3.0",
    request: "GetFeatureInfo",
    layers: TRANSPORT_WMS_LAYER,
    query_layers: TRANSPORT_WMS_LAYER,
    styles: "",
    crs: "EPSG:3857",
    bbox: [center.x - halfSideMeters, center.y - halfSideMeters, center.x + halfSideMeters, center.y + halfSideMeters].join(","),
    width: "100",
    height: "100",
    i: "50",
    j: "50",
    info_format: "application/json",
    feature_count: "50",
    buffer: "8",
  };
  return `${TRANSPORT_WMS_URL}?${new URLSearchParams(parameters).toString()}`;
}

interface TransportFeatureProperties {
  desc_linea?: string;
  cod_sublinea?: string | number;
  desc_sublinea?: string;
  desc_variante?: string;
}

// Reads the GeoServer's JSON answer into routes, one per line and sub-line, sorted by line name.
export async function fetchTransportRoutes(url: string): Promise<TransportRoute[]> {
  const response: Response = await fetch(url);
  if (!response.ok) throw new Error(`El servidor de la IM respondió ${response.status}`);
  const body: { features?: Array<{ properties?: TransportFeatureProperties }> } = await response.json();
  const seenKeys: Set<string> = new Set();
  const routes: TransportRoute[] = [];
  for (const feature of body.features ?? []) {
    const properties: TransportFeatureProperties = feature.properties ?? {};
    const route: TransportRoute = {
      lineName: String(properties.desc_linea ?? "").trim(),
      subLineCode: String(properties.cod_sublinea ?? "").trim(),
      routeDescription: String(properties.desc_sublinea ?? "").trim(),
      directionDescription: String(properties.desc_variante ?? "").trim(),
    };
    const key: string = `${route.lineName}|${route.subLineCode}|${route.directionDescription}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    routes.push(route);
  }
  return routes.sort((first: TransportRoute, second: TransportRoute) => first.lineName.localeCompare(second.lineName, "es", { numeric: true }));
}

// Whether this browser can reach the IM's GeoServer, which only resolves inside the Intendencia's network. A
// no-cors request is enough: it settles when the server answers (the body stays unreadable) and fails when the
// name does not resolve or the connection is refused. App hides the "Líneas de transporte" switch when it fails.
export async function canReachTransportServer(): Promise<boolean> {
  const abortController: AbortController = new AbortController();
  const timeoutHandle: number = window.setTimeout(() => abortController.abort(), 6000);
  try {
    await fetch(`${TRANSPORT_WMS_URL}?service=WMS&request=GetCapabilities&version=1.3.0`, { mode: "no-cors", signal: abortController.signal });
    return true;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timeoutHandle);
  }
}
